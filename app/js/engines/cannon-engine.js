// Cannon.js engine adapter — pure JavaScript physics
// https://github.com/pmndrs/cannon-es
export default async function createCannonEngine() {
  const C = await import('../../lib/cannon-es.js');
  let world = null;

  const api = {
    id: 'cannon',
    label: 'Cannon.js',
    sub: 'JavaScript',

    async init() { /* библиотека уже загружена при импорте модуля */ },

    createWorld() {
      world = new C.World({ gravity: new C.Vec3(0, -9.81, 0) });
      world.broadphase = new C.SAPBroadphase(world);
      world.allowSleep = true;
      world.solver.iterations = 14;
      world.solver.tolerance = 0.001;
      const dcm = world.defaultContactMaterial;
      dcm.friction = 0.45;
      dcm.restitution = 0.05;
      dcm.contactEquationStiffness = 1e8;
      dcm.contactEquationRelaxation = 3;
    },

    addGround(x, y, z, hx, hy, hz) {
      const body = new C.Body({
        mass: 0,
        shape: new C.Box(new C.Vec3(hx, hy, hz)),
        position: new C.Vec3(x, y, z),
      });
      world.addBody(body);
      return body;
    },

    addBox(x, y, z, half, density) {
      const body = new C.Body({
        mass: density * Math.pow(half * 2, 3),
        shape: new C.Box(new C.Vec3(half, half, half)),
        position: new C.Vec3(x, y, z),
        linearDamping: 0.01,
        angularDamping: 0.08,
        sleepSpeedLimit: 0.3,
        sleepTimeLimit: 0.7,
      });
      world.addBody(body);
      return body;
    },

    addSphere(x, y, z, r, mass) {
      const body = new C.Body({
        mass,
        shape: new C.Sphere(r),
        position: new C.Vec3(x, y, z),
        linearDamping: 0.01,
        angularDamping: 0.08,
      });
      world.addBody(body);
      return body;
    },

    launch(h, vx, vy, vz) {
      if (!world) return;
      h.wakeUp();
      h.velocity.set(vx, vy, vz);
      h.angularVelocity.set(0, 0, 0);
    },

    remove(h) { if (world) world.removeBody(h); },

    step(dt, fixed, maxSub) {
      if (!world) return;
      world.step(fixed, dt, maxSub);
    },

    isSleeping(h) { return h.sleepState === C.Body.SLEEPING; },

    // возвращает живые ссылки cannon — main.js копирует значения сразу
    copyTransform(h) {
      return { p: h.position, q: h.quaternion };
    },

    destroyWorld() { world = null; },
  };

  return api;
}
