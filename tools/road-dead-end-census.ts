/**
 * Road dead end census (#1009). Builds fresh worlds in Node for every planet kind over a spread
 * of seeds and counts the road ends that stop in a closed pocket of ground.
 *
 * A dead end is the end of an open road that
 *   1. does not join another road (within 16 m of another centreline, or of its own more than
 *      80 m back),
 *   2. does not stand at a named place (arrival pad, summit rim, lake, pool or sea shore,
 *      monument, base, cave mouth, Alpine viewpoint), and
 *   3. is a closed pocket: the ground a Buggy can reach from the end without retreating past a
 *      line drawn across the road 60 m behind it is under 3 hectares. The flood is the one in
 *      tools/alpine-landform-stats.ts: the Buggy's tested 14 degree climb, with both the step
 *      between cells and the cell's own slope within it. It does not enter liquid deeper than
 *      1.2 m.
 * A dead end is "walled" when it is still such a pocket with the flood allowed to climb 30
 * degrees: ground no wheeled vehicle climbs. The 14 degree count includes ends shut in by dune
 * faces and rubble a few metres high; the walled count is the box canyons.
 *
 * Each end is also named by what laid it, so the counts can be read by cause:
 *   approach    the outer end of a road from the foot ring out to a route anchor (roads.ts)
 *   foot arc    an end of the foot ring where it is opened for the outflow (roads.ts)
 *   summit spur the end of the short 'rim' road off the summit landing (roads.ts)
 *   apron       the outer end of a 'ramp' road: the run-in or run-out strip of a jump ramp or
 *               overlook (architectureLayout.ts), which starts at its base
 *   other       anything else
 *
 * The classifier is src/world/terrain/roadEnds.ts, where each figure is a named constant.
 * A report, not a check.
 *
 *   npx tsx tools/road-dead-end-census.ts                       every kind, the 12 default seeds
 *   npx tsx tools/road-dead-end-census.ts --only alpine,desert  some kinds
 *   npx tsx tools/road-dead-end-census.ts --seeds 4,7,42        other seeds
 *   npx tsx tools/road-dead-end-census.ts --ends                also list every unjoined end
 *   npx tsx tools/road-dead-end-census.ts --json                one JSON object per world
 *   npx tsx tools/road-dead-end-census.ts --arrive              with the roads that arrive
 *                                                               (terrain.roadArrivals 1)
 *   npx tsx tools/road-dead-end-census.ts --set=terrain.alpineGeomorph:2,terrain.x:1
 *                                                               set world settings after the recipe
 *
 * With --arrive it also prints, per kind, how many of the seven outer roads were laid and what
 * each arrives at, the saddles recorded where a join was too steep, and for the directions left
 * without a road how far the search got and why.
 */
import { params } from '../shared/params'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { generateTerrain, SPAWN_LEVEL } from '../src/world/terrain/generate'
import { roadEnds, type RoadEnd } from '../src/world/terrain/roadEnds'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const flag = (name: string) => process.argv.includes(name)
const DEFAULT_SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const seeds = (arg('--seeds')?.split(',').map(Number).filter(Number.isFinite)) ?? DEFAULT_SEEDS
const only = arg('--only')?.split(',')
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const kinds = PLANETS.map(p => p.id).filter(id => !only || only.includes(id))

const round = (v: number) => Math.round(v)
/** What laid this end, read from the road itself. */
function origin(e: RoadEnd): string {
  if (e.kind === 'ramp') return e.which === 'end' ? 'apron' : 'apron base'
  if (e.kind === 'rim') return 'summit spur'
  if (e.arrives) return 'approach'
  if (e.kind === 'plain' && e.length > 1000) return 'foot arc'
  // An approach is pinned to the old pad level at its outer end.
  if (e.kind === 'plain' && e.which === 'start' && Math.abs(e.y - SPAWN_LEVEL) < 0.05) return 'approach'
  return 'other'
}
const show = (seed: number, e: RoadEnd) =>
  `seed ${seed} road ${e.road} (${e.kind}${e.surface ? ' ' + e.surface : ''}, ${round(e.length)} m) ${e.which} at x ${round(e.x)} z ${round(e.z)} y ${e.y.toFixed(1)}: ` +
  `${origin(e)}, reach ${(e.area / 10000).toFixed(2)} ha (${(e.areaSteep / 10000).toFixed(2)} ha at 30 degrees), ground 40 to 80 m off stands ${e.wall.toFixed(1)} m over it` +
  `${e.drowned ? ', under liquid' : ''}${e.joins ? ', joins' : ''}${e.destination ? ', at ' + e.destination : ''}`

interface KindRow { kind: string; worlds: number; roads: number; openEnds: number; joined: number; atPlace: number; openGround: number; deadEnds: number; walled: number; worldsWithDeadEnd: number; worldsWithWalled: number; drowned: number }
const table: KindRow[] = []
const worst: string[] = []
const origins: Record<string, string | number>[] = []
const arrivals = new Map<string, { kind: string; worlds: number; laid: number; coast: number; join: number; viewpoint: number; meadow: number; loop: number; served: number; fewest: number; underFour: number; saddles: number; buildMs: number }>()
const refusals = new Map<string, { n: number; reachable: number; furthest: number }>()

for (const kind of kinds) {
  const row: KindRow = { kind, worlds: 0, roads: 0, openEnds: 0, joined: 0, atPlace: 0, openGround: 0, deadEnds: 0, walled: 0, worldsWithDeadEnd: 0, worldsWithWalled: 0, drowned: 0 }
  let worstEnd: { seed: number; end: RoadEnd } | null = null
  const byOrigin = new Map<string, { ends: number; place: number; dead: number; walled: number }>()
  for (const seed of seeds) {
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    const settings = { ...currentTerrainSettings(), ...(flag('--arrive') && { roadArrivals: 1 }) }
    const data = generateTerrain(seed, settings)
    if (flag('--arrive')) {
      const laid = data.roads.filter(r => r.arrives)
      const a = arrivals.get(kind) ?? { kind, worlds: 0, laid: 0, coast: 0, join: 0, viewpoint: 0, meadow: 0, loop: 0, served: 0, fewest: 99, underFour: 0, saddles: 0, buildMs: 0 }
      a.worlds++
      a.laid += laid.length
      for (const r of laid) a[r.arrives!]++
      // A loop serves two directions with one road.
      const served = laid.length + laid.filter(r => r.arrives === 'loop').length
      a.served += served
      a.fewest = Math.min(a.fewest, served)
      if (served < 4) a.underFour++
      for (const r of data.roadRefusals ?? []) {
        const key = `${kind}: ${r.why}`
        const t = refusals.get(key) ?? { n: 0, reachable: 0, furthest: 0 }
        t.n++; t.reachable += r.reachable; t.furthest += r.furthest
        refusals.set(key, t)
      }
      a.saddles += data.roadSaddles?.length ?? 0
      a.buildMs += data.timings.roads ?? 0
      arrivals.set(kind, a)
    }
    const level = params.get('world.lavaAltitude')?.value
    // A dry world keeps its sea setting; a drained one has it sunk below the sea floor.
    const sea = typeof level === 'number' ? level : null
    const ends = roadEnds(data, sea)
    const dead = ends.filter(e => e.deadEnd)
    row.worlds++
    row.roads += data.roads.length
    row.openEnds += ends.length
    row.joined += ends.filter(e => e.joins).length
    row.atPlace += ends.filter(e => !e.joins && e.destination).length
    row.openGround += ends.filter(e => !e.joins && !e.destination && !e.pocket).length
    row.deadEnds += dead.length
    row.drowned += ends.filter(e => e.drowned).length
    row.walled += dead.filter(e => e.walled).length
    if (dead.length) row.worldsWithDeadEnd++
    if (dead.some(e => e.walled)) row.worldsWithWalled++
    for (const e of ends) {
      if (e.joins) continue
      const o = origin(e)
      const tally = byOrigin.get(o) ?? { ends: 0, place: 0, dead: 0, walled: 0 }
      tally.ends++
      if (e.destination) tally.place++
      if (e.deadEnd) tally.dead++
      if (e.walled) tally.walled++
      byOrigin.set(o, tally)
    }
    for (const e of dead) {
      if (!worstEnd || e.area < worstEnd.end.area || (e.area === worstEnd.end.area && e.wall > worstEnd.end.wall)) worstEnd = { seed, end: e }
    }
    if (flag('--json')) {
      console.log(JSON.stringify({ kind, seed, size: data.size, roads: data.roads.length, ends }))
    } else if (flag('--ends')) {
      for (const e of ends) {
        if (!e.joins) console.log(`${kind} ${e.walled ? 'WALLED  ' : e.deadEnd ? 'DEAD END' : e.destination ? 'place   ' : 'open    '} ${show(seed, e)}`)
      }
    } else {
      for (const e of dead) console.log(`${kind} ${e.walled ? 'WALLED  ' : 'DEAD END'} ${show(seed, e)}`)
    }
  }
  table.push(row)
  worst.push(worstEnd ? `${kind}: tightest pocket is ${show(worstEnd.seed, worstEnd.end)}` : `${kind}: no dead ends`)
  for (const [o, t] of [...byOrigin].sort()) {
    origins.push({ kind, origin: o, unjoinedEnds: t.ends, atPlace: t.place, deadEnds: t.dead, walled: t.walled })
  }
}

if (!flag('--json')) {
  console.log(`\nSeeds: ${seeds.join(', ')}`)
  console.table(table)
  console.table(origins)
  if (arrivals.size) {
    console.log('Outer roads laid. served: directions with a road, of seven a world (a loop serves two). fewest: on the worst world. underFour: worlds with under four served. buildMs: the roads pass, summed over the worlds.')
    console.table([...arrivals.values()].map(a => ({ ...a, servedPerWorld: +(a.served / a.worlds).toFixed(1), buildMs: Math.round(a.buildMs) })))
    console.log('Directions left without a road, by reason, with the mean ground the search reached (ha) and how far out it got (m):')
    console.table([...refusals].sort().map(([reason, t]) => ({ reason, directions: t.n, reachableHa: +(t.reachable / t.n).toFixed(1), furthestM: Math.round(t.furthest / t.n) })))
  }
  for (const line of worst) console.log(line)
}
