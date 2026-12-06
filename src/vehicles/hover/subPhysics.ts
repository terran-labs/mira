import { MathUtils, Vector3 } from 'three/webgpu'
import { ballast, bank, grip, lookahead, pitch, thrust, topSpeed, yaw } from '../../../shared/hoverSubParams'
import type { RAPIER } from '../../core/physics'
import type { InputState } from '../../core/Input'
import type { Terrain } from '../../world/Terrain'

const HULL_WATERLINE = .65

export function waterSurface(terrain: Terrain, x: number, z: number): number {
  return terrain.liquidKindAt?.(x, z) === 'water' ? terrain.liquidHeightAt?.(x, z) ?? -Infinity : -Infinity
}

/** Sample first contact along the gravity arc. Dry land and lava both stop the prediction. */
export function headsIntoWater(terrain: Terrain, position: RAPIER.Vector, velocity: RAPIER.Vector, gravityY: number): boolean {
  const duration = lookahead.value
  const steps = Math.ceil(duration * 40)
  const dtStep = duration / steps
  const halfG = gravityY * 0.5
  const px = position.x, py = position.y, pz = position.z
  const vx = velocity.x, vy = velocity.y, vz = velocity.z
  const liquidKindAt = terrain.liquidKindAt
  const liquidLevel = terrain.liquidLevelAt ?? terrain.liquidHeightAt
  for (let i = 0; i <= steps; i++) {
    const t = dtStep * i
    const x = px + vx * t
    const y = py + (vy + halfG * t) * t
    const z = pz + vz * t
    const ground = terrain.heightAt(x, z)
    const kind = liquidKindAt?.call(terrain, x, z)
    const surface = kind && liquidLevel ? liquidLevel.call(terrain, x, z) : -Infinity
    if (y <= (surface > ground ? surface : ground)) return kind === 'water' && surface > ground
  }
  return false
}

export class SubPhysics {
  private readonly force = new Vector3()
  private readonly torque = new Vector3()

  apply(body: RAPIER.RigidBody, input: InputState, depth: number, gravity: number, mass: number,
    inertia: Vector3, forward: Vector3, right: Vector3, up: Vector3, velocity: Vector3, spin: Vector3): void {
    // Smoothly release hydrodynamic forces as the hull clears the water. Rapier carries
    // the remaining momentum through the breach and back into the water.
    const wet = MathUtils.smoothstep(depth, -HULL_WATERLINE, HULL_WATERLINE)
    if (wet === 0) return

    const trim = MathUtils.clamp(input.z, -1, 1)
    const steer = MathUtils.clamp(input.x, -1, 1)
    const speed = velocity.dot(forward)
    const throttle = input.brakes ? 0 : MathUtils.clamp(input.y, -.4, 1)
    const thrustVal = thrust.value
    const gripVal = grip.value
    const topVal = topSpeed.value
    const drive = thrustVal * throttle
    const axialDrag = thrustVal * speed * Math.abs(speed) / (topVal * topVal)
    const braking = input.brakes ? speed * gripVal : 0
    const force = this.force.copy(forward).multiplyScalar(drive - axialDrag - braking)
      .addScaledVector(right, -velocity.dot(right) * gripVal)
      .addScaledVector(up, -velocity.dot(up) * gripVal)
    force.y += gravity * (1 + trim * ballast.value) - velocity.y * .6
    // Negative ballast can start a dive while the hull is still riding on its hover cushion.
    body.addForce(force.multiplyScalar(wet * mass), true)

    const targetPitch = trim === 0 ? 0 : Math.sin(trim * pitch.value * MathUtils.DEG2RAD)
    const bankInput = MathUtils.clamp(-steer * .65 + input.w, -1, 1)
    const targetBank = bankInput === 0 ? 0 : Math.sin(bankInput * bank.value * MathUtils.DEG2RAD)
    const yawRate = -steer * yaw.value * MathUtils.DEG2RAD
    const pitchAccel = (targetPitch - forward.y) * 12 - spin.dot(right) * 5
    const rollAccel = (right.y - targetBank) * 12 - spin.dot(forward) * 5
    const torque = this.torque.copy(right).multiplyScalar(pitchAccel * inertia.x)
      .addScaledVector(up, (yawRate - spin.dot(up)) * 5 * inertia.y)
      .addScaledVector(forward, rollAccel * inertia.z)
    body.addTorque(torque.multiplyScalar(wet), true)
  }
}
