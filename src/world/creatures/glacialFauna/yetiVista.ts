/**
 * Open-meadow vista scoring and structure exclusion for the Glacial Yeti colony (#1276).
 *
 * Pure deterministic math on the generated terrain and world-scoped defaults only: never reads
 * client graphics settings, so every player in a room settles the family in the exact same meadow.
 */
import type { SliceStep } from '../../../core/sliced'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { spaceBaseTop } from '../../architecture/baseFootprint'
import { curveParam } from '../../curveParam'
import type { plantClearance } from '../plantClearance'
import { SEA_LEVEL, type TerrainData } from '../../terrain/generate'
import { glacialFieldPhases, sampleGlacialField, type GlacialFieldPhases } from '../../terrain/glacialFields'
import { hash2 } from '../../terrain/noise'

/** Minimum edge-to-edge clearance (m) from secondary architectures (launch ramps, overlooks, kickers). */
export const YETI_ARCH_CLEAR = 160
/** Minimum edge-to-edge clearance (m) from the world's main monument. */
export const YETI_MONUMENT_CLEAR = 140
/** Minimum edge-to-edge clearance (m) from a Glacial space base so it stays respectfully across the meadow. */
export const YETI_BASE_MIN_EDGE = 110
/** Center-to-center distance band (m) for a space base visible across the open meadow on a curved planet. */
export const YETI_BASE_MIN_DIST = 230
export const YETI_BASE_MAX_DIST = 680

const DEG = 180 / Math.PI
const SECTORS = 16
const SECTOR_COS = Float64Array.from({ length: SECTORS }, (_, k) => Math.cos((k / SECTORS) * Math.PI * 2))
const SECTOR_SIN = Float64Array.from({ length: SECTORS }, (_, k) => Math.sin((k / SECTORS) * Math.PI * 2))
const RING_RADII = [235, 265, 295, 325, 355, 385, 415, 450] as const
const RING_STEPS = 36

export interface StructureClearance {
  /** Edge-to-edge distance to the nearest secondary architecture (launch ramp, overlook, etc.), metres. */
  archEdge: number
  /** Edge-to-edge distance to the world monument, metres. */
  monumentEdge: number
}

export interface CurvedSightline {
  dist: number
  targetDeg: number
  skylineDeg: number
  marginDeg: number
}

export interface SpaceBaseVista {
  x: number
  z: number
  dist: number
  edgeGap: number
  dirX: number
  dirZ: number
  marginDeg: number
  targetDeg: number
}

export interface MeadowVista {
  h: number
  /** Share of nearby meadow points (14..44 m) with gentle slope (< ~10 deg), 0..1. */
  openness: number
  /** Highest ground rise above `h` within 44 m (m). */
  nearRise45: number
  /** Highest ground rise above `h` at 75 m (m). */
  nearWall75: number
  /** Average glacial snow coverage across the meadow patch, 0..1. */
  snow: number
  /** Unit direction toward the broadest majestic distant mountain range backdrop. */
  mtnDirX: number
  mtnDirZ: number
  /** Curved angular elevation (deg) of the dominant distant mountain range. */
  mtnMassifDeg: number
  /** Count of 16 distant sectors rising grandly (> 8 deg) above the horizon. */
  mtnBreadth: number
  /** Best distant Glacial space base cleanly visible above the curved horizon across the meadow. */
  spaceBase?: SpaceBaseVista
  /** Angular separation (deg) between the distant space base and the mountain backdrop (or central volcano). */
  harmonySepDeg: number
  /** Composite site quality score (higher is better). */
  score: number
}

function apart(size: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = wrapDelta(ax, bx, size), dz = wrapDelta(az, bz, size)
  return Math.hypot(dx, dz)
}

/** Shipped planet curvature bend factor 1 / (2 R), matching `arrivalView.ts`. */
export function worldCurveBend(size: number): number {
  return size > 0 ? (curveParam.def.default * Math.sqrt(Math.PI)) / size : 0
}

/** Edge-to-edge clearance from all secondary architectures and the world monument. */
export function yetiStructureClearance(
  data: Pick<TerrainData, 'size' | 'architectures' | 'monument'>,
  x: number,
  z: number,
): StructureClearance {
  let archEdge = Infinity
  for (const a of data.architectures ?? []) {
    const edge = apart(data.size, x, z, a.x, a.z) - a.radius * a.scale
    if (edge < archEdge) archEdge = edge
  }
  const mon = data.monument
  const monumentEdge = mon ? apart(data.size, x, z, mon.x, mon.z) - mon.radius : Infinity
  return { archEdge, monumentEdge }
}

/** True when `(x, z)` keeps generous clearance from every jump ramp, architecture, and monument. */
export function yetiStructuresClear(
  data: Pick<TerrainData, 'size' | 'architectures' | 'monument'>,
  x: number,
  z: number,
  archClear = YETI_ARCH_CLEAR,
  monumentClear = YETI_MONUMENT_CLEAR,
): boolean {
  const { archEdge, monumentEdge } = yetiStructureClearance(data, x, z)
  return archEdge >= archClear && monumentEdge >= monumentClear
}

/** Curved-planet sightline test from eye `(ex, ey, ez)` to target top `(tx, ty, tz)`. */
export function curvedSightline(
  land: (x: number, z: number) => number,
  size: number,
  ex: number,
  ey: number,
  ez: number,
  tx: number,
  ty: number,
  tz: number,
  bodyRadius: number,
): CurvedSightline {
  const bend = worldCurveBend(size)
  const dx = wrapDelta(ex, tx, size), dz = wrapDelta(ez, tz, size)
  const dist = Math.hypot(dx, dz)
  const ux = dist > 1e-6 ? dx / dist : 1, uz = dist > 1e-6 ? dz / dist : 0
  const effD = Math.max(20, dist - bodyRadius * 0.35)
  const targetDeg = Math.atan2(ty - effD * effD * bend - ey, effD) * DEG
  let skylineDeg = -90
  const maxS = Math.max(12, dist - bodyRadius * 0.8)
  for (let s = 12; s < maxS; s += Math.max(6, s * 0.06)) {
    const gy = Math.max(SEA_LEVEL, land(ex + ux * s, ez + uz * s))
    const ang = Math.atan2(gy - s * s * bend - ey, s) * DEG
    if (ang > skylineDeg) skylineDeg = ang
  }
  return { dist, targetDeg, skylineDeg, marginDeg: targetDeg - skylineDeg }
}

function meadowGround(land: (x: number, z: number) => number, x: number, z: number, h = land(x, z)) {
  let flat = 0, total = 0, nearRise45 = 0, nearWall75 = 0, dry28 = 0
  for (let k = 0; k < SECTORS; k++) {
    const ca = SECTOR_COS[k], sa = SECTOR_SIN[k]
    for (const r of [14, 28, 44]) {
      total++
      const gy = land(x + ca * r, z + sa * r)
      const surface = gy > SEA_LEVEL ? gy : SEA_LEVEL
      const dy = surface - h
      if (dy > nearRise45) nearRise45 = dy
      if (r === 28 && gy > SEA_LEVEL + 0.8) dry28++
      // On Glacial the frozen sea is an open flat ice sheet, so gentle snow and ice both keep the vista wide open.
      if (Math.abs(dy) < 0.18 * r) flat++
    }
    const dy75 = land(x + ca * 75, z + sa * 75) - h
    if (dy75 > nearWall75) nearWall75 = dy75
  }
  const openness = dry28 < 10 ? (flat / total) * 0.5 : flat / total
  return { h, openness, nearRise45, nearWall75 }
}

/** Evaluate whether `(x, z)` offers an open snowy meadow framed by mountains and a distant space base. */
export function evaluateMeadowVista(
  data: TerrainData,
  land: (x: number, z: number) => number,
  x: number,
  z: number,
  phases: GlacialFieldPhases = glacialFieldPhases(data.seed),
  ground = meadowGround(land, x, z),
): MeadowVista {
  const { size } = data
  const { h, openness, nearRise45, nearWall75 } = ground
  const bend = worldCurveBend(size)
  const eyeY = h + 2.5

  const snow = (
    sampleGlacialField(x, z, size, phases) * 2
    + sampleGlacialField(x + 24, z, size, phases)
    + sampleGlacialField(x - 24, z, size, phases)
    + sampleGlacialField(x, z + 24, size, phases)
    + sampleGlacialField(x, z - 24, size, phases)
  ) / 6

  // Measure distant mountain range silhouette (180..600 m) across 16 sectors.
  const sectorPeak = new Float64Array(SECTORS)
  let mtnBreadth = 0
  for (let k = 0; k < SECTORS; k++) {
    const ca = SECTOR_COS[k], sa = SECTOR_SIN[k]
    let peak = -90
    for (const r of [180, 260, 360, 480, 600]) {
      const gy = land(x + ca * r, z + sa * r)
      const ang = Math.atan2(gy - r * r * bend - eyeY, r) * DEG
      if (ang > peak) peak = ang
    }
    sectorPeak[k] = peak
    if (peak >= 8) mtnBreadth++
  }
  let bestK = 0, mtnMassifDeg = -90
  for (let k = 0; k < SECTORS; k++) {
    const prev = sectorPeak[(k + SECTORS - 1) & (SECTORS - 1)]
    const next = sectorPeak[(k + 1) & (SECTORS - 1)]
    const massif = 0.5 * sectorPeak[k] + 0.25 * prev + 0.25 * next
    if (massif > mtnMassifDeg) { mtnMassifDeg = massif; bestK = k }
  }
  const mtnDirX = SECTOR_COS[bestK], mtnDirZ = SECTOR_SIN[bestK]

  // Check central mountain (volcano) direction as well for panoramic harmony.
  const v = data.layout.volcano
  const vdx = wrapDelta(x, v.x, size), vdz = wrapDelta(z, v.z, size)
  const vd = Math.hypot(vdx, vdz)
  const vDirX = vd > 1e-6 ? vdx / vd : mtnDirX, vDirZ = vd > 1e-6 ? vdz / vd : mtnDirZ
  const vAng = vd > 100 ? Math.atan2(v.height - vd * vd * bend - eyeY, vd) * DEG : -90

  // Evaluate distant Glacial space bases visible across the open meadow.
  let spaceBase: SpaceBaseVista | undefined
  let bestBaseScore = -Infinity
  let harmonySepDeg = 180
  for (const b of data.spaceBases ?? []) {
    const dist = apart(size, x, z, b.x, b.z)
    const outer = Math.max(b.footprintRadius, b.gradeRadius ?? 0)
    const edgeGap = dist - outer
    if (dist < YETI_BASE_MIN_DIST || dist > YETI_BASE_MAX_DIST || edgeGap < YETI_BASE_MIN_EDGE) continue
    const top = spaceBaseTop(b)
    const vis = curvedSightline(land, size, x, eyeY, z, b.x, top, b.z, b.footprintRadius)
    if (vis.marginDeg < 0.8) continue
    const bdx = wrapDelta(x, b.x, size), bdz = wrapDelta(z, b.z, size)
    const dirX = bdx / dist, dirZ = bdz / dist
    const sepMtn = Math.acos(Math.max(-1, Math.min(1, dirX * mtnDirX + dirZ * mtnDirZ))) * DEG
    const sepVolc = vAng >= 8 ? Math.acos(Math.max(-1, Math.min(1, dirX * vDirX + dirZ * vDirZ))) * DEG : 180
    const sep = Math.min(sepMtn, sepVolc)
    // Prefer crisp silhouette, respectful meadow distance (~340 m), and panoramic framing with the mountains.
    const baseScore = Math.min(2.4, vis.marginDeg / 2.2)
      + Math.max(0, 1.0 - Math.abs(dist - 340) / 220)
      + (sep <= 95 ? 1.5 * (1 - sep / 110) : 0)
    if (baseScore > bestBaseScore) {
      bestBaseScore = baseScore
      harmonySepDeg = sep
      spaceBase = { x: b.x, z: b.z, dist, edgeGap, dirX, dirZ, marginDeg: vis.marginDeg, targetDeg: vis.targetDeg }
    }
  }

  const cliffPenalty = Math.max(0, nearRise45 - 5) * 0.22
    + Math.max(0, nearWall75 - 45) * 0.04
  const mountainScore = Math.min(2.6, Math.max(0, mtnMassifDeg / 12)) + Math.min(1.0, mtnBreadth / 6)
  const baseBonus = spaceBase
    ? 4.6 + Math.min(1.8, Math.max(0, (spaceBase.marginDeg - 0.8) / 2.5))
      + Math.max(0, 1.0 - Math.abs(spaceBase.dist - 320) / 220)
      + (harmonySepDeg <= 105 ? 2.0 * Math.max(0, 1 - harmonySepDeg / 115) : 0)
    : 0
  const uplandBonus = Math.min(0.6, Math.max(0, (h - (SEA_LEVEL + 2.5)) / 10) * 0.6)
  // Yetis belong on bright white glacial snow fields, never on bare brown lunar rock.
  const snowScore = snow >= 0.85 ? 5.0 + snow : snow * 1.5

  const score = openness * 2.8 + snowScore + mountainScore + baseBonus + uplandBonus - cliffPenalty
  return {
    h, openness, nearRise45, nearWall75, snow,
    mtnDirX, mtnDirZ, mtnMassifDeg, mtnBreadth,
    spaceBase, harmonySepDeg, score,
  }
}

export interface VistaSiteCandidate {
  x: number
  z: number
  score: number
  kind: 'open' | 'bowl' | 'cave'
}

/**
 * Collect and score open-meadow Glacial Yeti home candidates across the planet and around any
 * Glacial space bases, enforcing generous clearance from launch ramps, architectures, and monuments.
 */
export function* yetiMeadowSteps(
  data: TerrainData,
  land: (x: number, z: number) => number,
  roadDist: (x: number, z: number) => number,
  pad: { x: number; z: number },
  seed: number,
  trunks?: ReturnType<typeof plantClearance>,
  free?: (x: number, z: number, radius: number) => boolean,
): Generator<SliceStep, VistaSiteCandidate[]> {
  const { size } = data, half = size / 2
  const phases = glacialFieldPhases(data.seed)
  const luck = (k: number, stream: number) => hash2(k, stream, seed) / 4294967296
  const out: VistaSiteCandidate[] = []

  const consider = (x: number, z: number, tie: number) => {
    const wx = wrapCoord(x, size), wz = wrapCoord(z, size)
    const h = land(wx, wz)
    if (!(h > SEA_LEVEL + 3.5)) return
    if (!yetiStructuresClear(data, wx, wz)) return
    // Reject enclosed ground before surveying the distant skyline.
    const ground = meadowGround(land, wx, wz, h)
    if (ground.openness < 0.78 || ground.nearRise45 > 12) return
    const vista = evaluateMeadowVista(data, land, wx, wz, phases, ground)
    // Prefer open treeless snowy meadows with actual < 7 deg flat camp aprons clear of rocks/obstacles
    // so both the camp clearing (radius 11 m + 14.5 m obstacle apron) and the 10-walker round fit cleanly.
    let clearingScore = 0
    {
      let openSpots = 0
      // Eight clear spots already earn the full bonus.
      for (let dx = -30; dx <= 30 && openSpots < 8; dx += 15) {
        for (let dz = -30; dz <= 30 && openSpots < 8; dz += 15) {
          if (dx * dx + dz * dz > 34 * 34) continue
          const sx = wx + dx, sz = wz + dz
          const sh = dx || dz ? land(sx, sz) : h
          if (!(sh > SEA_LEVEL + 1.2)) continue
          const gx = 2 * Math.max(Math.abs(land(sx + 0.5, sz) - sh), Math.abs(land(sx - 0.5, sz) - sh))
          const gz = 2 * Math.max(Math.abs(land(sx, sz + 0.5) - sh), Math.abs(land(sx, sz - 0.5) - sh))
          if (gx * gx + gz * gz >= 0.115 * 0.115) continue
          if (Math.abs(land(sx + 8, sz) - sh) > 0.9 || Math.abs(land(sx - 8, sz) - sh) > 0.9
            || Math.abs(land(sx, sz + 8) - sh) > 0.9 || Math.abs(land(sx, sz - 8) - sh) > 0.9) continue
          if (!yetiStructuresClear(data, sx, sz)) continue
          if ((!trunks || trunks.circle(sx, sz, 11.5)) && (!free || free(sx, sz, 14.5))) openSpots++
        }
      }
      if (openSpots === 0) clearingScore = -24
      else if (openSpots < 3) clearingScore = -4
      else clearingScore = Math.min(2.4, openSpots * 0.3)
    }
    const seen = 1 - Math.min(1, Math.max(0, (roadDist(wx, wz) - 30) / 80))
    const walk = apart(size, wx, wz, pad.x, pad.z)
    const reachPref = 1 - Math.min(1, Math.abs(walk - 420) / 700)
    out.push({
      x: wx,
      z: wz,
      kind: 'open',
      score: vista.score + clearingScore + 0.35 * seen + 0.3 * reachPref + 0.05 * tie,
    })
  }

  // 1. Radial open-meadow rings around each Glacial space base so prime meadow vistas are never missed by grid phase.
  let idx = 0
  for (const b of data.spaceBases ?? []) {
    const minR = Math.max(YETI_BASE_MIN_DIST, Math.max(b.footprintRadius, b.gradeRadius ?? 0) + YETI_BASE_MIN_EDGE)
    for (const r of RING_RADII) {
      if (r < minR) continue
      for (let k = 0; k < RING_STEPS; k++) {
        if (k % 16 === 0) yield
        const a = (k / RING_STEPS) * Math.PI * 2
        consider(b.x + Math.cos(a) * r, b.z + Math.sin(a) * r, luck(idx++, 11))
      }
    }
  }

  // 2. Planet-wide open-meadow grid so worlds without space bases (or with coastal bases) still get the grandest meadow + mountain vista.
  const patch = 36, cells = Math.max(4, Math.floor(size / patch))
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const k = j * cells + i
      if (k % 32 === 0) yield
      const x = -half + (i + 0.2 + 0.6 * luck(k, 12)) * patch
      const z = -half + (j + 0.2 + 0.6 * luck(k, 13)) * patch
      consider(x, z, luck(k, 14))
    }
  }

  return out
}

/**
 * Score a candidate camp `(hearth, approach)` bearing for vista quality when a player approaches
 * along `-approach` (looking from `parking` toward `hearth` and beyond).
 *
 * Returns `-Infinity` if the hearth or extended approach corridor violates structure clearance.
 */
export function scoreCampVista(
  data: TerrainData,
  land: (x: number, z: number) => number,
  hearth: { x: number; y: number; z: number },
  approach: { x: number; z: number },
): number {
  const { size } = data
  // Enforce generous ramp/monument exclusion at the hearth AND along the 60 m approach corridor (#1275, #1276).
  if (!yetiStructuresClear(data, hearth.x, hearth.z)) return -Infinity
  for (const d of [20, 40, 60]) {
    if (!yetiStructuresClear(data, hearth.x + d * approach.x, hearth.z + d * approach.z, YETI_ARCH_CLEAR - 20, YETI_MONUMENT_CLEAR - 20)) {
      return -Infinity
    }
  }

  const bend = worldCurveBend(size)
  const eyeY = hearth.y + 2.5
  // Player arrives on the `+approach` side and looks along `view = -approach` toward the hearth and backdrop.
  const vx = -approach.x, vz = -approach.z

  // 1. Open, drivable approach meadow out to 56 m (+approach) so the player can drive in smoothly (#1275).
  let approachScore = 0
  for (const d of [24, 36, 48, 58]) {
    const px = hearth.x + d * approach.x, pz = hearth.z + d * approach.z
    const gy = land(px, pz)
    if (!Number.isFinite(gy) || gy <= SEA_LEVEL + 0.8) { approachScore -= 2.5; continue }
    const slope = Math.abs(gy - hearth.y) / d
    approachScore += slope < 0.14 ? 0.5 : slope < 0.24 ? 0.1 : -1.5
  }

  // 2. Reject/penalize a cramped sheer ice cliff slammed directly behind the camp (18..56 m along `view`).
  let backCliffPenalty = 0
  for (const d of [22, 34, 46, 58]) {
    const rise = land(hearth.x + d * vx, hearth.z + d * vz) - hearth.y
    if (rise > 10) backCliffPenalty += (rise - 10) * 0.16
  }

  // 3. Majestic distant mountain range framed behind the camp (160..600 m within +-35 deg of `view`).
  let mtnScore = 0
  for (const turnDeg of [-28, -14, 0, 14, 28]) {
    const rad = turnDeg / DEG
    const c = Math.cos(rad), s = Math.sin(rad)
    const rx = vx * c - vz * s, rz = vx * s + vz * c
    let peak = -90
    for (const r of [180, 260, 360, 480, 600]) {
      const gy = land(hearth.x + rx * r, hearth.z + rz * r)
      const ang = Math.atan2(gy - r * r * bend - eyeY, r) * DEG
      if (ang > peak) peak = ang
    }
    const w = turnDeg === 0 ? 0.34 : Math.abs(turnDeg) === 14 ? 0.22 : 0.11
    mtnScore += w * Math.min(3.0, Math.max(0, peak / 10))
  }

  // 4. Distant Glacial space base framed harmoniously across the open meadow in the forward panoramic vista!
  // Ideal composition: space base sits 18..48 deg off the center view ray (visible in frame beside the camp &
  // mountain range without colliding right behind the campfire).
  let baseScore = 0
  for (const b of data.spaceBases ?? []) {
    const dist = apart(size, hearth.x, hearth.z, b.x, b.z)
    const outer = Math.max(b.footprintRadius, b.gradeRadius ?? 0)
    if (dist < YETI_BASE_MIN_DIST || dist > YETI_BASE_MAX_DIST || dist - outer < YETI_BASE_MIN_EDGE) continue
    const vis = curvedSightline(land, size, hearth.x, eyeY, hearth.z, b.x, spaceBaseTop(b), b.z, b.footprintRadius)
    if (vis.marginDeg < 0.8) continue
    const bdx = wrapDelta(hearth.x, b.x, size) / dist, bdz = wrapDelta(hearth.z, b.z, size) / dist
    const offDeg = Math.acos(Math.max(-1, Math.min(1, vx * bdx + vz * bdz))) * DEG
    let framing = 0
    if (offDeg <= 55) {
      // Peak score at ~26 deg off-center (clean wide-screen + approach framing alongside the mountains).
      framing = 2.6 - Math.abs(offDeg - 26) * 0.035
    } else if (offDeg <= 90) {
      framing = 0.8 * (1 - (offDeg - 55) / 35)
    }
    const candidateBaseScore = framing * Math.min(1.4, 0.6 + vis.marginDeg / 4)
    if (candidateBaseScore > baseScore) baseScore = candidateBaseScore
  }

  return approachScore + mtnScore + baseScore - backCliffPenalty
}
