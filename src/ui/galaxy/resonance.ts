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
 * one never has more than six in a quarter of the sky, and that for under 3% of the time.
 * (That was for eight planets. With Ares IV, issue 449, there are nine: still never more than
 * six in a quarter of the sky, but for 11% of the time, and five for about half of it.)
 *
 * The phases hold every triple of neighbours at Laplace's angle: the three-body angle that is
 * constant in a chain stays at 180 degrees, as Io, Europa and Ganymede's does (laplaceTriple).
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

/**
 * The three-body angle of planets k, k+1 and k+2 of a chain: whole numbers A, B, C with
 * A + B + C = 0 for which A L(k) + B L(k+1) + C L(k+2) never changes, L being each planet's
 * place round the Sun. For periods in the ratios 2:1 and 2:1 it is Laplace's own
 * L1 - 3 L2 + 2 L3, the angle Io, Europa and Ganymede hold at 180 degrees, which keeps the
 * three from ever lining up on one side. It is constant because the same sum of the turns is
 * nothing: A T(k) + B T(k+1) + C T(k+2) = 0.
 */
export function laplaceTriple(turns: readonly number[], k: number): [number, number, number] {
  const g1 = gcd(turns[k], turns[k + 1]), g2 = gcd(turns[k + 1], turns[k + 2])
  const p1 = turns[k] / g1, q1 = turns[k + 1] / g1, p2 = turns[k + 1] / g2, q2 = turns[k + 2] / g2
  const a = q1 * (p2 - q2), c = p2 * (p1 - q1)
  return [a, -(a + c), c]
}
/** A chain's three-body angles now, in turns (0.5 is 180 degrees), for phases in turns at a time in repeats of the pattern. */
export function laplaceAngles(turns: readonly number[], phases: readonly number[], time = 0): number[] {
  const out: number[] = []
  for (let k = 0; k + 2 < turns.length; k++) {
    const [a, b, c] = laplaceTriple(turns, k)
    const v = a * (phases[k] + turns[k] * time) + b * (phases[k + 1] + turns[k + 1] * time) + c * (phases[k + 2] + turns[k + 2] * time)
    out.push(v - Math.floor(v))
  }
  return out
}

/**
 * Phases found ahead of time for the chains the shipped worlds make (resonance.test.ts checks
 * each over its whole repeat). Keyed by the turns. Every triple's Laplace angle is 180 degrees.
 */
const KNOWN_PHASES: Readonly<Record<string, readonly number[]>> = {
  // The nine worlds before Ares IV: eight planets (the Moon goes with Alpine). At most six in a quarter of the sky, for 2.6% of the pattern.
  '41,24,16,11,8,6,4,3': laplaceHeld([41, 24, 16, 11, 8, 6, 4, 3], 0.6935, [1, 1, 1, 12, 6, 19]),
  // Rift third, Alpine's Moon beside Glacial. The full catalogue includes
  // the two legacy worlds. At most six in a quarter for 10.7% of the repeat.
  '46,28,19,13,10,8,6,4,3': laplaceHeld([46, 28, 19, 13, 10, 8, 6, 4, 3], 0.90774, [92, 22, 87, 19, 37, 118, 14]),
  // The ten shipped worlds since Ares IV (issue 449): nine planets and Alpine's Moon. One more lane is one more
  // planet to keep apart: at most six of the nine in a quarter of the sky, for 11% of the pattern. A search of
  // 40,000 sets of phases that hold the Laplace angles found none better.
  '40,25,17,12,9,7,5,4,3': laplaceHeld([40, 25, 17, 12, 9, 7, 5, 4, 3], 0.3115, [37, 10, 34, 45, 25, 7, 43]),
}

/**
 * Phases, in turns, that hold every triple's Laplace angle at 180 degrees: the outer planet at
 * 0, the next at `second`, and each one inward the place the angle with the two beyond it
 * requires. That place is one of A (the triple's first number) equally spaced; `branch` says
 * which, per planet from the third outermost inward.
 */
export function laplaceHeld(turns: readonly number[], second: number, branch: readonly number[]): number[] {
  const n = turns.length, phases = new Array<number>(n).fill(0)
  if (n > 1) phases[n - 2] = second
  for (let k = n - 3, i = 0; k >= 0; k--, i++) {
    const [a, b, c] = laplaceTriple(turns, k)
    const v = (0.5 - b * phases[k + 1] - c * phases[k + 2] + (((branch[i] ?? 0) % a) + a) % a) / a
    phases[k] = v - Math.floor(v)
  }
  return phases
}

const MAX_PHASE_CACHE = 64
const cache = new Map<string, readonly number[]>()
/**
 * Where each planet starts, in turns: phases that hold every Laplace angle at 180 degrees and,
 * among those, bunch the planets least. A known chain takes its phases from the table. Any
 * other (a lobby with a saved or a copied world has one more lane) is searched once, with the
 * same seed every time so every player gets the same answer, and kept.
 */
export function spreadPhases(turns: readonly number[]): readonly number[] {
  const key = turns.join(',')
  const known = KNOWN_PHASES[key] ?? cache.get(key)
  if (known) return known
  // A light search: it runs once, in the lobby, when a chain is first met.
  const found = searchPhases(turns, 48, Math.min(900, turns[0] * 16))
  if (cache.size >= MAX_PHASE_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, found)
  return found
}

/**
 * A seeded search among the phases that hold the Laplace angles: `trials` choices of the second
 * planet's place and of each inner planet's branch, keeping the one that bunches least (fewest
 * at the worst, then the worst for the least time).
 */
export function searchPhases(turns: readonly number[], trials: number, samples: number): number[] {
  const n = turns.length
  let seed = 421
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  let best: number[] = laplaceHeld(turns, 0.381966, []), bestScore = bunching(turns, best, samples)
  for (let trial = 0; trial < trials; trial++) {
    const branch = Array.from({ length: Math.max(0, n - 2) }, () => Math.floor(random() * 64))
    const phases = laplaceHeld(turns, random(), branch), score = bunching(turns, phases, samples)
    if (score.most < bestScore.most || (score.most === bestScore.most && score.share < bestScore.share)) { best = phases; bestScore = score }
  }
  return best
}
