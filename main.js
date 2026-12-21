'use strict';
/*
 * Vault City: an Obsidian vault as a rotating 3D hologram city.
 *
 *  - Every note is a building. Height = how long the note is (or how many links it has);
 *    footprint = how many links it has. Styles vary: towers, setback skyscrapers, round towers
 *    with helipads, spires and small houses with pitched roofs.
 *  - Folders are districts, packed around a central plaza where the Main Note stands as the
 *    tallest tower with a beacon. Big folders split into their subfolders automatically.
 *  - The city grows outward: in each district the oldest notes sit at the centre, new notes at the edge.
 *  - Notes edited lately have warm, lit windows. Brand-new notes have a construction crane.
 *  - Links are roads on the ground, with little cars driving along them.
 *  - Empty lots become parks with trees; streets have curbs, lane dashes and street lamps.
 *
 * Plain CommonJS, no build step. Rendering is a hand-written point splatter into an ImageData
 * buffer plus canvas vector drawing for roads, cars, lights and labels. computeCityLayout,
 * buildCityCloud and CityRenderer don't touch the Obsidian API, so they can be tested in a browser page.
 */
const obsidian = require('obsidian');

const VIEW_TYPE = 'vault-city-view';
const TAU = Math.PI * 2;
const DAY = 864e5;
const EMPTY = new Set();
const DEFAULT_SETTINGS = {
  mainNote: '',
  districts: 'auto',
  heightBy: 'length',
  litDays: 7,
  craneDays: 3,
  roads: 'smart',
  traffic: true,
  trafficRate: 1,
  autoRotate: true,
  rotateSpeed: 1,
  detail: 1,
  brightness: 1,
  glow: 1,
  tint: 'white',
  windowColor: '#ffbe6a',
  labels: 'smart',
  districtLabels: true,
  sky: true,
  background: 'night',
  respectReducedMotion: true,
  excludeFolders: '',
  openInNewTab: false,
  openedOnce: false,
};

/* ------------------------------------------------------------------ helpers */

function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const _colorCtx = (typeof document !== 'undefined') ? document.createElement('canvas').getContext('2d') : null;
function parseColor(color) {
  let r = 255, g = 255, b = 255;
  if (_colorCtx) {
    _colorCtx.fillStyle = '#ffffff';
    _colorCtx.fillStyle = color;
    const s = _colorCtx.fillStyle;
    if (s[0] === '#') { r = parseInt(s.slice(1, 3), 16); g = parseInt(s.slice(3, 5), 16); b = parseInt(s.slice(5, 7), 16); }
    else { const m = s.match(/[\d.]+/g); if (m) { r = +m[0]; g = +m[1]; b = +m[2]; } }
  }
  return [r, g, b];
}
function cssVar(name, fallback) {
  try { const v = getComputedStyle(document.body).getPropertyValue(name).trim(); return v || fallback; } catch (e) { return fallback; }
}
function tintRGB(name) {
  if (name === 'cyan') return [170, 230, 255];
  if (name === 'accent') {
    const [r, g, b] = parseColor(cssVar('--interactive-accent', '#a0a0ff'));
    return [Math.round(lerp(r, 255, 0.35)), Math.round(lerp(g, 255, 0.35)), Math.round(lerp(b, 255, 0.35))];
  }
  return [255, 255, 255];
}
const rgbaStr = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
function ago(ms) {
  const d = Math.floor(ms / DAY);
  if (d <= 0) { const h = Math.floor(ms / 36e5); return h <= 0 ? 'just now' : h + ' hour' + (h === 1 ? '' : 's') + ' ago'; }
  return d + ' day' + (d === 1 ? '' : 's') + ' ago';
}

/* ------------------------------------------------------------------ layout */

const LOT = 72;      // one building lot
const STREET = 34;   // a street after every 2 lots
const AVENUE = 96;   // the gap between districts
const PLAZA = 210;   // half-size of the central plaza

/**
 * Notes -> districts (folders). In "auto" mode a big folder is split into its subfolders,
 * so a vault with everything under "Projects" still gets one district per project.
 * Returns Map(districtKey -> [note ids]); key '' is the vault root ("Downtown").
 */
function assignDistricts(nodes, mainId, mode) {
  const segs = new Map();
  for (const [id, n] of nodes) if (id !== mainId) segs.set(id, !n.folder || n.folder === '/' ? [] : n.folder.split('/'));
  const split = new Set(['']);
  const keyOf = (sg) => { let k = ''; for (const p of sg) { if (!split.has(k)) break; k = k ? k + '/' + p : p; } return k; };
  const group = () => {
    const g = new Map();
    for (const [id, sg] of segs) { const k = keyOf(sg); if (!g.has(k)) g.set(k, []); g.get(k).push(id); }
    return g;
  };
  let g = group();
  if (mode !== 'top') {
    const total = segs.size;
    for (let it = 0; it < 60 && g.size < 14; it++) {
      let best = null;
      for (const [k, ids] of g) {
        if (split.has(k)) continue; // already split: only its own notes are left
        const depth = k ? k.split('/').length : 0;
        if (!ids.some((id) => segs.get(id).length > depth)) continue;
        if (!best || ids.length > best[1].length) best = [k, ids];
      }
      if (!best || best[1].length < Math.max(4, total * 0.2)) break;
      split.add(best[0]);
      g = group();
    }
  }
  return g;
}
const lotOffset = (i) => i * LOT + Math.floor(i / 2) * STREET + LOT / 2;
const gridSpan = (k) => k * LOT + (Math.ceil(k / 2) - 1) * STREET;

/** Packs rectangles around a core rectangle, each as near the centre as it fits, keeping `gap` between them. */
function packRects(sizes, gap, core) {
  const placed = [core], out = [];
  const free = (r) => placed.every((p) => r.x1 + gap - 1 <= p.x0 || p.x1 + gap - 1 <= r.x0 || r.z1 + gap - 1 <= p.z0 || p.z1 + gap - 1 <= r.z0);
  for (const { W, D } of sizes) {
    let best = null, bs = Infinity;
    for (const p of placed) {
      const cands = [];
      for (const z0 of [p.z0, p.z1 - D, Math.round((p.z0 + p.z1 - D) / 2)]) cands.push([p.x1 + gap, z0], [p.x0 - gap - W, z0]);
      for (const x0 of [p.x0, p.x1 - W, Math.round((p.x0 + p.x1 - W) / 2)]) cands.push([x0, p.z1 + gap], [x0, p.z0 - gap - D]);
      for (const [x0, z0] of cands) {
        const r = { x0, z0, x1: x0 + W, z1: z0 + D };
        const sc = Math.max(-r.x0, r.x1, -r.z0, r.z1) + 0.35 * Math.hypot(x0 + W / 2, z0 + D / 2);
        if (sc < bs && free(r)) { bs = sc; best = r; }
      }
    }
    if (!best) { const x0 = Math.max(...placed.map((p) => p.x1)) + gap; best = { x0, z0: 0, x1: x0 + W, z1: D }; }
    placed.push(best);
    out.push(best);
  }
  return out;
}

const STYLES_TALL = [['box', 0.25], ['setback', 0.3], ['cyl', 0.2], ['spire', 0.25]];
const STYLES_MID = [['box', 0.45], ['setback', 0.25], ['cyl', 0.15], ['spire', 0.15]];
function pickStyle(h, r) {
  if (h < 66) return r() < 0.55 ? 'house' : 'box';
  const tbl = h >= 170 ? STYLES_TALL : STYLES_MID;
  let u = r();
  for (const [st, w] of tbl) { if (u < w) return st; u -= w; }
  return 'box';
}

/** The whole city plan: districts, lots, parks and one building per note. */
function computeCityLayout(graph, s) {
  s = s || DEFAULT_SETTINGS;
  const now = graph.now || Date.now();
  const { nodes, adj, mainId } = graph;
  const deg = (id) => (adj.get(id) || EMPTY).size;
  const heightOf = (id) => {
    const n = nodes.get(id);
    if (s.heightBy === 'links') return 20 + 52 * Math.log2(1 + deg(id));
    const words = Math.max(0, (n.size || 0) / 6);
    return 18 + 40 * Math.log2(1 + words / 50);
  };
  const litMs = Math.max(1, s.litDays || 7) * DAY;
  const craneMs = Math.max(0, s.craneDays == null ? 3 : s.craneDays) * DAY;
  const make = (id, x, z, district) => {
    const n = nodes.get(id), r = mulberry(hashStr(id)), dg = deg(id);
    const h = clamp(heightOf(id), 18, 720);
    const age = now - (n.mtime || 0);
    const foot = 30 + Math.min(18, dg * 2.2);
    return {
      id, name: n.name, folder: n.folder, district, x, z, h, deg: dg, size: n.size || 0, mtime: n.mtime, ctime: n.ctime, seed: hashStr(id),
      w: clamp(foot + (r() - 0.5) * 7, 24, 54), d: clamp(foot + (r() - 0.5) * 7, 24, 54),
      style: pickStyle(h, r),
      lit: age >= 0 && age < litMs ? 1 - 0.75 * (age / litMs) : 0,
      crane: craneMs > 0 && now - (n.ctime || 0) < craneMs && now - (n.ctime || 0) >= 0,
      isMain: false,
    };
  };
  const groups = assignDistricts(nodes, mainId, s.districts);
  const list = [...groups].map(([key, ids]) => {
    ids.sort((a, b) => (nodes.get(a).ctime || 0) - (nodes.get(b).ctime || 0) || (a < b ? -1 : 1));
    const cols = Math.max(2, Math.ceil(Math.sqrt(ids.length * 1.15)));
    const rows = Math.max(2, Math.ceil(ids.length / cols));
    return { key, name: key ? key.split('/').pop() : 'Downtown', ids, cols, rows, W: gridSpan(cols), D: gridSpan(rows) };
  });
  list.sort((a, b) => b.ids.length - a.ids.length || (a.key < b.key ? -1 : 1));
  const rects = packRects(list, AVENUE, { x0: -PLAZA, z0: -PLAZA, x1: PLAZA, z1: PLAZA });
  const buildings = [], districts = [];
  let radius = PLAZA * 1.42, maxH = 0;
  list.forEach((dl, di) => {
    const R = rects[di];
    const cx = (R.x0 + R.x1) / 2, cz = (R.z0 + R.z1) / 2;
    const lots = [];
    for (let r = 0; r < dl.rows; r++) for (let c = 0; c < dl.cols; c++) lots.push({ x: R.x0 + lotOffset(c), z: R.z0 + lotOffset(r), c, r });
    // oldest notes at the centre of the district, the newest at its edge
    lots.sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz) || Math.atan2(a.z - cz, a.x - cx) - Math.atan2(b.z - cz, b.x - cx));
    const D = { key: dl.key, name: dl.name, x0: R.x0, z0: R.z0, x1: R.x1, z1: R.z1, cols: dl.cols, rows: dl.rows, count: dl.ids.length, parks: [] };
    lots.forEach((lot, i) => {
      if (i < dl.ids.length) { const b = make(dl.ids[i], lot.x, lot.z, di); buildings.push(b); maxH = Math.max(maxH, b.h); }
      else D.parks.push(lot);
    });
    districts.push(D);
    for (const [x, z] of [[R.x0, R.z0], [R.x1, R.z0], [R.x0, R.z1], [R.x1, R.z1]]) radius = Math.max(radius, Math.hypot(x, z));
  });
  if (mainId && nodes.has(mainId)) {
    const m = make(mainId, 0, 0, -1);
    Object.assign(m, { isMain: true, w: 92, d: 92, h: Math.max(330, maxH * 1.45 + 80), style: 'main', lit: 1, crane: false });
    buildings.unshift(m);
    maxH = m.h;
  }
  return { buildings, districts, radius, maxH, mainId: mainId && nodes.has(mainId) ? mainId : null, now };
}

/** Convex hull of 2D points (monotone chain), counter-clockwise. */
function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/* ------------------------------------------------------------------ point cloud */

/**
 * Every building, street, park and star as points. Each point has a brightness, a layer
 * (0 = white hologram, 1 = warm window light) and the index of its building (-1 = ground and sky),
 * so buildings can rise out of the ground on their own.
 */
function buildCityCloud(L, s) {
  s = s || DEFAULT_SETTINGS;
  // big vaults get fewer points per building, so the city stays fast and doesn't burn out to white
  const Dt = clamp(s.detail || 1, 0.3, 2.5) * clamp(Math.sqrt(350 / Math.max(1, L.buildings.length)), 0.55, 1);
  const rnd = mulberry(1234567);
  let cap = 1 << 17, n = 0;
  let pos = new Float32Array(cap * 3), br = new Float32Array(cap), ly = new Uint8Array(cap), bix = new Int32Array(cap);
  const more = () => {
    cap *= 2;
    const p2 = new Float32Array(cap * 3); p2.set(pos); pos = p2;
    const b2 = new Float32Array(cap); b2.set(br); br = b2;
    const l2 = new Uint8Array(cap); l2.set(ly); ly = l2;
    const i2 = new Int32Array(cap); i2.set(bix); bix = i2;
  };
  let curB = -1, warm = 0;
  const add = (x, y, z, b) => {
    if (n >= cap) more();
    const j = n * 3;
    pos[j] = x; pos[j + 1] = y; pos[j + 2] = z; br[n] = b; ly[n] = warm; bix[n] = curB; n++;
  };
  const line = (x0, y0, z0, x1, y1, z1, step, b) => {
    const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    const k = Math.max(1, Math.round((len * Dt) / step));
    for (let i = 0; i <= k; i++) {
      const t = i / k;
      add(x0 + (x1 - x0) * t + (rnd() - 0.5) * 0.5, y0 + (y1 - y0) * t, z0 + (z1 - z0) * t + (rnd() - 0.5) * 0.5, b);
    }
  };
  const dashed = (x0, z0, x1, z1, on, off, step, b, y) => {
    const len = Math.hypot(x1 - x0, z1 - z0), ux = (x1 - x0) / (len || 1), uz = (z1 - z0) / (len || 1);
    for (let d = 0; d < len; d += on + off) { const e = Math.min(len, d + on); line(x0 + ux * d, y || 0, z0 + uz * d, x0 + ux * e, y || 0, z0 + uz * e, step, b); }
  };
  const ring = (cx, y, cz, r, step, b) => {
    const k = Math.max(10, Math.round((TAU * r * Dt) / step));
    const a0 = rnd() * TAU;
    for (let i = 0; i < k; i++) { const a = a0 + (i / k) * TAU; add(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r, b); }
  };
  const rect = (x0, z0, x1, z1, y, step, b) => {
    line(x0, y, z0, x1, y, z0, step, b); line(x1, y, z0, x1, y, z1, step, b);
    line(x1, y, z1, x0, y, z1, step, b); line(x0, y, z1, x0, y, z0, step, b);
  };
  const sprinkle = (count, fn) => { const k = Math.round(count * Dt); for (let i = 0; i < k; i++) fn(); };

  /* --- building parts --- */
  const FH = 12; // floor height
  const LOBBY = 18; // the taller ground floor of towers
  const facesOf = (x0, x1, z0, z1) => [[x0, z0, x1, z0, 0, -1], [x1, z0, x1, z1, 1, 0], [x1, z1, x0, z1, 0, 1], [x0, z1, x0, z0, -1, 0]];
  let masses = null; // solid shapes of the current building, for the sunset silhouettes
  const windowsBox = (x0, x1, z0, z1, yb, yt, rr, litP, lobby) => {
    const faces = facesOf(x0, x1, z0, z1);
    const skip = Dt < 0.6 ? 2 : 1;
    const y0 = yb - (lobby ? LOBBY + 6 : 8);
    let fl = 0;
    for (let y = y0; y > yt + 5; y -= FH, fl++) {
      if (fl % skip) continue;
      for (const [ax, az, bx, bz, nx, nz] of faces) {
        const len = Math.hypot(bx - ax, bz - az);
        const cols = Math.max(1, Math.floor((len - 6) / 8.5));
        for (let c = 0; c < cols; c++) {
          const t = (c + 0.5) / cols, px = ax + (bx - ax) * t + nx * 0.6, pz = az + (bz - az) * t + nz * 0.6;
          if (rr() < litP) { warm = 1; add(px, y, pz, 0.5 + rr() * 0.35); add(px, y - 3, pz, 0.32); warm = 0; }
          else add(px, y, pz, 0.085);
        }
      }
    }
    // mullions: thin frames between every second window column
    if (Dt >= 0.6) {
      for (const [ax, az, bx, bz, nx, nz] of faces) {
        const len = Math.hypot(bx - ax, bz - az), cols = Math.max(1, Math.floor((len - 6) / 8.5));
        for (let c = 2; c < cols; c += 2) {
          const t = c / cols, px = ax + (bx - ax) * t + nx * 0.4, pz = az + (bz - az) * t + nz * 0.4;
          line(px, y0 + 5, pz, px, yt + 3, pz, 4.5, 0.075);
        }
      }
    }
  };
  const boxShell = (x0, x1, z0, z1, yb, yt, bv) => {
    for (const [x, z] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) line(x, yb, z, x, yt, z, 2.2, bv);
    rect(x0, z0, x1, z1, yt, 2, bv + 0.12);
    rect(x0 - 1.6, z0 - 1.6, x1 + 1.6, z1 + 1.6, yt + 2.5, 2.4, 0.28); // cornice
    rect(x0, z0, x1, z1, yb, 3, 0.28);
    for (let y = yb - FH * 3; y > yt + 6; y -= FH * 3) rect(x0, z0, x1, z1, y, 3.6, 0.13);
    for (const [ax, az, bx, bz] of facesOf(x0, x1, z0, z1)) {
      const len = Math.hypot(bx - ax, bz - az);
      sprinkle(len * (yb - yt) * 0.0016, () => { const t = rnd(); add(ax + (bx - ax) * t, lerp(yb, yt, rnd()), az + (bz - az) * t, 0.05); });
    }
    if (masses) masses.push(['box', x0, x1, z0, z1, yb, yt]);
  };
  /** The ground floor of a tower: a lit glass lobby, a ledge, a door with a canopy on the front face. */
  const lobby = (x0, x1, z0, z1, front) => {
    rect(x0, z0, x1, z1, -LOBBY, 2.2, 0.3);
    rect(x0 - 1, z0 - 1, x1 + 1, z1 + 1, -LOBBY - 1.5, 2.6, 0.18);
    const [ax, az, bx, bz, nx, nz] = facesOf(x0, x1, z0, z1)[front];
    const len = Math.hypot(bx - ax, bz - az), tx = (bx - ax) / len, tz = (bz - az) / len;
    warm = 1;
    sprinkle(len * 0.55, () => { const t = rnd(); add(ax + (bx - ax) * t + nx * 0.5, -2 - rnd() * (LOBBY - 4), az + (bz - az) * t + nz * 0.5, 0.16); });
    const mx = (ax + bx) / 2 + nx * 0.7, mz = (az + bz) / 2 + nz * 0.7;
    for (let y = -1; y > -11; y -= 2) { add(mx + tx * -2, y, mz + tz * -2, 0.5); add(mx + tx * 2, y, mz + tz * 2, 0.5); }
    warm = 0;
    for (const k of [-4.5, 4.5]) line(mx + tx * k, 0, mz + tz * k, mx + tx * k, -12, mz + tz * k, 1.5, 0.45);
    line(mx - tx * 4.5, -12, mz - tz * 4.5, mx + tx * 4.5, -12, mz + tz * 4.5, 1.5, 0.45);
    const c0 = [mx - tx * 10, mz - tz * 10], c1 = [mx + tx * 10, mz + tz * 10]; // canopy
    line(c0[0], -14, c0[1], c1[0], -14, c1[1], 1.5, 0.4);
    line(c0[0] + nx * 8, -14, c0[1] + nz * 8, c1[0] + nx * 8, -14, c1[1] + nz * 8, 1.5, 0.4);
    line(c0[0], -14, c0[1], c0[0] + nx * 8, -14, c0[1] + nz * 8, 1.5, 0.4);
    line(c1[0], -14, c1[1], c1[0] + nx * 8, -14, c1[1] + nz * 8, 1.5, 0.4);
  };
  const tree = (x, z, sc, y0) => {
    y0 = y0 || 0;
    const th = 7 * sc, cr = (6 + rnd() * 3) * sc;
    line(x, y0, z, x, y0 - th, z, 1.6, 0.22);
    sprinkle(22 * sc, () => {
      const u = rnd() * 2 - 1, a = rnd() * TAU, r = Math.sqrt(1 - u * u), q = Math.cbrt(rnd());
      add(x + Math.cos(a) * r * cr * q, y0 - th - cr + u * cr * 0.85 * q, z + Math.sin(a) * r * cr * q, 0.2);
    });
  };
  const roofUnits = (x0, x1, z0, z1, yt, rr) => {
    const k = 1 + Math.floor(rr() * 3);
    for (let i = 0; i < k; i++) {
      const sw = 6 + rr() * 7, sd = 6 + rr() * 7, sh = 4 + rr() * 6;
      const ux = lerp(x0 + 3, x1 - 3 - sw, rr()), uz = lerp(z0 + 3, z1 - 3 - sd, rr());
      for (const [x, z] of [[ux, uz], [ux + sw, uz], [ux + sw, uz + sd], [ux, uz + sd]]) line(x, yt, z, x, yt - sh, z, 2, 0.3);
      rect(ux, uz, ux + sw, uz + sd, yt - sh, 2, 0.34);
      for (let g = 2; g < sw - 1; g += 2.5) line(ux + g, yt - sh, uz + 1, ux + g, yt - sh, uz + sd - 1, 2, 0.12); // vent grille
    }
    if (rr() < 0.35) { // water tank on legs
      const tx = lerp(x0 + 8, x1 - 8, rr()), tz = lerp(z0 + 8, z1 - 8, rr());
      for (const [dx, dz] of [[-4, -4], [4, -4], [4, 4], [-4, 4]]) line(tx + dx, yt, tz + dz, tx + dx * 0.8, yt - 6, tz + dz * 0.8, 2, 0.25);
      for (let y = yt - 6; y >= yt - 15; y -= 3) ring(tx, y, tz, 5.5, 2.2, y === yt - 6 || y <= yt - 14 ? 0.4 : 0.18);
      for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU; line(tx + Math.cos(a) * 5.5, yt - 15, tz + Math.sin(a) * 5.5, tx, yt - 20, tz, 2, 0.3); }
    }
  };
  const roofGarden = (x0, x1, z0, z1, yt, rr) => {
    rect(x0 + 3, z0 + 3, x1 - 3, z1 - 3, yt - 1.5, 2.5, 0.16); // planter edge
    const k = 2 + Math.floor(rr() * 3);
    for (let i = 0; i < k; i++) tree(lerp(x0 + 8, x1 - 8, rr()), lerp(z0 + 8, z1 - 8, rr()), 0.55 + rr() * 0.25, yt);
  };
  const solar = (x0, x1, z0, z1, yt, rr) => {
    const rows = Math.max(2, Math.floor((z1 - z0 - 8) / 7));
    for (let r = 0; r < rows; r++) {
      const z = z0 + 5 + r * 7;
      line(x0 + 5, yt - 1, z, x1 - 5, yt - 4, z + 0.5, 2, 0.26); // tilted panel: high edge
      line(x0 + 5, yt - 0.5, z + 4, x1 - 5, yt - 1, z + 4, 2, 0.18);
      for (let x = x0 + 5; x < x1 - 5; x += 5) line(x, yt - 1, z, x, yt - 0.5, z + 4, 1.5, 0.12);
    }
    if (rr() < 0.5) roofUnits(x0, x1, z0, z1, yt, rr);
  };
  const antenna = (x, yt, z, len) => {
    line(x, yt, z, x, yt - len, z, 1.6, 0.55);
    for (let y = yt - len * 0.3; y > yt - len * 0.85; y -= len * 0.18) line(x - 3, y, z, x + 3, y, z, 1.5, 0.3);
    for (const [dx, dz] of [[-5, 0], [5, 0], [0, -5], [0, 5]]) line(x, yt - len * 0.55, z, x + dx, yt, z + dz, 2.5, 0.14); // guy wires
  };
  const balconies = (x0, x1, z0, z1, yt, face) => {
    const [ax, az, bx, bz, nx, nz] = facesOf(x0, x1, z0, z1)[face];
    for (let y = -LOBBY - 16; y > yt + 14; y -= FH * 2) {
      line(ax + nx * 4, y, az + nz * 4, bx + nx * 4, y, bz + nz * 4, 2, 0.24);       // slab
      line(ax + nx * 4, y - 4, az + nz * 4, bx + nx * 4, y - 4, bz + nz * 4, 2.6, 0.12); // railing
      line(ax, y, az, ax + nx * 4, y, az + nz * 4, 1.5, 0.2);
      line(bx, y, bz, bx + nx * 4, y, bz + nz * 4, 1.5, 0.2);
    }
  };
  const blockTower = (x, z, w, d, yb, yt, rr, litP, bv, front) => {
    const x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2;
    const ground = yb === 0 && yt < -60;
    boxShell(x0, x1, z0, z1, yb, yt, bv);
    windowsBox(x0, x1, z0, z1, yb, yt, rr, litP, ground);
    if (ground) lobby(x0, x1, z0, z1, front);
    return [x0, x1, z0, z1];
  };
  const cylTower = (x, z, r, yb, yt, rr, litP, front) => {
    for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; line(x + Math.cos(a) * r, yb, z + Math.sin(a) * r, x + Math.cos(a) * r, yt, z + Math.sin(a) * r, 2.4, 0.4); }
    ring(x, yt, z, r, 1.6, 0.62); ring(x, yt + 2.5, z, r + 1.6, 2.2, 0.26); ring(x, yb, z, r, 2.6, 0.28);
    for (let y = yb - FH * 3; y > yt + 6; y -= FH * 3) ring(x, y, z, r + 0.8, 3.2, 0.15);
    ring(x, -LOBBY, z, r + 1, 2.4, 0.26);
    warm = 1; sprinkle(TAU * r * 0.5, () => { const a = rnd() * TAU; add(x + Math.cos(a) * (r + 0.4), -2 - rnd() * (LOBBY - 4), z + Math.sin(a) * (r + 0.4), 0.15); }); warm = 0;
    sprinkle(TAU * r * (yb - yt) * 0.0016, () => { const a = rnd() * TAU; add(x + Math.cos(a) * r, lerp(yb, yt, rnd()), z + Math.sin(a) * r, 0.05); });
    const cols = Math.max(6, Math.floor((TAU * r) / 8.5));
    const skip = Dt < 0.6 ? 2 : 1;
    let fl = 0;
    for (let y = yb - LOBBY - 6; y > yt + 5; y -= FH, fl++) {
      if (fl % skip) continue;
      for (let c = 0; c < cols; c++) {
        const a = ((c + 0.5 * (fl % 2)) / cols) * TAU, px = x + Math.cos(a) * (r + 0.6), pz = z + Math.sin(a) * (r + 0.6);
        if (rr() < litP) { warm = 1; add(px, y, pz, 0.5 + rr() * 0.35); add(px, y - 3, pz, 0.32); warm = 0; }
        else add(px, y, pz, 0.085);
      }
    }
    // helipad on the roof, with lights round its edge
    ring(x, yt, z, r * 0.62, 1.8, 0.4);
    const hs = r * 0.28;
    line(x - hs, yt, z - hs, x - hs, yt, z + hs, 1.5, 0.45); line(x + hs, yt, z - hs, x + hs, yt, z + hs, 1.5, 0.45); line(x - hs, yt, z, x + hs, yt, z, 1.5, 0.45);
    warm = 1; for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; add(x + Math.cos(a) * r * 0.75, yt - 0.5, z + Math.sin(a) * r * 0.75, 0.6); } warm = 0;
    // a short canopy over the door
    const [, , , , nx, nz] = facesOf(0, 1, 0, 1)[front];
    const ex = x + nx * r, ez = z + nz * r, tx = -nz, tz = nx;
    line(ex - tx * 8, -14, ez - tz * 8, ex + tx * 8, -14, ez + tz * 8, 1.5, 0.4);
    line(ex - tx * 8 + nx * 7, -14, ez - tz * 8 + nz * 7, ex + tx * 8 + nx * 7, -14, ez + tz * 8 + nz * 7, 1.5, 0.4);
    if (masses) masses.push(['cyl', x, z, r, yb, yt]);
  };
  const house = (B, rr, litP, front) => {
    const { x, z, w, d, h } = B;
    const x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2, eave = -h * 0.62;
    boxShell(x0, x1, z0, z1, 0, eave, 0.42);
    windowsBox(x0, x1, z0, z1, 0, eave, rr, litP, false);
    const alongX = w >= d;
    const r0 = alongX ? [x0 - 2, -h, z] : [x, -h, z0 - 2], r1 = alongX ? [x1 + 2, -h, z] : [x, -h, z1 + 2];
    line(r0[0], r0[1], r0[2], r1[0], r1[1], r1[2], 1.8, 0.6);
    const ends = alongX ? [[x0 - 2, z0 - 2, x0 - 2, z1 + 2, r0], [x1 + 2, z0 - 2, x1 + 2, z1 + 2, r1]] : [[x0 - 2, z0 - 2, x1 + 2, z0 - 2, r0], [x0 - 2, z1 + 2, x1 + 2, z1 + 2, r1]];
    for (const [ax, az, bx, bz, R] of ends) { line(ax, eave, az, R[0], R[1], R[2], 1.8, 0.48); line(bx, eave, bz, R[0], R[1], R[2], 1.8, 0.48); }
    if (alongX) { line(x0 - 2, eave, z0 - 2, x1 + 2, eave, z0 - 2, 2, 0.3); line(x0 - 2, eave, z1 + 2, x1 + 2, eave, z1 + 2, 2, 0.3); }
    else { line(x0 - 2, eave, z0 - 2, x0 - 2, eave, z1 + 2, 2, 0.3); line(x1 + 2, eave, z0 - 2, x1 + 2, eave, z1 + 2, 2, 0.3); }
    const L = alongX ? w : d;
    for (let u = 4; u < L; u += 5) { // roof tiles
      const px = alongX ? x0 + u : x, pz = alongX ? z : z0 + u;
      if (alongX) { line(px, -h, pz, px, eave, z0 - 2, 2.4, 0.13); line(px, -h, pz, px, eave, z1 + 2, 2.4, 0.13); }
      else { line(px, -h, pz, x0 - 2, eave, pz, 2.4, 0.13); line(px, -h, pz, x1 + 2, eave, pz, 2.4, 0.13); }
    }
    if (rr() < 0.7) { // chimney
      const cx = lerp(x0 + 6, x1 - 6, rr()), cz = lerp(z0 + 6, z1 - 6, rr()), ct = -h - 5;
      for (const [dx, dz] of [[-2.5, -2.5], [2.5, -2.5], [2.5, 2.5], [-2.5, 2.5]]) line(cx + dx, eave - (h + eave) * 0.1 - (-h - eave) * 0.5, cz + dz, cx + dx, ct, cz + dz, 1.8, 0.3);
      rect(cx - 2.5, cz - 2.5, cx + 2.5, cz + 2.5, ct, 1.5, 0.35);
    }
    // front door, a porch light, a path to the street and a picket fence round the lot
    const [ax, az, bx, bz, nx, nz] = facesOf(x0, x1, z0, z1)[front];
    const mx = (ax + bx) / 2 + nx * 0.6, mz = (az + bz) / 2 + nz * 0.6, tx = -nz, tz = nx;
    line(mx - tx * 3, 0, mz - tz * 3, mx - tx * 3, -9, mz - tz * 3, 1.5, 0.4); line(mx + tx * 3, 0, mz + tz * 3, mx + tx * 3, -9, mz + tz * 3, 1.5, 0.4);
    line(mx - tx * 3, -9, mz - tz * 3, mx + tx * 3, -9, mz + tz * 3, 1.5, 0.4);
    if (litP > 0.2) { warm = 1; add(mx + tx * 4.5, -10, mz + tz * 4.5, 0.9); add(mx, -4, mz, 0.4); add(mx, -6, mz, 0.4); warm = 0; }
    const f = LOT / 2 - 5, fx0 = x - f, fx1 = x + f, fz0 = z - f, fz1 = z + f;
    const pathEnd = [x + nx * f, z + nz * f];
    for (let t = 2; t < Math.hypot(pathEnd[0] - mx, pathEnd[1] - mz); t += 4) { add(mx + nx * t - tx * 2.5, 0, mz + nz * t - tz * 2.5, 0.15); add(mx + nx * t + tx * 2.5, 0, mz + nz * t + tz * 2.5, 0.15); }
    const fence = (ax2, az2, bx2, bz2) => {
      line(ax2, -3.5, az2, bx2, -3.5, bz2, 2.2, 0.12);
      const len = Math.hypot(bx2 - ax2, bz2 - az2);
      for (let t = 0; t <= len; t += 5 / Dt) { const u = t / (len || 1); line(lerp(ax2, bx2, u), 0, lerp(az2, bz2, u), lerp(ax2, bx2, u), -4.5, lerp(az2, bz2, u), 1.5, 0.1); }
    };
    const sides = [[fx0, fz0, fx1, fz0], [fx1, fz0, fx1, fz1], [fx1, fz1, fx0, fz1], [fx0, fz1, fx0, fz0]];
    sides.forEach((sd, i) => {
      if (i !== front) return fence(...sd);
      const [sx0, sz0, sx1, sz1] = sd, cx = (sx0 + sx1) / 2, cz = (sz0 + sz1) / 2, ux = Math.sign(sx1 - sx0), uz = Math.sign(sz1 - sz0);
      fence(sx0, sz0, cx - ux * 5, cz - uz * 5); fence(cx + ux * 5, cz + uz * 5, sx1, sz1); // a gate gap
    });
    if (rr() < 0.6) tree(lerp(fx0 + 6, fx1 - 6, rr() < 0.5 ? 0.1 : 0.9), lerp(fz0 + 6, fz1 - 6, rr() < 0.5 ? 0.1 : 0.9), 0.8);
    if (masses) masses.push(['box', x0, x1, z0, z1, 0, eave], ['gable', x0 - 2, x1 + 2, z0 - 2, z1 + 2, eave, -h, alongX ? 1 : 0]);
  };
  const crane = (B, rr) => {
    warm = 1;
    const side = rr() < 0.5 ? -1 : 1;
    const mx = B.x + side * (B.w / 2 + 9), mz = B.z + (B.d / 2 + 9) * (rr() < 0.5 ? -1 : 1);
    const H = B.h + 55, s2 = 3.5;
    const cs = [[mx - s2, mz - s2], [mx + s2, mz - s2], [mx + s2, mz + s2], [mx - s2, mz + s2]];
    for (const [x, z] of cs) line(x, 0, z, x, -H, z, 2.2, 0.36);
    for (let y = 0, k = 0; y > -H + 8; y -= 8, k++) { // lattice bracing
      const [a, b] = k % 2 ? [cs[0], cs[1]] : [cs[1], cs[0]];
      line(a[0], y, a[1], b[0], y - 8, b[1], 2, 0.2);
      const [c, e] = k % 2 ? [cs[1], cs[2]] : [cs[2], cs[1]];
      line(c[0], y, c[1], e[0], y - 8, e[1], 2, 0.2);
    }
    const ang = rr() * TAU, ux = Math.cos(ang), uz = Math.sin(ang), jl = 120, cl = 38;
    const top = -H;
    line(mx - ux * cl, top, mz - uz * cl, mx + ux * jl, top, mz + uz * jl, 1.6, 0.48); // jib
    line(mx - ux * cl * 0.9, top + 7, mz - uz * cl * 0.9, mx + ux * jl * 0.95, top + 7, mz + uz * jl * 0.95, 2, 0.3);
    for (let u = -cl * 0.9; u < jl * 0.95; u += 10) line(mx + ux * u, top + 7, mz + uz * u, mx + ux * (u + 5), top, mz + uz * (u + 5), 2, 0.18);
    line(mx, top, mz, mx, top - 22, mz, 1.6, 0.4); // tower peak
    line(mx, top - 22, mz, mx + ux * jl * 0.7, top, mz + uz * jl * 0.7, 2.2, 0.22); // tie bars
    line(mx, top - 22, mz, mx - ux * cl, top, mz - uz * cl, 2.2, 0.22);
    for (let i = 0; i < 4; i++) { const ex = mx - ux * (cl - 4 - i * 3), ez = mz - uz * (cl - 4 - i * 3); line(ex, top + 2, ez, ex, top + 12, ez, 1.8, 0.35); } // counterweight
    rect(mx - 4, mz - 4, mx + 4, mz + 4, top + 12, 1.5, 0.35); // cab
    const hx = mx + ux * jl * 0.62, hz = mz + uz * jl * 0.62, hy = -B.h * 0.45;
    line(hx, top + 1, hz, hx, hy, hz, 2.4, 0.22); // hook cable
    rect(hx - 3, hz - 3, hx + 3, hz + 3, hy, 1.5, 0.5);
    // the unfinished top floors: bare floor slabs and columns above the roof
    for (let y = -B.h; y > -B.h - 24; y -= FH) rect(B.x - B.w / 2, B.z - B.d / 2, B.x + B.w / 2, B.z + B.d / 2, y, 2.6, 0.2);
    for (const [x, z] of [[B.x - B.w / 2, B.z - B.d / 2], [B.x + B.w / 2, B.z - B.d / 2], [B.x + B.w / 2, B.z + B.d / 2], [B.x - B.w / 2, B.z + B.d / 2], [B.x, B.z - B.d / 2], [B.x, B.z + B.d / 2]]) line(x, -B.h, z, x, -B.h - 24, z, 2.2, 0.22);
    warm = 0;
  };
  const building = (B, i) => {
    curB = i;
    masses = B.masses = [];
    const rr = mulberry(B.seed);
    const litP = B.isMain ? 0.82 : B.lit > 0 ? 0.22 + 0.66 * B.lit : 0.035;
    const front = B.isMain ? 2 : B.seed % 4;
    const { x, z, w, d, h } = B;
    if (B.style === 'house') house(B, rr, litP, front);
    else if (B.style === 'box') {
      const [x0, x1, z0, z1] = blockTower(x, z, w, d, 0, -h, rr, litP, 0.5, front);
      if (h > 90 && rr() < 0.35) balconies(x0, x1, z0, z1, -h, (front + 2) % 4);
      const roof = rr();
      if (h < 170 && roof < 0.3) roofGarden(x0, x1, z0, z1, -h, rr);
      else if (h < 170 && roof < 0.55) solar(x0, x1, z0, z1, -h, rr);
      else roofUnits(x0, x1, z0, z1, -h, rr);
      if (h > 150 && rr() < 0.5) antenna(lerp(x0 + 6, x1 - 6, rr()), -h, lerp(z0 + 6, z1 - 6, rr()), 25 + h * 0.08);
      if (h > 220 && rr() < 0.55) { warm = 1; rect(x0, z0, x1, z1, -h + 1.5, 1.6, 0.42); warm = 0; } // LED crown
    } else if (B.style === 'setback') {
      const tiers = h > 300 ? 3 : 2, fr = tiers === 3 ? [0.55, 0.28, 0.17] : [0.66, 0.34];
      let yb = 0, k = 1, last;
      for (let t = 0; t < tiers; t++) {
        const yt = yb - h * fr[t];
        const prev = last;
        last = blockTower(x, z, w * k, d * k, yb, yt, rr, litP, 0.5, front);
        if (prev) { // a terrace with a railing on each setback
          rect(prev[0] + 1.5, prev[2] + 1.5, prev[1] - 1.5, prev[3] - 1.5, yb - 4, 2.4, 0.14);
          if (rr() < 0.5) tree(lerp(prev[0] + 3, last[0] - 1, 0.5), lerp(prev[2], prev[3], rr()), 0.5, yb);
        }
        yb = yt; k *= 0.74;
      }
      roofUnits(last[0], last[1], last[2], last[3], -h, rr);
      if (h > 260) antenna(x, -h, z, 30 + h * 0.1);
      if (rr() < 0.5) { warm = 1; rect(last[0], last[2], last[1], last[3], -h + 1.5, 1.6, 0.42); warm = 0; }
    } else if (B.style === 'cyl') {
      cylTower(x, z, Math.min(w, d) / 2, 0, -h, rr, litP, front);
    } else if (B.style === 'spire') {
      const body = h * 0.8;
      const [x0, x1, z0, z1] = blockTower(x, z, w, d, 0, -body, rr, litP, 0.5, front);
      const ap = [x, -h, z];
      for (const [cx, cz] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) line(cx, -body, cz, ap[0], ap[1], ap[2], 1.8, 0.5);
      for (const [cx, cz] of [[x, z0], [x1, z], [x, z1], [x0, z]]) line(cx, -body, cz, ap[0], ap[1], ap[2], 2.4, 0.22); // ribs
      for (let f = 0.2; f < 1; f += 0.2) { const k = 1 - f; rect(x - (w / 2) * k, z - (d / 2) * k, x + (w / 2) * k, z + (d / 2) * k, lerp(-body, -h, f), 2.4, 0.2); }
      line(x, -h, z, x, -h - h * 0.14, z, 1.5, 0.6);
      if (masses) masses.push(['pyr', x0, x1, z0, z1, -body, -h]);
    } else if (B.style === 'main') {
      const fr = [0.38, 0.26, 0.18, 0.18], wk = [1, 0.8, 0.62, 0.46];
      let yb = 0, last;
      for (let t = 0; t < 4; t++) {
        const yt = yb - h * fr[t];
        last = blockTower(x, z, w * wk[t], d * wk[t], yb, yt, rr, litP, 0.62, front);
        warm = 1; rect(last[0] - 1, last[2] - 1, last[1] + 1, last[3] + 1, yt + 2, 1.6, 0.55); warm = 0; // lit crown at every setback
        for (const [cx, cz] of [[last[0], last[2]], [last[1], last[2]], [last[1], last[3]], [last[0], last[3]]]) line(cx, yb, cz, cx, yt, cz, 1.4, 0.3); // brighter corners
        yb = yt;
      }
      const sp = h * 0.2;
      for (const [cx, cz] of [[last[0], last[2]], [last[1], last[2]], [last[1], last[3]], [last[0], last[3]]]) line(cx, -h, cz, x, -h - sp * 0.45, z, 1.6, 0.5);
      line(x, -h - sp * 0.45, z, x, -h - sp, z, 1.2, 0.7);
      for (let y = -h - 4; y > -h - sp * 0.4; y -= 9) ring(x, y, z, 4, 1.5, 0.35);
      if (masses) masses.push(['pyr', last[0], last[1], last[2], last[3], -h, -h - sp * 0.45]);
      // flagpoles by the entrance
      for (const k of [-36, 36]) { line(x + k, 0, z + d / 2 + 22, x + k, -40, z + d / 2 + 22, 1.6, 0.35); line(x + k, -40, z + d / 2 + 22, x + k + 10, -36, z + d / 2 + 22, 1.5, 0.3); }
    }
    if (B.crane) crane(B, rr);
    masses = null;
    curB = -1;
  };

  /* --- ground --- */
  const lamp = (x, z) => { line(x, 0, z, x, -13, z, 2.5, 0.16); line(x, -13, z, x + 2.5, -14, z, 1.5, 0.16); warm = 1; add(x + 2.5, -14, z, 0.7); add(x + 2.5, -14.5, z, 0.5); warm = 0; };
  /** Zebra crossing from A to B: short bars across the walking line. */
  const zebra = (ax, az, bx, bz, w) => {
    const len = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / len, uz = (bz - az) / len;
    for (let t = 2; t < len - 1; t += 4) { const px = ax + ux * t, pz = az + uz * t; line(px + uz * w / 2, 0, pz - ux * w / 2, px - uz * w / 2, 0, pz + ux * w / 2, 1.6, 0.2); }
  };
  const bench = (x, z, a) => {
    const c = Math.cos(a), s2 = Math.sin(a);
    line(x - c * 5, -2.5, z - s2 * 5, x + c * 5, -2.5, z + s2 * 5, 1.5, 0.22);
    line(x - c * 5 - s2 * 1.5, -5, z - s2 * 5 + c * 1.5, x + c * 5 - s2 * 1.5, -5, z + s2 * 5 + c * 1.5, 1.5, 0.16);
  };
  const fountain = (x, z, r) => {
    ring(x, 0, z, r, 2, 0.3); ring(x, -3, z, r, 2, 0.3); ring(x, -3, z, r * 0.45, 1.8, 0.25);
    line(x, 0, z, x, -9, z, 1.5, 0.3);
    sprinkle(60 * r / 12, () => { // water arcs falling into the basin
      const a = rnd() * TAU, t = rnd(), rr2 = r * 0.85 * t;
      add(x + Math.cos(a) * rr2, -9 - 10 * t * (1 - t) * 2.2 + 9 * t, z + Math.sin(a) * rr2, 0.22);
    });
  };
  const parkedCar = (x, z, alongX) => {
    const hl = 5, hw = 2.6, ax = alongX ? hl : hw, az = alongX ? hw : hl;
    rect(x - ax, z - az, x + ax, z + az, -3, 1.4, 0.2);
    rect(x - ax * 0.55, z - az * 0.7, x + ax * 0.55, z + az * 0.7, -5.5, 1.4, 0.18);
  };
  const lotKind = (p) => Math.abs(Math.round(p.x * 7 + p.z * 13)) % 5; // stable mix of park, parking and squares
  for (const D of L.districts) {
    const { x0, z0, x1, z1 } = D;
    rect(x0 - 6, z0 - 6, x1 + 6, z1 + 6, 0, 3, 0.2);      // sidewalk edge
    rect(x0 - 14, z0 - 14, x1 + 14, z1 + 14, 0, 3.4, 0.24); // curb
    // paving joints across the sidewalk
    for (let x = x0; x <= x1; x += 12) { line(x, 0, z0 - 6, x, 0, z0 - 13, 2.5, 0.07); line(x, 0, z1 + 6, x, 0, z1 + 13, 2.5, 0.07); }
    for (let z = z0; z <= z1; z += 12) { line(x0 - 6, 0, z, x0 - 13, 0, z, 2.5, 0.07); line(x1 + 6, 0, z, x1 + 13, 0, z, 2.5, 0.07); }
    // avenue: a double centre line (warm, like yellow paint) and dashed lane lines
    const A = AVENUE / 2, la = 14 + (A - 14) / 2;
    warm = 1;
    for (const o of [-1.6, 1.6]) {
      line(x0 - A, 0, z0 - A + o, x1 + A, 0, z0 - A + o, 3, 0.07); line(x0 - A, 0, z1 + A + o, x1 + A, 0, z1 + A + o, 3, 0.07);
      line(x0 - A + o, 0, z0 - A, x0 - A + o, 0, z1 + A, 3, 0.07); line(x1 + A + o, 0, z0 - A, x1 + A + o, 0, z1 + A, 3, 0.07);
    }
    warm = 0;
    dashed(x0 - A, z0 - la, x1 + A, z0 - la, 10, 14, 3, 0.12); dashed(x0 - A, z1 + la, x1 + A, z1 + la, 10, 14, 3, 0.12);
    dashed(x0 - la, z0 - A, x0 - la, z1 + A, 10, 14, 3, 0.12); dashed(x1 + la, z0 - A, x1 + la, z1 + A, 10, 14, 3, 0.12);
    // crossings over the avenue at every district corner
    for (const [cx, cz, sx2, sz2] of [[x0, z0, -1, -1], [x1, z0, 1, -1], [x1, z1, 1, 1], [x0, z1, -1, 1]]) {
      zebra(cx - sx2 * 4, cz + sz2 * 14, cx - sx2 * 4, cz + sz2 * A, 7);
      zebra(cx + sx2 * 14, cz - sz2 * 4, cx + sx2 * A, cz - sz2 * 4, 7);
    }
    // streets inside the district, after every second lot, with crossings at both ends and at junctions
    const vs = [], hs = [];
    for (let c = 1; c < D.cols - 1; c += 2) vs.push(x0 + (c + 1) * LOT + Math.floor(c / 2) * STREET);
    for (let r = 1; r < D.rows - 1; r += 2) hs.push(z0 + (r + 1) * LOT + Math.floor(r / 2) * STREET);
    for (const sx of vs) {
      line(sx + 4, 0, z0, sx + 4, 0, z1, 3.2, 0.16); line(sx + STREET - 4, 0, z0, sx + STREET - 4, 0, z1, 3.2, 0.16);
      dashed(sx + STREET / 2, z0, sx + STREET / 2, z1, 8, 8, 3, 0.2);
      zebra(sx + 4, z0 + 5, sx + STREET - 4, z0 + 5, 6); zebra(sx + 4, z1 - 5, sx + STREET - 4, z1 - 5, 6);
      for (const sz of hs) { zebra(sx + 4, sz - 6, sx + STREET - 4, sz - 6, 6); zebra(sx + 4, sz + STREET + 6, sx + STREET - 4, sz + STREET + 6, 6); }
    }
    for (const sz of hs) {
      line(x0, 0, sz + 4, x1, 0, sz + 4, 3.2, 0.16); line(x0, 0, sz + STREET - 4, x1, 0, sz + STREET - 4, 3.2, 0.16);
      dashed(x0, sz + STREET / 2, x1, sz + STREET / 2, 8, 8, 3, 0.2);
      zebra(x0 + 5, sz + 4, x0 + 5, sz + STREET - 4, 6); zebra(x1 - 5, sz + 4, x1 - 5, sz + STREET - 4, 6);
      for (const sx of vs) { zebra(sx - 6, sz + 4, sx - 6, sz + STREET - 4, 6); zebra(sx + STREET + 6, sz + 4, sx + STREET + 6, sz + STREET - 4, 6); }
    }
    // street lamps, with a small street tree between each pair
    for (let x = x0; x <= x1; x += 64) { lamp(x, z0 - 10); lamp(x, z1 + 10); if (x + 32 < x1) { tree(x + 32, z0 - 10, 0.55); tree(x + 32, z1 + 10, 0.55); } }
    for (let z = z0 + 64; z < z1; z += 64) { lamp(x0 - 10, z); lamp(x1 + 10, z); tree(x0 - 10, z - 32, 0.55); tree(x1 + 10, z - 32, 0.55); }
    for (const p of D.parks) { // empty lots: parks, parking lots or small squares
      const h2 = LOT / 2 - 5, kind = lotKind(p);
      rect(p.x - h2, p.z - h2, p.x + h2, p.z + h2, 0, 3, 0.14);
      if (kind === 3) { // parking lot
        for (const side of [-1, 1]) for (let i = 0; i < 6; i++) {
          const sx = p.x - h2 + 4 + i * 10.5, sz = p.z + side * h2;
          line(sx, 0, sz, sx, 0, sz - side * 18, 2.5, 0.16);
          if (rnd() < 0.6 && i < 5) parkedCar(sx + 5.2, sz - side * 9, false);
        }
        dashed(p.x - h2 + 4, p.z, p.x + h2 - 4, p.z, 6, 6, 2.5, 0.12);
      } else if (kind === 4) { // a square with a fountain and benches
        fountain(p.x, p.z, 11);
        for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU + 0.4; bench(p.x + Math.cos(a) * 22, p.z + Math.sin(a) * 22, a + Math.PI / 2); }
        for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) tree(p.x + dx * (h2 - 6), p.z + dz * (h2 - 6), 0.8);
      } else { // park
        const k = 4 + Math.floor(rnd() * 4);
        for (let i = 0; i < k; i++) tree(p.x + (rnd() - 0.5) * (LOT - 22), p.z + (rnd() - 0.5) * (LOT - 22), 0.85 + rnd() * 0.5);
        const zz = p.z + (rnd() - 0.5) * 20;
        line(p.x - h2 + 3, 0, p.z, p.x + h2 - 3, 0, zz, 3, 0.12); // footpath
        bench(p.x, (p.z + zz) / 2 + 5, 0);
        if (kind === 2) { ring(p.x + 10, 0, p.z - 14, 7, 2, 0.14); sprinkle(16, () => { const a = rnd() * TAU; add(p.x + 10 + Math.cos(a) * 6 * rnd(), 0, p.z - 14 + Math.sin(a) * 6 * rnd(), 0.08); }); } // a pond
      }
    }
  }
  // property lines round every building lot
  for (const B of L.buildings) if (!B.isMain && B.style !== 'house') rect(B.x - LOT / 2 + 4, B.z - LOT / 2 + 4, B.x + LOT / 2 - 4, B.z + LOT / 2 - 4, 0, 4, 0.06);
  // the central plaza around the Main Note: rings, paths, trees, fountains and benches
  rect(-PLAZA, -PLAZA, PLAZA, PLAZA, 0, 3, 0.24);
  ring(0, 0, 0, PLAZA * 0.92, 2.6, 0.26);
  ring(0, 0, 0, PLAZA * 0.7, 3, 0.18);
  ring(0, 0, 0, 82, 2.2, 0.3);
  for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU + 0.13; line(Math.cos(a) * 86, 0, Math.sin(a) * 86, Math.cos(a) * PLAZA * 0.92, 0, Math.sin(a) * PLAZA * 0.92, 3, 0.13); }
  for (let i = 0; i < 20; i++) { const a = (i / 20) * TAU; tree(Math.cos(a) * PLAZA * 0.81, Math.sin(a) * PLAZA * 0.81, 1.15); }
  for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU + Math.PI / 4; fountain(Math.cos(a) * 128, Math.sin(a) * 128, 15); }
  for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU + 0.13 + Math.PI / 12; bench(Math.cos(a) * 100, Math.sin(a) * 100, a + Math.PI / 2); }
  for (const [x, z] of [[-PLAZA, -PLAZA], [PLAZA, -PLAZA], [PLAZA, PLAZA], [-PLAZA, PLAZA]]) lamp(x * 0.97, z * 0.97);
  for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU + 0.13 + Math.PI / 12; lamp(Math.cos(a) * PLAZA * 0.6, Math.sin(a) * PLAZA * 0.6); }
  // ground grid fading into the distance
  const G = L.radius + 1600, gs = 160;
  for (let k = -G; k <= G; k += gs) {
    for (let t = -G; t <= G; t += 7 / Dt) {
      const f1 = 1 - Math.hypot(k, t) / G, f2 = f1;
      if (f1 > 0) { add(k, 0, t + (rnd() - 0.5) * 2, 0.09 * f1); add(t + (rnd() - 0.5) * 2, 0, k, 0.09 * f2); }
    }
  }
  // stars
  if (s.sky !== false) {
    const sunset = s.background === 'sunset';
    const SR = Math.max(9000, L.radius * 3);
    sprinkle(sunset ? 900 : 2600, () => {
      const a = rnd() * TAU, el = (sunset ? 0.55 : 0.06) + Math.pow(rnd(), 0.8) * (sunset ? 0.96 : 1.45), c = Math.cos(el);
      const bb = rnd() < 0.06 ? 1.4 : 0.25 + rnd() * 0.5;
      add(Math.cos(a) * c * SR, -Math.sin(el) * SR, Math.sin(a) * c * SR, bb);
    });
  }
  // buildings last, so their index is the building index
  L.buildings.forEach((B, i) => building(B, i));
  return { n, pos: pos.subarray(0, n * 3), b: br.subarray(0, n), layer: ly.subarray(0, n), bi: bix.subarray(0, n) };
}

/* ------------------------------------------------------------------ renderer */

class CityRenderer {
  constructor(host, opts) {
    this.host = host;
    this.opts = opts;
    this.nodes = new Map();
    this.list = [];
    this.edges = [];
    this.adj = new Map();
    this.mainId = null;
    this.activeId = null;
    this.hover = null;
    this.searchHits = new Set();
    this.cam = { yaw: -0.75, pitch: 0.5, dist: 3000, tx: 0, ty: -60, tz: 0 };
    this.camTarget = null;
    this.cars = [];
    this.time = 0;
    this.last = 0;
    this.intro = 0;
    this.lastInteract = -10;
    this.hasData = false;
    this.dirty = true;
    this.pointers = new Map();
    this.sprites = new Map();
    this.growArr = new Float32Array(0);
    this.focusArr = new Uint8Array(0);
    this.cloud = null;
    this.systemReduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.buildDom();
    this.applySettings();
    this.resize();
    this.start();
  }
  get s() { return this.opts.getSettings(); }
  get reduceMotion() { return this.systemReduceMotion && this.s.respectReducedMotion !== false; }

  /* ---------- DOM ---------- */
  el(tag, cls, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }
  buildDom() {
    const h = this.host;
    h.classList.add('vault-city-host');
    this.canvas = this.el('canvas', 'vault-city-canvas', h);
    this.ctx = this.canvas.getContext('2d');
    this.pcan = document.createElement('canvas');
    this.pctx = this.pcan.getContext('2d');
    const bar = this.el('div', 'vault-city-toolbar', h);
    const btn = (icon, title, fn) => {
      const b = this.el('button', 'vault-city-btn clickable-icon', bar);
      b.setAttribute('aria-label', title);
      b.title = title;
      this.opts.setIcon(b, icon);
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
      return b;
    };
    btn('maximize', 'Fit the whole city', () => this.fit());
    btn('crosshair', 'Fly to the Main Note', () => this.flyTo(this.mainId));
    btn('map', 'Map view (from above)', () => this.mapView());
    btn('footprints', 'Street view', () => this.streetView());
    this.rotBtn = btn('rotate-3d', 'Toggle auto-rotate', () => {
      this.rotateOff = !this.rotateOff;
      this.rotBtn.classList.toggle('is-off', this.rotateOff);
      this.flash(this.rotateOff ? 'Auto-rotate off' : 'Auto-rotate on');
    });
    this.carBtn = btn('car', 'Toggle traffic', () => {
      this.trafficOff = !this.trafficOff;
      this.carBtn.classList.toggle('is-off', this.trafficOff);
      this.flash(this.trafficOff ? 'Traffic off' : 'Traffic on');
    });
    btn('type', 'Cycle labels: smart / always / hover only', () => {
      const order = ['smart', 'always', 'hover'];
      const cur = this.labelsOverride || this.s.labels;
      this.labelsOverride = order[(order.indexOf(cur) + 1) % order.length];
      this.flash('Labels: ' + this.labelsOverride);
      this.dirty = true;
    });
    btn('star', 'Make the active note the Main Note', () => this.opts.onAction && this.opts.onAction('set-main'));
    btn('settings', 'Vault City settings', () => this.opts.onAction && this.opts.onAction('settings'));
    this.search = this.el('input', 'vault-city-search', bar);
    this.search.type = 'search';
    this.search.placeholder = 'Find a building…';
    this.search.addEventListener('input', () => this.runSearch(false));
    this.search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { this.runSearch(true); e.preventDefault(); }
      if (e.key === 'Escape') { this.search.value = ''; this.runSearch(false); }
    });
    this.legend = this.el('div', 'vault-city-legend', h);
    this.tooltip = this.el('div', 'vault-city-tooltip', h);
    this.toast = this.el('div', 'vault-city-toast', h);
    this.empty = this.el('div', 'vault-city-empty', h);
    this.empty.textContent = 'No notes yet. Create a note and the first building goes up.';
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    c.addEventListener('pointermove', (e) => this.onPointerMove(e));
    c.addEventListener('pointerup', (e) => this.onPointerUp(e));
    c.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    c.addEventListener('pointerleave', () => { if (!this.pointers.size) this.setHover(null); });
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    c.addEventListener('dblclick', (e) => { const n = this.pick(e); if (n) this.flyTo(n.id); else this.fit(); });
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.dragMoved) return;
      const n = this.pick(e);
      if (n && this.opts.onContext) this.opts.onContext(n.id, e);
    });
    if (typeof ResizeObserver !== 'undefined') { this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(h); }
  }
  flash(msg) {
    this.toast.textContent = msg;
    this.toast.classList.add('is-shown');
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => this.toast.classList.remove('is-shown'), 1400);
  }
  destroy() {
    this.stop();
    if (this.ro) this.ro.disconnect();
    clearTimeout(this.toastT);
    this.host.textContent = '';
    this.host.classList.remove('vault-city-host');
  }

  /* ---------- settings and data ---------- */
  applySettings() {
    const s = this.s;
    this.tint = tintRGB(s.tint);
    this.warmRGB = parseColor(s.windowColor || DEFAULT_SETTINGS.windowColor);
    this.lut = this.makeLut(this.tint, 1);
    this.lutW = this.makeLut(this.warmRGB, 0.5);
    this.sprites.clear();
    if (this.layout) this.rebuildCloud();
    if (this.bgShown !== undefined && this.bgShown !== s.background) this.fit();
    this.bgShown = s.background;
    this.updateLegend();
    this.dirty = true;
  }
  makeLut(rgb, whiten) {
    const lut = new Uint32Array(1024);
    const [r, g, b] = rgb;
    for (let i = 0; i < 1024; i++) {
      const L = (i / 1023) * 6;
      const t = 1 - Math.exp(-L * 1.1);
      const hot = Math.max(0, t - 0.8) * 2.5 * whiten;
      const R = Math.round(clamp(lerp(r, 255, hot) * t, 0, 255));
      const G = Math.round(clamp(lerp(g, 255, hot) * t, 0, 255));
      const B = Math.round(clamp(lerp(b, 255, hot) * t, 0, 255));
      lut[i] = ((255 << 24) | (B << 16) | (G << 8) | R) >>> 0;
    }
    return lut;
  }
  sprite(rgb) {
    const key = rgb.join(',');
    let c = this.sprites.get(key);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, rgbaStr(rgb, 1));
    gr.addColorStop(0.18, rgbaStr(rgb, 0.65));
    gr.addColorStop(0.45, rgbaStr(rgb, 0.15));
    gr.addColorStop(1, rgbaStr(rgb, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    this.sprites.set(key, c);
    return c;
  }
  rebuildCloud() {
    this.cloud = buildCityCloud(this.layout, this.s);
    this.dirty = true;
  }
  setData(graph) {
    const s = this.s;
    const L = computeCityLayout(graph, s);
    const first = !this.hasData;
    const prev = this.nodes;
    this.layout = L;
    this.mainId = L.mainId;
    this.adj = graph.adj;
    this.nodes = new Map();
    this.list = L.buildings.map((B, i) => {
      const old = prev.get(B.id);
      const n = Object.assign({}, B, { idx: i, gt: old ? old.gt : 0, start: 0 });
      if (first) n.start = B.isMain ? 0.15 : 0.35 + (Math.hypot(B.x, B.z) / (L.radius || 1)) * 1.4 + (B.seed % 100) / 400;
      else if (!old) n.start = this.time + 0.1;
      if (this.reduceMotion) n.gt = 1;
      this.nodes.set(B.id, n);
      return n;
    });
    this.growArr = new Float32Array(this.list.length);
    this.focusArr = new Uint8Array(this.list.length);
    this.edges = [];
    for (const [a, set] of graph.adj) {
      const A = this.nodes.get(a);
      if (!A) continue;
      for (const b of set) {
        if (a >= b) continue;
        const B = this.nodes.get(b);
        if (!B) continue;
        const route = [[A.x, A.z], [B.x, A.z], [B.x, B.z]]; // roads follow the street grid: across, then along
        const len = Math.abs(B.x - A.x) + Math.abs(B.z - A.z);
        this.edges.push({ a: A, b: B, route, len });
      }
    }
    this.cars = this.cars.filter((c) => this.edges.includes(c.e));
    this.stats = {
      lit: this.list.filter((n) => n.lit > 0 && !n.isMain).length,
      cranes: this.list.filter((n) => n.crane).length,
    };
    const hs = this.list.filter((n) => !n.isMain).map((n) => n.h).sort((a, b) => b - a);
    this.lightH = hs.length ? Math.max(150, hs[Math.floor(hs.length * 0.15)]) : Infinity;
    this.rebuildCloud();
    this.hasData = true;
    this.empty.classList.toggle('is-hidden', this.list.length > 0);
    if (this.hover && !this.nodes.has(this.hover.id)) this.setHover(null);
    if (first) this.fit(true);
    this.runSearch(false);
    this.updateLegend();
    this.dirty = true;
  }
  updateLegend() {
    const lg = this.legend;
    if (!lg) return;
    lg.textContent = '';
    const s = this.s;
    const main = this.mainId && this.nodes.get(this.mainId);
    this.el('div', 'vault-city-legend-title', lg).textContent = main ? 'Main Note: ' + main.name : 'Vault City';
    const n = this.list.filter((x) => !x.isMain).length + (main ? 1 : 0);
    const d = this.layout ? this.layout.districts.length : 0;
    const row = (txt, color) => {
      const r = this.el('div', 'vault-city-legend-row', lg);
      if (color) { const sw = this.el('span', 'vault-city-swatch', r); sw.style.background = color; }
      this.el('span', '', r).textContent = txt;
    };
    row(`${n} building${n === 1 ? '' : 's'} in ${d} district${d === 1 ? '' : 's'} · ${this.edges.length} road${this.edges.length === 1 ? '' : 's'}`);
    if (this.stats) {
      row(`${this.stats.lit} with lights on (edited in the last ${s.litDays} day${s.litDays === 1 ? '' : 's'})`, rgbaStr(this.warmRGB || [255, 190, 106], 1));
      if (s.craneDays > 0) row(`${this.stats.cranes} under construction (new in the last ${s.craneDays} day${s.craneDays === 1 ? '' : 's'})`, rgbaStr(this.warmRGB || [255, 190, 106], 0.55));
    }
    this.el('div', 'vault-city-legend-stats', lg).textContent = 'Height: ' + (s.heightBy === 'links' ? 'links' : 'note length') + ' · Drag to rotate · Right-drag to pan · Scroll to zoom';
  }

  /* ---------- view ---------- */
  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    const firstSize = !this.w || this.w <= 1;
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    const ps = Math.min(dpr, 1.5);
    this.ps = ps;
    this.pw = Math.max(1, Math.round(w * ps));
    this.ph = Math.max(1, Math.round(h * ps));
    this.pcan.width = this.pw; this.pcan.height = this.ph;
    this.img = this.pctx.createImageData(this.pw, this.ph);
    this.u32 = new Uint32Array(this.img.data.buffer);
    this.acc = new Float32Array(this.pw * this.ph);
    this.accW = new Float32Array(this.pw * this.ph);
    if (firstSize && this.hasData) this.fit(true);
    this.dirty = true;
  }
  focal() { return Math.min(this.w, this.h) * 1.15; }
  fitDist() {
    const L = this.layout;
    const R = L ? L.radius : 800, H = L ? L.maxH : 300;
    const f = this.focal();
    return Math.max((R * 1.05) / (0.54 * this.w), (R * 0.7 + H * 0.55) / (0.47 * this.h)) * f;
  }
  fit(instant) {
    if (!this.w || this.w <= 1) return;
    const H = this.layout ? this.layout.maxH : 300;
    const t = { tx: 0, ty: -H * 0.18, tz: 0, dist: this.fitDist(), pitch: this.s.background === 'sunset' ? 0.3 : 0.5 }; // lower in sunset mode, so the sky shows
    if (instant) { Object.assign(this.cam, t); this.camTarget = null; }
    else { t.yaw = this.cam.yaw; this.camTarget = t; }
    this.lastInteract = this.time;
    this.dirty = true;
  }
  mapView() {
    this.camTarget = { tx: 0, ty: 0, tz: 0, dist: this.fitDist() * 1.05, yaw: this.cam.yaw, pitch: 1.5 };
    this.lastInteract = this.time;
    this.rotateOff = true;
    this.rotBtn.classList.add('is-off');
  }
  streetView() {
    const n = (this.activeId && this.nodes.get(this.activeId)) || (this.mainId && this.nodes.get(this.mainId));
    const x = n ? n.x : 0, z = n ? n.z : 0;
    this.camTarget = { tx: x, ty: -45, tz: z, dist: Math.max(420, this.fitDist() * 0.28), yaw: this.cam.yaw, pitch: 0.1 };
    this.lastInteract = this.time;
  }
  flyTo(id) {
    const n = id && this.nodes.get(id);
    if (!n) return;
    const g = easeOut(n.gt);
    this.camTarget = { tx: n.x, ty: -n.h * g * 0.5, tz: n.z, dist: clamp(n.h * 3 + 500, 500, this.fitDist() * 0.6), yaw: this.cam.yaw, pitch: clamp(this.cam.pitch, 0.25, 0.7) };
    this.lastInteract = this.time;
  }
  setupProjection() {
    const c = this.cam;
    this.cy = Math.cos(c.yaw); this.sy = Math.sin(c.yaw);
    this.cp = Math.cos(c.pitch); this.sp = Math.sin(c.pitch);
    this.f = this.focal();
  }
  project(x, y, z) {
    const c = this.cam;
    x -= c.tx; y -= c.ty; z -= c.tz;
    const x1 = x * this.cy - z * this.sy, z1 = x * this.sy + z * this.cy;
    const y2 = y * this.cp - z1 * this.sp, z2 = y * this.sp + z1 * this.cp;
    const d = z2 + c.dist;
    const inv = this.f / Math.max(d, 1);
    return [this.w / 2 + x1 * inv, this.h / 2 + y2 * inv, d];
  }

  /* ---------- input ---------- */
  local(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  pick(e) {
    const [sx, sy] = this.local(e);
    let best = null, bd = Infinity;
    for (const n of this.list) {
      if (n.gt < 0.3 || n.sb == null) continue;
      const [ax, ay, ad] = n.sb, [bx, by] = n.st;
      const ex = bx - ax, ey = by - ay;
      const t = clamp(((sx - ax) * ex + (sy - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1);
      const d = Math.hypot(sx - (ax + ex * t), sy - (ay + ey * t));
      const lim = Math.max(6, n.shw);
      if (d < lim && ad < bd) { bd = ad; best = n; }
    }
    return best;
  }
  onPointerDown(e) {
    this.canvas.setPointerCapture && this.canvas.setPointerCapture(e.pointerId);
    const [x, y] = this.local(e);
    this.pointers.set(e.pointerId, { x, y, sx: x, sy: y, mode: e.button === 2 || e.button === 1 || e.shiftKey ? 'pan' : 'orbit' });
    if (this.pointers.size === 2) { const [a, b] = [...this.pointers.values()]; this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: this.cam.dist }; }
    this.dragMoved = false;
    this.camTarget = null;
    this.lastInteract = this.time;
  }
  onPointerMove(e) {
    const [x, y] = this.local(e);
    const p = this.pointers.get(e.pointerId);
    if (!p) { this.setHover(this.pick(e), e); return; }
    this.lastInteract = this.time;
    if (this.pointers.size === 2 && this.pinch) {
      p.x = x; p.y = y;
      const [a, b] = [...this.pointers.values()];
      this.cam.dist = clamp(this.pinch.dist * (this.pinch.d / Math.max(10, Math.hypot(a.x - b.x, a.y - b.y))), 150, 30000);
      this.dragMoved = true; this.dirty = true;
      return;
    }
    const dx = x - p.x, dy = y - p.y;
    p.x = x; p.y = y;
    if (Math.hypot(x - p.sx, y - p.sy) > 4) this.dragMoved = true;
    if (!this.dragMoved) return;
    if (p.mode === 'orbit') {
      this.cam.yaw += dx * 0.0065;
      this.cam.pitch = clamp(this.cam.pitch + dy * 0.0065, 0.04, 1.52);
    } else {
      // pan along the ground
      const k = this.cam.dist / this.focal();
      const rx = this.cy, rz = -this.sy, fx = this.sy, fz = this.cy, kf = k / Math.max(0.3, this.sp);
      this.cam.tx += -rx * dx * k + fx * dy * kf;
      this.cam.tz += -rz * dx * k + fz * dy * kf;
    }
    this.canvas.classList.add('is-panning');
    this.dirty = true;
  }
  onPointerUp(e) {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    this.canvas.classList.remove('is-panning');
    if (p && !this.dragMoved && e.type === 'pointerup' && e.button === 0) {
      const n = this.pick(e);
      if (n && this.opts.onOpen) this.opts.onOpen(n.id, e);
    }
    setTimeout(() => { this.dragMoved = false; }, 0);
  }
  onWheel(e) {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    this.cam.dist = clamp(this.cam.dist * Math.exp(e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0013)), 150, 30000);
    this.camTarget = null;
    this.lastInteract = this.time;
    this.dirty = true;
  }
  setHover(n, e) {
    if ((n && n.id) === (this.hover && this.hover.id)) { if (n && e) this.placeTooltip(e); return; }
    this.hover = n || null;
    this.canvas.classList.toggle('is-hovering', !!n);
    this.dirty = true;
    if (!n) { this.tooltip.classList.remove('is-shown'); return; }
    const t = this.tooltip, now = this.layout ? this.layout.now : Date.now();
    t.textContent = '';
    this.el('div', 'vault-city-tt-title', t).textContent = n.name;
    const line = (txt) => { this.el('div', 'vault-city-tt-line', t).textContent = txt; };
    if (n.isMain) line('Main Note: the tower in the central plaza');
    else {
      const D = this.layout.districts[n.district];
      line((D ? D.name + ' district' : '') + ' · ' + (!n.folder || n.folder === '/' ? 'vault root' : n.folder));
    }
    const words = Math.round(n.size / 6 / 10) * 10;
    line(`About ${words.toLocaleString()} words · ${n.deg} link${n.deg === 1 ? '' : 's'}`);
    if (n.crane) line('Under construction: created ' + ago(now - n.ctime));
    if (n.lit > 0) line('Lights on: edited ' + ago(now - n.mtime));
    else if (n.mtime) line('Last edited ' + new Date(n.mtime).toLocaleDateString());
    this.el('div', 'vault-city-tt-hint', t).textContent = 'Click to open · double-click to fly there · right-click for more';
    t.classList.add('is-shown');
    if (e) this.placeTooltip(e);
    if (e && this.opts.onHoverLink) this.opts.onHoverLink(n.id, e);
  }
  placeTooltip(e) {
    const [x, y] = this.local(e);
    const t = this.tooltip;
    const tw = t.offsetWidth || 200, th = t.offsetHeight || 80;
    let lx = x + 16, ly = y + 16;
    if (lx + tw > this.w - 8) lx = x - tw - 16;
    if (ly + th > this.h - 8) ly = y - th - 16;
    t.style.transform = `translate(${Math.max(4, lx)}px, ${Math.max(4, ly)}px)`;
  }
  runSearch(fly) {
    const q = this.search.value.trim().toLowerCase();
    this.searchHits = new Set();
    if (q) for (const n of this.list) if (n.name.toLowerCase().includes(q)) this.searchHits.add(n.id);
    if (fly && this.searchHits.size) {
      const rank = (n) => (n.name.toLowerCase() === q ? 0 : n.name.toLowerCase().startsWith(q) ? 1 : 2);
      const best = [...this.searchHits].map((id) => this.nodes.get(id)).sort((a, b) => rank(a) - rank(b) || b.h - a.h)[0];
      this.flyTo(best.id);
    }
    this.dirty = true;
  }
  setActive(id) { if (id !== this.activeId) { this.activeId = id; this.dirty = true; } }

  /* ---------- animation ---------- */
  start() {
    if (this.raf) return;
    const loop = (ts) => { this.raf = requestAnimationFrame(loop); this.frame(ts); };
    this.raf = requestAnimationFrame(loop);
  }
  stop() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  isVisible() { return this.canvas.isConnected && this.w > 1 && this.h > 1 && this.host.offsetParent !== null; }
  frame(ts) {
    const dt = Math.min(0.05, (ts - (this.last || ts)) / 1000);
    this.last = ts;
    if (!this.isVisible()) return;
    this.resize();
    this.time += dt;
    const s = this.s;
    let moving = false;
    if (this.intro < 4) { this.intro += dt; moving = true; }
    for (const n of this.list) {
      if (n.gt < 1 && this.time >= n.start) { n.gt = Math.min(1, n.gt + dt / 1.3); moving = true; }
    }
    moving = this.stepCamera(dt) || moving;
    const motion = !this.reduceMotion;
    const sweep = this.camTarget && this.camTarget.yaw != null;
    if (motion && s.autoRotate && !this.rotateOff && !sweep && !this.pointers.size && this.time - this.lastInteract > 3.5) {
      this.cam.yaw += dt * 0.05 * s.rotateSpeed;
      moving = true;
    }
    const traffic = motion && s.traffic && !this.trafficOff;
    if (traffic) this.stepCars(dt);
    else if (this.cars.length) { this.cars = []; moving = true; }
    if (!(motion || moving || this.dirty)) return; // the beacon and the aviation lights blink while motion is on
    this.dirty = false;
    this.draw();
  }
  stepCamera(dt) {
    if (!this.camTarget) return false;
    const t = this.camTarget, c = this.cam, sweep = t.yaw != null, f = 1 - Math.exp(-dt * (sweep ? 3 : 5));
    c.tx = lerp(c.tx, t.tx, f); c.ty = lerp(c.ty, t.ty, f); c.tz = lerp(c.tz, t.tz, f);
    c.dist = Math.exp(lerp(Math.log(c.dist), Math.log(t.dist), f));
    if (sweep) { c.yaw = lerp(c.yaw, t.yaw, f); c.pitch = lerp(c.pitch, t.pitch, f); }
    const angDone = !sweep || (Math.abs(c.yaw - t.yaw) < 0.003 && Math.abs(c.pitch - t.pitch) < 0.003);
    if (angDone && Math.abs(c.tx - t.tx) < 0.5 && Math.abs(c.ty - t.ty) < 0.5 && Math.abs(c.tz - t.tz) < 0.5 && Math.abs(c.dist - t.dist) < 1) {
      Object.assign(c, { tx: t.tx, ty: t.ty, tz: t.tz, dist: t.dist });
      if (sweep) { c.yaw = t.yaw; c.pitch = t.pitch; }
      this.camTarget = null;
    }
    return true;
  }
  stepCars(dt) {
    const E = this.edges, s = this.s;
    if (E.length) {
      let spawn = (s.trafficRate || 1) * Math.min(30, 1 + E.length * 0.4) * dt;
      while (spawn > 0 && this.cars.length < 160) {
        if (Math.random() < spawn) {
          const e = E[Math.floor(Math.random() * E.length)];
          if (e.len > 20 && e.a.gt > 0.95 && e.b.gt > 0.95) this.cars.push({ e, t: 0, dir: Math.random() < 0.5 ? 1 : -1, v: 0.8 + Math.random() * 0.5 });
        }
        spawn -= 1;
      }
      if (this.hover && Math.random() < dt * 5) {
        const mine = E.filter((e) => e.a === this.hover || e.b === this.hover);
        if (mine.length) { const e = mine[Math.floor(Math.random() * mine.length)]; this.cars.push({ e, t: 0, dir: e.a === this.hover ? 1 : -1, v: 1.2 }); }
      }
    }
    for (const c of this.cars) { c.t += (dt * 170 * c.v) / Math.max(60, c.e.len); if (c.t >= 1) c.done = true; }
    this.cars = this.cars.filter((c) => !c.done);
  }
  routeAt(e, t) {
    const [[ax, az], [mx, mz], [bx, bz]] = e.route;
    const l1 = Math.abs(mx - ax) + Math.abs(mz - az), l2 = Math.abs(bx - mx) + Math.abs(bz - mz), L = l1 + l2 || 1;
    let d = t * L;
    if (d <= l1) { const u = l1 ? d / l1 : 1; return [lerp(ax, mx, u), lerp(az, mz, u), mx - ax, mz - az]; }
    d -= l1;
    const u = l2 ? d / l2 : 1;
    return [lerp(mx, bx, u), lerp(mz, bz, u), bx - mx, bz - mz];
  }

  /* ---------- drawing ---------- */
  focusSet() {
    const h = this.hover;
    if (!h) return null;
    const f = new Set([h.id]);
    for (const id of this.adj.get(h.id) || EMPTY) f.add(id);
    return f;
  }
  draw() {
    const ctx = this.ctx, s = this.s, dpr = this.dpr;
    this.setupProjection();
    for (const n of this.list) this.growArr[n.idx] = easeOut(n.gt);
    this.focus = this.focusSet();
    if (this.focus) for (const n of this.list) this.focusArr[n.idx] = this.focus.has(n.id) ? 1 : 0;
    this.drawCloud();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const W = this.canvas.width, H = this.canvas.height;
    if (s.background === 'sunset') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.drawSunset();
      this.drawSilhouettes();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } else {
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, '#000000');
      bg.addColorStop(0.55, '#06070a');
      bg.addColorStop(1, '#0d0e12');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.pcan, 0, 0, W, H);
    if (s.glow > 0) {
      ctx.filter = `blur(${Math.round(4 * dpr)}px)`;
      ctx.globalAlpha = clamp(0.5 * s.glow, 0, 1);
      ctx.drawImage(this.pcan, 0, 0, W, H);
      ctx.filter = `blur(${Math.round(14 * dpr)}px)`;
      ctx.globalAlpha = clamp(0.32 * s.glow, 0, 1);
      ctx.drawImage(this.pcan, 0, 0, W, H);
      ctx.filter = 'none';
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.projectBuildings();
    this.drawRoads();
    this.drawCars();
    this.drawLights();
    this.drawOutlines();
    if (s.districtLabels) this.drawDistrictLabels();
    this.drawLabels();
  }
  /** Screen point of a direction far away (the sky), or null when it is behind the camera. */
  skyPoint(dx, dy, dz) {
    const x1 = dx * this.cy - dz * this.sy, z1 = dx * this.sy + dz * this.cy;
    const y2 = dy * this.cp - z1 * this.sp, z2 = dy * this.sp + z1 * this.cp;
    if (z2 < 0.05) return null;
    return [this.w / 2 + (x1 * this.f) / z2, this.h / 2 + (y2 * this.f) / z2, z2];
  }
  /** Screen y of the sky at an elevation (radians above the horizon). */
  skyY(el) { return this.h / 2 - this.f * Math.tan(Math.min(el + this.cam.pitch, 1.55)); }
  /** A sunset: sky gradient, a low sun with its glow, and pink and gold clouds that stay put as the city turns. */
  drawSunset() {
    const ctx = this.ctx, w = this.w, h = this.h;
    const hy = this.skyY(0);
    const sky = ctx.createLinearGradient(0, this.skyY(0.9), 0, hy);
    sky.addColorStop(0, '#0e0b26');
    sky.addColorStop(0.35, '#2b1a4a');
    sky.addColorStop(0.62, '#6b2c5e');
    sky.addColorStop(0.8, '#c4506a');
    sky.addColorStop(0.92, '#f08a55');
    sky.addColorStop(1, '#ffc27a');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, Math.max(0, Math.min(h, hy + 1)));
    if (hy < h) {
      const gr = ctx.createLinearGradient(0, hy, 0, Math.max(hy + 1, h));
      gr.addColorStop(0, '#5a2a3a');
      gr.addColorStop(0.08, '#2a1424');
      gr.addColorStop(0.4, '#120b16');
      gr.addColorStop(1, '#07060a');
      ctx.fillStyle = gr;
      ctx.fillRect(0, Math.max(0, hy), w, h - Math.max(0, hy));
    }
    const SA = 2.65, SE = 0.03; // the sun's direction: fixed in the world, low over the horizon
    const sd = [Math.cos(SA) * Math.cos(SE), -Math.sin(SE), Math.sin(SA) * Math.cos(SE)];
    const sun = this.skyPoint(sd[0], sd[1], sd[2]);
    ctx.globalCompositeOperation = 'lighter';
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, w, Math.max(0, hy)); ctx.clip(); // the sun lights the sky, not the ground
    if (sun) {
      const R = this.f * 0.9;
      const g = ctx.createRadialGradient(sun[0], sun[1], 0, sun[0], sun[1], R);
      g.addColorStop(0, 'rgba(255,210,150,0.75)');
      g.addColorStop(0.08, 'rgba(255,160,90,0.4)');
      g.addColorStop(0.35, 'rgba(240,100,80,0.14)');
      g.addColorStop(1, 'rgba(200,60,90,0)');
      ctx.fillStyle = g;
      ctx.fillRect(sun[0] - R, sun[1] - R, R * 2, R * 2);
    }
    ctx.restore();
    if (hy > -h * 0.1 && hy < h * 1.1) { // warm haze along the horizon
      const a = hy - h * 0.05, b = hy + h * 0.09, hz = ctx.createLinearGradient(0, a, 0, b);
      hz.addColorStop(0, 'rgba(255,150,110,0)'); hz.addColorStop(0.36, 'rgba(255,150,110,0.2)'); hz.addColorStop(1, 'rgba(255,150,110,0)');
      ctx.fillStyle = hz;
      ctx.fillRect(0, a, w, b - a);
    }
    ctx.globalCompositeOperation = 'source-over';
    if (sun) {
      const r = this.f * 0.035;
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, w, hy); ctx.clip(); // the sun sits partly below the horizon
      const d = ctx.createRadialGradient(sun[0], sun[1], 0, sun[0], sun[1], r);
      d.addColorStop(0, '#fff4dc'); d.addColorStop(0.7, '#ffd890'); d.addColorStop(1, 'rgba(255,190,110,0.6)');
      ctx.fillStyle = d;
      ctx.beginPath(); ctx.arc(sun[0], sun[1], r, 0, TAU); ctx.fill();
      ctx.restore();
    }
    if (!this.clouds) {
      const rr = mulberry(77);
      this.clouds = [];
      for (let i = 0; i < 26; i++) {
        const a = SA + (rr() - 0.5) * (i < 14 ? 1.6 : 5.5), el = 0.025 + Math.pow(rr(), 1.6) * 0.22;
        this.clouds.push({ a, el, wid: 0.12 + rr() * 0.3, thick: 0.1 + rr() * 0.12, near: Math.max(0, 1 - Math.abs(a - SA) / 1.4) });
      }
    }
    for (const c of this.clouds) {
      const p = this.skyPoint(Math.cos(c.a) * Math.cos(c.el), -Math.sin(c.el), Math.sin(c.a) * Math.cos(c.el));
      if (!p) continue;
      const rx = (this.f * c.wid) / p[2], ry = rx * c.thick;
      if (p[0] < -rx || p[0] > w + rx || p[1] < -ry * 3 || p[1] > hy) continue;
      const k = c.near * (1 - c.el * 2.5); // lit by the sun: gold near it, pink and violet further away
      const col = [lerp(150, 255, k), lerp(70, 170, k), lerp(120, 110, k)];
      ctx.save();
      ctx.translate(p[0], p[1]);
      ctx.scale(1, c.thick);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      g.addColorStop(0, `rgba(${col.map(Math.round).join(',')},${0.75 - c.el})`);
      g.addColorStop(0.6, `rgba(${col.map(Math.round).join(',')},${0.32 - c.el * 0.4})`);
      g.addColorStop(1, `rgba(${col.map(Math.round).join(',')},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, rx, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }
  /** Solid dark shapes behind each building, so the buildings stand out against the bright sky. */
  drawSilhouettes() {
    const ctx = this.ctx, Bs = this.layout ? this.layout.buildings : [];
    ctx.fillStyle = '#0b0812';
    ctx.beginPath();
    const pts = [];
    for (const n of this.list) {
      const g = this.growArr[n.idx], M = Bs[n.idx] && Bs[n.idx].masses;
      if (g <= 0 || !M) continue;
      for (const m of M) {
        pts.length = 0;
        const P = (x, y, z) => pts.push(this.project(x, y * g, z));
        if (m[0] === 'box') { const [, x0, x1, z0, z1, yb, yt] = m; for (const y of [yb, yt]) { P(x0, y, z0); P(x1, y, z0); P(x1, y, z1); P(x0, y, z1); } }
        else if (m[0] === 'cyl') { const [, x, z, r, yb, yt] = m; for (let i = 0; i < 16; i++) { const a = (i / 16) * TAU; P(x + Math.cos(a) * r, yb, z + Math.sin(a) * r); P(x + Math.cos(a) * r, yt, z + Math.sin(a) * r); } }
        else if (m[0] === 'pyr') { const [, x0, x1, z0, z1, yb, ya] = m; P(x0, yb, z0); P(x1, yb, z0); P(x1, yb, z1); P(x0, yb, z1); P((x0 + x1) / 2, ya, (z0 + z1) / 2); }
        else if (m[0] === 'gable') {
          const [, x0, x1, z0, z1, ye, yr, alongX] = m, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
          P(x0, ye, z0); P(x1, ye, z0); P(x1, ye, z1); P(x0, ye, z1);
          if (alongX) { P(x0, yr, mz); P(x1, yr, mz); } else { P(mx, yr, z0); P(mx, yr, z1); }
        }
        if (pts.some((q) => q[2] < 30)) continue;
        const hull = convexHull(pts);
        ctx.moveTo(hull[0][0], hull[0][1]);
        for (let i = 1; i < hull.length; i++) ctx.lineTo(hull[i][0], hull[i][1]);
        ctx.closePath();
      }
    }
    ctx.fill('nonzero');
  }
  /** Splat every point into two luminance buffers (white and warm), then tone-map into pixels. */
  drawCloud() {
    const cl = this.cloud;
    const acc = this.acc, accW = this.accW, pw = this.pw, ph = this.ph, ps = this.ps;
    acc.fill(0);
    if (!cl) return;
    const s = this.s, c = this.cam;
    const P = cl.pos, Bv = cl.b, LY = cl.layer, BI = cl.bi, n = cl.n;
    const G = this.growArr, F = this.focus ? this.focusArr : null;
    const cy = this.cy, sy = this.sy, cp = this.cp, sp = this.sp;
    const f = this.f * ps, hw = pw / 2, hh = ph / 2;
    const tx = c.tx, ty = c.ty, tz = c.tz, dist = c.dist;
    const introA = clamp(this.intro / 1.2, 0, 1);
    const zoomK = Math.pow(this.fitDist() / dist, 0.7);
    const detailK = 1 / Math.sqrt(clamp(s.detail, 0.3, 2.5));
    const gain = 1.1 * s.brightness * zoomK * detailK * (ps * ps < 1 ? 1 : 1 / Math.sqrt(ps));
    const fogNear = dist - 700, fogRange = Math.max(2500, dist * 1.1);
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      const bi = BI[i];
      let wy = P[j + 1], v = Bv[i] * gain;
      if (bi >= 0) {
        const g = G[bi];
        if (g <= 0) continue;
        wy *= g;
        if (F && !F[bi]) v *= 0.3;
      } else {
        v *= introA;
        if (F) v *= 0.6;
      }
      const x = P[j] - tx, y = wy - ty, z = P[j + 2] - tz;
      const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
      const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
      const d = z2 + dist;
      if (d < 30) continue;
      const inv = f / d;
      const sx = hw + x1 * inv, syy = hh + y2 * inv;
      if (sx < 0 || syy < 0 || sx >= pw - 1 || syy >= ph - 1) continue;
      const fog = 1.3 - (d - fogNear) / fogRange;
      v *= fog < 0.2 ? 0.2 : fog > 1.4 ? 1.4 : fog;
      const ix = sx | 0, iy = syy | 0, fx = sx - ix, fy = syy - iy;
      const k0 = iy * pw + ix;
      const buf = LY[i] ? accW : acc;
      buf[k0] += v * (1 - fx) * (1 - fy);
      buf[k0 + 1] += v * fx * (1 - fy);
      buf[k0 + pw] += v * (1 - fx) * fy;
      buf[k0 + pw + 1] += v * fx * fy;
    }
    const lut = this.lut, lutW = this.lutW, u32 = this.u32, N = pw * ph;
    for (let i = 0; i < N; i++) {
      let k = (acc[i] * 170.5) | 0;
      if (k > 1023) k = 1023;
      const wv = accW[i];
      if (wv === 0) { u32[i] = lut[k]; continue; }
      accW[i] = 0;
      let kw = (wv * 170.5) | 0;
      if (kw > 1023) kw = 1023;
      const a = lut[k], q = lutW[kw];
      const r = (a & 255) + (q & 255), g = ((a >>> 8) & 255) + ((q >>> 8) & 255), b = ((a >>> 16) & 255) + ((q >>> 16) & 255);
      u32[i] = ((255 << 24) | ((b > 255 ? 255 : b) << 16) | ((g > 255 ? 255 : g) << 8) | (r > 255 ? 255 : r)) >>> 0;
    }
    this.pctx.putImageData(this.img, 0, 0);
  }
  projectBuildings() {
    for (const n of this.list) {
      const g = this.growArr[n.idx];
      n.g = g;
      if (g <= 0) { n.sb = null; continue; }
      n.sb = this.project(n.x, 0, n.z);
      n.st = this.project(n.x, -n.h * g, n.z);
      n.shw = (Math.max(n.w, n.d) / 2) * this.f / Math.max(1, (n.sb[2] + n.st[2]) / 2);
    }
  }
  depthAlpha(d) { return clamp(1.3 - (d - (this.cam.dist - 700)) / Math.max(2500, this.cam.dist * 1.1), 0.25, 1); }
  drawRoads() {
    const ctx = this.ctx, mode = this.s.roads, focus = this.focus;
    if (!this.edges.length) return;
    const all = mode === 'always' || (mode === 'smart' && this.edges.length <= 800);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const draw = (e, alpha, width, color) => {
      const a = e.a.g, b = e.b.g;
      if (a < 0.9 || b < 0.9) return;
      const [[ax, az], [mx, mz], [bx, bz]] = e.route;
      const p0 = this.project(ax, -0.5, az), p1 = this.project(mx, -0.5, mz), p2 = this.project(bx, -0.5, bz);
      ctx.globalAlpha = alpha * this.depthAlpha(p1[2]);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.stroke();
    };
    const white = rgbaStr(this.tint, 1), warm = rgbaStr(this.warmRGB, 1);
    if (all) for (const e of this.edges) if (!focus || !(focus.has(e.a.id) && focus.has(e.b.id))) draw(e, focus ? 0.06 : 0.16, 1.1, white);
    if (focus) for (const e of this.edges) if (e.a === this.hover || e.b === this.hover) draw(e, 0.75, 2, warm);
    ctx.globalAlpha = 1;
  }
  drawCars() {
    if (!this.cars.length) return;
    const ctx = this.ctx, head = this.sprite([255, 250, 235]), tail = this.sprite([255, 60, 50]);
    ctx.globalCompositeOperation = 'lighter';
    for (const c of this.cars) {
      const t = c.dir > 0 ? c.t : 1 - c.t;
      const [x, z, dx, dz] = this.routeAt(c.e, t);
      const l = Math.hypot(dx, dz) || 1, ux = (dx / l) * c.dir, uz = (dz / l) * c.dir;
      const p = this.project(x + ux * 3, -2, z + uz * 3), q = this.project(x - ux * 4, -2, z - uz * 4);
      if (p[2] < 40) continue;
      const r = clamp(220 / p[2] * 9, 1.5, 7);
      const fade = Math.min(1, c.t * 8, (1 - c.t) * 8) * this.depthAlpha(p[2]);
      ctx.globalAlpha = fade;
      ctx.drawImage(head, p[0] - r, p[1] - r, r * 2, r * 2);
      ctx.globalAlpha = fade * 0.8;
      ctx.drawImage(tail, q[0] - r * 0.75, q[1] - r * 0.75, r * 1.5, r * 1.5);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  drawLights() {
    const ctx = this.ctx, motion = !this.reduceMotion, t = this.time;
    ctx.globalCompositeOperation = 'lighter';
    const red = this.sprite([255, 45, 40]);
    // red aviation lights on the tallest buildings
    for (const n of this.list) {
      if (n.isMain || n.h < this.lightH || n.g < 0.98) continue;
      const on = !motion || ((t * 0.7 + (n.seed % 1000) / 1000) % 1) < 0.16;
      if (!on) continue;
      const extra = n.style === 'spire' ? n.h * 0.14 : n.style === 'setback' && n.h > 260 ? 30 + n.h * 0.1 : 4;
      const p = this.project(n.x, -n.h - extra, n.z);
      if (p[2] < 40) continue;
      const r = clamp(9000 / p[2], 3, 14);
      ctx.globalAlpha = 0.9;
      ctx.drawImage(red, p[0] - r, p[1] - r, r * 2, r * 2);
    }
    // the Main Note's beacon and its sweeping beam
    const m = this.mainId && this.nodes.get(this.mainId);
    if (m && m.g > 0.98) {
      const top = -m.h - m.h * 0.2;
      const p = this.project(m.x, top, m.z);
      const pulse = motion ? 0.75 + 0.25 * Math.sin(t * 3) : 1;
      const r = clamp(26000 / p[2], 6, 40) * pulse;
      ctx.globalAlpha = 0.95;
      ctx.drawImage(this.sprite(this.warmRGB), p[0] - r, p[1] - r, r * 2, r * 2);
      if (motion) {
        const a = t * 0.9, R = this.layout.radius * 1.5, wd = 0.05;
        const q1 = this.project(m.x + Math.cos(a - wd) * R, top - R * 0.12, m.z + Math.sin(a - wd) * R);
        const q2 = this.project(m.x + Math.cos(a + wd) * R, top - R * 0.12, m.z + Math.sin(a + wd) * R);
        if (q1[2] > 30 && q2[2] > 30) {
          const gr = this.ctx.createLinearGradient(p[0], p[1], (q1[0] + q2[0]) / 2, (q1[1] + q2[1]) / 2);
          gr.addColorStop(0, rgbaStr(this.warmRGB, 0.14));
          gr.addColorStop(1, rgbaStr(this.warmRGB, 0));
          ctx.globalAlpha = 1;
          ctx.fillStyle = gr;
          ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q1[0], q1[1]); ctx.lineTo(q2[0], q2[1]); ctx.closePath(); ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  drawOutlines() {
    const ctx = this.ctx;
    const box = (n, color, alpha, width) => {
      if (!n || n.g <= 0.05) return;
      const x0 = n.x - n.w / 2 - 2, x1 = n.x + n.w / 2 + 2, z0 = n.z - n.d / 2 - 2, z1 = n.z + n.d / 2 + 2, yt = -n.h * n.g - 2;
      const c = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]) => [this.project(x, 0, z), this.project(x, yt, z)]);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const [b0, t0] = c[i], [b1, t1] = c[(i + 1) % 4];
        ctx.moveTo(b0[0], b0[1]); ctx.lineTo(t0[0], t0[1]);
        ctx.moveTo(b0[0], b0[1]); ctx.lineTo(b1[0], b1[1]);
        ctx.moveTo(t0[0], t0[1]); ctx.lineTo(t1[0], t1[1]);
      }
      ctx.stroke();
    };
    const accent = cssVar('--interactive-accent', '#8a7cff');
    for (const id of this.searchHits) box(this.nodes.get(id), rgbaStr(this.warmRGB, 1), 0.8, 1.4);
    if (this.activeId) box(this.nodes.get(this.activeId), accent, 0.9, 1.6);
    if (this.hover) box(this.hover, '#ffffff', 0.95, 1.6);
    ctx.globalAlpha = 1;
  }
  drawDistrictLabels() {
    const ctx = this.ctx, L = this.layout;
    if (!L) return;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 11px var(--font-interface, system-ui), system-ui, sans-serif`;
    for (const D of L.districts) {
      // put the name at the district corner nearest the camera, on the ground
      let best = null;
      for (const [x, z, ox, oz] of [[D.x0, D.z0, -1, -1], [D.x1, D.z0, 1, -1], [D.x1, D.z1, 1, 1], [D.x0, D.z1, -1, 1]]) {
        const p = this.project(x + ox * 30, 0, z + oz * 30);
        if (!best || p[2] < best[2]) best = p;
      }
      if (!best || best[2] < 60 || best[0] < -50 || best[0] > this.w + 50 || best[1] < 30 || best[1] > this.h + 20) continue;
      const txt = (D.name || 'Downtown').toUpperCase().split('').join('\u200a') + '  ·  ' + D.count;
      ctx.globalAlpha = 0.62 * this.depthAlpha(best[2]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.strokeText(txt, best[0], best[1]);
      ctx.fillStyle = rgbaStr(this.tint, 1);
      ctx.fillText(txt, best[0], best[1]);
    }
    ctx.globalAlpha = 1;
  }
  drawLabels() {
    const ctx = this.ctx;
    const mode = this.labelsOverride || this.s.labels;
    const focus = this.focus;
    const cands = [];
    for (const n of this.list) {
      if (n.sb == null || n.g < 0.6) continue;
      const hgt = n.sb[1] - n.st[1];
      const important = n.isMain || (focus && focus.has(n.id)) || this.searchHits.has(n.id) || n.id === this.activeId;
      let show = important;
      if (!show) {
        if (mode === 'always') show = true;
        else if (mode === 'smart') show = !focus && (hgt > 70 || this.list.length < 30);
      }
      if (!show) continue;
      const pri = (n.isMain ? 1e7 : 0) + (this.hover === n ? 5e6 : 0) + (n.id === this.activeId ? 3e6 : 0) + (focus && focus.has(n.id) ? 1e6 : 0) + (this.searchHits.has(n.id) ? 5e5 : 0) + hgt * 40 - n.st[2];
      cands.push([pri, n]);
    }
    cands.sort((a, b) => b[0] - a[0]);
    const placed = [];
    let extra = 0;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';
    for (const [, n] of cands) {
      const top = this.project(n.x, -n.h * n.g - (n.isMain ? n.h * 0.24 : n.style === 'spire' ? n.h * 0.16 : 6), n.z);
      if (top[0] < -100 || top[0] > this.w + 100 || top[1] < 20 || top[1] > this.h + 30 || top[2] < 50) continue;
      const big = n.isMain;
      const fs = big ? 15 : 12;
      ctx.font = `${big ? 700 : 500} ${fs}px var(--font-interface, system-ui), system-ui, sans-serif`;
      const text = n.name.length > 40 ? n.name.slice(0, 38) + '…' : n.name;
      const w = ctx.measureText(text).width, y = top[1] - 6;
      const rect = [top[0] - w / 2 - 3, y - fs - 2, top[0] + w / 2 + 3, y + 2];
      const forced = n.isMain || this.hover === n;
      const plain = !forced && !(focus && focus.has(n.id)) && !this.searchHits.has(n.id) && n.id !== this.activeId;
      if (plain && mode === 'smart' && extra >= 14) continue; // smart: only the 14 tallest nearby names
      if (!forced && placed.some((r) => !(rect[2] < r[0] || rect[0] > r[2] || rect[3] < r[1] || rect[1] > r[3]))) continue;
      placed.push(rect);
      if (plain) extra++;
      ctx.globalAlpha = (focus && !focus.has(n.id) ? 0.35 : 1) * clamp((n.g - 0.6) / 0.4, 0, 1) * (0.45 + 0.55 * this.depthAlpha(top[2]));
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.strokeText(text, top[0], y);
      ctx.fillStyle = n.lit > 0 || n.isMain ? rgbaStr(this.warmRGB.map((c) => Math.round(lerp(c, 255, 0.55))), 1) : '#f0f0f0';
      ctx.fillText(text, top[0], y);
    }
    ctx.globalAlpha = 1;
  }
}

/* ------------------------------------------------------------------ Obsidian view */

class CityView extends obsidian.ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.navigation = false;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Vault City'; }
  getIcon() { return 'building-2'; }
  async onOpen() {
    const host = this.contentEl;
    host.empty();
    host.addClass('vault-city-view');
    this.renderer = new CityRenderer(host, {
      getSettings: () => this.plugin.settings,
      setIcon: (el, name) => obsidian.setIcon(el, name),
      onOpen: (id, evt) => this.openNote(id, evt),
      onContext: (id, evt) => this.showMenu(id, evt),
      onHoverLink: (id, evt) => {
        this.app.workspace.trigger('hover-link', { event: evt, source: VIEW_TYPE, hoverParent: this, targetEl: this.renderer.canvas, linktext: id });
      },
      onAction: (name) => {
        if (name === 'set-main') this.plugin.setMainFromActive();
        if (name === 'settings') this.plugin.openSettings();
      },
    });
    const af = this.app.workspace.getActiveFile();
    if (af) this.renderer.setActive(af.path);
    this.refresh();
    if (!this.plugin.linksReady()) setTimeout(() => this.refresh(), 1800);
  }
  async onClose() {
    if (this.renderer) this.renderer.destroy();
    this.renderer = null;
  }
  refresh() { if (this.renderer) this.renderer.setData(this.plugin.collectGraph()); }
  applySettings() {
    if (!this.renderer) return;
    this.renderer.applySettings();
    this.refresh();
  }
  async openNote(id, evt) {
    const file = this.app.vault.getAbstractFileByPath(id);
    if (!(file instanceof obsidian.TFile)) return;
    const newTab = this.plugin.settings.openInNewTab || (evt && (evt.metaKey || evt.ctrlKey));
    let leaf = null;
    if (!newTab) {
      const md = this.app.workspace.getLeavesOfType('markdown');
      const recent = this.app.workspace.getMostRecentLeaf();
      leaf = recent && recent !== this.leaf && md.includes(recent) ? recent : md[0] || null;
    }
    if (!leaf) leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(file);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }
  showMenu(id, evt) {
    const file = this.app.vault.getAbstractFileByPath(id);
    if (!(file instanceof obsidian.TFile)) return;
    const menu = new obsidian.Menu();
    menu.addItem((i) => i.setTitle('Open note').setIcon('file-text').onClick(() => this.openNote(id)));
    menu.addItem((i) => i.setTitle('Open in new tab').setIcon('file-plus').onClick(() => this.openNote(id, { metaKey: true })));
    menu.addSeparator();
    if (id !== this.renderer.mainId) menu.addItem((i) => i.setTitle('Make this the Main Note (central tower)').setIcon('star').onClick(() => this.plugin.setMainNote(id)));
    else menu.addItem((i) => i.setTitle('This is the Main Note').setIcon('star').setDisabled(true));
    menu.addItem((i) => i.setTitle('Fly to this building').setIcon('crosshair').onClick(() => this.renderer.flyTo(id)));
    this.app.workspace.trigger('file-menu', menu, file, 'vault-city', this.leaf);
    menu.showAtMouseEvent(evt);
  }
}

/* ------------------------------------------------------------------ settings tab */

class CitySettingTab extends obsidian.PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this;
    const p = this.plugin, s = p.settings;
    containerEl.empty();
    const save = async () => { await p.saveSettings(); };
    const heading = (t) => new obsidian.Setting(containerEl).setName(t).setHeading();
    const slider = (name, desc, key, min, max, step) => new obsidian.Setting(containerEl).setName(name).setDesc(desc || '')
      .addSlider((sl) => sl.setLimits(min, max, step).setValue(s[key]).setDynamicTooltip().onChange(async (v) => { s[key] = v; await save(); }));
    const toggle = (name, desc, key, redraw) => new obsidian.Setting(containerEl).setName(name).setDesc(desc || '')
      .addToggle((t) => t.setValue(s[key]).onChange(async (v) => { s[key] = v; await save(); if (redraw) this.display(); }));
    const dropdown = (name, desc, key, options, redraw) => new obsidian.Setting(containerEl).setName(name).setDesc(desc || '')
      .addDropdown((d) => d.addOptions(options).setValue(s[key]).onChange(async (v) => { s[key] = v; await save(); if (redraw) this.display(); }));

    heading('City');
    new obsidian.Setting(containerEl)
      .setName('Main Note')
      .setDesc('The tallest tower, in the central plaza. Leave empty to pick automatically: a note with "city: main" in its frontmatter, then a note named "Main Note", Home, Index or README, then the most linked note. You can also right-click any building.')
      .addText((t) => {
        t.setPlaceholder('Automatic (currently: ' + (p.resolveMainPath() || 'none') + ')')
          .setValue(s.mainNote)
          .onChange(async (v) => { s.mainNote = v.trim(); await save(); });
        const listId = 'vault-city-notes-list';
        let dl = containerEl.querySelector('#' + listId);
        if (!dl) { dl = containerEl.createEl('datalist'); dl.id = listId; }
        for (const f of this.app.vault.getMarkdownFiles().slice(0, 3000)) dl.createEl('option', { value: f.path });
        t.inputEl.setAttribute('list', listId);
        t.inputEl.addClass('vault-city-note-input');
      });
    dropdown('Districts', 'Each folder is a district.', 'districts', { auto: 'Folders, splitting big folders into their subfolders', top: 'Top-level folders only' });

    heading('Buildings');
    dropdown('Building height', 'The footprint always grows with the number of links.', 'heightBy', { length: 'How long the note is', links: 'How many links it has' });
    slider('Lights on for (days)', 'Windows light up when a note was edited within this many days.', 'litDays', 1, 60, 1);
    slider('Cranes for (days)', 'A construction crane stands next to notes created within this many days. 0 turns cranes off.', 'craneDays', 0, 30, 1);

    heading('Roads and traffic');
    dropdown('Roads (links)', 'Roads run along the street grid between linked notes. Hover a building to light up its roads.', 'roads', { smart: 'Smart (all roads up to 800, otherwise on hover)', always: 'Always', hover: 'Only on hover' });
    toggle('Traffic', 'Little cars drive along the roads.', 'traffic', true);
    if (s.traffic) slider('Traffic amount', '', 'trafficRate', 0.1, 3, 0.1);

    heading('Look');
    dropdown('Colour', '', 'tint', { white: 'White hologram', cyan: 'Cyan hologram', accent: 'My Obsidian accent colour' });
    const st = new obsidian.Setting(containerEl).setName('Window light colour').setDesc('Lit windows, street lamps, cranes and the beacon.');
    if (typeof st.addColorPicker === 'function') st.addColorPicker((c) => c.setValue(s.windowColor).onChange(async (v) => { s.windowColor = v; await save(); }));
    else st.addText((t) => t.setValue(s.windowColor).onChange(async (v) => { s.windowColor = v.trim(); await save(); }));
    slider('Detail', 'How many points make up the city. Lower it if the view feels slow.', 'detail', 0.3, 2.5, 0.1);
    slider('Brightness', '', 'brightness', 0.3, 2.5, 0.05);
    slider('Glow', '', 'glow', 0, 2, 0.05);
    dropdown('Building names', '', 'labels', { smart: 'Smart (tall and nearby buildings)', always: 'Always', hover: 'Only on hover' });
    toggle('District names', '', 'districtLabels');
    dropdown('Sky', 'Sunset adds a glowing sky, a low sun and clouds, and draws the buildings as dark silhouettes against it.', 'background', { night: 'Night', sunset: 'Sunset' });
    toggle('Stars', 'Stars in the sky.', 'sky');

    heading('Motion');
    toggle('Auto-rotate', 'Slowly circles the city when you are not touching it.', 'autoRotate', true);
    if (s.autoRotate) slider('Rotation speed', '', 'rotateSpeed', 0.1, 4, 0.1);
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    toggle('Follow the system "Reduce motion" setting', reduced
      ? 'Your system currently asks for reduced motion, so rotation, traffic, blinking lights and rising buildings are off while this is on.'
      : 'When your system asks for reduced motion, rotation, traffic, blinking lights and rising buildings are switched off.', 'respectReducedMotion');

    heading('Notes');
    new obsidian.Setting(containerEl).setName('Hide folders').setDesc('Comma-separated folder paths to leave out, e.g. Templates, Attachments')
      .addText((t) => t.setValue(s.excludeFolders).onChange(async (v) => { s.excludeFolders = v; await save(); }));
    toggle('Always open notes in a new tab', 'Otherwise, Cmd/Ctrl-click opens in a new tab.', 'openInNewTab');
  }
}

/* ------------------------------------------------------------------ plugin */

class VaultCityPlugin extends obsidian.Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.registerView(VIEW_TYPE, (leaf) => new CityView(leaf, this));
    if (this.registerHoverLinkSource) this.registerHoverLinkSource(VIEW_TYPE, { display: 'Vault City', defaultMod: true });
    this.addRibbonIcon('building-2', 'Open Vault City', () => this.activateView());
    this.app.workspace.onLayoutReady(async () => {
      if (this.settings.openedOnce) return;
      this.settings.openedOnce = true;
      await this.saveData(this.settings);
      await this.activateView();
    });
    this.addCommand({ id: 'open', name: 'Open the city', callback: () => this.activateView() });
    this.addCommand({ id: 'open-sidebar', name: 'Open the city in the right sidebar', callback: () => this.activateView('right') });
    this.addCommand({
      id: 'set-main', name: 'Make the current note the Main Note',
      checkCallback: (checking) => { const f = this.app.workspace.getActiveFile(); if (!f || f.extension !== 'md') return false; if (!checking) this.setMainNote(f.path); return true; },
    });
    this.addCommand({
      id: 'reveal', name: 'Fly to the current note',
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        if (!f) return false;
        if (!checking) this.activateView().then((v) => v && v.renderer && v.renderer.flyTo(f.path));
        return true;
      },
    });
    this.addSettingTab(new CitySettingTab(this.app, this));
    const refresh = obsidian.debounce(() => this.refreshViews(), 600, true);
    this.registerEvent(this.app.vault.on('create', refresh));
    this.registerEvent(this.app.vault.on('delete', refresh));
    this.registerEvent(this.app.vault.on('modify', refresh));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if (this.settings.mainNote && this.settings.mainNote === oldPath) { this.settings.mainNote = file.path; this.saveData(this.settings); }
      refresh();
    }));
    this.registerEvent(this.app.metadataCache.on('resolved', refresh));
    this.registerEvent(this.app.workspace.on('file-open', (file) => {
      for (const v of this.views()) v.renderer && v.renderer.setActive(file ? file.path : null);
    }));
    this.registerEvent(this.app.workspace.on('css-change', () => { if (this.settings.tint === 'accent') this.applyToViews(); }));
  }
  views() { return this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).filter((v) => v instanceof CityView); }
  refreshViews() { for (const v of this.views()) v.refresh(); }
  applyToViews() { for (const v of this.views()) v.applySettings(); }
  async saveSettings() { await this.saveData(this.settings); this.applyToViews(); }
  async activateView(where) {
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = where === 'right' ? ws.getRightLeaf(false) : ws.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await ws.revealLeaf(leaf);
    return leaf.view;
  }
  openSettings() {
    const st = this.app.setting;
    if (st && st.open) { st.open(); if (st.openTabById) st.openTabById(this.manifest.id); }
  }
  async setMainNote(path) {
    this.settings.mainNote = path;
    await this.saveSettings();
    new obsidian.Notice('Main Note: ' + path.split('/').pop().replace(/\.md$/, ''));
  }
  setMainFromActive() {
    const f = this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') { new obsidian.Notice('Open a note first, then press the star.'); return; }
    this.setMainNote(f.path);
  }
  linksReady() {
    const n = this.app.vault.getMarkdownFiles().length;
    return Object.keys(this.app.metadataCache.resolvedLinks || {}).length >= n * 0.9;
  }
  excluded() {
    return (this.settings.excludeFolders || '').split(',').map((t) => t.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
  }
  resolveMainPath(nodes, adj) {
    const ex = this.excluded();
    const pool = this.app.vault.getMarkdownFiles().filter((f) => !ex.some((p) => f.path === p || f.path.startsWith(p + '/')));
    const s = this.settings.mainNote;
    if (s) {
      const direct = pool.find((f) => f.path === s) || pool.find((f) => f.path === s + '.md') || pool.find((f) => f.basename === s);
      if (direct) return direct.path;
    }
    for (const f of pool) {
      const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (fm && String(fm.city).toLowerCase() === 'main') return f.path;
    }
    for (const nm of ['main note', 'home', 'index', 'readme', 'start here']) {
      const f = pool.find((x) => x.basename.toLowerCase() === nm);
      if (f) return f.path;
    }
    if (adj) {
      let best = null, bd = -1;
      for (const id of nodes.keys()) { const d = (adj.get(id) || EMPTY).size; if (d > bd) { bd = d; best = id; } }
      return best;
    }
    return pool[0] ? pool[0].path : null;
  }
  collectGraph() {
    const ex = this.excluded();
    const files = this.app.vault.getMarkdownFiles().filter((f) => !ex.some((p) => f.path === p || f.path.startsWith(p + '/')));
    const nodes = new Map();
    for (const f of files) nodes.set(f.path, { id: f.path, name: f.basename, folder: f.parent ? f.parent.path : '/', ctime: f.stat.ctime, mtime: f.stat.mtime, size: f.stat.size });
    const adj = new Map();
    for (const id of nodes.keys()) adj.set(id, new Set());
    const rl = this.app.metadataCache.resolvedLinks || {};
    for (const src in rl) {
      if (!nodes.has(src)) continue;
      for (const dst in rl[src]) {
        if (dst === src || !nodes.has(dst)) continue;
        adj.get(src).add(dst);
        adj.get(dst).add(src);
      }
    }
    return { nodes, adj, mainId: this.resolveMainPath(nodes, adj), now: Date.now() };
  }
}

module.exports = VaultCityPlugin;
module.exports.default = VaultCityPlugin;
module.exports.CityRenderer = CityRenderer;
module.exports.computeCityLayout = computeCityLayout;
module.exports.buildCityCloud = buildCityCloud;
module.exports.assignDistricts = assignDistricts;
module.exports.packRects = packRects;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
