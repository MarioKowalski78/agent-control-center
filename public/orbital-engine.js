import {clock} from './solar-motion.js';
import * as THREE from './vendor/three.module.js';
import {clock} from './solar-motion.js';

const palettes = {
  codex: ['#38bdf8', '#ffbc49', '#d2f3ff'],
  chatgpt: ['#649aff', '#34d399', '#dbeafe'],
  claude: ['#fb923c', '#facc15', '#ffedd5'],
  'claude-code': ['#ff782b', '#64baff', '#ffe8c9']
};
const highPixelRatio = () => Math.min(window.devicePixelRatio || 1, 1.5);
const additive = { transparent: true, blending: THREE.AdditiveBlending, depthWrite: false };
const vertexShader = `
  varying vec2 vUv;
  varying float vDepth;
  void main() {
    vUv = uv;
    vec4 p = modelViewMatrix * vec4(position, 1.);
    vDepth = -p.z;
    gl_Position = projectionMatrix * p;
  }`;

// One world-space path for the glow, core, text and photon wakes. The centre
// is shifted along the major axis to account for the two different radii.
const laneShader = /* glsl */ `
  uniform float uTime, uLaneIndex, uRoll, uAngleToPlanet;
  uniform vec3 uSunPos, uPlanetPos, uEllipseRadii, uCenter;
  const float TAU = 6.28318530718;
  vec3 lanePoint(float angle) {
    float roll = uRoll + .10*sin(uTime*.55 + uLaneIndex*.8);
    vec3 local = vec3(cos(angle)*uEllipseRadii.x, sin(angle)*uEllipseRadii.y,
                      sin(angle*2. + uLaneIndex*.7)*uEllipseRadii.z);
    float c = cos(roll), s = sin(roll);
    vec3 p = vec3(local.x, local.y*c-local.z*s, local.y*s+local.z*c);
    c = cos(uAngleToPlanet);
    s = sin(uAngleToPlanet);
    vec3 world = vec3(p.x*c-p.y*s, p.x*s+p.y*c, p.z) + uCenter;
    vec2 axis = uPlanetPos.xy-uSunPos.xy;
    float along = dot(world.xy-uSunPos.xy,axis)/max(1.,dot(axis,axis));
    world.z += mix(uSunPos.z,uPlanetPos.z,clamp(along,0.,1.))-uCenter.z;
    float dMin = min(distance(world,uSunPos), distance(world,uPlanetPos));
    float freedom = smoothstep(45.,190.,dMin);
    float breath = 1. + sin(uTime*1.2 + uLaneIndex*.6)*.065;
    float seed = uLaneIndex*1.37;
    float wave = sin(angle*2. + uTime*1.4 + seed);
    vec3 delta = vec3(wave*14., cos(angle*3. - uTime*1.9 + seed*1.7)*18., wave*28.);
    return uCenter + (world-uCenter)*breath + delta*freedom;
  }`;

const ribbonVertexShader = /* glsl */ `${laneShader}
  varying vec2 vUv;
  varying float vDepth;
  void main() {
    vUv = uv;
    float angle = uv.x * TAU;
    vec3 p = lanePoint(angle);
    vec2 tangent = lanePoint(angle+.002).xy - lanePoint(angle-.002).xy;
    p.xy += vec2(-tangent.y,tangent.x) * (position.y/max(length(tangent),.00001));
    vec4 mv = modelViewMatrix * vec4(p,1.);
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;

const gpuParticleVertexShader = /* glsl */ `${laneShader}
  uniform float uSpeed, uDirection, uPointSize;
  attribute float aPhase, diameter, strength;
  varying float head, vAlpha;
  void main() {
    float t = fract(aPhase + uTime*uSpeed*.25*uDirection);
    vec4 mv = modelViewMatrix * vec4(lanePoint(t*TAU),1.);
    head = strength;
    vAlpha = clamp(1.35 - (-mv.z-760.)/520., .25, 1.);
    gl_PointSize = diameter*uPointSize*(900./max(-mv.z,1.));
    gl_Position = projectionMatrix * mv;
  }`;

// Render visible energy first, then blur it at quarter resolution. Compositing
// keeps the empty parts of the canvas transparent above the HTML planets.
function bloom(renderer) {
  const type = renderer.extensions.has('EXT_color_buffer_float') ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const source = new THREE.WebGLRenderTarget(1, 1, { type });
  const soft = new THREE.WebGLRenderTarget(1, 1, { type, depthBuffer: false });
  const uniforms = {
    image: { value: source.texture }, glow: { value: soft.texture },
    labels: { value: Array.from({length: 5}, () => new THREE.Vector3(-5000, -5000, 1)) },
    viewport: {value: new THREE.Vector2()},
    stepUV: { value: new THREE.Vector2() }, intensity: { value: 1 }
  };
  const shader = fragmentShader => new THREE.ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 coord; void main(){coord=uv; gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `varying vec2 coord; uniform sampler2D image, glow;
      uniform vec2 stepUV, viewport; uniform vec3 labels[5]; uniform float intensity;
      void main(){${fragmentShader}}`
  });
  const horizontal = shader(`
    vec3 sum = vec3(0.);
    for(int i=-5; i<=5; ++i) {
      float x=float(i);
      sum += texture2D(image,coord+vec2(stepUV.x*x,0.)).rgb * exp(-x*x*.12);
    }
    gl_FragColor=vec4(sum*.197,1.);
  `);
  const composite = shader(`
    vec3 sum = vec3(0.);
    for(int i=-4; i<=4; ++i) {
      float y=float(i);
      sum += texture2D(glow,coord+vec2(0.,stepUV.y*y)).rgb * exp(-y*y*.18);
    }
    vec3 energy = texture2D(image,coord).rgb + sum*.32;
    // Protect the title and quota text while keeping the front arcs at the limb.
    vec2 px = (coord-.5)*viewport;
    float light = 1.;
    for(int i=0; i<5; ++i) {
      vec2 d = (px-labels[i].xy)/labels[i].z;
      light *= mix(.10, 1., smoothstep(.60,1.04,length(d*vec2(1.,1.4))));
    }
    vec3 col = 1.-exp(-energy*intensity*light);
    float alpha = max(col.r,max(col.g,col.b));
    // col already contains the light contribution. Keep it premultiplied for
    // the macOS window compositor, including the faint edges of the bloom.
    gl_FragColor=vec4(col,alpha);
  `);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), horizontal);
  quad.frustumCulled = false;
  const camera = new THREE.Camera();
  return {
    resize(w, h) {
      const px = renderer.getPixelRatio();
      source.setSize(Math.round(w*px), Math.round(h*px));
      soft.setSize(Math.ceil(w/3), Math.ceil(h/3));
      uniforms.stepUV.value.set(2/w, 2/h);
      uniforms.viewport.value.set(w,h);
    },
    render(scene, view, count, occluders) {
      let i = 0;
      for (const {worldPos, radius} of occluders.values()) {
        if (i===5) break;
        uniforms.labels.value[i++].set(worldPos.x, worldPos.y, radius);
      }
      uniforms.intensity.value = 1.15 / Math.sqrt(count);
      renderer.setRenderTarget(source);
      renderer.render(scene, view);
      renderer.setRenderTarget(soft);
      quad.material = horizontal;
      renderer.render(quad, camera);
      renderer.setRenderTarget(null);
      quad.material = composite;
      renderer.render(quad, camera);
    },
    dispose() {
      for (const object of [source, soft, horizontal, composite, quad.geometry]) object.dispose();
    }
  };
}

export class SciFiOrbitalEngine {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    // Orthographic world units equal CSS pixels, including at the edges of the deck.
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 3000);
    this.camera.position.z = 1000;
    this.renderer = new THREE.WebGLRenderer({ alpha: true, premultipliedAlpha: true, antialias: true });
    this.quality = this.detectPerformanceTier();
    this.renderer.setClearColor(0, 0);
    this.renderer.domElement.id = 'orbital-webgl-layer';
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    this.occluders = new Map();
    this.activeBundles = new Map();
    this.post = bloom(this.renderer);
    this.time = { value: 0 };
    this.initShadersAndTextures();
    container.append(this.renderer.domElement);
  }

  detectPerformanceTier() {
    const gl = this.renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
    const cores = navigator.hardwareConcurrency;
    const eco = /intel|llvmpipe|swiftshader|mesa/i.test(name) || (cores > 0 && cores <= 4);
    return eco
      ? {tier:'eco', pixelRatio:1, lanes:8, segments:96, tubeRadial:4, particlesPerLane:12}
      : {tier:'high', pixelRatio:highPixelRatio(), lanes:14, segments:160, tubeRadial:6, particlesPerLane:18};
  }

  resize(width, height) {
    const ratio = this.quality.tier === 'eco' ? 1 : highPixelRatio();
    this.quality.pixelRatio = ratio;
    if (this.width === width && this.height === height && this.renderer.getPixelRatio() === ratio) return;
    this.width = width;
    this.height = height;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.post.resize(width, height);
    Object.assign(this.camera, {left:-width/2, right:width/2, top:height/2, bottom:-height/2});
    this.camera.updateProjectionMatrix();
  }

  syncCelestialBody(id, x, y, radius, depth = 0) {
    let entry = this.occluders.get(id);
    if (!entry) {
      const radial = this.quality.tubeRadial;
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 12*radial, 8*radial),
        new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true }));
      mesh.renderOrder = -1;
      this.scene.add(mesh);
      entry = { mesh, worldPos: mesh.position };
      this.occluders.set(id, entry);
    }
    entry.worldPos.set(x - this.width/2, this.height/2 - y, depth);
    entry.mesh.scale.setScalar(radius);
    entry.radius = radius;
  }

  initShadersAndTextures() {
    // Weiche runde Glow-Partikel-Textur für Lichtkugeln & Plasma-Funken
    const pCanvas = document.createElement('canvas');
    pCanvas.width = 64;
    pCanvas.height = 64;
    const pCtx = pCanvas.getContext('2d');
    const grad = pCtx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.25, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.6, 'rgba(255, 255, 255, 0.25)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    pCtx.fillStyle = grad;
    pCtx.fillRect(0, 0, 64, 64);
    this.glowSprite = new THREE.CanvasTexture(pCanvas);

    // Hochenergetischer Plasma-Strahl-Shader (mit mehreren überlagerten Lichtwellen)
    this.beamFragmentShader = /* glsl */ `
      uniform float uTime;
      uniform float uSpeed;
      uniform float uDirection;
      uniform vec3 uColorMain;
      uniform vec3 uColorHot;
      uniform float uOpacity;
      uniform float uPhase;

      varying vec2 vUv;
      varying float vDepth;

      void main() {
        float dirTime = uTime * uSpeed * uDirection + uPhase;

        // 3 überlagerte Hochgeschwindigkeits-Lichtimpulse
        float w1 = pow(sin(vUv.x * 12.56637 - dirTime * 4.5) * 0.5 + 0.5, 5.0);
        float w2 = pow(sin(vUv.x * 31.41592 - dirTime * 9.0 + 1.2) * 0.5 + 0.5, 10.0);
        float w3 = pow(sin(vUv.x * 6.28318  - dirTime * 2.2 + 2.4) * 0.5 + 0.5, 2.0);

        float energy = 0.28 + w3 * 0.35 + w1 * 0.9 + w2 * 1.6;
        float depthFade = clamp(1.38 - (vDepth - 760.0) / 520.0, 0.28, 1.35);

        vec3 col = mix(uColorMain, uColorHot, clamp(w1 * 0.6 + w2 * 0.9, 0.0, 1.0));
        gl_FragColor = vec4(col * energy * 2.5, uOpacity * depthFade * smoothstep(0., .45, min(vUv.y, 1.-vUv.y)));
      }
    `;

    // Gestochen scharfer, leuchtender Daten-String-Shader
    this.textFragmentShader = /* glsl */ `
      uniform float uTime;
      uniform float uSpeed;
      uniform float uDirection;
      uniform vec3 uTextColor;
      uniform sampler2D uStringTexture;
      uniform float uPhase;

      varying vec2 vUv;
      varying float vDepth;

      void main() {
        // Reverse both axes on the return arc. Keep motion along the path.
        vec2 gradient = vec2(dFdx(vUv.x), dFdy(vUv.x));
        float dx = gradient.x / max(length(gradient), .00001);
        float u = vUv.x * 2.0 - (uTime * uSpeed * 0.38 * uDirection + uPhase);
        vec2 st = dx < 0. ? vec2(-u,1.-vUv.y) : vec2(u,vUv.y);
        vec4 tex = texture2D(uStringTexture, st);

        // Pulsierendes Aufleuchten einzelner Datenblöcke
        float pulse = 0.75 + 0.45 * sin(vUv.x * 18.849 - uTime * 6.0);
        float depthFade = clamp(1.4 - (vDepth - 760.0) / 500.0, 0.25, 1.3);
        float alpha = tex.a * depthFade * smoothstep(.12,.48,abs(dx));

        if (alpha < 0.04) discard;
        gl_FragColor = vec4(uTextColor * pulse, alpha * .84);
      }
    `;
  }

  createRibbonGeometry(curve, segments, width) {
    const points = curve.getSpacedPoints(segments);
    const positions = [];
    const uvs = [];
    const indices = [];

    for (let i = 0; i <= segments; i++) {
      const p = points[i];
      const tangent = curve.getTangentAt(i / segments).normalize();
      const side = new THREE.Vector3(-tangent.y, tangent.x, 0).normalize().multiplyScalar(width * 0.5);

      positions.push(p.x - side.x, p.y - side.y, p.z);
      positions.push(p.x + side.x, p.y + side.y, p.z);

      uvs.push(i / segments, 0);
      uvs.push(i / segments, 1);

      if (i < segments) {
        const a = i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  createStringTexture(stringsArray) {
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '700 64px "SF Mono", Menlo, monospace';
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = 1;
    ctx.textBaseline = 'middle';

    const block = stringsArray.join('  //  ') + '  //  ';
    const joined = block.repeat(Math.max(1, Math.floor(2000 / ctx.measureText(block).width)));
    ctx.fillText(joined, 20, 64, 2000);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = 8;
    return tex;
  }

  removeBundle(id) {
    const bundle = this.activeBundles.get(id);
    if (!bundle) return;
    this.scene.remove(bundle.rootGroup);
    bundle.rootGroup.traverse(o => {
      o.geometry?.dispose();
      o.material?.dispose();
    });
    bundle.texture.value.dispose();
    this.activeBundles.delete(id);
  }

  activateAgentBundle(agentId, customStrings = [], clearOthers = true) {
    if (clearOthers) for (const id of this.activeBundles.keys()) {
      if (id !== agentId) this.removeBundle(id);
    }
    const sun = this.occluders.get('sun');
    const planet = this.occluders.get(agentId);
    if (!sun || !planet || !Object.hasOwn(palettes, agentId)) return;
    const strings = customStrings?.length ? customStrings : [agentId.toUpperCase(), '101101001', 'SYNC'];
    const label = JSON.stringify(strings);
    const layout = this.renderer.getPixelRatio() + ':' + sun.radius + ',' + planet.radius;
    const old = this.activeBundles.get(agentId);
    if (old?.layout === layout) {
      if (old.label !== label) {
        const previous = old.texture.value;
        old.texture.value = this.createStringTexture(strings);
        old.label = label;
        previous.dispose();
      }
      this.updateBundlePosition(agentId);
      return;
    }
    this.removeBundle(agentId);
    const [main, accent, text] = palettes[agentId];
    const rootGroup = new THREE.Group();
    const diff = planet.worldPos.clone().sub(sun.worldPos);
    const dist = Math.hypot(diff.x,diff.y);
    const arcs = new THREE.Group();
    arcs.position.lerpVectors(sun.worldPos, planet.worldPos, .5);
    arcs.rotation.z = Math.atan2(diff.y, diff.x);
    rootGroup.add(arcs);
    this.scene.add(rootGroup);
    const center = arcs.position.clone();
    const texture = { value: this.createStringTexture(strings) };
    const animatedLanes = [];
    const angle = {value: arcs.rotation.z};
    const laneRadii = [];
    this.activeBundles.set(agentId, {rootGroup, arcs, center, angle, laneRadii, baseDist: dist, animatedLanes, texture, layout, label});
    const {lanes, segments, particlesPerLane: count, pixelRatio} = this.quality;
    const ribbon = (parent, curve, width, lane, fragmentShader, uniforms) => {
      const material = new THREE.ShaderMaterial({
        ...additive, vertexShader: curve ? vertexShader : ribbonVertexShader,
        fragmentShader, side: THREE.DoubleSide,
        uniforms: {uTime: this.time, ...lane, ...uniforms}
      });
      // For closed lanes the shader maps the strip's UVs to the moving ellipse.
      const geometry = curve ? this.createRibbonGeometry(curve, segments, width)
        : new THREE.PlaneGeometry(1, width, segments, 1);
      const mesh = new THREE.Mesh(geometry, material);
      if (!curve) mesh.frustumCulled = false;
      parent.add(mesh);
    };
    const beam = (parent, curve, width, opacity, color, speed, phase, lane) => {
      ribbon(parent, curve, width, lane, this.beamFragmentShader, {
        uSpeed: {value: speed}, uDirection: {value: 1}, uPhase: {value: phase},
        uColorMain: {value: new THREE.Color(color)}, uColorHot: {value: new THREE.Color(color).lerp(new THREE.Color('white'), .26)},
        uOpacity: {value: opacity}
      });
    };

    for (let i=0; i<lanes; i++) {
      const laneGroup = new THREE.Group();
      rootGroup.add(laneGroup);
      const margin = 9 + (i%4)*6;
      const rx = (dist + sun.radius + planet.radius)/2 + margin;
      const ry = (sun.radius + planet.radius) * (.36 + (i%5)*.064);
      const lane = {
        uLaneIndex: {value: i}, uRoll: {value: THREE.MathUtils.degToRad(-75 + 150*i/(lanes-1))},
        uSunPos: {value: sun.worldPos}, uPlanetPos: {value: planet.worldPos},
        uAngleToPlanet: angle, uCenter: {value: center},
        uEllipseRadii: {value: new THREE.Vector3(rx, ry, sun.radius*(.75 + .16*(i%4)))}
      };
      laneRadii.push({radii: lane.uEllipseRadii.value, margin});
      const direction = i%2 ? -1 : 1;
      const speed = (.55 + (i%5)*.18) * direction;
      const color = i%4 === 3 ? accent : main;
      if (i%2 === 0) beam(laneGroup, null, 18, .043, color, speed, i*1.1, lane);
      beam(laneGroup, null, i%2 ? 1.6 : 2.8, i%2 ? .28 : .43, color, speed, i*1.1, lane);
      if (i%2 === 0 && i<12) {
        ribbon(laneGroup, null, 19, lane, this.textFragmentShader, {
          uSpeed: {value: Math.abs(speed)*.72}, uDirection: {value: i%4 ? -1 : 1},
          uPhase: {value: i*.45}, uStringTexture: texture, uTextColor: {value: new THREE.Color(text)}
        });
      }
      // Static attributes, including each wake's signed delay. Only uTime changes.
      const samples = 12;
      const geometry = new THREE.BufferGeometry();
      const phases = new Float32Array(count*samples);
      const strengths = new Float32Array(count*samples);
      const sizes = new Float32Array(count*samples);
      for (let k=0; k<phases.length; k++) {
        const photon = Math.floor(k/samples), tail = k%samples;
        phases[k] = photon/count + i*.073 - direction*tail*.0021;
        strengths[k] = 1 - tail/samples;
        sizes[k] = strengths[k] * (8 + ((i + photon)%5)*1.6);
      }
      geometry.setDrawRange(0, phases.length);
      geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
      geometry.setAttribute('strength', new THREE.BufferAttribute(strengths, 1));
      geometry.setAttribute('diameter', new THREE.BufferAttribute(sizes, 1));
      const material = new THREE.ShaderMaterial({
        ...additive,
        uniforms: { ...lane, uTime: this.time, uSpeed: {value: Math.abs(speed)}, uDirection: {value: direction},
          ink: {value: new THREE.Color(color)}, sprite: {value: this.glowSprite}, uPointSize: {value: pixelRatio} },
        vertexShader: gpuParticleVertexShader,
        fragmentShader: `uniform sampler2D sprite; uniform vec3 ink; varying float head, vAlpha;
          void main(){float a=texture2D(sprite,gl_PointCoord).a;
            gl_FragColor=vec4(mix(ink,vec3(1.),.6*step(.99,head)),a*head*head*.66*vAlpha);}`
      });
      const particles = new THREE.Points(geometry,material);
      particles.frustumCulled = false;
      laneGroup.add(particles);
      animatedLanes.push({laneGroup, count, samples,lane,margin});
    }

    // Open magnetic arcs start and end inside the depth masks.
    for (let i=0; i<5; i++) {
      const bend = (i%2 ? -1 : 1) * sun.radius * (.85 + .21*i);
      const arc = new THREE.CubicBezierCurve3(
        new THREE.Vector3(-dist/2,0,0), new THREE.Vector3(-dist*.36,bend,1.6*sun.radius),
        new THREE.Vector3(dist*.31,-bend*.62,planet.radius), new THREE.Vector3(dist/2,0,0));
      beam(arcs, arc, 12, .056, main, .85+i*.12, i);
      beam(arcs, arc, 1.9, .51, i===2 ? accent : main, .85+i*.12, i);
    }
    this.updateBundlePosition(agentId);
  }

  updateBundlePosition(agentId) {
    const bundle = this.activeBundles.get(agentId);
    const sun = this.occluders.get('sun');
    const planet = this.occluders.get(agentId);
    if (!bundle || !sun || !planet) return;
    const diff = planet.worldPos.clone().sub(sun.worldPos);
    const dist = diff.length();
    if (!dist || !bundle.baseDist) return;
    bundle.arcs.position.lerpVectors(sun.worldPos, planet.worldPos, .5);
    bundle.angle.value = Math.atan2(diff.y, diff.x);
    bundle.arcs.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), diff.clone().normalize());
    bundle.arcs.scale.x = dist / bundle.baseDist;
    bundle.center.copy(bundle.arcs.position).addScaledVector(diff.normalize(), (planet.radius - sun.radius) / 2);
    for (const {radii, margin} of bundle.laneRadii) {
      radii.x = (dist + sun.radius + planet.radius) / 2 + margin;
    }
  }

  follow() {
    const sun = this.occluders.get('sun');
    for(const [id,b] of this.activeBundles){
      const planet=this.occluders.get(id);
      const start=sun.worldPos, end=planet.worldPos;
      const dx=end.x-start.x,dy=end.y-start.y,dz=end.z-start.z;
      const distance=Math.hypot(dx,dy),angle=Math.atan2(dy,dx);
      b.arcs.position.lerpVectors(start,end,.5);
      b.arcs.rotation.set(0,-Math.atan2(dz,distance),angle,'ZYX');
      b.arcs.scale.x=Math.hypot(distance,dz)/b.dist;
      b.center.lerpVectors(start,end,.5+(planet.radius-sun.radius)/(2*distance));
      for(const {lane,margin} of b.animatedLanes){
        lane.uAngleToPlanet.value=angle;
        lane.uEllipseRadii.value.x=(distance+sun.radius+planet.radius)/2+margin;
      }
    }
  }

  update(elapsed = performance.now()/1000) {
    this.follow(); this.time.value = elapsed;
    if (this.activeBundles.size) this.post.render(this.scene,this.camera,this.activeBundles.size,this.occluders);
    else this.renderer.clear();
  }

  dispose() {
    for (const id of this.activeBundles.keys()) this.removeBundle(id);
    for (const {mesh} of this.occluders.values()) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.occluders.clear();
    this.glowSprite.dispose();
    this.post.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

// A single WebGL context survives panel replacements during status polling.
export function mountOrbitalEngine(panel, initial = []) {
  let engine;
  try { engine = new SciFiOrbitalEngine(panel); }
  catch { return null; }
  const motion = clock;
  const canvas = engine.renderer.domElement;
  let frame, last = -Infinity, lost = false, agents = new Map();
  function draw(now) {
    frame = undefined;
    if (lost || !panel.isConnected || document.hidden) return;
    if (now-last >= 1000/36) {
      engine.update(motion.matches ? 0 : clock.time(now));
      last = now;
    }
    if (agents.size && !motion.stopped) frame = requestAnimationFrame(draw);
  }
  function sync() {
    cancelAnimationFrame(frame);
    if (!panel.isConnected || lost) return;
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    engine.resize(bounds.width, bounds.height);
    for (const body of panel.querySelectorAll('.solar-sun,.solar-planet')) {
      const r = body.getBoundingClientRect();
      engine.syncCelestialBody(body.dataset.actor || 'sun', r.left-bounds.left+r.width/2,
        r.top-bounds.top+r.height/2, Math.min(r.width,r.height)/2, Number(body.dataset.orbitDepth)||0);
    }
    for (const id of engine.activeBundles.keys()) if (!agents.has(id)) engine.removeBundle(id);
    for (const [activeModel, liveStrings] of agents) {
      engine.activateAgentBundle(activeModel, liveStrings, false);
    }
    panel.classList.toggle('webgl-orbits', engine.activeBundles.size > 0);
    last = -Infinity;
    draw(performance.now());
  }
  function setAgents(next) {
    agents = typeof next === 'string' ? new Map([[next, [next.toUpperCase()]]]) : new Map(next);
    sync();
  }
  const observer = new ResizeObserver(sync);
  observer.observe(panel);
  const listeners = new AbortController();
  const options = {signal:listeners.signal};
  window.addEventListener('solar-speed-change',sync,options);
  window.addEventListener('solar-frame',()=>{
    if(!panel.isConnected)return;
    const bounds=canvas.getBoundingClientRect();
    for(const body of panel.querySelectorAll('.solar-sun,.solar-planet')){
      const target=engine.occluders.get(body.dataset.actor||'sun');
      if(!target)continue;
      const r=body.getBoundingClientRect();
      target.worldPos.set(r.left-bounds.left+r.width/2-engine.width/2,
        engine.height/2-(r.top-bounds.top+r.height/2),Number(body.dataset.orbitDepth)||0);
    }
    for (const id of engine.activeBundles.keys()) engine.updateBundlePosition(id);
  },options);
  motion.addEventListener('change', sync, options);
  window.addEventListener('resize', sync, options);
  document.addEventListener('visibilitychange', sync, options);
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    lost = true;
    panel.classList.remove('webgl-orbits');
    panel.dispatchEvent(new Event('orbital-fallback'));
  }, options);
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false;
    sync();
    panel.dispatchEvent(new Event('orbital-restored'));
  }, options);
  setAgents(initial);
  return {
    engine, setAgents,
    attach(next, active) {
      observer.disconnect();
      panel = next;
      next.append(canvas);
      observer.observe(next);
      setAgents(active);
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      listeners.abort();
      panel.classList.remove('webgl-orbits');
      engine.dispose();
    }
  };
}
