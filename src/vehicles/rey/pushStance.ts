import { MathUtils, Matrix4, Mesh, Quaternion, Raycaster, Vector3, type Intersection, type Object3D } from 'three/webgpu'
import { GROUP_TERRAIN, GROUP_VEHICLE, GROUP_WALKER, groups, RAPIER } from '../../core/physics'
import { activeVehicles } from '../Vehicle'
import type { RayCaster } from '../rayCast'
import type { Rey } from './Rey'
import type { ReyPoseInput } from './ReyRig'
import type { ReyMotionRig } from './motion'
import { parkourFor } from './parkour'
import { REY_CAPSULE_RADIUS, REY_SHOULDER_Y } from './params'

const SOLIDS = groups(GROUP_WALKER | GROUP_VEHICLE, GROUP_TERRAIN | GROUP_VEHICLE)
const UP = new Vector3(0, 1, 0)
const LEAN = .56
const HIP_PITCH = .16
const HALF_SPAN = .235
const HIP_TO_PALM = .675
// The Buggy's collider bridges its wide fenders. Between them the paint
// can sit much farther in. Keep the hips within one capsule radius of centre.
const PANEL_REACH = HIP_TO_PALM + REY_CAPSULE_RADIUS

/** A planted pad follows the same point on the bodywork until the rider steps sideways. */
class Palm {
  readonly point = new Vector3()
  readonly normal = new Vector3()
  private readonly anchor = new Vector3()
  private readonly outward = new Vector3()
  private hull?: Object3D

  follow(hull: Object3D, frame: Matrix4, origin: Vector3, forward: Vector3) {
    if (this.hull !== hull) return false
    this.point.copy(this.anchor).applyMatrix4(frame)
    this.normal.copy(this.outward).transformDirection(frame)
    const dx = origin.x - this.point.x, dz = origin.z - this.point.z
    return Math.abs(dx * forward.z - dz * forward.x) < .06 && Math.abs(this.point.y - origin.y) < .09
  }

  pin(hull: Object3D, inverse: Matrix4) {
    this.hull = hull
    this.anchor.copy(this.point).applyMatrix4(inverse)
    this.outward.copy(this.normal).transformDirection(inverse)
  }

  clear() { this.hull = undefined }
}

/** A visual response to the ordinary walking motor. Never writes either rigid body. */
export class PushStance {
  readonly move = new Vector3()
  readonly left = { point: new Vector3(), normal: new Vector3() }
  readonly right = { point: new Vector3(), normal: new Vector3() }
  readonly feet = new Vector3()
  readonly heading = new Quaternion()
  private readonly facing = new Vector3()
  private readonly forward = new Vector3()
  private readonly origin = new Vector3()
  private readonly axis = new Vector3()
  private readonly turn = new Quaternion()
  private readonly pitch = new Quaternion()
  private readonly meshes: Mesh[] = []
  private readonly hits: Intersection[] = []
  private readonly cast = new Raycaster()
  private readonly inverse = new Matrix4()
  private readonly drawn = new Matrix4()
  private readonly toMesh = new Matrix4()
  private readonly leftSample = new Palm()
  private readonly rightSample = new Palm()
  private pressure = 0
  private setback = 0
  blend = 0

  private readonly solidMesh = (object: Object3D) => {
    if (!(object instanceof Mesh)) return
    const m = object.material
    if (Array.isArray(m) ? m.some(part => !part.transparent) : !m.transparent) this.meshes.push(object)
  }

  /** Rapier's simplified chassis is for the capsule. Refine only the contacted vehicle,
   * on placement, to avoid solving against the empty space outside a recessed panel. */
  private panel(pad: Palm, hull: Object3D): boolean {
    if (pad.follow(hull, this.drawn, this.origin, this.axis)) return true
    if (!this.meshes.length) {
      hull.updateWorldMatrix(true, true)
      hull.traverseVisible(this.solidMesh)
      // A bot can update after Rey. Cast in its last rendered frame, then carry
      // the local contact to the same interpolated frame that the bot will draw.
      this.inverse.copy(hull.matrixWorld).invert()
      this.toMesh.copy(this.drawn).invert().premultiply(hull.matrixWorld)
    }
    this.cast.set(this.origin, this.axis)
    this.cast.ray.applyMatrix4(this.toMesh)
    this.cast.far = PANEL_REACH
    this.hits.length = 0
    const hit = this.cast.intersectObjects(this.meshes, false, this.hits)[0]
    if (!hit?.face) return false
    pad.point.copy(hit.point)
    pad.normal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld)
    if (pad.normal.dot(this.cast.ray.direction) > 0) pad.normal.negate()
    if (pad.normal.dot(this.cast.ray.direction) > -.25) return false
    pad.pin(hull, this.inverse)
    return pad.follow(hull, this.drawn, this.origin, this.axis)
  }

  private sample(world: RAPIER.World, ray: RayCaster, rey: Rey, alpha: number): boolean {
    const at = rey.object.position
    this.origin.copy(at)
    this.origin.y += .045
    const skip = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    let hit = ray.cast(world, this.origin, this.move, .72, true, skip, SOLIDS, rey.body)
    // The lower probe can pass under a wing or the flared side of a craft.
    if (!hit || Math.abs(hit.normal.y) > .7) {
      this.origin.y = at.y + .25
      hit = ray.cast(world, this.origin, this.move, .72, true, skip, SOLIDS, rey.body)
    }
    if (!hit || Math.abs(hit.normal.y) > .7 || hit.timeOfImpact < .06) return false
    this.axis.set(-hit.normal.x, 0, -hit.normal.z).normalize()
    const alignment = this.move.dot(this.axis)
    const holding = this.pressure > 0 && this.forward.dot(this.axis) > .85
    if (!(alignment > (holding ? .67 : .82)) || hit.timeOfImpact * alignment > (holding ? .56 : .48)) return false
    this.facing.set(0, 0, -1).applyQuaternion(rey.object.quaternion)
    if (this.facing.dot(this.axis) < .52) return false

    const collider = hit.collider
    const body = collider.parent()
    const height = Math.max(this.origin.y, at.y + .12)
    let hull: Object3D | undefined
    if (body) {
      for (const vehicle of activeVehicles) {
        if (vehicle.body !== body) continue
        if (vehicle.kind === 'rey' || vehicle.zorbed || !vehicle.object.visible) return false
        hull = vehicle.object
        this.drawn.compose(vehicle.drawnCentre(alpha, this.origin), vehicle.drawnQuaternion(alpha, this.turn), hull.scale)
        break
      }
    }
    let far = 0, near = Infinity
    for (const side of [-1, 1]) {
      const pad = side < 0 ? this.leftSample : this.rightSample
      this.origin.set(at.x - side * HALF_SPAN * this.axis.z, hull ? height : at.y + .2, at.z + side * HALF_SPAN * this.axis.x)
      if (hull) {
        if (!this.panel(pad, hull)) {
          // The lower edge of a sloping panel can be the only reachable part.
          this.origin.y -= .1
          if (!this.panel(pad, hull)) return false
        }
      } else {
        const hand = ray.cast(world, this.origin, this.axis, .72, true, skip, SOLIDS, rey.body)
        if (!hand || (hand.collider !== collider && (!body || hand.collider.parent() !== body))) return false
        pad.point.copy(this.origin).addScaledVector(this.axis, hand.timeOfImpact)
        pad.normal.copy(hand.normal)
        if (!(pad.normal.dot(this.axis) < -.5)) return false
      }
      const depth = (pad.point.x - at.x) * this.axis.x + (pad.point.z - at.z) * this.axis.z
      near = Math.min(near, depth)
      far = Math.max(far, depth)
    }
    // A low panel uses some of the forearm's reach in the vertical direction.
    const low = Math.max(0, at.y + .12 - Math.min(this.leftSample.point.y, this.rightSample.point.y))
    if (!(near > .1 && far + .5 * low < PANEL_REACH && far - near < .21)) return false
    this.forward.copy(this.axis)
    this.setback = HIP_TO_PALM - .5 * low - far
    this.left.point.copy(this.leftSample.point)
    this.left.normal.copy(this.leftSample.normal)
    this.right.point.copy(this.rightSample.point)
    this.right.normal.copy(this.rightSample.normal)
    return true
  }

  step(rey: Rey, p: ReyPoseInput, world: RAPIER.World, ray: RayCaster, alpha: number): void {
    const mode = parkourFor.get(rey)?.state
    const free = p.grounded && !p.swimming && !p.climb && !p.towed && !p.boardActive && !p.glider &&
      !p.waving && !p.greeting && !p.hearth && !rey.zorbed && !rey.rig.grappling &&
      !rey.input.brakes && Math.abs(rey.input.z) <= .25 && !rey.input.fire &&
      (!mode || mode === 'ground' || mode === 'sprint')
    if (p.reset || !free) this.pressure = 0
    const active = free && !p.reset && this.move.lengthSq() > .25 && this.sample(world, ray, rey,
      Number.isFinite(alpha) ? MathUtils.clamp(alpha, 0, 1) : 1)
    this.meshes.length = this.hits.length = 0
    if (!active) {
      this.leftSample.clear()
      this.rightSample.clear()
    }
    const dt = Number.isFinite(p.dt) ? MathUtils.clamp(p.dt, 0, .1) : 0
    this.pressure = MathUtils.clamp(this.pressure + (active ? dt / .15 : -dt / .12), 0, 1)
    this.blend = MathUtils.smoothstep(this.pressure, 0, 1)
  }

  /** Move future steps behind the hips. The gait keeps already loaded boots fixed. */
  stance(root: Vector3, rotation: Quaternion) {
    this.feet.copy(root).addScaledVector(this.forward, -(this.setback + .15) * this.blend)
    this.turn.setFromAxisAngle(UP, Math.atan2(-this.forward.x, -this.forward.z))
    this.heading.copy(rotation).slerp(this.turn, this.blend)
  }

  /** Before the leg solve, so the knees take the weight and the soles still meet the ground. */
  brace(rig: ReyMotionRig, inverseRoot: Quaternion, support: number) {
    const w = this.blend
    const hips = this.origin.copy(this.forward).multiplyScalar(-this.setback)
    hips.x -= .024 * support * this.forward.z
    hips.z += .024 * support * this.forward.x
    hips.y = -.18 + .018 * Math.abs(support)
    rig.pelvis.position.lerp(hips.applyQuaternion(inverseRoot), w)
    this.turn.premultiply(inverseRoot).multiply(this.pitch.setFromAxisAngle(this.axis.set(1, 0, 0), -HIP_PITCH))
    rig.pelvis.quaternion.slerp(this.turn, w)
    rig.torso.quaternion.slerp(this.pitch.setFromAxisAngle(this.axis, HIP_PITCH - LEAN), w)
    rig.leftArm.shoulder.position.y = MathUtils.lerp(rig.leftArm.shoulder.position.y, REY_SHOULDER_Y, w)
    rig.rightArm.shoulder.position.y = MathUtils.lerp(rig.rightArm.shoulder.position.y, REY_SHOULDER_Y, w)
  }

  liftHead(head: Object3D) {
    head.quaternion.slerp(this.pitch.setFromAxisAngle(this.axis.set(1, 0, 0), LEAN + .045), this.blend)
  }
}
