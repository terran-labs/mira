/** Passing places for all whale sharks, including families that share an ordinary stop (#1303). */
import { wrapDelta } from '../../../../shared/wrap'
import { BED_CLEARANCE, cellOf, type WhaleSharkPlan, type WhaleSharkFamily } from './plan'

interface Place { x: number; y: number; z: number; fx: number; fz: number; mood: string }
type Sample = (family: WhaleSharkFamily, time: number) => readonly Place[]
interface Body {
  p: Place
  length: number
  fx: number
  fz: number
  bed: number
}
interface Crossing { upper: number; lower: number; gap: number }
interface Sounding { bodies: Body[]; crossings: Crossing[] }
interface Chart {
  index: number[][]
  samples: Map<number, Sounding>
  dives: Map<number, Float64Array>
}
// The plan checks every second. A heavy swimmer changes its slope over
// several seconds, even when many neighbours pass in the same instant.
const KNOT = 3
const EASE = 10
const charts = new WeakMap<WhaleSharkPlan, Chart>()

// Distances from the middle, half-width, height above and below, all in
// body lengths. Allow for roll at the pectorals and pitch at the crescent
// tail. The longer tip points up, so which shark passes under matters.
const sections = [
  [.37, .19, .12, .115],
  [.115, .245, .19, .125],
  [-.155, .15, .12, .11],
  [-.36, .14, .10, .10],
  [-.54, .18, .33, .21],
] as const

function crossingGap(a: Body, b: Body, dx: number, dz: number, reverse: boolean): number {
  let gap = 0
  for (const [u, r, up, down] of sections) {
    const x = dx - u * a.length * a.fx, z = dz - u * a.length * a.fz
    for (const [v, s, high, low] of sections) {
      const sx = x + v * b.length * b.fx, sz = z + v * b.length * b.fz
      const width = r * a.length + s * b.length + .6
      if (sx * sx + sz * sz >= width * width) continue
      gap = Math.max(gap, (reverse ? up : down) * a.length + (reverse ? low : high) * b.length + .25)
    }
  }
  return gap
}

// Whole room seconds, never the previous display frame. A late arrival can
// reconstruct both sides of a pass, including the part before they joined.
function sounding(plan: WhaleSharkPlan, chart: Chart, t: number, sample: Sample): Sounding {
  const held = chart.samples.get(t)
  if (held) return held
  const bodies: Body[] = [], crossings: Crossing[] = []
  const { size, grid } = plan
  for (const family of plan.families) {
    const at = sample(family, t), before = sample(family, t - 1), after = sample(family, t + 1)
    for (let i = 0; i < at.length; i++) {
      const p = at[i], length = family.members[i].length
      const x = wrapDelta(before[i].x, after[i].x, size), z = wrapDelta(before[i].z, after[i].z, size)
      const speed = Math.hypot(x, z)
      const bed = plan.sea - grid.depth[cellOf(grid, size, p.x, p.z)]
      bodies[chart.index[family.index][i]] = { p, length, bed: bed + .12 * length + BED_CLEARANCE * .25, fx: speed > .1 ? x / speed : p.fx, fz: speed > .1 ? z / speed : p.fz }
    }
  }
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i], { p, length } = b
    for (let j = 0; j < i; j++) {
      const a = bodies[j], dx = wrapDelta(a.p.x, p.x, size), dz = wrapDelta(a.p.z, p.z, size)
      const reach = .72 * (length + a.length) + .6
      if (dx * dx + dz * dz > reach * reach) continue
      // Fixed precedence keeps the same animal below all the way through
      // the encounter. Leave a launching adult its way to the surface.
      const gap = crossingGap(a, b, dx, dz, p.mood === 'breach')
      if (!gap) continue
      if (p.mood === 'breach') crossings.push({ upper: i, lower: j, gap })
      else crossings.push({ upper: j, lower: i, gap })
    }
  }
  const result = { bodies, crossings }
  if (chart.samples.size >= 48) chart.samples.delete(chart.samples.keys().next().value!)
  chart.samples.set(t, result)
  return result
}

function dive(plan: WhaleSharkPlan, chart: Chart, t: number, sample: Sample): Float64Array {
  const held = chart.dives.get(t)
  if (held) return held
  const { bodies } = sounding(plan, chart, t, sample)
  const depth = new Float64Array(bodies.length)
  const limit = new Float64Array(bodies.length)
  const surface = new Float64Array(bodies.length)
  for (let i = 0; i < bodies.length; i++) {
    const { p, length } = bodies[i]
    surface[i] = Math.min(0, p.y - (plan.sea - 1 - .12 * length))
    limit[i] = Infinity
  }
  // Keep full clearance through the nearest two knots and ease toward
  // it on both sides. A young animal can pass several adults at a stop.
  const requests: { upper: number; required: number; weight: number }[][] = []
  for (let d = 1 - KNOT - EASE; d < KNOT + EASE; d++) {
    const u = Math.min(1, (KNOT + EASE - Math.abs(d)) / EASE)
    const w = u * u * (3 - 2 * u)
    const here = sounding(plan, chart, t + d, sample)
    // The whole spline span must fit over a shelf. Start levelling off
    // before a shallower cell instead of clipping a dive at its boundary.
    if (Math.abs(d) <= 2 * KNOT) for (let i = 0; i < bodies.length; i++) {
      const space = bodies[i].p.y - here.bodies[i].bed
      limit[i] = Math.min(limit[i], Math.max(0, space - .25))
    }
    for (const c of here.crossings) {
      const { upper, lower, gap } = c
      const required = bodies[lower].p.y - bodies[upper].p.y + gap
      const row = requests[lower] ??= []
      row.push({ upper, required, weight: w })
    }
  }
  // Work back from the bed first. On a shelf the swimmer above has to
  // lift too. Propagate the available depth through the entire group.
  for (let i = bodies.length - 1; i >= 0; i--) {
    if (!requests[i] || bodies[i].p.mood === 'breach') continue
    for (const { upper, required, weight } of requests[i]) {
      const space = limit[i] / weight - required
      limit[upper] = Math.max(surface[upper], Math.min(limit[upper], space))
      // Share the change of depth so the lower swimmer needn't dive
      // the full height of both bodies to get under the other.
      depth[upper] = Math.max(surface[upper], Math.min(depth[upper], -.5 * weight * required))
    }
  }
  for (let i = 0; i < bodies.length; i++) {
    if (bodies[i].p.mood === 'breach') { depth[i] = 0; continue }
    if (requests[i]) for (const { upper, required, weight } of requests[i]) {
      depth[i] = Math.max(depth[i], weight * (depth[upper] + required))
    }
    depth[i] = Math.min(limit[i], depth[i])
  }
  if (chart.dives.size >= 24) chart.dives.delete(chart.dives.keys().next().value!)
  chart.dives.set(t, depth)
  return depth
}

/** A cubic spline makes the start and end of each dive continuous in velocity. */
export function passingDepth(plan: WhaleSharkPlan, fi: number, mi: number, t: number, sample: Sample): number {
  let chart = charts.get(plan)
  if (!chart) {
    // Let the leaders of both families through first, then the next
    // pair. Giving an entire family precedence can drive the last
    // youngster down by the combined height of both groups.
    const index = plan.families.map(() => [] as number[])
    const ranks = Math.max(...plan.families.map(f => f.members.length))
    let n = 0
    for (let rank = 0; rank < ranks; rank++) for (const f of plan.families) {
      if (rank < f.members.length) index[f.index][rank] = n++
    }
    charts.set(plan, chart = { index, samples: new Map(), dives: new Map() })
  }
  const i = chart.index[fi][mi], k = KNOT * Math.floor(t / KNOT), u = (t - k) / KNOT, v = 1 - u
  return (v ** 3 * dive(plan, chart, k - KNOT, sample)[i]
    + (4 - 6 * u * u + 3 * u ** 3) * dive(plan, chart, k, sample)[i]
    + (4 - 6 * v * v + 3 * v ** 3) * dive(plan, chart, k + KNOT, sample)[i]
    + u ** 3 * dive(plan, chart, k + 2 * KNOT, sample)[i]) / 6
}
