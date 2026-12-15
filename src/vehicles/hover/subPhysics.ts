import { MathUtils, Vector3 } from 'three/webgpu'
import * as hover from '../../../shared/hoverSubParams'
import * as jet from '../../../shared/jetSubParams'
import type { RAPIER } from '../../core/physics'
import type { InputState } from '../../core/Input'
import { hoverHull } from './kit'
import { LOWWING } from './lowwing'
import type { Terrain } from '../../world/Terrain'

const DEG2RAD = MathUtils.DEG2RAD
export const JET_WATERLINE = .5

export interface SubConfig {
  controls: Pick<typeof hover, 'thrust' | 'grip' | 'topSpeed' | 'ballast' | 'pitch' | 'bank' | 'yaw'>
  waterline: number
  attitudeP: number
  attitudeD: number
  yawP: number
  verticalDamping: number
}
export const jetSubConfig: SubConfig = { controls: jet, waterline: JET_WATERLINE, attitudeP: 9, attitudeD: 4.5, yawP: 3.5, verticalDamping: .8 }

export function waterSurface(terrain: Terrain, x: number, z: number): number {
  return terrain.liquidKindAt?.(x, z) === 'water' ? terrain.liquidHeightAt?.(x, z) ?? -Infinity : -Infinity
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
    const ground = terrain.heightAt(x, z)
    const kind = liquidKindAt?.call(terrain, x, z)
    if (y <= ground && kind !== 'water') return false
    const surface = kind && liquidLevel ? liquidLevel.call(terrain, x, z) : -Infinity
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
    const topVal = controls.topSpeed.value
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
    body.addForce(force, true)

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
    body.addTorque(torque, true)
  }
}

// Integrate the Lowwing's displacement in paired port/starboard cells. The body profile
// is the sealed hull. Wings, the canopy and the open duct are outside this approximation.
const profile = hoverHull(LOWWING)
const hullCells = profile.slice(1).flatMap((end, i) => {
  const start = profile[i]
  const [z, width, top, bottom, center, exponent] = start.map((value, axis) => (value + end[axis]) * .5)
  const halfLength = (end[0] - start[0]) * .5
  const halfHeight = (top + bottom) * .5
  const y = center + (top - bottom) * .5
  const halfWidth = width * .5
  // Cross-section area of the superellipse by midpoint integration, as a fraction of its box.
  let fill = 0
  for (let j = 0; j < 8; j++) fill += (1 - ((j + .5) / 8) ** exponent) ** (1 / exponent) / 8
  const volume = 8 * halfWidth * halfHeight * halfLength * fill
  return [-halfWidth, halfWidth].map(x => ({ x, y, z, halfWidth, halfHeight, halfLength, volume }))
})
const hullVolume = hullCells.reduce((sum, cell) => sum + cell.volume, 0)
// Trim the sealed hull's fully-submerged centre of buoyancy/drag onto the CoM so level W/S and
// stationary E/Q heave stay dead-level while partial surface immersion keeps #565 breach pitch (#676).
const hullCenterY = hullCells.reduce((sum, cell) => sum + cell.y * cell.volume, 0) / hullVolume
const hullCenterZ = hullCells.reduce((sum, cell) => sum + cell.z * cell.volume, 0) / hullVolume

export class HoverSubPhysics {
  private readonly point = new Vector3()
  private readonly arm = new Vector3()
  private readonly flow = new Vector3()
  private readonly force = new Vector3()
  private readonly torque = new Vector3()
  private readonly moment = new Vector3()
  private readonly total = new Vector3()
  private readonly cellImmersed = new Float32Array(hullCells.length)
  private readonly cellPointX = new Float32Array(hullCells.length)
  private readonly cellPointY = new Float32Array(hullCells.length)
  private readonly cellPointZ = new Float32Array(hullCells.length)

  apply(body: RAPIER.RigidBody, input: InputState, terrain: Terrain, position: RAPIER.Vector, gravity: number,
    mass: number, inertia: Vector3, forward: Vector3, right: Vector3, up: Vector3,
    velocity: Vector3, spin: Vector3, duct: Vector3): void {
    const { point, arm, flow, force, torque, moment, total, cellImmersed, cellPointX, cellPointY, cellPointZ } = this
    const com = body.worldCom()
    const trim = MathUtils.clamp(input.z, -1, 1)
    const steer = MathUtils.clamp(input.x, -1, 1)
    const bank = MathUtils.clamp(-steer * .65 + input.w, -1, 1)
    const bankShift = bank * hover.bank.value * DEG2RAD
    const grip = hover.grip.value
    const axial = hover.thrust.value / hover.topSpeed.value ** 2
    // Stationary or reversing E/Q elevates purely vertically; moving forward + E/Q gently pitches nose up/down (#676).
    const fwdSpeed = Math.max(0, velocity.dot(forward))
    const movePitchShare = MathUtils.smoothstep(fwdSpeed, 1.5, 8.0)
    torque.set(0, 0, 0)
    total.set(0, 0, 0)
    let wet = 0

    // Pass 1: measure each hull cell's immersion and immersed centroid once (zero allocations,
    // exact same waterSurface call count) so we know total `wet` before evaluating forces.
    for (let i = 0; i < hullCells.length; i++) {
      const cell = hullCells[i]
      point.copy(position).addScaledVector(right, cell.x).addScaledVector(up, cell.y).addScaledVector(forward, -cell.z)
      const depth = waterSurface(terrain, point.x, point.z) - point.y
      const span = Math.abs(right.y) * cell.halfWidth + Math.abs(up.y) * cell.halfHeight + Math.abs(forward.y) * cell.halfLength
      const immersed = MathUtils.clamp(.5 + depth / (2 * span), 0, 1)
      cellImmersed[i] = immersed
      if (immersed === 0) continue
      // Centre of the immersed portion in the vertical projection of this cell.
      cellPointX[i] = point.x
      cellPointY[i] = point.y - span * (1 - immersed)
      cellPointZ[i] = point.z
      wet += immersed * cell.volume / hullVolume
    }

    // 1 when fully submerged (keeps #676 level W/S, stationary E/Q pure vertical heave, and
    // moving E/Q steady pitch target); 0 across a surface breach (restores #565/#703 natural
    // stern-loaded buoyancy and rear-duct forward porpoising arc with zero fighting pitch spring).
    const fullSub = MathUtils.smoothstep(wet, 0.85, 0.99)
    const breachShare = 1 - fullSub

    if (wet > 0) {
      for (let i = 0; i < hullCells.length; i++) {
        const immersed = cellImmersed[i]
        if (immersed === 0) continue
        const cell = hullCells[i]
        point.set(cellPointX[i], cellPointY[i], cellPointZ[i])
        arm.copy(point).sub(com)
        if (fullSub > 0) {
          arm.addScaledVector(up, -hullCenterY * fullSub).addScaledVector(forward, hullCenterZ * fullSub)
        }
        flow.crossVectors(spin, arm).add(velocity)
        flow.y -= terrain.liquidVerticalSpeedAt?.(point.x, point.z) ?? 0
        const along = flow.dot(forward)
        const share = immersed * cell.volume / hullVolume
        const wetMass = mass * share
        force.copy(forward).multiplyScalar(-axial * along * Math.abs(along) - (input.brakes ? grip * along : 0))
        force.addScaledVector(right, -grip * flow.dot(right))
        force.addScaledVector(up, -grip * flow.dot(up))
        // When deeply submerged (fullSub = 1), uniform heave ballast acts through CoM below for zero
        // stationary pitch (#676). Across a partial surface exit (breachShare > 0), heave ballast
        // returns to the still-immersed stern cells so the bow clears first and launches into a
        // natural forward-porpoising dolphin arc (#703).
        const ballast = trim * (hover.ballast.value * breachShare - hover.pitch.value * DEG2RAD * movePitchShare * (cell.z - hullCenterZ * fullSub)) + bankShift * cell.x
        force.y += gravity * (1 + ballast) - hover.heaveDrag.value * flow.y
        force.multiplyScalar(wetMass)
        total.add(force)
        torque.add(moment.crossVectors(arm, force))
      }

      // Pure vertical heave ballast through CoM while deeply submerged so stationary or reversing E/Q ascends/descends level (#676).
      if (trim !== 0 && fullSub > 0) {
        total.y += gravity * trim * hover.ballast.value * mass * wet * fullSub
      }
    }

    const throttle = input.brakes ? 0 : MathUtils.clamp(input.y, -.4, 1)
    let driveWet = 0
    if (throttle !== 0) {
      point.copy(position).addScaledVector(up, duct.y).addScaledVector(forward, -duct.z)
      const depth = waterSurface(terrain, point.x, point.z) - point.y
      // Approximate the duct opening with the exhaust plume's 24 cm vertical span so surface
      // breaches still cut drive thrust (#565). Deep underwater thrust passes through CoM for
      // level W/S (#676); during a partial surface exit (breachShare > 0) the high rear duct
      // restores its natural forward-pitching porpoise couple (#703).
      driveWet = MathUtils.smoothstep(depth, -.12, .12)
      if (driveWet > 0) {
        force.copy(forward).multiplyScalar(throttle * hover.thrust.value * mass * driveWet)
        total.add(force)
        if (breachShare > 0) {
          torque.addScaledVector(moment.crossVectors(arm.copy(point).sub(com), force), breachShare)
        }
      }
    }

    if (wet === 0 && driveWet === 0) return

    // Steering and hydrodynamic keel-ballast authority scale with wet^2 so mid-air breaches
    // (#565) carry pure momentum with zero artificial air torque, while water entry rolls an
    // inverted hull briskly upright and deep submersion holds W/S on a level plane (#676).
    const steering = wet * wet
    const pitchRate = spin.dot(right)
    const rollRate = spin.dot(forward)
    const targetPitch = trim * Math.sin(hover.pitch.value * DEG2RAD) * movePitchShare
    const uprightPitchAuth = MathUtils.clamp((up.y + 0.1) / 0.5, 0, 1)
    // Gate pitchRestore strictly to full submersion so crossing the surface never fights the
    // stern-loaded forward porpoise pitch-over angular velocity (#703).
    const pitchRestore = MathUtils.clamp((targetPitch - forward.y) * 22, -30, 30) * uprightPitchAuth * fullSub
    const pitchDamp = 5 + 1.5 * fullSub
    const pitchTorque = (pitchRestore - pitchRate * pitchDamp) * inertia.x * steering
    const yaw = (-steer * hover.yaw.value * DEG2RAD - spin.dot(up)) * 5 * inertia.y * steering
    const targetBank = up.y > 0.25 ? bank * hover.bank.value * DEG2RAD : 0
    let rollErr = Math.atan2(right.y, up.y) - targetBank
    if (up.y < -0.98 && Math.abs(right.y) < 0.05) rollErr = (rollRate < 0 ? -1 : 1) * Math.PI
    const rollK = up.y < 0.25 ? 20 : 12
    const rollD = up.y < 0.25 ? 4.8 : 5.5
    const rollAccel = MathUtils.clamp(rollErr * rollK - rollRate * rollD, -36, 36)
    const rollTorque = rollAccel * inertia.z * steering
    torque.addScaledVector(right, pitchTorque).addScaledVector(up, yaw).addScaledVector(forward, rollTorque)
    body.addForce(total, true)
    body.addTorque(torque, true)
  }
}
