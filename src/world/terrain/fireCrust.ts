import type { TerrainLayout } from './generate'
import type { TerrainSettings } from './settings'
import { hash2, smoothstep } from './noise'

/** The fracture runs along v. Integer counts close both axes at the seam.
 * Each leg is straight. Its offset is shared by neighbouring joints, so
 * the ground between them can narrow but the ridges cannot cross. */
function fracturePlan(l: TerrainLayout, s: TerrainSettings) {
  const size = l.half * 2
  const broken = smoothstep(.2, .68, s.cragDensity)
  const high = smoothstep(124, 182, s.mesaHeight)
  const rows = Math.max(3, Math.round(size / (65 - 17 * broken - 12 * high)))
  const cols = Math.max(3, Math.round(size / (166 - 104 * broken - 40 * high)))
  const pitch = size / rows, span = size / cols
  const alongX = Math.abs(l.windX) > Math.abs(l.windZ)
  const sign = l.windX * l.windZ < 0 ? -1 : 1
  const drift = sign * Math.round(rows * (.22 + .21 * broken + .39 * high)) / rows
  const shifts = new Float32Array(cols + 1)
  for (let j = 0; j <= cols; j++) {
    shifts[j] = (hash2(0, j % cols, l.seeds.dune) / 4294967296 - .5) * span * (.38 + .52 * broken)
  }
  const legs = []
  for (let j = 0; j < cols; j++) for (let i = 0; i < rows; i++) {
    const h = hash2(i, j, l.seeds.ridge)
    const shift = (k: number) => ((hash2(i, k % cols, l.seeds.spire) & 255) / 255 - .5) * pitch * .43
    const start = shift(j), change = shift(j + 1) - start
    const slope = drift + (shifts[j + 1] - shifts[j] + change) / span
    const normal = 1 / Math.sqrt(1 + slope * slope)
    // The inside faces open only in the middle of a leg. The ends
    // close at ground level, leaving a run out of the crack.
    const gap = (h & 15) === 0 ? 18 : 4 + ((h >>> 4) & 7) * (.95 - .43 * broken)
    const rise = 8.1 + ((h >>> 7) & 7) * .22
    const endA = ((h >>> 16) & 15) * .011, endB = ((h >>> 20) & 15) * .011
    legs.push({ start, change, normal, slope, gap, rise, bias: ((h >>> 11) & 7) * .18 - .63, endA, endB })
  }
  return { rows, cols, pitch, span, drift, shifts, legs, alongX, high, broken }
}

type Plan = ReturnType<typeof fracturePlan>
const plans = new WeakMap<TerrainLayout, Plan>()

export function fractures(l: TerrainLayout, s: TerrainSettings) {
  let plan = plans.get(l)
  if (!plan) plans.set(l, plan = fracturePlan(l, s))
  return plan
}

export interface Crust { glass: number }

/** Two faces of a fold. Across the last 20 m the outer face steepens
 * toward the lip. Across the opening the broken inner face drops away. */
export function pressure(l: TerrainLayout, s: TerrainSettings, x: number, z: number, mask: Crust) {
  const p = fractures(l, s)
  const v = (p.alongX ? z : x) + l.half
  const j = Math.min(p.cols - 1, Math.max(0, Math.floor(v / p.span)))
  const t = v / p.span - j
  const u = (p.alongX ? x : z) + l.half - v * p.drift - p.shifts[j] - (p.shifts[j + 1] - p.shifts[j]) * t
  const first = Math.floor(u / p.pitch)
  let height = 0
  mask.glass = 0
  for (let i = first; i <= first + 1; i++) {
    const leg = p.legs[j * p.rows + (i + p.rows * 2) % p.rows]
    const taper = smoothstep(0, .16, Math.min(t - leg.endA, 1 - leg.endB - t))
    const d = (u - i * p.pitch - leg.start - leg.change * t) * leg.normal
    const gap = leg.gap * taper
    const back = Math.abs(d) - gap
    const toe = Math.max(0, 1 - Math.max(0, back) / 24)
    const peak = (leg.rise + (d < 0 ? -leg.bias : leg.bias)) * taper
    const relief = peak * toe * toe - Math.min(peak * .87, Math.max(0, -back) * 1.48)
    height = Math.max(height, relief)
    mask.glass = Math.max(mask.glass, taper * smoothstep(15, 9, back))
  }
  return height
}
