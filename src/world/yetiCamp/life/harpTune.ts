/**
 * What the ice harp plays (#1437). Pure numbers on the room clock: the hands, the frost and the
 * sound all read the same list, so two friends hear and see the same stroke at the same moment.
 *
 * The five blades are tuned to the family's own scale. Under the ice before the harp lies one
 * square plate, held along its edges. Such a plate rings at a pitch in proportion to m squared plus
 * n squared, and nothing in between, so each blade is given the mode nearest its note and takes that
 * mode's pitch. Every figure is then the one its own note draws.
 */
import { hashU, tribeOf } from '../../../audio/song/compose'
import { YETI } from '../../../audio/song/people'

export const HARP_BLADES = 5

/** One standing wave of the plate: sin(m x) sin(n y) + s sin(n x) sin(m y), x and y from 0 to pi. */
export interface PlateFigure { m: number; n: number; s: 1 | -1 }
export interface HarpTuning {
  /** Blade by blade, the shortest and highest first. */
  hz: readonly number[]
  figures: readonly PlateFigure[]
  /** Seconds between two strokes. */
  beat: number
  /** Seconds one of the family's verses lasts. */
  verse: number
}

/** Finer figures than this blur at a few metres on a phone, and coarser ones say little. */
const LEAST = 20, MOST = 90, FINEST = 9
interface Mode { m: number; n: number; q: number }
const modes: Mode[] = []
for (let q = LEAST; q <= MOST; q++) {
  // Of two modes with one pitch keep the one with the smaller step between its waves: the figure is rounder.
  let best: Mode | undefined
  for (let m = 1; m <= FINEST; m++) for (let n = m + 1; n <= FINEST; n++) if (m * m + n * n === q) best = { m, n, q }
  if (best) modes.push(best)
}

const cents = (ratio: number) => 1200 * Math.log2(ratio)
const kept = new Map<number, HarpTuning>()

export function harpTuning(seed: number): HarpTuning {
  const known = kept.get(seed)
  if (known) return known
  const tribe = tribeOf(YETI, seed)
  const scale = [...tribe.cents, tribe.octave]
  let best: { off: number; base: number; picked: Mode[] } | undefined
  // The root and its octave always, and the notes between that the plate can sing most truly.
  for (let a = 1; a < scale.length - 1; a++) for (let b = scale.length === 7 ? a + 1 : a; b < (scale.length === 7 ? scale.length - 1 : a + 1); b++) {
    const notes = scale.filter((_, i) => i !== a && i !== b)
    if (notes.length !== HARP_BLADES) continue
    for (const low of modes) for (const guess of [0, 12, -12, 24, -24]) {
      const picked: Mode[] = [low]
      // How far the plate's own steps lie above the scale's, at most and at least. The base note then splits the difference.
      let above = 0, below = 0
      for (let i = 1; i < notes.length && picked.length === i; i++) {
        let near = Infinity, mode: Mode | undefined
        for (const one of modes) {
          if (one.q <= picked[i - 1].q) continue
          const d = Math.abs(cents(one.q / low.q) + guess - notes[i])
          if (d < near) { near = d; mode = one }
        }
        if (!mode) break
        picked.push(mode)
        const lies = cents(mode.q / low.q) - notes[i]
        above = Math.max(above, lies); below = Math.min(below, lies)
      }
      const off = (above - below) / 2, shift = -(above + below) / 2
      if (picked.length === notes.length && (!best || off < best.off - 1e-6)) {
        best = { off, picked, base: tribe.rootHz * 4 * 2 ** (shift / 1200) / low.q }
      }
    }
  }
  const { picked, base } = best!
  const high = picked.slice().reverse()
  const tuning: HarpTuning = {
    hz: high.map(mode => base * mode.q),
    figures: high.map(({ m, n }, i) => ({ m, n, s: hashU(seed, 1437, i) < .5 ? 1 : -1 })),
    beat: Math.max(1.55, Math.min(1.95, 2.8 * tribe.step)),
    verse: tribe.verse,
  }
  if (kept.size > 8) kept.clear()
  kept.set(seed, tuning)
  return tuning
}

export interface HarpNote {
  /** Room seconds at which the felt meets the ice. */
  time: number
  blade: number
  /** 0 to 1. */
  force: number
  /** When its frost begins to let go: at the next stroke, or after a long breath. */
  until: number
}

const RHYTHMS = [[1, 1, 2, 1, 3], [2, 1, 1, 3], [1, 2, 1, 3], [1, 1, 1, 1, 4]] as const
/** Seconds before the first stroke, to raise the mallet, and after the last, to let it ring. */
export const HARP_LEAD = 1.6, HARP_RING = 4.2

/** One piece between two moments on the room clock: short phrases, mostly by step, home on the lowest blade. */
export function harpNotes(seed: number, from: number, to: number, out: HarpNote[] = []): HarpNote[] {
  out.length = 0
  const { beat } = harpTuning(seed)
  const piece = Math.floor(from)
  let t = from + HARP_LEAD
  for (let phrase = 0; ; phrase++) {
    const u = (k: number) => hashU(seed, piece, phrase * 32 + k)
    const rhythm = RHYTHMS[Math.floor(u(0) * RHYTHMS.length)]
    let length = 0
    for (const beats of rhythm) length += beats
    if (t + length * beat + HARP_RING > to) break
    const home = phrase % 2 ? HARP_BLADES - 1 : 1 + Math.floor(u(1) * 2)
    let blade = Math.floor(u(2) * 4)
    for (const [i, beats] of rhythm.entries()) {
      const last = i === rhythm.length - 1
      if (last && blade !== home) blade = home
      out.push({ time: t, blade, force: (last ? .8 : .58) + .2 * u(8 + i), until: t + Math.min(beats * beat, 5.2) })
      t += beats * beat
      const r = u(16 + i)
      const step = r < .4 ? 1 : r < .75 ? -1 : r < .88 ? 2 : -2
      blade = blade + step < 0 || blade + step >= HARP_BLADES ? blade - step : blade + step
    }
    t += beat
  }
  // Whatever the last phrase was, the piece itself ends at home.
  if (out.length) out[out.length - 1].blade = HARP_BLADES - 1
  return out
}
