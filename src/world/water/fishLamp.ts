import type { FaunaStimulus } from './AbyssalFauna'
import { Vector2, Vector4 } from 'three/webgpu'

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
    let proximity = 1
    if (distSq > 4) {
      const t = (Math.sqrt(distSq) - 2) * 0.125
      proximity = 1 - t * t * (3 - 2 * t)
    }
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
  const tr = Math.sqrt(sSq) / coneR
  const radialFade = 1 - tr * tr * (3 - 2 * tr)
  let alongFade = 1
  if (along < 2) {
    const t0 = along * 0.5
    alongFade = t0 * t0 * (3 - 2 * t0)
  } else if (along > 12) {
    const t1 = (along - 12) * (1 / 6)
    alongFade = 1 - t1 * t1 * (3 - 2 * t1)
  }
  const beam = radialFade * alongFade * lamp.w
  const sxzSq = sx * sx + sz * sz
  const sDenom = sxzSq > 0.49 ? Math.sqrt(sxzSq) : 0.7
  const gain = 3 * beam / sDenom
  out.x += sx * gain
  out.y += sz * gain
}

/** Near-field vehicles collected by WaterEffects once for the shoals, mantas and jellies. */
export const shoalTraffic: { vehicles: readonly FaunaStimulus[] } = { vehicles: [] }
