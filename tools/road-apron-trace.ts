/**
 * Which pass moved the ground round a road end (#1009).
 *
 * The ramp placer tests each strip's open end on the ground as it stands when ramps are placed.
 * Six passes run after it. On 24 December 2026 one Alpine strip (seed 894493 on the glaciated
 * ground) read open to the placer and walled on the finished world. This builds one world with
 * the passes run one at a time and, after each, prints how far the ground within --reach metres
 * of a point has moved since the pass before (and how near the point the nearest move was), and
 * what the placer's own check makes of the nearest strip it laid, with the two figures the check
 * is made of: the ground its flood reaches climbing 30 degrees (walled means under 3 ha) and
 * whether its 14 degree flood reaches liquid (a shore is never walled). The check floods up to
 * 3 ha, far beyond the strip, so the default reach is 300 m. After the passes it lists every
 * cave and cavern within reach. The pass after which a figure turns is the one.
 *
 *   npx tsx tools/road-apron-trace.ts --kind alpine --seed 894493 --at=-742,524 \
 *     --set=terrain.alpineGeomorph:2
 *   npx tsx tools/road-apron-trace.ts --kind obsidian --seed 271828 --at=120,-300 --reach 120
 *
 *   npx tsx tools/road-apron-trace.ts --kind badlands --seed 349433 --summit
 *     the same for the summit place: the point is where the roads pass put it and the reach is
 *     its disc, so the pass after which cells move is the one that left it out of level.
 *
 * The check reads the hillside over a roofed cavern, not the cavern floor the height grid holds
 * there (roadEnds.ts, roofedGround). So after the passes the tool says of the nearest and the
 * largest move of each pass whether that cell lies under a cavern's roof: a move that does is a
 * tunnel under a hill and no pit, and the placer's check should not have turned on it.
 *
 * Last it names every road that passes within 40 m of the point: its place in the road list, its
 * kind and what it arrives at, the road's own height there, the ground the roads pass found and
 * the ground now. That is how a cutting found on a map gets a name (which road, how deep).
 *
 * Roads that arrive are on unless --classic is given (the placer's check and the summit place
 * only exist with them; --classic builds today's roads, for a cutting found on a world without
 * the setting). It runs the core pass list (defaultPasses), which is what every kind builds from
 * today. A report, not a check.
 */
import { params } from '../shared/params'
import { applyPlanet } from '../src/world/planets'
import { defaultPasses, generateTerrain, SEA_LEVEL, type TerrainData } from '../src/world/terrain/generate'
import { CLIMB_DEG, pocketFlood, roofedGround, STEEP_DEG, underCavernRoof } from '../src/world/terrain/roadEnds'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const kind = arg('--kind') ?? 'alpine'
const seed = Number(arg('--seed') ?? 894493)
const at = (process.argv.find(a => a.startsWith('--at='))?.slice(5) ?? '0,0').split(',').map(Number)
const summit = process.argv.includes('--summit')
let reach = Number(arg('--reach') ?? 300)
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })

applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
for (const [id, value] of sets) params.set(id, value)

let last: Float32Array | null = null
const movedCells: { after: string; which: string; x: number; z: number; by: number }[] = []
const rows: Record<string, string | number>[] = []
function probe(name: string, data: TerrainData): void {
  if (summit) {
    // Nothing to follow until the roads pass has placed it.
    const place = data.roadSummit
    if (!place) return
    // The disc, its verge and the cell past it that a wheel at the disc's edge still stands on.
    at[0] = place.x; at[1] = place.z; reach = place.radius + 2.75
  }
  const { heights, resolution: n, cell: c } = data
  const half = data.size / 2
  const i0 = Math.max(0, Math.floor((at[0] - reach + half) / c)), i1 = Math.min(n - 1, Math.ceil((at[0] + reach + half) / c))
  const j0 = Math.max(0, Math.floor((at[1] - reach + half) / c)), j1 = Math.min(n - 1, Math.ceil((at[1] + reach + half) / c))
  let low = Infinity, high = -Infinity
  let cells = 0, sum = 0, moved = 0, most = 0, mostAt = '', lowered = 0, raised = 0, nearest = Infinity, nearestAt = ''
  let mostCell: { x: number; z: number } | null = null, nearestCell: { x: number; z: number; by: number } | null = null
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const x = i * c - half, z = j * c - half
    const off = Math.hypot(x - at[0], z - at[1])
    if (off > reach) continue
    const k = j * n + i
    cells++
    sum += heights[k]
    if (heights[k] < low) low = heights[k]
    if (heights[k] > high) high = heights[k]
    if (!last) continue
    const d = heights[k] - last[k]
    if (Math.abs(d) > 0.25) {
      moved++
      if (d < 0) lowered++; else raised++
      if (off < nearest) { nearest = off; nearestCell = { x, z, by: d }; nearestAt = `${Math.round(off)} m off at x ${Math.round(x)} z ${Math.round(z)} (${d.toFixed(1)} m)` }
    }
    if (Math.abs(d) > Math.abs(most)) { most = d; mostCell = { x, z }; mostAt = `x ${Math.round(x)} z ${Math.round(z)}` }
  }
  // The placer's check on the strip nearest the point, on the ground as it stands now.
  let verdict = 'no strip yet'
  const strip = (data.roadApronChecks ?? []).reduce<{ d: number; c: NonNullable<TerrainData['roadApronChecks']>[number] } | null>((best, check) => {
    const d = Math.hypot(check.x - at[0], check.z - at[1])
    return !best || d < best.d ? { d, c: check } : best
  }, null)
  if (strip) {
    // The placer reads the sea from the generation settings: dry worlds have none.
    const flood = pocketFlood(data, data.settings.dry === 0 ? SEA_LEVEL : null)
    const e = strip.c, b = { x: e.x - e.dx * e.back, z: e.z - e.dz * e.back }
    const steep = flood.flood(e, b, e.dx, e.dz, Math.tan(STEEP_DEG * Math.PI / 180))
    const climb = flood.flood(e, b, e.dx, e.dz, Math.tan(CLIMB_DEG * Math.PI / 180))
    verdict = `${flood.walled(e, e.dx, e.dz, e.back) ? 'WALLED' : 'open'}: ${(steep.area / 10000).toFixed(2)} ha at 30 degrees, ${(climb.area / 10000).toFixed(2)} ha at 14${climb.reachedLiquid ? ', reaches liquid' : ', no liquid'} (strip end ${strip.d.toFixed(0)} m from the point)`
  }
  rows.push({
    after: name, meanHeight: +(sum / Math.max(1, cells)).toFixed(2), reliefM: +(high - low).toFixed(2), cellsMovedOver25cm: moved, lowered, raised,
    largestMoveM: +most.toFixed(2), largestAt: mostAt, nearestMove: nearestAt, placerCheck: verdict,
  })
  if (moved && mostCell) movedCells.push({ after: name, which: 'largest move', ...(mostCell as { x: number; z: number }), by: most })
  if (nearestCell) movedCells.push({ after: name, which: 'nearest move', ...(nearestCell as { x: number; z: number; by: number }) })
  last = heights.slice()
}

let beforeRoads: Float32Array | null = null
const passes = defaultPasses().map(pass => ({
  name: pass.name,
  run(data: TerrainData) {
    if (pass.name === 'roads') beforeRoads = data.heights.slice()
    pass.run(data)
    probe(pass.name, data)
  },
}))
const classic = process.argv.includes('--classic')
const world = generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: classic ? 0 : 1 }, { passes })
console.log(`${kind} seed ${seed}${classic ? ", today's roads" : ', roads that arrive'}, ground within ${reach.toFixed(0)} m of x ${Math.round(at[0])} z ${Math.round(at[1])}${summit ? ` (the summit place: ${world.roadSummit?.where}${world.roadSummit?.refused ? ', refused' : ''})` : ''}, after each pass (moves are against the pass before):`)
console.table(rows)
const holes = [...(world.caves ?? []).map(c => ({ what: 'cave', x: c.x, z: c.z })), ...(world.caverns ?? []).map(c => ({ what: 'cavern', x: c.x, z: c.z }))]
  .map(h => ({ ...h, x: Math.round(h.x), z: Math.round(h.z), metresOff: Math.round(Math.hypot(h.x - at[0], h.z - at[1])) }))
  .filter(h => h.metresOff <= reach).sort((p, q) => p.metresOff - q.metresOff)
console.log(holes.length ? 'Caves and caverns within reach (their mouths; a cavern also carves its passages):' : 'No cave or cavern mouth within reach.')
if (holes.length) console.table(holes)
// Is each move a real hole, or a cavern's floor under its roof?
const roofed = roofedGround(world)
const n = world.resolution, half = world.size / 2
const verdicts = movedCells.map(cell => {
  const k = Math.round((cell.z + half) / world.cell) * n + Math.round((cell.x + half) / world.cell)
  const inWindow = (world.caverns ?? []).filter(c => c.ground.nx > 0).find(c => {
    const i = Math.round((cell.x + half) / world.cell) - c.ground.ix0, j = Math.round((cell.z + half) / world.cell) - c.ground.iz0
    return i >= 0 && j >= 0 && i < c.ground.nx && j < c.ground.nz
  })
  return {
    after: cell.after, which: cell.which, x: Math.round(cell.x), z: Math.round(cell.z), movedM: +cell.by.toFixed(1),
    inCavernWindow: inWindow ? `yes, mouth x ${Math.round(inWindow.x)} z ${Math.round(inWindow.z)}${inWindow.through ? ', a through tunnel' : ''}` : 'no',
    underRoof: inWindow ? underCavernRoof(inWindow, cell.x, cell.z) : false,
    gridNow: +world.heights[k].toFixed(1), hillsideKept: roofed && roofed[k] === roofed[k] ? +roofed[k].toFixed(1) : 'none',
  }
})
if (verdicts.length) {
  console.log('Each pass\'s largest and nearest move: under a cavern roof (the flood reads hillsideKept there) or a real change to the ground:')
  console.table(verdicts)
}
// The summit place: every cell under its disc, verge and the ring the surface is read from that
// is off its level, with the stretch of the climb it takes its height from. A place that reads
// out of level with no pass moving a cell is explained here or nowhere.
if (summit && world.roadSummit && !world.roadSummit.refused) {
  const place = world.roadSummit
  const climb = world.roads.find(road => road.kind === 'volcano')
  const pts = climb?.points ?? []
  const along = new Float64Array(pts.length)
  for (let i = 1; i < pts.length; i++) along[i] = along[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
  // To the verge and no further: the bench is level to 2 m beyond its disc (BENCH_VERGE in
  // roadArrivals.ts) and its face or bank begins there. A wider ring (2.75 m, until 24 December
  // 2026) listed the first cell of the bank as ground out of level.
  const ring = place.radius + 2
  const offLevel: Record<string, string | number>[] = []
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = i * world.cell - half, z = j * world.cell - half
    const d = Math.hypot(x - place.x, z - place.z)
    if (d > ring) continue
    const k = j * n + i
    const by = world.heights[k] - place.y
    if (Math.abs(by) <= 0.3) continue
    let best = Infinity, at = -1
    pts.forEach((p, q) => { const e = Math.hypot(p.x - x, p.z - z); if (e < best) { best = e; at = q } })
    offLevel.push({
      x: Math.round(x), z: Math.round(z), metresFromCentre: +d.toFixed(1), offLevelM: +by.toFixed(2), roadDist: +world.roadDist[k].toFixed(1),
      nearestClimbPointM: +best.toFixed(1), thatPointBackFromEndM: at < 0 ? '' : Math.round(along[pts.length - 1] - along[at]), thatPointOffLevelM: at < 0 ? '' : +(pts[at].y - place.y).toFixed(2),
    })
  }
  console.log(offLevel.length
    ? `Cells within ${ring.toFixed(2)} m of the summit place more than 0.3 m off its level (${place.y.toFixed(2)}). roadDist under 9.5 is a road's own flat; thatPointBackFromEndM is how far back along the climb from its end the nearest point of it lies:`
    : `No cell within ${ring.toFixed(2)} m of the summit place is more than 0.3 m off its level (${place.y.toFixed(2)}).`)
  if (offLevel.length) console.table(offLevel)
}
// Which roads pass the point, and how deep each one cut or filled there.
const near = world.roads.map((road, index) => {
  let best = Infinity, bestPoint = road.points[0]
  for (const p of road.points) {
    const d = Math.hypot(p.x - at[0], p.z - at[1])
    if (d < best) { best = d; bestPoint = p }
  }
  const k = Math.round((bestPoint.z + half) / world.cell) * n + Math.round((bestPoint.x + half) / world.cell)
  const found = beforeRoads ? beforeRoads[k] : NaN
  return {
    road: index, kind: road.kind, arrives: road.arrives ?? '', surface: road.surface ?? '', metresOff: Math.round(best),
    x: Math.round(bestPoint.x), z: Math.round(bestPoint.z), roadY: +bestPoint.y.toFixed(1),
    groundBeforeRoads: +found.toFixed(1), groundNow: +world.heights[k].toFixed(1), cutM: +(found - bestPoint.y).toFixed(1),
  }
}).filter(r => r.metresOff <= 40).sort((p, q) => p.metresOff - q.metresOff)
console.log(near.length ? 'Roads within 40 m of the point (cutM over 0 is a cutting, under 0 a fill, at the road\'s nearest point):' : 'No road within 40 m of the point.')
if (near.length) console.table(near)
