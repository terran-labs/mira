/**
 * A resonant chain for the lobby's planets (issue 421, lobby.resonantOrbits).
 *
 * The lobby's years are Kepler's: a planet's turn per second falls as its orbit to the power
 * 3/2. With orbits set by spacing alone the periods have no common measure, so sooner or later
 * every planet is on the same side of the Sun at once (Kronecker): sampled over sixty days, all
 * eight shared one quarter of the sky 0.04% of the time and seven of them 0.9%.
 *
 * Here each planet makes a whole number of turns in one repeat of the pattern, so the whole
 * dance repeats exactly and can be checked from end to end, and the orbits are moved (inside the
 * kept outer one) to the radii those periods need: a proportional to P^(2/3), exactly. The
 * turn counts are the smallest whole numbers that still leave every lane its clear space. A
 * short pattern matters more than famous ratios: chains built only from 3:2, 4:3 and 5:4 that
 * fit these lanes repeat after hundreds of turns and still let seven planets bunch, while this
 * one, with phases chosen for it, never has more than six in a quarter of the sky and that for
 * under 3% of the time.
 *
 * What it cannot do, and no chain can for eight planets that fit this frame: keep the count to
 * three or four. The inner planet must turn about ten times as fast as the outer one, and even
 * an ideal chain (10:9:8:...:3) has five in a quarter of the sky for some of its pattern.
 *
 * Plain numbers in and out: no renderer, so the proof in tests/ui/resonance.test.ts runs on it.
 */

/** The fewest and the most turns the outermost planet may make in one repeat of the pattern. */
export const OUTER_TURNS = [3, 8] as const
/** No planet makes more turns than this in a repeat: past it the pattern is too long to keep spread, and the layout is left as it was. */
export const TURNS_MOST = 96

/** A lane as the chain needs it: its planet's reach to either side, and the share of its orbit's size it swings in and out by. */
export interface ChainLane { span: number; eccentricity: number }

/** The orbit a planet needs to make `turns` turns while the outer planet, on `outerOrbit`, makes `outerTurns`: Kepler's third law. */
export const resonantOrbit = (outerOrbit: number, outerTurns: number, turns: number): number => outerOrbit * Math.pow(outerTurns / turns, 2 / 3)

/**
 * Whole-number turns for every lane, inner first, or null when no chain fits. The outer orbit is
 * kept. Working inward, each planet takes the fewest turns that leave the lanes clear of each
 * other by both worlds' reaches and `clear`; of the chains from each count of outer turns, the
 * one with the shortest pattern (fewest inner turns) is used. The innermost orbit may not come
 * nearer the Sun than `innerLeast`.
 */
export function resonantTurns(lanes: readonly ChainLane[], outerOrbit: number, clear: number, innerLeast: number): number[] | null {
  const n = lanes.length
  if (n < 2 || !(outerOrbit > 0)) return null
  let best: number[] | null = null
  for (let outer = OUTER_TURNS[0]; outer <= OUTER_TURNS[1]; outer++) {
    const turns = new Array<number>(n).fill(0)
    turns[n - 1] = outer
    let ok = true
    for (let k = n - 2; k >= 0 && ok; k--) {
      const beyond = resonantOrbit(outerOrbit, outer, turns[k + 1]) * (1 - lanes[k + 1].eccentricity)
      ok = false
      for (let t = turns[k + 1] + 1; t <= TURNS_MOST; t++) {
        const far = resonantOrbit(outerOrbit, outer, t) * (1 + lanes[k].eccentricity)
        if (far + lanes[k].span + lanes[k + 1].span + clear <= beyond) { turns[k] = t; ok = true; break }
      }
    }
    if (!ok || resonantOrbit(outerOrbit, outer, turns[0]) < innerLeast) continue
    // The same chain can come from two counts of outer turns (6:8 and 3:4): keep it in lowest terms.
    const g = turns.reduce(gcd)
    const lowest = turns.map(t => t / g)
    if (!best || lowest[0] < best[0]) best = lowest
  }
  return best
}
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

/**
 * The most planets ever inside one arc (`arc` turns wide, 0.25 a quarter of the sky) over the
 * whole repeat of the pattern, and the share of the pattern spent at that most. `phases` are in
 * turns. `samples` steps cover the repeat: the fastest planet moves 1 / (samples / turns[0]) of
 * a turn a step.
 */
export function bunching(turns: readonly number[], phases: readonly number[], samples: number, arc = 0.25): { most: number; share: number } {
  const n = turns.length, at = new Float64Array(n)
  let most = 0, count = 0
  for (let s = 0; s < samples; s++) {
    const t = s / samples
    for (let k = 0; k < n; k++) { const v = phases[k] + turns[k] * t; at[k] = v - Math.floor(v) }
    at.sort()
    let here = 1
    for (let i = 0; i < n; i++) {
      let c = 1
      for (let j = 1; j < n; j++) { let d = at[(i + j) % n] - at[i]; if (d < 0) d += 1; if (d <= arc) c++; else break }
      if (c > here) here = c
    }
    if (here > most) { most = here; count = 1 } else if (here === most) count++
  }
  return { most, share: samples > 0 ? count / samples : 0 }
}

/** Phases found ahead of time for the chains the shipped worlds make (resonance.test.ts checks each over its whole repeat). Keyed by the turns. */
const KNOWN_PHASES: Readonly<Record<string, readonly number[]>> = {
  // The nine shipped worlds: eight planets (the Moon goes with Alpine). At most six in a quarter of the sky, for 0.4% of the pattern.
  '41,24,16,11,8,6,4,3': [0.8783, 0.0246, 0.0981, 0.2385, 0.6714, 0.9742, 0.7986, 0],
}

const cache = new Map<string, readonly number[]>()
/**
 * Where each planet starts, in turns, so that the pattern keeps them spread: as few of them as
 * the search can manage ever share a quarter of the sky. A known chain
 * takes its phases from the table. Any other (a lobby with a saved or a copied world has one
 * more lane) is searched once, with the same seed every time so every player gets the same
 * answer, and kept.
 */
export function spreadPhases(turns: readonly number[]): readonly number[] {
  const key = turns.join(',')
  const known = KNOWN_PHASES[key] ?? cache.get(key)
  if (known) return known
  // A light search: it runs once, in the lobby, when a chain is first met.
  const found = searchPhases(turns, 1, 60, Math.min(900, turns[0] * 16))
  cache.set(key, found)
  return found
}

/**
 * A seeded search for phases: start from a few spreads and nudge one planet at a time, keeping
 * a nudge when the planets bunch less (fewer at the worst, or the worst for less of the time).
 * The outer planet's phase is held at 0: only the planets' places against each other matter.
 */
export function searchPhases(turns: readonly number[], starts: number, nudges: number, samples: number): number[] {
  const n = turns.length
  let seed = 421
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const better = (a: { most: number; share: number }, b: { most: number; share: number }) => a.most < b.most || (a.most === b.most && a.share < b.share)
  let best: number[] = new Array(n).fill(0), bestScore = { most: Infinity, share: 1 }
  for (let start = 0; start < starts; start++) {
    // The golden angle on from one to the next: the spread the lobby already started from.
    const phases = Array.from({ length: n }, (_, k) => (k === n - 1 ? 0 : (start === 0 ? (n - 1 - k) * 0.381966 : random())) % 1)
    let score = bunching(turns, phases, samples)
    for (let i = 0; i < nudges; i++) {
      const k = Math.floor(random() * (n - 1)), was = phases[k]
      phases[k] = was + (random() - 0.5) * (i < nudges / 3 ? 0.5 : i < nudges * 2 / 3 ? 0.14 : 0.04)
      const next = bunching(turns, phases, samples)
      if (better(next, score)) score = next; else phases[k] = was
    }
    if (better(score, bestScore)) { bestScore = score; best = phases.map(p => p - Math.floor(p)) }
  }
  return best
}
