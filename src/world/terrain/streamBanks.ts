/**
 * Stream banks (#816): the last thing done to the ground along a stream, once everything has its place.
 *
 * The stream step (lava.ts) runs early. Along a slope its bed follows the ground under its own middle, and where the hill
 * falls away beside it nothing held the water in: it ended in the air, up to 25 m over the slope. Here such a stretch gets
 * its bed and its downhill bank built up, and where that would take a dam, the stream is lowered into the hill first.
 *
 * It runs after the bases, arches, vents, caves, roads and ramps are placed, so all of them stand where they stood, and the
 * ground under each is left alone: beside a footprint a bank rises from nothing (`clearOf`, `toe`). A stretch that comes
 * out with more water in the air than it had, on either side, gets its old bed back.
 */
import { wrapDelta } from '../../../shared/wrap'
import { computeContainedHalfWidths, drapeRiver } from '../water/riverWidth'
import { shapedGround } from '../architecture/baseFootprint'
import { planDistance, toLocal } from './caves/cavernShape'
import { ROAD_DIST_CAP, SPAWN_FLAT_RADIUS, type TerrainData, type TerrainPass } from './generate'
import { findDrops, RIVER_DRAPE_DEPTH, RIVER_LAVA_DEPTH, type LavaRiver } from './lava'
import { perlin, smoothstep, subSeed } from './noise'
import { normalize2, visitNearPolyline } from './raster'
import { ROAD_FLAT_HALF } from './roadConstants'
import { HeightSampler } from './sampler'
import { KIND_VOLCANIC } from './settings'

/** Most the ground is built up under and beside a stream, metres. */
const FILL = 4
/** Most the water is left standing over the ground beside it before it is lowered instead, metres. */
const STAND = Infinity, LOWER = false as boolean
/** The least a bank stands over the water, metres. */
const FREEBOARD = 1.2
/** How wide its top is, in cells: two rows of samples have to lie on it whichever way the stream runs, or its crest is a row of teeth. */
const TOP = 1.8
/** So that it does not look built, its crest swells up to this much higher and its top grows up to this much wider, metres. */
const SWELL = 1.6, LEDGE = 3
/** The slope of its far side, rise over run: at the gentlest and at the steepest. */
const LAY = [0.45, 0.85] as const
/** How steeply its last metres may stand over the hill they run out on, rise over run. */
const TAPER = 0.7
/** The slope of a bank beside a footprint and of a wall cut above lowered water, rise over run. */
const TALUS = 0.6, WALL = 0.7
/** A stream this near a footprint keeps its level, metres, and past `FAR` a footprint no longer counts. */
const HOLD = 12, FAR = 40
/** More water in the air than this counts as worse than it was, metres. */
const SLACK = 0.05
/** The same at the drawn edge, which shifts a little with every change of the ground, metres. */
const EDGE = 0.25
/** The line is walked in steps of this length, metres: a stream's own points lie up to 10 m apart, and on a slope the water hangs between them. */
const STEP = 2
/** The least water a stretch that had more is left with over its bed, metres. */
const SHOAL = 0.3
/** How far up and down the stream a bank runs out, metres. */
const EASE = 12
/** How fast a stream goes down into the hill and comes back out of it, metres per metre. */
const SLIDE = 0.5
/** How often the streams are built again without the stretches that came out worse, before they are left as they were. */
const ROUNDS = 18
/** How much of a stream goes back to its old bed on either side of a place that came out worse, metres. */
const BAR = 8

type Disc = { x: number; z: number; r: number }

/** How much the ground may change `d` metres from a footprint, metres: nothing at its edge, then a bank with a soft toe. */
const toe = (d: number): number => d > 0 ? TALUS * d * d / (d + 2) : 0

/** Metres to the nearest ground something stands on, 0 on it, FAR at most. A sample shapes the ground a cell away, so that far counts as footprint. */
function clearOf(data: TerrainData): (x: number, z: number, i: number) => number {
  const { size, cell } = data, near = cell * Math.SQRT2, discs: Disc[] = [], local = { s: 0, t: 0 }
  const keep = (p: { x: number; z: number }, r: number): void => { discs.push({ x: p.x, z: p.z, r: r + near }) }
  for (const p of data.layout.spawns) keep(p, SPAWN_FLAT_RADIUS + 4)
  for (const p of data.spaceBases ?? []) for (const d of shapedGround(p)) keep(d, d.r)
  if (data.monument) keep(data.monument, data.monument.radius * data.monument.scale)
  for (const p of data.architectures ?? []) keep(p, p.radius * p.scale)
  for (const p of data.arches ?? []) keep(p, p.halfSpan + 2 * p.pierRadius)
  // A spring is its pool and its mouth. The clearing the survey keeps round them, up to 45 m, is open ground.
  for (const p of data.caves ?? []) { keep(p, p.halfWidth + p.wallThick); keep({ x: p.poolX, z: p.poolZ }, p.poolRadius + 1) }
  for (const p of data.vents) keep(p, Math.max(2, p.size))
  for (const p of data.inlandLakes ?? []) keep(p, p.radius + 1)
  if (data.lava.lake) keep(data.lava.lake, data.lava.lake.radius + 1)
  for (const p of data.lava.pools) keep(p, p.radius + 1)
  for (const r of data.lava.rivers) if (r.source) keep(r.source, r.source.radius + 1)
  const ascent = data.alpineAscent
  if (ascent) for (const c of [ascent.crest, ...ascent.branches.map(b => b.turnaround)]) keep(c, c.turnRadius)
  return (x, z, i) => {
    const road = data.roadDist[i]
    let free = road >= ROAD_DIST_CAP ? FAR : Math.min(FAR, road - ROAD_FLAT_HALF - 1 - near)
    for (const d of discs) {
      if (!(free > 0)) return 0
      const dx = wrapDelta(x, d.x, size), dz = wrapDelta(z, d.z, size), far = d.r + FAR
      if (Math.abs(dx) < far && Math.abs(dz) < far) free = Math.min(free, Math.hypot(dx, dz) - d.r)
    }
    for (const c of data.caverns ?? []) {
      if (!(free > 0)) return 0
      const reach = c.clearRadius + c.length + 40
      if (Math.abs(wrapDelta(x, c.centreX, size)) > reach || Math.abs(wrapDelta(z, c.centreZ, size)) > reach) continue
      toLocal(c, x, z, local)
      free = Math.min(free, planDistance(c, local.s, local.t) - 6 - near)
    }
    return Math.max(0, free)
  }
}

/** How a bank wanders at one place: how much higher its crest is, how much wider its top, and how steep its far side. */
interface Shape { up: number; out: number; lay: number }

/**
 * Swells of some 13 and 28 metres: on a ground of 4 m cells anything shorter comes out as teeth. They only ever add to
 * what the water needs. Beside a footprint the bank is even.
 */
function shapeAt(x: number, z: number, seed: number, clear: number): Shape {
  const swell = (length: number, k: number) => smoothstep(0.25, 0.75, 0.5 + 0.5 * perlin(x / length, z / length, seed + k)), free = smoothstep(HOLD, FAR, clear)
  return { up: free * SWELL * (0.7 * swell(28, 0) + 0.3 * swell(13, 1)), out: free * LEDGE * swell(24, 2), lay: TALUS + free * (LAY[0] + (LAY[1] - LAY[0]) * swell(31, 3) - TALUS) }
}

/** A place on a stream's line. `at` counts along the stream's own points. */
interface Step { x: number; z: number; at: number }

function walk({ points }: LavaRiver): Step[] {
  const out: Step[] = []
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / STEP))
    for (let k = 0; k < n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, z: a.z + (b.z - a.z) * k / n, at: i + k / n })
  }
  const last = points[points.length - 1]
  out.push({ x: last.x, z: last.z, at: points.length - 1 })
  return out
}

/** The value of a list between two of its places. */
function mix(list: ArrayLike<number>, at: number): number {
  const a = Math.min(list.length - 2, Math.floor(at)), t = at - a
  return list[a] * (1 - t) + list[a + 1] * t
}

/** Which way is across the line at step `i`. */
function across(line: readonly Step[], i: number): [number, number] {
  const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], [dx, dz] = normalize2(b.x - a.x, b.z - a.z)
  return [-dz, dx]
}

/**
 * Where the water is drawn at each step, metres (water/falls.ts drapeRiver): the planned line, but never more than a
 * river's depth over the ground under it. Where a cliff falls faster than the bed was carved, the plan runs on in the air.
 */
function drawnLine(data: TerrainData, r: LavaRiver, line: readonly Step[], plan: ArrayLike<number>, ground: HeightSampler): Float64Array {
  const drapes = data.settings.kind !== KIND_VOLCANIC || !!data.settings.riverSeating, floor = data.settings.riverSeating ? r.pool.surface : -Infinity
  return Float64Array.from(line, ({ x, z, at }) => { const y = mix(plan, at), bed = ground.heightAt(x, z); return drapes ? Math.max(bed + 0.15, Math.min(y, Math.max(bed + RIVER_DRAPE_DEPTH, floor))) : y })
}

/** How far the water stands over its bank at each step, metres, left and right in turn: above 0 it is not held there. */
function openness(line: readonly Step[], level: Float64Array, ground: HeightSampler, half: number): Float64Array {
  const open = new Float64Array(line.length * 2)
  for (let i = 0; i < line.length; i++) {
    const { x, z } = line[i], [nx, nz] = across(line, i)
    for (const side of [0, 1]) {
      const sign = side * 2 - 1, at = (d: number): number => ground.heightAt(x + nx * sign * d, z + nz * sign * d)
      let bank = -Infinity
      for (let d = 1; d <= half + 0.5; d += 0.5) bank = Math.max(bank, Math.min(at(d + 1.25), at(d + 1.85)))
      open[i * 2 + side] = level[i] - bank
    }
  }
  return open
}

/** The stream's new surface: at most STAND over its lower bank, low enough for a whole bank (`short`), never rising downstream, and as it was wherever `held`. */
function lowered(flow: Float64Array, open: Float64Array, short: Float64Array, held: Uint8Array): Float64Array {
  const n = flow.length, y = flow.slice(), least = new Float64Array(n), fall = 0.003 * STEP
  let need = -Infinity
  for (let i = n - 1; i >= 0; i--) {
    need = held[i] ? Math.max(need, y[i]) : need + fall
    least[i] = Math.min(y[i], need)
  }
  for (let i = 0, last = Infinity; i < n; i++) {
    const down = Math.max(0, open[i * 2] - STAND, open[i * 2 + 1] - STAND, short[i])
    if (!held[i]) y[i] = Math.min(y[i], Math.max(least[i], Math.min(last - fall, down > 0 ? y[i] - down : Infinity)))
    last = y[i]
  }
  return y
}

/** One stream while its banks are built: how it was, what may not change, and which cross section each sample is nearest to. */
interface Work {
  r: LavaRiver
  line: Step[]
  wet: number
  crestTo: number
  /** Where a cut above lowered water has run out, and where a built bank has. */
  cutTo: number
  reach: number
  was: number[]
  /** The drawn water, and the lowest line over it that never climbs downstream: what the banks are built for. */
  drawn: Float64Array
  flow: Float64Array
  before: Float64Array
  frayed: Float64Array
  /** How deep the plan lay over the ground at each step, metres. */
  deep: Float64Array
  /** How far the water has to come down before the whole top of its bank is within reach of the fill, metres. */
  short: Float64Array
  held: Uint8Array
  /** 1: the bed and the water stay as they were, and only a bank beside it runs out here. 2: nothing changes. */
  barred: Uint8Array
  taken: Uint8Array
  /** `most`: how much the sample may change, metres. */
  nearest: Map<number, { d: number; at: number; most: number; shape: Shape }>
  /** The steps a sample of ground lies across from: step, distance and how far off straight across, in turn. Its bank has to hold all of them. */
  beside: Map<number, number[]>
}

function survey(data: TerrainData, r: LavaRiver, clear: (x: number, z: number, i: number) => number, ground: HeightSampler): Work {
  const { cell, resolution: n } = data, half = data.size / 2, line = walk(r), count = line.length, ends = r.points.length - (r.seaMouth ? 10 : 5)
  const wet = r.width / 2, crestTo = wet + Math.max(5.5, cell * TOP), cutTo = crestTo + FILL / TALUS + cell, reach = cutTo + LEDGE
  const index = (x: number, z: number): number => Math.min(n - 1, Math.max(0, Math.round((z + half) / cell))) * n + Math.min(n - 1, Math.max(0, Math.round((x + half) / cell)))
  const held = new Uint8Array(count), taken = new Uint8Array(data.heights.length)
  for (let i = 0; i < count; i++) {
    const p = line[i], [nx, nz] = across(line, i)
    // Its spring, its end and any water it runs into keep their level, and so does a stream beside a footprint.
    if (p.at < 3 || p.at >= ends) held[i] = 1
    else for (const d of [-wet - 3, 0, wet + 3]) if (clear(p.x + nx * d, p.z + nz * d, index(p.x + nx * d, p.z + nz * d)) < HOLD) held[i] = 1
  }
  // No bank is raised in another stream's bed.
  for (const other of data.lava.rivers) if (other !== r) {
    const end = other.tributary ? other.points[other.points.length - 1] : null
    for (let i = 0; i < count; i++) if (end && Math.hypot(line[i].x - end.x, line[i].z - end.z) < r.width + 8) held[i] = 1
    visitNearPolyline(data, other.points, false, other.width / 2 + 6, i => { taken[i] = 1 })
  }
  // Nearest cross section once per sample, as in the stream step: the lowest of several would undercut a drop.
  const nearest: Work['nearest'] = new Map(), seed = subSeed(data.seed, 91), even: Shape = { up: 0, out: 0, lay: TALUS }
  visitNearPolyline(data, line, false, reach, (i, d, seg, t) => { const q = nearest.get(i); if (!q || d < q.d) nearest.set(i, { d, at: seg + t, most: 0, shape: even }) })
  for (const [i, q] of nearest) { const x = (i % n) * cell - half, z = Math.floor(i / n) * cell - half, free = clear(x, z, i); q.most = toe(free); q.shape = shapeAt(x, z, seed, free) }
  // Inside a bend the nearest water is often further down the stream, and lower, than the water the bank has to hold.
  const beside = new Map<number, number[]>(), far = Math.ceil((crestTo + LEDGE + cell) / cell)
  for (let j = 0; j < count; j++) {
    const { x, z } = line[j], [nx, nz] = across(line, j), ix = Math.round((x + half) / cell), iz = Math.round((z + half) / cell)
    for (let b = Math.max(0, iz - far); b <= Math.min(n - 1, iz + far); b++) for (let a = Math.max(0, ix - far); a <= Math.min(n - 1, ix + far); a++) {
      const dx = a * cell - half - x, dz = b * cell - half - z, d = Math.abs(dx * nx + dz * nz), along = Math.abs(dx * nz - dz * nx)
      if (along > cell * 0.6 || d < wet + 0.9 || d > crestTo + LEDGE + cell) continue
      const i = b * n + a, list = beside.get(i)
      if (list) list.push(j, d, along); else beside.set(i, [j, d, along])
    }
  }
  const was = r.points.map(p => p.y), drawn = drawnLine(data, r, line, was, ground), flow = drawn.slice()
  for (let i = count - 2; i >= 0; i--) flow[i] = Math.max(flow[i], flow[i + 1])
  // Where the hill falls away faster than the fill can follow, the crest would be the hill's own, a tooth at every sample
  // that happens to lie near the water. There the stream goes down until its bank can have its whole top.
  const short = new Float64Array(count)
  if (LOWER) for (const [i, list] of beside) {
    const q = nearest.get(i)
    if (!q || taken[i]) continue
    const top = data.heights[i] + Math.min(FILL, q.most, (reach - q.d) * TAPER)
    for (let k = 0; k < list.length; k += 3) if (list[k + 1] <= crestTo) short[list[k]] = Math.max(short[list[k]], flow[list[k]] + FREEBOARD + q.shape.up - list[k + 2] - top)
  }
  for (let i = 1; i < count; i++) short[i] = Math.max(short[i], short[i - 1] - STEP * SLIDE)
  for (let i = count - 2; i >= 0; i--) short[i] = Math.max(short[i], short[i + 1] - STEP * SLIDE)
  return { r, line, wet, crestTo, cutTo, reach, was, drawn, flow, short, before: openness(line, drawn, ground, wet), frayed: hanging(data, r, line, ground), deep: depths(line, was, ground), held, barred: new Uint8Array(count), taken, nearest, beside }
}

function bankStream(data: TerrainData, work: Work, base: Float32Array): void {
  const { heights: h } = data, { r, line, wet, crestTo, cutTo, reach, was, drawn, flow, short, before, held, barred, taken, nearest, beside } = work
  const count = line.length, fixed = held.map((v, i) => v | barred[i])
  // The plan is drawn between the stream's own points: a stretch that keeps its water needs the point on either side of it.
  const own = line.flatMap(({ at }, i) => Number.isInteger(at) ? [i] : [])
  for (let i = 0; i < count; i++) if (barred[i]) fixed[own[Math.floor(line[i].at)]] = fixed[own[Math.ceil(line[i].at)]] = 1
  const y = lowered(flow, before.map((v, k) => v + flow[k >> 1] - drawn[k >> 1]), short, fixed)
  // Where the water is not held, or has been lowered, with a soft end up and down the stream.
  const weight = Float64Array.from(line, (_, i) => !barred[i] && (Math.max(before[i * 2], before[i * 2 + 1]) > -0.1 || y[i] < flow[i] - 0.02) ? 1 : 0)
  for (let i = 1; i < count; i++) if (!barred[i]) weight[i] = Math.max(weight[i], weight[i - 1] - STEP / EASE)
  for (let i = count - 2; i >= 0; i--) if (!barred[i]) weight[i] = Math.max(weight[i], weight[i + 1] - STEP / EASE)
  // Beside a stretch that keeps its old bed the bank does not stop short: it runs out along it, outside the water.
  const bank = weight.slice()
  for (let i = 1; i < count; i++) if (barred[i] < 2) bank[i] = Math.max(bank[i], bank[i - 1] - STEP / EASE)
  for (let i = count - 2; i >= 0; i--) if (barred[i] < 2) bank[i] = Math.max(bank[i], bank[i + 1] - STEP / EASE)
  // The plan stays where it was, except over lowered water; the bed lies as deep under the water as it is drawn.
  const plan = was.slice()
  line.forEach(({ at }, i) => { if (Number.isInteger(at) && y[i] < flow[i] - 0.001) plan[at] = y[i] })
  for (let i = plan.length - 2; i >= 0; i--) plan[i] = Math.max(plan[i], plan[i + 1])
  const depth = line.map(({ at }, i) => { const top = mix(plan, at); y[i] = Math.min(y[i], top); return Math.min(RIVER_DRAPE_DEPTH, RIVER_LAVA_DEPTH + top - y[i]) })
  for (const [i, { d, at, most, shape: { up, out: ledge, lay } }] of nearest) {
    const w = mix(weight, at), b = d < wet + 0.9 ? w : mix(bank, at)
    if (!(b > 0) || taken[i] || !(most > 0)) continue
    const surface = mix(y, at), cut = mix(flow, at) - surface, out = Math.max(0, d - wet * 0.55) / wet
    const over = FREEBOARD + up, top = crestTo + ledge, bed = surface - mix(depth, at) + 2.4 * out * out, crest = surface + over
    const limit = (change: number) => Math.max(-most, Math.min(most, change))
    // The hill comes down with the water, by no more than the water does and not at all at the edge of the reach: a
    // cliff over the stream stays the cliff it was.
    if (cut > 0.02) h[i] += limit(Math.min(0, Math.max(d <= wet + 0.65 ? bed : crest + (d - wet) * WALL, h[i] - cut * (1 - smoothstep(crestTo, cutTo, d))) - h[i])) * w
    let least = d < wet + 0.9 ? bed + Math.max(0, crest - bed) * smoothstep(wet * 0.72, wet + 0.9, d) : crest - Math.max(0, d - top) * lay
    const list = d < wet + 0.9 ? undefined : beside.get(i)
    // Straight across counts in full, up and down the stream less: on a steep stream the crest would climb in steps.
    if (list) for (let k = 0; k < list.length; k += 3) if (weight[list[k]] >= 1) least = Math.max(least, y[list[k]] + over - list[k + 2] - Math.max(0, list[k + 1] - top) * lay)
    if (h[i] < least) h[i] += limit(Math.min(least, Math.max(h[i], base[i] + Math.min(FILL, (reach - d) * TAPER))) - h[i]) * b
  }
  r.points.forEach((p, i) => { p.y = plan[i] })
}

/**
 * The most water in the air at the drawn edge near each step, metres, left and right in turn. Asked of the very line and
 * width the ribbon is made with: it narrows over a lip and by its neighbours, so no coarser line ends where it does.
 */
function hanging(data: TerrainData, r: LavaRiver, line: readonly Step[], ground: HeightSampler): Float64Array {
  const hot = data.settings.kind === KIND_VOLCANIC, seated = !!data.settings.riverSeating, air = new Float64Array(line.length * 2)
  const plan = r.points.map(p => p.y)
  const drawn = hot && !seated ? walk(r).map(({ x, z, at }) => ({ x, y: mix(plan, at), z })) : drapeRiver(ground, r.points, () => -Infinity, seated ? r.pool.surface : -Infinity)
  const widths = computeContainedHalfWidths(ground, drawn, r.width / 2, undefined, true, hot)
  for (let i = 0, k = 0; i < drawn.length; i++) {
    const { x, y, z } = drawn[i], a = drawn[Math.max(0, i - 1)], b = drawn[Math.min(drawn.length - 1, i + 1)], [dx, dz] = normalize2(b.x - a.x, b.z - a.z)
    const far = (j: number): number => Math.hypot(line[j].x - x, line[j].z - z)
    while (k + 1 < line.length && far(k + 1) <= far(k)) k++
    for (const side of [0, 1]) {
      const d = side ? widths[i].right + 0.6 : -widths[i].left - 0.6
      air[k * 2 + side] = Math.max(air[k * 2 + side], y - ground.heightAt(x - dz * d, z + dx * d))
    }
  }
  return air
}

/** How deep a stream's plan lies over the ground at each step, metres. */
const depths = (line: readonly Step[], plan: ArrayLike<number>, ground: HeightSampler): Float64Array => Float64Array.from(line, ({ x, z, at }) => mix(plan, at) - ground.heightAt(x, z))

/**
 * Where a stream came out with more water in the air than it had, on either side, or run aground, where it was lowered
 * and the ground could not follow: step numbers. `drawn`: at the edge the water is drawn to.
 */
function spoilt(data: TerrainData, { r, line, wet, before, frayed, deep }: Work, ground: HeightSampler, drawn: boolean): number[] {
  const plan = r.points.map(p => p.y), level = drawnLine(data, r, line, plan, ground), out: number[] = []
  depths(line, plan, ground).forEach((d, i) => { if (d < Math.min(SHOAL, deep[i] - SLACK)) out.push(i) })
  if (drawn) {
    // The edge slides along with the bank, so a place is held against the worst within a step of it.
    const after = hanging(data, r, line, ground)
    for (let k = 0; k < after.length; k++) if (after[k] > Math.max(EDGE, frayed[k], frayed[k - 2] ?? 0, frayed[k + 2] ?? 0) + EDGE) out.push(k >> 1)
  } else {
    const after = openness(line, level, ground, wet)
    for (let k = 0; k < after.length; k++) if (Math.max(0, after[k]) > Math.max(0, before[k]) + SLACK) out.push(k >> 1)
  }
  return out
}

export const streamBanksPass: TerrainPass = {
  name: 'streamBanks',
  run(data) {
    if (!data.settings.waterwaysV2) return
    const { heights: h, resolution: n, size } = data, before = h.slice(), clear = clearOf(data), ground = new HeightSampler(data)
    const all = data.lava.rivers.filter(r => r.points.length >= 9).map(r => survey(data, r, clear, ground))
    // The Archipelago's stepped falls are shaped by their own pass: watched here, never built.
    const built = all.filter(w => !w.r.cascade)
    if (!built.length) return
    for (let round = 0; ; round++) {
      for (const w of built) bankStream(data, w, before)
      let worse = all.map(w => spoilt(data, w, ground, false))
      if (worse.every(list => !list.length)) worse = all.map(w => spoilt(data, w, ground, true))
      if (round === ROUNDS || worse.every(list => !list.length)) break
      h.set(before)
      for (const w of built) w.r.points.forEach((p, i) => { p.y = w.was[i] })
      const barred = built.map(w => w.barred.slice())
      // The stretch keeps what it had, and so does any other stream beside it: one stream's cut can be the next one's bank.
      for (const [k, list] of worse.entries()) for (const i of list) {
        const { r, line } = all[k], q = line[i]
        for (const [m, w] of built.entries()) {
          // Still not settled: first that stream, then every stream, stays as it was.
          if (round >= ROUNDS - 2 && (w.r === r || round === ROUNDS - 1)) { w.barred.fill(2); continue }
          for (let j = 0; j < w.barred.length; j++) if (w.r === r ? Math.abs(j - i) * STEP <= BAR : Math.hypot(wrapDelta(w.line[j].x, q.x, size), wrapDelta(w.line[j].z, q.z, size)) < w.reach) {
            // Worse a second time, with only a bank running out there: then without it.
            w.barred[j] = Math.max(w.barred[j], barred[m][w.r === r ? i : j] ? 2 : 1)
          }
        }
      }
    }
    for (const { r } of built) {
      // A new list: whoever asked for the water's height before this step left the old heights compiled under the old one (lava.ts).
      r.points = r.points.slice()
      r.drops = findDrops(r.points)
    }
    // The tile's first and last rows are one line of ground.
    for (let k = 0; k < n; k++) for (const [a, b] of [[k * n, k * n + n - 1], [k, (n - 1) * n + k]]) {
      const v = Math.abs(h[a] - before[a]) >= Math.abs(h[b] - before[b]) ? h[a] : h[b]
      if (h[a] !== before[a] || h[b] !== before[b]) h[a] = h[b] = v
    }
    // A cave remembers its hill as it was before the cave: where that is still the ground, it stays the ground.
    for (const { ground: g } of data.caverns ?? []) for (let z = 0; z < g.nz; z++) for (let x = 0; x < g.nx; x++) {
      const i = (g.iz0 + z) * n + g.ix0 + x, k = z * g.nx + x
      if (h[i] !== before[i] && Math.abs(g.heights[k] - before[i]) < 1e-3) g.heights[k] = h[i]
    }
  },
}
