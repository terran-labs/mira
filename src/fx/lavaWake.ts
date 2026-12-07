import type { LavaContact } from './material'
import * as p from './params'

/**
 * The wake a vehicle leaves in lava (issue 335): where the crust parts along its own seams.
 * This is the whole of "only while moving". The shader (material.ts crackBand) draws from the
 * three numbers written here and from nothing else, and all three are exactly 0 at rest.
 */

/** One vehicle's travel through the lava, smoothed so the wake eases out when it stops. */
export interface LavaWakeState { vx: number; vz: number }
export const newLavaWakeState = (): LavaWakeState => ({ vx: 0, vz: 0 })

/** Below this a vehicle is at rest: bobbing on the swell is not travel. Metres per second. */
export const CRACK_REST_SPEED = 0.6
/** The longest wake, metres, whatever the speed. */
export const CRACK_WAKE_MAX = 14

const smooth = (a: number, b: number, x: number): number => {
  const raw = (x - a) / (b - a)
  if (!(raw > 0)) return 0
  if (raw >= 1) return 1
  return raw * raw * (3 - 2 * raw)
}

/**
 * Advance one vehicle's wake by `dt` seconds from its horizontal velocity and write it to its
 * contact. Sideways drift counts as much as driving: it is the hull moving through the skin.
 */
const CRACK_REST_SPEED_SQ = CRACK_REST_SPEED * CRACK_REST_SPEED
const CRACK_SPEED_FLOOR = CRACK_REST_SPEED + 0.1

export function stepLavaWake(state: LavaWakeState, vx: number, vz: number, dt: number, out: LavaContact): void {
  if (!Number.isFinite(vx) || !Number.isFinite(vz)) { vx = 0; vz = 0 }
  if (vx === 0 && vz === 0 && state.vx === 0 && state.vz === 0) {
    out.wx = 0; out.wz = 0; out.motion = 0
    return
  }
  if (dt > 0) {
    const settle = p.crackSettle.value
    const k = 1 - Math.exp(-dt / (settle > 1e-3 ? settle : 1e-3))
    state.vx += (vx - state.vx) * k
    state.vz += (vz - state.vz) * k
  }
  const svx = state.vx, svz = state.vz
  const speedSq = svx * svx + svz * svz
  if (speedSq <= CRACK_REST_SPEED_SQ) { out.wx = 0; out.wz = 0; out.motion = 0; return }
  const speed = Math.sqrt(speedSq)
  const crackSpeed = p.crackSpeed.value
  const motion = smooth(CRACK_REST_SPEED, crackSpeed > CRACK_SPEED_FLOOR ? crackSpeed : CRACK_SPEED_FLOOR, speed)
  if (!(motion > 0)) { out.wx = 0; out.wz = 0; out.motion = 0; return }
  const wake = p.crackWake.value
  const reach = speed * wake > CRACK_WAKE_MAX ? CRACK_WAKE_MAX / speed : wake
  out.wx = -svx * reach
  out.wz = -svz * reach
  out.motion = motion
}
