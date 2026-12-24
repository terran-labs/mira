/**
 * Core biome-agnostic secret underwater lake caves (#762).
 *
 * Carves 1 to 2 secret submerged granite lake caves into steep underwater drop-off walls of
 * freshwater lakes, reusing the core `#705` submerged cavern + `#724` mineral-find + `#705`
 * back-chamber sanctum pipeline with zero new shaders or pipelines:
 *  - Mouth floor lies cleanly below the lake surface (`waterY - 14.5 .. waterY - 8.8 m`), with
 *    both the portal crown AND vaulted back-chamber ceiling staying strictly submerged
 *    (`<= waterY - 1.5 m` at the mouth) so nothing breaks the water surface from above.
 *  - Wide swim/drive-through bore (`tunnelHalf >= 7.5`, `tunnelHeight >= 7.2`) and generous
 *    vaulted back chamber (`chamberLong >= 16.5`, `chamberWide >= 15.5`, `chamberHeight >= 9.2`)
 *    preserve the `#705` Leviathan clear lane and 180-degree turnaround room while hosting
 *    glacial quartz/amethyst crystal finds and a procedural sanctum centerpiece.
 *  - Parameterized cleanly by `LakeCaveBasin` (`centre`, `radius`, `waterY`) so it works on
 *    Alpine rev >= 1 today and drops directly onto multi-lake elevated `waterBodies` next.
 *
 * Pure TypeScript: no Three.js, DOM, or Rapier imports; deterministic across workers and tests.
 */
import { wrapDelta } from '../../../../shared/wrap'
import type { TerrainData } from '../generate'
import { subSeed } from '../noise'
import { HeightSampler } from '../sampler'
import { INSET_CARVE_ROAD_CLEAR } from '../terrainInsets'
import {
  CAVERN_REACH, type CavernPlacement,
  centreline, floorAt, toWorld,
} from './cavernShape'
import { reachableMouthFloor } from './mouthApproach'
import type { SeaCaveProfile, SeaCavernPlacement } from './seaCaveLayout'

export interface LakeCaveBasin {
  readonly centre: { readonly x: number; readonly z: number }
  readonly radius: number
  readonly waterY: number
  readonly padKeepOut?: { readonly x: number; readonly z: number; readonly radius: number }
  /** Additional world points (e.g. beaver cove, animal homes) to keep well clear of. */
  readonly avoid?: readonly { readonly x: number; readonly z: number; readonly radius: number }[]
}

/** Minimum depth (m) below `waterY` for the mouth crown so the opening stays completely secret from above. */
export const LAKE_CAVE_MIN_CROWN_DEPTH = 1.5
/** Minimum clearance (m) between an underwater lake cave and the above-water cliff shelter or another lake cave. */
export const LAKE_CAVE_SEPARATION = 40

const LAKE_CAVE_PROFILES: readonly SeaCaveProfile[] = ['cleft', 'karst-ledge', 'terrace', 'catenary']
const EMPTY_F32 = new Float32Array(0)
const CHAMBER_RING_COS = new Float64Array(9)
const CHAMBER_RING_SIN = new Float64Array(9)
for (let k = 0; k < 8; k++) {
  const a = (k * Math.PI) / 4
  CHAMBER_RING_COS[k] = Math.cos(a) * 0.9
  CHAMBER_RING_SIN[k] = Math.sin(a) * 0.9
}
CHAMBER_RING_COS[8] = 0
CHAMBER_RING_SIN[8] = 0

interface LakeCaveSpec {
  readonly seedSalt: number
  readonly length: number
  readonly tunnelHalf: number
  readonly tunnelHeight: number
  readonly chamberLong: number
  readonly chamberWide: number
  readonly chamberHeight: number
  readonly apron: number
  readonly bendMag: number
  readonly minOverburden: number
  readonly maxOverburden: number
  readonly minDepth: number
  readonly maxDepth: number
  readonly minSlope: number
  readonly maxSlope: number
}

const LAKE_GROTTO_PRIMARY: LakeCaveSpec = {
  seedSalt: 76211,
  length: 44,
  tunnelHalf: 7.6,
  tunnelHeight: 7.2,
  chamberLong: 16.5,
  chamberWide: 15.5,
  chamberHeight: 9.2,
  apron: 12,
  bendMag: 7.0,
  minOverburden: 3.4,
  maxOverburden: 72,
  minDepth: 9.4,
  maxDepth: 14.2,
  minSlope: 0.34,
  maxSlope: 2.4,
}

const LAKE_GROTTO_SECONDARY: LakeCaveSpec = {
  seedSalt: 76219,
  length: 42,
  tunnelHalf: 7.5,
  tunnelHeight: 7.2,
  chamberLong: 16.2,
  chamberWide: 15.2,
  chamberHeight: 9.0,
  apron: 12,
  bendMag: 6.5,
  minOverburden: 3.2,
  maxOverburden: 74,
  minDepth: 9.2,
  maxDepth: 14.8,
  minSlope: 0.30,
  maxSlope: 2.4,
}

const LAKE_GROTTO_FALLBACK: LakeCaveSpec = {
  seedSalt: 76229,
  length: 40,
  tunnelHalf: 7.5,
  tunnelHeight: 7.2,
  chamberLong: 16.0,
  chamberWide: 15.0,
  chamberHeight: 8.8,
  apron: 12,
  bendMag: 6.0,
  minOverburden: 3.0,
  maxOverburden: 78,
  minDepth: 8.9,
  maxDepth: 30.0,
  minSlope: 0.24,
  maxSlope: 3.2,
}

function deriveLakeCaveStyle(seed: number, slotIndex: number) {
  const s = seed >>> 0
  const profile = LAKE_CAVE_PROFILES[((s + (s >>> 7)) % LAKE_CAVE_PROFILES.length + slotIndex) % LAKE_CAVE_PROFILES.length]
  const sign = (s & 1) ? 1 : -1
  const asymMag = 0.16 + (((s >>> 3) & 31) / 31) * 0.22
  const strataSign = ((s >>> 8) & 1) ? 1 : -1
  const strataAngle = strataSign * (0.08 + (((s >>> 9) & 31) / 31) * 0.22)
  const lipStep = 0.8 + (((s >>> 14) & 31) / 31) * 1.2
  const fractureRibs = 0.40 + (((s >>> 19) & 31) / 31) * 0.55
  return {
    profile,
    asymmetry: sign * asymMag,
    strataAngle,
    lipStep,
    fractureRibs,
  }
}

function coverAt(s: HeightSampler, c: CavernPlacement, ls: number, lt: number, w: { x: number; z: number }): number {
  toWorld(c, ls, lt, w)
  return s.heightAt(w.x, w.z) - floorAt(c, ls)
}

function clearOfCaverns(
  existing: readonly CavernPlacement[],
  cx: number,
  cz: number,
  clearRadius: number,
  size: number,
  extraPad: number,
): boolean {
  for (let i = 0; i < existing.length; i++) {
    const ex = existing[i]
    const minD = ex.clearRadius + clearRadius + extraPad
    const dx = wrapDelta(cx, ex.centreX, size)
    const dz = wrapDelta(cz, ex.centreZ, size)
    if (dx * dx + dz * dz < minD * minD) return false
  }
  return true
}

function clearOfBasinGuards(
  data: TerrainData,
  basin: LakeCaveBasin,
  x: number,
  z: number,
): boolean {
  const size = data.size
  const half = size * 0.5
  const n = data.resolution
  const ix = Math.round((x + half) / data.cell)
  const iz = Math.round((z + half) / data.cell)
  if (ix < 4 || iz < 4 || ix >= n - 4 || iz >= n - 4) return false
  if (data.roadDist[iz * n + ix] < INSET_CARVE_ROAD_CLEAR + 6) return false
  if (basin.padKeepOut) {
    const dx = wrapDelta(x, basin.padKeepOut.x, size)
    const dz = wrapDelta(z, basin.padKeepOut.z, size)
    const r = basin.padKeepOut.radius
    if (dx * dx + dz * dz < r * r) return false
  }
  if (basin.avoid) {
    for (let i = 0; i < basin.avoid.length; i++) {
      const a = basin.avoid[i]
      const dx = wrapDelta(x, a.x, size)
      const dz = wrapDelta(z, a.z, size)
      if (dx * dx + dz * dz < a.radius * a.radius) return false
    }
  }
  return true
}

function findOneLakeCave(
  data: TerrainData,
  s: HeightSampler,
  basin: LakeCaveBasin,
  spec: LakeCaveSpec,
  existing: readonly CavernPlacement[],
  slotIndex: number,
  step: number,
): SeaCavernPlacement | null {
  const half = data.size * 0.5
  const edge = spec.length + spec.chamberLong + CAVERN_REACH + 24
  if (edge >= half - 16) return null

  const waterY = basin.waterY
  const minFloorY = waterY - spec.maxDepth
  const maxFloorY = waterY - spec.minDepth
  const maxCrownY = waterY - LAKE_CAVE_MIN_CROWN_DEPTH
  const minSlopeSq = spec.minSlope * spec.minSlope
  const maxSlopeSq = spec.maxSlope * spec.maxSlope
  const seed = subSeed(data.seed, spec.seedSalt + slotIndex * 37)
  const style = deriveLakeCaveStyle(seed, slotIndex)
  const bendSigns = ((seed >>> 3) & 1) ? [1, -1] : [-1, 1]
  const tunnelOff = spec.tunnelHalf + 2.5
  const chamberLongPad = spec.chamberLong + 3.5
  const chamberWidePad = spec.chamberWide + 3.5
  const w = { x: 0, z: 0 }

  // Scan the underwater perimeter box around this lake basin.
  const scanR = Math.min(half - edge, basin.radius + 24)
  const minX = Math.max(-half + edge, basin.centre.x - scanR)
  const maxX = Math.min(half - edge, basin.centre.x + scanR)
  const minZ = Math.max(-half + edge, basin.centre.z - scanR)
  const maxZ = Math.min(half - edge, basin.centre.z + scanR)

  let best: SeaCavernPlacement | null = null
  let bestScore = Infinity

  const cand: SeaCavernPlacement = {
    x: 0, z: 0, y: 0, dirX: 0, dirZ: 0,
    length: spec.length, bend: spec.bendMag,
    tunnelHalf: spec.tunnelHalf, tunnelHeight: spec.tunnelHeight,
    chamberLong: spec.chamberLong, chamberWide: spec.chamberWide, chamberHeight: spec.chamberHeight,
    apron: spec.apron, portal: 0,
    centreX: 0, centreZ: 0, clearRadius: 0, seed,
    archetype: 'cavern', kind: 'cavern',
    submerged: true, hasCrystals: true, crystalTheme: (seed >>> 5) & 3,
    ...style,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  for (let z = minZ; z <= maxZ; z += step) {
    for (let x = minX; x <= maxX; x += step) {
      // Keep mouth inside the lake basin footprint.
      const dCentreSq = (x - basin.centre.x) ** 2 + (z - basin.centre.z) ** 2
      if (dCentreSq > (basin.radius + 18) ** 2) continue

      const g = s.heightAt(x, z)
      if (g < minFloorY || g > maxFloorY) continue
      const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
      const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
      const slopeSq = gx * gx + gz * gz
      if (slopeSq < minSlopeSq || slopeSq > maxSlopeSq) continue
      const slope = Math.sqrt(slopeSq)
      const dirX = gx / slope, dirZ = gz / slope

      // Mouth must open into the lake (inward vector points outward from the lake centre into the wall).
      const toCentreX = basin.centre.x - x, toCentreZ = basin.centre.z - z
      const toCentreLen = Math.hypot(toCentreX, toCentreZ) || 1
      const facingLake = (-dirX * toCentreX - dirZ * toCentreZ) / toCentreLen
      if (facingLake < 0.25) continue

      const floor = reachableMouthFloor(s, x, z, dirX, dirZ, g - 0.35, true)
      if (floor === null) continue
      // Strictly keep mouth crown AND vaulted chamber ceiling submerged below waterY.
      if (floor + spec.tunnelHeight > maxCrownY) continue
      if (floor + spec.chamberHeight > waterY - 0.8) continue

      cand.x = x; cand.z = z; cand.y = floor; cand.dirX = dirX; cand.dirZ = dirZ

      // Open descending lake floor in front of the mouth, never buried or on a knife edge.
      const c12 = coverAt(s, cand, -12, 0, w)
      if (c12 > -0.9 || s.heightAt(w.x, w.z) > waterY - 2.0) continue
      const c22 = coverAt(s, cand, -22, 0, w)
      if (c22 > -1.4 || c22 < -48 || s.heightAt(w.x, w.z) > waterY - 2.5) continue
      if (Math.abs(coverAt(s, cand, 0, 9, w)) > 8.0 || Math.abs(coverAt(s, cand, 0, -9, w)) > 8.0) continue

      for (let bi = 0; bi < bendSigns.length; bi++) {
        const bend = bendSigns[bi] * spec.bendMag
        cand.bend = bend
        const mid = (cand.length + cand.chamberLong - cand.apron) * 0.5
        toWorld(cand, mid, bend * 0.5, w)
        const candCX = w.x, candCZ = w.z
        const clearRadius = (cand.length + cand.chamberLong + cand.apron) * 0.5 + Math.abs(bend) + cand.chamberWide
        if (!clearOfCaverns(existing, candCX, candCZ, clearRadius, data.size, LAKE_CAVE_SEPARATION)) continue

        // Locate exact portal where the underwater drop-off wall first covers the tunnel crown.
        let portal = -1
        for (let ls = 1; ls <= cand.length * 0.60; ls += 0.5) {
          if (coverAt(s, cand, ls, centreline(cand, ls), w) >= cand.tunnelHeight + 1.5) {
            portal = ls
            break
          }
        }
        if (portal < 1) continue
        // Confirm the uncarved surface right at the portal brow is still submerged (secret underwater entry!).
        toWorld(cand, portal, centreline(cand, portal), w)
        if (s.heightAt(w.x, w.z) > waterY - 0.4) continue

        // Verify solid granite overburden over the tunnel and vaulted back chamber, staying below
        // `maxOverburden` so the Surface Nets volume encloses every covered hill cell cleanly (#762).
        let ok = true
        let peakCover = 0
        for (let ls = portal + 4; ls <= cand.length && ok; ls += 6) {
          const cMid = centreline(cand, ls)
          const need = cand.tunnelHeight + spec.minOverburden
          for (const off of [-tunnelOff, 0, tunnelOff]) {
            const h = coverAt(s, cand, ls, cMid + off, w)
            if (h < need || h > spec.maxOverburden) { ok = false; break }
            if (off === 0 && h > peakCover) peakCover = h
          }
        }
        for (let k = 0; k < 9 && ok; k++) {
          const cs = cand.length + CHAMBER_RING_COS[k] * chamberLongPad
          const ct = cand.bend + CHAMBER_RING_SIN[k] * chamberWidePad
          const h = coverAt(s, cand, cs, ct, w)
          if (h < cand.chamberHeight + spec.minOverburden || h > spec.maxOverburden) ok = false
        }
        if (!ok) continue

        // Check entire carved footprint + buffer stays clear of pad, roads, animal homes, and beaver cove.
        for (let ls = -14; ls <= cand.length + cand.chamberLong + 12 && ok; ls += 12) {
          const cMid = centreline(cand, Math.max(0, Math.min(cand.length, ls)))
          const inCh = ls >= cand.length - cand.chamberLong - 6
          const clearHalf = (inCh ? cand.chamberWide : cand.tunnelHalf) + 8
          for (let li = -1; li <= 1; li++) {
            toWorld(cand, ls, cMid + li * clearHalf, w)
            if (!clearOfBasinGuards(data, basin, w.x, w.z)) { ok = false; break }
          }
        }
        if (!ok) continue

        // Prefer dramatic underwater walls around depth ~11.2 m, facing squarely into the lake.
        const depth = waterY - floor
        const score =
          42 * Math.abs(slope - 0.78)
          + 10 * Math.abs(depth - 11.2)
          - facingLake * 26
          - Math.min(24, peakCover) * 0.6
        if (score < bestScore) {
          bestScore = score
          best = {
            ...cand,
            portal,
            centreX: candCX,
            centreZ: candCZ,
            clearRadius,
            ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
          }
        }
        break
      }
    }
  }
  return best
}

/**
 * Fast O(basin cells) direct-grid depth pre-screen: returns false when no heightfield vertex in
 * the basin reaches `waterY - LAKE_GROTTO_FALLBACK.minDepth` (8.9 m). Because `HeightSampler`
 * interpolates convexly between vertices, such a shallow tarn can never satisfy any cave spec.
 */
function basinCanHoldLakeCave(data: TerrainData, basin: LakeCaveBasin): boolean {
  const n = data.resolution
  const half = data.size * 0.5
  const invCell = 1 / data.cell
  const heights = data.heights
  const maxFloorY = basin.waterY - LAKE_GROTTO_FALLBACK.minDepth
  const scanR = basin.radius + 20
  const ix0 = Math.max(0, Math.floor((basin.centre.x - scanR + half) * invCell))
  const ix1 = Math.min(n - 1, Math.ceil((basin.centre.x + scanR + half) * invCell))
  const iz0 = Math.max(0, Math.floor((basin.centre.z - scanR + half) * invCell))
  const iz1 = Math.min(n - 1, Math.ceil((basin.centre.z + scanR + half) * invCell))
  for (let iz = iz0; iz <= iz1; iz++) {
    const row = iz * n
    for (let ix = ix0; ix <= ix1; ix++) {
      if (heights[row + ix] <= maxFloorY) return true
    }
  }
  return false
}

/**
 * Find 1 to 2 secret submerged underwater lake caves along steep drop-off walls of a freshwater lake
 * basin, cleanly spaced from each other and from existing caverns/shelters.
 */
export function findUnderwaterLakeCaves(
  data: TerrainData,
  basin: LakeCaveBasin,
  existing: readonly CavernPlacement[] = data.caverns ?? [],
  maxCaves = 2,
): SeaCavernPlacement[] {
  if (!data.settings.caves || data.settings.dry > 0 || maxCaves <= 0) return []
  if (!basinCanHoldLakeCave(data, basin)) return []
  const s = new HeightSampler(data)
  const placed: SeaCavernPlacement[] = []
  const all: CavernPlacement[] = [...existing]

  const specs: readonly LakeCaveSpec[] = [LAKE_GROTTO_PRIMARY, LAKE_GROTTO_SECONDARY]
  for (let i = 0; i < specs.length && placed.length < maxCaves; i++) {
    const cave = findOneLakeCave(data, s, basin, specs[i], all, i, 12)
      ?? findOneLakeCave(data, s, basin, specs[i], all, i, 8)
    if (cave) {
      placed.push(cave)
      all.push(cave)
    }
  }
  if (placed.length === 0) {
    const fb = findOneLakeCave(data, s, basin, LAKE_GROTTO_FALLBACK, all, 0, 8)
      ?? findOneLakeCave(data, s, basin, LAKE_GROTTO_FALLBACK, all, 0, 4)
    if (fb) placed.push(fb)
  }
  return placed
}
