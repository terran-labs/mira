import { MathUtils, Vector3 } from 'three/webgpu'
import * as hover from '../../../shared/hoverSubParams'
import * as jet from '../../../shared/jetSubParams'
import type { RAPIER } from '../../core/physics'
import type { InputState } from '../../core/Input'
import { HULL_CELLS, HULL_VOLUME, LIFT_SURFACES, PLANE_PITCH_POWER, attackAngle, implicitDampingScale, normalForce, planeCommand, swellFlow, type NormalForce } from './hullFluid'
import { waterWaveLength } from '../../world/water/params'
import type { Terrain } from '../../world/Terrain'

const DEG2RAD = MathUtils.DEG2RAD
export const JET_WATERLINE = .5

/**
 * The flight computer's per-step limits (#716), measured on the sub at depth with calm water by
 * raising each until the planes chattered every step: the proportional term's push (gearing times
 * plane power times step squared) at about 0.6 to 0.75 with no lead; the lead term's (gearing
 * times lead times power times step) at about 2 to 3. `hover.sub.planeLoop` takes a share of them.
 */
const PLANE_STEP_LIMIT_P = .6
const PLANE_STEP_LIMIT_D = 2

export interface SubConfig {
  controls: Pick<typeof jet, 'thrust' | 'grip' | 'topSpeed' | 'ballast' | 'pitch' | 'bank' | 'yaw'>
  waterline: number
  attitudeP: number
  attitudeD: number
  yawP: number
  verticalDamping: number
}
export const jetSubConfig: SubConfig = { controls: jet, waterline: JET_WATERLINE, attitudeP: 9, attitudeD: 4.5, yawP: 3.5, verticalDamping: .8 }

/** `y`, when given, is the hull's height: inside a seabed dome's air pocket the surface is the moonpool's. */
export function waterSurface(terrain: Terrain, x: number, z: number, y?: number): number {
  return terrain.liquidKindAt?.(x, z) === 'water' ? terrain.liquidHeightAt?.(x, z, y) ?? -Infinity : -Infinity
}

/** Sample first contact along the gravity arc. Dry land and lava both stop the prediction. */
export function headsIntoWater(terrain: Terrain, position: RAPIER.Vector, velocity: RAPIER.Vector, gravityY: number): boolean {
  const duration = hover.lookahead.value
  const steps = Math.ceil(duration * 40)
  const dtStep = duration / steps
  const halfG = gravityY * 0.5
  const py = position.y
  const vx = velocity.x, vy = velocity.y, vz = velocity.z
  const stepX = vx * dtStep, stepZ = vz * dtStep
  const liquidKindAt = terrain.liquidKindAt
  const liquidLevel = terrain.liquidLevelAt ?? terrain.liquidHeightAt
  let x = position.x, z = position.z, t = 0
  for (let i = 0; i <= steps; i++, x += stepX, z += stepZ, t += dtStep) {
    const y = py + (vy + halfG * t) * t
    const ground = terrain.supportBelow?.(x, y, z) ?? terrain.heightAt(x, z)
    const kind = liquidKindAt?.call(terrain, x, z)
    if (y <= ground && kind !== 'water') return false
    const surface = kind && liquidLevel ? liquidLevel.call(terrain, x, z, y) : -Infinity
    if (y <= (surface > ground ? surface : ground)) return kind === 'water' && surface > ground
  }
  return false
}

export class SubPhysics {
  private readonly force = new Vector3()
  private readonly torque = new Vector3()
  private readonly invWaterlineSpan: number

  constructor(private readonly config: SubConfig) {
    this.invWaterlineSpan = 1 / (2 * config.waterline)
  }

  apply(body: RAPIER.RigidBody, input: InputState, depth: number, gravity: number, mass: number,
    inertia: Vector3, forward: Vector3, right: Vector3, up: Vector3, velocity: RAPIER.Vector, spin: RAPIER.Vector): void {
    if (
      !Number.isFinite(depth + gravity + mass) || !(mass > 0) ||
      !Number.isFinite(velocity.x + velocity.y + velocity.z + spin.x + spin.y + spin.z)
    ) {
      return
    }
    // Smoothly release hydrodynamic forces as the hull clears the water. Rapier carries
    // the remaining momentum through the breach and back into the water.
    const { controls, waterline, attitudeP, attitudeD, yawP, verticalDamping } = this.config
    let wet: number
    if (depth >= waterline) {
      wet = 1
    } else if (depth <= -waterline) {
      wet = 0
    } else {
      const tw = (depth + waterline) * this.invWaterlineSpan
      wet = tw * tw * (3 - 2 * tw)
    }
    if (wet <= 0) return

    const trim = input.z < -1 ? -1 : input.z > 1 ? 1 : input.z
    const steer = input.x < -1 ? -1 : input.x > 1 ? 1 : input.x
    const fx = forward.x, fy = forward.y, fz = forward.z
    const rx = right.x, ry = right.y, rz = right.z
    const ux = up.x, uy = up.y, uz = up.z
    const vx = velocity.x, vy = velocity.y, vz = velocity.z
    const speed = vx * fx + vy * fy + vz * fz
    const throttle = input.brakes ? 0 : (input.y < -.4 ? -.4 : input.y > 1 ? 1 : input.y)
    const thrustVal = controls.thrust.value
    const gripVal = controls.grip.value
    const topVal = Math.max(1e-3, controls.topSpeed.value)
    const drive = thrustVal * throttle
    const axialDrag = thrustVal * speed * (speed < 0 ? -speed : speed) / (topVal * topVal)
    const braking = input.brakes ? speed * gripVal : 0
    const fwdK = drive - axialDrag - braking
    const rightK = -(vx * rx + vy * ry + vz * rz) * gripVal
    const upK = -(vx * ux + vy * uy + vz * uz) * gripVal
    const wetMass = wet * mass
    const force = this.force
    force.x = (fx * fwdK + rx * rightK + ux * upK) * wetMass
    force.y = (fy * fwdK + ry * rightK + uy * upK + gravity * (1 + trim * controls.ballast.value) - vy * verticalDamping) * wetMass
    force.z = (fz * fwdK + rz * rightK + uz * upK) * wetMass
    // Negative ballast can start a dive while the hull is still riding on its hover cushion.
    if (Number.isFinite(force.x + force.y + force.z)) body.addForce(force, true)

    const targetPitch = trim === 0 ? 0 : Math.sin(trim * controls.pitch.value * DEG2RAD)
    const bankRaw = -steer * .65 + input.w
    const bankInput = bankRaw < -1 ? -1 : bankRaw > 1 ? 1 : bankRaw
    const targetBank = bankInput === 0 ? 0 : Math.sin(bankInput * controls.bank.value * DEG2RAD)
    const yawRate = -steer * controls.yaw.value * DEG2RAD
    const sx = spin.x, sy = spin.y, sz = spin.z
    const pitchK = ((targetPitch - fy) * attitudeP - (sx * rx + sy * ry + sz * rz) * attitudeD) * inertia.x * wet
    const yawK = (yawRate - (sx * ux + sy * uy + sz * uz)) * yawP * inertia.y * wet
    const rollK = ((ry - targetBank) * attitudeP - (sx * fx + sy * fy + sz * fz) * attitudeD) * inertia.z * wet
    const torque = this.torque
    torque.x = rx * pitchK + ux * yawK + fx * rollK
    torque.y = ry * pitchK + uy * yawK + fy * rollK
    torque.z = rz * pitchK + uz * yawK + fz * rollK
    if (Number.isFinite(torque.x + torque.y + torque.z)) body.addTorque(torque, true)
  }
}

// The sealed hull's displacement cells and their volume centroid (src/vehicles/hover/hullFluid.ts).
// Buoyancy arms are trimmed by the centroid so a fully submerged, level hull floats level (#676):
// the craft's trim tanks keep its centre of mass under its centre of buoyancy. A hull only partly
// in the water feels the real couple of whichever cells are wet.
const hullCells = HULL_CELLS
const hullVolume = HULL_VOLUME
const hullCenterY = hullCells.reduce((sum, cell) => sum + cell.y * cell.volume, 0) / hullVolume
const hullCenterZ = hullCells.reduce((sum, cell) => sum + cell.z * cell.volume, 0) / hullVolume

/** Water's own motion at a point, m/s and m/s^2: slow swell plus the waves' orbit at depth. */
interface WaterMotion { x: number; y: number; z: number; ax: number; ay: number; az: number }

/**
 * The submarine Hovercraft in water and air (#565, #676, #703, #716).
 *
 * Forces, all from the hull and its planes:
 *  - Buoyancy of each wet cell balances its share of the weight; blown or flooded ballast adds
 *    or removes displacement spread over the hull's volume, so it acts only where the hull is wet.
 *    The tanks take `hover.sub.ballastTime` to blow or flood, so rise and sink ease in and out.
 *  - Water drag along the hull (top speed against thrust), more of it off the throttle so the
 *    craft stops, sideways grip and heave drag, each against the water's own motion.
 *  - The hull fluid model (hullFluid.ts): lift and crossflow on every cell and plane, in water
 *    where wet and in air where dry. The flight computer gears the planes against the angle of
 *    attack, so the nose follows the path: level at rest, along the path under way and in flight.
 *  - The keel rights the hull toward level in proportion to how much of it is wet.
 *  - Duct thrust through the centre of mass while the duct is wet, spooling up and down.
 * Nothing sets a pitch angle or a pitch rate. Through a breach and in the air nothing acts but
 * gravity, the fluids and the planes.
 */
export class HoverSubPhysics {
  private readonly point = new Vector3()
  private readonly arm = new Vector3()
  private readonly flow = new Vector3()
  private readonly force = new Vector3()
  private readonly torque = new Vector3()
  private readonly moment = new Vector3()
  private readonly total = new Vector3()
  private readonly lift: NormalForce = { n: 0, k: 0 }
  private readonly liftRest: NormalForce = { n: 0, k: 0 }
  private readonly water: WaterMotion = { x: 0, y: 0, z: 0, ax: 0, ay: 0, az: 0 }
  private readonly cellImmersed = new Float32Array(hullCells.length)
  private readonly cellPointX = new Float32Array(hullCells.length)
  private readonly cellPointY = new Float32Array(hullCells.length)
  private readonly cellPointZ = new Float32Array(hullCells.length)
  private readonly cellDepth = new Float32Array(hullCells.length)
  /** Ballast tanks, two stages of filling: -1 flooded (sink) to 1 blown (rise). */
  private tankFill = 0
  private tank = 0
  /** Drive spool, -0.4 to 1. */
  private drive = 0
  private alphaPrev = NaN
  private alphaRate = 0
  /** Stern plane deflection, radians (bow planes turn the opposite way). */
  planeDeflection = 0
  /** True while the planes sit at their limit: out of authority. */
  planeSaturated = false
  /** The planes' push per step at full gearing over its limit (gain scheduling, #716); over 1 it would chatter. */
  planeDemand = 0
  /** Share of the hull's volume in the water, 0 to 1, from the last step. */
  wet = 0
  private comX = 0
  private clock = 0
  private comZ = 0

  /** Settle tanks, spool and planes, for a fresh entry into sub mode or a reset. */
  reset(): void {
    this.tankFill = this.tank = this.drive = 0
    this.alphaPrev = NaN
    this.alphaRate = 0
    this.planeDeflection = 0
    this.planeSaturated = false
  }

  /** The water's motion at (x, z), `depth` metres below its surface. */
  private waterMotion(terrain: Terrain, x: number, z: number, depth: number, t: number, out: WaterMotion): WaterMotion {
    // The swell is sampled about the hull's own centre: its differences across the hull rock it,
    // but a craft riding it never rectifies them into a drift off station (owner, #716).
    swellFlow(x - this.comX, z - this.comZ, t, hover.swell.value, hover.swellPeriod.value, hover.swellLength.value, out)
    // The surface waves' orbit dies away with depth as e^(-k depth).
    const surfaceRise = terrain.liquidVerticalSpeedAt?.(x, z) ?? 0
    const waveLen = waterWaveLength.value
    if (Number.isFinite(surfaceRise) && surfaceRise !== 0 && waveLen > 1e-3) {
      out.y += surfaceRise * Math.exp(-2 * Math.PI / waveLen * Math.max(0, depth))
    }
    return out
  }

  apply(body: RAPIER.RigidBody, input: InputState, terrain: Terrain, position: RAPIER.Vector, gravity: number,
    mass: number, inertia: Vector3, forward: Vector3, right: Vector3, up: Vector3,
    velocity: Vector3, spin: Vector3, duct: Vector3, dt: number): void {
    if (
      !(mass > 0 && Number.isFinite(mass)) || !Number.isFinite(gravity) ||
      !Number.isFinite(position.x + position.y + position.z + velocity.x + velocity.y + velocity.z + spin.x + spin.y + spin.z)
    ) {
      return
    }
    const { point, arm, flow, force, torque, moment, total, lift, liftRest, water, cellImmersed, cellPointX, cellPointY, cellPointZ, cellDepth } = this
    const com = body.worldCom()
    this.comX = com.x; this.comZ = com.z
    const step = dt > 0 && Number.isFinite(dt) ? dt : 0
    const steer = Number.isFinite(input.x) ? MathUtils.clamp(input.x, -1, 1) : 0
    const bank = Number.isFinite(input.w) ? MathUtils.clamp(-steer * .65 + input.w, -1, 1) : MathUtils.clamp(-steer * .65, -1, 1)
    const bankShift = bank * hover.bank.value * DEG2RAD
    const grip = hover.grip.value
    const topSpeed = Math.max(1e-3, hover.topSpeed.value)
    const axial = hover.thrust.value / (topSpeed * topSpeed)
    // The swell runs on the craft's own physics clock, so it never stalls into a steady current.
    this.clock += step
    const t = this.clock
    const hullLift = hover.hullLift.value

    // Ballast tanks: two filling stages, so the force eases in and out with no step (#716).
    const trimIn = MathUtils.clamp(input.z, -1, 1)
    const tau = hover.ballastTime.value * .5
    if (tau > 0) {
      const a = 1 - Math.exp(-step / tau)
      this.tankFill += (trimIn - this.tankFill) * a
      this.tank += (this.tankFill - this.tank) * a
    } else {
      this.tankFill = this.tank = trimIn
    }
    const trim = this.tank
    // Drive spool: thrust builds over `spool` seconds rather than snapping on (#716).
    const throttleIn = input.brakes ? 0 : MathUtils.clamp(input.y, -.4, 1)
    const spoolTime = hover.spool.value
    if (spoolTime > 0) {
      const slew = step / spoolTime
      this.drive += MathUtils.clamp(throttleIn - this.drive, -slew, slew)
    } else {
      this.drive = throttleIn
    }
    const throttle = this.drive
    const coasting = !input.brakes && Math.abs(input.y) < .05

    torque.set(0, 0, 0)
    total.set(0, 0, 0)
    let wet = 0

    // Pass 1: each hull cell's immersion and the centre of its immersed part.
    for (let i = 0; i < hullCells.length; i++) {
      const cell = hullCells[i]
      point.copy(position).addScaledVector(right, cell.x).addScaledVector(up, cell.y).addScaledVector(forward, -cell.z)
      const depth = waterSurface(terrain, point.x, point.z) - point.y
      const span = Math.max(1e-4, Math.abs(right.y) * cell.halfWidth + Math.abs(up.y) * cell.halfHeight + Math.abs(forward.y) * cell.halfLength)
      const immersed = Number.isFinite(depth) ? MathUtils.clamp(.5 + depth / (2 * span), 0, 1) : 0
      cellImmersed[i] = immersed
      cellDepth[i] = depth
      if (immersed === 0) continue
      cellPointX[i] = point.x
      cellPointY[i] = point.y - span * (1 - immersed)
      cellPointZ[i] = point.z
      wet += immersed * cell.volume / hullVolume
    }
    this.wet = wet

    // The craft handles as its displacement in water and its dry mass in air (hullFluid.ts).
    const dryMass = hover.dryMass.value
    const fluidMass = dryMass + (hover.waterDensity.value * hullVolume - dryMass) * wet
    const toGame = mass / Math.max(1, fluidMass)
    const rhoWater = hover.waterDensity.value, rhoAir = hover.airDensity.value
    const invMass = 1 / mass, invIx = 1 / Math.max(1e-6, inertia.x), invIz = 1 / Math.max(1e-6, inertia.z)

    // The flight computer reads the flow at the centre of mass. The water's oscillating swell and
    // wave orbit are left out of the lift model (they enter below, through the linear water
    // terms), so they rock the hull without rectifying into a mean push off station (#716).
    {
      flow.copy(velocity)
      const along = flow.dot(forward), normal = flow.dot(up)
      // Nose first, the planes turn the hull into its path. Tail first the craft is a dart
      // flying backward (unstable), and the owner wants it level whenever it is not moving
      // forward (#716, #676), so going backward the planes hold the hull level instead.
      // Under water, E or Q asks for a climb or dive angle: the planes pull up to planePull of
      // attack to bend the path toward it, easing off as it arrives, and the nose follows the
      // path. The ask fades as the hull leaves the water (#716).
      let pull = 0
      if (along >= 0 && trim !== 0 && wet > 0) {
        const path = Math.atan2(flow.y, Math.hypot(flow.x, flow.z))
        const maxPull = hover.planePull.value * DEG2RAD
        pull = MathUtils.clamp(trim * hover.climbAngle.value * DEG2RAD - path, -maxPull, maxPull) * wet
      }
      const alpha = (along >= 0 ? attackAngle(along, normal) : Math.asin(MathUtils.clamp(forward.y, -1, 1))) - pull
      if (step > 0 && Number.isFinite(this.alphaPrev) && Math.abs(along) > .5) {
        const raw = MathUtils.clamp((alpha - this.alphaPrev) / step, -20, 20)
        this.alphaRate += (raw - this.alphaRate) * (1 - Math.exp(-step / .08))
      } else {
        this.alphaRate = 0
      }
      this.alphaPrev = alpha
      const limit = hover.planeLimit.value * DEG2RAD
      // Gain scheduling on dynamic pressure (#716), as a fly-by-wire jet schedules its gains.
      // `power` is the pitch acceleration one radian of plane gives at this speed and density. In
      // fast water it is so large that the full gearing turned the planes past the right
      // deflection every 60 Hz step: the planes and the nose shook at 30 Hz, nose up, nose down,
      // with fore and aft surge, and the mean pitch wandered wherever the shake left it. Each
      // term's push per step is held under its measured limit (PLANE_STEP_LIMIT_P and _D, times
      // `hover.sub.planeLoop`); below it, in air and in slow water, the gearing is as set.
      const power = .5 * (rhoAir + (rhoWater - rhoAir) * wet) * along * along * PLANE_PITCH_POWER * hover.planeArea.value * toGame * invIx
      const share = hover.planeLoop.value
      let gearing = hover.planeGearing.value, lead = hover.planeLead.value
      const pushP = gearing * power * step * step, pushD = gearing * lead * power * step
      this.planeDemand = Math.max(pushP / PLANE_STEP_LIMIT_P, pushD / PLANE_STEP_LIMIT_D)
      if (pushP > share * PLANE_STEP_LIMIT_P) gearing *= share * PLANE_STEP_LIMIT_P / pushP
      if (pushD > share * PLANE_STEP_LIMIT_D) lead *= share * PLANE_STEP_LIMIT_D / pushD
      this.planeDeflection = planeCommand(this.planeDeflection, alpha, this.alphaRate, along,
        gearing, lead, limit, hover.planeRate.value * DEG2RAD, step)
      this.planeSaturated = limit > 0 && Math.abs(this.planeDeflection) >= limit * .999
    }

    // Pass 2: forces on each hull cell.
    for (let i = 0; i < hullCells.length; i++) {
      const cell = hullCells[i]
      const immersed = cellImmersed[i]
      // Hull lift and crossflow, at the cell's centre, in whichever fluid it sits in.
      point.copy(position).addScaledVector(right, cell.x).addScaledVector(up, cell.y).addScaledVector(forward, -cell.z)
      arm.copy(point).sub(com)
      flow.crossVectors(spin, arm).add(velocity)
      this.addLift(rhoAir + (rhoWater - rhoAir) * immersed, flow, forward, up, right, arm, cell.cla * hullLift, cell.cdc, 0,
        toGame, invMass, invIx, invIz, step)
      if (immersed === 0) continue

      // Water on the wet part: buoyancy, ballast, drag and the water's own push.
      this.waterMotion(terrain, point.x, point.z, cellDepth[i], t, water)
      point.set(cellPointX[i], cellPointY[i], cellPointZ[i])
      arm.copy(point).sub(com).addScaledVector(up, -hullCenterY).addScaledVector(forward, hullCenterZ)
      flow.crossVectors(spin, arm).add(velocity)
      flow.x -= water.x; flow.y -= water.y; flow.z -= water.z
      const along = flow.dot(forward)
      const wetMass = mass * immersed * cell.volume / hullVolume
      const alongDrag = -axial * along * Math.abs(along) - (input.brakes ? grip * along : 0) - (coasting ? hover.releaseDrag.value * along : 0)
      force.copy(forward).multiplyScalar(alongDrag)
      force.addScaledVector(right, -grip * flow.dot(right))
      force.y += gravity * (1 + hover.ballast.value * trim + bankShift * cell.x) - hover.heaveDrag.value * flow.y
      // The water's acceleration pushes on the displaced volume (Froude-Krylov): how swell rocks it.
      force.x += water.ax; force.y += water.ay; force.z += water.az
      force.multiplyScalar(wetMass)
      total.add(force)
      torque.add(moment.crossVectors(arm, force))
    }

    // The planes and the duct shroud.
    for (let i = 0; i < LIFT_SURFACES.length; i++) {
      const s = LIFT_SURFACES[i]
      point.copy(position).addScaledVector(right, s.x).addScaledVector(up, s.y).addScaledVector(forward, -s.z)
      const depth = waterSurface(terrain, point.x, point.z) - point.y
      const immersed = MathUtils.smoothstep(depth, -.1, .1)
      arm.copy(point).sub(com)
      flow.crossVectors(spin, arm).add(velocity)
      const size = s.gear === 0 ? 1 : hover.planeArea.value
      this.addLift(rhoAir + (rhoWater - rhoAir) * immersed, flow, forward, up, right, arm, s.cla * size, s.cdc * size,
        s.gear * this.planeDeflection, toGame, invMass, invIx, invIz, step)
    }

    // The duct: thrust through the centre of mass while its opening is in the water (#565, #676).
    let driveWet = 0
    if (throttle !== 0) {
      point.copy(position).addScaledVector(up, duct.y).addScaledVector(forward, -duct.z)
      driveWet = MathUtils.smoothstep(waterSurface(terrain, point.x, point.z) - point.y, -.12, .12)
      if (driveWet > 0) total.addScaledVector(forward, throttle * hover.thrust.value * mass * driveWet)
    }

    // Keel and water damping in pitch and roll, in proportion to how much of the hull is wet; yaw
    // rudders and the roll keel with their wet-squared authority as before (#565, #676).
    if (wet > 0) {
      const steering = wet * wet
      const pitchRate = spin.dot(right)
      const rollRate = spin.dot(forward)
      const uprightPitchAuth = MathUtils.clamp((up.y + 0.1) / 0.5, 0, 1)
      const pitchTorque = (-forward.y * hover.keel.value * uprightPitchAuth - pitchRate * hover.keelDamping.value) * inertia.x * wet
      const yaw = (-steer * hover.yaw.value * DEG2RAD - spin.dot(up)) * 5 * inertia.y * steering
      const targetBank = up.y > 0.25 ? bank * hover.bank.value * DEG2RAD : 0
      let rollErr = Math.atan2(right.y, up.y) - targetBank
      if (up.y < -0.98 && Math.abs(right.y) < 0.05) rollErr = (rollRate < 0 ? -1 : 1) * Math.PI
      const rollK = up.y < 0.25 ? 20 : 12
      const rollD = up.y < 0.25 ? 4.8 : 5.5
      const rollAccel = MathUtils.clamp(rollErr * rollK - rollRate * rollD, -36, 36)
      const rollTorque = rollAccel * inertia.z * steering
      torque.addScaledVector(right, pitchTorque).addScaledVector(up, yaw).addScaledVector(forward, rollTorque)
    }
    if ((total.x !== 0 || total.y !== 0 || total.z !== 0) && Number.isFinite(total.x + total.y + total.z)) body.addForce(total, true)
    if ((torque.x !== 0 || torque.y !== 0 || torque.z !== 0) && Number.isFinite(torque.x + torque.y + torque.z)) body.addTorque(torque, true)
  }

  /**
   * Add one cell's or plane's force normal to the deck at `arm`. The part that resists the flow
   * across it is integrated as exact exponential damping for this step, so water at speed never
   * overshoots; the part a deflected plane adds is applied as is.
   */
  private addLift(rho: number, flow: Vector3, forward: Vector3, up: Vector3, right: Vector3, arm: Vector3,
    cla: number, cdc: number, deflection: number, toGame: number, invMass: number, invIx: number, invIz: number,
    step: number): void {
    const along = flow.dot(forward), normal = flow.dot(up)
    const rest = normalForce(rho, along, normal, cla, cdc, 0, this.liftRest)
    if (rest.n === 0 && deflection === 0) return
    // The point's own effective mass across the deck: translation plus pitch and roll about it.
    const az = arm.dot(forward), ax = arm.dot(right)
    const invPoint = invMass + az * az * invIx + ax * ax * invIz
    let n = rest.n * toGame * implicitDampingScale(rest.k * toGame, invPoint, step)
    if (deflection !== 0) n += (normalForce(rho, along, normal, cla, cdc, deflection, this.lift).n - rest.n) * toGame
    if (n === 0) return
    const f = this.force.copy(up).multiplyScalar(n)
    this.total.add(f)
    this.torque.add(this.moment.crossVectors(arm, f))
  }
}
