/**
 * Every road's grade on the surface a vehicle drives, and which roads go over the rule (#1009).
 *
 * tests/world/massif-routes.test.ts holds every road of every planet under 15 degrees on the
 * collider, measured over each pair of points two apart. When it fails it names a road's kind
 * and a number. This prints the rest: which world, which road, where along it, what the road
 * was planned at there, how far the finished surface is from the plan, and what else stands at
 * that spot (another road, a turnout, the summit place, a pad, the monument, a ramp). That is
 * what tells a road planned too steep from a road planned within the rule and then cut across
 * by something laid after it.
 *
 * It also counts each world's roads by kind, and the outer roads by where they arrive, so two
 * commits can be compared for what a player has to drive.
 *
 * The surface is the height field. Where a road runs over an enclosed spring outlet the height
 * field holds the bore below and the test reads the cavern's roof instead; those points are
 * left out here and counted.
 *
 * Under each road over the rule, a second line: the surface height at the two points of its
 * steepest pair after each pass that moved either. The world is built a second time for that,
 * so the pass that broke the grade is named and not guessed at.
 *
 * A second line a world is its water: rivers, how many are spring fed, the fords on its roads,
 * and each river that ends within 50 m of a road without reaching the sea or another river,
 * which is a river that stopped at a road it may not ford. Run at two commits it shows what a
 * change to where rivers may ford did to them. The file uses nothing newer than 18fffc15d, so
 * it can be copied into an older checkout.
 *
 * --hills adds a line a sector for the highland roads: waypoints, places to hang a road from,
 * routes traced, why the ones that failed did, and what became of the sector.
 *
 * Two lines a world, two more for each road over the rule, then a table.
 *
 *   npx tsx tools/road-collider-grades.ts                      the massif routes test's 13 worlds, its settings
 *   npx tsx tools/road-collider-grades.ts --world desert,ares     those of the 13 only
 *   npx tsx tools/road-collider-grades.ts --as planet --only badlands --seeds 1,7,17
 *                                                              as the game sets a planet up (applyPlanet)
 *   npx tsx tools/road-collider-grades.ts --as planet --all --seeds 1,17
 *   npx tsx tools/road-collider-grades.ts --as planet --fresh  a newly made world's settings
 *   npx tsx tools/road-collider-grades.ts --set=terrain.hillRoads:0
 *   npx tsx tools/road-collider-grades.ts --every              list every road, not only those over the rule
 *   npx tsx tools/road-collider-grades.ts --as planet --only badlands --seeds 1,7,17 --hills
 */
import { params } from '../shared/params'
import { PLANETS } from '../src/world/planetRecipes'
import { applyPlanet } from '../src/world/planets'
import { settingsForRecipe } from '../src/world/planetMap'
import { defaultPasses, generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { distanceToPolyline } from '../src/world/terrain/raster'
import type { Road } from '../src/world/terrain/roads'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings, type TerrainSettings } from '../src/world/terrain/settings'

const CAP = Math.tan(15 * Math.PI / 180)
const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const flag = (name: string) => process.argv.includes(name)
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(pair => { const [id, value] = pair.split(':'); return [id, Number(value)] as const })
const mode = arg('--as') ?? 'routes'
const seeds = arg('--seeds')?.split(',').map(Number).filter(Number.isFinite) ?? [1, 7, 17]
const kinds = flag('--all') ? PLANETS.map(p => p.id) : (arg('--only') ?? 'badlands').split(',')

interface Case { name: string; seed: number; size?: number; settings: () => TerrainSettings }

function routesCases(): Case[] {
  // tests/world/massif-routes.test.ts, its cases and its settings.
  const recipe = (id: string) => PLANETS.find(p => p.id === id)!
  const of = (id: string, seed: number, size?: number): Case => ({
    name: `${id}.${seed}${size ? ' size ' + size : ''}`, seed, size,
    settings: () => {
      const s = { ...settingsForRecipe(recipe(id)), massifStyle: 1, caves: 1, riverSeating: 1, macroShapes: 1, alpineGranite: id === 'alpine' ? 1 : 0 }
      for (const [key, value] of sets) (s as unknown as Record<string, number>)[key.replace(/^terrain\./, '')] = value
      return s
    },
  })
  const all = [...PLANETS.map(p => of(p.id, 417)), of('archipelago', 19, 1024), of('alpine', 19, 1024), of('alpine', 373048)]
  const pick = arg('--world')?.split(',')
  return pick ? all.filter(c => pick.some(name => c.name.startsWith(name))) : all
}

function planetCases(): Case[] {
  return kinds.flatMap(kind => seeds.map((seed): Case => ({
    name: `${kind}.${seed}`, seed,
    settings: () => {
      if (flag('--fresh')) applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
      else applyPlanet(kind, seed)
      for (const [id, value] of sets) params.set(id, value)
      return currentTerrainSettings()
    },
  })))
}

const deg = (grade: number) => (Math.atan(grade) * 180 / Math.PI).toFixed(1)
const lengthOf = (road: Road) => {
  let sum = 0
  for (let i = 1; i < road.points.length; i++) sum += Math.hypot(road.points[i].x - road.points[i - 1].x, road.points[i].z - road.points[i - 1].z)
  return sum
}
const label = (road: Road) => `${road.kind}${road.arrives ? ' (' + road.arrives + ')' : ''}${road.closed ? ' ring' : ''}`

/** What else stands at a spot: the nearest other road and any level place or structure over it. */
function standing(data: TerrainData, road: Road, x: number, z: number): string {
  const out: string[] = []
  let near = Infinity, which = -1
  data.roads.forEach((other, index) => {
    if (other === road) return
    const d = distanceToPolyline(other.points, other.closed, x, z)
    if (d < near) { near = d; which = index }
  })
  if (which >= 0) out.push(`nearest other road ${near.toFixed(0)} m (road ${which} ${label(data.roads[which])})`)
  for (const t of data.roadTurnouts ?? []) {
    const d = Math.hypot(x - t.x, z - t.z)
    if (d < t.radius + 12) out.push(`${t.bench ? 'bench' : 'turnout'} of ${t.radius} m, centre ${d.toFixed(0)} m off`)
  }
  const place = data.roadSummit
  if (place && !place.refused) {
    const d = Math.hypot(x - place.x, z - place.z)
    if (d < place.radius + 12) out.push(`summit place (${place.where}) of ${place.radius} m, centre ${d.toFixed(0)} m off`)
  }
  for (const pad of data.layout.spawns) {
    const d = Math.hypot(x - pad.x, z - pad.z)
    if (d < 60) out.push(`a pad ${d.toFixed(0)} m off`)
  }
  const m = data.monument
  if (m) {
    const d = Math.hypot(x - m.x, z - m.z)
    if (d < m.radius + 30) out.push(`the monument ${d.toFixed(0)} m off`)
  }
  for (const a of data.architectures ?? []) {
    const d = Math.hypot(x - a.x, z - a.z)
    if (d < 60) out.push(`a ${a.kind} ${d.toFixed(0)} m off`)
  }
  const others: [string, readonly { x: number; z: number }[] | undefined][] = [
    ['an arch', data.arches], ['a spring cave', data.caves], ['a space base', data.spaceBases],
  ]
  for (const [name, list] of others) for (const o of list ?? []) {
    const d = Math.hypot(x - o.x, z - o.z)
    if (d < 80) out.push(`${name} ${d.toFixed(0)} m off`)
  }
  for (const c of data.caverns ?? []) {
    const d = Math.hypot(x - c.centreX, z - c.centreZ)
    if (d < 120) out.push(`a cavern's centre ${d.toFixed(0)} m off`)
  }
  for (const river of data.lava.rivers) {
    const d = distanceToPolyline(river.points, false, x, z)
    if (d < 40) out.push(`a river's line ${d.toFixed(0)} m off`)
  }
  for (const pool of data.lava.pools) {
    const d = Math.hypot(x - pool.x, z - pool.z) - pool.radius
    if (d < 30) out.push(`a pool's edge ${d.toFixed(0)} m off`)
  }
  return out.join('; ') || 'nothing else near'
}

const table: Record<string, string | number>[] = []
for (const c of mode === 'planet' ? planetCases() : routesCases()) {
  const settings = c.settings()
  const data = generateTerrain(c.seed, settings, c.size ? { size: c.size } : {})
  /** The two points of each over the rule road's steepest pair, and the line they are printed under. */
  const spots: { line: number; ax: number; az: number; bx: number; bz: number }[] = []
  const sampler = new HeightSampler(data)
  const caverns = data.caverns ?? []
  const overCavern = (x: number, z: number) => {
    const ix = (x + data.size * 0.5) / data.cell, iz = (z + data.size * 0.5) / data.cell
    return caverns.some(({ ground }) => ix >= ground.ix0 - 1 && ix <= ground.ix0 + ground.nx && iz >= ground.iz0 - 1 && iz <= ground.iz0 + ground.nz)
  }
  const byKind = new Map<string, number>()
  for (const road of data.roads) byKind.set(label(road), (byKind.get(label(road)) ?? 0) + 1)
  const lines: string[] = []
  let over = 0, skipped = 0, worstGrade = 0
  data.roads.forEach((road, index) => {
    const pts = road.points
    const h = pts.map(p => sampler.heightAt(p.x, p.z))
    let worst = 0, at = -1, windows = 0, first = -1, last = -1
    for (let i = 2; i < pts.length; i++) {
      const a = pts[i - 2], b = pts[i]
      const run = Math.hypot(b.x - a.x, b.z - a.z)
      if (run < 0.01) continue
      if (overCavern(a.x, a.z) || overCavern(b.x, b.z)) { skipped++; continue }
      const grade = Math.abs(h[i] - h[i - 2]) / run
      if (grade >= CAP) { windows++; if (first < 0) first = i - 2; last = i }
      if (grade > worst) { worst = grade; at = i }
    }
    worstGrade = Math.max(worstGrade, worst)
    if (worst < CAP && !flag('--every')) return
    if (worst >= CAP) over++
    if (at < 0) { lines.push(`    road ${index} ${label(road)}: ${pts.length} points, nothing to measure`); return }
    const a = pts[at - 2], b = pts[at]
    const run = Math.hypot(b.x - a.x, b.z - a.z)
    const planned = Math.abs(b.y - a.y) / run
    let plannedWorst = 0
    for (let i = 2; i < pts.length; i++) {
      const r = Math.hypot(pts[i].x - pts[i - 2].x, pts[i].z - pts[i - 2].z)
      if (r >= 0.01) plannedWorst = Math.max(plannedWorst, Math.abs(pts[i].y - pts[i - 2].y) / r)
    }
    lines.push(`    road ${index} ${label(road)}, ${Math.round(lengthOf(road))} m, ${pts.length} points: surface ${deg(worst)} deg (${worst.toFixed(3)}) between points ${at - 2} and ${at}`
      + ` at x ${Math.round((a.x + b.x) / 2)} z ${Math.round((a.z + b.z) / 2)}; planned there ${deg(planned)} deg, the road's steepest planned ${deg(plannedWorst)} deg;`
      + ` surface off the plan by ${(h[at - 2] - a.y).toFixed(1)} m and ${(h[at] - b.y).toFixed(1)} m;`
      + (windows ? ` ${windows} pairs over the rule, points ${first} to ${last};` : '')
      + ` ${standing(data, road, (a.x + b.x) / 2, (a.z + b.z) / 2)}`
      + (road.fords.length ? `; the road has ${road.fords.length} ford${road.fords.length > 1 ? 's' : ''}, points ${road.fords.map(f => `${f.start} to ${f.end}`).join(', ')}` : ''))
    if (worst >= CAP) spots.push({ line: lines.length - 1, ax: a.x, az: a.z, bx: b.x, bz: b.z })
  })
  if (spots.length && !flag('--no-trace')) {
    // The world again, reading the two points after every pass.
    const seen: string[][] = spots.map(() => [])
    const before: string[] = spots.map(() => '')
    generateTerrain(c.seed, settings, {
      ...(c.size ? { size: c.size } : {}),
      passes: defaultPasses().map(pass => ({
        name: pass.name,
        run(d: TerrainData) {
          pass.run(d)
          const now = new HeightSampler(d)
          spots.forEach((spot, i) => {
            const pair = `${now.heightAt(spot.ax, spot.az).toFixed(1)} and ${now.heightAt(spot.bx, spot.bz).toFixed(1)}`
            if (pair !== before[i]) { seen[i].push(`${pass.name} ${pair}`); before[i] = pair }
          })
        },
      })),
    })
    // Last first, so the lines stay under their roads as they are put in.
    for (let i = spots.length - 1; i >= 0; i--) lines.splice(spots[i].line + 1, 0, `      surface at those two points after each pass that moved it: ${seen[i].join('; ')}`)
  }
  const kindsLine = [...byKind.entries()].map(([k, n]) => `${k} ${n}`).join(', ')
  console.log(`${c.name} | ${data.roads.length} roads: ${kindsLine || 'none'} | over 15 degrees: ${over}${skipped ? ` | ${skipped} pairs over a cavern left out` : ''}`)
  // The water: rivers, fords, and rivers that stop at a road.
  const rivers = data.lava.rivers
  const fordsBy = new Map<string, number>()
  for (const road of data.roads) if (road.fords.length) fordsBy.set(label(road), (fordsBy.get(label(road)) ?? 0) + road.fords.length)
  const fords = [...fordsBy.values()].reduce((a, b) => a + b, 0)
  const stopped: string[] = []
  let ruledStops = 0
  rivers.forEach((river, index) => {
    // (A river the ford rule stopped is marked on newer tips; an older checkout has no such mark.)
    const ruled = Boolean((river as { stoppedAtRoad?: boolean }).stoppedAtRoad)
    if (ruled) ruledStops++
    if (!ruled && (river.seaMouth || river.tributary)) return
    const end = river.points[river.points.length - 1]
    let near = Infinity, which = -1
    data.roads.forEach((road, ri) => {
      const d = distanceToPolyline(road.points, road.closed, end.x, end.z)
      if (d < near) { near = d; which = ri }
    })
    if (!ruled && near > 50) return
    let length = 0
    for (let i = 1; i < river.points.length; i++) length += Math.hypot(river.points[i].x - river.points[i - 1].x, river.points[i].z - river.points[i - 1].z)
    stopped.push(`river ${index}${river.source ? ' (spring fed)' : river.overflow ? ' (the lake\'s overflow)' : ''}, ${Math.round(length)} m, ends at x ${Math.round(end.x)} z ${Math.round(end.z)} in a pool of ${river.pool.radius.toFixed(0)} m,`
      + ` ${near.toFixed(0)} m from road ${which} ${label(data.roads[which])}${ruled ? ', stopped there by the ford rule' : ''}`)
  })
  const toSea = rivers.filter(r => r.seaMouth).length, joining = rivers.filter(r => r.tributary).length
  console.log(`    water: ${rivers.length} rivers (${toSea} to the sea, ${joining} into another river, ${rivers.length - toSea - joining} to a pool), ${rivers.filter(r => r.source).length} spring fed, ${(data.caves ?? []).length} spring caves; ${fords} fords`
    + (fords ? ` (${[...fordsBy.entries()].map(([k, n]) => `${k} ${n}`).join(', ')})` : '')
    + `; ${stopped.length} end at a road, ${ruledStops} of them stopped by the ford rule${stopped.length ? ': ' + stopped.join('; ') : ''}`)
  if (flag('--hills')) {
    for (const note of data.hillRoadNotes ?? []) {
      const why = Object.entries(note.why).map(([reason, count]) => `${reason} ${count}`).join(', ')
      console.log(`    hills, sector ${note.sector}: ${note.result}; waypoints ${note.waypoints}, kept ${note.picked}, places to hang from ${note.pairs}, traced ${note.traced}${why ? ' (' + why + ')' : ''}`)
    }
    if (!data.hillRoadNotes) console.log('    hills: no notes at this commit, or hill roads are off')
  }
  for (const line of lines) console.log(line)
  table.push({
    world: c.name, roads: data.roads.length,
    hill: data.roads.filter(r => r.kind === 'hill').length,
    outer: data.roads.filter(r => r.kind === 'plain' && !!r.arrives).length,
    rim: data.roads.filter(r => r.kind === 'rim').length,
    over15: over, worstDeg: deg(worstGrade),
    rivers: rivers.length, fords, toSea, endAtRoad: stopped.length, fordRuleStops: ruledStops, springCaves: (data.caves ?? []).length,
  })
}
console.log(`\n${mode === 'planet' ? 'As the game sets a planet up' : 'The massif routes test\'s worlds and settings'}${sets.length ? '. Settings: ' + sets.map(([id, v]) => `${id} ${v}`).join(', ') : ''}.`
  + ' outer: plain roads planned from the ground and marked with where they arrive (0 on a commit that lays the classic stubs, which are unmarked).')
console.table(table)
