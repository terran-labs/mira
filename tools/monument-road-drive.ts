/**
 * A Buggy driven from the arrival pad to the monument by road, on the finished world (#1009).
 *
 * The blocking test (tests/vehicles2/monument-road-drive-1009.test.ts) drives the junction and
 * the steepest stretch of the monument's road on ground built as far as the monument pass. This
 * drives the whole way on the whole world, every pass run: from the road point nearest the pad,
 * along the road network to the monument road's junction, and up that road to the monument. It is
 * minutes of simulated driving a world, so it is a report for a handover and not a test.
 *
 * The route is the shortest way over the roads' own points: along each road, and across wherever
 * two roads pass within 10 m of each other. The driver and the vehicle are the test's
 * (tests/vehicles2/roadDrive.ts): the real Buggy on the real terrain collider, pure pursuit, a
 * pace it holds below and slows from into a bend.
 *
 * One line a world and pace: whether it reached the monument, the route's length with the
 * monument road's share of it, the time, the mean speed, the longest spell with no wheel on the
 * ground and where, and how far it strayed from the line. STOPPED and FLIPPED say where. Then a
 * table, one row a ground and pace. Exits 1 if any drive did not reach the monument.
 *
 *   npx tsx tools/monument-road-drive.ts                       Alpine, 12 census seeds, both paces
 *   npx tsx tools/monument-road-drive.ts --seeds 2024,349433
 *   npx tsx tools/monument-road-drive.ts --pace walk           walk, normal or both
 *   npx tsx tools/monument-road-drive.ts --set=terrain.alpineGeomorph:2
 *   npx tsx tools/monument-road-drive.ts --road                the monument road alone, from its junction
 *   npx tsx tools/monument-road-drive.ts --summit-turn volcanic.17,obsidian.17
 *   npx tsx tools/monument-road-drive.ts --from-base monument   from where players arrive, at a normal speed
 *   npx tsx tools/monument-road-drive.ts --from-base summit --worlds ares.7 --recipe --grade 0.9
 *
 * --summit-turn drives another thing: the last 120 m of each named world's summit road to its end,
 * round, and 100 m back down, by the tight creep turn and by backing up, turning each way. On a
 * summit with no built turnaround the road's own level strip (9.5 m each side of its centreline)
 * is all there is to turn on, and the furthest wheel from the centreline says if it was enough.
 *
 * --from-base drives from the place a new player stands, beside the planet's base, to the monument
 * or to the summit road's end. The way is the bots' route map's, kept off the base's walls, and
 * where that map finds none it is the roads'. The base stands in the world as the game builds it.
 * --recipe takes the planet as an older link opens it. --grade is the steepest ground the way may
 * take; the bots' own limit is 0.45.
 */
import { params, worldGravity } from '../shared/params'
import { initPhysics } from '../src/core/physics'
import { applyPlanet } from '../src/world/planets'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { ROAD_FLAT_HALF } from '../src/world/terrain/roadConstants'
import { generateWorldSpaceBase } from '../src/world/architecture/archetypes'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../src/world/architecture/meshBuilder'
import { createNavigator } from '../src/bots/nav/grid'
import { settingsForRecipe } from '../src/world/planetMap'
import { planetById } from '../src/world/planetRecipes'
import { materializationPointOf } from '../src/world/terrain/spawn'
import { GROUND, summitRoadEnd, terrainOf } from '../tests/bots/nav/fixtures'
import { driveLine, lengths, normalPace, turnAtRoadEnd, walkingPace, wayByRoad } from '../tests/vehicles2/roadDrive'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const flag = (name: string) => process.argv.includes(name)
const DEFAULT_SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const seeds = (arg('--seeds')?.split(',').map(Number).filter(Number.isFinite)) ?? DEFAULT_SEEDS
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const which = arg('--pace') ?? 'both'
await initPhysics()
const summits = arg('--summit-turn')?.split(',')
if (summits) {
  let bad = false
  for (const world of summits) {
    const [kind, seed] = world.split('.')
    applyPlanet(kind, Number(seed), { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    const data = generateTerrain(Number(seed), currentTerrainSettings())
    sealSeam(data)
    const climb = data.roads.find(r => r.kind === 'volcano')
    if (!climb) { console.log(`${world}: no summit road`); bad = true; continue }
    // The climb, and on a classic top the spur that carries it along the rim.
    const top = climb.points[climb.points.length - 1]
    const spur = data.roads.find(r => r.kind === 'rim' && !r.closed && Math.hypot(r.points[0].x - top.x, r.points[0].z - top.z) < 12)
    const way = [...climb.points, ...(spur ? spur.points.slice(1) : [])], at = lengths(way)
    const line = way.slice(at.findIndex(d => d >= at[at.length - 1] - 120))
    const end = line[line.length - 1]
    console.log(`${world}: summit ${data.roadSummit?.where ?? 'none'}, ${spur ? `the climb and its ${lengths(spur.points)[spur.points.length - 1].toFixed(0)} m spur` : 'the climb alone'}, ending at x ${end.x.toFixed(0)} z ${end.z.toFixed(0)}`)
    for (const how of ['creep', 'backing'] as const) for (const side of [1, -1] as const) {
      const d = turnAtRoadEnd(data, new HeightSampler(data), line, worldGravity.value, how, side, 100)
      const kept = Math.max(d.turnOff, d.backOff) <= ROAD_FLAT_HALF
      const good = d.returned && !d.flipped && kept
      if (!good) bad = true
      console.log(`  ${how}, first to the ${side === 1 ? 'right' : 'left'}: ${good ? 'TURNED and drove 100 m back' : `FAILED (${d.flipped ? 'flipped' : !d.reached ? 'did not reach the end' : !d.turned ? 'did not turn' : !d.returned ? 'did not get back down' : 'left the level strip'}${d.why ? ': ' + d.why : ''})`}; turn ${d.turnSeconds.toFixed(1)} s in ${d.legs} leg${d.legs > 1 ? 's' : ''};`
        + ` furthest wheel from the centreline ${d.turnOff.toFixed(1)} m turning, ${d.backOff.toFixed(1)} m driving back, of ${ROAD_FLAT_HALF} m level; longest air ${d.air.toFixed(2)} s; most lean ${d.lean.toFixed(0)} deg`)
    }
  }
  process.exit(bad ? 1 : 0)
}
const goal = arg('--from-base')
if (goal) {
  let bad = false
  for (const world of arg('--worlds')?.split(',') ?? seeds.map(seed => `alpine.${seed}`)) {
    const [kind, digits] = world.split('.'), seed = Number(digits), recipe = planetById(kind)!
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    const data = generateTerrain(seed, flag('--recipe') ? settingsForRecipe(recipe) : currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data), base = data.spaceBases?.[0], from = materializationPointOf(sampler)
    const own = goal === 'monument' && data.monumentRoad && data.monumentRoad.road >= 0 ? data.roads[data.monumentRoad.road].points : []
    const to = goal === 'monument' ? own[0] : summitRoadEnd(data)
    if (!base?.featured?.joined || !to) { console.log(`${world}: ${to ? 'players arrive at the old pad here' : 'the monument stands without a road'}; nothing to drive`); continue }
    const c = Math.cos(base.yaw), s = Math.sin(base.yaw), at = (x: number, z: number) => ({ x: base.x + x * c + z * s, z: base.z - x * s + z * c })
    const local = (x: number, z: number) => { const p = at(x, z); return sampler.heightAt(p.x, p.z) - base.y }
    const built = buildSpaceBaseGeometry(base.plan ?? generateWorldSpaceBase(base.archetype, base.look, base.seed), 1, true, local)
    // Ground cells with some face of the base at a vehicle's height over them, and their neighbours.
    const CELL = 2, walls = new Set<string>(), cellKey = (x: number, z: number) => `${Math.round(x / CELL)},${Math.round(z / CELL)}`
    for (const { vertices, indices } of [built.collider, ...(built.collider.guards ? [built.collider.guards] : [])]) {
      for (let i = 0; i < indices.length; i += 3) {
        const [a, b, d] = [0, 1, 2].map(k => [0, 1, 2].map(axis => vertices[indices[i + k] * 3 + axis]))
        const steps = Math.max(1, Math.ceil(Math.max(Math.hypot(b[0] - a[0], b[2] - a[2]), Math.hypot(d[0] - a[0], d[2] - a[2]), Math.abs(b[1] - a[1]), Math.abs(d[1] - a[1]))))
        for (let u = 0; u <= steps; u++) for (let v = 0; v <= steps - u; v++) {
          const [x, y, z] = [0, 1, 2].map(axis => a[axis] + (b[axis] - a[axis]) * u / steps + (d[axis] - a[axis]) * v / steps), over = y - local(x, z)
          if (over < 0.3 || over > 2.5) continue
          const p = at(x, z)
          for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) walls.add(cellKey(p.x + j * CELL, p.z + k * CELL))
        }
      }
    }
    const sea = data.settings.dry > 0 ? -Infinity : Number(recipe.values['world.lavaAltitude'] ?? 0), terrain = terrainOf(data, sea)
    const map = createNavigator({ ...terrain, heightAt: (x, z) => sampler.heightAt(x, z) + (walls.has(cellKey(x, z)) ? 40 : 0) })
    const maxGrade = Number(arg('--grade') ?? GROUND.maxGrade)
    let route = map.route(from, to, { ...GROUND, maxGrade }), byRoad: { x: number; z: number }[] = [], how = ''
    if (!route?.reached) {
      const short = route ? `${Math.round(Math.hypot(route.points.at(-1)!.x - to.x, route.points.at(-1)!.z - to.z))} m short` : 'at its start'
      // A person would take the road: to the nearest road the map can reach, then along the roads.
      const near = data.roads.flatMap(r => r.points.filter((_, i) => i % 8 === 0)).sort((a, b) => Math.hypot(a.x - from.x, a.z - from.z) - Math.hypot(b.x - from.x, b.z - from.z))
      for (const p of near.slice(0, 60)) {
        const first = map.route(from, p, { ...GROUND, maxGrade }), then = first?.reached && wayByRoad(data.roads, p, to)
        if (first && then) { route = first; byRoad = then.line; break }
      }
      // Where the map refuses the very road that gets there.
      const refused = byRoad.filter(p => !map.passable(p.x, p.z, { ...GROUND, maxGrade }))
      const wet = refused.filter(p => terrain.liquidHeightAt(p.x, p.z) > sampler.heightAt(p.x, p.z) - 0.5).length
      how = `; the route map alone ends ${short} under a grade of ${maxGrade}${refused.length ? `, and refuses ${refused.length} points of the road, ${wet} of them wet, the first at x ${refused[0].x.toFixed(0)} z ${refused[0].z.toFixed(0)}` : ''}`
      if (!byRoad.length) { console.log(`${world}: NO WAY from the base to the ${goal}, over the ground or by road${how}`); bad = true; continue }
    }
    // The driver looks a few points ahead, so the way is given to it every 4 m like a road.
    const corners = [from, ...route!.points.slice(1), ...byRoad, ...own.slice(1)], line = [{ x: from.x, z: from.z }]
    for (let i = 1; i < corners.length; i++) {
      const a = corners[i - 1], b = corners[i], n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.z - a.z) / 4))
      for (let k = 1; k <= n; k++) line.push({ x: a.x + (b.x - a.x) * k / n, z: a.z + (b.z - a.z) * k / n })
    }
    const d = driveLine(data, sampler, line, normalPace(), worldGravity.value, w => attachSpaceBaseCollider(w, built, { x: base.x, y: base.y, z: base.z }, base.yaw))
    if (!d.reached) bad = true
    console.log(`${world} from the base to the ${goal}: ${d.reached ? 'ARRIVED' : `${d.flipped ? 'FLIPPED' : 'STOPPED'} ${d.along.toFixed(0)} m along at x ${d.x.toFixed(0)} z ${d.z.toFixed(0)} (${d.why})`}; route ${d.length.toFixed(0)} m, ${d.seconds.toFixed(0)} s, mean ${(d.along / Math.max(1, d.seconds)).toFixed(1)} m/s; longest air ${d.air.toFixed(2)} s; strayed ${d.off.toFixed(1)} m at most${how}`)
  }
  process.exit(bad ? 1 : 0)
}
interface Row { ground: string; pace: string; worlds: number; reached: number; stopped: number; flipped: number; noRoad: number; meanRouteM: number; meanSeconds: number; meanSpeed: number; longestAirS: number; furthestOffM: number }
const ground = sets.length ? sets.map(([id, v]) => `${id} ${v}`).join(', ') : 'alpine'
const paces = ([['walk', 'walking pace', walkingPace()], ['normal', 'a normal speed', normalPace()]] as const).filter(([key]) => which === 'both' || which === key)
const rows: Row[] = paces.map(([, pace]) => ({ ground, pace, worlds: 0, reached: 0, stopped: 0, flipped: 0, noRoad: 0, meanRouteM: 0, meanSeconds: 0, meanSpeed: 0, longestAirS: 0, furthestOffM: 0 }))
let failed = false
for (const seed of seeds) {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  for (const [id, value] of sets) params.set(id, value)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const note = data.monumentRoad, pad = data.layout.spawns[0]
  const road = note && note.road >= 0 ? data.roads[note.road] : null
  if (!road || !pad) {
    console.log(`alpine seed ${seed}: ${!note ? 'this world has no monument road' : 'the monument stands without a road'}; nothing to drive`)
    for (const row of rows) { row.worlds++; row.noRoad++ }
    continue
  }
  const own = (road.points.length - 1) * 4
  const way = flag('--road') ? [] : wayByRoad(data.roads, pad, road.points[0])?.line ?? null
  if (!way) { console.log(`alpine seed ${seed}: NO WAY BY ROAD from the pad to the monument road's junction at x ${Math.round(road.points[0].x)} z ${Math.round(road.points[0].z)}`); failed = true; for (const row of rows) { row.worlds++; row.stopped++ } continue }
  const line = [...way, ...road.points.slice(1)]
  paces.forEach(([, pace, speed], index) => {
    const d = driveLine(data, sampler, line, speed, worldGravity.value)
    const row = rows[index]
    row.worlds++
    if (d.reached) row.reached++
    else if (d.flipped) row.flipped++
    else row.stopped++
    if (!d.reached) failed = true
    row.meanRouteM += d.length; row.meanSeconds += d.seconds; row.meanSpeed += d.seconds ? d.along / d.seconds : 0
    row.longestAirS = Math.max(row.longestAirS, d.air); row.furthestOffM = Math.max(row.furthestOffM, d.off)
    const fate = d.reached ? 'reached the monument' : `${d.flipped ? 'FLIPPED' : 'STOPPED'} ${d.along.toFixed(0)} m along at x ${d.x.toFixed(0)} z ${d.z.toFixed(0)} (${d.why}; the monument road begins ${(d.length - own).toFixed(0)} m along)`
    console.log(`alpine seed ${seed} at ${pace} (${speed.toFixed(1)} m/s): ${fate}; route ${d.length.toFixed(0)} m, of it the monument road ${own} m; ${d.seconds.toFixed(0)} s, mean ${(d.seconds ? d.along / d.seconds : 0).toFixed(1)} m/s; longest air ${d.air.toFixed(2)} s from ${d.airAlong.toFixed(0)} m along; strayed ${d.off.toFixed(1)} m at most`)
  })
}
for (const row of rows) {
  const drove = row.worlds - row.noRoad || 1
  row.meanRouteM = Math.round(row.meanRouteM / drove); row.meanSeconds = Math.round(row.meanSeconds / drove); row.meanSpeed = +(row.meanSpeed / drove).toFixed(1)
  row.longestAirS = +row.longestAirS.toFixed(2); row.furthestOffM = +row.furthestOffM.toFixed(1)
}
console.log(`\nSeeds: ${seeds.join(', ')}${sets.length ? '. Settings: ' + ground : ''}. ${flag('--road') ? 'The monument road alone, from its junction.' : 'From the road point nearest the arrival pad.'}`)
console.table(rows)
if (failed) process.exitCode = 1
