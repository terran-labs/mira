/**
 * Where an animal is looking, as each part of it gets there: radians off straight ahead, eyes first, then the head,
 * the neck and the chest (the owner's order). One target swings a stiff animal round like a gate; four that follow
 * each other read as something taking notice. Eased by time and held to a calm rate, so a target that jumps moves
 * nothing at once; no time, no movement, so a paused world holds still (#796).
 */
export interface Gaze { eyes: number; head: number; neck: number; chest: number }

/** How far behind the one before it each part is, seconds, and the fastest it turns, radians a second. */
const PARTS = [['eyes', .08, 14], ['head', .2, 2.8], ['neck', .24, 2], ['chest', .4, 1.2]] as const
/** Beyond this, radians, someone is behind: the animal keeps looking over the shoulder it was looking over. */
const BEHIND = 2.4
/** Every frame is cut into steps no longer than this, seconds, so a slow frame and a fast one arrive together. */
const STEP = 1 / 120
/** After longer than this away from it, seconds, it is simply looking where it looks. */
const LONG = 3

/** Follow a target `to` radians off straight ahead, by whichever way round, for `dt` seconds. A new gaze is already on it. */
export function followGaze(gaze: Gaze | undefined, to: number, limit: number, dt: number): Gaze {
  to = Number.isFinite(to) ? Math.atan2(Math.sin(to), Math.cos(to)) : gaze?.eyes ?? 0
  const over = gaze && Math.abs(to) > BEHIND && to * gaze.eyes < 0 ? -to : to
  const want = Math.max(-limit, Math.min(limit, over))
  if (!gaze) return { eyes: want, head: want, neck: want, chest: want }
  if (dt > LONG) { gaze.eyes = gaze.head = gaze.neck = gaze.chest = want; return gaze }
  const steps = Math.ceil(dt / STEP - 1e-6), h = steps > 0 ? dt / steps : 0
  for (let i = 0; i < steps; i++) {
    let lead = want
    for (const [part, lag, rate] of PARTS) {
      const go = (lead - gaze[part]) * (1 - Math.exp(-h / lag)), most = rate * h
      lead = gaze[part] += Math.max(-most, Math.min(most, go))
    }
  }
  return gaze
}
