import {clock} from './solar-motion.js';
const worlds = {
  sun: { file: 'sun', seconds: 55, initial: .47, latitude: 8, solar: true },
  moon: { file: 'moon', seconds: 46, initial: .48, latitude: 10, singleLayer: true },
  chatgpt: { file: 'earth_daymap', seconds: 42, initial: .27, latitude: 14 },
  codex: { file: 'jupiter', seconds: 30, initial: .45, latitude: -8 },
  claude: { file: 'mars', seconds: 50, initial: .30, latitude: 10 },
  'claude-code': { file: 'venus_surface', seconds: -66, initial: .61, latitude: -8 }
};

const size = 160;
const tau = 2 * Math.PI;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const sources = new Map();
let displayed = [];
let animationFrame;
let lastFrame = -Infinity;

function loadSource(world) {
  let promise = sources.get(world.file);
  if (!promise) {
    promise = (async () => {
      const photo = new Image();
      photo.src = `/assets/map-${world.file}.jpg`;
      await photo.decode();
      const map = document.createElement('canvas');
      map.width = photo.naturalWidth;
      map.height = photo.naturalHeight;
      const ctx = map.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(photo, 0, 0);
      return { data: ctx.getImageData(0, 0, map.width, map.height).data, width: map.width, height: map.height };
    })();
    sources.set(world.file, promise);
  }
  return promise;
}

function createProjection(world, map) {
  const globe = document.createElement('canvas');
  globe.width = globe.height = size;
  const ctx = globe.getContext('2d');
  const output = ctx.createImageData(size, size);
  const look = world.latitude * Math.PI / 180;
  const points = [];
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const x = (2 * col + 1) / size - 1;
      const y = 1 - (2 * row + 1) / size;
      const distance = Math.hypot(x, y);
      if (distance >= 1) continue;
      const z = Math.sqrt(1 - distance ** 2);
      const vertical = y * Math.cos(look) + z * Math.sin(look);
      const longitudinal = z * Math.cos(look) - y * Math.sin(look);
      const longitude = Math.atan2(x, longitudinal) / tau + .5;
      const latitude = .5 - Math.asin(Math.max(-1, Math.min(1, vertical))) / Math.PI;
      const light = world.solar ? .72 + .28 * z : .49 + .51 * Math.max(0, -.38 * x + .24 * y + .89 * z);
      const out = (row * size + col) * 4;
      points.push({ out, light, col: longitude * map.width, row: Math.min(map.height - 1, Math.floor(latitude * map.height)) * map.width });
      output.data[out + 3] = 255 * Math.min(1, (1 - distance) * size / 2);
    }
  }
  return { globe, ctx, output, points, map };
}

function drawWorld(scene, seconds) {
  const { world, layers, projection } = scene;
  const { globe, ctx, output, points, map } = projection;
  const duration = Math.abs(world.seconds);
  // Keep surface rotation slower than the orbital clock, including the moon.
  const spinTime = world.solar ? seconds : world.singleLayer ? seconds / 3 : seconds / 9;
  const rotation = world.initial + (spinTime % duration) / world.seconds;
  const shift = (rotation - Math.floor(rotation)) * map.width;
  const image = map.data;
  const data = output.data;
  for (const point of points) {
    const u = (point.col + shift) % map.width;
    const left = Math.floor(u);
    const weight = u - left;
    const first = 4 * (point.row + left);
    const second = 4 * (point.row + (left + 1) % map.width);
    for (let c = 0; c < 3; c++) {
      data[point.out + c] = (image[first + c] * (1 - weight) + image[second + c] * weight) * point.light;
    }
  }
  ctx.putImageData(output, 0, 0);
  for (const layer of layers) {
    layer.clearRect(0, 0, size, size);
    layer.drawImage(globe, 0, 0);
  }
}

function tick(timestamp) {
  animationFrame = undefined;
  if (!displayed.length) return;
  if (timestamp - lastFrame >= 1000 / 24) {
    const seconds = reducedMotion.matches ? 0 : clock.time(timestamp);
    for (const scene of displayed) if (scene.projection) drawWorld(scene, seconds);
    lastFrame = timestamp;
  }
  if (!clock.stopped) animationFrame = requestAnimationFrame(tick);
}

function requestTick() {
  if (animationFrame === undefined) animationFrame = requestAnimationFrame(tick);
}
window.addEventListener('solar-speed-change', () => { lastFrame = -Infinity; requestTick(); });

export function mountRotatingSurfaces(panel, moon) {
  displayed = displayed.filter(scene => scene.body === moon && moon?.isConnected);
  const bodies = [...panel.querySelectorAll('.solar-sun, .solar-planet')];
  if (moon?.isConnected && !displayed.length) bodies.push(moon);
  for (const body of bodies) {
    const world = worlds[body.dataset.actor || 'sun'];
    const names = world.solar ? ['astro-surface-sun'] : world.singleLayer ? ['astro-surface-moon'] : ['astro-surface-dim', 'astro-surface-quota'];
    const layers = names.map(name => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.className = `astro-surface ${name}`;
      canvas.setAttribute('aria-hidden', 'true');
      body.prepend(canvas);
      return canvas.getContext('2d');
    });
    if (layers.some(layer => !layer)) continue;
    const scene = { body, world, layers };
    displayed.push(scene);
    loadSource(world).then(map => {
      if (!body.isConnected) return;
      world.projection ??= createProjection(world, map);
      scene.projection = world.projection;
      drawWorld(scene, reducedMotion.matches ? 0 : clock.time());
      body.classList.add('is-rotating');
      requestTick();
    }).catch(() => { /* The original planet image remains visible. */ });
  }
}
