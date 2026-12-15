const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
(async()=>{
  const browser=await chromium.launch({args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader']});
  try {
    const page=await browser.newPage({viewport:{width:1180,height:800}});
    const errors=[];
    page.on('console',m=>{ if(m.type()==='error')errors.push(m.text()); });
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>{if(/^https?:/.test(req.url())) errors.push('Network access');});
    await page.goto(pathToFileURL('Demo.html').href);
    await page.waitForSelector('nav button',{timeout:8000}).catch(async e=>{throw Error([e,await page.textContent('#note'),...errors].join(' '))});
    assert.equal(await page.locator('.solar-planet.is-active').count(),2);
    assert.equal(await page.locator('.webgl-orbits').count(),1);
    if(require('node:fs').existsSync('/proof'))await page.screenshot({path:'/proof/demo.png'});
    for(const [i,id] of ['chatgpt','claude','codex','claude-code','codex'].entries()){
      await page.locator('nav button').nth(i).click();
      assert.equal(await page.locator('.solar-planet.is-active').getAttribute('data-actor'),id);
    }
    await page.locator('[data-actor=claude]').click();
    assert.equal(await page.textContent('#stage'),'Plan review');
    assert.deepEqual(errors,[]);
    console.log('Offline demo OK · four roles, pause, parallel mode, no network');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
