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
 */
import { params, worldGravity } from '../shared/params'
import { initPhysics } from '../src/core/physics'
import { applyPlanet } from '../src/world/planets'
import { generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { driveLine, normalPace, type Point, walkingPace } from '../tests/vehicles2/roadDrive'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const flag = (name: string) => process.argv.includes(name)
const DEFAULT_SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const seeds = (arg('--seeds')?.split(',').map(Number).filter(Number.isFinite)) ?? DEFAULT_SEEDS
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const which = arg('--pace') ?? 'both'
/** Two roads this near at some point are joined there. */
const LINK = 10

/**
 * The shortest way over the roads from the point nearest `from` to the point `to` (a point of one
 * of them), or null where the roads do not connect the two.
 */
function route(data: TerrainData, from: Point, to: Point): Point[] | null {
  const nodes: Point[] = [], edges: number[][] = []
  const link = (a: number, b: number) => { edges[a].push(b); edges[b].push(a) }
  for (const road of data.roads) {
    const first = nodes.length
    for (const p of road.points) { nodes.push(p); edges.push([]) }
    for (let i = first + 1; i < nodes.length; i++) link(i - 1, i)
    if (road.closed && nodes.length - first > 2) link(first, nodes.length - 1)
  }
  // Points of any two roads within LINK of each other, found through a grid of LINK cells.
  const cells = new Map<string, number[]>()
  nodes.forEach((p, i) => {
    const key = `${Math.floor(p.x / LINK)},${Math.floor(p.z / LINK)}`
    const list = cells.get(key)
    if (list) list.push(i); else cells.set(key, [i])
  })
  nodes.forEach((p, i) => {
    const cx = Math.floor(p.x / LINK), cz = Math.floor(p.z / LINK)
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of cells.get(`${cx + dx},${cz + dz}`) ?? []) {
        if (j > i + 1 && Math.hypot(nodes[j].x - p.x, nodes[j].z - p.z) <= LINK) link(i, j)
      }
    }
  })
  const nearest = (q: Point) => nodes.reduce((best, p, i) => Math.hypot(p.x - q.x, p.z - q.z) < Math.hypot(nodes[best].x - q.x, nodes[best].z - q.z) ? i : best, 0)
  const start = nearest(from), goal = nearest(to)
  // Dijkstra with a plain scan for the next node: a few thousand points, run once a world.
  const cost = new Float64Array(nodes.length).fill(Infinity), back = new Int32Array(nodes.length).fill(-1), done = new Uint8Array(nodes.length)
  cost[start] = 0
  for (;;) {
    let k = -1
    for (let i = 0; i < nodes.length; i++) if (!done[i] && cost[i] < Infinity && (k < 0 || cost[i] < cost[k])) k = i
    if (k < 0 || k === goal) break
    done[k] = 1
    for (const j of edges[k]) {
      const c = cost[k] + Math.hypot(nodes[j].x - nodes[k].x, nodes[j].z - nodes[k].z)
      if (c < cost[j]) { cost[j] = c; back[j] = k }
    }
  }
  if (cost[goal] === Infinity) return null
  const line: Point[] = []
  for (let k = goal; k >= 0; k = back[k]) line.push(nodes[k])
  return line.reverse()
}

await initPhysics()
interface Row { ground: string; pace: string; worlds: number; reached: number; stopped: number; flipped: number; noRoad: number; meanRouteM: number; meanSeconds: number; meanSpeed: number; longestAirS: number; furthestOffM: number }
const ground = sets.length ? sets.map(([id, v]) => `${id} ${v}`).join(', ') : 'alpine'
const paces = ([['walk', 'walking pace', walkingPace()], ['normal', 'a normal speed', normalPace()]] as const).filter(([key]) => which === 'both' || which === key)
const rows: Row[] = paces.map(([, pace]) => ({ ground, pace, worlds: 0, reached: 0, stopped: 0, flipped: 0, noRoad: 0, meanRouteM: 0, meanSeconds: 0, meanSpeed: 0, longestAirS: 0, furthestOffM: 0 }))
let failed = false
for (const seed of seeds) {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  for (const [id, value] of sets) params.set(id, value)
  const data = generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: 1 })
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const note = data.monumentRoad, pad = data.layout.spawns[0]
  const road = note && note.road >= 0 ? data.roads[note.road] : null
  if (!road || !pad) {
    console.log(`alpine seed ${seed}: ${!note ? 'roads that arrive did not apply' : 'the monument stands without a road'}; nothing to drive`)
    for (const row of rows) { row.worlds++; row.noRoad++ }
    continue
  }
  const own = (road.points.length - 1) * 4
  const way = flag('--road') ? [] : route(data, pad, road.points[0])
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
