import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE } from '../settings'
import { alpineGeomorph } from './geomorph'
import { carveGraniteShelves, GOAT_LEDGES, ROAD_ENVELOPE } from './shelves'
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
 * Cut granite shelves (#820) into the finished ridge. Smoothing after this cut would move
 * the rock the tread joins. Trees on the new treads are culled without changing their neighbours.
 * Every revision 2 Alpine world, saved or new: better ground carries no link
 * row (#1054). terrain.alpineShelves defaults on and is kept only to turn the pass off while tuning.
 *
 * Lobby entry can prepare the ground in the terrain worker during the dive. A direct link can
 * run this on the page's main thread before play. Measured 23 December
 * 2026 on the M5 (Apple M5 Max, Node 24, shared and busy at the time), shelves and goat ledges
 * together: 57 to 78 ms per world across seeds 894493, 4, 7, 42, 4242, 1, 99, 123, 2024 and 555
 * (data.timings.graniteShelves; shelves alone took 22 to 34). Not yet measured on a phone.
 */
export const graniteShelvesPass: TerrainPass = {
  name: 'graniteShelves',
  run(data) {
    const s = data.settings
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2) return
    if (s.alpineShelves === 1) carveShelves(data)
  },
}

/** Survey both natural and carved ledges after ridge smoothing, on the ground a goat will walk. */
export const benchPatchesPass: TerrainPass = {
  name: 'benchPatches',
  run(data) {
    if (data.settings.kind !== KIND_ALPINE || alpineRevision(data.settings) < 2) return
    const pad = data.layout.spawns[0]
    if (pad) {
      const { water } = shelfKeepOuts(data)
      // No patch on water or a road; roads stay passable to the flood (the pads sit on them).
      const blocked = water.slice()
      for (let k = 0; k < blocked.length; k++) if (data.roadDist[k] < ROAD_ENVELOPE) blocked[k] = 1
      const found = findBenchPatches(data, { pad, blocked, water })
      data.benchPatches = found.patches
      data.benchLinks = found.links
    }
  },
}

function carveShelves(data: TerrainData): void {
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
  const pads = data.layout.spawns
  const { shelves, clear, claimed } = carveGraniteShelves(data, { seed: data.seed, keep, prepare, pads, timings: data.timings })
  // Goat ledges on the steep rock above (prototype), after the shelves: no vehicle approach (no
  // ramp a vehicle climbs reaches rock that steep), and never lowering or filling a shelf's floor
  // (the shared claims), nor cutting the ground that joins a shelf to a pad.
  const ledges = carveGraniteShelves(data, { seed: data.seed, keep, prepare, pads, claimed, keepJoined: shelves, label: 'goatLedges', approach: false, timings: data.timings }, GOAT_LEDGES)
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
