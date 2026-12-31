/* ==========================================================================
   CONTRIBUTION OBBY
   A Roblox-style obby through a photorealistic canyon that is generated live
   from a GitHub user's contribution graph. Every day = a platform, every week
   = a checkpoint. Level = height + material, busy days = coins + kill-bars.
   Everything (textures, normal maps, sky, audio) is procedural — no assets.
   ========================================================================== */
(function () {
'use strict';

/* ------------------------------ helpers ------------------------------ */
const $ = id => document.getElementById(id);
const clamp = (x, a, b) => x < a ? a : (x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));
const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function fmtTime(t) {
  const m = Math.floor(t / 60), s = t - m * 60;
  return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
}
function angLerp(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/* ------------------------------ noise ------------------------------ */
function ihash(x, y, seed) {
  let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = n ^ (n >>> 16);
  return (n >>> 0) / 4294967296;
}
function vnoise(x, y, per, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % per) + per) % per, x1 = (x0 + 1) % per;
  const y0 = ((yi % per) + per) % per, y1 = (y0 + 1) % per;
  const a = ihash(x0, y0, seed), b = ihash(x1, y0, seed), c = ihash(x0, y1, seed), d = ihash(x1, y1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, per, oct, seed) {
  let sum = 0, amp = 0.5, norm = 0, f = 1;
  for (let o = 0; o < oct; o++) {
    sum += amp * vnoise(x * f, y * f, per * f, seed + o * 17);
    norm += amp; amp *= 0.5; f *= 2;
  }
  return sum / norm;
}
function worley(u, v, scale, seed) {
  const x = u * scale, y = v * scale;
  const xi = Math.floor(x), yi = Math.floor(y);
  let f1 = 9, f2 = 9;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = xi + i, cy = yi + j;
      const wx = ((cx % scale) + scale) % scale, wy = ((cy % scale) + scale) % scale;
      const px = cx + ihash(wx, wy, seed), py = cy + ihash(wx, wy, seed + 7);
      const dx = px - x, dy = py - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
  }
  return [f1, f2];
}

/* ------------------------------ constants ------------------------------ */
const SP = 4.6;                 // platform spacing (m)
const LV_TOP = [0, 0.45, 0.9, 1.35, 1.8];
const LV_HALF = [0.80, 1.08, 1.36, 1.64, 1.92];
const GRAV = 34, JUMP_V = 12.0, RUN = 5.6, ACC_G = 62, ACC_A = 30, FRICTION = 14;
const PR = 0.40, PH = 2.0;
const LAVA_Y = -10.5;
const SUN_DIR = new THREE.Vector3(-0.50, 0.40, 0.77).normalize();
const MAP_COLORS = ['#454b55', '#c9a26b', '#6fae5a', '#c9793f', '#ffd166'];

/* ------------------------------ state ------------------------------ */
let renderer = null, scene = null, camera = null, sun = null, hemi = null, skyMesh = null, skyMat = null;
let MAX_ANISO = 4, elapsed = 0, lastT = 0, acc = 0, toastT = 0, goT = 0;
let assetsReady = false, buildQueue = Promise.resolve();
let defaultData = null, defaultDataPromise = null;
let audioCtx = null, audioMaster = null, audioMuted = false, ambientNodes = null;

const MAT = {}, TEX = {};
const world = { levelGroup: null, terrainGroup: null, data: null, W: 0, N: 0, x0: 0, xLast: 0, z0: 0, zLast: 0, grid: null, lastMapCell: -1 };
const boxes = [], platforms = [], checkpoints = [], coins = [], hazards = [], beams = [];
const state = { mode: 'menu', time: 0, cpIdx: 0, cpTotal: 0, coins: 0, coinsTotal: 0, falls: 0, maxIndex: 0, countdown: 0, won: false, lastUnlock: 0 };
const keys = {};
const touch = { mx: 0, my: 0, joyId: null, joyCx: 0, joyCy: 0, camId: null, camX: 0, camY: 0 };
const cam = { yaw: Math.PI / 2, pitch: 0.26, dist: 7.8, tx: 0, ty: 0, tz: 0, ready: false };
const player = {
  pos: new THREE.Vector3(), vel: new THREE.Vector3(), grounded: false, groundBox: null,
  coyote: 0, jumpBuf: 0, facing: Math.PI / 2, animPhase: 0, jumpCut: false
};
let playerGroup = null, bodyParts = null, blobShadow = null;
const fx = { N: 360, pos: null, vel: null, life: null, max: null, col: null, next: 0, geo: null, mat: null, points: null };
const embers = { N: 220, pts: null, data: null };
const dust = { N: 140, pts: null, data: null };
let lavaMesh = null, lavaTex = null, lavaMat = null;

/* ======================================================================
   TEXTURES
   ====================================================================== */
function canvas2d(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h || w; return c; }

function texFromFields(size, fn, nStrength, repeat) {
  const ca = canvas2d(size), cn = canvas2d(size), cr = canvas2d(size);
  const ga = ca.getContext('2d'), gn = cn.getContext('2d'), gr = cr.getContext('2d');
  const A = ga.createImageData(size, size), N = gn.createImageData(size, size), R = gr.createImageData(size, size);
  const H = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const o = fn(x / size, v);
      const i = y * size + x, k = i * 4;
      A.data[k] = clamp(o[0], 0, 1) * 255; A.data[k + 1] = clamp(o[1], 0, 1) * 255; A.data[k + 2] = clamp(o[2], 0, 1) * 255; A.data[k + 3] = 255;
      const rg = clamp(o[4], 0, 1) * 255;
      R.data[k] = R.data[k + 1] = R.data[k + 2] = rg; R.data[k + 3] = 255;
      H[i] = o[3];
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x, k = i * 4;
      const xl = (x - 1 + size) % size, xr = (x + 1) % size, yu = (y - 1 + size) % size, yd = (y + 1) % size;
      const dx = (H[y * size + xr] - H[y * size + xl]) * nStrength;
      const dy = (H[yd * size + x] - H[yu * size + x]) * nStrength;
      let nx = -dx, ny = dy, nz = 1;
      const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= l; ny *= l; nz *= l;
      N.data[k] = (nx * 0.5 + 0.5) * 255; N.data[k + 1] = (ny * 0.5 + 0.5) * 255; N.data[k + 2] = (nz * 0.5 + 0.5) * 255; N.data[k + 3] = 255;
    }
  }
  ga.putImageData(A, 0, 0); gn.putImageData(N, 0, 0); gr.putImageData(R, 0, 0);
  const mk = (cv, srgb) => {
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.encoding = srgb ? THREE.sRGBEncoding : THREE.LinearEncoding;
    t.anisotropy = MAX_ANISO;
    if (repeat) t.repeat.set(repeat, repeat);
    return t;
  };
  return { map: mk(ca, true), normalMap: mk(cn, false), roughnessMap: mk(cr, false) };
}

function stdMat(maps, o) {
  o = o || {};
  const m = new THREE.MeshStandardMaterial({
    map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.roughnessMap,
    metalness: o.metalness != null ? o.metalness : 0, roughness: 1,
    color: o.color != null ? o.color : 0xffffff,
    emissive: o.emissive != null ? o.emissive : 0x000000,
    emissiveIntensity: o.emissiveIntensity != null ? o.emissiveIntensity : 0,
    envMapIntensity: o.envMapIntensity != null ? o.envMapIntensity : 0.85
  });
  const ns = o.normalScale != null ? o.normalScale : 1;
  m.normalScale.set(ns, ns);
  return m;
}
function cloneMaps(maps, rx, ry) {
  const out = {};
  for (const k of ['map', 'normalMap', 'roughnessMap']) {
    const t = maps[k].clone();
    t.needsUpdate = true;
    t.repeat.set(rx, ry);
    out[k] = t;
  }
  return out;
}

/* individual procedural materials (returned pixel fields: [r,g,b,height,rough]) */
function fieldBasalt(u, v) {
  const n1 = fbm(u, v, 4, 5, 11), n2 = fbm(u, v, 16, 3, 29);
  const ridge = Math.abs(fbm(u, v, 3, 4, 47) - 0.5);
  const crack = 1 - smoothstep(0.0, 0.03, ridge);
  const h = n1 * 0.5 + n2 * 0.24 - crack * 0.5;
  const s = 0.22 + 0.22 * n1 + 0.07 * n2 - crack * 0.1;
  return [s * 0.92, s * 0.97, s * 1.08, h, 0.84 - n2 * 0.1 + crack * 0.1];
}
function fieldSandstone(u, v) {
  const wob = fbm(u, v, 4, 3, 71);
  const strata = 0.5 + 0.5 * Math.sin((v * 6 + wob * 1.7) * Math.PI * 2);
  const fine = fbm(u, v, 18, 3, 73);
  const k = 0.62 + 0.34 * strata + 0.14 * fine;
  return [0.82 * k, 0.66 * k, 0.44 * k, strata * 0.5 + fine * 0.3, 0.82 + 0.1 * (1 - strata)];
}
function fieldMoss(u, v) {
  const rock = fbm(u, v, 5, 5, 81), fine = fbm(u, v, 20, 3, 83);
  const mask = smoothstep(0.46, 0.62, fbm(u, v, 3, 4, 85) + fine * 0.16);
  const rk = 0.30 + 0.22 * rock, mg = 0.52 + 0.55 * fine;
  return [
    lerp(rk * 1.02, 0.19 * mg, mask), lerp(rk * 0.98, 0.36 * mg, mask), lerp(rk * 0.90, 0.13 * mg, mask),
    rock * 0.5 + fine * 0.2 + mask * 0.25, 0.9
  ];
}
function fieldCopper(u, v) {
  const n = fbm(u, v, 5, 4, 91), n2 = fbm(u, v, 20, 3, 93);
  const pat = smoothstep(0.50, 0.68, fbm(u, v, 3, 4, 95));
  const k = 0.78 + 0.36 * n;
  const cr = 0.80 * k, cg = 0.43 * k, cb = 0.22 * k;
  const pk = 0.72 + 0.5 * n2;
  return [
    lerp(cr, 0.21 * pk, pat * 0.85), lerp(cg, 0.52 * pk, pat * 0.85), lerp(cb, 0.44 * pk, pat * 0.85),
    n * 0.4 + pat * 0.12, 0.30 + pat * 0.38 + n2 * 0.08
  ];
}
function fieldGold(u, v) {
  const n = fbm(u, v, 5, 4, 111), n2 = fbm(u, v, 22, 2, 113);
  const g = 0.80 + 0.18 * n + 0.06 * n2;
  return [g, g * 0.74, g * 0.28, n * 0.3, 0.15 + 0.12 * n2];
}
function fieldConcrete(u, v) {
  const n = fbm(u, v, 4, 4, 121), n2 = fbm(u, v, 14, 3, 123);
  const stain = smoothstep(0.55, 0.78, fbm(u, v, 2, 3, 127));
  const g = 0.56 + 0.16 * n - 0.09 * stain + 0.05 * n2;
  return [g, g * 0.97, g * 0.92, n * 0.4 + n2 * 0.25, 0.86];
}
function fieldRock(u, v) {
  const wob = fbm(u, v, 4, 4, 131);
  const strata = 0.5 + 0.5 * Math.sin((v * 5 + wob * 2.2) * Math.PI * 2);
  const n = fbm(u, v, 6, 5, 133), fine = fbm(u, v, 18, 3, 137);
  const k = (0.62 + 0.5 * n) * (0.86 + 0.22 * fine);
  const t = 0.3 + 0.55 * strata;
  return [lerp(0.42, 0.66, t) * k, lerp(0.25, 0.40, t) * k, lerp(0.17, 0.26, t) * k, strata * 0.45 + n * 0.5 + fine * 0.2, 0.92];
}
function fieldLava(u, v) {
  const w = worley(u, v, 7, 141);
  const edge = w[1] - w[0];
  const glow = 1 - smoothstep(0.0, 0.17, edge);
  const n = fbm(u, v, 6, 4, 143);
  const crust = 0.05 + 0.09 * n;
  const hot = Math.pow(glow, 1.5);
  return [
    crust * 0.95 + hot * 1.0,
    crust * 0.42 + hot * 0.52 * (0.55 + 0.7 * glow),
    crust * 0.28 + hot * 0.12 * glow * glow,
    glow, 1
  ];
}

function radialTex(size, stops) {
  const c = canvas2d(size), g = c.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const s of stops) gr.addColorStop(s[0], s[1]);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.encoding = THREE.sRGBEncoding;
  return t;
}

async function buildMaterials(progress) {
  const step = async (p, label) => { progress(0.06 + p * 0.50, label); await nextFrame(); };

  await step(0.00, 'Carving basalt…');
  const basaltMaps = texFromFields(512, fieldBasalt, 11);
  MAT.basalt = stdMat(basaltMaps, { metalness: 0.06, normalScale: 1.35 });
  const b2 = MAT.basalt.clone(); b2.color.setHex(0xd9c6b2); MAT.basaltWarm = b2;

  await step(0.13, 'Laying sandstone strata…');
  const sandMaps = texFromFields(512, fieldSandstone, 8);
  MAT.sandstone = stdMat(sandMaps, { metalness: 0.0, normalScale: 1.15 });
  const s2 = MAT.sandstone.clone(); s2.color.setHex(0xf1e3cf); MAT.sandstoneB = s2;

  await step(0.26, 'Growing moss on old stone…');
  const mossMaps = texFromFields(512, fieldMoss, 9);
  MAT.moss = stdMat(mossMaps, { metalness: 0.0, normalScale: 1.25 });
  const m2 = MAT.moss.clone(); m2.color.setHex(0xe2ead9); MAT.mossB = m2;

  await step(0.39, 'Oxidising copper…');
  const cuMaps = texFromFields(512, fieldCopper, 7);
  MAT.copper = stdMat(cuMaps, { metalness: 0.88, normalScale: 1.0, envMapIntensity: 1.0 });
  const c2 = MAT.copper.clone(); c2.color.setHex(0xf0e2d2); MAT.copperB = c2;

  await step(0.50, 'Polishing gold…');
  const goldMaps = texFromFields(512, fieldGold, 5);
  MAT.gold = stdMat(goldMaps, { metalness: 1.0, normalScale: 0.8, emissive: 0x3a2400, emissiveIntensity: 0.55, envMapIntensity: 1.25 });
  const g2 = MAT.gold.clone(); g2.color.setHex(0xfff2d8); MAT.goldB = g2;

  await step(0.61, 'Pouring concrete…');
  const concMaps = texFromFields(256, fieldConcrete, 8);
  MAT.concrete = stdMat(concMaps, { metalness: 0.0, normalScale: 1.0 });
  MAT.concreteBig = stdMat(cloneMaps(concMaps, 3, 3), { metalness: 0.0, normalScale: 1.0 });
  MAT.concreteDark = stdMat(cloneMaps(concMaps, 2, 2), { metalness: 0.2, normalScale: 1.0, color: 0x6f6a66 });

  await step(0.72, 'Weathering canyon rock…');
  const rockMaps = texFromFields(512, fieldRock, 10);
  MAT.rock = stdMat(cloneMaps(rockMaps, 2, 3), { metalness: 0.0, normalScale: 1.4 });
  MAT.rockNear = stdMat(cloneMaps(rockMaps, 1.5, 2), { metalness: 0.0, normalScale: 1.4, color: 0xc8b8a8 });
  MAT.rockFar = stdMat(cloneMaps(rockMaps, 1, 1), { metalness: 0.0, normalScale: 0.8, color: 0x9c8f8c });
  MAT.rockTex = rockMaps;

  await step(0.85, 'Letting the lava glow…');
  const lavaMaps = texFromFields(512, fieldLava, 6);
  TEX.lava = lavaMaps.map;
  TEX.lava.wrapS = TEX.lava.wrapT = THREE.RepeatWrapping;
  TEX.lava.repeat.set(46, 28);

  await step(0.94, 'Painting faces and flags…');
  TEX.glow = radialTex(128, [[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,255,255,.55)'], [0.6, 'rgba(255,255,255,.12)'], [1, 'rgba(255,255,255,0)']]);
  TEX.blob = radialTex(128, [[0, 'rgba(0,0,0,.72)'], [0.55, 'rgba(0,0,0,.45)'], [1, 'rgba(0,0,0,0)']]);
  TEX.face = makeFaceTex();
  TEX.flag = makeFlagTex();
  TEX.beam = makeBeamTex();
  TEX.start = makeBannerTex('START', '#ffd98a', '#ffb347');
  TEX.finish = makeBannerTex('FINISH', '#fff3c4', '#ffd166');
  progress(0.58, 'Textures ready');
}

function makeFaceTex() {
  const c = canvas2d(128), g = c.getContext('2d');
  g.fillStyle = '#f7cf3a'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = 'rgba(255,255,255,.10)'; g.fillRect(0, 0, 128, 26);
  g.fillStyle = '#16110c';
  g.beginPath(); g.ellipse(42, 52, 8.5, 13, 0, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.ellipse(86, 52, 8.5, 13, 0, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#16110c'; g.lineWidth = 7.5; g.lineCap = 'round';
  g.beginPath(); g.moveTo(36, 82); g.quadraticCurveTo(64, 106, 92, 82); g.stroke();
  const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; return t;
}
function makeFlagTex() {
  const c = canvas2d(128, 96), g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 128, 96);
  g.fillStyle = 'rgba(0,0,0,.14)'; g.fillRect(0, 0, 128, 8); g.fillRect(0, 88, 128, 8); g.fillRect(0, 0, 6, 96);
  g.fillStyle = 'rgba(0,0,0,.34)';
  g.beginPath(); g.moveTo(52, 24); g.lineTo(88, 48); g.lineTo(52, 72); g.lineTo(62, 48); g.closePath(); g.fill();
  const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; return t;
}
function makeBeamTex() {
  const c = canvas2d(32, 256), g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 256, 0, 0);
  gr.addColorStop(0, 'rgba(255,255,255,0)');
  gr.addColorStop(0.18, 'rgba(255,255,255,.75)');
  gr.addColorStop(0.55, 'rgba(255,255,255,.28)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 32, 256);
  const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; return t;
}
function makeBannerTex(text, fg, border) {
  const c = canvas2d(512, 128), g = c.getContext('2d');
  g.fillStyle = '#140e09'; g.fillRect(0, 0, 512, 128);
  g.strokeStyle = border; g.lineWidth = 7; g.strokeRect(7, 7, 498, 114);
  g.fillStyle = fg; g.font = '900 72px "Segoe UI", Arial, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 256, 70);
  const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; t.anisotropy = MAX_ANISO; return t;
}

/* ======================================================================
   RENDERER / SKY / ENVIRONMENT
   ====================================================================== */
const SKY_VERT = `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_Position.z = gl_Position.w;
}`;
const SKY_FRAG = `
precision highp float;
uniform vec3 sunDir;
uniform float time;
varying vec3 vDir;
float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise2(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm2d(vec2 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * noise2(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
void main() {
  vec3 d = normalize(vDir);
  vec3 sd = normalize(sunDir);
  float h = d.y;
  vec3 zen = vec3(0.045, 0.13, 0.38);
  vec3 mid = vec3(0.26, 0.44, 0.78);
  vec3 hor = vec3(0.92, 0.60, 0.38);
  vec3 col = mix(hor, mid, smoothstep(0.0, 0.13, h));
  col = mix(col, zen, smoothstep(0.12, 0.72, h));
  col = mix(col, vec3(0.20, 0.11, 0.09), smoothstep(0.0, -0.22, h));
  float sdot = max(dot(d, sd), 0.0);
  col += vec3(1.0, 0.58, 0.26) * pow(sdot, 6.0) * 0.42;
  col += vec3(1.0, 0.80, 0.55) * pow(sdot, 48.0) * 0.85;
  col += vec3(1.0, 0.95, 0.85) * smoothstep(0.9990, 0.9996, sdot) * 6.0;
  if (h > 0.015) {
    vec2 uv = d.xz / (h + 0.16) * 1.35;
    uv += vec2(time * 0.006, time * 0.002);
    float c = fbm2d(uv + fbm2d(uv * 0.6 + 3.0) * 0.6);
    float cov = smoothstep(0.48, 0.78, c) * smoothstep(0.015, 0.14, h);
    vec3 lit = mix(vec3(0.62, 0.64, 0.72), vec3(1.30, 1.00, 0.78), clamp(pow(sdot, 3.0) * 0.9 + 0.3, 0.0, 1.0));
    col = mix(col, lit, cov * 0.92);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <encodings_fragment>
}`;

function initRenderer() {
  const canvas = $('gl');
  renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  MAX_ANISO = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xc9a78d, 70, 330);
  camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 1500);
  camera.position.set(-134, 15, -38);
  camera.lookAt(0, 5, -8);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });
}

function buildSkyAndEnv() {
  skyMat = new THREE.ShaderMaterial({
    uniforms: { sunDir: { value: SUN_DIR.clone() }, time: { value: 0 } },
    vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
    side: THREE.BackSide, depthWrite: false, fog: false
  });
  skyMesh = new THREE.Mesh(new THREE.SphereGeometry(600, 48, 24), skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -10;
  scene.add(skyMesh);

  // image-based lighting from the same sky
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMat));
    const rt = pmrem.fromScene(envScene, 0.04, 0.1, 200);
    scene.environment = rt.texture;
    pmrem.dispose();
  } catch (e) { /* env map is a bonus; the game works without it */ }

  // sun glow sprite
  const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: TEX.glow, color: 0xffd9a0, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.85, depthWrite: false, fog: false
  }));
  sunSprite.scale.set(190, 190, 1);
  sunSprite.position.copy(SUN_DIR).multiplyScalar(520);
  scene.add(sunSprite);
}

function buildLights() {
  hemi = new THREE.HemisphereLight(0xa6c2f0, 0x7a5636, 0.55);
  scene.add(hemi);
  sun = new THREE.DirectionalLight(0xfff0d8, 3.0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -44; sun.shadow.camera.right = 44;
  sun.shadow.camera.top = 44; sun.shadow.camera.bottom = -44;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 320;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.035;
  scene.add(sun);
  scene.add(sun.target);
  sun.position.copy(SUN_DIR).multiplyScalar(130);
}

function buildLava() {
  lavaMat = new THREE.MeshBasicMaterial({ map: TEX.lava, fog: true });
  lavaMesh = new THREE.Mesh(new THREE.PlaneGeometry(1500, 900, 1, 1), lavaMat);
  lavaMesh.rotation.x = -Math.PI / 2;
  lavaMesh.position.y = LAVA_Y;
  scene.add(lavaMesh);

  // warm under-glow plane just above the lava to fake volumetric haze
  const glowMat = new THREE.MeshBasicMaterial({
    map: TEX.glow, color: 0xff7a22, transparent: true, opacity: 0.16,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: true
  });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(1500, 900, 1, 1), glowMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = LAVA_Y + 0.6;
  glow.renderOrder = 1;
  scene.add(glow);
}

/* ======================================================================
   PLAYER
   ====================================================================== */
function buildPlayer() {
  playerGroup = new THREE.Group();
  const mkPlastic = (hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.42, metalness: 0.0, envMapIntensity: 0.7 });
  const skin = mkPlastic(0xf7cf3a), shirt = mkPlastic(0x2f6fd6), pants = mkPlastic(0x3fa34d);
  const faceMat = new THREE.MeshStandardMaterial({ map: TEX.face, roughness: 0.45, metalness: 0.0, envMapIntensity: 0.6 });

  const box = (w, h, d, mat, cast) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.castShadow = true; m.receiveShadow = false;
    return m;
  };

  // torso 0.78 .. 1.58
  const torso = box(0.86, 0.80, 0.44, shirt);
  torso.position.y = 1.18;
  playerGroup.add(torso);

  // head 1.58 .. 2.14 with face on +Z
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.56, 0.56), [skin, skin, skin, skin, faceMat, skin]);
  head.position.y = 1.86; head.castShadow = true;
  playerGroup.add(head);

  const mkLimb = (w, h, d, mat, px, py) => {
    const pivot = new THREE.Group();
    pivot.position.set(px, py, 0);
    const m = box(w, h, d, mat);
    m.position.y = -h / 2;
    pivot.add(m);
    playerGroup.add(pivot);
    return pivot;
  };
  const legL = mkLimb(0.34, 0.78, 0.36, pants, -0.21, 0.78);
  const legR = mkLimb(0.34, 0.78, 0.36, pants, 0.21, 0.78);
  const armL = mkLimb(0.27, 0.78, 0.30, skin, -0.585, 1.54);
  const armR = mkLimb(0.27, 0.78, 0.30, skin, 0.585, 1.54);

  bodyParts = { legL: legL, legR: legR, armL: armL, armR: armR, head: head, torso: torso };
  playerGroup.visible = false;
  scene.add(playerGroup);

  // blob shadow for precise landings
  const bsMat = new THREE.MeshBasicMaterial({
    map: TEX.blob, transparent: true, opacity: 0.55, depthWrite: false, color: 0x000000,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, fog: false
  });
  blobShadow = new THREE.Mesh(new THREE.PlaneGeometry(1.35, 1.35), bsMat);
  blobShadow.rotation.x = -Math.PI / 2;
  blobShadow.renderOrder = 3;
  blobShadow.visible = false;
  scene.add(blobShadow);
}

/* ======================================================================
   PARTICLES
   ====================================================================== */
function buildFx() {
  // burst particles
  fx.pos = new Float32Array(fx.N * 3); fx.vel = new Float32Array(fx.N * 3);
  fx.life = new Float32Array(fx.N); fx.max = new Float32Array(fx.N); fx.col = new Float32Array(fx.N * 3);
  for (let i = 0; i < fx.N; i++) fx.pos[i * 3 + 1] = -999;
  fx.geo = new THREE.BufferGeometry();
  fx.geo.setAttribute('position', new THREE.BufferAttribute(fx.pos, 3));
  fx.geo.setAttribute('color', new THREE.BufferAttribute(fx.col, 3));
  fx.mat = new THREE.PointsMaterial({
    size: 0.42, map: TEX.glow, vertexColors: true, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, sizeAttenuation: true, opacity: 0.95, fog: false
  });
  fx.points = new THREE.Points(fx.geo, fx.mat);
  fx.points.frustumCulled = false;
  scene.add(fx.points);

  // embers rising from the lava
  const ep = new Float32Array(embers.N * 3), ec = new Float32Array(embers.N * 3);
  embers.data = new Array(embers.N);
  for (let i = 0; i < embers.N; i++) {
    embers.data[i] = { x: 0, y: 0, z: 0, vy: 0, ph: 0, live: false };
    ec[i * 3] = 1.0; ec[i * 3 + 1] = 0.42; ec[i * 3 + 2] = 0.10;
  }
  const eg = new THREE.BufferGeometry();
  eg.setAttribute('position', new THREE.BufferAttribute(ep, 3));
  eg.setAttribute('color', new THREE.BufferAttribute(ec, 3));
  embers.pts = new THREE.Points(eg, new THREE.PointsMaterial({
    size: 0.32, map: TEX.glow, vertexColors: true, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, sizeAttenuation: true, opacity: 0.9, fog: false
  }));
  embers.pts.frustumCulled = false;
  scene.add(embers.pts);

  // dust motes drifting in the sun
  const dp = new Float32Array(dust.N * 3), dc = new Float32Array(dust.N * 3);
  dust.data = new Array(dust.N);
  for (let i = 0; i < dust.N; i++) {
    dust.data[i] = { x: 0, y: 0, z: 0, ph: Math.random() * 6.28, sp: 0.3 + Math.random() * 0.5, live: false };
    dc[i * 3] = 1.0; dc[i * 3 + 1] = 0.86; dc[i * 3 + 2] = 0.68;
  }
  const dg = new THREE.BufferGeometry();
  dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
  dg.setAttribute('color', new THREE.BufferAttribute(dc, 3));
  dust.pts = new THREE.Points(dg, new THREE.PointsMaterial({
    size: 0.09, map: TEX.glow, vertexColors: true, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, sizeAttenuation: true, opacity: 0.5, fog: true
  }));
  dust.pts.frustumCulled = false;
  scene.add(dust.pts);
}

function burst(x, y, z, r, g, b, count, speed, life) {
  for (let n = 0; n < count; n++) {
    const i = fx.next; fx.next = (fx.next + 1) % fx.N;
    const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI - Math.PI / 2;
    const s = speed * (0.35 + Math.random() * 0.75);
    fx.pos[i * 3] = x + (Math.random() - 0.5) * 0.4;
    fx.pos[i * 3 + 1] = y + (Math.random() - 0.5) * 0.3;
    fx.pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.4;
    fx.vel[i * 3] = Math.cos(a) * Math.cos(e) * s;
    fx.vel[i * 3 + 1] = Math.sin(e) * s + speed * 0.55;
    fx.vel[i * 3 + 2] = Math.sin(a) * Math.cos(e) * s;
    fx.life[i] = fx.max[i] = life * (0.6 + Math.random() * 0.6);
    fx.col[i * 3] = r; fx.col[i * 3 + 1] = g; fx.col[i * 3 + 2] = b;
  }
}

function updateFx(dt) {
  const p = fx.pos, v = fx.vel, c = fx.col;
  for (let i = 0; i < fx.N; i++) {
    if (fx.life[i] <= 0) continue;
    fx.life[i] -= dt;
    if (fx.life[i] <= 0) { p[i * 3 + 1] = -999; c[i * 3] = c[i * 3 + 1] = c[i * 3 + 2] = 0; continue; }
    v[i * 3 + 1] -= 7 * dt;
    p[i * 3] += v[i * 3] * dt; p[i * 3 + 1] += v[i * 3 + 1] * dt; p[i * 3 + 2] += v[i * 3 + 2] * dt;
    const f = Math.min(1, fx.life[i] / fx.max[i] * 1.6);
    c[i * 3] *= (1 - 0.6 * dt); c[i * 3 + 1] *= (1 - 0.9 * dt); c[i * 3 + 2] *= (1 - 1.1 * dt);
    if (f < 0.2) { c[i * 3] *= 0.9; c[i * 3 + 1] *= 0.9; c[i * 3 + 2] *= 0.9; }
  }
  fx.geo.attributes.position.needsUpdate = true;
  fx.geo.attributes.color.needsUpdate = true;
}

function updateAmbientParticles(dt, t) {
  const px = playerGroup && playerGroup.visible ? player.pos.x : cam.tx;
  const pz = playerGroup && playerGroup.visible ? player.pos.z : cam.tz;
  const py = playerGroup && playerGroup.visible ? player.pos.y : 2;

  const ep = embers.pts.geometry.attributes.position.array;
  for (let i = 0; i < embers.N; i++) {
    const e = embers.data[i];
    if (!e.live) {
      e.x = px + (Math.random() - 0.5) * 70; e.z = pz + (Math.random() - 0.5) * 60;
      e.y = LAVA_Y + Math.random() * 6; e.vy = 0.7 + Math.random() * 1.6; e.ph = Math.random() * 6.28; e.live = true;
    }
    e.y += e.vy * dt;
    e.x += Math.sin(t * 0.7 + e.ph) * 0.35 * dt;
    if (e.y > py + 16 || Math.abs(e.x - px) > 44 || Math.abs(e.z - pz) > 40) e.live = false;
    ep[i * 3] = e.x; ep[i * 3 + 1] = e.y; ep[i * 3 + 2] = e.z;
  }
  embers.pts.geometry.attributes.position.needsUpdate = true;

  const dp = dust.pts.geometry.attributes.position.array;
  for (let i = 0; i < dust.N; i++) {
    const d = dust.data[i];
    if (!d.live) {
      d.x = px + (Math.random() - 0.5) * 34; d.y = py - 3 + Math.random() * 14; d.z = pz + (Math.random() - 0.5) * 30;
      d.live = true;
    }
    d.x += Math.sin(t * 0.22 + d.ph) * d.sp * dt + 0.15 * dt;
    d.y += Math.cos(t * 0.31 + d.ph) * d.sp * 0.4 * dt;
    d.z += Math.sin(t * 0.19 + d.ph * 1.7) * d.sp * dt;
    if (Math.abs(d.x - px) > 22 || Math.abs(d.y - py) > 12 || Math.abs(d.z - pz) > 20) d.live = false;
    dp[i * 3] = d.x; dp[i * 3 + 1] = d.y; dp[i * 3 + 2] = d.z;
  }
  dust.pts.geometry.attributes.position.needsUpdate = true;
}

/* ======================================================================
   LEVEL CONSTRUCTION
   ====================================================================== */
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);

function makeSpireGeometry() {
  const geo = new THREE.CylinderGeometry(0.55, 1.0, 1, 12, 9, false);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const a = Math.atan2(z, x), r = Math.hypot(x, z);
    if (r > 0.001) {
      const n = fbm(Math.cos(a) * 0.9 + 2.3, Math.sin(a) * 0.9 + 2.3 + (y + 0.5) * 1.7, 64, 3, 7);
      const k = 0.72 + 0.55 * n;
      pos.setX(i, x * k); pos.setZ(i, z * k);
    }
    pos.setY(i, y + (ihash(i, 3, 9) - 0.5) * 0.06);
  }
  geo.computeVertexNormals();
  return geo;
}
let spireGeo = null;

function flushInstances(group, geo, mat, arr, castShadow) {
  if (!arr.length) return;
  const im = new THREE.InstancedMesh(geo, mat, arr.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3();
  for (let i = 0; i < arr.length; i++) {
    const a = arr[i];
    e.set(0, a[6] || 0, 0); q.setFromEuler(e);
    v.set(a[0], a[1], a[2]); s.set(a[3], a[4], a[5]);
    m4.compose(v, q, s);
    im.setMatrixAt(i, m4);
  }
  im.instanceMatrix.needsUpdate = true;
  im.castShadow = !!castShadow; im.receiveShadow = true; im.frustumCulled = false;
  group.add(im);
}

function buildTerrain(xMin, xMax, seed) {
  const g = new THREE.Group();
  const rng = mulberry32(seed);
  if (!spireGeo) spireGeo = makeSpireGeometry();
  const far = [], mid = [], near = [];
  for (let x = xMin - 46; x <= xMax + 46; x += 8.4) {
    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? -1 : 1;
      if (rng() < 0.92) {
        const z = side * (33 + rng() * 62);
        const r = 4 + rng() * 9.5, h = 9 + rng() * 46;
        mid.push([x + (rng() - 0.5) * 6, LAVA_Y + h / 2, z, r, h, r, rng() * 6.28]);
      }
      if (rng() < 0.7) {
        const z = side * (12.5 + rng() * 9.5);
        const r = 1.1 + rng() * 2.1, h = 2.2 + rng() * 4.4;
        near.push([x + (rng() - 0.5) * 9, LAVA_Y + h / 2, z, r, h, r, rng() * 6.28]);
      }
    }
  }
  for (let i = 0; i < 28; i++) {
    const side = i % 2 ? 1 : -1;
    const x = lerp(xMin - 130, xMax + 130, rng());
    const z = side * (155 + rng() * 120);
    const r = 45 + rng() * 85, h = 55 + rng() * 115;
    far.push([x, LAVA_Y + h / 2, z, r, h, r, rng() * 6.28]);
  }
  flushInstances(g, spireGeo, MAT.rock, mid, true);
  flushInstances(g, spireGeo, MAT.rockNear, near, false);
  flushInstances(g, spireGeo, MAT.rockFar, far, false);
  return g;
}

function disposeLevelGroup(g) {
  if (!g) return;
  g.traverse(o => {
    if (o.userData && o.userData.ownMat) {
      if (Array.isArray(o.material)) o.material.forEach(m => m.dispose()); else if (o.material) o.material.dispose();
    }
    if (o.userData && o.userData.ownGeo && o.geometry) o.geometry.dispose();
  });
}

function makeArch(x, z, top, tex, pillarMat, beacon) {
  const g = new THREE.Group();
  const h = 4.6;
  for (const s of [-1, 1]) {
    const p = new THREE.Mesh(UNIT_BOX, pillarMat);
    p.scale.set(0.55, h, 0.55); p.position.set(0, h / 2, s * 2.95);
    p.castShadow = true; p.receiveShadow = true; g.add(p);
    const cap = new THREE.Mesh(UNIT_BOX, pillarMat);
    cap.scale.set(0.8, 0.25, 0.8); cap.position.set(0, h + 0.12, s * 2.95);
    cap.castShadow = true; g.add(cap);
  }
  const bar = new THREE.Mesh(UNIT_BOX, pillarMat);
  bar.scale.set(0.7, 0.55, 6.6); bar.position.set(0, h + 0.55, 0);
  bar.castShadow = true; g.add(bar);
  const banMat = new THREE.MeshStandardMaterial({
    map: tex, roughness: 0.65, metalness: 0.05, side: THREE.DoubleSide,
    emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.22
  });
  const ban = new THREE.Mesh(new THREE.PlaneGeometry(5.3, 1.15), banMat);
  ban.position.set(0.02, h - 0.35, 0); ban.rotation.y = Math.PI / 2;
  ban.userData.ownMat = true; ban.userData.ownGeo = true;
  g.add(ban);
  if (beacon) {
    const bm = new THREE.MeshBasicMaterial({
      map: TEX.beam, color: 0xffd166, transparent: true, opacity: 0.4,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false
    });
    for (let k = 0; k < 2; k++) {
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 60), bm);
      pl.position.set(0, 29, 0); pl.rotation.y = k * Math.PI / 2;
      pl.userData.ownMat = k === 0; pl.userData.ownGeo = k === 0;
      g.add(pl);
    }
  }
  g.position.set(x, top, z);
  return g;
}

function buildLevel(data) {
  if (world.levelGroup) { scene.remove(world.levelGroup); disposeLevelGroup(world.levelGroup); world.levelGroup = null; }
  if (world.terrainGroup) { scene.remove(world.terrainGroup); world.terrainGroup = null; }
  boxes.length = 0; platforms.length = 0; checkpoints.length = 0; coins.length = 0; hazards.length = 0; beams.length = 0;

  const group = new THREE.Group();
  world.levelGroup = group;
  scene.add(group);

  const W = Math.max(1, Math.min(60, (data.weeks | 0) || 53));
  const N = W * 7;
  const grid = new Map();
  for (const c of data.cells) grid.set(c.week + ',' + c.weekday, c);

  // Edge gap between two platforms, derived from the jump physics so that every
  // transition in the serpentine is comfortably makeable with a jump at the edge:
  //  - flat: full jump lands on the target's centre
  //  - step up: land on the centre, but never so close that the AABB clips the side wall
  //  - drop: walk-off lands on the target's centre
  const gapFor = (a, b) => {
    const d = b.top - a.top;
    if (d > 0.05) {
      const disc = JUMP_V * JUMP_V - 2 * GRAV * d;
      if (disc <= 0) return 0.25;
      const tr = (JUMP_V - Math.sqrt(disc)) / GRAV;
      const tf = (JUMP_V + Math.sqrt(disc)) / GRAV;
      const land = RUN * tf - 0.25 - b.half;
      const clear = RUN * tr + 0.55;
      return Math.max(0.25, land, clear);
    }
    if (d < -0.05) {
      const t = Math.sqrt(2 * (-d) / GRAV);
      return Math.max(0.25, 0.4 + RUN * t - b.half);
    }
    return Math.max(0.25, RUN * (2 * JUMP_V / GRAV) - 0.25 - b.half);
  };

  // serpentine cell list + sequential placement
  const cells = [];
  for (let w = 0; w < W; w++) {
    for (let k = 0; k < 7; k++) {
      const day = (w % 2 === 0) ? k : 6 - k;
      const cell = grid.get(w + ',' + day);
      const lv = cell ? clamp(cell.level | 0, 0, 4) : 0;
      cells.push({ i: w * 7 + k, w: w, day: day, lv: lv, cnt: cell ? (cell.count | 0) : 0, top: LV_TOP[lv], half: LV_HALF[lv], isCp: k === 6 });
    }
  }
  const stepDir = (i) => { const k = i % 7; return k !== 0 ? [0, (Math.floor(i / 7) % 2 === 0) ? 1 : -1] : [1, 0]; };
  cells[0].x = 0; cells[0].z = 0;
  for (let i = 1; i < N; i++) {
    const a = cells[i - 1], b = cells[i], d = stepDir(i);
    const g = gapFor(a, b);
    b.x = a.x + d[0] * (a.half + b.half + g);
    b.z = a.z + d[1] * (a.half + b.half + g);
  }
  const startX = cells[0].x - (3 + cells[0].half + gapFor({ top: 0, half: 3 }, cells[0]));
  const startZ = cells[0].z;
  const finX = cells[N - 1].x + cells[N - 1].half + 0.25 + 3;
  const finZ = cells[N - 1].z;
  const shift = -((startX - 3) + (finX + 3)) / 2;
  const x0 = startX + shift, xLast = finX + shift, z0 = startZ;
  world.W = W; world.N = N; world.grid = grid; world.x0 = x0; world.xLast = xLast; world.z0 = z0;
  world.zLast = finZ;
  for (const c of cells) { c.x += shift; c.wx = c.x; }

  const lvMats = { 1: [MAT.sandstone, MAT.sandstoneB], 2: [MAT.moss, MAT.mossB], 3: [MAT.copper, MAT.copperB], 4: [MAT.gold, MAT.goldB] };
  const lv0Mats = [MAT.basalt, MAT.concrete, MAT.basaltWarm];

  const coinGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.09, 26);
  coinGeo.rotateZ(Math.PI / 2);
  const coinMat = new THREE.MeshStandardMaterial({
    color: 0xffc84a, metalness: 1.0, roughness: 0.22, emissive: 0xff9a20, emissiveIntensity: 0.65, envMapIntensity: 1.4
  });
  const coinGlowMat = new THREE.SpriteMaterial({
    map: TEX.glow, color: 0xffc24a, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.55, depthWrite: false, fog: false
  });
  const hazardBarMat = new THREE.MeshStandardMaterial({
    color: 0xff3524, emissive: 0xff2a14, emissiveIntensity: 1.6, roughness: 0.35, metalness: 0.3
  });
  const hazardPostMat = new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.4, metalness: 0.85, envMapIntensity: 0.9 });
  const beamMat = new THREE.MeshBasicMaterial({
    map: TEX.beam, color: 0xffc84a, transparent: true, opacity: 0.3,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false
  });
  const padGeo = new THREE.CylinderGeometry(0.82, 0.82, 0.06, 26);
  const poleGeo = new THREE.CylinderGeometry(0.035, 0.05, 2.4, 8);
  const flagGeo = new THREE.PlaneGeometry(0.98, 0.64);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x33363c, roughness: 0.35, metalness: 0.9, envMapIntensity: 0.9 });
  const glowSpriteGeoMat = coinGlowMat;

  /* ---- start plaza ---- */
  const sx = x0, sz = z0;
  const platBatches = new Map();
  const addInst = (mat, x, y, z, w, h, d) => {
    let a = platBatches.get(mat);
    if (!a) { a = []; platBatches.set(mat, a); }
    a.push([x, y, z, w, h, d, 0]);
  };
  addInst(MAT.concreteBig, sx, -0.3, sz, 6, 0.6, 6);
  const startBox = { x: sx, z: sz, hx: 3, hz: 3, top: 0, bottom: -0.6, cpIdx: 0, index: -1, isStart: true };
  boxes.push(startBox);
  checkpoints.push({ x: sx, z: sz, top: 0, yaw: Math.PI / 2, i: -1, active: true, padMat: null, flagMat: null, pad: null, flag: null });
  group.add(makeArch(sx + 2.62, sz, 0, TEX.start, MAT.concreteDark, false));
  // a few spawn rings on the plaza
  const ringMat = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.5, metalness: 0.4, emissive: 0xff9a2e, emissiveIntensity: 0.5 });
  const spawnRing = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.72, 32), ringMat);
  spawnRing.rotation.x = -Math.PI / 2; spawnRing.position.set(sx - 0.6, 0.015, sz);
  group.add(spawnRing);

  /* ---- platforms ---- */
  let nextCp = 1;
  for (let i = 0; i < N; i++) {
    {
      const c = cells[i];
      const w = c.w, day = c.day;
      const lv = c.lv;
      const cnt = c.cnt;
      const x = c.x;
      const z = c.z;
      const top = c.top;
      const half = c.half;
      const isCp = c.isCp;

      const mat = lv === 0 ? lv0Mats[(w * 7 + day) % 3] : lvMats[lv][(w + day) % 2];
      addInst(mat, x, top - 0.25, z, half * 2, 0.5, half * 2);

      const box = { x: x, z: z, hx: half, hz: half, top: top, bottom: top - 0.5, index: i, lv: lv, cnt: cnt, cpIdx: null, isFinish: false };
      boxes.push(box);
      platforms.push({ x: x, z: z, top: top, lv: lv, w: w, day: day });

      // direction of travel from this cell (for checkpoint respawn yaw)
      let yawNext = Math.PI / 2;
      if (i + 1 < N) yawNext = Math.atan2(cells[i + 1].x - x, cells[i + 1].z - z);
      else yawNext = Math.atan2(finX - x, finZ - z);

      // checkpoint pad + flag
      if (isCp) {
        box.cpIdx = nextCp;
        const padMat = new THREE.MeshStandardMaterial({
          color: 0x2b2c2e, emissive: 0xff9a2e, emissiveIntensity: 0.6, roughness: 0.45, metalness: 0.35
        });
        const pad = new THREE.Mesh(padGeo, padMat);
        pad.position.set(x, top + 0.035, z);
        pad.receiveShadow = true;
        pad.userData.ownMat = true; pad.userData.ownGeo = false;
        group.add(pad);

        const px = x + half * 0.62, pz = z + half * 0.62;
        const pole = new THREE.Mesh(poleGeo, poleMat);
        pole.position.set(px, top + 1.2, pz); pole.castShadow = true;
        group.add(pole);

        const flagMat = new THREE.MeshStandardMaterial({
          map: TEX.flag, side: THREE.DoubleSide, color: 0xd9a441, roughness: 0.75, metalness: 0.0,
          emissive: 0x3a2400, emissiveIntensity: 0.35
        });
        const flag = new THREE.Mesh(flagGeo, flagMat);
        flag.position.set(px + 0.5, top + 1.98, pz);
        flag.castShadow = true;
        flag.userData.ownMat = true; flag.userData.ownGeo = false;
        group.add(flag);

        checkpoints.push({ x: x, z: z, top: top, yaw: yawNext, i: i, active: false, padMat: padMat, flagMat: flagMat, pad: pad, flag: flag });
        nextCp++;
      }

      // coins on high-contribution cells
      if (lv >= 3) {
        const cg = new THREE.Group();
        cg.position.set(x, top + 1.2, z);
        const cm = new THREE.Mesh(coinGeo, coinMat);
        cm.castShadow = true;
        cg.add(cm);
        const sp = new THREE.Sprite(glowSpriteGeoMat);
        sp.scale.set(1.7, 1.7, 1);
        cg.add(sp);
        group.add(cg);
        coins.push({ g: cg, x: x, y: top + 1.2, z: z, taken: false, ph: (i % 10) * 0.6, i: i });
      }

      // twin spinning kill-arms on level-4 platforms (not checkpoints).
      // The hub has a safe gap in the middle so you can land, breathe and time the exit.
      // skip the full-height step-up (level 0 -> 4): the jump lands ~0.9 m off-centre there,
      // which would put the descent inside the arm ring
      const prevTop = i > 0 ? cells[i - 1].top : 0;
      if (lv === 4 && !isCp && i > 0 && (top - prevTop) < 1.7) {
        const hg = new THREE.Group();
        hg.position.set(x, top + 0.62, z);
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.17, 0.62, 12), hazardPostMat);
        post.position.y = -0.31; post.castShadow = true; post.userData.ownGeo = true;
        hg.add(post);
        const gap = 1.1, armLen = half - 0.95;
        const tipMat = new THREE.SpriteMaterial({
          map: TEX.glow, color: 0xff3a20, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.75, depthWrite: false, fog: false
        });
        for (const s of [-1, 1]) {
          const bar = new THREE.Mesh(UNIT_BOX, hazardBarMat);
          bar.scale.set(armLen, 0.17, 0.24);
          bar.position.x = s * (gap + armLen / 2);
          bar.castShadow = true;
          hg.add(bar);
          const tip = new THREE.Sprite(tipMat);
          tip.scale.set(1.4, 1.4, 1); tip.position.x = s * (gap + armLen);
          hg.add(tip);
        }
        group.add(hg);
        hazards.push({ g: hg, x: x, y: top + 0.62, top: top, z: z, gap: gap, outer: gap + armLen + 0.3, ang: (i % 7) * 0.4, spd: (i % 2 ? 1 : -1) * 1.2 });
      }

      // golden light beam on the tallest platforms
      if (lv === 4) {
        for (let q = 0; q < 2; q++) {
          const pl = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 10), beamMat);
          pl.position.set(x, top + 5, z);
          pl.rotation.y = q * Math.PI / 2;
          pl.userData.ownGeo = true;
          group.add(pl);
        }
      }
    }
  }

  /* ---- finish plaza ---- */
  const fx2 = xLast, fz = world.zLast;
  addInst(MAT.concreteBig, fx2, -0.3, fz, 6, 0.6, 6);
  for (const [mat, arr] of platBatches) flushInstances(group, UNIT_BOX, mat, arr, true);
  boxes.push({ x: fx2, z: fz, hx: 3, hz: 3, top: 0, bottom: -0.6, cpIdx: null, index: N, isFinish: true });
  group.add(makeArch(fx2 - 2.62, fz, 0, TEX.finish, MAT.gold, true));
  // golden finish pad
  const finPadMat = new THREE.MeshStandardMaterial({ color: 0x3a2c10, emissive: 0xffc040, emissiveIntensity: 0.8, roughness: 0.3, metalness: 0.7 });
  const finPad = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.3, 0.07, 32), finPadMat);
  finPad.position.set(fx2, 0.04, fz);
  finPad.userData.ownMat = true; finPad.userData.ownGeo = true;
  group.add(finPad);

  /* ---- terrain ---- */
  const seed = hashStr((data.user || 'rhozyn') + ':' + (data.total | 0));
  world.terrainGroup = buildTerrain(x0 - 12, xLast + 12, seed);
  scene.add(world.terrainGroup);

  world.data = data;
  state.cpTotal = checkpoints.length - 1;
  state.coinsTotal = coins.length;
  world.lastMapCell = -1;
}

/* ======================================================================
   RUN CONTROL
   ====================================================================== */
function resetRun() {
  state.time = 0; state.cpIdx = 0; state.coins = 0; state.falls = 0; state.maxIndex = 0; state.won = false;
  for (const c of coins) { c.taken = false; c.g.visible = true; }
  for (let i = 1; i < checkpoints.length; i++) {
    const cp = checkpoints[i]; cp.active = false;
    if (cp.padMat) { cp.padMat.emissive.setHex(0xff9a2e); cp.padMat.emissiveIntensity = 0.6; }
    if (cp.flagMat) { cp.flagMat.color.setHex(0xd9a441); cp.flagMat.emissive.setHex(0x3a2400); }
  }
  placeAtCheckpoint(0);
  drawMinimap();
  updateHud(true);
}
function placeAtCheckpoint(idx) {
  const cp = checkpoints[clamp(idx, 0, checkpoints.length - 1)];
  if (!cp) return;
  player.pos.set(cp.x, cp.top + 0.02, cp.z);
  player.vel.set(0, 0, 0);
  player.grounded = false; player.groundBox = null; player.coyote = 0; player.jumpBuf = 0;
  player.facing = cp.yaw;
  cam.yaw = cp.yaw; cam.pitch = 0.26; cam.dist = 7.8;
  cam.tx = player.pos.x; cam.ty = player.pos.y + 1.55; cam.tz = player.pos.z;
  if (playerGroup) { playerGroup.position.copy(player.pos); playerGroup.rotation.y = player.facing; }
}
function activateCheckpoint(n) {
  let last = null;
  for (let k = state.cpIdx + 1; k <= n && k < checkpoints.length; k++) {
    const cp = checkpoints[k];
    cp.active = true; last = cp;
    if (cp.padMat) { cp.padMat.emissive.setHex(0x39d353); cp.padMat.emissiveIntensity = 1.0; }
    if (cp.flagMat) { cp.flagMat.color.setHex(0x39d353); cp.flagMat.emissive.setHex(0x0c3a18); }
    burst(cp.x, cp.top + 1.2, cp.z, 0.25, 0.95, 0.45, 26, 3.4, 0.9);
  }
  if (last) {
    state.cpIdx = n;
    toast('Checkpoint ' + n + ' / ' + state.cpTotal + ' — week saved', 'good');
    sfx.checkpoint();
    flash('gold');
  }
}
function die() {
  state.falls++;
  sfx.death();
  flash('');
  const cp = checkpoints[state.cpIdx];
  burst(player.pos.x, player.pos.y + 1, player.pos.z, 1.0, 0.35, 0.15, 22, 4.5, 0.8);
  placeAtCheckpoint(state.cpIdx);
  if (cp) toast('Back to checkpoint ' + state.cpIdx, 'bad');
}
function winGame() {
  if (state.won) return;
  state.won = true;
  state.mode = 'won';
  sfx.win();
  flash('gold');
  for (let i = 0; i < 4; i++) burst(player.pos.x + (Math.random() - 0.5) * 3, player.pos.y + 1 + i * 0.6, player.pos.z + (Math.random() - 0.5) * 3, 1.0, 0.8, 0.35, 30, 5, 1.4);
  $('win-time').textContent = fmtTime(state.time);
  $('win-coins').textContent = state.coins + '/' + state.coinsTotal;
  $('win-falls').textContent = String(state.falls);
  $('win-sub').textContent = 'Every contribution of @' + ((world.data && world.data.user) || 'rhozyn') + ' conquered.';
  if (document.pointerLockElement) document.exitPointerLock();
  showOverlay('win');
  updateHud(true);
}

/* ======================================================================
   INPUT
   ====================================================================== */
function isTouchDevice() { return ('ontouchstart' in window) || navigator.maxTouchPoints > 0; }

function wireInput() {
  const canvas = $('gl');
  window.addEventListener('keydown', e => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    keys[e.code] = true;
    if (e.code === 'Space') {
      e.preventDefault();
      if (state.mode === 'play') player.jumpBuf = 0.13;
    }
    if (e.code === 'KeyR' && state.mode === 'play') { die(); }
    if (e.code === 'KeyM') toggleMute();
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (state.mode === 'play') { if (!document.pointerLockElement) pauseGame(); }
      else if (state.mode === 'paused' && performance.now() - state.lastUnlock > 260) resumeGame();
    }
  });
  window.addEventListener('keyup', e => {
    keys[e.code] = false;
    if (e.code === 'Space' && state.mode === 'play' && player.vel.y > 4.5 && !player.jumpCut) {
      player.vel.y *= 0.55; player.jumpCut = true;
    }
  });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

  /* mouse look: drag always works, click captures the pointer */
  let dragging = false, moved = 0, lx = 0, ly = 0;
  canvas.addEventListener('mousedown', e => {
    if (state.mode !== 'play' || e.button !== 0) return;
    dragging = true; moved = 0; lx = e.clientX; ly = e.clientY;
  });
  window.addEventListener('mousemove', e => {
    if (state.mode !== 'play') return;
    if (document.pointerLockElement === canvas) {
      cam.yaw -= e.movementX * 0.0026;
      cam.pitch = clamp(cam.pitch + e.movementY * 0.0022, -0.38, 1.2);
    } else if (dragging) {
      const dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX; ly = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
      cam.yaw -= dx * 0.0052;
      cam.pitch = clamp(cam.pitch + dy * 0.0042, -0.38, 1.2);
    }
  });
  window.addEventListener('mouseup', e => {
    if (state.mode !== 'play') { dragging = false; return; }
    if (dragging && moved < 5 && e.target === canvas && !document.pointerLockElement) {
      const p = canvas.requestPointerLock && canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    }
    dragging = false;
  });
  document.addEventListener('pointerlockchange', () => {
    if (!document.pointerLockElement) {
      state.lastUnlock = performance.now();
      if (state.mode === 'play') pauseGame();
    }
  });
  canvas.addEventListener('wheel', e => {
    if (state.mode !== 'play') return;
    e.preventDefault();
    cam.dist = clamp(cam.dist + e.deltaY * 0.0045, 3.6, 14);
  }, { passive: false });
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  /* touch: joystick left, look right, jump button */
  if (isTouchDevice()) {
    document.body.classList.add('touch');
    const joy = $('joy'), knob = $('joy-knob');
    const setKnob = (dx, dy) => { knob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)'; };
    joy.addEventListener('pointerdown', e => {
      touch.joyId = e.pointerId; const r = joy.getBoundingClientRect();
      touch.joyCx = r.left + r.width / 2; touch.joyCy = r.top + r.height / 2;
      joy.setPointerCapture(e.pointerId); e.preventDefault();
    });
    joy.addEventListener('pointermove', e => {
      if (touch.joyId !== e.pointerId) return;
      let dx = e.clientX - touch.joyCx, dy = e.clientY - touch.joyCy;
      const d = Math.hypot(dx, dy), max = 48;
      if (d > max) { dx = dx / d * max; dy = dy / d * max; }
      setKnob(dx, dy);
      touch.mx = dx / max; touch.my = -dy / max;
    });
    const endJoy = e => { if (touch.joyId !== e.pointerId) return; touch.joyId = null; touch.mx = 0; touch.my = 0; setKnob(0, 0); };
    joy.addEventListener('pointerup', endJoy); joy.addEventListener('pointercancel', endJoy);

    $('t-jump').addEventListener('pointerdown', e => { e.preventDefault(); if (state.mode === 'play') player.jumpBuf = 0.13; });
    $('t-jump').addEventListener('pointerup', e => { if (state.mode === 'play' && player.vel.y > 4.5 && !player.jumpCut) { player.vel.y *= 0.55; player.jumpCut = true; } });
    $('t-pause').addEventListener('pointerdown', e => { e.preventDefault(); if (state.mode === 'play') pauseGame(); else if (state.mode === 'paused') resumeGame(); });

    canvas.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' || state.mode !== 'play') return;
      touch.camId = e.pointerId; touch.camX = e.clientX; touch.camY = e.clientY;
    });
    canvas.addEventListener('pointermove', e => {
      if (touch.camId !== e.pointerId) return;
      const dx = e.clientX - touch.camX, dy = e.clientY - touch.camY;
      touch.camX = e.clientX; touch.camY = e.clientY;
      cam.yaw -= dx * 0.006; cam.pitch = clamp(cam.pitch + dy * 0.005, -0.38, 1.2);
    });
    const endCam = e => { if (touch.camId === e.pointerId) touch.camId = null; };
    canvas.addEventListener('pointerup', endCam); canvas.addEventListener('pointercancel', endCam);
  }
}

/* ======================================================================
   AUDIO (all synthesized)
   ====================================================================== */
function initAudio() {
  if (audioCtx) { if (audioCtx.state === 'suspended') audioCtx.resume(); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = new AC();
    audioMaster = audioCtx.createGain();
    audioMaster.gain.value = audioMuted ? 0 : 0.55;
    audioMaster.connect(audioCtx.destination);

    const len = audioCtx.sampleRate * 2;
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // wind
    const wind = audioCtx.createBufferSource(); wind.buffer = buf; wind.loop = true;
    const wf = audioCtx.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 420; wf.Q.value = 0.5;
    const wg = audioCtx.createGain(); wg.gain.value = 0.055;
    wind.connect(wf); wf.connect(wg); wg.connect(audioMaster); wind.start();
    const lfo = audioCtx.createOscillator(); lfo.frequency.value = 0.09;
    const lfoG = audioCtx.createGain(); lfoG.gain.value = 0.03;
    lfo.connect(lfoG); lfoG.connect(wg.gain); lfo.start();

    // lava rumble
    const rum = audioCtx.createBufferSource(); rum.buffer = buf; rum.loop = true;
    const rf = audioCtx.createBiquadFilter(); rf.type = 'lowpass'; rf.frequency.value = 95;
    const rg = audioCtx.createGain(); rg.gain.value = 0.14;
    rum.connect(rf); rf.connect(rg); rg.connect(audioMaster); rum.start();
    ambientNodes = { wind: wg, rumble: rg };
  } catch (e) { audioCtx = null; }
}
function toggleMute() {
  audioMuted = !audioMuted;
  if (audioMaster) audioMaster.gain.value = audioMuted ? 0 : 0.55;
  toast(audioMuted ? 'Sound off' : 'Sound on');
}
function beep(freq, when, dur, type, vol, freq2) {
  if (!audioCtx || audioMuted) return;
  const t0 = audioCtx.currentTime + when;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(freq, t0);
  if (freq2) o.frequency.exponentialRampToValueAtTime(freq2, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol || 0.2, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(audioMaster);
  o.start(t0); o.stop(t0 + dur + 0.02);
}
function noiseBurst(when, dur, freq, vol) {
  if (!audioCtx || audioMuted) return;
  const t0 = audioCtx.currentTime + when;
  const len = Math.max(1, Math.floor(audioCtx.sampleRate * dur));
  const b = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const s = audioCtx.createBufferSource(); s.buffer = b;
  const f = audioCtx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
  const g = audioCtx.createGain(); g.gain.value = vol || 0.25;
  s.connect(f); f.connect(g); g.connect(audioMaster); s.start(t0);
}
const sfx = {
  jump() { beep(380, 0, 0.14, 'triangle', 0.16, 720); },
  land() { noiseBurst(0, 0.12, 320, 0.22); },
  coin() { beep(1320, 0, 0.09, 'sine', 0.18); beep(1760, 0.07, 0.14, 'sine', 0.18); },
  checkpoint() { beep(523, 0, 0.1, 'triangle', 0.2); beep(659, 0.09, 0.1, 'triangle', 0.2); beep(784, 0.18, 0.2, 'triangle', 0.22); },
  death() { beep(320, 0, 0.38, 'sawtooth', 0.16, 70); noiseBurst(0, 0.25, 500, 0.2); },
  win() { [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => beep(f, i * 0.11, 0.3, 'triangle', 0.2)); },
  tick() { beep(660, 0, 0.09, 'square', 0.07); },
  go() { beep(990, 0, 0.28, 'triangle', 0.2, 1320); },
  click() { beep(700, 0, 0.05, 'square', 0.06); }
};

/* ======================================================================
   GAME DATA (GitHub contributions)
   ====================================================================== */
const GH_USER_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
const PROXIES = [
  u => 'https://corsproxy.io/?url=' + encodeURIComponent(u),
  u => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u),
  u => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u)
];

function parseContribSvg(svg) {
  const cells = [];
  const re = /<td\b[^>]*>/g;
  let m;
  while ((m = re.exec(svg))) {
    const tag = m[0];
    if (tag.indexOf('ContributionCalendar-day') === -1) continue;
    const dm = tag.match(/data-date="(\d{4}-\d{2}-\d{2})"/), lm = tag.match(/data-level="(\d)"/);
    if (!dm || !lm) continue;
    const iso = dm[1], level = Math.min(parseInt(lm[1], 10), 4);
    const d = new Date(iso + 'T12:00:00Z');
    if (isNaN(d.getTime())) continue;
    const body = svg.slice(m.index + m[0].length, m.index + m[0].length + 800);
    const cm = body.match(/>\s*(No|[\d,]+)\s+contributions?\s+on\s/i) || body.match(/([\d,]+)\s+contribution/);
    const count = cm ? (cm[1].toLowerCase() === 'no' ? 0 : parseInt(cm[1].replace(/,/g, ''), 10)) : (level ? 1 : 0);
    cells.push({ date: iso, weekday: (d.getUTCDay() + 6) % 7, level: level, count: count });
  }
  const byDate = new Map();
  for (const c of cells) byDate.set(c.date, c);
  const uniq = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (uniq.length < 50) return null;
  const d0 = new Date(uniq[0].date + 'T12:00:00Z');
  let weeks = 0;
  for (const c of uniq) {
    c.week = Math.round((new Date(c.date + 'T12:00:00Z') - d0) / 6048e5);
    weeks = Math.max(weeks, c.week + 1);
  }
  return {
    user: null, generated: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    first_date: uniq[0].date, last_date: uniq[uniq.length - 1].date,
    total: uniq.reduce((a, c) => a + c.count, 0), weeks: weeks, cells: uniq
  };
}
async function fetchContribSvg(user) {
  const url = 'https://github.com/users/' + encodeURIComponent(user) + '/contributions';
  for (const px of PROXIES) {
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 9000);
      const r = await fetch(px(url), { signal: ctrl.signal });
      clearTimeout(to);
      if (!r.ok) continue;
      const txt = await r.text();
      if (txt.indexOf('ContributionCalendar-day') !== -1) return txt;
    } catch (e) { /* try next proxy */ }
  }
  return null;
}
function validData(d) {
  return !!(d && Array.isArray(d.cells) && d.cells.length >= 50 && d.weeks > 0);
}
function simulatedData(user) {
  // Deterministic fallback graph so the game always works offline.
  const rng = mulberry32(hashStr(user || 'rhozyn'));
  const today = new Date();
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const start = new Date(end.getTime() - 52 * 7 * 864e5);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const cells = [];
  let total = 0;
  for (let i = 0; i < 53 * 7; i++) {
    const d = new Date(start.getTime() + i * 864e5);
    if (d > end) break;
    const iso = d.toISOString().slice(0, 10);
    const r = rng();
    let count = 0;
    if (r < 0.52) { count = 1 + Math.floor(Math.pow(rng(), 2.2) * 16); }
    const level = count === 0 ? 0 : count < 3 ? 1 : count < 6 ? 2 : count < 10 ? 3 : 4;
    total += count;
    cells.push({ date: iso, weekday: (d.getUTCDay() + 6) % 7, level: level, count: count, week: Math.floor(i / 7) });
  }
  const weeks = cells.length ? cells[cells.length - 1].week + 1 : 53;
  return { user: user || 'rhozyn', generated: new Date().toISOString(), first_date: cells[0].date, last_date: cells[cells.length - 1].date, total: total, weeks: weeks, cells: cells };
}
async function loadUserData(user) {
  if (user.toLowerCase() === 'rhozyn') {
    try {
      if (defaultDataPromise) { const d = await defaultDataPromise; if (validData(d)) return d; }
    } catch (e) { /* fall through */ }
  }
  try {
    const svg = await fetchContribSvg(user);
    if (svg) { const d = parseContribSvg(svg); if (d) { d.user = user; return d; } }
  } catch (e) { /* fall through */ }
  return null;
}
function computeStats(d) {
  const W = Math.max(1, Math.min(60, (d.weeks | 0) || 53));
  const grid = new Map();
  for (const c of d.cells) grid.set(c.week + ',' + c.weekday, c);
  let coins = 0, hazards = 0, activeDays = 0, best = 0;
  for (const c of d.cells) { if (c.count > 0) activeDays++; if (c.level > best) best = c.level; }
  let prevTop = 0;
  for (let i = 0; i < W * 7; i++) {
    const w = Math.floor(i / 7), k = i % 7, day = (w % 2 === 0) ? k : 6 - k;
    const c = grid.get(w + ',' + day);
    const lv = c ? clamp(c.level | 0, 0, 4) : 0;
    const top = LV_TOP[lv];
    if (lv >= 3) coins++;
    if (lv === 4 && k !== 6 && i > 0 && (top - prevTop) < 1.7) hazards++;
    prevTop = top;
  }
  return { weeks: W, platforms: W * 7, coins: coins, hazards: hazards, checkpoints: W, activeDays: activeDays, total: d.total || 0, best: best };
}

/* ======================================================================
   HUD
   ====================================================================== */
const hudCache = {};
function setText(id, txt) {
  if (hudCache[id] === txt) return;
  hudCache[id] = txt;
  const el = $(id);
  if (el) el.textContent = txt;
}
function setHtml(id, html) {
  if (hudCache[id] === html) return;
  hudCache[id] = html;
  const el = $(id);
  if (el) el.innerHTML = html;
}
function updateHud(force) {
  if (force) for (const k in hudCache) delete hudCache[k];
  setHtml('st-cp', state.cpIdx + '<em>/' + state.cpTotal + '</em>');
  setHtml('st-coins', state.coins + '<em>/' + state.coinsTotal + '</em>');
  setText('st-falls', String(state.falls));
  setText('st-time', fmtTime(state.time));
  const pct = Math.round(state.maxIndex / Math.max(1, world.N - 1) * 100);
  setText('map-progress', pct + '% · ' + (world.data && world.data.user ? '@' + world.data.user : ''));
}
function updateHudUser(data) {
  const st = computeStats(data);
  $('hud-user').textContent = '@' + (data.user || 'rhozyn');
  $('hud-sub').textContent = st.total.toLocaleString('en-US') + ' contributions · ' + st.activeDays + ' active days';
  const av = 'https://github.com/' + encodeURIComponent(data.user || 'rhozyn') + '.png?size=96';
  $('avatar').src = av;
  $('map-user').textContent = '@' + (data.user || 'rhozyn');
  $('start-avatar') && ($('start-avatar').src = av);
  for (const k in hudCache) delete hudCache[k];
  updateHud(true);
}
function drawMinimap() {
  const cv = $('minimap'); if (!cv || !world.grid) return;
  const g = cv.getContext('2d');
  const W = world.W, N = world.N;
  const ox = 1, oy = 1, s = Math.max(3, Math.min(5, Math.floor((cv.width - 2) / W))), c = s - 1;
  g.clearRect(0, 0, cv.width, cv.height);
  for (let w = 0; w < W; w++) {
    for (let d = 0; d < 7; d++) {
      const cell = world.grid.get(w + ',' + d);
      const lv = cell ? clamp(cell.level | 0, 0, 4) : 0;
      g.fillStyle = MAP_COLORS[lv];
      g.globalAlpha = 0.88;
      g.fillRect(ox + w * s, oy + d * s, c, c);
    }
  }
  g.globalAlpha = 1;
  // checkpoint ticks
  g.fillStyle = 'rgba(255,255,255,.5)';
  for (let w = 0; w < W; w++) {
    const k = 6, day = (w % 2 === 0) ? k : 6 - k;
    g.fillRect(ox + w * s, oy + day * s + 3, c, 1);
  }
  // player marker
  let ci = state.maxIndex;
  if (ci >= 0 && ci < N) {
    const w = Math.floor(ci / 7), k = ci % 7, d = (w % 2 === 0) ? k : 6 - k;
    g.strokeStyle = '#ffffff'; g.lineWidth = 1.5;
    g.strokeRect(ox + w * s - 1.5, oy + d * s - 1.5, c + 3, c + 3);
    g.fillStyle = '#ffffff';
    g.fillRect(ox + w * s + 1, oy + d * s + 1, 2, 2);
  }
}
let toastClsTimer = null;
function toast(msg, cls) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'on ' + (cls || '');
  toastT = 2.3;
  clearTimeout(toastClsTimer);
  toastClsTimer = setTimeout(() => { el.className = ''; }, 2350);
}
function flash(cls) {
  const el = $('flash');
  el.className = cls || '';
  el.classList.add('on');
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('on')));
}
function showOverlay(id) {
  for (const o of ['start', 'loading', 'pause', 'win']) $(o).classList.toggle('hidden', o !== id);
}
function hideOverlays() {
  for (const o of ['start', 'loading', 'pause', 'win']) $(o).classList.add('hidden');
}

/* ======================================================================
   PHYSICS + GAMEPLAY
   ====================================================================== */
function resolveAxis(axis) {
  const p = player;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    let minX = p.pos.x - PR, maxX = p.pos.x + PR, minZ = p.pos.z - PR, maxZ = p.pos.z + PR;
    let minY = p.pos.y, maxY = p.pos.y + PH;
    if (maxX <= b.x - b.hx || minX >= b.x + b.hx) continue;
    if (maxZ <= b.z - b.hz || minZ >= b.z + b.hz) continue;
    if (maxY <= b.bottom || minY >= b.top) continue;
    if (axis === 1) {
      if (p.vel.y <= 0) { p.pos.y = b.top; p.vel.y = 0; p.grounded = true; p.groundBox = b; }
      else { p.pos.y = b.bottom - PH; p.vel.y = 0; }
    } else if (axis === 0) {
      if (p.pos.x < b.x) p.pos.x = b.x - b.hx - PR; else p.pos.x = b.x + b.hx + PR;
      p.vel.x = 0;
    } else {
      if (p.pos.z < b.z) p.pos.z = b.z - b.hz - PR; else p.pos.z = b.z + b.hz + PR;
      p.vel.z = 0;
    }
  }
}

function stepPhysics(dt) {
  const p = player;
  // --- input direction (camera-relative) ---
  let kx = 0, kz = 0;
  if (keys.KeyW || keys.ArrowUp) kz += 1;
  if (keys.KeyS || keys.ArrowDown) kz -= 1;
  if (keys.KeyD || keys.ArrowRight) kx += 1;
  if (keys.KeyA || keys.ArrowLeft) kx -= 1;
  const km = Math.hypot(kx, kz);
  if (km > 1) { kx /= km; kz /= km; }
  const sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw);
  let wx = sy * kz - cy * kx, wz = cy * kz + sy * kx;
  wx += sy * touch.my - cy * touch.mx; wz += cy * touch.my + sy * touch.mx;
  const wm = Math.hypot(wx, wz);
  if (wm > 1) { wx /= wm; wz /= wm; }

  // --- horizontal acceleration / friction ---
  const acc = p.grounded ? ACC_G : ACC_A;
  if (wm > 0.02) {
    const tvx = wx * RUN, tvz = wz * RUN;
    p.vel.x += clamp(tvx - p.vel.x, -acc * dt, acc * dt);
    p.vel.z += clamp(tvz - p.vel.z, -acc * dt, acc * dt);
  } else if (p.grounded) {
    const sp = Math.hypot(p.vel.x, p.vel.z);
    if (sp > 0) {
      const ns = Math.max(0, sp - FRICTION * dt);
      p.vel.x *= ns / sp; p.vel.z *= ns / sp;
    }
  } else {
    // gentle air drag when no direction is held, so releasing W in mid-air brakes you
    const k = Math.max(0, 1 - 1.0 * dt);
    p.vel.x *= k; p.vel.z *= k;
  }

  // --- jump ---
  if (p.jumpBuf > 0) p.jumpBuf -= dt;
  if (p.coyote > 0) p.coyote -= dt;
  if (p.jumpBuf > 0 && (p.grounded || p.coyote > 0)) {
    p.vel.y = JUMP_V; p.grounded = false; p.coyote = 0; p.jumpBuf = 0; p.jumpCut = false;
    sfx.jump();
    burst(p.pos.x, p.pos.y + 0.1, p.pos.z, 0.85, 0.72, 0.5, 8, 1.6, 0.35);
  }
  p.vel.y -= GRAV * dt;
  if (p.vel.y < -45) p.vel.y = -45;

  // --- integrate + collide (axis separated) ---
  const wasGrounded = p.grounded;
  const fallV = p.vel.y;
  p.grounded = false; p.groundBox = null;
  p.pos.x += p.vel.x * dt; resolveAxis(0);
  p.pos.z += p.vel.z * dt; resolveAxis(2);
  p.pos.y += p.vel.y * dt; resolveAxis(1);
  if (p.grounded) {
    p.coyote = 0.11;
    if (!wasGrounded && fallV < -7) {
      sfx.land();
      burst(p.pos.x, p.pos.y + 0.05, p.pos.z, 0.8, 0.72, 0.6, 6, 1.4, 0.3);
    }
  }

  // --- facing ---
  const spd = Math.hypot(p.vel.x, p.vel.z);
  if (spd > 0.6) p.facing = angLerp(p.facing, Math.atan2(p.vel.x, p.vel.z), 1 - Math.exp(-12 * dt));
}

function updatePlayerVisual(dt) {
  const p = player;
  if (!playerGroup) return;
  playerGroup.visible = state.mode !== 'menu' && state.mode !== 'loading';
  playerGroup.position.set(p.pos.x, p.pos.y, p.pos.z);
  playerGroup.rotation.y = p.facing;

  const spd = Math.hypot(p.vel.x, p.vel.z);
  let swing = 0;
  if (p.grounded && spd > 0.5) {
    p.animPhase += dt * (5.5 + spd * 1.15);
    swing = Math.sin(p.animPhase) * Math.min(1, spd / RUN) * 0.85;
  } else if (p.grounded) {
    p.animPhase += dt * 1.5;
  }
  const k = 1 - Math.exp(-14 * dt);
  const bp = bodyParts;
  let legL = swing, legR = -swing, armL = -swing * 0.95, armR = swing * 0.95;
  if (!p.grounded) {
    legL = 0.45; legR = -0.35; armL = -2.35; armR = -2.35;
  }
  bp.legL.rotation.x = lerp(bp.legL.rotation.x, legL, k);
  bp.legR.rotation.x = lerp(bp.legR.rotation.x, legR, k);
  bp.armL.rotation.x = lerp(bp.armL.rotation.x, armL, k);
  bp.armR.rotation.x = lerp(bp.armR.rotation.x, armR, k);
  bp.armL.rotation.z = lerp(bp.armL.rotation.z, p.grounded ? 0 : -0.25, k);
  bp.armR.rotation.z = lerp(bp.armR.rotation.z, p.grounded ? 0 : 0.25, k);
  if (p.grounded) playerGroup.position.y += Math.abs(Math.sin(p.animPhase)) * 0.035;

  // blob shadow projected straight down
  let under = -999;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (p.pos.x > b.x - b.hx - 0.1 && p.pos.x < b.x + b.hx + 0.1 && p.pos.z > b.z - b.hz - 0.1 && p.pos.z < b.z + b.hz + 0.1) {
      if (b.top <= p.pos.y + 0.25 && b.top > under) under = b.top;
    }
  }
  if (under > -900) {
    blobShadow.visible = true;
    blobShadow.position.set(p.pos.x, under + 0.025, p.pos.z);
    const hgt = Math.max(0, p.pos.y - under);
    const s = 1 + hgt * 0.06;
    blobShadow.scale.set(s, s, 1);
    blobShadow.material.opacity = clamp(0.62 - hgt * 0.055, 0.12, 0.62);
  } else {
    blobShadow.visible = false;
  }
}

function updateCamera(dt) {
  const p = player;
  cam.tx = damp(cam.tx, p.pos.x, 16, dt);
  cam.ty = damp(cam.ty, p.pos.y + 1.55, 12, dt);
  cam.tz = damp(cam.tz, p.pos.z, 16, dt);
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  camera.position.set(
    cam.tx - Math.sin(cam.yaw) * cp * cam.dist,
    cam.ty + sp * cam.dist,
    cam.tz - Math.cos(cam.yaw) * cp * cam.dist
  );
  if (camera.position.y < LAVA_Y + 1.2) camera.position.y = LAVA_Y + 1.2;
  camera.lookAt(cam.tx, cam.ty + 0.35, cam.tz);
}

function checkGameplay(dt, t) {
  const p = player;
  // checkpoints + finish
  if (p.grounded && p.groundBox) {
    const b = p.groundBox;
    if (b.isFinish) { winGame(); return; }
    if (b.cpIdx != null && b.cpIdx > state.cpIdx) activateCheckpoint(b.cpIdx);
    if (b.index != null && b.index > state.maxIndex) {
      state.maxIndex = Math.min(b.index, world.N - 1);
      if (world.lastMapCell !== state.maxIndex) { world.lastMapCell = state.maxIndex; drawMinimap(); }
    }
  }
  // coins
  for (let i = 0; i < coins.length; i++) {
    const c = coins[i];
    if (c.taken) continue;
    const dx = p.pos.x - c.x, dz = p.pos.z - c.z, dy = (p.pos.y + 1.0) - c.y;
    if (dx * dx + dz * dz < 1.2 && Math.abs(dy) < 1.6) {
      c.taken = true; c.g.visible = false;
      state.coins++;
      sfx.coin();
      burst(c.x, c.y, c.z, 1.0, 0.82, 0.35, 18, 3.2, 0.7);
      toast('Contribution coin ' + state.coins + ' / ' + state.coinsTotal);
    }
  }
  // kill-bars
  for (let i = 0; i < hazards.length; i++) {
    const h = hazards[i];
    const dx = p.pos.x - h.x, dz = p.pos.z - h.z;
    if (dx * dx + dz * dz > 36) continue;
    if (p.pos.y > h.top + 0.25) continue;       // jumped over it / still airborne
    if (p.pos.y + PH < h.y - 0.3) continue;
    const c = Math.cos(-h.ang), s = Math.sin(-h.ang);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const ax = Math.abs(lx);
    if (ax > h.gap && ax < h.outer && Math.abs(lz) < 0.34) { die(); return; }
  }
  // fell into the lava
  if (p.pos.y < LAVA_Y + 2.2) { die(); return; }
}

/* ======================================================================
   WORLD REBUILD / LOADING
   ====================================================================== */
async function ensureScene(progress) {
  if (!renderer) initRenderer();
  if (assetsReady) { progress(0.58, 'World engine ready'); return; }
  await buildMaterials(progress);
  progress(0.62, 'Raising the sky…'); await nextFrame();
  buildSkyAndEnv();
  buildLights();
  buildLava();
  buildPlayer();
  buildFx();
  assetsReady = true;
}

function queueBuild(fn) {
  buildQueue = buildQueue.then(fn, fn);
  return buildQueue;
}

async function buildAll(data, showLoading) {
  const prog = (p, label) => {
    if (showLoading) {
      $('load-fill').style.width = Math.round(p * 100) + '%';
      if (label) $('load-step').textContent = label;
    } else if (label) {
      $('start-msg').textContent = label + ' (' + Math.round(p * 100) + '%)';
    }
  };
  if (showLoading) showOverlay('loading');
  await ensureScene(prog);
  prog(0.66, 'Stacking ' + (Math.min(60, data.weeks | 0 || 53) * 7) + ' contribution platforms…'); await nextFrame();
  buildLevel(data);
  prog(0.92, 'Lighting the lava…'); await nextFrame();
  updateHudUser(data);
  resetRun();
  prog(1, 'World ready');
  await nextFrame();
  if (showLoading) hideOverlays();
}

/* ======================================================================
   MODES
   ====================================================================== */
function startRun() {
  initAudio();
  sfx.click();
  hideOverlays();
  $('hud').classList.add('on');
  $('touch').classList.add('on');
  resetRun();
  state.mode = 'countdown';
  state.countdown = 2.9;
  state._lastCount = -1;
  goT = 0;
  const c = $('count');
  c.className = '';
  c.textContent = '';
}
function pauseGame() {
  if (state.mode !== 'play') return;
  state.mode = 'paused';
  showOverlay('pause');
  if (document.pointerLockElement) { state.lastUnlock = performance.now(); document.exitPointerLock(); }
}
function resumeGame() {
  if (state.mode !== 'paused') return;
  state.mode = 'play';
  hideOverlays();
  lastT = performance.now();
}
function backToMenu() {
  state.mode = 'menu';
  if (document.pointerLockElement) document.exitPointerLock();
  $('hud').classList.remove('on');
  $('touch').classList.remove('on');
  if (playerGroup) playerGroup.visible = false;
  if (blobShadow) blobShadow.visible = false;
  $('btn-play').style.display = 'inline-block';
  showOverlay('start');
}
function updateMenuCamera(t) {
  if (world.levelGroup) {
    const a = t * 0.07 + 0.5;
    const cx = world.x0 - 4.0, cz = world.z0;
    camera.position.set(cx + Math.cos(a) * 25, 9.5 + Math.sin(t * 0.13) * 2.2, cz + Math.sin(a) * 25);
    camera.lookAt(cx + 9, 2.2, cz + 1.5);
  } else {
    camera.position.set(-134, 15, -38);
    camera.lookAt(0, 5, -8);
  }
}

/* ======================================================================
   MAIN LOOP
   ====================================================================== */
const FIXED = 1 / 120;
function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = Math.max(0.001, (now - lastT) / 1000);
  const dt = Math.min(0.1, rawDt);
  lastT = now;
  elapsed += dt;
  if (!renderer) return;

  // ambient animation
  if (skyMat) skyMat.uniforms.time.value = elapsed;
  if (TEX.lava) { TEX.lava.offset.x = (TEX.lava.offset.x + dt * 0.0055) % 1; TEX.lava.offset.y = (TEX.lava.offset.y + dt * 0.002) % 1; }
  if (skyMesh) skyMesh.position.copy(camera.position);
  if (fx.life) updateFx(dt);
  if (embers.pts) updateAmbientParticles(dt, elapsed);

  // animate coins, flags, hazards, beams
  for (let i = 0; i < coins.length; i++) {
    const c = coins[i];
    if (c.taken) continue;
    c.g.rotation.y = elapsed * 2.4 + c.ph;
    c.g.position.y = c.y + Math.sin(elapsed * 2 + c.ph) * 0.13;
  }
  for (let i = 1; i < checkpoints.length; i++) {
    const cp = checkpoints[i];
    if (cp.flag) cp.flag.rotation.y = Math.sin(elapsed * 2.6 + i) * 0.22;
    if (cp.padMat) cp.padMat.emissiveIntensity = (cp.active ? 0.95 : 0.5) + Math.sin(elapsed * 3 + i) * 0.18;
  }
  for (let i = 0; i < hazards.length; i++) {
    const h = hazards[i];
    h.ang += h.spd * dt;
    h.g.rotation.y = h.ang;
  }
  for (let i = 0; i < beams.length; i++) beams[i].material.opacity = 0.26 + Math.sin(elapsed * 1.7 + i) * 0.06;
  if (skyMat) { /* keep sky anchored */ }

  if (state.mode === 'menu') {
    updateMenuCamera(elapsed);
    if (world.levelGroup) {
      cam.tx = camera.position.x; cam.tz = camera.position.z;
    }
  } else if (state.mode === 'countdown') {
    state.countdown -= Math.min(0.5, rawDt);
    const n = Math.ceil(state.countdown);
    const c = $('count');
    if (state.countdown > 0) {
      if (n !== state._lastCount) {
        state._lastCount = n;
        c.textContent = String(n);
        c.className = 'on';
        sfx.tick();
        // restart pop animation
        c.style.transition = 'none'; c.style.transform = 'translate(-50%,-50%) scale(1.25)';
        requestAnimationFrame(() => { c.style.transition = ''; c.style.transform = ''; });
      }
      updatePlayerVisual(dt); updateCamera(dt);
    } else {
      state.mode = 'play';
      c.textContent = 'GO!'; c.className = 'on go';
      sfx.go();
      goT = 0.7;
      state.time = 0; acc = 0;
      lastT = now;
    }
  } else if (state.mode === 'play') {
    if (goT > 0) { goT -= dt; if (goT <= 0) $('count').className = ''; }
    state.time += dt;
    acc += dt;
    let steps = 0;
    while (acc >= FIXED && steps < 12 && state.mode === 'play') {
      stepPhysics(FIXED);
      checkGameplay(FIXED, elapsed);
      acc -= FIXED; steps++;
    }
    if (acc > FIXED) acc = 0;
    updatePlayerVisual(dt);
    updateCamera(dt);
    updateHud();
  } else if (state.mode === 'paused' || state.mode === 'won') {
    updatePlayerVisual(dt);
    // keep camera still
  }

  // keep sun shadow frustum centred on the player
  if (sun && playerGroup && playerGroup.visible) {
    const tx = player.pos.x, ty = player.pos.y, tz = player.pos.z;
    sun.target.position.set(tx, ty, tz);
    sun.position.set(tx + SUN_DIR.x * 130, ty + SUN_DIR.y * 130, tz + SUN_DIR.z * 130);
  } else if (sun) {
    sun.target.position.set(camera.position.x, 0, camera.position.z);
    sun.position.set(camera.position.x + SUN_DIR.x * 130, SUN_DIR.y * 130, camera.position.z + SUN_DIR.z * 130);
  }
  if (toastT > 0) { toastT -= dt; }

  renderer.render(scene, camera);
}

/* ======================================================================
   UI WIRING + BOOT
   ====================================================================== */
function setStartStats(data) {
  const st = computeStats(data);
  $('ss-plat').textContent = String(st.platforms);
  $('ss-contrib').textContent = st.total.toLocaleString('en-US');
  $('ss-cp').textContent = String(st.checkpoints);
  $('ss-coins').textContent = String(st.coins);
}

function wireUI() {
  const input = $('ghuser');
  const msg = $('start-msg');
  const btnBuild = $('btn-build');
  const btnPlay = $('btn-play');
  const startAvatar = $('start-avatar');

  input.addEventListener('input', () => {
    const v = input.value.trim() || 'rhozyn';
    if (startAvatar) startAvatar.src = 'https://github.com/' + encodeURIComponent(v) + '.png?size=96';
    const cur = world.data && world.data.user;
    if (cur && v.toLowerCase() === String(cur).toLowerCase()) {
      setStartStats(world.data);
      msg.className = '';
      msg.textContent = 'World for @' + cur + ' is ready — press ENTER THE OBBY.';
    }
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); btnBuild.click(); }
    e.stopPropagation();
  });

  async function buildAndPlay() {
    const user = (input.value || '').trim() || 'rhozyn';
    if (!GH_USER_RE.test(user)) { msg.className = 'err'; msg.textContent = 'That is not a valid GitHub username.'; return; }
    initAudio(); sfx.click();
    const cur = world.data && world.data.user;
    if (cur && user.toLowerCase() === String(cur).toLowerCase()) {
      await buildQueue;
      startRun();
      return;
    }
    btnBuild.disabled = true; btnPlay.style.display = 'none';
    msg.className = '';
    msg.textContent = 'Fetching @' + user + '’s contribution graph…';
    let data = await loadUserData(user);
    let simulated = false;
    if (!validData(data)) {
      // GitHub unreachable (offline / all CORS proxies blocked): play a deterministic
      // simulated graph for this name instead of dead-ending.
      data = simulatedData(user);
      simulated = true;
    }
    setStartStats(data);
    let ok = true;
    await queueBuild(async () => {
      try { await buildAll(data, true); } catch (e) { ok = false; console.error(e); }
    });
    btnBuild.disabled = false;
    if (!ok) { msg.className = 'err'; msg.textContent = 'Could not build the world for @' + user + '.'; showOverlay('start'); return; }
    if (simulated) {
      msg.className = 'err';
      msg.textContent = 'GitHub was unreachable — playing a simulated graph for @' + user + '.';
    } else {
      msg.className = '';
      msg.textContent = 'World for @' + user + ' is ready.';
    }
    startRun();
  }

  btnBuild.addEventListener('click', buildAndPlay);
  btnPlay.addEventListener('click', async () => {
    initAudio(); sfx.click();
    await buildQueue;
    if (world.levelGroup) startRun();
  });

  $('btn-resume').addEventListener('click', () => { sfx.click(); resumeGame(); });
  $('btn-restart').addEventListener('click', () => { sfx.click(); hideOverlays(); resetRun(); state.mode = 'countdown'; state.countdown = 2.4; state._lastCount = -1; $('count').className = ''; });
  $('btn-menu').addEventListener('click', () => { sfx.click(); backToMenu(); });
  $('btn-again').addEventListener('click', () => { sfx.click(); hideOverlays(); resetRun(); state.mode = 'countdown'; state.countdown = 2.4; state._lastCount = -1; $('count').className = ''; });
  $('btn-win-menu').addEventListener('click', () => { sfx.click(); backToMenu(); });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.mode === 'play') pauseGame();
  });
  window.addEventListener('pointerdown', () => initAudio(), { once: true });
  window.addEventListener('keydown', () => initAudio(), { once: true });

  // loading tips
  const tips = [
    'Every day of the contribution graph is one platform. Dark days are low, bright days are high.',
    'Weeks are checkpoints — touch the glowing pad and the flag turns green.',
    'Gold platforms hide a contribution coin and a spinning kill-bar. Jump it.',
    'Hold Space for a full jump, tap it for a short hop.',
    'Falling into the lava sends you back to the last checkpoint.',
    'Type any GitHub username to rebuild the canyon from their graph.'
  ];
  $('load-tip').textContent = tips[Math.floor(Math.random() * tips.length)];
}

async function boot() {
  wireUI();
  wireInput();
  lastT = performance.now();
  requestAnimationFrame(frame);

  // default graph: data.json (refreshed by the GitHub Action), fallback to simulated
  defaultDataPromise = (async () => {
    try {
      const r = await fetch('data.json?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) { const d = await r.json(); if (validData(d)) return d; }
    } catch (e) { /* ignore */ }
    return null;
  })();
  defaultData = await defaultDataPromise;
  if (!validData(defaultData)) defaultData = simulatedData('rhozyn');
  if (!defaultData.user) defaultData.user = 'rhozyn';

  setStartStats(defaultData);
  $('start-msg').textContent = 'Building the @' + defaultData.user + ' canyon…';
  $('btn-play').style.display = 'none';

  try {
    await queueBuild(async () => { await buildAll(defaultData, false); });
    $('start-msg').className = '';
    $('start-msg').textContent = 'World for @' + defaultData.user + ' is ready — press ENTER THE OBBY or type another username.';
    $('btn-play').style.display = 'inline-block';
  } catch (e) {
    console.error(e);
    $('start-msg').className = 'err';
    $('start-msg').textContent = 'WebGL could not start: ' + (e && e.message ? e.message : e);
  }
}

// expose a tiny debug/automation hook (used by the test harness, harmless in production)
window.__obby = {
  state: state, player: player, world: world, boxes: boxes, coins: coins, checkpoints: checkpoints, hazards: hazards,
  keys: keys, touch: touch,
  startRun: startRun, pauseGame: pauseGame, resumeGame: resumeGame, placeAtCheckpoint: placeAtCheckpoint,
  activateCheckpoint: activateCheckpoint, die: die, winGame: winGame, cam: cam,
  step: function (dt, n) { for (let i = 0; i < n; i++) { stepPhysics(dt); checkGameplay(dt, elapsed); } },
  loadData: function (data) { return queueBuild(function () { return buildAll(data, false); }); },
  teleport: function (i) { if (platforms[i]) { player.pos.set(platforms[i].x, platforms[i].top + 0.02, platforms[i].z); player.vel.set(0, 0, 0); cam.tx = player.pos.x; cam.ty = player.pos.y + 1.55; cam.tz = player.pos.z; } },
  info: function () { return { mode: state.mode, cp: state.cpIdx, cpTotal: state.cpTotal, coins: state.coins, coinsTotal: state.coinsTotal, falls: state.falls, time: state.time, W: world.W, N: world.N, boxes: boxes.length, hazards: hazards.length, pos: [player.pos.x, player.pos.y, player.pos.z], grounded: player.grounded }; },
  renderStats: function () { return renderer ? { calls: renderer.info.render.calls, tris: renderer.info.render.triangles, geoms: renderer.info.memory.geometries, tex: renderer.info.memory.textures } : null; }
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

})();
