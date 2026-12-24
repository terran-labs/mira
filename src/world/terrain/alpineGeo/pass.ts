import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE } from '../settings'
import { alpineGeomorph } from './geomorph'
import { carveGraniteShelves, ROAD_ENVELOPE } from './shelves'
import { carveGraniteFissures, FISSURES } from './fissures'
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
 * keep clear of all of them. Fresh Alpine worlds only (terrain.alpineShelves, stamped at creation),
 * so a saved world keeps its ground. The clefts and gullies (terrain.alpineFissures) follow in the
 * same pass, on the ground the shelves left, sharing its keep-outs.
 *
 * Cost: it runs in the terrain worker during world entry and freezes no frame. Measured 23 December
 * 2026 on the M5 (Apple M5 Max, Node 24, shared and busy at the time): 22 to 34 ms per world across
 * seeds 894493, 4, 7, 42, 4242, 1, 99, 123, 2024 and 555 (data.timings.graniteShelves); a world where
 * no site passes the slope and bed test skips the setup. Not yet measured on a phone.
 */
export const graniteShelvesPass: TerrainPass = {
  name: 'graniteShelves',
  run(data) {
    const s = data.settings
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2) return
    const shelvesOn = s.alpineShelves === 1, fissuresOn = s.alpineFissures === 1
    if (!shelvesOn && !fissuresOn) return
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
      // True distance to every road out to 40 m (data.roadDist reads a sentinel past 21.5 m), and
      // far enough for a gully's trough beside its road margin.
      const n = data.resolution
      const cap = Math.max(ROAD_ENVELOPE + 16, FISSURES.roadClear + FISSURES.gullyHalf + 4)
      const roadClear = alpineRoadClearance(data, { firstX: 1, lastX: n - 2, firstZ: 1, lastZ: n - 2 }, cap)
      return (prepared = { roadClear, ...shelfKeepOuts(data) })
    }
    if (shelvesOn) {
      const { shelves, clear } = carveGraniteShelves(data, { seed: data.seed, keep, prepare, pads: data.layout.spawns, timings: data.timings })
      data.graniteShelves = shelves
      data.graniteShelfClear = clear
    }
    // Clefts behind the shelves and gullies down the hillsides (#820), on the ground the shelves left.
    if (fissuresOn) {
      const p = prepare()
      const fissures = carveGraniteFissures(data, {
        seed: data.seed, shelves: data.graniteShelves ?? [], shelfClear: data.graniteShelfClear,
        roadClear: p.roadClear, protect: p.protect, water: p.water, keep, timings: data.timings,
      })
      const clear = data.graniteShelfClear ?? new Uint8Array(fissures.clear.length)
      for (let k = 0; k < clear.length; k++) if (fissures.clear[k]) clear[k] = 1
      data.graniteShelfClear = clear
      data.graniteFissures = { clefts: fissures.clefts, gullies: fissures.gullies }
    }
  },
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
