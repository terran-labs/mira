/**
 * The traced caustic map (#1469): sunlight followed through the waves, redrawn every frame.
 *
 * A grid of the water surface is drawn with every vertex moved to where its refracted ray lands on
 * the bed. Each pixel the moved grid covers is given the light of the rays that reach it,
 * 1 / |det| of the map from surface to bed (causticOptics.ts). Where the grid folds over itself two
 * or three sheets cover the same pixel and their light adds, which is what makes the crossing
 * filaments and bright cusps of real water; the per-pixel form in underwater.ts follows one ray to
 * each point and cannot do that. Red, green and blue focus at slightly different depths, so a
 * fold's edge carries a faint colour fringe at real water's strength.
 *
 * One texture, two copies side by side: the left half drawn for CAUSTIC_MAP_SHALLOW metres of
 * water, the right for CAUSTIC_MAP_DEEP. A pixel blends them by its own depth. Each half repeats
 * every CAUSTIC_MAP_TILE metres; the waves fit the tile, so there is no seam.
 *
 * What it costs a lit shader: one sampled texture and no sampler. The texture is read texel by
 * texel (four reads make one filtered read, at one or two sizes of the map), because the ground at
 * Ultra already stands at 16 samplers of 16 (core/sharedSampler.ts, #1262). Nearest filtering is
 * what tells three to bind it without a sampler; the map's smaller sizes are still made after each
 * draw and chosen by the pixel's size on the bed, so nothing shimmers far away.
 *
 * Who draws it: a desktop at High and above (`water.causticMap`, a PRESET_TABLE row), on WebGPU, on
 * a device that granted one texture more than the ground's richest shader needs
 * (core/textureBudget.ts causticMapFits). Every sun shadow cascade is kept. Everything else, and
 * every shader built before the device was known, uses the per-pixel form: the choice between them
 * is a uniform, so a change of level builds nothing.
 */
import * as T from 'three/webgpu'
import {
  Discard, Fn, If, cos, exp2, float, floor, fract, instanceIndex, int, inverseSqrt, ivec2, log, log2, max, min, mix, mod, positionGeometry,
  renderGroup, sin, smoothstep, texture, uniform, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { causticMapFits } from '../../core/textureBudget'
import { resolvedQualityProfile } from '../../core/quality'
import {
  CAUSTIC_LOOP_SECONDS, CAUSTIC_MAP_BLUR, CAUSTIC_MAP_DEEP, CAUSTIC_MAP_SHALLOW, CAUSTIC_MAP_SOFT, CAUSTIC_MAP_TILE, CAUSTIC_MAP_WAVES, CAUSTIC_PEAK,
  WATER_BEND, WATER_DISPERSION, causticFilter,
} from './causticOptics'
import {
  CAUSTIC_FADE_TO, CAUSTIC_NO_LEVEL, type CausticDiscMask, type CausticRiverSegmentMask,
} from './waterEffectsMath'
import { nearestImage } from '../../../shared/wrap'

type N = any // TSL node

/** Shader caustic cutoff is 160 m (`distSq < 25600` in underwater.ts); pad by 20 m for motion and waves. */
export const CAUSTIC_VISIBILITY_REACH = 180
/** Static angular padding (radians, 8 degrees) outside every viewport edge so water never pops in. */
export const CAUSTIC_FRUSTUM_BASE_PAD_RAD = (8 * Math.PI) / 180
/** Additional angular padding cap (radians, +12 degrees) added dynamically during fast camera turns. */
export const CAUSTIC_FRUSTUM_TURN_PAD_MAX_RAD = (12 * Math.PI) / 180
/** Seconds to keep CausticMap.draw alive after sunlit water leaves the padded frustum (#1646). */
export const CAUSTIC_VISIBILITY_HOLD_S = 2.0
/** World-fixed coarse wet/dry cell size in metres (evaluated lazily at 2 m sub-sampling). */
export const CAUSTIC_GRID_CELL = 16
/** Sub-samples per axis inside each coarse cell (8 x 8 = 2 m spacing, guaranteed hit for strips >= 4 m). */
const GRID_SUBSAMPLES = 8
/** Vertical padding (metres) around elevated water surfaces and caustic bed depths. */
const SURFACE_PAD = 4
/** Shoreline elevation tolerance (metres) above sea level when scanning terrain for coastal shallows. */
const SHORE_MARGIN = 0.5
/** Half-angle clamp (radians, ~86.4 degrees) keeping frustum tangents finite. */
const MAX_HALF_ANGLE = Math.PI * 0.48
/** Grid half-extent in cells when terrain does not wrap (covers [-1024, +1024] m). */
const NON_WRAP_COLS = 128
const NON_WRAP_HALF = NON_WRAP_COLS >> 1

export interface CausticVisibilityCavern {
  centreX: number
  centreZ: number
  clearRadius: number
  y: number
  exitY?: number
  submerged?: boolean
  coastalGrotto?: boolean
}

/**
 * World-fixed coarse wet/dry cell cache (#1646). Each cell (~16 m) is evaluated lazily once at
 * 2 m sub-sampling so narrow creeks, coastal coves, and Mire's shallow lane (~5.55 m) cannot fall
 * between camera-relative sample points, while steady dry-land frames pay one byte read per cell.
 */
export class WetBedGrid {
  private cols = 0
  private cellSize = CAUSTIC_GRID_CELL
  private wraps = false
  private sea = NaN
  private version = -1
  private hasInland = false
  private state = new Uint8Array(0)
  private topY = new Float32Array(0)
  private botY = new Float32Array(0)
  /** Number of cold cell evaluations performed since last clear (for tests and telemetry). */
  evals = 0

  /** Sync grid dimensions and invalidate when world wrap, sea level, inland flag, or terrain version changes. */
  sync(wrapSize: number, sea: number, version: number, hasInland = false): void {
    const wraps = wrapSize > 0 && Number.isFinite(wrapSize)
    const cols = wraps ? Math.max(1, Math.round(wrapSize / CAUSTIC_GRID_CELL)) : NON_WRAP_COLS
    const cellSize = wraps ? wrapSize / cols : CAUSTIC_GRID_CELL
    const seaChanged = (Number.isFinite(sea) !== Number.isFinite(this.sea))
      || (Number.isFinite(sea) && Math.abs(sea - this.sea) > 1e-4)
    if (cols !== this.cols || wraps !== this.wraps) {
      this.cols = cols
      this.wraps = wraps
      this.cellSize = cellSize
      this.state = new Uint8Array(cols * cols)
      this.topY = new Float32Array(cols * cols)
      this.botY = new Float32Array(cols * cols)
      this.sea = sea
      this.version = version
      this.hasInland = hasInland
      this.evals = 0
      return
    }
    if (seaChanged || version !== this.version || hasInland !== this.hasInland) {
      this.cellSize = cellSize
      this.sea = sea
      this.version = version
      this.hasInland = hasInland
      this.state.fill(0)
      this.evals = 0
    }
  }

  /** Clear cached cell states (called on world reset and Build Mode terrain reshapes). */
  clear(): void {
    if (this.state.length > 0) this.state.fill(0)
    this.evals = 0
  }

  get spacing(): number { return this.cellSize > 0 ? this.cellSize : CAUSTIC_GRID_CELL }

  /** Flat slot index for world cell (ix, iz), or -1 if outside the non-wrapping cache window. */
  slot(ix: number, iz: number): number {
    const cols = this.cols
    if (cols <= 0) return -1
    if (this.wraps) {
      const wx = ((ix % cols) + cols) % cols
      const wz = ((iz % cols) + cols) % cols
      return wz * cols + wx
    }
    const ox = ix + NON_WRAP_HALF
    const oz = iz + NON_WRAP_HALF
    if (ox < 0 || ox >= cols || oz < 0 || oz >= cols) return -1
    return oz * cols + ox
  }

  peekState(slot: number): number { return this.state[slot] }
  peekTopY(slot: number): number { return this.topY[slot] }
  peekBotY(slot: number): number { return this.botY[slot] }

  storeDry(slot: number): void {
    this.state[slot] = 1
  }

  storeWet(slot: number, minSurf: number, maxSurf: number): void {
    this.state[slot] = 2
    this.topY[slot] = maxSurf
    this.botY[slot] = minSurf - CAUSTIC_FADE_TO - SURFACE_PAD
  }
}

export interface CausticBedVisibilityInput {
  /** Camera world position. */
  camX: number
  camY: number
  camZ: number
  /** Camera world orthonormal basis: right (R), up (U), forward (F). */
  rx: number; ry: number; rz: number
  ux: number; uy: number; uz: number
  fx: number; fy: number; fz: number
  /** Vertical field of view in degrees, and viewport width / height. */
  fovDeg: number
  aspect: number
  /** Extra angular pad in radians for fast camera turns (>= 0). */
  turnPadRad?: number
  /** True when the lens is submerged, in a waterline split band, or inside a seabed dome pocket. */
  underwater: boolean
  /** Active sea surface height for bed caustics, or CAUSTIC_NO_LEVEL when sea has no open water. */
  bedSeaLevel: number
  /** Active elevated lake/tarn/pool/cave-pool caustic disc, or null. */
  disc: Readonly<CausticDiscMask> | null
  /** Active local elevated river capsule segments (0..CAUSTIC_RIVER_SLOTS). */
  riverSegs: readonly Readonly<CausticRiverSegmentMask>[]
  /** Optional terrain height query to distinguish open sea from waterless inland terrain. */
  heightAt?: (x: number, z: number) => number
  /** Optional elevated inland water surface query (> CAUSTIC_NO_LEVEL where wet, else CAUSTIC_NO_LEVEL). */
  inlandWaterAt?: (x: number, z: number) => number
  /** Upper bound on elevated inland water surface height in this world (CAUSTIC_NO_LEVEL when none). */
  maxInlandSurface?: number
  /** Optional persistent world-fixed wet/dry grid cache (synced by caller). */
  wetGrid?: WetBedGrid
  /** Optional caverns list so submerged sea caves and coastal tide-grottos keep the map live. */
  caverns?: readonly CausticVisibilityCavern[]
  /** World tile wrap size in metres (0 when non-wrapping). */
  wrapSize?: number
}

// Reusable module-level scratch buffers for zero-allocation, zero-closure per-frame visibility checks.
const PLANE_NX = new Float64Array(5)
const PLANE_NY = new Float64Array(5)
const PLANE_NZ = new Float64Array(5)
const RAY_BOUNDS = { minY: 1, maxY: -1, minX: 0, maxX: 0, minZ: 0, maxZ: 0 }
const CELL_EVAL = { wet: false, minSurf: Infinity, maxSurf: -Infinity }

function evalRayY(fy: number, ry: number, uy: number, u: number, v: number): number {
  return (fy + u * ry + v * uy) / Math.hypot(1, u, v)
}

function updateRayY(y: number): void {
  if (y < RAY_BOUNDS.minY) RAY_BOUNDS.minY = y
  if (y > RAY_BOUNDS.maxY) RAY_BOUNDS.maxY = y
}

function updateFrustumRayXZ(
  camX: number, camZ: number, reach: number,
  fx: number, fy: number, fz: number,
  rx: number, ry: number, rz: number,
  ux: number, uy: number, uz: number,
  u: number, v: number,
): void {
  const dx = fx + u * rx + v * ux
  const dy = fy + u * ry + v * uy
  const dz = fz + u * rz + v * uz
  const invLen = reach / (Math.hypot(dx, dy, dz) || 1)
  const px = camX + dx * invLen
  const pz = camZ + dz * invLen
  if (px < RAY_BOUNDS.minX) RAY_BOUNDS.minX = px
  if (px > RAY_BOUNDS.maxX) RAY_BOUNDS.maxX = px
  if (pz < RAY_BOUNDS.minZ) RAY_BOUNDS.minZ = pz
  if (pz > RAY_BOUNDS.maxZ) RAY_BOUNDS.maxZ = pz
}

function aabbInPaddedFrustum(
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  camX: number, camY: number, camZ: number,
  minFrustumY: number, maxFrustumY: number,
  reachSq: number, wide: boolean,
): boolean {
  const cx = camX < minX ? minX : camX > maxX ? maxX : camX
  const cy = camY < minY ? minY : camY > maxY ? maxY : camY
  const cz = camZ < minZ ? minZ : camZ > maxZ ? maxZ : camZ
  const dx = cx - camX, dy = cy - camY, dz = cz - camZ
  if (dx * dx + dy * dy + dz * dz > reachSq) return false
  if (maxY < minFrustumY || minY > maxFrustumY) return false
  if (wide) return true
  for (let i = 0; i < 5; i++) {
    const nx = PLANE_NX[i], ny = PLANE_NY[i], nz = PLANE_NZ[i]
    const px = nx >= 0 ? minX : maxX
    const py = ny >= 0 ? minY : maxY
    const pz = nz >= 0 ? minZ : maxZ
    if ((px - camX) * nx + (py - camY) * ny + (pz - camZ) * nz > 0) return false
  }
  return true
}

function cardinalInFrustum(dx: number, dz: number): boolean {
  for (let i = 0; i < 5; i++) {
    if (dx * PLANE_NX[i] + dz * PLANE_NZ[i] > 0) return false
  }
  return true
}

function evaluateCoarseCell(
  x0: number, z0: number, cellSize: number,
  hasSea: boolean, sl: number, wetCut: number,
  heightAt: ((x: number, z: number) => number) | undefined,
  inlandWaterAt: ((x: number, z: number) => number) | undefined,
): void {
  CELL_EVAL.wet = false
  CELL_EVAL.minSurf = Infinity
  CELL_EVAL.maxSurf = -Infinity
  const step = cellSize / GRID_SUBSAMPLES
  const half = step * 0.5
  for (let j = 0; j < GRID_SUBSAMPLES; j++) {
    const sz = z0 + half + j * step
    for (let i = 0; i < GRID_SUBSAMPLES; i++) {
      const sx = x0 + half + i * step
      if (hasSea && heightAt && heightAt(sx, sz) < wetCut) {
        CELL_EVAL.wet = true
        if (sl < CELL_EVAL.minSurf) CELL_EVAL.minSurf = sl
        if (sl > CELL_EVAL.maxSurf) CELL_EVAL.maxSurf = sl
        if (!inlandWaterAt) return
      }
      if (inlandWaterAt) {
        const ly = inlandWaterAt(sx, sz)
        if (ly > CAUSTIC_NO_LEVEL * 0.5) {
          CELL_EVAL.wet = true
          if (ly < CELL_EVAL.minSurf) CELL_EVAL.minSurf = ly
          if (ly > CELL_EVAL.maxSurf) CELL_EVAL.maxSurf = ly
        }
      }
    }
  }
}

/**
 * Generous visibility check for whether any sunlit underwater bed can appear in (or turn into)
 * the current frame (#1646). Uses a world-fixed coarse wet/dry grid lazily evaluated at 2 m
 * sub-sampling so narrow creeks and Mire's shallow lane never slip between samples, with zero
 * per-frame allocations or closures.
 */
export function causticBedVisible(input: CausticBedVisibilityInput): boolean {
  if (input.underwater) return true

  const hasSea = input.bedSeaLevel > CAUSTIC_NO_LEVEL * 0.5
  const hasDisc = input.disc !== null && input.disc.radiusSq > 0
  const hasRivers = input.riverSegs.length > 0
  const hasInlandGrid = input.inlandWaterAt !== undefined
  if (!hasSea && !hasDisc && !hasRivers && !hasInlandGrid) return false

  const { camX, camY, camZ, rx, ry, rz, ux, uy, uz, fx, fy, fz } = input
  const fovDeg = Number.isFinite(input.fovDeg) && input.fovDeg > 1 ? input.fovDeg : 60
  const aspect = Number.isFinite(input.aspect) && input.aspect > 0.05 ? input.aspect : 16 / 9
  const extraTurn = Number.isFinite(input.turnPadRad) && (input.turnPadRad as number) > 0
    ? Math.min(CAUSTIC_FRUSTUM_TURN_PAD_MAX_RAD, input.turnPadRad as number)
    : 0
  const padRad = CAUSTIC_FRUSTUM_BASE_PAD_RAD + extraTurn

  const halfV = (fovDeg * Math.PI) / 360
  const halfH = Math.atan(Math.tan(halfV) * aspect)
  const rawPadV = halfV + padRad
  const rawPadH = halfH + padRad
  const wide = rawPadV >= MAX_HALF_ANGLE || rawPadH >= MAX_HALF_ANGLE
  const padV = Math.min(MAX_HALF_ANGLE, rawPadV)
  const padH = Math.min(MAX_HALF_ANGLE, rawPadH)
  const cosV = Math.cos(padV), sinV = Math.sin(padV), tanV = sinV / cosV
  const cosH = Math.cos(padH), sinH = Math.sin(padH), tanH = sinH / cosH

  // Five outward-facing frustum planes passing through the camera origin.
  PLANE_NX[0] = -fx; PLANE_NY[0] = -fy; PLANE_NZ[0] = -fz
  PLANE_NX[1] = rx * cosH - fx * sinH; PLANE_NY[1] = ry * cosH - fy * sinH; PLANE_NZ[1] = rz * cosH - fz * sinH
  PLANE_NX[2] = -rx * cosH - fx * sinH; PLANE_NY[2] = -ry * cosH - fy * sinH; PLANE_NZ[2] = -rz * cosH - fz * sinH
  PLANE_NX[3] = ux * cosV - fx * sinV; PLANE_NY[3] = uy * cosV - fy * sinV; PLANE_NZ[3] = uz * cosV - fz * sinV
  PLANE_NX[4] = -ux * cosV - fx * sinV; PLANE_NY[4] = -uy * cosV - fy * sinV; PLANE_NZ[4] = -uz * cosV - fz * sinV

  // Exact minimum and maximum Y slope of unit rays inside the padded frustum (zero closures).
  RAY_BOUNDS.minY = 1
  RAY_BOUNDS.maxY = -1
  let nadirInside = false
  if (wide) {
    RAY_BOUNDS.minY = -1; RAY_BOUNDS.maxY = 1; nadirInside = true
  } else {
    if (fy < 0 && Math.abs(ry) <= -fy * tanH && Math.abs(uy) <= -fy * tanV) {
      RAY_BOUNDS.minY = -1; nadirInside = true
    }
    if (fy > 0 && Math.abs(ry) <= fy * tanH && Math.abs(uy) <= fy * tanV) {
      RAY_BOUNDS.maxY = 1
    }
    updateRayY(evalRayY(fy, ry, uy, -tanH, -tanV))
    updateRayY(evalRayY(fy, ry, uy, tanH, -tanV))
    updateRayY(evalRayY(fy, ry, uy, -tanH, tanV))
    updateRayY(evalRayY(fy, ry, uy, tanH, tanV))
    for (let s = -1; s <= 1; s += 2) {
      const v = s * tanV
      const aV = fy + v * uy, cV = 1 + v * v
      updateRayY(evalRayY(fy, ry, uy, 0, v))
      if (Math.abs(aV) > 1e-8) {
        const uOpt = Math.max(-tanH, Math.min(tanH, (ry * cV) / aV))
        updateRayY(evalRayY(fy, ry, uy, uOpt, v))
      }
      const u = s * tanH
      const aU = fy + u * ry, cU = 1 + u * u
      updateRayY(evalRayY(fy, ry, uy, u, 0))
      if (Math.abs(aU) > 1e-8) {
        const vOpt = Math.max(-tanV, Math.min(tanV, (uy * cU) / aU))
        updateRayY(evalRayY(fy, ry, uy, u, vOpt))
      }
    }
  }

  const reach = CAUSTIC_VISIBILITY_REACH
  const reachSq = reach * reach
  const minFrustumY = camY + (RAY_BOUNDS.minY < 0 ? RAY_BOUNDS.minY * reach : 0)
  const maxFrustumY = camY + (RAY_BOUNDS.maxY > 0 ? RAY_BOUNDS.maxY * reach : 0)

  // 1. Active elevated lake, tarn, pond, pool, river-source pool, or elevated cave spring pool.
  if (hasDisc) {
    const d = input.disc!
    const r = Math.sqrt(d.radiusSq) + 2
    const surfTop = d.surface + Math.min(SURFACE_PAD, camY > d.surface ? Math.max(0.25, (camY - d.surface) * 0.5) : SURFACE_PAD)
    if (aabbInPaddedFrustum(
      d.cx - r, d.surface - CAUSTIC_FADE_TO - SURFACE_PAD, d.cz - r,
      d.cx + r, surfTop, d.cz + r,
      camX, camY, camZ, minFrustumY, maxFrustumY, reachSq, wide,
    )) return true
  }

  // 2. Active local elevated river / stream capsule segments.
  for (let i = 0; i < input.riverSegs.length; i++) {
    const s = input.riverSegs[i]
    if (!(s.hwSq > 0)) continue
    const hw = Math.sqrt(s.hwSq) + 2
    const bx = s.ax + s.dx, by = s.ay + s.dy, bz = s.az + s.dz
    const topY = Math.max(s.ay, by)
    const surfTop = topY + Math.min(SURFACE_PAD, camY > topY ? Math.max(0.25, (camY - topY) * 0.5) : SURFACE_PAD)
    if (aabbInPaddedFrustum(
      Math.min(s.ax, bx) - hw, Math.min(s.ay, by) - CAUSTIC_FADE_TO - SURFACE_PAD, Math.min(s.az, bz) - hw,
      Math.max(s.ax, bx) + hw, surfTop, Math.max(s.az, bz) + hw,
      camX, camY, camZ, minFrustumY, maxFrustumY, reachSq, wide,
    )) return true
  }

  if (!hasSea && !hasInlandGrid) return false

  const sl = hasSea ? input.bedSeaLevel : CAUSTIC_NO_LEVEL
  const seaTop = hasSea ? sl + (camY > sl ? Math.min(2.0, Math.max(0.25, (camY - sl) * 0.5)) : 2.0) : CAUSTIC_NO_LEVEL
  const seaBot = hasSea ? sl - CAUSTIC_FADE_TO - SURFACE_PAD : CAUSTIC_NO_LEVEL
  const maxInland = hasInlandGrid && input.maxInlandSurface !== undefined && input.maxInlandSurface > CAUSTIC_NO_LEVEL * 0.5
    ? input.maxInlandSurface + SURFACE_PAD
    : CAUSTIC_NO_LEVEL
  const upperSlabY = hasInlandGrid ? Math.max(seaTop, maxInland) : seaTop
  const lowerSlabY = hasSea ? seaBot : (hasInlandGrid ? -1e4 : seaBot)

  // Fast sky-only / high-altitude rejection before touching any grid cell.
  if (minFrustumY > upperSlabY || maxFrustumY < lowerSlabY) return false

  // 3a. Sea caves and coastal tide-grottos whose carved floor drops under sea level beneath a dry roof.
  if (hasSea && minFrustumY <= seaTop && maxFrustumY >= seaBot) {
    const caverns = input.caverns
    if (caverns && caverns.length > 0) {
      const wrap = input.wrapSize && input.wrapSize > 0 ? input.wrapSize : 0
      for (let i = 0; i < caverns.length; i++) {
        const c = caverns[i]
        if (!c.submerged && !c.coastalGrotto && !(c.y < sl) && !(c.exitY !== undefined && c.exitY < sl)) continue
        const wx = wrap > 0 ? nearestImage(c.centreX, camX, wrap) : c.centreX
        const wz = wrap > 0 ? nearestImage(c.centreZ, camZ, wrap) : c.centreZ
        const cr = Math.max(4, c.clearRadius) + 4
        if (aabbInPaddedFrustum(
          wx - cr, seaBot, wz - cr,
          wx + cr, seaTop, wz + cr,
          camX, camY, camZ, minFrustumY, maxFrustumY, reachSq, wide,
        )) return true
      }
    }
  }

  const heightAt = input.heightAt
  const inlandWaterAt = input.inlandWaterAt
  if (!heightAt && !inlandWaterAt) return hasSea && minFrustumY <= seaTop && maxFrustumY >= seaBot

  // 3b. Conservative XZ bounding box of the padded frustum within reach.
  if (wide || nadirInside) {
    RAY_BOUNDS.minX = camX - reach
    RAY_BOUNDS.maxX = camX + reach
    RAY_BOUNDS.minZ = camZ - reach
    RAY_BOUNDS.maxZ = camZ + reach
  } else {
    RAY_BOUNDS.minX = camX; RAY_BOUNDS.maxX = camX
    RAY_BOUNDS.minZ = camZ; RAY_BOUNDS.maxZ = camZ
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, 0, 0)
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, -tanH, -tanV)
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, tanH, -tanV)
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, -tanH, tanV)
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, tanH, tanV)
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, 0, -tanV)
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, 0, tanV)
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, -tanH, 0)
    updateFrustumRayXZ(camX, camZ, reach, fx, fy, fz, rx, ry, rz, ux, uy, uz, tanH, 0)
    if (cardinalInFrustum(1, 0)) RAY_BOUNDS.maxX = camX + reach
    if (cardinalInFrustum(-1, 0)) RAY_BOUNDS.minX = camX - reach
    if (cardinalInFrustum(0, 1)) RAY_BOUNDS.maxZ = camZ + reach
    if (cardinalInFrustum(0, -1)) RAY_BOUNDS.minZ = camZ - reach
  }

  // 3c. World-fixed coarse wet/dry cell traversal (zero allocations, 1 byte check for warm dry cells).
  const grid = input.wetGrid
  const cellSize = grid ? grid.spacing : CAUSTIC_GRID_CELL
  const invCell = 1 / cellSize
  const ix0 = Math.floor(RAY_BOUNDS.minX * invCell)
  const ix1 = Math.floor(RAY_BOUNDS.maxX * invCell)
  const iz0 = Math.floor(RAY_BOUNDS.minZ * invCell)
  const iz1 = Math.floor(RAY_BOUNDS.maxZ * invCell)
  const wetCut = sl + SHORE_MARGIN

  for (let iz = iz0; iz <= iz1; iz++) {
    const z0 = iz * cellSize
    const z1 = z0 + cellSize
    for (let ix = ix0; ix <= ix1; ix++) {
      const slot = grid ? grid.slot(ix, iz) : -1
      const cached = slot >= 0 ? grid!.peekState(slot) : 0
      if (cached === 1) continue

      const x0 = ix * cellSize
      const x1 = x0 + cellSize

      if (cached === 2) {
        const surf = grid!.peekTopY(slot)
        const cTop = surf + (camY > surf ? Math.min(2.0, Math.max(0.25, (camY - surf) * 0.5)) : SURFACE_PAD)
        if (aabbInPaddedFrustum(
          x0, grid!.peekBotY(slot), z0,
          x1, cTop, z1,
          camX, camY, camZ, minFrustumY, maxFrustumY, reachSq, wide,
        )) return true
        continue
      }

      // Cold cell: only evaluate its 2 m sub-grid if the cell intersects the padded frustum.
      if (!aabbInPaddedFrustum(
        x0, lowerSlabY, z0,
        x1, upperSlabY, z1,
        camX, camY, camZ, minFrustumY, maxFrustumY, reachSq, wide,
      )) continue

      evaluateCoarseCell(x0, z0, cellSize, hasSea, sl, wetCut, heightAt, inlandWaterAt)
      if (grid && slot >= 0) {
        grid.evals++
        if (CELL_EVAL.wet) grid.storeWet(slot, CELL_EVAL.minSurf, CELL_EVAL.maxSurf)
        else grid.storeDry(slot)
      }
      if (CELL_EVAL.wet) {
        const surf = CELL_EVAL.maxSurf
        const cTop = surf + (camY > surf ? Math.min(2.0, Math.max(0.25, (camY - surf) * 0.5)) : SURFACE_PAD)
        const cBot = CELL_EVAL.minSurf - CAUSTIC_FADE_TO - SURFACE_PAD
        if (aabbInPaddedFrustum(
          x0, cBot, z0,
          x1, cTop, z1,
          camX, camY, camZ, minFrustumY, maxFrustumY, reachSq, wide,
        )) return true
      }
    }
  }
  return false
}

/** The traced map on a device that can carry it: 1 draws it, 0 keeps the per-pixel form. A level sets it (core/quality.ts). */
export const waterCausticMap = defineParam({ id: 'water.causticMap', label: 'Traced caustic map (desktop, WebGPU)', group: 'Water', scope: 'client', default: 1, min: 0, max: 1, step: 1 })

/** Texels across one copy of the map: 1.6 cm each over the 12 m tile. */
export const CAUSTIC_MAP_TEXELS = 768
/** Cells across the surface grid. About 330,000 triangles a frame for the two copies. */
export const CAUSTIC_MAP_GRID = 288
/** Metres the grid reaches past the tile on every side, so rays bent in from a neighbouring copy are drawn too. */
const MARGIN = 1.25
/** The smallest size of the map a pixel may read: 24 texels a tile, where a copy still fills whole texels. */
const MOST_LEVEL = 5

let target: T.RenderTarget | null = null
function mapTarget(): T.RenderTarget {
  if (target) return target
  target = new T.RenderTarget(CAUSTIC_MAP_TEXELS * 2, CAUSTIC_MAP_TEXELS, {
    type: T.HalfFloatType, format: T.RGBAFormat, minFilter: T.NearestFilter, magFilter: T.NearestFilter,
    depthBuffer: false, generateMipmaps: true, colorSpace: T.NoColorSpace,
  })
  target.texture.name = 'Caustic map'
  return target
}

/** 1 while this frame's map is drawn and the level asks for it. Shaders built without the map never read it. */
const onValue = { value: 0 }
const mapOn: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => onValue.value)

/**
 * Whether the shader being built may read the map: WebGPU, a desktop, and a device with a texture to
 * spare beside the ground's richest shader and all its sun cascades. Fixed for the visit.
 */
export function causticMapCompiled(builder: N): boolean {
  return builder?.renderer?.backend?.isWebGPUBackend === true && causticMapDevice()
}
/** The same, for the code that draws the map: no renderer, no map. */
export function causticMapDevice(webgpu = true): boolean {
  return webgpu && causticMapFits() && resolvedQualityProfile() === 'desktop'
}

/**
 * The light at a point of the bed from the map, red, green and blue, as multiples of the unfocused
 * light. `at` is where the point's sunlight entered the water (metres), `depth` the metres of water
 * along its ray, `footprint` half the width of the pixel on the bed, `distance` metres from the lens.
 */
export function causticMapLight(at: N, depth: N, footprint: N, distance: N): N {
  const map: N = texture(mapTarget().texture)
  /** One filtered read of one copy at one size: four texels, wrapped inside the copy by hand. */
  const tap = (uv: N, layer: N, level: N): N => {
    const size = float(CAUSTIC_MAP_TEXELS).mul(exp2(level.negate())).toVar()
    const c: N = fract(uv).mul(size).sub(0.5).toVar()
    const i0: N = floor(c).toVar(), f: N = c.sub(i0).toVar()
    const x0 = mod(i0.x.add(size), size).add(layer.mul(size)).toVar(), x1 = mod(i0.x.add(size).add(1), size).add(layer.mul(size)).toVar()
    const y0 = mod(i0.y.add(size), size).toVar(), y1 = mod(i0.y.add(size).add(1), size).toVar()
    const at4 = (x: N, y: N): N => map.load(ivec2(int(x), int(y))).level(int(level)).rgb
    return mix(mix(at4(x0, y0), at4(x1, y0), f.x), mix(at4(x0, y1), at4(x1, y1), f.x), f.y)
  }
  return Fn(() => {
    const texel = CAUSTIC_MAP_TILE / CAUSTIC_MAP_TEXELS
    // Past the deep copy's depth the light goes on softening; the pixel's own size on the bed softens it too.
    const extra = max(depth.sub(CAUSTIC_MAP_DEEP), 0).mul(0.016)
    const sigma = footprint.mul(footprint).add(extra.mul(extra)).sqrt()
    const lod = log2(max(sigma.mul(2.2 / texel), 2.4)).min(MOST_LEVEL).toVar()
    const fine = floor(lod).toVar(), between = lod.sub(fine).toVar(), coarse = min(fine.add(1), MOST_LEVEL).toVar()
    const deep = smoothstep(0, 1, log(max(depth, 0.01).div(CAUSTIC_MAP_SHALLOW)).div(Math.log(CAUSTIC_MAP_DEEP / CAUSTIC_MAP_SHALLOW)).clamp(0, 1)).toVar()
    const copies = (uv: N, level: N): N => {
      const sum = vec3(0).toVar()
      If(deep.lessThan(0.999), () => { sum.addAssign(tap(uv, float(0), level).mul(float(1).sub(deep))) })
      If(deep.greaterThan(0.001), () => { sum.addAssign(tap(uv, float(1), level).mul(deep)) })
      return sum
    }
    const uv = at.div(CAUSTIC_MAP_TILE).toVar()
    const light = mix(copies(uv, fine), copies(uv, coarse), between).toVar()
    // Far off, a second reading of the map, turned and at another scale, is mixed in: two patterns
    // that never line up, so the tile's repeat cannot draw rows toward the horizon. Mixing halves
    // the swing, which is put back.
    const far = smoothstep(14, 40, distance).mul(0.5).toVar()
    If(far.greaterThan(0.001), () => {
      const turned = vec2(uv.x.mul(0.7986).sub(uv.y.mul(0.6018)), uv.x.mul(0.6018).add(uv.y.mul(0.7986))).mul(0.731).add(vec2(0.37, 0.61))
      const second = copies(turned, coarse)
      const kept = inverseSqrt(float(1).sub(far).mul(float(1).sub(far)).add(far.mul(far)))
      light.assign(mix(light, second, far).sub(1).mul(kept).add(1).max(0))
    })
    // Just under the surface the rays have not yet met: the pattern grows in with depth.
    return mix(vec3(1), light, min(depth.div(CAUSTIC_MAP_SHALLOW), 1)).min(CAUSTIC_PEAK + 3)
  })()
}

/** The uniform a lit shader tests to choose the map over the per-pixel form. */
export const causticMapOn: N = mapOn

/** Draws the map. One for the game; it holds nothing until the first draw. */
export class CausticMap {
  private scene: T.Scene | null = null
  private camera: T.OrthographicCamera | null = null
  private mesh: T.InstancedMesh | null = null
  private readonly seconds = { value: 0 }
  private readonly savedClear = new T.Color()
  /** Draws this visit, for the frame-cost report and the tests. */
  draws = 0

  private build(): void {
    const n = CAUSTIC_MAP_GRID, from = -MARGIN, span = CAUSTIC_MAP_TILE + MARGIN * 2
    const positions = new Float32Array((n + 1) * (n + 1) * 3)
    for (let j = 0, p = 0; j <= n; j++) for (let i = 0; i <= n; i++) { positions[p++] = from + span * i / n; positions[p++] = from + span * j / n; positions[p++] = 0 }
    const index = new Uint32Array(n * n * 6)
    for (let j = 0, q = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1
      index[q++] = a; index[q++] = b; index[q++] = c; index[q++] = b; index[q++] = d; index[q++] = c
    }
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.BufferAttribute(positions, 3))
    geometry.setIndex(new T.BufferAttribute(index, 1))
    geometry.boundingSphere = new T.Sphere(new T.Vector3(1, 0.5, 0), 4)

    const clock: N = uniform(0).onRenderUpdate(() => this.seconds.value)
    const lens: N = varyingProperty('vec3', 'vCausticLens'), place: N = varyingProperty('vec3', 'vCausticPlace')
    const material = new T.NodeMaterial()
    material.name = 'Caustic map'
    material.positionNode = Fn(() => {
      const copy = float(instanceIndex).toVar()
      const x = positionGeometry.xy.toVar()
      const slope = vec2(0).toVar(), sxx = float(0).toVar(), sxz = float(0).toVar(), szz = float(0).toVar()
      for (const w of CAUSTIC_MAP_WAVES) {
        const k2 = w.kx * w.kx + w.kz * w.kz
        const shallow = w.amp * causticFilter(k2, CAUSTIC_MAP_BLUR * CAUSTIC_MAP_SHALLOW), deepAmp = w.amp * causticFilter(k2, CAUSTIC_MAP_BLUR * CAUSTIC_MAP_DEEP)
        const amp = mix(float(shallow), float(deepAmp), copy)
        const phase = x.x.mul(w.kx).add(x.y.mul(w.kz)).add(clock.mul(-w.turns * 2 * Math.PI / CAUSTIC_LOOP_SECONDS).add(w.phase)).toVar()
        const c = cos(phase).mul(amp).toVar(), s = sin(phase).mul(amp).toVar()
        slope.addAssign(vec2(w.kx, w.kz).mul(c))
        sxx.addAssign(s.mul(w.kx * w.kx)); sxz.addAssign(s.mul(w.kx * w.kz)); szz.addAssign(s.mul(w.kz * w.kz))
      }
      const bend = mix(float(WATER_BEND * CAUSTIC_MAP_SHALLOW), float(WATER_BEND * CAUSTIC_MAP_DEEP), copy).toVar()
      const landed = x.sub(slope.mul(bend)).div(CAUSTIC_MAP_TILE).toVar()
      lens.assign(vec3(sxx, sxz, szz))
      place.assign(vec3(landed, bend))
      // Texel row 0 is the top of the target, so the tile's z runs down the picture.
      return vec3(copy.add(landed.x), float(1).sub(landed.y), 0)
    })()
    material.fragmentNode = Fn(() => {
      // A ray that lands outside its own copy belongs to the neighbouring tile; the grid's margin draws its twin inside.
      Discard(place.x.lessThan(0).or(place.x.greaterThanEqual(1)).or(place.y.lessThan(0)).or(place.y.greaterThanEqual(1)))
      const one = (shift: number): N => {
        const e = place.z.mul(1 + shift)
        const det = e.mul(lens.x).add(1).mul(e.mul(lens.z).add(1)).sub(e.mul(lens.y).mul(e.mul(lens.y)))
        return inverseSqrt(det.mul(det).add(CAUSTIC_MAP_SOFT))
      }
      return vec4(one(-WATER_DISPERSION), one(0), one(WATER_DISPERSION), 1)
    })()
    material.blending = T.AdditiveBlending
    material.transparent = true
    material.depthTest = false
    material.depthWrite = false
    material.side = T.DoubleSide
    material.fog = false
    material.toneMapped = false

    this.mesh = new T.InstancedMesh(geometry, material, 2)
    this.mesh.name = 'caustic-map-surface'
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.scene = new T.Scene()
    this.scene.add(this.mesh)
    this.camera = new T.OrthographicCamera(0, 2, 1, 0, -1, 1)
  }

  /**
   * Draw the map for `seconds` into the waves' loop, or stand down. `wanted` is false when the level
   * does not ask for it or no water is lit; the uniform then sends every shader to the per-pixel form.
   */
  draw(renderer: T.WebGPURenderer | undefined, seconds: number, wanted: boolean): void {
    const backend = renderer?.backend as { isWebGPUBackend?: boolean } | undefined
    if (!renderer || !wanted || waterCausticMap.value < 0.5 || !causticMapDevice(backend?.isWebGPUBackend === true)) { onValue.value = 0; return }
    if (!this.mesh) this.build()
    this.seconds.value = seconds
    const saved = renderer.getRenderTarget(), clear = renderer.getClearColor(this.savedClear), alpha = renderer.getClearAlpha()
    try {
      renderer.setClearColor(0x000000, 0)
      renderer.setRenderTarget(mapTarget())
      renderer.clear()
      renderer.render(this.scene!, this.camera!)
      this.draws++
      onValue.value = 1
    } finally {
      renderer.setRenderTarget(saved)
      renderer.setClearColor(clear, alpha)
    }
  }

  /** Whether shaders are reading the map this frame. */
  get on(): boolean { return onValue.value > 0.5 }

  dispose(): void {
    onValue.value = 0
    if (this.mesh) { this.mesh.geometry.dispose(); (this.mesh.material as T.Material).dispose(); this.mesh.dispose() }
    this.mesh = null; this.scene = null; this.camera = null
  }
}
