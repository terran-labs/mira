import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE } from '../settings'
import { alpineGeomorph, bedPhase } from './geomorph'
import { carveTraverses } from './traverses'
import { BENCH_LINKS, carveGraniteShelves, GOAT_LEDGES, ROAD_ENVELOPE } from './shelves'
import { BENCH_PATCHES, findBenchPatches, type BenchPatch } from './benchPatches'
import { visitNearPolyline } from '../raster'
import type { TerrainData } from '../generate'
import { alpineReservedSites, alpineRoadClearance } from '../alpineLandform'

/** Clear ground round each arrival pad, metres: the pad and its flat. The shape pass already keeps crags 70 to 150 m off it. */
const PAD_CLEAR = 60

/** Runs straight after the shape pass, so roads, lakes and the forest are planned on the carved ground. */
export const alpineGeomorphPass: TerrainPass = {
  name: 'alpineGeomorph',
  run(data) {
    const s = data.settings
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2 || s.alpineGeomorph !== 1) return
    const { volcano } = data.layout
    // The central horn is designed with its own climbing road and ring: leave it as it stands.
    const keep = [{ x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 }]
    alpineGeomorph(data, { seed: data.seed, pads: data.layout.spawns, padClear: PAD_CLEAR, keep, timings: data.timings })
  },
}

/** Clear ground round each arrival pad for the shelves, metres: the pad's flat and its first approach. */
const SHELF_PAD_CLEAR = 90

/**
 * Granite shelves (#820), the last pass to carve the ground, just before the forest: roads, rivers,
 * lakes, caves and structures are all in place, so nothing cuts a shelf afterwards and the shelves
 * keep clear of all of them. Every revision 2 Alpine world, saved or new: better ground carries no link
 * row (#1054). terrain.alpineShelves defaults on and is kept only to turn the pass off while tuning.
 *
 * Cost: it runs in the terrain worker during world entry and freezes no frame. Measured 23 December
 * 2026 on the M5 (Apple M5 Max, Node 24, shared and busy at the time), shelves and goat ledges
 * together: 57 to 78 ms per world across seeds 894493, 4, 7, 42, 4242, 1, 99, 123, 2024 and 555
 * (data.timings.graniteShelves; shelves alone took 22 to 34). Not yet measured on a phone.
 */
export const graniteShelvesPass: TerrainPass = {
  name: 'graniteShelves',
  run(data) {
    const s = data.settings
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2) return
    // On #1009's glaciated range (alpineGeomorph 2) the landform cuts every tread; the shelves pass
    // only links them with ramps. Elsewhere it carves its own shelves and goat ledges, as before.
    if (s.alpineShelves === 1) (s.alpineGeomorph === 2 ? linkTreads : carveShelves)(data)
    // Read back last, from the ground every carve has left: data only, the ground is unchanged, so
    // any world (shelves on or off, any landform) gets its benches listed for the goats.
    const t0 = performance.now()
    const pad = data.layout.spawns[0]
    if (pad) {
      const found = findBenchPatches(data, { pad, ...patchMasks(data) })
      data.benchPatches = found.patches
      data.benchLinks = found.links
    }
    data.timings.benchPatches = performance.now() - t0
  },
}

/** What every shelf carve keeps clear of: the volcano, the pads, and (built on demand) roads and reserved ground. */
function carveSetup(data: TerrainData) {
  const { volcano } = data.layout
  const keep = [
    { x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 },
    ...data.layout.spawns.map(p => ({ x: p.x, z: p.z, radius: SHELF_PAD_CLEAR })),
  ]
  // Built only when a site passes the slope and bed test: most of the pass's cost, and worlds with
  // no candidate pay none of it.
  let prepared: { roadClear: Float32Array; protect: Uint8Array; water: Uint8Array } | undefined
  const prepare = () => {
    if (prepared) return prepared
    // True distance to every road out to 40 m: data.roadDist reads a sentinel past 21.5 m.
    const n = data.resolution
    const roadClear = alpineRoadClearance(data, { firstX: 1, lastX: n - 2, firstZ: 1, lastZ: n - 2 }, ROAD_ENVELOPE + 16)
    return (prepared = { roadClear, ...shelfKeepOuts(data) })
  }
  return { keep, prepare, pads: data.layout.spawns }
}

/**
 * Per grid vertex: `blocked`, water and road envelopes, where no bench patch lies and no goat lives;
 * `water` alone, where nothing drives or walks (roads stay passable: the pads sit on them).
 */
function patchMasks(data: TerrainData): { blocked: Uint8Array; water: Uint8Array } {
  const { water } = shelfKeepOuts(data)
  const blocked = water.slice()
  for (let k = 0; k < blocked.length; k++) if (data.roadDist[k] < ROAD_ENVELOPE) blocked[k] = 1
  return { blocked, water }
}

/**
 * Ramps between the glaciated range's treads (#820 on #1009). Every tread a Buggy cannot reach yet gets
 * a landing at its outer edge and a ramp down across the riser below, onto ground it can: lowest first,
 * so a flight of treads links up one by one. The treads themselves are the landform's and stay as cut.
 */
function linkTreads(data: TerrainData): void {
  const pad = data.layout.spawns[0]
  if (!pad) return
  const { patches } = findBenchPatches(data, { pad, ...patchMasks(data) })
  const sites = treadEdges(data, patches.filter(p => !p.drivable))
  const { keep, prepare, pads } = carveSetup(data)
  const links = carveGraniteShelves(data, { seed: data.seed, keep, prepare, pads, sites, label: 'benchLinks', timings: data.timings }, BENCH_LINKS)
  data.graniteShelves = links.shelves
  data.goatLedges = []
  data.graniteShelfClear = links.clear
  // Then climbing traverses up the rock above, where the landform leaves few treads to link.
  const { protect, water } = prepare()
  const noCut = protect.slice()
  for (let k = 0; k < noCut.length; k++) if (data.roadDist[k] < ROAD_ENVELOPE) noCut[k] = 1
  const seed = data.seed, size = data.size
  // Reach is measured as #1009 holds the range to: graded road ground counts as absent, so a way up never
  // hangs on a road or the monument's approach.
  const { roads, startOk } = roadMasks(data, water, noCut)
  // First the trough wall: from open valley floor to the treads above it nothing reaches yet.
  const walls = carveTraverses(data, { seed, pads, keep, protect: noCut, water, roads, startOk, from: 'floor', timings: data.timings }, WALL_LINKS)
  // Then climbing traverses up the rock above, where the landform leaves few treads to link.
  const climbs = carveTraverses(data, {
    seed, pads, keep, protect: noCut, water, roads, timings: data.timings,
    bedPhase: (x, z, y) => bedPhase(seed, size, x, z, y, 2),
  })
  data.benchTraverses = [...walls.traverses, ...climbs.traverses]
  for (const c of [walls.clear, climbs.clear]) for (let k = 0; k < c.length; k++) if (c[k]) links.clear[k] = 1
}

/** Wall links (#1009's target): 10 to 13 degrees, up to two dozen a world, a little closer together than the climbs. */
const WALL_LINKS = { minGrade: 0.18, maxGrade: 0.23, maxTraverses: 24, spacing: 120 }
/** Road ground (within this of a road's line, m) the reach flood treats as absent, and how far from it a wall link starts. */
const ROAD_GRADED = 11.5
const WALL_LINK_ROAD_CLEAR = 60

/**
 * `roads`: 1 on graded road ground. `startOk`: 1 where a wall link may start, at least WALL_LINK_ROAD_CLEAR
 * from every road's line (a chamfer distance out from the graded ground), off water and reserved ground.
 */
function roadMasks(data: TerrainData, water: Uint8Array, noCut: Uint8Array): { roads: Uint8Array; startOk: Uint8Array } {
  const n = data.resolution, span = n - 1, cell = data.cell
  const roads = new Uint8Array(n * n)
  const dist = new Float32Array(span * span).fill(Infinity)
  for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
    if (data.roadDist[j * n + i] < ROAD_GRADED) { roads[j * n + i] = 1; dist[j * span + i] = 0 }
  }
  // Two chamfer sweeps on the wrapping grid, out to the clearance (a 3-4 metric, close enough here).
  const d1 = cell, d2 = cell * Math.SQRT2
  const relax = (i: number, j: number, di: number, dj: number, w: number) => {
    const ii = (i + di + span) % span, jj = (j + dj + span) % span, v = dist[jj * span + ii] + w
    if (v < dist[j * span + i]) dist[j * span + i] = v
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
      relax(i, j, -1, 0, d1); relax(i, j, 0, -1, d1); relax(i, j, -1, -1, d2); relax(i, j, 1, -1, d2)
    }
    for (let j = span - 1; j >= 0; j--) for (let i = span - 1; i >= 0; i--) {
      relax(i, j, 1, 0, d1); relax(i, j, 0, 1, d1); relax(i, j, 1, 1, d2); relax(i, j, -1, 1, d2)
    }
  }
  const startOk = new Uint8Array(n * n)
  for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
    const k = j * n + i
    if (dist[j * span + i] + ROAD_GRADED >= WALL_LINK_ROAD_CLEAR && !water[k] && !noCut[k]) startOk[k] = 1
  }
  for (let j = 0; j < n; j++) { roads[j * n + span] = roads[j * n]; startOk[j * n + span] = startOk[j * n] }
  for (let i = 0; i < n; i++) { roads[span * n + i] = roads[i]; startOk[span * n + i] = startOk[i] }
  return { roads, startOk }
}

/**
 * The outer edge of each tread: from its standing spot, downhill as the massif falls (its gradient over
 * 80 m), to the last point before the ground steepens into the riser below. None where the massif has no
 * clear fall or no edge within 80 m.
 */
function treadEdges(data: TerrainData, patches: readonly BenchPatch[]): { x: number; z: number }[] {
  const n = data.resolution, span = n - 1, cell = data.cell, half = data.size / 2, h = data.heights
  const at = (i: number, j: number) => h[((j % span) + span) % span * n + ((i % span) + span) % span]
  const height = (x: number, z: number) => {
    const fx = (x + half) / cell, fz = (z + half) / cell
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
  }
  const slope = (x: number, z: number) => Math.hypot(height(x + cell, z) - height(x - cell, z), height(x, z + cell) - height(x, z - cell)) / (2 * cell)
  const out: { x: number; z: number }[] = []
  for (const p of patches) {
    const gx = (height(p.x + 40, p.z) - height(p.x - 40, p.z)) / 80, gz = (height(p.x, p.z + 40) - height(p.x, p.z - 40)) / 80
    const g = Math.hypot(gx, gz)
    if (g < 0.05) continue
    const dx = -gx / g, dz = -gz / g
    for (let t = 2; t <= 80; t += 2) {
      if (slope(p.x + dx * t, p.z + dz * t) <= BENCH_PATCHES.tread * 2) continue
      if (t > 2) out.push({ x: p.x + dx * (t - 2), z: p.z + dz * (t - 2) })
      break
    }
  }
  return out
}

function carveShelves(data: TerrainData): void {
  const { keep, prepare, pads } = carveSetup(data)
  const { shelves, clear, claimed } = carveGraniteShelves(data, { seed: data.seed, keep, prepare, pads, timings: data.timings })
  // Goat ledges on the steep rock above (prototype), after the shelves: no vehicle approach (no
  // ramp a vehicle climbs reaches rock that steep), and never lowering or filling a shelf's floor
  // (the shared claims).
  const ledges = carveGraniteShelves(data, { seed: data.seed, keep, prepare, pads, claimed, label: 'goatLedges', approach: false, timings: data.timings }, GOAT_LEDGES)
  for (let k = 0; k < clear.length; k++) if (ledges.clear[k]) clear[k] = 1
  data.graniteShelves = shelves
  data.goatLedges = ledges.shelves
  data.graniteShelfClear = clear
}

/**
 * What shelves keep clear of, as grid masks: `protect` where no shelf may lie or cut (the Alpine's
 * one list of reserved ground, alpineReservedSites, shared with the landform pass: pads, lakes and
 * pools, rivers and their banks, structures, caves and caverns, the Ascent's crest and turnarounds),
 * and `water` where no vehicle drives, which the reach flood treats as impassable.
 */
function shelfKeepOuts(data: TerrainData): { protect: Uint8Array; water: Uint8Array } {
  const n = data.resolution, span = n - 1, cell = data.cell, half = data.size / 2
  const protect = new Uint8Array(n * n), water = new Uint8Array(n * n)
  const disc = (mask: Uint8Array, x: number, z: number, r: number, below?: number) => {
    if (!(r > 0) || !Number.isFinite(x) || !Number.isFinite(z)) return
    const i0 = Math.floor((x - r + half) / cell), i1 = Math.ceil((x + r + half) / cell)
    const j0 = Math.floor((z - r + half) / cell), j1 = Math.ceil((z + r + half) / cell)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = i * cell - half - x, dz = j * cell - half - z
      if (dx * dx + dz * dz > r * r) continue
      const k = (((j % span) + span) % span) * n + ((i % span) + span) % span
      if (below === undefined || data.heights[k] < below) mask[k] = 1
    }
  }
  const sites = alpineReservedSites(data)
  for (const d of sites.discs) disc(protect, d.x, d.z, d.radius)
  for (const r of sites.rivers) visitNearPolyline(data, r.points, false, r.radius, k => { protect[k] = 1 })
  // Open water: lakes and pools below their surface, and river beds.
  for (const l of [...data.lava.pools, ...(data.lava.lake ? [data.lava.lake] : [])]) disc(water, l.x, l.z, l.radius, l.surface + 0.3)
  for (const r of data.lava.rivers) visitNearPolyline(data, r.points, false, r.width / 2, k => { water[k] = 1 })
  return { protect, water }
}
