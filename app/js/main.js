import * as THREE from 'three';
import { OrbitControls } from '../lib/OrbitControls.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// защищённая обвязка UI: если элемента нет (смешанный кэш версий) — не падаем,
// а пропускаем. Чёрный экран из-за "старый JS + новый HTML" больше невозможен.
function on(id, ev, fn) {
  const el = $(id);
  if (el) el.addEventListener(ev, fn);
  else console.warn('[tower] нет элемента #' + id + ' — пропускаю обработчик');
}
const APP_VERSION = 'v1.7.1';

/* ================= параметры ================= */
// 5000 доступны везде: гарантированный сон обеспечивает calm-сном (через 8 c
// после постройки/выстрела всё медленное засыпает принудительно) + сторож солвера
const BLOCKS_MAX = 5000;
// чугун на каменных башнях почти не пробивает (4 т против блоков по 2.5 т) —
// свежеустановленным даём вольфрамовое ядро: первый выстрел должен ломать башню
const params = { blocks: 800, coreR: 0.5, speed: 40, shape: 'ring', bMat: 'stone', cMat: 'wolfram', proj: 'normal', sound: true };
try { Object.assign(params, JSON.parse(localStorage.getItem('towerParams') || '{}')); } catch (e) { /* по умолчанию */ }

const SHAPE_META = {
  ring:    'Кольцо',
  solid:   'Сплошная',
  pyramid: 'Пирамида',
  wall:    'Стена',
};
// материалы блоков: плотность и трение дают разное поведение, палитры — разный вид
// (трение льда 0.18: скользкий, но конструкция из него ещё может стоять; 0.045 — «стена из мыла», плывёт)
const BLOCK_MATS = {
  wood:  { label: 'Дерево', density: 650,  friction: 0.55, hue: [0.055, 0.105], sat: [0.38, 0.55], light: [0.34, 0.55] },
  stone: { label: 'Камень', density: 2500, friction: 0.72, hue: [0.60, 0.66],  sat: [0.01, 0.07], light: [0.40, 0.62] },
  ice:   { label: 'Лёд',    density: 900,  friction: 0.18, hue: [0.52, 0.58],  sat: [0.22, 0.45], light: [0.62, 0.85] },
};
// материалы ядра: масса = плотность × объём
const CORE_MATS = {
  iron:    { label: 'Чугун',    density: 7800,  color: 0x39404a, metalness: 0.9,  roughness: 0.28 },
  wolfram: { label: 'Вольфрам', density: 19300, color: 0x27303e, metalness: 0.95, roughness: 0.18 },
  stone:   { label: 'Камень',   density: 2500,  color: 0x8a7f72, metalness: 0.05, roughness: 0.9 },
  wood:    { label: 'Дерево',   density: 650,   color: 0x9a6a3c, metalness: 0.0,  roughness: 0.85 },
};

if (!SHAPE_META[params.shape]) params.shape = 'ring';
if (!BLOCK_MATS[params.bMat]) params.bMat = 'stone';
if (!CORE_MATS[params.cMat]) params.cMat = 'wolfram';
if (!['normal', 'shotgun', 'giant'].includes(params.proj)) params.proj = 'normal';
params.sound = params.sound !== false;
if (!Number.isFinite(params.blocks)) params.blocks = 800;
params.blocks = clamp(Math.round(params.blocks / 100) * 100, 100, BLOCKS_MAX);
if (!Number.isFinite(params.coreR) || params.coreR < 0.3 || params.coreR > 1.5) params.coreR = 0.5;
if (!Number.isFinite(params.speed) || params.speed < 15 || params.speed > 80) params.speed = 40;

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
let engine = null;
let blockMesh = null;
let blocks = [];              // { i, h, fixed }
let neighbors = [];           // индексы соседей по исходной кладке
let handleIdx = new Map();    // rapier handle -> индекс в blocks
let cores = [];               // { h, mesh, v0, boom }
let built = false;
let towerH = 10, towerExtent = 8;
let awakeBlocks = 0;
let coresMoving = false; // есть хотя бы одно летящее ядро (для теней/звука)
let stepMs = 0;
let shake = 0;
let switching = false;        // идёт загрузка физического движка
let solverEased = false;      // сторож уже облегчал солвер

// счёт разрушений
let origPos = null;           // исходные позиции блоков
let counted = null;           // 1 — блок уже учтён
let destroyed = 0;
let lastFireT = -1e9; // когда был последний выстрел (реальное время)
let simSinceFire = 0; // СИМУЛЯЦИОННОЕ время с последнего выстрела/постройки —
                      // только оно годится для calm-сна (реальное время при низком
                      // FPS успевает «натикать» за считанные шаги физики)

// перекрестие: доля экрана 0..1 (можно тянуть пальцем)
let crossFx = 0.5, crossFy = 0.5;
let aiming = false;           // палец тащит перекрестие
const AIM_GRAB_R = 60;        // радиус захвата, px

const blockGeo = new THREE.BoxGeometry(0.97, 0.97, 0.97);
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
    const m = CORE_MATS[id];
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

/* ================= раскладки башен ================= */
function finishLayout(all, n) {
  const pts = all.slice(0, n);
  let maxTop = 0, extent = 0;
  for (const p of pts) {
    if (p.y > maxTop) maxTop = p.y;
    extent = Math.max(extent, Math.hypot(p.x, p.z));
  }
  const layers = new Set(pts.map((p) => p.y.toFixed(2))).size;
  return { pts, layers, h: maxTop + 0.5, extent: Math.max(extent + 0.5, 3) };
}


function layoutRing(n) {
  // Высота жёстко ≤ 17 слоёв: лёд выше ползёт при постройке (26 слоёв = 206 падений,
  // 17 слоёв = 0). С ростом n растут ШИРИНА (c) и толщина стенок.
  // Укладка РОВНО, блок над блоком (как просил пользователь) — углы и полотна
  // строго по целой сетке: никаких свесов и скользящих стыков
  const t = n > 800 ? 2 : 1; // толщина стенок: одноблочная ледяная стенка длиннее ~10 м ползёт
  const c = Math.max(3, Math.ceil((n / 17 + 8) / (t === 2 ? 16 : 8))); // полусторон
  const rings = t === 2 ? [c, c - 1] : [c];
  const p = 8 * rings.reduce((a, b) => a + b, 0);
  const all = [];
  for (let l = 0; l < Math.ceil(n / p); l++) {
    const y = 0.5 + l;
    for (const cc of rings) {
      // углы
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]])
        all.push({ x: sx * cc, y, z: sz * cc });
      // полотна
      for (let i = 1; i < cc; i++) {
        all.push({ x: i, y, z: cc }, { x: -i, y, z: cc }, { x: i, y, z: -cc }, { x: -i, y, z: -cc });
        all.push({ x: cc, y, z: i }, { x: cc, y, z: -i }, { x: -cc, y, z: i }, { x: -cc, y, z: -i });
      }
      // середины полотен
      all.push({ x: 0, y, z: cc }, { x: 0, y, z: -cc }, { x: cc, y, z: 0 }, { x: -cc, y, z: 0 });
    }
  }
  return finishLayout(all, n);
}

function layoutSolid(n) {
  // высота ≤ 17 слоёв (сплошная 26 слоёв льда «плывёт» — 5000/5000 в движении);
  // с ростом n растёт основание s
  const s = Math.round(clamp(Math.ceil(Math.sqrt(n / 17)), 4, 20));
  const off = (s - 1) / 2;
  const all = [];
  for (let l = 0; l < Math.ceil(n / (s * s)); l++) {
    const y = 0.5 + l;
    for (let i = 0; i < s; i++)
      for (let j = 0; j < s; j++)
        all.push({ x: i - off, y, z: j - off });
  }
  return finishLayout(all, n);
}

function layoutPyramid(n) {
  // сумма s^2 от вершины к базе ≈ S^3/3 → S ≈ cubert(3n)
  const S = Math.round(clamp(Math.cbrt(3 * n), 5, 28));
  const all = [];
  let l = 0;
  while (all.length < n) {
    const s = Math.max(4, S - l);
    const off = (s - 1) / 2;
    for (let i = 0; i < s; i++)
      for (let j = 0; j < s; j++)
        all.push({ x: i - off, y: 0.5 + l, z: j - off });
    l++;
  }
  return finishLayout(all, n);
}

function layoutWall(n) {
  let H = Math.round(clamp(Math.sqrt(n / 8), 4, 26));
  let W = Math.ceil(n / (2 * H));
  if (W > 60) { H = Math.min(26, Math.ceil(n / 120)); W = Math.ceil(n / (2 * H)); }
  const all = [];
  // РОВНО, блок над блоком, без перевязки. Раньше нечётные ряды были смещены
  // на полблока «как кирпичная кладка» — Node-тесты показали: концевые блоки
  // на льду стоят с центром тяжести ровно на краю опоры и падают при постройке
  // (стена 2000/лёд: 3 блока с 16 м; прямая укладка: 0 падений даже на 26 слоёв).
  // Прямая укладка заодно чинит будилку: соседи сверху/снизу находятся точно.
  for (let l = 0; l < H; l++) {
    const y = 0.5 + l;
    for (const x of [-0.5, 0.5])
      for (let j = 0; j < W; j++)
        all.push({ x, y, z: j - (W - 1) / 2 });
  }
  return finishLayout(all, n);
}

const LAYOUTS = { ring: layoutRing, solid: layoutSolid, pyramid: layoutPyramid, wall: layoutWall };

/* ================= построение ================= */
function setCrosshair(on) {
  $('crosshair').classList.toggle('hidden', !on);
}

// aim-драг: capture-фаза (document) перехватывает касания РАНЬШЕ OrbitControls;
// касание рядом с перекрестием тащит прицел, камера остаётся на месте
function aimPointers() {
  document.addEventListener('pointerdown', (e) => {
    if (!built || e.target !== canvas || e.pointerType === 'mouse' && e.button !== 0) return;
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
  for (const c of cores) { engine && engine.remove(c.h); scene.remove(c.mesh); } // геометрия/материал ядер кэшированы
  cores = [];
  if (blockMesh) { scene.remove(blockMesh); blockMesh.dispose(); blockMesh = null; }
  blocks = [];
  neighbors = [];
  handleIdx = new Map();
  destroyed = 0;
}

function blockColor(col) {
  const m = BLOCK_MATS[params.bMat];
  const h = m.hue[0] + Math.random() * (m.hue[1] - m.hue[0]);
  const s = m.sat[0] + Math.random() * (m.sat[1] - m.sat[0]);
  const l = m.light[0] + Math.random() * (m.light[1] - m.light[0]);
  col.setHSL(h, s, l);
}

function rebuild() {
  if (!engine) return;
  clearSceneObjects();
  engine.destroyWorld();
  engine.createWorld();
  engine.addGround(0, -1, 0, 800, 1, 800);

  const layout = LAYOUTS[params.shape](params.blocks);
  const bm = BLOCK_MATS[params.bMat];
  blockMesh = new THREE.InstancedMesh(blockGeo, blockMat, layout.pts.length);
  blockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // поля частичной загрузки (эта сборка three читает их в updateBuffer)
  {
    const im = blockMesh.instanceMatrix;
    if (!im.updateRanges) im.updateRanges = [];
    if (!im.clearUpdateRanges) im.clearUpdateRanges = () => { im.updateRanges.length = 0; };
  }
  blockMesh.castShadow = true;
  blockMesh.receiveShadow = true;

  origPos = new Float32Array(layout.pts.length * 3);
  counted = new Uint8Array(layout.pts.length);
  handleIdx = new Map();

  // соседство по исходной решётке (для распространения обвала: потерял опору — падай)
  const grid = new Map();
  const gkey = (x, y, z) => Math.round(x * 2) + ',' + Math.round(y * 2) + ',' + Math.round(z * 2);
  layout.pts.forEach((p, i) => grid.set(gkey(p.x, p.y, p.z), i));
  const NB = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  neighbors = layout.pts.map((p) =>
    NB.map(([dx, dy, dz]) => grid.get(gkey(p.x + dx, p.y + dy, p.z + dz)))
      .filter((v) => v !== undefined));

  const col = new THREE.Color();
  layout.pts.forEach((pt, i) => {
    const h = engine.addBox(pt.x, pt.y, pt.z, 0.5, bm.density, bm.friction);
    _P.set(pt.x, pt.y, pt.z);
    _Q.identity();
    _M.compose(_P, _Q, _S);
    blockMesh.setMatrixAt(i, _M);
    origPos[i * 3] = pt.x; origPos[i * 3 + 1] = pt.y; origPos[i * 3 + 2] = pt.z;
    blockColor(col);
    blockMesh.setColorAt(i, col);
    // ручка тела обязана лежать в самом объекте блока: её читают будилка
    // (wakeNeighbors) и звук (sfxUpdate) — без неё wakeBody(undefined)
    // бросал TypeError в syncBlocks на каждом обвале
    blocks.push({ i, h });
    handleIdx.set(h.handle, i);
  });
  if (blockMesh.instanceColor) blockMesh.instanceColor.needsUpdate = true;
  scene.add(blockMesh);

  towerH = layout.h;
  towerExtent = layout.extent;
  frameTower();
  built = true;
  // солвер по размеру: у 5000 тел в обале шаг дешевле на ~17% при 10 итерациях
  // (проверено на стене: сон наступает так же), малым башням оставляем жёсткие 12
  engine.setSolver(layout.pts.length > 2500 ? 10 : 12);
  // свежая башня вся в движении — счётчик должен быть актуален сразу
  // (иначе «мир спит»-оптимизация пропустит первый кадр и башня зависнет)
  awakeBlocks = layout.pts.length;
  // calm-сон отсчитывается ОТ ПОСТРОЙКИ — иначе башня засыпает мгновенно, вися в воздухе
  lastFireT = performance.now();
  simSinceFire = 0;
  $('btnFire').disabled = false;
  setCrosshair(true);
  resetCrosshair();

  toast(`«${SHAPE_META[params.shape]}» из ${BLOCK_MATS[params.bMat].label.toLowerCase()}: ${layout.pts.length} бл · ${layout.layers} сл`, 2000);
  if (layout.pts.length > 2500) {
    toast(`${layout.pts.length} блоков: оседание 5-10 c, затем 60 FPS`, 3500);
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
  if (blockMesh) {
    const hits = _ray.intersectObject(blockMesh, false);
    if (hits.length) return hits[0].point.clone();
  }
  const dir = _ray.ray.direction;
  if (dir.y < -1e-4) {
    const t = -camera.position.y / dir.y;
    if (t > 0) return camera.position.clone().addScaledVector(dir, t);
  }
  return camera.position.clone().addScaledVector(dir, 80);
}

// спавн одного снаряда
function makeCore(r, mass, speed, dir, dist) {
  // спавн всегда ПЕРЕД камерой на безопасном расстоянии: минимум r+1.2 (иначе
  // шар рождался у самого носа и «закрывал экран»), не дальше 3.5;
  // для крупных ядер (гигант r≈2) отодвигаем сильнее — r*2.8, чтобы не занимал кадр
  const d = Math.max(r + 1.2, Math.min(3.5, dist - r - 0.1), r * 2.8);
  const spawn = camera.position.clone().addScaledVector(dir, d);
  spawn.y = Math.max(spawn.y, r + 0.05);

  const h = engine.addSphere(spawn.x, spawn.y, spawn.z, r, mass);
  engine.launch(h, dir.x * speed, dir.y * speed, dir.z * speed);

  const mesh = new THREE.Mesh(getCoreGeo(r), getCoreMat(params.cMat));
  mesh.castShadow = true;
  mesh.position.copy(spawn);
  scene.add(mesh);
  const c = { h, mesh, v0: speed, boom: false, r };
  cores.push(c);

  if (cores.length > 14) {
    const old = cores.shift();
    engine.remove(old.h);
    scene.remove(old.mesh); // геометрия кэширована — не dispose
  }
}

function fire() {
  if (!built || !engine) return;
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
      makeCore(r, cm.density * (4 / 3) * Math.PI * r * r * r, sp, dir, dist);
    }
  } else if (params.proj === 'giant') {
    const r = Math.min(2.0, params.coreR * 1.6);
    makeCore(r, cm.density * (4 / 3) * Math.PI * r * r * r, params.speed, dir0, dist);
  } else {
    makeCore(params.coreR, cm.density * (4 / 3) * Math.PI * params.coreR * params.coreR * params.coreR,
      params.speed, dir0, dist);
  }

  // новый выстрел — новые события потери опоры: будилка снова разрешена
  // каждому блоку один раз (флаги woke иначе не сбрасывались никогда,
  // и будилка молчала уже после второго выстрела)
  for (const b of blocks) b.woke = false;

  sfxInit();
  sfxShot();
  shake = params.proj === 'giant' ? 0.9 : 0.55;
  lastFireT = performance.now();
  simSinceFire = 0;
}

/* ================= звук (WebAudio, полностью процедурный) ================= */
let AC = null, rumbleGain = null, noiseBuf = null, lastThud = 0, silenceT = 0;

function sfxInit() {
  if (!params.sound) return;
  if (AC) { if (AC.state === 'suspended') AC.resume().catch(() => {}); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    const len = Math.floor(AC.sampleRate * 1.5);
    noiseBuf = AC.createBuffer(1, len, AC.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    // непрерывный грохот обломков: зацикленный шум через НЧ-фильтр
    const src = AC.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const lp = AC.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 220;
    rumbleGain = AC.createGain();
    rumbleGain.gain.value = 0;
    src.connect(lp);
    lp.connect(rumbleGain);
    rumbleGain.connect(AC.destination);
    src.start();
  } catch (e) { AC = null; }
}

function playNoise(dur, freq, gain) {
  if (!AC || !noiseBuf) return;
  try {
    const src = AC.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = AC.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = AC.createGain();
    const t = AC.currentTime;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f); f.connect(g); g.connect(AC.destination);
    src.start(t);
    src.stop(t + dur);
  } catch (e) { /* звук не критичен */ }
}

function playTone(freq, dur, gain) {
  if (!AC) return;
  try {
    const o = AC.createOscillator();
    o.type = 'sine';
    const g = AC.createGain();
    const t = AC.currentTime;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * 0.45), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(AC.destination);
    o.start(t);
    o.stop(t + dur);
  } catch (e) { /* звук не критичен */ }
}

function sfxShot() { playTone(95, 0.3, 0.5); playNoise(0.22, 500, 0.4); }
function sfxBoom() { playTone(52, 0.7, 0.9); playNoise(0.55, 320, 0.7); }
function sfxThud(v) { playNoise(0.09, 600 + Math.random() * 900, Math.min(0.22, v)); }

function sfxUpdate(dt) {
  if (!AC) return;
  if (!params.sound) { rumbleGain.gain.value = 0; return; }
  // громкость грохота — от доли блоков в движении; быстрое затухание при тишине
  const level = awakeBlocks > 0
    ? Math.min(0.22, (awakeBlocks / Math.max(200, blocks.length)) * 0.4)
    : 0;
  const k = level > rumbleGain.gain.value ? 0.12 : 0.35; // атака мягче, спад резче
  rumbleGain.gain.value += (level - rumbleGain.gain.value) * k;
  if (rumbleGain.gain.value < 0.001) rumbleGain.gain.value = 0;
  // полная тишина: приостанавливаем AudioContext (ноль нагрузки и гарантированный молчание)
  if (level === 0 && rumbleGain.gain.value === 0) {
    silenceT += dt;
    if (silenceT > 2 && AC.state === 'running') AC.suspend().catch(() => {});
  } else {
    silenceT = 0;
    if (AC.state === 'suspended') AC.resume().catch(() => {});
  }
  // редкие стуки по выборочным движущимся блокам
  const now = performance.now();
  if (awakeBlocks > 0 && now - lastThud > 150 && Math.random() < Math.min(0.12, awakeBlocks / 1500)) {
    lastThud = now;
    const b = blocks[(Math.random() * blocks.length) | 0];
    try {
      if (!engine.isSleeping(b.h)) {
        const v = engine.getVel(b.h);
        const sp = Math.hypot(v.x, v.y, v.z);
        if (sp > 3.5) sfxThud(sp / 45);
      }
    } catch (e) { /* ignore */ }
  }
}

/* ================= будилка блоков ================= */
// Соседи просыпаются при потере опоры: убирается опора у блока СВЕРХУ (сидел
// на сдвинувшемся) и боковых на том же уровне. Блок снизу опору не теряет —
// его не будим (иначе лавинное перебуждение всей кладки).
function wakeNeighbors(i) {
  const nb = neighbors[i];
  if (!nb) return;
  for (const j of nb) {
    const b = blocks[j];
    if (b && !b.woke) {
      const dy = origPos[j * 3 + 1] - origPos[i * 3 + 1];
      if (dy >= 0) { b.woke = true; engine.wakeBody(b.h); } // сверху и на уровне
    }
  }
}

/* ================= синхронизация физика -> графика ================= */
// обходим только АКТИВНЫЕ тела (Rapier сам знает, кто движется): O(движущиеся) вместо O(все блоки)
function syncBlocks() {
  let awake = 0, updated = false;
  let minI = Infinity, maxI = -Infinity; // диапазон изменённых инстансов (частичная загрузка)
  // calm-сон по СИМУЛЯЦИОННОМУ времени: через 12 сим-секунд после постройки/выстрела
  // принудительно засыпает всё, что почти покоится (v<1.2 м/с и не падает —
  // |vy|<0.3 отсекает блоки в полёте: их замораживать нельзя, повиснут в воздухе).
  // Завалы из обломков иначе дрожат вечно и держат весь мир активным
  const calm = simSinceFire > 12;
  const toSleep = [];
  engine.forActive((handle, p, q, body) => {
    const i = handleIdx.get(handle);
    if (i === undefined) return;
    _P.set(p.x, p.y, p.z);
    _Q.set(q.x, q.y, q.z, q.w);
    _M.compose(_P, _Q, _S);
    blockMesh.setMatrixAt(i, _M);
    if (i < minI) minI = i;
    if (i > maxI) maxI = i;
    const o = i * 3;
    const dx = p.x - origPos[o], dy = p.y - origPos[o + 1], dz = p.z - origPos[o + 2];
    const disp2 = dx * dx + dy * dy + dz * dz;
    if (counted && !counted[i]) {
      if (disp2 > 2.25) {
        counted[i] = 1;
        destroyed++;
      }
    }
    // потеря опоры: блок заметно сдвинулся — будим исходных соседей
    if (disp2 > 0.12) wakeNeighbors(i);
    if (calm) {
      const v = engine.getVel(body);
      const slow = v.x * v.x + v.y * v.y + v.z * v.z;
      const noFall = Math.abs(v.y) < 0.4; // падающие не замораживаем — повиснут
      if (noFall && (slow < 1.44 || (slow < 9 && p.y < 2.5))) toSleep.push(body);
    }
    awake++;
    updated = true;
  });
  for (const b of toSleep) engine.sleepBody(b);
  if (updated && maxI >= 0) {
    // частичная загрузка: на GPU уходит только изменённый диапазон матриц
    // (полная загрузка 5000 инстансов — 320 КБ/кадр; при мелких событиях — сотни байт)
    const im = blockMesh.instanceMatrix;
    im.updateRanges.push({ start: minI * 16, count: (maxI - minI + 1) * 16 });
    im.needsUpdate = true;
  }
  awakeBlocks = awake;
}

function syncCores(dt) {
  coresMoving = false;
  for (const c of cores) {
    if (!engine.isSleeping(c.h)) coresMoving = true;
    const t = engine.copyTransform(c.h);
    // страховка от «зажатия» ядром в пол: падающие блоки сверху могут вмять
    // ядро в плиту земли (Node-тест: центр уходил на −0.65 м под поверхность).
    // Глубоко утонувшее живое ядро поднимаем на поверхность, скорость не трогаем.
    if (t.p.y < c.r * 0.55) { // и спящее: Rapier может усыпить ядро, уже вжатое в пол
      engine.teleport(c.h, t.p.x, c.r + 0.05, t.p.z);
      engine.copyTransform(c.h); // OUT обновлён — t.p теперь после подъёма
    }
    c.mesh.position.set(t.p.x, t.p.y, t.p.z);
    c.mesh.quaternion.set(t.q.x, t.q.y, t.q.z, t.q.w);
    const v = engine.getVel(c.h);
    const sp = Math.hypot(v.x, v.y, v.z);
    // первый контакт с чем-то твёрдым у башни
    if (!c.boom) {
      const near = Math.hypot(t.p.x, t.p.z) < towerExtent + 4 && t.p.y < towerH + 3;
      if (sp < c.v0 * 0.65 && near) {
        c.boom = true;
        sfxBoom();
        shake = Math.max(shake, 0.75);
      }
    }
    // докатившееся ядро засыпает: без этого оно катится вечно и держит мир активным
    if (!engine.isSleeping(c.h)) {
      if (sp < 1.2 && t.p.y < c.r + 0.6) {
        c.slowT = (c.slowT || 0) + dt;
        if (c.slowT > 1.2) { engine.sleepBody(c.h); c.slowT = 0; }
      } else c.slowT = 0;
    }
  }
}

/* ================= загрузка движка ================= */
async function initEngine() {
  if (engine || switching) return;
  switching = true;
  setLoading(true, 'Загрузка Rapier…');
  try {
    // в SW прекэш лежит как ?v=1.7.1 (без буквы v) — следим, чтобы URL совпадал,
    // иначе адаптер не найдётся в кэше при офлайн-запуске после обновления
    const mod = await import('./engines/rapier-engine.js?v=' + APP_VERSION.replace(/^v/, ''));
    engine = await mod.default();
    await nextFrame(); nextFrame();
    rebuild();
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

function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);

  if (engine && built) {
    // МИР СПИТ — физику не считаем вовсе (0 мс вместо даже дешёвого шага).
    // Пробуждение происходит только от нового ядра (launch) — оно увидит anyCore
    const anyCoreMoving = awakeBlocks > 0 || (() => { for (const c of cores) if (!engine.isSleeping(c.h)) return true; return false; })();
    if (anyCoreMoving) {
      const t0 = performance.now();
      try {
        // адаптивные подшаги: при тяжёлой физике (тысячи тел в обале) снижаем
        // число шагов симуляции, чтобы FPS не проваливался; качество рендера не трогаем
        const maxSub = stepMs > 45 ? 1 : stepMs > 22 ? 2 : 3;
        const nsub = engine.step(dt, 1 / 60, maxSub);
        simSinceFire += nsub / 60;
        syncBlocks();
        syncCores(dt);
        sfxUpdate(dt);
      } catch (e) {
        // ошибка физики не останавливает рендер, но ВИДНА на экране — без гаданий
        console.error(e);
        setStickyErr('физика: ' + ((e && e.message) || e));
      }
      stepMs += (performance.now() - t0 - stepMs) * 0.08;
      // сторож: шаг дороже 1.2 c (слабое устройство) — облегчаем солвер,
      // оседание идёт дольше, но приложение не «замерзает»
      const lastStepMs = performance.now() - t0;
      if (lastStepMs > 1200 && !solverEased) {
        solverEased = true;
        engine.setSolver(8);
        toast('Облегчаю физику под это устройство…', 3000);
      }
    } else {
      sfxUpdate(dt); // затихающий хвост звука без физики
    }
    // тени пересчитываются только когда сцена живая; в покое — заморожены (экономия GPU)
    renderer.shadowMap.needsUpdate = awakeBlocks > 0 || coresMoving;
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
    `${APP_VERSION} · ${fpsVal} FPS · Rapier · ${blocks.length} бл`,
    `в движении: ${awakeBlocks} · физика: ${stepMs.toFixed(1)} мс · 💥 ${destroyed}`,
  ];
  if (stickyErr) lines.push('⚠ ' + stickyErr);
  $('stats').textContent = lines.join('\n');
}

/* динамическое разрешение (DRS): в разгар обвала GPU рисует в уменьшенном буфере,
   потом качество возвращается. На iPhone это главный рычаг FPS в обвале */
const RES_TIERS = [1, 0.85, 0.72, 0.6];
let resTier = 0, drsCooldown = 0, drsLow = 0, drsHigh = 0;
function applyRes() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr * RES_TIERS[resTier]);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
}
function drsTick(fps) {
  if (drsCooldown > 0) { drsCooldown--; return; }
  if (fps < 33 && resTier < RES_TIERS.length - 1) {
    if (++drsLow >= 2) { resTier++; drsLow = 0; drsHigh = 0; drsCooldown = 6; applyRes(); }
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
function syncUI() {
  const set = (id, val) => { const el = $(id); if (el) el.value = val; };
  const put = (id, text) => { const el = $(id); if (el) el.textContent = text; };
  const rb = $('rBlocks');
  if (rb) rb.max = String(BLOCKS_MAX); // потолок зависит от устройства
  set('rBlocks', params.blocks); put('vBlocks', params.blocks + ' бл.');
  set('rCore', params.coreR);    put('vCore', params.coreR.toFixed(1) + ' м');
  set('rSpeed', params.speed);   put('vSpeed', params.speed + ' м/с');
  document.querySelectorAll('.shp').forEach((b) =>
    b.classList.toggle('active',
      b.dataset.shape === params.shape ||
      b.dataset.bmat === params.bMat ||
      b.dataset.cmat === params.cMat ||
      b.dataset.p === params.proj));
  const os = $('optSound');
  if (os) os.classList.toggle('active', params.sound);
}

on('rBlocks', 'input', (e) => { params.blocks = +e.target.value; $('vBlocks').textContent = params.blocks + ' бл.'; saveParams(); });
on('rCore', 'input', (e) => { params.coreR = +e.target.value; $('vCore').textContent = params.coreR.toFixed(1) + ' м'; saveParams(); });
on('rSpeed', 'input', (e) => { params.speed = +e.target.value; $('vSpeed').textContent = params.speed + ' м/с'; saveParams(); });

on('shapes', 'click', (e) => {
  const btn = e.target.closest('.shp');
  if (!btn || btn.dataset.shape === params.shape) return;
  params.shape = btn.dataset.shape;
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

on('optSound', 'click', () => {
  params.sound = !params.sound;
  saveParams();
  if (params.sound) sfxInit();
  syncUI();
});

on('btnBuild', 'click', async () => {
  if (!engine) { initEngine(); return; }
  $('panel').classList.add('hidden');
  setLoading(true, 'Построение башни…');
  try {
    await nextFrame(); nextFrame();
    rebuild();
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
animate();
initEngine();
window.__towerBooted = true; // watchdog в index.html видит: приложение ожило
try { sessionStorage.removeItem('twBootFix'); } catch (e) { /* ignore */ }
