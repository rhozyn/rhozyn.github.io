"use strict";
/* =====================================================================
   CONTRIBUTION STUNT — hyper-real stunt driving on a GitHub world
   The contribution graph of any GitHub user becomes a drivable,
   photoreal valley with a ski-jump tower. Real rigid-body vehicle
   physics, crumple-zone damage, procedural everything.
   ===================================================================== */

/* ---------------- tiny utils ---------------- */
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const TAU = Math.PI * 2;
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
const fmtInt = n => Math.round(n).toLocaleString("en-US");
const fmt1 = n => (Math.round(n * 10) / 10).toFixed(1);

/* deterministic value noise (2d) */
function makeNoise2D(seed) {
  const rng = mulberry32(seed);
  const perm = new Uint8Array(512);
  const grad = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; grad[i] = rng(); }
  for (let i = 255; i > 0; i--) { const j = (rng() * (i + 1)) | 0; const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  function val(ix, iz) { return grad[perm[(ix & 255) + perm[iz & 255]]]; }
  return function (x, z) {
    const x0 = Math.floor(x), z0 = Math.floor(z);
    const fx = x - x0, fz = z - z0;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = val(x0, z0), b = val(x0 + 1, z0), c = val(x0, z0 + 1), d = val(x0 + 1, z0 + 1);
    return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
  };
}
function fbm2(noise, x, z, oct, lac, gain) {
  let a = 1, f = 1, s = 0, norm = 0;
  for (let i = 0; i < oct; i++) { s += a * noise(x * f, z * f); norm += a; a *= gain; f *= lac; }
  return s / norm;
}

/* ---------------- audio (all synthesized, no assets) ---------------- */
const Snd = {
  ctx: null, master: null, started: false, muted: false,
  engine: null, windG: null, squealG: null, noiseBuf: null,
  init() {
    if (this.started) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.started = true;
    const master = this.master = ctx.createGain();
    master.gain.value = 0.85;
    master.connect(ctx.destination);

    // shared noise buffer
    const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noiseBuf = nb;

    // engine: 3 oscillators -> shaper -> lowpass -> gain
    const eg = ctx.createGain(); eg.gain.value = 0;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 2.2); }
    shaper.curve = curve;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900; lp.Q.value = 2;
    const o1 = ctx.createOscillator(); o1.type = "sawtooth";
    const o2 = ctx.createOscillator(); o2.type = "square";
    const o3 = ctx.createOscillator(); o3.type = "sawtooth";
    const g1 = ctx.createGain(); g1.gain.value = 0.5;
    const g2 = ctx.createGain(); g2.gain.value = 0.22;
    const g3 = ctx.createGain(); g3.gain.value = 0.3;
    o1.connect(g1); g1.connect(shaper);
    o2.connect(g2); g2.connect(shaper);
    o3.connect(g3); g3.connect(shaper);
    shaper.connect(lp); lp.connect(eg); eg.connect(master);
    o1.start(); o2.start(); o3.start();
    this.engine = { o1, o2, o3, g: eg, lp, base: 55 };

    // wind: noise -> bandpass -> gain
    const wsrc = ctx.createBufferSource(); wsrc.buffer = nb; wsrc.loop = true;
    const wf = ctx.createBiquadFilter(); wf.type = "bandpass"; wf.frequency.value = 420; wf.Q.value = 0.6;
    const wg = ctx.createGain(); wg.gain.value = 0;
    wsrc.connect(wf); wf.connect(wg); wg.connect(master); wsrc.start();
    this.windG = wg;

    // tire squeal: noise -> bandpass high -> gain
    const ssrc = ctx.createBufferSource(); ssrc.buffer = nb; ssrc.loop = true;
    const sf = ctx.createBiquadFilter(); sf.type = "bandpass"; sf.frequency.value = 2100; sf.Q.value = 7;
    const sg = ctx.createGain(); sg.gain.value = 0;
    ssrc.connect(sf); sf.connect(sg); sg.connect(master); ssrc.start();
    this.squealG = sg;
  },
  resume() { if (this.ctx && this.ctx.state === "suspended") this.ctx.resume(); },
  setMuted(m) { this.muted = m; if (this.master) this.master.gain.value = m ? 0 : 0.85; },
  /* rpm01: 0..1 engine rpm, thr: 0..1 throttle, ev: electric whine instead of rumble */
  engineUpdate(rpm01, thr, alive, ev, speed) {
    if (!this.started) return;
    const e = this.engine, t = this.ctx.currentTime;
    const f = e.base * (0.7 + rpm01 * 3.4) * (ev ? 3.2 : 1);
    e.o1.frequency.setTargetAtTime(f, t, 0.03);
    e.o2.frequency.setTargetAtTime(f * 0.503, t, 0.03);
    e.o3.frequency.setTargetAtTime(f * (ev ? 2.01 : 1.5), t, 0.03);
    e.lp.frequency.setTargetAtTime(500 + rpm01 * 5200 + thr * 900, t, 0.05);
    const vol = alive ? (0.05 + thr * 0.16 + rpm01 * 0.1) * (ev ? 0.55 : 1) : 0;
    e.g.gain.setTargetAtTime(vol, t, 0.08);
    this.windG.gain.setTargetAtTime(alive ? clamp(speed / 55, 0, 1) * 0.16 : 0, t, 0.15);
  },
  squeal(amount) {
    if (!this.started) return;
    this.squealG.gain.setTargetAtTime(clamp(amount, 0, 1) * 0.14, this.ctx.currentTime, 0.05);
  },
  burst(freq, dur, vol, type) {
    if (!this.started || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = type || "sine"; o.frequency.value = freq;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  },
  noise(dur, vol, f, q, type) {
    if (!this.started || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const fl = ctx.createBiquadFilter(); fl.type = type || "bandpass"; fl.frequency.value = f; fl.Q.value = q || 1;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(fl); fl.connect(g); g.connect(this.master); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.02);
  },
  impact(strength) { // 0..1
    const s = clamp(strength, 0.05, 1);
    this.noise(0.12 + s * 0.2, 0.25 + s * 0.5, 240 + s * 300, 0.8, "lowpass");
    this.burst(58 + s * 30, 0.22 + s * 0.2, 0.3 + s * 0.4, "sine");
    if (s > 0.4) { this.noise(0.3, 0.2 * s, 3200, 3); this.burst(180, 0.15, 0.2 * s, "square"); }
  },
  scrape() { this.noise(0.09, 0.1, 2600, 4); },
  thud() { this.burst(70, 0.14, 0.25, "sine"); this.noise(0.1, 0.16, 300, 1, "lowpass"); },
  shatter() { this.noise(0.25, 0.3, 4200, 2); this.burst(880, 0.1, 0.12, "triangle"); },
  beep(f, d, v) { this.burst(f, d || 0.12, v || 0.18, "triangle"); },
  go() { this.burst(880, 0.3, 0.22, "triangle"); this.burst(1320, 0.34, 0.14, "sine"); },
  record() { [660, 880, 1100, 1320].forEach((f, i) => setTimeout(() => this.burst(f, 0.18, 0.16, "triangle"), i * 90)); },
  wreck() { this.noise(0.7, 0.5, 200, 0.7, "lowpass"); this.burst(48, 0.8, 0.4, "sawtooth"); },
  perfect() { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => this.burst(f, 0.16, 0.15, "sine"), i * 70)); }
};

/* ---------------- GitHub contribution data ---------------- */
const GH_USER_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
const PROXIES = [
  u => "https://corsproxy.io/?url=" + encodeURIComponent(u),
  u => "https://api.allorigins.win/raw?url=" + encodeURIComponent(u),
  u => "https://api.codetabs.com/v1/proxy?quest=" + encodeURIComponent(u)
];

function parseContribSvg(svg) {
  const cells = [];
  const re = /<td\b[^>]*>/g;
  let m;
  while ((m = re.exec(svg))) {
    const tag = m[0];
    if (tag.indexOf("ContributionCalendar-day") === -1) continue;
    const dm = tag.match(/data-date="(\d{4}-\d{2}-\d{2})"/), lm = tag.match(/data-level="(\d)"/);
    if (!dm || !lm) continue;
    const iso = dm[1], level = Math.min(parseInt(lm[1], 10), 4);
    const d = new Date(iso + "T12:00:00Z");
    if (isNaN(d.getTime())) continue;
    const body = svg.slice(m.index + m[0].length, m.index + m[0].length + 800);
    const cm = body.match(/>\s*(No|[\d,]+)\s+contributions?\s+on\s/i) || body.match(/([\d,]+)\s+contribution/);
    const count = cm ? (cm[1].toLowerCase() === "no" ? 0 : parseInt(cm[1].replace(/,/g, ""), 10)) : (level ? 1 : 0);
    cells.push({ date: iso, weekday: (d.getUTCDay() + 6) % 7, level, count });
  }
  const byDate = new Map();
  for (const c of cells) byDate.set(c.date, c);
  const uniq = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (uniq.length < 50) return null;
  const d0 = new Date(uniq[0].date + "T12:00:00Z");
  let weeks = 0;
  for (const c of uniq) {
    c.week = Math.round((new Date(c.date + "T12:00:00Z") - d0) / 6048e5);
    weeks = Math.max(weeks, c.week + 1);
  }
  return {
    user: null, generated: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    first_date: uniq[0].date, last_date: uniq[uniq.length - 1].date,
    total: uniq.reduce((a, c) => a + c.count, 0), weeks, cells: uniq
  };
}

async function fetchContribSvg(user) {
  const url = "https://github.com/users/" + encodeURIComponent(user) + "/contributions";
  for (const px of PROXIES) {
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 9000);
      const r = await fetch(px(url), { signal: ctrl.signal });
      clearTimeout(to);
      if (!r.ok) continue;
      const txt = await r.text();
      if (txt.indexOf("ContributionCalendar-day") !== -1) return txt;
    } catch (e) { /* next proxy */ }
  }
  return null;
}

function validData(d) {
  return !!(d && Array.isArray(d.cells) && d.cells.length >= 50 && d.weeks > 0);
}

/* Deterministic simulated graph so the game always works offline / for unreachable users. */
function simulatedData(user) {
  const rng = mulberry32(hashStr("stunt::" + user));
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
    const wd = (d.getUTCDay() + 6) % 7;
    const r = rng();
    let count = 0;
    const active = wd < 5 ? 0.62 : 0.34;
    if (r < active) count = 1 + Math.floor(Math.pow(rng(), 2.1) * 18);
    if (rng() < 0.05) count += 8 + Math.floor(rng() * 22); // burst days
    const level = count === 0 ? 0 : count <= 2 ? 1 : count <= 6 ? 2 : count <= 12 ? 3 : 4;
    total += count;
    cells.push({ date: iso, weekday: wd, level, count });
  }
  const d0 = new Date(cells[0].date + "T12:00:00Z");
  let weeks = 0;
  for (const c of cells) { c.week = Math.floor((new Date(c.date + "T12:00:00Z") - d0) / 6048e5); weeks = Math.max(weeks, c.week + 1); }
  return { user, generated: new Date().toISOString(), first_date: cells[0].date, last_date: cells[cells.length - 1].date, total, weeks, cells };
}

/* Load graph: cached data.json (rhozyn) -> live proxies -> simulated fallback. */
async function loadGraph(user, onStep) {
  user = (user || "rhozyn").toLowerCase();
  if (user === "rhozyn") {
    try {
      if (onStep) onStep("Loading cached graph…");
      const r = await fetch("data.json?t=" + Date.now(), { cache: "no-store" });
      if (r.ok) {
        const d = await r.json();
        if (validData(d)) { d.user = "rhozyn"; return { data: d, source: "cached" }; }
      }
    } catch (e) { /* fall through */ }
  }
  if (onStep) onStep("Fetching live graph from github.com…");
  const svg = await fetchContribSvg(user);
  if (svg) {
    const d = parseContribSvg(svg);
    if (d) { d.user = user; return { data: d, source: "live" }; }
  }
  if (onStep) onStep("Live fetch blocked — building a simulated graph…");
  return { data: simulatedData(user), source: "sim" };
}

function graphStats(d) {
  let total = 0, days = 0, max = 0, maxDate = "";
  for (const c of d.cells) {
    total += c.count;
    if (c.count > 0) days++;
    if (c.count > max) { max = c.count; maxDate = c.date; }
  }
  return { total, days, max, maxDate, weeks: d.weeks };
}

/* =====================================================================
   WORLD — layout constants
   The contribution grid becomes a ridge running east–west. West of it
   stands the ski-jump tower: platform → in-run → takeoff lip → gap →
   landing hill → outrun, then the open contribution valley.
   ===================================================================== */
const W = {
  x0: -460, x1: 380, z0: -170, z1: 170, res: 2,
  cell: 7,
  ridgeX0: -40,                 // x of week-0 cell edge; ridge runs +x
  platX0: -406, platX1: -396, platY: 52,     // start platform (top of tower)
  inrunX0: -396, inrunX1: -290, inrunDrop: 36, // 52 -> 16 nominal drop
  lipX0: -290, lipX1: -281, lipRise: 1.6, lipSlope: 0.26, // cubic spine -> lip, launch ~14.6°
  gapX1: -269,                                  // landing hill starts here
  hillX0: -269, hillX1: -129, hillTop: 16.0, hillBase: 0.8, hillExp: 3.1,
  hillHalfW: 19, hillFall: 26,
  runX1: -55,                                    // outrun ends, valley begins
  inrunHalfW: 8.0, inrunFall: 5.0,
  lipWorldX: -281,                               // jump distance datum
  kPoint: 48,                                    // K-point, meters from lip
  spawnX: -400, spawnY: 52
};

const World = {
  data: null, stats: null, source: "cached", user: "rhozyn",
  seed: 0, noise: null, noiseB: null,
  plateaus: null, maxCount: 1, weeks: 53,
  H: null, NX: 0, NZ: 0, nrmX: null, nrmY: null, nrmZ: null, zones: null,
  group: null, disposables: [],
  monoliths: [], kickers: [],
  minimapBase: null,
  built: false
};

/* corridor surface heights (null when outside).
   The in-run + lip is ONE cubic-Hermite spine (C² continuous): flat at the
   platform, ~27° accelerating drop, soft valley, launch kick at the lip.
   The old t^1.4 / u^1.15 pair met in a concave slope break (-25° -> 0° within
   half a metre) that slammed every car coming down the track. */
function structInrun(x) {
  if (x >= W.platX0 && x < W.inrunX0) return W.platY;
  if (x >= W.inrunX0 && x <= W.lipX1) {
    const L = W.lipX1 - W.inrunX0;                  // 115 m spine
    const t = (x - W.inrunX0) / L;
    const h0 = W.platY;                            // 52 m at the platform
    const h1 = W.platY - W.inrunDrop + W.lipRise;  // 17.6 m at the lip tip
    const t2 = t * t, t3 = t2 * t;
    // Hermite basis with zero slope at the platform end (m0 = 0):
    return h0 * (2 * t3 - 3 * t2 + 1) + h1 * (3 * t2 - 2 * t3) + (W.lipSlope * L) * (t3 - t2);
  }
  return null;
}
function structHill(x) {
  if (x >= W.hillX0 && x <= W.hillX1) {
    const u = (x - W.hillX0) / (W.hillX1 - W.hillX0);
    return W.hillBase + (W.hillTop - W.hillBase) * Math.pow(1 - u, W.hillExp);
  }
  if (x > W.hillX1 && x <= W.runX1) { // outrun blends down to valley
    const u = (x - W.hillX1) / (W.runX1 - W.hillX1);
    return W.hillBase * (1 - smoothstep(0, 1, u));
  }
  return null;
}

/* analytic terrain height — sampled once into the heightfield */
function terrainHeightAt(x, z) {
  const nA = World.noise, nB = World.noiseB;
  // valley floor with gentle dunes
  let h = 0.55 + fbm2(nA, x * 0.016, z * 0.016, 4, 2.1, 0.55) * 2.6
              + fbm2(nB, x * 0.09, z * 0.09, 2, 2, 0.5) * 0.5;
  // rim mountains closing the world
  const cx = (W.x0 + W.x1) / 2, hx = (W.x1 - W.x0) / 2, hz = (W.z1 - W.z0) / 2;
  const dx = Math.max(0, Math.abs(x - cx) - (hx - 78));
  const dz = Math.max(0, Math.abs(z) - (hz - 58));
  const d = Math.max(dx, dz) + 0.4 * Math.min(dx, dz);
  if (d > 0) {
    let rim = smoothstep(0, 95, d) * 48;
    rim *= 0.7 + 0.6 * fbm2(nB, x * 0.013, z * 0.013, 3, 2, 0.5);
    if (rim > h) h = rim;
  }
  // contribution ridge
  const wz = 1 - smoothstep(23, 40, Math.abs(z));
  if (wz > 0) {
    const wx1 = W.ridgeX0 + World.weeks * W.cell;
    const wx = smoothstep(W.ridgeX0 - 9, W.ridgeX0 + 3, x) * (1 - smoothstep(wx1 - 3, wx1 + 9, x));
    if (wx > 0) {
      const u = (x - W.ridgeX0) / W.cell - 0.5;       // cell-space coords
      const v = z / W.cell + 3;                        // day axis: cell d sits at z=(d-3)*cell
      const p = samplePlateauBilinear(u, v);
      const rn = (fbm2(nA, x * 0.05, z * 0.05, 3, 2, 0.5) - 0.45) * 2.2;
      const rh = (p + rn) * wz * wx;
      if (rh > h) h = rh;
    }
  }
  // ski-jump structures (corridor masks make trestle / embankment)
  const sIn = structInrun(x);
  if (sIn !== null) {
    const m = 1 - smoothstep(W.inrunHalfW, W.inrunHalfW + W.inrunFall, Math.abs(z));
    if (m > 0) { const sh = sIn * m; if (sh > h) h = sh; }
  }
  const sHi = structHill(x);
  if (sHi !== null) {
    const m = 1 - smoothstep(W.hillHalfW, W.hillHalfW + W.hillFall, Math.abs(z));
    if (m > 0) { const sh = sHi * m; if (sh > h) h = sh; }
  }
  // biggest-day kicker on the ridge
  for (const k of World.kickers) {
    if (x >= k.x0 && x <= k.x1 && Math.abs(z - k.zc) <= k.halfW + 1.4) {
      const mz = 1 - smoothstep(k.halfW, k.halfW + 1.4, Math.abs(z - k.zc));
      const t = (x - k.x0) / (k.x1 - k.x0);
      const kh = k.base + k.rise * Math.pow(t, 1.25);
      const sh = kh * mz;
      if (sh > h) h = sh;
    }
  }
  // rough gravel in the landing gap
  if (x > W.lipX1 - 2 && x < W.hillX0 + 2 && Math.abs(z) < W.hillHalfW + 8) {
    h += (fbm2(nB, x * 0.3, z * 0.3, 2, 2, 0.5) - 0.5) * 1.1;
  }
  return h;
}

function samplePlateauBilinear(u, v) {
  const P = World.plateaus, WKS = World.weeks;
  const cu = clamp(u, -0.4, WKS - 0.6), cv = clamp(v, -0.4, 6.4);
  const i0 = clamp(Math.floor(cu), 0, WKS - 1), j0 = clamp(Math.floor(cv), 0, 6);
  const i1 = clamp(i0 + 1, 0, WKS - 1), j1 = clamp(j0 + 1, 0, 6);
  const fu = cu - Math.floor(cu), fv = cv - Math.floor(cv);
  const a = P[j0 * WKS + i0], b = P[j0 * WKS + i1], c = P[j1 * WKS + i0], d = P[j1 * WKS + i1];
  return lerp(lerp(a, b, fu), lerp(c, d, fu), fv);
}

function zoneAt(x, z, h) {
  // 0 valley, 1 gravel gap, 2 concrete (in-run/platform/lip), 3 hill, 4 outrun, 5 ridge, 6 rim
  if (structInrun(x) !== null && Math.abs(z) < W.inrunHalfW + 2) return 2;
  if (x > W.lipX1 - 2 && x < W.hillX0 + 1 && Math.abs(z) < W.hillHalfW + 6) return 1;
  if (structHill(x) !== null) return (x <= W.hillX1 ? 3 : 4);
  const cx = (W.x0 + W.x1) / 2, hx = (W.x1 - W.x0) / 2, hz = (W.z1 - W.z0) / 2;
  const dx = Math.max(0, Math.abs(x - cx) - (hx - 78));
  const dz = Math.max(0, Math.abs(z) - (hz - 58));
  if (Math.max(dx, dz) > 4) return 6;
  const wz = 1 - smoothstep(23, 40, Math.abs(z));
  const wx1 = W.ridgeX0 + World.weeks * W.cell;
  if (wz > 0.25 && x > W.ridgeX0 - 8 && x < wx1 + 8) return 5;
  return 0;
}

/* fast bilinear height query on the baked heightfield (physics + camera) */
World.sample = function (x, z) {
  const fx = (x - W.x0) / W.res, fz = (z - W.z0) / W.res;
  const nx = World.NX, nz = World.NZ, H = World.H;
  const i = clamp(Math.floor(fx), 0, nx - 2), j = clamp(Math.floor(fz), 0, nz - 2);
  const tx = clamp(fx - i, 0, 1), tz = clamp(fz - j, 0, 1);
  const a = H[j * nx + i], b = H[j * nx + i + 1], c = H[(j + 1) * nx + i], d = H[(j + 1) * nx + i + 1];
  return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
};
World.normal = function (x, z, out) {
  const e = W.res;
  const nx = World.nrmX, nz = World.nrmZ, NX = World.NX;
  const fx = clamp((x - W.x0) / e, 0, NX - 1.001), fz = clamp((z - W.z0) / e, 0, World.NZ - 1.001);
  const i = Math.floor(fx), j = Math.floor(fz);
  const tx = fx - i, tz = fz - j;
  const id = j * NX + i;
  out.x = lerp(lerp(nx[id], nx[id + 1], tx), lerp(nx[id + NX], nx[id + NX + 1], tx), tz);
  out.y = lerp(lerp(World.nrmY[id], World.nrmY[id + 1], tx), lerp(World.nrmY[id + NX], World.nrmY[id + NX + 1], tx), tz);
  out.z = lerp(lerp(nz[id], nz[id + 1], tx), lerp(nz[id + NX], nz[id + NX + 1], tx), tz);
  return out;
};
World.zone = function (x, z) {
  const fx = clamp(Math.round((x - W.x0) / W.res), 0, World.NX - 1);
  const fz = clamp(Math.round((z - W.z0) / W.res), 0, World.NZ - 1);
  return World.zones[fz * World.NX + fx];
};

/* =====================================================================
   RENDERER / SKY / LIGHTS — built once, shared across worlds
   ===================================================================== */
let renderer, scene, camera, sunLight, hemiLight, skyMat, skyDome;
const SUN_DIR = new THREE.Vector3(-0.62, 0.42, -0.52).normalize();

function initRenderer() {
  renderer = new THREE.WebGLRenderer({ canvas: $("gl"), antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xcdb697, 0.00102);

  camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 6500);
  camera.position.set(W.spawnX - 20, W.platY + 12, 26);

  // sky dome
  skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { uSun: { value: SUN_DIR.clone() }, uTime: { value: 0 } },
    vertexShader: `
      varying vec3 vDir;
      void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform vec3 uSun; uniform float uTime;
      varying vec3 vDir;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
      float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),f.x), mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),f.x), f.y); }
      float fbm(vec2 p){ float s=0.0, a=0.5; for(int i=0;i<5;i++){ s+=a*vnoise(p); p*=2.03; a*=0.5; } return s; }
      void main(){
        vec3 d = normalize(vDir);
        float y = d.y;
        vec3 zenith = vec3(0.15,0.34,0.72);
        vec3 mid    = vec3(0.55,0.68,0.88);
        vec3 horizon= vec3(0.92,0.80,0.61);
        vec3 col = mix(horizon, mid, smoothstep(0.0,0.18,y));
        col = mix(col, zenith, smoothstep(0.14,0.75,y));
        float sd = max(dot(d, uSun), 0.0);
        col += vec3(1.0,0.86,0.62)*pow(sd, 900.0)*9.0;
        col += vec3(1.0,0.76,0.46)*pow(sd, 24.0)*0.34;
        col += vec3(1.0,0.62,0.32)*pow(sd, 4.0)*0.10;
        if(y > 0.015){
          vec2 pp = d.xz/(y+0.08)*0.9;
          float c = fbm(pp*1.35 + vec2(uTime*0.006, uTime*0.0022));
          float cov = smoothstep(0.52,0.80,c)*smoothstep(0.015,0.12,y)*(1.0-smoothstep(0.5,0.95,y)*0.45);
          vec3 cc = mix(vec3(0.72,0.70,0.71), vec3(1.0,0.97,0.92), pow(sd,3.0)*0.7+0.3);
          cc += vec3(1.0,0.8,0.55)*pow(sd,40.0)*0.55;
          col = mix(col, cc, cov*0.85);
        }
        col = mix(col, vec3(0.80,0.72,0.58), smoothstep(0.0,-0.14,y));
        gl_FragColor = vec4(col, 1.0);
      }`
  });
  const skyGeo = new THREE.SphereGeometry(3200, 32, 20);
  skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.frustumCulled = false;
  scene.add(skyDome);

  // environment map from the sky (PBR reflections for cars)
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const skyScene = new THREE.Scene();
    const dome2 = new THREE.Mesh(skyGeo, skyMat);
    skyScene.add(dome2);
    const rt = pmrem.fromScene(skyScene, 0.02, 1, 4000);
    scene.environment = rt.texture;
    pmrem.dispose();
  } catch (e) { console.warn("env map failed", e); }

  // lights — warm key (sun), cool fill from the opposite side, sky bounce
  sunLight = new THREE.DirectionalLight(0xffe0b4, 2.7);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  const sc = sunLight.shadow.camera;
  sc.left = -85; sc.right = 85; sc.top = 85; sc.bottom = -85; sc.near = 20; sc.far = 760;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.6;
  scene.add(sunLight);
  scene.add(sunLight.target);
  const fillLight = new THREE.DirectionalLight(0xa9c6ee, 0.5);
  fillLight.position.set(180, 140, 240);
  scene.add(fillLight);
  hemiLight = new THREE.HemisphereLight(0xbdd7f7, 0x6f5f47, 0.78);
  scene.add(hemiLight);
}

function updateSunShadow(fx, fy, fz) {
  sunLight.position.set(fx + SUN_DIR.x * 320, fy + SUN_DIR.y * 320, fz + SUN_DIR.z * 320);
  sunLight.target.position.set(fx, fy, fz);
}

/* =====================================================================
   WORLD BUILD
   ===================================================================== */
function nextFrame() { return new Promise(r => requestAnimationFrame(() => r())); }

function makeDetailTexture() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1024;
  const g = cv.getContext("2d");
  const rng = mulberry32(1234);
  g.fillStyle = "#f2efe8";
  g.fillRect(0, 0, 1024, 1024);
  // broad tonal patches — read as natural variation from a distance
  for (let i = 0; i < 34; i++) {
    const x = rng() * 1024, y = rng() * 1024, r = 60 + rng() * 190;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, rng() > 0.5 ? "rgba(92,86,68,0.10)" : "rgba(255,252,240,0.10)");
    gr.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
  }
  // mid-scale mottling — dirt and grass clusters
  for (let i = 0; i < 950; i++) {
    const x = rng() * 1024, y = rng() * 1024, r = 2 + rng() * 9;
    const v = 148 + Math.floor(rng() * 72);
    g.fillStyle = `rgba(${v},${v - 6},${v - 20},${0.05 + rng() * 0.08})`;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
  }
  // fine gravel speckle
  for (let i = 0; i < 16000; i++) {
    const x = rng() * 1024, y = rng() * 1024, s = rng() * 2.6 + 0.5;
    const v = 118 + Math.floor(rng() * 112);
    g.fillStyle = `rgba(${v},${v - 8},${v - 22},${0.06 + rng() * 0.10})`;
    g.fillRect(x, y, s, s * (0.6 + rng()));
  }
  // faint wind cracks / worn lines
  g.lineWidth = 1;
  for (let i = 0; i < 110; i++) {
    let x = rng() * 1024, y = rng() * 1024;
    g.strokeStyle = `rgba(96,90,74,${0.05 + rng() * 0.07})`;
    g.beginPath(); g.moveTo(x, y);
    for (let s = 0; s < 5; s++) { x += (rng() - 0.5) * 48; y += (rng() - 0.5) * 48; g.lineTo(x, y); }
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set((W.x1 - W.x0) / 26, (W.z1 - W.z0) / 26);
  tex.encoding = THREE.sRGBEncoding;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

function makeTextTexture(w, h, draw) {
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  draw(cv.getContext("2d"), w, h);
  const tex = new THREE.CanvasTexture(cv);
  tex.encoding = THREE.sRGBEncoding;
  tex.anisotropy = 4;
  return tex;
}

const ZONE_COLORS = {
  valley:  [0x7d744f, 0x8a7d5c, 0x6f7a4a],
  gravel:  [0x77726a, 0x6e6a63, 0x827d74],
  concrete:[0xa9a49a, 0x9d988e, 0xb2ada2],
  hill:    [0x5f8b46, 0x6f9a50, 0x578040],
  outrun:  [0x8a7657, 0x7d6c50, 0x94805f],
  rock:    0x6b6459,
  rimRock: [0x6e675e, 0x57514a],
  snow:    0xe6ebef
};

function buildTerrainMesh() {
  const NX = World.NX, NZ = World.NZ, res = W.res;
  const pos = new Float32Array(NX * NZ * 3);
  const col = new Float32Array(NX * NZ * 3);
  const uv = new Float32Array(NX * NZ * 2);
  const idx = new Uint32Array((NX - 1) * (NZ - 1) * 6);
  const cA = new THREE.Color(), cB = new THREE.Color(), cC = new THREE.Color();
  const rng = mulberry32(World.seed ^ 0x9e37);

  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      const id = j * NX + i;
      const x = W.x0 + i * res, z = W.z0 + j * res;
      pos[id * 3] = x; pos[id * 3 + 1] = World.H[id]; pos[id * 3 + 2] = z;
      uv[id * 2] = i / (NX - 1); uv[id * 2 + 1] = j / (NZ - 1);
      // color
      const zone = World.zones[id];
      const h = World.H[id];
      const slope = 1 - World.nrmY[id];
      let base;
      const n = rng();
      if (zone === 2) { base = cA.setHex(ZONE_COLORS.concrete[Math.floor(n * 3) % 3]); }
      else if (zone === 1) { base = cA.setHex(ZONE_COLORS.gravel[Math.floor(n * 3) % 3]); }
      else if (zone === 3) { base = cA.setHex(ZONE_COLORS.hill[Math.floor(n * 3) % 3]); }
      else if (zone === 4) { base = cA.setHex(ZONE_COLORS.outrun[Math.floor(n * 3) % 3]); }
      else if (zone === 5) {
        if (h > 15.2) base = cA.setHex(ZONE_COLORS.snow).lerp(cB.setHex(0xb9c4c9), smoothstep(15.2, 13.5, h) * 0.7 + n * 0.2);
        else if (h > 11.5) base = cA.setHex(0x47763a).lerp(cB.setHex(0x5d8a44), n * 0.8);
        else if (h > 7.5) base = cA.setHex(0x5d8a44).lerp(cB.setHex(0x77854a), n * 0.8);
        else base = cA.setHex(0x77744e).lerp(cB.setHex(0x8a7d55), n);
      }
      else if (zone === 6) {
        base = cA.setHex(ZONE_COLORS.rimRock[Math.floor(n * 2) % 2]);
        if (h > 26) base.lerp(cB.setHex(ZONE_COLORS.snow), smoothstep(26, 38, h) * (0.55 + n * 0.4));
      }
      else { // valley
        base = cA.setHex(ZONE_COLORS.valley[Math.floor(n * 3) % 3]);
        base.lerp(cB.setHex(0x5f6b3e), smoothstep(3.2, 1.0, h) * 0.35); // darker in dips
      }
      // rocky on steep slopes (not on concrete)
      if (slope > 0.5 && zone !== 2) {
        cC.setHex(ZONE_COLORS.rock);
        base.lerp(cC, smoothstep(0.5, 0.85, slope) * 0.85);
      }
      // brightness: fine jitter + broad macro patches (kills the flat look)
      const macro = fbm2(World.noiseB, x * 0.014, z * 0.014, 3, 2.1, 0.55);
      const jit = 0.9 + rng() * 0.1 + (macro - 0.5) * 0.17;
      col[id * 3] = base.r * jit; col[id * 3 + 1] = base.g * jit; col[id * 3 + 2] = base.b * jit;
    }
  }
  let k = 0;
  for (let j = 0; j < NZ - 1; j++) {
    for (let i = 0; i < NX - 1; i++) {
      const a = j * NX + i, b = a + 1, c = a + NX, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b;
      idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, map: makeDetailTexture(), roughness: 0.95, metalness: 0.0
  });
  World.disposables.push(mat, geo, mat.map);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.name = "terrain";
  World.group.add(mesh);
}

/* ribbon wall following the in-run profile (steel guard walls) */
function buildInrunWalls() {
  const xs = [];
  for (let x = W.platX0; x <= W.lipX1 + 0.01; x += 3) xs.push(x);
  const mat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.45, metalness: 0.8, side: THREE.DoubleSide });
  World.disposables.push(mat);
  for (const s of [1, -1]) {
    const zIn = s * (W.inrunHalfW + 0.15), zOut = s * (W.inrunHalfW + 0.85);
    const pos = [], idx = [];
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i], y = structInrun(x) !== null ? structInrun(x) : W.platY - W.inrunDrop;
      pos.push(x, y + 1.5, zIn, x, y - 0.5, zIn, x, y + 1.5, zOut, x, y - 0.5, zOut);
    }
    for (let i = 0; i < xs.length - 1; i++) {
      const a = i * 4, b = (i + 1) * 4;
      idx.push(a, b, b + 1, a, b + 1, a + 1);
      idx.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
      idx.push(a, a + 2, b + 2, a, b + 2, b);
      idx.push(a + 1, a + 3, b + 3, a + 1, b + 3, b + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    World.disposables.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true; m.receiveShadow = true;
    World.group.add(m);
  }
}

function buildStructures() {
  const steel = new THREE.MeshStandardMaterial({ color: 0x4a4e54, roughness: 0.55, metalness: 0.7 });
  const steelLight = new THREE.MeshStandardMaterial({ color: 0x8f959c, roughness: 0.5, metalness: 0.75 });
  const white = new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.6, metalness: 0.05 });
  const red = new THREE.MeshStandardMaterial({ color: 0xd8452c, roughness: 0.55, metalness: 0.1 });
  const orange = new THREE.MeshStandardMaterial({ color: 0xff8a2a, roughness: 0.6, metalness: 0.05, side: THREE.DoubleSide });
  World.disposables.push(steel, steelLight, white, red, orange);

  // --- tower supports under the in-run ---
  const pillarGeo = new THREE.BoxGeometry(0.5, 1, 0.5);
  const pillarMat = steel;
  World.disposables.push(pillarGeo);
  const stations = [];
  for (let x = W.inrunX0 + 8; x < W.lipX0 - 4; x += 15) stations.push(x);
  const pillars = new THREE.InstancedMesh(pillarGeo, pillarMat, stations.length * 2);
  pillars.castShadow = true;
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3();
  let pi = 0;
  for (const x of stations) {
    const g0 = World.sample(x, 0);
    const top = structInrun(x) - 0.4;
    const len = Math.max(1, top - g0);
    for (const z of [-4.6, 4.6]) {
      P.set(x, g0 + len / 2, z); S.set(1, len, 1); Q.identity();
      M.compose(P, Q, S);
      pillars.setMatrixAt(pi++, M);
    }
    // cross beam
    const beamGeo = new THREE.BoxGeometry(0.4, 0.4, 10.2);
    World.disposables.push(beamGeo);
    const beam = new THREE.Mesh(beamGeo, steel);
    beam.position.set(x, top - 0.6, 0);
    beam.castShadow = true;
    World.group.add(beam);
    // diagonal brace
    const dh = Math.max(2, top - g0 - 1);
    const bl = Math.hypot(13, dh);
    const braceGeo = new THREE.BoxGeometry(bl, 0.28, 0.28);
    World.disposables.push(braceGeo);
    for (const z of [-4.6, 4.6]) {
      const br = new THREE.Mesh(braceGeo, steel);
      br.position.set(x + 6.5, g0 + dh / 2, z);
      br.rotation.z = Math.atan2(dh, 13) * (x % 30 === 0 ? 1 : -1);
      br.castShadow = true;
      World.group.add(br);
    }
  }
  pillars.instanceMatrix.needsUpdate = true;
  World.group.add(pillars);

  // platform columns
  const colGeo = new THREE.BoxGeometry(0.9, W.platY, 0.9);
  World.disposables.push(colGeo);
  const cols = new THREE.InstancedMesh(colGeo, steel, 4);
  cols.castShadow = true;
  let ci = 0;
  for (const x of [W.platX0 + 2.5, W.platX1 - 1.5]) {
    for (const z of [-5.2, 5.2]) {
      P.set(x, W.platY / 2 + World.sample(x, z) * 0.2, z); S.set(1, 1, 1); Q.identity();
      M.compose(P, Q, S);
      cols.setMatrixAt(ci++, M);
    }
  }
  cols.instanceMatrix.needsUpdate = true;
  World.group.add(cols);

  // --- start gate + banner ---
  const postGeo = new THREE.BoxGeometry(0.45, 6.2, 0.45);
  World.disposables.push(postGeo);
  for (const z of [-5.8, 5.8]) {
    const post = new THREE.Mesh(postGeo, steelLight);
    post.position.set(W.platX0 + 1.5, W.platY + 3.1, z);
    post.castShadow = true;
    World.group.add(post);
  }
  const bannerTex = makeTextTexture(1024, 160, (g, w, h) => {
    g.fillStyle = "#171310"; g.fillRect(0, 0, w, h);
    g.strokeStyle = "#ffab3d"; g.lineWidth = 8; g.strokeRect(10, 10, w - 20, h - 20);
    g.fillStyle = "#ffab3d"; g.font = "900 64px 'Segoe UI',Arial"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("CONTRIBUTION STUNT", w / 2, h / 2 - 18);
    g.fillStyle = "#f4efe6"; g.font = "600 34px 'Segoe UI',Arial";
    g.fillText("@" + World.user + "  ·  " + fmtInt(World.stats.total) + " contributions", w / 2, h / 2 + 42);
  });
  const bannerMat = new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.8, side: THREE.DoubleSide });
  const bannerGeo = new THREE.PlaneGeometry(11.6, 1.9);
  World.disposables.push(bannerMat, bannerGeo, bannerTex);
  const banner = new THREE.Mesh(bannerGeo, bannerMat);
  banner.position.set(W.platX0 + 1.5, W.platY + 5.2, 0);
  banner.rotation.y = Math.PI / 2;
  World.group.add(banner);

  // --- hill distance lines + K-point ---
  const lineGeo = new THREE.BoxGeometry(0.5, 0.07, 33);
  World.disposables.push(lineGeo);
  const kSlope = x => {
    const a = structHill(x - 1), b = structHill(x + 1);
    return (a !== null && b !== null) ? (b - a) / 2 : 0;
  };
  for (let m = 10; m <= 130; m += 10) {
    const x = W.lipWorldX + m;
    const y = World.sample(x, 0);
    const isK = Math.abs(m - W.kPoint) < 5;
    const line = new THREE.Mesh(lineGeo, isK ? red : white);
    line.scale.x = isK ? 1.8 : 1;
    line.position.set(x, y + 0.06, 0);
    line.rotation.z = Math.atan(kSlope(x));
    line.receiveShadow = true;
    World.group.add(line);
  }
  // K-point flag posts
  for (const z of [-16.5, 16.5]) {
    const x = W.lipWorldX + W.kPoint;
    const y = World.sample(x, z);
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6);
    World.disposables.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, steelLight);
    pole.position.set(x, y + 1.3, z);
    World.group.add(pole);
    const flagGeo = new THREE.PlaneGeometry(0.85, 0.5);
    World.disposables.push(flagGeo);
    const flag = new THREE.Mesh(flagGeo, red);
    flag.position.set(x + 0.42, y + 2.3, z);
    World.group.add(flag);
  }

  // --- side flags along the hill embankments ---
  const flagPoleGeo = new THREE.CylinderGeometry(0.05, 0.05, 2.3, 5);
  const flagGeo2 = new THREE.PlaneGeometry(0.62, 0.38);
  World.disposables.push(flagPoleGeo, flagGeo2);
  const flagSpots = [];
  for (let m = 6; m <= 142; m += 16) {
    const x = W.lipWorldX + m;
    for (const z of [-(W.hillHalfW + 3.5), W.hillHalfW + 3.5]) {
      flagSpots.push([x, World.sample(x, z), z]);
    }
  }
  const fp = new THREE.InstancedMesh(flagPoleGeo, steelLight, flagSpots.length);
  const ff = new THREE.InstancedMesh(flagGeo2, orange, flagSpots.length);
  let fi = 0;
  for (const [x, y, z] of flagSpots) {
    P.set(x, y + 1.15, z); S.set(1, 1, 1); Q.identity(); M.compose(P, Q, S); fp.setMatrixAt(fi, M);
    P.set(x + 0.3, y + 2.0, z); Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), (fi % 2 ? 0.4 : -0.3)); M.compose(P, Q, S); ff.setMatrixAt(fi, M);
    fi++;
  }
  fp.instanceMatrix.needsUpdate = true; ff.instanceMatrix.needsUpdate = true;
  World.group.add(fp); World.group.add(ff);

  // --- broadcast masts ---
  for (const z of [-(W.hillHalfW + 17), W.hillHalfW + 17]) {
    const x = W.hillX0 + 34;
    const y = World.sample(x, z);
    const mastGeo = new THREE.BoxGeometry(0.5, 26, 0.5);
    World.disposables.push(mastGeo);
    const mast = new THREE.Mesh(mastGeo, steel);
    mast.position.set(x, y + 13, z);
    mast.castShadow = true;
    World.group.add(mast);
    const armGeo = new THREE.BoxGeometry(0.35, 0.35, 5.5);
    World.disposables.push(armGeo);
    const arm = new THREE.Mesh(armGeo, steel);
    arm.position.set(x, y + 25, z);
    World.group.add(arm);
    const camBoxGeo = new THREE.BoxGeometry(1.1, 0.8, 1.6);
    World.disposables.push(camBoxGeo);
    const camBox = new THREE.Mesh(camBoxGeo, steelLight);
    camBox.position.set(x, y + 24.2, z + (z > 0 ? -1.4 : 1.4));
    World.group.add(camBox);
    const lampGeo = new THREE.SphereGeometry(0.22, 8, 6);
    World.disposables.push(lampGeo);
    const lampMat = new THREE.MeshStandardMaterial({ color: 0x330b06, emissive: 0xff2a1a, emissiveIntensity: 2.2 });
    World.disposables.push(lampMat);
    const lamp = new THREE.Mesh(lampGeo, lampMat);
    lamp.position.set(x, y + 26.3, z);
    World.group.add(lamp);
  }

  // --- biggest-day kicker: stripe overlay + sign ---
  for (const k of World.kickers) {
    const stripeTex = makeTextTexture(256, 256, (g, w2, h2) => {
      g.fillStyle = "#c9c4b8"; g.fillRect(0, 0, w2, h2);
      g.fillStyle = "#e8b21f";
      for (let i = -h2; i < w2; i += 42) {
        g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 21, 0); g.lineTo(i + 21 + h2, h2); g.lineTo(i + h2, h2); g.fill();
      }
      g.fillStyle = "rgba(40,36,30,0.25)";
      for (let i = 0; i < 500; i++) g.fillRect(Math.random() * w2, Math.random() * h2, 2, 2);
    });
    stripeTex.wrapS = stripeTex.wrapT = THREE.RepeatWrapping;
    const kickMat = new THREE.MeshStandardMaterial({ map: stripeTex, roughness: 0.85 });
    World.disposables.push(kickMat, stripeTex);
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.lineTo(k.x1 - k.x0, 0);
    shape.lineTo(k.x1 - k.x0, k.rise);
    shape.closePath();
    const wedgeGeo = new THREE.ExtrudeGeometry(shape, { depth: k.halfW * 2, bevelEnabled: false });
    wedgeGeo.translate(0, 0, -k.halfW);
    World.disposables.push(wedgeGeo);
    const wedge = new THREE.Mesh(wedgeGeo, kickMat);
    wedge.position.set(k.x0, k.base + 0.03, k.zc);
    wedge.castShadow = true; wedge.receiveShadow = true;
    World.group.add(wedge);
    // sign
    const sx = k.x0 - 3, sz = k.zc + k.halfW + 2.5;
    const sy = World.sample(sx, sz);
    const poleGeo2 = new THREE.CylinderGeometry(0.07, 0.07, 3.6, 6);
    World.disposables.push(poleGeo2);
    const pole2 = new THREE.Mesh(poleGeo2, steelLight);
    pole2.position.set(sx, sy + 1.8, sz);
    World.group.add(pole2);
    const signTex = makeTextTexture(512, 192, (g, w3, h3) => {
      g.fillStyle = "#171310"; g.fillRect(0, 0, w3, h3);
      g.strokeStyle = "#3ddc68"; g.lineWidth = 6; g.strokeRect(8, 8, w3 - 16, h3 - 16);
      g.fillStyle = "#3ddc68"; g.font = "800 40px 'Segoe UI',Arial"; g.textAlign = "center";
      g.fillText("BIGGEST DAY", w3 / 2, 62);
      g.fillStyle = "#f4efe6"; g.font = "900 56px 'Segoe UI',Arial";
      g.fillText(fmtInt(World.stats.max) + " contributions", w3 / 2, 126);
      g.fillStyle = "#b0a493"; g.font = "500 30px 'Segoe UI',Arial";
      g.fillText(World.stats.maxDate, w3 / 2, 168);
    });
    const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.8, side: THREE.DoubleSide });
    const signGeo = new THREE.PlaneGeometry(3.6, 1.35);
    World.disposables.push(signMat, signGeo, signTex);
    const sign = new THREE.Mesh(signGeo, signMat);
    sign.position.set(sx, sy + 3.4, sz);
    sign.rotation.y = -0.5;
    World.group.add(sign);
  }

  buildInrunWalls();
}

function buildProps() {
  const rng = mulberry32(World.seed ^ 0x51ab);

  // --- data monoliths on every active cell ---
  const cells = World.data.cells;
  const active = cells.filter(c => c.count > 0);
  const monoGeo = new THREE.BoxGeometry(1.5, 1, 1.5);
  const monoMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: 0x1fb457, emissiveIntensity: 0.5, roughness: 0.32, metalness: 0.15
  });
  World.disposables.push(monoGeo, monoMat);
  const monos = new THREE.InstancedMesh(monoGeo, monoMat, Math.max(1, active.length));
  monos.castShadow = true;
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3();
  const E = new THREE.Euler();
  const cLow = new THREE.Color(0x0e5c33), cHigh = new THREE.Color(0x5cf08a), cTmp = new THREE.Color();
  let mi = 0;
  World.monoliths = [];
  for (const c of active) {
    const w = c.week, d = c.weekday;
    if (w < 0 || w >= World.weeks) continue;
    const x = W.ridgeX0 + (w + 0.5) * W.cell, z = (d - 3) * W.cell;
    const cn = Math.log1p(c.count) / Math.log1p(World.maxCount);
    const hgt = 1.3 + cn * 8.5 + c.level * 0.35;
    const y = World.sample(x, z);
    E.set(0, rng() * TAU, 0);
    Q.setFromEuler(E);
    P.set(x, y + hgt / 2 - 0.35, z);
    S.set(1, hgt, 1);
    M.compose(P, Q, S);
    monos.setMatrixAt(mi, M);
    cTmp.copy(cLow).lerp(cHigh, clamp(cn * 0.75 + c.level * 0.08, 0, 1));
    monos.setColorAt(mi, cTmp);
    World.monoliths.push({ x, z, y, hgt, r: 1.15, alive: true, idx: mi });
    mi++;
  }
  monos.count = mi;
  monos.instanceMatrix.needsUpdate = true;
  if (monos.instanceColor) monos.instanceColor.needsUpdate = true;
  World.group.add(monos);
  World.monosMesh = monos;

  // --- rocks ---
  const rockGeo = new THREE.IcosahedronGeometry(1, 0);
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x7a736a, roughness: 0.92, metalness: 0.02, flatShading: true });
  World.disposables.push(rockGeo, rockMat);
  const rocks = new THREE.InstancedMesh(rockGeo, rockMat, 300);
  rocks.castShadow = true; rocks.receiveShadow = true;
  let ri = 0, tries = 0;
  while (ri < 300 && tries < 3000) {
    tries++;
    const x = W.x0 + 10 + rng() * (W.x1 - W.x0 - 20);
    const z = W.z0 + 10 + rng() * (W.z1 - W.z0 - 20);
    const zone = World.zone(x, z);
    if (zone === 2 || zone === 3 || zone === 4) continue;
    if (zone === 5 && rng() < 0.6) continue; // fewer rocks on ridge tops
    const y = World.sample(x, z);
    const s = 0.5 + rng() * 1.9 + (zone === 6 ? rng() * 2.4 : 0);
    E.set(rng() * TAU, rng() * TAU, rng() * TAU);
    Q.setFromEuler(E);
    P.set(x, y + s * 0.18, z);
    S.set(s, s * (0.6 + rng() * 0.5), s * (0.8 + rng() * 0.4));
    M.compose(P, Q, S);
    rocks.setMatrixAt(ri++, M);
  }
  rocks.count = ri;
  rocks.instanceMatrix.needsUpdate = true;
  World.group.add(rocks);

  // --- bushes & dead trees in the valley ---
  const bushGeo = new THREE.IcosahedronGeometry(0.8, 0);
  const bushMat = new THREE.MeshStandardMaterial({ color: 0x4a5a30, roughness: 0.95, flatShading: true });
  World.disposables.push(bushGeo, bushMat);
  const bushes = new THREE.InstancedMesh(bushGeo, bushMat, 220);
  bushes.castShadow = true;
  let bi = 0; tries = 0;
  while (bi < 220 && tries < 2200) {
    tries++;
    const x = W.x0 + 12 + rng() * (W.x1 - W.x0 - 24);
    const z = W.z0 + 12 + rng() * (W.z1 - W.z0 - 24);
    if (World.zone(x, z) !== 0) continue;
    const y = World.sample(x, z);
    const s = 0.5 + rng() * 0.9;
    E.set(0, rng() * TAU, 0); Q.setFromEuler(E);
    P.set(x, y + s * 0.3, z); S.set(s, s * 0.72, s);
    M.compose(P, Q, S);
    bushes.setMatrixAt(bi++, M);
  }
  bushes.count = bi;
  bushes.instanceMatrix.needsUpdate = true;
  World.group.add(bushes);

  const trunkGeo = new THREE.CylinderGeometry(0.09, 0.2, 3.8, 5);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3d2e, roughness: 0.95 });
  World.disposables.push(trunkGeo, trunkMat);
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, 80);
  trunks.castShadow = true;
  let ti = 0; tries = 0;
  while (ti < 80 && tries < 900) {
    tries++;
    const x = W.x0 + 14 + rng() * (W.x1 - W.x0 - 28);
    const z = W.z0 + 14 + rng() * (W.z1 - W.z0 - 28);
    const zone = World.zone(x, z);
    if (zone !== 0 && zone !== 4) continue;
    const y = World.sample(x, z);
    E.set((rng() - 0.5) * 0.22, rng() * TAU, (rng() - 0.5) * 0.22); Q.setFromEuler(E);
    P.set(x, y + 1.7, z); S.set(1, 0.8 + rng() * 0.6, 1);
    M.compose(P, Q, S);
    trunks.setMatrixAt(ti++, M);
  }
  trunks.count = ti;
  trunks.instanceMatrix.needsUpdate = true;
  World.group.add(trunks);
}

function buildMinimapBase() {
  const cw = 252, ch = 118;
  const cv = document.createElement("canvas");
  cv.width = cw; cv.height = ch;
  const g = cv.getContext("2d");
  const sc = cw / (W.x1 - W.x0);
  const toPx = (x, z) => [(x - W.x0) * sc, (z - W.z0) * (ch / (W.z1 - W.z0))];
  g.fillStyle = "#241f18";
  g.fillRect(0, 0, cw, ch);
  const step = 3;
  for (let z = W.z0; z <= W.z1; z += step) {
    for (let x = W.x0; x <= W.x1; x += step) {
      const zone = World.zone(x, z);
      const h = World.sample(x, z);
      let c;
      if (zone === 2) c = "#8f8a7e";
      else if (zone === 1) c = "#6e6a63";
      else if (zone === 3) c = "#4f7a3a";
      else if (zone === 4) c = "#6e5f45";
      else if (zone === 5) {
        const t = clamp((h - 2) / 14, 0, 1);
        const r = Math.floor(lerp(70, 40, t)), gg = Math.floor(lerp(90, 160, t)), b = Math.floor(lerp(50, 60, t));
        c = `rgb(${r},${gg},${b})`;
      }
      else if (zone === 6) c = "#4c463f";
      else { const t = clamp(h / 3.5, 0, 1); c = `rgb(${Math.floor(lerp(52, 74, t))},${Math.floor(lerp(48, 68, t))},${Math.floor(lerp(38, 50, t))})`; }
      const [px, py] = toPx(x, z);
      g.fillStyle = c;
      g.fillRect(px, py, step * sc + 1, step * (ch / (W.z1 - W.z0)) + 1);
    }
  }
  // course line
  g.strokeStyle = "rgba(255,255,255,0.85)";
  g.lineWidth = 1.4;
  g.beginPath();
  let [px, py] = toPx(W.spawnX, 0);
  g.moveTo(px, py);
  for (let x = W.spawnX; x <= W.lipWorldX; x += 4) { [px, py] = toPx(x, 0); g.lineTo(px, py); }
  g.stroke();
  // gap
  g.strokeStyle = "rgba(255,80,50,0.9)";
  g.setLineDash([2, 2]);
  g.beginPath();
  [px, py] = toPx(W.lipWorldX, 0); g.moveTo(px, py);
  [px, py] = toPx(W.hillX0, 0); g.lineTo(px, py);
  g.stroke();
  g.setLineDash([]);
  // hill + outrun
  g.strokeStyle = "rgba(255,255,255,0.85)";
  g.beginPath();
  [px, py] = toPx(W.hillX0, 0); g.moveTo(px, py);
  [px, py] = toPx(W.runX1, 0); g.lineTo(px, py);
  g.stroke();
  // K point
  const [kx, ky] = toPx(W.lipWorldX + W.kPoint, 0);
  g.fillStyle = "#ff5340";
  g.beginPath(); g.arc(kx, ky, 2.4, 0, TAU); g.fill();
  World.minimapBase = cv;
}

function disposeWorld() {
  if (World.group) {
    scene.remove(World.group);
    World.group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
    });
  }
  for (const d of World.disposables) { if (d && d.dispose) d.dispose(); }
  World.disposables = [];
  World.monoliths = [];
  World.kickers = [];
  World.monosMesh = null;
  World.group = null;
  World.built = false;
}

/* Main async world build. data = contribution payload. */
async function buildWorld(data, user, onProgress) {
  disposeWorld();
  World.data = data;
  World.user = user;
  World.stats = graphStats(data);
  World.seed = hashStr("world::" + user);
  World.noise = makeNoise2D(World.seed);
  World.noiseB = makeNoise2D(World.seed ^ 0x77aa33);
  World.weeks = Math.max(1, data.weeks);
  World.group = new THREE.Group();
  scene.add(World.group);

  onProgress(0.04, "Reading the graph…");
  // plateau heights per cell
  World.maxCount = Math.max(1, World.stats.max);
  const P = new Float32Array(World.weeks * 7);
  const jr = mulberry32(World.seed ^ 0xbeef);
  for (let i = 0; i < World.weeks * 7; i++) P[i] = 2.0;
  for (const c of data.cells) {
    if (c.week < 0 || c.week >= World.weeks || c.weekday < 0 || c.weekday > 6) continue;
    const cn = Math.log1p(c.count) / Math.log1p(World.maxCount);
    P[c.weekday * World.weeks + c.week] =
      2.0 + 15.5 * (0.35 * (c.level / 4) + 0.65 * cn) + (jr() - 0.5) * 0.7;
  }
  World.plateaus = P;

  // biggest-day kicker on the ridge
  const mc = World.data.cells.reduce((a, b) => (b.count > a.count ? b : a), data.cells[0]);
  if (mc && mc.count > 0 && mc.week < World.weeks) {
    const xc = W.ridgeX0 + (mc.week + 0.5) * W.cell;
    const zc = (mc.weekday - 3) * W.cell;
    const base = samplePlateauBilinear(mc.week, mc.weekday);
    if (base > 5) {
      World.kickers.push({ x0: xc - 2, x1: xc + 9, zc, base, rise: 2.4, halfW: 4.5 });
    }
  }

  // bake heightfield in chunks
  const NX = Math.floor((W.x1 - W.x0) / W.res) + 1;
  const NZ = Math.floor((W.z1 - W.z0) / W.res) + 1;
  World.NX = NX; World.NZ = NZ;
  const H = new Float32Array(NX * NZ);
  const zones = new Uint8Array(NX * NZ);
  const chunk = 3;
  for (let j = 0; j < NZ; j += chunk) {
    const jEnd = Math.min(NZ, j + chunk);
    for (let jj = j; jj < jEnd; jj++) {
      const z = W.z0 + jj * W.res;
      for (let i = 0; i < NX; i++) {
        const x = W.x0 + i * W.res;
        const id = jj * NX + i;
        H[id] = terrainHeightAt(x, z);
        zones[id] = zoneAt(x, z, H[id]);
      }
    }
    onProgress(0.06 + 0.5 * (jEnd / NZ), "Sculpting the valley from " + fmtInt(World.stats.total) + " contributions…");
    await nextFrame();
  }
  World.H = H; World.zones = zones;

  // normals
  const nX = new Float32Array(NX * NZ), nY = new Float32Array(NX * NZ), nZ = new Float32Array(NX * NZ);
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      const id = j * NX + i;
      const hl = H[j * NX + Math.max(0, i - 1)], hr = H[j * NX + Math.min(NX - 1, i + 1)];
      const hd = H[Math.max(0, j - 1) * NX + i], hu = H[Math.min(NZ - 1, j + 1) * NX + i];
      const gx = (hr - hl) / (2 * W.res), gz = (hu - hd) / (2 * W.res);
      const inv = 1 / Math.hypot(gx, 1, gz);
      nX[id] = -gx * inv; nY[id] = inv; nZ[id] = -gz * inv;
    }
  }
  World.nrmX = nX; World.nrmY = nY; World.nrmZ = nZ;

  onProgress(0.6, "Painting terrain…");
  await nextFrame();
  buildTerrainMesh();

  onProgress(0.72, "Raising the data forest…");
  await nextFrame();
  buildProps();

  onProgress(0.86, "Building the jump tower…");
  await nextFrame();
  buildStructures();

  onProgress(0.95, "Mapping the valley…");
  await nextFrame();
  buildMinimapBase();

  World.built = true;
  onProgress(1, "Ready.");
}

/* =====================================================================
   VEHICLES — procedural bodies + stats
   Local axes: +X forward, +Y up, +Z right. Car origin = centre of mass.
   ===================================================================== */
const Input = { steer: 0, throttle: 0, brake: 0, handbrake: false, leanF: false, leanB: false, yawL: false, yawR: false };

const VEHICLES = [
  {
    id: "thunder", name: "THUNDER V8", cls: "MUSCLE", desc: "Big-block brawler. Loads of power, a loose rear end and honest steel.",
    color: 0xc23b22, accent: 0x1a1a1a,
    mass: 1450, power: 6200, top: 50, drive: "R", mu: 1.45,
    k: 52000, damp: 5200, travel: 0.30, L0: 0.42, R: 0.37,
    wb: 2.85, track: 1.66, wheelW: 0.30, comH: 0.62,
    dur: 1.0, downforce: 0.30, cdA: 2.3, pitchT: 3800, brakeF: 9500,
    body: "muscle", stats: { SPEED: 0.78, GRIP: 0.62, TOUGH: 0.66, SUSP: 0.5 }
  },
  {
    id: "dust", name: "DUST DEVIL", cls: "TROPHY TRUCK", desc: "Long-travel desert truck. Eats landings for breakfast, owns the sky.",
    color: 0xe8e4da, accent: 0xff7a1a,
    mass: 1300, power: 5600, top: 44, drive: "A", mu: 1.50,
    k: 34000, damp: 4200, travel: 0.50, L0: 0.55, R: 0.47,
    wb: 3.10, track: 1.80, wheelW: 0.42, comH: 0.78,
    dur: 1.15, downforce: 0.25, cdA: 2.6, pitchT: 4200, brakeF: 9000,
    body: "trophy", stats: { SPEED: 0.55, GRIP: 0.74, TOUGH: 0.82, SUSP: 1.0 }
  },
  {
    id: "comet", name: "COMET GT", cls: "SUPERCAR", desc: "Mid-engine missile. Grips like glue, crumples like foil. Respect the landings.",
    color: 0xff7a1a, accent: 0x141414,
    mass: 1350, power: 7600, top: 60, drive: "R", mu: 1.62,
    k: 68000, damp: 6500, travel: 0.20, L0: 0.36, R: 0.35,
    wb: 2.75, track: 1.72, wheelW: 0.34, comH: 0.50,
    dur: 0.72, downforce: 1.15, cdA: 1.75, pitchT: 3400, brakeF: 11000,
    body: "super", stats: { SPEED: 1.0, GRIP: 0.95, TOUGH: 0.35, SUSP: 0.25 }
  },
  {
    id: "boulder", name: "BOULDER 4X4", cls: "MONSTER TRUCK", desc: "Two tons of unstoppable. Slow, tall, and practically indestructible.",
    color: 0x2ea34a, accent: 0x101418,
    mass: 2300, power: 5200, top: 34, drive: "R", mu: 1.35,
    k: 26000, damp: 3600, travel: 0.55, L0: 0.60, R: 0.62,
    wb: 3.00, track: 1.90, wheelW: 0.55, comH: 0.95,
    dur: 1.40, downforce: 0.15, cdA: 2.9, pitchT: 5200, brakeF: 10000,
    body: "monster", stats: { SPEED: 0.35, GRIP: 0.55, TOUGH: 1.0, SUSP: 0.9 }
  },
  {
    id: "volt", name: "VOLT RS", cls: "ELECTRIC HYPERCAR", desc: "Instant torque, whisper quiet, satellite-grade grip. Glass cannon energy.",
    color: 0xdfe6ec, accent: 0x00c2a8,
    mass: 1600, power: 8200, top: 56, drive: "A", mu: 1.58, ev: true,
    k: 60000, damp: 6000, travel: 0.24, L0: 0.38, R: 0.36,
    wb: 2.90, track: 1.78, wheelW: 0.33, comH: 0.52,
    dur: 0.88, downforce: 0.90, cdA: 1.9, pitchT: 3600, brakeF: 10500,
    body: "ev", stats: { SPEED: 0.92, GRIP: 0.88, TOUGH: 0.52, SUSP: 0.4 }
  },
  {
    id: "rally", name: "RALLY CROSS", cls: "RALLY HATCH", desc: "Light, all-wheel driven, happy to slide. The all-rounder of the valley.",
    color: 0x2a7de1, accent: 0xffd23d,
    mass: 1150, power: 4800, top: 42, drive: "A", mu: 1.52,
    k: 42000, damp: 4600, travel: 0.38, L0: 0.46, R: 0.38,
    wb: 2.60, track: 1.62, wheelW: 0.30, comH: 0.60,
    dur: 0.95, downforce: 0.35, cdA: 2.2, pitchT: 4000, brakeF: 8500,
    body: "rally", stats: { SPEED: 0.5, GRIP: 0.8, TOUGH: 0.58, SUSP: 0.72 }
  }
];

/* body side profiles: [x, y] outline points (ground-relative, x forward-positive) */
function bodyProfile(kind, L, Hb) {
  const l = L / 2;
  switch (kind) {
    case "muscle": return [
      [-l, 0.34], [-l - 0.02, 0.72], [-l + 0.25, 0.86], [-0.9, 0.92], [-0.35, Hb * 0.98],
      [0.55, Hb], [1.25, 0.88], [l - 0.15, 0.8], [l, 0.62], [l - 0.02, 0.34], [0.4, 0.3], [-l + 0.4, 0.3]
    ];
    case "trophy": return [
      [-l, 0.5], [-l, 1.0], [-l + 0.5, 1.15], [-0.7, 1.2], [-0.3, Hb], [0.6, Hb],
      [1.0, 1.05], [l - 0.2, 0.95], [l, 0.7], [l, 0.5], [0.5, 0.42], [-l + 0.5, 0.42]
    ];
    case "super": return [
      [-l, 0.3], [-l, 0.62], [-l + 0.3, 0.72], [-0.55, 0.78], [-0.05, Hb * 0.96],
      [0.75, Hb * 0.92], [1.35, 0.66], [l, 0.55], [l, 0.3], [0.4, 0.26], [-l + 0.4, 0.26]
    ];
    case "monster": return [
      [-l, 0.75], [-l, 1.5], [-l + 0.4, 1.7], [-0.6, 1.75], [-0.2, Hb], [0.7, Hb],
      [1.1, 1.6], [l - 0.2, 1.5], [l, 1.1], [l, 0.75], [0.5, 0.7], [-l + 0.5, 0.7]
    ];
    case "ev": return [
      [-l, 0.32], [-l, 0.68], [-l + 0.35, 0.8], [-0.6, 0.86], [-0.1, Hb * 0.98],
      [0.8, Hb * 0.9], [1.4, 0.62], [l, 0.5], [l, 0.32], [0.4, 0.28], [-l + 0.4, 0.28]
    ];
    case "rally": return [
      [-l, 0.36], [-l, 0.95], [-l + 0.35, 1.05], [-0.5, Hb], [0.65, Hb * 0.98],
      [1.15, 0.9], [l - 0.1, 0.82], [l, 0.6], [l - 0.02, 0.36], [0.4, 0.32], [-l + 0.4, 0.32]
    ];
  }
}
function cabinProfile(kind, L, Hb) {
  const l = L / 2;
  switch (kind) {
    case "muscle": return [[-0.85, 0.9], [-0.3, Hb * 1.02], [0.5, Hb * 1.02], [1.05, 0.88]];
    case "trophy": return [[-0.65, 1.18], [-0.25, Hb * 1.04], [0.55, Hb * 1.04], [0.95, 1.02]];
    case "super": return [[-0.5, 0.76], [-0.02, Hb * 0.94], [0.72, Hb * 0.9], [1.2, 0.64]];
    case "monster": return [[-0.55, 1.72], [-0.15, Hb * 1.02], [0.65, Hb * 1.02], [1.0, 1.58]];
    case "ev": return [[-0.55, 0.84], [-0.08, Hb * 0.96], [0.78, Hb * 0.88], [1.25, 0.6]];
    case "rally": return [[-0.45, 1.02], [-0.42, Hb * 1.0], [0.6, Hb * 0.98], [1.05, 0.88]];
  }
}

function makeTreadTexture() {
  const cv = document.createElement("canvas");
  cv.width = 128; cv.height = 64;
  const g = cv.getContext("2d");
  g.fillStyle = "#181818"; g.fillRect(0, 0, 128, 64);
  const rng = mulberry32(77);
  for (let i = 0; i < 26; i++) {
    const x = rng() * 128;
    g.fillStyle = rng() > 0.5 ? "#242424" : "#101010";
    g.fillRect(x, 0, 3 + rng() * 5, 64);
  }
  for (let i = 0; i < 60; i++) {
    g.fillStyle = "rgba(60,60,60,0.5)";
    g.fillRect(rng() * 128, rng() * 64, 2 + rng() * 4, 2);
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 1);
  return t;
}

function buildWheelMesh(v, treadTex) {
  const grp = new THREE.Group(); // spin axis = local Z
  const tireMat = new THREE.MeshStandardMaterial({ map: treadTex, color: 0xbbbbbb, roughness: 0.92, metalness: 0.0 });
  const tireGeo = new THREE.CylinderGeometry(v.R, v.R, v.wheelW, 22, 1);
  tireGeo.rotateX(Math.PI / 2); // axis -> Z
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  grp.add(tire);
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xc8ccd2, roughness: 0.25, metalness: 0.95 });
  const rimGeo = new THREE.CylinderGeometry(v.R * 0.62, v.R * 0.62, v.wheelW * 0.72, 14);
  rimGeo.rotateX(Math.PI / 2);
  const rim = new THREE.Mesh(rimGeo, rimMat);
  grp.add(rim);
  const spokeGeo = new THREE.BoxGeometry(v.R * 1.1, v.R * 0.16, v.wheelW * 0.5);
  for (let i = 0; i < 3; i++) {
    const sp = new THREE.Mesh(spokeGeo, rimMat);
    sp.rotation.z = i * Math.PI / 3;
    grp.add(sp);
  }
  const hubGeo = new THREE.CylinderGeometry(v.R * 0.2, v.R * 0.2, v.wheelW * 0.9, 10);
  hubGeo.rotateX(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, new THREE.MeshStandardMaterial({ color: 0x30343a, roughness: 0.4, metalness: 0.8 }));
  grp.add(hub);
  return { grp, tire, rim };
}

/* Build the full car. Returns {obj, shellMeshes, wheelGroups, parts, mats} */
function buildCarMesh(v) {
  const obj = new THREE.Group();       // origin = CoM
  const bodyRoot = new THREE.Group();  // ground-anchored visuals
  bodyRoot.position.y = -v.comH;
  obj.add(bodyRoot);

  const L = v.wb + 1.55;
  const Wd = v.track + 0.3;
  const Hb = v.body === "monster" ? 1.95 : (v.body === "trophy" ? 1.5 : v.body === "super" ? 1.02 : v.body === "ev" ? 1.06 : 1.12);

  const paintMat = new THREE.MeshPhysicalMaterial({
    color: v.color, metalness: 0.62, roughness: 0.28,
    clearcoat: 1.0, clearcoatRoughness: 0.1, envMapIntensity: 1.4
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0d141c, metalness: 0.35, roughness: 0.06, envMapIntensity: 1.9, clearcoat: 0.8
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: v.accent, roughness: 0.55, metalness: 0.3 });

  const shellMeshes = [];
  // lower shell
  {
    const pts = bodyProfile(v.body, L, Hb);
    const shape = new THREE.Shape();
    shape.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: Wd - 0.16, bevelEnabled: true, bevelThickness: 0.09, bevelSize: 0.075, bevelSegments: 2, curveSegments: 3
    });
    geo.translate(0, 0, -(Wd - 0.16) / 2);
    const m = new THREE.Mesh(geo, paintMat);
    m.castShadow = true; m.receiveShadow = true;
    bodyRoot.add(m);
    shellMeshes.push(m);
  }
  // cabin glass
  {
    const pts = cabinProfile(v.body, L, Hb);
    const shape = new THREE.Shape();
    shape.moveTo(pts[0][0], pts[0][1] - 0.06);
    for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: Wd * 0.82, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 1, curveSegments: 2
    });
    geo.translate(0, 0.02, -Wd * 0.41);
    const m = new THREE.Mesh(geo, glassMat);
    m.castShadow = true;
    bodyRoot.add(m);
    shellMeshes.push(m);
  }

  // details by class
  const box = (w, h, d, mat) => {
    const g = new THREE.BoxGeometry(w, h, d);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = true;
    return m;
  };
  const parts = []; // damage-detachable parts
  // headlights & taillights
  const hlMat = new THREE.MeshStandardMaterial({ color: 0xfff6dd, emissive: 0xffeeaa, emissiveIntensity: 1.6 });
  const tlMat = new THREE.MeshStandardMaterial({ color: 0x550a06, emissive: 0xff2211, emissiveIntensity: 1.2 });
  for (const s of [-1, 1]) {
    const hl = box(0.1, 0.14, 0.34, hlMat);
    hl.position.set(L / 2 - 0.02, Hb * 0.52, s * (Wd / 2 - 0.28));
    bodyRoot.add(hl);
    const tl = box(0.08, 0.13, 0.4, tlMat);
    tl.position.set(-L / 2 + 0.02, Hb * 0.55, s * (Wd / 2 - 0.3));
    bodyRoot.add(tl);
  }
  // bumpers
  const bumpF = box(0.24, 0.3, Wd * 0.94, trimMat);
  bumpF.position.set(L / 2 + 0.02, 0.42, 0);
  bodyRoot.add(bumpF);
  parts.push({ mesh: bumpF, at: 45, dx: 0.16, dy: -0.14, rz: 0.3 });
  const bumpR = box(0.22, 0.28, Wd * 0.92, trimMat);
  bumpR.position.set(-L / 2 - 0.02, 0.44, 0);
  bodyRoot.add(bumpR);
  parts.push({ mesh: bumpR, at: 55, dx: -0.14, dy: -0.12, rz: -0.25 });
  // exhausts
  const exMat = new THREE.MeshStandardMaterial({ color: 0x9ba1a8, roughness: 0.3, metalness: 0.95 });
  for (const s of [-1, 1]) {
    const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.3, 8), exMat);
    ex.rotation.z = Math.PI / 2;
    ex.position.set(-L / 2 - 0.05, 0.34, s * 0.3);
    bodyRoot.add(ex);
  }
  if (v.body === "super" || v.body === "ev") {
    const wing = box(0.5, 0.06, Wd * 0.9, trimMat);
    wing.position.set(-L / 2 + 0.25, Hb + 0.22, 0);
    bodyRoot.add(wing);
    parts.push({ mesh: wing, at: 70, dx: -0.3, dy: 0.4, rz: 0.9 });
    for (const s of [-1, 1]) {
      const strut = box(0.08, 0.24, 0.08, trimMat);
      strut.position.set(-L / 2 + 0.25, Hb + 0.1, s * (Wd / 2 - 0.3));
      bodyRoot.add(strut);
    }
  }
  if (v.body === "muscle") {
    const scoop = box(0.55, 0.12, 0.5, trimMat);
    scoop.position.set(0.7, Hb * 0.98 + 0.05, 0);
    bodyRoot.add(scoop);
  }
  if (v.body === "trophy" || v.body === "monster") {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, Wd * 0.7, 6), trimMat);
    bar.rotation.x = Math.PI / 2;
    bar.position.set(0.2, Hb + 0.18, 0);
    bodyRoot.add(bar);
    for (let i = -2; i <= 2; i++) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), hlMat);
      lamp.position.set(0.2, Hb + 0.18, i * 0.24);
      bodyRoot.add(lamp);
    }
  }
  if (v.body === "rally") {
    for (const s of [-1, 1]) {
      const stripe = box(L * 0.9, 0.02, 0.16, new THREE.MeshStandardMaterial({ color: v.accent, roughness: 0.5 }));
      stripe.position.set(0, Hb * 0.62, s * 0.3);
      bodyRoot.add(stripe);
    }
  }

  // wheels (visual groups; physics drives their position each frame)
  const treadTex = makeTreadTexture();
  const wheelGroups = [];
  // mount points in car-local (CoM) coords
  const mountYLocal = 0.12;
  const wpos = [
    [v.wb / 2, mountYLocal, v.track / 2],
    [v.wb / 2, mountYLocal, -v.track / 2],
    [-v.wb / 2, mountYLocal, v.track / 2],
    [-v.wb / 2, mountYLocal, -v.track / 2]
  ];
  for (let i = 0; i < 4; i++) {
    const wg = new THREE.Group();
    const wheel = buildWheelMesh(v, treadTex);
    wg.add(wheel.grp);
    wg.position.set(wpos[i][0], wpos[i][1], wpos[i][2]);
    obj.add(wg);
    wheelGroups.push({ grp: wg, spin: wheel.grp, front: i < 2, side: i % 2 === 0 ? 1 : -1, baseY: wpos[i][1], tilt: 0 });
  }

  return { obj, bodyRoot, shellMeshes, wheelGroups, parts, paintMat, glassMat, L, Wd, Hb, treadTex };
}

/* =====================================================================
   CAR PHYSICS — rigid body + 4 raycast suspension wheels
   ===================================================================== */
const Car = {
  def: null, mesh: null,
  pos: new THREE.Vector3(), q: new THREE.Quaternion(),
  vel: new THREE.Vector3(), angVel: new THREE.Vector3(),
  wheels: null, comLocal: new THREE.Vector3(0, 0, 0),
  grounded: 0, wasAirborne: false, airTime: 0, pitchAccum: 0, lastPitch: 0,
  prevGroundedCount: 0, steerAng: 0,
  damage: 0, zones: { front: 0, rear: 0, left: 0, right: 0, roof: 0 },
  wrecked: false, wreckTimer: 0,
  rpm: 0, speed: 0, steerVis: 0,
  scrapeT: 0, upsideDownT: 0,
  deform: null, partState: [],
  lastImpactT: 0
};

function makeWheelState(v) {
  const ws = [];
  for (let i = 0; i < 4; i++) {
    ws.push({
      d: v.L0 - v.travel * 0.35, dPrev: 0, comp: 0, compRate: 0,
      grounded: false, wasGrounded: false, contactVn: 0,
      spin: 0, spinVis: 0, slip: 0, fn: 0,
      cx: 0, cy: 0, cz: 0, vx: 0, vz: 0
    });
  }
  return ws;
}

function inertiaDiag(v) {
  const L = v.wb + 1.55, Wd = v.track + 0.3;
  const Hb = v.body === "monster" ? 1.9 : 1.15;
  const m = v.mass;
  return {
    Ixx: m * (Wd * Wd + Hb * Hb) / 12 * 1.1,   // roll
    Iyy: m * (L * L + Wd * Wd) / 12 * 1.05,    // yaw
    Izz: m * (L * L + Hb * Hb) / 12 * 1.05     // pitch
  };
}
let CAR_I = { Ixx: 500, Iyy: 3000, Izz: 2800 };

function spawnCar(vDef, x, y, z) {
  if (Car.mesh) { scene.remove(Car.mesh.obj); }
  Car.def = vDef;
  Car.mesh = buildCarMesh(vDef);
  scene.add(Car.mesh.obj);
  CAR_I = inertiaDiag(vDef);
  Car.wheels = makeWheelState(vDef);
  Car.pos.set(x, y + vDef.comH + 0.05, z);
  Car.q.identity();
  Car.vel.set(0, 0, 0);
  Car.angVel.set(0, 0, 0);
  Car.wrecked = false;
  Car.wreckTimer = 0;
  Car.upsideDownT = 0;
  Car.airTime = 0;
  Car.pitchAccum = 0;
  // deformation state
  Car.deform = Car.mesh.shellMeshes.map(m => {
    const pos = m.geometry.attributes.position;
    return { mesh: m, base: Float32Array.from(pos.array), offs: new Float32Array(pos.array.length), count: pos.count };
  });
  Car.partState = Car.mesh.parts.map(p => ({ part: p, applied: false }));
  syncCarMesh();
}

function respawnCarAtTower(keepDamage) {
  Car.pos.set(W.spawnX, W.platY + Car.def.comH + 0.3, 0);
  Car.q.identity();
  Car.vel.set(0, 0, 0);
  Car.angVel.set(0, 0, 0);
  Car.wheels = makeWheelState(Car.def);
  if (!keepDamage) {
    Car.damage = 0;
    Car.zones = { front: 0, rear: 0, left: 0, right: 0, roof: 0 };
    restoreDeformation();
    Car.wrecked = false;
    Car.wreckTimer = 0;
    for (const ps of Car.partState) {
      ps.applied = false;
      if (ps.part.mesh.userData.basePos) {
        ps.part.mesh.position.copy(ps.part.mesh.userData.basePos);
        ps.part.mesh.rotation.z = ps.part.mesh.userData.baseRz || 0;
      }
    }
    // reset paint + wheels
    Car.mesh.paintMat.color.setHex(Car.def.color);
    Car.mesh.paintMat.roughness = 0.3;
    Car.mesh.paintMat.clearcoat = 1.0;
    for (const wg of Car.mesh.wheelGroups) {
      wg.tilt = 0;
      wg.grp.position.y = wg.baseY;
      wg.spin.rotation.z = 0;
    }
  }
  Car.upsideDownT = 0;
  syncCarMesh();
}

function restoreDeformation() {
  for (const dm of Car.deform) {
    dm.offs.fill(0);
    dm.mesh.geometry.attributes.position.array.set(dm.base);
    dm.mesh.geometry.attributes.position.needsUpdate = true;
    dm.mesh.geometry.computeVertexNormals();
  }
}

/* world-space helpers */
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _n1 = new THREE.Vector3();
const _pa = new THREE.Vector3(), _qa = new THREE.Vector3(), _wa = new THREE.Vector3();
function localToWorldDir(local, out) { return out.copy(local).applyQuaternion(Car.q); }
function worldToLocalDir(world, out) { return out.copy(world).applyQuaternion(_q1.copy(Car.q).invert()); }

/* main physics substep */
function stepCar(dt) {
  const v = Car.def;
  const acc = { f: new THREE.Vector3(0, -9.81 * v.mass, 0), t: new THREE.Vector3() };
  const up = _v1.set(0, 1, 0).applyQuaternion(Car.q);
  const down = _v2.copy(up).negate();
  const fwd = _v3.set(1, 0, 0).applyQuaternion(Car.q);

  const dmgF = 1 - 0.55 * Math.pow(Car.damage / 100, 1.4);
  const alive = !Car.wrecked;

  // input smoothing
  const steerMax = 0.52 * (1 - 0.55 * clamp(Car.speed / 42, 0, 1));
  const pull = (Car.zones.right - Car.zones.left) * 0.0035;
  let steerCmd = clamp(Input.steer, -1, 1);
  if (alive) steerCmd = clamp(steerCmd + pull, -1, 1);
  Car.steerVis = lerp(Car.steerVis, steerCmd, clamp(dt * 12, 0, 1));
  const steerAng = -Car.steerVis * steerMax; // negative: left input -> wheels left (ccw around +Y? see below)
  Car.steerAng = steerAng;

  const throttle = alive ? clamp(Input.throttle, 0, 1) : 0;
  const brake = alive ? clamp(Input.brake, 0, 1) : 0;
  const hb = Input.handbrake && alive;

  Car.grounded = 0;
  const mountYLocal = 0.12;
  const wpos = [
    [v.wb / 2, mountYLocal, v.track / 2],
    [v.wb / 2, mountYLocal, -v.track / 2],
    [-v.wb / 2, mountYLocal, v.track / 2],
    [-v.wb / 2, mountYLocal, -v.track / 2]
  ];

  for (let i = 0; i < 4; i++) {
    const ws = Car.wheels[i];
    ws.wasGrounded = ws.grounded;
    // mount world position
    const mx = wpos[i][0], my = wpos[i][1], mz = wpos[i][2];
    const off = _v3.set(mx, my, mz).applyQuaternion(Car.q);
    const Mx = Car.pos.x + off.x, My = Car.pos.y + off.y, Mz = Car.pos.z + off.z;

    // ray march along car-down for sphere contact
    let dContact = -1;
    const tMin = 0.02, tMax = v.L0 + v.travel + v.R + 0.4;
    const steps = 12;
    let prevT = -1;
    for (let s = 0; s <= steps; s++) {
      const t = tMin + (tMax - tMin) * (s / steps);
      const px = Mx + down.x * t, py = My + down.y * t, pz = Mz + down.z * t;
      const h = World.sample(px, pz);
      if (py - v.R <= h) {
        // bisect between prevT and t
        let lo = prevT < 0 ? tMin : prevT, hi = t;
        for (let b = 0; b < 5; b++) {
          const mid = (lo + hi) / 2;
          const qx = Mx + down.x * mid, qy = My + down.y * mid, qz = Mz + down.z * mid;
          if (qy - v.R <= World.sample(qx, qz)) hi = mid; else lo = mid;
        }
        dContact = hi;
        break;
      }
      prevT = t;
    }

    if (dContact > 0) {
      const d = clamp(dContact, v.L0 - v.travel - 0.05, v.L0);
      ws.d = d;
      ws.comp = clamp(v.L0 - d, 0, v.travel + 0.05);
      // compression rate: velocity of the body point at the wheel centre
      // along the suspension axis — positive when the suspension compresses
      const cwx = Mx + down.x * d, cwy = My + down.y * d, cwz = Mz + down.z * d;
      // v at point = vel + angVel × r
      const rx = cwx - Car.pos.x, ry = cwy - Car.pos.y, rz = cwz - Car.pos.z;
      const vx = Car.vel.x + (Car.angVel.y * rz - Car.angVel.z * ry);
      const vy = Car.vel.y + (Car.angVel.z * rx - Car.angVel.x * rz);
      const vz = Car.vel.z + (Car.angVel.x * ry - Car.angVel.y * rx);
      ws.compRate = vx * down.x + vy * down.y + vz * down.z;
      // spring + damper + progressive bumpstop
      let fn = v.k * ws.comp + v.damp * clamp(ws.compRate, -8, 8);
      if (ws.comp > v.travel * 0.82) fn += v.k * 4 * (ws.comp - v.travel * 0.82);
      fn = clamp(fn, 0, v.k * v.travel * 3 + v.mass * 9.81);
      ws.fn = fn;
      ws.grounded = true;
      Car.grounded++;
      // landing impact detection
      const vnAlong = vx * down.x + vy * down.y + vz * down.z; // >0 moving into ground
      if (!ws.wasGrounded && vnAlong > 4.5) {
        onWheelImpact(i, vnAlong, cwx, World.sample(cwx, cwz), cwz, fn);
      }
      ws.contactVn = vnAlong;
      // apply suspension force along car-up at wheel centre  (torque = r × F)
      const Fux = up.x * fn, Fuy = up.y * fn, Fuz = up.z * fn;
      acc.f.x += Fux; acc.f.y += Fuy; acc.f.z += Fuz;
      acc.t.x += ry * Fuz - rz * Fuy;
      acc.t.y += rz * Fux - rx * Fuz;
      acc.t.z += rx * Fuy - ry * Fux;

      // --- tire forces ---
      const hHere = World.sample(cwx, cwz);
      World.normal(cwx, cwz, _n1);
      const n = _n1;
      // The in-run corridor is flat across z by construction (the mask is 1
      // there), but the baked normals near the embankment edge are corrupted by
      // the height cliff (central differences straddle a ~40 m drop). Zero the
      // z-tilt inside the corridor so tire forces never get a phantom side push.
      if (structInrun(cwx) !== null && Math.abs(cwz) < W.inrunHalfW) {
        _n1.z = 0; _n1.normalize();
      }
      // contact point slightly below wheel centre
      const cx = cwx, cy = hHere, cz = cwz;
      // wheel direction with steering (front wheels)
      const steer = (i < 2) ? steerAng : 0;
      _q1.setFromAxisAngle(new THREE.Vector3(0, 1, 0), steer);
      const fw = new THREE.Vector3(1, 0, 0).applyQuaternion(Car.q).applyQuaternion(_q1);
      // project to contact plane
      const fnDotN = fw.dot(n);
      fw.addScaledVector(n, -fnDotN).normalize();
      const rgt = new THREE.Vector3().crossVectors(fw, n).normalize();
      // velocity at contact
      const crx = cx - Car.pos.x, cry = cy - Car.pos.y, crz = cz - Car.pos.z;
      const cvx = Car.vel.x + (Car.angVel.y * crz - Car.angVel.z * cry);
      const cvy = Car.vel.y + (Car.angVel.z * crx - Car.angVel.x * crz);
      const cvz = Car.vel.z + (Car.angVel.x * cry - Car.angVel.y * crx);
      const vlong = cvx * fw.x + cvy * fw.y + cvz * fw.z;
      const vlat = cvx * rgt.x + cvy * rgt.y + cvz * rgt.z;
      ws.vx = vlong; ws.vz = vlat;

      const driven = v.drive === "A" ? (i < 2 ? 0.45 : 0.55) : (v.drive === "R" ? (i >= 2 ? 0.5 : 0) : (i < 2 ? 0.5 : 0));
      const mu = v.mu * (1 - 0.3 * (Car.damage / 100)) * (hb && i >= 2 ? 0.4 : 1);
      const maxF = mu * fn;

      // lateral: saturated linear (tanh)
      let flat = -maxF * 0.98 * Math.tanh(vlat * 0.75);
      // longitudinal: engine / brake / rolling resistance
      let flong = 0;
      if (throttle > 0 && driven > 0) {
        const curve = clamp(1.15 - 0.95 * Math.pow(Car.speed / v.top, 1.6), 0.12, 1);
        flong += driven * throttle * v.power * curve * dmgF;
      }
      if (brake > 0) {
        const bshare = (i < 2 ? 0.62 : 0.38) * brake * v.brakeF * 0.25;
        flong -= clamp(vlong * v.mass * 0.9, -bshare * 3, bshare * 3) * (Math.abs(vlong) > 0.3 ? 1 : vlong / 0.3);
      }
      if (hb && i >= 2) flong -= clamp(vlong * v.mass * 1.4, -v.brakeF * 0.4, v.brakeF * 0.4);
      flong -= vlong * 26; // rolling resistance
      // friction circle
      const tot = Math.hypot(flong, flat);
      if (tot > maxF) { const s = maxF / tot; flong *= s; flat *= s; }
      ws.slip = clamp(Math.abs(vlat) * 0.14 + (throttle > 0.5 && driven > 0 && Math.abs(vlong) < 6 ? 0.5 : 0), 0, 1);

      acc.f.x += (fw.x * flong + rgt.x * flat);
      acc.f.y += (fw.y * flong + rgt.y * flat);
      acc.f.z += (fw.z * flong + rgt.z * flat);
      acc.t.x += cry * (fw.z * flong + rgt.z * flat) - crz * (fw.y * flong + rgt.y * flat);
      acc.t.y += crz * (fw.x * flong + rgt.x * flat) - crx * (fw.z * flong + rgt.z * flat);
      acc.t.z += crx * (fw.y * flong + rgt.y * flat) - cry * (fw.x * flong + rgt.x * flat);

      // wheel spin visual rate
      const target = vlong / v.R + (throttle > 0.6 && driven > 0 ? Math.max(0, 18 - Math.abs(vlong) * 2.2) * driven : 0);
      ws.spin = lerp(ws.spin, target, clamp(dt * 10, 0, 1));
    } else {
      ws.grounded = false;
      ws.fn = 0;
      ws.d = lerp(ws.d, v.L0, clamp(dt * 4, 0, 1)); // hang at full droop
      ws.comp = 0;
      ws.spin = lerp(ws.spin, ws.vx / v.R, clamp(dt * 1.5, 0, 1));
      ws.slip = 0;
    }
  }

  // air / ground control torques (about car-local axes, expressed in world space)
  if (Car.grounded === 0 && alive) {
    const pitchIn = (Input.leanB ? 1 : 0) - (Input.leanF ? 1 : 0);
    const yawIn = (Input.yawR ? -1 : 0) + (Input.yawL ? 1 : 0);
    _pa.set(0, 0, 1).applyQuaternion(Car.q); // local +Z = pitch axis
    acc.t.addScaledVector(_pa, pitchIn * v.pitchT);
    _pa.set(0, 1, 0).applyQuaternion(Car.q); // local +Y = yaw axis
    acc.t.addScaledVector(_pa, yawIn * v.pitchT * 0.55);
    Car.angVel.multiplyScalar(1 / (1 + dt * 0.12));
  } else {
    Car.angVel.multiplyScalar(1 / (1 + dt * 0.4)); // ground scrub damping
  }

  // aero: drag + downforce
  const sp = Car.vel.length();
  Car.speed = sp;
  if (sp > 0.01) {
    const drag = 0.5 * 1.225 * v.cdA * sp * sp;
    acc.f.addScaledVector(Car.vel, -drag / sp);
    const df = 0.5 * 1.225 * (v.downforce * 2.2) * sp * sp;
    acc.f.y -= df;
  }

  // guard rails on the in-run corridor
  const inRunY = structInrun(Car.pos.x);
  if (inRunY !== null && Car.pos.y < inRunY + 3 && Math.abs(Car.pos.z) > W.inrunHalfW - 0.4) {
    const pen = Math.abs(Car.pos.z) - (W.inrunHalfW - 0.4);
    const s = Math.sign(Car.pos.z);
    const fk = 90000 * pen + (Car.vel.z * s > 0 ? 26000 * Car.vel.z * s : 0);
    acc.f.z -= s * clamp(fk, 0, 400000);
  }

  // chassis collision points (bottom-out, scrapes, roof landings)
  chassisCollisions(dt, acc);

  // monolith hits
  monolithCollisions();

  // integrate linear
  Car.vel.x += acc.f.x / v.mass * dt;
  Car.vel.y += acc.f.y / v.mass * dt;
  Car.vel.z += acc.f.z / v.mass * dt;
  Car.pos.x += Car.vel.x * dt;
  Car.pos.y += Car.vel.y * dt;
  Car.pos.z += Car.vel.z * dt;

  // integrate angular (world space): torque -> local -> I^-1 -> world
  _qa.copy(acc.t);
  worldToLocalDir(_qa, _qa);
  _wa.set(_qa.x / CAR_I.Ixx, _qa.y / CAR_I.Iyy, _qa.z / CAR_I.Izz);
  _wa.applyQuaternion(Car.q);
  Car.angVel.addScaledVector(_wa, dt);
  // clamp crazy spin
  const aw = Car.angVel.length();
  if (aw > 14) Car.angVel.multiplyScalar(14 / aw);
  const wlen = Car.angVel.length();
  if (wlen > 1e-4) {
    _q1.setFromAxisAngle(_v1.copy(Car.angVel).divideScalar(wlen), wlen * dt);
    Car.q.premultiply(_q1).normalize();
  }

  // world bounds
  if (Car.pos.x < W.x0 + 8) { Car.pos.x = W.x0 + 8; Car.vel.x = Math.max(0, Car.vel.x); }
  if (Car.pos.x > W.x1 - 8) { Car.pos.x = W.x1 - 8; Car.vel.x = Math.min(0, Car.vel.x); }
  if (Car.pos.z < W.z0 + 8) { Car.pos.z = W.z0 + 8; Car.vel.z = Math.max(0, Car.vel.z); }
  if (Car.pos.z > W.z1 - 8) { Car.pos.z = W.z1 - 8; Car.vel.z = Math.min(0, Car.vel.z); }
  if (Car.pos.y < World.sample(Car.pos.x, Car.pos.z) - 4) { // tunneling failsafe
    respawnCarAtTower(false);
    toast("RECOVERED", "bad");
  }

  // airborne bookkeeping (flip accumulation uses local pitch rate)
  if (Car.grounded === 0) {
    Car.airTime += dt;
    _v3.copy(Car.angVel);
    worldToLocalDir(_v3, _v3);
    Car.pitchAccum += Math.abs(_v3.z) * dt;
  }
  // rpm for audio
  const rpmTarget = clamp(0.14 + (Car.speed / v.top) * 0.9 + throttle * 0.12, 0, 1.05);
  Car.rpm = lerp(Car.rpm, alive ? rpmTarget : 0, clamp(dt * 6, 0, 1));
}

function chassisCollisions(dt, acc) {
  const v = Car.def;
  const L = v.wb + 1.55, Wd = v.track + 0.3;
  const pts = [
    [L / 2 - 0.15, 0.25, Wd / 2 - 0.2], [L / 2 - 0.15, 0.25, -(Wd / 2 - 0.2)],
    [-L / 2 + 0.15, 0.25, Wd / 2 - 0.2], [-L / 2 + 0.15, 0.25, -(Wd / 2 - 0.2)],
    [0, 0.18, 0],
    [L / 2 - 0.3, 0.55, 0], [-L / 2 + 0.3, 0.55, 0],
    [0.2, v.body === "monster" ? 1.9 : 1.15, 0], [-L / 2 + 0.5, v.body === "monster" ? 1.8 : 1.1, 0]
  ];
  const up = _v1.set(0, 1, 0).applyQuaternion(Car.q);
  for (let i = 0; i < pts.length; i++) {
    const lp = pts[i];
    const off = _v2.set(lp[0], lp[1] - v.comH, lp[2]).applyQuaternion(Car.q);
    const px = Car.pos.x + off.x, py = Car.pos.y + off.y, pz = Car.pos.z + off.z;
    const h = World.sample(px, pz);
    const pen = h - py;
    if (pen <= 0) continue;
    World.normal(px, pz, _n1);
    const n = _n1;
    const rx = px - Car.pos.x, ry = py - Car.pos.y, rz = pz - Car.pos.z;
    const vx = Car.vel.x + (Car.angVel.y * rz - Car.angVel.z * ry);
    const vy = Car.vel.y + (Car.angVel.z * rx - Car.angVel.x * rz);
    const vz = Car.vel.z + (Car.angVel.x * ry - Car.angVel.y * rx);
    const vn = vx * n.x + vy * n.y + vz * n.z; // <0 approaching
    // spring-damper normal force
    let fn = 260000 * Math.min(pen, 0.5) - 9000 * Math.min(vn, 0);
    fn = clamp(fn, 0, 900000);
    acc.f.x += n.x * fn; acc.f.y += n.y * fn; acc.f.z += n.z * fn;
    acc.t.x += ry * (n.z * fn) - rz * (n.y * fn);
    acc.t.y += rz * (n.x * fn) - rx * (n.z * fn);
    acc.t.z += rx * (n.y * fn) - ry * (n.x * fn);
    // tangential friction
    const tvx = vx - n.x * vn, tvy = vy - n.y * vn, tvz = vz - n.z * vn;
    const tvl = Math.hypot(tvx, tvy, tvz);
    if (tvl > 0.05) {
      const ff = Math.min(0.65 * fn, tvl * v.mass * 2.2);
      acc.f.x -= tvx / tvl * ff; acc.f.y -= tvy / tvl * ff; acc.f.z -= tvz / tvl * ff;
      // scrape effects
      if (tvl > 2.5 && Game.state === "play") {
        Car.scrapeT -= dt;
        if (Car.scrapeT <= 0) {
          Car.scrapeT = 0.09;
          Snd.scrape();
          if (Math.random() < 0.5) Particles.sparks(px, py, pz, 3, 0.5);
          addDamage(0.5 / v.dur, zoneOfPoint(lp), null);
        }
      }
    }
    // hard chassis impact
    if (vn < -5.5 && Game.time - Car.lastImpactT > 0.25) {
      Car.lastImpactT = Game.time;
      const sev = clamp((-vn - 5.5) / 14, 0, 1);
      const zone = zoneOfPoint(lp);
      addDamage((3 + sev * 26) / v.dur, zone, _v3.set(px, py, pz));
      onCrashImpact(sev, px, py, pz, zone);
    }
  }
}

function zoneOfPoint(lp) {
  const v = Car.def;
  const L = v.wb + 1.55;
  if (lp[1] > (v.body === "monster" ? 1.5 : 0.95)) return "roof";
  if (lp[0] > L * 0.25) return "front";
  if (lp[0] < -L * 0.25) return "rear";
  return "side";
}

function monolithCollisions() {
  if (!World.monoliths.length) return;
  const v = Car.def;
  const carR = 1.35;
  for (const m of World.monoliths) {
    if (!m.alive) continue;
    const dx = Car.pos.x - m.x, dz = Car.pos.z - m.z;
    if (dx * dx + dz * dz > 900) continue; // 30m cull
    const dy = Car.pos.y - m.y;
    if (dy > m.hgt + 2 || dy < -2) continue;
    const dist = Math.hypot(dx, dz);
    if (dist < m.r + carR) {
      const sp = Car.vel.length();
      m.alive = false;
      // shrink instance
      if (World.monosMesh) {
        const M = new THREE.Matrix4().compose(
          new THREE.Vector3(m.x, m.y + m.hgt / 2, m.z),
          new THREE.Quaternion(), new THREE.Vector3(0.001, 0.001, 0.001));
        World.monosMesh.setMatrixAt(m.idx, M);
        World.monosMesh.instanceMatrix.needsUpdate = true;
      }
      Particles.shards(m.x, m.y + m.hgt * 0.5, m.z, 26);
      Snd.shatter();
      if (sp > 6) {
        Car.vel.multiplyScalar(0.86);
        addDamage(2.2 / v.dur, "side", null);
        if (Game.state === "play") { Game.score += 50; toast("MONOLITH SMASHED  +50", "good"); }
      }
      // push car out gently
      const nx = dx / (dist || 1), nz = dz / (dist || 1);
      Car.vel.x += nx * 2; Car.vel.z += nz * 2;
    }
  }
}

/* damage application + crumple deformation */
function addDamage(amount, zone, worldPoint) {
  if (Car.wrecked) return;
  const v = Car.def;
  Car.damage = clamp(Car.damage + amount, 0, 100);
  if (zone && Car.zones[zone] !== undefined) Car.zones[zone] = clamp(Car.zones[zone] + amount * 1.4, 0, 130);
  if (zone === "side") {
    // figure out left/right from car-local z of impact — approximate with current orientation
    const side = Car.vel.z >= 0 ? "right" : "left";
    Car.zones[side] = clamp(Car.zones[side] + amount, 0, 130);
  }
  if (worldPoint) crumple(worldPoint, amount);
  if (Car.damage >= 100 && !Car.wrecked) wreckCar();
}

const _wp = new THREE.Vector3(), _wl = new THREE.Vector3(), _vd = new THREE.Vector3();
function crumple(worldPoint, amount) {
  const sev = clamp(amount / 22, 0.06, 1);
  const radius = 0.9 + sev * 1.5;
  const maxDepth = 0.42;
  for (const dm of Car.deform) {
    dm.mesh.updateMatrixWorld();
    _wp.copy(worldPoint);
    dm.mesh.worldToLocal(_wp);
    const posAttr = dm.mesh.geometry.attributes.position;
    const arr = posAttr.array;
    const base = dm.base, offs = dm.offs;
    // impact direction: from point toward car centre, in mesh-local space
    _wl.set(0, 0.3, 0);
    dm.mesh.worldToLocal(_wl.copy(worldPoint).add(_vd.set(0, 0, 0)));
    let hit = false;
    for (let vi = 0; vi < dm.count; vi++) {
      const ix = vi * 3;
      const dx = base[ix] - _wp.x, dy = base[ix + 1] - _wp.y, dz = base[ix + 2] - _wp.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > radius) continue;
      hit = true;
      const f = Math.pow(1 - d / radius, 1.5) * sev * 0.5;
      // push vertex toward the impact point (inward) + jitter
      const inv = 1 / (d || 0.001);
      offs[ix] += -dx * inv * f * 0.55 + (Math.random() - 0.5) * f * 0.22;
      offs[ix + 1] += -dy * inv * f * 0.4 + (Math.random() - 0.5) * f * 0.18;
      offs[ix + 2] += -dz * inv * f * 0.55 + (Math.random() - 0.5) * f * 0.22;
      // clamp total offset
      const ox = offs[ix], oy = offs[ix + 1], oz = offs[ix + 2];
      const ol = Math.hypot(ox, oy, oz);
      if (ol > maxDepth) { const s = maxDepth / ol; offs[ix] *= s; offs[ix + 1] *= s; offs[ix + 2] *= s; }
    }
    if (hit) {
      for (let vi = 0; vi < dm.count * 3; vi++) arr[vi] = base[vi] + offs[vi];
      posAttr.needsUpdate = true;
      dm.mesh.geometry.computeVertexNormals();
      // paint gets scratched/darker with damage
      const dmgT = Car.damage / 100;
      Car.mesh.paintMat.color.setHex(Car.def.color).lerp(new THREE.Color(0x2a2622), dmgT * 0.55);
      Car.mesh.paintMat.roughness = 0.3 + dmgT * 0.4;
      Car.mesh.paintMat.clearcoat = 1 - dmgT * 0.8;
    }
  }
  // detachable parts
  for (const ps of Car.partState) {
    if (!ps.applied && Car.damage >= ps.part.at) {
      ps.applied = true;
      const m = ps.part.mesh;
      if (!m.userData.basePos) { m.userData.basePos = m.position.clone(); m.userData.baseRz = m.rotation.z; }
      m.position.x += ps.part.dx; m.position.y += ps.part.dy; m.rotation.z += ps.part.rz;
    }
  }
  // wheels get crooked late in the damage career
  if (Car.damage > 65) {
    for (let i = 0; i < 4; i++) {
      const wg = Car.mesh.wheelGroups[i];
      if (wg.tilt === 0 && Math.random() < (Car.damage - 65) / 140) {
        wg.tilt = (Math.random() - 0.5) * 0.5;
        wg.spin.rotation.z += wg.tilt;
        wg.grp.position.y -= 0.05 + Math.random() * 0.08;
      }
    }
  }
}

function wreckCar() {
  Car.wrecked = true;
  Car.wreckTimer = 0;
  Snd.wreck();
  toast("VEHICLE WRECKED", "bad");
  Flash.pulse(true);
  Cam.shake(1.2);
}

/* =====================================================================
   PARTICLES — two pooled point systems (soft + additive glow)
   ===================================================================== */
function makePool(blending, N) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
  const size = new Float32Array(N), alpha = new Float32Array(N);
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("pcolor", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("psize", new THREE.BufferAttribute(size, 1));
  geo.setAttribute("palpha", new THREE.BufferAttribute(alpha, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending,
    vertexShader: `
      attribute vec3 pcolor; attribute float psize; attribute float palpha;
      varying vec3 vC; varying float vA;
      void main(){
        vC = pcolor; vA = palpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = psize * (260.0 / max(1.0, -mv.z));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vC; varying float vA;
      void main(){
        float d = length(gl_PointCoord - 0.5);
        float a = vA * smoothstep(0.5, 0.1, d);
        if (a < 0.012) discard;
        gl_FragColor = vec4(vC, a);
      }`
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  scene.add(pts);
  return {
    geo, pos, col, size, alpha, N, head: 0,
    vel: new Float32Array(N * 3), life: new Float32Array(N), maxLife: new Float32Array(N),
    grav: new Float32Array(N), drag: new Float32Array(N), grow: new Float32Array(N),
    spawn(x, y, z, vx, vy, vz, r, g, b, s, life, grav, drag, grow) {
      const i = this.head; this.head = (this.head + 1) % this.N;
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
      this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
      col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b;
      this.size[i] = s; this.life[i] = life; this.maxLife[i] = life;
      this.grav[i] = grav; this.drag[i] = drag; this.grow[i] = grow;
      alpha[i] = 1;
    },
    update(dt) {
      let any = false;
      for (let i = 0; i < this.N; i++) {
        if (this.life[i] <= 0) { if (alpha[i] !== 0) { alpha[i] = 0; any = true; } continue; }
        any = true;
        this.life[i] -= dt;
        const i3 = i * 3;
        const dr = 1 / (1 + this.drag[i] * dt);
        this.vel[i3] *= dr; this.vel[i3 + 1] *= dr; this.vel[i3 + 2] *= dr;
        this.vel[i3 + 1] -= this.grav[i] * dt;
        this.pos[i3] += this.vel[i3] * dt;
        this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
        this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
        this.size[i] += this.grow[i] * dt;
        const t = clamp(this.life[i] / this.maxLife[i], 0, 1);
        this.alpha[i] = t * t * (3 - 2 * t);
      }
      if (any) {
        this.geo.attributes.position.needsUpdate = true;
        this.geo.attributes.pcolor.needsUpdate = true;
        this.geo.attributes.psize.needsUpdate = true;
        this.geo.attributes.palpha.needsUpdate = true;
      }
    }
  };
}
let PSoft, PGlow;
const Particles = {
  init() {
    PSoft = makePool(THREE.NormalBlending, 700);
    PGlow = makePool(THREE.AdditiveBlending, 500);
  },
  update(dt) { PSoft.update(dt); PGlow.update(dt); },
  dust(x, y, z, n, power) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, s = (0.6 + Math.random() * 1.6) * power;
      const v = 0.5 + Math.random() * 0.3;
      PSoft.spawn(x, y + 0.15, z,
        Math.cos(a) * s, 0.6 + Math.random() * 1.4, Math.sin(a) * s,
        v, v * 0.88, v * 0.66, 5 + Math.random() * 7, 0.7 + Math.random() * 0.8, 1.1, 1.6, 7);
    }
  },
  smoke(x, y, z, n) {
    for (let i = 0; i < n; i++) {
      const g = 0.22 + Math.random() * 0.16;
      PSoft.spawn(x + (Math.random() - 0.5) * 0.4, y, z + (Math.random() - 0.5) * 0.4,
        (Math.random() - 0.5) * 0.8, 1.6 + Math.random() * 1.6, (Math.random() - 0.5) * 0.8,
        g, g, g * 1.05, 7 + Math.random() * 8, 1.5 + Math.random() * 1.3, -0.55, 0.7, 9);
    }
  },
  sparks(x, y, z, n, power) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, el = Math.random() * 1.2;
      const s = (4 + Math.random() * 9) * power;
      PGlow.spawn(x, y, z,
        Math.cos(a) * Math.cos(el) * s, Math.sin(el) * s, Math.sin(a) * Math.cos(el) * s,
        1, 0.62 + Math.random() * 0.3, 0.18, 1.6 + Math.random() * 2.2, 0.22 + Math.random() * 0.4, 9.5, 0.5, 0);
    }
  },
  shards(x, y, z, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, s = 3 + Math.random() * 8;
      PGlow.spawn(x, y + Math.random() * 2, z,
        Math.cos(a) * s, 2 + Math.random() * 6, Math.sin(a) * s,
        0.25, 0.95, 0.5, 2.5 + Math.random() * 3.5, 0.7 + Math.random() * 0.9, 9.8, 0.25, 0);
    }
  },
  fire(x, y, z, n) {
    for (let i = 0; i < n; i++) {
      PGlow.spawn(x + (Math.random() - 0.5) * 0.5, y, z + (Math.random() - 0.5) * 0.5,
        (Math.random() - 0.5) * 1.2, 1.2 + Math.random() * 2, (Math.random() - 0.5) * 1.2,
        1, 0.45 + Math.random() * 0.3, 0.12, 4 + Math.random() * 5, 0.4 + Math.random() * 0.5, -1.2, 1.2, 6);
    }
  }
};

/* =====================================================================
   CAMERA
   ===================================================================== */
const Cam = {
  mode: 0, // 0 chase · 1 hood/bumper · 2 broadcast · 3 orbit (garage)
  pos: new THREE.Vector3(W.spawnX - 14, W.platY + 8, 18),
  look: new THREE.Vector3(),
  trauma: 0, snap: true, orbitA: 0.6,
  shake(t) { this.trauma = clamp(this.trauma + t, 0, 1.5); },
  cycle() { this.mode = (this.mode + 1) % 3; this.snap = true; },
  update(dt) {
    const v = Car.def;
    if (Game.state === "garage" || !Car.def) {
      this.orbitA += dt * 0.32;
      const r = 9.5;
      this.pos.set(
        Car.pos.x + Math.cos(this.orbitA) * r,
        Car.pos.y + 2.6,
        Car.pos.z + Math.sin(this.orbitA) * r);
      this.look.copy(Car.pos);
      camera.fov = lerp(camera.fov, 55, clamp(dt * 3, 0, 1));
    } else if (this.mode === 1 && v) {
      // hood cam
      const off = _v1.set(v.wb * 0.18, v.comH + 0.42, 0).applyQuaternion(Car.q);
      this.pos.copy(Car.pos).add(off);
      const fwd = _v2.set(1, 0, 0).applyQuaternion(Car.q);
      this.look.copy(this.pos).addScaledVector(fwd, 14).add(_v3.set(0, -1.2, 0));
      camera.up.set(0, 1, 0).applyQuaternion(Car.q);
      camera.fov = lerp(camera.fov, 68 + clamp(Car.speed, 0, 60) * 0.22, clamp(dt * 4, 0, 1));
    } else if (this.mode === 2) {
      // broadcast cam fixed beside the landing hill
      const bx = W.hillX0 + 46, bz = W.hillHalfW + 34;
      const by = World.sample(bx, bz) + 20;
      this.pos.set(bx, by, bz);
      this.look.copy(Car.pos).add(_v1.set(0, 1.2, 0));
      const d = this.pos.distanceTo(Car.pos);
      camera.fov = lerp(camera.fov, clamp(14 + d * 0.16, 18, 52), clamp(dt * 3, 0, 1));
      camera.up.set(0, 1, 0);
    } else {
      // chase
      if (v) {
        const fwd = _v1.set(1, 0, 0).applyQuaternion(Car.q);
        const up = _v2.set(0, 1, 0).applyQuaternion(Car.q);
        const back = 7.4 + clamp(Car.speed, 0, 55) * 0.045;
        _v3.copy(Car.pos).addScaledVector(fwd, -back).addScaledVector(up, 2.9);
        const k = this.snap ? 1 : 1 - Math.exp(-6.5 * dt);
        this.pos.lerp(_v3, k);
        this.look.lerp(_v1.copy(Car.pos).addScaledVector(Car.vel, 0.16).add(_v2.set(0, 1.15, 0)), this.snap ? 1 : 1 - Math.exp(-9 * dt));
        this.snap = false;
        camera.up.lerp(_v2.set(0, 1, 0), clamp(dt * 5, 0, 1)).normalize();
        camera.fov = lerp(camera.fov, 62 + clamp(Car.speed, 0, 60) * 0.3, clamp(dt * 3, 0, 1));
      }
    }
    // keep camera above terrain (chase/hood)
    if (World.built && this.mode !== 2) {
      const hMin = World.sample(this.pos.x, this.pos.z) + 1.1;
      if (this.pos.y < hMin) this.pos.y = hMin;
    }
    // trauma shake
    if (this.trauma > 0.001) {
      const s = this.trauma * this.trauma;
      this.pos.x += (Math.random() - 0.5) * s * 1.4;
      this.pos.y += (Math.random() - 0.5) * s * 1.1;
      this.pos.z += (Math.random() - 0.5) * s * 1.4;
      this.trauma = Math.max(0, this.trauma - dt * 1.7);
    }
    camera.position.copy(this.pos);
    camera.lookAt(this.look);
    camera.updateProjectionMatrix();
  }
};

/* =====================================================================
   UI helpers
   ===================================================================== */
const Flash = {
  el: null,
  pulse(white) {
    const el = this.el || (this.el = $("flash"));
    el.classList.toggle("white", !!white);
    el.classList.add("on");
    setTimeout(() => el.classList.remove("on"), 70);
  }
};
let toastTimer = 0;
function toast(msg, cls) {
  const el = $("toast");
  el.textContent = msg;
  el.className = cls || "";
  // force reflow so repeated toasts re-animate
  void el.offsetWidth;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("on"), 2400);
}
function showEl(id, on) { $(id).classList.toggle("hidden", !on); }

/* =====================================================================
   GAME state + scoring
   ===================================================================== */
const Game = {
  state: "menu", // menu · loading · garage · countdown · play · paused · results
  time: 0, timeScale: 1, slowT: 0,
  score: 0, topSpeed: 0, airTotal: 0, flips: 0, jumps: 0,
  bestJump: 0, bestScore: 0,
  jumpPending: false, prevGrounded: 0,
  cdT: 0, cdLast: -1,
  telemetry: [], telT: 0,
  autotest: false,
  perfAcc: 0, perfN: 0, degraded: false
};

function loadRecords() {
  try {
    Game.bestJump = parseFloat(localStorage.getItem("cs_best_jump") || "0") || 0;
    Game.bestScore = parseInt(localStorage.getItem("cs_best_score") || "0", 10) || 0;
  } catch (e) { /* private mode */ }
}
function saveRecords() {
  try {
    localStorage.setItem("cs_best_jump", String(Game.bestJump));
    localStorage.setItem("cs_best_score", String(Game.bestScore));
  } catch (e) { /* ignore */ }
}

function onWheelImpact(i, vnAlong, x, y, z, fn) {
  const sev = clamp((vnAlong - 4.5) / 14, 0, 1);
  Particles.dust(x, y, z, 6 + Math.floor(sev * 16), 0.7 + sev * 1.6);
  if (vnAlong > 6) Snd.thud();
  if (vnAlong > 9.5) { Snd.impact(sev * 0.7); Cam.shake(0.25 + sev * 0.5); }
  if (vnAlong > 13) { Game.slowT = Math.max(Game.slowT, 0.45); }
  if (vnAlong > 6.0) {
    addDamage(Math.pow(vnAlong - 6.0, 1.3) * 0.55 / Car.def.dur, null, null);
  }
}

function onCrashImpact(sev, x, y, z, zone) {
  Particles.sparks(x, y, z, 8 + Math.floor(sev * 22), 0.6 + sev);
  if (sev > 0.3) Particles.shards(x, y, z, 6 + Math.floor(sev * 12));
  Snd.impact(0.3 + sev * 0.7);
  Cam.shake(0.3 + sev * 0.95);
  if (sev > 0.42) Game.slowT = Math.max(Game.slowT, 0.6 + sev * 0.4);
  if (sev > 0.62) Flash.pulse(sev > 0.8);
  if (sev > 0.5 && zone === "roof") toast("ROLLED — ROOF HIT", "bad");
}

function onLanding() {
  const airT = Car.airTime, flips = Car.pitchAccum;
  Game.airTotal += airT;
  // alignment quality
  const upY = _v1.set(0, 1, 0).applyQuaternion(Car.q).y;
  let impactVn = 0;
  for (const ws of Car.wheels) impactVn = Math.max(impactVn, ws.contactVn);
  let gained = Math.round(airT * 80);
  const nFlips = Math.floor(flips / TAU + 0.12);
  if (nFlips > 0) { Game.flips += nFlips; gained += nFlips * 600; toast((nFlips > 1 ? nFlips + "× " : "") + "FLIP LANDED  +" + nFlips * 600, "good"); }
  // jump distance
  if (Game.jumpPending) {
    const dist = Car.pos.x - W.lipWorldX;
    Game.jumps++;
    gained += Math.round(Math.max(0, dist) * 12);
    if (dist > Game.bestJump) {
      Game.bestJump = dist;
      saveRecords();
      Snd.record();
      toast("NEW RECORD  " + fmt1(dist) + " m", "rec");
    } else if (dist > 5) {
      toast("JUMP  " + fmt1(dist) + " m  +" + Math.round(dist * 12), "good");
    }
    if (dist >= W.kPoint) { gained += 500; toast("BEYOND THE K-POINT  +500", "rec"); }
    Game.jumpPending = false;
  }
  // landing grade
  if (airT > 0.5) {
    if (impactVn < 7 && upY > 0.82) { gained += 800; toast("PERFECT LANDING  +800", "good"); Snd.perfect(); }
    else if (impactVn < 11 && upY > 0.6) { gained += 300; toast("CLEAN LANDING  +300"); }
    else if (impactVn >= 16) { toast("SLAMMED IT DOWN", "bad"); Cam.shake(0.6); }
  }
  Game.score += gained;
  Car.airTime = 0;
  Car.pitchAccum = 0;
}

function zoneLabel(x, z) {
  for (const k of World.kickers) {
    if (x > k.x0 - 14 && x < k.x1 + 6 && Math.abs(z - k.zc) < 14) return "BIGGEST DAY KICKER";
  }
  if (x >= W.platX0 - 8 && x < W.inrunX0) return "START GATE";
  const sIn = structInrun(x);
  if (sIn !== null && x <= W.lipX1) return "IN-RUN";
  if (x > W.lipX1 - 2 && x < W.hillX0) return "THE GAP";
  const sHi = structHill(x);
  if (sHi !== null) return x <= W.hillX1 ? "LANDING HILL" : "OUTRUN";
  const zone = World.zone(x, z);
  if (zone === 5) return "CONTRIBUTION RIDGE";
  if (zone === 6) return "VALLEY EDGE";
  return "THE VALLEY";
}

/* physics post-step: scoring, recovery, emitters */
function postPhysics(dt) {
  const st = Game.state;
  // landing detection
  if (Car.prevGroundedCount === 0 && Car.grounded > 0 && Car.airTime > 0.35 && st === "play") {
    onLanding();
  }
  Car.prevGroundedCount = Car.grounded;
  // jump arming: leave the lip into the void
  if (st === "play" && Car.grounded === 0 && Car.airTime > 0.22 &&
      Car.pos.x > W.lipWorldX - 6 && !Game.jumpPending &&
      Car.pos.y > World.sample(Car.pos.x, Car.pos.z) + 2.5) {
    Game.jumpPending = true;
  }
  // airborne HUD
  const airbox = $("airbox");
  if (Car.grounded === 0 && Car.airTime > 0.25 && st === "play") {
    airbox.classList.add("on");
    $("air-time").textContent = fmt1(Car.airTime) + "s";
    $("air-flip").textContent = Math.round(Car.pitchAccum * 180 / Math.PI) + "°";
    document.body.classList.add("airborne");
  } else {
    airbox.classList.remove("on");
    document.body.classList.remove("airborne");
  }
  // upside-down recovery
  const upY = _v1.set(0, 1, 0).applyQuaternion(Car.q).y;
  if (upY < -0.1 && Car.speed < 2.5) {
    Car.upsideDownT += dt;
    if (Car.upsideDownT > 2.6) {
      respawnCarAtTower(true);
      Cam.snap = true;
      toast("RECOVERED ON THE TOWER — damage kept", "bad");
    }
  } else Car.upsideDownT = 0;
  // wreck flow
  if (Car.wrecked) {
    Car.wreckTimer += dt;
    const hood = _v2.set(Car.def.wb * 0.32, Car.def.comH + 0.3, 0).applyQuaternion(Car.q).add(Car.pos);
    if (Math.random() < dt * 22) Particles.smoke(hood.x, hood.y, hood.z, 2);
    if (Math.random() < dt * 14) Particles.fire(hood.x, hood.y - 0.2, hood.z, 2);
    if (Car.wreckTimer > 2.4 && st === "play") endRun(true);
  } else if (Car.damage > 55 && st === "play") {
    const hood = _v2.set(Car.def.wb * 0.3, Car.def.comH + 0.25, 0).applyQuaternion(Car.q).add(Car.pos);
    if (Math.random() < dt * (Car.damage - 50) * 0.55) Particles.smoke(hood.x, hood.y, hood.z, 1);
    if (Car.damage > 80 && Math.random() < dt * 9) Particles.fire(hood.x, hood.y - 0.15, hood.z, 1);
  }
  // wheel dust + squeal
  let maxSlip = 0;
  if (Car.grounded > 0) {
    for (let i = 0; i < 4; i++) {
      const ws = Car.wheels[i];
      maxSlip = Math.max(maxSlip, ws.slip);
      if ((ws.slip > 0.3 || (Input.throttle > 0.6 && Math.abs(ws.vx) < 7)) && Math.random() < dt * 30) {
        Particles.dust(ws.cx || Car.pos.x, ws.cy || Car.pos.y, ws.cz || Car.pos.z, 2, 1);
      }
    }
    // offroad dust
    if (Car.speed > 9 && Math.random() < dt * 18) {
      const zone = World.zone(Car.pos.x, Car.pos.z);
      if (zone !== 2 && zone !== 3) {
        Particles.dust(Car.pos.x - Car.vel.x * 0.06, World.sample(Car.pos.x, Car.pos.z) + 0.1, Car.pos.z, 2, 1.4);
      }
    }
  }
  Snd.squeal(st === "play" ? maxSlip * clamp(Car.speed / 14, 0, 1) : 0);
  // stats
  Game.topSpeed = Math.max(Game.topSpeed, Car.speed * 3.6);
  // telemetry for autotest
  Game.telT -= dt;
  if (Game.telT <= 0) {
    Game.telT = 0.5;
    Game.telemetry.push({
      t: +Game.time.toFixed(1), st, x: +Car.pos.x.toFixed(1), y: +Car.pos.y.toFixed(1), z: +Car.pos.z.toFixed(1),
      kmh: Math.round(Car.speed * 3.6), g: Car.grounded, dmg: Math.round(Car.damage), air: +Car.airTime.toFixed(2)
    });
    if (Game.telemetry.length > 400) Game.telemetry.shift();
  }
}

/* fire glow light */
let fireLight = null;
function updateFireLight(dt) {
  if (!fireLight) {
    fireLight = new THREE.PointLight(0xff6a20, 0, 20, 2);
    scene.add(fireLight);
  }
  const want = (Car.damage > 78 || Car.wrecked) && Car.def ? 1 : 0;
  if (want) {
    const hood = _v1.set(Car.def.wb * 0.32, Car.def.comH + 0.1, 0).applyQuaternion(Car.q).add(Car.pos);
    fireLight.position.copy(hood);
    fireLight.intensity = lerp(fireLight.intensity, 2.4 + Math.random() * 2.6, clamp(dt * 10, 0, 1));
  } else {
    fireLight.intensity = lerp(fireLight.intensity, 0, clamp(dt * 6, 0, 1));
  }
}

/* =====================================================================
   VISUAL SYNC
   ===================================================================== */
function syncCarMesh(dt) {
  if (!Car.mesh || !Car.def) return;
  Car.mesh.obj.position.copy(Car.pos);
  Car.mesh.obj.quaternion.copy(Car.q);
  const mountYLocal = 0.12;
  const wpos = [
    [Car.def.wb / 2, Car.def.track / 2],
    [Car.def.wb / 2, -Car.def.track / 2],
    [-Car.def.wb / 2, Car.def.track / 2],
    [-Car.def.wb / 2, -Car.def.track / 2]
  ];
  for (let i = 0; i < 4; i++) {
    const wg = Car.mesh.wheelGroups[i];
    const ws = Car.wheels[i];
    wg.grp.position.set(wpos[i][0], mountYLocal - ws.d, wpos[i][1]);
    if (i < 2) wg.grp.rotation.y = Car.steerAng || 0;
    wg.spin.rotation.z -= ws.spin * (dt || 0);
  }
}

/* =====================================================================
   HUD
   ===================================================================== */
const HUD = {
  spdCtx: null, mmCtx: null, lastDraw: 0,
  init() {
    this.spdCtx = $("speedo").getContext("2d");
    this.mmCtx = $("minimap").getContext("2d");
  },
  drawSpeedo() {
    const g = this.spdCtx;
    if (!g || !Car.def) return;
    const w = 150, h = 86, cx = 75, cy = 70, r = 54;
    g.clearRect(0, 0, w, h);
    const topKmh = Car.def.top * 3.6;
    const a0 = Math.PI * 0.78, a1 = Math.PI * 2.22;
    // arc background
    g.lineWidth = 7; g.lineCap = "round";
    g.strokeStyle = "rgba(255,255,255,0.13)";
    g.beginPath(); g.arc(cx, cy, r, a0, a1); g.stroke();
    // redline
    g.strokeStyle = "rgba(255,83,64,0.5)";
    g.beginPath(); g.arc(cx, cy, r, lerp(a0, a1, 0.82), a1); g.stroke();
    // speed fill
    const frac = clamp(Car.speed * 3.6 / topKmh, 0, 1);
    g.strokeStyle = frac > 0.82 ? "#ff5340" : "#ffab3d";
    g.beginPath(); g.arc(cx, cy, r, a0, lerp(a0, a1, Math.max(frac, 0.001))); g.stroke();
    // ticks
    g.lineWidth = 2; g.strokeStyle = "rgba(255,255,255,0.4)";
    for (let i = 0; i <= 5; i++) {
      const a = lerp(a0, a1, i / 5);
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * (r - 9), cy + Math.sin(a) * (r - 9));
      g.lineTo(cx + Math.cos(a) * (r - 15), cy + Math.sin(a) * (r - 15));
      g.stroke();
    }
    // needle
    const an = lerp(a0, a1, frac);
    g.lineWidth = 3; g.strokeStyle = "#f4efe6";
    g.beginPath();
    g.moveTo(cx - Math.cos(an) * 8, cy - Math.sin(an) * 8);
    g.lineTo(cx + Math.cos(an) * (r - 14), cy + Math.sin(an) * (r - 14));
    g.stroke();
  },
  drawMinimap() {
    const g = this.mmCtx;
    if (!g || !World.minimapBase) return;
    g.clearRect(0, 0, 252, 118);
    g.drawImage(World.minimapBase, 0, 0);
    if (Car.def) {
      const sx = 252 / (W.x1 - W.x0), sz = 118 / (W.z1 - W.z0);
      const px = (Car.pos.x - W.x0) * sx, py = (Car.pos.z - W.z0) * sz;
      const fwd = _v1.set(1, 0, 0).applyQuaternion(Car.q);
      g.strokeStyle = "#ffffff"; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(px, py); g.lineTo(px + fwd.x * 7, py + fwd.z * 7); g.stroke();
      g.fillStyle = Car.wrecked ? "#ff5340" : "#ffab3d";
      g.beginPath(); g.arc(px, py, 3, 0, TAU); g.fill();
      g.strokeStyle = "rgba(0,0,0,0.6)"; g.lineWidth = 1;
      g.stroke();
    }
  },
  update() {
    if (!Car.def) return;
    $("spd-val").textContent = Math.round(Car.speed * 3.6);
    this.drawSpeedo();
    this.drawMinimap();
    const dmg = Math.round(Car.damage);
    $("dmg-fill").style.width = dmg + "%";
    $("dmg-val").textContent = dmg + "%";
    $("st-score").textContent = fmtInt(Game.score);
    $("st-best").textContent = fmt1(Game.bestJump) + " m";
    $("st-top").textContent = Math.round(Game.topSpeed);
    $("mm-zone").textContent = zoneLabel(Car.pos.x, Car.pos.z);
    $("mm-dist").textContent = Game.jumpPending
      ? "JUMP " + fmt1(Math.max(0, Car.pos.x - W.lipWorldX)) + " m"
      : (Car.grounded === 0 && Car.airTime > 0.3 ? "AIRBORNE" : "");
  }
};

/* =====================================================================
   INPUT
   ===================================================================== */
const keys = Object.create(null);
function setupInput() {
  window.addEventListener("keydown", e => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) {
      if (e.code === "Enter" && Game.state === "menu") { e.preventDefault(); $("btn-build").click(); }
      return;
    }
    keys[e.code] = true;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    switch (e.code) {
      case "KeyC": if (Game.state === "play") Cam.cycle(); break;
      case "KeyR":
        if (Game.state === "play" && Car.def) {
          respawnCarAtTower(true);
          Cam.snap = true;
          toast("BACK ON THE TOWER", "");
        }
        break;
      case "KeyM": Snd.setMuted(!Snd.muted); toast(Snd.muted ? "SOUND OFF" : "SOUND ON"); break;
      case "Escape":
        if (Game.state === "play" || Game.state === "countdown") pauseGame(true);
        else if (Game.state === "paused") pauseGame(false);
        break;
      case "Enter":
        if (Game.state === "garage") startCountdown();
        break;
      case "ArrowLeft": if (Game.state === "garage") selectVehicle(Game.selIdx - 1); break;
      case "ArrowRight": if (Game.state === "garage") selectVehicle(Game.selIdx + 1); break;
    }
  });
  window.addEventListener("keyup", e => { keys[e.code] = false; });
  window.addEventListener("blur", () => { for (const k in keys) keys[k] = false; });

  // touch
  const bind = (id, prop) => {
    const el = $(id);
    if (!el) return;
    const on = e => {
      e.preventDefault();
      // Capture the pointer so pointerup still lands on this button even if the
      // finger slides off — makes multi-touch (steer + gas together) reliable on
      // iOS/Android; without it a lost pointer can stick the button held.
      if (el.setPointerCapture && e.pointerId !== undefined) { try { el.setPointerCapture(e.pointerId); } catch (_) {} }
      el.classList.add("held"); touchState[prop] = true;
    };
    const off = e => { e.preventDefault(); el.classList.remove("held"); touchState[prop] = false; };
    el.addEventListener("pointerdown", on);
    el.addEventListener("pointerup", off);
    el.addEventListener("pointercancel", off);
  };
  const touchState = setupInput.touch = {};
  bind("t-left", "left"); bind("t-right", "right");
  bind("t-gas", "gas"); bind("t-brake", "brake");
  bind("t-pb", "hb"); bind("t-leanf", "leanF"); bind("t-leanb", "leanB");
  $("t-pause").addEventListener("pointerdown", e => {
    e.preventDefault();
    if (Game.state === "play" || Game.state === "countdown") pauseGame(true);
    else if (Game.state === "paused") pauseGame(false);
  });
  if ("ontouchstart" in window || navigator.maxTouchPoints > 0) {
    document.body.classList.add("touch");
  }

  // iOS/Safari only allow an AudioContext to start inside a user gesture. Unlock
  // audio on the first interaction anywhere (the build button also does this, but a
  // player may tap a touch control first), then stop listening.
  const unlockAudio = () => {
    Snd.init(); Snd.resume();
    window.removeEventListener("pointerdown", unlockAudio);
    window.removeEventListener("touchstart", unlockAudio);
    window.removeEventListener("keydown", unlockAudio);
  };
  window.addEventListener("pointerdown", unlockAudio);
  window.addEventListener("touchstart", unlockAudio);
  window.addEventListener("keydown", unlockAudio);
}

function pollInput() {
  const ts = setupInput.touch || {};
  const up = keys.KeyW || keys.ArrowUp || ts.gas;
  const down = keys.KeyS || keys.ArrowDown || ts.brake;
  const left = keys.KeyA || keys.ArrowLeft || ts.left;
  const right = keys.KeyD || keys.ArrowRight || ts.right;
  Input.steer = (right ? 1 : 0) - (left ? 1 : 0);
  Input.throttle = up ? 1 : 0;
  Input.brake = down ? 1 : 0;
  Input.handbrake = !!(keys.Space || ts.hb);
  // air controls share the same keys (physics gates them by grounded state)
  Input.leanF = !!up; Input.leanB = !!down;
  Input.yawL = !!left; Input.yawR = !!right;
  if (Game.autotest) { Input.throttle = 1; Input.brake = 0; Input.steer = 0; }
}

/* =====================================================================
   FLOW
   ===================================================================== */
let selectedVehicle = 0;
Game.selIdx = 0;

function disposeCarMesh() {
  if (!Car.mesh) return;
  scene.remove(Car.mesh.obj);
  Car.mesh.obj.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) { if (m.map) m.map.dispose(); m.dispose(); }
    }
  });
  Car.mesh = null;
}

function selectVehicle(i) {
  Game.selIdx = ((i % VEHICLES.length) + VEHICLES.length) % VEHICLES.length;
  const v = VEHICLES[Game.selIdx];
  $("g-name").textContent = v.name;
  $("g-desc").textContent = v.cls + " — " + v.desc;
  const gs = $("g-stats");
  gs.innerHTML = "";
  for (const key of ["SPEED", "GRIP", "TOUGH", "SUSP"]) {
    const div = document.createElement("div");
    div.className = "gs";
    div.innerHTML = "<span>" + key + "</span><div class='bar'><i style='width:" + Math.round(v.stats[key] * 100) + "%'></i></div>";
    gs.appendChild(div);
  }
  const cards = $("g-cards").children;
  for (let ci = 0; ci < cards.length; ci++) cards[ci].classList.toggle("sel", ci === Game.selIdx);
  selectedVehicle = Game.selIdx;
  if (World.built) {
    disposeCarMesh();
    spawnCar(v, W.spawnX, W.platY, 0);
    Car.damage = 0;
    Cam.snap = true;
    Snd.beep(600, 0.07, 0.1);
  }
}

function buildGarageCards() {
  const wrap = $("g-cards");
  wrap.innerHTML = "";
  VEHICLES.forEach((v, i) => {
    const card = document.createElement("div");
    card.className = "vcard" + (i === 0 ? " sel" : "");
    const c1 = "#" + v.color.toString(16).padStart(6, "0");
    const c2 = "#" + v.accent.toString(16).padStart(6, "0");
    card.innerHTML = "<div class='swatch' style='background:linear-gradient(135deg," + c1 + " 55%," + c2 + ")'></div>" +
      "<div class='nm'>" + v.name + "</div><div class='cl'>" + v.cls + "</div>";
    card.addEventListener("click", () => selectVehicle(i));
    wrap.appendChild(card);
  });
}

async function buildAndPlay(user) {
  if (!GH_USER_RE.test(user)) {
    $("start-msg").textContent = "That doesn't look like a GitHub username.";
    $("start-msg").classList.add("err");
    return;
  }
  Game.state = "loading";
  showEl("start", false);
  showEl("loading", true);
  Snd.init(); Snd.resume();
  try {
    const { data, source } = await loadGraph(user, (msg) => {
      $("load-step").textContent = msg;
    });
    $("load-step").textContent = "Building the world…";
    await buildWorld(data, user, (p, msg) => {
      $("load-fill").style.width = Math.round(p * 100) + "%";
      $("load-step").textContent = msg;
    });
    // HUD identity
    $("avatar").src = "https://github.com/" + encodeURIComponent(user) + ".png?size=96";
    $("hud-user").textContent = "@" + user;
    $("hud-sub").textContent = source === "sim"
      ? "simulated graph — live fetch blocked"
      : (source === "live" ? "live github.com graph" : "cached graph");
    $("st-total").textContent = fmtInt(World.stats.total);
    $("st-days").textContent = fmtInt(World.stats.days);
    $("st-max").textContent = fmtInt(World.stats.max);
    showEl("loading", false);
    Game.state = "garage";
    $("garage").classList.add("on");
    $("touch").classList.add("on");
    $("hud").classList.add("on");
    disposeCarMesh();
    spawnCar(VEHICLES[Game.selIdx], W.spawnX, W.platY, 0);
    Cam.mode = 3; Cam.snap = true;
    selectVehicle(Game.selIdx);
  } catch (e) {
    console.error(e);
    showEl("loading", false);
    showEl("start", true);
    Game.state = "menu";
    $("start-msg").textContent = "World build failed: " + e.message;
    $("start-msg").classList.add("err");
  }
}

function startCountdown() {
  if (Game.state !== "garage") return;
  $("garage").classList.remove("on");
  Game.state = "countdown";
  Game.cdT = 3.4;
  Game.cdLast = -1;
  Cam.mode = 0;
  Cam.snap = true;
}

function pauseGame(on) {
  if (on && (Game.state === "play" || Game.state === "countdown")) {
    Game.resumeState = Game.state;
    Game.state = "paused";
    showEl("pause", true);
  } else if (!on && Game.state === "paused") {
    showEl("pause", false);
    Game.state = Game.resumeState || "play";
  }
}

function resetRunStats() {
  Game.score = 0; Game.topSpeed = 0; Game.airTotal = 0; Game.flips = 0; Game.jumps = 0;
  Game.jumpPending = false; Game.telemetry = [];
}

function endRun(wrecked) {
  Game.state = "results";
  if (Game.score > Game.bestScore) { Game.bestScore = Game.score; saveRecords(); }
  $("res-kicker").textContent = wrecked ? "RUN OVER" : "RUN COMPLETE";
  const title = $("res-title");
  title.textContent = wrecked ? "WRECKED" : "NICE DRIVING";
  title.classList.toggle("wreck", !!wrecked);
  $("res-sub").textContent = wrecked
    ? "The machine gave everything. The graph remains."
    : "Every contribution conquered — until the next run.";
  $("res-score").textContent = fmtInt(Game.score);
  $("res-jump").textContent = fmt1(Game.bestJump) + " m";
  $("res-air").textContent = fmt1(Game.airTotal) + "s";
  $("res-flips").textContent = Game.flips;
  $("res-top").textContent = Math.round(Game.topSpeed);
  $("res-dmg").textContent = Math.round(Car.damage) + "%";
  showEl("results", true);
}

function setupFlow() {
  $("btn-build").addEventListener("click", () => {
    const user = $("ghuser").value.trim().toLowerCase() || "rhozyn";
    buildAndPlay(user);
  });
  $("btn-go").addEventListener("click", () => startCountdown());
  $("g-prev").addEventListener("click", () => selectVehicle(Game.selIdx - 1));
  $("g-next").addEventListener("click", () => selectVehicle(Game.selIdx + 1));
  $("btn-resume").addEventListener("click", () => pauseGame(false));
  $("btn-endrun").addEventListener("click", () => { showEl("pause", false); endRun(false); });
  $("btn-restart").addEventListener("click", () => {
    showEl("pause", false);
    respawnCarAtTower(false);
    resetRunStats();
    Game.state = "garage";
    $("garage").classList.add("on");
    Cam.mode = 3; Cam.snap = true;
  });
  $("btn-menu").addEventListener("click", () => { showEl("pause", false); toMenu(); });
  $("btn-fix").addEventListener("click", () => {
    showEl("results", false);
    respawnCarAtTower(false);
    resetRunStats();
    startCountdown();
  });
  $("btn-garage2").addEventListener("click", () => {
    showEl("results", false);
    respawnCarAtTower(false);
    resetRunStats();
    Game.state = "garage";
    $("garage").classList.add("on");
    Cam.mode = 3; Cam.snap = true;
  });
  $("btn-menu2").addEventListener("click", () => { showEl("results", false); toMenu(); });
}

function toMenu() {
  Game.state = "menu";
  $("garage").classList.remove("on");
  $("touch").classList.remove("on");
  $("hud").classList.remove("on");
  showEl("start", true);
  refreshStartStats();
}

/* start-screen preview stats for the default user */
async function refreshStartStats() {
  const user = $("ghuser").value.trim().toLowerCase() || "rhozyn";
  $("start-msg").classList.remove("err");
  if (!GH_USER_RE.test(user)) {
    $("start-msg").textContent = "Type a GitHub username to build their world.";
    return;
  }
  $("start-msg").textContent = "Loading graph…";
  try {
    const { data } = await loadGraph(user);
    const st = graphStats(data);
    $("ss-total").textContent = fmtInt(st.total);
    $("ss-days").textContent = fmtInt(st.days);
    $("ss-max").textContent = fmtInt(st.max);
    $("ss-weeks").textContent = st.weeks;
    $("start-msg").textContent = "Ready — @" + user + "'s graph becomes the valley.";
  } catch (e) {
    $("start-msg").textContent = "Could not load the graph preview.";
  }
}

/* deterministic headless physics stepping (verification hook): runs stepCar at a
   fixed 180 Hz without rendering, so a full track run verifies in <1 s wall time */
function simulate(seconds, opts) {
  opts = opts || {};
  const h = 1 / 180;
  const n = Math.max(1, Math.round(seconds / h));
  const saveState = Game.state;
  Game.state = "play";
  const events = [];
  let lastDmg = Car.damage;
  for (let i = 0; i < n; i++) {
    Input.throttle = opts.throttle !== undefined ? opts.throttle : 1;
    Input.brake = opts.brake || 0;
    Input.steer = opts.steer || 0;
    Input.handbrake = !!opts.handbrake;
    stepCar(h);
    if (Car.damage > lastDmg + 0.05) {
      events.push({ t: +(i * h).toFixed(2), x: +Car.pos.x.toFixed(1), y: +Car.pos.y.toFixed(1), z: +Car.pos.z.toFixed(1), dmg: +Car.damage.toFixed(1) });
      lastDmg = Car.damage;
      if (events.length >= 60) break;
    }
    if (Car.wrecked) break;
  }
  Game.state = saveState;
  Input.throttle = 0; Input.brake = 0; Input.steer = 0; Input.handbrake = false;
  return {
    events,
    damage: +Car.damage.toFixed(1),
    pos: { x: +Car.pos.x.toFixed(1), y: +Car.pos.y.toFixed(1), z: +Car.pos.z.toFixed(1) },
    speedKmh: Math.round(Car.speed * 3.6),
    grounded: Car.grounded,
    wrecked: !!Car.wrecked
  };
}

/* =====================================================================
   MAIN LOOP
   ===================================================================== */
let lastT = 0, physAcc = 0;
function frame(t) {
  requestAnimationFrame(frame);
  const now = t / 1000;
  let dt = clamp(now - lastT, 0, 0.05);
  lastT = now;
  if (dt <= 0) return;
  Game.time += dt;
  if (skyMat) skyMat.uniforms.uTime.value = Game.time;

  // slow-motion
  if (Game.slowT > 0) { Game.slowT -= dt; Game.timeScale = 0.3; }
  else Game.timeScale = lerp(Game.timeScale, 1, clamp(dt * 2.6, 0, 1));
  const sdt = dt * Game.timeScale;

  const simAllowed = World.built && Car.def &&
    (Game.state === "play" || Game.state === "countdown" || Game.state === "garage");

  if (simAllowed) {
    pollInput();
    if (Game.state === "garage" || Game.state === "countdown") {
      Input.throttle = 0; Input.brake = 1; Input.steer = 0;
      Input.leanF = Input.leanB = Input.yawL = Input.yawR = false;
      Input.handbrake = false;
    }
    if (Game.state === "countdown") {
      Game.cdT -= dt;
      const c = Math.ceil(Game.cdT - 0.4);
      const el = $("count");
      if (c !== Game.cdLast && c >= 0) {
        Game.cdLast = c;
        if (c > 0) { el.textContent = c; el.classList.add("on"); el.classList.remove("go"); Snd.beep(520, 0.14, 0.2); }
        else { el.textContent = "GO"; el.classList.add("on", "go"); Snd.go(); }
      }
      if (Game.cdT <= 0.4 && Game.cdLast !== 0) { /* handled above */ }
      if (Game.cdT <= -0.6) {
        el.classList.remove("on", "go");
        Game.state = "play";
        toast("DROP IN — RIDE THE IN-RUN", "");
      }
    }
    if (Game.state !== "paused") {
      physAcc += sdt;
      const h = 1 / 180;
      let n = 0;
      while (physAcc >= h && n < 12) { stepCar(h); physAcc -= h; n++; }
      if (n >= 12) physAcc = 0;
      if (Game.state === "play" || Game.state === "countdown") postPhysics(sdt);
    }
  }

  syncCarMesh(sdt);
  Particles.update(sdt);
  updateFireLight(dt);
  if (Car.def) updateSunShadow(Car.pos.x, Car.pos.y, Car.pos.z);
  Cam.update(dt);

  // audio
  if (Snd.started && Car.def) {
    const audible = Game.state === "play" || Game.state === "countdown" || Game.state === "garage";
    Snd.engineUpdate(Car.rpm, Input.throttle, audible && !Car.wrecked, !!Car.def.ev, Car.speed);
    if (!audible) { Snd.squeal(0); Snd.engineUpdate(0, 0, false, false, 0); }
  }

  if (Game.state === "play" || Game.state === "countdown") HUD.update();

  renderer.render(scene, camera);

  // adaptive quality
  if (!Game.degraded) {
    Game.perfAcc += dt; Game.perfN++;
    if (Game.perfN >= 110) {
      const avg = Game.perfAcc / Game.perfN;
      if (avg > 0.027) {
        Game.degraded = true;
        renderer.setPixelRatio(1);
        sunLight.shadow.mapSize.set(1024, 1024);
        if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
      }
      Game.perfAcc = 0; Game.perfN = 0;
    }
  }
}

/* =====================================================================
   BOOT
   ===================================================================== */
function showError(msg) {
  const el = $("err");
  el.textContent = msg;
  el.style.display = "block";
}

function boot() {
  window.addEventListener("error", e => showError("Error: " + (e.message || "see console")));
  try {
    initRenderer();
  } catch (e) {
    showError("WebGL could not start: " + e.message);
    return;
  }
  Particles.init();
  HUD.init();
  setupInput();
  setupFlow();
  buildGarageCards();
  loadRecords();
  const onResize = () => {
    const w = window.innerWidth, h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener("resize", onResize);
  // iOS Safari fires orientationchange before innerWidth/Height settle and the
  // rotation animation shifts the viewport — re-measure once it lands.
  window.addEventListener("orientationchange", () => setTimeout(onResize, 150));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (Game.state === "play" || Game.state === "countdown") pauseGame(true);
    } else {
      Snd.resume(); // iOS suspends the AudioContext in the background — resume on return
    }
  });
  refreshStartStats();

  // autotest hook for headless verification: ?autotest=1
  const qs = new URLSearchParams(location.search);
  if (qs.has("autotest")) {
    Game.autotest = true;
    setTimeout(() => { $("ghuser").value = "rhozyn"; buildAndPlay("rhozyn").then(() => {
      setTimeout(() => { if (Game.state === "garage") startCountdown(); }, 400);
    }); }, 300);
  }
  window.__GAME = { Game, Car, World, VEHICLES, W };
  window.__GAME.api = { selectVehicle, startCountdown, pauseGame, endRun, buildAndPlay, respawnCarAtTower, resetRunStats, simulate, stepCar };
  requestAnimationFrame(t => { lastT = t / 1000; requestAnimationFrame(frame); });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();