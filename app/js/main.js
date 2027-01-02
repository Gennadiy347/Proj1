import * as THREE from 'three';
import { OrbitControls } from '../lib/OrbitControls.js';
import { TowerSim, BLOCK_MATS, CORE_MATS, PRESETS, presetPieceCount, presetComposition, MAT_CODE } from './sim.js?v=2.7.1';
import { Sfx } from './sfx.js?v=2.7.1';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// защищённая обвязка UI: если элемента нет (смешанный кэш версий) — не падаем,
// а пропускаем. Чёрный экран из-за "старый JS + новый HTML" больше невозможен.
function on(id, ev, fn) {
  const el = $(id);
  if (el) el.addEventListener(ev, fn);
  else console.warn('[tower] нет элемента #' + id + ' — пропускаю обработчик');
}
const APP_VERSION = 'v2.8.0';

/* ================= параметры ================= */
// Количество блоков больше не задаётся ползунком: у каждого типа строения
// 5 готовых вариантов (пресетов) с разным размером — sim.PRESETS (v2.4.1).
// чугун на каменных башнях почти не пробивает (4 т против блоков по 2.5 т) —
// свежеустановленным даём вольфрамовое ядро: первый выстрел должен ломать башню
const params = { variant: 1, coreR: 0.5, speed: 40, shape: 'ring', bMat: 'stone', cMat: 'wolfram', proj: 'normal', sound: true };
try { Object.assign(params, JSON.parse(localStorage.getItem('towerParams') || '{}')); } catch (e) { /* по умолчанию */ }

const SHAPE_META = {
  ring:    'Кольцо',
  solid:   'Сплошная',
  pyramid: 'Пирамида',
  wall:    'Стена',
  castle:  'Замок',
  jenga:   'Дженга',
  hut:     'Дома',
  temple:  'Храм',
  twin:    'Два замка',
  spire:   'Шпиль',
  bridge:  'Мост',
};
// Физика материалов (плотность/трение) живёт в sim.js (BLOCK_MATS/CORE_MATS) —
// здесь только визуальные палитры блоков и внешний вид ядер.
const BLOCK_PALETTE = {
  wood:  { hue: [0.055, 0.105], sat: [0.38, 0.55], light: [0.34, 0.55] },
  stone: { hue: [0.60, 0.66],  sat: [0.01, 0.07], light: [0.40, 0.62] },
  ice:   { hue: [0.52, 0.58],  sat: [0.22, 0.45], light: [0.62, 0.85] },
  glass: { hue: [0.50, 0.56],  sat: [0.30, 0.55], light: [0.70, 0.86] },
};
const CORE_VISUAL = {
  iron:    { color: 0x39404a, metalness: 0.9,  roughness: 0.28 },
  wolfram: { color: 0x27303e, metalness: 0.95, roughness: 0.18 },
  stone:   { color: 0x8a7f72, metalness: 0.05, roughness: 0.9 },
  wood:    { color: 0x9a6a3c, metalness: 0.0,  roughness: 0.85 },
};

if (!SHAPE_META[params.shape]) params.shape = 'ring';
if (!BLOCK_MATS[params.bMat]) params.bMat = 'stone';
if (!CORE_MATS[params.cMat]) params.cMat = 'wolfram';
if (!['normal', 'shotgun', 'giant'].includes(params.proj)) params.proj = 'normal';
params.sound = params.sound !== false;
if (!Number.isInteger(params.variant) || params.variant < 0 || params.variant > 4) params.variant = 1;
if (!Number.isFinite(params.coreR) || params.coreR < 0.3 || params.coreR > 1.5) params.coreR = 0.5;
if (!Number.isFinite(params.speed) || params.speed < 15 || params.speed > 150) params.speed = 40;

function saveParams() { try { localStorage.setItem('towerParams', JSON.stringify(params)); } catch (e) { /* ignore */ } }

/* ================= three.js сцена ================= */
const canvas = $('scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (e) {
  document.body.innerHTML = '<div class="fatal">К сожалению, WebGL недоступен на этом устройстве или браузере.</div>';
  throw e;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // дешевле PCFSoft, почти та же картинка
renderer.shadowMap.autoUpdate = false;        // тени пересчитываются только когда сцена живая
renderer.shadowMap.needsUpdate = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();

(function makeSky() {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0.0, '#33639f');
  gr.addColorStop(0.45, '#7ea8d4');
  gr.addColorStop(0.8, '#c6dcea');
  gr.addColorStop(1.0, '#e4edf3');
  g.fillStyle = gr;
  g.fillRect(0, 0, 32, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  scene.background = tex;
  scene.environment = tex;
})();

scene.fog = new THREE.Fog(0xdfeaf2, 80, 500);

const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.maxPolarAngle = Math.PI / 2 - 0.05;
controls.minDistance = 3;
controls.maxDistance = 250; // до первой постройки: иначе тап зума схлопывал камеру в цель (maxDistance по умолчанию 0)

const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024); // упрощённые тени: 1024 вместо 2048 — вдвое дешевле
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun);
scene.add(sun.target);

scene.add(new THREE.HemisphereLight(0xbcd7ff, 0x6b5b4c, 0.55));

(function makeGround() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#8e9683';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 9000; i++) {
    const v = Math.random();
    g.fillStyle = v < 0.5 ? 'rgba(60,70,50,0.16)' : 'rgba(190,200,170,0.13)';
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(70, 70);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1600, 1600),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
})();

/* ================= состояние ================= */
// Вся физика (блоки, ядра, сон, будилка, счётчики) живёт в TowerSim (sim.js).
// Здесь — только three-объекты и UI-состояние.
let engine = null;
let sim = null;
let blockMesh = null;
let wedgeMesh = null;          // треугольные призмы — отдельный InstancedMesh
let pieceToWedge = null;       // индекс куска -> слот в wedgeMesh (или -1)
let built = false;
let barrelMode = false;        // режим бочек с порохом (v2.8.0)
const barrels = [];            // { h, mesh } — тела живут в Rapier-мире sim
const BARREL_MAX = 24;
let towerH = 10, towerExtent = 8;
let shake = 0;
let switching = false;        // идёт загрузка физического движка

// перекрестие: доля экрана 0..1 (можно тянуть пальцем)
let crossFx = 0.5, crossFy = 0.5;
let aiming = false;           // палец тащит перекрестие
const AIM_GRAB_R = 60;        // радиус захвата, px

const blockGeo = new THREE.BoxGeometry(0.97, 0.97, 0.97);

// Клин-призма (v2.8.0): основание — прямоугольник ±0.485, конёк вдоль X на
// высоте +0.485 при z=0. Совпадает с коллайдером sim.addWedge (масштаб инстанса
// half*2/0.97 ставит вершину конька ровно на +hy). Грани вручную, без индекса.
const wedgeGeo = (() => {
  const a = 0.485;
  const A = [-a, -a, -a], B = [a, -a, -a], C = [a, -a, a], D = [-a, -a, a];
  const E = [-a, a, 0], F = [a, a, 0];
  const tris = [
    A, B, C, A, C, D,   // основание (нормаль -Y)
    C, E, D, C, F, E,   // скат +Z
    A, E, B, B, E, F,   // скат -Z
    B, F, C,            // торец +X
    A, D, E,            // торец -X
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
})();
const wedgeMat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.02, side: THREE.DoubleSide });
const blockMat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.02 });

const _M = new THREE.Matrix4();
const _P = new THREE.Vector3();
const _Q = new THREE.Quaternion();
const _S = new THREE.Vector3(1, 1, 1);
const _cross2 = new THREE.Vector2(0, 0);
const _ray = new THREE.Raycaster();

const coreMatCache = {};
function getCoreMat(id) {
  if (!coreMatCache[id]) {
    const m = CORE_VISUAL[id];
    coreMatCache[id] = new THREE.MeshStandardMaterial({
      color: m.color, metalness: m.metalness, roughness: m.roughness,
    });
  }
  return coreMatCache[id];
}

// геометрия ядер кэшируется по радиусу: каждый выстрел больше не строит
// новую сферу на ~1000 вершин (дробовик плодил 8 за выстрел)
const coreGeoCache = new Map();
function getCoreGeo(r) {
  const k = Math.round(r * 1000);
  if (!coreGeoCache.has(k)) coreGeoCache.set(k, new THREE.SphereGeometry(r, 36, 24));
  return coreGeoCache.get(k);
}

/* Раскладки башен (LAYOUTS) и материалы физики переехали в sim.js:
   TowerSim строит из них миры, Node-тест импортирует тот же модуль. */

/* ================= построение ================= */
function setCrosshair(on) {
  $('crosshair').classList.toggle('hidden', !on);
}

// aim-драг: capture-фаза (document) перехватывает касания РАНЬШЕ OrbitControls;
// касание рядом с перекрестием тащит прицел, камера остаётся на месте
function aimPointers() {
  document.addEventListener('pointerdown', (e) => {
    if (!built || barrelMode || e.target !== canvas || e.pointerType === 'mouse' && e.button !== 0) return;
    const dx = e.clientX - crossFx * window.innerWidth;
    const dy = e.clientY - crossFy * window.innerHeight;
    if (dx * dx + dy * dy < AIM_GRAB_R * AIM_GRAB_R) {
      aiming = true;
      e.stopPropagation();
    }
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!aiming) return;
    e.stopPropagation();
    crossFx = clamp(e.clientX / window.innerWidth, 0.05, 0.95);
    crossFy = clamp(e.clientY / window.innerHeight, 0.07, 0.93);
    updateCrosshairPos();
  }, true);
  const stop = () => { aiming = false; };
  document.addEventListener('pointerup', stop, true);
  document.addEventListener('pointercancel', stop, true);
}

function clearSceneObjects() {
  // тела снесёт sim.build() через destroyWorld — здесь только меши
  if (sim) for (const c of sim.cores) { if (c.mesh) scene.remove(c.mesh); } // геометрия/материал ядер кэшированы
  if (blockMesh) { scene.remove(blockMesh); blockMesh.dispose(); blockMesh = null; }
  if (wedgeMesh) { scene.remove(wedgeMesh); wedgeMesh.dispose(); wedgeMesh = null; pieceToWedge = null; }
  clearBarrels(); // тела снесёт buildPreset (destroyWorld) — здесь только меши
}

function blockColor(col, matId) {
  const m = BLOCK_PALETTE[matId || params.bMat] || BLOCK_PALETTE.stone;
  const h = m.hue[0] + Math.random() * (m.hue[1] - m.hue[0]);
  const s = m.sat[0] + Math.random() * (m.sat[1] - m.sat[0]);
  const l = m.light[0] + Math.random() * (m.light[1] - m.light[0]);
  col.setHSL(h, s, l);
}

// матрица одного куска в его меш (блок или клин); сломанный кусок — нулевой масштаб
const _Z = new THREE.Vector3(0, 0, 0);
function setPieceMatrix(i) {
  const o = i * 3, qo = i * 4;
  _P.set(sim.pos[o], sim.pos[o + 1], sim.pos[o + 2]);
  _Q.set(sim.quat[qo], sim.quat[qo + 1], sim.quat[qo + 2], sim.quat[qo + 3]);
  if (sim.broken[i]) _S.copy(_Z);
  else _S.set(sim.half[o] * 2 / 0.97, sim.half[o + 1] * 2 / 0.97, sim.half[o + 2] * 2 / 0.97);
  _M.compose(_P, _Q, _S);
  if (pieceToWedge && pieceToWedge[i] >= 0) wedgeMesh.setMatrixAt(pieceToWedge[i], _M);
  else blockMesh.setMatrixAt(i, _M);
}
function markMeshDirty(mesh, minI, maxI) {
  const im = mesh.instanceMatrix;
  if (typeof im.addUpdateRange === 'function') im.addUpdateRange(minI * 16, (maxI - minI + 1) * 16);
  else {
    if (!im.updateRanges) im.updateRanges = [];
    im.updateRanges.push({ start: minI * 16, count: (maxI - minI + 1) * 16 });
  }
  im.needsUpdate = true;
}

function syncDirtyFromSim() {
  if (!blockMesh || !sim) return;
  const list = sim.dirtyList;
  if (!list.length) return;
  let minB = Infinity, maxB = -Infinity, minW = Infinity, maxW = -Infinity;
  for (const i of list) {
    setPieceMatrix(i);
    const w = pieceToWedge ? pieceToWedge[i] : -1;
    if (w >= 0) { if (w < minW) minW = w; if (w > maxW) maxW = w; }
    else { if (i < minB) minB = i; if (i > maxB) maxB = i; }
  }
  if (minB <= maxB) markMeshDirty(blockMesh, minB, maxB);
  if (wedgeMesh && minW <= maxW) markMeshDirty(wedgeMesh, minW, maxW);
  list.length = 0;
}

function syncAllFromSim() {
  for (let i = 0; i < sim.count; i++) setPieceMatrix(i);
  blockMesh.instanceMatrix.needsUpdate = true;
  if (wedgeMesh) wedgeMesh.instanceMatrix.needsUpdate = true;
}

// Пред-оседание при постройке: крутим шаги кусками (бюджет 90 мс на кусок,
// уступка кадру между кусками), пока мир не уснёт по правилам sim.js.
// Башня появляется уже спящей — устройство не тратит первые секунды на
// «оседание в 5 FPS», ради которого весь v2 и затевался.
async function preSettle() {
  setLoading(true, 'Оседание башни…');
  const MAX_STEPS = 360;
  const t0 = performance.now();
  let steps = 0;
  while (steps < MAX_STEPS && !sim.isIdle()) {
    sim.beginFrame();
    const c0 = performance.now();
    while (steps < MAX_STEPS && performance.now() - c0 < 90) {
      sim.stepOnce();
      steps++;
      if (sim.isIdle()) break;
    }
    syncDirtyFromSim();
    renderer.shadowMap.needsUpdate = true;
    if (beacon) {
    const showB = siegeMode && siegeLevelIdx >= 0 && !siegeDone &&
      (['target', 'depot', 'chain', 'crush'].includes(SIEGE_LEVELS[siegeLevelIdx].kind));
    beacon.visible = !!showB;
    if (showB) {
      const ph = performance.now() * 0.004;
      beacon.scale.setScalar(1 + 0.16 * Math.sin(ph));
      beacon.position.y = beaconY + 0.25 * Math.sin(ph * 0.7);
      beacon.rotation.z += 0.012;
    }
  }
  updateTrajectory();

  renderer.render(scene, camera);
    if (performance.now() - t0 > 5000) break;
    await nextFrame();
  }
  sim.beginFrame();
}

async function rebuild() {
  if (!engine || !sim) return;
  setLoading(true, 'Построение башни…');
  clearSceneObjects();
  const info = sim.buildPreset(params.shape, params.variant, params.bMat);
  towerH = info.h;
  towerExtent = info.extent;

  blockMesh = new THREE.InstancedMesh(blockGeo, blockMat, info.pts.length);
  blockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  blockMesh.castShadow = true;
  blockMesh.receiveShadow = true;
  // клинья — второй InstancedMesh; кусок-клин в блоковом меше прячем нулевым масштабом
  pieceToWedge = new Int32Array(info.pts.length).fill(-1);
  let wedgeCount = 0;
  for (let i = 0; i < info.pts.length; i++) if (sim.wedgeFlag[i]) pieceToWedge[i] = wedgeCount++;
  if (wedgeCount) {
    wedgeMesh = new THREE.InstancedMesh(wedgeGeo, wedgeMat, wedgeCount);
    wedgeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    wedgeMesh.castShadow = true;
    wedgeMesh.receiveShadow = true;
    scene.add(wedgeMesh);
  }
  const col = new THREE.Color();
  const codeMat = [params.bMat, 'wood', 'stone', 'ice', 'glass']; // matCode 0..4
  for (let i = 0; i < info.pts.length; i++) {
    blockColor(col, codeMat[sim.matCode[i]] || params.bMat);
    if (pieceToWedge[i] >= 0) wedgeMesh.setColorAt(pieceToWedge[i], col);
    else blockMesh.setColorAt(i, col);
  }
  if (blockMesh.instanceColor) blockMesh.instanceColor.needsUpdate = true;
  if (wedgeMesh && wedgeMesh.instanceColor) wedgeMesh.instanceColor.needsUpdate = true;
  scene.add(blockMesh);
  if (wedgeCount) { // слоты клиньев в блоковом меше — нулевые (меш клина рисует их сам)
    const Zm = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < info.pts.length; i++) if (pieceToWedge[i] >= 0) blockMesh.setMatrixAt(i, Zm);
  }
  syncAllFromSim();

  frameTower();
  built = true;
  $('btnFire').disabled = false;
  setCrosshair(!barrelMode);
  resetCrosshair();

  await preSettle();
  syncAllFromSim(); // финальная картинка — точно по уснувшим телам

  toast(`«${info.presetName || SHAPE_META[params.shape]}» из ${BLOCK_MATS[params.bMat].label.toLowerCase()}: ${info.pts.length} эл. · ${info.layers} сл`, 2000);
  if (info.pts.length > 2500) {
    toast(`${info.pts.length} блоков: башня уже осела и спит`, 3500);
  }
}

function frameTower() {
  const h = Math.max(towerH, 6);
  const dist = Math.max(12, h * 1.35, towerExtent * 2.3);
  camera.position.set(dist * 0.72, h * 0.85, dist * 0.72);
  controls.target.set(0, h * 0.42, 0);
  controls.minDistance = 3;
  controls.maxDistance = dist * 3.2;
  controls.update();

  sun.position.set(h * 1.1, h * 2.4, h * 0.9);
  const sc = sun.shadow.camera;
  const ext = (h + towerExtent) * 0.95 + 6;
  sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext;
  sc.near = 1; sc.far = h * 6 + 80;
  sc.updateProjectionMatrix();

  scene.fog.near = dist * 1.2;
  scene.fog.far = dist * 7;
}

/* ================= прицел перекрестием ================= */
// перекрестие можно тащить пальцем: aim-драг не вращает камеру,
// обычный драг вне перекрестия — вращает (OrbitControls)
function updateCrosshairPos() {
  const el = $('crosshair');
  el.style.left = (crossFx * window.innerWidth) + 'px';
  el.style.top = (crossFy * window.innerHeight) + 'px';
}

function resetCrosshair() { crossFx = 0.5; crossFy = 0.5; updateCrosshairPos(); }

// точка прицеливания: луч из камеры ПОД перекрестием → башня → земля → горизонт
function aimTarget() {
  _cross2.set(crossFx * 2 - 1, -(crossFy * 2 - 1));
  _ray.setFromCamera(_cross2, camera);
  const meshes = wedgeMesh ? [blockMesh, wedgeMesh] : [blockMesh];
  if (blockMesh) {
    const hits = _ray.intersectObjects(meshes, false);
    if (hits.length) return hits[0].point.clone();
  }
  const dir = _ray.ray.direction;
  if (dir.y < -1e-4) {
    const t = -camera.position.y / dir.y;
    if (t > 0) return camera.position.clone().addScaledVector(dir, t);
  }
  return camera.position.clone().addScaledVector(dir, 80);
}

// спавн одного снаряда: позицию и формулу безопасной дистанции считает main,
// тело создаёт TowerSim (sim.fireCore)
function makeCore(r, density, speed, dir, dist) {
  // спавн всегда ПЕРЕД камерой на безопасном расстоянии: минимум r+1.2 (иначе
  // шар рождался у самого носа и «закрывал экран»), не дальше 3.5;
  // для крупных ядер (гигант r≈2) отодвигаем сильнее — r*2.8, чтобы не занимал кадр
  const d = Math.max(r + 1.2, Math.min(3.5, dist - r - 0.1), r * 2.8);
  const spawn = camera.position.clone().addScaledVector(dir, d);
  spawn.y = Math.max(spawn.y, r + 0.05);

  const { core, removed } = sim.fireCore(r, density, speed, spawn.x, spawn.y, spawn.z, dir.x, dir.y, dir.z);
  if (removed && removed.mesh) scene.remove(removed.mesh); // геометрия кэширована — не dispose

  const mesh = new THREE.Mesh(getCoreGeo(r), getCoreMat(params.cMat));
  mesh.castShadow = true;
  mesh.position.copy(spawn);
  scene.add(mesh);
  core.mesh = mesh;
  return core;
}

function fire() {
  if (!built || !engine || !sim) return;
  if (barrelMode) { detonateAll(); return; } // кнопка «ВЗРЫВ» в режиме бочек
  if (siegeMode && siegeLevelIdx >= 0) {
    if (siegeDone) return;
    if (siegeShots <= 0) { toast('🏰 Выстрелы кончились — открой ⚙ и попробуй ещё раз'); return; }
    siegeShots--; siegeFired++;
    if (!siegeFirstShotAt) siegeFirstShotAt = performance.now(); // таймер «горячего штурма»
    if (siegeShots <= 0) $('btnFire').disabled = true;
  }
  const cm = CORE_MATS[params.cMat];
  const target = aimTarget();
  const dist = target.distanceTo(camera.position);
  const dir0 = target.clone().sub(camera.position);
  dir0.normalize();

  if (params.proj === 'shotgun') {
    // пучок из 8 мелких ядер с разбросом
    const r = Math.max(0.14, params.coreR * 0.42);
    const up = new THREE.Vector3(0, 1, 0);
    const u = new THREE.Vector3().crossVectors(dir0, up);
    if (u.lengthSq() < 1e-6) u.set(1, 0, 0); // прицел почти вертикален — любая перпендикулярная ось
    u.normalize();
    const v = new THREE.Vector3().crossVectors(dir0, u).normalize();
    for (let k = 0; k < 8; k++) {
      const dir = dir0.clone()
        .addScaledVector(u, (Math.random() - 0.5) * 0.16)
        .addScaledVector(v, (Math.random() - 0.5) * 0.16)
        .normalize();
      const sp = params.speed * (0.92 + Math.random() * 0.16);
      makeCore(r, cm.density, sp, dir, dist);
    }
  } else if (params.proj === 'giant') {
    const r = Math.min(2.0, params.coreR * 1.6);
    makeCore(r, cm.density, params.speed, dir0, dist);
  } else {
    makeCore(params.coreR, cm.density, params.speed, dir0, dist);
  }

  // новый выстрел — новые события потери опоры у будилки (sim.onFire)
  sim.onFire();

  sfx.shot(); // внутри: init/resume по жесту пользователя + гейт тумблера
  shake = params.proj === 'giant' ? 0.9 : 0.55;
}

/* ================= звук: событийный, без фонового шума (sfx.js) ================= */
// Никакого зацикленного rumble: shot/boom — по событиям, грохот — по приросту
// счётчика разрушений, редкие стуки — по выборке скоростей блоков. Планировщик
// update() зовётся каждый кадр, но внутри не чаще 120 мс и усыпляет контекст
// в тишине (подробно — шапка sfx.js, тесты — tools/sfx-test.mjs).
const sfx = new Sfx(
  () => params.sound,
  () => (sim ? sim.randomActiveSpeed() : 0),
);

/* ================= синхронизация ядер -> графика ================= */
// Трансформации ядер TowerSim ведёт сам (sim.stepOnce); здесь только меши и звук.
function syncCoresMeshes() {
  for (const c of sim.cores) {
    if (c.boom && !c._boomPlayed) {
      c._boomPlayed = true;
      sfx.boom();
      shake = Math.max(shake, 0.75);
    }
    if (c.mesh) {
      c.mesh.position.set(c.x, c.y, c.z);
      c.mesh.quaternion.set(c.qx, c.qy, c.qz, c.qw);
    }
  }
}


/* ================= бочки с порохом (v2.8.0) ================= */
// Отдельный режим: тапом по земле ставим бочки (тела Rapier в мире sim),
// кнопка «ВЗРЫВ» подрывает их с цепной реакцией. Импульсы взрыва будят мир
// через sim.explodeAt; летящие бочки толкают соседние своим импульсом здесь.
const barrelGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.6, 16);
const barrelBandGeo = new THREE.CylinderGeometry(0.465, 0.465, 0.09, 16);
const barrelMat = new THREE.MeshStandardMaterial({ color: 0x9c3a26, roughness: 0.55, metalness: 0.3 });
const barrelBandMat = new THREE.MeshStandardMaterial({ color: 0x363c44, roughness: 0.4, metalness: 0.8 });

function makeBarrelMesh() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(barrelGeo, barrelMat);
  body.castShadow = true;
  g.add(body);
  for (const y of [-0.18, 0.18]) {
    const band = new THREE.Mesh(barrelBandGeo, barrelBandMat);
    band.position.y = y;
    g.add(band);
  }
  return g;
}

function clearBarrels() {
  for (const b of barrels) scene.remove(b.mesh);
  barrels.length = 0;
}

function placeBarrel(x, z, opts = {}) {
  if (!engine || !sim) return;
  if (barrels.length >= BARREL_MAX) { // лишняя старая бочка убирается тихо
    const old = barrels.shift();
    engine.remove(old.h);
    scene.remove(old.mesh);
  }
  const by = opts.y !== undefined ? opts.y : 0.34;
  const h = engine.addBarrel(x, by, z);
  const mesh = makeBarrelMesh();
  mesh.position.set(x, by, z);
  scene.add(mesh);
  barrels.push({ h, mesh, depot: !!opts.depot });
  spawnDust(x, 0.4, z, 0x9c3a26, 5, 1.2);
}

function syncBarrels() {
  for (let i = barrels.length - 1; i >= 0; i--) {
    const b = barrels[i];
    if (engine._alive && !engine._alive(b.h)) { scene.remove(b.mesh); barrels.splice(i, 1); continue; }
    const t = b.h.translation();
    const q = b.h.rotation();
    b.mesh.position.set(t.x, t.y, t.z);
    b.mesh.quaternion.set(q.x, q.y, q.z, q.w);
  }
}
const barrelsMoving = () => barrels.some((b) => !engine.isSleeping(b.h));

function explodeBarrel(b) {
  const i = barrels.indexOf(b);
  if (i < 0) return; // уже взорвана/убрана
  barrels.splice(i, 1);
  const t = b.h.translation();
  if (b.depot) siegeDepotBoom = true; // пороховой склад осады сдетонировал
  if (siegeMode) siegeBooms++; // счётчик цепочки («Цепная реакция»)
  engine.remove(b.h);
  scene.remove(b.mesh);
  sim.explodeAt(t.x, t.y + 0.2, t.z, 8, 32);
  // соседние бочки разлетаются импульсом и могут сдетонировать от своих соседей
  for (const o of barrels) {
    const p = o.h.translation();
    const dx = p.x - t.x, dy = p.y - t.y, dz = p.z - t.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > 0.01 && d < 8) {
      const m = engine.bodyMass(o.h) * 14 * (1 - d / 8);
      engine.applyImpulse(o.h, (dx / d) * m, (dy / d + 0.5) * m, (dz / d) * m);
    }
  }
  // цепная реакция: соседние бочки взрываются с задержкой (и в песочнице тоже)
  for (const o of [...barrels]) {
    const p = o.h.translation();
    if (Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z) < 6.5) setTimeout(() => explodeBarrel(o), 120);
  }
  spawnFlash(t.x, t.y + 0.3, t.z);
  spawnDust(t.x, t.y + 0.3, t.z, 0xff9a3c, 22, 5);
  spawnDust(t.x, t.y + 0.5, t.z, 0x8a8378, 14, 3);
  shake = Math.max(shake, 1.0);
  sfx.crash(1);
}

function detonateAll() {
  if (!barrels.length) { toast('Сначала поставь бочки: тапай по земле', 2200); return; }
  const t0 = barrels[0].h.translation();
  const order = [...barrels].sort((a, b) => {
    const pa = a.h.translation(), pb = b.h.translation();
    return (Math.hypot(pa.x - t0.x, pa.z - t0.z) - Math.hypot(pb.x - t0.x, pb.z - t0.z));
  });
  order.forEach((b, i) => setTimeout(() => explodeBarrel(b), i * 95));
}

// тап по канвасу (не drag): в режиме бочек ставит бочку в точку земли
function barrelTaps() {
  let downX = 0, downY = 0, downT = 0;
  canvas.addEventListener('pointerdown', (e) => { downX = e.clientX; downY = e.clientY; downT = performance.now(); });
  canvas.addEventListener('pointerup', (e) => {
    if (!barrelMode || !engine || !sim) return;
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
    if (moved > 14 || performance.now() - downT > 450) return; // это был вращение камеры
    _cross2.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    _ray.setFromCamera(_cross2, camera);
    const pt = new THREE.Vector3();
    if (_ray.ray.intersectPlane(_groundPlane, pt)) {
      const d = Math.hypot(pt.x, pt.z);
      if (d > 70) { pt.x *= 70 / d; pt.z *= 70 / d; }
      placeBarrel(pt.x, pt.z);
      if (barrels.length === 1) toast('Бочка на месте! Ещё? Потом — ВЗРЫВ 💥', 2000);
    }
  });
}
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);


/* ================= кампания «Осада» (v2.8.0) ================= */
// Уровни-штурмы на том же TowerSim: цель (разрушь % / урони донжон / пробей
// стену / взорви склад), лимит выстрелов, ветер (боковое ускорение ядер),
// звёзды за экономность, разблокировка следующего уровня. Прогресс —
// localStorage towerSiege. Цели вычисляются по home-позициям кусков после
// постройки; засчитываются counted (сдвиг >1.5 м) или broken куски.
const SIEGE_LEVELS = [
  { name: 'Первый выстрел', shape: 'castle', variant: 0, bMat: 'wood', kind: 'destroy', pct: 30, shots: 5, par: 2, wind: 0 },
  { name: 'Стеклянный дом', shape: 'castle', variant: 0, bMat: 'glass', kind: 'destroy', pct: 55, shots: 4, par: 2, wind: 0 },
  { name: 'Пороховой склад', shape: 'castle', variant: 1, bMat: 'wood', kind: 'depot', pct: 100, shots: 4, par: 1, wind: 0 },
  { name: 'Топчи дженгу', shape: 'jenga', variant: 0, bMat: 'wood', kind: 'tower', pct: 45, shots: 5, par: 3, wind: 0 },
  { name: 'Двубашенный', shape: 'castle', variant: 2, bMat: 'stone', kind: 'destroy', pct: 40, shots: 6, par: 3, wind: 0 },
  { name: 'Восточный ветер', shape: 'castle', variant: 3, bMat: 'wood', kind: 'destroy', pct: 45, shots: 6, par: 3, wind: 5 },
  { name: 'Урони донжон', shape: 'castle', variant: 1, bMat: 'wood', kind: 'tower', pct: 45, shots: 5, par: 2, wind: 0 },
  { name: 'Храм', shape: 'temple', variant: 1, bMat: 'wood', kind: 'destroy', pct: 35, shots: 6, par: 3, wind: 0 },
  { name: 'Вершина пирамиды', shape: 'pyramid', variant: 2, bMat: 'stone', kind: 'tower', pct: 50, shots: 6, par: 3, wind: 0 },
  { name: 'Склад под охраной', shape: 'castle', variant: 1, bMat: 'wood', kind: 'depot', pct: 100, shots: 4, par: 2, wind: 0, protect: { max: 25 } },
  { name: 'Крепость', shape: 'castle', variant: 3, bMat: 'stone', kind: 'destroy', pct: 45, shots: 7, par: 4, wind: -3 },
  { name: 'Двор', shape: 'hut', variant: 2, bMat: 'wood', kind: 'destroy', pct: 50, shots: 6, par: 3, wind: 0 },
  { name: 'Флаг цитадели', shape: 'castle', variant: 4, bMat: 'wood', kind: 'target', pct: 100, shots: 4, par: 2, wind: 0, forceCmat: 'iron' },
  { name: 'Стеклянный храм', shape: 'temple', variant: 2, bMat: 'wood', kind: 'destroy', pct: 50, shots: 5, par: 3, wind: 0 },
  { name: 'Цитадель', shape: 'castle', variant: 4, bMat: 'wood', kind: 'destroy', pct: 45, shots: 8, par: 4, wind: 0 },
  { name: 'Посёлок', shape: 'hut', variant: 4, bMat: 'ice', kind: 'destroy', pct: 50, shots: 8, par: 4, wind: -4 },
  { name: 'Донжон крепости', shape: 'castle', variant: 3, bMat: 'wood', kind: 'tower', pct: 50, shots: 6, par: 3, wind: 2 },
  { name: 'Штурм', shape: 'twin', variant: 4, bMat: 'wood', kind: 'destroy', pct: 45, shots: 10, par: 6, wind: 3 },
  { name: 'Цепная реакция', shape: 'temple', variant: 1, bMat: 'wood', kind: 'chain', pct: 100, need: 7, shots: 3, par: 1, wind: 0, note: '🧨 Одна искра — и весь храм в огне: попади в любую бочку на платформе!' },
  { name: 'Не тронь стекло', shape: 'temple', variant: 2, bMat: 'wood', kind: 'clean', pct: 45, maxBroken: 8, shots: 5, par: 2, wind: 0, note: '🔷 Стеклянный храм: разрушай аккуратно — разбито может быть не больше 8 кусков стекла!' },
  { name: 'Снеси шпиль', shape: 'spire', variant: 0, bMat: 'stone', kind: 'crush', pct: 35, shots: 6, par: 3, wind: 0, note: '🗼 Каменный маяк: урони его высоту минимум на 35%. Бей в середину основания!' },
  { name: 'Мост через ров', shape: 'bridge', variant: 1, bMat: 'stone', kind: 'destroy', pct: 50, shots: 5, par: 2, wind: 0, note: '🌉 Каменный мост: выбей пирс или обруши палубу — пролёт сложится сам.' },
  { name: 'Горячий штурм', shape: 'castle', variant: 1, bMat: 'wood', kind: 'destroy', pct: 45, shots: 6, par: 2, wind: 0, timeLimit: 15, note: '⏱ Замок надо разрушить за 15 секунд после первого выстрела!' },
  { name: 'Точный расчёт', shape: 'castle', variant: 1, bMat: 'wood', kind: 'depot', pct: 100, shots: 5, par: 2, wind: 4, protect: { max: 15 }, note: '⚠ Склад под двойной охраной: донжон — не больше 15% повреждений, а ветер сносит ядра!' },
];
let siegeMode = false;
let siegeLevelIdx = -1;
let selectedLevel = 0;
let siegeShots = 0, siegeFired = 0, siegePct = 0;
let siegeDone = false, siegeFailed = false, siegeDepotBoom = false;
let siegeTargets = null;
let siegeProtectTargets = null, siegeProtectPct = 0;
let siegeBooms = 0, siegeH0 = 0, siegeFirstShotAt = 0, siegeBrokenGlass = 0;
let siegeProgress = { unlocked: 0, stars: {} };
try {
  const sp = JSON.parse(localStorage.getItem('towerSiege') || '{}');
  if (sp && typeof sp.unlocked === 'number') {
    const stars = sp.stars || {};
    // миграция v2.6→v2.7: старый unlocked был зажат длиной старой кампании (12);
    // если уровень отмечен звёздами — следующий обязан быть открыт
    let maxStarred = -1;
    for (const k of Object.keys(stars)) {
      const n = +k;
      if (Number.isInteger(n) && stars[k] > 0 && n > maxStarred) maxStarred = n;
    }
    siegeProgress = {
      unlocked: Math.min(SIEGE_LEVELS.length - 1, Math.max(0, sp.unlocked | 0, maxStarred + 1)),
      stars,
    };
  }
} catch (e) { /* по умолчанию */ }
function saveSiegeProgress() { try { localStorage.setItem('towerSiege', JSON.stringify(siegeProgress)); } catch (e) { /* ignore */ } }

function siegeObjectiveText(L) {
  return {
    destroy: `разрушь ${L.pct}% постройки`,
    tower: `урони верх центрального донжона (${L.pct}%)`,
    breach: `пробей южную стену (${L.pct}%)`,
    depot: 'взорви пороховой склад во дворе (попади в бочки!)',
    target: 'уничтожь цель на самой вершине (золотой маячок)',
    chain: `подорви цепочку из ${L.need} бочек на платформе храма`,
    clean: `разрушь ${L.pct}% — но не разбей больше ${L.maxBroken} стекол`,
    crush: `урони высоту постройки на ${L.pct}%`,
  }[L.kind] || '';
}

function renderSiegeLevels() {
  const box = $('siegeLevels');
  if (!box) return;
  box.innerHTML = '';
  SIEGE_LEVELS.forEach((L, i) => {
    const stars = siegeProgress.stars[i] || 0;
    const locked = i > siegeProgress.unlocked && !stars; // пройденный уровень не запираем никогда
    const b = document.createElement('button');
    b.className = 'shp' + (locked ? ' locked' : '') + (i === selectedLevel ? ' active' : '');
    b.innerHTML = locked
      ? `🔒 ${i + 1}. ${L.name}`
      : `${i + 1}. ${L.name}<br><span class="stars">${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}</span>`;
    b.onclick = () => {
      if (locked) { toast('Сначала пройди предыдущий уровень 🏰'); return; }
      selectedLevel = i;
      if (L.forceCmat) params.cMat = L.forceCmat;
      renderSiegeLevels();
      syncUI();
    };
    box.appendChild(b);
  });
  updateSiegeInfo();
}

function materialNotes(comp, L) {
  const n = [];
  const tot = Math.max(1, comp.total);
  const share = (m) => comp[m] / tot;
  if (share('glass') > 0.25) n.push('⚠ Много стекла: бьётся от любого прямого попадания и от падений с высоты');
  if (share('stone') > 0.5) n.push('🧱 Камень тяжёлый и крепкий: чугун может отскочить — бери вольфрам');
  if (share('wood') > 0.5) n.push('🌳 Дерево лёгкое: держится долго, но ломается от сильных ударов');
  if (comp.ice > 0) n.push('🧊 Есть лёд: скользко, конструкция норовит расползтись от слабых толчков');
  if (comp.wedges > 0) n.push('🔺 Есть крыши-клинья: выбей опору — крыша съедет сама');
  if (L.kind === 'depot') n.push('💡 Склад во дворе за южными воротами: целься в бочки или сноси стену над ними');
  if (L.kind === 'tower') n.push('💡 Бей в основание башни или по углам: верх упадёт сам');
  if (L.kind === 'target') n.push('💡 Маленькая цель на самой вершине — нужен точный выстрел, дробовик может помочь');
  if (L.protect) n.push(`⚠ Донжон можно повредить не больше чем на ${L.protect.max}% — иначе провал!`);
  if (L.wind) n.push('🌬 Ветер сносит ядра вбок: чем дальше цель — тем больше поправка');
  if (L.forceCmat) n.push(`🔒 Арсенал ограничен уровнем: только «${CORE_MATS[L.forceCmat].label}»`);
  if (L.kind === 'chain') n.push('🧨 Бочки стоят на платформе храма: попади в любую — цепочка сработает сама');
  if (L.kind === 'clean') n.push(`🔷 Стекло: разбито может быть не больше ${L.maxBroken} кусков. Медленные удары в центр сдвигают храм, не разбивая его`);
  if (L.kind === 'crush') n.push('💡 Бей в середину основания: башня сложится ступенями');
  if (L.timeLimit) n.push(`⏱ Успей за ${L.timeLimit} секунд после первого выстрела!`);
  return n;
}

function updateSiegeInfo() {
  const L = SIEGE_LEVELS[selectedLevel];
  if (!L) return;
  const comp = presetComposition(L.shape, L.variant, L.bMat);
  const icons = { wood: '🌳 дерево', stone: '🧱 камень', ice: '🧊 лёд', glass: '🔷 стекло' };
  const chips = ['wood', 'stone', 'ice', 'glass'].filter((m) => comp[m] > 0)
    .map((m) => `${icons[m]} ×${comp[m]}`).join(' · ');
  const windTxt = L.wind ? ` · 🌬 ветер ${L.wind > 0 ? '→' : '←'} ${Math.abs(L.wind)}` : '';
  const notes = materialNotes(comp, L);
  $('siegeInfo').innerHTML =
    `«<b>${L.name}</b>» — ${siegeObjectiveText(L)}<br>` +
    `🏗 Состав: ${chips}${comp.wedges ? ` · 🔺 клиньев: ${comp.wedges}` : ''} (всего ${comp.total})<br>` +
    `🎯 Выстрелов: ${L.shots} (★★★ — за ${L.par})${windTxt}` +
    (notes.length ? `<br>${notes.join('<br>')}` : '') + (L.note ? `<br>${L.note}` : '');
}

function computeSiegeTargets(L) {
  const out = [];
  const H = towerH || 10, E = towerExtent || 10;
  for (let i = 0; i < sim.count; i++) {
    const o = i * 3, hx = sim.home[o], hy = sim.home[o + 1], hz = sim.home[o + 2];
    let t = false;
    if (L.kind === 'destroy') t = true;
    else if (L.kind === 'tower') t = hy >= H * 0.55 && Math.hypot(hx, hz) < E * 0.45;
    else if (L.kind === 'breach') t = hz > E * 0.5 && hy <= H * 0.6;
    else if (L.kind === 'target') t = hy >= H * 0.82 && Math.hypot(hx, hz) < E * 0.35;
    if (t) out.push(i);
  }
  return out;
}

async function buildSiegeLevel(idx) {
  const L = SIEGE_LEVELS[idx];
  if (!L) return;
  siegeLevelIdx = idx;
  selectedLevel = idx; // подсветка сетки — за играемой миссией
  params.shape = L.shape; params.variant = L.variant; params.bMat = L.bMat;
  if (L.forceCmat) params.cMat = L.forceCmat;
  siegeShots = L.shots; siegeFired = 0; siegePct = 0;
  siegeDone = false; siegeFailed = false; siegeDepotBoom = false;
  siegeBooms = 0; siegeFirstShotAt = 0; siegeBrokenGlass = 0;
  await rebuild();
  siegeTargets = computeSiegeTargets(L);
  siegeH0 = sim.height || towerH || 10;
  siegeProtectTargets = L.protect ? computeSiegeTargets({ ...L, kind: 'tower' }) : null;
  siegeProtectPct = 0;
  // золотой маячок над целью (точность/склад): позиция — центроид целей или склада
  if (L.kind === 'target' && siegeTargets.length) {
    let cx = 0, cy = 0, cz = 0;
    for (const i of siegeTargets) { const o = i * 3; cx += sim.home[o]; cy += sim.home[o + 1]; cz += sim.home[o + 2]; }
    beaconY = cy / siegeTargets.length + 1.6;
    beacon.position.set(cx / siegeTargets.length, beaconY, cz / siegeTargets.length);
  } else if (L.kind === 'depot') {
    beaconY = 2.2;
    beacon.position.set(0, beaconY, 6.2);
  } else if (L.kind === 'crush' || L.kind === 'chain') {
    beaconY = siegeH0 + 1.6;
    beacon.position.set(0, beaconY, 0);
  }
  if (L.kind === 'depot') {
    // склад — три бочки в южной части двора: между донжоном (±4м) и стеной
    for (const [x, z] of [[0, 6.8], [2.2, 5.4], [-2.2, 5.4]]) placeBarrel(x, z, { depot: true });
  }
  if (L.kind === 'chain') {
    // платформа храма (верх плит y=1.0) + земля перед ступенями: шаг цепочки ≤4.7м
    const spots = [[4, 3, 1.34], [-4, 3, 1.34], [4, -3, 1.34], [-4, -3, 1.34], [0, 3, 1.34], [0, -3, 1.34], [2.5, 7, 0.34], [-2.5, 7, 0.34]];
    for (const [x, z, y] of spots) placeBarrel(x, z, { y });
  }
  renderSiegeLevels(); // подсветка — за играемой миссией
  $('btnFire').disabled = false;
  toast(`🏰 «${L.name}»: ${siegeObjectiveText(L)} · выстрелов: ${L.shots}`, 11400); // условия — втрое дольше
  updateObjBar(0);
  updateStats();
}


// Верхняя плашка условий победы: видна весь бой, обновляет прогресс живьём.
function updateObjBar(pct, state) {
  const el = $('objBar');
  if (!el) return;
  if (!siegeMode || siegeLevelIdx < 0) { el.classList.add('hidden'); return; }
  const L = SIEGE_LEVELS[siegeLevelIdx];
  const head = state === true ? '🏆 ' : state === false ? '💀 ' : '🏰 ';
  let t = '';
  if (L.kind === 'destroy') t = `${head}«${L.name}»: разрушено ${pct}% / ${L.pct}%`;
  else if (L.kind === 'tower') t = `${head}«${L.name}»: верх донжона ${pct}% / ${L.pct}%`;
  else if (L.kind === 'breach') t = `${head}«${L.name}»: стена ${pct}% / ${L.pct}%`;
  else if (L.kind === 'target') t = `${head}«${L.name}»: ${pct >= 100 ? 'цель уничтожена!' : 'цель на вершине цела — целься в маячок'}`;
  else if (L.kind === 'depot') t = `${head}«${L.name}»: ${siegeDepotBoom ? 'склад взорван!' : 'попади ядром в бочки во дворе!'}`;
  else if (L.kind === 'chain') t = `${head}«${L.name}»: цепочка ${Math.min(siegeBooms, L.need)} / ${L.need} бочек`;
  else if (L.kind === 'clean') t = `${head}«${L.name}»: разрушено ${pct}% / ${L.pct}% · 🔷 разбито ${siegeBrokenGlass} / ${L.maxBroken}`;
  else if (L.kind === 'crush') t = `${head}«${L.name}»: высота упала на ${pct}% / ${L.pct}%`;
  else t = `${head}«${L.name}»`;
  if (L.protect) t += ` · 🛡 донжон ${siegeProtectPct}% (≤${L.protect.max}%)`;
  if (L.timeLimit && siegeFirstShotAt && state === undefined) {
    const left = Math.max(0, Math.ceil(L.timeLimit - (performance.now() - siegeFirstShotAt) / 1000));
    t += ` · ⏱ ${left}с`;
  }
  if (state === undefined) t += ` · 🎯 осталось: ${siegeShots}`;
  el.textContent = t;
  el.classList.remove('hidden');
}

function siegeTick() {
  if (!siegeMode || siegeLevelIdx < 0 || siegeDone || !sim) return;
  const L = SIEGE_LEVELS[siegeLevelIdx];
  let pct = 0;
  if (L.kind === 'depot') {
    pct = siegeDepotBoom ? 100 : 0;
  } else if (L.kind === 'chain') {
    pct = Math.min(100, Math.round(100 * siegeBooms / (L.need || 1)));
  } else if (L.kind === 'crush') {
    let mh = 0;
    for (let i = 0; i < sim.count; i++) {
      if (sim.broken[i]) continue;
      const t = sim.pos[i * 3 + 1] + sim.half[i * 3 + 1];
      if (t > mh) mh = t;
    }
    pct = siegeH0 > 0 ? Math.max(0, Math.round(100 * (1 - mh / siegeH0))) : 0;
  } else if (siegeTargets && siegeTargets.length) {
    let done = 0;
    for (let k = 0; k < siegeTargets.length; k++) {
      const i = siegeTargets[k], o = i * 3;
      const dx = sim.pos[o] - sim.home[o], dy = sim.pos[o + 1] - sim.home[o + 1], dz = sim.pos[o + 2] - sim.home[o + 2];
      if (sim.broken[i] || dx * dx + dy * dy + dz * dz > 0.64) done++;
    }
    pct = Math.round(100 * done / siegeTargets.length);
  }
  siegePct = pct;
  if (L.kind === 'clean') {
    let bg = 0;
    for (let i = 0; i < sim.count; i++) if (sim.broken[i] && sim.matCode[i] === MAT_CODE.glass) bg++;
    siegeBrokenGlass = bg;
  }
  updateObjBar(pct);
  if (L.kind === 'clean' && siegeBrokenGlass > (L.maxBroken ?? 0)) {
    siegeDone = true; siegeFailed = true;
    $('btnFire').disabled = true;
    sfx.boom();
    toast(`💥 Слишком много стекла разбито (${siegeBrokenGlass} из ${L.maxBroken}) — «${L.name}» провалена. Целься медленнее и в центр!`, 11400);
    updateObjBar(pct, false);
    return;
  }
  if (pct >= L.pct) {
    siegeDone = true;
    const stars = siegeFired <= L.par ? 3 : siegeFired <= L.par + 2 ? 2 : 1;
    if (stars > (siegeProgress.stars[siegeLevelIdx] || 0)) siegeProgress.stars[siegeLevelIdx] = stars;
    siegeProgress.unlocked = Math.min(SIEGE_LEVELS.length - 1, Math.max(siegeProgress.unlocked, siegeLevelIdx + 1));
    saveSiegeProgress();
    selectedLevel = Math.min(SIEGE_LEVELS.length - 1, siegeLevelIdx + 1); // подсветка — на следующую миссию
    renderSiegeLevels();
    $('btnFire').disabled = true;
    sfx.boom();
    toast(`🏆 «${L.name}» взят! ${'★'.repeat(stars)}${'☆'.repeat(3 - stars)} · выстрелов: ${siegeFired}. Следующая миссия уже подсвечена в ⚙ меню`, 8000);
    updateObjBar(pct, true);
    return;
  }
  if (L.protect && siegeProtectTargets && siegeProtectTargets.length) {
    let pd = 0;
    for (let k = 0; k < siegeProtectTargets.length; k++) {
      const i = siegeProtectTargets[k], o = i * 3;
      const dx = sim.pos[o] - sim.home[o], dy = sim.pos[o + 1] - sim.home[o + 1], dz = sim.pos[o + 2] - sim.home[o + 2];
      if (sim.broken[i] || dx * dx + dy * dy + dz * dz > 0.64) pd++;
    }
    siegeProtectPct = Math.round(100 * pd / siegeProtectTargets.length);
    if (siegeProtectPct > L.protect.max) {
      siegeDone = true; siegeFailed = true;
      $('btnFire').disabled = true;
      sfx.boom();
      toast(`💥 Донжон повреждён на ${siegeProtectPct}% (можно ${L.protect.max}%) — миссия провалена. Целься точнее: в бочки, не в башню!`, 11400);
      updateObjBar(pct, false);
      return;
    }
  }
  if (L.timeLimit && siegeFirstShotAt && pct < L.pct &&
      performance.now() - siegeFirstShotAt > L.timeLimit * 1000) {
    siegeDone = true; siegeFailed = true;
    $('btnFire').disabled = true;
    sfx.boom();
    toast(`⏱ Время вышло! «${L.name}» устоял (${pct}% из ${L.pct}%). Первая же пробоина в основание — и замок сам сложится быстрее.`, 11400);
    updateObjBar(pct, false);
    return;
  }
  if (siegeShots <= 0 && siegeFired > 0 && !siegeFailed && sim.isIdle()) {
    siegeFailed = true;
    toast(`💀 «${L.name}» устоял (${pct}% из ${L.pct}%). Открой ⚙ и попробуй снова — другой снаряд или целься в слабые места!`, 8000);
    updateObjBar(pct, false);
  }
}

// быстрое ядро, врезавшееся в бочку, её взрывает (и в песочнице тоже)
const _bV = { x: 0, y: 0, z: 0 };
function checkCoreBarrels() {
  if (!barrels.length || !sim.cores.length) return;
  for (const b of [...barrels]) {
    if (!engine._alive(b.h)) continue;
    const p = b.h.translation();
    for (const c of sim.cores) {
      const rr = c.r + 0.55;
      const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
      if (dx * dx + dy * dy + dz * dz > rr * rr) continue;
      const v = engine.getVelInto(c.h, _bV);
      if (v.x * v.x + v.y * v.y + v.z * v.z > 64) { explodeBarrel(b); break; }
    }
  }
}


/* ================= маячок цели и пунктир траектории (v2.8.0) ================= */
const beacon = new THREE.Mesh(
  new THREE.TorusGeometry(1.2, 0.09, 10, 36),
  new THREE.MeshBasicMaterial({ color: 0xffc93c }),
);
beacon.rotation.x = Math.PI / 2;
beacon.visible = false;
scene.add(beacon);
let beaconY = 2;

const TRAJ_N = 44;
const trajPos = new Float32Array(TRAJ_N * 3);
trajPos.fill(-999);
const trajGeo = new THREE.BufferGeometry();
trajGeo.setAttribute('position', new THREE.BufferAttribute(trajPos, 3));
const trajPts = new THREE.Points(trajGeo, new THREE.PointsMaterial({
  color: 0xffffff, size: 0.22, transparent: true, opacity: 0.85, depthWrite: false,
}));
trajPts.frustumCulled = false;
trajPts.visible = false;
scene.add(trajPts);

// баллистика без столкновений: спавн/скорость — как в makeCore для обычного ядра
function updateTrajectory() {
  const show = built && !barrelMode && engine && sim;
  trajPts.visible = !!show;
  if (!show) return;
  const target = aimTarget();
  const dist = target.distanceTo(camera.position);
  const dir = target.clone().sub(camera.position).normalize();
  const r = params.proj === 'giant' ? Math.min(2.0, params.coreR * 1.6) : params.coreR;
  const d = Math.max(r + 1.2, Math.min(3.5, dist - r - 0.1), r * 2.8);
  let px = camera.position.x + dir.x * d;
  let py = Math.max(camera.position.y + dir.y * d, r + 0.05);
  let pz = camera.position.z + dir.z * d;
  let vx = dir.x * params.speed, vy = dir.y * params.speed, vz = dir.z * params.speed;
  const wind = (siegeMode && siegeLevelIdx >= 0) ? SIEGE_LEVELS[siegeLevelIdx].wind : 0;
  const dt = 0.055;
  for (let i = 0; i < TRAJ_N; i++) {
    const o = i * 3;
    trajPos[o] = px; trajPos[o + 1] = py; trajPos[o + 2] = pz;
    vy -= 9.81 * dt; vx += wind * dt;
    px += vx * dt; py += vy * dt; pz += vz * dt;
    if (py < 0) { for (let k = i + 1; k < TRAJ_N; k++) trajPos[k * 3 + 1] = -999; break; }
  }
  trajGeo.attributes.position.needsUpdate = true;
}

/* ================= пыль и вспышки (v2.8.0) ================= */
const DUST_MAX = 900;
const dustPos = new Float32Array(DUST_MAX * 3);
const dustCol = new Float32Array(DUST_MAX * 3);
const dustVel = new Float32Array(DUST_MAX * 3);
const dustLife = new Float32Array(DUST_MAX);
let dustCursor = 0, dustGeo = null, dustPts = null;
dustPos.fill(-999);
for (let i = 0; i < DUST_MAX; i++) dustLife[i] = 0;

function spawnDust(x, y, z, hex, n, power) {
  if (!dustPts) {
    dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    dustGeo.setAttribute('color', new THREE.BufferAttribute(dustCol, 3));
    dustPts = new THREE.Points(dustGeo, new THREE.PointsMaterial({
      size: 0.45, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false,
    }));
    dustPts.frustumCulled = false;
    scene.add(dustPts);
  }
  const c = new THREE.Color(hex);
  for (let k = 0; k < n; k++) {
    const i = dustCursor;
    dustCursor = (dustCursor + 1) % DUST_MAX;
    const o = i * 3;
    dustPos[o] = x + (Math.random() - 0.5) * 0.7;
    dustPos[o + 1] = y + (Math.random() - 0.5) * 0.7;
    dustPos[o + 2] = z + (Math.random() - 0.5) * 0.7;
    const th = Math.random() * Math.PI * 2, ph = Math.random() * Math.PI;
    const sp = power * (0.35 + Math.random() * 0.85);
    dustVel[o] = Math.sin(ph) * Math.cos(th) * sp;
    dustVel[o + 1] = Math.abs(Math.cos(ph)) * sp * 0.9 + 1.2;
    dustVel[o + 2] = Math.sin(ph) * Math.sin(th) * sp;
    dustCol[o] = c.r; dustCol[o + 1] = c.g; dustCol[o + 2] = c.b;
    dustLife[i] = 0.55 + Math.random() * 0.65;
  }
  dustGeo.attributes.color.needsUpdate = true;
}

function updateDust(dt) {
  if (!dustPts) return;
  let any = false;
  for (let i = 0; i < DUST_MAX; i++) {
    if (dustLife[i] <= 0) continue;
    any = true;
    dustLife[i] -= dt;
    const o = i * 3;
    if (dustLife[i] <= 0) { dustPos[o + 1] = -999; continue; }
    const drag = Math.max(0, 1 - 2.2 * dt);
    dustVel[o] *= drag; dustVel[o + 2] *= drag;
    dustVel[o + 1] = dustVel[o + 1] * drag - 1.1 * dt;
    dustPos[o] += dustVel[o] * dt;
    dustPos[o + 1] += dustVel[o + 1] * dt;
    dustPos[o + 2] += dustVel[o + 2] * dt;
  }
  if (any) dustGeo.attributes.position.needsUpdate = true;
}

// вспышки взрывов: пул расширяющихся светящихся сфер
const flashPool = [];
function spawnFlash(x, y, z) {
  let f = flashPool.find((f) => f.t >= 1);
  if (!f) {
    if (flashPool.length >= 6) return;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 18, 12),
      new THREE.MeshBasicMaterial({ color: 0xffa640, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    mesh.visible = false;
    scene.add(mesh);
    f = { mesh, t: 1 };
    flashPool.push(f);
  }
  f.t = 0;
  f.mesh.visible = true;
  f.mesh.position.set(x, y, z);
  f.mesh.scale.setScalar(0.5);
  f.mesh.material.opacity = 0.85;
}
function updateFlashes(dt) {
  for (const f of flashPool) {
    if (f.t >= 1) continue;
    f.t += dt * 2.4;
    if (f.t >= 1) { f.mesh.visible = false; continue; }
    f.mesh.scale.setScalar(0.5 + f.t * 6.5);
    f.mesh.material.opacity = 0.85 * (1 - f.t);
  }
}

// сломанные хрупкие куски: пыль + скрыть инстанс (список ведёт sim, чистим здесь)
const _dustHex = [0xbdb8ae, 0xb08954, 0xb8b4ac, 0xdff4ff, 0xcfe8ff]; // по matCode
function flushBroken() {
  if (!sim || !sim.brokenList.length) return;
  for (const bi of sim.brokenList) {
    const o = bi * 3;
    spawnDust(sim.pos[o], sim.pos[o + 1], sim.pos[o + 2], _dustHex[sim.matCode[bi]] || 0xbdb8ae, 7, 2.4);
    setPieceMatrix(bi); // broken -> нулевой масштаб
  }
  if (blockMesh) blockMesh.instanceMatrix.needsUpdate = true;
  if (wedgeMesh) wedgeMesh.instanceMatrix.needsUpdate = true;
  sim.brokenList.length = 0;
}

/* ================= загрузка движка ================= */
async function initEngine() {
  if (engine || switching) return;
  switching = true;
  setLoading(true, 'Загрузка Rapier…');
  try {
    // в SW прекэш лежит как ?v=2.7.1 (без буквы v) — следим, чтобы URL совпадал,
    // иначе адаптер не найдётся в кэше при офлайн-запуске после обновления
    const mod = await import('./engines/rapier-engine.js?v=' + APP_VERSION.replace(/^v/, ''));
    engine = await mod.default();
    sim = new TowerSim(engine);
    await nextFrame(); nextFrame();
    await rebuild();
    setStickyErr('');
  } catch (e) {
    console.error(e);
    setStickyErr('загрузка Rapier: ' + ((e && e.message) || e));
    toast('Ошибка: ' + ((e && e.message) || e), 5000);
  }
  switching = false;
  setLoading(false);
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

/* ================= цикл ================= */
const clock = new THREE.Clock();
let fpsFrames = 0, fpsTime = 0, fpsVal = 0;
let frameNo = 0;

function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);

  if (engine && sim && built) {
    if (!sim.isIdle() || (barrels.length && barrelsMoving())) {
      try {
        // Бюджет 11 мс физики на кадр: sim.advance сам режет шаги по цене шага
        // и отбрасывает backlog — slow-motion вместо спирали смерти на слабом шаге.
        // Мир спит (isIdle) — физика не считается вовсе, 0 мс.
        // ветер осады: боковое ускорение летящим ядрам (между шагами — импульс за кадр)
        if (siegeMode && siegeLevelIdx >= 0 && SIEGE_LEVELS[siegeLevelIdx].wind) {
          const wv = SIEGE_LEVELS[siegeLevelIdx].wind;
          for (const c of sim.cores) {
            if (!engine.isSleeping(c.h)) engine.applyImpulse(c.h, wv * engine.bodyMass(c.h) * dt, 0, 0);
          }
        }
        sim.advance(dt, 11);
        syncDirtyFromSim();
        flushBroken();
        syncCoresMeshes();
        checkCoreBarrels();
        siegeTick();
      } catch (e) {
        // ошибка физики не останавливает рендер, но ВИДНА на экране — без гаданий
        console.error(e);
        setStickyErr('физика: ' + ((e && e.message) || e));
      }
    }
    syncBarrels();
    updateDust(Math.min(dt, 0.05));
    updateFlashes(Math.min(dt, 0.05));
    sfx.update(performance.now(), sim.awakeBlocks, sim.destroyed);
    // тени пересчитываются, только пока мир живой и не чаще чем через кадр;
    // при дорогом шаге физики (обвал большой башни) — раз в 4 кадра: карта
    // теней на 3800 инстансов не должна красть кадр у физики, лаг теней
    // в хаосе незаметен, а на дешёвом шаге возвращаемся к каждому 2-му кадру
    const shadowEvery = sim.stepMsEma > 30 ? 3 : 1;
    renderer.shadowMap.needsUpdate = !sim.isIdle() && (frameNo++ & shadowEvery) === 0;
  }

  controls.update();

  if (shake > 0) {
    const k = shake * 0.16;
    camera.position.x += (Math.random() - 0.5) * k;
    camera.position.y += (Math.random() - 0.5) * k;
    camera.position.z += (Math.random() - 0.5) * k;
    shake = Math.max(0, shake - dt * 2.2);
  }

  renderer.render(scene, camera);

  fpsFrames++; fpsTime += rawDt;
  if (fpsTime >= 0.5) {
    fpsVal = Math.round(fpsFrames / fpsTime);
    fpsFrames = 0; fpsTime = 0;
    updateStats();
    drsTick(fpsVal);
  }
}

function updateStats() {
  const lines = [
    `${APP_VERSION} · ${fpsVal} FPS · Rapier · ${sim ? sim.count : 0} бл`,
    `в движении: ${sim ? sim.awakeBlocks : 0} · физика: ${(sim ? sim.stepMsEma : 0).toFixed(1)} мс · 💥 ${sim ? sim.destroyed : 0}`,
  ];
  if (siegeMode && siegeLevelIdx >= 0 && sim) {
    const L = SIEGE_LEVELS[siegeLevelIdx];
    lines.push(`🏰 «${L.name}»: ${L.kind === 'depot' ? (siegeDepotBoom ? 'склад взорван 💥' : 'склад цел') : siegePct + '%'} · 🎯 ${siegeShots}${L.wind ? ` · 🌬${L.wind > 0 ? '→' : '←'}${Math.abs(L.wind)}` : ''}`);
  }
  if (stickyErr) lines.push('⚠ ' + stickyErr);
  $('stats').textContent = lines.join('\n');
}

/* динамическое разрешение (DRS): в разгар обвала GPU рисует в уменьшенном буфере,
   потом качество возвращается. На iPhone это главный рычаг FPS в обвале */
const RES_TIERS = [1, 0.85, 0.72, 0.6, 0.5];
let resTier = 0, drsCooldown = 0, drsLow = 0, drsHigh = 0;
function applyRes() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr * RES_TIERS[resTier]);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
}
let shadowSmall = false;
// начиная с предпоследней ступени разрешения устройству тяжело и с тенями:
// один раз урезаем карту 1024→512 (обратно не поднимаем — пересоздание карты
// на ходу даёт видимый рывок, а на слабом железе она уже не понадобится)
function maybeShrinkShadow() {
  if (shadowSmall || resTier < RES_TIERS.length - 2) return;
  shadowSmall = true;
  sun.shadow.mapSize.set(512, 512);
  if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  renderer.shadowMap.needsUpdate = true;
}

function drsTick(fps) {
  if (drsCooldown > 0) { drsCooldown--; return; }
  if (fps < 33 && resTier < RES_TIERS.length - 1) {
    if (++drsLow >= 2) { resTier++; drsLow = 0; drsHigh = 0; drsCooldown = 6; applyRes(); maybeShrinkShadow(); }
  } else if (fps > 55 && resTier > 0) {
    if (++drsHigh >= 3) { resTier--; drsLow = 0; drsHigh = 0; drsCooldown = 6; applyRes(); }
  } else { drsLow = 0; drsHigh = 0; }
}

function resize() {
  applyRes();
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  updateCrosshairPos();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 250));
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

/* ================= UI ================= */
// кнопки вариантов выбранного типа строения (5 пресетов из sim.PRESETS);
// число элементов считаем один раз на тип — генераторы без физики, дёшево
const presetCountCache = {};
function renderVariants() {
  const box = $('variants');
  if (!box) return;
  const list = PRESETS[params.shape] || PRESETS.ring;
  if (box.childElementCount !== list.length || box.dataset.shape !== params.shape) {
    box.dataset.shape = params.shape;
    box.textContent = '';
    list.forEach((p, i) => {
      const key = params.shape + ':' + i;
      if (!(key in presetCountCache)) {
        try { presetCountCache[key] = presetPieceCount(params.shape, i); } catch (e) { presetCountCache[key] = p.n; }
      }
      const b = document.createElement('button');
      b.className = 'shp';
      b.dataset.variant = String(i);
      b.textContent = p.name;
      b.title = p.name + ' — ' + presetCountCache[key] + ' элементов';
      box.appendChild(b);
    });
  }
  box.querySelectorAll('.shp').forEach((b) => b.classList.toggle('active', +b.dataset.variant === params.variant));
}

function syncUI() {
  const set = (id, val) => { const el = $(id); if (el) el.value = val; };
  const put = (id, text) => { const el = $(id); if (el) el.textContent = text; };
  renderVariants();
  set('rCore', params.coreR);    put('vCore', params.coreR.toFixed(1) + ' м');
  set('rSpeed', params.speed);   put('vSpeed', params.speed + ' м/с');
  document.querySelectorAll('.shp').forEach((b) => {
    if (b.closest('#siegeLevels')) return; // подсветку миссий ведёт только renderSiegeLevels
    b.classList.toggle('active',
      b.dataset.shape === params.shape ||
      b.dataset.bmat === params.bMat ||
      b.dataset.cmat === params.cMat ||
      b.dataset.p === params.proj ||
      // варианты (v2.4.1): dataset.variant есть только у их кнопок — без этого
      // условия общий цикл снимал active сразу после renderVariants()
      (b.dataset.variant !== undefined && +b.dataset.variant === params.variant));
  });
  // у полностью комбинированных пресетов (sim: combo) выбор материала не нужен —
  // состав уже смешан; у однородных (кубики, обычная дженга, дома) — оставляем
  const preset = (PRESETS[params.shape] || [])[params.variant];
  const comboPreset = !!(preset && preset.combo);
  $('bmats').classList.toggle('hidden', comboPreset || siegeMode);
  $('bmatLabel').classList.toggle('hidden', comboPreset || siegeMode);
  for (const id of ['shapes', 'shpLabel', 'variants', 'varLabel', 'btnBuild'])
    $(id).classList.toggle('hidden', siegeMode);
  $('siegeBox').classList.toggle('hidden', !siegeMode);
  if (siegeMode && !$('siegeLevels').childElementCount) renderSiegeLevels();
  // уровень с forceCmat: остальные снаряды недоступны
  const curL = siegeLevelIdx >= 0 ? SIEGE_LEVELS[siegeLevelIdx] : SIEGE_LEVELS[selectedLevel];
  document.querySelectorAll('#cmats .shp').forEach((b) => {
    const dis = siegeMode && curL && curL.forceCmat && b.dataset.cmat !== curL.forceCmat;
    b.disabled = !!dis;
    b.classList.toggle('locked', !!dis);
  });
  const osg = $('optSiege');
  if (osg) osg.classList.toggle('active', siegeMode);
  const os = $('optSound');
  if (os) os.classList.toggle('active', params.sound);
  const ob = $('optBarrels');
  if (ob) ob.classList.toggle('active', barrelMode);
  const bf = $('btnFire');
  if (bf && built) {
    bf.classList.toggle('barrel-mode', barrelMode);
    bf.querySelector('.fire-emoji').textContent = barrelMode ? '💥' : '🔥';
    bf.querySelector('.fire-text').textContent = barrelMode ? 'ВЗРЫВ' : 'ОГОНЬ';
  }
}

on('rCore', 'input', (e) => { params.coreR = +e.target.value; $('vCore').textContent = params.coreR.toFixed(1) + ' м'; saveParams(); });
on('rSpeed', 'input', (e) => { params.speed = +e.target.value; $('vSpeed').textContent = params.speed + ' м/с'; saveParams(); });

on('shapes', 'click', (e) => {
  const btn = e.target.closest('.shp');
  if (!btn || btn.dataset.shape === params.shape) return;
  params.shape = btn.dataset.shape;
  saveParams();
  syncUI();
});

on('variants', 'click', (e) => {
  const btn = e.target.closest('.shp');
  if (!btn || +btn.dataset.variant === params.variant) return;
  params.variant = +btn.dataset.variant;
  saveParams();
  syncUI();
});

on('bmats', 'click', (e) => {
  const btn = e.target.closest('.shp');
  if (!btn || btn.dataset.bmat === params.bMat) return;
  params.bMat = btn.dataset.bmat;
  saveParams();
  syncUI();
});

on('cmats', 'click', (e) => {
  const btn = e.target.closest('.shp');
  if (!btn || btn.dataset.cmat === params.cMat) return;
  params.cMat = btn.dataset.cmat;
  saveParams();
  syncUI();
});

on('projs', 'click', (e) => {
  const btn = e.target.closest('.shp');
  if (!btn || btn.dataset.p === params.proj) return;
  params.proj = btn.dataset.p;
  saveParams();
  syncUI();
});

on('optBarrels', 'click', () => {
  barrelMode = !barrelMode;
  if (barrelMode && siegeMode) { siegeMode = false; siegeLevelIdx = -1; siegeTargets = null; $('btnFire').disabled = !built; const ob = $('objBar'); if (ob) ob.classList.add('hidden'); }
  setCrosshair(!barrelMode && built);
  syncUI();
  if (barrelMode) toast('Режим бочек: тапай по земле — бочки встанут. Потом кнопка ВЗРЫВ 💥', 3200);
  else toast('Обычный режим: ядро летит в перекрестие', 2000);
});

on('optSound', 'click', () => {
  params.sound = !params.sound;
  saveParams();
  sfx.setEnabled(params.sound); // выкл — suspend сразу, вкл — init/resume
  syncUI();
});

on('optSiege', 'click', () => {
  siegeMode = !siegeMode;
  if (siegeMode) {
    if (barrelMode) { barrelMode = false; setCrosshair(built); }
    selectedLevel = Math.min(selectedLevel, siegeProgress.unlocked);
    renderSiegeLevels();
    toast('🏰 Кампания «Осада»: выбери уровень и жми «В бой!»', 3000);
  } else {
    siegeLevelIdx = -1; siegeTargets = null;
    $('btnFire').disabled = !built;
    const ob = $('objBar'); if (ob) ob.classList.add('hidden');
    toast('Песочница: строй и стреляй свободно', 2000);
  }
  syncUI();
});

on('btnSiegeStart', 'click', async () => {
  if (!engine) { initEngine(); return; }
  $('panel').classList.add('hidden');
  setLoading(true, 'Построение цели…');
  try {
    await nextFrame(); nextFrame();
    await buildSiegeLevel(selectedLevel);
    setStickyErr('');
  } catch (e) {
    console.error(e);
    setStickyErr('осада: ' + ((e && e.message) || e));
    toast('Ошибка осады: ' + (e && e.message ? e.message : e), 5000);
  } finally {
    setLoading(false);
  }
});

on('btnBuild', 'click', async () => {
  if (!engine) { initEngine(); return; }
  $('panel').classList.add('hidden');
  setLoading(true, 'Построение башни…');
  try {
    await nextFrame(); nextFrame();
    await rebuild();
    setStickyErr('');
  } catch (e) {
    console.error(e);
    setStickyErr('построение: ' + ((e && e.message) || e));
    toast('Ошибка построения: ' + (e && e.message ? e.message : e), 5000);
  } finally {
    setLoading(false); // спиннер закрывается даже при ошибке
  }
});

on('btnGear', 'click', () => $('panel').classList.toggle('hidden'));
on('panelClose', 'click', () => $('panel').classList.add('hidden'));

/* кнопки приближения/отдаления: тап — шаг, удержание — плавное движение */
function zoomBy(f) {
  const dir = camera.position.clone().sub(controls.target);
  const len = clamp(dir.length() * f, controls.minDistance + 0.5, controls.maxDistance);
  camera.position.copy(controls.target).addScaledVector(dir.normalize(), len);
  controls.update();
}
function holdZoom(id, f) {
  let iv = null;
  const start = (ev) => { ev.preventDefault(); zoomBy(f); iv = setInterval(() => zoomBy(f), 140); };
  const stop = () => { if (iv) { clearInterval(iv); iv = null; } };
  const el = $(id);
  if (!el) return;
  el.addEventListener('pointerdown', start);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((e) => el.addEventListener(e, stop));
}
holdZoom('zoomIn', 0.82);
holdZoom('zoomOut', 1.22);

/* подписи «от … до» на всех ползунках: читаем min/max прямо из разметки */
(function decorateRanges() {
  document.querySelectorAll('#panel input[type="range"]').forEach((inp) => {
    const unit = inp.dataset.unit || '';
    const fmt = (v) => {
      const n = parseFloat(v);
      return (n % 1 !== 0 ? n.toFixed(1) : String(Math.round(n))) + unit;
    };
    const ends = document.createElement('div');
    ends.className = 'range-ends';
    ends.innerHTML = `<span>${fmt(inp.min)}</span><span>${fmt(inp.max)}</span>`;
    inp.after(ends);
  });
})();

on('btnFire', 'click', fire);
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.repeat) { e.preventDefault(); fire(); }
});

let toastTimer = null;
function toast(text, ms = 2600) {
  const el = $('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function setLoading(on, text) {
  $('loading').classList.toggle('hidden', !on);
  if (text) $('loadingText').textContent = text;
}

let stickyErr = '';
function setStickyErr(msg) {
  stickyErr = msg || '';
  updateStats();
}

/* ================= проверка новой версии (без перезагрузок) ================= */
// тихая проверка раз в запуск: если версия SW отличается — просто подсказка тостом.
// Никаких авто-перезагрузок: они вызывали «ошибку кэша» из-за HTTP-кэша GitHub Pages.
if ('serviceWorker' in navigator) {
  setTimeout(() => {
    try {
      if (!navigator.serviceWorker.controller) return;
      const ch = new MessageChannel();
      ch.port1.onmessage = (ev) => {
        if (ev.data && ev.data.type === 'VERSION' && ev.data.version !== 'tower-' + APP_VERSION) {
          toast('Доступна новая версия — закройте приложение полностью и откройте снова', 6000);
        }
      };
      navigator.serviceWorker.controller.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
    } catch (e) { /* ignore */ }
  }, 2500);
}

/* ================= старт ================= */
resize();
syncUI();
updateStats();
setCrosshair(false);
updateCrosshairPos();
aimPointers();
barrelTaps();
animate();
initEngine();
window.__towerBooted = true; // watchdog в index.html видит: приложение ожило
try { sessionStorage.removeItem('twBootFix'); } catch (e) { /* ignore */ }
