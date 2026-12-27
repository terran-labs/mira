import * as T from 'three/webgpu'
import type { Terrain } from '../../world/Terrain'
import type { MiraBuggy } from '../MiraBuggy'
import type { Vehicle } from '../Vehicle'
import { FIXED_DT } from '../../core/physics'
import type { PlayerSwapPose } from '../swap'
import type { Rey } from './Rey'
import { EXIT_X, EXIT_YAW, EXIT_Z } from './buggyExit'
import { boardingGround, canTransfer } from './omegaTransfer'
import { REY_REST_HEIGHT } from './params'

type Ground = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow'>
export type Boarding = NonNullable<ReturnType<typeof planBoarding>>

const STILL_SECONDS = .25
const STILL_STEPS = Math.ceil(STILL_SECONDS / FIXED_DT)
const RIM_TRAVEL = .001

function supported(vehicle: Vehicle) {
  const { x, y, z, w, brakes, special, fire, zorb } = vehicle.input
  return vehicle.wheelsGrounded >= (vehicle.kind === 'buggy' ? 4 : 2)
    && !(x || y || z || w || brakes || special || fire || zorb || vehicle.zorbed)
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
    if (!vehicle || !supported(vehicle) || vehicle.body.isKinematic()) {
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
      if (this.count < STILL_STEPS) this.count++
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
    if (!supported(vehicle)) return false
    if (pose.atRest) return true
    // Recheck velocity at the press itself. A push may have arrived since the last tick.
    const v = pose.linvel, w = pose.angvel
    // Two planted boots under the bank hold can receive a small uphill
    // contact correction even with less than a millimetre of motion by speed.
    const allowance = vehicle.kind === 'rey' && vehicle.standHold ? .002 : RIM_TRAVEL
    return this.owner === vehicle && this.count === STILL_STEPS
      && this.total + this.travel(pose.position, pose.rotation) < allowance
      && (Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z)) * STILL_SECONDS < RIM_TRAVEL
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
export function planBoarding(car: MiraBuggy, rey: Rey, entering: boolean, terrain: Ground,
  pose: PlayerSwapPose, wasHeld: boolean, rest: BuggyRest) {
  const current = entering ? rey : car
  const entry = car.getEntryPoints()
  if (!entry || car.kind !== 'buggy' || car.detached || !car.object.visible || !rest.ready(current, pose)
      || !canTransfer(pose, current, terrain, wasHeld) || car.wingsOpen
      || (entering && (rey.isHoverboarding || rey.isGliding || rey.isWakeboarding))) return
  const origin = boardingFloor(car, terrain, 0, 0)
  if (!Number.isFinite(origin) || Math.abs(origin + car.restHeight()) > .18) return
  const x = Math.cos(EXIT_YAW) * .128, z = Math.sin(EXIT_YAW) * .128
  const left = entering ? boardingFloor(car, terrain, -1.11, -.155) : boardingFloor(car, terrain, EXIT_X - x, EXIT_Z + z)
  const right = entering ? boardingFloor(car, terrain, -1.12, .16) : boardingFloor(car, terrain, EXIT_X + x, EXIT_Z - z)
  if (!Number.isFinite(left + right) || Math.abs(left - right) > .09 || Math.abs(right - origin) > .15) return
  const ground = [left, right] as const
  const outlet = car.object.localToWorld(new T.Vector3(EXIT_X, (left + right) / 2, EXIT_Z))
  outlet.y += REY_REST_HEIGHT
  const f = new T.Vector3(-Math.sin(EXIT_YAW), 0, -Math.cos(EXIT_YAW)).applyQuaternion(car.object.quaternion)
  const heading = Math.atan2(-f.x, -f.z)
  const route: T.Vector3[] = []
  if (entering) {
    // The render pose may still be one interpolation behind a teleport.
    const start = car.object.worldToLocal(new T.Vector3().copy(pose.position))
    if (Math.hypot(start.x, start.z) > 3) return
    route.push(start)
    // Approach the driver's side around the nearer end, never through the tub.
    if (start.x > -.9) {
      const end = start.z < 0 ? -2.28 : 2.28
      if (Math.abs(start.z) < 2.1) route.push(new T.Vector3(1.32, 0, end))
      route.push(new T.Vector3(-1.34, 0, end))
    }
    route.push(new T.Vector3(-.997, .866 + (left + right) / 2, .013))
    const point = new T.Vector3()
    let previous = start.y - REY_REST_HEIGHT
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1], b = route[i]
      const count = Math.max(1, Math.ceil(Math.hypot(a.x - b.x, a.z - b.z) / .25))
      for (let j = 0; j <= count; j++) {
        point.lerpVectors(a, b, j / count)
        const y = boardingFloor(car, terrain, point.x, point.z)
        if (!Number.isFinite(y) || Math.abs(y - previous) > .16) return
        previous = y
      }
      if (i < route.length - 1) b.y = previous + REY_REST_HEIGHT
    }
  }
  const at = entering ? car.object.position.clone() : outlet
  const facing = entering ? car.object.quaternion.clone() : new T.Quaternion().setFromAxisAngle(T.Object3D.DEFAULT_UP, heading)
  return { entering, car, rey, entry, ground, at, facing, route }
}
