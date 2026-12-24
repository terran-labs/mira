import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE } from '../settings'
import { alpineGeomorph } from './geomorph'
import { carveGraniteShelves, GOAT_LEDGES, ROAD_ENVELOPE } from './shelves'
import { carveGraniteFissures, FISSURES } from './fissures'
import { dressFissureBeds } from './fissureDressing'
import { findBenchPatches } from './benchPatches'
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
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2 || s.alpineShelves !== 1) return
    const keep = shelfKeep(data), prepare = () => keepOuts(data), pads = data.layout.spawns
    const { shelves, clear, claimed } = carveGraniteShelves(data, { seed: data.seed, keep, prepare, pads, timings: data.timings })
    // Goat ledges on the steep rock above (prototype), after the shelves: no vehicle approach (no
    // ramp a vehicle climbs reaches rock that steep), and never lowering or filling a shelf's floor
    // (the shared claims).
    const ledges = carveGraniteShelves(data, { seed: data.seed, keep, prepare, pads, claimed, label: 'goatLedges', approach: false, timings: data.timings }, GOAT_LEDGES)
    for (let k = 0; k < clear.length; k++) if (ledges.clear[k]) clear[k] = 1
    data.graniteShelves = shelves
    data.goatLedges = ledges.shelves
    data.graniteShelfClear = clear
  },
}

/**
 * Granite fissures (#820): walk-in clefts from the shelves' ends and joint gullies down the hillsides
 * (alpineGeo/fissures.ts), on the ground the shelves left and before the forest. Every Alpine world of
 * revision 2 or later, saved ones and old links included (#1054); terrain.alpineFissures 0 is for
 * tuning. Shares the shelves' keep-outs, built once per world.
 *
 * Cost: 5 to 12 ms per world on Nexus (Apple M3 Ultra, Node 24, busy), seeds 894493, 4, 7, 42, 4242,
 * 1, 99, 123, 2024 and 555, 23 December 2026 (data.timings.alpineFissures). Not yet measured on a phone.
 */
export const graniteFissuresPass: TerrainPass = {
  name: 'alpineFissures',
  run(data) {
    const s = data.settings
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2 || s.alpineFissures !== 1) return
    const p = keepOuts(data)
    const fissures = carveGraniteFissures(data, {
      seed: data.seed, shelves: data.graniteShelves ?? [], shelfClear: data.graniteShelfClear,
      roadClear: p.roadClear, protect: p.protect, water: p.water, keep: shelfKeep(data), timings: data.timings,
    })
    const clear = data.graniteShelfClear ?? new Uint8Array(fissures.clear.length)
    for (let k = 0; k < clear.length; k++) if (fissures.clear[k]) clear[k] = 1
    data.graniteShelfClear = clear
    data.graniteFissures = { clefts: fissures.clefts, gullies: fissures.gullies, bed: fissures.bed }
    // What the bare ground is made of, for the shading and everything else that reads the rock mask.
    dressFissureBeds(data)
  },
}

/**
 * Bench patches (#820, alpineGeo/benchPatches.ts): the level treads and the ramps between them, for the
 * goats. After the shelves and the fissures, so it reads the ground every carve has left: a tread a cleft
 * cut in two is two treads. Data only, the ground is unchanged, so any world of this revision (shelves on
 * or off, any landform) gets its benches listed.
 */
export const benchPatchesPass: TerrainPass = {
  name: 'benchPatches',
  run(data) {
    const s = data.settings, pad = data.layout.spawns[0]
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2 || !pad) return
    const { water } = keptOut.get(data) ?? shelfKeepOuts(data)
    // No patch on water or a road; roads stay passable to the flood (the pads sit on them).
    const blocked = water.slice()
    for (let k = 0; k < blocked.length; k++) if (data.roadDist[k] < ROAD_ENVELOPE) blocked[k] = 1
    const found = findBenchPatches(data, { pad, blocked, water })
    data.benchPatches = found.patches
    data.benchLinks = found.links
  },
}

/** The volcano's designed horn and each arrival pad with its flat and first approach. */
function shelfKeep(data: TerrainData): { x: number; z: number; radius: number }[] {
  const { volcano } = data.layout
  return [
    { x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 },
    ...data.layout.spawns.map(p => ({ x: p.x, z: p.z, radius: SHELF_PAD_CLEAR })),
  ]
}

/**
 * What shelves and fissures keep clear of, built once per world on first use (most of the shelves'
 * cost; a world with no shelf candidate and no fissures pays none of it). The road clearance reaches
 * 40 m, and far enough for a gully's trough beside its road margin (data.roadDist reads a sentinel
 * past 21.5 m).
 */
const keptOut = new WeakMap<TerrainData, { roadClear: Float32Array; protect: Uint8Array; water: Uint8Array }>()
function keepOuts(data: TerrainData): { roadClear: Float32Array; protect: Uint8Array; water: Uint8Array } {
  let k = keptOut.get(data)
  if (!k) {
    const n = data.resolution
    const cap = Math.max(ROAD_ENVELOPE + 16, FISSURES.roadClear + FISSURES.gullyHalf + 4)
    const roadClear = alpineRoadClearance(data, { firstX: 1, lastX: n - 2, firstZ: 1, lastZ: n - 2 }, cap)
    keptOut.set(data, k = { roadClear, ...shelfKeepOuts(data) })
  }
  return k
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
