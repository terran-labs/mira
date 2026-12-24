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
import { BodyWriter } from './bodyWrite'

const fround = Math.fround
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

  private accFx = 0; private accFy = 0; private accFz = 0
  private accTx = 0; private accTy = 0; private accTz = 0
  private accDVx = 0; private accDVy = 0; private accDVz = 0
  private accDWx = 0; private accDWy = 0; private accDWz = 0
  private readonly flushAv = { x: 0, y: 0, z: 0 }
  private readonly flushLv = { x: 0, y: 0, z: 0 }
  private readonly flushF = { x: 0, y: 0, z: 0 }
  private readonly flushT = { x: 0, y: 0, z: 0 }

  /** `state` is the vehicle's body snapshot (bodyState.ts): flush's velocity writes mark it stale. */
  constructor(readonly body: RAPIER.RigidBody, readonly world: RAPIER.World, drag: number, angularDrag: number, state?: { invalidate(): void }) {
    this.drag = drag
    this.angularDrag = angularDrag
    this.writer = new BodyWriter(body, world, state)
  }

  /** The velocities, force and torque handed to Rapier each step, without per-call garbage (bodyWrite.ts). */
  private readonly writer: BodyWriter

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
    const f = fround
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
    const f = fround
    this.com.set(c.x, c.y, c.z)
    this.comF32X = f(c.x); this.comF32Y = f(c.y); this.comF32Z = f(c.z)
    this.cachedMass = this.body.mass()
  }

  /** World velocity of a point fixed on the body, computed in f32 to match Rapier without WASM FFI. */
  velocityAtPoint(p: { x: number; y: number; z: number }, out: THREE.Vector3): THREE.Vector3 {
    const f = fround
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
    this.accFx += f.x; this.accFy += f.y; this.accFz += f.z
  }

  addForceAtPosition(f: THREE.Vector3, p: THREE.Vector3): void {
    this.accFx += f.x; this.accFy += f.y; this.accFz += f.z
    const rx = p.x - this.com.x, ry = p.y - this.com.y, rz = p.z - this.com.z
    this.accTx += ry * f.z - rz * f.y
    this.accTy += rz * f.x - rx * f.z
    this.accTz += rx * f.y - ry * f.x
  }

  /** ForceMode.VelocityChange at a point: dv as is, r x dv straight onto the angular velocity. */
  addVelocityChangeAtPosition(dv: THREE.Vector3, p: THREE.Vector3): void {
    this.accDVx += dv.x; this.accDVy += dv.y; this.accDVz += dv.z
    const rx = p.x - this.com.x, ry = p.y - this.com.y, rz = p.z - this.com.z
    this.accDWx += ry * dv.z - rz * dv.y
    this.accDWy += rz * dv.x - rx * dv.z
    this.accDWz += rx * dv.y - ry * dv.x
  }

  /** AddRelativeForce with Unity local components. */
  addRelativeForce(x: number, y: number, z: number): void {
    this.accFx += this.r00 * x + this.r01 * y - this.r02 * z
    this.accFy += this.r10 * x + this.r11 * y - this.r12 * z
    this.accFz += this.r20 * x + this.r21 * y - this.r22 * z
  }

  /** AddTorque, world frame, ForceMode.Force. */
  addTorque(t: THREE.Vector3): void {
    this.accTx += t.x; this.accTy += t.y; this.accTz += t.z
  }

  /** AddTorque, world frame, ForceMode.Acceleration: angular acceleration, inertia ignored. */
  addTorqueAcceleration(alpha: THREE.Vector3, dt: number): void {
    this.accDWx += alpha.x * dt; this.accDWy += alpha.y * dt; this.accDWz += alpha.z * dt
  }

  /** AddRelativeTorque with Unity local components (mirrored: (-x, -y, z) in our local). */
  addRelativeTorque(x: number, y: number, z: number): void {
    this.accTx += -this.r00 * x - this.r01 * y + this.r02 * z
    this.accTy += -this.r10 * x - this.r11 * y + this.r12 * z
    this.accTz += -this.r20 * x - this.r21 * y + this.r22 * z
  }

  /** AddRelativeTorque(..., ForceMode.Acceleration). */
  addRelativeTorqueAcceleration(x: number, y: number, z: number, dt: number): void {
    const xd = -x * dt, yd = -y * dt, zd = z * dt
    this.accDWx += this.r00 * xd + this.r01 * yd + this.r02 * zd
    this.accDWy += this.r10 * xd + this.r11 * yd + this.r12 * zd
    this.accDWz += this.r20 * xd + this.r21 * yd + this.r22 * zd
  }

  /**
   * Hand the step to Rapier: `v' = (v + a dt)(1 - drag dt)` with gravity included, by scaling
   * the velocity now and every force (plus a gravity correction) by the same factor.
   */
  flush(dt: number): void {
    const b = this.body
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const kv = Math.max(0, 1 - this.drag * safeDt)
    const kw = Math.max(0, 1 - this.angularDrag * safeDt)
    const v = this.linvel
    const w = this.angvel
    const av = this.flushAv
    const cap = this.maxAngularVelocity
    if (cap <= 0 || !Number.isFinite(cap)) {
      av.x = 0; av.y = 0; av.z = 0
    } else {
      av.x = (w.x + this.accDWx) * kw
      av.y = (w.y + this.accDWy) * kw
      av.z = (w.z + this.accDWz) * kw
      if (!Number.isFinite(av.x + av.y + av.z)) {
        av.x = Number.isFinite(w.x) ? w.x : 0
        av.y = Number.isFinite(w.y) ? w.y : 0
        av.z = Number.isFinite(w.z) ? w.z : 0
      }
      const wlSq = av.x * av.x + av.y * av.y + av.z * av.z
      if (wlSq > cap * cap) {
        const s = cap / Math.sqrt(wlSq)
        av.x *= s; av.y *= s; av.z *= s
      }
    }
    const lv = this.flushLv
    lv.x = (v.x + this.accDVx) * kv
    lv.y = (v.y + this.accDVy) * kv
    lv.z = (v.z + this.accDVz) * kv
    if (!Number.isFinite(lv.x + lv.y + lv.z)) {
      lv.x = Number.isFinite(v.x) ? v.x : 0
      lv.y = Number.isFinite(v.y) ? v.y : 0
      lv.z = Number.isFinite(v.z) ? v.z : 0
    }
    this.writer.setLinvel(lv)
    this.writer.setAngvel(av)
    v.x = lv.x; v.y = lv.y; v.z = lv.z
    w.x = av.x; w.y = av.y; w.z = av.z
    const fr = fround
    this.lvF32X = fr(lv.x); this.lvF32Y = fr(lv.y); this.lvF32Z = fr(lv.z)
    this.avF32X = fr(av.x); this.avF32Y = fr(av.y); this.avF32Z = fr(av.z)
    const f = this.flushF
    if (kv !== 1) {
      const g = this.world.gravity
      const mKv = (this.cachedMass > 0 ? this.cachedMass : b.mass()) * (kv - 1)
      f.x = this.accFx * kv + mKv * g.x
      f.y = this.accFy * kv + mKv * g.y
      f.z = this.accFz * kv + mKv * g.z
    } else {
      f.x = this.accFx; f.y = this.accFy; f.z = this.accFz
    }
    if ((f.x !== 0 || f.y !== 0 || f.z !== 0) && Number.isFinite(f.x + f.y + f.z)) this.writer.addForce(f)
    // A zero cap means no rotation at all this step (Mira parks with maxAngularVelocity 0).
    const tk = cap === 0 ? 0 : kw
    if (tk !== 0 && (this.accTx !== 0 || this.accTy !== 0 || this.accTz !== 0)) {
      const t = this.flushT
      t.x = this.accTx * tk
      t.y = this.accTy * tk
      t.z = this.accTz * tk
      if (Number.isFinite(t.x + t.y + t.z)) this.writer.addTorque(t)
    }
    this.accFx = 0; this.accFy = 0; this.accFz = 0
    this.accTx = 0; this.accTy = 0; this.accTz = 0
    this.accDVx = 0; this.accDVy = 0; this.accDVz = 0
    this.accDWx = 0; this.accDWy = 0; this.accDWz = 0
  }
}
