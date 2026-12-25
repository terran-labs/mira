/**
 * Alpine landform report (#1009). Generates a fresh Alpine world in Node and prints, per seed, the
 * numbers the range is judged by: summit height (whole world, and outside the central horn), the
 * hypsometric curve (share of ground by height band above the arrival pad), mean and 90th percentile
 * slope in each band, and how much of each band a Buggy can stand on and reach from the pad.
 *
 * The climb limit is the Buggy's tested ramp (tests/vehicles2/buggy-shared-chassis-570: 14 degrees),
 * the same figure and the same flood the shelves work uses (#820), so the two reports agree.
 * A report, not a check: nothing here is pinned in a blocking test.
 *
 *   npx tsx tools/alpine-landform-stats.ts [seed ...] [--set=terrain.id:value,...] [--tune=key:value,...]
 *
 * --tune overrides the glaciated range's tuning (GLACIATED in alpineGeo/geomorph.ts), for finding
 * which step shapes a number. It changes nothing a player can reach.
 */
import { applyPlanet } from '../src/world/planets'
import { params } from '../shared/params'
import sharp from 'sharp'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { defaultPasses, generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { alpineGlaciatedPassWith } from '../src/world/terrain/alpineGeo/landformPass'

const CLIMB_DEG = 14
const CLIMB = Math.tan(CLIMB_DEG * Math.PI / 180)
// A cell this near a road centre line was graded by the road (carriageway and shoulder).
const ROAD_HALF = 11.5
// Road cells in a row a road-free way may take: across a road, never along it.
const CROSS = 7
/** Height bands above the arrival pad, metres. */
const BANDS = [-1e9, 0, 15, 40, 70, 100, 140, 180, 230, 1e9]

const args = process.argv.slice(2)
const seeds = args.filter(a => !a.startsWith('--')).map(Number)
const tune = Object.fromEntries((args.find(a => a.startsWith('--tune='))?.slice(7) ?? '').split(',').filter(Boolean)
  .map(kv => { const [k, v] = kv.split(':'); return [k, Number(v)] }))
/** --map=dir: write reach-seed<seed>.png there. Bright green reached above the meadow line, dark
 * green reached below it, yellow standable but not reached, then tan, grey and dark by steepness;
 * the horn's disc is tinted red and the lakes are blue. */
const mapDir = args.find(a => a.startsWith('--map='))?.slice(6)
const zoom = args.find(a => a.startsWith('--zoom='))?.slice(7).split(',').map(Number)
const sets = (args.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })

function world(seed: number): { data: TerrainData; ms: number } {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  for (const [id, value] of sets) params.set(id, value)
  const t0 = performance.now()
  const passes = !Object.keys(tune).length ? undefined : defaultPasses().map(p => p.name !== 'alpineGlaciated' ? p : alpineGlaciatedPassWith(tune))
  const data = generateTerrain(seed, currentTerrainSettings(), passes ? { passes } : {})
  return { data, ms: performance.now() - t0 }
}

/** Open water of the inland lakes, square metres: ground under a lake's surface within its radius. */
function wet(d: TerrainData): number {
  const n = d.resolution, m = n - 1, c = d.cell, half = d.size / 2, wrap = (i: number) => ((i % m) + m) % m
  let cells = 0
  for (const l of d.inlandLakes ?? []) {
    const r = Math.ceil(l.radius / c), ci = Math.round((l.x + half) / c), cj = Math.round((l.z + half) / c)
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++)
      if (Math.hypot(i, j) * c <= l.radius && d.heights[wrap(cj + j) * n + wrap(ci + i)] < l.surface) cells++
  }
  return cells * c * c
}

async function report(seed: number) {
  const { data: d, ms } = world(seed)
  const n = d.resolution, m = n - 1, h = d.heights, c = d.cell, half = d.size / 2
  const wrap = (i: number) => ((i % m) + m) % m
  const at = (i: number, j: number) => h[wrap(j) * n + wrap(i)]
  const slope = new Float32Array(m * m)
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++)
    slope[j * m + i] = Math.hypot(at(i + 1, j) - at(i - 1, j), at(i, j + 1) - at(i, j - 1)) / (2 * c)

  const pad = d.layout.spawns[0]
  const pi = wrap(Math.round((pad.x + half) / c)), pj = wrap(Math.round((pad.z + half) / c))
  const padY = at(pi, pj)

  // The same flood as the shelves test: step and cell slope both within the climb.
  // `noRoad` asks what a driver reaches without a road doing the climbing: at or above the 15 m
  // band a road may be crossed (CROSS cells in a row, a graded width and a little) but not
  // followed. Shutting road cells outright, the first form of this, read a side valley as closed
  // wherever a road had been laid across its mouth. Roads on the valley floor stay open: the pad
  // itself sits on one.
  const roadCell = (i: number, j: number) => d.roadDist[wrap(j) * n + wrap(i)] < ROAD_HALF
  const flood = (noRoad: boolean) => {
    // run: the fewest road cells in a row behind any way to the cell; 255 is not reached.
    const run = new Uint8Array(m * m).fill(255), queue = new Int32Array(m * m * (CROSS + 2))
    let qa = 0, qb = 0
    run[pj * m + pi] = 0; queue[qb++] = pj * m + pi
    while (qa < qb) {
      const k = queue[qa++], i = k % m, j = (k - i) / m, y = at(i, j), here = run[k]
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const ii = wrap(i + di), jj = wrap(j + dj), r = jj * m + ii
        if (slope[r] > CLIMB) continue
        const yy = at(ii, jj)
        if (Math.abs(yy - y) / (c * Math.hypot(di, dj)) > CLIMB) continue
        let next = 0
        if (noRoad && yy - padY >= BANDS[2] && roadCell(ii, jj)) { next = here + 1; if (next > CROSS) continue }
        if (next >= run[r]) continue
        run[r] = next; queue[qb++] = r
      }
    }
    const seen = new Uint8Array(m * m)
    for (let k = 0; k < seen.length; k++) seen[k] = run[k] === 255 ? 0 : 1
    return seen
  }
  const seen = flood(false), seenNoRoad = flood(true)

  const v = d.layout.volcano
  const hornR = v.radius * 1.15
  let top = -Infinity, topX = 0, topZ = 0, topOut = -Infinity, topOutX = 0, topOutZ = 0
  const rgb = mapDir ? new Uint8Array(m * m * 3) : null
  const perBand = BANDS.slice(1).map(() => ({ cells: 0, sum: 0, slopes: [] as number[], stand: 0, reach: 0, reachNoRoad: 0 }))
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const k = j * m + i, y = at(i, j), x = i * c - half, z = j * c - half
    if (y > top) { top = y; topX = x; topZ = z }
    let dx = x - v.x, dz = z - v.z
    dx -= d.size * Math.round(dx / d.size); dz -= d.size * Math.round(dz / d.size)
    const inHorn = dx * dx + dz * dz <= hornR * hornR
    if (!inHorn && y > topOut) { topOut = y; topOutX = x; topOutZ = z }
    const rel = y - padY
    if (rgb) {
      const t = slope[k], o = k * 3
      let r = 60, g = 56, b = 52
      // Green: reached without following a road. Orange: reached only by road. Magenta: the pad.
      if (seenNoRoad[k]) { if (rel >= 15) { r = 70; g = 230; b = 90 } else { r = 40; g = 120; b = 60 } }
      else if (seen[k]) { if (rel >= 15) { r = 255; g = 150; b = 40 } else { r = 150; g = 90; b = 30 } }
      else if (t <= CLIMB) { r = 235; g = 215; b = 70 }
      else if (t <= 0.577) { r = 190; g = 160; b = 120 }
      else if (t <= 1) { r = 130; g = 130; b = 130 }
      if (d.lava.pools.some(p => { let px = x - p.x, pz = z - p.z; px -= d.size * Math.round(px / d.size); pz -= d.size * Math.round(pz / d.size); return px * px + pz * pz < p.radius * p.radius && y < p.surface })) { r = 50; g = 110; b = 220 }
      if (inHorn) r = Math.min(255, r + 50)
      if ((Math.abs(i - pi) <= 6 && Math.abs(j - pj) <= 1) || (Math.abs(j - pj) <= 6 && Math.abs(i - pi) <= 1)) { r = 255; g = 0; b = 255 }
      rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = b
    }
    // The horn is not this mode's ground: its disc is left out of the bands.
    if (inHorn) continue
    let b = 0
    while (rel >= BANDS[b + 1]) b++
    const band = perBand[b]
    band.cells++; band.sum += slope[k]; band.slopes.push(slope[k])
    if (slope[k] <= CLIMB) band.stand++
    if (seen[k]) band.reach++
    if (seenNoRoad[k]) band.reachNoRoad++
  }

  const deg = (t: number) => Math.atan(t) * 180 / Math.PI
  if (rgb && mapDir) await sharp(Buffer.from(rgb), { raw: { width: m, height: m, channels: 3 } }).png().toFile(`${mapDir}/reach-seed${seed}.png`)
  // --zoom=x,z,half: the ground within `half` metres of a point at 4 pixels a cell, to see what
  // stops the flood. Grass green by slope up to the climb, then yellow (to 19 degrees), orange (to
  // 30), red (to 45) and black; ground the flood reached is tinted blue; a contour every 5 m.
  if (zoom && mapDir) {
    const [zx, zz, zh] = zoom
    const ci = Math.round((zx + half) / c), cj = Math.round((zz + half) / c), r = Math.round(zh / c), w = 2 * r + 1, S = 4
    const img = new Uint8Array(w * S * w * S * 3)
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const i = wrap(ci + di), j = wrap(cj + dj), k = j * m + i, t = slope[k], y = at(i, j)
      let R = 60, G = 150 - 200 * t, B = 60
      if (t > 1) { R = 20; G = 20; B = 20 } else if (t > 0.577) { R = 200; G = 40; B = 40 } else if (t > 0.344) { R = 235; G = 140; B = 40 } else if (t > CLIMB) { R = 235; G = 215; B = 70 }
      if (seenNoRoad[k]) { B = 230; R = R * 0.6 }
      else if (seen[k]) { B = 150; R = R * 0.8 }
      const line = Math.floor(y / 5) !== Math.floor(at(i + 1, j) / 5) || Math.floor(y / 5) !== Math.floor(at(i, j + 1) / 5)
      for (let b = 0; b < S; b++) for (let a = 0; a < S; a++) {
        const o = (((dj + r) * S + b) * w * S + (di + r) * S + a) * 3
        const dark = line && (a === S - 1 || b === S - 1) ? 0.45 : 1
        img[o] = R * dark; img[o + 1] = G * dark; img[o + 2] = B * dark
      }
    }
    await sharp(Buffer.from(img), { raw: { width: w * S, height: w * S, channels: 3 } }).png().toFile(`${mapDir}/zoom-seed${seed}.png`)
    const row: string[] = []
    for (let di = -r; di <= r; di += 2) row.push(at(wrap(ci + di), wrap(cj)).toFixed(0))
    console.error(`zoom row west to east through z ${zz}, every ${2 * c} m: ${row.join(' ')}`)
    const col: string[] = []
    for (let dj = -r; dj <= r; dj += 2) col.push(at(wrap(ci), wrap(cj + dj)).toFixed(0))
    console.error(`zoom column north to south through x ${zx}, every ${2 * c} m: ${col.join(' ')}`)
  }
  const total = m * m
  const rows = perBand.map((band, b) => {
    // Numeric sort of a typed copy: used only for this report's percentile.
    const sorted = Float32Array.from(band.slopes).sort()
    const p90 = sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : 0
    return {
      band: `${BANDS[b] < -1e8 ? 'below' : BANDS[b]}..${BANDS[b + 1] > 1e8 ? 'top' : BANDS[b + 1]}`,
      areaPct: +(band.cells / total * 100).toFixed(1),
      meanDeg: band.cells ? +deg(band.sum / band.cells).toFixed(1) : 0,
      p90Deg: +deg(p90).toFixed(1),
      standPct: band.cells ? +(band.stand / band.cells * 100).toFixed(1) : 0,
      reachPct: band.cells ? +(band.reach / band.cells * 100).toFixed(1) : 0,
      reachNoRoadPct: band.cells ? +(band.reachNoRoad / band.cells * 100).toFixed(1) : 0,
    }
  })
  const above = perBand.slice(2)
  const sum = (f: (b: typeof perBand[number]) => number) => above.reduce((s, b) => s + f(b), 0)
  const timings = Object.fromEntries(Object.entries(d.timings).map(([k, t]) => [k, k.startsWith('ice.') ? +t.toFixed(1) : Math.round(t)]).filter(([k, t]) => (k as string).startsWith('ice.') || (t as number) >= 20))
  console.log(JSON.stringify({
    seed, size: d.size, buildMs: Math.round(ms), climbDeg: CLIMB_DEG,
    padY: +padY.toFixed(1),
    summit: { y: +top.toFixed(1), x: Math.round(topX), z: Math.round(topZ) },
    summitOutsideHorn: { y: +topOut.toFixed(1), x: Math.round(topOutX), z: Math.round(topOutZ) },
    horn: { x: Math.round(v.x), z: Math.round(v.z), radius: Math.round(hornR) },
    above15m: {
      areaPct: +(sum(b => b.cells) / total * 100).toFixed(1),
      standPct: +(sum(b => b.stand) / sum(b => b.cells) * 100).toFixed(1),
      reachPct: +(sum(b => b.reach) / sum(b => b.cells) * 100).toFixed(1),
      reachNoRoadPct: +(sum(b => b.reachNoRoad) / sum(b => b.cells) * 100).toFixed(1),
    },
    lakes: d.lava.pools.length, inlandLakes: d.inlandLakes?.length ?? 0,
    // Counting lakes hides a world that swaps three wide ones for three tarns: give their open water too.
    lakeRadii: (d.inlandLakes ?? []).map(l => l.radius), lakeHectares: +(wet(d) / 1e4).toFixed(2), roads: d.roads.length,
    timings,
  }))
  console.table(rows)
}

for (const seed of seeds.length ? seeds : [349433, 894493]) await report(seed)
