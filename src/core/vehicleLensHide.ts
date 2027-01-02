/**
 * Hide other vehicles while the camera or its near plane overlaps their box (#2140).
 *
 * #1402 keeps the chase camera clear of the player's own vehicle, and WORLD_CLIP_GROUPS keeps
 * it clear of terrain and rock. Another player's vehicle or a following bot (whose first spot
 * at LINE_START = 8 m nearly coincides with the chase camera at 9.25 m) can still drive right
 * through the lens so the near plane slices its hull into floating slivers.
 *
 * Each frame (and again in prepareWorldDraw, once every bot and remote vehicle has its final
 * interpolated draw pose and the viewport aspect is settled), every other active vehicle in the
 * scene is tested against the camera eye and exact near-plane rectangle in the vehicle's own
 * local axes, using VehicleHidden.lens and a hysteresis slack band so vehicles neither flash cut
 * pieces nor flicker at the box edge.
 */
import * as THREE from 'three/webgpu'
import { activeVehicles, VehicleHidden, type Vehicle } from '../vehicles/Vehicle'
import { localBox } from '../world/water/vehicleWaterFx'
import { ROOF_OVER_EYE } from './chaseStand'

/** Slack (m) outside a vehicle's local box at which near-lens hiding engages. */
export const LENS_HIDE_ENTER = 0.2
/** Slack (m) outside a vehicle's local box that a hidden vehicle must clear before showing again. */
export const LENS_HIDE_EXIT = 0.45

const SQRT3 = Math.sqrt(3)
const clamp = THREE.MathUtils.clamp

interface CachedSolidBox {
  count: number
  solids: THREE.Box3
}

/** Exact 10-axis SAT test between an AABB (centred at origin, half-extents ex/ey/ez) and an
 * oriented 2D rectangle centred at (dx, dy, dz) with orthogonal half-axes u, v and unit normal n. */
function rectIntersectsBox(
  dx: number, dy: number, dz: number,
  ex: number, ey: number, ez: number,
  u: THREE.Vector3, v: THREE.Vector3, n: THREE.Vector3,
): boolean {
  // 3 box face normals (X, Y, Z).
  if (Math.abs(dx) > ex + Math.abs(u.x) + Math.abs(v.x)) return false
  if (Math.abs(dy) > ey + Math.abs(u.y) + Math.abs(v.y)) return false
  if (Math.abs(dz) > ez + Math.abs(u.z) + Math.abs(v.z)) return false
  // 1 rectangle face normal (N). Since u . n = v . n = 0, rectangle radius along N is 0.
  if (Math.abs(dx * n.x + dy * n.y + dz * n.z) > ex * Math.abs(n.x) + ey * Math.abs(n.y) + ez * Math.abs(n.z)) return false
  // 6 edge-edge cross products: {X, Y, Z} x {u, v}.
  if (!crossAxesOverlap(dx, dy, dz, ex, ey, ez, u, v)) return false
  if (!crossAxesOverlap(dx, dy, dz, ex, ey, ez, v, u)) return false
  return true
}

function crossAxesOverlap(
  dx: number, dy: number, dz: number,
  ex: number, ey: number, ez: number,
  w: THREE.Vector3, other: THREE.Vector3,
): boolean {
  // X x w = (0, -w.z, w.y)
  {
    const ay = -w.z, az = w.y
    if (Math.abs(dy * ay + dz * az) > ey * Math.abs(ay) + ez * Math.abs(az) + Math.abs(other.y * ay + other.z * az)) return false
  }
  // Y x w = (w.z, 0, -w.x)
  {
    const ax = w.z, az = -w.x
    if (Math.abs(dx * ax + dz * az) > ex * Math.abs(ax) + ez * Math.abs(az) + Math.abs(other.x * ax + other.z * az)) return false
  }
  // Z x w = (-w.y, w.x, 0)
  {
    const ax = -w.y, ay = w.x
    if (Math.abs(dx * ax + dy * ay) > ex * Math.abs(ax) + ey * Math.abs(ay) + Math.abs(other.x * ax + other.y * ay)) return false
  }
  return true
}

/**
 * Tracks vehicles hidden by one camera's near plane (`VehicleHidden.lens`), with zero per-frame
 * heap allocations on the hot path.
 */
export class VehicleLensHide {
  private readonly hidden = new Set<Vehicle>()
  private readonly solidCache = new WeakMap<Vehicle, CachedSolidBox>()

  private readonly part = new THREE.Box3()
  private readonly bounds = new THREE.Box3()
  private readonly transform = new THREE.Matrix4()
  private readonly rotQuat = new THREE.Quaternion()
  private readonly invQuat = new THREE.Quaternion()
  private readonly tmpVec = new THREE.Vector3()

  private readonly camRight = new THREE.Vector3()
  private readonly camUp = new THREE.Vector3()
  private readonly camForward = new THREE.Vector3()
  private readonly nearCenter = new THREE.Vector3()
  private readonly nearU = new THREE.Vector3()
  private readonly nearV = new THREE.Vector3()
  private readonly eyeLocal = new THREE.Vector3()
  private readonly rectCenterLocal = new THREE.Vector3()
  private readonly rectULocal = new THREE.Vector3()
  private readonly rectVLocal = new THREE.Vector3()
  private readonly rectNLocal = new THREE.Vector3()

  /** Compute the vehicle's local-space bounding box into `out`, covering colliders, wheels, anchors, wings, and zorb. */
  localBounds(vehicle: Vehicle, out: THREE.Box3): boolean {
    if (typeof vehicle.standingPlan !== 'function' || typeof vehicle.restHeight !== 'function') return false
    const body = vehicle.body
    const count = typeof body?.numColliders === 'function' && body.isValid?.() !== false ? body.numColliders() : 0
    let entry = this.solidCache.get(vehicle)
    if (!entry || entry.count !== count) {
      const solids = entry?.solids ?? new THREE.Box3()
      solids.makeEmpty()
      for (let i = 0; i < count; i++) {
        const col = body.collider(i)
        if (col.isSensor()) continue
        const box = localBox(col)
        if (!box) continue
        const pos = col.translationWrtParent(), rot = col.rotationWrtParent()
        this.part.min.copy(box.c).sub(box.h)
        this.part.max.copy(box.c).add(box.h)
        this.transform.identity()
        if (rot) this.transform.makeRotationFromQuaternion(this.rotQuat.set(rot.x, rot.y, rot.z, rot.w))
        if (pos) this.transform.setPosition(pos.x, pos.y, pos.z)
        solids.union(this.part.applyMatrix4(this.transform))
      }
      if (!entry) {
        entry = { count, solids }
        this.solidCache.set(vehicle, entry)
      } else {
        entry.count = count
      }
    }

    const p = vehicle.standingPlan()
    const rest = vehicle.restHeight()
    const top = vehicle.ridePosition?.position.y ?? 0
    const tail = typeof vehicle.towHitchLocal === 'function' ? Math.max(p.tail, vehicle.towHitchLocal(this.tmpVec).z) : p.tail
    out.min.set(-p.beam, -rest, -p.nose)
    out.max.set(p.beam, Math.max(p.top, top + ROOF_OVER_EYE), tail)
    if (typeof vehicle.noseLocal === 'function') out.expandByPoint(vehicle.noseLocal(this.tmpVec))
    if (!entry.solids.isEmpty()) out.union(entry.solids)

    if (typeof vehicle.getWaterWheels === 'function') {
      const wheels = vehicle.getWaterWheels()
      for (let i = 0; i < wheels.length; i++) {
        const w = wheels[i]
        if (!(w.radius > 0)) continue
        const hw = (w.width > 0 ? w.width : w.radius) * 0.5
        const end = w.length ? w.length * 0.5 : w.radius
        if (w.x - hw < out.min.x) out.min.x = w.x - hw
        if (w.x + hw > out.max.x) out.max.x = w.x + hw
        if (w.y - w.radius < out.min.y) out.min.y = w.y - w.radius
        if (w.y + w.radius > out.max.y) out.max.y = w.y + w.radius
        if (w.z - end < out.min.z) out.min.z = w.z - end
        if (w.z + end > out.max.z) out.max.z = w.z + end
      }
    }

    if (vehicle.wingsOpen && typeof vehicle.getWingTip === 'function') {
      if (vehicle.getWingTip(-1, this.tmpVec)) out.expandByPoint(this.tmpVec)
      if (vehicle.getWingTip(1, this.tmpVec)) out.expandByPoint(this.tmpVec)
    }

    if (vehicle.zorb?.active && vehicle.zorb.radius > 0) {
      // Allow 10% for Zorb shield hop swell / lock wobble.
      const r = vehicle.zorb.radius * 1.1
      const o = vehicle.zorb.offset
      if (o.x - r < out.min.x) out.min.x = o.x - r
      if (o.x + r > out.max.x) out.max.x = o.x + r
      if (o.y - r < out.min.y) out.min.y = o.y - r
      if (o.y + r > out.max.y) out.max.y = o.y + r
      if (o.z - r < out.min.z) out.min.z = o.z - r
      if (o.z + r > out.max.z) out.max.z = o.z + r
    }

    return Number.isFinite(out.min.x + out.min.y + out.min.z + out.max.x + out.max.y + out.max.z)
  }

  /**
   * Re-evaluate every active vehicle in `scene` (other than `ownVehicle` / `ownTarget`) against
   * `camera`. Idempotent for a fixed camera and vehicle pose: calling in both `update` and
   * `prepareWorldDraw` never double-triggers hysteresis transitions.
   */
  update(
    camera: THREE.PerspectiveCamera | null | undefined,
    scene: THREE.Object3D | null | undefined,
    ownVehicle?: { object?: THREE.Object3D } | null,
    ownTarget?: THREE.Object3D | null,
  ): void {
    if (!camera || !scene) {
      this.clear()
      return
    }
    const cp = camera.position, cq = camera.quaternion
    if (!Number.isFinite(cp.x + cp.y + cp.z + cq.x + cq.y + cq.z + cq.w)) {
      this.clear()
      return
    }
    const near = Math.max(0.01, Number.isFinite(camera.near) ? camera.near : 0.1)
    const tanHalfFov = Math.tan(clamp(Number.isFinite(camera.fov) ? camera.fov : 80, 1, 170) * (Math.PI / 360))
    const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0 ? camera.aspect : 1
    const hh = near * tanHalfFov
    const hw = hh * aspect
    const nearRadius = Math.sqrt(near * near + hw * hw + hh * hh)

    this.camRight.set(1, 0, 0).applyQuaternion(cq)
    this.camUp.set(0, 1, 0).applyQuaternion(cq)
    this.camForward.set(0, 0, -1).applyQuaternion(cq)
    this.nearCenter.copy(cp).addScaledVector(this.camForward, near)
    this.nearU.copy(this.camRight).multiplyScalar(hw)
    this.nearV.copy(this.camUp).multiplyScalar(hh)

    // Release any previously hidden vehicle that is no longer eligible (disposed, parked, or now owned).
    for (const prev of this.hidden) {
      if (
        !activeVehicles.has(prev) ||
        prev.detached ||
        prev === ownVehicle ||
        prev.object === ownTarget ||
        prev.object.parent !== scene
      ) {
        prev.setHidden(VehicleHidden.lens, false)
        this.hidden.delete(prev)
      }
    }

    for (const vehicle of activeVehicles) {
      if (
        vehicle === ownVehicle ||
        vehicle.object === ownTarget ||
        vehicle.detached ||
        vehicle.object?.parent !== scene ||
        typeof vehicle.setHidden !== 'function'
      ) continue

      const vp = vehicle.object.position, vq = vehicle.object.quaternion
      const wasHidden = (vehicle.hiddenBy & VehicleHidden.lens) !== 0
      if (!Number.isFinite(vp.x + vp.y + vp.z + vq.x + vq.y + vq.z + vq.w)) {
        if (wasHidden) {
          vehicle.setHidden(VehicleHidden.lens, false)
          this.hidden.delete(vehicle)
        }
        continue
      }

      const margin = wasHidden ? LENS_HIDE_EXIT : LENS_HIDE_ENTER
      const shouldHide = this.overlaps(vehicle, cp, vp, vq, nearRadius, margin)
      if (shouldHide) {
        if (!wasHidden) vehicle.setHidden(VehicleHidden.lens, true)
        this.hidden.add(vehicle)
      } else if (wasHidden || this.hidden.has(vehicle)) {
        vehicle.setHidden(VehicleHidden.lens, false)
        this.hidden.delete(vehicle)
      }
    }
  }

  private overlaps(
    vehicle: Vehicle,
    camPos: THREE.Vector3,
    vehPos: THREE.Vector3,
    vehQuat: THREE.Quaternion,
    nearRadius: number,
    margin: number,
  ): boolean {
    if (!this.localBounds(vehicle, this.bounds)) return false
    const min = this.bounds.min, max = this.bounds.max
    const maxAbsX = Math.max(Math.abs(min.x), Math.abs(max.x))
    const maxAbsY = Math.max(Math.abs(min.y), Math.abs(max.y))
    const maxAbsZ = Math.max(Math.abs(min.z), Math.abs(max.z))
    const coarseR = Math.hypot(maxAbsX, maxAbsY, maxAbsZ) + nearRadius + margin * SQRT3
    const dwx = camPos.x - vehPos.x, dwy = camPos.y - vehPos.y, dwz = camPos.z - vehPos.z
    if (dwx * dwx + dwy * dwy + dwz * dwz > coarseR * coarseR) return false

    const cx = (min.x + max.x) * 0.5
    const cy = (min.y + max.y) * 0.5
    const cz = (min.z + max.z) * 0.5
    const ex = (max.x - min.x) * 0.5 + margin
    const ey = (max.y - min.y) * 0.5 + margin
    const ez = (max.z - min.z) * 0.5 + margin

    this.invQuat.copy(vehQuat).invert()
    this.eyeLocal.set(dwx, dwy, dwz).applyQuaternion(this.invQuat)
    if (
      Math.abs(this.eyeLocal.x - cx) <= ex &&
      Math.abs(this.eyeLocal.y - cy) <= ey &&
      Math.abs(this.eyeLocal.z - cz) <= ez
    ) return true

    this.rectCenterLocal.subVectors(this.nearCenter, vehPos).applyQuaternion(this.invQuat)
    this.rectULocal.copy(this.nearU).applyQuaternion(this.invQuat)
    this.rectVLocal.copy(this.nearV).applyQuaternion(this.invQuat)
    this.rectNLocal.copy(this.camForward).applyQuaternion(this.invQuat)

    return rectIntersectsBox(
      this.rectCenterLocal.x - cx,
      this.rectCenterLocal.y - cy,
      this.rectCenterLocal.z - cz,
      ex, ey, ez,
      this.rectULocal,
      this.rectVLocal,
      this.rectNLocal,
    )
  }

  /** Clear `VehicleHidden.lens` on every vehicle this tracker hid. */
  clear(): void {
    if (this.hidden.size === 0) return
    for (const vehicle of this.hidden) vehicle.setHidden(VehicleHidden.lens, false)
    this.hidden.clear()
  }
}
