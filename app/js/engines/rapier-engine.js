// Rapier3D engine adapter — Rust compiled to WebAssembly (wasm inlined as base64)
// https://rapier.rs
export default async function createRapierEngine() {
  const R = await import('../../lib/rapier.mjs');
  await R.init(); // распаковка встроенного wasm

  let world = null;
  const rbMap = new Map(); // handle -> rigidbody (для explode)
  const OUT = { p: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } };

  const api = {
    id: 'rapier',
    label: 'Rapier',
    sub: 'Rust · WebAssembly',

    async init() {},

    createWorld() {
      world = new R.World({ x: 0, y: -9.81, z: 0 });
      world.timestep = 1 / 60;
    },

    addGround(x, y, z, hx, hy, hz) {
      const rb = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(x, y, z));
      world.createCollider(
        R.ColliderDesc.cuboid(hx, hy, hz).setFriction(0.7).setRestitution(0.05),
        rb
      );
      return rb;
    },

    // 💥 радиальный импульс всем динамическим телам в радиусе (для взрывного снаряда)
    explode(x, y, z, radius, power) {
      if (!world) return;
      const r2 = radius * radius;
      rbMap.forEach((rb) => {
        const p = rb.translation();
        const dx = p.x - x, dy = p.y - y, dz = p.z - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2) return;
        const d = Math.sqrt(d2) || 1e-6;
        const imp = power * (1 - d / radius);
        rb.applyImpulse(
          { x: (dx / d) * imp, y: (dy / d) * imp + imp * 0.35, z: (dz / d) * imp },
          true
        );
      });
    },

    addBox(x, y, z, half, density, friction = 0.55) {
      const rb = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setLinearDamping(0.01)
          .setAngularDamping(0.05)
      );
      world.createCollider(
        R.ColliderDesc.cuboid(half, half, half)
          .setDensity(density)
          .setFriction(friction)
          .setRestitution(0.05),
        rb
      );
      rbMap.set(rb.handle, rb);
      return rb;
    },

    addSphere(x, y, z, r, mass) {
      const rb = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setLinearDamping(0.02)
          .setAngularDamping(0.6) // иначе ядро катится бесконечно и не засыпает
      );
      const volume = (4 / 3) * Math.PI * r * r * r;
      world.createCollider(
        R.ColliderDesc.ball(r)
          .setDensity(mass / volume)
          .setFriction(0.35)
          .setRestitution(0.05),
        rb
      );
      rbMap.set(rb.handle, rb);
      return rb;
    },

    launch(h, vx, vy, vz) {
      if (!world) return;
      h.setLinvel({ x: vx, y: vy, z: vz }, true);
    },

    remove(h) {
      if (world) world.removeRigidBody(h);
      rbMap.delete(h.handle);
    },

    step(dt, fixed, maxSub) {
      if (!world) return;
      // аккумулятор с фиксированным шагом
      api._acc = (api._acc || 0) + dt;
      let n = 0;
      while (api._acc >= fixed && n < maxSub) {
        world.timestep = fixed;
        world.step();
        api._acc -= fixed;
        n++;
      }
      if (n === maxSub && api._acc > fixed) api._acc = 0; // не копим бесконечно
    },

    isSleeping(h) { return h.isSleeping(); },

    getVel(h) { return h.linvel(); },

    sleepBody(h) { h.sleep(); },

    // обход ТОЛЬКО активных (не спящих) тел: O(активные), а не O(все)
    // cb(handle, p, q) — поля p/q читаются сразу внутри cb (объекты переиспользуются rapier)
    forActive(cb) {
      world.forEachActiveRigidBody((b) => cb(b.handle, b.translation(), b.rotation()));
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
      rbMap.clear();
    },
  };

  return api;
}
