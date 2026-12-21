// Layout self-check. Run with Node (`node test/check.js`) or, on a Mac, with JavaScriptCore's jsc.
const read = typeof readFile === 'function' ? readFile : (p) => require('fs').readFileSync(p, 'utf8');
const log = typeof print === 'function' ? print : console.log;
const dir = typeof __dirname === 'string' ? __dirname + '/..' : (typeof arguments !== 'undefined' && arguments[0]) || '.';
const mod = { exports: {} };
const stub = class {};
new Function('require', 'module', 'exports', read(dir + '/main.js'))(() => ({ Plugin: stub, ItemView: stub, PluginSettingTab: stub, Setting: stub, Notice: stub, Menu: stub, debounce: (f) => f, setIcon: () => {} }), mod, mod.exports);
const { assignDistricts, computeCityLayout } = mod.exports;
const ok = (cond, msg) => { if (!cond) throw new Error('FAIL: ' + msg); log('ok - ' + msg); };

const NOW = 1.8e12, DAY = 864e5;
const nodes = new Map(), adj = new Map();
const add = (path, ageDays, size) => {
  const i = path.lastIndexOf('/');
  nodes.set(path, { id: path, name: path.slice(i + 1, -3), folder: i < 0 ? '/' : path.slice(0, i), ctime: NOW - ageDays * DAY, mtime: NOW - ageDays * DAY, size });
  adj.set(path, new Set());
};
add('Home.md', 100, 900);
for (let p = 0; p < 4; p++) for (let k = 0; k < 6; k++) add(`Projects/P${p}/Note ${p}-${k}.md`, 60 - k * 10, 500 + k * 2000);
add('Projects/Loose.md', 5, 100);
add('Daily/Today.md', 0.5, 300);
adj.get('Home.md').add('Daily/Today.md'); adj.get('Daily/Today.md').add('Home.md');

// a big folder ("Projects") is split into one district per project; its own loose notes stay together
const g = assignDistricts(nodes, 'Home.md', 'auto');
ok(['Projects/P0', 'Projects/P1', 'Projects/P2', 'Projects/P3', 'Projects', 'Daily'].every((k) => g.has(k)), 'auto districts split Projects into its subfolders');
ok(!g.has('') && ![...g.values()].some((ids) => ids.includes('Home.md')), 'the Main Note is not in any district');
ok(assignDistricts(nodes, 'Home.md', 'top').size === 2, '"top-level folders only" keeps Projects whole');

const L = computeCityLayout({ nodes, adj, mainId: 'Home.md', now: NOW }, null);
ok(L.buildings.length === nodes.size, 'one building per note');
ok(L.buildings[0].isMain && L.buildings[0].x === 0 && L.buildings[0].z === 0 && L.buildings.every((b) => b.isMain || b.h < L.buildings[0].h), 'the Main Note is the tallest tower, in the middle');
let overlap = 0;
for (let i = 0; i < L.buildings.length; i++) for (let j = i + 1; j < L.buildings.length; j++) {
  const a = L.buildings[i], b = L.buildings[j];
  if (Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.z - b.z) < (a.d + b.d) / 2) overlap++;
}
ok(overlap === 0, 'no two buildings overlap');
const D = L.districts;
ok(D.every((a, i) => D.every((b, j) => i === j || a.x1 <= b.x0 || b.x1 <= a.x0 || a.z1 <= b.z0 || b.z1 <= a.z0)), 'no two districts overlap');
const p0 = L.buildings.filter((b) => b.folder === 'Projects/P0'), di = D[p0[0].district], cx = (di.x0 + di.x1) / 2, cz = (di.z0 + di.z1) / 2;
const oldest = p0.reduce((a, b) => (a.ctime < b.ctime ? a : b)), newest = p0.reduce((a, b) => (a.ctime > b.ctime ? a : b));
ok(Math.hypot(oldest.x - cx, oldest.z - cz) <= Math.hypot(newest.x - cx, newest.z - cz), 'the oldest note sits nearer the district centre than the newest');
const today = L.buildings.find((b) => b.id === 'Daily/Today.md'), old = L.buildings.find((b) => b.id === 'Projects/P0/Note 0-0.md');
ok(today.lit > 0.9 && today.crane && old.lit === 0 && !old.crane, 'a note from today is lit with a crane; an old note is dark with none');
const small = L.buildings.find((b) => b.id === 'Projects/P1/Note 1-0.md'), big = L.buildings.find((b) => b.id === 'Projects/P1/Note 1-5.md');
ok(big.h > small.h, 'longer notes are taller');
ok(computeCityLayout({ nodes: new Map(), adj: new Map(), mainId: null, now: NOW }, null).buildings.length === 0, 'an empty vault gives an empty city');
log('all checks passed');
