/**
 * Unity Rigidbody semantics on top of a Rapier body, for line by line ports of Unity scripts.
 *
 * - AddForce / AddForceAtPosition / AddRelativeForce (ForceMode.Force) and the torque
 *   variants accumulate during the step, as PhysX does, so every query in a FixedUpdate sees
 *   the velocity from the start of the step.
 * - ForceMode.Acceleration and VelocityChange torques change the angular velocity directly,
 *   ignoring inertia, exactly as PhysX does.
 * - `drag` and `angularDrag` use Unity's `v *= 1 - drag * dt` after forces (Rapier's damping
 *   formula differs, so Rapier damping stays 0). `maxAngularVelocity` is honoured, 0 included.
 * - Forces are handed to Rapier as forces, never as pre-step impulses: Rapier substeps its
 *   solver, and an impulse against gravity leaves a measurable drift (0.07 m/s for an impulse
 *   that exactly cancels gravity on a 30 kg body).
 *
 * Frames: our right handed frame with -Z forward. Use `unityLocal` and `unityLocalTorque` to
 * port Unity local vectors. A cross product computed natively in our frame is already the
 * mirrored Unity cross product, so world space torques from cross products need no conversion.
 */
import * as THREE from 'three/webgpu'
import type { RAPIER } from '../core/physics'

const tmpV = new THREE.Vector3()
const tmpQ = new THREE.Quaternion()
const tmpE = new THREE.Euler()
export const DEG = 180 / Math.PI

/** Mathf.Lerp: t clamped to 0..1. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.min(1, Math.max(0, t))
}

const wrapDeg = (r: number) => ((r * DEG) % 360 + 360) % 360

/**
 * Unity `transform.eulerAngles` (degrees, each in 0..360) from our rotation. Mirroring Z turns
 * our quaternion (x, y, z, w) into Unity's (-x, -y, z, w); Unity composes Y then X then Z,
 * which is three.js order 'YXZ' on the same quaternion algebra.
 */
export function unityEulerAngles(q: THREE.Quaternion, out = new THREE.Vector3()): THREE.Vector3 {
  tmpQ.set(-q.x, -q.y, q.z, q.w)
  tmpE.setFromQuaternion(tmpQ, 'YXZ')
  return out.set(wrapDeg(tmpE.x), wrapDeg(tmpE.y), wrapDeg(tmpE.z))
}

/** Unity's `eulerAngles.n > 180 ? n - 360 : n`. */
export function signedAngle(deg: number): number {
  return deg > 180 ? deg - 360 : deg
}

export class UnityBody {
  drag: number
  angularDrag: number
  maxAngularVelocity = 7
  /** Current rotation, position, world centre of mass, and velocities refreshed by `begin`. */
  readonly q = new THREE.Quaternion()
  readonly qInv = new THREE.Quaternion()
  /** Cached orthonormal rotation columns (local X, Y, Z in world) refreshed by `begin`. */
  r00 = 1; r10 = 0; r20 = 0
  r01 = 0; r11 = 1; r21 = 0
  r02 = 0; r12 = 0; r22 = 1
  readonly pos = new THREE.Vector3()
  readonly com = new THREE.Vector3()
  readonly linvel = new THREE.Vector3()
  readonly angvel = new THREE.Vector3()
  private comF32X = 0
  private comF32Y = 0
  private comF32Z = 0
  private lvF32X = 0
  private lvF32Y = 0
  private lvF32Z = 0
  private avF32X = 0
  private avF32Y = 0
  private avF32Z = 0
  private cachedMass = 0

  private readonly accF = new THREE.Vector3()
  private readonly accT = new THREE.Vector3()
  private readonly accDV = new THREE.Vector3()
  private readonly accDW = new THREE.Vector3()
  private readonly flushAv = { x: 0, y: 0, z: 0 }
  private readonly flushLv = { x: 0, y: 0, z: 0 }
  private readonly flushF = { x: 0, y: 0, z: 0 }
  private readonly flushT = { x: 0, y: 0, z: 0 }

  constructor(readonly body: RAPIER.RigidBody, readonly world: RAPIER.World, drag: number, angularDrag: number) {
    this.drag = drag
    this.angularDrag = angularDrag
  }

  get mass(): number {
    return this.cachedMass
  }

  /** Call at the start of FixedUpdate. Optionally accepts pre-read velocities and pose to skip duplicate WASM reads. */
  begin(
    knownLv?: { x: number; y: number; z: number },
    knownAv?: { x: number; y: number; z: number },
    knownPos?: { x: number; y: number; z: number },
    knownRot?: { x: number; y: number; z: number; w: number },
  ): void {
    const b = this.body
    const r = knownRot ?? b.rotation()
    const t = knownPos ?? b.translation()
    const c = b.worldCom()
    const lv = knownLv ?? b.linvel()
    const av = knownAv ?? b.angvel()
    const f = Math.fround
    this.q.set(r.x, r.y, r.z, r.w)
    this.qInv.set(-r.x, -r.y, -r.z, r.w)
    const x2 = r.x + r.x, y2 = r.y + r.y, z2 = r.z + r.z
    const xx = r.x * x2, xy = r.x * y2, xz = r.x * z2
    const yy = r.y * y2, yz = r.y * z2, zz = r.z * z2
    const wx = r.w * x2, wy = r.w * y2, wz = r.w * z2
    this.r00 = 1 - (yy + zz); this.r10 = xy + wz; this.r20 = xz - wy
    this.r01 = xy - wz; this.r11 = 1 - (xx + zz); this.r21 = yz + wx
    this.r02 = xz + wy; this.r12 = yz - wx; this.r22 = 1 - (xx + yy)
    this.pos.set(t.x, t.y, t.z)
    this.com.set(c.x, c.y, c.z)
    this.comF32X = f(c.x); this.comF32Y = f(c.y); this.comF32Z = f(c.z)
    this.linvel.set(lv.x, lv.y, lv.z)
    this.lvF32X = f(lv.x); this.lvF32Y = f(lv.y); this.lvF32Z = f(lv.z)
    this.angvel.set(av.x, av.y, av.z)
    this.avF32X = f(av.x); this.avF32Y = f(av.y); this.avF32Z = f(av.z)
    if (this.cachedMass <= 0) this.cachedMass = b.mass()
  }

  /** Refresh cached world centre of mass after mass properties change mid-step. */
  syncCom(): void {
    const c = this.body.worldCom()
    const f = Math.fround
    this.com.set(c.x, c.y, c.z)
    this.comF32X = f(c.x); this.comF32Y = f(c.y); this.comF32Z = f(c.z)
    this.cachedMass = this.body.mass()
  }

  /** World velocity of a point fixed on the body, computed in f32 to match Rapier without WASM FFI. */
  velocityAtPoint(p: { x: number; y: number; z: number }, out: THREE.Vector3): THREE.Vector3 {
    const f = Math.fround
    const rx = f(f(p.x) - this.comF32X)
    const ry = f(f(p.y) - this.comF32Y)
    const rz = f(f(p.z) - this.comF32Z)
    const wx = this.avF32X, wy = this.avF32Y, wz = this.avF32Z
    return out.set(
      f(this.lvF32X + f(f(wy * rz) - f(wz * ry))),
      f(this.lvF32Y + f(f(wz * rx) - f(wx * rz))),
      f(this.lvF32Z + f(f(wx * ry) - f(wy * rx))),
    )
  }

  get velocity(): THREE.Vector3 {
    return this.linvel.clone()
  }

  /** Copy current world linear velocity into `out` without allocating or crossing WASM FFI. */
  getVelocity(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.linvel)
  }

  /** Rigidbody.velocity = v (world). */
  setVelocity(v: THREE.Vector3): void {
    const f = Math.fround
    this.body.setLinvel(v, true)
    this.linvel.copy(v)
    this.lvF32X = f(v.x); this.lvF32Y = f(v.y); this.lvF32Z = f(v.z)
  }

  /** transform.InverseTransformDirection, returned in Unity components (z forward). */
  inverseTransformDirectionUnity(world: { x: number; y: number; z: number }, out = new THREE.Vector3()): THREE.Vector3 {
    const wx = world.x, wy = world.y, wz = world.z
    return out.set(
      this.r00 * wx + this.r10 * wy + this.r20 * wz,
      this.r01 * wx + this.r11 * wy + this.r21 * wz,
      -(this.r02 * wx + this.r12 * wy + this.r22 * wz),
    )
  }

  /** transform.TransformDirection of a Unity local vector, to our world. */
  transformDirectionUnity(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(
      this.r00 * x + this.r01 * y - this.r02 * z,
      this.r10 * x + this.r11 * y - this.r12 * z,
      this.r20 * x + this.r21 * y - this.r22 * z,
    )
  }

  /** Transform a local-space point (in our frame) into world space using the cached body basis. */
  transformPointLocal(local: { x: number; y: number; z: number }, out = new THREE.Vector3()): THREE.Vector3 {
    const lx = local.x, ly = local.y, lz = local.z
    return out.set(
      this.pos.x + this.r00 * lx + this.r01 * ly + this.r02 * lz,
      this.pos.y + this.r10 * lx + this.r11 * ly + this.r12 * lz,
      this.pos.z + this.r20 * lx + this.r21 * ly + this.r22 * lz,
    )
  }

  addForce(f: THREE.Vector3): void {
    this.accF.x += f.x; this.accF.y += f.y; this.accF.z += f.z
  }

  addForceAtPosition(f: THREE.Vector3, p: THREE.Vector3): void {
    this.accF.x += f.x; this.accF.y += f.y; this.accF.z += f.z
    const rx = p.x - this.com.x, ry = p.y - this.com.y, rz = p.z - this.com.z
    this.accT.x += ry * f.z - rz * f.y
    this.accT.y += rz * f.x - rx * f.z
    this.accT.z += rx * f.y - ry * f.x
  }

  /** ForceMode.VelocityChange at a point: dv as is, r x dv straight onto the angular velocity. */
  addVelocityChangeAtPosition(dv: THREE.Vector3, p: THREE.Vector3): void {
    this.accDV.x += dv.x; this.accDV.y += dv.y; this.accDV.z += dv.z
    const rx = p.x - this.com.x, ry = p.y - this.com.y, rz = p.z - this.com.z
    this.accDW.x += ry * dv.z - rz * dv.y
    this.accDW.y += rz * dv.x - rx * dv.z
    this.accDW.z += rx * dv.y - ry * dv.x
  }

  /** AddRelativeForce with Unity local components. */
  addRelativeForce(x: number, y: number, z: number): void {
    this.accF.x += this.r00 * x + this.r01 * y - this.r02 * z
    this.accF.y += this.r10 * x + this.r11 * y - this.r12 * z
    this.accF.z += this.r20 * x + this.r21 * y - this.r22 * z
  }

  /** AddTorque, world frame, ForceMode.Force. */
  addTorque(t: THREE.Vector3): void {
    this.accT.x += t.x; this.accT.y += t.y; this.accT.z += t.z
  }

  /** AddTorque, world frame, ForceMode.Acceleration: angular acceleration, inertia ignored. */
  addTorqueAcceleration(alpha: THREE.Vector3, dt: number): void {
    this.accDW.addScaledVector(alpha, dt)
  }

  /** AddRelativeTorque with Unity local components (mirrored: (-x, -y, z) in our local). */
  addRelativeTorque(x: number, y: number, z: number): void {
    this.accT.x += -this.r00 * x - this.r01 * y + this.r02 * z
    this.accT.y += -this.r10 * x - this.r11 * y + this.r12 * z
    this.accT.z += -this.r20 * x - this.r21 * y + this.r22 * z
  }

  /** AddRelativeTorque(..., ForceMode.Acceleration). */
  addRelativeTorqueAcceleration(x: number, y: number, z: number, dt: number): void {
    this.accDW.x += (-this.r00 * x - this.r01 * y + this.r02 * z) * dt
    this.accDW.y += (-this.r10 * x - this.r11 * y + this.r12 * z) * dt
    this.accDW.z += (-this.r20 * x - this.r21 * y + this.r22 * z) * dt
  }

  /**
   * Hand the step to Rapier: `v' = (v + a dt)(1 - drag dt)` with gravity included, by scaling
   * the velocity now and every force (plus a gravity correction) by the same factor.
   */
  flush(dt: number): void {
    const b = this.body
    const kv = Math.max(0, 1 - this.drag * dt)
    const kw = Math.max(0, 1 - this.angularDrag * dt)
    const v = this.linvel
    const w = this.angvel
    const av = this.flushAv
    av.x = (w.x + this.accDW.x) * kw
    av.y = (w.y + this.accDW.y) * kw
    av.z = (w.z + this.accDW.z) * kw
    const cap = this.maxAngularVelocity
    const wlSq = av.x * av.x + av.y * av.y + av.z * av.z
    if (wlSq > cap * cap) {
      const wl = Math.sqrt(wlSq)
      const s = wl > 0 ? cap / wl : 0
      av.x *= s; av.y *= s; av.z *= s
    }
    const lv = this.flushLv
    lv.x = (v.x + this.accDV.x) * kv
    lv.y = (v.y + this.accDV.y) * kv
    lv.z = (v.z + this.accDV.z) * kv
    b.setLinvel(lv, true)
    b.setAngvel(av, true)
    this.linvel.set(lv.x, lv.y, lv.z)
    this.angvel.set(av.x, av.y, av.z)
    const fr = Math.fround
    this.lvF32X = fr(lv.x); this.lvF32Y = fr(lv.y); this.lvF32Z = fr(lv.z)
    this.avF32X = fr(av.x); this.avF32Y = fr(av.y); this.avF32Z = fr(av.z)
    const g = this.world.gravity
    const m = this.cachedMass > 0 ? this.cachedMass : b.mass()
    const f = this.flushF
    f.x = this.accF.x * kv + m * g.x * (kv - 1)
    f.y = this.accF.y * kv + m * g.y * (kv - 1)
    f.z = this.accF.z * kv + m * g.z * (kv - 1)
    if (f.x !== 0 || f.y !== 0 || f.z !== 0) b.addForce(f, true)
    // A zero cap means no rotation at all this step (Mira parks with maxAngularVelocity 0).
    const tk = cap === 0 ? 0 : kw
    if (tk !== 0 && (this.accT.x !== 0 || this.accT.y !== 0 || this.accT.z !== 0)) {
      const t = this.flushT
      t.x = this.accT.x * tk
      t.y = this.accT.y * tk
      t.z = this.accT.z * tk
      b.addTorque(t, true)
    }
    this.accF.set(0, 0, 0)
    this.accT.set(0, 0, 0)
    this.accDV.set(0, 0, 0)
    this.accDW.set(0, 0, 0)
  }
}
