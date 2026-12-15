const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const root = path.resolve('public');
const tasks = ['codex', 'claude-code'].map((actor, index) => ({
  id: 'orbit-' + index, projectPath: '/tmp/scene-' + index, title: 'Suchqualität verbessern',
  status: 'läuft', logs: [], discussion: [], reports: [], activity: [],
  pilot: { status: 'running', phase: 'implementation', step: 1, topicAt: '2026-01-01',
    roles: {implementation:actor, codeReview:index ? 'codex' : 'claude-code'} }
}));
const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith('/api/')) {
    res.setHeader('content-type','application/json');
    return res.end(JSON.stringify(pathname === '/api/tasks' ? tasks : {ok:true, codex:[], claude:[]}));
  }
  const file = path.resolve(root, pathname === '/' ? 'index.html' : '.' + pathname);
  if (!file.startsWith(root+path.sep) || !fs.existsSync(file)) {res.writeHead(404);return res.end();}
  res.setHeader('content-type', {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript'}[path.extname(file)] || 'image/jpeg');
  fs.createReadStream(file).pipe(res);
});
server.listen(0,'127.0.0.1',async () => {
  let browser;
  try {
    browser = await chromium.launch({args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader']});
    await checkScene(browser, {tier:'eco', pixelRatio:1, lanes:8, segments:96, tubeRadial:4, particlesPerLane:12});
    await checkScene(browser, {tier:'high', pixelRatio:1.5, lanes:14, segments:160, tubeRadial:6, particlesPerLane:18});
  } catch(e) {console.error(e);process.exitCode=1;}
  finally {await browser?.close();server.close();}
});

async function checkScene(browser, quality) {
    for (const task of tasks) task.pilot.status = 'running';
    const page = await browser.newPage({viewport:{width:1366,height:840}, deviceScaleFactor:2});
    // Exercise the real SwiftShader detection first, then simulate an Apple GPU.
    await page.addInitScript(tier => {
      Object.defineProperty(navigator, 'hardwareConcurrency', {value:8, configurable:true});
      if (tier === 'high') {
        const get = WebGL2RenderingContext.prototype.getParameter;
        WebGL2RenderingContext.prototype.getParameter = function (name) {
          return name === 0x9246 ? 'Apple M4' : get.call(this, name);
        };
      }
    }, quality.tier);
    const errors = [];
    page.on('pageerror', e => {errors.push(e.message);console.error(e.message);});
    page.on('console', m => {if(m.type()==='error') {errors.push(m.text());console.error(m.text());}});
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.waitForFunction(() => orbitalView?.engine.activeBundles.size === 2);
    assert.equal(await page.locator('.solar-planet.is-active').count(),2);
    assert.deepEqual(await page.evaluate(() => orbitalView.engine.quality), quality);
    assert.deepEqual(await page.evaluate(() => {
      const detect = orbitalView.engine.detectPerformanceTier;
      const tier = name => detect.call({renderer:{getContext:() => ({
        getExtension:() => name ? {UNMASKED_RENDERER_WEBGL:0x9246} : null,
        getParameter:() => name
      })}}).tier;
      const results = ['Intel Iris', 'llvmpipe', 'Mesa', null].map(tier);
      Object.defineProperty(navigator, 'hardwareConcurrency', {value:4});
      results.push(tier(null));
      Object.defineProperty(navigator, 'hardwareConcurrency', {value:8});
      return results;
    }), ['eco', 'eco', 'eco', 'high', 'eco']);
    const check = () => page.evaluate(q => {
      const engine = orbitalView.engine;
      const bounds = engine.renderer.domElement.getBoundingClientRect();
      for (const body of document.querySelectorAll('.solar-sun,.solar-planet')) {
        const {mesh} = engine.occluders.get(body.dataset.actor || 'sun');
        const r = body.getBoundingClientRect();
        if (mesh.material.colorWrite || !mesh.material.depthWrite || mesh.scale.x !== r.width/2 ||
          Math.abs(mesh.position.x - (r.left+r.width/2-bounds.left-bounds.width/2)) > .1 ||
          Math.abs(mesh.position.y - (bounds.top+bounds.height/2-r.top-r.height/2)) > .1) return false;
      }
      const bundles = [...engine.activeBundles.values()];
      if (engine.occluders.size !== 5 || bundles.length !== 2 || engine.renderer.getPixelRatio() !== q.pixelRatio) return false;
      if (!bundles.every(b => b.animatedLanes.length === q.lanes &&
        b.animatedLanes.filter(l => l.laneGroup.children.some(o => o.material.uniforms.uStringTexture)).length === Math.min(q.lanes/2,6))) return false;
      const lanes = bundles.flatMap(b => b.animatedLanes);
      const points = lanes.map(l => l.laneGroup.children.find(o => o.isPoints));
      const phases = points.map(p => p.geometry.attributes.aPhase);
      // Isolate point sprites. Animated beams alone must not pass the motion test.
      const ribbons = [];
      for (const b of bundles) b.rootGroup.traverse(o => { if (o.isMesh) ribbons.push(o); });
      for (const mesh of ribbons) mesh.visible = false;
      engine.update(1);
      const gl = engine.renderer.getContext();
      const pixelSample = () => {
        const data = new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
        gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,data);
        return data;
      };
      const before = pixelSample();
      engine.update(2);
      const after = pixelSample();
      for (const mesh of ribbons) mesh.visible = true;
      engine.update(2);
      // WKWebView snapshots can look correct while the macOS window shows
      // opaque bloom. Verify the actual RGBA contract of the final composite.
      if (!gl.getContextAttributes().premultipliedAlpha) throw Error('Expected premultiplied WebGL canvas');
      const composite = pixelSample();
      let translucent = 0;
      for (let i=0; i<composite.length; i+=4) {
        const alpha = composite[i+3];
        const peak = Math.max(composite[i],composite[i+1],composite[i+2]);
        if (peak > alpha+1) throw Error('Unpremultiplied glow in orbital composite');
        if (alpha > 4 && alpha < 128 && peak > 0) translucent++;
      }
      if (translucent < 100) throw Error('Missing translucent orbital glow');
      if (gl.getError() || !before.some(x => x) || !after.some((x,i) => x > before[i])) return false;
      return lanes.every(({laneGroup, count, samples}, i) => {
        const {geometry, material} = points[i];
        return count === q.particlesPerLane && geometry.drawRange.count === count*samples &&
          geometry.attributes.aPhase === phases[i] && phases[i].count === count*samples &&
          !geometry.attributes.position && Object.values(geometry.attributes).every(a => a.version === 0) &&
          material.uniforms.uTime === engine.time && material.uniforms.uDirection.value === (i%2 ? -1 : 1) &&
          laneGroup.children.filter(o => o.isMesh).every(o => o.geometry.parameters.widthSegments === q.segments &&
            o.material.uniforms.uEllipseRadii === material.uniforms.uEllipseRadii);
      });
    }, quality);
    assert.ok(await check());
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('orbital-activity', {detail:{
      actor:'codex',phase:'implementation',taskId:'orbit-0',at:new Date().toISOString(),tool:'Bash'
    }})));
    assert.ok(await page.evaluate(() => orbitalView.engine.activeBundles.get('codex').label.includes('BASH')));
    if (fs.existsSync('/proof')) await page.screenshot({clip:await page.locator('.solar-system').boundingBox(), path:'/proof/parallel-'+quality.tier+'.png',scale:'css'});
    await page.setViewportSize({width:980,height:740});
    await page.waitForTimeout(500);
    assert.ok(await check());
    tasks[0].pilot.status='paused';
    await page.waitForFunction(() => orbitalView.engine.activeBundles.size===1 && orbitalView.engine.activeBundles.has('claude-code'));
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(() => orbitalView.engine.time.value===0);
    if (fs.existsSync('/proof')) await page.screenshot({clip:await page.locator('.solar-system').boundingBox(), path:'/proof/single-'+quality.tier+'.png',scale:'css'});
    tasks[1].pilot.status='paused';
    await page.waitForFunction(() => orbitalView.engine.activeBundles.size===0);
    assert.equal(await page.locator('.webgl-orbits').count(),0);
    assert.deepEqual(errors,[]);
    await page.evaluate(() => orbitalView.dispose());
    assert.equal(await page.locator('#orbital-webgl-layer').count(),0);
    await page.close();
    console.log('WebGL OK ·', quality.tier, '· 2 ×', quality.lanes, 'Bahnen,',
      2*quality.lanes*quality.particlesPerLane, 'Photonen, statische Puffer, Werkzeugwechsel, 5 Tiefenmasken, Resize, Pause und Freigabe');
}
