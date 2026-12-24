/**
 * Where the monument stands and what its road costs, classic against roads that arrive (#1009).
 *
 * The classic monument approach is one straight line from a road to the monument, graded
 * whatever stands in the way. With roads that arrive (terrain.roadArrivals 1) the road is routed
 * over the ground under the outer approaches' limits and the site is chosen among those such a
 * road reaches (src/world/terrain/monumentRoad.ts). That can move the monument, and a monument
 * moved to a duller place is a cost. This prints both sites and both roads for each world, so
 * the move and what it buys can be read side by side.
 *
 * Each world is built as far as the monument pass, twice:
 *   classic            roads that arrive off: the straight approach.
 *   roads that arrive  the routed road, its site chosen relief first: the placer's preferred band
 *                      tried by the relief round each site, highest first, then the rest by score.
 * Other site rules were measured with this tool on 24 December 2026 and dropped: the placer's own
 * seeded order (dull ground near the pad), the straight approach's pick tried first (it kept the
 * monument where it stood on some worlds only, and on glaciated ground that pick is often a low
 * site on a trough floor), and a longer road at two and four times the length limit (no classic
 * site on shipped ground was refused for length).
 *
 * One line a world. The classic site with the relief round it (the higher of the rise and the
 * fall on rings 65 m and 135 m out: what the placer scores as drama), its height, its distance
 * from the arrival pad, whether its top can be seen from the pad, and its road's length and the
 * monument pass's own deepest cut on its centre line. Then with roads that arrive: the same site
 * or MOVED n m; where the site taken stood
 * in the order it was found by (tier 0 is the placer's strictest rules, rank 1 is tried first);
 * its relief, height and distance from the pad; the road's length, the pass's own deepest cut and
 * fill on the centre line (the ground just before the pass against the ground just after, read
 * every metre), the steepest 4 m on the centre line or 6 m either side, how winding it is (length
 * over the straight line from its start to the site) and its hairpins (stretches that turn
 * through more than 120 degrees within 80 m); and what became of the classic site: taken,
 * or why it has no road, or never tried.
 * NO ROAD: no candidate had a road, and the monument stands without one.
 *
 * Seen from the pad: a ray from the arrival pad to the monument's top over the height field as
 * the monument pass leaves it, on the planet as it is drawn (a sphere of radius
 * size / (2 sqrt(pi) curve) at world.curve's default 0.75, so ground falls away with distance).
 * Read twice, from a driver's eye 2 m over the pad and from the 6 m the placer takes for the
 * camera at a pad. The placer keeps the monument over the horizon from the first pad on purpose
 * wherever it can (monumentHorizonDistance: its four strictest tiers refuse a site nearer than
 * the horizon), so HIDDEN is the placer's intent on most worlds and no fault of the road.
 *
 * Then a table, one row a build: how many worlds keep the classic site, the mean move, mean
 * relief, mean height and mean distance from the pad (over the worlds with a monument), how many
 * tops can be seen from the pad, the roads' worst figures, and what refused the classic site
 * where it was refused.
 *
 * --steps adds a line a world saying where each road's steepest 4 m stands and on which line.
 * --tries adds the count of sites tried and passed over, by reason.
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
import { wrapCoord, wrapDelta } from '../shared/wrap'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { defaultPasses, generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { ARCHETYPE_MAX_HEIGHT } from '../src/world/terrain/monumentLayout'
import { ROAD_FLAT_HALF } from '../src/world/terrain/roadConstants'
import type { Road } from '../src/world/terrain/roads'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { lengths, wayByRoad } from '../tests/vehicles2/roadDrive'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const flag = (name: string) => process.argv.includes(name)
const DEFAULT_SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const seeds = (arg('--seeds')?.split(',').map(Number).filter(Number.isFinite)) ?? DEFAULT_SEEDS
const only = arg('--only')?.split(',') ?? ['alpine']
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const kinds = PLANETS.map(p => p.id).filter(id => only.includes(id))
const round = (v: number) => Math.round(v)
const LIMIT = 9

/** The routed build's name in every line and row. */
const ARRIVE = 'roads that arrive'
/** world.curve's default (src/world/curve.ts, read here by value: that module draws, this tool does not). */
const CURVE = 0.75
/** A driver's eye over the pad, and the camera height the placer's horizon rule takes there. */
const EYE = 2, CAMERA = 6

interface Built {
  data: TerrainData
  /** Ground and road distance as the monument pass found them. */
  before: Float32Array
  beside: Float32Array
  /** The road the monument pass laid, if it laid one. */
  road: Road | null
}

/** One world as far as the monument pass, classic or with roads that arrive. */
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

interface RoadFigures { length: number; cut: number; fill: number; over: number; flats: number; step: number; stepAt: string; winding: number; hairpins: number }

function measure(b: Built): RoadFigures | null {
  if (!b.road) return null
  const { data, before, beside } = b
  const after = data.heights
  const line = everyMetre(b.road)
  const f: RoadFigures = { length: line.length, cut: 0, fill: 0, over: 0, flats: 0, step: 0, stepAt: '', winding: 1, hairpins: 0 }
  if (!line.length) return f
  for (const p of line) {
    const d = read(data, before, p.x, p.z) - read(data, after, p.x, p.z)
    if (d > f.cut) f.cut = d
    if (-d > f.fill) f.fill = -d
    if (Math.abs(d) > LIMIT) f.over++
  }
  for (let t = 0; t + 4 < line.length; t++) {
    const p = line[t], q = line[t + 4]
    for (const side of [-6, 0, 6]) {
      const rise = read(data, after, q.x - q.dz * side, q.z + q.dx * side) - read(data, after, p.x - p.dz * side, p.z + p.dx * side)
      const run = Math.hypot(q.x - q.dz * side - (p.x - p.dz * side), q.z + q.dx * side - (p.z + p.dx * side))
      const deg = Math.atan2(Math.abs(rise), Math.max(run, 1e-6)) * 180 / Math.PI
      if (deg > f.step) {
        f.step = deg
        f.stepAt = `${deg.toFixed(1)} degrees ${round(p.along)} m along at x ${round(p.x)} z ${round(p.z)}, ${side ? `6 m ${side > 0 ? 'right' : 'left'} of centre` : 'on the centre line'}, where that line makes ${run.toFixed(1)} m for 4 m of centre line and the centre line stands at ${(Math.atan2(Math.abs(read(data, after, q.x, q.z) - read(data, after, p.x, p.z)), 4) * 180 / Math.PI).toFixed(1)} degrees`
      }
    }
  }
  for (let k = 0; k < after.length; k++) if (beside[k] <= ROAD_FLAT_HALF && Math.abs(after[k] - before[k]) > 0.01) f.flats++
  const first = line[0], last = line[line.length - 1]
  f.winding = line.length / Math.max(1, Math.hypot(last.x - first.x, last.z - first.z))
  // A hairpin: the road turns through more than 120 degrees within 80 m. Counted once each.
  for (let t = 0; t < line.length; t++) {
    for (let u = t + 1; u < line.length && u - t <= 80; u++) {
      if (line[t].dx * line[u].dx + line[t].dz * line[u].dz < -0.5) { f.hairpins++; t = u; break }
    }
  }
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

/**
 * Whether the monument's top can be seen from the arrival pad, `eye` metres over it: null where
 * it can, else what stands in the way. The ray is drawn in its own vertical plane through the
 * planet's centre, where a point `d` metres along the ground at height `h` stands at
 * ((R + h) sin(d / R), (R + h) cos(d / R) - R).
 */
function hidden(data: TerrainData, eye: number): string | null {
  const m = data.monument
  return m ? unseen(data, eye, m.x, m.z, m.y + (ARCHETYPE_MAX_HEIGHT[m.kind] ?? 48) * m.scale, m.radius) : null
}

/** The same ray to any point `ty` high, stopping `short` metres before it: null where it is seen. */
function unseen(data: TerrainData, eye: number, tx: number, tz: number, ty: number, short: number): string | null {
  const pad = data.layout.spawns[0]
  if (!pad) return null
  const size = data.size, R = size / (2 * Math.sqrt(Math.PI) * CURVE)
  const dx = wrapDelta(pad.x, tx, size), dz = wrapDelta(pad.z, tz, size)
  const dist = Math.hypot(dx, dz)
  if (dist < 8) return null
  if (dist / R >= Math.PI / 2) return 'the planet itself: it stands over a quarter of the way round'
  const at = (d: number, h: number) => ({ u: (R + h) * Math.sin(d / R), v: (R + h) * Math.cos(d / R) - R })
  const ground = (d: number) => read(data, data.heights, wrapCoord(pad.x + dx / dist * d, size), wrapCoord(pad.z + dz / dist * d, size))
  const from = at(0, ground(0) + eye)
  const to = at(dist, ty)
  const over = (p: { u: number; v: number }) => p.v - (from.v + (to.v - from.v) * (p.u - from.u) / (to.u - from.u))
  // The ground that stands highest over the ray, and whether a bare planet would hide the top alone.
  let worst = 0, where = 0, height = 0, curve = false
  for (let d = 4; d < dist - short; d += 4) {
    const h = ground(d), by = over(at(d, h))
    if (by > worst) { worst = by; where = d; height = h }
    if (over(at(d, 0)) > 0) curve = true
  }
  if (worst <= 0) return null
  return `ground ${round(where)} m out at ${round(height)} m, ${round(worst)} m over the ray${curve ? ', and the planet\'s curve alone' : ''}`
}

/**
 * The stretch of a road nearest the pad that a driver's eye there can see: its road surface a
 * metre up, three points running. As an aim for tools/road-arrival-shots.mjs, or null.
 */
function firstSeen(data: TerrainData, road: Road | null): { x: number; z: number; out: number } | null {
  const pad = data.layout.spawns[0]
  if (!road || !pad) return null
  let best: { x: number; z: number; out: number } | null = null
  for (let i = 0; i + 2 < road.points.length; i++) {
    if ([0, 1, 2].some(k => unseen(data, EYE, road.points[i + k].x, road.points[i + k].z, road.points[i + k].y + 1, 4))) continue
    const p = road.points[i + 1], out = Math.hypot(wrapDelta(pad.x, p.x, data.size), wrapDelta(pad.z, p.z, data.size))
    if (!best || out < best.out) best = { x: p.x, z: p.z, out }
  }
  return best
}

interface Row { kind: string; rule: string; worlds: number; monuments: number; keepClassicSite: number; meanMoveM: number; meanReliefM: number; meanHeightM: number; meanPadM: number; topSeenFromPad: number; topSeenByCamera: number; roadSeenFromPad: number; roads: number; noRoad: number; meanLengthM: number; overLimit: number; deepestCutM: number; deepestFillM: number; worstStepDeg: number; mostHairpins: number; flatsMoved: number; classicSiteRefusedFor: string }
const table: Row[] = []
for (const kind of kinds) {
  const blank = (rule: string): Row & { moved: number; refused: Record<string, number> } => ({ kind, rule, worlds: 0, monuments: 0, keepClassicSite: 0, meanMoveM: 0, meanReliefM: 0, meanHeightM: 0, meanPadM: 0, topSeenFromPad: 0, topSeenByCamera: 0, roadSeenFromPad: 0, roads: 0, noRoad: 0, meanLengthM: 0, overLimit: 0, deepestCutM: 0, deepestFillM: 0, worstStepDeg: 0, mostHairpins: 0, flatsMoved: 0, classicSiteRefusedFor: '', moved: 0, refused: {} })
  const rows = [blank('classic'), blank(ARRIVE)]
  const tally = (row: (typeof rows)[number], b: Built, f: RoadFigures | null) => {
    row.worlds++
    const m = b.data.monument
    if (m) {
      const pad = b.data.layout.spawns[0]
      row.monuments++
      row.meanReliefM += relief(b.data, m.x, m.z, m.y)
      row.meanHeightM += m.y
      row.meanPadM += Math.hypot(m.x - pad.x, m.z - pad.z)
      if (!hidden(b.data, EYE)) row.topSeenFromPad++
      if (!hidden(b.data, CAMERA)) row.topSeenByCamera++
    }
    if (!f) return
    row.roads++
    if (firstSeen(b.data, b.road)) row.roadSeenFromPad++
    row.meanLengthM += f.length
    if (f.cut > LIMIT || f.fill > LIMIT) row.overLimit++
    row.deepestCutM = Math.max(row.deepestCutM, f.cut)
    row.deepestFillM = Math.max(row.deepestFillM, f.fill)
    row.worstStepDeg = Math.max(row.worstStepDeg, f.step)
    row.mostHairpins = Math.max(row.mostHairpins, f.hairpins)
    row.flatsMoved += f.flats
  }
  const place = (data: TerrainData): string => {
    const m = data.monument
    if (!m) return 'NO MONUMENT'
    const pad = data.layout.spawns[0]
    const eye = hidden(data, EYE), camera = hidden(data, CAMERA)
    const seen = !eye ? 'its top SEEN from the pad' : `its top HIDDEN from the pad, as the placer intends, by ${eye}${camera ? '' : ' (seen from the camera 6 m up)'}`
    return `relief ${round(relief(data, m.x, m.z, m.y))} m, at ${round(m.y)} m, ${round(Math.hypot(m.x - pad.x, m.z - pad.z))} m from the pad, ${seen}`
  }
  const seenOf = (b: Built): string => {
    const seen = firstSeen(b.data, b.road)
    return seen ? `, first seen from the pad ${round(seen.out)} m out (aim --toward=${round(seen.x)},${round(seen.z)})` : ', none of it seen from the pad'
  }
  /**
   * The way by road from the pad to the monument road's junction: which road it leaves the pad
   * by and toward where (the point AIM metres along, for the pad frames' --toward), on what
   * compass bearing (0 is +z, 90 is +x), how far to the first place another road meets it, and
   * how long the way is to the junction.
   */
  const AIM = 40
  const wayOf = (b: Built): string => {
    const pad = b.data.layout.spawns[0]
    if (!b.road || !pad) return ''
    const way = wayByRoad(b.data.roads, pad, b.road.points[0])
    if (!way) return '; NO WAY BY ROAD from the pad to its junction'
    const at = lengths(way.line), total = at[at.length - 1]
    const far = at.findIndex(s => s >= AIM), aim = way.line[far < 0 ? way.line.length - 1 : far]
    const first = b.data.roads[way.road[0]]
    const bearing = (Math.atan2(aim.x - way.line[0].x, aim.z - way.line[0].z) * 180 / Math.PI + 360) % 360
    // The first meeting past the pad's own apron, where the roads that start there still lie together.
    const fork = way.meets.findIndex((meets, i) => meets && at[i] > AIM)
    const turns = fork >= 0 && way.road.slice(fork, fork + 4).some(index => index !== way.road[Math.max(0, fork - 1)])
    return `; the way there by road is ${round(total)} m to the junction, leaving the pad by road ${way.road[0]} (${first.kind}${first.surface ? ' ' + first.surface : ''}) on bearing ${round(bearing)} degrees (aim --toward=${round(aim.x)},${round(aim.z)}), ` +
      (fork < 0 ? 'no other road meets it before the junction' : `first other road met ${round(at[fork])} m along, where the way ${turns ? 'turns onto it' : 'carries straight on'}`)
  }
  const roadOf = (f: RoadFigures | null): string => f
    ? `road ${f.length} m, cut ${f.cut.toFixed(1)} fill ${f.fill.toFixed(1)} m${f.cut > LIMIT || f.fill > LIMIT ? ' OVER THE LIMIT' : ''}, steepest ${f.step.toFixed(1)} degrees, winding ${f.winding.toFixed(2)}, hairpins ${f.hairpins}${f.flats ? `, FLATS MOVED ${f.flats}` : ''}`
    : 'no road'
  for (const seed of seeds) {
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    const classic = build(seed, false)
    if (!classic) { console.log(`${kind} seed ${seed}: this world has no monument pass`); continue }
    const a = classic.data.monument
    const fa = measure(classic)
    tally(rows[0], classic, fa)
    if (a) rows[0].keepClassicSite++
    let line = `${kind} seed ${seed} | classic: ${a ? `x ${round(a.x)} z ${round(a.z)}, ` : ''}${place(classic.data)}, ${roadOf(fa)}${fa ? seenOf(classic) : ''}`
    const steps = [`classic ${fa ? fa.stepAt : 'no road'}`]
    const tries: string[] = []
    const routed = build(seed, true)
    if (routed) {
      const row = rows[1]
      const b = routed.data.monument, note = routed.data.monumentRoad
      const fb = measure(routed)
      tally(row, routed, fb)
      if (!note) line += ` | ${ARRIVE}: did not apply to this world`
      else {
        if (note.road < 0) row.noRoad++
        const moved = a && b ? Math.hypot(a.x - b.x, a.z - b.z) : 0
        if (a && b && moved <= 1) row.keepClassicSite++
        if (moved > 1) { row.moved++; row.meanMoveM += moved }
        // What became of the classic site.
        const tried = a ? note.tries.find(t => Math.hypot(t.x - a.x, t.z - a.z) < 1) : undefined
        const fate = !a ? '' : moved <= 1 && b ? '' : tried ? `; classic site (tier ${tried.tier} rank ${tried.rank}) refused: ${tried.why}` : '; classic site never tried'
        if (tried && moved > 1) row.refused[tried.why] = (row.refused[tried.why] ?? 0) + 1
        line += ` | ${ARRIVE}: ${note.road < 0 ? 'NO ROAD, ' : ''}${!b ? 'NO MONUMENT' : moved > 1 ? `MOVED ${round(moved)} m to tier ${note.tier} rank ${note.rank}, ${place(routed.data)}` : 'the classic site'}, ${roadOf(fb)}${fb ? seenOf(routed) + wayOf(routed) : ''}${fate}`
        steps.push(`${ARRIVE} ${fb ? fb.stepAt : 'no road'}`)
        tries.push(`${note.passed} sites passed over${note.passed ? ' (' + Object.entries(note.why).map(([reason, count]) => `${count} ${reason}`).join(', ') + ')' : ''}`)
      }
    }
    console.log(line)
    if (flag('--steps')) console.log(`${kind} seed ${seed} steepest 4 m | ${steps.join(' | ')}`)
    if (flag('--tries')) console.log(`${kind} seed ${seed} tries | ${tries.join(' | ')}`)
  }
  for (const { moved, refused, ...row } of rows) {
    row.meanMoveM = moved ? round(row.meanMoveM / moved) : 0
    row.meanReliefM = row.monuments ? round(row.meanReliefM / row.monuments) : 0
    row.meanHeightM = row.monuments ? round(row.meanHeightM / row.monuments) : 0
    row.meanPadM = row.monuments ? round(row.meanPadM / row.monuments) : 0
    row.meanLengthM = row.roads ? round(row.meanLengthM / row.roads) : 0
    row.deepestCutM = +row.deepestCutM.toFixed(1)
    row.deepestFillM = +row.deepestFillM.toFixed(1)
    row.worstStepDeg = +row.worstStepDeg.toFixed(1)
    row.classicSiteRefusedFor = Object.entries(refused).map(([reason, count]) => `${count} ${reason}`).join('; ')
    table.push(row)
  }
}
console.log(`\nSeeds: ${seeds.join(', ')}${sets.length ? '. Settings: ' + sets.map(([id, v]) => `${id} ${v}`).join(', ') : ''}`)
console.log(`One row a build. keepClassicSite: worlds whose monument stands where the classic placer put it. meanMoveM: over the worlds where it moved. meanReliefM, meanHeightM and meanPadM: the relief round the site as the placer scores it, its height and its distance from the arrival pad, mean over the worlds with a monument: a routed row markedly lower on relief than the classic row is what the move costs in setting. topSeenFromPad and topSeenByCamera: worlds where a ray from 2 m and from 6 m over the arrival pad reaches the monument's top over the ground and the planet's curve (the placer hides the monument over the horizon from the first pad on purpose where it can, so HIDDEN and a low count are its intent, not a fault). roadSeenFromPad: worlds where some 12 m of the monument's own road can be seen from 2 m over the pad; each world's line gives the nearest such stretch as an aim for the pad frame (tools/road-arrival-shots.mjs --toward=x,z), and where there is none the pad frame's subject is the road that leaves the pad. noRoad: no candidate site had a road within the limits, so the monument stands without one. overLimit: roads the monument pass cut or filled over ${LIMIT} m on their own centre line. classicSiteRefusedFor: on the worlds where the monument moved, why the classic site had no road ("no road within the grade and side slope limits reaches it" is ground no road of any length climbs to; "longer than a monument road may be" is the length limit alone). The placer's score is remoteness from the pads (up to 3.0), relief (up to 1.1), height (up to 0.75, falling off over 140 m), the outer island (0.55) and flatness (up to 0.9), so the sites outside the preferred band, tried by score, can put a far, flat site ahead of a dramatic one.`)
console.table(table)
