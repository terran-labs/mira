/**
 * Real terrain-excavated underwater sea caves and coastal tide-grottos (#705 Phase 2).
 *
 * Replaces the legacy standalone SeaCaves prop arches with real heightfield-carved floors and
 * Surface Nets SDF rock roofs integrated into `data.caverns` via `carveCavern()`:
 *   - 2 to 3 submarine cliff/seamount caves (`submerged: true`) with `groundBefore < sea - 2`
 *     across their footprint, floor between `sea - 45` and `sea - 10`, solid terrain overburden
 *     `> 3 m`, and wide swim-through clearance (`tunnelHalf >= 7.5`, `tunnelHeight >= 7.5`,
 *     `chamberWide >= 15`) for Hovercraft sub, Omega, and Jet.
 *   - 1 coastal tide-grotto (`coastalGrotto: true`) where a steep sea cliff meets open water:
 *     `floor = sea - 4.5`, exterior cliff roof `>= sea + 8`, and dry air headroom `>= 6.5 m`.
 *
 * Strictly gated to ocean worlds (`dry <= 0`, `kind !== KIND_VOLCANIC`, `caves > 0`,
 * `seaCaves > 0`), and kept clear of inland lakes, pools, rivers, roads, spawns, and landmarks
 * so `#521` basin rim containment and `#689` open-ocean invariants hold everywhere.
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports; deterministic across workers/tests.
 */
import { defineParam } from '../../../../shared/params'
import { wrapDelta } from '../../../../shared/wrap'
import { shapedGround } from '../../architecture/baseFootprint'
import type { SliceStep } from '../../../core/sliced'
import { SEA_LEVEL, type TerrainData, rimRadius } from '../generate'
import { slicedPass } from '../slicedPass'
import { lavaSurfaceAt } from '../lava'
import { subSeed } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { HeightSampler } from '../sampler'
import { isLandlocked, worldSeaCaves } from '../settings'
import { isFreshwaterWorld } from '../worldTraits'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { findUnderwaterLakeCaves, type LakeCaveBasin } from './lakeCaves'
import { type RefusedAt, reachableMouthFloor, searchPoints } from './mouthApproach'
import { springCavePoolSurfaceAt } from '../springCaveLayout'
import { carveCavern } from './cavernLayout'
import {
  CAVERN_REACH, type CavernBranch, type CavernLoop, type CavernPlacement,
  branchPlanDistance, centreline, chamberPillarLocal, floorAt, hasChamber, toWorld,
} from './cavernShape'
import { isPreSierraSavedAlpine, recomputeCavernBounds } from './hillsideBurrows'

export { worldSeaCaves }

/** Live bioluminescent crystal glow multiplier inside excavated underwater sea caves and grottos (#705). */
export const waterSeaCaveGlow = defineParam<number>({
  id: 'water.seaCaveGlow',
  label: 'Sea cave crystal glow',
  group: 'Water',
  scope: 'client',
  default: 1,
  min: 0,
  max: 2,
  step: 0.05,
})

/** Minimap Tier 2 marker colours for excavated submarine caves and coastal tide-grottos. */
export const SEA_CAVE_MARKER_COLOR = '#4fd1c5'
export const COASTAL_GROTTO_MARKER_COLOR = '#5ad8c0'

/** Minimum ocean depth above every point of a fully submerged sea cave's uncarved roof, metres. */
export const SEA_CAVE_SUBMERGED_HEADROOM = 2.0
/** Carved water floor depth inside a coastal tide-grotto, metres relative to sea level. */
export const COASTAL_GROTTO_FLOOR = -4.5
/** Minimum dry sea-cliff roof height above sea level over an excavated coastal tide-grotto, metres. */
export const COASTAL_GROTTO_MIN_ROOF = 8.0
/** Minimum dry air headroom above sea level inside a coastal tide-grotto tunnel, metres. */
export const COASTAL_GROTTO_MIN_AIR_HEADROOM = 6.5

/** Phase-1-aligned geological opening profiles (matches `OpeningProfile` in `cavernShape.ts`, #705). */
export type SeaCaveProfile = 'arch' | 'cleft' | 'karst-ledge' | 'terrace' | 'catenary' | 'burrow'

/** Phase-1-aligned cavern semantic role (matches `CavernKind` in `cavernShape.ts`, #705). */
export type SeaCavernKind = 'cavern' | 'through-tunnel' | 'spring-outlet'

/**
 * Extended `CavernPlacement` carried inside `data.caverns` for excavated underwater sea caves and
 * coastal tide-grottos. Property names align 1:1 with `#705` Phase 1 `CavernPlacement` profile
 * fields so Surface Nets picks up varied geological mouth profiles automatically.
 */
export interface SeaCavernPlacement extends CavernPlacement {
  /** True for fully submerged submarine cliff/seamount caves (`groundBefore < sea - 2`). */
  submerged?: boolean
  /** True for half-submerged coastal sea-cliff tide-grottos (`floor < sea < roof`). */
  coastalGrotto?: boolean
  /** Semantic role aligned with `#705` Phase 1 `CavernKind`. */
  kind?: SeaCavernKind
  /** Geological mouth cross-section profile aligned with `#705` Phase 1 `OpeningProfile`. */
  profile?: SeaCaveProfile
  /** Signed structural asymmetry (-1..1). */
  asymmetry?: number
  /** Bedding/strata tilt angle in radians (-0.38..0.38). */
  strataAngle?: number
  /** Stratified overhang / terrace step height at the portal brow (metres). */
  lipStep?: number
  /** Intensity of vertical tectonic fracture ribs framing portal cheeks (0..1). */
  fractureRibs?: number
}

/** True when a `CavernPlacement` is a fully submerged underwater sea cave. */
export function isSubmergedCavern(c: CavernPlacement): boolean {
  return Boolean((c as SeaCavernPlacement).submerged)
}

/** True when a `CavernPlacement` is a half-submerged coastal tide-grotto. */
export function isCoastalGrotto(c: CavernPlacement): boolean {
  return Boolean((c as SeaCavernPlacement).coastalGrotto)
}

/** True when a `CavernPlacement` is either an excavated submarine sea cave or coastal tide-grotto. */
export function isSeaCavern(c: CavernPlacement): boolean {
  const sc = c as SeaCavernPlacement
  return Boolean(sc.submerged || sc.coastalGrotto)
}

const SEA_PROFILES: readonly SeaCaveProfile[] = ['cleft', 'karst-ledge', 'terrace', 'catenary', 'arch']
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

function deriveSeaOpeningStyle(seed: number, slotIndex: number): {
  profile: SeaCaveProfile
  asymmetry: number
  strataAngle: number
  lipStep: number
  fractureRibs: number
} {
  const s = seed >>> 0
  const profile = SEA_PROFILES[((s + (s >>> 7)) % SEA_PROFILES.length + slotIndex) % SEA_PROFILES.length]
  const sign = (s & 1) ? 1 : -1
  const asymMag = 0.16 + (((s >>> 3) & 31) / 31) * 0.24
  const strataSign = ((s >>> 8) & 1) ? 1 : -1
  const strataAngle = strataSign * (0.08 + (((s >>> 9) & 31) / 31) * 0.24)
  const lipStep = 0.8 + (((s >>> 14) & 31) / 31) * 1.4
  const fractureRibs = 0.3 + (((s >>> 19) & 31) / 31) * 0.65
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

function clearOfExistingCaverns(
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

/**
 * True when `(x, z)` is clear of roads, inland lakes/pools/rivers (`#521`, `#689`), spawns,
 * volcano rim, spring caves, and built landmarks.
 */
function clearOfWorldFeatures(data: TerrainData, x: number, z: number, sea: number): boolean {
  const size = data.size
  const far = (ox: number, oz: number, r: number) => {
    const dx = wrapDelta(x, ox, size), dz = wrapDelta(z, oz, size)
    return dx * dx + dz * dz >= r * r
  }
  const n = data.resolution, half = size / 2
  const ix = Math.min(n - 1, Math.max(0, Math.round((x + half) / data.cell)))
  const iz = Math.min(n - 1, Math.max(0, Math.round((z + half) / data.cell)))
  if (data.roadDist[iz * n + ix] < 34) return false
  if (data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) return false
  if (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea) return false
  const v = data.layout.volcano
  if (!far(v.x, v.z, rimRadius(v) * 2.2 + 70)) return false
  const lake = data.lava.lake
  if (lake && !far(lake.x, lake.z, lake.radius + 54)) return false
  for (const p of data.lava.pools) if (!far(p.x, p.z, p.radius + 44)) return false
  for (const r of data.lava.rivers) {
    const pad = r.cascade ? 58 : 44
    const b = r.bounds
    if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
      const minR = r.cascade ? r.width * 0.5 + 50 : r.width * 0.5 + 38
      if (distanceToPolylineCapped(r.points, false, x, z, minR) < minR) return false
    }
    if (r.source && !far(r.source.x, r.source.z, r.source.radius + 40)) return false
    if (r.pool && !far(r.pool.x, r.pool.z, r.pool.radius + 40)) return false
  }
  for (const pad of data.layout.spawns) if (!far(pad.x, pad.z, 120)) return false
  if (data.monument && !far(data.monument.x, data.monument.z, data.monument.radius + 60)) return false
  for (const a of data.architectures ?? []) if (!far(a.x, a.z, a.radius * a.scale + 60)) return false
  for (const a of data.arches ?? []) if (!far(a.x, a.z, a.halfSpan + 60)) return false
  for (const sb of data.spaceBases ?? []) if (shapedGround(sb).some(d => !far(d.x, d.z, d.r + 50))) return false
  for (const cave of data.caves ?? []) if (!far(cave.x, cave.z, cave.clearRadius + 50)) return false
  return true
}

/** True when this world qualifies for terrain-excavated ocean sea caves and coastal grottos. */
export function worldHasOceanSeaCaves(data: TerrainData): boolean {
  if (!data.settings.caves) return false
  if ((data.settings.seaCaves ?? 1) <= 0) return false
  return isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'geology:ocean-caves')
}

interface SubmarineThroughSpec {
  seedSalt: number
  minLen: number
  maxLen: number
  tunnelHalf: number
  tunnelHeight: number
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  apron: number
  bendMag: number
  minOverburden: number
  maxGrade: number
  minDepth: number
  maxDepth: number
  minSlope: number
  maxSlope: number
}

const SEAMOUNT_CHAMBER_TUNNEL_SPEC: SubmarineThroughSpec = {
  seedSalt: 7051,
  minLen: 82,
  maxLen: 150,
  tunnelHalf: 8.0,
  tunnelHeight: 8.4,
  chamberLong: 17,
  chamberWide: 15.8,
  chamberHeight: 11.8,
  apron: 12,
  bendMag: 8.5,
  minOverburden: 3.4,
  maxGrade: 0.14,
  minDepth: 10,
  maxDepth: 45,
  minSlope: 0.30,
  maxSlope: 2.4,
}

const SEAMOUNT_BORE_TUNNEL_SPEC: SubmarineThroughSpec = {
  seedSalt: 7052,
  minLen: 66,
  maxLen: 136,
  tunnelHalf: 7.8,
  tunnelHeight: 7.8,
  chamberLong: 0,
  chamberWide: 0,
  chamberHeight: 0,
  apron: 12,
  bendMag: 7.0,
  minOverburden: 3.3,
  maxGrade: 0.15,
  minDepth: 10,
  maxDepth: 45,
  minSlope: 0.30,
  maxSlope: 2.4,
}

interface SubmarineChamberSpec {
  seedSalt: number
  length: number
  tunnelHalf: number
  tunnelHeight: number
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  apron: number
  bendMag: number
  minOverburden: number
  minDepth: number
  maxDepth: number
  minSlope: number
  maxSlope: number
}

const SUBMARINE_VAULT_PRIMARY: SubmarineChamberSpec = {
  seedSalt: 7053,
  length: 56,
  tunnelHalf: 8.2,
  tunnelHeight: 8.4,
  chamberLong: 19,
  chamberWide: 16.5,
  chamberHeight: 12.2,
  apron: 12,
  bendMag: 9.0,
  minOverburden: 3.5,
  minDepth: 16,
  maxDepth: 45,
  minSlope: 0.30,
  maxSlope: 2.4,
}

const SUBMARINE_VAULT_SECONDARY: SubmarineChamberSpec = {
  seedSalt: 7054,
  length: 50,
  tunnelHalf: 7.8,
  tunnelHeight: 7.8,
  chamberLong: 17,
  chamberWide: 15.5,
  chamberHeight: 11.2,
  apron: 12,
  bendMag: 8.0,
  minOverburden: 3.3,
  minDepth: 16,
  maxDepth: 45,
  minSlope: 0.30,
  maxSlope: 2.4,
}

const SUBMARINE_VAULT_TERTIARY: SubmarineChamberSpec = {
  seedSalt: 7055,
  length: 48,
  tunnelHalf: 7.6,
  tunnelHeight: 7.6,
  chamberLong: 16.5,
  chamberWide: 15.2,
  chamberHeight: 10.6,
  apron: 12,
  bendMag: 7.5,
  minOverburden: 3.2,
  minDepth: 16,
  maxDepth: 45,
  minSlope: 0.30,
  maxSlope: 2.4,
}

const SUBMARINE_VAULT_GENTLE_FALLBACK: SubmarineChamberSpec = {
  seedSalt: 7056,
  length: 46,
  tunnelHalf: 7.5,
  tunnelHeight: 7.5,
  chamberLong: 16,
  chamberWide: 15.0,
  chamberHeight: 10.2,
  apron: 12,
  bendMag: 6.5,
  minOverburden: 3.2,
  minDepth: 10,
  maxDepth: 49,
  minSlope: 0.22,
  maxSlope: 2.4,
}

interface CoastalGrottoSpec {
  seedSalt: number
  length: number
  tunnelHalf: number
  tunnelHeight: number
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  apron: number
  bendMag: number
  minOverburden: number
  minSlope: number
  maxSlope: number
}

const COASTAL_GROTTO_PRIMARY: CoastalGrottoSpec = {
  seedSalt: 7058,
  length: 50,
  tunnelHalf: 8.0,
  tunnelHeight: 11.5, // floor -4.5 + 11.5 = +7.0 m (>= 6.5 m dry air headroom)
  chamberLong: 19,
  chamberWide: 16.2,
  chamberHeight: 14.0,
  apron: 14,
  bendMag: 7.5,
  minOverburden: 3.4,
  minSlope: 0.35,
  maxSlope: 2.8,
}

const COASTAL_GROTTO_FALLBACK: CoastalGrottoSpec = {
  seedSalt: 7059,
  length: 44,
  tunnelHalf: 7.6,
  tunnelHeight: 11.2, // floor -4.5 + 11.2 = +6.7 m (>= 6.5 m dry air headroom)
  chamberLong: 16,
  chamberWide: 15.2,
  chamberHeight: 12.2,
  apron: 14,
  bendMag: 6.5,
  minOverburden: 3.2,
  minSlope: 0.26,
  maxSlope: 3.0,
}

/**
 * Scan submarine seamounts and submerged coastal spurs for a swim-through underwater tunnel with
 * both portals open in deep water and `groundBefore < sea - 2` across the entire footprint.
 */
function* findSubmarineThroughTunnel(
  data: TerrainData,
  s: HeightSampler,
  spec: SubmarineThroughSpec,
  existing: readonly CavernPlacement[],
  sea: number,
  slotIndex: number,
  refusedAt: RefusedAt,
  /** Search grid (m); searched again finer round refused sites where the usual one finds none (#720). */
  STEP = 24,
  around?: readonly [number, number][],
): Generator<SliceStep, SeaCavernPlacement | null> {
  const half = data.size / 2
  const seed = subSeed(data.seed, spec.seedSalt)
  const pad = data.layout.spawns[0]
  const edge = spec.maxLen + spec.apron + CAVERN_REACH + 40
  if (edge >= half - 24) return null
  const w = { x: 0, z: 0 }
  const maxRoofY = sea - SEA_CAVE_SUBMERGED_HEADROOM
  const minFloorY = sea - spec.maxDepth
  const maxFloorY = sea - spec.minDepth
  const minSlopeSq = spec.minSlope * spec.minSlope
  const maxSlopeSq = spec.maxSlope * spec.maxSlope
  const tunnelOff = spec.tunnelHalf + 3
  const chamberLongPad = spec.chamberLong + 3.5
  const chamberWidePad = spec.chamberWide + 3.5
  const bendSigns = ((seed >>> 2) & 1) ? [1, -1] : [-1, 1]
  const style = deriveSeaOpeningStyle(seed, slotIndex)

  let best: SeaCavernPlacement | null = null
  let bestScore = Infinity

  const cand: SeaCavernPlacement = {
    x: 0, z: 0, y: 0, dirX: 0, dirZ: 0,
    length: spec.minLen, bend: spec.bendMag,
    tunnelHalf: spec.tunnelHalf, tunnelHeight: spec.tunnelHeight,
    chamberLong: spec.chamberLong, chamberWide: spec.chamberWide, chamberHeight: spec.chamberHeight,
    apron: spec.apron, exitApron: spec.apron, portal: 0, exitPortal: 0,
    centreX: 0, centreZ: 0, clearRadius: 0, seed,
    archetype: 'cavern', kind: 'through-tunnel', through: true, exitY: 0, chamberS: 0,
    submerged: true, hasCrystals: true, crystalTheme: (seed >>> 5) & 3,
    ...style,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  yield
  let looked = 0
  for (const [x, z] of searchPoints(half, edge, STEP, around)) {
    if (++looked % 128 === 0) yield
    const gA = s.heightAt(x, z)
    if (gA < minFloorY || gA > maxFloorY) continue
    const gx = (s.heightAt(x + 8, z) - s.heightAt(x - 8, z)) / 16
    const gz = (s.heightAt(x, z + 8) - s.heightAt(x, z - 8)) / 16
    const slopeSq = gx * gx + gz * gz
    if (slopeSq < minSlopeSq || slopeSq > maxSlopeSq) continue
    const slope = Math.sqrt(slopeSq)
    const dirX = gx / slope, dirZ = gz / slope

    // Open descending seabed approach in front of entry mouth.
    const ap12 = s.heightAt(x - dirX * 12, z - dirZ * 12)
    if (ap12 > gA - 1.2 || ap12 > maxRoofY) continue
    const ap24 = s.heightAt(x - dirX * 24, z - dirZ * 24)
    if (ap24 > gA + 0.5 || ap24 > maxRoofY) continue
    const sideL = s.heightAt(x - dirZ * 10, z + dirX * 10)
    const sideR = s.heightAt(x + dirZ * 10, z - dirX * 10)
    if (Math.abs(sideL - gA) > 9.0 || Math.abs(sideR - gA) > 9.0) continue

    // Quick submarine ridge probe: seabed rises enough to roof the tunnel while staying < sea - 2.
    let sawRidge = false
    for (let d = 20; d <= spec.maxLen - 16; d += 14) {
      const rh = s.heightAt(x + dirX * d, z + dirZ * d)
      if (rh > maxRoofY) { sawRidge = false; break }
      if (rh >= gA + spec.tunnelHeight + spec.minOverburden - 1.5) sawRidge = true
    }
    if (!sawRidge) continue

    const entryFloor = reachableMouthFloor(s, x, z, dirX, dirZ, gA - 0.35)
    if (entryFloor === null) { refusedAt.push([x, z]); continue }
    yield
    cand.x = x; cand.z = z; cand.y = entryFloor; cand.dirX = dirX; cand.dirZ = dirZ

    for (let L = spec.minLen; L <= spec.maxLen; L += 12) {
      const exX = x + dirX * L, exZ = z + dirZ * L
      if (Math.abs(exX) > half - 40 || Math.abs(exZ) > half - 40) break
      const gB = s.heightAt(exX, exZ)
      if (gB < minFloorY || gB > maxFloorY) continue
      const dH = Math.abs(gB - gA)
      if (dH > 16 || dH / L > spec.maxGrade) continue
      const beforeExit = s.heightAt(x + dirX * (L - 12), z + dirZ * (L - 12))
      if (beforeExit < gB + 2.0 || beforeExit > maxRoofY) continue
      const out12 = s.heightAt(x + dirX * (L + 12), z + dirZ * (L + 12))
      if (out12 > gB - 0.8 || out12 > maxRoofY) continue
      const out24 = s.heightAt(x + dirX * (L + 24), z + dirZ * (L + 24))
      if (out24 > gB + 0.8 || out24 > maxRoofY) continue
      const exSideL = s.heightAt(exX - dirZ * 10, exZ + dirX * 10)
      const exSideR = s.heightAt(exX + dirZ * 10, exZ - dirX * 10)
      if (Math.abs(exSideL - gB) > 9.0 || Math.abs(exSideR - gB) > 9.0) continue

      cand.length = L
      const exitFloor = reachableMouthFloor(s, exX, exZ, -dirX, -dirZ, gB - 0.35)
      if (exitFloor === null) { refusedAt.push([x, z]); continue }
      cand.exitY = exitFloor
      cand.chamberS = spec.chamberLong > 0 ? L * 0.5 : L

      for (let bi = 0; bi < bendSigns.length; bi++) {
        const bend = bendSigns[bi] * spec.bendMag
        cand.bend = bend
        const clearRadius = (L + spec.apron * 2) * 0.5 + Math.abs(bend) + Math.max(spec.chamberWide, spec.tunnelHalf * 1.25)
        toWorld(cand, L * 0.5, bend * 0.5, w)
        const candCX = w.x, candCZ = w.z
        if (!clearOfExistingCaverns(existing, candCX, candCZ, clearRadius, data.size, 70)) continue

        // Locate exact entry and exit portals where the seamount first/last covers the tunnel crown.
        let entryPortal = -1
        for (let ls = 1; ls <= L * 0.45; ls += 0.5) {
          if (coverAt(s, cand, ls, centreline(cand, ls), w) >= spec.tunnelHeight + 1.5) { entryPortal = ls; break }
        }
        let exitPortal = -1
        for (let ls = L - 1; ls >= L * 0.55; ls -= 0.5) {
          if (coverAt(s, cand, ls, centreline(cand, ls), w) >= spec.tunnelHeight + 1.5) { exitPortal = ls; break }
        }
        if (entryPortal < 1 || exitPortal < 0 || exitPortal - entryPortal < Math.max(22, spec.chamberLong * 2 + 4)) continue

        // Verify solid submarine overburden across the roofed span and strictly submerged `groundBefore <= sea - 2`.
        let ok = true
        let peakCover = 0
        for (let ls = entryPortal + 4; ls <= exitPortal - 4 && ok; ls += 8) {
          const cMid = centreline(cand, ls)
          const need = spec.tunnelHeight + spec.minOverburden
          for (const off of [-tunnelOff, 0, tunnelOff]) {
            const h = coverAt(s, cand, ls, cMid + off, w)
            const gy = s.heightAt(w.x, w.z)
            if (h < need || gy > maxRoofY) { ok = false; break }
            if (off === 0 && h > peakCover) peakCover = h
          }
        }
        if (!ok) continue

        if (hasChamber(cand)) {
          const cs = cand.chamberS!
          const ct = centreline(cand, cs)
          for (let k = 0; k < 9 && ok; k++) {
            const rs = cs + CHAMBER_RING_COS[k] * chamberLongPad
            const rt = ct + CHAMBER_RING_SIN[k] * chamberWidePad
            const h = coverAt(s, cand, rs, rt, w)
            const gy = s.heightAt(w.x, w.z)
            if (h < spec.chamberHeight + spec.minOverburden || gy > maxRoofY) ok = false
          }
          if (!ok) continue
        }

        // Confirm entire carved cavity and pit stays underwater (`<= sea - 2`) and clear of world features.
        const hasCh = hasChamber(cand)
        const chS = cand.chamberS ?? L * 0.5
        for (let ls = -14; ls <= L + 14 && ok; ls += 12) {
          const cMid = centreline(cand, Math.max(0, Math.min(L, ls)))
          const inCh = hasCh && Math.abs(ls - chS) <= spec.chamberLong + 8
          const halfCav = inCh ? spec.chamberWide : spec.tunnelHalf
          const reachHalf = halfCav + 14
          for (let li = -2; li <= 2; li++) {
            toWorld(cand, ls, cMid + li * 0.5 * reachHalf, w)
            if (s.heightAt(w.x, w.z) > maxRoofY) { ok = false; break }
          }
          if (!ok) break
          const clearHalf = halfCav + 6
          for (let li = -1; li <= 1; li++) {
            toWorld(cand, ls, cMid + li * clearHalf, w)
            if (!clearOfWorldFeatures(data, w.x, w.z, sea)) { ok = false; break }
          }
        }
        if (!ok) continue

        let score = 45 * Math.abs(slope - 0.65) + 140 * (dH / L) - Math.min(24, peakCover) * 1.1
        if (pad) {
          const dx = wrapDelta(pad.x, candCX, data.size), dz = wrapDelta(pad.z, candCZ, data.size)
          score += Math.sqrt(dx * dx + dz * dz) * 0.45
        }
        if (score < bestScore) {
          bestScore = score
          best = {
            ...cand,
            portal: entryPortal,
            exitPortal,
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
 * Scan submarine slopes and submerged cliffs for a single-entry vaulted underwater sea cave
 * (`groundBefore <= sea - 2` everywhere across the footprint, overburden `> 3 m`).
 */
function* findSubmarineChamber(
  data: TerrainData,
  s: HeightSampler,
  spec: SubmarineChamberSpec,
  existing: readonly CavernPlacement[],
  sea: number,
  slotIndex: number,
  spacingPad: number,
  refusedAt: RefusedAt,
  /** Search grid (m); searched again finer round refused sites where the usual one finds none (#720). */
  STEP = 22,
  around?: readonly [number, number][],
): Generator<SliceStep, SeaCavernPlacement | null> {
  const half = data.size / 2
  const seed = subSeed(data.seed, spec.seedSalt)
  const pad = data.layout.spawns[0]
  const edge = spec.length + spec.chamberLong + CAVERN_REACH + 40
  if (edge >= half - 24) return null
  const w = { x: 0, z: 0 }
  const maxRoofY = sea - SEA_CAVE_SUBMERGED_HEADROOM
  const minFloorY = sea - spec.maxDepth
  const maxFloorY = sea - spec.minDepth
  const minSlopeSq = spec.minSlope * spec.minSlope
  const maxSlopeSq = spec.maxSlope * spec.maxSlope
  const tunnelOff = spec.tunnelHalf + 2.5
  const chamberLongPad = spec.chamberLong + 3.5
  const chamberWidePad = spec.chamberWide + 3.5
  const bendSigns = ((seed >>> 3) & 1) ? [1, -1] : [-1, 1]
  const style = deriveSeaOpeningStyle(seed, slotIndex)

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

  yield
  let looked = 0
  for (const [x, z] of searchPoints(half, edge, STEP, around)) {
    if (++looked % 128 === 0) yield
    const g = s.heightAt(x, z)
    if (g < minFloorY || g > maxFloorY) continue
    const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
    const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
    const slopeSq = gx * gx + gz * gz
    if (slopeSq < minSlopeSq || slopeSq > maxSlopeSq) continue
    const slope = Math.sqrt(slopeSq)
    const floor = reachableMouthFloor(s, x, z, gx / slope, gz / slope, g - 0.35, true)
    if (floor === null) { refusedAt.push([x, z]); continue }
    yield
    cand.x = x; cand.z = z; cand.y = floor; cand.dirX = gx / slope; cand.dirZ = gz / slope

    // Open descending seabed approach in front of mouth, not a knife edge.
    if (coverAt(s, cand, -12, 0, w) > -1.4 || s.heightAt(w.x, w.z) > maxRoofY) continue
    const c24 = coverAt(s, cand, -24, 0, w)
    if (c24 > -2.5 || c24 < -38 || s.heightAt(w.x, w.z) > maxRoofY) continue
    if (Math.abs(coverAt(s, cand, 0, 10, w)) > 8.5 || Math.abs(coverAt(s, cand, 0, -10, w)) > 8.5) continue

    for (let bi = 0; bi < bendSigns.length; bi++) {
      const bend = bendSigns[bi] * spec.bendMag
      cand.bend = bend
      const mid = (cand.length + cand.chamberLong - cand.apron) * 0.5
      toWorld(cand, mid, bend * 0.5, w)
      const candCX = w.x, candCZ = w.z
      const clearRadius = (cand.length + cand.chamberLong + cand.apron) * 0.5 + Math.abs(bend) + cand.chamberWide
      if (!clearOfExistingCaverns(existing, candCX, candCZ, clearRadius, data.size, spacingPad)) continue

      // Locate exact portal where submarine slope first covers the tunnel crown.
      let portal = -1
      for (let ls = 1; ls <= cand.length * 0.65; ls += 0.5) {
        if (coverAt(s, cand, ls, centreline(cand, ls), w) >= cand.tunnelHeight + 1.5) { portal = ls; break }
      }
      if (portal < 1) continue

      // Verify solid submarine rock overburden behind the portal and across the full vaulted chamber.
      let ok = true
      let peakCover = 0
      for (let ls = portal + 4; ls <= cand.length && ok; ls += 6) {
        const cMid = centreline(cand, ls)
        const need = cand.tunnelHeight + spec.minOverburden
        for (const off of [-tunnelOff, 0, tunnelOff]) {
          const h = coverAt(s, cand, ls, cMid + off, w)
          const gy = s.heightAt(w.x, w.z)
          if (h < need || gy > maxRoofY) { ok = false; break }
          if (off === 0 && h > peakCover) peakCover = h
        }
      }
      for (let k = 0; k < 9 && ok; k++) {
        const cs = cand.length + CHAMBER_RING_COS[k] * chamberLongPad
        const ct = cand.bend + CHAMBER_RING_SIN[k] * chamberWidePad
        const h = coverAt(s, cand, cs, ct, w)
        const gy = s.heightAt(w.x, w.z)
        if (h < cand.chamberHeight + spec.minOverburden || gy > maxRoofY) ok = false
      }
      if (!ok) continue

      // Confirm the entire carved cavity and pit stays underwater (`<= sea - 2`) and clear of world features.
      for (let ls = -14; ls <= cand.length + cand.chamberLong + 12 && ok; ls += 12) {
        const cMid = centreline(cand, Math.max(0, Math.min(cand.length, ls)))
        const inCh = ls >= cand.length - cand.chamberLong - 6
        const halfCav = inCh ? cand.chamberWide : cand.tunnelHalf
        const reachHalf = halfCav + 14
        for (let li = -2; li <= 2; li++) {
          toWorld(cand, ls, cMid + li * 0.5 * reachHalf, w)
          if (s.heightAt(w.x, w.z) > maxRoofY) { ok = false; break }
        }
        if (!ok) break
        const clearHalf = halfCav + 6
        for (let li = -1; li <= 1; li++) {
          toWorld(cand, ls, cMid + li * clearHalf, w)
          if (!clearOfWorldFeatures(data, w.x, w.z, sea)) { ok = false; break }
        }
      }
      if (!ok) continue

      // Prefer dramatic deep submarine cliffs (avoiding shallow coastal kelp shelves) spread around the coast.
      const mouthDepth = sea - g
      let score = 50 * Math.abs(slope - 0.72) + 8 * Math.abs(mouthDepth - 28) - Math.min(20, peakCover) * 0.9
      if (pad) {
        const dx = wrapDelta(pad.x, candCX, data.size), dz = wrapDelta(pad.z, candCZ, data.size)
        const dist = Math.sqrt(dx * dx + dz * dz)
        // First submarine chamber prefers a reachable coastal shelf; later ones spread around the island.
        score += slotIndex <= 1 ? dist * 0.45 : Math.abs(dist - data.size * 0.32) * 0.35
      }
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
  return best
}

/**
 * Find 2 to 3 terrain-excavated submarine cliff/seamount caves on ocean worlds (#705 Phase 2).
 * Mixes a swim-through seamount tunnel (when a qualifying submarine ridge exists) with wide
 * vaulted single-entry submarine chambers.
 */
export function* findSeaCaves(
  data: TerrainData,
  existing: readonly CavernPlacement[] = data.caverns ?? [],
  sea: number = SEA_LEVEL,
): Generator<SliceStep, SeaCavernPlacement[]> {
  if (!worldHasOceanSeaCaves(data)) return []
  const s = new HeightSampler(data)
  const placed: SeaCavernPlacement[] = []
  const all: CavernPlacement[] = [...existing]

  // 1. Premier swim-through submarine seamount tunnel (chambered seamount first, then wide bore).
  // Finer, round the usual grid's refused sites only, where that grid found none (#720).
  const refusedAt: RefusedAt = []
  let throughCave = (yield* findSubmarineThroughTunnel(data, s, SEAMOUNT_CHAMBER_TUNNEL_SPEC, all, sea, 0, refusedAt))
    ?? (yield* findSubmarineThroughTunnel(data, s, SEAMOUNT_BORE_TUNNEL_SPEC, all, sea, 0, refusedAt))
  if (!throughCave && refusedAt.length > 0) {
    const around = refusedAt.slice()
    throughCave = (yield* findSubmarineThroughTunnel(data, s, SEAMOUNT_CHAMBER_TUNNEL_SPEC, all, sea, 0, refusedAt, 12, around))
      ?? (yield* findSubmarineThroughTunnel(data, s, SEAMOUNT_BORE_TUNNEL_SPEC, all, sea, 0, refusedAt, 12, around))
  }
  if (throughCave) {
    placed.push(throughCave)
    all.push(throughCave)
  }

  // 2. Single-entry vaulted submarine cliff chambers (target 3 submarine caves total, minimum 2).
  const vaultSpecs: readonly SubmarineChamberSpec[] = [
    SUBMARINE_VAULT_PRIMARY,
    SUBMARINE_VAULT_SECONDARY,
    SUBMARINE_VAULT_TERTIARY,
  ]
  for (let i = 0; i < vaultSpecs.length && placed.length < 3; i++) {
    const refusedAt: RefusedAt = []
    let cave = yield* findSubmarineChamber(data, s, vaultSpecs[i], all, sea, placed.length + 1, 80, refusedAt)
    const around = refusedAt.slice()
    for (const step of [11, 7]) {
      if (cave || around.length === 0) break
      cave = yield* findSubmarineChamber(data, s, vaultSpecs[i], all, sea, placed.length + 1, 80, refusedAt, step, around)
    }
    if (cave) {
      placed.push(cave)
      all.push(cave)
    }
  }

  // 3. Gentle-shelf fallback ONLY if fewer than 2 submarine caves qualified on a low-slope seed.
  for (let attempt = 0; placed.length < 2 && attempt < 2; attempt++) {
    const fbSpec: SubmarineChamberSpec = {
      ...SUBMARINE_VAULT_GENTLE_FALLBACK,
      seedSalt: SUBMARINE_VAULT_GENTLE_FALLBACK.seedSalt + attempt * 17,
    }
    const cave = yield* findSubmarineChamber(data, s, fbSpec, all, sea, placed.length + 1, 55, [])
    if (!cave) break
    placed.push(cave)
    all.push(cave)
  }

  return placed
}

function findCoastalGrottoWithSpec(
  data: TerrainData,
  s: HeightSampler,
  spec: CoastalGrottoSpec,
  existing: readonly CavernPlacement[],
  sea: number,
): SeaCavernPlacement | null {
  const half = data.size / 2
  const seed = subSeed(data.seed, spec.seedSalt)
  const pad = data.layout.spawns[0]
  const edge = spec.length + spec.chamberLong + CAVERN_REACH + 40
  if (edge >= half - 24) return null
  const STEP = 20
  const w = { x: 0, z: 0 }
  const floorY = sea + COASTAL_GROTTO_FLOOR
  const minRoofY = sea + COASTAL_GROTTO_MIN_ROOF
  const minSlopeSq = spec.minSlope * spec.minSlope
  const maxSlopeSq = spec.maxSlope * spec.maxSlope
  const tunnelOff = spec.tunnelHalf + 2.5
  const chamberLongPad = spec.chamberLong + 3.5
  const chamberWidePad = spec.chamberWide + 3.5
  const bendSigns = ((seed >>> 3) & 1) ? [1, -1] : [-1, 1]
  const style = deriveSeaOpeningStyle(seed, 4)

  let best: SeaCavernPlacement | null = null
  let bestScore = Infinity

  const cand: SeaCavernPlacement = {
    x: 0, z: 0, y: floorY, dirX: 0, dirZ: 0,
    length: spec.length, bend: spec.bendMag,
    tunnelHalf: spec.tunnelHalf, tunnelHeight: spec.tunnelHeight,
    chamberLong: spec.chamberLong, chamberWide: spec.chamberWide, chamberHeight: spec.chamberHeight,
    apron: spec.apron, portal: 0,
    centreX: 0, centreZ: 0, clearRadius: 0, seed,
    archetype: 'cavern', kind: 'cavern',
    submerged: false, coastalGrotto: true, hasCrystals: true, crystalTheme: (seed >>> 5) & 3,
    ...style,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  for (let z = -half + edge; z <= half - edge; z += STEP) {
    for (let x = -half + edge; x <= half - edge; x += STEP) {
      const g = s.heightAt(x, z)
      if (g < sea - 3.5 || g > sea + 5.5) continue
      const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
      const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
      const slopeSq = gx * gx + gz * gz
      if (slopeSq < minSlopeSq || slopeSq > maxSlopeSq) continue
      const slope = Math.sqrt(slopeSq)
      // A grotto's floor is held at the waterline with an open-water ocean approach: refuse steep
      // inshore ramps rather than lower it, and skip the dry-land 36 m cliff-wall scan (#720).
      if (reachableMouthFloor(s, x, z, gx / slope, gz / slope, floorY, true) !== floorY) continue
      cand.x = x; cand.z = z; cand.y = floorY; cand.dirX = gx / slope; cand.dirZ = gz / slope

      // Open ocean approach directly in front of the coastal cliff mouth.
      toWorld(cand, -14, 0, w)
      if (s.heightAt(w.x, w.z) > sea - 1.5) continue
      toWorld(cand, -26, 0, w)
      if (s.heightAt(w.x, w.z) > sea - 2.5) continue
      toWorld(cand, 0, 10, w)
      const sideL = s.heightAt(w.x, w.z)
      toWorld(cand, 0, -10, w)
      const sideR = s.heightAt(w.x, w.z)
      if (Math.abs(sideL - g) > 9.5 || Math.abs(sideR - g) > 9.5) continue

      for (let bi = 0; bi < bendSigns.length; bi++) {
        const bend = bendSigns[bi] * spec.bendMag
        cand.bend = bend
        const mid = (cand.length + cand.chamberLong - cand.apron) * 0.5
        toWorld(cand, mid, bend * 0.5, w)
        const candCX = w.x, candCZ = w.z
        const clearRadius = (cand.length + cand.chamberLong + cand.apron) * 0.5 + Math.abs(bend) + cand.chamberWide
        if (!clearOfExistingCaverns(existing, candCX, candCZ, clearRadius, data.size, 60)) continue

        // Locate coastal sea-cliff portal where cliff height first covers the high dry-air crown.
        let portal = -1
        for (let ls = 1; ls <= cand.length * 0.55; ls += 0.5) {
          if (coverAt(s, cand, ls, centreline(cand, ls), w) >= cand.tunnelHeight + 1.5) { portal = ls; break }
        }
        if (portal < 1) continue

        // Verify dry sea-cliff roof >= sea + 8 m and solid rock overburden > 3 m over tunnel & chamber.
        let ok = true
        let peakRoof = -Infinity
        for (let ls = portal + 4; ls <= cand.length && ok; ls += 6) {
          const cMid = centreline(cand, ls)
          const need = cand.tunnelHeight + spec.minOverburden
          for (const off of [-tunnelOff, 0, tunnelOff]) {
            const h = coverAt(s, cand, ls, cMid + off, w)
            const gy = s.heightAt(w.x, w.z)
            if (h < need || gy < minRoofY) { ok = false; break }
            if (off === 0 && gy > peakRoof) peakRoof = gy
          }
        }
        for (let k = 0; k < 9 && ok; k++) {
          const cs = cand.length + CHAMBER_RING_COS[k] * chamberLongPad
          const ct = cand.bend + CHAMBER_RING_SIN[k] * chamberWidePad
          const h = coverAt(s, cand, cs, ct, w)
          const gy = s.heightAt(w.x, w.z)
          if (h < cand.chamberHeight + spec.minOverburden || gy < minRoofY) ok = false
        }
        if (!ok) continue

        // Confirm clearance from roads, inland lakes/pools/rivers (#521), spawns, and landmarks.
        for (let ls = -20; ls <= cand.length + cand.chamberLong + 20 && ok; ls += 12) {
          const cMid = centreline(cand, Math.max(0, Math.min(cand.length, ls)))
          const inCh = ls >= cand.length - cand.chamberLong - 6
          const halfCav = inCh ? cand.chamberWide : cand.tunnelHalf
          const clearHalf = halfCav + 6
          for (let li = -1; li <= 1; li++) {
            toWorld(cand, ls, cMid + li * clearHalf, w)
            if (!clearOfWorldFeatures(data, w.x, w.z, sea)) { ok = false; break }
          }
        }
        if (!ok) continue

        let score = 45 * Math.abs(slope - 0.85) - Math.min(28, Math.max(0, peakRoof - sea)) * 0.9
        if (pad) {
          const dx = wrapDelta(pad.x, candCX, data.size), dz = wrapDelta(pad.z, candCZ, data.size)
          score += Math.sqrt(dx * dx + dz * dz) * 0.45
        }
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
 * Find 1 half-submerged coastal tide-grotto carved into a steep sea cliff (`floor = sea - 4.5`,
 * `roof >= sea + 8`, dry air headroom `>= 6.5 m`), or null when no qualifying coastal cliff exists.
 */
export function findCoastalGrotto(
  data: TerrainData,
  existing: readonly CavernPlacement[] = data.caverns ?? [],
  sea: number = SEA_LEVEL,
): SeaCavernPlacement | null {
  if (!worldHasOceanSeaCaves(data)) return null
  const s = new HeightSampler(data)
  return findCoastalGrottoWithSpec(data, s, COASTAL_GROTTO_PRIMARY, existing, sea)
    ?? findCoastalGrottoWithSpec(data, s, COASTAL_GROTTO_FALLBACK, existing, sea)
}

/**
 * Attach 1 to 2 wide submarine side branches (and an optional connecting submarine loop) to a
 * qualifying submerged sea cave where deep seamount overburden and ocean headroom hold (#805).
 */
function attachSubmarineBranches(
  data: TerrainData,
  s: HeightSampler,
  c: SeaCavernPlacement,
  existing: readonly CavernPlacement[],
  sea: number,
): void {
  if (!c.submerged || c.through) return
  const half = data.size / 2
  const maxRoofY = sea - SEA_CAVE_SUBMERGED_HEADROOM
  const minStartS = Math.max(c.portal + 15, 22)
  const maxStartS = Math.max(minStartS, c.length * 0.88)
  const pillarSide = -Math.sign(c.bend || 1)
  const stations = [
    { startS: minStartS + (maxStartS - minStartS) * 0.25, side: pillarSide, dirS: 0.42 },
    { startS: minStartS + (maxStartS - minStartS) * 0.72, side: -pillarSide, dirS: 0.36 },
  ]
  const w = { x: 0, z: 0 }
  const accepted: CavernBranch[] = []
  const pillar = chamberPillarLocal(c)

  for (const st of stations) {
    const startT = centreline(c, Math.min(c.length, st.startS))
    const dirT = st.side * Math.sqrt(1 - st.dirS * st.dirS)
    for (const len of [36, 26, 18]) {
      const br: CavernBranch = {
        startS: st.startS,
        startT,
        dirS: st.dirS,
        dirT,
        length: len,
        halfWidth: 6.4,
        height: 7.4,
        pocketRadius: 13.5,
        pocketHeight: 11.4,
      }
      const bEndS = br.startS + br.dirS * br.length
      const bEndT = br.startT + br.dirT * br.length
      let ok = true
      if (pillar) {
        for (let u = 0; u <= br.length && ok; u += 3) {
          if (Math.hypot(br.startS + u * br.dirS - pillar.s, br.startT + u * br.dirT - pillar.t) < br.halfWidth + 5.5) ok = false
        }
        if (Math.hypot(bEndS - pillar.s, bEndT - pillar.t) < br.pocketRadius + 5.5) ok = false
      }
      for (const prev of accepted) {
        if (branchPlanDistance(prev, bEndS, bEndT) < br.pocketRadius + 6) { ok = false; break }
      }
      for (let u = 4; u <= br.length && ok; u += 5) {
        for (const off of [-(br.halfWidth + 2.5), 0, br.halfWidth + 2.5]) {
          const ls = br.startS + u * br.dirS - off * br.dirT
          const lt = br.startT + u * br.dirT + off * br.dirS
          const cov = coverAt(s, c, ls, lt, w)
          const gy = s.heightAt(w.x, w.z)
          if (cov < br.height + 3.6 || gy >= maxRoofY || Math.abs(w.x) > half - 36 || Math.abs(w.z) > half - 36
            || !clearOfWorldFeatures(data, w.x, w.z, sea)) { ok = false; break }
        }
      }
      for (let k = 0; k < 9 && ok; k++) {
        const ls = bEndS + CHAMBER_RING_COS[k] * (br.pocketRadius + 3)
        const lt = bEndT + CHAMBER_RING_SIN[k] * (br.pocketRadius + 3)
        const cov = coverAt(s, c, ls, lt, w)
        const gy = s.heightAt(w.x, w.z)
        if (cov < br.pocketHeight + 3.8 || gy >= maxRoofY || Math.abs(w.x) > half - 36 || Math.abs(w.z) > half - 36
          || !clearOfWorldFeatures(data, w.x, w.z, sea)) { ok = false; break }
      }
      if (!ok) continue
      const prevB = c.branches
      const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
      c.branches = [...accepted, br]
      const bnd = recomputeCavernBounds(c)
      c.centreX = bnd.centreX; c.centreZ = bnd.centreZ; c.clearRadius = bnd.clearRadius
      if (c.clearRadius <= 112 && clearOfExistingCaverns(existing, c.centreX, c.centreZ, c.clearRadius, data.size, 52)) {
        accepted.push(br)
        break
      }
      c.branches = prevB; c.centreX = prevCX; c.centreZ = prevCZ; c.clearRadius = prevR
    }
  }
  if (accepted.length === 0) return
  c.branches = accepted

  // Optional submarine loop linking the first side chamber back into the main underwater vault.
  const first = accepted[0]
  const fEndS = first.startS + first.dirS * first.length
  const fEndT = first.startT + first.dirT * first.length
  const side = Math.sign(first.dirT || 1)
  const targetS = c.length
  const targetT = c.bend
  if (Math.hypot(targetS - fEndS, targetT - fEndT) >= 18) {
    const pts = [
      { s: fEndS, t: fEndT },
      { s: (fEndS + targetS) * 0.5 + 5, t: (fEndT + targetT) * 0.5 + side * 7 },
      { s: targetS, t: targetT },
    ]
    let ok = true
    for (let i = 0; i + 1 < pts.length && ok; i++) {
      const a = pts[i], b = pts[i + 1]
      const seg = Math.hypot(b.s - a.s, b.t - a.t)
      const steps = Math.max(2, Math.ceil(seg / 5))
      const ps = -(b.t - a.t) / seg, pt = (b.s - a.s) / seg
      for (let st = 0; st <= steps && ok; st++) {
        const ls = a.s + (b.s - a.s) * (st / steps)
        const lt = a.t + (b.t - a.t) * (st / steps)
        if (pillar && Math.hypot(ls - pillar.s, lt - pillar.t) < 11.5) { ok = false; break }
        for (const off of [-8.5, 0, 8.5]) {
          const cov = coverAt(s, c, ls + ps * off, lt + pt * off, w)
          const gy = s.heightAt(w.x, w.z)
          if (cov < 10.8 || gy >= maxRoofY || Math.abs(w.x) > half - 36 || Math.abs(w.z) > half - 36
            || !clearOfWorldFeatures(data, w.x, w.z, sea)) { ok = false; break }
        }
      }
    }
    if (ok) {
      const prevL = c.loops
      const prevCX = c.centreX, prevCZ = c.centreZ, prevR = c.clearRadius
      const lp: CavernLoop = { points: pts, halfWidth: 6.0, height: 7.2 }
      c.loops = [lp]
      const bnd = recomputeCavernBounds(c)
      c.centreX = bnd.centreX; c.centreZ = bnd.centreZ; c.clearRadius = bnd.clearRadius
      if (c.clearRadius > 115 || !clearOfExistingCaverns(existing, c.centreX, c.centreZ, c.clearRadius, data.size, 52)) {
        c.loops = prevL; c.centreX = prevCX; c.centreZ = prevCZ; c.clearRadius = prevR
      }
    }
  }
}

/**
 * Place and carve all excavated underwater sea caves and any qualifying coastal tide-grotto into
 * `data.heights` and append them to `data.caverns`. On landlocked freshwater multi-lake worlds
 * (Alpine rev >= 2), carves only submerged
 * granite lake caves across the elevated `data.inlandLakes` basins instead of `y = 0` ocean caves.
 */
function* excavatedSeaCaveSteps(data: TerrainData, sea: number): Generator<SliceStep, SeaCavernPlacement[]> {
  if (
    isLandlocked(data.settings)
    && isFreshwaterWorld(data)
    && data.settings.caves
    && data.settings.dry <= 0
    && (data.inlandLakes?.length ?? 0) > 0
  ) {
    const placed: CavernPlacement[] = data.caverns ? data.caverns.slice() : []
    const added: SeaCavernPlacement[] = []
    const lakes = data.inlandLakes!

    // No open cliff recess on the bank. Keep the submerged mineral sanctums
    // behind the lake's waterline. Old basin saves have their own pass.

    const pad = data.layout.spawns[0]
    const padKeepOut = pad ? { x: pad.x, z: pad.z, radius: 75 } : undefined
    const byDepth = [...lakes].sort((a, b) => (b.depth - a.depth) || (b.radius - a.radius))
    const TARGET_LAKE_CAVES = 2
    for (let i = 0; i < byDepth.length && added.length < TARGET_LAKE_CAVES; i++) {
      yield
      const lk = byDepth[i]
      // At most 1 cave per lake first so discoveries spread across distinct lakes, allowing 2 if only 1 deep lake qualifies.
      const remaining = TARGET_LAKE_CAVES - added.length
      const perLakeMax = byDepth.length > 1 && i < byDepth.length - 1 ? 1 : remaining
      const basin: LakeCaveBasin = {
        centre: { x: lk.x, z: lk.z },
        radius: lk.radius,
        waterY: lk.surface,
        padKeepOut,
      }
      const found = findUnderwaterLakeCaves(data, basin, placed, perLakeMax)
      for (const lc of found) {
        yield
        carveCavern(data, lc)
        placed.push(lc)
        added.push(lc)
      }
    }

    if (placed.length > (data.caverns?.length ?? 0)) data.caverns = placed
    return added
  }

  if (!worldHasOceanSeaCaves(data)) return []
  const placed: CavernPlacement[] = data.caverns ? data.caverns.slice() : []
  const added: SeaCavernPlacement[] = []

  const seaCaves = yield* findSeaCaves(data, placed, sea)
  const sOcean = new HeightSampler(data)
  const preSierra = isPreSierraSavedAlpine(data.settings)
  for (const sc of seaCaves) {
    yield
    if (!preSierra) attachSubmarineBranches(data, sOcean, sc, placed, sea)
    yield
    carveCavern(data, sc)
    placed.push(sc)
    added.push(sc)
  }

  yield
  const grotto = findCoastalGrotto(data, placed, sea)
  if (grotto) {
    carveCavern(data, grotto)
    placed.push(grotto)
    added.push(grotto)
  }

  if (added.length > 0) data.caverns = placed
  return added
}

/** Terrain pass running right after `cavernPass` to carve submarine sea caves and coastal grottos. */
export const seaCavesPass = slicedPass('seaCaves', function* (data) { yield* excavatedSeaCaveSteps(data, SEA_LEVEL) })
