/**
 * Open-meadow vista scoring and structure exclusion for the Glacial Yeti colony (#1276).
 *
 * Pure deterministic math on the generated terrain and world-scoped defaults only: never reads
 * client graphics settings, so every player in a room settles the family in the exact same meadow.
 */
import { drain, type SliceStep } from '../../../core/sliced'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { spaceBaseTop } from '../../architecture/baseFootprint'
import type { HeightSampler } from '../../terrain/sampler'
import { curveParam } from '../../curveParam'

import { SEA_LEVEL, type TerrainData } from '../../terrain/generate'
import { glacialFieldPhases, sampleGlacialField, type GlacialFieldPhases } from '../../terrain/glacialFields'


/** Metres between the flood's nodes: wide enough to be quick, narrow enough to find a pass. */
const FLOOD_STEP = 8

// Nymlineth's public landmark and bearing from #1276. Its ground height
// is read from the terrain. Plant density must never choose its address.
export const publicYetiMeadow = (seed: number) => seed === 526290
  ? { x: -580.5, z: -199.4774941164094, outX: 0, outZ: -1 } : undefined

/** The steepest a vehicle is asked to climb to reach a home, rise over run. */
export const DRIVE_SLOPE = .5
/** What can be driven to from the pad: a node per FLOOD_STEP metres, 1 where a vehicle can get, with the ground it was asked of and the pad's own node. */
export interface Reach { n: number; step: number; half: number; ground: Float32Array; pad: number; open: Uint8Array }

/** The ground a vehicle or a bear meets: the land, or the top of the frozen sea, whichever is higher. */
export const iceOrLand = (h: number) => h > SEA_LEVEL ? h : SEA_LEVEL

export function drivableReach(data: TerrainData, sampler: HeightSampler): Reach {
  return drain(drivableReachSteps(data, sampler))
}

export function* drivableReachSteps(data: TerrainData, sampler: HeightSampler): Generator<SliceStep, Reach> {
  const half = data.size / 2, n = Math.max(8, Math.floor(data.size / FLOOD_STEP)), step = data.size / n
  const ground = new Float32Array(n * n), start = data.layout.spawns[0] ?? { x: 0, z: 0 }
  for (let j = 0; j < n; j++) {
    if (j && j % 16 === 0) yield
    for (let i = 0; i < n; i++) ground[j * n + i] = iceOrLand(sampler.heightAt(-half + (i + .5) * step, -half + (j + .5) * step))
  }
  const pad = reachNode({ n, step, half }, data.size, start.x, start.z)
  return { n, step, half, ground, pad, open: yield* floodSteps(ground, n, step, pad) }
}

/** Every node that can be driven to from `from`, or as many as it takes to find `to`. */
export function* floodSteps(ground: Float32Array, n: number, step: number, from: number, to = -1): Generator<SliceStep, Uint8Array> {
  const open = new Uint8Array(n * n), queue = new Int32Array(n * n), most = DRIVE_SLOPE * step
  let head = 0, tail = 0
  queue[tail++] = from
  open[from] = 1
  while (head < tail && !(to >= 0 && open[to])) {
    if (head % 4096 === 0) yield
    const k = queue[head++], i = k % n, j = (k - i) / n
    // The world wraps, so a node on one edge neighbours the one on the other.
    for (let d = 0; d < 4; d++) {
      const ni = (i + (d === 0 ? 1 : d === 1 ? n - 1 : 0)) % n, nj = (j + (d === 2 ? 1 : d === 3 ? n - 1 : 0)) % n
      const m = nj * n + ni
      if (open[m] || Math.abs(ground[m] - ground[k]) > most) continue
      open[m] = 1
      queue[tail++] = m
    }
  }
  return open
}

/** The flood's node a place stands on. */
export function reachNode(reach: Pick<Reach, 'n' | 'step' | 'half'>, size: number, x: number, z: number): number {
  const i = Math.min(reach.n - 1, Math.max(0, Math.floor((wrapCoord(x, size) + reach.half) / reach.step)))
  const j = Math.min(reach.n - 1, Math.max(0, Math.floor((wrapCoord(z, size) + reach.half) / reach.step)))
  return j * reach.n + i
}

export function reachable(reach: Reach, size: number, x: number, z: number): boolean {
  return reach.open[reachNode(reach, size, x, z)] === 1
}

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

export function scoreCampVista(
  data: TerrainData,
  land: (x: number, z: number) => number,
  hearth: { x: number; y: number; z: number },
  approach: { x: number; z: number },
): number {
  const { size } = data
  // Enforce generous ramp/monument exclusion at the hearth AND along the 60 m approach corridor (#1275, #1276).
  if (!yetiStructuresClear(data, hearth.x, hearth.z)) return -Infinity
  for (const d of [12, 24, 40, 52, 60]) {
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

  // The vehicle and the camera are behind the fire. A spire visible from the
  // fire can disappear below the curved horizon before the driver sees it.
  let baseScore = 0
  for (const b of data.spaceBases ?? []) {
    const dist = apart(size, hearth.x, hearth.z, b.x, b.z)
    if (dist - Math.max(b.footprintRadius, b.gradeRadius ?? 0) < YETI_BASE_MIN_EDGE) return -Infinity
    if (dist > YETI_BASE_MAX_DIST) continue
    let both = Infinity
    for (const back of [52, 72]) {
      const x = hearth.x - vx * back, z = hearth.z - vz * back
      const dx = wrapDelta(x, b.x, size), dz = wrapDelta(z, b.z, size)
      const off = Math.abs(Math.atan2(dx * vz - dz * vx, dx * vx + dz * vz)) * DEG
      const eye = Math.max(hearth.y, land(x, z)) + (back === 72 ? 8 : 3)
      const sight = curvedSightline(land, size, x, eye, z, b.x, spaceBaseTop(b), b.z, b.footprintRadius)
      const visible = Math.min(sight.marginDeg, sight.targetDeg + 3)
      const framing = Math.max(0, 1 - Math.abs(off - 13) / 35)
      both = Math.min(both, framing * Math.max(0, Math.min(4, visible)))
    }
    baseScore = Math.max(baseScore, both * 8)
  }
  return approachScore + mtnScore + baseScore - backCliffPenalty
}
