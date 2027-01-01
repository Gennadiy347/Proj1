import * as THREE from 'three';
import { OrbitControls } from '../lib/OrbitControls.js';
import { TowerSim, BLOCK_MATS, CORE_MATS } from './sim.js?v=2.0.0';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// защищённая обвязка UI: если элемента нет (смешанный кэш версий) — не падаем,
// а пропускаем. Чёрный экран из-за "старый JS + новый HTML" больше невозможен.
function on(id, ev, fn) {
  const el = $(id);
  if (el) el.addEventListener(ev, fn);
  else console.warn('[tower] нет элемента #' + id + ' — пропускаю обработчик');
}
const APP_VERSION = 'v2.0.0';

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
// Физика материалов (плотность/трение) живёт в sim.js (BLOCK_MATS/CORE_MATS) —
// здесь только визуальные палитры блоков и внешний вид ядер.
const BLOCK_PALETTE = {
  wood:  { hue: [0.055, 0.105], sat: [0.38, 0.55], light: [0.34, 0.55] },
  stone: { hue: [0.60, 0.66],  sat: [0.01, 0.07], light: [0.40, 0.62] },
  ice:   { hue: [0.52, 0.58],  sat: [0.22, 0.45], light: [0.62, 0.85] },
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
// Вся физика (блоки, ядра, сон, будилка, счётчики) живёт в TowerSim (sim.js).
// Здесь — только three-объекты и UI-состояние.
let engine = null;
let sim = null;
let blockMesh = null;
let built = false;
let towerH = 10, towerExtent = 8;
let shake = 0;
let switching = false;        // идёт загрузка физического движка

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
  // тела снесёт sim.build() через destroyWorld — здесь только меши
  if (sim) for (const c of sim.cores) { if (c.mesh) scene.remove(c.mesh); } // геометрия/материал ядер кэшированы
  if (blockMesh) { scene.remove(blockMesh); blockMesh.dispose(); blockMesh = null; }
}

function blockColor(col) {
  const m = BLOCK_PALETTE[params.bMat];
  const h = m.hue[0] + Math.random() * (m.hue[1] - m.hue[0]);
  const s = m.sat[0] + Math.random() * (m.sat[1] - m.sat[0]);
  const l = m.light[0] + Math.random() * (m.light[1] - m.light[0]);
  col.setHSL(h, s, l);
}

function syncDirtyFromSim() {
  if (!blockMesh || !sim) return;
  const list = sim.dirtyList;
  if (!list.length) return;
  const pos = sim.pos, quat = sim.quat;
  let minI = Infinity, maxI = -Infinity;
  for (const i of list) {
    const o = i * 3, qo = i * 4;
    _P.set(pos[o], pos[o + 1], pos[o + 2]);
    _Q.set(quat[qo], quat[qo + 1], quat[qo + 2], quat[qo + 3]);
    _M.compose(_P, _Q, _S);
    blockMesh.setMatrixAt(i, _M);
    if (i < minI) minI = i;
    if (i > maxI) maxI = i;
  }
  const im = blockMesh.instanceMatrix;
  if (typeof im.addUpdateRange === 'function') im.addUpdateRange(minI * 16, (maxI - minI + 1) * 16);
  else {
    if (!im.updateRanges) im.updateRanges = [];
    im.updateRanges.push({ start: minI * 16, count: (maxI - minI + 1) * 16 });
  }
  im.needsUpdate = true;
  list.length = 0;
}

function syncAllFromSim() {
  const pos = sim.pos, quat = sim.quat;
  for (let i = 0; i < sim.count; i++) {
    const o = i * 3, qo = i * 4;
    _P.set(pos[o], pos[o + 1], pos[o + 2]);
    _Q.set(quat[qo], quat[qo + 1], quat[qo + 2], quat[qo + 3]);
    _M.compose(_P, _Q, _S);
    blockMesh.setMatrixAt(i, _M);
  }
  blockMesh.instanceMatrix.needsUpdate = true;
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
  const info = sim.build(params.shape, params.blocks, params.bMat);
  towerH = info.h;
  towerExtent = info.extent;

  blockMesh = new THREE.InstancedMesh(blockGeo, blockMat, info.pts.length);
  blockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  blockMesh.castShadow = true;
  blockMesh.receiveShadow = true;
  const col = new THREE.Color();
  for (let i = 0; i < info.pts.length; i++) {
    blockColor(col);
    blockMesh.setColorAt(i, col);
  }
  if (blockMesh.instanceColor) blockMesh.instanceColor.needsUpdate = true;
  scene.add(blockMesh);
  syncAllFromSim();

  frameTower();
  built = true;
  $('btnFire').disabled = false;
  setCrosshair(true);
  resetCrosshair();

  await preSettle();
  syncAllFromSim(); // финальная картинка — точно по уснувшим телам

  toast(`«${SHAPE_META[params.shape]}» из ${BLOCK_MATS[params.bMat].label.toLowerCase()}: ${info.pts.length} бл · ${info.layers} сл`, 2000);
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

  sfxInit();
  sfxShot();
  shake = params.proj === 'giant' ? 0.9 : 0.55;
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
  if (!AC || !sim) return;
  if (!params.sound) { rumbleGain.gain.value = 0; return; }
  // громкость грохота — от доли блоков в движении; быстрое затухание при тишине
  const awake = sim.awakeBlocks;
  const level = awake > 0
    ? Math.min(0.22, (awake / Math.max(200, sim.count)) * 0.4)
    : 0;
  const k = level > rumbleGain.gain.value ? 0.12 : 0.35; // атака мягче, спад резче
  rumbleGain.gain.value += (level - rumbleGain.gain.value) * k;
  if (rumbleGain.gain.value < 0.001) rumbleGain.gain.value = 0;
  // полная тишина: приостанавливаем AudioContext (ноль нагрузки и гарантированное молчание)
  if (level === 0 && rumbleGain.gain.value === 0) {
    silenceT += dt;
    if (silenceT > 2 && AC.state === 'running') AC.suspend().catch(() => {});
  } else {
    silenceT = 0;
    if (AC.state === 'suspended') AC.resume().catch(() => {});
  }
  // редкие стуки по случайному блоку (скорость — 0, если он спит)
  const now = performance.now();
  if (awake > 0 && now - lastThud > 150 && Math.random() < Math.min(0.12, awake / 1500)) {
    lastThud = now;
    const sp = sim.randomActiveSpeed();
    if (sp > 3.5) sfxThud(sp / 45);
  }
}

/* ================= синхронизация ядер -> графика ================= */
// Трансформации ядер TowerSim ведёт сам (sim.stepOnce); здесь только меши и звук.
function syncCoresMeshes() {
  for (const c of sim.cores) {
    if (c.boom && !c._boomPlayed) {
      c._boomPlayed = true;
      sfxBoom();
      shake = Math.max(shake, 0.75);
    }
    if (c.mesh) {
      c.mesh.position.set(c.x, c.y, c.z);
      c.mesh.quaternion.set(c.qx, c.qy, c.qz, c.qw);
    }
  }
}

/* ================= загрузка движка ================= */
async function initEngine() {
  if (engine || switching) return;
  switching = true;
  setLoading(true, 'Загрузка Rapier…');
  try {
    // в SW прекэш лежит как ?v=2.0.0 (без буквы v) — следим, чтобы URL совпадал,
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
    if (!sim.isIdle()) {
      try {
        // Бюджет 11 мс физики на кадр: sim.advance сам режет шаги по цене шага
        // и отбрасывает backlog — slow-motion вместо спирали смерти на слабом шаге.
        // Мир спит (isIdle) — физика не считается вовсе, 0 мс.
        sim.advance(dt, 11);
        syncDirtyFromSim();
        syncCoresMeshes();
      } catch (e) {
        // ошибка физики не останавливает рендер, но ВИДНА на экране — без гаданий
        console.error(e);
        setStickyErr('физика: ' + ((e && e.message) || e));
      }
    }
    sfxUpdate(dt);
    // тени пересчитываются, только пока мир живой, и не чаще чем через кадр:
    // у статичной башни карта не меняется, а в обвале лаг в кадр незаметен
    renderer.shadowMap.needsUpdate = !sim.isIdle() && (frameNo++ & 1) === 0;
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
animate();
initEngine();
window.__towerBooted = true; // watchdog в index.html видит: приложение ожило
try { sessionStorage.removeItem('twBootFix'); } catch (e) { /* ignore */ }
