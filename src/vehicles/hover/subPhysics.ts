import { MathUtils, Vector3 } from 'three/webgpu'
import * as hover from '../../../shared/hoverSubParams'
import * as jet from '../../../shared/jetSubParams'
import type { RAPIER } from '../../core/physics'
import type { InputState } from '../../core/Input'
import { hoverHull } from './kit'
import { LOWWING } from './lowwing'
import { TORPEDO_BOWPLANE, TORPEDO_IMPELLER } from './Torpedo'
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
const sides = [-1, 1] as const
// Planform of one deployed bowplane, from its two trapezoidal span sections.
const bowplaneArea = .34 * (.42 + .34) / 2 + .36 * (.34 + .19) / 2

export class HoverSubPhysics {
  private readonly point = new Vector3()
  private readonly arm = new Vector3()
  private readonly flow = new Vector3()
  private readonly force = new Vector3()
  private readonly torque = new Vector3()
  private readonly moment = new Vector3()
  private readonly total = new Vector3()
  private readonly normal = new Vector3()

  apply(body: RAPIER.RigidBody, input: InputState, terrain: Terrain, position: RAPIER.Vector, gravity: number,
    mass: number, inertia: Vector3, forward: Vector3, right: Vector3, up: Vector3,
    velocity: Vector3, spin: Vector3): void {
    const { point, arm, flow, force, torque, moment, total } = this
    const com = body.worldCom()
    const density = mass / hullVolume
    const trim = MathUtils.clamp(input.z, -1, 1)
    const steer = MathUtils.clamp(input.x, -1, 1)
    const bank = MathUtils.clamp(-steer * .65 + input.w, -1, 1)
    const bankShift = bank * hover.bank.value * DEG2RAD
    const grip = hover.grip.value
    const axial = hover.thrust.value / hover.topSpeed.value ** 2
    torque.set(0, 0, 0)
    total.set(0, 0, 0)
    let wet = 0

    for (const cell of hullCells) {
      point.copy(position).addScaledVector(right, cell.x).addScaledVector(up, cell.y).addScaledVector(forward, -cell.z)
      const depth = waterSurface(terrain, point.x, point.z) - point.y
      const planformSpan = Math.abs(right.y) * cell.halfWidth + Math.abs(forward.y) * cell.halfLength
      const span = planformSpan + Math.abs(up.y) * cell.halfHeight
      const immersed = MathUtils.clamp(.5 + depth / (2 * span), 0, 1)
      if (immersed === 0) continue
      // Centre of the immersed portion in the vertical projection of this cell.
      point.y -= span * (1 - immersed)
      arm.copy(point).sub(com)
      const rise = terrain.liquidVerticalSpeedAt?.(point.x, point.z) ?? 0
      flow.crossVectors(spin, arm).add(velocity)
      flow.y -= rise
      const along = flow.dot(forward)
      const share = immersed * cell.volume / hullVolume
      wet += share
      const wetMass = mass * share
      force.copy(forward).multiplyScalar(-axial * along * Math.abs(along) - (input.brakes ? grip * along : 0))
      force.addScaledVector(right, -grip * flow.dot(right))
      force.addScaledVector(up, -grip * flow.dot(up))
      // Full displacement balances the craft's weight. Pilot ballast changes net lift
      // and redistributes lift fore and aft for pitch, and across the hull for bank.
      const ballast = trim * (hover.ballast.value - hover.pitch.value * DEG2RAD * cell.z) + bankShift * cell.x
      force.y += gravity * (1 + ballast) - hover.heaveDrag.value * flow.y
      force.multiplyScalar(wetMass)
      total.add(force)
      torque.add(moment.crossVectors(arm, force))

      // An exposed keel can still intercept water even when little of its volume is
      // immersed. Load the wetted planform only as the keel pushes into the local flow.
      if (immersed < 1 && up.y > 0 && hover.planing.value > 0) {
        const keelSpan = Math.max(.025, planformSpan)
        const keelDepth = depth + up.y * cell.halfHeight
        const keelWet = MathUtils.smoothstep(keelDepth, -keelSpan, keelSpan)
        const area = 4 * cell.halfWidth * cell.halfLength * keelWet * (1 - immersed)
        arm.copy(position).addScaledVector(right, cell.x).addScaledVector(up, cell.y - cell.halfHeight)
          .addScaledVector(forward, -cell.z).sub(com)
        flow.crossVectors(spin, arm).add(velocity)
        flow.y -= rise
        const pressure = .5 * density * Math.abs(flow.dot(forward)) * Math.max(0, -flow.dot(up))
        force.copy(up).multiplyScalar(pressure * area * hover.planing.value * up.y)
        total.add(force)
        torque.add(moment.crossVectors(arm, force))
      }
    }

    const throttle = input.brakes ? 0 : MathUtils.clamp(input.y, -.4, 1)
    const impeller = TORPEDO_IMPELLER
    const bowplane = TORPEDO_BOWPLANE
    const angle = trim * bowplane.deflection
    const normal = this.normal.copy(up).multiplyScalar(Math.cos(angle)).addScaledVector(forward, -Math.sin(angle))
    for (const side of sides) {
      // The bowplanes are short trapezoids. Sample near their quarter-chord, beyond the root.
      point.copy(position).addScaledVector(right, side * (bowplane.x + .29))
        .addScaledVector(up, bowplane.y).addScaledVector(forward, -bowplane.z - .12)
      const depth = waterSurface(terrain, point.x, point.z) - point.y
      const planeWet = MathUtils.smoothstep(depth, -.06, .06)
      if (planeWet > 0 && trim !== 0) {
        arm.copy(point).sub(com)
        flow.crossVectors(spin, arm).add(velocity)
        flow.y -= terrain.liquidVerticalSpeedAt?.(point.x, point.z) ?? 0
        // Hull drag already carries the neutral normal load. Add the change in
        // incidence from the deflection so the plane control does not double that drag.
        const incidence = flow.dot(normal) - flow.dot(up)
        const pressure = -.5 * density * bowplaneArea * flow.length() * incidence
        force.copy(normal).multiplyScalar(pressure * hover.bowplaneLift.value * planeWet)
        total.add(force)
        torque.add(moment.crossVectors(arm, force))
      }

      if (throttle !== 0) {
        point.copy(position).addScaledVector(right, side * impeller.x)
          .addScaledVector(up, impeller.y).addScaledVector(forward, -impeller.z)
        const depth = waterSurface(terrain, point.x, point.z) - point.y
        const driveWet = MathUtils.smoothstep(depth, -impeller.radius, impeller.radius)
        force.copy(forward).multiplyScalar(throttle * hover.thrust.value * mass * driveWet * .5)
        total.add(force)
        torque.add(moment.crossVectors(arm.copy(point).sub(com), force))
      }
    }

    // Steering authority comes from immersed hull area. Suppress bank correction as
    // individual corners enter or leave so the first contact determines the roll.
    const steering = wet * wet
    // Fins and the upper body add rotational drag while flooded.
    const pitchDamping = -spin.dot(right) * 5 * inertia.x * steering
    const yaw = (-steer * hover.yaw.value * DEG2RAD - spin.dot(up)) * 5 * inertia.y * steering
    const roll = -spin.dot(forward) * 5 * inertia.z * steering
    torque.addScaledVector(right, pitchDamping).addScaledVector(up, yaw).addScaledVector(forward, roll)
    body.addForce(total, true)
    body.addTorque(torque, true)
  }
}
