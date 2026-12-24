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
 * The classifier is src/world/terrain/roadEnds.ts, where each figure is a named constant.
 * A report, not a check.
 *
 *   npx tsx tools/road-dead-end-census.ts                       every kind, the 12 default seeds
 *   npx tsx tools/road-dead-end-census.ts --only alpine,desert  some kinds
 *   npx tsx tools/road-dead-end-census.ts --seeds 4,7,42        other seeds
 *   npx tsx tools/road-dead-end-census.ts --ends                also list every unjoined end
 *   npx tsx tools/road-dead-end-census.ts --json                one JSON object per world
 */
import { params } from '../shared/params'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { generateTerrain } from '../src/world/terrain/generate'
import { roadEnds, type RoadEnd } from '../src/world/terrain/roadEnds'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const flag = (name: string) => process.argv.includes(name)
const DEFAULT_SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const seeds = (arg('--seeds')?.split(',').map(Number).filter(Number.isFinite)) ?? DEFAULT_SEEDS
const only = arg('--only')?.split(',')
const kinds = PLANETS.map(p => p.id).filter(id => !only || only.includes(id))

const round = (v: number) => Math.round(v)
const show = (seed: number, e: RoadEnd) =>
  `seed ${seed} road ${e.road} (${e.kind}${e.surface ? ' ' + e.surface : ''}, ${round(e.length)} m) ${e.which} at x ${round(e.x)} z ${round(e.z)} y ${e.y.toFixed(1)}: ` +
  `reach ${(e.area / 10000).toFixed(2)} ha, ground 40 to 80 m off stands ${e.wall.toFixed(1)} m over it` +
  `${e.drowned ? ', under liquid' : ''}${e.joins ? ', joins' : ''}${e.destination ? ', at ' + e.destination : ''}`

interface KindRow { kind: string; worlds: number; roads: number; openEnds: number; joined: number; atPlace: number; openGround: number; deadEnds: number; worldsWithDeadEnd: number; drowned: number }
const table: KindRow[] = []
const worst: string[] = []

for (const kind of kinds) {
  const row: KindRow = { kind, worlds: 0, roads: 0, openEnds: 0, joined: 0, atPlace: 0, openGround: 0, deadEnds: 0, worldsWithDeadEnd: 0, drowned: 0 }
  let worstEnd: { seed: number; end: RoadEnd } | null = null
  const byRoadKind = new Map<string, number>()
  for (const seed of seeds) {
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    const settings = currentTerrainSettings()
    const data = generateTerrain(seed, settings)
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
    if (dead.length) row.worldsWithDeadEnd++
    for (const e of dead) {
      const key = `${e.kind}${e.surface ? ' ' + e.surface : ''} ${e.which}`
      byRoadKind.set(key, (byRoadKind.get(key) ?? 0) + 1)
      if (!worstEnd || e.area < worstEnd.end.area || (e.area === worstEnd.end.area && e.wall > worstEnd.end.wall)) worstEnd = { seed, end: e }
    }
    if (flag('--json')) {
      console.log(JSON.stringify({ kind, seed, size: data.size, roads: data.roads.length, ends }))
    } else if (flag('--ends')) {
      for (const e of ends) {
        if (!e.joins) console.log(`${kind} ${e.deadEnd ? 'DEAD END' : e.destination ? 'place   ' : 'open    '} ${show(seed, e)}`)
      }
    } else {
      for (const e of dead) console.log(`${kind} DEAD END ${show(seed, e)}`)
    }
  }
  table.push(row)
  if (worstEnd) {
    worst.push(`${kind}: tightest pocket is ${show(worstEnd.seed, worstEnd.end)}`)
    worst.push(`${kind}: dead ends by road kind and end: ${[...byRoadKind].map(([k, v]) => `${k} ${v}`).join(', ')}`)
  } else {
    worst.push(`${kind}: no dead ends`)
  }
}

if (!flag('--json')) {
  console.log(`\nSeeds: ${seeds.join(', ')}`)
  console.table(table)
  for (const line of worst) console.log(line)
}
