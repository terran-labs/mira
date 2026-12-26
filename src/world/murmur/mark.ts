/**
 * The Murmur on the map and in Search (issue #1094): one place and one mark for the whole flock.
 *
 * A flock has no one body, so its place is its middle: the bird half way along the ribbon while it
 * flies loose, and the middle of the drawing while it holds one. Loose, it is about 90 m from end to
 * end, 150 m at most, near enough the width of the mark on the map. So the mark keeps one size.
 */
import { RIBBON, SLOW_HZ, T_GATHER, T_RELEASE, WANDER, type MurmurFrame } from './score'

const wave = (phase: number): number => Math.sin(phase * Math.PI * 2)
const smooth = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Where the flock is at frame `f`, whoever it is drawing for and when it is resting. */
export function murmurPlace(f: MurmurFrame, out: { x: number; y: number; z: number }): typeof out {
  // The loose path of `Murmur.ts`, for the bird in the middle.
  const back = RIBBON / 2, p = (i: number): number => f.slow[i] - back * SLOW_HZ[i]
  const x = f.centre[0] + wave(p(0)) * WANDER.x[0] + wave(p(2) + 0.16) * WANDER.x[1]
  const z = f.centre[2] + wave(p(1) + 0.21) * WANDER.z[0] + wave(p(3)) * WANDER.z[1]
  // Birds gather and let go over a few seconds, and the middle of the flock goes with them.
  const held = smooth(T_GATHER + 0.5, T_GATHER + 4, f.u) * (1 - smooth(T_RELEASE, T_RELEASE + 6, f.u)) * f.near
  out.x = x + (f.anchor[0] - x) * held
  out.y = f.centre[1] + (f.anchor[1] - f.centre[1]) * held
  out.z = z + (f.anchor[2] - z) * held
  return out
}

/** The mark, as SVG path data about 17 units across: a spiral of dots, spaced so that none ever merge. */
export function murmurMarkPath(): string {
  const INNER = 1.2, OUTER = 8.6, TURNS = 1.35, FROM = 0.3
  let out = ''
  for (let k = 0; k <= 1;) {
    const r = INNER + (OUTER - INNER) * k, way = FROM + TURNS * Math.PI * 2 * k, dot = (1.7 - 0.55 * k).toFixed(2)
    const x = Math.cos(way) * r, y = (Math.sin(way) * r).toFixed(2)
    const left = (x - Number(dot)).toFixed(2), right = (x + Number(dot)).toFixed(2)
    out += `M${right} ${y}A${dot} ${dot} 0 1 0 ${left} ${y}A${dot} ${dot} 0 1 0 ${right} ${y}Z`
    k += 4.3 * (1 - 0.25 * k) / Math.hypot(OUTER - INNER, r * TURNS * Math.PI * 2)
  }
  return out
}
