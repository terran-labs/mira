import { smoothstep } from '../noise'
import type { CavernPlacement } from './cavernShape'

function softMax(a: number, b: number) {
  return Math.max(a, b) + Math.max(0, 0.05 - Math.abs(a - b)) ** 2 / 0.2
}

/** u measures metres from the turnaround towards the wall, v follows the beds.
 * The quiet side of the pool extends under rock. The other side grows calcite.
 * Keep the whole turning circle shallow, including the approach from the fork. */
export function fanBed(c: CavernPlacement, u: number, v: number, clearance: number, grade: number): number {
  const tall = c.kind !== 'volcano-chamber'
  const side = tall ? -v : v
  const phase = (c.seed & 255) * 0.02454
  const r = Math.hypot(u - 3.4, (side - 0.4) * 1.12)
  const shore = r + 0.38 * Math.sin(v * 0.67 + phase) + 0.26 * Math.cos(u * 0.59 + v * 0.48)
  // Rounded intersections of the lane, the sloping bank and the deeper
  // side channel. Taking the steeper surface avoids adding the gradients.
  const ramp = (shore - 7.55) * 0.061
  const bank = softMax(-0.105, -softMax(-grade, -ramp))
  // Keep one whole floor cell beside the lane on the gentle grade. Otherwise
  // a triangle connecting the channel to the lane cuts across the turn.
  const channel = softMax(-0.56, softMax(0.29 - 0.237 * clearance, 0.48 - 0.185 * side))
  const outer = (r - 10.05) * 0.206
  const wall = (Math.hypot(u, side) - c.mineralPool!.radius / 0.64 + 1.1) * 0.235
  const bed = -softMax(-bank, -softMax(channel, softMax(wall, outer)))
  if (clearance <= 0.4 || u < 5 || u > 15 || Math.abs(v) > 8) return bed

  // Overlapping lobes grow towards the source. Round each contour in height
  // rather than laying separate rims on top. Runnels cut across the contours.
  const x = side + 0.15 * Math.sin(2.2 * u + side)
  const y = u + 0.15 * Math.cos(x * 2.5 + u)
  function lobe(across: number, reach: number, width: number, tilt: number) {
    const d = x - across
    return Math.exp(-((d / width) ** 2) - ((y - reach + d * tilt) / 2.6) ** 2)
  }
  const mound = (tall ? 1.52 : 1.68) * lobe(-1.7, 11.9, tall ? 1.85 : 2.35, 0.37)
    + 0.91 * lobe(1.5, 11.25, 1.51, -0.48) + 0.65 * lobe(-4.75, 10, 1.46, 0.13)
    + 0.29 * lobe(-3.72, 8.8, 1.36, 0.41)
  // Leave the submerged part of the channel clear of the steep lobe faces.
  const rise = mound * smoothstep(0.95, 2.8, clearance) * smoothstep(4.4, 2.4, side)
    * smoothstep(5, 7, u) * smoothstep(15, 13, u) * smoothstep(8, 5.6, Math.abs(v))
  const q = bed + rise
  const run = Math.abs(x + 0.39 * Math.sin(y * 1.65) + 0.42)
  const strength = smoothstep(0.1, 0.57, rise) * smoothstep(0, 0.64, run)
  const levels = tall ? [-0.07, 0.41, 0.89, 1.36] : [-0.04, 0.11, 0.43, 0.87, 1.21, 1.47]
  for (let i = 1; i < levels.length; i++) {
    const a = levels[i - 1], b = levels[i]
    if (q < a || q > b) continue
    const t = (q - a) / (b - a)
    return q + strength * (b - a) * (smoothstep(0.31, 0.69, t) - t)
  }
  return q
}
