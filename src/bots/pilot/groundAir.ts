import { botFlipBoldness, buggyAirGyroPitch, buggyAirGyroRoll, vehicleAirArmChange } from '../../../shared/params'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import { airThrottleArmed } from '../../vehicles/chassis/BrushDrivetrain'
import type { Terrain } from '../../world/Terrain'
import type { PilotPose } from './types'

const TURN = 2 * Math.PI
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (a: number, limit: number) => Math.max(-limit, Math.min(limit, a))
// The Buggy tapers torque in the direction of rotation toward 4.2 rad/s. Opposing
// torque has its full authority. Leave some margin for steering and the wheel spin kick.
const BUGGY_GYRO_LIMIT = 4.2
const LANDING_RESERVE = 0.4
// The share of the fixed landing margin a fully bold pilot spends on a deliberate flip.
const BOLD_MARGIN_SPEND = 0.75
const HARD_CONTACT_SPEED = 10 // m/s normal to the landing surface
const SETTLED_TIME = 0.18

type Point = PilotPose['pos']
type Rotation = PilotPose['rot']

const normalSpeed = (vy: number, speed: number, slope: number) => (vy - speed * slope) / Math.hypot(1, slope)

function pathGrade(terrain: Terrain, x: number, z: number, v: Point, speed: number) {
  const reach = 1.3
  const dx = speed > 0 ? v.x * reach / speed : 0
  const dz = speed > 0 ? v.z * reach / speed : 0
  return (terrain.heightAt(x + dx, z + dz) - terrain.heightAt(x - dx, z - dz)) / (2 * reach)
}

function surface(terrain: Terrain, x: number, z: number) {
  const ground = terrain.heightAt(x, z)
  const liquid = terrain.liquidKindAt && !terrain.liquidKindAt(x, z) ? -Infinity : (terrain.liquidHeightAt?.(x, z) ?? -Infinity)
  return Math.max(ground, liquid)
}

/** First intersection along the flight path. Sampling also catches rising ground before the
 * ballistic arc would reach the height directly under the vehicle. */
export function touchdown(terrain: Terrain, p: Point, v: Point, gravity: number, clearance: number) {
  const gap = (t: number) => p.y + (v.y - gravity * t * 0.5) * t - clearance - surface(terrain, p.x + v.x * t, p.z + v.z * t)
  const step = Math.min(0.1, 2 / (Math.hypot(v.x, v.z) || 1))
  let leftGround = gap(0) > 0
  for (let t = step; t <= 5; t += step) {
    const g = gap(t)
    if (g > 0) { leftGround = true; continue }
    if (!leftGround) {
      if (v.y <= gravity * t) return 0
      continue
    }
    let lo = t - step, hi = t
    for (let j = 0; j < 5; j++) {
      const mid = (lo + hi) * 0.5
      if (gap(mid) > 0) lo = mid
      else hi = mid
    }
    return hi
  }
  return Infinity
}

/** Estimate the time to rotate and stop using the same tapered drive and full reverse authority
 * the pitch controller has. The estimate excludes wheel-spin assistance. */
function rotationTime(angle: number, rate: number, drive: number, brake: number) {
  const step = 0.04
  for (let t = 0; t < 5; t += step) {
    if (angle <= Math.max(0, rate) ** 2 / (2 * brake)) return t + Math.max(0, rate) / brake
    rate += step * (drive * (rate > 0 ? Math.max(0, 1 - rate / BUGGY_GYRO_LIMIT) : 1) - 0.2 * rate)
    angle -= rate * step
  }
  return Infinity
}

/** Only the closed-wing Buggy variants use this calibration. The pilot reads the car and
 * writes the same pedals and wheel inputs a driver has. */
export function createGroundAirPilot(vehicle: Vehicle, terrain: Terrain) {
  let groundedFor = 0, age = 0, pitch = 0, headingX = 0, headingZ = -1
  let nextEstimate = 0, contactAt = 0, grade = 0, pathSlope = 0, closing = 0
  let reachable = false, chosen = false, groundedLaunch = false
  let seenGround = false
  let stunt = 0, target = 0
  let crossing = 0
  let rebound = 0, settled = 0, previousNormal = 0, previousVy = 0

  function startRebound(impactSpeed: number) {
    // Keep control during the hop after a hard contact. The timer is a backstop for a car that
    // fails to regain the ground steadily. A clean stretch on its wheels ends recovery sooner.
    rebound = Math.max(rebound, 0.65 + 0.65 * impactSpeed / Math.max(1, -vehicle.worldGravityY))
    settled = 0
    stunt = 0
  }

  // A bot obeys the driver's arming rule (#712): a pedal held unchanged from takeoff does nothing to
  // the attitude. A command that differs from it is itself the change the vehicle arms on, so it
  // goes straight through; one that matches it lets go for a step first (that release arms) and
  // then presses, the same release and retap a player makes.
  function pedal(noseUp: number) {
    // Convert the desired rotation to the driver's pedal before comparing it with takeoff.
    const y = -noseUp
    const arm = vehicle.airAttitude
    if (!arm || airThrottleArmed(arm, y)) return y
    return Math.abs(y - arm.heldThrottle) >= vehicleAirArmChange.value ? y : 0
  }

  return {
    reset() { groundedFor = age = rebound = settled = previousNormal = previousVy = 0; crossing = 0; seenGround = false },
    ground(dt: number, forwardX: number, forwardZ: number) {
      if (age >= 0.1 && previousNormal < -HARD_CONTACT_SPEED) startRebound(-previousNormal)
      age = 0; groundedFor += dt; seenGround = true
      rebound = Math.max(0, rebound - dt)
      if (rebound === 0) return false
      const p = vehicle.body.translation(), v = vehicle.body.linvel(), a = vehicle.body.angvel()
      const speed = Math.hypot(v.x, v.z)
      const supported = Math.abs(normalSpeed(v.y, speed, pathGrade(terrain, p.x, p.z, v, speed))) < 2
      const quiet = Math.hypot(a.x, a.y, a.z) < 1.2
      settled = supported && quiet ? settled + dt : 0
      if (settled >= SETTLED_TIME) rebound = 0
      // A slope can send the car downhill backwards. Once the wheels touch, let the ground
      // driver pull back toward its route, while keeping pitch recovery armed for another bounce.
      return rebound > 0 && v.x * forwardX + v.z * forwardZ >= 0
    },
    drive(p: Point, v: Point, r: Rotation, input: InputState, dt: number, allowStunt: boolean) {
      const liquid = vehicle.liquidState
      const gain = buggyAirGyroPitch.value
      if (gain <= 0 || input.special || vehicle.wingsOpen || vehicle.zorbed || ('inLiquid' in vehicle && vehicle.inLiquid) ||
        liquid.lavaDepth > 0 || liquid.skipping > 0 || liquid.skimT > 0 || liquid.hullWet > 0 || liquid.hull.mean > 0) {
        age = groundedFor = rebound = 0
        return false
      }

      const { x, y, z, w } = r
      const rightX = 1 - 2 * (y * y + z * z), rightY = 2 * (x * y + w * z), rightZ = 2 * (x * z - w * y)
      const forwardY = 2 * (w * x - y * z), upY = 1 - 2 * (x * x + z * z)
      const angle = Math.atan2(forwardY, upY)
      const clearance = vehicle.restHeight()
      const height = p.y - surface(terrain, p.x, p.z)
      // Placement leaves a new bot a short distance above its wheels. Let it settle with its
      // existing takeoff controls before acquiring an airborne attitude.
      if (!seenGround && height < clearance + 1.2) { age = 0; return false }
      // A car resting on its roof or door can have zero wheel rays. Give it back to the normal
      // recovery path as soon as it is down, including when a jump ended body-first.
      if (upY < 0.2 && height < clearance + 0.2 && v.y < 0.5) {
        age = groundedFor = rebound = 0
        return false
      }
      const angular = vehicle.body.angvel()
      const rate = angular.x * rightX + angular.y * rightY + angular.z * rightZ
      const drive = gain * 0.88, brake = gain * 0.82
      const gravity = Math.max(0, -vehicle.worldGravityY)
      const speed = Math.hypot(v.x, v.z)
      const nextNormal = normalSpeed(v.y, speed, pathSlope)
      // A chassis can strike the ground without a wheel ray reporting support. Its abrupt
      // change in surface-normal velocity still belongs to the same landing.
      if (age >= 0.1 && previousNormal < -HARD_CONTACT_SPEED && v.y - previousVy > 4) startRebound(-previousNormal)
      if (rebound > 0) settled = 0
      rebound = Math.max(0, rebound - dt)
      if (age === 0) {
        groundedLaunch = groundedFor >= SETTLED_TIME && rebound === 0
        groundedFor = 0
        pitch = angle
        const right = Math.hypot(rightX, rightZ) || 1
        headingX = rightZ / right; headingZ = -rightX / right
        nextEstimate = 0
        chosen = rebound > 0
        stunt = 0
      }
      // The projection loses its pitch reference when the Buggy is on its side. Carry the
      // measured local rotation through that interval and use the horizon when it is visible.
      pitch += rate * dt
      if (Math.abs(rightY) < 0.75) pitch += wrapAngle(angle - pitch)
      age += dt
      // Wheel rays can briefly all unload on a sharp seam. Keep the normal driver's controls
      // through that transition, especially before handing steering to the wheel gyro.
      previousNormal = nextNormal
      previousVy = v.y
      if (age < 0.1 && rebound === 0) return false

      if (age >= nextEstimate) {
        const t = touchdown(terrain, p, v, gravity, clearance)
        contactAt = age + t
        nextEstimate = age + 0.08
        if (Number.isFinite(t)) {
          const tx = p.x + v.x * t, tz = p.z + v.z * t
          // About a wheelbase along the body's heading, even when its nose is inverted.
          const reach = 1.3
          const near = terrain.heightAt(tx - headingX * reach, tz - headingZ * reach)
          const far = terrain.heightAt(tx + headingX * reach, tz + headingZ * reach)
          const from = terrain.heightAt(tx, tz)
          const slope = Math.atan2(far - near, 2 * reach)
          grade = clamp(slope, 0.5)
          // The grade in the direction of travel determines how fast the surface comes up to
          // meet the tires. It can differ from the pitch target if the vehicle drifts sideways.
          pathSlope = pathGrade(terrain, tx, tz, v, speed)
          closing = -normalSpeed(v.y - gravity * t, speed, pathSlope)
          reachable = Math.abs(slope) < 0.48 && Math.abs(from - (near + far) * 0.5) < 0.35 && surface(terrain, tx, tz) <= from + 0.05
        } else {
          grade = pathSlope = closing = 0
          reachable = false
        }
      }

      const timeLeft = contactAt - age
      // Reverse is the weaker pitch brake on this drivetrain. As closing speed rises, require
      // longer in the final upright window, especially when stopping a front flip with reverse.
      const stopAuthority = (direction: number) => gain * (direction < 0 ? 0.76 : 0.93)
      // Boldness (bots.flipBoldness) spends part of the fixed settling margin on a deliberate flip, so
      // a long standard-gravity flight can fit a full turn. The impact margin stays whole: a hard
      // landing still needs its time to arrest the rotation. At 0 the margins are the original ones.
      const spend = 1 - BOLD_MARGIN_SPEND * botFlipBoldness.value
      const impactReserve = (direction: number) => Math.max(0, closing - HARD_CONTACT_SPEED) / Math.max(1, gravity) * (direction < 0 ? 0.32 : 0.14)
      if (!chosen && age >= 0.1) {
        chosen = true
        if (allowStunt && groundedLaunch && reachable && Math.abs(rightY) < 0.18 && Math.abs(pitch) < 0.8) {
          // Vary the decision by takeoff location and the bot's previous eligible flights.
          // A repeated route is reproducible without making every bot stunt on the same jump.
          let draw = Math.imul(Math.round(p.x * 4), 73856093) ^ Math.imul(Math.round(p.z * 4), 19349663) ^ Math.imul(crossing++, 83492791)
          draw ^= draw >>> 16
          if ((draw & 3) < 2) {
            const dir = (draw & 1) === 0 ? 1 : -1
            const finish = grade + dir * TURN
            // A pedal held from takeoff acts after the pilot's one-step release and press (#712).
            const armWait = 0.05
            if (timeLeft > armWait + rotationTime((finish - pitch) * dir, rate * dir, drive, stopAuthority(dir)) + LANDING_RESERVE * spend + impactReserve(dir)) {
              stunt = dir
              target = finish
            }
          }
        }
      }

      // Rotation about local +Z raises the right side when upright and lowers it when inverted.
      // Use the bank error with that sign and damp local roll even while the nose points up or down.
      const rollGain = buggyAirGyroRoll.value
      const rollRate = angular.x * 2 * (x * z + w * y) - angular.y * forwardY + angular.z * (1 - 2 * (x * x + y * y))
      input.x = rollGain > 0 && timeLeft > 0.12 ? clamp((rightY * upY * 5 + rollRate * 2.5) / rollGain, 0.5) : 0

      if (stunt) {
        const remaining = (target - pitch) * stunt
        const spin = Math.max(0, rate * stunt)
        const stuntBrake = stopAuthority(stunt)
        const stopping = spin ** 2 / (2 * stuntBrake) + spin * 0.09
        // Back out early if the landing moves closer while we can still return to the
        // takeoff side of the rotation. After that the nearest upright pose is usually ahead.
        const canTurnBack = remaining - stopping > Math.PI
        const tooShort = canTurnBack && timeLeft < rotationTime(remaining, rate * stunt, drive, stuntBrake) + 0.15 * spend + impactReserve(stunt)
        if (remaining <= 0.18 || tooShort || !reachable || Math.abs(rightY) > 0.65) stunt = 0
        else {
          input.y = pedal(remaining > stopping ? stunt : -stunt)
          return true
        }
      }

      const stopPitch = pitch + rate * Math.abs(rate) / (2 * brake)
      const landingPitch = grade + TURN * Math.round((stopPitch - grade) / TURN)
      const error = landingPitch - pitch
      const wantRate = clamp(error * 3.6, Math.sqrt(2 * brake * Math.abs(error)))
      input.y = pedal(clamp((wantRate - rate) * 3.2 / gain, 1))
      return true
    },
  }
}
