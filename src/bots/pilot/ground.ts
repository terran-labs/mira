/**
 * Pilot for anything that steers with x and drives with y on the ground: both buggies and
 * the tank. It holds a speed, slows into corners, comes to rest when asked, and backs out
 * when it stops making progress. It never touches the rigid body; it only writes controls.
 */
import { wrapDelta } from '../../../shared/wrap'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Terrain } from '../../world/Terrain'
import { createGroundAirPilot } from './groundAir'
import type { DriveGoal, NavProfile, Pilot, PilotStatus } from './types'

export const GROUND_PROFILE: NavProfile = { maxGrade: 0.45, liquid: 'blocked', flies: false, roadCost: 0.35, cruiseAltitude: 0 }

const clamp = (x: number, max = 1) => Math.max(-max, Math.min(max, x))
/** Heading error that asks for full lock, radians (the originals used 20 degrees). */
const FULL_LOCK = 0.35
const INV_FULL_LOCK = 1 / FULL_LOCK
/** Seconds between progress checks, and metres that count as progress (VhiclBot.cs 63-74). */
const CHECK = 1.5
const PROGRESS = 1

/** Turning radius the buggy holds at full lock and low speed, metres: curvature times this is the wheel. */
const TURN_RADIUS = 7
const INV_TURN_RADIUS = 1 / TURN_RADIUS
/** Move `value` toward `target` by at most `step`. */
const approach = (value: number, target: number, step: number) => value + Math.max(-step, Math.min(step, target - value))

/** Positive means the target is to the right. Forward is -Z; positive input.x turns right. */
export function headingError(forward: { x: number; z: number }, delta: { x: number; z: number }): number {
  return Math.atan2(forward.x * delta.z - forward.z * delta.x, forward.x * delta.x + forward.z * delta.z)
}

export function createGroundPilot(vehicle: Vehicle, terrain?: Terrain): Pilot {
  const status: PilotStatus = { stuckFor: 0, airborne: false, flipped: false }
  const air = terrain && (vehicle.kind === 'buggy' || vehicle.kind === 'buggy-syn3h')
    ? createGroundAirPilot(vehicle, terrain) : undefined
  let checkTime = 0, reverseTime = 0, brakeTime = 0, lastX = NaN, lastZ = NaN
  // What the driver's hands and feet are doing now; controls move toward what is wanted.
  let steer = 0, throttle = 0, braking = false
  return {
    profile: GROUND_PROFILE,
    reset() { status.stuckFor = 0; checkTime = reverseTime = brakeTime = 0; lastX = lastZ = NaN; steer = throttle = 0; braking = false; air?.reset() },
    drive(goal: DriveGoal, input: InputState, dt: number): PilotStatus {
      if (!Number.isFinite(dt) || dt < 0) dt = 0
      const pose = goal.pose
      const here = pose ? pose.pos : vehicle.body.translation()
      const r = pose ? pose.rot : vehicle.body.rotation()
      const qx = r.x, qy = r.y, qz = r.z, qw = r.w
      input.x = input.y = input.z = input.w = 0
      input.brakes = input.fire = false
      input.special = Boolean(goal.special)
      if (!Number.isFinite(here.x + here.y + here.z + qx + qy + qz + qw) || !Number.isFinite(goal.x + goal.z + goal.speed)) {
        input.brakes = true
        return status
      }
      const upY = 1 - 2 * (qx * qx + qz * qz)
      const wrap = terrain?.wrapSize
      const dx = wrap ? wrapDelta(here.x, goal.x, wrap) : goal.x - here.x
      const dz = wrap ? wrapDelta(here.z, goal.z, wrap) : goal.z - here.z
      const distSq = dx * dx + dz * dz
      const arrived = goal.stopWithin !== undefined && distSq <= goal.stopWithin * goal.stopWithin
      const fwdX = -2 * (qx * qz + qw * qy), fwdZ = -(1 - 2 * (qx * qx + qy * qy))
      status.flipped = upY < 0.2
      status.airborne = vehicle.wheelsGrounded === 0
      if (Number.isNaN(lastX)) { lastX = here.x; lastZ = here.z }

      if (!status.airborne) {
        if (vehicle.botDriven && air?.ground(dt, fwdX, fwdZ) && !status.flipped && !arrived) {
          // Coast through the short, loaded part of a hard bounce. Ground steering and power
          // resume once the wheels and body have settled.
          status.stuckFor = 0; checkTime = 0; lastX = here.x; lastZ = here.z
          steer = throttle = 0; braking = false
          return status
        }
      }
      else if (vehicle.botDriven && air?.drive(here, pose ? pose.linvel : vehicle.body.linvel(), r, input, dt, goal.stopWithin === undefined)) {
        // A transient inversion during a flight must not ask Mind for a rescue.
        status.flipped = false
        status.stuckFor = 0; checkTime = 0; lastX = here.x; lastZ = here.z
        steer = approach(steer, 0, 2 * dt)
        throttle = 0; braking = false
        return status
      }

      if (arrived) {
        // Arrived: hold still. Standing here on purpose is not being stuck.
        input.brakes = true
        status.stuckFor = 0; checkTime = 0; reverseTime = 0; lastX = here.x; lastZ = here.z
        return status
      }

      const cross = fwdX * dz - fwdZ * dx
      const dotFwd = fwdX * dx + fwdZ * dz
      const error = Math.atan2(cross, dotFwd)

      checkTime += dt
      if (checkTime >= CHECK) {
        const mdx = here.x - lastX, mdz = here.z - lastZ
        if (mdx * mdx + mdz * mdz < PROGRESS * PROGRESS && !status.flipped) {
          status.stuckFor += checkTime
          // Back out with the wheels turned the other way, braking first so the drivetrain
          // is not asked to reverse against spinning wheels.
          if (reverseTime <= 0 && !goal.noReverse) { reverseTime = CHECK; brakeTime = 0.35 }
        } else if (reverseTime <= 0) status.stuckFor = 0
        checkTime = 0; lastX = here.x; lastZ = here.z
      }
      // Told mid manoeuvre that there is nothing safe behind (or asked to yield/stop): stop backing up at once.
      if (goal.noReverse || goal.speed <= 0.1) reverseTime = 0
      else if (goal.reverse && reverseTime <= 0) {
        // Immediate short reverse requested by Mind (e.g. nosed against a trunk or boxed in ahead),
        // braking briefly first if still rolling forward.
        const v0 = pose ? pose.linvel : vehicle.body.linvel()
        const flat0 = Math.sqrt(fwdX * fwdX + fwdZ * fwdZ) || 1
        const fwdSpd0 = (v0.x * fwdX + v0.z * fwdZ) / flat0
        reverseTime = 0.75
        brakeTime = fwdSpd0 > 0.8 ? 0.16 : 0
      }
      if (reverseTime > 0) {
        reverseTime -= dt
        steer = approach(steer, clamp(-error * INV_FULL_LOCK), 3 * dt); throttle = 0
        input.x = steer
        if (brakeTime > 0) {
          brakeTime -= dt
          input.y = -0.8
          input.brakes = true
        } else {
          const vr = pose ? pose.linvel : vehicle.body.linvel()
          const flatR = Math.sqrt(fwdX * fwdX + fwdZ * fwdZ) || 1
          const revSpd = -(vr.x * fwdX + vr.z * fwdZ) / flatR
          const revCap = goal.speed > 0 ? goal.speed : 4
          if (revSpd > revCap + 0.25) {
            input.y = 0
            input.brakes = true
          } else {
            const revThrottle = revCap < 5 ? Math.min(0.8, Math.max(0.22, (revCap - revSpd) * 0.35)) : 0.8
            input.y = revSpd >= revCap ? 0 : -revThrottle
          }
        }
        return status
      }

      if (status.airborne) { input.y = throttle = 0.3; input.x = steer = approach(steer, 0, 2 * dt); return status }

      const v = pose ? pose.linvel : vehicle.body.linvel()
      if (!Number.isFinite(v.x + v.y + v.z)) { input.brakes = true; return status }
      const flatSq = fwdX * fwdX + fwdZ * fwdZ
      const flat = flatSq > 0 ? Math.sqrt(flatSq) : 1
      const invFlat = 1 / flat
      const forwardSpeed = (v.x * fwdX + v.z * fwdZ) * invFlat
      const speedSq = v.x * v.x + v.z * v.z
      const speed = speedSq > 0 ? Math.sqrt(speedSq) : 0
      const distance = distSq > 0 ? Math.sqrt(distSq) : 0
      const absErr = error < 0 ? -error : error

      // Corners cost speed, but keep steerage way: a crawling buggy cannot turn at all.
      let target = Math.max(0, goal.speed) * (1 - 0.6 * (absErr < 1 ? absErr : 1))
      target = Math.max(target, Math.min(goal.speed, 4))
      // Shed speed early enough to stop inside the radius (about 3 m/s^2 of braking).
      if (goal.stopWithin !== undefined) target = Math.min(target, Math.sqrt(6 * Math.max(0.5, distance - goal.stopWithin * 0.5)))

      // Steer the way a driver does: by the arc that reaches the aim point (pure pursuit),
      // not by the heading error itself. The curvature of that arc is 2 sin(error) / distance,
      // so a far aim point asks for a little wheel and a near one for a lot, and the wheel
      // comes off smoothly as the car lines up instead of snapping across centre.
      // The arc is drawn to a point a look ahead distance along the bearing, never to a far
      // destination itself: the arc that reaches something 150 m away barely turns at all,
      // and the car would drift wide of its line for the whole way there.
      const lookAhead = speed * 1.2
      const reach = Math.max(6, Math.min(distance, lookAhead > 10 ? lookAhead : 10))
      // sin(atan2(cross, dotFwd)) === cross / (flat * distance) without calling Math.sin.
      const sinErr = distance > 0 && flatSq > 0 ? cross * invFlat / distance : 0
      const curvature = dotFwd < 0 ? Math.sign(error) * INV_TURN_RADIUS : 2 * sinErr / reach
      // Less lock at speed: full lock at 20 m/s spins the buggy.
      const lock = speed < 8 ? 1 : Math.max(0.35, 8 / speed)
      const wanted = absErr < 0.02 ? 0 : clamp(curvature * TURN_RADIUS, lock)
      // Hands move at a finite rate, slower at speed: about a third of a second lock to
      // centre when parking, most of a second at 20 m/s.
      steer = approach(steer, wanted, (speed < 20 ? 3.2 - speed * 0.085 : 1.5) * dt)
      input.x = steer
      // Feet too: squeeze the throttle on, come off it a little quicker.
      const delta = target - forwardSpeed
      const pedal = delta > 0 ? Math.min(1, 0.15 + delta * 0.4) : 0
      throttle = approach(throttle, pedal, (pedal > throttle ? 2.5 : 5) * dt)
      input.y = throttle
      // Brake with some hysteresis, so it does not flutter on and off around the target speed.
      braking = braking ? delta < -1 : delta < -2.5
      input.brakes = braking
      return status
    },
  }
}
