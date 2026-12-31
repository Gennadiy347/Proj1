import * as THREE from 'three';
import { OrbitControls } from '../lib/OrbitControls.js';

const $ = (id) => document.getElementById(id);

/* ================= параметры ================= */
const params = { blocks: 500, coreR: 0.5, speed: 40, engine: 'rapier' };
try { Object.assign(params, JSON.parse(localStorage.getItem('towerParams') || '{}')); } catch (e) { /* по умолчанию */ }

const ENGINE_META = {
  rapier: { file: './engines/rapier-engine.js', label: 'Rapier', sub: 'Rust · WASM' },
  jolt:   { file: './engines/jolt-engine.js',   label: 'Jolt',   sub: 'C++ · WASM' },
  cannon: { file: './engines/cannon-engine.js', label: 'Cannon', sub: 'JavaScript' },
};

if (!ENGINE_META[params.engine]) params.engine = 'rapier';
if (!Number.isFinite(params.blocks)) params.blocks = 500;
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
    new THREE.PlaneGeometry(1200, 1200),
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
let towerH = 10, towerW = 5;
let awakeBlocks = 0;
let stepMs = 0;
let shake = 0;
const engineCache = {};

const blockGeo = new THREE.BoxGeometry(0.97, 0.97, 0.97);
const blockMat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.02 });
const coreMat = new THREE.MeshStandardMaterial({ color: 0x39404a, metalness: 0.9, roughness: 0.28 });

const _M = new THREE.Matrix4();
const _P = new THREE.Vector3();
const _Q = new THREE.Quaternion();
const _S = new THREE.Vector3(1, 1, 1);
const _dir = new THREE.Vector3();
const _target = new THREE.Vector3();

/* ================= раскладка башни ================= */
function towerLayout(n) {
  const size = 1;
  const s = Math.max(4, Math.min(20, Math.round(Math.sqrt(n / 8.8))));
  const p = 4 * s - 4;                 // блоков в одном кольце-ряду
  const L = Math.max(1, Math.floor(n / p));
  const rem = n - p * L;               // неполное верхнее кольцо

  const ring = [];
  for (let i = 0; i < s; i++) ring.push([i, 0]);
  for (let j = 1; j < s; j++) ring.push([s - 1, j]);
  for (let i = s - 2; i >= 0; i--) ring.push([i, s - 1]);
  for (let j = s - 2; j >= 1; j--) ring.push([0, j]);

  const pts = [];
  const off = (s - 1) / 2;
  for (let l = 0; l < L; l++) {
    const y = size / 2 + l * size + l * 0.001;
    for (const [ix, iz] of ring) pts.push({ x: (ix - off) * size, y, z: (iz - off) * size });
  }
  if (rem > 0) {
    const y = size / 2 + L * size + L * 0.001;
    for (let k = 0; k < rem; k++) pts.push({ x: (ring[k][0] - off) * size, y, z: (ring[k][1] - off) * size });
  }
  const layers = L + (rem > 0 ? 1 : 0);
  return { pts, side: s, layers, h: layers * size };
}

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
  engine.addGround(0, -1, 0, 600, 1, 600);

  const layout = towerLayout(params.blocks);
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
  towerW = layout.side;
  frameTower();
  built = true;
  $('btnFire').disabled = false;

  toast(`Башня: ${layout.pts.length} блоков · ${layout.layers} слоёв · ${ENGINE_META[params.engine].label}`);
}

function frameTower() {
  const h = Math.max(towerH, 6);
  const w = Math.max(towerW, 4);
  const dist = Math.max(11, h * 1.35, w * 2.6);
  camera.position.set(dist * 0.72, h * 0.85, dist * 0.72);
  controls.target.set(0, h * 0.42, 0);
  controls.minDistance = 3;
  controls.maxDistance = dist * 3.2;
  controls.update();

  sun.position.set(h * 1.1, h * 2.4, h * 0.9);
  const sc = sun.shadow.camera;
  const ext = (h + w) * 0.95 + 6;
  sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext;
  sc.near = 1; sc.far = h * 6 + 60;
  sc.updateProjectionMatrix();

  scene.fog.near = dist * 1.2;
  scene.fog.far = dist * 7;
}

/* ================= выстрел ================= */
function fire() {
  if (!built || !engine) return;
  _target.set(
    (Math.random() - 0.5) * 0.8,
    Math.min(towerH * 0.45, towerH - 1.2),
    (Math.random() - 0.5) * 0.8
  );
  _dir.copy(_target).sub(camera.position).normalize();

  const spawn = camera.position.clone().addScaledVector(_dir, 2.5);
  spawn.y = Math.max(spawn.y, params.coreR + 0.05);

  const mass = 7800 * (4 / 3) * Math.PI * params.coreR * params.coreR * params.coreR; // чугун
  const h = engine.addSphere(spawn.x, spawn.y, spawn.z, params.coreR, mass);
  engine.launch(h, _dir.x * params.speed, _dir.y * params.speed, _dir.z * params.speed);

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(params.coreR, 36, 24), coreMat);
  mesh.castShadow = true;
  mesh.position.copy(spawn);
  scene.add(mesh);
  cores.push({ h, mesh, dirty: true });

  if (cores.length > 5) {
    const old = cores.shift();
    engine.remove(old.h);
    scene.remove(old.mesh);
    old.mesh.geometry.dispose();
  }

  shake = 0.55;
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
  const meta = ENGINE_META[id];
  setLoading(true, `Загрузка ${meta.label}…`);
  try {
    if (!engineCache[id]) {
      const mod = await import(meta.file);
      engineCache[id] = await mod.default();
    }
    engine = engineCache[id];
    await nextFrame(); nextFrame();
    rebuild();
    toast(`${meta.label} готов · ${meta.sub}`);
  } catch (e) {
    console.error(e);
    toast('Ошибка загрузки движка: ' + (e && e.message ? e.message : e), 5000);
  }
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
  $('stats').textContent =
    `${fpsVal} FPS · ${ENGINE_META[params.engine].label}\n` +
    `в движении: ${awakeBlocks} · физика: ${stepMs.toFixed(1)} мс`;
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
function fmtBlocks(n) { return n + ' бл.'; }

function syncUI() {
  $('rBlocks').value = params.blocks;
  $('rCore').value = params.coreR;
  $('rSpeed').value = params.speed;
  $('vBlocks').textContent = fmtBlocks(params.blocks);
  $('vCore').textContent = params.coreR.toFixed(1) + ' м';
  $('vSpeed').textContent = params.speed + ' м/с';
  document.querySelectorAll('.eng').forEach((b) =>
    b.classList.toggle('active', b.dataset.engine === params.engine)
  );
}

$('rBlocks').addEventListener('input', (e) => { params.blocks = +e.target.value; $('vBlocks').textContent = fmtBlocks(params.blocks); saveParams(); });
$('rCore').addEventListener('input', (e) => { params.coreR = +e.target.value; $('vCore').textContent = params.coreR.toFixed(1) + ' м'; saveParams(); });
$('rSpeed').addEventListener('input', (e) => { params.speed = +e.target.value; $('vSpeed').textContent = params.speed + ' м/с'; saveParams(); });

$('engines').addEventListener('click', (e) => {
  const btn = e.target.closest('.eng');
  if (!btn || btn.dataset.engine === params.engine) return;
  params.engine = btn.dataset.engine;
  saveParams();
  syncUI();
  setEngine(params.engine);
});

$('btnBuild').addEventListener('click', async () => {
  if (!engine) { setEngine(params.engine); return; }
  $('panel').classList.add('hidden');
  setLoading(true, 'Построение башни…');
  try {
    await nextFrame(); nextFrame();
    rebuild();
  } catch (e) {
    console.error(e);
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
