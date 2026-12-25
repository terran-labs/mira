/**
 * Where the Chime's ash plates stand (issue 1095). Kept apart from the drawing so the terrain can
 * read the sites for the bots' avoidance without pulling in a material: no three, no shader.
 *
 * Sites are found from the world's own data: level obsidian glass, dry, clear of lava and water,
 * a short way off a road where a driver will pass, and away from the world's seam. Deterministic,
 * so every player in a room finds the same plates.
 */
import { nearestImage } from '../../../shared/wrap'
import type { Terrain, TerrainStaticObstacle } from '../Terrain'
import type { TerrainData } from '../terrain/generate'

/** The Fire world's look index (regionalGeology.ts LOOK_KALRAITH). */
const LOOK_FIRE = 0
/** Half the plate's width in metres. */
export const PLATE_HALF = 1.2
/** Sites a world holds at most, and the least distance between two. */
export const SITES_MOST = 3, SITE_SPACING = 250
/** Plates a site: three notes and the word. */
export const SITE_PLATES = 4
/** Metres between neighbouring plates in a row, and the wider gap before the last: three notes, then the word they make. */
export const ROW_STEP = 3.3, WORD_GAP = 0.9
/** Metres a site keeps from the world's seam, so its colliders never need re-seating. */
const SEAM_MARGIN = 160

export type ChimeTerrain = Pick<Terrain, 'heightAt' | 'surfaceAt' | 'liquidLevelAt' | 'lookIndex' | 'onRegenerate'> & { readonly data?: TerrainData }

export interface ChimeSite { x: number; y: number; z: number; yaw: number; plates: { x: number; y: number; z: number }[] }

/** Radius that covers a plate's rounded corners, for steering close by. */
const PLATE_REACH = 1.5
/** What planning a route adds to that, so a bot gives the row room. */
const ROUTE_ROOM = 1.3

/**
 * Every plate as an obstacle. Bots read two lists: `route` for the planner's coarse map, and the
 * solid shapes themselves for steering close by, where the bot adds its own width.
 */
export function chimeObstacles(terrain: ChimeTerrain, use: 'route' | 'steer'): TerrainStaticObstacle[] {
  const radius = PLATE_REACH + (use === 'route' ? ROUTE_ROOM : 0)
  return chimeSites(terrain).flatMap(site => site.plates.map(p => ({ x: p.x, z: p.z, radius, topY: p.y + 2.2 })))
}

/** One search a world: the drawing and the terrain's obstacle list both ask. */
const found = new WeakMap<TerrainData, ChimeSite[]>()

function seeded(seed: number): () => number {
  let a = (Math.round(seed) ^ 0x1095c41e) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Where this world's words stand. Deterministic from the world's data, so every player in a room
 * finds the same plates. Empty on any world but Fire, and on a Fire world with no level glass.
 */
export function chimeSites(terrain: ChimeTerrain): ChimeSite[] {
  const data = terrain.data
  const most = SITES_MOST
  const sites: ChimeSite[] = []
  if (!data || !terrain.surfaceAt || data.settings.look !== LOOK_FIRE) return sites
  const known = found.get(data)
  if (known) return known
  found.set(data, sites)
  const size = data.size, half = size * 0.5 - SEAM_MARGIN
  if (!(half > 0)) return sites
  const next = seeded(data.seed)
  const liquid = (x: number, z: number): number => {
    const level = terrain.liquidLevelAt?.(x, z)
    return level === undefined || !Number.isFinite(level) ? -Infinity : level
  }
  const roadDistance = (x: number, z: number): number => {
    const ix = Math.round((x + size * 0.5) / data.cell), iz = Math.round((z + size * 0.5) / data.cell)
    if (ix < 0 || iz < 0 || ix >= data.resolution || iz >= data.resolution) return 64
    const d = data.roadDist?.[iz * data.resolution + ix]
    return Number.isFinite(d) ? d : 64
  }
  // Two passes: first beside a road, where a driver will pass; then anywhere the glass is level.
  for (let pass = 0; pass < 2 && sites.length < most; pass++) {
    for (let tries = 0; tries < 5000 && sites.length < most; tries++) {
      const x = (next() * 2 - 1) * half, z = (next() * 2 - 1) * half, spin = next() * Math.PI * 2
      const road = roadDistance(x, z)
      if (road < 12 || (pass === 0 && road > 45)) continue
      if (terrain.surfaceAt(x, z) !== 'glass') continue
      if (sites.some(s => Math.hypot(nearestImage(x, s.x, size) - s.x, nearestImage(z, s.z, size) - s.z) < SITE_SPACING)) continue
      // Face the road if one is near: toward where its distance falls fastest.
      let fx = roadDistance(x - 8, z) - roadDistance(x + 8, z), fz = roadDistance(x, z - 8) - roadDistance(x, z + 8)
      if (Math.hypot(fx, fz) < 0.5) { fx = Math.sin(spin); fz = Math.cos(spin) }
      const fl = Math.hypot(fx, fz)
      fx /= fl; fz /= fl
      // The row runs across the way the plates face.
      const rx = fz, rz = -fx
      const plates: ChimeSite['plates'] = []
      let low = Infinity, high = -Infinity, ok = true
      for (let i = 0; i < SITE_PLATES && ok; i++) {
        const off = (i - (SITE_PLATES - 1) / 2) * ROW_STEP + (i === SITE_PLATES - 1 ? 0.5 : -0.5) * WORD_GAP
        const px = x + rx * off, pz = z + rz * off, py = terrain.heightAt(px, pz)
        if (!Number.isFinite(py) || terrain.surfaceAt(px, pz) !== 'glass' || roadDistance(px, pz) < 9) ok = false
        // Level under the whole plate, and dry: no lava or water under it or lapping its foot.
        for (let k = 0; k < 8 && ok; k++) {
          const a = (k / 8) * Math.PI * 2
          const sx = px + Math.cos(a) * PLATE_HALF * 1.3, sz = pz + Math.sin(a) * PLATE_HALF * 1.3, sy = terrain.heightAt(sx, sz)
          if (!Number.isFinite(sy) || Math.abs(sy - py) > 0.3 || liquid(sx, sz) > sy - 1) ok = false
        }
        // The plate leans low toward the driver: the ground there must not rise to meet its lip.
        if (terrain.heightAt(px + fx * PLATE_HALF, pz + fz * PLATE_HALF) - py > 0.08) ok = false
        low = Math.min(low, py); high = Math.max(high, py)
        plates.push({ x: px, y: py, z: pz })
      }
      if (!ok || high - low > 1.2) continue
      // Nothing molten or wet within a few plates' width either.
      for (let k = 0; k < 12 && ok; k++) {
        const a = (k / 12) * Math.PI * 2, sx = x + Math.cos(a) * 14, sz = z + Math.sin(a) * 14
        if (liquid(sx, sz) > terrain.heightAt(sx, sz) - 0.4) ok = false
      }
      if (ok) sites.push({ x, y: high, z, yaw: Math.atan2(fx, fz), plates })
    }
  }
  return sites
}
