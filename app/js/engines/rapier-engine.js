// Rapier3D engine adapter — Rust compiled to WebAssembly (wasm inlined as base64)
// https://rapier.rs
export default async function createRapierEngine() {
  const R = await import('../../lib/rapier.mjs');
  await R.init(); // распаковка встроенного wasm

  let world = null;
  const OUT = { p: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } };
  // переиспользуемые векторы обхода: без аллокаций на каждое тело (GC-давление на iOS)
  const _TP = { x: 0, y: 0, z: 0 };
  const _TQ = { x: 0, y: 0, z: 0, w: 1 };

  const api = {
    id: 'rapier',
    label: 'Rapier',
    sub: 'Rust · WebAssembly',

    async init() {},

    createWorld() {
      world = new R.World({ x: 0, y: -9.81, z: 0 });
      world.timestep = 1 / 60;
      api._acc = 0; // остаток аккумулятора прежнего мира новому не нужен
      // базовый солвер; TowerSim после создания мира ставит свою норму
      // (8, на больших башнях 7) — ×12 на устройстве стоит слишком дорого по кадру
      world.integrationParameters.numSolverIterations = 8;
    },

    // сторож: при слишком дорогих шагах солвер можно облегчить на лету
    setSolver(iters) {
      if (world) world.integrationParameters.numSolverIterations = iters;
    },

    addGround(x, y, z, hx, hy, hz) {
      const rb = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(x, y, z));
      world.createCollider(
        R.ColliderDesc.cuboid(hx, hy, hz).setFriction(0.7).setRestitution(0.05),
        rb
      );
      return rb;
    },

    addBox(x, y, z, half, density, friction = 0.55) {
      const rb = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setLinearDamping(0.01)
          // повышенное угловое затухание: катящиеся по льду кубы иначе катаются
          // минутами, будят спящих соседей и не дают миру заснуть
          .setAngularDamping(0.5)
      );
      world.createCollider(
        R.ColliderDesc.cuboid(half, half, half)
          .setDensity(density)
          .setFriction(friction)
          .setRestitution(0.05),
        rb
      );
      return rb;
    },

    // кусок произвольного размера (балки/плиты/столбы замков и дженги, v2.3.0):
    // полуоси вместо одного half; кубики — частный случай hx=hy=hz=0.5
    addBoxSized(x, y, z, hx, hy, hz, density, friction = 0.55) {
      const rb = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setLinearDamping(0.01)
          .setAngularDamping(0.5)
      );
      world.createCollider(
        R.ColliderDesc.cuboid(hx, hy, hz)
          .setDensity(density)
          .setFriction(friction)
          .setRestitution(0.05),
        rb
      );
      return rb;
    },

    // треугольная призма (клин/крыша, v2.5.0): вершины — прямоугольное основание
    // (±hx, −hy, ±hz) и ребро ((±hx, +hy, 0)); rotY вращает вокруг вертикали
    addWedge(x, y, z, hx, hy, hz, density, friction = 0.55, rotY = 0) {
      const desc = R.RigidBodyDesc.dynamic()
        .setTranslation(x, y, z)
        .setLinearDamping(0.01)
        .setAngularDamping(0.5);
      if (rotY) desc.setRotation({ x: 0, y: Math.sin(rotY / 2), z: 0, w: Math.cos(rotY / 2) });
      const rb = world.createRigidBody(desc);
      const pts = new Float32Array([
        -hx, -hy, -hz, hx, -hy, -hz, hx, -hy, hz, -hx, -hy, hz,
        -hx, hy, 0, hx, hy, 0,
      ]);
      world.createCollider(
        R.ColliderDesc.convexHull(pts)
          .setDensity(density)
          .setFriction(friction)
          .setRestitution(0.05),
        rb
      );
      return rb;
    },

    // бочка с порохом (режим бочек, v2.5.0): цилиндр, живёт только в main.js
    addBarrel(x, y, z) {
      const rb = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setLinearDamping(0.05)
          .setAngularDamping(0.6)
      );
      world.createCollider(
        R.ColliderDesc.cylinder(0.3, 0.45)
          .setDensity(350)
          .setFriction(0.6)
          .setRestitution(0.1),
        rb
      );
      return rb;
    },

    // импульс телу (взрывы бочек); wake=true будит спящие тела
    // Живо ли тело: у освобождённого wasm-обёрткой __wbg_ptr === 0. Касание
    // такого тела (sleep/wake/velocity/impulse) — паника Rapier. Все ручки тел
    // в sim/main обязаны проходить через гарды здесь (страховка к проверкам
    // broken в вызывающих; v2.5.1: паника на iPhone при хрупких разрушениях).
    _alive(h) { return !!h && h.__wbg_ptr !== 0; },
    applyImpulse(h, ix, iy, iz) { if (this._alive(h)) h.applyImpulse({ x: ix, y: iy, z: iz }, true); },
    bodyMass(h) { return this._alive(h) ? h.mass() : 1; },

    addSphere(x, y, z, r, mass) {
      const rb = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setLinearDamping(0.02)
          .setAngularDamping(0.6) // иначе ядро катится бесконечно и не засыпает
          .setCcdEnabled(true) // «пайбуллет»: быстрое тяжёлое ядро не туннелирует сквозь землю/блоки
      );
      const volume = (4 / 3) * Math.PI * r * r * r;
      world.createCollider(
        R.ColliderDesc.ball(r)
          .setDensity(mass / volume)
          .setFriction(0.35)
          .setRestitution(0.05),
        rb
      );
      return rb;
    },

    launch(h, vx, vy, vz) {
      if (!world) return;
      h.setLinvel({ x: vx, y: vy, z: vz }, true);
    },

    remove(h) { if (world && this._alive(h)) world.removeRigidBody(h); },

    // мгновенный перенос тела без смены скорости: страховка main.js от ядра,
    // вжатого падающими блоками под плиту земли (см. syncCores)
    teleport(h, x, y, z) { if (world && this._alive(h)) h.setTranslation({ x, y, z }, true); },

    step(dt, fixed, maxSub) {
      if (!world) return 0;
      // аккумулятор с фиксированным шагом; возвращает число выполненных подшагов —
      // по нему считается СИМУЛЯЦИОННОЕ время (calm-сон не должен зависеть от FPS)
      api._acc = (api._acc || 0) + dt;
      let n = 0;
      while (api._acc >= fixed && n < maxSub) {
        world.timestep = fixed;
        world.step();
        api._acc -= fixed;
        n++;
      }
      if (n === maxSub && api._acc > fixed) api._acc = 0; // не копим бесконечно
      return n;
    },

    // один шаг ровно 1/60 без аккумулятора: темп и бюджет кадров ведёт TowerSim (sim.js)
    stepOnce() { api.stepDt(1 / 60); },

    // шаг с заданным dt: микрошаги быстрого полёта ядра (150 м/с = 2.5 м за 1/60 —
    // без дробления глубина проникновения выбрасывает блоки, см. TowerSim.stepOnce)
    stepDt(dt) {
      if (!world) return;
      world.timestep = dt;
      world.step();
    },

    isSleeping(h) { return !this._alive(h) || h.isSleeping(); },

    getVel(h) { return h.linvel(); },

    // скорости в переиспользуемый объект out — без аллокаций в горячем цикле сна
    getVelInto(h, out) { return this._alive(h) ? h.linvel(out) : out; },
    getAngVelInto(h, out) { return this._alive(h) ? h.angvel(out) : out; },

    sleepBody(h) { if (this._alive(h)) h.sleep(); },

    wakeBody(h) { if (this._alive(h)) h.wakeUp(); },

    // обход ТОЛЬКО активных (не спящих) тел: O(движущиеся), а не O(все)
    // cb(handle, p, q, body) — p/q ОДНИ объекты на весь обход: читать значения
    // сразу внутри cb (в копии — Float32Array вызывающего), на потом не сохранять
    forActive(cb) {
      world.forEachActiveRigidBody((b) => cb(b.handle, b.translation(_TP), b.rotation(_TQ), b));
    },

    copyTransform(h) {
      const p = h.translation();
      const q = h.rotation();
      OUT.p.x = p.x; OUT.p.y = p.y; OUT.p.z = p.z;
      OUT.q.x = q.x; OUT.q.y = q.y; OUT.q.z = q.z; OUT.q.w = q.w;
      return OUT;
    },

    destroyWorld() {
      if (world) { world.free(); world = null; }
    },
  };

  return api;
}
