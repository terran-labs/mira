/**
 * Where the monument stands and what its road costs, classic against roads that arrive (#1009).
 *
 * The classic monument approach is one straight line from a road to the monument, graded
 * whatever stands in the way. With roads that arrive (terrain.roadArrivals 1) the road is routed
 * over the ground under the outer approaches' limits and the site is chosen among those such a
 * road reaches (src/world/terrain/monumentRoad.ts). That moves the monument. This prints, for
 * each world, both sites and both roads, so the move and what it buys can be read side by side.
 *
 * Each world is built twice, as far as the monument pass, from the same settings. For each build:
 *   SITE   where the monument stands, how far from the arrival pad and from the nearest pad, the
 *          relief round it (the higher of the rise and the fall on rings 65 m and 135 m out: what
 *          the placer scores as drama), and how far the site moved between the two builds.
 *   ROAD   the road the monument pass laid: its length; the deepest cut and fill the monument
 *          pass itself made on its centre line (the ground just before the pass against the
 *          ground just after, read every metre); how many metres of it stand over 9 m from the
 *          ground the pass found; the cells of other roads' flats the pass moved (#1060: none);
 *          and the steepest 4 m step along the centre line and 6 m either side of it, over the
 *          first 60 m (the junction) and over the whole road.
 * With roads that arrive it also says how many tries at a candidate site were passed over for
 * want of a road, and why (a site refused under one tier of the placer's rules is tried again
 * under the next, so one site may be counted more than once).
 *
 * A report, not a check. The check is tests/world/monument-road-slot-1009.test.ts.
 *
 *   npx tsx tools/monument-road-sites.ts                      Alpine, the 12 census seeds
 *   npx tsx tools/monument-road-sites.ts --seeds 2024,349433  other seeds
 *   npx tsx tools/monument-road-sites.ts --only alpine,ares   other kinds (a kind with no
 *                                                             monument road prints its sites only)
 *   npx tsx tools/monument-road-sites.ts --set=terrain.alpineGeomorph:2,terrain.x:1
 *                                                             set world settings after the recipe
 */
import { params } from '../shared/params'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { defaultPasses, generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../src/world/terrain/roadConstants'
import type { Road } from '../src/world/terrain/roads'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const DEFAULT_SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const seeds = (arg('--seeds')?.split(',').map(Number).filter(Number.isFinite)) ?? DEFAULT_SEEDS
const only = arg('--only')?.split(',') ?? ['alpine']
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const kinds = PLANETS.map(p => p.id).filter(id => only.includes(id))
const round = (v: number) => Math.round(v)
const LIMIT = 9

interface Built {
  data: TerrainData
  /** Ground and road distance as the monument pass found them. */
  before: Float32Array
  beside: Float32Array
  /** The road the monument pass laid, if it laid one. */
  road: Road | null
}

function build(seed: number, arrive: boolean): Built | null {
  const settings = { ...currentTerrainSettings(), roadArrivals: arrive ? 1 : 0 }
  const all = defaultPasses()
  const stop = all.findIndex(pass => pass.name === 'monument')
  if (stop < 0) return null
  // (Cast, not annotated: both are set inside the pass, which the checker does not follow.)
  let before = null as Float32Array | null, beside = null as Float32Array | null, roads = 0
  const data = generateTerrain(seed, settings, {
    passes: all.slice(0, stop + 1).map(pass => ({
      name: pass.name,
      run(d: TerrainData) {
        if (pass.name === 'monument') { before = d.heights.slice(); beside = d.roadDist.slice(); roads = d.roads.length }
        pass.run(d)
      },
    })),
  })
  if (!before || !beside) return null
  return { data, before, beside, road: data.roads.length > roads ? data.roads[data.roads.length - 1] : null }
}

/** Height of a grid between its four cells. */
function read(data: TerrainData, grid: Float32Array, x: number, z: number): number {
  const n = data.resolution, half = data.size / 2
  const fx = Math.min(n - 1.001, Math.max(0, (x + half) / data.cell)), fz = Math.min(n - 1.001, Math.max(0, (z + half) / data.cell))
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j, k = j * n + i
  return (grid[k] * (1 - u) + grid[k + 1] * u) * (1 - w) + (grid[k + n] * (1 - u) + grid[k + n + 1] * u) * w
}

/** The road as a point every metre with its direction. */
function everyMetre(road: Road): { x: number; z: number; dx: number; dz: number; along: number }[] {
  const out: { x: number; z: number; dx: number; dz: number; along: number }[] = []
  let along = 0
  for (let t = 0; t < road.points.length - 1; t++) {
    const a = road.points[t], b = road.points[t + 1]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    if (len < 1e-6) continue
    const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len
    for (let d = 0; d < len; d += 1) out.push({ x: a.x + dx * d, z: a.z + dz * d, dx, dz, along: along + d })
    along += len
  }
  return out
}

interface RoadFigures { length: number; cut: number; cutAt: { x: number; z: number }; fill: number; over: number; flats: number; stepJunction: number; step: number }

function measure(b: Built): RoadFigures | null {
  if (!b.road) return null
  const { data, before, beside } = b
  const after = data.heights
  const line = everyMetre(b.road)
  const f: RoadFigures = { length: line.length, cut: 0, cutAt: { x: 0, z: 0 }, fill: 0, over: 0, flats: 0, stepJunction: 0, step: 0 }
  for (const p of line) {
    const d = read(data, before, p.x, p.z) - read(data, after, p.x, p.z)
    if (d > f.cut) { f.cut = d; f.cutAt = p }
    if (-d > f.fill) f.fill = -d
    if (Math.abs(d) > LIMIT) f.over++
  }
  for (let t = 0; t + 4 < line.length; t++) {
    const p = line[t], q = line[t + 4]
    for (const side of [-6, 0, 6]) {
      const rise = read(data, after, q.x - q.dz * side, q.z + q.dx * side) - read(data, after, p.x - p.dz * side, p.z + p.dx * side)
      const run = Math.hypot(q.x - q.dz * side - (p.x - p.dz * side), q.z + q.dx * side - (p.z + p.dx * side))
      const deg = Math.atan2(Math.abs(rise), Math.max(run, 1e-6)) * 180 / Math.PI
      if (deg > f.step) f.step = deg
      if (p.along < 60 && deg > f.stepJunction) f.stepJunction = deg
    }
  }
  for (let k = 0; k < after.length; k++) if (beside[k] <= ROAD_FLAT_HALF && Math.abs(after[k] - before[k]) > 0.01) f.flats++
  return f
}

/** What the placer scores as drama: the higher of the rise and the fall on rings 65 m and 135 m out. */
function relief(data: TerrainData, x: number, z: number, y: number): number {
  let low = y, high = y
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * Math.PI * 2
    for (const r of [65, 135]) {
      const h = read(data, data.heights, x + Math.cos(a) * r, z + Math.sin(a) * r)
      if (h < low) low = h
      if (h > high) high = h
    }
  }
  return Math.max(high - y, y - low)
}

const site = (data: TerrainData): string => {
  const m = data.monument
  if (!m) return 'NO MONUMENT'
  const pads = data.layout.spawns.map(p => Math.hypot(m.x - p.x, m.z - p.z))
  return `x ${round(m.x)} z ${round(m.z)} y ${m.y.toFixed(1)}, radius ${m.radius}, ${round(pads[0])} m from the arrival pad, ${round(Math.min(...pads))} m from the nearest pad, relief round it ${relief(data, m.x, m.z, m.y).toFixed(1)} m`
}
const roadLine = (f: RoadFigures | null): string => f
  ? `${f.length} m long, the monument pass's own deepest cut on its centre line ${f.cut.toFixed(1)} m at x ${round(f.cutAt.x)} z ${round(f.cutAt.z)}, deepest fill ${f.fill.toFixed(1)} m, ${f.over} m of it over ${LIMIT} m${f.cut > LIMIT || f.fill > LIMIT ? ' OVER THE LIMIT' : ''}; cells of other roads' flats moved ${f.flats}; steepest 4 m step ${f.stepJunction.toFixed(1)} degrees in the first 60 m, ${f.step.toFixed(1)} over the whole road`
  : 'none laid'

const table: Record<string, string | number>[] = []
for (const kind of kinds) {
  const row = { kind, worlds: 0, monuments: 0, moved: 0, meanMoveM: 0, classicRoads: 0, classicOverLimit: 0, classicDeepestCutM: 0, routedRoads: 0, routedOverLimit: 0, routedDeepestCutM: 0, routedDeepestFillM: 0, routedWorstStepDeg: 0, routedFlatsMoved: 0, noRoad: 0, sitesPassedOver: 0 }
  for (const seed of seeds) {
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    const classic = build(seed, false), routed = build(seed, true)
    if (!classic || !routed) { console.log(`${kind} seed ${seed}: this world has no monument pass`); continue }
    row.worlds++
    const a = classic.data.monument, b = routed.data.monument
    if (b) row.monuments++
    const moved = a && b ? Math.hypot(a.x - b.x, a.z - b.z) : 0
    if (moved > 1) { row.moved++; row.meanMoveM += moved }
    const fa = measure(classic), fb = measure(routed)
    console.log(`${kind} SITE seed ${seed} classic: ${site(classic.data)}`)
    console.log(`${kind} SITE seed ${seed} routed:  ${site(routed.data)}; ${a && b ? (moved > 1 ? `MOVED ${round(moved)} m` : 'the same site') : 'no comparison'}`)
    console.log(`${kind} ROAD seed ${seed} classic: ${roadLine(fa)}`)
    const note = routed.data.monumentRoad
    const why = note ? Object.entries(note.why).map(([reason, count]) => `${count} ${reason}`).join(', ') : ''
    console.log(`${kind} ROAD seed ${seed} routed:  ${roadLine(fb)}${note ? `; ${note.passed} tries passed over for want of a road${why ? ' (' + why + ')' : ''}${note.road < 0 ? '; NO ROAD: the monument stands without one' : `; its first ${note.mouth * 4} m run inside the reach of the road it leaves`}` : '; roads that arrive did not apply to this world'}`)
    if (fa) { row.classicRoads++; if (fa.cut > LIMIT || fa.fill > LIMIT) row.classicOverLimit++; row.classicDeepestCutM = Math.max(row.classicDeepestCutM, fa.cut) }
    if (fb) {
      row.routedRoads++
      if (fb.cut > LIMIT || fb.fill > LIMIT) row.routedOverLimit++
      row.routedDeepestCutM = Math.max(row.routedDeepestCutM, fb.cut)
      row.routedDeepestFillM = Math.max(row.routedDeepestFillM, fb.fill)
      row.routedWorstStepDeg = Math.max(row.routedWorstStepDeg, fb.step)
      row.routedFlatsMoved += fb.flats
    }
    if (note && note.road < 0) row.noRoad++
    if (note) row.sitesPassedOver += note.passed
  }
  row.meanMoveM = row.moved ? round(row.meanMoveM / row.moved) : 0
  for (const key of ['classicDeepestCutM', 'routedDeepestCutM', 'routedDeepestFillM', 'routedWorstStepDeg'] as const) row[key] = +row[key].toFixed(1)
  table.push(row)
}
console.log(`\nSeeds: ${seeds.join(', ')}${sets.length ? '. Settings: ' + sets.map(([id, v]) => `${id} ${v}`).join(', ') : ''}`)
console.log(`moved: worlds whose monument stands somewhere else with roads that arrive, and meanMoveM over those. classicOverLimit and routedOverLimit: roads the monument pass cut or filled over ${LIMIT} m on their own centre line. noRoad: worlds where no candidate site had a road within the limits, so the monument stands without one. sitesPassedOver: tries at a candidate site refused for want of a road, summed (the placer works through tiers of looser rules, and a site refused in one is tried again in the next).`)
console.table(table)
