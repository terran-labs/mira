/**
 * Where the monument stands and what its road costs, classic against roads that arrive (#1009).
 *
 * The classic monument approach is one straight line from a road to the monument, graded
 * whatever stands in the way. With roads that arrive (terrain.roadArrivals 1) the road is routed
 * over the ground under the outer approaches' limits and the site is chosen among those such a
 * road reaches (src/world/terrain/monumentRoad.ts). That can move the monument, and a monument
 * moved to a duller place is a cost. This prints both sites and both roads for each world, so
 * the move and what it buys can be read side by side, and with --long what other rules would do.
 *
 * Each world is built as far as the monument pass, once classic and once for each routed rule:
 *   x1            the rule as built: a road no longer than 0.3 of the world plus the radius,
 *                 sites tried in the placer's own order.
 *   x2 classic first, x4 classic first
 *                 (--long) the classic site is tried before every other, with the length limit
 *                 doubled and quadrupled, and the placer's order follows only when it has no
 *                 road even then. Grade, side slope and the 9 m earthwork limit are unchanged.
 *   x1 best first (--long) the rule as built, with the sites outside the placer's preferred band
 *                 tried best score first. The placer's own order there is its seeded tie break,
 *                 which is no order of merit, so the first site with a road may be a poor one.
 *
 * One line a world. The classic site with the relief round it (the higher of the rise and the
 * fall on rings 65 m and 135 m out: what the placer scores as drama), its distance from the
 * arrival pad, and its road's length and the monument pass's own deepest cut on its centre line.
 * Then for each routed rule: the same site or MOVED n m; where the site taken stood in the
 * placer's order (tier 0 is its strictest rules, rank 1 its first choice in that tier); its
 * relief and distance from the pad; the road's length, the pass's own deepest cut and fill on
 * the centre line (the ground just before the pass against the ground just after, read every
 * metre), the steepest 4 m on the centre line or 6 m either side, how winding it is (length over
 * the straight line from its start to the site) and its hairpins (stretches that turn through
 * more than 120 degrees within 80 m); and what became of the classic site under that rule: taken,
 * or why it has no road, or never tried (a site with a road stood before it in the order, or,
 * under a classic first rule, the roads that arrive leave it no candidate at all).
 * NO ROAD: no candidate had a road, and the monument stands without one.
 *
 * Then a table, one row a rule: how many worlds keep the classic site, the mean move, mean
 * relief and mean distance from the pad (over the worlds with a monument), the roads' worst
 * figures, and what refused the classic site where it was refused.
 *
 * --steps adds a line a world saying where each road's steepest 4 m stands and on which line.
 * --tries adds, for each routed rule, the count of tries passed over by reason.
 *
 * A report, not a check. The check is tests/world/monument-road-slot-1009.test.ts.
 *
 *   npx tsx tools/monument-road-sites.ts                      Alpine, the 12 census seeds, x1
 *   npx tsx tools/monument-road-sites.ts --long               also classic first and best first
 *   npx tsx tools/monument-road-sites.ts --seeds 2024,349433  other seeds
 *   npx tsx tools/monument-road-sites.ts --only alpine,ares   other kinds (a kind with no
 *                                                             monument road prints its sites only)
 *   npx tsx tools/monument-road-sites.ts --set=terrain.alpineGeomorph:2,terrain.x:1
 *                                                             set world settings after the recipe
 */
import { params } from '../shared/params'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { defaultPasses, generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { MONUMENT_ROAD_PROBE } from '../src/world/terrain/monumentRoad'
import { ROAD_FLAT_HALF } from '../src/world/terrain/roadConstants'
import type { Road } from '../src/world/terrain/roads'
import { currentTerrainSettings } from '../src/world/terrain/settings'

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

interface Rule { name: string; length: number; byScore: boolean; classicFirst: boolean }
const RULES: Rule[] = flag('--long')
  ? [
      { name: 'x1', length: 1, byScore: false, classicFirst: false },
      { name: 'x2 classic first', length: 2, byScore: false, classicFirst: true },
      { name: 'x4 classic first', length: 4, byScore: false, classicFirst: true },
      { name: 'x1 best first', length: 1, byScore: true, classicFirst: false },
    ]
  : [{ name: 'x1', length: 1, byScore: false, classicFirst: false }]

interface Built {
  data: TerrainData
  /** Ground and road distance as the monument pass found them. */
  before: Float32Array
  beside: Float32Array
  /** The road the monument pass laid, if it laid one. */
  road: Road | null
}

/** One world as far as the monument pass: classic (`rule` null) or routed under a rule. */
function build(seed: number, rule: Rule | null, classicSite: { x: number; z: number } | null = null): Built | null {
  const settings = { ...currentTerrainSettings(), roadArrivals: rule ? 1 : 0 }
  MONUMENT_ROAD_PROBE.length = rule?.length ?? 1
  MONUMENT_ROAD_PROBE.byScore = rule?.byScore ?? false
  MONUMENT_ROAD_PROBE.first = rule?.classicFirst && classicSite ? { x: classicSite.x, z: classicSite.z } : null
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
  MONUMENT_ROAD_PROBE.length = 1
  MONUMENT_ROAD_PROBE.byScore = false
  MONUMENT_ROAD_PROBE.first = null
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

interface Row { kind: string; rule: string; worlds: number; monuments: number; keepClassicSite: number; meanMoveM: number; meanReliefM: number; meanPadM: number; roads: number; noRoad: number; meanLengthM: number; overLimit: number; deepestCutM: number; deepestFillM: number; worstStepDeg: number; mostHairpins: number; flatsMoved: number; classicSiteRefusedFor: string }
const table: Row[] = []
for (const kind of kinds) {
  const blank = (rule: string): Row & { moved: number; refused: Record<string, number> } => ({ kind, rule, worlds: 0, monuments: 0, keepClassicSite: 0, meanMoveM: 0, meanReliefM: 0, meanPadM: 0, roads: 0, noRoad: 0, meanLengthM: 0, overLimit: 0, deepestCutM: 0, deepestFillM: 0, worstStepDeg: 0, mostHairpins: 0, flatsMoved: 0, classicSiteRefusedFor: '', moved: 0, refused: {} })
  const rows = [blank('classic'), ...RULES.map(rule => blank(rule.name))]
  const tally = (row: (typeof rows)[number], b: Built, f: RoadFigures | null) => {
    row.worlds++
    const m = b.data.monument
    if (m) {
      const pad = b.data.layout.spawns[0]
      row.monuments++
      row.meanReliefM += relief(b.data, m.x, m.z, m.y)
      row.meanPadM += Math.hypot(m.x - pad.x, m.z - pad.z)
    }
    if (!f) return
    row.roads++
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
    return `relief ${round(relief(data, m.x, m.z, m.y))} m, ${round(Math.hypot(m.x - pad.x, m.z - pad.z))} m from the pad`
  }
  const roadOf = (f: RoadFigures | null): string => f
    ? `road ${f.length} m, cut ${f.cut.toFixed(1)} fill ${f.fill.toFixed(1)} m${f.cut > LIMIT || f.fill > LIMIT ? ' OVER THE LIMIT' : ''}, steepest ${f.step.toFixed(1)} degrees, winding ${f.winding.toFixed(2)}, hairpins ${f.hairpins}${f.flats ? `, FLATS MOVED ${f.flats}` : ''}`
    : 'no road'
  for (const seed of seeds) {
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    const classic = build(seed, null)
    if (!classic) { console.log(`${kind} seed ${seed}: this world has no monument pass`); continue }
    const a = classic.data.monument
    const fa = measure(classic)
    tally(rows[0], classic, fa)
    if (a) rows[0].keepClassicSite++
    let line = `${kind} seed ${seed} | classic: ${a ? `x ${round(a.x)} z ${round(a.z)}, ` : ''}${place(classic.data)}, ${roadOf(fa)}`
    const steps = [`classic ${fa ? fa.stepAt : 'no road'}`]
    const tries: string[] = []
    RULES.forEach((rule, index) => {
      const routed = build(seed, rule, a ?? null)
      if (!routed) return
      const row = rows[index + 1]
      const b = routed.data.monument, note = routed.data.monumentRoad
      const fb = measure(routed)
      tally(row, routed, fb)
      if (!note) { line += ` | ${rule.name}: roads that arrive did not apply to this world`; return }
      if (note.road < 0) row.noRoad++
      const moved = a && b ? Math.hypot(a.x - b.x, a.z - b.z) : 0
      if (a && b && moved <= 1) row.keepClassicSite++
      if (moved > 1) { row.moved++; row.meanMoveM += moved }
      // What became of the classic site under this rule.
      const tried = a ? note.tries.find(t => Math.hypot(t.x - a.x, t.z - a.z) < 1) : undefined
      const fate = !a ? '' : moved <= 1 && b ? '' : tried ? `; classic site (tier ${tried.tier} rank ${tried.rank}) refused: ${tried.why}` : rule.classicFirst ? '; classic site is no candidate beside the roads that arrive' : '; classic site never tried (a site with a road stood before it)'
      if (tried && moved > 1) row.refused[tried.why] = (row.refused[tried.why] ?? 0) + 1
      line += ` | ${rule.name}: ${note.road < 0 ? 'NO ROAD, ' : ''}${!b ? 'NO MONUMENT' : moved > 1 ? `MOVED ${round(moved)} m to tier ${note.tier} rank ${note.rank}, ${place(routed.data)}` : 'the classic site'}, ${roadOf(fb)}${fate}`
      steps.push(`${rule.name} ${fb ? fb.stepAt : 'no road'}`)
      tries.push(`${rule.name}: ${note.passed} tries passed over${note.passed ? ' (' + Object.entries(note.why).map(([reason, count]) => `${count} ${reason}`).join(', ') + ')' : ''}`)
    })
    console.log(line)
    if (flag('--steps')) console.log(`${kind} seed ${seed} steepest 4 m | ${steps.join(' | ')}`)
    if (flag('--tries')) console.log(`${kind} seed ${seed} tries | ${tries.join(' | ')}`)
  }
  for (const { moved, refused, ...row } of rows) {
    row.meanMoveM = moved ? round(row.meanMoveM / moved) : 0
    row.meanReliefM = row.monuments ? round(row.meanReliefM / row.monuments) : 0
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
console.log(`One row a rule. keepClassicSite: worlds whose monument stands where the classic placer put it. meanMoveM: over the worlds where it moved. meanReliefM and meanPadM: the relief round the site as the placer scores it and its distance from the arrival pad, mean over the worlds with a monument: a routed rule that is markedly lower on relief than the classic row is what the move costs in setting. noRoad: no candidate site had a road within the limits, so the monument stands without one. overLimit: roads the monument pass cut or filled over ${LIMIT} m on their own centre line. classicSiteRefusedFor: on the worlds where the monument moved, why the classic site had no road ("no road within the grade and side slope limits reaches it" is ground no road of any length climbs to; "longer than a monument road may be" is the length limit alone).`)
console.table(table)
