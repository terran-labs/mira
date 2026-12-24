/**
 * How far down the mountain would the summit road have to end? (#1009)
 *
 * On 24 December 2026 no summit place fitted within 120 m of the landing on any of 12 Volcanic
 * or 12 Obsidian worlds: every bench overran its fill or its cut face, and the top was left
 * classic, a spur into a wall. The lead's question before choosing a way out: what does the cone
 * itself allow, with the limits as they are (fill 4 m, cut face 14 m, a quarter of the horizon
 * open) and the 120 m rule lifted?
 *
 * For each world this prints
 *
 *   SLOPE   the cone's own slope under the climb (the ground before any road was graded, read
 *           over 16 m), in degrees, every 20 m of road down from the landing to 400 m;
 *   BELOW   how far under the landing the road stands at those same stations, metres of height;
 *   PLACE   four searches from the landing to the foot of the climb, each for one kind of place
 *           alone, with the first station at which it fits: how far down the road, how far under
 *           the landing, its fill, its cut face, the climb's own wall beside it, its view, and
 *           how many stations were tried on the way:
 *             hairpin    a 12 m bench on the outside of a switchback corner;
 *             shoulder   a 12 m bench beside the climb, tried every 7 m or so;
 *             lay-by     a 12 m disc on the road itself, 3 m to the view side, the road level
 *                        for 28 m and ending at the disc's far edge;
 *             road end   the road simply ending, level for 28 m, nothing widened: a 9.5 m disc
 *                        (the road's own half flat, 19 m across) centred on its last point, so
 *                        the fill and face are the ground just beyond the end of the flat.
 *
 * Then a table a kind. The searches set SUMMIT_PROBE in roadArrivals.ts, which nothing else
 * writes, and put it back. A report, not a check.
 *
 *   npx tsx tools/summit-place-search.ts                          Volcanic and Obsidian, 12 seeds
 *   npx tsx tools/summit-place-search.ts --kinds ares --seeds 349433,1337
 */
import { params } from '../shared/params'
import { applyPlanet } from '../src/world/planets'
import { defaultPasses, generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../src/world/terrain/roadConstants'
import { SUMMIT_PROBE } from '../src/world/terrain/roadArrivals'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const seeds = arg('--seeds')?.split(',').map(Number).filter(Number.isFinite) ?? [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const kinds = (arg('--kinds') ?? 'volcanic,obsidian').split(',')
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })

const shipped = { ...SUMMIT_PROBE }
const only = { hairpin: false, shoulder: false, layby: false }
const searches: { name: string; probe: Partial<typeof SUMMIT_PROBE> }[] = [
  { name: 'hairpin', probe: { ...only, hairpin: true } },
  { name: 'shoulder', probe: { ...only, shoulder: true } },
  { name: 'lay-by', probe: { ...only, layby: true } },
  { name: 'road end', probe: { ...only, bench: false, layby: true, radius: ROAD_FLAT_HALF, off: 0, atEnd: true } },
]

for (const kind of kinds) {
  const table: Record<string, string | number>[] = []
  for (const seed of seeds) {
    // The roads on the ground as the roads pass found it: the climb and the cone under it. The
    // climb is whole only where the top is left classic; where a place was laid it stops there, and
    // the searches below read no further up than it goes. (This once built the roads of before
    // #1009 for the whole climb; they are gone.)
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    let natural: Float32Array | null = null
    const passes = defaultPasses().map(pass => ({
      name: pass.name,
      run(data: TerrainData) {
        if (pass.name === 'roads') natural = data.heights.slice()
        pass.run(data)
      },
    }))
    const classic = generateTerrain(seed, currentTerrainSettings(), { passes })
    const found = natural as Float32Array | null
    const climb = classic.roads.find(road => road.kind === 'volcano')
    if (!found || !climb || climb.points.length < 3) {
      console.log(`${kind} seed ${seed}: no climb`)
      continue
    }
    const n = classic.resolution, c = classic.cell, half = classic.size / 2
    const ground = (x: number, z: number) => {
      const fx = Math.min(n - 1.001, Math.max(0, (x + half) / c)), fz = Math.min(n - 1.001, Math.max(0, (z + half) / c))
      const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j, k = j * n + i
      return (found[k] * (1 - u) + found[k + 1] * u) * (1 - w) + (found[k + n] * (1 - u) + found[k + n + 1] * u) * w
    }
    const pts = climb.points, top = pts.length - 1
    const down = new Float64Array(pts.length)
    for (let i = top - 1; i >= 0; i--) down[i] = down[i + 1] + Math.hypot(pts[i].x - pts[i + 1].x, pts[i].z - pts[i + 1].z)
    const slopes: number[] = [], below: number[] = []
    for (let d = 0; d <= 400; d += 20) {
      let i = top
      while (i > 0 && down[i] < d) i--
      if (down[i] < d) break
      const p = pts[i]
      const gx = (ground(p.x + 8, p.z) - ground(p.x - 8, p.z)) / 16, gz = (ground(p.x, p.z + 8) - ground(p.x, p.z - 8)) / 16
      slopes.push(Math.round(Math.atan(Math.hypot(gx, gz)) * 180 / Math.PI))
      below.push(Math.round(pts[top].y - p.y))
    }
    console.log(`${kind} SLOPE seed ${seed} (the cone under the climb, degrees, every 20 m of road down from the landing): ${slopes.join(' ')}`)
    console.log(`${kind} BELOW seed ${seed} (the road under the landing at those stations, metres of height): ${below.join(' ')}`)
    const row: Record<string, string | number> = { seed, climbM: Math.round(down[0]), climbRiseM: Math.round(pts[top].y - pts[0].y), landingY: Math.round(pts[top].y) }
    for (const search of searches) {
      Object.assign(SUMMIT_PROBE, shipped, { back: Infinity }, search.probe)
      applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
      for (const [id, value] of sets) params.set(id, value)
      const world = generateTerrain(seed, currentTerrainSettings())
      Object.assign(SUMMIT_PROBE, shipped)
      const place = world.roadSummit
      const key = search.name.replace(/[ -]/g, '')
      if (!place) {
        console.log(`${kind} PLACE seed ${seed} ${search.name}: no summit record`)
        continue
      }
      const stations = place.tried?.length ?? 0
      if (place.where === 'classic') {
        console.log(`${kind} PLACE seed ${seed} ${search.name}: fits nowhere on the climb (${stations} stations tried; the nearest fit, ${Math.round(place.back ?? 0)} m down, was refused for ${place.refused})`)
        row[`${key}DownM`] = 'none'
        row[`${key}BelowM`] = ''
        continue
      }
      // A place at the spur's end, on the spur or on level ground at the landing needs no search.
      const lower = place.where === 'shoulder' || place.where === 'hairpin' || place.where === 'layby'
      console.log(`${kind} PLACE seed ${seed} ${search.name}: ${lower ? `first fits ${Math.round(place.back ?? 0)} m down the road, ${(place.drop ?? 0).toFixed(1)} m under the landing` : `fits at the top (${place.where})`}: fill ${(place.fill ?? 0).toFixed(1)} m, cut face ${(place.face ?? 0).toFixed(1)} m${place.wall !== undefined ? `, the climb's own wall beside it ${place.wall.toFixed(1)} m` : ''}, view ${Math.round(place.view * 100)}%, ${stations} stations tried`)
      row[`${key}DownM`] = lower ? Math.round(place.back ?? 0) : 0
      row[`${key}BelowM`] = lower ? Math.round(place.drop ?? 0) : 0
    }
    table.push(row)
  }
  console.log(`\n${kind}: the first station at which each kind of place fits, searching from the landing to the foot of the climb with the limits as they are and no 120 m rule. DownM: metres of road below the landing. BelowM: metres of height under the landing. climbRiseM: the whole climb's rise, for scale. "none": fits nowhere on the climb.`)
  console.table(table)
}
