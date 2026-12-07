import type { FaunaStimulus } from './AbyssalFauna'
import { MathUtils, Vector2, Vector4 } from 'three/webgpu'

/** Drawn headlight axis in world space. The fourth component fades with beam intensity. */
export const fishLamp = new Vector4(0, 0, -1, 0)

/** The additional horizontal separation of a fish from a moving hull and a lit cone.
 * Inputs are in the nearest image of the torus, relative to the vehicle. */
export function fishSeparation(dx: number, dy: number, dz: number, speed: number, lamp: Vector4, out: Vector2): void {
  const distSq = dx * dx + dy * dy + dz * dz
  const lampOn = lamp.w > 0
  // Past 10 m hull wake smoothstep is 0; if the lamp is also off, skip all sqrts.
  if (distSq >= 100 && !lampOn) {
    out.set(0, 0)
    return
  }
  if (distSq < 100 && speed > 0) {
    const proximity = distSq <= 4 ? 1 : 1 - MathUtils.smoothstep(Math.sqrt(distSq), 2, 10)
    const speedScale = speed * 0.125
    const motion = proximity * (speedScale < 1 ? speedScale : 1)
    const xzSq = dx * dx + dz * dz
    const denom = xzSq > 0.49 ? Math.sqrt(xzSq) : 0.7
    const radial = 2 * motion / denom
    out.set(dx * radial, dz * radial)
  } else {
    out.set(0, 0)
  }
  if (!lampOn) return
  const along = dx * lamp.x + dy * lamp.y + dz * lamp.z
  if (along <= 0 || along >= 18) return
  const sx = dx - lamp.x * along, sy = dy - lamp.y * along, sz = dz - lamp.z * along
  const coneR = 1.1 + 0.28 * along
  const sSq = sx * sx + sy * sy + sz * sz
  if (sSq >= coneR * coneR) return
  const beam = (1 - MathUtils.smoothstep(Math.sqrt(sSq), 0, coneR))
    * MathUtils.smoothstep(along, 0, 2) * (1 - MathUtils.smoothstep(along, 12, 18)) * lamp.w
  const sxzSq = sx * sx + sz * sz
  const sDenom = sxzSq > 0.49 ? Math.sqrt(sxzSq) : 0.7
  const gain = 3 * beam / sDenom
  out.x += sx * gain
  out.y += sz * gain
}

/** Near-field vehicles collected by WaterEffects once for the shoals, mantas and jellies. */
export const shoalTraffic: { vehicles: readonly FaunaStimulus[] } = { vehicles: [] }
