// Jolt Physics engine adapter — C++ compiled to WebAssembly (wasm inlined)
// https://github.com/jrouwe/JoltPhysics.js
let Jolt = null;

export default async function createJoltEngine() {
  if (!Jolt) {
    const mod = await import('../../lib/jolt.js');
    Jolt = await mod.default();
  }

  let jolt = null;   // JoltInterface
  let bi = null;     // BodyInterface

  const LAYER_NON_MOVING = 0;
  const LAYER_MOVING = 1;
  const OUT = { p: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } };
  let sharedBoxShape = null;

  const api = {
    id: 'jolt',
    label: 'Jolt',
    sub: 'C++ · WebAssembly',

    async init() {},

    createWorld() {
      const settings = new Jolt.JoltSettings();
      settings.mMaxWorkerThreads = 3;

      // фильтр слоёв объектов
      const objectFilter = new Jolt.ObjectLayerPairFilterTable(2);
      objectFilter.EnableCollision(LAYER_NON_MOVING, LAYER_MOVING);
      objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);

      // broad-phase слои
      const bpNonMoving = new Jolt.BroadPhaseLayer(0);
      const bpMoving = new Jolt.BroadPhaseLayer(1);
      const bpInterface = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
      bpInterface.MapObjectToBroadPhaseLayer(LAYER_NON_MOVING, bpNonMoving);
      bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, bpMoving);

      settings.mObjectLayerPairFilter = objectFilter;
      settings.mBroadPhaseLayerInterface = bpInterface;
      settings.mObjectVsBroadPhaseLayerFilter =
        new Jolt.ObjectVsBroadPhaseLayerFilterTable(
          settings.mBroadPhaseLayerInterface, 2,
          settings.mObjectLayerPairFilter, 2
        );

      jolt = new Jolt.JoltInterface(settings);
      Jolt.destroy(settings);
      bi = jolt.GetPhysicsSystem().GetBodyInterface();

      // один шейп на все 1000 блоков
      sharedBoxShape = new Jolt.BoxShape(new Jolt.Vec3(0.5, 0.5, 0.5), 0.05);
    },

    addGround(x, y, z, hx, hy, hz) {
      const shape = new Jolt.BoxShape(new Jolt.Vec3(hx, hy, hz), 0.05);
      const cs = new Jolt.BodyCreationSettings(
        shape,
        new Jolt.RVec3(x, y, z),
        Jolt.Quat.prototype.sIdentity(),
        Jolt.EMotionType_Static,
        LAYER_NON_MOVING
      );
      const body = bi.CreateBody(cs);
      bi.AddBody(body.GetID(), Jolt.EActivation_DontActivate);
      body.SetFriction(0.7);
      return body;
    },

    addBox(x, y, z, half, density) {
      const cs = new Jolt.BodyCreationSettings(
        sharedBoxShape,
        new Jolt.RVec3(x, y, z),
        Jolt.Quat.prototype.sIdentity(),
        Jolt.EMotionType_Dynamic,
        LAYER_MOVING
      );
      const body = bi.CreateBody(cs);
      bi.AddBody(body.GetID(), Jolt.EActivation_Activate);
      body.SetFriction(0.55);
      return body;
    },

    addSphere(x, y, z, r, mass) {
      const shape = new Jolt.SphereShape(r);
      const volume = (4 / 3) * Math.PI * r * r * r;
      shape.SetDensity(mass / volume);
      const cs = new Jolt.BodyCreationSettings(
        shape,
        new Jolt.RVec3(x, y, z),
        Jolt.Quat.prototype.sIdentity(),
        Jolt.EMotionType_Dynamic,
        LAYER_MOVING
      );
      const body = bi.CreateBody(cs);
      bi.AddBody(body.GetID(), Jolt.EActivation_Activate);
      body.SetFriction(0.35);
      return body;
    },

    launch(h, vx, vy, vz) {
      if (!bi) return;
      bi.ActivateBody(h.GetID());
      bi.SetLinearVelocity(h.GetID(), new Jolt.Vec3(vx, vy, vz));
    },

    remove(h) { if (bi) bi.RemoveBody(h.GetID()); },

    step(dt, fixed, maxSub) {
      if (!jolt) return;
      const steps = Math.max(1, Math.min(maxSub, Math.round(dt / fixed)));
      jolt.Step(Math.min(dt, 0.05), steps);
    },

    isSleeping(h) { return !bi.IsActive(h.GetID()); },

    copyTransform(h) {
      const p = h.GetPosition();
      const q = h.GetRotation();
      OUT.p.x = p.GetX(); OUT.p.y = p.GetY(); OUT.p.z = p.GetZ();
      OUT.q.x = q.GetX(); OUT.q.y = q.GetY(); OUT.q.z = q.GetZ(); OUT.q.w = q.GetW();
      return OUT;
    },

    destroyWorld() {
      if (jolt) { Jolt.destroy(jolt); jolt = null; bi = null; sharedBoxShape = null; }
    },
  };

  return api;
}
