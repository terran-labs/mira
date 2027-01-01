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
  windows: Map<number, Window>
  dives: Map<number, Float64Array>
}
// The plan checks every second. A heavy swimmer changes its slope over
// several seconds, even when many neighbours pass in the same instant.
const KNOT = 2
// Allow less than a metre a second for the pass itself, leaving room for the
// ordinary climb along the route and the rise and fall of the stroke.
const RATE = .85
const REACH = 32 // knots each way, enough to ease across the full water column
const COUNT = 2 * REACH + 1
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
      // At a crawl the tips can still climb by the height gained over
      // half a body. The original sections include .12 radians of pitch.
      const tiltA = Math.max(0, RATE * 3.2 - .12 * a.length)
      const tiltB = Math.max(0, RATE * 3.2 - .12 * b.length)
      const level = (reverse ? up : down) * a.length + (reverse ? low : high) * b.length
      gap = Math.max(gap, level + Math.abs(u) * tiltA + Math.abs(v) * tiltB + .35)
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
  if (chart.samples.size >= COUNT * KNOT + 16) chart.samples.delete(chart.samples.keys().next().value!)
  chart.samples.set(t, result)
  return result
}

interface Window {
  near: Sounding
  space: Float64Array
  crossings: Crossing[][]
}

// A crossing has to fit throughout the spline span, including the
// shallower shelf a swimmer will reach while coming out of the dive.
function windowAt(plan: WhaleSharkPlan, chart: Chart, t: number, sample: Sample): Window {
  const held = chart.windows.get(t)
  if (held) return held
  const near = sounding(plan, chart, t, sample)
  const space = new Float64Array(near.bodies.length).fill(Infinity)
  const crossings: Crossing[][] = []
  for (let d = -2 * KNOT; d <= 2 * KNOT; d++) {
    const here = sounding(plan, chart, t + d, sample)
    for (let i = 0; i < space.length; i++) {
      const available = near.bodies[i].p.y - here.bodies[i].bed
      space[i] = Math.min(space[i], Math.max(0, available - .25))
    }
    if (Math.abs(d) > KNOT) continue
    for (const c of here.crossings) {
      const row = crossings[c.lower] ??= []
      const existing = row.find(r => r.upper === c.upper)
      if (existing) existing.gap = Math.max(existing.gap, c.gap)
      else row.push({ ...c })
    }
  }
  const result = { near, space, crossings }
  if (chart.windows.size >= COUNT + 8) chart.windows.delete(chart.windows.keys().next().value!)
  chart.windows.set(t, result)
  return result
}

// A chain of neighbours can require much more depth than a single pair.
// Limit the slope of the whole path, not the contribution of each pair.
// Sweep in both directions so a passing animal starts to make room early.
function spread(row: Float64Array, start: number, step: number): void {
  const last = start + COUNT - 1
  for (let i = start + 1; i <= last; i++) row[i] = Math.max(row[i], row[i - 1] - step)
  for (let i = last - 1; i >= start; i--) row[i] = Math.max(row[i], row[i + 1] - step)
}

function dive(plan: WhaleSharkPlan, chart: Chart, t: number, sample: Sample): Float64Array {
  const held = chart.dives.get(t)
  if (held) return held
  const windows: Window[] = []
  for (let d = -REACH; d <= REACH; d++) windows.push(windowAt(plan, chart, t + d * KNOT, sample))
  const n = windows[REACH].near.bodies.length
  const lift = new Float64Array(n * COUNT).fill(-Infinity), ceiling = new Float64Array(n * COUNT)
  const drop = new Float64Array(n * COUNT), result = new Float64Array(n)

  // Starting at the bottom, pass the bed constraint up to every
  // neighbour. A little lift above a crossing shares the effort.
  for (let i = n - 1; i >= 0; i--) {
    const row = i * COUNT
    for (let k = 0; k < COUNT; k++) {
      const w = windows[k], { p, length } = w.near.bodies[i]
      const top = ceiling[row + k] = Math.max(0, plan.sea - 1 - .12 * length - p.y)
      lift[row + k] = Math.min(top, Math.max(lift[row + k], -w.space[i]))
    }
    spread(lift, row, RATE * KNOT)
    for (let k = 0; k < COUNT; k++) {
      const w = windows[k], bodies = w.near.bodies, contacts = w.crossings[i]
      if (!contacts || bodies[i].p.mood === 'breach') continue
      for (const c of contacts) {
        const j = c.upper * COUNT + k
        const needed = bodies[i].p.y - bodies[c.upper].p.y + c.gap
        lift[j] = Math.max(lift[j], lift[row + k] + needed)
        drop[j] = Math.min(drop[j], -.5 * needed)
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const row = i * COUNT
    for (let k = 0; k < COUNT; k++) {
      const w = windows[k], bodies = w.near.bodies, contacts = w.crossings[i]
      if (contacts) for (const c of contacts) {
        const needed = bodies[i].p.y - bodies[c.upper].p.y + c.gap
        drop[row + k] = Math.max(drop[row + k], drop[c.upper * COUNT + k] + needed)
      }
      drop[row + k] = Math.min(-lift[row + k], Math.max(-ceiling[row + k], drop[row + k]))
    }
    spread(drop, row, RATE * KNOT)
    result[i] = drop[row + REACH]
  }
  if (chart.dives.size >= 24) chart.dives.delete(chart.dives.keys().next().value!)
  chart.dives.set(t, result)
  return result
}

function chartOf(plan: WhaleSharkPlan): Chart {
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
    charts.set(plan, chart = { index, samples: new Map(), windows: new Map(), dives: new Map() })
  }
  return chart
}

// A single pose needs the whole pod and both sides of its depth spline.
// Build one shared window at a time under the entry cover. The extra knot
// at either end covers velocity samples that straddle a knot.
export function* warmPassingSteps(plan: WhaleSharkPlan, t: number, sample: Sample): Generator<void> {
  if (!plan.families.length || !Number.isFinite(t)) return
  const chart = chartOf(plan), k = KNOT * Math.floor(t / KNOT)
  for (let d = -REACH - 2; d <= REACH + 3; d++) {
    windowAt(plan, chart, k + d * KNOT, sample)
    yield
  }
  for (let d = -2; d <= 3; d++) {
    dive(plan, chart, k + d * KNOT, sample)
    yield
  }
}

/** A cubic spline makes the start and end of each dive continuous in velocity. */
export function passingDepth(plan: WhaleSharkPlan, fi: number, mi: number, t: number, sample: Sample): number {
  const chart = chartOf(plan)
  const i = chart.index[fi][mi], k = KNOT * Math.floor(t / KNOT), u = (t - k) / KNOT, v = 1 - u
  return (v ** 3 * dive(plan, chart, k - KNOT, sample)[i]
    + (4 - 6 * u * u + 3 * u ** 3) * dive(plan, chart, k, sample)[i]
    + (4 - 6 * v * v + 3 * v ** 3) * dive(plan, chart, k + KNOT, sample)[i]
    + u ** 3 * dive(plan, chart, k + 2 * KNOT, sample)[i]) / 6
}
