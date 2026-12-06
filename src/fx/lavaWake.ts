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

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/**
 * Advance one vehicle's wake by `dt` seconds from its horizontal velocity and write it to its
 * contact. Sideways drift counts as much as driving: it is the hull moving through the skin.
 */
const CRACK_REST_SPEED_SQ = CRACK_REST_SPEED * CRACK_REST_SPEED

export function stepLavaWake(state: LavaWakeState, vx: number, vz: number, dt: number, out: LavaContact): void {
  if (!Number.isFinite(vx) || !Number.isFinite(vz)) { vx = 0; vz = 0 }
  if (vx === 0 && vz === 0 && state.vx === 0 && state.vz === 0) {
    out.wx = 0; out.wz = 0; out.motion = 0
    return
  }
  const k = dt > 0 ? 1 - Math.exp(-dt / Math.max(1e-3, p.crackSettle.value)) : 0
  state.vx += (vx - state.vx) * k
  state.vz += (vz - state.vz) * k
  const speedSq = state.vx * state.vx + state.vz * state.vz
  if (speedSq <= CRACK_REST_SPEED_SQ) { out.wx = 0; out.wz = 0; out.motion = 0; return }
  const speed = Math.sqrt(speedSq)
  const motion = smooth(CRACK_REST_SPEED, Math.max(CRACK_REST_SPEED + 0.1, p.crackSpeed.value), speed)
  if (!(motion > 0)) { out.wx = 0; out.wz = 0; out.motion = 0; return }
  const reach = Math.min(CRACK_WAKE_MAX, speed * p.crackWake.value) / speed
  out.wx = -state.vx * reach
  out.wz = -state.vz * reach
  out.motion = motion
}
