/** Where a link meets the swimmers of an Alpine lake (#1065): the loon, and the two river otters. `meet.ts` asks. */
import type { Whereabouts } from '../meet'
import { evaluateDivingLoonPose, evaluateRiverOtterPose, newAquaticPose, type AquaticPose, type ResolvedFreshwaterHabitat } from './lakeHabitat'
import type { Ground } from './sculpt'

/**
 * The clock each runs on, seconds past the room's, and the size of each otter. `index.ts` draws them by these. The young otter is
 * up 10 seconds before the grown one: both float for 8 seconds of every 44, the young one just behind, and one or the other for 28.
 */
export const LOON_PHASE = 7.5, OTTERS = [{ phase: 0, scale: 1 }, { phase: 10, scale: .84 }] as const
/** How tall each shows over the water and how long it is, metres, by the drawn models: the loon with its head up, the otter on its back. */
const LOON_TALL = .31, LOON_LONG = .87, OTTER_TALL = .1, OTTER_LONG = 1.28
/** One is up while its middle is less than this under the water, metres, for `STAYS` seconds at the least. Both rounds are shorter than `ROUND`. */
const UP = .15, STAYS = 3, ROUND = 45, STEP = .5
/** The nearest a vehicle is put to them, metres. They live further out than that. */
const KEEP = 8

/** The room time from `t` at which a swimmer is next up, long enough to be looked at. */
function nextUp(depthAt: (t: number) => number, t: number): number {
  let since = NaN
  for (let s = 0; s <= ROUND + STAYS; s += STEP) {
    if (!(depthAt(t + s) < UP)) { since = NaN; continue }
    if (Number.isNaN(since)) since = s
    if (s - since >= STAYS) return t + since
  }
  return t + ROUND
}

/** `loon`, `otter` (the grown one) and `otter:1` (the young one), or undefined for any other animal, or a lake without them. */
export function lakeWhereabouts(lake: ResolvedFreshwaterHabitat, land: Ground, waterY: number, animal: string, t: number): Whereabouts | undefined {
  const calm: Ground = () => waterY, pose = newAquaticPose(), which = animal === 'otter' ? 0 : animal === 'otter:1' ? 1 : -1
  let at: ((time: number) => AquaticPose) | undefined, tall = LOON_TALL, long = LOON_LONG
  if (animal === 'loon' && lake.loonHome) {
    const home = lake.loonHome
    at = time => evaluateDivingLoonPose(home, land, calm, time, LOON_PHASE, 0, pose)
  } else if (which >= 0 && lake.otterHome) {
    const home = lake.otterHome, { phase, scale } = OTTERS[which]
    at = time => evaluateRiverOtterPose(home, lake.sunkenLogs[0], land, calm, time, phase, scale, undefined, pose)
    tall = OTTER_TALL * scale; long = OTTER_LONG * scale
  }
  if (!at) return undefined
  const shows = nextUp(time => waterY - at(time).y, t), { x, z, yaw } = at(t)
  if (!Number.isFinite(x + z)) return undefined
  // The water over it and not its own depth: the lens goes along at the top while it is below.
  return {
    x, y: waterY, z, hx: Math.cos(yaw), hz: -Math.sin(yaw), keep: KEEP, tall, long, swims: true, shows,
    ...(which === 0 ? { turns: ['otter:1'] } : {}), about: () => ({ home: x, way: [] }),
  }
}
