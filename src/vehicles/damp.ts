/** A value eased by `criticalEase`, with its rate of change. */
export interface Eased { x: number; v: number }

/**
 * One critically damped step toward `target` over about `time` seconds: exact for any frame
 * length, so it eases alike at 30 and 144 frames a second, and never overshoots. `state` holds
 * the value and its rate. A time of 0 or less snaps; a step of 0 or less changes nothing.
 */
let lastWdt = -1, lastE = 1

export function criticalEase(state: Eased, target: number, time: number, dt: number): number {
  if (!Number.isFinite(target)) {
    if (!Number.isFinite(state.x)) state.x = 0
    if (!Number.isFinite(state.v)) state.v = 0
    return state.x
  }
  if (!Number.isFinite(time) || time <= 0) { state.x = target; state.v = 0; return target }
  if (!Number.isFinite(state.x + state.v)) { state.x = target; state.v = 0; return target }
  if (!Number.isFinite(dt) || dt <= 0) return state.x
  const x = state.x - target
  if (x === 0 && state.v === 0) return target
  const w = 2 / time, wdt = w * dt
  if (wdt !== lastWdt) { lastWdt = wdt; lastE = Math.exp(-wdt) }
  const e = lastE, k = (state.v + w * x) * dt
  state.x = target + (x + k) * e; state.v = (state.v - w * k) * e
  return state.x
}
