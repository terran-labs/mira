import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE } from '../settings'
import { alpineGeomorph } from './geomorph'
import { carveGraniteShelves, ROAD_ENVELOPE } from './shelves'
import { visitNearPolyline } from '../raster'
import type { TerrainData } from '../generate'
import { alpineRoadClearance } from '../alpineLandform'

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
 * so a saved world keeps its ground.
 *
 * Cost: it runs in the terrain worker during world entry and freezes no frame. Measured 23 December
 * 2026 on the M5 (Apple M5 Max, Node 24, shared and busy at the time): 18 to 22 ms per world across
 * seeds 894493, 4, 7, 42 and 4242 (data.timings.graniteShelves). Not yet measured on a phone.
 */
export const graniteShelvesPass: TerrainPass = {
  name: 'graniteShelves',
  run(data) {
    const s = data.settings
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2 || s.alpineShelves !== 1) return
    const { volcano } = data.layout
    const keep = [
      { x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 },
      ...data.layout.spawns.map(p => ({ x: p.x, z: p.z, radius: SHELF_PAD_CLEAR })),
    ]
    // True distance to every road out to 40 m: data.roadDist reads a sentinel past 21.5 m.
    const n = data.resolution
    const roadClear = alpineRoadClearance(data, { firstX: 1, lastX: n - 2, firstZ: 1, lastZ: n - 2 }, ROAD_ENVELOPE + 16)
    const { protect, water } = shelfKeepOuts(data)
    const { shelves, clear } = carveGraniteShelves(data, { seed: data.seed, keep, roadClear, protect, water, pads: data.layout.spawns, timings: data.timings })
    data.graniteShelves = shelves
    data.graniteShelfClear = clear
  },
}

/**
 * What shelves keep clear of, as grid masks: `protect` where no shelf may lie or cut (rivers and their
 * banks, lakes and pools, caves and caverns, structures), and `water` where no vehicle drives (open
 * water), which the reach flood treats as impassable.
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
  const lakes = [...(data.inlandLakes ?? []), ...data.lava.pools, ...(data.lava.lake ? [data.lava.lake] : [])]
  for (const l of lakes) { disc(protect, l.x, l.z, l.radius + 12); disc(water, l.x, l.z, l.radius, l.surface + 0.3) }
  for (const r of data.lava.rivers) {
    visitNearPolyline(data, r.points, false, r.width / 2 + 8, (k, d) => { protect[k] = 1; if (d <= r.width / 2) water[k] = 1 })
    if (r.source) disc(protect, r.source.x, r.source.z, r.source.radius + 10)
    disc(protect, r.pool.x, r.pool.z, r.pool.radius + 10)
  }
  for (const c of data.caves ?? []) disc(protect, c.x, c.z, c.clearRadius + 6)
  for (const c of data.caverns ?? []) disc(protect, c.centreX, c.centreZ, c.clearRadius + 6)
  if (data.monument) disc(protect, data.monument.x, data.monument.z, data.monument.radius * data.monument.scale + 10)
  for (const a of data.arches ?? []) disc(protect, a.x, a.z, a.halfSpan + 2 * a.pierRadius + 8)
  for (const a of data.architectures ?? []) disc(protect, a.x, a.z, a.radius * a.scale + 8)
  for (const b of data.spaceBases ?? []) disc(protect, b.x, b.z, Math.max(b.gradeRadius ?? 0, b.plinthRadius, b.footprintRadius) + 8)
  return { protect, water }
}
