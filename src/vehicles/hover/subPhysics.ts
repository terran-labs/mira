import { MathUtils, Vector3 } from 'three/webgpu'
import * as hover from '../../../shared/hoverSubParams'
import * as jet from '../../../shared/jetSubParams'
import type { RAPIER } from '../../core/physics'
import type { InputState } from '../../core/Input'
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
const hoverConfig: SubConfig = { controls: hover, waterline: .65, attitudeP: 12, attitudeD: 5, yawP: 5, verticalDamping: .6 }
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

  constructor(private readonly config = hoverConfig) {
    this.invWaterlineSpan = 1 / (2 * config.waterline)
  }

  apply(body: RAPIER.RigidBody, input: InputState, depth: number, gravity: number, mass: number,
    inertia: Vector3, forward: Vector3, right: Vector3, up: Vector3, velocity: RAPIER.Vector, spin: RAPIER.Vector): void {
    // Smoothly release hydrodynamic forces as the hull clears the water. Rapier carries
    // the remaining momentum through the breach and back into the water.
    const { controls, waterline, attitudeP, attitudeD, yawP, verticalDamping } = this.config
    if (depth <= -waterline) return
    let wet: number
    if (depth >= waterline) {
      wet = 1
    } else {
      const tw = (depth + waterline) * this.invWaterlineSpan
      wet = tw * tw * (3 - 2 * tw)
    }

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
