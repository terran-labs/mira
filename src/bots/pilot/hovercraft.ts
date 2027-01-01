/**
 * Hovercraft pilot: drives the hovercraft by writing its InputState.
 *
 * Control signs, measured in tests/bots/pilot/signs.test.ts:
 *   input.y 0..1  thrust toward the nose, against quadratic air drag (hover.thrust,
 *                 hover.topSpeed). There is no reverse.
 *   input.x > 0   turns right: the rudders drive a yaw rate, full input is hover.turnRate.
 *   brakes        reverse thrust at the duct (hover.brakeForce), fading out below 2 m/s.
 * Sideways grip is limited (hover.grip, hover.gripLimit), so the craft can still slide.
 *
 * Steering therefore aims the nose at 2 * wanted velocity - current velocity: when the craft
 * drifts to one side of its track the nose leans the other way, so thrust cancels the drift
 * instead of the craft orbiting the point. Speed is capped by distance and by how sharp the
 * turn to the point is, so it can always turn inside the remaining distance, and it brakes
 * when it is much too fast. Inside `stopWithin` it brakes to rest and holds with small nudges.
 * Pushing into a slope it cannot climb, it backs off downhill and around, and counts
 * stuckFor so the mind can choose another route.
 */
import * as THREE from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { hoverSubMode } from '../../../shared/previewParams'
import type { InputState } from '../../core/Input'
import type { RAPIER } from '../../core/physics'
import { gravityScale, hoverBrakeForce, hoverCoastDecel, hoverDragCoefficient, hoverThrust, hoverTurnRate } from '../../vehicles/Hovercraft'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Terrain } from '../../world/Terrain'
import type { DriveGoal, NavProfile, Pilot, PilotStatus } from './types'
import { createSharkSwimPilot } from './sharkSwim'

/** Tuning, shared by every hovercraft pilot. Values a lead might put on sliders. */
export const hovercraftPilotTuning = {
  /** Heading error, radians, that asks for full steering. Smaller is sharper but twitchier. */
  fullSteerAngle: .45,
  /** Fraction of the full turn rate the speed cap assumes is available for corners. */
  cornerTurnShare: .7,
  /** Slowest speed the corner cap allows, m/s. */
  minCornerSpeed: 4,
  /** Wanted speed per metre of remaining distance when stopping, per second. */
  stopGain: .7,
  /** Brake when this many m/s faster than wanted. */
  brakeMargin: 3,
  /** Velocity error to thrust gain, per second. */
  speedGain: 1.2,
  /** Seconds without getting a metre closer before backing off. */
  stuckBackOff: 1.5,
  /** Seconds spent backing off before trying again. */
  backOffTime: 2.5,
  /** Extra seconds a retry gets to turn back toward the goal before it counts as stuck. */
  retryGrace: 3,
  /** Cruise below the surface with room to turn above the bed. */
  subDepth: 3,
  subEntryDepth: 8,
  subEntryDistance: 35,
  subExitDistance: 14,
  subCooldown: 4,
  /** Water kept between the hull and the bed while cruising under, m; and how far ahead the bed is read, s of travel. */
  seabedClearance: 2.5,
  seabedLookahead: .8,
  /** The shallowest a bot cruises under: above this it is at the surface. */
  subShallowest: 1.5,
}

/**
 * The depth to cruise at, metres under the surface: the depth wanted, but never nearer the bed than
 * `clearance`, and never shallower than the hull needs. `bottom` is the least water between the
 * surface and the bed here and a little way ahead, so a reef coming up is climbed before it arrives.
 */
export function subCruiseDepth(wanted: number, bottom: number, clearance = hovercraftPilotTuning.seabedClearance, shallowest = hovercraftPilotTuning.subShallowest): number {
  if (!Number.isFinite(bottom)) return 0
  return Math.max(0, Math.min(Math.max(0, wanted), Math.max(shallowest, bottom - clearance)))
}

const clamp = THREE.MathUtils.clamp
const DEG2RAD = Math.PI / 180
const HALF_PI = Math.PI * 0.5
/** Positive means turn right. Forward is -Z; positive rotation about +Y turns left. */
const headingError = (fx: number, fz: number, dx: number, dz: number) => Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz)

export function createHovercraftPilot(vehicle: Vehicle, terrain: Terrain, world?: RAPIER.World): Pilot {
  const profile: NavProfile = { maxGrade: .38, liquid: 'surface', flies: false, roadCost: .6, cruiseAltitude: 0 }
  const status: PilotStatus = { stuckFor: 0, airborne: false, flipped: false }
  const normal = new THREE.Vector3()
  let best = Infinity, goalX = NaN, goalZ = NaN
  let holding = false
  let wasSub = vehicle.wingsOpen, subCooldown = 0
  const swim = createSharkSwimPilot(vehicle, terrain, world)
  // Back off state. `tryBest` and `tryTime` measure the current attempt only, so a retry that
  // starts further away than the best ever distance still gets a fair try.
  let backOff = 0, backOffX = 0, backOffZ = 0, tryBest = Infinity, tryTime = 0

  function waterSurface(x: number, z: number): number {
    if (terrain.liquidKindAt?.(x, z) !== 'water') return -Infinity
    return terrain.liquidLevelAt?.(x, z) ?? terrain.liquidHeightAt?.(x, z) ?? -Infinity
  }

  function waterDepth(x: number, z: number): number {
    const s = waterSurface(x, z)
    return Number.isFinite(s) ? s - terrain.heightAt(x, z) : -Infinity
  }

  function drive(goal: DriveGoal, input: InputState, dt: number): PilotStatus {
    if (!Number.isFinite(dt) || dt < 0) dt = 0
    const tune = hovercraftPilotTuning
    const body = vehicle.body
    const pose = goal.pose
    const p = pose ? pose.pos : body.translation()
    const v = pose ? pose.linvel : body.linvel()
    const r = pose ? pose.rot : body.rotation()
    const qx = r.x, qy = r.y, qz = r.z, qw = r.w
    let subLatch = vehicle.input.special
    input.special = false; input.fire = false; input.z = 0; input.w = 0
    input.x = 0; input.y = 0; input.brakes = false
    if (
      !Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + qx + qy + qz + qw) ||
      !Number.isFinite(goal.x + goal.z + goal.speed)
    ) {
      input.brakes = true
      return status
    }
    const fwdX = -2 * (qx * qz + qw * qy), fwdZ = -(1 - 2 * (qx * qx + qy * qy))
    const upY = 1 - 2 * (qx * qx + qz * qz)
    const fLen = Math.sqrt(fwdX * fwdX + fwdZ * fwdZ) || 1
    const invFLen = 1 / fLen
    const fx = fwdX * invFLen, fz = fwdZ * invFLen
    const vx = v.x, vz = v.z
    const speedSq = vx * vx + vz * vz
    const speedNow = speedSq > 0 ? Math.sqrt(speedSq) : 0

    status.flipped = upY < .3
    status.airborne = vehicle.wheelsGrounded === 0

    if (swim.drive(goal, input, subLatch, p, v, fx, fz, status, dt)) {
      wasSub = vehicle.wingsOpen
      subCooldown = tune.subCooldown
      return status
    }

    const wrap = terrain.wrapSize
    const dx = wrap ? wrapDelta(p.x, goal.x, wrap) : goal.x - p.x
    const dz = wrap ? wrapDelta(p.z, goal.z, wrap) : goal.z - p.z
    const distSq = dx * dx + dz * dz
    const dist = distSq > 0 ? Math.sqrt(distSq) : 0
    const invDist = dist > 1e-3 ? 1 / dist : 0
    const ux = invDist > 0 ? dx * invDist : fx, uz = invDist > 0 ? dz * invDist : fz

    // Progress bookkeeping first: the back off below depends on it.
    const gdx = wrap && Number.isFinite(goalX) ? wrapDelta(goalX, goal.x, wrap) : goal.x - goalX
    const gdz = wrap && Number.isFinite(goalZ) ? wrapDelta(goalZ, goal.z, wrap) : goal.z - goalZ
    if (!(gdx * gdx + gdz * gdz <= 25)) { goalX = goal.x; goalZ = goal.z; best = dist; status.stuckFor = 0; holding = false; tryBest = dist; tryTime = 0; backOff = 0 }
    const stop = goal.stopWithin
    if (stop !== undefined) {
      // Hysteresis: settle once well inside, go back only when drifting near the edge.
      if (dist < stop * .7) holding = true
      else if (dist > stop * .95) holding = false
    } else holding = false
    // Within a few metres of a pass-through point it has arrived; that is not being stuck.
    // Closing on the goal at walking pace or better is progress even between whole metres.
    // So is swinging round to face it: there is no reverse, so a big turn comes first.
    const facingErr = headingError(fx, fz, ux, uz)
    const absFacingErr = Math.abs(facingErr)
    let surfacing = false, breaching = false
    const hint = goal.subMode
    // Daydream shares this pilot, but the player's Space latch belongs to the player.
    if (vehicle.botDriven && !vehicle.isLocal && hoverSubMode.value) {
      const sub = vehicle.wingsOpen
      subCooldown = sub === wasSub ? Math.max(0, subCooldown - dt) : tune.subCooldown
      wasSub = sub
      const throughWater = !goal.tow && stop === undefined && !status.flipped && backOff <= 0 && goal.speed > 0
      if (sub) {
        const surface = waterSurface(p.x, p.z)
        const depth = surface - p.y
        const bottomClearance = Number.isFinite(surface) ? surface - terrain.heightAt(p.x, p.z) : -Infinity
        const minDepth = tune.subDepth * 2
        // A pod hint (types.ts subMode) keeps it under as long as there is water to be under; left to
        // itself it surfaces near its goal and wherever the way ahead is shallow.
        surfacing = hint
          ? bottomClearance < tune.subShallowest + tune.seabedClearance
          : !throughWater || dist < tune.subExitDistance ||
            bottomClearance < minDepth ||
            waterDepth(p.x + dx * .5, p.z + dz * .5) < minDepth ||
            waterDepth(goal.x, goal.z) < minDepth
        // The bed here and where it will be in most of a second: a reef is climbed before it arrives.
        const ahead = waterDepth(p.x + vx * tune.seabedLookahead, p.z + vz * tune.seabedLookahead)
        const bottom = Math.min(bottomClearance, Number.isFinite(ahead) ? ahead : bottomClearance)
        const targetDepth = surfacing ? 0 : subCruiseDepth(goal.subDepth ?? tune.subDepth, bottom)
        const inAir = Number.isFinite(depth) && depth < -.65
        if (inAir && hint) input.z = 0 // Out of the water: hands off the planes, the hull follows its arc.
        else if (hint === 'breach' && !surfacing) { input.z = 1; breaching = true }
        else input.z = Number.isFinite(depth) ? clamp((depth - targetDepth) * .7 - v.y * .4, -1, 1) : 1
        if (surfacing && depth <= .75 && subCooldown === 0) {
          subLatch = !subLatch
          subCooldown = tune.subCooldown
        }
      } else if (subCooldown === 0 && throughWater && (hint === 'dive' || dist >= tune.subEntryDistance) &&
        (hint === 'dive' || absFacingErr < tune.fullSteerAngle) &&
        'canEnterSub' in vehicle && vehicle.canEnterSub) {
        const surface = waterSurface(p.x, p.z)
        const bottomClearance = Number.isFinite(surface) ? surface - terrain.heightAt(p.x, p.z) : -Infinity
        if (bottomClearance >= tune.subEntryDepth && (hint === 'dive' ||
          (waterDepth(p.x + dx * .5, p.z + dz * .5) >= tune.subEntryDepth &&
          waterDepth(goal.x, goal.z) >= tune.subEntryDepth))) {
          subLatch = !subLatch
          subCooldown = tune.subCooldown
        }
      }
      input.special = subLatch
    }
    const closingSpeed = vx * ux + vz * uz
    const closing = closingSpeed > .5 || (absFacingErr > .6 && -Math.sign(facingErr) * vehicle.state.angvel().y > .3)
    if (holding || closing || dist < best - 1 || dist < 4) { best = Math.min(best, dist); status.stuckFor = 0 }
    else status.stuckFor += dt
    if (holding || closing || dist < tryBest - 1 || dist < 4) { tryBest = Math.min(tryBest, dist); tryTime = 0 }
    else if (backOff <= 0) tryTime += dt

    if (holding) {
      // At rest inside the radius: brake off any motion, keep the heading.
      input.brakes = speedNow > .3
      return status
    }

    const scale = gravityScale(vehicle.worldGravityY)
    const invMass = 1 / vehicle.mass
    const accel = hoverThrust.value * scale * invMass
    const turnRate = hoverTurnRate.value * DEG2RAD

    if (goal.noReverse) backOff = 0
    if (backOff <= 0 && !goal.noReverse && tryTime > tune.stuckBackOff) {
      // Back off downhill and to one side of the goal, so the retry comes in on a new line.
      const n = terrain.normalAt(p.x, p.z, normal)
      let ax = n.x, az = n.z
      const lenSq = ax * ax + az * az
      if (lenSq < .0025) { ax = -ux; az = -uz } else { const invLen = 1 / Math.sqrt(lenSq); ax *= invLen; az *= invLen }
      // Pick the side of the goal line the craft already leans to; fall back to the right.
      const side = Math.sign(fx * uz - fz * ux) || 1
      backOffX = ax * .7 + uz * side * .7; backOffZ = az * .7 - ux * side * .7
      backOff = tune.backOffTime
    }

    let wantX: number, wantZ: number, wantSpeed: number
    if (backOff > 0) {
      backOff -= dt
      // The next attempt is judged from wherever it starts.
      // It cannot reverse, so it needs time to turn back toward the goal: start the clock negative.
      if (backOff <= 0) { tryBest = dist; tryTime = -tune.retryGrace }
      wantX = backOffX * 8; wantZ = backOffZ * 8
      wantSpeed = Math.sqrt(wantX * wantX + wantZ * wantZ)
    } else {
      // Speed: the goal's, capped for the stop and for the turn still to make.
      let speed = Math.max(0, surfacing ? Math.min(3, goal.speed) : goal.speed)
      if (stop !== undefined) {
        const stopDist = Math.max(0, dist - stop * .3)
        const brakeDecel = Math.max(1, hoverBrakeForce.value * scale * invMass * .7)
        speed = Math.min(speed, Math.max(1.5, Math.min(stopDist * tune.stopGain, Math.sqrt(2 * brakeDecel * stopDist))))
      }
      const turn = speedNow > 2 ? Math.abs(headingError(vx, vz, ux, uz)) : absFacingErr
      // Turning through `turn` at rate w covers an arc of radius speed / w; keep it inside dist.
      const corner = turnRate * tune.cornerTurnShare * dist / Math.max(.3, 2 * Math.sin(Math.min(turn, HALF_PI)))
      speed = Math.min(speed, Math.max(tune.minCornerSpeed, corner))
      wantX = ux * speed; wantZ = uz * speed
      wantSpeed = speed
    }

    // Aim at 2 * wanted - current: leans against drift, so thrust cancels it.
    // Slow (a stop, or the start of a turn) it simply faces the point, or the lean against
    // drift would swing the nose round while it brakes.
    const slow = wantSpeed < 3
    const aimX = slow ? ux : 2 * wantX - vx, aimZ = slow ? uz : 2 * wantZ - vz
    const err = aimX * aimX + aimZ * aimZ > .04 ? headingError(fx, fz, aimX, aimZ) : 0
    input.x = clamp(err / tune.fullSteerAngle, -1, 1)

    // Thrust along the nose toward the wanted velocity, plus drag feed forward; less when misaligned.
    const along = (wantX - vx) * fx + (wantZ - vz) * fz
    const align = Math.max(0, Math.cos(err))
    const drag = hoverDragCoefficient() * scale * wantSpeed * wantSpeed * invMass
    const coast = hoverCoastDecel(wantSpeed, scale)
    input.y = clamp(((along * tune.speedGain + drag + coast) / Math.max(1e-3, accel + coast)) * align * align, 0, 1)
    // Much too fast for what is wanted (a sharp corner or the stop): brake.
    const fastBy = closingSpeed - wantSpeed
    input.brakes = backOff <= 0 && (fastBy > tune.brakeMargin || (speedNow > wantSpeed + tune.brakeMargin && Math.abs(err) > 1.2))
    if (input.brakes) input.y = 0
    // A breach is taken at full thrust, whatever the corner cap says.
    if (breaching) { input.y = 1; input.brakes = false }
    return status
  }

  function reset(): void {
    swim.reset()
    best = Infinity; goalX = NaN; goalZ = NaN; holding = false; backOff = 0; tryBest = Infinity; tryTime = 0
    status.stuckFor = 0; status.airborne = false; status.flipped = false
  }

  return { profile, drive, reset }
}
