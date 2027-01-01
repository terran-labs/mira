import * as THREE from 'three/webgpu'
import { Fn, If, attribute, clamp, float, materialColor, max, mix, positionView, select, sin, smoothstep, time, uv, vec2, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { feederSurface, lavaFallLine, spillRibbon, type FallSection } from '../terrain/obsidianBlades/falls'
import { lavaFeeders, DROP_FALL, RIVER_DRAPE_DEPTH, findDrops, riverSpeed, waterStrips, type LavaFeatures, type RiverDrop } from '../terrain/lava'
import { distanceToPolyline } from '../terrain/raster'
import { RIVER_WIDEN } from '../terrain/riverConstants'
import { KIND_VOLCANIC } from '../terrain/settings'

type Point = { x: number; y: number; z: number }
type Ground = { heightAt(x: number, z: number): number }

export { RIVER_DRAPE_DEPTH, RIVER_WIDEN }

/**
 * Where a water river is, drawn and floated on alike (drapedRivers; physics reads it through
 * ProceduralTerrain.waterRivers). The planned surface (`points[].y`) never rises, but the ground under it can fall away faster: a mouth pool carved into a
 * bowl, or a cliff the channel carve could not follow on the 4 m grid. Drawn at the planned
 * height there, the ribbon is a level slab hanging in the air. Unsupported water falls, so
 * each point is lowered to sit no more than RIVER_DRAPE_DEPTH above the ground under it, or
 * on the receiving water (`waterAt`: lake, pool or sea surface, -Infinity where there is
 * none), whichever is higher. The tail that lies on the receiving water is cut one point in,
 * so the ribbon meets that surface instead of lying flat on it.
 *
 * `floor` is the surface of the pool the river feeds, for a seated river (previewParams.ts
 * riverSeating): it never runs lower than that. The bed at a mouth is carved well below the pool
 * and beyond its disc (lava.ts mouthDepth), and a river laid on that bed dived under the pool's
 * own level and stepped back up onto it: the pool backs up into its mouth instead.
 *
 * `standAt`, also for a seated river, is still liquid the river lies on without ending in it:
 * the summit lake a river runs out of. Its head was laid on the lake's bed plus a river's depth,
 * under the lake's surface; it lies at the lake's level until it leaves the lake.
 */
export function drapeRiver(
  ground: Ground, points: readonly Point[], waterAt: (x: number, z: number) => number, floor = -Infinity,
  standAt: (x: number, z: number) => number = waterAt,
): Point[] {
  // On the ribbon's own 3 m spacing, so no vertex the ribbon adds lies between drape samples.
  const dense: Point[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1]
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
    const n = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dz * dz) / DRAPE_STEP))
    const invN = 1 / n
    for (let k = 0; k < n; k++) {
      const t = k * invN
      dense.push({ x: a.x + dx * t, y: a.y + dy * t, z: a.z + dz * t })
    }
  }
  dense.push(points[points.length - 1])
  const out: Point[] = []
  const heldAt = (x: number, z: number, y: number) => {
    const bed = ground.heightAt(x, z)
    return Math.max(bed + 0.15, Math.min(y, Math.max(bed + RIVER_DRAPE_DEPTH, standAt(x, z), floor)))
  }
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i]
    const y = heldAt(p.x, p.z, p.y)
    const prev = out[out.length - 1]
    const upstream = out[out.length - 2]
    const enteredFromLevelWater = !upstream || !prev || prev.y >= upstream.y - 0.25
    if (prev && enteredFromLevelWater && prev.y - y > RIVER_DRAPE_DEPTH) {
      // Support ends somewhere in this step: carry the water level to that edge, the lip.
      // Test at Float32-rounded coordinates so the stored ribbon vertex stays strictly inside support.
      const stepDx = p.x - prev.x, stepDz = p.z - prev.z
      let lo = 0, hi = 1
      for (let k = 0; k < 8; k++) {
        const t = (lo + hi) * 0.5
        if (heldAt(Math.fround(prev.x + stepDx * t), Math.fround(prev.z + stepDz * t), prev.y) >= prev.y - .05) lo = t; else hi = t
      }
      if (lo > .02) {
        const lx = Math.fround(prev.x + stepDx * lo), lz = Math.fround(prev.z + stepDz * lo)
        if (heldAt(lx, lz, prev.y) >= prev.y - .05) out.push({ x: lx, y: prev.y, z: lz })
      }
    }
    out.push({ x: p.x, y, z: p.z })
    // Once the river reaches still water it has arrived: stop right at the waterline
    // so no ribbon extends underwater below ocean sea level (#518).
    const receiving = waterAt(p.x, p.z)
    if (out.length > 1 && y <= receiving + .05) {
      if (prev && prev.y > receiving + .05 && y < receiving - .05) {
        const t = (prev.y - receiving) / (prev.y - y)
        out[out.length - 1] = {
          x: prev.x + (p.x - prev.x) * t,
          y: receiving,
          z: prev.z + (p.z - prev.z) * t,
        }
      } else {
        out[out.length - 1].y = receiving
      }
      break
    }
  }
  return out
}

const DRAPE_STEP = 1.25

/** The water a river's mouth runs into: the lake, a pool or the sea, -Infinity where there is none. */
export function receivingWater(lava: LavaFeatures, sea: number, includeSources = false, includeShelves = true): (x: number, z: number) => number {
  const receivers = includeShelves ? lava.pools : lava.pools.filter(p => !p.cascadeShelf)
  const pools = includeSources ? [...receivers, ...lava.rivers.flatMap(r => r.source ? [r.source] : [])] : receivers
  const count = (lava.lake ? 1 : 0) + pools.length
  const bx = new Float64Array(count)
  const bz = new Float64Array(count)
  const br2 = new Float64Array(count)
  const bsurf = new Float64Array(count)
  let o = 0
  if (lava.lake) {
    bx[o] = lava.lake.x; bz[o] = lava.lake.z; br2[o] = lava.lake.radius * lava.lake.radius; bsurf[o] = lava.lake.surface; o++
  }
  for (let i = 0; i < pools.length; i++) {
    const b = pools[i]
    bx[o] = b.x; bz[o] = b.z; br2[o] = b.radius * b.radius; bsurf[o] = b.surface; o++
  }
  return (x, z) => {
    let y = sea
    for (let i = 0; i < count; i++) {
      const dx = x - bx[i], dz = z - bz[i]
      if (dx * dx + dz * dz < br2[i] && bsurf[i] > y) y = bsurf[i]
    }
    return y
  }
}

/** Per world, the drapes for the last few sea levels: physics reads the live, gliding level and
 * grass the target one, and one slot would make them push each other out on every call. */
const draped = new WeakMap<LavaFeatures, { sea: number; ground: Ground; seated: boolean; rivers: readonly (readonly Point[])[] }[]>()
const DRAPES_KEPT = 4

/**
 * Every river's draped centre line (`drapeRiver`), in `lava.rivers` order: the surface water
 * rivers are drawn at and float things at. A pure function of the world (its rivers, its ground)
 * and the sea level, so every client computes the same line. Memoised per world and sea level;
 * the sea gliding to a new level recomputes it, a few milliseconds. `seated` (previewParams.ts
 * riverSeating) holds each river at or above the pool it feeds (drapeRiver `floor`).
 */
export function drapedRivers(lava: LavaFeatures, ground: Ground, sea: number, seated = false): readonly (readonly Point[])[] {
  let kept = draped.get(lava)
  if (!kept) draped.set(lava, (kept = []))
  const known = kept.find((k) => k.sea === sea && k.ground === ground && k.seated === seated)
  if (known) return known.rivers
  const waterAt = receivingWater(lava, sea, false, false)
  const poolAndSea = receivingWater({ lake: null, rivers: lava.rivers, pools: lava.pools }, sea, false, false)
  const standAt = receivingWater(lava, sea, true, true)
  const rivers = lava.rivers.map((r) => {
    if (r.points.length < 2) return []
    const baseArrive = r.overflow ? poolAndSea : waterAt
    const arriveAt = r.tributary && !r.pool.flowingMouth
      ? (x: number, z: number) => {
        const dx = x - r.pool.x, dz = z - r.pool.z
        const base = baseArrive(x, z)
        return dx * dx + dz * dz < r.pool.radius * r.pool.radius ? Math.max(base, r.pool.surface) : base
      }
      : baseArrive
    const floor = seated && !r.pool.flowingMouth ? r.pool.surface : -Infinity
    return drapeRiver(ground, r.points, arriveAt, floor, standAt)
  })
  kept.unshift({ sea, ground, seated, rivers })
  kept.length = Math.min(kept.length, DRAPES_KEPT)
  return rivers
}

/**
 * Return already-computed draped river lines for `lava` at `(sea, seated)` when cached by
 * `waterRiverLines` / `drapedRivers`, avoiding redundant terrain sampling on first underwater dive.
 */
export function cachedDrapedRivers(lava: LavaFeatures, sea: number, seated = false): readonly (readonly Point[])[] | undefined {
  return draped.get(lava)?.find((k) => k.sea === sea && k.seated === seated)?.rivers
}

/**
 * The river lines liquid is drawn and floated at, for anything that asks where a world's liquid
 * is (physics, the minimap's colours, where grass grows): the draped lines for water rivers, and
 * for lava rivers too once rivers are seated (previewParams.ts riverSeating); else undefined,
 * meaning each river's planned line, which is where unseated lava rivers are drawn.
 */
export function waterRiverLines(data: { lava: LavaFeatures; settings: { kind: number; dry: number; riverSeating?: number; waterwaysV2?: number } }, ground: Ground, sea: number): readonly (readonly Point[])[] | undefined {
  if (data.settings.kind === KIND_VOLCANIC && !data.settings.riverSeating) return undefined
  const level = data.settings.dry ? -Infinity : sea
  const lines = drapedRivers(data.lava, ground, level, !!data.settings.riverSeating)
  if (data.settings.kind === KIND_VOLCANIC) {
    let still: ReturnType<typeof receivingWater> | undefined
    for (let i = 0; i < lines.length; i++) {
      const river = data.lava.rivers[i], line = lines[i]
      if ((!river.glassLips?.length && !river.spill) || line.length < 2 || lavaFeeders.has(line)) continue
      still ??= receivingWater(data.lava, level, true)
      const ribbon = lavaFallLine(ground, river, clipRiverAboveLevel(confluenceLine(line, still), level), level)
      const spill = river.spill && spillRibbon(ground, ribbon, river.spill, river.width)
      lavaFeeders.set(line, { ribbon: spill?.ribbon ?? ribbon, surface: feederSurface(ribbon), spill: spill?.surface })
    }
  }
  if (data.settings.kind !== KIND_VOLCANIC && lines.length && !waterStrips.has(lines[0])) {
    const { lava } = data
    const above = (y: number) => y > level + 0.02
    const blend = receivingWater(lava, level, true)
    const body = receivingWater({
      lake: lava.lake && above(lava.lake.surface) ? lava.lake : null,
      rivers: lava.rivers, pools: lava.pools.filter(p => above(p.surface)),
    }, -Infinity)
    for (const [i, points] of lines.entries()) {
      const r = lava.rivers[i], half = r.width / 2
      const receive = r.tributary ? (x: number, z: number) => {
        const dx = x - r.pool.x, dz = z - r.pool.z
        const base = blend(x, z)
        return dx * dx + dz * dz < r.pool.radius * r.pool.radius ? Math.max(base, r.pool.surface) : base
      } : blend
      // Prepare widths alongside the drape, before a vehicle first samples it.
      const mouth = data.settings.riverSeating || r.cascade ? confluenceLine(points, receive, body) : undefined
      const riverLine = clipRiverAboveLevel(mouth && r.cascade ? blendCascadeShelves(mouth, lava) : mouth ?? points, level)
      const riverBlendAt = data.settings.waterwaysV2 ? receive : blend
      const halfWidths = data.settings.waterwaysV2 ? computeContainedHalfWidths(ground, riverLine, half, receive, true) : undefined
      waterRibbons.set(points, { riverLine, riverBlendAt, halfWidths })
      waterStrips.set(points, {
        ground, half, seat: seatLevel(r, riverBlendAt), widths: halfWidths,
        carvedHead: r.headwater?.kind === 'cleft',
      })
    }
  }
  return lines
}

interface WaterRibbon {
  riverLine: readonly (ConfluencePoint | Point)[]
  halfWidths?: ContainedHalfWidth[]
  riverBlendAt: (x: number, z: number) => number
}
const waterRibbons = new WeakMap<readonly Point[], WaterRibbon>()

/** The drawing plan associated with a waterRiverLines centre line. */
export function waterRibbon(points: readonly Point[]): WaterRibbon {
  return waterRibbons.get(points)!
}

/**
 * The still liquid a seated river may stand on at (x, z), for the cap on its depth across its
 * width (surface.ts buildRiverSurface `seat`, lava.ts lavaSurfaceAt `seatGround`): the lake, pool
 * or sea there, and everywhere the pool this river feeds, which backs up into its mouth.
 */
export function seatLevel(river: { pool: { surface: number; flowingMouth?: true } }, stillAt: (x: number, z: number) => number): (x: number, z: number) => number {
  if (river.pool.flowingMouth) return stillAt
  return (x, z) => Math.max(stillAt(x, z), river.pool.surface)
}

/**
 * Whether a river runs through (x, z), a little wider than its ribbon: where a lake's or pool's
 * rim is a river's mouth or outlet, not a lip (surface.ts buildStillSurface `lip`).
 */
export function riverCrossing(lava: LavaFeatures): (x: number, z: number) => boolean {
  return (x, z) => lava.rivers.some((r) => {
    const reach = r.width / 2 + 3, b = r.bounds
    if (r.points.length < 2 || x < b.minX - reach || x > b.maxX + reach || z < b.minZ - reach || z > b.maxZ + reach) return false
    return distanceToPolyline(r.points, false, x, z) < reach
  })
}

/** A river point as it is drawn: `blend` and `fade` are the ribbon's confluence weights. */
export interface ConfluencePoint extends Point {
  /** 0 where the river runs free, 1 where it lies in the still liquid it meets. */
  blend: number
  /** 1 everywhere but an end laid on still liquid, where the ribbon thins to 0. */
  fade: number
}

/** Metres of river over which it takes on the look of the still liquid it meets, or leaves. */
export const CONFLUENCE_RUN = 16
/** Metres a water ribbon reaches out over the still water it enters, thinning to nothing. */
export const CONFLUENCE_REACH = 9
/** A river point this close above a still surface that covers it lies in that liquid, metres. */
export const IN_STILL = 0.3

/**
 * A draped river line with its confluence weights (issue 289): where a river runs into a lake,
 * a pool or the sea, and where one runs out of the summit lake, the ribbon is given the still
 * surface's look over CONFLUENCE_RUN, so no line shows where the two are drawn (the materials
 * cross-fade on `blend`: fx/material.ts createLavaMaterial, surface.ts createWaterSurface).
 *
 * `stillAt` is the still liquid's level at a point (receivingWater, the lake included). `blend`
 * is 1 on the points that lie in still liquid at either end and eases to 0 over the run beside
 * them. `reach` is for water, which is drawn translucent over the lake it lies on: it gives the
 * level of the lake or pool at a point (not the sea, -Infinity elsewhere). A mouth in one is
 * carried on over it for up to CONFLUENCE_REACH at its level and `fade` thins the ribbon to
 * nothing there, and over the stretch inside the lake at the head: the ribbon has no end to see.
 * Opaque lava needs none: at `blend` 1 it is the pool's own colour. A mouth in the open sea is
 * not carried on: the sea is drawn with its own waves, which a ribbon lying on it would cover.
 *
 * The added points lie on still liquid at its level, so nothing floats differently for them.
 */
export function confluenceLine(points: readonly Point[], stillAt: (x: number, z: number) => number, reach?: (x: number, z: number) => number): ConfluencePoint[] {
  const n = points.length
  if (n < 2) return points.map((p) => ({ ...p, blend: 0, fade: 1 }))
  const along = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    const dx = points[i].x - points[i - 1].x, dz = points[i].z - points[i - 1].z
    along[i] = along[i - 1] + Math.sqrt(dx * dx + dz * dz)
  }
  const ease = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c) }
  const inStill = (p: Point) => p.y <= stillAt(p.x, p.z) + IN_STILL
  // The head: the leading points that lie in still liquid (a river out of the summit lake).
  let head = 0
  while (head < n - 1 && inStill(points[head])) head++
  const headEnd = head > 0 ? along[head - 1] : -Infinity
  // The mouth: a drape ends on the liquid it reaches (drapeRiver), and any trailing points
  // already within IN_STILL of the receiving surface belong to that still body (blend = 1),
  // mirroring the head scan above so no river vertex sitting at pool height carries blend < 1 (#212).
  const last = points[n - 1], level = stillAt(last.x, last.z)
  const arrived = inStill(last)
  let mouth = n - 1
  if (arrived) while (mouth > 0 && inStill(points[mouth - 1])) mouth--
  const mouthStart = along[mouth]
  const invRun = 1 / CONFLUENCE_RUN
  const invHeadFade = reach && headEnd > 1 ? 1 / Math.min(headEnd, CONFLUENCE_REACH) : 0
  const out: ConfluencePoint[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const p = points[i]
    const fromHead = head > 0 ? 1 - ease((along[i] - headEnd) * invRun) : 0
    const fromMouth = arrived ? 1 - ease((mouthStart - along[i]) * invRun) : 0
    // Thin in from the start across the stretch that lies in the lake.
    const fade = invHeadFade > 0 ? ease(along[i] * invHeadFade) : 1
    out[i] = { x: p.x, y: p.y, z: p.z, blend: fromHead > fromMouth ? fromHead : fromMouth, fade }
  }
  if (reach && arrived && Number.isFinite(level) && reach(last.x, last.z) >= level - 0.01) {
    // On over the still water, as far as it is still that water, thinning to nothing.
    let dx = 0, dz = 0
    for (let i = n - 2; i >= 0 && dx === 0 && dz === 0; i--) {
      const rx = last.x - points[i].x, rz = last.z - points[i].z
      const l = Math.sqrt(rx * rx + rz * rz)
      if (l > 1e-6) { const invL = 1 / l; dx = rx * invL; dz = rz * invL }
    }
    const added: Point[] = []
    for (let d = REACH_STEP; d <= CONFLUENCE_REACH + 1e-6 && (dx !== 0 || dz !== 0); d += REACH_STEP) {
      const x = last.x + dx * d, z = last.z + dz * d
      if (reach(x, z) < level - 0.01) break
      added.push({ x, y: level, z })
    }
    const invTotal = added.length > 0 ? 1 / (added.length * REACH_STEP) : 0
    for (let i = 0; i < added.length; i++) {
      const p = added[i]
      out.push({ x: p.x, y: p.y, z: p.z, blend: 1, fade: 1 - ease(((i + 1) * REACH_STEP) * invTotal) })
    }
  }
  return out
}

const REACH_STEP = 1.5

/** Blend each Archipelago cascade ribbon into its receiving shelf pools without ending the physical line (#571). */
export function blendCascadeShelves(points: ConfluencePoint[], lava: LavaFeatures): ConfluencePoint[] {
  const shelves = lava.pools.filter(p => p.cascadeShelf)
  if (!shelves.length) return points
  for (const point of points) {
    for (const p of shelves) {
      if (Math.abs(point.y - p.surface) > 0.38) continue
      const d = Math.hypot(point.x - p.x, point.z - p.z) / p.radius
      const t = Math.min(1, Math.max(0, (d - 0.48) / 0.64))
      const fade = t * t * (3 - 2 * t)
      point.blend = Math.max(point.blend, 1 - fade)
      point.fade *= fade
    }
  }
  return points
}

/**
 * Clip a river polyline at `minY` (ocean `seaLevel`) so delta mouths never render a second
 * water surface submerged beneath the ocean (#518). Segments crossing `minY` terminate at the
 * interpolated crossing point; a river wholly at or below `minY` returns an empty list.
 */
export function clipRiverAboveLevel<T extends Point>(points: readonly T[], minY: number): T[] {
  if (!Number.isFinite(minY)) return points.slice()
  if (points.length < 2) return []
  const out: T[] = []
  let maxAbove = -Infinity
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    if (p.y >= minY) {
      if (out.length === 0 && i > 0 && points[i - 1].y < minY) {
        const prev = points[i - 1]
        const t = (minY - prev.y) / (p.y - prev.y)
        out.push(lerpRiverPoint(prev, p, t, minY))
      }
      out.push(p)
      if (p.y > maxAbove) maxAbove = p.y
    } else if (out.length > 0) {
      const prev = out[out.length - 1]
      if (prev.y > minY) {
        const t = (prev.y - minY) / (prev.y - p.y)
        out.push(lerpRiverPoint(prev, p, t, minY))
      }
      break
    }
  }
  return out.length >= 2 && maxAbove > minY + 0.02 ? out : []
}

function lerpRiverPoint<T extends Point>(a: T, b: T, t: number, y: number): T {
  const out = { ...a, x: a.x + (b.x - a.x) * t, y, z: a.z + (b.z - a.z) * t } as T & { blend?: number; fade?: number }
  const ab = a as Point & { blend?: number; fade?: number }
  const bb = b as Point & { blend?: number; fade?: number }
  if (typeof ab.blend === 'number' && typeof bb.blend === 'number') out.blend = ab.blend + (bb.blend - ab.blend) * t
  if (typeof ab.fade === 'number' && typeof bb.fade === 'number') out.fade = ab.fade + (bb.fade - ab.fade) * t
  return out
}

export interface ContainedHalfWidth {
  /** Contained wet half-width along `-side` (left of downstream flow), metres. */
  left: number
  /** Contained wet half-width along `+side` (right of downstream flow), metres. */
  right: number
}

/**
 * Compute per-point contained wet half-widths for a bank-seated river (#569):
 * scans left and right along each cross-section normal against `ground.heightAt`. Where terrain
 * forms a containing bank above `p.y - 0.15` (or receiving still water lies at `p.y`), keeps the
 * full nominal `halfWidth`; where an extreme cliff edge or notch drops away with no bank, pinches
 * that side inward to actual ground support instead of projecting water over open air.
 */
export function computeContainedHalfWidths(
  ground: Ground,
  points: readonly Point[],
  halfWidth: number,
  stillAt?: (x: number, z: number) => number,
  /** Allow broad bedrock-supported waterfall chutes on Archipelago stepped cascades (#571). */
  cascadeBedSupport = false,
  /** Viscous lava flow margins (#1319): smooth width filtering and tighter taper with zero sawtooth jumps. */
  lavaMargins = false,
): ContainedHalfWidth[] {
  const n = points.length
  if (n === 0) return []
  const minHalf = Math.min(halfWidth, lavaMargins ? Math.max(1.5, halfWidth * 0.55) : 1.0)
  const rawLeft = new Float64Array(n)
  const rawRight = new Float64Array(n)
  /** Whether each side, left then right, found a real bank. */
  const onBank = [new Uint8Array(n), new Uint8Array(n)]
  const steep = new Uint8Array(n)

  const unitSeg = (i: number): [number, number] | null => {
    const a = points[i], b = points[i + 1]
    const ux = b.x - a.x, uz = b.z - a.z
    const l = Math.sqrt(ux * ux + uz * uz)
    return l > 1e-9 ? [ux / l, uz / l] : null
  }

  const sideXs = new Float64Array(n)
  const sideZs = new Float64Array(n)

  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? unitSeg(i - 1) : null
    const next = i + 1 < n ? unitSeg(i) : null
    let dx = next ? next[0] : (prev ? prev[0] : 1)
    let dz = next ? next[1] : (prev ? prev[1] : 0)
    if (prev && next) {
      const bx = prev[0] + next[0], bz = prev[1] + next[1]
      const bl = Math.sqrt(bx * bx + bz * bz)
      if (bl > 1e-6) { dx = bx / bl; dz = bz / bl }
    }
    const sideX = -dz, sideZ = dx
    sideXs[i] = sideX
    sideZs[i] = sideZ
    const p = points[i]
    let localSlope = 0
    if (cascadeBedSupport) {
      const pa = points[i > 0 ? i - 1 : i]
      const pb = points[i + 1 < n ? i + 1 : i]
      const run = Math.hypot(pb.x - pa.x, pb.z - pa.z)
      if (run > 1e-4) localSlope = Math.max(0, pa.y - pb.y) / run
    }
    steep[i] = localSlope > 0.5 ? 1 : 0
    const widenLimit = lavaMargins ? (localSlope < 0.35 ? 1.25 : 0) : RIVER_WIDEN
    const measureSide = (dir: -1 | 1): number => {
      const outerX = p.x + sideX * dir * halfWidth
      const outerZ = p.z + sideZ * dir * halfWidth
      if (stillAt && stillAt(outerX, outerZ) >= p.y - 0.15) return halfWidth
      const groundAt = (d: number): number => ground.heightAt(p.x + sideX * dir * d, p.z + sideZ * dir * d)
      const meetsBank = (d: number): boolean => groundAt(d + 1.25) >= p.y + 0.08 && groundAt(d + 1.85) >= p.y + 0.1
      const hasBank = (d: number): boolean => {
        const gInner = cascadeBedSupport && localSlope > (lavaMargins ? 0.18 : 0.25) ? groundAt(d) : -Infinity
        // On a steep cascade canyon drop, never extend the wet ribbon interior deep inside a
        // sheer cliff wall (which would otherwise lift a vertical fin).
        if (cascadeBedSupport && localSlope > (lavaMargins ? 0.18 : 0.25) && gInner > p.y + (lavaMargins ? 1.5 : 2.5)) return false
        if (meetsBank(d)) return true
        // On a steep cascade chute, bedrock directly under the waterfall lip supports the sheet
        // without requiring side levees taller than the plunge.
        if (cascadeBedSupport && localSlope > 0.18) {
          const bedInner = gInner > -Infinity ? gInner : groundAt(d)
          return bedInner >= p.y - RIVER_DRAPE_DEPTH - 0.35 && groundAt(d + 1.25) >= p.y - RIVER_DRAPE_DEPTH - 0.55
        }
        return false
      }
      if (!cascadeBedSupport) {
        for (let d = halfWidth; d >= minHalf; d -= 0.5) if (hasBank(d)) return d
        return minHalf
      }
      const banked = (d: number): boolean => meetsBank(d) && hasBank(d)
      const found = (d: number): number => { onBank[dir < 0 ? 0 : 1][i] = 1; return d }
      for (let d = halfWidth; d >= minHalf; d -= 0.5) if (banked(d)) return found(d)
      // A channel may simply be a little wider than its river. Carry the liquid on to its bank.
      for (let d = halfWidth + 0.25; d <= halfWidth + widenLimit; d += 0.25) if (banked(d)) return found(d)
      for (let d = halfWidth; d >= minHalf; d -= 0.5) if (hasBank(d)) return d
      // No bank at all: the sheet rolls down to the highest ground beside it, where it is thinnest,
      // or keeps its own width over flat ground. Where the ground falls away it stays pinched.
      let best = minHalf, top = -Infinity
      for (let d = minHalf; d <= halfWidth + (localSlope < 0.5 ? widenLimit : 0); d += 0.25) {
        const g = groundAt(d + 1.25), score = g - 0.15 * Math.abs(d - halfWidth)
        if (score > top && g >= p.y - RIVER_DRAPE_DEPTH - 0.55) { top = score; best = d }
      }
      return best
    }
    rawLeft[i] = measureSide(-1)
    rawRight[i] = measureSide(1)
  }

  // A nook a few metres long is no bank to follow: the liquid ran out into it and back as a spike.
  if (cascadeBedSupport) for (const raw of [rawLeft, rawRight]) {
    const least = raw.map((_, i) => Math.min(...raw.subarray(Math.max(0, i - 2), i + 3)))
    for (let i = 0; i < n; i++) raw[i] = Math.min(raw[i], Math.max(halfWidth, ...least.subarray(Math.max(0, i - 2), i + 3)))
  }

  // Smooth half-widths only when the smoothed skirt still lands inside solid bank (never pulling
  // a bank-seated edge back into the carved channel bed, and never widening an uncontained edge).
  const out: ContainedHalfWidth[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const i0 = i > 0 ? i - 1 : 0
    const i1 = i + 1 < n ? i + 1 : n - 1
    const p = points[i]
    const sx = sideXs[i], sz = sideZs[i]
    const validSkirt = (dir: -1 | 1, d: number): boolean => {
      const ox = p.x + sx * dir * (d + 1.25)
      const oz = p.z + sz * dir * (d + 1.25)
      return ground.heightAt(ox, oz) >= p.y + 0.08
    }
    if (cascadeBedSupport) {
      const i00 = i > 1 ? i - 2 : i0
      const i11 = i + 2 < n ? i + 2 : i1
      const sL = (rawLeft[i00] + rawLeft[i0] * 2 + rawLeft[i] * 4 + rawLeft[i1] * 2 + rawLeft[i11]) * 0.1
      const sR = (rawRight[i00] + rawRight[i0] * 2 + rawRight[i] * 4 + rawRight[i1] * 2 + rawRight[i11]) * 0.1
      // Held to every ledge it passes, a fall's outline comes out in notches, so its sides run smooth.
      const side = (k: 0 | 1, raw: number, smooth: number): number =>
        lavaMargins ? smooth : (onBank[k][i] ? (steep[i] ? smooth : raw) : Math.min(raw, smooth))
      out[i] = { left: side(0, rawLeft[i], sL), right: side(1, rawRight[i], sR) }
      continue
    }
    const sL = (rawLeft[i0] + rawLeft[i] * 2 + rawLeft[i1]) * 0.25
    const sR = (rawRight[i0] + rawRight[i] * 2 + rawRight[i1]) * 0.25
    out[i] = {
      left: sL < rawLeft[i] && validSkirt(-1, sL) ? sL : rawLeft[i],
      right: sR < rawRight[i] && validSkirt(1, sR) ? sR : rawRight[i],
    }
  }
  if (cascadeBedSupport) {
    if (lavaMargins && n >= 3) {
      // Second smoothing pass for viscous lava so lateral silhouettes stay organic and spike-free (#1319).
      const prevL = Float64Array.from(out, o => o.left)
      const prevR = Float64Array.from(out, o => o.right)
      for (let i = 0; i < n; i++) {
        const i00 = i > 1 ? i - 2 : 0, i0 = i > 0 ? i - 1 : 0
        const i1 = i + 1 < n ? i + 1 : n - 1, i11 = i + 2 < n ? i + 2 : n - 1
        out[i].left = (prevL[i00] + prevL[i0] * 2 + prevL[i] * 4 + prevL[i1] * 2 + prevL[i11]) * 0.1
        out[i].right = (prevR[i00] + prevR[i0] * 2 + prevR[i] * 4 + prevR[i1] * 2 + prevR[i11]) * 0.1
      }
    }
    // A pinch can take a bank from full width to one metre in one row.
    // Limit lateral travel in both directions. Only ever narrow a row,
    // so the fade cannot flare over an unsupported edge on either side.
    const taper = (i: number, j: number) => {
      const a = points[i], b = points[j]
      const run = Math.hypot(a.x - b.x, a.z - b.z)
      // Back to a bank as directly as it can: every metre short of one is an edge in open water.
      const rateL = lavaMargins ? 0.32 : (onBank[0][i] ? 0.9 : 0.36)
      const rateR = lavaMargins ? 0.32 : (onBank[1][i] ? 0.9 : 0.36)
      out[i].left = Math.min(out[i].left, out[j].left + run * rateL)
      out[i].right = Math.min(out[i].right, out[j].right + run * rateR)
    }
    for (let i = 1; i < n; i++) taper(i, i - 1)
    for (let i = n - 2; i >= 0; i--) taper(i, i + 1)
    if (lavaMargins) {
      // Carry the throat out to the ordinary banks without a width step.
      const section = (i: number) => (points[i] as Point & { fall?: FallSection }).fall
      for (let i = 0; i < n; i++) {
        const spill = section(i)?.spill
        if (!spill) continue
        out[i] = { left: spill.left, right: spill.right }
        for (const dir of [-1, 1]) {
          for (let j = i + dir; j >= 0 && j < n && !section(j); j += dir) {
            const a = points[j], b = points[j - dir], prev = out[j - dir]
            const step = Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.z - b.z) * (a.z - b.z)) / 6
            if (out[j].left <= prev.left + step && out[j].right <= prev.right + step) break
            out[j].left = Math.min(out[j].left, prev.left + step)
            out[j].right = Math.min(out[j].right, prev.right + step)
          }
        }
      }
    }
  }
  return out
}

export interface RiverPieces {
  /** The draped centre line for the ribbon. */
  points: Point[]
  /** Steep runs of the draped line, for the mist at their feet. */
  drops: RiverDrop[]
  /** Free-falling sheets, at most one per drop. */
  sheets: THREE.BufferGeometry[]
}

/**
 * Everything drawn for one river: the draped ribbon line, and for each steep run of it a
 * falling sheet. A long steep run may contain a short ledge without enough current to leap
 * the whole run, so the full arc is tried first, then its individual ledges, tallest first.
 */
export function riverPieces(
  ground: Ground, points: readonly Point[], width: number, waterAt: (x: number, z: number) => number,
  gravity: number, maxSpeed: number,
  /** The drape already made (drapedRivers), so drawing uses exactly what physics floats on. */
  ready?: readonly Point[],
  /** Narrow and taper waterfall curtains to sit cleanly inside cliff notches (#569). */
  tapered = false,
  /** Keep broad sheets across Archipelago stepped cascades, tapering only when rock flanks narrow (#571). */
  cascade = false,
): RiverPieces {
  const draped = ready ? [...ready] : drapeRiver(ground, points, waterAt)
  const drops = findDrops(draped)
  const sheets: THREE.BufferGeometry[] = []
  const covered: number[] = []
  const fallWidth = cascade
    ? width
    : tapered
      ? Math.min(width * 0.72, Math.max(2.0, width - 1.5))
      : width
  const sheetTapered = tapered && !cascade
  const sheetAt = (lip: Point, foot: Point) => {
    const broad = buildFallSheet(ground, lip, foot, fallWidth, gravity, maxSpeed, sheetTapered)
    if (broad || !cascade) return broad
    return (
      buildFallSheet(ground, lip, foot, width * 0.85, gravity, maxSpeed, false) ??
      buildFallSheet(ground, lip, foot, width * 0.72, gravity, maxSpeed, true)
    )
  }
  // Sheer edges: one step falls further than a drop does over its whole run. The water
  // leaves the lip at the speed of the stretch above it and lands that far out.
  for (let i = 1; i + 1 < draped.length; i++) {
    const before = draped[i - 1], lip = draped[i], below = draped[i + 1]
    const drop = lip.y - below.y
    if (drop <= DROP_FALL || before.y - lip.y > RIVER_DRAPE_DEPTH) continue
    const rdx = lip.x - before.x, rdz = lip.z - before.z
    const run = Math.sqrt(rdx * rdx + rdz * rdz)
    const adx = below.x - lip.x, adz = below.z - lip.z
    const along = Math.sqrt(adx * adx + adz * adz) || 1
    const speed = riverSpeed(run > 0 ? Math.max(0, before.y - lip.y) / run : 0, maxSpeed)
    const throw_ = Math.max(.5, speed * Math.sqrt(2 * drop / gravity))
    const invAlong = throw_ / along
    const fx = lip.x + adx * invAlong, fz = lip.z + adz * invAlong
    // It lands on the receiving water where there is some, else at the level below the edge.
    const foot = { x: fx, y: Math.min(lip.y, Math.max(below.y, waterAt(fx, fz))), z: fz }
    const sheet = sheetAt(lip, foot)
    if (sheet) { sheets.push(sheet); covered.push(i) }
  }
  // Steep runs: the full arc first, then its individual ledges, tallest first.
  for (const drop of drops) {
    const s = drop.steepest
    if (covered.some((i) => i >= drop.start && i <= drop.end)) continue
    const ledges = Array.from({ length: s.end - s.start }, (_, i) => [s.start + i, s.start + i + 1] as const)
      .sort(([a, b], [c, d]) => (draped[c].y - draped[d].y) - (draped[a].y - draped[b].y))
    for (const [a, b] of [[s.start, s.end], ...ledges]) {
      const sheet = sheetAt(draped[a], draped[b])
      if (sheet) { sheets.push(sheet); break }
    }
  }
  return { points: draped, drops, sheets }
}

/**
 * Analytical free-fall speed (m/s) along a ballistic waterfall arc launched horizontally at `v0`
 * under `gravity` after flight time `age` (seconds). Monotonically increasing for positive gravity.
 */
export function ballisticSheetSpeed(v0: number, gravity: number, age: number): number {
  const launch = Number.isFinite(v0) && v0 > 0 ? v0 : 0
  const g = Number.isFinite(gravity) && gravity > 0 ? gravity : 0
  const t = Number.isFinite(age) && age > 0 ? age : 0
  const vy = g * t
  return Math.sqrt(launch * launch + vy * vy)
}

/**
 * Volume-conserving relative sheet thickness `h(t) / h0 = Q / (h0 * v(t)) = v0 / v(t)` in `(0, 1]`.
 * Equals `1` at the lip (`age = 0`) and decreases monotonically as gravity accelerates the sheet.
 */
export function ballisticSheetThickness(v0: number, gravity: number, age: number): number {
  const launch = Number.isFinite(v0) && v0 > 1e-4 ? v0 : 1e-4
  const speed = ballisticSheetSpeed(launch, gravity, age)
  return speed > launch ? launch / speed : 1
}

/**
 * Parabolic free-fall elevation `y(age) = lipY - age * (vDown + 0.5 * gravity * age)`.
 */
export function ballisticSheetHeight(lipY: number, gravity: number, age: number, vDown = 0): number {
  const g = Number.isFinite(gravity) && gravity > 0 ? gravity : 0
  const t = Number.isFinite(age) && age > 0 ? age : 0
  const vd = Number.isFinite(vDown) && vDown > 0 ? vDown : 0
  return lipY - t * (vd + 0.5 * g * t)
}

/**
 * Carved weir lip-notch discharge weight in `[0, 1]` across normalized cross-stream coordinate `u`.
 * Smoothly zeroes at both banks (`u = 0`, `u = 1`) and forms coherent jets across the lip width.
 */
export function lipNotchProfile(u: number, width = 6): number {
  if (!Number.isFinite(u) || u <= 0 || u >= 1) return 0
  const w = Number.isFinite(width) ? Math.max(2.5, Math.min(9.0, width * 0.85)) : 5.1
  const edge = Math.min(u, 1 - u)
  const bankT = Math.min(1, Math.max(0, edge / 0.24))
  const bankMask = bankT * bankT * (3 - 2 * bankT)
  const phase = u * w
  const n1 = Math.sin(phase * Math.PI + 0.45) * 0.5 + 0.5
  const n2 = Math.sin(phase * Math.PI * 2.13 + 1.7) * 0.5 + 0.5
  return (n1 * 0.68 + n2 * 0.32) * bankMask
}

/**
 * Volume-conserving horizontal width multiplier in `(0, 1]` for a falling curtain row.
 * Stays at `1` at the lip (`t = 0`), contracts smoothly as the accelerating sheet thins under
 * gravity, and stays strictly inside the bank-cleared launch width so rock flanks are never pierced.
 */
export function ballisticWidthFactor(v0: number, gravity: number, age: number, duration: number, tapered = false, wave = Math.sin): number {
  const t = duration > 1e-6 ? Math.min(1, Math.max(0, age / duration)) : 0
  const thin = ballisticSheetThickness(v0, gravity, age)
  const waist = tapered ? 0.24 : 0.18
  // Smoothstep easing keeps full river-lip width across the crest before narrowing along the fall.
  const ease = t * t * (3 - 2 * t)
  const arch = wave(Math.PI * ease)
  return Math.max(0.58, Math.min(1, 1 - waist * (0.4 + 0.6 * (1 - thin)) * arch))
}

/** A horizontal launch under gravity, joining the lip to the receiving stream.
 * Reject shallow runs, impossible launch speeds and arcs that cut through a bank.
 * Terrain and liquid queries remain unchanged: this is a thin visual sheet above a cascade.
 */
export function buildFallSheet(
  ground: { heightAt(x: number, z: number): number },
  lip: Point, foot: Point, width: number, gravity: number, maxSpeed: number,
  tapered = false,
  samplesPerMetre: 1 | 8 = 1,
  // Glass takes its collider edge from this curve and supplies a
  // reproducible wave. Water sheets are purely visual.
  wave = Math.sin,
): THREE.BufferGeometry | null {
  const dx = foot.x - lip.x, dz = foot.z - lip.z
  const run = Math.sqrt(dx * dx + dz * dz), drop = lip.y - foot.y
  if (!Number.isFinite(run) || !Number.isFinite(drop) || !Number.isFinite(width) || !Number.isFinite(gravity) || !Number.isFinite(maxSpeed) ||
      run < .1 || drop < 2 || drop / run < .8 || width <= 0 || gravity <= 0) return null
  const duration = Math.sqrt(2 * drop / gravity)
  const launchSpeed = run / duration
  if (launchSpeed > maxSpeed) return null
  const invRun = 1 / run
  const sx = -dz * invRun, sz = dx * invRun
  const segments = Math.min(96, Math.max(12, Math.ceil(Math.sqrt(run * run + drop * drop) * 2)))
  const positions = new Float32Array((segments + 1) * 6)
  const uvs = new Float32Array((segments + 1) * 4)
  const flight = new Float32Array((segments + 1) * 2)
  const ballistics = new Float32Array((segments + 1) * 8)
  const indices = new Uint16Array(segments * 6)
  const invSegments = 1 / segments
  let pOff = 0, uOff = 0, bOff = 0, iOff = 0
  for (let i = 0; i <= segments; i++) {
    const t = i * invSegments
    const vCoord = t * duration
    const x = lip.x + dx * t, z = lip.z + dz * t, y = ballisticSheetHeight(lip.y, gravity, vCoord)
    // Volume-conserving narrowing along the accelerating ballistic drop, strictly within the bank envelope.
    const half = width * .5 * ballisticWidthFactor(launchSpeed, gravity, vCoord, duration, tapered, wave)
    // A ridge inside the channel can clear both banks and still pierce the sheet.
    const intervals = Math.max(2, 2 * Math.ceil(half * samplesPerMetre))
    const invIntervals = 2 / intervals
    for (let j = 0; j <= intervals; j++) {
      const offset = half * (j * invIntervals - 1)
      if (ground.heightAt(x + sx * offset, z + sz * offset) > y - .05) return null
    }
    flight[i * 2] = flight[i * 2 + 1] = t
    const yOut = y + .04
    const sxh = sx * half, szh = sz * half
    positions[pOff++] = x - sxh; positions[pOff++] = yOut; positions[pOff++] = z - szh
    positions[pOff++] = x + sxh; positions[pOff++] = yOut; positions[pOff++] = z + szh
    uvs[uOff++] = 0; uvs[uOff++] = vCoord
    uvs[uOff++] = 1; uvs[uOff++] = vCoord
    ballistics[bOff++] = launchSpeed; ballistics[bOff++] = gravity; ballistics[bOff++] = duration; ballistics[bOff++] = width
    ballistics[bOff++] = launchSpeed; ballistics[bOff++] = gravity; ballistics[bOff++] = duration; ballistics[bOff++] = width
    if (i < segments) {
      const a = i * 2
      indices[iOff++] = a; indices[iOff++] = a + 2; indices[iOff++] = a + 1
      indices[iOff++] = a + 1; indices[iOff++] = a + 2; indices[iOff++] = a + 3
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.name = 'waterfall-sheet'
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('flight', new THREE.BufferAttribute(flight, 1))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setAttribute('fallBallistics', new THREE.BufferAttribute(ballistics, 4))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeVertexNormals()
  return geometry
}

/**
 * Analytical ballistic waterfall sheet material (#1657 Stage A, zero added samplers).
 * Models free-fall acceleration (`v(t) = sqrt(v0^2 + (g*t)^2)`), volume-conserving sheet thinning
 * (`h(t)/h0 = v0 / v(t)`), carved weir lip notches, chevron sheet folding, and depth-sheared
 * aerated breakup while preserving shared `leanFog = 'fx'` atmosphere parity.
 */
export function createFallMaterial(): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, roughness: .3 })
  material.userData.leanFog = 'fx'
  const flight = attribute<'float'>('flight', 'float').toVarying('vFlight')
  const rawBall = attribute<'vec4'>('fallBallistics', 'vec4').toVarying('vFallBallistics')
  const p = uv()
  const hermite = (x: THREE.Node<'float'>, e0: number, invSpan: number): THREE.Node<'float'> => smoothstep(e0, e0 + 1 / invSpan, x)
  const invHermite = (x: THREE.Node<'float'>, e1: number, invSpan: number): THREE.Node<'float'> =>
    float(1).sub(hermite(x, e1, invSpan))
  const rope = (n: THREE.Node<'float'>) => smoothstep(-0.18, 0.58, n)
  // Pack flight-time advection coordinate and distance fade for the fine lace octave into one varying.
  const vFall = Fn(() => {
    const d2 = positionView.dot(positionView).toVar()
    const f = float(0).toVar()
    If(d2.lessThan(22500), () => {
      If(d2.lessThanEqual(6400), () => { f.assign(1) })
        .Else(() => { f.assign(invHermite(d2.sqrt(), 80, 1 / 70)) })
    })
    return vec2(p.y.sub(time.mul(1.18)), f)
  })().toVarying('vFall')
  // Safe ballistic fallbacks when compiled on stub PlaneGeometry lacking fallBallistics.
  const v0 = select(rawBall.x.greaterThan(0.05), rawBall.x, float(2.2))
  const grav = select(rawBall.y.greaterThan(0.1), rawBall.y, float(9.81))
  const sheetW = select(rawBall.w.greaterThan(0.2), rawBall.w, float(6.0))
  const age = max(p.y, float(0))
  const vy = grav.mul(age)
  const speed = v0.mul(v0).add(vy.mul(vy)).sqrt().toVar()
  const thin = clamp(v0.div(max(speed, float(0.25))), 0.12, 1.0).toVar()
  const speedRatio = clamp(speed.div(max(v0, float(0.25))), 1.0, 8.0).toVar()
  // Strictly monotonic outer bank envelope prevents detached vertical strands on either flank
  // while gently tucking the top crest corners inside the curved river lip so zero horizontal
  // quad seam or protruding flap appears at flight -> 0.
  const side = p.x.min(float(1).sub(p.x))
  const lipJoin = invHermite(flight, 0.0, 1 / 0.26).toVar()
  const bankStart = mix(float(0.03), float(0.11), lipJoin)
  const bankEnd = mix(float(0.24), float(0.36), lipJoin)
  const outerBank = smoothstep(bankStart, bankEnd, side).toVar()
  const interior = smoothstep(0.18, 0.34, side).toVar()
  const notchFreq = clamp(sheetW.mul(0.95), 3.0, 9.5)
  const notchPhase = p.x.mul(notchFreq)
  const n1 = sin(notchPhase.mul(Math.PI).add(0.45)).mul(0.5).add(0.5)
  const n2 = sin(notchPhase.mul(Math.PI * 2.13).add(1.7)).mul(0.5).add(0.5)
  const rawNotch = n1.mul(0.65).add(n2.mul(0.35)).pow(1.3)
  const notch = mix(float(1), rawNotch, interior).mul(outerBank).toVar()
  // Volume-conserving local sheet thickness and depth-sheared eddy breakup: thin inter-notch sheets
  // shear into lacy spray early, while thick notch jets advance ahead in curved ballistic chevron folds.
  const localThin = clamp(thin.mul(float(0.42).add(notch.mul(0.68))), 0.08, 1.0).toVar()
  const shear = float(1).sub(localThin).mul(smoothstep(0.03, 0.68, flight)).toVar()
  const travel = vFall.x
  const foldedTravel = travel.sub(notch.mul(0.38).mul(smoothstep(0.04, 0.65, flight)))
  const drift = fastNoise3(vec3(p.x.mul(5.8).add(notch.mul(0.35)), foldedTravel.mul(2.35), time.mul(0.42))).toVar()
  const air = smoothstep(0.04, 0.80, flight).toVar()
  const across = p.x.add(drift.mul(0.06).mul(shear.add(0.16)).mul(interior))
  const coarseFreq = clamp(sheetW.mul(1.45), 7.5, 18.0)
  const coarse = rope(fastNoise3(vec3(across.mul(coarseFreq), foldedTravel.mul(1.65).add(speedRatio.mul(0.18)), time.mul(0.68))))
  const fine = Fn(() => {
    const out = float(0).toVar()
    If(vFall.y.greaterThan(0.001), () => {
      const fineFreq = clamp(sheetW.mul(4.8), 24.0, 48.0)
      out.assign(rope(fastNoise3(vec3(across.mul(fineFreq), p.y.sub(time.mul(1.08)).mul(9.4), time.mul(0.55)))).mul(vFall.y))
    })
    return out
  })().toVar()
  // Seamless lip join: strictly 0 opacity at flight === 0 (eliminating any horizontal quad seam),
  // rising organically along the notch jets into bright glacier-blue river water.
  const lipGlassy = smoothstep(0.0, 0.09, flight).mul(lipJoin).mul(localThin)
  const plungeSurge = smoothstep(0.66, 0.97, flight)
  const jetWeight = mix(float(1), notch.mul(0.54).add(0.46), interior)
  const topFeather = smoothstep(0.0, 0.14, flight.mul(float(1).add(notch.mul(0.36)).add(drift.mul(0.16)))).toVar()
  const taper = topFeather.mul(invHermite(flight, 0.84, 1 / 0.16))
  const edge = outerBank.mul(smoothstep(0.02, 0.22, side.add(drift.mul(0.026).mul(outerBank)))).mul(taper)
  const foam = clamp(
    coarse.mul(0.62).add(fine.mul(0.52)).add(shear.mul(0.32)).add(plungeSurge.mul(0.42))
      .mul(air.mul(0.78).add(0.22)).mul(jetWeight)
      .add(lipJoin.mul(0.22).mul(coarse.mul(0.5).add(0.5))),
    0, 1,
  ).toVar()
  const foldShade = clamp(notch.mul(0.40).add(coarse.mul(0.24)).add(lipGlassy.mul(0.34)), 0, 1)
  const deepAqua = materialColor.rgb.mul(vec3(.14, .44, .52))
  const crestAqua = materialColor.rgb.mul(vec3(.32, .68, .76))
  const lipCrestCol = mix(crestAqua, vec3(.76, .90, .97), float(0.56))
  const bodyCol = mix(mix(deepAqua, crestAqua, foldShade), lipCrestCol, lipJoin.mul(0.78))
  material.colorNode = mix(bodyCol, vec3(.95, .99, 1), foam)
  material.roughnessNode = mix(float(0.14), float(0.68), foam)
  // Inter-notch wet-rock veil windows apply only inside the interior core, never pinching off outer flanks.
  const veilGap = mix(float(1), clamp(notch.mul(0.56).add(foam.mul(0.64)).add(lipJoin.mul(0.48)).add(0.18), 0, 1), interior)
  const baseDensity = clamp(localThin.mul(0.34).add(foam.mul(0.66)).add(lipGlassy.mul(0.24)), 0, 0.97).mul(veilGap)
  const sheetDensity = mix(baseDensity, float(0.88), lipJoin.mul(topFeather).mul(0.55))
  material.opacityNode = edge.mul(sheetDensity)
  return material
}
