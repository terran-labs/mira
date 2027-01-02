/**
 * Jet pilot: flies the jet in hover mode (input.special false) by writing its InputState.
 *
 * Control signs in hover mode, measured in tests/bots/pilot/signs.test.ts:
 *   input.y > 0   pitches the nose down, so the lift vector leans forward and it accelerates
 *                 toward its nose (-Z when unturned).
 *   input.x > 0   rolls right and also yaws right: it slides to its right.
 *   input.w > 0   yaws right only. The jet sums x + w for yaw, so roll without yaw is
 *                 x = r, w = -r.
 *   input.z       lift along the craft's own up axis at 2 * weight * z. 0.5 balances weight
 *                 when level. Exactly 0 hands control to the jet's built in altitude hold,
 *                 which this pilot never does: it always writes a small positive value instead.
 *
 * The pilot is a cascade, all in world space:
 *   position error  -> wanted velocity (cruise speed, or a stopping profile near the goal)
 *   velocity error  -> wanted acceleration, plus feed forward for the jet's quadratic drag
 *   acceleration    -> wanted up vector (lean toward the acceleration) and lift (input.z)
 *   attitude error  -> torque, converted to input.y and input.x through the jet's known
 *                      torque per unit input, with its self righting torque cancelled
 * Heading is controlled separately on input.w: the nose follows the wanted direction of travel.
 */
import * as THREE from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import { hoverRightingTorque, jetControlResponse, jetDrag, jetFlightThrust, jetHoverYaw, jetLift, jetStall, jetSteer } from '../../vehicles/Jet'
import { FIXED_DT } from '../../core/physics'
import type { Terrain } from '../../world/Terrain'
import { worldAtmosphere } from '../../../shared/params'
import { jetCruiseSpeed, jetTerrainClearance, jetTowClearance } from '../params'
import type { DriveGoal, NavProfile, Pilot, PilotStatus, StandingThing } from './types'

/** Tuning, shared by every jet pilot. Values a lead might put on sliders. */
export const jetPilotTuning = {
  /** Default cruise height above ground or liquid, metres (body origin). */
  cruiseAltitude: 12,
  /** Steepest lean the pilot will command, degrees. More is faster but less gentle. */
  maxTilt: 22,
  /** Horizontal acceleration available for stopping, m/s^2; shapes the arrival profile. */
  stopAccel: 1.8,
  /** Seconds of travel subtracted from the remaining distance when slowing to a stop. */
  stopLead: .8,
  /** Seconds the commanded lean takes to follow a change; higher is gentler. */
  leanTime: .35,
  /** How hard velocity error turns into acceleration, per second. */
  velocityGain: 1.1,
  /** Attitude loop natural frequency, rad/s, and damping ratio. */
  attitudeFrequency: 3,
  attitudeDamping: 1.1,
  /** Climb and sink limits, m/s, and the height error to vertical speed gain, per second. */
  maxClimb: 9,
  maxSink: 6,
  heightGain: 1.1,
  /** Seconds of travel ahead along the velocity scanned for rising ground. */
  lookAheadTime: 4,
  /**
   * Terrain avoidance along the wanted path (issue 525). The path is scanned at least this far,
   * metres, and further with speed (lookAheadTime of travel plus the stopping distance).
   */
  pathLookMin: 36,
  pathLookMax: 260,
  /** Metres the jet climbs past the height a rise needs, so it is clear of it and moves on. */
  pathMargin: 2,
  /** Speed, m/s, at which a jet drifting toward ground above it backs away. */
  backOff: 3,
  /** Steepest lean, degrees, when braking for terrain, and the speed excess, m/s, that counts as braking. */
  brakeTilt: 38,
  brakeMargin: 6,
  /** Horizontal metres kept from ground the jet cannot yet clear: it stops short and climbs. */
  terrainStandoff: 14,
  /** Fraction of maxClimb the path plan counts on, leaving the rest as margin. */
  climbPlan: .6,
  /**
   * Towing (a grappled vehicle hanging off the jet): the climb counted on is scaled by towClimb,
   * the path scanned towLookAhead times further and the speed scaled by towSpeed. The extra
   * clearance is the registry's bots.jetTowClearance.
   */
  towClimb: .5,
  towLookAhead: 1.5,
  towSpeed: .75,
  /** Forward flight: seconds of travel ahead inside which ground the track cannot climb means brake and climb, not bank. */
  flightCommitTime: 5,
  /** Forward flight: climb gradient (rise over run) counted on to clear ground ahead. */
  flightGradient: .3,
  /** Forward flight: seconds before a pull-up reaches its climb gradient. */
  flightClimbLag: .8,
  /** Forward flight: vertical acceleration counted on to pull out of a dive, in g. */
  flightPullUp: 1.2,
  /** Forward flight: the fastest turn, rad/s, the centre scan bends with. */
  maxTurnScan: .5,
  /** Seconds ahead the followed surface is read, to cancel the climb lag. */
  leadTime: .6,
  /**
   * Fastest commanded turn, rad/s, and heading error to turn rate gain, per second. Full yaw
   * input only reaches about 0.64 rad/s against the jet's hover angular drag; asking for more
   * keeps the input saturated for the whole of a big turn, which turns round fastest.
   */
  maxYawRate: 1.2,
  headingGain: 2,
  /** Forward flight (goal.special): cruise speed, m/s, and the least height above the surface. */
  flightSpeed: 40,
  flightAltitude: 30,
  /** Hand back to hover this far from the goal, metres, or sooner at speed (4 s of travel). */
  returnDistance: 150,
  /** Steepest commanded bank in forward flight, degrees, and the fastest turn, rad/s. */
  maxBank: 30,
  maxTurnRate: .4,
  /** Forward flight hands back to hover to make a turn sharper than this, degrees. */
  flightMaxTurn: 50,
  /** Forward flight: wanted climb rate per metre of height error, per second. */
  flightHeightGain: .5,
}

/** Jet torque per unit input in hover mode: terra.jet.prefab hoverSteerFactor 4 times mass. */
const STEER_PER_MASS = 4
/** Jet angular drag in hover mode, per second; the attitude loop already gets this damping. */
const HOVER_ANGULAR_DRAG = 2
/** Forward flight torque per unit input at full authority (Jet.ts: mass x jet.steer x .2 or .75 x jet.controlResponse), read live. */
const flightPitchTorque = () => 200 * jetSteer.value * .2 * jetControlResponse.value
const flightRollTorque = () => 200 * jetSteer.value * .75 * jetControlResponse.value
/** Body origin height when resting on the deployed landing gear, at the jet's design size. */
const GEAR_HEIGHT_AT_DESIGN = 1.3
const DEG = Math.PI / 180
/** Height samples along the wanted path each hover step. */
const PATH_SAMPLES = 6
/** Metres to keep above the ground along the path: the cruise floor, never less than the registry's minimum, more when towing. */
const pathClearance = (altitude: number, towing: boolean) =>
  Math.max(altitude * .6, jetTerrainClearance.value) + (towing ? jetTowClearance.value : 0)
const clamp = THREE.MathUtils.clamp
/** Air density at a height, matching Jet.ts including the planet's `world.atmosphere`. */
const densityAt = (y: number, air: number) => (y < 15240 ? THREE.MathUtils.lerp(1.225, .18756, Math.max(0, y) / 15240) : .18756) * air
const stability = new THREE.Vector3()

/** Positive means turn right. Forward is -Z; positive rotation about +Y turns left. */
function headingError(fx: number, fz: number, dx: number, dz: number): number {
  return Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz)
}

const NOTHING_STANDING: readonly StandingThing[] = []

export function createJetPilot(vehicle: Vehicle, terrain: Terrain): Pilot {
  const profile: NavProfile = {
    maxGrade: Infinity, liquid: 'ignored', flies: true, roadCost: 1, cruiseAltitude: jetPilotTuning.cruiseAltitude,
    // The arrival profile's own deceleration, read live so a lead tuning it tunes both.
    get stopAccel() { return jetPilotTuning.stopAccel },
  }
  const status: PilotStatus = { stuckFor: 0, airborne: false, flipped: false }
  // Scratch space, reused every step.
  const q = new THREE.Quaternion(), inv = new THREE.Quaternion()
  const pos = new THREE.Vector3(), vel = new THREE.Vector3(), angvel = new THREE.Vector3()
  const up = new THREE.Vector3(), forward = new THREE.Vector3(), wantUp = new THREE.Vector3()
  const error = new THREE.Vector3(), torque = new THREE.Vector3(), righting = new THREE.Vector3()
  // The jet is drawn and collides at jet.length (jetgen/size.ts): its gear height scales with it.
  const gearHeight = GEAR_HEIGHT_AT_DESIGN * ((vehicle as { size?: number }).size ?? 1)
  const inertia = new THREE.Vector3()
  const inertiaFrame = new THREE.Quaternion(), inverseInertiaFrame = new THREE.Quaternion()
  let inertiaCached = false
  let cachedMass = 0
  let cachedMaxTilt = NaN, cachedMaxTiltTan = 0
  let cachedHeading = NaN, cachedNegSinH = 0, cachedNegCosH = -1
  const stabilityTorqueFn = (vehicle as { stabilityTorque?: (out: THREE.Vector3) => THREE.Vector3 }).stabilityTorque
  const vectorPitchTorqueFn = (vehicle as { vectorPitchTorque?: () => number }).vectorPitchTorque
  // Rapier reports principal moments in their own frame, not the vehicle's XYZ axes.
  const applyInertia = (acceleration: THREE.Vector3) => acceleration.applyQuaternion(inverseInertiaFrame).multiply(inertia).applyQuaternion(inertiaFrame)
  // Progress tracking for stuckFor.
  let best = Infinity, goalX = NaN, goalZ = NaN
  let heldHeading = NaN
  let leanX = 0, leanZ = 0
  // Forward flight state. 'launch' is hover mode building speed and height before the wings open.
  let mode: 'hover' | 'launch' | 'flight' = 'hover'
  let gammaIntegral = 0
  let trackHx = NaN, trackHz = NaN, trackTurn = 0
  let escaping = false
  let climbOutY = -Infinity
  const escapeGoal: DriveGoal = { x: 0, z: 0, speed: 10 }
  const hoverGoal: DriveGoal = { x: 0, z: 0, speed: 0 }
  const fd = new THREE.Vector3(), fu = new THREE.Vector3(), fr = new THREE.Vector3(), fNose = new THREE.Vector3(), fUp = new THREE.Vector3()
  const basis = new THREE.Matrix4(), qWant = new THREE.Quaternion(), localSpin = new THREE.Vector3()

  const surface = (x: number, z: number) => {
    const rawGround = terrain.heightAt(x, z)
    const ground = Number.isFinite(rawGround) ? rawGround : 0
    const liq = terrain.liquidKindAt && !terrain.liquidKindAt(x, z) ? undefined : terrain.liquidHeightAt?.(x, z)
    return liq !== undefined && Number.isFinite(liq) && liq > ground ? liq : ground
  }
  /** What stands on the ground near the way (`DriveGoal.standing`), read by the look ahead only. */
  let standing: readonly StandingThing[] = NOTHING_STANDING
  /** How far off the place it is going to is (`DriveGoal.placeAt`). */
  let placeAt = Infinity
  /** How far on a hovering jet reads what stands there, m: no further than where it comes to rest, or than it needs to stop. */
  let readTo = Infinity
  // Still-surface lookup for high-altitude terrain clearance lookahead: skips 10-sine ocean wave math 30x/step.
  const stillSurface = (x: number, z: number, past = false) => {
    const rawGround = terrain.heightAt(x, z)
    const ground = Number.isFinite(rawGround) ? rawGround : 0
    const liq = terrain.liquidKindAt && !terrain.liquidKindAt(x, z)
      ? undefined
      : (terrain.liquidLevelAt?.(x, z) ?? terrain.liquidHeightAt?.(x, z))
    let top = liq !== undefined && Number.isFinite(liq) && liq > ground ? liq : ground
    if (past) return top
    for (let i = 0; i < standing.length; i++) {
      const o = standing[i]
      if (o.topY <= top) continue
      const dx = x - o.x, dz = z - o.z
      if (dx * dx + dz * dz < o.r * o.r) top = o.topY
    }
    return top
  }

  /**
   * The top of the tallest standing thing along (hx, hz) that it is time to climb for, gaining `gradient` metres
   * a metre on. They are known from much further off than the ground is scanned: begun in time, the climb
   * carries the jet over a base without a stop in front of it. Not for what stands past its own place: a jet
   * holding a hill beside a base would leave the hill.
   */
  function crestAhead(hx: number, hz: number, gradient: number, clearance: number): number {
    let crest = -Infinity
    // At its place already: no way ahead.
    if (hx === 0 && hz === 0) return crest
    for (let i = 0; i < standing.length; i++) {
      const o = standing[i], rise = o.topY + clearance - pos.y
      if (!o.far || rise <= 0 || o.topY <= crest) continue
      const dx = o.x - pos.x, dz = o.z - pos.z, along = dx * hx + dz * hz, aside = dx * hz - dz * hx
      const half = o.r * o.r - aside * aside
      if (half < 0) continue
      // Where the way enters and leaves the round thing. Its square would do in passing, but a jet at rest beside a wide
      // base points any way at all, and read a corner of that square as a base standing over it.
      const chord = Math.sqrt(half), enters = along - chord
      if (along + chord < 0 || enters >= placeAt) continue
      if (enters * gradient < rise * 1.5) crest = o.topY
    }
    return crest
  }

  /**
   * Height to fly at: the surface a little ahead (to cancel lag) plus the altitude, raised
   * where the ground further along the velocity would otherwise come within `floor` metres
   * before the jet could climb over it at its climb limit.
   */
  let surfaceRate = 0
  function targetHeight(altitude: number, groundHere: number): number {
    const tune = jetPilotTuning
    const here = groundHere
    const lead = tune.leadTime
    const vx = vel.x, vz = vel.z
    const speedSq = vx * vx + vz * vz
    const moving = speedSq > 0.04
    const near = moving ? stillSurface(pos.x + vx * lead, pos.z + vz * lead) : here
    let target = Math.max(here, near) + altitude
    // Surface rate of change under the jet, for feed forward on the climb.
    surfaceRate = (near - here) / lead
    if (!moving) return target
    const floor = altitude * .6
    const dtStep = tune.lookAheadTime * 0.1
    const climbRate = tune.maxClimb * .7
    const sideX = -vz * .2, sideZ = vx * .2
    // When hovering slowly (< 1.5 m/s), +/- side offsets are < 0.3 m inside a 4 m cell: sample centreline only.
    const wideScan = speedSq >= 2.25
    const stepX = vx * dtStep, stepZ = vz * dtStep
    let x = pos.x, z = pos.z, t = 0
    const readTime = readTo / Math.sqrt(speedSq)
    for (let i = 1; i <= 10; i++) {
      x += stepX; z += stepZ; t += dtStep
      const past = t > readTime
      const h = wideScan
        ? Math.max(stillSurface(x, z, past), stillSurface(x + sideX, z + sideZ, past), stillSurface(x - sideX, z - sideZ, past))
        : stillSurface(x, z, past)
      // Height needed now so that climbing at 70 percent of the limit still clears h + floor at time t.
      const need = h + floor - climbRate * t
      if (need > target) target = need
    }
    return target
  }

  function drive(goal: DriveGoal, input: InputState, dt: number): PilotStatus {
    if (!Number.isFinite(dt) || dt < 0) dt = 0
    const body = vehicle.body
    const pose = goal.pose
    const r = pose ? pose.rot : body.rotation()
    const qx = r.x, qy = r.y, qz = r.z, qw = r.w
    q.set(qx, qy, qz, qw); inv.set(-qx, -qy, -qz, qw)
    pos.copy(pose ? pose.pos : body.translation())
    vel.copy(pose ? pose.linvel : body.linvel())
    // Read into the scratch vector (Rapier's getters take a target): no new object a step.
    body.angvel(angvel)
    input.brakes = false
    input.fire = false
    if (
      !Number.isFinite(pos.x + pos.y + pos.z + vel.x + vel.y + vel.z + qx + qy + qz + qw) ||
      !Number.isFinite(goal.x + goal.z + goal.speed)
    ) {
      input.x = 0; input.y = 0; input.z = 0.5; input.w = 0; input.special = false
      return status
    }
    up.set(2 * (qx * qy - qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qw * qx))
    forward.set(-2 * (qx * qz + qw * qy), -2 * (qy * qz - qw * qx), -(1 - 2 * (qx * qx + qy * qy)))
    if (!inertiaCached) {
      inertia.copy(body.principalInertia())
      inertiaFrame.copy(body.principalInertiaLocalFrame()); inverseInertiaFrame.copy(inertiaFrame).invert()
      inertiaCached = inertia.lengthSq() > 0
    }
    if (!(cachedMass > 0)) cachedMass = body.mass()

    standing = goal.standing ?? NOTHING_STANDING
    placeAt = goal.placeAt ?? Infinity
    // The distance to stop at 2.5 m/s^2, a little less than its braking lean gives, and 10 m to spare.
    readTo = goal.rests ? Math.max(placeAt, 10 + (vel.x * vel.x + vel.z * vel.z) / 5) : Infinity
    const groundHere = surface(pos.x, pos.z)
    const height = pos.y - groundHere
    status.airborne = height > gearHeight + .4
    status.flipped = up.y < .3
    const wrap = terrain.wrapSize
    const dx = wrap ? wrapDelta(pos.x, goal.x, wrap) : goal.x - pos.x
    const dz = wrap ? wrapDelta(pos.z, goal.z, wrap) : goal.z - pos.z
    const dist = Math.sqrt(dx * dx + dz * dz)

    // Forward flight only far from the goal; hover does the take off and the arrival.
    const tune = jetPilotTuning
    const speedNow = vel.length()
    const altitude = goal.altitude ?? tune.cruiseAltitude
    // A filmed timeline's height rule (DriveGoal.heightRule) sets the height to fly at outright.
    const rule = goal.heightRule
    const flightAltitude = rule ? rule.clearance : Math.max(altitude, goal.lowPass ? jetTerrainClearance.value : tune.flightAltitude) + (goal.tow ? jetTowClearance.value : 0)
    const launchHeight = flightAltitude + (goal.lowPass ? 5 : 0)
    const keepWings = Boolean(goal.keepWings && goal.stopWithin === undefined)
    const far = keepWings || dist > Math.max(tune.returnDistance, speedNow * 4)
    let noseClearanceCached = Number.NaN
    if (!escaping && height < gearHeight * 3) {
      let needsEscape = status.flipped
      if (!needsEscape) {
        noseClearanceCached = pos.y + forward.y * gearHeight * 3 -
          surface(pos.x + forward.x * gearHeight * 3, pos.z + forward.z * gearHeight * 3)
        needsEscape = noseClearanceCached < gearHeight * .5
      }
      if (needsEscape) {
        // The negative terrain gradient points to open air even when sliding across the slope.
        const gx = surface(pos.x - 3, pos.z) - surface(pos.x + 3, pos.z)
        const gz = surface(pos.x, pos.z - 3) - surface(pos.x, pos.z + 3)
        const gradient = Math.sqrt(gx * gx + gz * gz)
        escaping = gradient > 1
        const scaleEsc = 30 / Math.max(gradient, 1)
        escapeGoal.x = pos.x + gx * scaleEsc
        escapeGoal.z = pos.z + gz * scaleEsc
        escapeGoal.altitude = flightAltitude
      }
    }
    if (escaping && height > altitude && up.y > .8) escaping = false
    // Never flip or move a human player's vehicle (AGENTS.md no-reset rule, e.g. under Daydream).
    if (escaping && status.flipped && !vehicle.isLocal) vehicle.flipUpright()
    if (pos.y >= climbOutY || !goal.special) climbOutY = -Infinity
    if (escaping || Number.isFinite(climbOutY) || !goal.special || !far) mode = 'hover'
    else if (mode === 'hover') mode = 'launch'
    else {
      // Heading error of the velocity: big turns are made in hover, where the jet turns on
      // the spot. Pitch authority in forward flight is too weak to hold a steep bank.
      const hs = Math.sqrt(vel.x * vel.x + vel.z * vel.z)
      const turn = hs > 1 && dist > 0 ? Math.abs(headingError(vel.x, vel.z, dx, dz)) : Math.PI
      const launchTurn = keepWings ? .55 : .3
      // A low tow must already clear the loaded flight floor before
      // opening the wings, or the crest scan immediately orders a climb.
      const launchFloor = goal.lowPass ? flightAltitude - 1 : flightAltitude * (keepWings ? .55 : .7)
      const maxTurnDeg = keepWings ? 115 : tune.flightMaxTurn
      const minSpeed = keepWings ? 20 : 21
      const minHeight = rule ? Math.max(gearHeight * 2, rule.clearance * .5) : keepWings ? 8 : 10
      const minUp = keepWings ? .25 : .3
      const takeoffSpeed = goal.lowPass ? (forward.y < -.12 ? Infinity : minSpeed) : 17
      if (mode === 'launch' && hs > takeoffSpeed && turn < launchTurn && height > launchFloor && up.y > .8) { mode = 'flight'; gammaIntegral = 0; trackHx = NaN; trackTurn = 0 }
      else if (mode === 'flight' && (speedNow < minSpeed || height < minHeight || up.y < minUp || turn > maxTurnDeg * DEG)) mode = 'launch'
    }
    input.special = mode === 'flight'

    if (mode === 'flight') flightControl(goal, input, dt, dist, flightAltitude, keepWings, groundHere, speedNow)
    else if (mode === 'launch') {
      // Hover flat out toward the goal and climb, so the wings open above stall speed.
      hoverGoal.x = goal.x; hoverGoal.z = goal.z; hoverGoal.speed = 30; hoverGoal.altitude = launchHeight; hoverGoal.stopWithin = undefined; hoverGoal.tow = goal.tow
      hoverGoal.heightRule = rule
      hoverGoal.lowPass = goal.lowPass
      hoverControl(hoverGoal, input, dt, dist, height, groundHere, true)
      // Unload the forward tilt before transferring lift to the wings.
      // Opening them nose down drives the loaded jet into its safety floor.
      if (goal.lowPass && Math.hypot(vel.x, vel.z) > 21 && height >= flightAltitude - 1 && forward.y < -.12) input.y = -1
    } else if (escaping) {
      const edx = escapeGoal.x - pos.x, edz = escapeGoal.z - pos.z
      hoverControl(escapeGoal, input, dt, Math.sqrt(edx * edx + edz * edz), height, groundHere)
    }
    else if (Number.isFinite(climbOutY)) {
      hoverGoal.x = pos.x; hoverGoal.z = pos.z; hoverGoal.speed = 0
      hoverGoal.altitude = climbOutY - groundHere + gearHeight
      hoverGoal.heightRule = undefined
      hoverControl(hoverGoal, input, dt, 0, height, groundHere)
    } else hoverControl(goal, input, dt, dist, height, groundHere)

    // Progress: seconds without getting a metre closer, reset when the goal moves or it arrives.
    const gdx = Number.isFinite(goalX) ? (wrap ? wrapDelta(goalX, goal.x, wrap) : goal.x - goalX) : Infinity
    const gdz = Number.isFinite(goalZ) ? (wrap ? wrapDelta(goalZ, goal.z, wrap) : goal.z - goalZ) : Infinity
    if (!Number.isFinite(goalX) || gdx * gdx + gdz * gdz > 25) { goalX = goal.x; goalZ = goal.z; best = dist; status.stuckFor = 0 }
    const arrived = goal.stopWithin !== undefined && dist <= goal.stopWithin
    let clearAhead = false
    if (!escaping && !arrived && !(dist < best - 1 || dist < 4) && status.airborne && speedNow > 2) {
      if (Number.isNaN(noseClearanceCached)) {
        noseClearanceCached = pos.y + forward.y * gearHeight * 3 -
          surface(pos.x + forward.x * gearHeight * 3, pos.z + forward.z * gearHeight * 3)
      }
      clearAhead = noseClearanceCached > gearHeight
    }
    if (!escaping && (arrived || dist < best - 1 || dist < 4 || clearAhead)) { best = Math.min(best, dist); status.stuckFor = 0 }
    else status.stuckFor += dt
    return status
  }

  /** Hover mode: the cascade described at the top of this file. */
  function hoverControl(goal: DriveGoal, input: InputState, dt: number, dist: number, height: number, groundHere: number, launching = false): void {
    const mass = cachedMass, g = 9.81
    const tune = jetPilotTuning
    const wrap = terrain.wrapSize
    const dx = wrap ? wrapDelta(pos.x, goal.x, wrap) : goal.x - pos.x
    const dz = wrap ? wrapDelta(pos.z, goal.z, wrap) : goal.z - pos.z
    const invDist = dist > 1e-3 ? 1 / dist : 0
    const ux = dx * invDist, uz = dz * invDist
    const hSpeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z)
    let speed = Math.max(0, goal.speed)
    if (goal.stopWithin !== undefined) {
      // Aim for the centre; the stopping profile brings it to rest well inside the radius.
      // Lead the distance by the speed loop's lag so it arrives slow instead of entering hot.
      const ahead = Math.max(0, dist - hSpeed * tune.stopLead)
      speed = Math.min(speed, Math.sqrt(2 * tune.stopAccel * ahead), ahead * .6)
    }
    // Terrain along the path (issue 525): the wanted direction when slow, the velocity when fast.
    // Slow so every rise on it is climbed before it is reached; a rise the jet cannot yet clear
    // stops it short, where it climbs straight up.
    const rule = goal.heightRule
    const altitude = rule ? rule.clearance : goal.altitude ?? tune.cruiseAltitude
    const towing = goal.tow === true
    const clearance = pathClearance(altitude, towing)
    let pathTarget = -Infinity
    let px = vel.x + ux * 4, pz = vel.z + uz * 4
    const pLen = Math.sqrt(px * px + pz * pz)
    if (pLen > .5) {
      px /= pLen; pz /= pLen
      const climbPlan = tune.maxClimb * tune.climbPlan * (towing ? tune.towClimb : 1)
      const brake = 9.81 * Math.tan(tune.maxTilt * DEG) * .7
      // Far enough to stop from this speed and then some; faster means further.
      const look = Math.min(tune.pathLookMax, Math.max(tune.pathLookMin, hSpeed * tune.lookAheadTime + hSpeed * hSpeed / (2 * brake)) * (towing ? tune.towLookAhead : 1))
      const standoff = tune.terrainStandoff * (towing ? 1.5 : 1)
      let prev = 0
      for (let k = 1; k <= PATH_SAMPLES; k++) {
        const f = k / PATH_SAMPLES, d = look * f * Math.sqrt(f)
        const h = stillSurface(pos.x + px * d, pos.z + pz * d, d > readTo), need = h + clearance
        const rise = need - pos.y
        // Only rising ground: a jet merely below its cruise height (taking off) climbs as it goes.
        if (rise > 0 && h > groundHere + 1) {
          // A wall may stand anywhere between the last sample and this one. The jet stops short
          // of a wall by the standoff, of a small rise by less.
          const room = Math.max(0, prev - Math.min(standoff, rise))
          // A launch run builds wing speed for a rise forward flight will climb: it is not slowed for it.
          const wingsClimb = launching && rise <= tune.flightGradient * room
          // Slow enough to climb it in time and, for a wall, to stop short of it.
          let cap = room <= 0 ? 0 : wingsClimb ? speed : climbPlan * room / rise
          if (rise > standoff && cap > 0) cap = Math.min(cap, Math.sqrt(2 * brake * room))
          if (cap < speed) speed = cap
          // Height wanted now: the rise, less what the planned climb gains before it is reached
          // (all of it once the jet is stopped short of it), plus a margin so the climb ends above it.
          const want = need + tune.pathMargin - climbPlan * room / Math.max(speed, 1)
          if (want > pathTarget) pathTarget = want
        }
        prev = d
      }
      if (towing) speed *= tune.towSpeed
    }
    // Shedding a lot of speed for terrain: lean harder than cruising allows to stop in time.
    let braking = hSpeed - speed > tune.brakeMargin
    let vxWant = ux * speed, vzWant = uz * speed
    // Drifting toward ground above the jet (a swinging load, a gust of momentum): stop closing
    // on it and back off, since a jet that cannot climb fast enough can still stop.
    if (hSpeed > 1.5) {
      const invH = 1 / hSpeed, hx = vel.x * invH, hz = vel.z * invH
      const near = Math.max(hSpeed, 4)
      const top = Math.max(stillSurface(pos.x + hx * near, pos.z + hz * near), stillSurface(pos.x + hx * near * 2, pos.z + hz * near * 2))
      if (top + clearance * .5 > pos.y) {
        const closing = vxWant * hx + vzWant * hz
        const shed = Math.max(0, closing) + tune.backOff
        vxWant -= hx * shed; vzWant -= hz * shed
        braking = true
      }
    }
    const recovering = up.y < .6
    // On the ground (or nearly), climb first: leaning on the gear just scrapes.
    const aheadSurface = surface(pos.x + ux * 8, pos.z + uz * 8)
    const minClear = height < pos.y - aheadSurface ? height : pos.y - aheadSurface
    const lowFactor = clamp((minClear - gearHeight - 1) * 0.4, 0, 1)
    let ax = (vxWant - vel.x) * tune.velocityGain, az = (vzWant - vel.z) * tune.velocityGain
    // Jet hover drag scales velocity by (1 - k |v| dt); feed forward the same to hold speed.
    const dragK = .01 * hSpeed
    ax += dragK * vel.x; az += dragK * vel.z
    if (tune.maxTilt !== cachedMaxTilt) {
      cachedMaxTilt = tune.maxTilt
      cachedMaxTiltTan = Math.tan(cachedMaxTilt * DEG)
    }
    // A normal 22 degree hover lean balances drag below winged flight speed.
    const launchTilt = launching && goal.lowPass ? Math.tan(32 * DEG) : cachedMaxTiltTan
    const maxTiltTan = braking && tune.brakeTilt > tune.maxTilt ? Math.tan(tune.brakeTilt * DEG) : launchTilt
    const aMax = g * maxTiltTan * (recovering ? 0 : lowFactor)
    const aSq = ax * ax + az * az
    if (aSq > aMax * aMax) { const s = aMax / Math.max(Math.sqrt(aSq), 1e-6); ax *= s; az *= s }
    // Ease the commanded lean in and out so the craft never snaps between attitudes.
    const ease = Math.min(1, dt / tune.leanTime)
    leanX += (ax - leanX) * ease; leanZ += (az - leanZ) * ease
    ax = leanX; az = leanZ

    // Vertical plan: hold altitude above the highest surface ahead.
    const target = rule?.floor === 'below' ? groundHere + rule.clearance : Math.max(targetHeight(altitude, groundHere), aheadSurface + altitude * .6, pathTarget, crestAhead(ux, uz, tune.maxClimb * tune.climbPlan / Math.max(hSpeed, 8), clearance) + clearance)
    let vyWant = clamp((target - pos.y) * tune.heightGain + clamp(surfaceRate, -tune.maxSink, tune.maxClimb), -tune.maxSink, tune.maxClimb)
    // Never sink fast near the surface.
    if (height < 5) vyWant = Math.max(vyWant, -1)
    const ay = clamp((vyWant - vel.y) * 2.5, -6, 9)

    // Wanted up vector leans toward the horizontal acceleration.
    const vertical = g + Math.max(ay, -g * .5)
    // Bound the actual attitude during descent too, when less vertical thrust is wanted.
    const leanSq = ax * ax + az * az, maxTiltAccel = vertical * maxTiltTan
    const tiltScale = leanSq > maxTiltAccel * maxTiltAccel ? maxTiltAccel / Math.max(Math.sqrt(leanSq), 1e-6) : 1
    wantUp.set(ax * tiltScale, vertical, az * tiltScale).normalize()
    // Lift: enough along the current up to produce the wanted vertical acceleration.
    const lift = (g + ay) / (2 * g * Math.max(up.y, .35))
    input.z = up.y > .2 ? clamp(lift, .001, 1) : .001

    // Attitude: rotate up toward wantUp. Error as axis times angle, world space.
    error.crossVectors(up, wantUp)
    const sin = error.length(), cos = up.dot(wantUp)
    const angle = Math.atan2(sin, cos)
    if (sin > 1e-6) error.multiplyScalar(angle / sin)
    else if (cos < 0) error.copy(forward).multiplyScalar(Math.PI)
    else error.set(0, 0, 0)
    const wn = tune.attitudeFrequency, kp = wn * wn, kd = Math.max(0, 2 * tune.attitudeDamping * wn - HOVER_ANGULAR_DRAG)
    // Wanted angular acceleration (world), tilt axes only; yaw is handled below.
    torque.copy(error).multiplyScalar(kp).addScaledVector(angvel, -kd)
    // Cancel the jet's own self righting torque, which pulls up toward world up.
    hoverRightingTorque(up, mass, righting)
    torque.applyQuaternion(inv)
    righting.applyQuaternion(inv)
    const authority = Math.max(1e-6, mass * STEER_PER_MASS)

    // Heading: face the wanted direction of travel; hold the last heading when nearly still.
    const wantSpeedSq = vxWant * vxWant + vzWant * vzWant
    const fLenSq = forward.x * forward.x + forward.z * forward.z
    let yawRate = 0
    if (fLenSq > .04) {
      const invFLen = 1 / Math.sqrt(fLenSq)
      const fx = forward.x * invFLen, fz = forward.z * invFLen
      // Near a stop point the wanted velocity can swing round; keep the heading it arrived with.
      const settling = goal.stopWithin !== undefined && dist < goal.stopWithin + 12
      if (wantSpeedSq > 4 && lowFactor > .5 && !recovering && !settling) heldHeading = Math.atan2(-vxWant, -vzWant)
      else if (Number.isNaN(heldHeading)) heldHeading = Math.atan2(-fx, -fz)
      if (heldHeading !== cachedHeading) {
        cachedHeading = heldHeading
        cachedNegSinH = -Math.sin(heldHeading)
        cachedNegCosH = -Math.cos(heldHeading)
      }
      const err = headingError(fx, fz, cachedNegSinH, cachedNegCosH)
      // Positive error turns right, which is a negative rotation about +Y.
      // A hard yaw while tilted consumes the same coupled controls that level the hull.
      // Give the attitude loop priority before a sharp turn can roll a hovering jet over.
      const yawLimit = tune.maxYawRate * clamp((up.y - .6) / .35, 0, 1)
      yawRate = -clamp(err * tune.headingGain, -yawLimit, yawLimit)
    }
    // Spin about the craft's own up axis.
    const localYawRate = angvel.dot(up)
    // Assemble all three acceleration axes before applying inertia: this hull's
    // principal frame couples yaw and roll. Subtract the vehicle's righting torque
    // afterward, in the same body-local frame as the control torques.
    torque.y = (yawRate - localYawRate) * 6
    applyInertia(torque).sub(righting)
    const yawAuthority = Math.max(1e-6, mass * jetHoverYaw.value)
    const x = clamp(-torque.z / authority, -1, 1)
    const sum = clamp(-torque.y / yawAuthority, -1, 1)
    input.x = x
    input.y = clamp(-torque.x / authority, -1, 1)
    input.w = clamp(sum - x, -1, 1)
  }

  /**
   * Forward flight (wings, input.special true). Bank to turn, angle of attack for lift and
   * climb, throttle for speed. The wanted attitude is built as a full orientation: nose along
   * the wanted flight path raised by the angle of attack, up tilted by the bank.
   */
  function flightControl(goal: DriveGoal, input: InputState, dt: number, dist: number, altitude: number, keepWings: boolean, groundHere: number, speedNow: number): void {
    const tune = jetPilotTuning, g = 9.81, mass = cachedMass
    const speed = Math.max(speedNow, 1)
    const hs = Math.max(Math.sqrt(vel.x * vel.x + vel.z * vel.z), .1), invHs = 1 / hs, hx = vel.x * invHs, hz = vel.z * invHs
    // Sample the current track and two escape headings through the next crest.
    const flankSin = Math.SQRT1_2, flankCos = Math.SQRT1_2
    const lx = hx * flankCos + hz * flankSin, lz = -hx * flankSin + hz * flankCos
    const rx = hx * flankCos - hz * flankSin, rz = hx * flankSin + hz * flankCos
    let centerPeak = groundHere, leftPeak = centerPeak, rightPeak = centerPeak
    const rule = goal.heightRule, below = rule?.floor === 'below'
    // Under a `below` height rule only the ground beneath counts: no crest scan, no climb out.
    const samples = below ? 0 : keepWings ? 12 : 10
    const towing = goal.tow === true
    // Half a second of travel between samples, further when towing: faster sees further.
    const spacing = speed * .5 * (towing ? tune.towLookAhead : 1), gearHeight2 = gearHeight * 2
    // Climb gradient the jet can hold, lower under a towed load, and the distance it needs to
    // bank onto a flank heading: ground inside it that the track cannot climb is not avoidable
    // by turning, so the jet brakes into hover and climbs (issue 525).
    const gradient = tune.flightGradient * (towing ? tune.towClimb : 1)
    const commit = speed * tune.flightCommitTime
    // Height the track can reach by each sample: a dive must first be pulled out of (losing
    // height while it is), then the climb holds the gradient; the ground must stay the terrain
    // clearance below it, more with a load hanging underneath.
    const sink = Math.max(0, -vel.y)
    // A climb already under way needs less of the lag before it holds the gradient.
    const pullOut = tune.flightClimbLag * clamp(1 - vel.y / (gradient * speed), 0, 1) + sink / (g * tune.flightPullUp)
    const lag = speed * pullOut, drop = sink * pullOut * .5
    const margin = Math.max(gearHeight2, jetTerrainClearance.value) + (towing ? jetTowClearance.value : 0)
    // The flank the jet is about to turn into: a turn sweeps the track across it.
    const invDistF = 1 / Math.max(dist, 1e-3)
    const wrap = terrain.wrapSize
    const gdx = wrap ? wrapDelta(pos.x, goal.x, wrap) : goal.x - pos.x
    const gdz = wrap ? wrapDelta(pos.z, goal.z, wrap) : goal.z - pos.z
    let ux = gdx * invDistF, uz = gdz * invDistF
    const goalTurn = headingError(hx, hz, ux, uz)
    const turning = Math.abs(goalTurn) > .2
    let turnBlocked = false
    // The centre track follows the current turn, so a turn already under way is scanned where it goes.
    // Turn rate of the track itself, from the last step's heading (positive turns left).
    if (Number.isFinite(trackHx)) trackTurn += ((trackHz * hx - trackHx * hz) / Math.max(dt, 1e-3) - trackTurn) * Math.min(1, dt / .25)
    trackHx = hx; trackHz = hz
    const turnStep = clamp(trackTurn, -tune.maxTurnScan, tune.maxTurnScan) * spacing / speed
    const turnCos = Math.cos(turnStep), turnSin = Math.sin(turnStep)
    let cx = pos.x, cz = pos.z, ax = hx, az = hz
    for (let i = 1; i <= samples; i++) {
      const scan = spacing * i
      const nx = ax * turnCos + az * turnSin
      az = -ax * turnSin + az * turnCos; ax = nx
      cx += ax * spacing; cz += az * spacing
      centerPeak = Math.max(centerPeak, stillSurface(cx, cz))
      leftPeak = Math.max(leftPeak, stillSurface(pos.x + lx * scan, pos.z + lz * scan))
      rightPeak = Math.max(rightPeak, stillSurface(pos.x + rx * scan, pos.z + rz * scan))
      const reach = pos.y - drop + Math.max(0, scan - lag) * gradient - margin
      if (scan <= commit) {
        if (centerPeak > reach) {
          climbOutY = centerPeak + altitude
          break
        }
        if (turning && (goalTurn > 0 ? rightPeak : leftPeak) > reach) turnBlocked = true
      }
      // All three paths exceed the available climb gradient. Brake in hover until above the crest.
      const lowestCrest = Math.min(centerPeak, leftPeak, rightPeak)
      if (lowestCrest > reach) {
        climbOutY = lowestCrest + altitude
        break
      }
    }
    // A valley wall on an unused escape heading is not a ridge across the
    // tow path. Keep the climb and turn guards above, follow the actual bank.
    const ground = goal.lowPass ? centerPeak : Math.max(centerPeak, leftPeak, rightPeak)
    // Hold the heading while the side it would turn toward is too high: climb first, turn after.
    if (turnBlocked) { ux = hx; uz = hz }
    if (!below && centerPeak - Math.min(leftPeak, rightPeak) > 8 && centerPeak - pos.y > -10) {
      const clearLeft = leftPeak <= rightPeak
      ux = clearLeft ? lx : rx
      uz = clearLeft ? lz : rz
    }
    let peerClimbBias = 0
    if (goal.avoidPeers?.length) {
      const peers = goal.avoidPeers
      let avoided = false
      for (let pi = 0; pi < peers.length; pi++) {
        const peer = peers[pi]
        const px = wrap ? wrapDelta(peer.x, pos.x, wrap) : pos.x - peer.x
        const py = pos.y - peer.y
        const pz = wrap ? wrapDelta(peer.z, pos.z, wrap) : pos.z - peer.z
        const d3Sq = px * px + py * py + pz * pz
        if (d3Sq > .01 && d3Sq < 576) {
          avoided = true
          const d3 = Math.sqrt(d3Sq)
          const wSep = (24 - d3) * (1 / 24)
          const invHl = 1 / (Math.sqrt(px * px + pz * pz) || 1)
          ux += px * invHl * wSep * .85
          uz += pz * invHl * wSep * .85
          peerClimbBias += (py >= 0 ? 1 : -1) * wSep * 8
        }
      }
      if (avoided) {
        const invUl = 1 / (Math.sqrt(ux * ux + uz * uz) || 1)
        ux *= invUl; uz *= invUl
      }
    }
    const gamma = Math.asin(clamp(vel.y / speed, -1, 1))
    const floorY = rule ? ground + rule.clearance : ground + (goal.targetAltitudeY !== undefined ? Math.max(14, altitude * .5) : altitude)
    const wantY = Math.max(floorY, goal.targetAltitudeY ?? floorY, crestAhead(hx, hz, gradient, altitude) + altitude) + peerClimbBias
    const gammaWant = clamp((wantY - pos.y) * tune.flightHeightGain / speed, -.25, .35)
    const gammaError = gammaWant - gamma
    gammaIntegral = clamp(gammaIntegral + gammaError * dt * .5, -.1, .1)
    // Turn: bank for a turn rate proportional to the heading error of the velocity.
    const err = headingError(hx, hz, ux, uz)
    const maxTurn = keepWings ? .65 : tune.maxTurnRate
    const maxBank = keepWings ? 45 : tune.maxBank
    const turnRate = clamp(err * (keepWings ? .85 : .6), -maxTurn, maxTurn)
    const bank = clamp(Math.atan(speed * turnRate / g), -maxBank * DEG, maxBank * DEG)
    // Single atmosphere read shared across lift, stall speed, and air density.
    const airRaw = worldAtmosphere.value
    const air = Math.max(0, airRaw)
    const liftK = Math.max(1e-6, jetLift.value * 1.225 * Math.max(0.15, airRaw) * 15)
    // Angle of attack that carries the weight in this bank, plus the climb correction.
    const need = Math.asin(Math.min(.3, mass * g / Math.max(1e-6, Math.cos(bank) * liftK * speed * speed)))
    const alpha = clamp(need + gammaError * .8 + gammaIntegral, -.1, .3)
    // Wanted flight path, its unbanked up and right, then bank and angle of attack.
    const cosGamma = Math.cos(gammaWant), sinGamma = Math.sin(gammaWant), cosBank = Math.cos(bank), cosAlpha = Math.cos(alpha), sinAlpha = Math.sin(alpha)
    fd.set(hx * cosGamma, sinGamma, hz * cosGamma)
    fu.set(0, 1, 0).addScaledVector(fd, -fd.y).normalize()
    fr.crossVectors(fd, fu)
    fUp.copy(fu).multiplyScalar(cosBank).addScaledVector(fr, Math.sin(bank))
    fNose.copy(fd).multiplyScalar(cosAlpha).addScaledVector(fUp, sinAlpha)
    fUp.multiplyScalar(cosAlpha).addScaledVector(fd, -sinAlpha)
    fr.crossVectors(fNose, fUp)
    basis.makeBasis(fr, fUp, fd.copy(fNose).negate())
    qWant.setFromRotationMatrix(basis)
    // Orientation error in the craft's own frame, as axis times angle (small angle form).
    const e = qWant.premultiply(inv)
    if (e.w < 0) { e.x = -e.x; e.y = -e.y; e.z = -e.z; e.w = -e.w }
    localSpin.copy(angvel).applyQuaternion(inv)
    const effStall = Math.max(1e-3, air > 1 ? jetStall.value / Math.sqrt(air) : jetStall.value)
    const rho = densityAt(pos.y, air)
    const airFactor = Math.max(0.25, rho / 1.225)
    const authority = clamp((speed / effStall) * .7, .05, 1) * airFactor
    // Local torque from inputs (Jet.ts flight): x axis -y * pitch torque, z axis -x * roll torque.
    torque.set(2 * e.x * 3 - localSpin.x * 1.5, 0, 2 * e.z * 5 - localSpin.z * 1.5)
    applyInertia(torque)
    // The jet's own stability (weathervane, damping, levelling) acts as well: ask only for the rest.
    if (stabilityTorqueFn) torque.sub(stabilityTorqueFn.call(vehicle, stability))
    // Thrust vectoring adds pitch torque in proportion to the throttle (Jet.vectorPitchTorque).
    const vectored = vectorPitchTorqueFn ? vectorPitchTorqueFn.call(vehicle) : 0
    input.y = clamp(-torque.x / Math.max(1e-6, flightPitchTorque() * authority + vectored), -1, 1)
    input.x = clamp(-torque.z / Math.max(1e-6, flightRollTorque() * authority), -1, 1)
    // Yaw only through thrust vectoring: a little, to keep the nose on the flight path.
    input.w = clamp(-(2 * e.y - localSpin.y) * 2, -1, 1)
    const defaultCruise = keepWings ? Math.max(goal.speed, jetCruiseSpeed.value) : Math.max(goal.speed, tune.flightSpeed)
    let cruise = goal.matchSpeed !== undefined ? clamp(goal.matchSpeed, 24, 95) : defaultCruise
    if (goal.tow) cruise = Math.max(24, cruise * tune.towSpeed)
    // Feed forward the throttle that holds this speed against the jet's drag (Jet.ts: a velocity
    // change of -v * drag * density every step, against thrust of flightThrust * 2g * .99).
    const hold = speed * jetDrag.value * rho / FIXED_DT / Math.max(1e-6, jetFlightThrust.value * 2 * g * .99)
    input.z = clamp(hold + (cruise - speed) * .08 + .5 * sinGamma, .02, 1)
  }

  function reset(): void {
    best = Infinity; goalX = NaN; goalZ = NaN; heldHeading = NaN; leanX = 0; leanZ = 0; mode = 'hover'; gammaIntegral = 0
    trackHx = NaN; trackHz = NaN; trackTurn = 0
    escaping = false
    climbOutY = -Infinity
    status.stuckFor = 0; status.airborne = false; status.flipped = false
  }

  return { profile, drive, reset }
}
