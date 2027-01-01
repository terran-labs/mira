/** The five blades, shortest and highest first. A mode of the square plate
 * below the harp has frequency proportional to m² + n². The two sets below
 * keep the ice within nine cents of a just major or minor pentatonic scale,
 * while each pitch still draws its own standing wave in the frost. */
import { hashU, tribeOf } from '../../../audio/song/compose'
import { YETI } from '../../../audio/song/people'

export const HARP_BLADES = 5
export const HARP_LEAD = 1.6, HARP_RING = 4.2

export interface PlateFigure { m: number; n: number; s: 1 | -1 }
export interface HarpTuning {
  hz: readonly number[]
  figures: readonly PlateFigure[]
  /** The walk planner uses the original length of a family verse. */
  verse: number
}

const major = [[9, 10], [8, 10], [6, 10], [1, 11], [3, 10]]
const minor = [[2, 13], [5, 11], [7, 9], [4, 10], [4, 9]]
const kept = new Map<number, HarpTuning>()

export function harpTuning(seed: number): HarpTuning {
  const known = kept.get(seed)
  if (known) return known
  const tribe = tribeOf(YETI, seed)
  const modes = hashU(seed, 1868) < .5 ? major : minor
  const figures = modes.map<PlateFigure>(([m, n], i) => ({ m, n, s: hashU(seed, 1437, i) < .5 ? 1 : -1 }))
  const weights = figures.map(({ m, n }) => m * m + n * n)
  const hz = weights.map(q => 4 * tribe.rootHz * q / weights[HARP_BLADES - 1])
  const tuning = { hz, figures, verse: tribe.verse }
  if (kept.size > 8) kept.clear()
  kept.set(seed, tuning)
  return tuning
}

export interface HarpNote {
  /** Room seconds at which the felt meets the ice. */
  time: number
  blade: number
  force: number
  /** When its frost begins to let go. */
  until: number
}
