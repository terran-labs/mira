/**
 * Core biome-agnostic underwater lake-floor scenery and beaver lodge/dam system (#762).
 *
 * Populates clear freshwater lakes with:
 * - Fallen weathered cedar/pine trunks with flared driftwood root balls and broken branch stubs
 *   across shallow benches (including sunlit half-submerged turtle basking logs) and deep basins.
 * - A woven stick-and-mud beaver dam and domed shoreline lodge with a recessed dark underwater
 *   plunge-tunnel entrance.
 * - Subtle GPU-animated rising spring bubble streams near the lodge tunnel and fallen-log vents.
 *
 * Exports deterministic `FreshwaterHabitatAnchors` (`beaverLodges`, `beaverLodge`, `sunkenLogs`)
 * consumed directly by `worldFauna` so swimming beavers, river otters, and basking pond turtles
 * inhabit the real world structures.
 *
 * Budget discipline:
 * - Zero shipped textures or binary assets (pure procedural geometry + TSL material).
 * - One shared timber material (`woodMat`) for fallen logs and beaver lodge/dam (1 opaque shader).
 * - At most 2 opaque draws + 1 lightweight bubble stream draw per lake.
 * - Mobile uses `leanFog = 'fx'`, `castShadow = false`, and lower-poly smooth welded meshes.
 * - Accepts arbitrary `LakeBasinDescriptor[]` so multi-lake worlds plug in directly.
 */
import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import {
  attribute, color, cos, float, Fn, fwidth, mix, normalWorld, positionGeometry, positionLocal, positionWorld, sin,
  smoothstep as nodeSmoothstep, time, vec3,
} from 'three/tsl'
import type { System } from '../../core/Game'
import { drain, type SliceStep } from '../../core/sliced'
import { resolvedQualityProfile } from '../../core/quality'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { addPoolHeadlightDiffuse } from '../../vehicles/effects/poolLight'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { fastNoise3 } from '../../core/shaderF16'
import { wrapDelta } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { freezeMatrix } from '../staticMatrix'
import {
  type BeaverLodgeAnchor,
  type FreshwaterHabitatAnchors,
  type SunkenLogAnchor,
  type Vec3XYZ,
} from '../creatures/worldFauna/lakeHabitat'
import { swimHome } from '../creatures/worldFauna/speciesSmall'
import type { TerrainData } from './generate'
import { sameValue, type GroundTiles } from './groundTiles'
import { sierraBasinFrame } from './glacialBasinFrame'
import { builtOn, keepPlants, laidOnceSteps, madeGround, roadCame } from './madeGround'
import { hash2, smoothstep, subSeed } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'
import type { HeightSampler } from './sampler'
import { alpineRevision, isLandlocked } from './settings'
import { shoreBoulderSteps } from './shoreBoulderLayout'
import { waterBodiesOf } from '../water/waterBody'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { isFreshwaterWorld } from './worldTraits'

export interface LakeBasinDescriptor {
  readonly centre: { readonly x: number; readonly z: number }
  readonly outline?: readonly { readonly x: number; readonly z: number }[]
  readonly radius: number
  readonly waterY: number
  readonly inlet?: { readonly x: number; readonly z: number; readonly flowX: number; readonly flowZ: number }
  readonly padKeepOut?: { readonly x: number; readonly z: number; readonly radius: number }
  readonly nearFocus?: { readonly x: number; readonly z: number }
}

export type LakeLogKind = 'otterPlay' | 'halfSubmerged' | 'shallow' | 'deep'

export interface LakeFloorLog {
  readonly kind: LakeLogKind
  readonly start: Vec3XYZ
  readonly end: Vec3XYZ
  readonly radius: number
  readonly length: number
  readonly roll: number
  readonly tint: number
  readonly waterY: number
  readonly anchor: SunkenLogAnchor
}

export interface LakeFloorBeaverLodge {
  readonly anchor: BeaverLodgeAnchor
  readonly waterY: number
  readonly domeHeight: number
  readonly outX: number
  readonly outZ: number
  readonly damRadius: number
}

export interface LakeBubbleVent {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly waterY: number
  readonly seed: number
}

export interface LakeFloorObstacle {
  readonly x: number
  readonly z: number
  readonly radius: number
  readonly topY: number
}

export interface LakeFloorLayout {
  readonly waterY: number
  readonly logs: readonly LakeFloorLog[]
  readonly lodges: readonly LakeFloorBeaverLodge[]
  readonly bubbles: readonly LakeBubbleVent[]
  readonly habitat: FreshwaterHabitatAnchors
}

export interface LakeFloorStats {
  readonly active: boolean
  readonly logs: number
  readonly halfSubmergedLogs: number
  readonly lodges: number
  readonly bubbles: number
  readonly draws: number
  readonly triangles: number
}

const TAU = Math.PI * 2
const unit = (bits: number): number => (bits >>> 0) / 4294967296
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

/** Resolve freshwater lake basins from terrain data (single glacial basin on rev 1; multi-lake waterBodies on rev >= 2). */
export function resolveLakeBasins(data: TerrainData): readonly LakeBasinDescriptor[] {
  if (data.settings.dry > 0) return []
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'geology:lake-floor-scenery')) return []
  if (!isFreshwaterWorld(data) || alpineRevision(data.settings) < 1) return []
  if (alpineRevision(data.settings) >= 2 && isLandlocked(data.settings)) {
    const pad = data.layout.spawns[0]
    const padKeepOut = pad ? { x: pad.x, z: pad.z, radius: 42 } : undefined
    const raw: Array<{ x: number; z: number; radius: number; waterY: number; primary: boolean }> = []
    for (const lake of data.inlandLakes ?? []) {
      raw.push({ x: lake.x, z: lake.z, radius: lake.radius, waterY: lake.surface, primary: lake.primary })
    }
    // Sort primary first, then largest secondary lakes so pad-side lake is always basin 0.
    raw.sort((a, b) => (a.primary === b.primary ? b.radius - a.radius : a.primary ? -1 : 1))
    // Supplement with any large freshwater lake/tarn waterBody not already covered by inlandLakes.
    const bodies = waterBodiesOf(data, -80, 1)
    for (const b of bodies) {
      if (b.salinity > 0.05 || (b.kind !== 'lake' && b.kind !== 'tarn')) continue
      if (!b.center || !b.radius || b.radius < 36) continue
      const bx = b.center.x, bz = b.center.z, br = b.radius
      const dup = raw.some(r => {
        const dx = wrapDelta(r.x, bx, data.size), dz = wrapDelta(r.z, bz, data.size)
        return dx * dx + dz * dz < 42 * 42
      })
      if (!dup) raw.push({ x: bx, z: bz, radius: br, waterY: b.elevation, primary: false })
    }
    const kept = raw.slice(0, 4)
    return kept.map((lk, idx) => {
      let nearFocus: { x: number; z: number } = { x: lk.x, z: lk.z }
      if (idx === 0 && pad) {
        const dx = wrapDelta(lk.x, pad.x, data.size)
        const dz = wrapDelta(lk.z, pad.z, data.size)
        const d = Math.hypot(dx, dz) || 1
        const reach = Math.min(lk.radius * 0.72, d * 0.55)
        nearFocus = { x: lk.x + (dx / d) * reach, z: lk.z + (dz / d) * reach }
      }
      return {
        centre: { x: lk.x, z: lk.z },
        radius: lk.radius,
        waterY: lk.waterY,
        padKeepOut,
        nearFocus,
      }
    })
  }
  const frame = sierraBasinFrame(data)
  return [{
    centre: frame.lake.centre,
    outline: frame.lake.outline,
    radius: frame.lake.radius,
    waterY: 0,
    inlet: frame.inlet,
    padKeepOut: { x: frame.pad.x, z: frame.pad.z, radius: frame.pad.keepOut + 12 },
    nearFocus: frame.origin,
  }]
}

function insideKeepOut(x: number, z: number, basin: LakeBasinDescriptor, extra = 0): boolean {
  const pad = basin.padKeepOut
  if (!pad) return false
  const dx = x - pad.x, dz = z - pad.z
  const r = pad.radius + extra
  return dx * dx + dz * dz < r * r
}

function distSq2(ax: number, az: number, bx: number, bz: number): number {
  const dx = ax - bx, dz = az - bz
  return dx * dx + dz * dz
}

type Land = (x: number, z: number) => number

/** Metres from a lodge's middle: its own radius, how far its dam reaches to each side. */
const LODGE_RADIUS = 2.15, DAM_HALF = 5.6

/**
 * The ground a lodge at (x, z) facing the lake along `out` stands on, or null where it cannot stand: a
 * bank at the waterline with water deepening in front of it. `deep`: metres of water it needs at its
 * tunnel, beyond it and further out.
 */
function lodgeGround(land: Land, waterY: number, x: number, z: number, outX: number, outZ: number, deep: readonly [number, number, number]) {
  const h = land(x, z)
  if (!Number.isFinite(h) || h < waterY - 0.35 || h > waterY + 0.38) return null
  // Lakeward water must deepen cleanly for the underwater plunge-tunnel entrance and swim exit.
  const [ent, exit, far] = [0.65, 3.4, 5.8].map(d => land(x + outX * (LODGE_RADIUS + d), z + outZ * (LODGE_RADIUS + d)))
  if (!(ent < waterY - deep[0] && exit < waterY - deep[1] && far < waterY - deep[2])) return null
  // Back side should stay gently grounded (shallow bank or shore, not a vertical cliff or deep channel).
  const back = land(x - outX * 2.8, z - outZ * 2.8)
  if (!Number.isFinite(back) || back < waterY - 0.1 || back > waterY + 2.8) return null
  // Check both dam wing tips sit in shallow water or shoreline (not hanging over an abyss).
  const sideX = -outZ, sideZ = outX
  const wingL = land(x - sideX * 5.2 + outX * 1.1, z - sideZ * 5.2 + outZ * 1.1)
  const wingR = land(x + sideX * 5.2 + outX * 1.1, z + sideZ * 5.2 + outZ * 1.1)
  if (wingL < waterY - 2.6 || wingR < waterY - 2.6) return null
  return { h, ent, back }
}
/** Shallower valley lakes (3.5..6 m deep) can slope gently at the shore: the least a lodge's tunnel takes. */
const SHALLOW_LODGE = [0.42, 0.62, 0.78] as const

function findBeaverLodge(
  data: TerrainData,
  land: (x: number, z: number) => number,
  basin: LakeBasinDescriptor,
  preferredSwim: { x: number; z: number } | undefined,
  lake: number,
  clearOf?: (x: number, z: number, minGap: number) => boolean,
): LakeFloorBeaverLodge | undefined {
  const waterY = basin.waterY
  const focus = preferredSwim ?? basin.inlet ?? basin.nearFocus ?? basin.centre

  const runSearch = (deep: readonly [number, number, number]) => {
    let best: {
      x: number; z: number
      outX: number; outZ: number
      score: number
    } | undefined

    const evaluateCandidate = (cx: number, cz: number, outX: number, outZ: number, focusPenalty: number) => {
      if (insideKeepOut(cx, cz, basin, 6)) return
      if (clearOf && !clearOf(cx, cz, LODGE_RADIUS + 1.8)) return
      const ground = lodgeGround(land, waterY, cx, cz, outX, outZ, deep)
      if (!ground) return
      // Keep clear of the immediate inlet centerline if present so the arrival sightline stays open.
      let inletBonus = 0
      if (basin.inlet) {
        const id = Math.hypot(cx - basin.inlet.x, cz - basin.inlet.z)
        if (id < 9) return
        inletBonus = -Math.abs(id - 26) * 0.08
      }
      const idealH = waterY + 0.08
      const slopeBack = Math.abs(ground.back - ground.h)
      const score =
        -Math.abs(ground.h - idealH) * 5.0
        - slopeBack * 1.2
        - Math.abs(ground.ent - (waterY - 1.15)) * 1.8
        - focusPenalty
        + inletBonus
      if (!best || score > best.score) {
        best = { x: cx, z: cz, outX, outZ, score }
      }
    }

    if (preferredSwim || basin.inlet) {
      // Primary radial shore search around the swimming beaver's cove (`focus`), extending past
      // `basin.radius` so circular or multi-lake basins without an explicit outline always hit shore.
      const maxReach = Math.max(40, basin.radius + 14)
      for (let ai = 0; ai < 48; ai++) {
        const a = (ai / 48) * TAU
        const dx = Math.cos(a), dz = Math.sin(a)
        for (let d = 5; d <= maxReach; d += d < 40 ? 1.0 : 2.0) {
          const x = focus.x + dx * d
          const z = focus.z + dz * d
          const h = land(x, z)
          if (h >= waterY - 0.32 && h <= waterY + 0.36) {
            evaluateCandidate(x, z, -dx, -dz, d * 0.14)
            break
          }
        }
      }
    } else {
      // Multi-lake organic contour scan: radiate from lake centre outward to find every cove shoreline,
      // preferring coves near `nearFocus` (pad-facing side on primary lake).
      const maxReach = Math.max(40, basin.radius + 22)
      for (let ai = 0; ai < 64; ai++) {
        const a = (ai / 64) * TAU
        const dx = Math.cos(a), dz = Math.sin(a)
        for (let d = 6; d <= maxReach; d += 1.25) {
          const x = basin.centre.x + dx * d
          const z = basin.centre.z + dz * d
          const h = land(x, z)
          if (h >= waterY - 0.32 && h <= waterY + 0.36) {
            const dFocus = Math.hypot(x - focus.x, z - focus.z)
            evaluateCandidate(x, z, -dx, -dz, dFocus * 0.06)
            break
          }
        }
      }
    }

    // Fallback sweep along the basin outline if the radial search missed.
    if (!best && basin.outline && basin.outline.length >= 8) {
      for (let i = 0; i < basin.outline.length; i++) {
        const pt = basin.outline[i]
        const tox = basin.centre.x - pt.x, toz = basin.centre.z - pt.z
        const len = Math.hypot(tox, toz) || 1
        const ox = tox / len, oz = toz / len
        const dFocus = Math.hypot(pt.x - focus.x, pt.z - focus.z)
        evaluateCandidate(pt.x, pt.z, ox, oz, dFocus * 0.05)
      }
    }
    return best
  }

  let best = runSearch([0.65, 0.95, 1.15])
  if (!best && !preferredSwim && !basin.inlet) best = runSearch(SHALLOW_LODGE)
  // Keep lint happy on unused data param when custom basins are passed directly.
  void data
  return best && lodgeOn(land, waterY, best.x, best.z, best.outX, best.outZ, lake)
}

/** A lodge and its dam at (lx, lz) in one of the lakes, facing it along `out`, at the heights the ground there gives it. */
function lodgeOn(land: Land, waterY: number, lx: number, lz: number, outX: number, outZ: number, lake: number | undefined): LakeFloorBeaverLodge {
  const ly = Math.max(waterY + 0.04, land(lx, lz))
  const sideX = -outZ, sideZ = outX
  const entX = lx + outX * (LODGE_RADIUS + 0.65)
  const entZ = lz + outZ * (LODGE_RADIUS + 0.65)
  const entFloor = land(entX, entZ)
  const entY = Number.isFinite(entFloor)
    ? clamp(entFloor + 0.34, waterY - 1.45, waterY - 0.45)
    : waterY - 0.85
  const exitX = lx + outX * (LODGE_RADIUS + 3.4)
  const exitZ = lz + outZ * (LODGE_RADIUS + 3.4)
  const interior: Vec3XYZ = {
    x: lx + outX * 0.28,
    y: Math.min(entY, waterY - 0.62),
    z: lz + outZ * 0.28,
  }
  // Curved dam line anchored beside the lodge and sweeping across the shallow cove flank.
  const damA: Vec3XYZ = {
    x: lx - sideX * DAM_HALF + outX * 0.8,
    y: waterY + 0.08,
    z: lz - sideZ * DAM_HALF + outZ * 0.8,
  }
  const damB: Vec3XYZ = {
    x: lx + sideX * DAM_HALF + outX * 1.4,
    y: waterY + 0.08,
    z: lz + sideZ * DAM_HALF + outZ * 1.4,
  }

  return {
    anchor: {
      lodgeCenter: { x: lx, y: ly, z: lz },
      lodgeRadius: LODGE_RADIUS,
      damLine: [damA, damB],
      underwaterEntrance: { x: entX, y: entY, z: entZ },
      lodgeInterior: interior,
      surfaceExit: { x: exitX, y: waterY, z: exitZ },
      lake,
    },
    waterY,
    domeHeight: 1.48,
    outX,
    outZ,
    damRadius: DAM_HALF,
  }
}

/**
 * Deterministic lake-floor scenery layout across one or more freshwater basins:
 * - 1 inhabited beaver lodge + woven stick dam per basin
 * - 1 hero otter-play sunken log (index 0 in `sunkenLogs`, deep bench with wide clearance)
 * - 3 to 4 sunlit half-submerged shoreline logs with exact `baskSpot` perches for pond turtles
 * - 6 to 8 shallow/mid underwater logs + 10 to 12 deep drop-off logs
 * - 5 gentle rising spring bubble vents (lodge plunge tunnel + near/mid logs)
 *
 * In a world somebody has shaped it is laid once, on the ground as it was made, and what that ground
 * still holds stands (madeGround.ts): each place depends on the ones before it, so laid afresh a hollow
 * dug on one shore turned over the logs of the whole lake, and sent its beavers and otters home.
 */
export function buildLakeFloorLayout(data: TerrainData, sampler: HeightSampler, basins?: readonly LakeBasinDescriptor[]): LakeFloorLayout {
  return drain(lakeFloorLayoutSteps(data, sampler, basins))
}

/** `buildLakeFloorLayout`, the shore's boulders and then one lake at a time (#866). */
function* lakeFloorLayoutSteps(data: TerrainData, sampler: HeightSampler, basins?: readonly LakeBasinDescriptor[]): Generator<SliceStep, LakeFloorLayout> {
  if (basins) return yield* layLakeFloor(data, sampler, basins)
  const laid = yield* originalLakeFloor(sampler)
  keepPlants(data, 'lake logs', laid.logs.map(middle), log => log.radius)
  keepPlants(data, 'beaver lodges', laid.lodges.map(l => l.anchor.lodgeCenter), () => LODGE_RADIUS)
  return data.made ? standingFloor(sampler, laid) : laid
}

/** The lodges that shaped the original herds' routes, even if a stroke removed one. */
export function* originalLakeFloor(sampler: HeightSampler) {
  const ground = madeGround(sampler), made = ground.data
  return yield* laidOnceSteps(sampler, 'lake floor', () => layLakeFloor(made, ground, resolveLakeBasins(made)))
}

/** The middle of a log, and how far it reaches from there. */
const middle = ({ start, end, length }: LakeFloorLog) => ({ x: (start.x + end.x) * 0.5, z: (start.z + end.z) * 0.5, radius: length * 0.5 })

/** Whether the bed holds a log: its ground at the start, the middle and the end. */
function rests(kind: LakeLogKind, waterY: number, start: number, mid: number, end: number): boolean {
  if (!Number.isFinite(start + mid + end)) return false
  // Check mid-span does not bridge high over air or burrow deep underground.
  const bow = Math.abs((start + end) * 0.5 - mid)
  // Butt end rests on dry/damp shoreline, crown slides gently into clear water.
  if (kind === 'halfSubmerged') return bow <= 0.65 && start >= waterY + 0.04 && start <= waterY + 0.55 && end <= waterY - 0.55 && end >= waterY - 4.2
  return bow <= 0.85 && Math.abs(start - end) <= 2.4 && waterY - Math.max(start, end) >= 0.85
}

/** A perch for a turtle: how far over the water its top may be. */
const PERCH_LOW = 0.09, PERCH_HIGH = 0.36

/** The made world's lake floor as shaped ground now holds it. What it no longer holds is gone; nothing else moves. */
function standingFloor(now: HeightSampler, laid: LakeFloorLayout): LakeFloorLayout {
  const made = madeGround(now)
  const land: Land = (x, z) => now.heightAt(x, z), was: Land = (x, z) => made.heightAt(x, z)
  const logs: LakeFloorLog[] = [], lodges: LakeFloorBeaverLodge[] = [], bubbles: LakeBubbleVent[] = []
  for (const log of laid.logs) {
    const { start, end, waterY, kind } = log
    const { x: mx, z: mz, radius } = middle(log)
    if (roadCame(now, mx, mz, ROAD_FLAT_HALF + radius) || builtOn(now.data, mx, mz, radius)) continue
    const hStart = land(start.x, start.z), hMid = land(mx, mz), hEnd = land(end.x, end.z)
    const riseStart = hStart - was(start.x, start.z), riseEnd = hEnd - was(end.x, end.z)
    const moved = riseStart !== 0 || riseEnd !== 0
    if ((moved || hMid !== was(mx, mz)) && !rests(kind, waterY, hStart, hMid, hEnd)) continue
    let { baskSpot, baskYaw } = log.anchor
    if (baskSpot) {
      // The perch rides its log, and is one only while a turtle can still slide off it into the lake.
      const span = Math.hypot(end.x - start.x, end.z - start.z), t = Math.hypot(baskSpot.x - start.x, baskSpot.z - start.z) / span
      const gx = baskSpot.x + ((end.x - start.x) / span) * 4.5, gz = baskSpot.z + ((end.z - start.z) / span) * 4.5
      const y = baskSpot.y + riseStart + (riseEnd - riseStart) * t, glide = land(gx, gz)
      if ((moved && !(y >= waterY + PERCH_LOW && y <= waterY + PERCH_HIGH)) || (glide !== was(gx, gz) && glide >= waterY - 0.45)) baskSpot = baskYaw = undefined
      else if (moved) baskSpot = { ...baskSpot, y }
    }
    if (!moved && baskSpot === log.anchor.baskSpot) { logs.push(log); continue }
    const a = { ...start, y: start.y + riseStart }, b = { ...end, y: end.y + riseEnd }
    logs.push({
      ...log, start: a, end: b, length: Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z),
      anchor: { start: a, end: b, radius: log.radius, lake: log.anchor.lake, ...(baskSpot ? { baskSpot, baskYaw } : {}) },
    })
  }
  for (const lodge of laid.lodges) {
    const { x, z } = lodge.anchor.lodgeCenter, { waterY, outX, outZ } = lodge
    if (roadCame(now, x, z, ROAD_FLAT_HALF + DAM_HALF) || builtOn(now.data, x, z, LODGE_RADIUS) || !lodgeGround(land, waterY, x, z, outX, outZ, SHALLOW_LODGE)) continue
    lodges.push(lodgeOn(land, waterY, x, z, outX, outZ, lodge.anchor.lake))
  }
  for (const vent of laid.bubbles) {
    const bed = land(vent.x, vent.z), rise = bed - was(vent.x, vent.z)
    if (rise === 0) bubbles.push(vent)
    else if (bed < vent.waterY - 0.4) bubbles.push({ ...vent, y: vent.y + rise })
  }
  return floorOf(laid.waterY, logs, lodges, bubbles)
}

/** A lake floor with what its animals live by. `beaverLodge` is the one in the animals' own lake. */
function floorOf(waterY: number, logs: LakeFloorLog[], lodges: LakeFloorBeaverLodge[], bubbles: LakeBubbleVent[]): LakeFloorLayout {
  const beaverLodges: BeaverLodgeAnchor[] = lodges.map(l => l.anchor)
  return { waterY, logs, lodges, bubbles, habitat: { waterY, beaverLodge: beaverLodges.find(l => !l.lake), beaverLodges, sunkenLogs: logs.map(l => l.anchor) } }
}

function* layLakeFloor(data: TerrainData, sampler: HeightSampler, basins: readonly LakeBasinDescriptor[]): Generator<SliceStep, LakeFloorLayout> {
  if (!basins.length) {
    return { waterY: 0, logs: [], lodges: [], bubbles: [], habitat: {} }
  }

  const land: Land = (x, z) => sampler.heightAt(x, z)
  const seedBase = subSeed(data.seed, 7621)
  const allLogs: LakeFloorLog[] = []
  const allLodges: LakeFloorBeaverLodge[] = []
  const allBubbles: LakeBubbleVent[] = []
  const primaryWaterY = basins[0].waterY

  const isRev1Glacial = isFreshwaterWorld(data) && alpineRevision(data.settings) === 1 && !isLandlocked(data.settings)
  const defaultFrame = isRev1Glacial ? sierraBasinFrame(data) : undefined
  const defaultSwim = defaultFrame ? swimHome(land, defaultFrame) : undefined
  const isMultiLake = basins.length > 1 || (alpineRevision(data.settings) >= 2 && isLandlocked(data.settings))
  const shoreBoulders = isMultiLake
    ? (yield* shoreBoulderSteps(data, sampler)).filter(s => s.kind === 0 && s.radius >= 0.65)
    : []
  let globalOtterPlaced = false

  for (let bi = 0; bi < basins.length; bi++) {
    yield
    const basin = basins[bi]
    const waterY = basin.waterY
    const bSeed = subSeed(seedBase, bi * 97 + 11)
    const placed: Array<{ x: number; z: number; r: number }> = []
    for (let i = 0; i < shoreBoulders.length; i++) {
      const sb = shoreBoulders[i]
      if (distSq2(sb.x, sb.z, basin.centre.x, basin.centre.z) <= (basin.radius + 26) ** 2) {
        placed.push({ x: sb.x, z: sb.z, r: sb.radius + 0.6 })
      }
    }
    const farEnough = (x: number, z: number, minGap: number): boolean => {
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]
        const gap = p.r + minGap
        if (distSq2(x, z, p.x, p.z) < gap * gap) return false
      }
      return true
    }

    // 1. Beaver lodge & woven stick dam on a calm shallow cove edge.
    // On multi-lake worlds, keep at most 2 lodges (primary lake + largest secondary lake) to stay <= 4 draws.
    const wantLodge = !isMultiLake || bi === 0 || (allLodges.length < 2 && basin.radius >= 60)
    const lodge = wantLodge
      ? findBeaverLodge(data, land, basin, bi === 0 ? defaultSwim : undefined, bi, isMultiLake ? farEnough : undefined)
      : undefined
    if (lodge) {
      allLodges.push(lodge)
      placed.push({ x: lodge.anchor.lodgeCenter.x, z: lodge.anchor.lodgeCenter.z, r: 9.5 })
      // Subtle bubble stream rising right outside the dark underwater plunge tunnel mouth.
      const ent = lodge.anchor.underwaterEntrance
      const bx = ent.x + lodge.outX * 0.45
      const bz = ent.z + lodge.outZ * 0.45
      const bFloor = land(bx, bz)
      if (Number.isFinite(bFloor) && bFloor < waterY - 0.4) {
        allBubbles.push({ x: bx, y: bFloor + 0.08, z: bz, waterY, seed: bSeed ^ 0x411 })
      }
    }

    const basinLogs: LakeFloorLog[] = []
    const tryAddLog = (
      kind: LakeLogKind,
      sx: number, sy: number, sz: number,
      ex: number, ey: number, ez: number,
      radius: number,
      roll: number,
      tint: number,
      baskSpot?: Vec3XYZ,
      baskYaw?: number,
    ): LakeFloorLog => {
      const length = Math.hypot(ex - sx, ey - sy, ez - sz)
      const anchor: SunkenLogAnchor = {
        start: { x: sx, y: sy, z: sz },
        end: { x: ex, y: ey, z: ez },
        radius,
        lake: bi,
        ...(baskSpot ? { baskSpot, baskYaw } : {}),
      }
      const log: LakeFloorLog = { kind, start: anchor.start, end: anchor.end, radius, length, roll, tint, waterY, anchor }
      basinLogs.push(log)
      placed.push({ x: (sx + ex) * 0.5, z: (sz + ez) * 0.5, r: length * 0.5 + 3.2 })
      return log
    }

    const focus = basin.inlet ?? basin.nearFocus ?? basin.centre

    // 2. Hero Otter Play Log (placed first, so the otters' home is the first log of their lake with clear deep water).
    let otterLogPlaced = isMultiLake && globalOtterPlaced
    const toCentreX = basin.centre.x - focus.x
    const toCentreZ = basin.centre.z - focus.z
    const toCentreLen = Math.hypot(toCentreX, toCentreZ)
    const lakeDirX = toCentreLen > 1 ? toCentreX / toCentreLen : 0
    const lakeDirZ = toCentreLen > 1 ? toCentreZ / toCentreLen : -1
    const lakeSideX = -lakeDirZ, lakeSideZ = lakeDirX
    const otterClearR = isMultiLake && basin.radius <= 90 ? 4.5 : 6.8
    const otterMinDepth = isMultiLake && basin.radius <= 90 ? 1.25 : 1.55
    const otterClearDepth = isMultiLake && basin.radius <= 90 ? 0.85 : 1.15
    for (let tries = 0; tries < 360 && !otterLogPlaced; tries++) {
      const r0 = unit(hash2(tries, 1, bSeed))
      const r1 = unit(hash2(tries, 2, bSeed))
      const r2 = unit(hash2(tries, 3, bSeed))
      const r3 = unit(hash2(tries, 4, bSeed))
      let cx: number, cz: number
      if (tries < 180) {
        // First half: favor clear lakeward shelves out from the near shore / inlet.
        const forward = Math.min(18, basin.radius * 0.22) + r0 * Math.min(58, basin.radius * 0.55)
        const lateral = (r1 - 0.5) * Math.min(72, basin.radius * 0.7)
        cx = focus.x + lakeDirX * forward + lakeSideX * lateral
        cz = focus.z + lakeDirZ * forward + lakeSideZ * lateral
      } else {
        // Broad fallback across the entire basin.
        const ang = r0 * TAU
        const dist = (0.12 + 0.72 * Math.sqrt(r1)) * basin.radius
        cx = basin.centre.x + Math.cos(ang) * dist
        cz = basin.centre.z + Math.sin(ang) * dist
      }
      if (insideKeepOut(cx, cz, basin, 6)) continue
      if (!farEnough(cx, cz, 7)) continue
      const bed = land(cx, cz)
      const depth = waterY - bed
      const maxOtterDepth = tries < 180 ? 5.8 : 9.5
      if (depth < otterMinDepth || depth > maxOtterDepth) continue
      // Verify surrounding water stays deep enough for corkscrew figure-8 loops.
      let clearDeep = true
      for (let k = 0; k < 8; k++) {
        const ka = (k / 8) * TAU
        if (!(land(cx + Math.cos(ka) * otterClearR, cz + Math.sin(ka) * otterClearR) < waterY - otterClearDepth)) {
          clearDeep = false
          break
        }
      }
      if (!clearDeep) continue
      const yaw = r2 * Math.PI
      const halfL = 3.2 + r3 * 0.9
      const dx = Math.cos(yaw) * halfL, dz = Math.sin(yaw) * halfL
      const radius = 0.34 + 0.08 * unit(hash2(tries, 5, bSeed))
      const hA = land(cx - dx, cz - dz)
      const hB = land(cx + dx, cz + dz)
      const hMid = land(cx, cz)
      if (waterY - hA < otterClearDepth || waterY - hB < otterClearDepth) continue
      if (Math.abs(hA - hB) > 2.2 || Math.abs((hA + hB) * 0.5 - hMid) > 0.85) continue
      const sy = hA + radius * 0.65
      const ey = hB + radius * 0.65
      tryAddLog('otterPlay', cx - dx, sy, cz - dz, cx + dx, ey, cz + dz, radius, r0 * TAU, 0.45 + 0.35 * r1)
      allBubbles.push({ x: cx + dx * 0.2, y: hMid + 0.1, z: cz + dz * 0.2, waterY, seed: bSeed ^ 0x521 })
      otterLogPlaced = true
      globalOtterPlaced = true
    }

    // 3. Sunlit Half-Submerged Shoreline Basking Logs (3 to 4 on primary/rev-1 lake, 1 to 2 on secondary lakes).
    let halfCount = 0
    const targetHalf = isMultiLake ? (bi === 0 ? 3 : 2) : 4
    // Sample shoreline candidates around the near shore first, then around the wider lake outline.
    const shoreCandidates: Array<{ x: number; z: number; outX: number; outZ: number }> = []
    for (let ai = 0; ai < 64; ai++) {
      const a = (ai / 64) * TAU
      const dx = Math.cos(a), dz = Math.sin(a)
      const useFocus = !isMultiLake && ai % 2 === 0
      const originX = useFocus ? focus.x : basin.centre.x
      const originZ = useFocus ? focus.z : basin.centre.z
      const maxR = useFocus ? 75 : basin.radius + 22
      for (let d = 8; d <= maxR; d += 1.75) {
        const x = originX + dx * d, z = originZ + dz * d
        const h = land(x, z)
        if (h >= waterY + 0.08 && h <= waterY + 0.42) {
          const w1 = land(x - dx * 2.5, z - dz * 2.5)
          if (w1 < waterY - 0.22) {
            shoreCandidates.push({ x, z, outX: -dx, outZ: -dz })
            break
          }
        }
      }
    }
    if (basin.outline) {
      for (let i = 0; i < basin.outline.length; i += 2) {
        const pt = basin.outline[i]
        const tx = basin.centre.x - pt.x, tz = basin.centre.z - pt.z
        const len = Math.hypot(tx, tz) || 1
        shoreCandidates.push({ x: pt.x, z: pt.z, outX: tx / len, outZ: tz / len })
      }
    }
    // Prioritize candidates closer to the opening near-shore cove so basking turtles and half-sunken
    // logs are immediately discoverable right along the main shore.
    shoreCandidates.sort((a, b) => distSq2(a.x, a.z, focus.x, focus.z) - distSq2(b.x, b.z, focus.x, focus.z))

    for (let ci = 0; ci < shoreCandidates.length && halfCount < targetHalf; ci++) {
      const c = shoreCandidates[ci]
      if (insideKeepOut(c.x, c.z, basin, 6)) continue
      if (!farEnough(c.x, c.z, 9.5)) continue
      const r0 = unit(hash2(ci, 17, bSeed))
      const r1 = unit(hash2(ci, 19, bSeed))
      const skew = (r0 - 0.5) * 0.72
      const cs = Math.cos(skew), sn = Math.sin(skew)
      const dirX = c.outX * cs - c.outZ * sn
      const dirZ = c.outX * sn + c.outZ * cs
      const length = 6.2 + r1 * 2.8
      const radius = 0.28 + 0.11 * unit(hash2(ci, 23, bSeed))
      const sx = c.x - dirX * 1.1
      const sz = c.z - dirZ * 1.1
      const ex = sx + dirX * length
      const ez = sz + dirZ * length
      const hStart = land(sx, sz)
      const hEnd = land(ex, ez)
      if (!rests('halfSubmerged', waterY, hStart, land((sx + ex) * 0.5, (sz + ez) * 0.5), hEnd)) continue
      const sy = hStart + radius * 0.55
      const ey = hEnd + radius * 0.62
      // Find a warm sunlit perch point along the upper exposed wood.
      let baskSpot: Vec3XYZ | undefined
      let baskYaw: number | undefined
      for (const t of [0.22, 0.28, 0.34, 0.40, 0.16]) {
        const bx = sx + (ex - sx) * t
        const bz = sz + (ez - sz) * t
        const by = sy + (ey - sy) * t + radius + 0.02
        if (by >= waterY + PERCH_LOW && by <= waterY + PERCH_HIGH) {
          // Verify open shallow water 4.5 m lakeward for turtle glide.
          const gx = bx + c.outX * 4.5, gz = bz + c.outZ * 4.5
          if (land(gx, gz) < waterY - 0.45) {
            baskSpot = { x: bx, y: by, z: bz }
            baskYaw = Math.atan2(-(ez - sz), ex - sx)
            break
          }
        }
      }
      if (halfCount === 0 && !baskSpot) continue
      tryAddLog('halfSubmerged', sx, sy, sz, ex, ey, ez, radius, r0 * TAU, 0.65 + 0.3 * r1, baskSpot, baskYaw)
      halfCount++
    }

    // 4. Shallow-to-Mid Underwater Fallen Logs (depth 1.2..5.5 m) & Deep Drop-Off Logs (depth 5.0..18.0 m).
    const shallowTarget = isMultiLake ? (bi === 0 ? 4 : 2) : 8
    const deepTarget = isMultiLake ? (bi === 0 ? 3 : 2) : 11
    const maxBubbles = isMultiLake ? 6 : 5
    const bands: ReadonlyArray<{ kind: LakeLogKind; dMin: number; dMax: number; target: number; nearBias: boolean; salt: number }> = [
      { kind: 'shallow', dMin: 1.2, dMax: 5.5, target: shallowTarget, nearBias: true, salt: 101 },
      { kind: 'deep', dMin: 5.0, dMax: isMultiLake ? 19.5 : 15.2, target: deepTarget, nearBias: false, salt: 211 },
    ]
    for (const band of bands) {
      let count = 0
      for (let tries = 0; tries < 280 && count < band.target; tries++) {
        const r0 = unit(hash2(tries, band.salt, bSeed))
        const r1 = unit(hash2(tries, band.salt + 1, bSeed))
        const r2 = unit(hash2(tries, band.salt + 2, bSeed))
        const r3 = unit(hash2(tries, band.salt + 3, bSeed))
        const ang = r0 * TAU
        const span = band.nearBias ? Math.min(basin.radius * 0.72, 110) : basin.radius * 0.92
        const dist = Math.sqrt(r1) * span
        const originX = band.nearBias && !isMultiLake && tries < 120 ? focus.x : basin.centre.x
        const originZ = band.nearBias && !isMultiLake && tries < 120 ? focus.z : basin.centre.z
        const cx = originX + Math.cos(ang) * dist
        const cz = originZ + Math.sin(ang) * dist
        if (insideKeepOut(cx, cz, basin, 4)) continue
        if (!farEnough(cx, cz, band.kind === 'shallow' ? 8.5 : 11.5)) continue
        const hMid = land(cx, cz)
        const depth = waterY - hMid
        if (depth < band.dMin || depth > band.dMax) continue
        const yaw = r2 * TAU
        const halfL = (band.kind === 'shallow' ? 2.8 : 3.4) + r3 * 2.1
        const dx = Math.cos(yaw) * halfL, dz = Math.sin(yaw) * halfL
        const sx = cx - dx, sz = cz - dz
        const ex = cx + dx, ez = cz + dz
        const hStart = land(sx, sz)
        const hEnd = land(ex, ez)
        if (!Number.isFinite(hStart) || !Number.isFinite(hEnd)) continue
        if (waterY - hStart < band.dMin * 0.75 || waterY - hEnd < band.dMin * 0.75) continue
        if (Math.abs(hStart - hEnd) > 2.4) continue
        if (Math.abs((hStart + hEnd) * 0.5 - hMid) > 0.75) continue
        const radius = (band.kind === 'shallow' ? 0.25 : 0.30) + 0.14 * unit(hash2(tries, band.salt + 4, bSeed))
        const sy = hStart + radius * 0.62
        const ey = hEnd + radius * 0.62
        tryAddLog(band.kind, sx, sy, sz, ex, ey, ez, radius, r0 * TAU, 0.30 + 0.45 * r3)
        if (allBubbles.length < maxBubbles && band.kind === 'shallow' && depth >= 1.8 && depth <= 4.8) {
          allBubbles.push({ x: cx, y: hMid + 0.1, z: cz, waterY, seed: bSeed ^ (0x700 + tries * 13) })
        }
        count++
      }
    }

    for (let i = 0; i < basinLogs.length; i++) allLogs.push(basinLogs[i])
  }

  return floorOf(primaryWaterY, allLogs, allLodges, allBubbles)
}

interface BuilderBuffers {
  pos: number[]
  col: number[]
  index: number[]
}

/**
 * Append a smoothly welded curved tapered tube (log, root finger, branch stub, or woven beaver stick)
 * into indexed vertex arrays with bark undulation, optional chewed pale tips, and subtle top/bottom AO.
 */
function appendWeldedTube(
  buf: BuilderBuffers,
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  r0: number, r1: number,
  rings: number, segs: number,
  bowAmp: number, bowPhase: number,
  barkColor: readonly [number, number, number],
  tipColor: readonly [number, number, number],
  mossTop: number,
  gnarl: number,
  capStart = true,
  capEnd = true,
): void {
  const dx = p1x - p0x, dy = p1y - p0y, dz = p1z - p0z
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-4) return
  const ax = dx / len, ay = dy / len, az = dz / len
  // Orthonormal frame (u, v) perpendicular to axis a.
  let ux = 0, uy = 1, uz = 0
  if (Math.abs(ay) > 0.92) { ux = 1; uy = 0; uz = 0 }
  let vx = ay * uz - az * uy
  let vy = az * ux - ax * uz
  let vz = ax * uy - ay * ux
  const vLen = Math.hypot(vx, vy, vz) || 1
  vx /= vLen; vy /= vLen; vz /= vLen
  ux = vy * az - vz * ay
  uy = vz * ax - vx * az
  uz = vx * ay - vy * ax

  const base = buf.pos.length / 3
  const bowCos = Math.cos(bowPhase), bowSin = Math.sin(bowPhase)
  for (let ri = 0; ri <= rings; ri++) {
    const t = ri / rings
    const bow = Math.sin(t * Math.PI) * bowAmp * len
    const cx = p0x + dx * t + (ux * bowCos + vx * bowSin) * bow
    const cy = p0y + dy * t + (uy * bowCos + vy * bowSin) * bow
    const cz = p0z + dz * t + (uz * bowCos + vz * bowSin) * bow
    const rBase = r0 + (r1 - r0) * t
    const endCapBlend = Math.max(smoothstep(0.84, 1.0, t), 1 - smoothstep(0.0, 0.12, t))
    for (let si = 0; si < segs; si++) {
      const th = (si / segs) * TAU
      const ct = Math.cos(th), st = Math.sin(th)
      const fluting = 1 + gnarl * (
        0.55 * Math.sin(th * 5 + t * 5.2 + bowPhase)
        + 0.45 * Math.cos(th * 3 - t * 7.4 + bowPhase * 1.7)
      )
      const rad = rBase * fluting
      const nx = ux * ct + vx * st
      const ny = uy * ct + vy * st
      const nz = uz * ct + vz * st
      buf.pos.push(cx + nx * rad, cy + ny * rad, cz + nz * rad)
      // Vertical AO + mossy upper crest + pale snapped/chewed tips (calibrated for sky.exposure = 0.2).
      const topW = smoothstep(-0.22, 0.78, ny)
      const shade = 0.62 + 0.38 * topW
      const mW = mossTop * smoothstep(0.24, 0.84, ny) * (1 - endCapBlend)
      let cr = barkColor[0] * shade * (1 - mW) + 0.28 * mW
      let cg = barkColor[1] * shade * (1 - mW) + 0.50 * mW
      let cb = barkColor[2] * shade * (1 - mW) + 0.22 * mW
      if (endCapBlend > 0.01) {
        const tb = endCapBlend * (t > 0.5 ? 0.84 : 0.42)
        cr = cr + (tipColor[0] - cr) * tb
        cg = cg + (tipColor[1] - cg) * tb
        cb = cb + (tipColor[2] - cb) * tb
      }
      buf.col.push(cr, cg, cb)
    }
  }
  for (let ri = 0; ri < rings; ri++) {
    const rA = base + ri * segs
    const rB = base + (ri + 1) * segs
    for (let si = 0; si < segs; si++) {
      const sn = (si + 1) % segs
      buf.index.push(rA + si, rA + sn, rB + sn)
      buf.index.push(rA + si, rB + sn, rB + si)
    }
  }
  if (capStart) {
    const cIdx = buf.pos.length / 3
    buf.pos.push(p0x - ax * r0 * 0.22, p0y - ay * r0 * 0.22, p0z - az * r0 * 0.22)
    buf.col.push(tipColor[0] * 0.75, tipColor[1] * 0.72, tipColor[2] * 0.68)
    for (let si = 0; si < segs; si++) {
      buf.index.push(cIdx, base + ((si + 1) % segs), base + si)
    }
  }
  if (capEnd) {
    const cIdx = buf.pos.length / 3
    const lastRing = base + rings * segs
    buf.pos.push(p1x + ax * r1 * 0.32, p1y + ay * r1 * 0.32, p1z + az * r1 * 0.32)
    buf.col.push(tipColor[0], tipColor[1], tipColor[2])
    for (let si = 0; si < segs; si++) {
      buf.index.push(cIdx, lastRing + si, lastRing + ((si + 1) % segs))
    }
  }
}

/** Canonical fallen-log dimensions (m) so instanced scale stays nearly isotropic (~0.75..1.35x) with zero stretched roots or stubs. */
const LOG_BASE_LENGTH = 7.0
const LOG_BASE_RADIUS = 0.34

/**
 * Smoothly welded fallen cedar/pine trunk in true metre proportions (`x` in `-3.5..+3.5 m`,
 * nominal radius `0.34 m`) with organic gnarled driftwood root-ball fingers at the butt end
 * and realistic short broken branch stubs.
 */
export function buildFallenLogGeometry(mobile: boolean): THREE.BufferGeometry {
  const buf: BuilderBuffers = { pos: [], col: [], index: [] }
  const rings = mobile ? 10 : 16
  const segs = mobile ? 8 : 12
  const halfL = LOG_BASE_LENGTH * 0.5
  const R = LOG_BASE_RADIUS
  const bark: [number, number, number] = [0.56, 0.43, 0.30]
  const heartwood: [number, number, number] = [0.84, 0.69, 0.48]

  // Main gently curved, tapered cedar trunk (-3.5 m butt -> +3.5 m snapped crown).
  appendWeldedTube(
    buf,
    -halfL, 0, 0,
    halfL, 0, 0,
    R * 1.24, R * 0.66,
    rings, segs,
    0.024, 0.9,
    bark, heartwood,
    0, 0.085, // The trunk's moss follows the water and the bark in the timber shader.
    true, true,
  )

  // Gnarled driftwood root-ball fingers radiating organically from the butt end (-3.5 m).
  const roots = mobile ? 5 : 6
  const rRings = mobile ? 3 : 4
  const rSegs = mobile ? 5 : 6
  for (let i = 0; i < roots; i++) {
    const a = (i / roots) * TAU + 0.35
    const spread = R * (1.75 + (i % 2) * 0.55)
    const back = -halfL - R * (1.1 + (i % 3) * 0.45)
    const startY = Math.sin(a) * R * 0.72
    const startZ = Math.cos(a) * R * 0.72
    const endY = Math.sin(a + 0.22) * spread
    const endZ = Math.cos(a + 0.22) * spread
    appendWeldedTube(
      buf,
      -halfL + R * 0.45, startY, startZ,
      back, endY, endZ,
      R * 0.46, R * 0.13,
      rRings, rSegs,
      0.14, a + 1.1,
      [0.48, 0.37, 0.25],
      [0.74, 0.62, 0.44],
      0.38, 0.08,
      false, true,
    )
  }

  // Natural short broken pine branch stubs jutting along the trunk (true metre lengths, never stretched).
  const stubs: ReadonlyArray<readonly [number, number, number, number]> = [
    [-1.15, 0.62, 0.36, 0.62],
    [0.85, 2.48, 0.32, 0.54],
    [2.10, 4.35, 0.26, 0.46],
  ]
  const stubCount = mobile ? 2 : 3
  for (let i = 0; i < stubCount; i++) {
    const [ux, ang, along, reach] = stubs[i]
    const sy = Math.sin(ang) * R * 0.55
    const sz = Math.cos(ang) * R * 0.55
    const ey = Math.sin(ang) * (R * 0.55 + reach)
    const ez = Math.cos(ang) * (R * 0.55 + reach)
    appendWeldedTube(
      buf,
      ux, sy, sz,
      ux + along, ey, ez,
      R * 0.34, R * 0.12,
      3, mobile ? 5 : 6,
      0.08, ang,
      bark, heartwood,
      0.28, 0.06,
      false, true,
    )
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(buf.col, 3))
  g.setIndex(buf.index)
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

/**
 * Append a smoothly welded organic dome / mound (lodge mud-moss core or dam spine) with a deep
 * buried skirt so it sits cleanly grounded on sloping lakebeds.
 */
function appendEarthDome(
  buf: BuilderBuffers,
  cx: number, cy: number, cz: number,
  rx: number, ry: number, rz: number,
  skirtDepth: number,
  rings: number, segs: number,
  seed: number,
): void {
  const base = buf.pos.length / 3
  for (let ri = 0; ri <= rings; ri++) {
    const f = ri / rings
    // f=0 is buried skirt bottom, f=0.22 is waterline collar, f=1 is crown apex.
    let yOff: number, radFrac: number
    if (f < 0.22) {
      const u = f / 0.22
      yOff = -skirtDepth * (1 - u)
      radFrac = 1.08 - 0.08 * u
    } else {
      const u = (f - 0.22) / 0.78
      const th = u * Math.PI * 0.5
      yOff = Math.sin(th) * ry
      radFrac = Math.cos(th)
    }
    for (let si = 0; si < segs; si++) {
      const ph = (si / segs) * TAU
      const lump = 1 + 0.08 * Math.sin(ph * 3 + seed) + 0.05 * Math.cos(ph * 5 - f * 4 + seed)
      const px = cx + Math.cos(ph) * rx * radFrac * lump
      const pz = cz + Math.sin(ph) * rz * radFrac * lump
      const py = cy + yOff
      buf.pos.push(px, py, pz)
      const top = smoothstep(0.18, 0.92, f)
      const mudR = 0.34 + 0.04 * top
      const mudG = 0.27 + 0.20 * top
      const mudB = 0.20 + 0.05 * top
      buf.col.push(mudR, mudG, mudB)
    }
  }
  for (let ri = 0; ri < rings; ri++) {
    const rA = base + ri * segs
    const rB = base + (ri + 1) * segs
    for (let si = 0; si < segs; si++) {
      const sn = (si + 1) % segs
      buf.index.push(rA + si, rA + sn, rB + sn)
      buf.index.push(rA + si, rB + sn, rB + si)
    }
  }
}

/**
 * Build the complete woven stick beaver lodge, curved stick-and-mud dam, and dark recessed
 * underwater plunge-tunnel arch into ONE merged local-space `BufferGeometry` centered at
 * `lodge.anchor.lodgeCenter`.
 */
export function buildBeaverLodgeGeometry(
  lodge: LakeFloorBeaverLodge,
  sampler: HeightSampler,
  mobile: boolean,
): THREE.BufferGeometry {
  const buf: BuilderBuffers = { pos: [], col: [], index: [] }
  const { anchor, domeHeight, outX, outZ, waterY } = lodge
  const ox = anchor.lodgeCenter.x
  const oy = anchor.lodgeCenter.y
  const oz = anchor.lodgeCenter.z
  const R = anchor.lodgeRadius
  const sideX = -outZ, sideZ = outX
  const seed = Math.round(ox * 13 + oz * 29) & 0xffff

  // 1. Grounded mud-and-moss lodge earth core (full dome with deep buried skirt so zero hollow gaps show).
  appendEarthDome(
    buf, 0, waterY - oy - 0.08, 0,
    R * 0.94, domeHeight * 0.94, R * 0.94,
    1.55,
    mobile ? 6 : 9, mobile ? 10 : 14,
    seed,
  )

  // 2. Recessed dark underwater plunge-tunnel entrance arch facing `underwaterEntrance`.
  const entLocalX = anchor.underwaterEntrance.x - ox
  const entLocalY = anchor.underwaterEntrance.y - oy
  const entLocalZ = anchor.underwaterEntrance.z - oz
  // Solid dark vaulted interior throat receding into the lodge earth dome (nested cleanly inside
  // the stick collar so zero jagged outer edges poke out from oblique angles).
  const throatRings = 4, throatSegs = mobile ? 8 : 10
  const throatBase = buf.pos.length / 3
  const tHalfW = 0.56, tHalfH = 0.44
  for (let ri = 0; ri <= throatRings; ri++) {
    const f = ri / throatRings
    // f=0 sits right behind the timber arch collar; f=1 reaches deep inside the mud dome.
    const depthIn = 0.10 + f * 1.35
    const scale = 1.0 - 0.18 * f
    const cx = entLocalX - outX * depthIn
    const cy = entLocalY - 0.04 * f
    const cz = entLocalZ - outZ * depthIn
    for (let si = 0; si < throatSegs; si++) {
      const a = (si / throatSegs) * TAU
      const ca = Math.cos(a), sa = Math.sin(a)
      const yOff = sa < 0 ? sa * tHalfH * 0.55 : sa * tHalfH
      const px = cx + sideX * ca * tHalfW * scale
      const py = cy + yOff * scale
      const pz = cz + sideZ * ca * tHalfW * scale
      buf.pos.push(px, py, pz)
      const shade = 0.02 + 0.03 * (1 - f)
      buf.col.push(shade, shade * 1.05, shade * 1.1)
    }
  }
  for (let ri = 0; ri < throatRings; ri++) {
    const rA = throatBase + ri * throatSegs
    const rB = throatBase + (ri + 1) * throatSegs
    for (let si = 0; si < throatSegs; si++) {
      const sn = (si + 1) % throatSegs
      buf.index.push(rA + si, rB + sn, rA + sn)
      buf.index.push(rA + si, rB + si, rB + sn)
    }
  }
  const capIdx = buf.pos.length / 3
  buf.pos.push(entLocalX - outX * 1.48, entLocalY - 0.05, entLocalZ - outZ * 1.48)
  buf.col.push(0.015, 0.02, 0.025)
  const backRing = throatBase + throatRings * throatSegs
  for (let si = 0; si < throatSegs; si++) {
    buf.index.push(capIdx, backRing + si, backRing + ((si + 1) % throatSegs))
  }
  // Heavy crossed timber lintels, curved arch ribs, and cheek posts framing the underwater plunge-tunnel mouth.
  const lintelBark: [number, number, number] = [0.54, 0.40, 0.28]
  const chewedTip: [number, number, number] = [0.95, 0.84, 0.62]
  for (const sgn of [-1, 1]) {
    appendWeldedTube(
      buf,
      entLocalX + sideX * sgn * 0.66 - outX * 0.28, entLocalY - 0.42, entLocalZ + sideZ * sgn * 0.66 - outZ * 0.28,
      entLocalX + sideX * sgn * 0.54 + outX * 0.08, entLocalY + 0.54, entLocalZ + sideZ * sgn * 0.54 + outZ * 0.08,
      0.13, 0.10, 3, 6, 0.04, sgn, lintelBark, chewedTip, 0.45, 0.06, true, true,
    )
  }
  appendWeldedTube(
    buf,
    entLocalX - sideX * 0.96 - outX * 0.08, entLocalY + 0.50, entLocalZ - sideZ * 0.96 - outZ * 0.08,
    entLocalX + sideX * 0.96 + outX * 0.06, entLocalY + 0.48, entLocalZ + sideZ * 0.96 + outZ * 0.06,
    0.13, 0.11, 4, 6, 0.05, 0.5, lintelBark, chewedTip, 0.5, 0.07, true, true,
  )

  // 3. Woven layered sticks & chewed beaver branches hugging the domed lodge tightly.
  const domeSticks = mobile ? 46 : 82
  const sSegs = mobile ? 4 : 5
  const sRings = mobile ? 2 : 3
  const stickPalettes: ReadonlyArray<readonly [number, number, number]> = [
    [0.64, 0.48, 0.32],
    [0.52, 0.39, 0.27],
    [0.74, 0.63, 0.49],
    [0.58, 0.44, 0.30],
  ]
  for (let i = 0; i < domeSticks; i++) {
    const r0 = unit(hash2(i, 3, seed))
    const r1 = unit(hash2(i, 7, seed))
    const r2 = unit(hash2(i, 11, seed))
    const r3 = unit(hash2(i, 17, seed))
    const tier = i / domeSticks // 0 = base collar, 1 = upper crown
    const az = (i * 2.39996 + r0 * 0.55) % TAU // golden-angle wrap for natural interlaced weaving
    const cA = Math.cos(az), sA = Math.sin(az)
    // Skip blocking the direct underwater plunge tunnel mouth on the lower lakeward tier.
    const dotOut = cA * outX + sA * outZ
    if (tier < 0.26 && dotOut > 0.72) continue
    const baseR = R * (1.03 - 0.50 * tier * tier)
    const topR = R * Math.max(0.10, (0.68 - 0.56 * tier))
    const baseY = waterY - oy - 0.52 + tier * (domeHeight * 0.74) + (r1 - 0.5) * 0.18
    const topY = baseY + 0.52 + r2 * 0.58
    const swirl = (i % 2 === 0 ? 1 : -1) * (0.45 + 0.35 * r3)
    const az2 = az + swirl
    const p0x = cA * baseR
    const p0z = sA * baseR
    const p1x = Math.cos(az2) * topR
    const p1z = Math.sin(az2) * topR
    const rStick = (0.048 + 0.052 * (1 - tier * 0.42)) * (0.80 + 0.42 * r1)
    const pal = stickPalettes[i % stickPalettes.length]
    appendWeldedTube(
      buf,
      p0x, baseY, p0z,
      p1x, Math.min(waterY - oy + domeHeight + 0.20, topY), p1z,
      rStick, rStick * 0.64,
      sRings, sSegs,
      0.06, r0 * TAU,
      pal, chewedTip,
      tier > 0.55 ? 0.34 : 0.18,
      0.04,
      true, true,
    )
  }

  // 4. Curved woven stick-and-mud beaver dam sweeping along `damLine` across the shallow cove.
  const [damA, damB] = anchor.damLine
  const damDx = damB.x - damA.x, damDz = damB.z - damA.z
  const damLen = Math.hypot(damDx, damDz) || 1
  const tx = damDx / damLen, tz = damDz / damLen
  const damPoint = (u: number): { x: number; y: number; z: number; floorY: number } => {
    // Gentle downstream arc bowing slightly toward open water.
    const bow = Math.sin(u * Math.PI) * 1.55
    const wx = damA.x + damDx * u + outX * bow
    const wz = damA.z + damDz * u + outZ * bow
    const floorY = sampler.heightAt(wx, wz)
    return { x: wx - ox, y: waterY - oy, z: wz - oz, floorY: (Number.isFinite(floorY) ? floorY : waterY - 0.7) - oy }
  }

  // Smooth continuous mud-and-silt dam core logs along both wings (zero jagged vertical fins),
  // leaving a clean open channel directly in front of the lodge's underwater plunge tunnel.
  const coreWings: ReadonlyArray<readonly [number, number]> = [[0.03, 0.37], [0.63, 0.97]]
  for (const [u0, u1] of coreWings) {
    const a = damPoint(u0)
    const b = damPoint(u1)
    const yA = (a.floorY + a.y) * 0.52 - 0.05
    const yB = (b.floorY + b.y) * 0.52 - 0.05
    appendWeldedTube(
      buf,
      a.x, yA, a.z,
      b.x, yB, b.z,
      0.34, 0.34,
      mobile ? 4 : 6, mobile ? 6 : 8,
      0.06, u0 * 9,
      [0.34, 0.28, 0.21],
      [0.38, 0.32, 0.24],
      0.48, 0.10,
      true, true,
    )
  }

  // Interlocking dam logs, waterline braces, and protruding chewed branches along the dam arc.
  const damSticks = mobile ? 62 : 112
  for (let i = 0; i < damSticks; i++) {
    const r0 = unit(hash2(i, 41, seed))
    const r1 = unit(hash2(i, 43, seed))
    const r2 = unit(hash2(i, 47, seed))
    const r3 = unit(hash2(i, 53, seed))
    const u = (i + 0.5 + (r0 - 0.5) * 0.6) / damSticks
    const pt = damPoint(clamp(u, 0.02, 0.98))
    if (Math.hypot(pt.x - entLocalX, pt.z - entLocalZ) < 1.15) continue
    const isBrace = i % 3 === 0
    const stickLen = (isBrace ? 1.45 : 1.95) + r1 * 1.15
    const yawOff = isBrace ? (r2 - 0.5) * 0.7 + Math.PI * 0.5 : (r2 - 0.5) * 0.65
    const ca = Math.cos(yawOff), sa = Math.sin(yawOff)
    const sx = tx * ca - tz * sa
    const sz = tx * sa + tz * ca
    const waterRel = waterY - oy
    const ySpan = Math.max(0.35, waterRel - pt.floorY)
    const yBase = pt.floorY + ySpan * (0.2 + 0.82 * r3)
    const yTilt = isBrace ? (0.35 + 0.35 * r1) : ((r1 - 0.45) * 0.42)
    const p0x = pt.x - sx * stickLen * 0.5 + (r0 - 0.5) * 0.45 * outX
    const p0z = pt.z - sz * stickLen * 0.5 + (r0 - 0.5) * 0.45 * outZ
    const p1x = pt.x + sx * stickLen * 0.5 + (r3 - 0.5) * 0.45 * outX
    const p1z = pt.z + sz * stickLen * 0.5 + (r3 - 0.5) * 0.45 * outZ
    const rStick = (isBrace ? 0.042 : 0.056) * (0.72 + 0.55 * r0)
    const pal = stickPalettes[(i + 1) % stickPalettes.length]
    appendWeldedTube(
      buf,
      p0x, Math.min(waterRel + 0.18, yBase), p0z,
      p1x, Math.min(waterRel + 0.44, yBase + yTilt), p1z,
      rStick, rStick * 0.64,
      sRings, sSegs,
      0.05, r2 * TAU,
      pal, chewedTip,
      0.28, 0.04,
      true, true,
    )
  }

  const g = new THREE.BufferGeometry()
  const vCount = buf.pos.length / 3
  const waterYs = new Float32Array(vCount)
  waterYs.fill(waterY)
  g.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(buf.col, 3))
  g.setAttribute('aWaterY', new THREE.Float32BufferAttribute(waterYs, 1))
  g.setIndex(buf.index)
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

/** Three's own lighting, and the headlights where a pool on the ground stands in for real lamps (poolLight.ts). */
class TimberLighting extends THREE.PhysicalLightingModel {
  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    addPoolHeadlightDiffuse(builder)
  }
}

// In the original trunk X runs along the log, even after it has rolled and
// tilted into the lake. Stay in this small frame for the fine grain as well:
// half precision loses centimetres at the world coordinates of the perch.
function fallenBark(wood: THREE.Node<'vec3'>, dry: THREE.Node<'float'>, damp: THREE.Node<'float'>) {
  const p = positionGeometry
  const weather = fastNoise3(p.mul(10)).toVar()
  const along = p.mul(vec3(13, 76, 76)).add(weather.mul(1.65))
  const ridges = fastNoise3(along).toVar()
  const flecks = fastNoise3(p.mul(227).add(ridges)).toVar()
  const pixel = fwidth(p).length()
  const close = nodeSmoothstep(.002, .012, pixel).oneMinus()
  const relief = nodeSmoothstep(.009, .047, pixel).oneMinus()
  const grit = flecks.mul(close)
  const split = nodeSmoothstep(.13, .29, ridges.add(grit.mul(.18)))
  const worn = ridges.mul(-.52).sub(split.mul(.34)).mul(relief).add(grit.mul(.48))
  const bark = mix(wood, color(0xbab1a2), dry.mul(.42))
    .mul(weather.mul(.32).add(.91).add(worn).max(.16)).mul(damp.mul(.22).oneMinus())

  // Moss gathers on the damp upper face, breaking into small islands at
  // the edge. Filter the fine torn edge before it shrinks below a pixel.
  const fringe = weather.add(ridges.mul(relief).mul(.17)).add(grit.mul(.42))
  const moss = nodeSmoothstep(.03, .13, fringe.add(damp.mul(.15)).sub(dry.mul(.055)))
    .mul(nodeSmoothstep(.12, .84, normalWorld.y))
  const velvet = mix(color(0x283e1d), color(0x8abc63), grit.mul(.87).add(weather).add(.32).clamp())
  return mix(bark, velvet, moss.mul(.93))
}

/** Shared procedural wet timber, driftwood and moss material (zero extra textures). */
export function createLakeWoodMaterial(waterY = 0): THREE.MeshStandardNodeMaterial {
  void waterY
  const mat = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.02,
  })
  mat.name = 'Lake floor timber'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(mat, 0.84)
  // It adds nothing to a face turned from the sun, so no shadow is looked up there, as under three's own (terminatorNodes.ts).
  mat.setupLightingModel = Object.assign(() => new TimberLighting(), { frontFacesOnly: true })

  const waterYNode = attribute('aWaterY', 'float')
  const p = positionWorld
  const ny = normalWorld.y

  // Fine world-space cedar/pine bark grain & knots (zero extra textures).
  const grain = fastNoise3(p.mul(vec3(3.6, 1.4, 3.6))).mul(0.5).add(0.5)
  const fine = fastNoise3(p.mul(11.5)).mul(0.5).add(0.5)
  const barkMod = float(0.76).add(grain.mul(0.32)).add(fine.sub(0.5).mul(0.14))

  // Height relative to each lake's own settled surface drives sun-bleached dry tops vs wet waterlogged submerged wood.
  const relY = p.y.sub(waterYNode)
  const dryTop = nodeSmoothstep(0.08, 0.34, relY).mul(nodeSmoothstep(0.35, 0.85, ny))
  const dampBand = float(1).sub(nodeSmoothstep(0.02, 0.34, relY))

  // Subtle emerald-olive aquatic moss on upward-facing submerged & damp timber.
  const mossNoise = nodeSmoothstep(0.36, 0.72, grain)
  const mossMask = mossNoise.mul(nodeSmoothstep(0.32, 0.82, ny)).mul(dampBand).mul(0.52)

  // Apply vertex color (bark / chewed tips / dark lodge throat / mud dome) with calibrated daylight/underwater brightness.
  const vc = attribute('color', 'vec3')
  const textured = vc.mul(barkMod)
  const bleached = mix(textured, color(0xbab1a2), dryTop.mul(0.40))
  const wetWood = bleached.mul(float(1).sub(dampBand.mul(0.22)))
  const mossy = mix(wetWood, color(0x3a6434), mossMask)
  // Logs and lodges already compile separately. Only the instanced trunks
  // have a common grain direction. Leave the woven sticks and mud alone.
  const finalCol = Fn((_: unknown[], builder: THREE.NodeBuilder) =>
    builder.object instanceof THREE.InstancedMesh ? fallenBark(vc, dryTop, dampBand) : mossy
  )()

  mat.colorNode = skipInNormalsPrePass(finalCol, vec3(0.5))
  mat.roughnessNode = skipInNormalsPrePass(
    mix(float(0.88), float(0.46), dampBand.mul(0.85)).sub(dryTop.mul(0.04)),
    float(1),
  )
  applyCurve(mat)
  return mat
}

/** Lightweight GPU-animated rising spring-vent bubble material (zero CPU animation cost). */
function createBubbleMaterial(): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    color: 0xbef0f4,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  })
  mat.name = 'Lake spring bubbles'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'

  // Per-instance attributes: aBubbleOrigin = (x, ventY, z, riseSpan), aBubbleMeta = (phase, speed, radius, wobble).
  const bOrig = attribute('aBubbleOrigin', 'vec4')
  const bMeta = attribute('aBubbleMeta', 'vec4')
  const cycle = time.mul(bMeta.y).add(bMeta.x).fract()
  const riseY = bOrig.y.add(cycle.mul(bOrig.w))
  const wobA = cycle.mul(10.0).add(bMeta.x.mul(TAU))
  const wx = sin(wobA).mul(bMeta.w)
  const wz = cos(wobA.mul(1.13)).mul(bMeta.w)
  // Smoothly grow on release and pinch off just below the water surface.
  const env = nodeSmoothstep(0.0, 0.10, cycle).mul(float(1).sub(nodeSmoothstep(0.88, 1.0, cycle)))
  const rad = bMeta.z.mul(float(0.75).add(cycle.mul(0.45))).mul(env)

  mat.positionNode = vec3(bOrig.x.add(wx), riseY, bOrig.z.add(wz)).add(positionLocal.mul(rad))
  softenParticle(mat, .06)
  applyCurve(mat)
  return mat
}

export class LakeFloorScenery implements System {
  readonly group = new THREE.Group()
  private woodMat: THREE.MeshStandardNodeMaterial | null = null
  private logGeo: THREE.BufferGeometry | null = null
  private logMesh: THREE.InstancedMesh | null = null
  private lodgeMeshes: Array<{ mesh: THREE.Mesh; x: number; y: number; z: number; radius: number }> = []
  private bubbleMat: THREE.MeshBasicNodeMaterial | null = null
  private bubbleMesh: THREE.Mesh | null = null
  /** What stands, as laid out: compared before a reshape rebuilds any of it. */
  private laid: { layout: LakeFloorLayout; basins: readonly LakeBasinDescriptor[]; mobile: boolean } | null = null
  private layout: LakeFloorLayout = { waterY: 0, logs: [], lodges: [], bubbles: [], habitat: {} }
  private obstacleList: LakeFloorObstacle[] = []
  private colliders: RAPIER.Collider[] = []
  private colliderSyncX = NaN
  private colliderSyncZ = NaN
  private drawDistance = 260
  private logCenterX = 0
  private logCenterZ = 0
  private logRadius = 0
  private basinBounds: Array<{ x: number; z: number; radius: number; waterY: number }> = []
  private builtMobile = false
  private disposed = false

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    deferBuild = false,
  ) {
    this.group.name = 'Lake floor scenery'
    freezeMatrix(this.group)
    this.scene.add(this.group)
    if (!deferBuild) this.rebuild()
  }

  get active(): boolean {
    return this.layout.logs.length > 0 || this.layout.lodges.length > 0
  }

  habitat(): FreshwaterHabitatAnchors | undefined {
    return this.active ? this.layout.habitat : undefined
  }

  currentLayout(): LakeFloorLayout {
    return this.layout
  }

  /** A clearing can reach the bank after the lake is built. Keep the
   * turtle's perch and submerged habitat. Only loose timber across the
   * surface goes, with its colliders, until the clearing is released. */
  clearShore(x: number, z: number, radius: number): () => void {
    const mesh = this.logMesh, original = this.layout
    if (!mesh) return () => {}
    const perch = original.logs.find(l => l.anchor.baskSpot)
    const size = this.sampler.data.size
    const keep: number[] = []
    const logs = original.logs.filter((log, i) => {
      if (log.kind === 'halfSubmerged' && log !== perch) {
        const dx = log.end.x-log.start.x, dz = log.end.z-log.start.z
        const px = wrapDelta(log.start.x,x,size), pz = wrapDelta(log.start.z,z,size)
        const t = clamp((px*dx+pz*dz)/Math.max(.001,dx*dx+dz*dz),0,1)
        if (Math.hypot(px-t*dx,pz-t*dz) < radius+log.radius+.45) return false
      }
      keep.push(i)
      return true
    })
    if (logs.length === original.logs.length) return () => {}
    const cleared = { ...original, logs, habitat:{ ...original.habitat, sunkenLogs:logs.map(l => l.anchor) } }
    // Reuse the warmed draw. Move all three instance attributes together
    // so a neighbouring lake never borrows this one's water height.
    const attributes = [mesh.instanceMatrix, mesh.instanceColor!,
      mesh.geometry.getAttribute('aWaterY') as THREE.InstancedBufferAttribute]
    const saved = attributes.map(a => a.clone())
    const apply = (layout: LakeFloorLayout) => {
      this.layout = layout
      mesh.count = layout.logs.length
      attributes.forEach((a,k) => {
        for (let i=0;i<mesh.count;i++) a.copyAt(i,saved[k],layout === cleared ? keep[i] : i)
        a.needsUpdate = true
      })
      const px = this.colliderSyncX
      this.colliderSyncX = NaN
      if (Number.isFinite(px)) this.syncColliders(px,this.colliderSyncZ)
    }
    apply(cleared)
    return () => { if (this.layout === cleared && mesh === this.logMesh) apply(original) }
  }

  obstacles(): readonly LakeFloorObstacle[] {
    return this.obstacleList
  }

  stats(): LakeFloorStats {
    const mobile = resolvedQualityProfile() === 'mobile'
    let draws = 0
    let triangles = 0
    if (this.logMesh && this.logGeo) {
      draws++
      const perLog = this.logGeo.index ? this.logGeo.index.count / 3 : this.logGeo.attributes.position.count / 3
      triangles += perLog * this.logMesh.count
    }
    for (const l of this.lodgeMeshes) {
      draws++
      const g = l.mesh.geometry
      triangles += g.index ? g.index.count / 3 : g.attributes.position.count / 3
    }
    if (this.bubbleMesh) {
      draws++
      const g = this.bubbleMesh.geometry as THREE.InstancedBufferGeometry
      const perB = g.index ? g.index.count / 3 : g.attributes.position.count / 3
      triangles += perB * g.instanceCount
    }
    void mobile
    return {
      active: this.active,
      logs: this.layout.logs.length,
      halfSubmergedLogs: this.layout.logs.filter(l => l.kind === 'halfSubmerged').length,
      lodges: this.layout.lodges.length,
      bubbles: this.layout.bubbles.length,
      draws,
      triangles: Math.round(triangles),
    }
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(90, Math.min(360, metres))
  }

  private clear(): void {
    this.laid = null
    for (const c of this.colliders) this.world.removeCollider(c, true)
    this.colliders = []
    this.colliderSyncX = NaN
    this.colliderSyncZ = NaN
    if (this.logMesh) {
      this.group.remove(this.logMesh)
      this.logMesh.geometry.dispose()
      retire(this.logMesh)
      this.logMesh = null
    }
    this.basinBounds = []
    for (const l of this.lodgeMeshes) {
      this.group.remove(l.mesh)
      l.mesh.geometry.dispose()
      retire(l.mesh)
    }
    this.lodgeMeshes = []
    if (this.bubbleMesh) {
      unregisterAcrossWater(this.bubbleMesh)
      this.group.remove(this.bubbleMesh)
      this.bubbleMesh.geometry.dispose()
      retire(this.bubbleMesh)
      this.bubbleMesh = null
    }
    this.obstacleList = []
  }

  /** Lay out the made world's lakes, for the `rebuild` that follows a player's first stroke (#542). Later ones find them kept. */
  *planSteps(): Generator<SliceStep, void> {
    if (this.sampler.data.made && !this.disposed) yield* originalLakeFloor(this.sampler)
  }

  /** `changed`: where a reshape moved the ground (null: another world). The same logs and lodges on ground that did not move stay (#542). */
  rebuild(customBasins?: readonly LakeBasinDescriptor[], changed: GroundTiles | null = null): void {
    drain(this.rebuildSteps(customBasins, changed))
  }

  /** `rebuild`, a piece at a time (#866). */
  *rebuildSteps(customBasins?: readonly LakeBasinDescriptor[], changed: GroundTiles | null = null): Generator<SliceStep, void> {
    if (this.disposed) return
    const data = this.sampler.data
    const mobile = resolvedQualityProfile() === 'mobile'
    const resolvedBasins = customBasins ?? resolveLakeBasins(data.made ?? data)
    const layout = yield* lakeFloorLayoutSteps(data, this.sampler, customBasins)
    yield
    const laid = { layout, basins: resolvedBasins, mobile }
    if (changed && sameValue(this.laid, laid) && !layout.lodges.some(l => changed.touches(l.anchor.lodgeCenter.x, l.anchor.lodgeCenter.z, l.damRadius + 16))) return
    this.clear()
    this.laid = laid
    this.layout = layout
    if (!this.active) {
      this.group.visible = false
      return
    }
    this.basinBounds = resolvedBasins.map(b => ({ x: b.centre.x, z: b.centre.z, radius: b.radius + 16, waterY: b.waterY }))
    this.group.visible = true
    if (!this.woodMat) this.woodMat = createLakeWoodMaterial(this.layout.waterY)
    if (!this.logGeo || this.builtMobile !== mobile) {
      this.logGeo?.dispose()
      this.logGeo = buildFallenLogGeometry(mobile)
      this.builtMobile = mobile
    }

    // 1. Fallen logs (1 single instanced mesh sharing woodMat, with per-instance lake waterY).
    const logs = this.layout.logs
    if (logs.length > 0) {
      const instGeo = this.logGeo.clone()
      const logWaterYs = new Float32Array(logs.length)
      for (let i = 0; i < logs.length; i++) logWaterYs[i] = logs[i].waterY
      instGeo.setAttribute('aWaterY', new THREE.InstancedBufferAttribute(logWaterYs, 1))
      const mesh = new THREE.InstancedMesh(instGeo, this.woodMat, logs.length)
      mesh.name = 'Lake floor fallen logs'
      mesh.castShadow = !mobile
      mesh.receiveShadow = true
      mesh.frustumCulled = false
      const m = new THREE.Matrix4()
      const q = new THREE.Quaternion()
      const qRoll = new THREE.Quaternion()
      const p = new THREE.Vector3()
      const s = new THREE.Vector3()
      const xAxis = new THREE.Vector3(1, 0, 0)
      const dir = new THREE.Vector3()
      const tint = new THREE.Color()
      const box = new THREE.Box3()
      for (let i = 0; i < logs.length; i++) {
        const l = logs[i]
        const mx = (l.start.x + l.end.x) * 0.5
        const my = (l.start.y + l.end.y) * 0.5
        const mz = (l.start.z + l.end.z) * 0.5
        dir.set(l.end.x - l.start.x, l.end.y - l.start.y, l.end.z - l.start.z).normalize()
        q.setFromUnitVectors(xAxis, dir)
        qRoll.setFromAxisAngle(xAxis, l.roll)
        q.multiply(qRoll)
        m.compose(
          p.set(mx, my, mz),
          q,
          s.set(l.length / LOG_BASE_LENGTH, l.radius / LOG_BASE_RADIUS, l.radius / LOG_BASE_RADIUS),
        )
        mesh.setMatrixAt(i, m)
        const shade = 0.78 + 0.36 * l.tint
        tint.setRGB(shade, shade * 0.98, shade * 0.94)
        mesh.setColorAt(i, tint)
        box.expandByPoint(p.set(l.start.x, l.start.y, l.start.z))
        box.expandByPoint(p.set(l.end.x, l.end.y, l.end.z))
      }
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      this.logCenterX = sphere.center.x
      this.logCenterZ = sphere.center.z
      this.logRadius = sphere.radius + 8
      mesh.matrixAutoUpdate = false
      this.group.add(mesh)
      this.logMesh = mesh
    }

    // 2. Woven stick beaver lodge + curved dam (1 merged mesh per lodge sharing the exact same woodMat).
    const obstacles: LakeFloorObstacle[] = []
    for (let i = 0; i < this.layout.lodges.length; i++) {
      const lodge = this.layout.lodges[i]
      yield
      const geo = buildBeaverLodgeGeometry(lodge, this.sampler, mobile)
      const mesh = new THREE.Mesh(geo, this.woodMat)
      mesh.name = i === 0 ? 'Beaver lodge and dam' : `Beaver lodge and dam ${i + 1}`
      mesh.castShadow = !mobile
      mesh.receiveShadow = true
      const c = lodge.anchor.lodgeCenter
      mesh.position.set(c.x, c.y, c.z)
      mesh.matrixAutoUpdate = false
      mesh.updateMatrix()
      this.group.add(mesh)
      this.lodgeMeshes.push({ mesh, x: c.x, y: c.y, z: c.z, radius: lodge.damRadius + 3 })
      // Register solid lodge obstacle so bots and deer route cleanly around the beaver's dome.
      obstacles.push({
        x: c.x,
        z: c.z,
        radius: lodge.anchor.lodgeRadius + 0.6,
        topY: c.y + lodge.domeHeight + 0.4,
      })
    }

    // A bot can ask between lodges. Publish the complete list in one step.
    this.obstacleList = obstacles

    // 3. Subtle rising underwater bubble streams (1 lightweight GPU-animated draw).
    const vents = this.layout.bubbles
    if (vents.length > 0) {
      if (!this.bubbleMat) this.bubbleMat = createBubbleMaterial()
      const perVent = mobile ? 7 : 12
      const total = vents.length * perVent
      const baseSphere = new THREE.IcosahedronGeometry(1, 0)
      const geom = new THREE.InstancedBufferGeometry()
      geom.setAttribute('position', baseSphere.getAttribute('position').clone())
      if (baseSphere.index) geom.setIndex(baseSphere.index.clone())
      baseSphere.dispose()
      geom.instanceCount = total
      const origins = new Float32Array(total * 4)
      const meta = new Float32Array(total * 4)
      let idx = 0
      for (let vi = 0; vi < vents.length; vi++) {
        const v = vents[vi]
        const span = Math.max(0.45, (v.waterY - 0.14) - v.y)
        for (let bi = 0; bi < perVent; bi++) {
          const r0 = unit(hash2(bi, 1, v.seed))
          const r1 = unit(hash2(bi, 2, v.seed))
          const r2 = unit(hash2(bi, 3, v.seed))
          const r3 = unit(hash2(bi, 4, v.seed))
          const ox = (r0 - 0.5) * 0.42
          const oz = (r1 - 0.5) * 0.42
          origins[idx * 4] = v.x + ox
          origins[idx * 4 + 1] = v.y
          origins[idx * 4 + 2] = v.z + oz
          origins[idx * 4 + 3] = span
          meta[idx * 4] = (bi / perVent) + r2 * 0.08
          meta[idx * 4 + 1] = 0.24 + 0.18 * r3
          meta[idx * 4 + 2] = 0.015 + 0.018 * r0
          meta[idx * 4 + 3] = 0.06 + 0.09 * r1
          idx++
        }
      }
      geom.setAttribute('aBubbleOrigin', new THREE.InstancedBufferAttribute(origins, 4))
      geom.setAttribute('aBubbleMeta', new THREE.InstancedBufferAttribute(meta, 4))
      const bMesh = new THREE.Mesh(geom, this.bubbleMat)
      bMesh.name = 'Lake floor spring bubbles'
      bMesh.frustumCulled = false
      bMesh.castShadow = false
      bMesh.receiveShadow = false
      bMesh.renderOrder = 2
      bMesh.matrixAutoUpdate = false
      registerAcrossWater(bMesh, 'below')
      this.group.add(bMesh)
      this.bubbleMesh = bMesh
    }

    markStaticCurveTree(this.group)
    if (import.meta.env.DEV && typeof window !== 'undefined') {
      ;(window as unknown as { __miraLakeFloor?: unknown }).__miraLakeFloor = {
        stats: () => this.stats(),
        habitat: () => this.habitat(),
        layout: () => this.layout,
      }
    }
    this.update()
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.logMesh) yield this.logMesh
    // Lodge meshes are non-instanced Mesh while logs are InstancedMesh, so they compile
    // distinct WebGPU node graphs even when sharing the Lake floor timber material (#408).
    if (this.lodgeMeshes.length > 0) yield this.lodgeMeshes[0].mesh
    if (this.bubbleMesh) yield this.bubbleMesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  /** Sync smooth Rapier colliders for the beaver lodge dome and large exposed shoreline logs. */
  syncColliders(px: number, pz: number): void {
    if (!this.active) return
    if (Math.hypot(px - this.colliderSyncX, pz - this.colliderSyncZ) < 32 && this.colliders.length > 0) return
    this.colliderSyncX = px
    this.colliderSyncZ = pz
    for (const c of this.colliders) this.world.removeCollider(c, true)
    this.colliders = []
    const size = this.sampler.data.size
    const keepR = 140
    for (let i = 0; i < this.layout.lodges.length; i++) {
      const l = this.layout.lodges[i]
      const c = l.anchor.lodgeCenter
      const dx = wrapDelta(c.x, px, size)
      const dz = wrapDelta(c.z, pz, size)
      if (dx * dx + dz * dz > keepR * keepR) continue
      const wx = px + dx, wz = pz + dz
      // Smooth rounded ball collider for the domed lodge so vehicles bounce off without snagging.
      const desc = RAPIER.ColliderDesc.ball(l.anchor.lodgeRadius * 0.92)
        .setTranslation(wx, c.y + 0.15, wz)
        .setFriction(0.35)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      this.colliders.push(this.world.createCollider(desc))
    }
    // Give thick half-submerged shoreline trunks low-friction spherical stepping colliders so
    // vehicles feel real physical timber on shore without hard box snagging underwater.
    for (let i = 0; i < this.layout.logs.length; i++) {
      const log = this.layout.logs[i]
      if (log.kind !== 'halfSubmerged' || log.radius < 0.30) continue
      const mx = (log.start.x + log.end.x) * 0.5
      const mz = (log.start.z + log.end.z) * 0.5
      const dx = wrapDelta(mx, px, size)
      const dz = wrapDelta(mz, pz, size)
      if (dx * dx + dz * dz > keepR * keepR) continue
      // Two low-friction balls on the upper exposed half of the log.
      for (const t of [0.18, 0.42]) {
        const lx = log.start.x + (log.end.x - log.start.x) * t
        const ly = log.start.y + (log.end.y - log.start.y) * t
        const lz = log.start.z + (log.end.z - log.start.z) * t
        const desc = RAPIER.ColliderDesc.ball(log.radius * 0.85)
          .setTranslation(px + wrapDelta(lx, px, size), ly, pz + wrapDelta(lz, pz, size))
          .setFriction(0.2)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        this.colliders.push(this.world.createCollider(desc))
      }
    }
  }

  update(): void {
    if (!this.active) {
      this.group.visible = false
      return
    }
    this.group.visible = true
    const cam = this.camera
    if (!cam) return
    const c = cam.position
    const size = this.sampler.data.size
    const half = size * 0.5
    const inv = 1 / size
    const shift = (coord: number, ref: number): number => {
      const d = ref - coord
      return d > half || d < -half ? size * Math.round(d * inv) : 0
    }
    if (this.logMesh) {
      let refX = this.logCenterX, refZ = this.logCenterZ, refR = this.logRadius
      if (this.basinBounds.length > 1) {
        let bestD = Infinity
        for (let i = 0; i < this.basinBounds.length; i++) {
          const b = this.basinBounds[i]
          const dx = wrapDelta(b.x, c.x, size), dz = wrapDelta(b.z, c.z, size)
          const d = Math.hypot(dx, dz) - b.radius
          if (d < bestD) { bestD = d; refX = b.x; refZ = b.z; refR = b.radius }
        }
      }
      const ox = shift(refX, c.x)
      const oz = shift(refZ, c.z)
      if (ox !== this.logMesh.position.x || oz !== this.logMesh.position.z) {
        this.logMesh.position.set(ox, 0, oz)
        this.logMesh.updateMatrix()
      }
      const dist = Math.hypot(refX + ox - c.x, refZ + oz - c.z)
      this.logMesh.visible = dist < this.drawDistance + refR
    }
    for (let i = 0; i < this.lodgeMeshes.length; i++) {
      const l = this.lodgeMeshes[i]
      const ox = shift(l.x, c.x)
      const oz = shift(l.z, c.z)
      const nx = l.x + ox, nz = l.z + oz
      if (nx !== l.mesh.position.x || nz !== l.mesh.position.z) {
        l.mesh.position.set(nx, l.y, nz)
        l.mesh.updateMatrix()
      }
      l.mesh.visible = Math.hypot(nx - c.x, nz - c.z) < this.drawDistance + l.radius
    }
    if (this.bubbleMesh) {
      let refX = this.logCenterX, refZ = this.logCenterZ, refWaterY = this.layout.waterY, nearestDist = Infinity
      if (this.layout.bubbles.length > 0) {
        for (let i = 0; i < this.layout.bubbles.length; i++) {
          const v = this.layout.bubbles[i]
          const dx = wrapDelta(v.x, c.x, size), dz = wrapDelta(v.z, c.z, size)
          const d = Math.hypot(dx, dz)
          if (d < nearestDist) { nearestDist = d; refX = v.x; refZ = v.z; refWaterY = v.waterY }
        }
      } else {
        nearestDist = Math.hypot(wrapDelta(refX, c.x, size), wrapDelta(refZ, c.z, size))
      }
      const ox = shift(refX, c.x)
      const oz = shift(refZ, c.z)
      if (ox !== this.bubbleMesh.position.x || oz !== this.bubbleMesh.position.z) {
        this.bubbleMesh.position.set(ox, 0, oz)
        this.bubbleMesh.updateMatrix()
      }
      // Show subtle bubble streams underwater and at low water-level viewpoints near any lake's surface.
      this.bubbleMesh.visible = c.y < refWaterY + 4.5 && nearestDist < 130
    }
  }

  dispose(): void {
    this.disposed = true
    this.clear()
    this.scene.remove(this.group)
    this.logGeo?.dispose()
    this.logGeo = null
    this.woodMat?.dispose()
    this.woodMat = null
    this.bubbleMat?.dispose()
    this.bubbleMat = null
  }
}
