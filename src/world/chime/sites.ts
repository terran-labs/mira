/**
 * Where the Chime's ash plates stand (issue 1095). Kept apart from the drawing so the terrain, the
 * bots' obstacle lists and the Fire plants can read the places without pulling in a material.
 *
 * The places are a reading of the generated world and nothing else: level obsidian glass, dry, a
 * short way off a road where a driver will pass, clear of every structure, cave, crater and lava
 * the world was made with, and away from its seam. No setting that can change while a room is open
 * is read, so every player finds the same plates whenever they arrive. In particular the lava is
 * taken at the level the world was generated at (0), not where it stands now: a host who raises it
 * floods the plates where they are, as it floods the bases and the arches.
 */
import { nearestImage, wrapDistance } from '../../../shared/wrap'
import type { TerrainStaticObstacle } from '../Terrain'
import { nearCavern } from '../terrain/caves/cavernLayout'
import type { TerrainData } from '../terrain/generate'
import { lavaSurfaceAt } from '../terrain/lava'
import { kalraithObsidianZone } from '../terrain/regionalGeology'
import { HeightSampler } from '../terrain/sampler'
import { structuralOccupancy } from '../terrain/sceneryOccupancy'
import { materializationPointOf } from '../terrain/spawn'
import { classifySurface, sampleGrid } from '../terrain/surface'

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
/** The lava's level when a world is generated: heights are metres above it (generate.ts). */
const LAVA_LEVEL = 0

export interface ChimeSite { x: number; y: number; z: number; yaw: number; plates: { x: number; y: number; z: number }[] }

/** Radius that covers a plate's rounded corners, for steering close by. */
const PLATE_REACH = 1.5
/** What planning a route adds to that, so a bot gives the row room. */
const ROUTE_ROOM = 1.3

/**
 * Every plate as an obstacle. Bots read two lists: `route` for the planner's coarse map, and the
 * solid shapes themselves for steering close by, where the bot adds its own width.
 */
export function chimeObstacles(data: TerrainData, use: 'route' | 'steer'): TerrainStaticObstacle[] {
  const radius = PLATE_REACH + (use === 'route' ? ROUTE_ROOM : 0)
  return chimeSites(data).flatMap(site => site.plates.map(p => ({ x: p.x, z: p.z, radius, topY: p.y + 2.2 })))
}

/**
 * The plants of a finished layout that leave the plates clear. Asked after the layout is done, so
 * every other plant in the world stands exactly where it did.
 */
export function clearOfPlates<P extends { x: number; z: number }>(data: TerrainData, plants: P[], reach: (plant: P) => number): P[] {
  const plates = chimeSites(data).flatMap(site => site.plates)
  if (!plates.length) return plants
  return plants.filter(p => !plates.some(at => wrapDistance(p.x, p.z, at.x, at.z, data.size) < PLATE_REACH + reach(p)))
}

/** The ground a plate keeps bare of small plants: itself and a strip in front, where a driver reads it from. */
export function plateClearings(data: TerrainData): { x: number; z: number; radius: number }[] {
  return chimeSites(data).flatMap(site => site.plates.map(p => ({ x: p.x + Math.sin(site.yaw) * 0.9, z: p.z + Math.cos(site.yaw) * 0.9, radius: 2.5 })))
}

/** One search a world: the drawing, the obstacle lists and every kind of plant ask. */
const found = new WeakMap<TerrainData, readonly ChimeSite[]>()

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

/** Where this world's words stand. Empty on any world but Fire, and on a Fire world with no level glass. */
export function chimeSites(data: TerrainData | undefined): readonly ChimeSite[] {
  if (!data || data.settings.look !== LOOK_FIRE) return []
  let sites = found.get(data)
  if (!sites) found.set(data, sites = search(data))
  return sites
}

/**
 * Everything the world was made with that a plate must not stand in or against. Not `data.trees`:
 * the terrain empties it on Fire, whose own plants give way to the plates instead (clearOfPlates).
 */
function taken(data: TerrainData, sampler: HeightSampler): (x: number, z: number) => boolean {
  const occupied = structuralOccupancy(data)
  const reserve = (p: { x: number; z: number }, radius: number): void =>
    occupied.register({ x: p.x, z: p.z, radius, category: 'Chime clearance', clearance: 0 })
  reserve(materializationPointOf(sampler), 38)
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const cone of [data.layout.volcano, ...data.layout.cones]) reserve(cone, cone.calderaRadius + 12)
  for (const vent of data.vents) reserve(vent, 8)
  return (x, z) => occupied.overlaps(x, z, PLATE_REACH, 2) || nearCavern(data, x, z, 8 + PLATE_REACH)
}

function search(data: TerrainData): ChimeSite[] {
  const sites: ChimeSite[] = []
  const size = data.size, half = size * 0.5 - SEAM_MARGIN
  if (!(half > 0)) return sites
  const sampler = new HeightSampler(data), blocked = taken(data, sampler), next = seeded(data.seed)
  const normal = { x: 0, y: 1, z: 0 }
  const lava = (x: number, z: number): number => lavaSurfaceAt(data.lava, x, z, LAVA_LEVEL)
  const roadDistance = (x: number, z: number): number => sampleGrid(data, data.roadDist, x, z)
  // The game's own rule for obsidian underfoot, on the world as it was generated.
  const isGlass = (x: number, z: number): boolean => {
    const obsidianZone = kalraithObsidianZone(x, z, size)
    if (!(obsidianZone > 0.55)) return false
    const height = sampler.heightAndNormalAt(x, z, normal)
    return classifySurface({
      look: LOOK_FIRE, slope: 1 - normal.y, height, sea: LAVA_LEVEL, lavaSea: true, snowHeight: 1e6,
      volcanic: sampleGrid(data, data.volcanic, x, z), roadDist: roadDistance(x, z), madeRoad: false, obsidianZone,
    }) === 'glass'
  }
  // Two passes: first beside a road, where a driver will pass; then anywhere the glass is level.
  for (let pass = 0; pass < 2 && sites.length < SITES_MOST; pass++) {
    for (let tries = 0; tries < 5000 && sites.length < SITES_MOST; tries++) {
      const x = (next() * 2 - 1) * half, z = (next() * 2 - 1) * half, spin = next() * Math.PI * 2
      const road = roadDistance(x, z)
      if (road < 12 || (pass === 0 && road > 45) || !isGlass(x, z)) continue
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
        const px = x + rx * off, pz = z + rz * off, py = sampler.heightAt(px, pz)
        if (!Number.isFinite(py) || !isGlass(px, pz) || roadDistance(px, pz) < 9 || blocked(px, pz)) ok = false
        // Level under the whole plate, and dry: no lava under it or lapping its foot.
        for (let k = 0; k < 8 && ok; k++) {
          const a = (k / 8) * Math.PI * 2
          const sx = px + Math.cos(a) * PLATE_HALF * 1.3, sz = pz + Math.sin(a) * PLATE_HALF * 1.3, sy = sampler.heightAt(sx, sz)
          if (!Number.isFinite(sy) || Math.abs(sy - py) > 0.3 || lava(sx, sz) > sy - 1) ok = false
        }
        // The plate leans low toward the driver: the ground there must not rise to meet its lip.
        if (sampler.heightAt(px + fx * PLATE_HALF, pz + fz * PLATE_HALF) - py > 0.08) ok = false
        low = Math.min(low, py); high = Math.max(high, py)
        plates.push({ x: px, y: py, z: pz })
      }
      if (!ok || high - low > 1.2) continue
      // Nothing molten within a few plates' width either.
      for (let k = 0; k < 16 && ok; k++) {
        const a = (k / 16) * Math.PI * 2, r = k % 2 ? 9 : 14, sx = x + Math.cos(a) * r, sz = z + Math.sin(a) * r
        if (lava(sx, sz) > sampler.heightAt(sx, sz) - 0.4) ok = false
      }
      if (ok) sites.push({ x, y: high, z, yaw: Math.atan2(fx, fz), plates })
    }
  }
  return sites
}
