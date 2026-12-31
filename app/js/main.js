import * as THREE from 'three';
import { OrbitControls } from '../lib/OrbitControls.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const APP_VERSION = 'v1.1.1';

/* ================= параметры ================= */
const params = { blocks: 500, coreR: 0.5, speed: 40, engine: 'rapier', shape: 'ring', shotMode: 'camera', azimuth: 0, aimH: 40 };
try { Object.assign(params, JSON.parse(localStorage.getItem('towerParams') || '{}')); } catch (e) { /* по умолчанию */ }

const ENGINE_META = {
  rapier: { file: './engines/rapier-engine.js', label: 'Rapier', sub: 'Rust · WASM' },
  jolt:   { file: './engines/jolt-engine.js',   label: 'Jolt',   sub: 'C++ · WASM' },
  cannon: { file: './engines/cannon-engine.js', label: 'Cannon', sub: 'JavaScript' },
};
const SHAPE_META = {
  ring:    'Кольцо',
  solid:   'Сплошная',
  pyramid: 'Пирамида',
  wall:    'Стена',
};

if (!ENGINE_META[params.engine]) params.engine = 'rapier';
if (!SHAPE_META[params.shape]) params.shape = 'ring';
if (params.shotMode !== 'camera' && params.shotMode !== 'azimuth') params.shotMode = 'camera';
if (!Number.isFinite(params.blocks)) params.blocks = 500;
params.blocks = clamp(Math.round(params.blocks / 100) * 100, 100, 2000);
if (!Number.isFinite(params.coreR) || params.coreR < 0.3 || params.coreR > 1.5) params.coreR = 0.5;
if (!Number.isFinite(params.speed) || params.speed < 15 || params.speed > 80) params.speed = 40;
if (!Number.isFinite(params.azimuth)) params.azimuth = 0;
params.azimuth = clamp(params.azimuth, 0, 360);
if (!Number.isFinite(params.aimH)) params.aimH = 40;
params.aimH = clamp(params.aimH, 5, 95);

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
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();

// градиентное небо + мягкое окружение для PBR-материалов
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

const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun);
scene.add(sun.target);

scene.add(new THREE.HemisphereLight(0xbcd7ff, 0x6b5b4c, 0.55));

// земля с процедурной текстурой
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
let blocks = [];          // { h, i, dirty }
let cores = [];           // { h, mesh }
let built = false;
let towerH = 10, towerExtent = 8;
let awakeBlocks = 0;
let stepMs = 0;
let shake = 0;
let switching = false;
const engineCache = {};

const blockGeo = new THREE.BoxGeometry(0.97, 0.97, 0.97);
const blockMat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.02 });
const coreMat = new THREE.MeshStandardMaterial({ color: 0x39404a, metalness: 0.9, roughness: 0.28 });

const _M = new THREE.Matrix4();
const _P = new THREE.Vector3();
const _Q = new THREE.Quaternion();
const _S = new THREE.Vector3(1, 1, 1);

/* ================= раскладки башен ================= */
// каждая раскладка генерирует точки снизу вверх и обрезается ровно до n блоков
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

function ringRow(s) {
  const row = [];
  for (let i = 0; i < s; i++) row.push([i, 0]);
  for (let j = 1; j < s; j++) row.push([s - 1, j]);
  for (let i = s - 2; i >= 0; i--) row.push([i, s - 1]);
  for (let j = s - 2; j >= 1; j--) row.push([0, j]);
  return row;
}

function layoutRing(n) {
  const s = Math.round(clamp(Math.sqrt(n / 8.8), 4, 20));
  const p = 4 * s - 4;
  const row = ringRow(s);
  const off = (s - 1) / 2;
  const all = [];
  for (let l = 0; l < Math.ceil(n / p); l++) {
    const y = 0.5 + l;
    for (const [ix, iz] of row) all.push({ x: (ix - off), y, z: (iz - off) });
  }
  return finishLayout(all, n);
}

function layoutSolid(n) {
  const s = Math.round(clamp(Math.sqrt(n / 10), 4, 14));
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
  const S = Math.round(clamp(Math.sqrt(n / 5.4), 5, 16));
  const all = [];
  let l = 0;
  while (all.length < n) {
    const s = Math.max(4, S - (l >> 1));
    const off = (s - 1) / 2;
    for (let i = 0; i < s; i++)
      for (let j = 0; j < s; j++)
        all.push({ x: i - off, y: 0.5 + l, z: j - off });
    l++;
    if (s === 4 && l > 200) break; // страховка
  }
  return finishLayout(all, n);
}

function layoutWall(n) {
  let H = Math.round(clamp(Math.sqrt(n / 8), 4, 26));
  let W = Math.ceil(n / (2 * H));
  if (W > 60) { H = Math.min(26, Math.ceil(n / 120)); W = Math.ceil(n / (2 * H)); }
  const all = [];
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
function clearSceneObjects() {
  for (const c of cores) { engine && engine.remove(c.h); scene.remove(c.mesh); c.mesh.geometry.dispose(); }
  cores = [];
  if (blockMesh) { scene.remove(blockMesh); blockMesh.dispose(); blockMesh = null; }
  blocks = [];
}

function rebuild() {
  if (!engine) return;
  clearSceneObjects();
  engine.destroyWorld();
  engine.createWorld();
  engine.addGround(0, -1, 0, 800, 1, 800);

  const layout = LAYOUTS[params.shape](params.blocks);
  blockMesh = new THREE.InstancedMesh(blockGeo, blockMat, layout.pts.length);
  blockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  blockMesh.castShadow = true;
  blockMesh.receiveShadow = true;

  const col = new THREE.Color();
  layout.pts.forEach((pt, i) => {
    const h = engine.addBox(pt.x, pt.y, pt.z, 0.5, 1900);
    _P.set(pt.x, pt.y, pt.z);
    _Q.identity();
    _M.compose(_P, _Q, _S);
    blockMesh.setMatrixAt(i, _M);
    col.setHSL(0.05 + Math.random() * 0.032, 0.34 + Math.random() * 0.14, 0.48 + Math.random() * 0.18);
    blockMesh.setColorAt(i, col);
    blocks.push({ h, i, dirty: true });
  });
  if (blockMesh.instanceColor) blockMesh.instanceColor.needsUpdate = true;
  scene.add(blockMesh);

  towerH = layout.h;
  towerExtent = layout.extent;
  frameTower();
  built = true;
  $('btnFire').disabled = false;

  toast(`Башня «${SHAPE_META[params.shape]}»: ${layout.pts.length} бл · ${layout.layers} сл · ${ENGINE_META[params.engine].label}`);
  if (params.engine === 'cannon' && params.blocks > 1200) {
    toast('Cannon.js (чистый JS) с таким числом блоков будет тормозить — попробуйте Rapier или Jolt', 4500);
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

/* ================= выстрел и прицел ================= */
function computeShot() {
  const ty = clamp(towerH * params.aimH / 100, 0.5, Math.max(0.6, towerH - 0.3));
  const target = new THREE.Vector3((Math.random() - 0.5) * 0.6, ty, (Math.random() - 0.5) * 0.6);
  let spawn;
  if (params.shotMode === 'camera') {
    const dir = target.clone().sub(camera.position).normalize();
    spawn = camera.position.clone().addScaledVector(dir, 2.5);
    spawn.y = Math.max(spawn.y, params.coreR + 0.05);
  } else {
    const az = params.azimuth * Math.PI / 180;
    const dist = Math.max(12, towerExtent * 2.2 + 6);
    spawn = new THREE.Vector3(-Math.sin(az) * dist, Math.max(ty, params.coreR + 0.05), -Math.cos(az) * dist);
  }
  const dir = target.clone().sub(spawn).normalize();
  return { spawn, dir, target };
}

function fire() {
  if (!built || !engine) return;
  const { spawn, dir } = computeShot();

  const mass = 7800 * (4 / 3) * Math.PI * params.coreR * params.coreR * params.coreR; // чугун
  const h = engine.addSphere(spawn.x, spawn.y, spawn.z, params.coreR, mass);
  engine.launch(h, dir.x * params.speed, dir.y * params.speed, dir.z * params.speed);

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(params.coreR, 36, 24), coreMat);
  mesh.castShadow = true;
  mesh.position.copy(spawn);
  scene.add(mesh);
  cores.push({ h, mesh });

  if (cores.length > 6) {
    const old = cores.shift();
    engine.remove(old.h);
    scene.remove(old.mesh);
    old.mesh.geometry.dispose();
  }

  shake = 0.55;
}

// пунктирная линия прицела (видна при открытом меню настроек)
const aimGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
const aimLine = new THREE.Line(aimGeo, new THREE.LineDashedMaterial({
  color: 0xffb03c, dashSize: 0.8, gapSize: 0.55, transparent: true, opacity: 0.9,
}));
aimLine.frustumCulled = false;
aimLine.visible = false;
scene.add(aimLine);

function updateAimPreview() {
  const open = !$('panel').classList.contains('hidden');
  const show = open && built;
  if (show) {
    const { spawn, target } = computeShot();
    aimGeo.setFromPoints([spawn, target]);
    aimLine.computeLineDistances();
  }
  aimLine.visible = show;
}

/* ================= синхронизация физика -> графика ================= */
function syncBlocks() {
  let awake = 0, updated = false;
  for (const b of blocks) {
    const sleeping = engine.isSleeping(b.h);
    if (!sleeping || b.dirty) {
      const t = engine.copyTransform(b.h);
      _P.set(t.p.x, t.p.y, t.p.z);
      _Q.set(t.q.x, t.q.y, t.q.z, t.q.w);
      _M.compose(_P, _Q, _S);
      blockMesh.setMatrixAt(b.i, _M);
      b.dirty = sleeping;
      updated = true;
      if (!sleeping) awake++;
    }
  }
  if (updated) blockMesh.instanceMatrix.needsUpdate = true;
  awakeBlocks = awake;
}

function syncCores() {
  for (const c of cores) {
    const t = engine.copyTransform(c.h);
    c.mesh.position.set(t.p.x, t.p.y, t.p.z);
    c.mesh.quaternion.set(t.q.x, t.q.y, t.q.z, t.q.w);
  }
}

/* ================= загрузка движка ================= */
async function setEngine(id) {
  if (switching) { toast('Дождитесь загрузки движка…'); return; } // защита от гонки при быстрых тапах
  switching = true;
  const meta = ENGINE_META[id];
  setLoading(true, `Загрузка ${meta.label}…`);
  const prev = engine;
  try {
    if (!engineCache[id]) {
      const mod = await import(meta.file);
      engineCache[id] = await mod.default();
    }
    const next = engineCache[id];
    // Старые тела принадлежат СТАРОМУ движку: очищаем сцену ДО переключения,
    // иначе хэндлы уйдут в новый движок с ещё не созданным миром (краш).
    clearSceneObjects();
    built = false;
    $('btnFire').disabled = true;
    engine = next;
    if (prev && prev !== next) prev.destroyWorld();
    await nextFrame(); nextFrame();
    rebuild();
    setStickyErr('');
    toast(`${meta.label} готов · ${meta.sub}`);
  } catch (e) {
    console.error(e);
    setStickyErr((e && e.message) || String(e));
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
  const dt = Math.min(clock.getDelta(), 0.05);

  if (engine && built) {
    const t0 = performance.now();
    try {
      engine.step(dt, 1 / 60, 3);
      syncBlocks();
      syncCores();
    } catch (e) { /* ошибка физики не должна останавливать рендер */ }
    stepMs += (performance.now() - t0 - stepMs) * 0.08;
  }

  controls.update();
  updateAimPreview();

  if (shake > 0) {
    const k = shake * 0.16;
    camera.position.x += (Math.random() - 0.5) * k;
    camera.position.y += (Math.random() - 0.5) * k;
    camera.position.z += (Math.random() - 0.5) * k;
    shake = Math.max(0, shake - dt * 2.2);
  }

  renderer.render(scene, camera);

  fpsFrames++; fpsTime += dt;
  if (fpsTime >= 0.5) {
    fpsVal = Math.round(fpsFrames / fpsTime);
    fpsFrames = 0; fpsTime = 0;
    updateStats();
  }
}

function updateStats() {
  const lines = [
    `${APP_VERSION} · ${fpsVal} FPS · ${ENGINE_META[params.engine].label}`,
    `в движении: ${awakeBlocks} · физика: ${stepMs.toFixed(1)} мс`,
  ];
  if (stickyErr) lines.push('⚠ ' + stickyErr);
  $('stats').textContent = lines.join('\n');
}

// липкая ошибка: не исчезает как toast, пока не устранится
let stickyErr = '';
function setStickyErr(msg) {
  stickyErr = msg || '';
  updateStats();
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 250));
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

/* ================= UI ================= */
function syncUI() {
  const set = (id, val) => { const el = $(id); if (el) el.value = val; };
  const put = (id, text) => { const el = $(id); if (el) el.textContent = text; };
  set('rBlocks', params.blocks); put('vBlocks', params.blocks + ' бл.');
  set('rCore', params.coreR);    put('vCore', params.coreR.toFixed(1) + ' м');
  set('rSpeed', params.speed);   put('vSpeed', params.speed + ' м/с');
  set('rAz', params.azimuth);    put('vAz', params.azimuth + '°');
  set('rAim', params.aimH);      put('vAim', params.aimH + '%');
  document.querySelectorAll('.eng').forEach((b) =>
    b.classList.toggle('active', b.dataset.engine === params.engine));
  document.querySelectorAll('.shp').forEach((b) =>
    b.classList.toggle('active', b.dataset.shape === params.shape));
  document.querySelectorAll('.sm').forEach((b) =>
    b.classList.toggle('active', b.dataset.mode === params.shotMode));
  const azRow = $('azRow');
  if (azRow) azRow.classList.toggle('hidden', params.shotMode !== 'azimuth');
}

$('rBlocks').addEventListener('input', (e) => { params.blocks = +e.target.value; $('vBlocks').textContent = params.blocks + ' бл.'; saveParams(); });
$('rCore').addEventListener('input', (e) => { params.coreR = +e.target.value; $('vCore').textContent = params.coreR.toFixed(1) + ' м'; saveParams(); });
$('rSpeed').addEventListener('input', (e) => { params.speed = +e.target.value; $('vSpeed').textContent = params.speed + ' м/с'; saveParams(); });
$('rAz').addEventListener('input', (e) => { params.azimuth = +e.target.value; $('vAz').textContent = params.azimuth + '°'; saveParams(); });
$('rAim').addEventListener('input', (e) => { params.aimH = +e.target.value; $('vAim').textContent = params.aimH + '%'; saveParams(); });

$('engines').addEventListener('click', (e) => {
  const btn = e.target.closest('.eng');
  if (!btn || btn.dataset.engine === params.engine) return;
  params.engine = btn.dataset.engine;
  saveParams();
  syncUI();
  setEngine(params.engine);
});

$('shapes').addEventListener('click', (e) => {
  const btn = e.target.closest('.shp');
  if (!btn || btn.dataset.shape === params.shape) return;
  params.shape = btn.dataset.shape;
  saveParams();
  syncUI();
});

$('shotModes').addEventListener('click', (e) => {
  const btn = e.target.closest('.sm');
  if (!btn || btn.dataset.mode === params.shotMode) return;
  params.shotMode = btn.dataset.mode;
  saveParams();
  syncUI();
});

$('btnBuild').addEventListener('click', async () => {
  if (!engine) { setEngine(params.engine); return; }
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

$('btnGear').addEventListener('click', () => $('panel').classList.toggle('hidden'));
$('panelClose').addEventListener('click', () => $('panel').classList.add('hidden'));

$('btnFire').addEventListener('click', fire);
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

/* ================= старт ================= */
resize();
syncUI();
updateStats();
animate();
setEngine(params.engine);
