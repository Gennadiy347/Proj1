// Node-тест физики (§6 PROMPT.md): раскладки вырезаются из app/js/main.js как есть,
// адаптер — настоящий Rapier из app/js/engines/rapier-engine.js.
// Логика сна/будилки — зеркало syncBlocks/wakeNeighbors из main.js.
// Запуск: node tools/physics-test.mjs [фильтр: shape|mat|n ...]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// --- вырезать раскладки из main.js (фактический код, не копия) ---
const mainSrc = fs.readFileSync(path.join(ROOT, 'app/js/main.js'), 'utf8');
const a = mainSrc.indexOf('function finishLayout');
const b = mainSrc.indexOf('const LAYOUTS');
if (a < 0 || b < 0) throw new Error('не нашёл раскладки в main.js');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mk = new Function(
  'clamp',
  mainSrc.slice(a, b) + '\nreturn { finishLayout, layoutRing, layoutSolid, layoutPyramid, layoutWall };'
);
const L = mk(clamp);

const { default: createRapierEngine } = await import(path.join(ROOT, 'app/js/engines/rapier-engine.js'));
const engine = await createRapierEngine();

const BLOCK_MATS = {
  wood:  { density: 650,  friction: 0.55 },
  stone: { density: 2500, friction: 0.72 },
  ice:   { density: 900,  friction: 0.18 },
};
const CORE_DENSITY = { iron: 7800, wolfram: 19300, stone: 2500, wood: 650 };

// --- зеркало состояния/цикла main.js (syncBlocks, wakeNeighbors, сон) ---
class Sim {
  constructor() {
    this.blocks = []; this.neighbors = []; this.handleIdx = new Map();
    this.cores = []; this.awakeBlocks = 0; this.simSinceFire = 0;
    this.origPos = null; this.counted = null; this.destroyed = 0;
    this.minBlockY = Infinity; this.minCoreY = Infinity;
    this.extent = 0; this.towerH = 0;
  }
  build(layoutFn, n, bmatId) {
    engine.destroyWorld();
    engine.createWorld();
    engine.addGround(0, -1, 0, 800, 1, 800);
    const bm = BLOCK_MATS[bmatId];
    const layout = layoutFn(n);
    this.extent = layout.extent; this.towerH = layout.h;
    this.origPos = new Float32Array(layout.pts.length * 3);
    this.counted = new Uint8Array(layout.pts.length);
    this.handleIdx = new Map(); this.blocks = []; this.cores = [];
    this.destroyed = 0; this.minBlockY = Infinity; this.minCoreY = Infinity;
    const grid = new Map();
    const gkey = (x, y, z) => Math.round(x * 2) + ',' + Math.round(y * 2) + ',' + Math.round(z * 2);
    layout.pts.forEach((p, i) => grid.set(gkey(p.x, p.y, p.z), i));
    const NB = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
    this.neighbors = layout.pts.map((p) =>
      NB.map(([dx, dy, dz]) => grid.get(gkey(p.x + dx, p.y + dy, p.z + dz)))
        .filter((v) => v !== undefined));
    layout.pts.forEach((pt, i) => {
      const h = engine.addBox(pt.x, pt.y, pt.z, 0.5, bm.density, bm.friction);
      this.origPos[i * 3] = pt.x; this.origPos[i * 3 + 1] = pt.y; this.origPos[i * 3 + 2] = pt.z;
      this.blocks.push({ i, h }); // в main.js: blocks.push({ i, h }) — ручка нужна будилке/сну
      this.handleIdx.set(h.handle, i);
    });
    engine.setSolver(layout.pts.length > 2500 ? 10 : 12);
    this.awakeBlocks = layout.pts.length;
    this.simSinceFire = 0;
    return layout;
  }
  wakeNeighbors(i) {
    const nb = this.neighbors[i];
    if (!nb) return;
    for (const j of nb) {
      const b = this.blocks[j];
      if (b && !b.woke) {
        const dy = this.origPos[j * 3 + 1] - this.origPos[i * 3 + 1];
        if (dy >= 0) { b.woke = true; engine.wakeBody(b.h); }
      }
    }
  }
  syncBlocks() {
    let awake = 0;
    const calm = this.simSinceFire > 12;
    const toSleep = [];
    engine.forActive((handle, p, q, body) => {
      const i = this.handleIdx.get(handle);
      if (i === undefined) return;
      if (p.y < this.minBlockY) this.minBlockY = p.y;
      const o = i * 3;
      const dx = p.x - this.origPos[o], dy = p.y - this.origPos[o + 1], dz = p.z - this.origPos[o + 2];
      const disp2 = dx * dx + dy * dy + dz * dz;
      if (this.counted && !this.counted[i] && disp2 > 2.25) { this.counted[i] = 1; this.destroyed++; }
      if (disp2 > 0.12) this.wakeNeighbors(i);
      if (calm) {
        const v = engine.getVel(body);
        const slow = v.x * v.x + v.y * v.y + v.z * v.z;
        const noFall = Math.abs(v.y) < 0.4;
        if (noFall && (slow < 1.44 || (slow < 9 && p.y < 2.5))) toSleep.push(body);
      }
      awake++;
    });
    for (const b of toSleep) engine.sleepBody(b);
    this.awakeBlocks = awake;
  }
  // фиксированные шаги по 1/60, как в браузерном цикле; стоп когда мир спит
  runSim(maxSec, needCore = null) {
    const t0 = this.simSinceFire;
    let steps = 0;
    while (this.simSinceFire - (needCore ? t0 : 0) < maxSec) {
      const coreMoving = this.cores.some((c) => !engine.isSleeping(c.h));
      if (this.awakeBlocks <= 0 && !coreMoving) break;
      const nsub = engine.step(1 / 60, 1 / 60, 3);
      if (nsub === 0) break;
      this.simSinceFire += nsub / 60;
      this.syncBlocks();
      for (const c of this.cores) {
        const t = engine.copyTransform(c.h);
        if (t.p.y < this.minCoreY) this.minCoreY = t.p.y;
        const v = engine.getVel(c.h);
        const sp = Math.hypot(v.x, v.y, v.z);
        if (!engine.isSleeping(c.h) && sp < 1.2 && t.p.y < c.r + 0.6) {
          c.slowT = (c.slowT || 0) + 1 / 60;
          if (c.slowT > 1.2) engine.sleepBody(c.h);
        } else c.slowT = 0;
      }
      steps++;
      if (steps > maxSec * 60 * 3) break;
    }
    return this.simSinceFire - t0;
  }
  displacements() {
    const out = new Array(this.blocks.length).fill(0);
    let minY = Infinity;
    for (const b of this.blocks) {
      const t = engine.copyTransform(b.h);
      const o = b.i * 3;
      out[b.i] = Math.hypot(t.p.x - this.origPos[o], t.p.y - this.origPos[o + 1], t.p.z - this.origPos[o + 2]);
      if (t.p.y < minY) minY = t.p.y;
    }
    return { out, minY };
  }
  fireCore(r, density, speed, from, to) {
    const dir = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const len = Math.hypot(...dir);
    const d = dir.map((v) => v / len);
    const vol = (4 / 3) * Math.PI * r * r * r;
    const h = engine.addSphere(from[0], from[1], from[2], r, density * vol);
    engine.launch(h, d[0] * speed, d[1] * speed, d[2] * speed);
    const c = { h, r, maxX: -Infinity };
    this.cores.push(c);
    for (const b of this.blocks) b.woke = false; // новый выстрел — новые события будилки
    this.simSinceFire = 0;
    return c;
  }
}

const sim = new Sim();
const filt = process.argv.slice(2);
const cases = [];
for (const shape of ['ring', 'solid', 'pyramid', 'wall'])
  for (const mat of ['wood', 'stone', 'ice'])
    cases.push({ shape, mat, n: 800 });
cases.push(
  { shape: 'ring', mat: 'ice', n: 100 },
  { shape: 'ring', mat: 'ice', n: 2000 },
  { shape: 'solid', mat: 'ice', n: 2000 },
  { shape: 'wall', mat: 'ice', n: 2000 },
  { shape: 'pyramid', mat: 'ice', n: 2000 },
  { shape: 'ring', mat: 'stone', n: 5000 },
  { shape: 'solid', mat: 'ice', n: 5000 },
  { shape: 'wall', mat: 'stone', n: 5000 },
  { shape: 'wall', mat: 'ice', n: 5000 },
  { shape: 'pyramid', mat: 'ice', n: 5000 },
);
const sel = cases.filter((c) =>
  filt.length === 0 || filt.some((f) => `${c.shape}|${c.mat}|${c.n}`.includes(f)));

let fail = 0;
for (const c of sel) {
  const t0 = Date.now();
  const layout = sim.build(L['layout' + c.shape[0].toUpperCase() + c.shape.slice(1)], c.n, c.mat);
  const settleT = sim.runSim(20);
  const afterBuild = sim.displacements();
  const fallenBuild = afterBuild.out.filter((d) => d > 1.5).length;
  const sleptAfterBuild = sim.awakeBlocks === 0;

  // выстрел: чугун 4 т (r=0.5), 65 м/с, цель — середина башни
  const target = [0, Math.min(sim.towerH * 0.45, 6), 0];
  const from = [-(sim.extent + 16), target[1] + 1.5, 0];
  const core = sim.fireCore(0.5, CORE_DENSITY.iron, 65, from, target);
  let maxCoreX = -Infinity;
  const shotT0 = sim.simSinceFire;
  while (sim.simSinceFire - shotT0 < 35) {
    const coreMoving = !engine.isSleeping(core.h);
    if (sim.awakeBlocks <= 0 && !coreMoving) break;
    const nsub = engine.step(1 / 60, 1 / 60, 3);
    if (nsub === 0) break;
    sim.simSinceFire += nsub / 60;
    sim.syncBlocks();
    const t = engine.copyTransform(core.h);
    // зеркало страховки из main.js syncCores
    if (t.p.y < core.r * 0.55) { // и спящее: Rapier может усыпить ядро, уже вжатое в пол
      engine.teleport(core.h, t.p.x, core.r + 0.05, t.p.z);
      engine.copyTransform(core.h);
    }
    if (t.p.x > maxCoreX) maxCoreX = t.p.x;
    if (t.p.y < sim.minCoreY) sim.minCoreY = t.p.y;
    const v = engine.getVel(core.h);
    const sp = Math.hypot(v.x, v.y, v.z);
    if (!engine.isSleeping(core.h) && sp < 1.2 && t.p.y < core.r + 0.6) {
      core.slowT = (core.slowT || 0) + 1 / 60;
      if (core.slowT > 1.2) engine.sleepBody(core.h);
    } else core.slowT = 0;
  }
  const shotT = sim.simSinceFire - shotT0;
  const endState = sim.displacements();
  const underFloor = endState.minY < 0.34;
  const problems = [];
  if (fallenBuild > 0) problems.push(`упало при постройке: ${fallenBuild}`);
  if (!sleptAfterBuild) problems.push(`не уснула после постройки (активных ${sim.awakeBlocks})`);
  if (sim.destroyed === 0) problems.push('ядро НЕ разрушило башню');
  if (sim.awakeBlocks > 0) problems.push(`мир не спит после выстрела (активных ${sim.awakeBlocks})`);
  if (sim.minCoreY < 0.2) problems.push(`ядро туннелировало под пол (min y=${sim.minCoreY.toFixed(2)})`);
  if (underFloor) problems.push(`блоки под полом (min y=${endState.minY.toFixed(2)})`);
  if (problems.length) fail++;
  console.log(
    `${problems.length ? 'FAIL' : 'OK  '} ${c.shape}/${c.mat}/${c.n} [${layout.pts.length} бл, ${layout.layers} сл] ` +
    `постройка: ${settleT.toFixed(1)}с упало=${fallenBuild} | выстрел: ${shotT.toFixed(1)}с разрушено=${sim.destroyed} ` +
    `coreXmax=${maxCoreX.toFixed(1)} ext=${sim.extent.toFixed(1)} coreMinY=${sim.minCoreY.toFixed(2)} minBlockY=${endState.minY.toFixed(2)} ` +
    `(${((Date.now() - t0) / 1000).toFixed(1)}с)${problems.length ? ' :: ' + problems.join('; ') : ''}`
  );
}
console.log(fail ? `\nИТОГО: провалов ${fail}/${sel.length}` : `\nИТОГО: все ${sel.length} кейсов чисто`);
process.exit(fail ? 1 : 0);
