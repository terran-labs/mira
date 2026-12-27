import * as T from 'three/webgpu'
import type { Terrain } from '../../world/Terrain'
import type { MiraBuggy } from '../MiraBuggy'
import type { Vehicle } from '../Vehicle'
import {
  FIXED_DT, GROUP_TERRAIN, GROUP_VEHICLE, GROUP_WALKER, groups, isTerrainFloor, RAPIER, WALKER_ONLY_GROUPS,
} from '../../core/physics'
import type { PlayerSwapPose } from '../swap'
import type { Rey } from './Rey'
import { EXIT_YAW, EXIT_Z } from './buggyExit'
import { boardingGround, canTransfer } from './omegaTransfer'
import { REY_REST_HEIGHT } from './params'

type Ground = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow' | 'meetClear'>
export type Boarding = NonNullable<ReturnType<typeof planBoarding>>

const STILL_SECONDS = .25
const STILL_STEPS = Math.ceil(STILL_SECONDS / FIXED_DT)
const RIM_TRAVEL = .001

function planted(vehicle: Vehicle) {
  return vehicle.wheelsGrounded >= (vehicle.kind === 'buggy' ? 4 : 2) && !vehicle.body.isKinematic()
}

function permitted(vehicle: Vehicle) {
  const { x, y, z, w, brakes, special, fire, zorb } = vehicle.input
  return planted(vehicle) && !(x || y || z || w || brakes || special || fire || zorb || vehicle.zorbed)
}

/** Supported suspensions can oscillate forever on a bank. Bound travel at
 * the rim over the last quarter second, including motion that doubles back.
 * This never classifies the underlying vehicle switch as a resting one. */
export class BuggyRest {
  private owner?: Vehicle
  private readonly p = new T.Vector3()
  private readonly q = new T.Quaternion()
  private readonly steps = new Float64Array(STILL_STEPS)
  private cursor = 0
  private count = 0
  private total = 0

  sample(vehicle?: Vehicle): void {
    // An input can veto a climb, but it cannot erase motion during that tick.
    if (!vehicle) {
      this.owner = undefined
      return
    }
    const p = vehicle.body.translation(), q = vehicle.body.rotation()
    if (this.owner !== vehicle) {
      this.owner = vehicle
      this.cursor = this.count = this.total = 0
      this.steps.fill(0)
    } else {
      const step = this.travel(p, q)
      this.total += step - this.steps[this.cursor]
      this.steps[this.cursor] = step
      this.cursor = (this.cursor + 1) % STILL_STEPS
      this.count = planted(vehicle) ? Math.min(this.count + 1, STILL_STEPS) : 0
    }
    this.p.copy(p)
    this.q.set(q.x, q.y, q.z, q.w)
  }

  private travel(p: PlayerSwapPose['position'], q: PlayerSwapPose['rotation']) {
    // At a metre from the origin, twice the quaternion chord bounds the
    // displacement due to rotation alone. Treat q and -q as the same pose.
    const a = this.q
    const s = a.x * q.x + a.y * q.y + a.z * q.z + a.w * q.w < 0 ? -1 : 1
    return Math.hypot(p.x - this.p.x, p.y - this.p.y, p.z - this.p.z)
      + 2 * Math.hypot(q.x * s - a.x, q.y * s - a.y, q.z * s - a.z, q.w * s - a.w)
  }

  ready(vehicle: Vehicle, pose: PlayerSwapPose) {
    if (!permitted(vehicle)) return false
    // A resting pose can start without a history. Once sampled, a stop
    // cannot erase the distance travelled just before the press.
    const tracked = this.owner === vehicle
    if (!pose.atRest && (!tracked || this.count < STILL_STEPS)) return false
    const travel = tracked ? this.total + this.travel(pose.position, pose.rotation) : 0
    // Recheck velocity at the press itself. A push may have arrived since the last tick.
    const v = pose.linvel, w = pose.angvel
    return travel < RIM_TRAVEL
      && (Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z)) * STILL_SECONDS < RIM_TRAVEL
  }
}

const APPROACH_GROUPS = groups(GROUP_WALKER | GROUP_VEHICLE, GROUP_TERRAIN | GROUP_VEHICLE)
type ParkedWheel = { x: number; y: number; z: number; width: number; radius: number; steer: number }

/** The cached chassis stays disabled. A walker meets its fixed surfaces
 * without pushing the suspension or leaving momentum for the next drive. */
export class ParkedBuggy {
  private readonly boundary: RAPIER.Collider[]

  constructor(readonly car: MiraBuggy, private readonly world: RAPIER.World, private readonly rey: Rey,
    readonly supported: () => boolean, readonly wheels: readonly ParkedWheel[]) {
    // All three shapes are authored at the chassis origin. Their world
    // transforms can still be one physics step behind a newly placed car.
    const p = car.body.translation(), q = car.body.rotation()
    this.boundary = [car.hull, car.roof, car.skid].map(part =>
      world.createCollider(new RAPIER.ColliderDesc(part.shape)
        .setTranslation(p.x, p.y, p.z).setRotation(q).setCollisionGroups(WALKER_ONLY_GROUPS)))
    rey.parkedSupport = this.boundary
  }

  clearLeg(a: T.Vector3, b: T.Vector3, stepIn: boolean): boolean {
    const { rey } = this
    const capsule = rey.body.collider(0).shape
    if (stepIn) {
      // The parked hull spans the sill. Exempt the hull only if the whole
      // upright capsule can sweep between the two drawn treads, even on a bank.
      const upright = new T.Quaternion().copy(rey.body.rotation()).premultiply(this.car.object.quaternion.clone().invert())
      const travel = b.clone().sub(a)
      const axle = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), Math.PI / 2)
      const centre = new T.Vector3(), turn = new T.Quaternion(), still = new T.Vector3()
      const hits = (tyre: RAPIER.Cylinder, steer: number) => {
        turn.setFromAxisAngle(T.Object3D.DEFAULT_UP, steer).multiply(axle)
        return capsule.castShape(a, upright, travel, tyre, centre, turn, still, 0, 1, true)
      }
      for (const [i, w] of this.wheels.entries()) {
        centre.set(w.x, w.y + w.radius, w.z)
        const tyre = new RAPIER.Cylinder(w.width / 2, w.radius)
        // Parking resets the rack but leaves the mesh turned until the car
        // wakes. By the last step the wheels are drawn from the reset rack.
        const returning = this.car.drawnSteer(i)
        if (hits(tyre, returning) || (returning !== w.steer && hits(tyre, w.steer))) return false
      }
    }
    const from = this.car.object.localToWorld(a.clone())
    const delta = this.car.object.localToWorld(b.clone()).sub(from)
    // Only the step inward between the tyres can cross the parked hull.
    return !this.world.castShape(from, rey.body.rotation(), delta, capsule, 0, 1, true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, APPROACH_GROUPS, undefined, rey.body,
      c => !isTerrainFloor(c) && !(stepIn && this.boundary.includes(c)))
  }

  dispose() {
    this.rey.parkedSupport = undefined
    for (const part of this.boundary) this.world.removeCollider(part, false)
    this.car.object.removeFromParent()
  }
}

/** Intersect the line through a boot parallel to the car's up axis. A slab,
 * a missing ledge and the water surface must agree with the walker. */
function boardingFloor(car: MiraBuggy, terrain: Ground, x: number, z: number) {
  const point = new T.Vector3()
  const up = point.set(0, 1, 0).applyQuaternion(car.object.quaternion).y
  if (!(up > .96)) return NaN
  let y = -car.restHeight()
  for (let i = 0; i < 3; i++) {
    car.object.localToWorld(point.set(x, y, z))
    const ground = boardingGround(terrain, point.x, car.object.position.y, point.z)
    if (!Number.isFinite(ground)) return NaN
    y += (ground - point.y) / up
  }
  return y
}

/** Only a Buggy left by this rider can be boarded. The swapper keeps that
 * identity separate from all the cars it prewarms behind the loading screen. */
export function planBoarding(car: MiraBuggy, rey: Rey, parked: ParkedBuggy | undefined, terrain: Ground,
  pose: PlayerSwapPose, wasHeld: boolean, rest: BuggyRest) {
  const entering = !!parked
  const current = entering ? rey : car
  const entry = car.getEntryPoints()
  if (!entry || car.kind !== 'buggy' || car.detached || !car.object.visible || !rest.ready(current, pose)
      || !canTransfer(pose, current, terrain, wasHeld) || car.wingsOpen
      || (entering && (rey.isHoverboarding || rey.isGliding || rey.isWakeboarding))) return
  const origin = boardingFloor(car, terrain, 0, 0)
  if (!Number.isFinite(origin) || Math.abs(origin + car.restHeight()) > .18) return
  // Parking resets suspension and steering. Save each tyre's own contact
  // height and heading before that happens, and keep them through reentry.
  const wheels = parked?.wheels ?? car.getWaterWheels().map(({ x, z, width }, i) => ({
    x, y: boardingFloor(car, terrain, x, z), z, width, radius: car.drawnTyreRadius, steer: car.drawnSteer(i),
  }))
  if (parked ? !parked.supported() : wheels.some(w => !Number.isFinite(w.y))) return
  const x = Math.cos(EXIT_YAW) * .128, z = Math.sin(EXIT_YAW) * .128
  // The parked hull spans the wheels, well outside the side step. On a
  // bank the upright capsule can lean back towards it in the car's frame.
  const capsule = rey.body.collider(0)
  const inward = new T.Vector3(1, 0, 0).applyQuaternion(car.object.quaternion).y
  const { hull, skid } = car.chassis
  let edge = skid.center.x - skid.half.x
  for (let i = 0; i < hull.length; i += 3) edge = Math.min(edge, hull[i])
  const exitX = edge - capsule.radius()
    - Math.max(0, inward) * (REY_REST_HEIGHT + capsule.halfHeight())
  const leftX = entering ? -1.11 : exitX - x, leftZ = entering ? -.155 : EXIT_Z + z
  const rightX = entering ? -1.12 : exitX + x, rightZ = entering ? .16 : EXIT_Z - z
  const left = boardingFloor(car, terrain, leftX, leftZ)
  const right = boardingFloor(car, terrain, rightX, rightZ)
  if (!Number.isFinite(left + right) || Math.abs(left - right) > .09 || Math.abs(right - origin) > .15) return
  const ground = [left, right] as const
  const outlet = car.object.localToWorld(new T.Vector3(exitX, (left + right) / 2, EXIT_Z))
  outlet.y += REY_REST_HEIGHT
  const f = new T.Vector3(-Math.sin(EXIT_YAW), 0, -Math.cos(EXIT_YAW)).applyQuaternion(car.object.quaternion)
  const heading = Math.atan2(-f.x, -f.z)
  const route: T.Vector3[] = []
  if (parked) {
    // The render pose may still be one interpolation behind a teleport.
    const start = car.object.worldToLocal(new T.Vector3().copy(pose.position))
    if (Math.hypot(start.x, start.z) > 3) return
    route.push(start)
    // The standing footprint includes the current tyre width and axle spacing.
    // Allow for the upright capsule on a bank and avoid grazing the hull
    // with a tangent sweep. Walk parallel to the tyres until opposite the sill.
    const radius = capsule.radius()
    const { beam, nose, tail } = car.standingPlan()
    const sill = new T.Vector3(-.997, .866 + (left + right) / 2, .013)
    const longitudinal = new T.Vector3(0, 0, 1).applyQuaternion(car.object.quaternion).y
    const width = beam + radius + Math.abs(inward) * capsule.halfHeight() + .01
    const depth = radius + Math.abs(longitudinal) * capsule.halfHeight() + .01
    const end = start.z < 0 ? -nose - depth : tail + depth
    const beyond = Math.abs(start.z) >= Math.abs(end)
    if (start.x >= 0 || (beyond && start.x > -width)) {
      if (!beyond) route.push(new T.Vector3(width, 0, end))
      route.push(new T.Vector3(-width, 0, end))
    }
    if (route.length > 1 || Math.abs(start.z - sill.z) > radius) {
      route.push(new T.Vector3(-width, 0, sill.z))
    }
    route.push(sill)
    const point = new T.Vector3()
    let previous = start.y - REY_REST_HEIGHT
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1], b = route[i]
      const count = Math.max(1, Math.ceil(Math.hypot(a.x - b.x, a.z - b.z) / .25))
      for (let j = 0; j <= count; j++) {
        point.lerpVectors(a, b, j / count)
        const y = boardingFloor(car, terrain, point.x, point.z)
        if (!Number.isFinite(y) || Math.abs(y - previous) > .16) return
        car.object.localToWorld(point)
        if (terrain.meetClear?.(point.x, point.z, radius) === false) return
        previous = y
      }
      if (i < route.length - 1) b.y = previous + REY_REST_HEIGHT
      if (!parked.clearLeg(a, b, i === route.length - 1)) return
    }
  }
  const at = entering ? car.object.position.clone() : outlet
  const facing = entering ? car.object.quaternion.clone() : new T.Quaternion().setFromAxisAngle(T.Object3D.DEFAULT_UP, heading)
  // Water and support can change between the press and the last footfall.
  // Probe the original contact heights in the moving car's frame.
  const probe = new T.Vector3()
  function supportedAt(x: number, y: number, z: number) {
    car.object.localToWorld(probe.set(x, y, z))
    const h = boardingGround(terrain, probe.x, probe.y + REY_REST_HEIGHT, probe.z)
    return Math.abs(h - probe.y) <= .15
  }
  const carSupported = () => {
    if (!supportedAt(0, origin, 0)) return false
    for (const w of wheels) if (!supportedAt(w.x, w.y, w.z)) return false
    return true
  }
  const supported = (approach?: T.Vector3) => carSupported()
    && supportedAt(leftX, left, leftZ) && supportedAt(rightX, right, rightZ)
    && (!approach || supportedAt(approach.x, approach.y - REY_REST_HEIGHT, approach.z))
  return { entering, car, rey, entry, ground, exitX, at, facing, route, supported, carSupported, wheels }
}
