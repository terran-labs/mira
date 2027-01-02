/** Pure freshwater lake-floor layout planner extracted from LakeFloorScenery.ts. */
import { drain, type SliceStep } from '../../core/sliced'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { wrapDelta } from '../../../shared/wrap'
import { type BeaverLodgeAnchor, type FreshwaterHabitatAnchors, type SunkenLogAnchor, type Vec3XYZ } from '../creatures/worldFauna/lakeHabitat'
import { swimHome } from '../creatures/worldFauna/speciesSmall'
import type { TerrainData } from './generate'
import { sierraBasinFrame } from './glacialBasinFrame'
import { builtOn, keepPlants, laidOnceSteps, madeGround, roadCame } from './madeGround'
import { hash2, smoothstep, subSeed } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'
import type { HeightSampler } from './sampler'
import { alpineRevision, isLandlocked } from './settings'
import { shoreBoulderSteps } from './shoreBoulderLayout'
import { waterBodiesOf } from '../water/waterBody'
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

export { lakeFloorLayoutSteps, LODGE_RADIUS, DAM_HALF, TAU, unit, clamp }
