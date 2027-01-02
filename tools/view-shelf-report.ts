/**
 * View shelves report (#820): in how many of 24 Alpine worlds could a driver reach a granite shelf high on a wall and look DOWN on
 * something, and, where only the way up is missing, which line a natural bench would have to follow. It searches the finished
 * ground, changes nothing and never judges: it is the test the new mountains (#1009) are held against after every change.
 *
 *   node tools/with-vite.mjs tools/view-shelf-report.ts                     all 24 worlds, about two minutes
 *   node tools/with-vite.mjs tools/view-shelf-report.ts --part 0/3          one third of them, to run three side by side
 *   node tools/with-vite.mjs tools/view-shelf-report.ts --seeds 7,15        only these
 *   node tools/with-vite.mjs tools/view-shelf-report.ts --looser            and which looser driving limits would open a shelf
 *
 * The rule (both leads, 1 January 2027), all of it at once, in the limits B below:
 *   - the ground 150 m out lies 20 m or more below the eye (25 m is counted too), 8 m or more within 25 m of the lip and 10 m
 *     within 40 m, and the lip itself is below the line of sight;
 *   - four fifths of the view are open; a lake, fall, town, peak or canyon stands in the middle of it;
 *   - lip, outer face and back wall are granite, and the back wall is the mountain's own, 40 degrees or steeper;
 *   - the floor of 8 by 14 m and the ramp cut at most 4 m and fill at most 3 m; the ramp is 7 m wide, at most 250 m long and 20
 *     percent steep, 60 m or more from a peak or knife ridge, and off lakes, falls, roads, towns, caves and goat trails;
 *   - at most 1,200 m of driving from the start, and at most 5 percent of the world's trees in the view.
 * Ten worlds of 24 or more: shelves are worth building. On that day it was 0 on the live ground and 2 on the new mountains.
 *
 * Lines: WORLD what passed; PLACE each shelf; ALONE the places that miss one limit only; BENCH for the places that lack only the
 * way, the highest one and the one with the shortest way: the spot, the nearest drivable ground below it, and the bench's line from
 * where the car can get in 1,200 m of driving; BENCH2400 the same from 2,400 m. `out` and `in` say how far the mountain would have to
 * step out or back to keep 20 percent, on the middle line only: a bed 7 m wide needs its flat width on top of that. A line much
 * longer than its two ends are apart zigzags up the wall. RESULT is how many worlds pass.
 *
 * It is no judge of beauty. A subject counts as seen when no ground and no giant tree hides it; ordinary trees are not asked. On 1
 * January 2027 a spot with a drop of 26 m and a fall in view showed a level meadow and no fall, while those with 54 and 59 m held.
 * Take a picture from the seat before a spot counts.
 */
import { canonicalNameSeed, canonicalSeed } from '../shared/publicWorldIdentity'
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { ROAD_ENVELOPE, SHELVES, stepGrade } from '../src/world/terrain/alpineGeo/shelves'
import { alpineReservedSites } from '../src/world/terrain/alpineLandform'
import { SPECIES, TREE_STRIDE } from '../src/world/terrain/forest'
import { SIERRA_CROWN_HEIGHT } from '../src/world/terrain/forestLayout'
import { generateTerrain, passesForWorld, terrainPassRunner, type TerrainData } from '../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../src/world/terrain/roadConstants'
import { terrainRockField } from '../src/world/terrain/rockCover'
import { HeightSampler, sealSeam } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { materializationPointOf } from '../src/world/terrain/spawn'

const line = (s: string) => process.stdout.write(s + '\n')
const SEEDS = [canonicalSeed('alpine'), 894493, 463380, 115841, 349433, ...Array.from({ length: 19 }, (_, i) => i + 1)]
const option = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] ?? '' }
const [PART, PARTS] = (option('--part') ?? '0/1').split('/').map(Number), ONLY = option('--seeds')?.split(',').map(Number), LOOSER = process.argv.includes('--looser')
/** The agreed bar of 1 January 2027 (both leads). Lengths in metres, slopes as rise over run. */
const B = { drive: 1200, ramp: 250, width: 7, cut: 4, fill: 3, grade: .2, drop: 20, great: 25, fall25: 8, fall40: 10, wall: .84, open: .8, ridge: 60, deep: 8, long: 14, eye: 1.6, trees: 5 }
const BITS = ['floor', 'keepoff', 'ridge', 'reach', 'fall', 'drop', 'wall', 'open', 'granite', 'subject'] as const
type Bit = typeof BITS[number]
const WAYS = [[1, 0], [2, 1], [1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-2, 1], [-1, 0], [-2, -1], [-1, -1], [-1, -2], [0, -1], [1, -2], [1, -1], [2, -1]] as const
const MID = [-30, -20, -10, 0, 10, 20, 30].map(a => [Math.cos(a * Math.PI / 180), Math.sin(a * Math.PI / 180)] as const)
const WIDE = Array.from({ length: 17 }, (_, k) => { const a = (k - 8) * 7.5 * Math.PI / 180; return [Math.cos(a), Math.sin(a)] as const })
const top = (species: number, scale: number) => scale * (species === SPECIES.alpineKrum ? SIERRA_CROWN_HEIGHT.krum
  : species === SPECIES.alpineHemlock || species === SPECIES.broadleaf ? SIERRA_CROWN_HEIGHT.hemlock
  : species === SPECIES.redwood || species === SPECIES.redwoodYoung ? 62
  : species === SPECIES.bush || species === SPECIES.redwoodLog || species === SPECIES.redwoodStump ? 2 : SIERRA_CROWN_HEIGHT.fir)

interface Place { x: number; z: number; y: number; ux: number; uz: number; way: number; ramp: number; cut: number; fill: number; drop: number; fall25: number; fall40: number; open: number; wall: number; face: number; back: number; subject: string; trees: number; score: number }

function search(seed: number) {
  const t0 = performance.now()
  applyPlanet('alpine', seed, { fresh: true, nameSeed: canonicalNameSeed('alpine'), resetWorld: true }); snapSeaLevel()
  const settings = currentTerrainSettings(), passes = passesForWorld({ settings }), cutAt = passes.findIndex(p => p.name === 'graniteShelves')
  const data = generateTerrain(seed, settings, { passes: passes.slice(0, cutAt) })
  // Today's goat trails, from the whole world as it is.
  const whole: TerrainData = { ...data, heights: data.heights.slice(), trees: data.trees.slice(), treePlan: data.treePlan?.slice(), treeOriginalSlots: data.treeOriginalSlots?.slice(), timings: {} }
  const run = terrainPassRunner(whole); for (const p of passes.slice(cutAt)) run(p)
  sealSeam(data)
  const { heights, resolution: res, cell, size, roadDist } = data, n = res - 1, half = size / 2
  const w = (i: number) => i >= 0 && i < n ? i : ((i % n) + n) % n
  const at = (i: number, j: number) => heights[w(j) * res + w(i)]
  const h = (x: number, z: number) => {
    const fx = (x + half) / cell, fz = (z + half) / cell, i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
  }
  const near = (a: number, b: number) => { const d = a - b; return d - size * Math.round(d / size) }
  const idx = (x: number, z: number) => w(Math.round((z + half) / cell)) * n + w(Math.round((x + half) / cell))
  const disc = (mask: Uint8Array, x: number, z: number, r: number, when?: (k: number) => boolean) => {
    for (let j = Math.floor((z - r + half) / cell); j <= Math.ceil((z + r + half) / cell); j++) for (let i = Math.floor((x - r + half) / cell); i <= Math.ceil((x + r + half) / cell); i++) {
      const dx = i * cell - half - x, dz = j * cell - half - z, k = w(j) * n + w(i)
      if (dx * dx + dz * dz <= r * r && (!when || when(k))) mask[k] = 1
    }
  }
  const strip = (mask: Uint8Array, pts: readonly { x: number; z: number }[], r: number) => {
    for (let i = 1; i < pts.length; i++) {
      const dx = near(pts[i].x, pts[i - 1].x), dz = near(pts[i].z, pts[i - 1].z), m = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 4))
      for (let q = 0; q <= m; q++) disc(mask, pts[i - 1].x + dx * q / m, pts[i - 1].z + dz * q / m, r)
    }
  }
  const keep = new Uint8Array(n * n), water = new Uint8Array(n * n), surf = new Float32Array(n * n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) surf[j * n + i] = heights[j * res + i]
  const sites = alpineReservedSites(data)
  for (const d of sites.discs) disc(keep, d.x, d.z, d.radius)
  for (const r of sites.rivers) strip(keep, r.points, r.radius)
  for (const p of data.layout.spawns) disc(keep, p.x, p.z, 90)
  disc(keep, data.layout.volcano.x, data.layout.volcano.z, data.layout.volcano.radius * 1.15)
  const pools = [...data.lava.pools, ...(data.lava.lake ? [data.lava.lake] : [])]
  for (const l of pools) { disc(water, l.x, l.z, l.radius, k => surf[k] < l.surface + .3); const wet = new Uint8Array(n * n); disc(wet, l.x, l.z, l.radius); for (let k = 0; k < wet.length; k++) if (wet[k] && surf[k] < l.surface) surf[k] = l.surface }
  for (const r of data.lava.rivers) strip(water, r.points, r.width / 2)
  const goats = new Uint8Array(n * n)
  for (const l of whole.benchLinks ?? []) strip(goats, [{ x: l.ax, z: l.az }, { x: l.bx, z: l.bz }], 5)
  const s = (x: number, z: number) => surf[idx(x, z)]
  // A peak or a knife ridge: the ground falls 40 degrees or more to both sides within 24 m.
  const sharp = new Uint8Array(n * n), nearSharp = new Uint8Array(n * n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (const [a, b, r] of [[6, 0, 24], [0, 6, 24], [4, 4, 22.6], [4, -4, 22.6]]) {
    const y = at(i, j)
    if (y - at(i + a, j + b) > .84 * r && y - at(i - a, j - b) > .84 * r) { sharp[j * n + i] = 1; break }
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (sharp[j * n + i]) disc(nearSharp, i * cell - half, j * cell - half, B.ridge)
  const start = materializationPointOf(new HeightSampler(data))

  // Driving: over ground within the tested climb and over roads; then one ramp; then on over such ground.
  const holds = new Uint8Array(n * n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const gx = (at(i + 1, j) - at(i - 1, j)) / (2 * cell), gz = (at(i, j + 1) - at(i, j - 1)) / (2 * cell), road = roadDist[j * res + i] < ROAD_FLAT_HALF
    if (road || (gx * gx + gz * gz <= SHELVES.climb ** 2 && !water[j * n + i])) holds[j * n + i] = 1
  }
  const queue = () => { const b: number[][] = []; return { b, put(d: number, k: number) { const q = Math.floor(d / 4); (b[q] ??= []).push(k) } } }
  const flood = (way: Float32Array, ramp: Float32Array, seeds: number[], most: number) => {
    const { b, put } = queue(); for (const k of seeds) put(way[k], k)
    for (let q = 0; q < b.length; q++) { const B1 = b[q]; if (B1) for (let e = 0; e < B1.length; e++) {
      const k = B1[e], i = k % n, j = (k - i) / n, d = way[k]
      if (Math.floor(d / 4) < q) continue
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const to = w(j + dj) * n + w(i + di), next = Math.fround(d + cell * (di && dj ? Math.SQRT2 : 1))
        if (next > most || next >= way[to] || !holds[to] || stepGrade(at, i, j, di, dj, cell) > SHELVES.climb) continue
        way[to] = next; ramp[to] = ramp[k]; put(next, to)
      }
    } }
  }
  const level = new Float32Array(n * n)
  { const a = new Float32Array(n * n)
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { let t = 0; for (let d = -2; d <= 2; d++) t += at(i + d, j); a[j * n + i] = t / 5 }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { let t = 0; for (let d = -2; d <= 2; d++) t += a[w(j + d) * n + i]; level[j * n + i] = t / 5 } }
  for (let k = 0; k < level.length; k++) { const i = k % n, j = (k - i) / n, gx = (at(i + 2, j) - at(i - 2, j)) / (4 * cell), gz = (at(i, j + 2) - at(i, j - 2)) / (4 * cell); level[k] -= .5 * Math.min(1, Math.hypot(gx, gz)) }
  interface Limits { drive: number; ramp: number; cut: number; fill: number; grade: number; ridge: boolean }
  const reachOf = (L: Limits) => {
    const way = new Float32Array(n * n).fill(Infinity), ramp = new Float32Array(n * n), onRamp = new Uint8Array(n * n)
    const s0 = idx(start.x, start.z); way[s0] = 0; flood(way, ramp, [s0], L.drive)
    const ground = way.slice(), m = Math.floor(n / 2), long = new Float32Array(m * m * 16).fill(Infinity), total = new Float32Array(m * m * 16)
    const { b, put } = queue(), wm = (i: number) => ((i % m) + m) % m
    const ok = new Uint8Array(m * m)
    const may = (i: number, j: number) => {
      const c = j * m + i
      if (!ok[c]) { const k = 2 * j * n + 2 * i, road = roadDist[2 * j * res + 2 * i]; ok[c] = keep[k] || water[k] || goats[k] || (L.ridge && nearSharp[k]) || (road < ROAD_ENVELOPE && Math.abs(level[k] - heights[2 * j * res + 2 * i]) > .8) ? 1 : 2 }
      return ok[c] === 2
    }
    const fits = (x: number, z: number, y: number, px: number, pz: number) => {
      for (const o of [-B.width / 2, 0, B.width / 2]) { const g = h(x + px * o, z + pz * o); if (g - y > L.cut || y - g > L.fill) return false }
      return true
    }
    const step = (i: number, j: number, d: number, y0: number, l0: number, t0: number) => {
      const [di, dj] = WAYS[d], a = wm(i + di), c = wm(j + dj), to = (c * m + a) * 16 + d, l = 2 * cell * Math.hypot(di, dj), next = Math.fround(l0 + l)
      if (next > L.ramp || t0 + l > L.drive || next >= long[to] || !may(a, c)) return
      const k = 2 * c * n + 2 * a; if (ground[k] < Infinity) return
      const y = level[k]; if (Math.abs(y - y0) > L.grade * l) return
      const x = 2 * i * cell - half, z = 2 * j * cell - half, ex = di * 2 * cell, ez = dj * 2 * cell, px = -ez / l, pz = ex / l
      if (!fits(x + ex, z + ez, y, px, pz) || !fits(x + ex / 2, z + ez / 2, (y + y0) / 2, px, pz)) return
      long[to] = next; total[to] = t0 + l; put(next, to)
    }
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) { const k = 2 * j * n + 2 * i; if (ground[k] < Infinity) for (let d = 0; d < 16; d++) step(i, j, d, heights[2 * j * res + 2 * i], 0, ground[k]) }
    const seeds: number[] = []
    for (let q = 0; q < b.length; q++) { const B1 = b[q]; if (B1) for (let e = 0; e < B1.length; e++) {
      const st = B1[e], d = st % 16, c = (st - d) / 16, i = c % m, j = (c - i) / m
      if (Math.floor(long[st] / 4) < q) continue
      const k = 2 * j * n + 2 * i
      if (total[st] < way[k]) { way[k] = total[st]; ramp[k] = long[st]; onRamp[k] = 1; if (holds[k] && Math.abs(level[k] - heights[2 * j * res + 2 * i]) < 1) seeds.push(k) }
      for (let t = -1; t <= 1; t++) step(i, j, (d + t + 16) % 16, level[k], long[st], total[st])
    } }
    flood(way, ramp, seeds, L.drive)
    let cells = 0; for (const v of way) if (v < Infinity) cells++
    return { way, ramp, onRamp, ground, cells }
  }
  const limits: Limits = { drive: B.drive, ramp: B.ramp, cut: B.cut, fill: B.fill, grade: B.grade, ridge: true }
  const R = reachOf(limits)
  const LOOSE: [string, ReturnType<typeof reachOf>][] = !LOOSER ? [] : ([['R600 D2400', { ramp: 600, drive: 2400 }], ['R600 D2400 G25', { ramp: 600, drive: 2400, grade: .25 }], ['R600 D2400 C8', { ramp: 600, drive: 2400, cut: 8, fill: 6 }],
    ['R600 D2400 G25 C8', { ramp: 600, drive: 2400, grade: .25, cut: 8, fill: 6 }], ['R600 D1200 G25 C8', { ramp: 600, grade: .25, cut: 8, fill: 6 }], ['R400 D2400 G25 C8', { ramp: 400, drive: 2400, grade: .25, cut: 8, fill: 6 }],
    ['R600 D2400 G25 C8 ridge', { ramp: 600, drive: 2400, grade: .25, cut: 8, fill: 6, ridge: false }], ['R1000 D3000 G25 C8', { ramp: 1000, drive: 3000, grade: .25, cut: 8, fill: 6 }]] as [string, Partial<Limits>][]).map(([name, o]) => [name, reachOf({ ...limits, ...o })])

  // The way a natural bench would have to take: from any ground the car reaches by itself, along the contour where it can.
  const SIDES = WAYS.map(([a, b]) => ({ a, b, l: cell * Math.hypot(a, b) }))
  const steep = (k: number) => { const i = k % n, j = (k - i) / n; return Math.hypot(at(i + 1, j) - at(i - 1, j), at(i, j + 1) - at(i, j - 1)) / (2 * cell) > 1.43 }
  const benchesFrom = (most: number) => {
    const ground = new Float32Array(n * n).fill(Infinity), none = new Float32Array(n * n), s0 = idx(start.x, start.z)
    ground[s0] = 0; flood(ground, none, [s0], most)
    const cost = new Float32Array(n * n).fill(Infinity), from = new Int32Array(n * n).fill(-1), { b, put } = queue()
    for (let k = 0; k < cost.length; k++) if (ground[k] < Infinity) { cost[k] = 0; put(0, k) }
    for (let q = 0; q < b.length; q++) { const B1 = b[q]; if (B1) for (let e = 0; e < B1.length; e++) {
      const k = B1[e], i = k % n, j = (k - i) / n, c = cost[k]
      if (Math.floor(c / 4) < q) continue
      for (const { a, b: d, l } of SIDES) {
        const to = w(j + d) * n + w(i + a)
        if (ground[to] < Infinity || keep[to] || water[to]) continue
        const next = Math.fround(c + l * (1 + 12 * Math.max(0, Math.abs(level[to] - level[k]) / l - B.grade) + (steep(to) ? 1 : 0) + (nearSharp[to] ? 1 : 0) + (goats[to] ? 2 : 0)))
        if (next >= cost[to] || next > 12000) continue
        cost[to] = next; from[to] = k; put(next, to)
      }
    } }
    return { ground, cost, from }
  }
  const benchLine = (Q: ReturnType<typeof benchesFrom>, spot: { k: number; y: number }) => {
    if (Q.cost[spot.k] === Infinity) return 'no line: lakes, roads or towns close it off'
    const cells: number[] = []; for (let k = spot.k; k >= 0; k = Q.from[k]) cells.push(k)
    cells.reverse()
    const X = (k: number) => (k % n) * cell - half, Z = (k: number) => Math.floor(k / n) * cell - half, run = [0], g = cells.map(k => level[k]); g[g.length - 1] = spot.y
    for (let q = 1; q < cells.length; q++) run.push(run[q - 1] + Math.hypot(near(X(cells[q]), X(cells[q - 1])), near(Z(cells[q]), Z(cells[q - 1]))))
    const long = run[run.length - 1], rise = spot.y - g[0]
    // The bed nowhere steeper than the limit that stays closest to the ground as it is: how far the mountain has to step out or in.
    let out = 0, into = 0
    for (let p = 0; p < g.length; p++) {
      let hi = Infinity, lo = -Infinity; for (let q = 0; q < g.length; q++) { const d = B.grade * Math.abs(run[p] - run[q]); hi = Math.min(hi, g[q] + d); lo = Math.max(lo, g[q] - d) }
      const bed = (hi + lo) / 2; out = Math.max(out, bed - g[p]); into = Math.max(into, g[p] - bed)
    }
    const metres = (when: (k: number) => boolean) => { let t = 0; for (let q = 1; q < cells.length; q++) if (when(cells[q])) t += run[q] - run[q - 1]; return t.toFixed(0) }
    const marks: string[] = []; for (let q = 0, next = 0; q < cells.length; q++) if (run[q] >= next || q === cells.length - 1) { marks.push(`${X(cells[q])},${g[q].toFixed(0)},${Z(cells[q])}`); next = run[q] + Math.max(40, long / 8) }
    return `from ${X(cells[0])} ${g[0].toFixed(1)} ${Z(cells[0])} after ${Q.ground[cells[0]].toFixed(0)} m | climbs ${rise.toFixed(0)} long ${long.toFixed(0)} slope ${(100 * rise / Math.max(1, long)).toFixed(0)} percent | at 20 percent out ${out.toFixed(0)} in ${into.toFixed(0)} | over 55 deg ${metres(steep)} m, by a ridge ${metres(k => nearSharp[k] === 1)} m, goat trail ${metres(k => goats[k] === 1)} m | line ${marks.join(' > ')}`
  }

  // What there is to look at.
  const subjects: { name: string; x: number; y: number; z: number; least: number; most: number; worth: number }[] = []
  for (const l of pools) if (l.radius > 12) subjects.push({ name: 'lake', x: l.x, y: l.surface + 1, z: l.z, least: 40, most: 700, worth: 10 })
  for (const r of data.lava.rivers) for (const d of r.drops ?? []) if (d.height >= 6) { const p = r.points[d.steepest?.start ?? d.start]; subjects.push({ name: `fall ${d.height.toFixed(0)} m`, x: p.x, y: p.y + 1, z: p.z, least: 40, most: 600, worth: 10 }) }
  for (const b of data.spaceBases ?? []) subjects.push({ name: 'town', x: b.x, y: b.y + 12, z: b.z, least: 60, most: 900, worth: 7 })
  for (let j = 0; j < n; j += 2) for (let i = 0; i < n; i += 2) {
    const y = at(i, j); let peak = true
    for (let b = -30; b <= 30 && peak; b += 3) for (let a = -30; a <= 30 && peak; a += 3) if (a * a + b * b <= 900 && at(i + a, j + b) > y) peak = false
    if (peak) subjects.push({ name: 'peak', x: i * cell - half, y: y - 2, z: j * cell - half, least: 150, most: 1000, worth: 5 })
  }
  const clear = (x: number, y: number, z: number, dx: number, dy: number, dz: number, d: number) => { for (let r = 12; r < d - 8; r += 8) if (h(x + dx * r / d, z + dz * r / d) > y + dy * r / d) return false; return true }
  const subjectOf = (x: number, y: number, z: number, ux: number, uz: number) => {
    const seen: { name: string; d: number; worth: number }[] = []
    for (const q of subjects) {
      const dx = near(q.x, x), dz = near(q.z, z), d = Math.hypot(dx, dz)
      if (d < q.least || d > q.most || dx * ux + dz * uz < .94 * d) continue
      if (q.name === 'peak' && (q.y - y) / d < .105) continue
      if (clear(x, y, z, dx, q.y - y, dz, d)) seen.push({ name: q.name, d, worth: q.worth })
    }
    // A canyon: along the middle of the view the ground lies 40 m down and then climbs 40 m again within 400 m.
    let low = 0, far = 0
    for (let r = 20; r <= 400; r += 8) { const g = s(x + ux * r, z + uz * r) - y; if (g < low) { low = g; far = r } else if (low < -40 && g > low + 40) { seen.push({ name: `canyon ${(-low).toFixed(0)} m deep`, d: far, worth: 6 }); break } }
    return seen.sort((a, b) => b.worth - a.worth || a.d - b.d)
  }
  const rock = terrainRockField(data, { pbr: true, useF16: false, shift: { x: 0, y: 0 }, solid: true, cavityOn: false, blend: 0, lakes: [] } as never)
  const stone = (x: number, z: number) => rock(x, h(x, z), z, -1e4)
  const giants = new Float32Array(n * n).fill(-1e6), count = data.trees.length / TREE_STRIDE
  for (let t = 0; t < data.trees.length; t += TREE_STRIDE) if (data.trees[t + 4] === SPECIES.redwood) { const k = idx(data.trees[t], data.trees[t + 2]); giants[k] = Math.max(giants[k], data.trees[t + 1] + 50) }

  const passed: Place[] = [], alone = new Map<Bit, { cells: number; best: number }>(), loose = new Map<string, { cells: number; best: number; at: string }>(), short: number[] = []
  let worthy = 0
  const fails: Bit[] = [], spots: { k: number; x: number; z: number; y: number; ux: number; uz: number; drop: number; seen: string }[] = []
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const gx = (at(i + 5, j) - at(i - 5, j)) / (10 * cell), gz = (at(i, j + 5) - at(i, j - 5)) / (10 * cell), g = Math.hypot(gx, gz)
    if (g < .15) continue
    const x = i * cell - half, z = j * cell - half, k = j * n + i
    for (let d = 0; d < 16; d++) {
      const l = Math.hypot(WAYS[d][0], WAYS[d][1]), ux = WAYS[d][0] / l, uz = WAYS[d][1] / l
      if (-(gx * ux + gz * uz) < .7 * g) continue
      fails.length = 0
      const px = -uz, pz = ux, F = (o: number, a: number) => h(x + ux * o + px * a, z + uz * o + pz * a)
      let hi = -Infinity, lo = Infinity
      for (const o of [-B.deep / 2, 0, B.deep / 2]) for (let a = -B.long / 2; a <= B.long / 2; a += 3.5) { const q = F(o, a); hi = Math.max(hi, q); lo = Math.min(lo, q) }
      if (hi - lo > B.cut + B.fill) fails.push('floor')
      // The level the way arrives at, as near as the cut and fill allow.
      const reachAt = (Q: { way: Float32Array; ramp: Float32Array; onRamp: Uint8Array; ground: Float32Array }, pick?: { way: number; ramp: number; y: number }) => {
        let best = Infinity
        for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
          const c = w(j + b) * n + w(i + a), v = Q.way[c] + cell * Math.hypot(a, b)
          if (v >= best) continue
          const y = Q.onRamp[c] && Q.ground[c] === Infinity ? level[c] : at(i + a, j + b), want = Math.min(Math.max(y, hi - B.cut), lo + B.fill)
          if (Math.abs(want - y) > 1.5) continue
          best = v; if (pick) { pick.way = v; pick.ramp = Q.ramp[c]; pick.y = want }
        }
        return best < Infinity
      }
      const got = { way: Infinity, ramp: 0, y: Math.min(Math.max(at(i, j), hi - B.cut), lo + B.fill) }
      const arrives = reachAt(R, got); if (!arrives) fails.push('reach')
      if (fails.length > 1) continue
      const y = got.y, eye = y + B.eye, lip = B.deep / 2
      if (keep[k] || water[k] || goats[k] || roadDist[j * res + i] < ROAD_ENVELOPE + 4) { fails.push('keepoff'); if (fails.length > 1) continue }
      if (nearSharp[k]) { fails.push('ridge'); if (fails.length > 1) continue }
      let f25 = 0, f40 = 0, drop = 0, each = 0, sees = 0
      for (const [c, v] of MID) {
        const dx = ux * c - uz * v, dz = ux * v + uz * c, lx = x + ux * lip, lz = z + uz * lip
        const a = y - s(lx + dx * 25, lz + dz * 25), b = y - s(lx + dx * 40, lz + dz * 40), far = eye - s(x + dx * 150, z + dz * 150)
        f25 += a / 7; f40 += b / 7; drop += far / 7; if (a >= B.fall25) each++
        let steep = -B.eye / lip; for (let r = 8; r <= 40; r += 4) steep = Math.max(steep, (h(x + dx * r, z + dz * r) - eye) / r)
        if (steep < -far / 150) sees++
      }
      if (f25 < B.fall25 || f40 < B.fall40 || each < 5) { fails.push('fall'); if (fails.length > 1) continue }
      if (drop < B.drop) { fails.push('drop'); if (fails.length > 1) continue }
      let wall = 0; for (const a of [-5, 0, 5]) wall += (F(-lip - 14, a) - F(-lip - 2, a)) / 12 / 3
      if (wall < B.wall) { fails.push('wall'); if (fails.length > 1) continue }
      let open = 0
      for (const [c, v] of WIDE) { const dx = ux * c - uz * v, dz = ux * v + uz * c; let free = true; for (let r = 6; r <= 150 && free; r += 6) free = h(x + dx * r, z + dz * r) < eye && giants[idx(x + dx * r, z + dz * r)] < eye; if (free) open++ }
      open /= WIDE.length
      if (open < B.open || sees < 5) { fails.push('open'); if (fails.length > 1) continue }
      let face = 0, back = 0
      for (const o of [3, 7, 11, 15]) for (const a of [-7, 0, 7]) if (stone(x + ux * (lip + o) + px * a, z + uz * (lip + o) + pz * a) >= .45) face += 1 / 12
      for (const o of [2, 6, 10]) for (const a of [-5, 0, 5]) if (stone(x - ux * (lip + o) + px * a, z - uz * (lip + o) + pz * a) >= .45) back += 1 / 9
      if (face < .9 || back < .75) { fails.push('granite'); if (fails.length > 1) continue }
      const seen = subjectOf(x, eye, z, ux, uz)
      if (!seen.length) { fails.push('subject'); if (fails.length > 1) continue }
      if (fails.length === 1) {
        const a = alone.get(fails[0]) ?? { cells: 0, best: 0 }; a.cells++; a.best = Math.max(a.best, drop); alone.set(fails[0], a)
        if (fails[0] === 'drop') short.push(drop)
        if (fails[0] === 'reach') spots.push({ k, x, z, y, ux, uz, drop, seen: seen.slice(0, 3).map(q => `${q.name} at ${q.d.toFixed(0)} m`).join(' + ') })
        if (fails[0] === 'reach') for (const [name, Q] of LOOSE) {
          const how = { way: Infinity, ramp: 0, y: 0 }
          if (!reachAt(Q, how)) continue
          const a = loose.get(name) ?? { cells: 0, best: 0, at: '' }; a.cells++
          if (drop > a.best) { a.best = drop; a.at = `${x.toFixed(0)},${z.toFixed(0)} drop ${drop.toFixed(0)} way ${how.way.toFixed(0)} ramp ${how.ramp.toFixed(0)} ${seen.slice(0, 2).map(q => q.name).join('+')}` }
          loose.set(name, a)
        }
        continue
      }
      worthy++
      let felled = 0
      for (let t = 0; t < data.trees.length; t += TREE_STRIDE) {
        const dx = near(data.trees[t], x), dz = near(data.trees[t + 2], z), r = Math.hypot(dx, dz)
        if (r > 150 || dx * ux + dz * uz < .5 * r || data.trees[t + 4] === SPECIES.redwood) continue
        if (data.trees[t + 1] + top(data.trees[t + 4], data.trees[t + 3]) > eye - r * drop / 150) felled++
      }
      const names = [...new Set(seen.map(q => q.name.split(' ')[0]))]
      passed.push({ x, z, y, ux, uz, way: got.way, ramp: got.ramp, cut: Math.max(0, hi - y), fill: Math.max(0, y - lo), drop, fall25: f25, fall40: f40, open, wall: Math.atan(wall) * 180 / Math.PI, face, back,
        subject: seen.slice(0, 3).map(q => `${q.name} at ${q.d.toFixed(0)} m`).join(' + '), trees: 100 * felled / Math.max(1, count),
        score: Math.min(60, drop) + Math.min(20, names.reduce((a, q) => a + (subjects.find(o => o.name.startsWith(q))?.worth ?? 6), 0)) - got.way / 100 - got.ramp / 50 - Math.max(0, hi - y) })
    }
  }
  passed.sort((a, b) => b.score - a.score)
  const chosen: Place[] = [], lean = passed.filter(p => p.trees <= B.trees)
  for (const p of lean) if (chosen.length < 4 && chosen.every(q => Math.hypot(near(p.x, q.x), near(p.z, q.z)) > 150)) chosen.push(p)
  const count25 = lean.filter(p => p.drop >= B.great).length
  line(`WORLD ${seed} | pass ${lean.length} of ${worthy} at 20 m, ${count25} at 25 m | reach ${R.cells} cells, ${LOOSE.map(([a, q]) => `${a} ${q.cells}`).join(', ')} | subjects ${subjects.length} | ${((performance.now() - t0) / 1000).toFixed(1)} s`)
  for (const p of chosen) line(`PLACE ${seed} | ${p.x.toFixed(0)} ${p.y.toFixed(1)} ${p.z.toFixed(0)} look ${p.ux.toFixed(3)} ${p.uz.toFixed(3)} | drop ${p.drop.toFixed(0)} fall25 ${p.fall25.toFixed(0)} fall40 ${p.fall40.toFixed(0)} | way ${p.way.toFixed(0)} ramp ${p.ramp.toFixed(0)} | cut ${p.cut.toFixed(1)} fill ${p.fill.toFixed(1)} | wall ${p.wall.toFixed(0)} deg | rock face ${p.face.toFixed(2)} back ${p.back.toFixed(2)} | open ${p.open.toFixed(2)} | trees ${p.trees.toFixed(1)} | score ${p.score.toFixed(0)} | ${p.subject}`)
  line(`ALONE ${seed} | ${[...alone].sort((a, b) => b[1].cells - a[1].cells).map(([b, a]) => `${b} ${a.cells} (best drop ${a.best.toFixed(0)})`).join(', ')} | lower drops ${short.filter(v => v >= 15).length} at 15 m | with looser reach ${[...loose].map(([a, c]) => `${a}: ${c.cells} [${c.at}]`).join(' ; ')}`)
  if (spots.length) {
    const short = benchesFrom(B.drive), far = benchesFrom(2 * B.drive), good = spots.filter(p => p.drop >= B.great), by = (a: number, c: number) => a === c ? 0 : a - c
    const high = [...spots].sort((a, c) => by(Math.round(c.drop), Math.round(a.drop)) || by(short.cost[a.k], short.cost[c.k]))[0]
    const easy = [...(good.length ? good : spots)].sort((a, c) => by(short.cost[a.k], short.cost[c.k]) || c.drop - a.drop)[0]
    for (const [what, p] of [['highest', high], ['shortest', easy]] as const) {
      let d = Infinity, below = 0
      for (let k = 0; k < n * n; k++) if (short.ground[k] < Infinity) { const y = heights[Math.floor(k / n) * res + k % n]; if (y < p.y) { const q = Math.hypot(near((k % n) * cell - half, p.x), near(Math.floor(k / n) * cell - half, p.z)); if (q < d) { d = q; below = p.y - y } } }
      line(`BENCH ${seed} ${what} | spot ${p.x} ${p.y.toFixed(1)} ${p.z} look ${p.ux.toFixed(3)} ${p.uz.toFixed(3)} drop ${p.drop.toFixed(0)} | ${p.seen} | nearest drivable ground ${d.toFixed(0)} m away, ${below.toFixed(0)} m lower | ${benchLine(short, p)}`)
      line(`BENCH2400 ${seed} ${what} | ${benchLine(far, p)}`)
    }
  }
  return { pass: lean.length > 0, great: count25 > 0 }
}

const found = (ONLY ?? SEEDS).filter((_, i) => i % PARTS === PART).map(search)
line(`RESULT ${found.filter(f => f.pass).length} of ${found.length} worlds pass at ${B.drop} m, ${found.filter(f => f.great).length} at ${B.great} m`)
