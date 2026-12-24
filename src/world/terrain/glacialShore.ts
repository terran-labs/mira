import { hash2, lerp, pperlin, smoothstep } from './noise'
import { SIERRA_ALDER_SPECIES, SIERRA_PLANT_HEIGHT, sierraBasinPoint, sierraIsletFootprint, sierraWorldPoint, type ShorePlantSite } from './forestLayout'
import type { SierraBasinFrame } from './glacialBasinFrame'

const clearings = [[9, 3, 4.8], [-3, 6, 2], [5, -8, 2], [-13, 0, 2]] as const
const LANDING_DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2], [-Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]] as const
export const SIERRA_SHINGLE_DRY = 0.20
export const SIERRA_FLOOR_SUPPORT = { grass: 0.50, scrub: 0.60, sprig: 0.22 } as const

/**
 * Leave a quiet path through the mouth and preserve wildlife footing. The path and clearings are
 * in basin coordinates; with a world's frame (#762) a world point is mapped into them first.
 */
export function sierraShoreOpen(wx: number, wz: number, frame?: SierraBasinFrame): boolean {
  const { x, z } = sierraBasinPoint(wx, wz, frame)
  if (z > -42 && z < 12 && Math.abs(x) < 4.4) return true
  return clearings.some(([cx, cz, radius]) => (x - cx) ** 2 + (z - cz) ** 2 < (radius + .8) ** 2)
}

export interface ShoreCover {
  bank: number
  gravel: number
  turf: number
  shoulder: number
  open: boolean
}

export interface SierraFloorCover {
  grass: number
  scrub: number
  sprigs: number
}

type HeightAt = (x: number, z: number) => number

/** Large cover needs a dry footprint as well as a dry centre. */
export function sierraDryFootprint(heightAt: HeightAt, x: number, z: number, radius: number, minimum: number, frame?: SierraBasinFrame): boolean {
  if (!(heightAt(x, z) >= minimum) || sierraShoreOpen(x, z, frame)) return false
  for (const [dx, dz] of LANDING_DIRECTIONS) {
    const px = x + dx * radius, pz = z + dz * radius
    if (!(heightAt(px, pz) >= minimum) || sierraShoreOpen(px, pz, frame)) return false
  }
  return true
}

/** Shape the existing cover grids around turf runs, shingle openings and real canopy edges. */
export function sierraFloorCover(shore: ShoreCover, shelter: number, root: number, out: SierraFloorCover): void {
  const turf = smoothstep(0.37, 0.70, shore.turf)
  const canopy = smoothstep(0.12, 0.65, shelter)
  if (shore.open) {
    out.grass = 0.09 + 0.14 * smoothstep(0.29, 0.78, shore.turf)
    out.scrub = 0
    out.sprigs = 0
    return
  }
  const pocket = Math.max(shore.bank, canopy)
  const patch = turf * pocket
  const shingle = 1 - 0.78 * shore.gravel
  const drift = shore.shoulder
  out.grass = Math.max(0.028 + 0.14 * turf + 0.70 * patch, (0.43 + 0.16 * turf) * drift) * shingle
  // Put the heavier leaves outside the roots. A little sedge reaches past the turf's edge.
  out.scrub = (0.01 + Math.max(0.89 * patch, (0.40 + 0.15 * turf) * drift) * (1 - 0.67 * root)) * shingle
  const edge = 4 * turf * (1 - turf)
  const sprigs = shore.bank * (0.31 * edge + 0.12 * turf) + 0.035 * canopy * edge
  out.sprigs = (0.008 + Math.max(sprigs, 0.26 * drift * (1 - 0.34 * turf))) * shingle
}

const SHORE_CELL = 4
const SHORE_REACH = 20
const X_MIN = -48, X_COUNT = 97, Z_MIN = -105, Z_COUNT = 115
const WET_OFFSETS: { dx: number; dz: number; distance: number }[] = []
for (let dz = -5; dz <= 5; dz++) for (let dx = -5; dx <= 5; dx++) {
  const distance = Math.hypot(dx, dz) * SHORE_CELL
  if (distance <= SHORE_REACH) WET_OFFSETS.push({ dx, dz, distance })
}
WET_OFFSETS.sort((a, b) => a.distance - b.distance)

/**
 * The shore field caches a rectangle around the lake in basin coordinates. With a world's frame
 * (#762) each query is mapped into basin coordinates and each cached height is sampled at the
 * matching world point, so the field follows a seeded lake. Without one it is exactly as before.
 */
export function makeSierraShoreField(size: number, seed: number, heightAt: HeightAt, frame?: SierraBasinFrame) {
  const worldHeight = (bx: number, bz: number) => { const w = sierraWorldPoint(bx, bz, frame); return heightAt(w.x, w.z) }
  const patchPeriod = Math.max(1, Math.round(size / 9))
  const regionPeriod = Math.max(1, Math.round(size / 32))
  const detail = patchPeriod / size
  const broad = regionPeriod / size
  // Only the small lake rectangle is cached. Layers reuse the same lazy samples.
  const wet = new Uint8Array(X_COUNT * Z_COUNT)
  const distances = new Uint8Array(wet.length)
  let waterline = NaN
  const index = (x: number, z: number) => (z - Z_MIN) * X_COUNT + x - X_MIN
  function distanceAt(x: number, z: number): number {
    const at = index(x, z)
    if (distances[at]) return distances[at] - 1
    let nearest = SHORE_REACH
    for (const { dx, dz, distance } of WET_OFFSETS) {
      const sx = x + dx, sz = z + dz, sample = index(sx, sz)
      if (wet[sample] === 0) wet[sample] = worldHeight(sx * SHORE_CELL, sz * SHORE_CELL) < waterline - 0.08 ? 2 : 1
      if (wet[sample] !== 2) continue
      nearest = Math.round(distance)
      break
    }
    distances[at] = nearest + 1
    return nearest
  }
  return (wx: number, wz: number, y: number, sea: number, out: ShoreCover): void => {
    const patch = pperlin(wx * detail, wz * detail, seed + 137, patchPeriod, patchPeriod)
    const region = pperlin(wx * broad, wz * broad, seed + 211, regionPeriod, regionPeriod)
    out.open = sierraShoreOpen(wx, wz, frame)
    const { x, z } = sierraBasinPoint(wx, wz, frame)
    out.turf = smoothstep(-0.25, 0.25, region * 0.56 + patch * 0.75)
    out.bank = out.gravel = out.shoulder = 0
    const height = y - sea
    if (out.open || !(height >= SIERRA_SHINGLE_DRY && height < 11) ||
        Math.abs(x) >= 169 || z <= -395 || z >= 13) return
    if (sea !== waterline) {
      waterline = sea
      wet.fill(0)
      distances.fill(0)
    }
    const gx = x / SHORE_CELL, gz = z / SHORE_CELL
    const ix = Math.floor(gx), iz = Math.floor(gz)
    const distance = lerp(
      lerp(distanceAt(ix, iz), distanceAt(ix + 1, iz), gx - ix),
      lerp(distanceAt(ix, iz + 1), distanceAt(ix + 1, iz + 1), gx - ix), gz - iz)
    // Leave broken runs along the waterline and let the rooted cover widen uphill.
    out.gravel = (1 - smoothstep(2, 11, distance)) * (1 - smoothstep(2, 5, height)) *
      smoothstep(-0.12, 0.24, region * 0.8 - patch * 0.53)
    out.bank = (1 - smoothstep(9, SHORE_REACH, distance)) * smoothstep(0.42, 1.25, height) *
      (1 - smoothstep(7, 11, height))
    // On the dry shoulders, broader runs survive the fine turf variation.
    // Leave the lower shingle lip and the dry openings between drifts exposed.
    const dryCrest = smoothstep(0.68, 1.28, height) * (1 - smoothstep(2.9, 5.4, height))
    const run = smoothstep(-0.20, 0.32, region * 0.90 + patch * 0.35)
    out.shoulder = out.bank * dryCrest * (0.30 + 0.70 * run) * (1 - smoothstep(0.19, 0.66, out.gravel))
  }
}

export const SIERRA_BANK_THICKET_SLOT = 300
export const SIERRA_BANK_THICKET_MAX = 36

/**
 * Low alder thickets on the lake's banks and headlands (#762): dry ground a little above the water
 * with water close by, seeded and spaced along the shore. One candidate per slot; forest placement
 * still checks the lanes, roads and its own clearances. Revision 1 and later only (stems collide):
 * forest.ts offers them in its headland row beside sierraIsletGroveSites.
 */
export function sierraBankThicketSites(heightAt: (x: number, z: number) => number, seed: number, cover: number,
  frame?: SierraBasinFrame): ShorePlantSite[] {
  const sites: ShorePlantSite[] = []
  if (!(cover > 0)) return sites
  const max = Math.round(SIERRA_BANK_THICKET_MAX * Math.min(1, cover * 1.6))
  const taken: [number, number][] = []
  const step = 8
  for (let gz = Math.ceil(-392 / step); gz <= Math.floor(8 / step) && sites.length < max; gz++) {
    for (let gx = -Math.floor(165 / step); gx <= Math.floor(165 / step) && sites.length < max; gx++) {
      const bits = hash2(gx, gz, seed + 911)
      if ((bits & 1023) / 1023 > 0.34) continue
      // Laid out in basin coordinates, so a seeded lake carries its thickets with it.
      const { x, z } = sierraWorldPoint(gx * step + (((bits >>> 10) & 255) / 255 - 0.5) * step,
        gz * step + (((bits >>> 18) & 255) / 255 - 0.5) * step, frame)
      const y = heightAt(x, z)
      if (!(y >= SIERRA_PLANT_HEIGHT + 0.35 && y <= 6.5)) continue
      if (sierraIsletFootprint(x, z, frame)) continue
      let wet = false
      for (const [dx, dz] of LANDING_DIRECTIONS) {
        if (heightAt(x + dx * 9, z + dz * 9) < -0.1) { wet = true; break }
      }
      if (!wet || taken.some(([tx, tz]) => Math.hypot(x - tx, z - tz) < 13)) continue
      taken.push([x, z])
      const scale = 0.3 + 0.15 * (((bits >>> 26) & 63) / 63)
      sites.push({ slot: SIERRA_BANK_THICKET_SLOT + sites.length, x, z, scale, tree: true, species: SIERRA_ALDER_SPECIES })
    }
  }
  return sites
}
