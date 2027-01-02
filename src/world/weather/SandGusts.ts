/**
 * Bufferless `@builtin(instance_index)` / TSL wind-transport sand gusts for Desert and Mars (#1430, #2066).
 *
 * Complements Glacial/Alpine `Spindrift.ts` (never duplicates snow streams) and Mars `DustDevils.ts`:
 *  - Zero CPU per-particle updates and zero per-frame JS vertex-buffer uploads.
 *  - One static subdivided unit ribbon geometry (`PlaneGeometry(2, 2, 20, 1)`, `StaticDrawUsage`,
 *    1 vertex buffer slot) instanced via `instanceCount` (`0` off, `480` light, `1280` full);
 *    every particle's position, wind-aligned saltation hop, gust front surge, per-vertex dune
 *    draping, and grain/veil shape is reconstructed purely on the GPU from `instanceIndex`.
 *  - Zero fragment textures and zero fragment samplers; vertex-stage terrain hugging reads a
 *    lazily allocated camera-local toroidal `128x128` `R32F` height patch (`0.625 m/texel`,
 *    `80 m` span, `64 KiB` VRAM, `textureLoad`, zero samplers) scrolled incrementally as the
 *    camera moves and allocated ONLY when Desert or Mars is active with `weather.sandGusts > 0`
 *    (`0 B` VRAM on all other biomes and on Mobile Minimal..Medium).
 *  - Integrated with Mira's live wind (`prevailingWindHeading` / `prevailingWindStrength`), shared
 *    atmosphere fog (`material.fog = true`), round-planet curvature (`applyCurve`), and water
 *    transparency draw order (`registerAcrossWater(mesh, 'above')`, `#736`).
 */
import * as T from 'three/webgpu'
import {
  Fn, cameraPosition, cameraWorldMatrix, clamp, cos, float, floor, fract, instanceIndex, int, ivec2,
  max, min, mix, positionGeometry, pow, renderGroup, select, sin, smoothstep, texture, uniform,
  uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { sandGustLook, sandGusts } from '../../../shared/params'
import { flashSwitches } from '../../core/flashSwitches'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
import { fastNoise3 } from '../../core/shaderF16'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import type { Environment } from '../Environment'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { seaLevel } from '../seaLevel'
import { LOOK_DESERT_SAND } from '../terrain/aeolianSand'
import { LOOK_MARS } from '../terrain/marsRegolith'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { atmosphereValue, storminess } from './params'
import { emptyWeather, type WeatherAt, type WeatherState } from './weatherState'
import {
  FULL_STRENGTH, prevailingWindBaseHeading, prevailingWindHeading, prevailingWindStrength, weatherTime,
} from './wind'

type N = any // TSL node

/** Camera-local toroidal heightfield side length (`128x128` R32F = `64 KiB`, #2066). */
export const SAND_HEIGHT_RES = 128
/** Exact binary-float spacing (m/texel) of the camera-local height patch (`128 * 0.625 = 80 m` span). */
export const SAND_HEIGHT_CELL = 0.625
export const SAND_HEIGHT_SPAN = SAND_HEIGHT_RES * SAND_HEIGHT_CELL
/** Lengthwise subdivisions on the static unit ribbon so even 18 to 20 m strands bend cleanly over dune crests (#2066, #2090). */
export const SAND_RIBBON_SEGMENTS = 20
/**
 * Uniform-selected procedural visual looks for Desert and Mars `SandGusts` (#2090):
 *  - `0` (`baseline`): exact `#2066` (`eac161d06`) terrain-draped ribbon baseline for A/B comparison.
 *  - `1` (`filaments`): Variant A, silky Spindrift-grade dune-crest filaments (`9 to 18 m`).
 *  - `2` (`saltationBillow`): Variant B, dual-layer razor-crisp low saltation veil + rolling translucent dust billows.
 *  - `3` (`cinematic`): Variant C, sweeping Dune-style wind-shear streamers with surging gust fronts and sunset backlighting.
 */
export const SAND_GUST_LOOKS = {
  baseline: 0,
  filaments: 1,
  saltationBillow: 2,
  cinematic: 3,
} as const
export type SandGustLookId = (typeof SAND_GUST_LOOKS)[keyof typeof SAND_GUST_LOOKS]

/** Clamp and snap `weather.sandGustLook` to an integer look id in `{0, 1, 2, 3}` (uniform-only switch, #2090). */
export function sandGustLookIndex(raw = sandGustLook.value): SandGustLookId {
  if (!Number.isFinite(raw)) return SAND_GUST_LOOKS.filaments
  const clamped = Math.min(3, Math.max(0, Math.round(raw)))
  return clamped as SandGustLookId
}

/** Dual-clock internal filament flow phase rates (`rad/s`) so storm ramps never rescale elapsed time (#2090). */
export const SAND_FLOW_RATES = {
  base: 2.15,
  storm: 3.85,
} as const

/** Golden-ratio secondary hash cut splitting Variant B veils into ~64% low saltation veil and ~36% rolling billows (#2090). */
export const SAND_BILLOW_HASH = 0.3819660113
export const SAND_BILLOW_CUT = 0.64

/** Lifetime-fixed Variant B sub-layer role (`0` low saltation veil, `1` rolling billow) from `instanceIndex` alone (#2090). */
export function sandGustBillowRole(idx: number): 0 | 1 {
  return frac(idx * SAND_BILLOW_HASH + 0.17) >= SAND_BILLOW_CUT ? 1 : 0
}
/** Minimum vertical clearance floors (m) above interpolated ground so zero vertices clip into sand (#2066). */
export const SAND_MIN_CLEARANCE = 0.11
export const SAND_GRAIN_MIN_CLEARANCE = 0.08
/** Extra clearance per unit `tan(slope)` (capped at `1.2`) to clear steep slip-face facets (#2066). */
export const SAND_SLOPE_CLEARANCE_GAIN = 0.14
export const SAND_SLOPE_CLEARANCE_CAP = 1.2
/** Slope `tan(angle)` band where sand veils fade gently out against steep rocky mesa/cliff walls (#2066). */
export const SAND_SLOPE_FADE_START = 0.85
export const SAND_SLOPE_FADE_END = 1.85
/** Instance counts by `weather.sandGusts` tier (`0` off, `1` light, `2` full). */
export const SAND_GUST_COUNTS = { off: 0, light: 480, full: 1280 } as const
/** Horizontal radius (m) of the toroidal follow volume around the camera. */
export const SAND_GUST_BOX_SPAN = 56
export const SAND_GUST_HALF_SPAN = SAND_GUST_BOX_SPAN * 0.5
/** Fraction of the tier cap eligible for veils (`idx < 0.69 * cap`); upper slots are always grains (#1692 v4). */
export const SAND_VEIL_BAND_SHARE = 0.69
/** Golden-ratio hash cut inside the veil band (`fract(idx * phi) >= 0.388` -> veil, else grain, #1692 v4). */
export const SAND_VEIL_BAND_GRAIN_CUT = 0.388
const SAND_ROLE_HASH = 0.6180339887
/** Calm-end veil length, thickness, and opacity multipliers tapering to 1.0 by active storm (#1692 v3). */
export const SAND_CALM_VEIL_LEN_MUL = 1.50
export const SAND_CALM_VEIL_THICK_MUL = 0.70
export const SAND_CALM_VEIL_OPACITY_MUL = 1.80

/**
 * Shared angular phase rates (`rad/s`) for the dual-clock GPU phases (`clock * base + stormClock * storm`).
 * Separating elapsed time `clock` from storm-weighted time `stormClock` guarantees ramping storm
 * intensity never rescales historical elapsed time (#1692).
 */
export const SAND_PHASE_RATES = {
  swayBase: 0.26,
  swayStorm: 0.32,
  gustBase: 0.36,
  gustStorm: 0.68,
  hopBase: 0.65,
  hopSpread: 0.75,
  hopStorm: 1.35,
  bendBase: 0.65,
  bendStorm: 0.95,
} as const

/** Full-length cap (m) for foreground saltation grains at peak storm (`2 * halfLen <= 0.35 m`, #1692). */
export const SAND_GRAIN_HALF_LEN_BASE = 0.065
export const SAND_GRAIN_HALF_LEN_SPREAD = 0.060
export const SAND_GRAIN_LEN_CALM_SCALE = 0.80
export const SAND_GRAIN_LEN_STORM_ADD = 0.60
export const SAND_GRAIN_MAX_FULL_LENGTH =
  2 * (SAND_GRAIN_HALF_LEN_BASE + SAND_GRAIN_HALF_LEN_SPREAD) * (SAND_GRAIN_LEN_CALM_SCALE + SAND_GRAIN_LEN_STORM_ADD)

/** Foreground grain near-fade distances (m); curtains keep tighter 2.4..5.8 m fade (#1692). */
export const SAND_GRAIN_NEAR_FADE_START = 5.0
export const SAND_GRAIN_NEAR_FADE_END = 10.0
export const SAND_GRAIN_BASE_ALPHA_CALM = 0.14
export const SAND_GRAIN_BASE_ALPHA_STORM = 0.18

/**
 * Exact CPU mirror of the four dual-clock GPU phase expressions so tests can verify monotonic,
 * explosion-free phase rates across storm ramps after long elapsed sessions (#1692).
 */
export function sandGustPhasesAt(
  clockSec: number,
  stormClockSec: number,
  h2: number,
  h3: number,
): { readonly sway: number; readonly gustTime: number; readonly hop: number; readonly bend: number } {
  return {
    sway: clockSec * SAND_PHASE_RATES.swayBase + stormClockSec * SAND_PHASE_RATES.swayStorm + h2 * 6.28318,
    gustTime: clockSec * SAND_PHASE_RATES.gustBase + stormClockSec * SAND_PHASE_RATES.gustStorm,
    hop: clockSec * (SAND_PHASE_RATES.hopBase + h2 * SAND_PHASE_RATES.hopSpread)
      + stormClockSec * SAND_PHASE_RATES.hopStorm + h3 * 18.7,
    bend: clockSec * SAND_PHASE_RATES.bendBase + stormClockSec * SAND_PHASE_RATES.bendStorm,
  }
}

const frac = (x: number): number => x - Math.floor(x)

/** Tier instance cap (`1280` full, `480` light) packed into `uWind.w` for lifetime-fixed roles (#1692 v4). */
export function sandGustTierCap(tier = sandGusts.value): number {
  return tier >= 2 ? SAND_GUST_COUNTS.full : SAND_GUST_COUNTS.light
}

/**
 * Exact CPU mirror of the lifetime-fixed GPU instance role (`0` grain, `1` veil) and per-instance
 * speed scale chosen purely from `(idx, cap)` so storm ramps never flip an in-flight instance's
 * role or teleport it across the toroidal wrap box (#1692 v4).
 */
export function sandGustInstanceRole(idx: number, cap: number): {
  readonly isVeil: 0 | 1
  readonly speedScale: number
} {
  const h0 = frac(idx * 0.1031 + 0.713)
  const h1 = frac(idx * 0.11369 + h0 * 19.37)
  const h2 = frac(idx * 0.13787 + h1 * 31.19)
  const h3 = frac(h0 * 43.73 + h2 * 17.21)
  const isVeil: 0 | 1 = idx < cap * SAND_VEIL_BAND_SHARE && frac(idx * SAND_ROLE_HASH) >= SAND_VEIL_BAND_GRAIN_CUT ? 1 : 0
  const grainScale = 0.75 + h3 * 0.55
  const veilScale = 0.55 + h3 * 0.40
  return { isVeil, speedScale: isVeil ? veilScale : grainScale }
}

/**
 * Exact CPU mirror of the world-axis toroidal particle placement used in `SandGusts.buildMaterial()`
 * so tests can verify zero origin lever-arm velocity when wind heading turns far from world origin (#1692).
 */
export function sandGustParticleXZ(
  h0: number,
  h1: number,
  h2: number,
  h3: number,
  isVeil: number,
  state: {
    readonly clockSec: number
    readonly stormClockSec: number
    readonly driftX: number
    readonly driftZ: number
    readonly baseHeading: number
    readonly storm: number
  },
  camX: number,
  camZ: number,
): { readonly wx: number; readonly wz: number; readonly speedScale: number; readonly gustPhase: number } {
  const baseDx = Math.cos(state.baseHeading)
  const baseDz = Math.sin(state.baseHeading)
  const baseCrossDx = -baseDz
  const baseCrossDz = baseDx
  const grainScale = 0.75 + h3 * 0.55
  const veilScale = 0.55 + h3 * 0.40
  const speedScale = grainScale + (veilScale - grainScale) * isVeil
  const phases = sandGustPhasesAt(state.clockSec, state.stormClockSec, h2, h3)
  const sway = Math.sin(phases.sway) * (0.95 + state.storm * 0.85)
  const ox = h0 * SAND_GUST_BOX_SPAN + state.driftX * speedScale + baseCrossDx * sway
  const oz = h1 * SAND_GUST_BOX_SPAN + state.driftZ * speedScale + baseCrossDz * sway
  const wrap = (d: number): number => {
    const f = d / SAND_GUST_BOX_SPAN + 0.5
    return (f - Math.floor(f) - 0.5) * SAND_GUST_BOX_SPAN
  }
  const wx = camX + wrap(ox - camX)
  const wz = camZ + wrap(oz - camZ)
  const gustPhase = (wx * baseDx + wz * baseDz) * 0.042
    - phases.gustTime
    + Math.sin((wx * baseCrossDx + wz * baseCrossDz) * 0.065) * 1.1
  return { wx, wz, speedScale, gustPhase }
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)
const smooth01 = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0))
  return t * t * (3 - 2 * t)
}

/**
 * Exact CPU mirror of the GPU 4-tap toroidal bilinear height and slope lookup from the
 * camera-local `R32F` height patch (#2066).
 */
export function sampleSandHeightPatch(
  data: Float32Array,
  res: number,
  cell: number,
  minIx: number,
  minIz: number,
  wx: number,
  wz: number,
): { readonly h: number; readonly slope: number } {
  const invCell = 1 / cell
  const maxLocal = Math.max(0, res - 1.001)
  const patchMinX = (minIx + 0.5) * cell
  const patchMinZ = (minIz + 0.5) * cell
  const lx = Math.min(maxLocal, Math.max(0, (wx - patchMinX) * invCell))
  const lz = Math.min(maxLocal, Math.max(0, (wz - patchMinZ) * invCell))
  const ixLocal = Math.floor(lx)
  const izLocal = Math.floor(lz)
  const fx = lx - ixLocal
  const fz = lz - izLocal
  const originModX = ((minIx % res) + res) % res
  const originModZ = ((minIz % res) + res) % res
  const x0 = (ixLocal + originModX) % res
  const z0 = (izLocal + originModZ) % res
  const x1 = (x0 + 1) % res
  const z1 = (z0 + 1) % res
  const h00 = data[z0 * res + x0]
  const h10 = data[z0 * res + x1]
  const h01 = data[z1 * res + x0]
  const h11 = data[z1 * res + x1]
  const h0 = h00 + (h10 - h00) * fx
  const h1 = h01 + (h11 - h01) * fx
  const h = h0 + (h1 - h0) * fz
  const dhdx = ((h10 - h00) + ((h11 - h01) - (h10 - h00)) * fz) * invCell
  const dhdz = ((h01 - h00) + ((h11 - h10) - (h01 - h00)) * fx) * invCell
  const slope = Math.hypot(dhdx, dhdz)
  return { h, slope }
}

/**
 * Exact CPU mirror of the per-vertex terrain-draping placement for a sand veil ribbon (#2066),
 * verifying that every lengthwise station stays strictly above curved dune surfaces.
 */
export function sandGustVeilVertexAt(params: {
  readonly wx: number
  readonly wz: number
  readonly horizX: number
  readonly horizZ: number
  readonly quadX: number
  readonly quadY: number
  readonly halfLen: number
  readonly halfThick: number
  readonly h2: number
  readonly h3: number
  readonly storm: number
  readonly liftScale: number
  readonly hop: number
  readonly bendPhase: number
  readonly sampleGround: (x: number, z: number) => { readonly h: number; readonly slope: number }
}): {
  readonly vx: number
  readonly vy: number
  readonly vz: number
  readonly groundY: number
  readonly slope: number
  readonly slopeFade: number
  readonly clearance: number
} {
  const vx = params.wx + params.horizX * (params.quadX * params.halfLen)
  const vz = params.wz + params.horizZ * (params.quadX * params.halfLen)
  const { h: groundY, slope } = params.sampleGround(vx, vz)
  const slopeBoost = Math.min(slope, SAND_SLOPE_CLEARANCE_CAP) * SAND_SLOPE_CLEARANCE_GAIN
  const waveRipple = (Math.sin(params.quadX * 2.4 + params.h3 * 13.7 - params.bendPhase * 1.2) * 0.5 + 0.5)
    * (0.04 + params.storm * 0.16)
  const veilBaseLift = SAND_MIN_CLEARANCE
    + (0.03 + params.h2 * 0.22) * Math.max(params.liftScale - 0.6, 0.4)
    + params.h3 * params.storm * 1.6
    + params.hop * (0.05 + params.storm * 0.25)
    + slopeBoost
    + waveRipple
  const v = params.quadY * 0.5 + 0.5
  const vy = groundY + veilBaseLift + v * (2.0 * params.halfThick)
  const slopeFade = 1 - smooth01(SAND_SLOPE_FADE_START, SAND_SLOPE_FADE_END, slope)
  return { vx, vy, vz, groundY, slope, slopeFade, clearance: vy - groundY }
}

export interface SandGustStormProfile {
  /** Combined storm intensity in [0, 1] (0 calm, ~0.13 fresh drop-in, ~0.98+ active storm). */
  readonly storm: number
  /** Active instance density share in (0, 1] scaling `geometry.instanceCount` smoothly with storminess. */
  readonly densityShare: number
  /** Mean downwind sand drift speed in m/s (slow graceful calm drift -> sweeping storm rush). */
  readonly driftSpeed: number
  /** Vertical lift multiplier above the desert floor (1x low dune-skimming calm -> ~7.4x high storm loft). */
  readonly liftScale: number
  /** Veil length/thickness scale (1x delicate wisps -> ~1.95x sweeping storm curtains). */
  readonly veilScale: number
  /** Opacity multiplier in [0.28, 0.92] (subtle delightful default -> rich active storm). */
  readonly opacity: number
  /** Gust-wave cadence multiplier (rad/s) keeping calm motion silky and storm surges organic. */
  readonly gustPace: number
}

/**
 * Derive local storm intensity [0, 1] from live `WeatherState.at(...)` so moving storm cells
 * amplify sand density, speed, and vertical lift as they sweep across the desert (#1692).
 */
export function localStormFromWeather(sample: Pick<WeatherAt, 'solid' | 'kind' | 'rain' | 'windX' | 'windZ'> | null | undefined): number {
  if (!sample) return 0
  const solid = clamp01(sample.solid)
  const kind = clamp01(sample.kind)
  const rain = clamp01(sample.rain)
  const windMag = Number.isFinite(sample.windX) && Number.isFinite(sample.windZ)
    ? Math.hypot(sample.windX, sample.windZ)
    : 0
  const cellStorm = Math.max(rain, Math.max(0, solid - 0.35) * 1.25 * (0.4 + 0.6 * kind))
  const localWindSurge = smooth01(FULL_STRENGTH * 0.42, FULL_STRENGTH * 0.95, windMag)
  return clamp01(Math.max(cellStorm, localWindSurge * 0.85))
}

/**
 * Pure storm-synchronized response profile for Desert/Mars blowing sand (#1692).
 * At default fair-weather drop-in (`weather.storminess = 0.5`, clear sky), produces a gentle,
 * low-hugging, graceful drift; as `weather.storminess` or a local storm cell climbs toward `1`,
 * smoothly scales up density, drift speed, veil breadth, opacity, and vertical lift height.
 */
export function sandGustStormProfile(
  storminessVal: number,
  windStrength: number,
  localCellStorm = 0,
): SandGustStormProfile {
  const s = clamp01(storminessVal)
  const w = clamp01(windStrength)
  const local = clamp01(localCellStorm)
  const stormCurve = smooth01(0.32, 0.95, s)
  const windBoost = smooth01(0.45, 0.98, w)
  const storm = clamp01(Math.max(stormCurve * 0.78 + windBoost * 0.22, local * 0.92))
  return {
    storm,
    densityShare: 0.68 + 0.32 * storm,
    driftSpeed: 1.6 + 5.8 * Math.pow(storm, 1.15),
    liftScale: 1.0 + 6.4 * Math.pow(storm, 1.25),
    veilScale: 1.0 + 0.95 * storm,
    opacity: 0.34 + 0.58 * Math.pow(storm, 0.85),
    gustPace: 0.36 + 0.68 * storm,
  }
}

/** True only on Desert (`look === 1`) and Mars (`look === 9`); never duplicates Glacial/Alpine Spindrift. */
export function sandGustBiome(look: number | undefined): 'desert' | 'mars' | null {
  if (look === undefined || !Number.isFinite(look)) return null
  const r = Math.round(look)
  if (r === LOOK_DESERT_SAND) return 'desert'
  if (r === LOOK_MARS) return 'mars'
  return null
}

/** Instance count for the current `weather.sandGusts` tier, `?sandCraft=0` switch, and storm density share. */
export function sandGustInstanceCount(
  tier = sandGusts.value,
  craftOff = flashSwitches.sandCraft0,
  densityShare = 1,
): number {
  if (craftOff || !(tier > 0)) return SAND_GUST_COUNTS.off
  const cap = tier >= 2 ? SAND_GUST_COUNTS.full : SAND_GUST_COUNTS.light
  const share = clamp01(densityShare)
  if (!(share > 0)) return 0
  return Math.max(1, Math.min(cap, Math.round(cap * share)))
}

/**
 * Exact CPU mirror of the per-vertex terrain-draping placement across all 4 `weather.sandGustLook`
 * variants (`0` baseline, `1` Variant A, `2` Variant B, `3` Variant C), verifying every lengthwise
 * station on both bottom and top edges stays strictly above curved dune surfaces (#2066, #2090).
 */
export function sandGustVariantVertexAt(params: {
  readonly look: SandGustLookId
  readonly isBillow?: 0 | 1
  readonly wx: number
  readonly wz: number
  readonly windDx: number
  readonly windDz: number
  readonly quadX: number
  readonly quadY: number
  readonly h0: number
  readonly h1: number
  readonly h2: number
  readonly h3: number
  readonly storm: number
  readonly liftScale: number
  readonly veilScale: number
  readonly hop: number
  readonly bendPhase: number
  readonly sampleGround: (x: number, z: number) => { readonly h: number; readonly slope: number }
}): {
  readonly vx: number
  readonly vy: number
  readonly vz: number
  readonly groundY: number
  readonly slope: number
  readonly slopeFade: number
  readonly clearance: number
  readonly halfLen: number
  readonly halfThick: number
} {
  const calmVeil = 1 - smooth01(0.18, 0.72, params.storm)
  const isBillow = params.isBillow ?? 0
  const vEdge = params.quadY * 0.5 + 0.5
  const uEdge = params.quadX * 0.5 + 0.5

  if (params.look === SAND_GUST_LOOKS.baseline) {
    const halfLen = (1.10 + params.h3 * 1.30) * params.veilScale * (1 + calmVeil * (SAND_CALM_VEIL_LEN_MUL - 1))
    const halfThick = (0.24 + params.h2 * 0.30) * params.veilScale * (1 - calmVeil * (1 - SAND_CALM_VEIL_THICK_MUL))
    const base = sandGustVeilVertexAt({
      wx: params.wx, wz: params.wz, horizX: params.windDx, horizZ: params.windDz,
      quadX: params.quadX, quadY: params.quadY, halfLen, halfThick,
      h2: params.h2, h3: params.h3, storm: params.storm, liftScale: params.liftScale,
      hop: params.hop, bendPhase: params.bendPhase, sampleGround: params.sampleGround,
    })
    return { ...base, halfLen, halfThick }
  }

  // Organic per-ribbon wind yaw jitter (keeps true wind alignment with natural variation).
  const yawSpread = params.look === SAND_GUST_LOOKS.cinematic ? 0.24 : 0.30
  const yaw = (params.h2 - 0.5) * yawSpread
  const cy = Math.cos(yaw)
  const sy = Math.sin(yaw)
  const hx = params.windDx * cy - params.windDz * sy
  const hz = params.windDx * sy + params.windDz * cy
  const cx = -hz
  const cz = hx
  const slantSign = params.h0 < 0.5 ? -1 : 1

  let halfLen = 6.0
  let halfThick = 0.4
  let meanderAmp = 0.45
  let meanderFreq = 2.6
  let slantAmt = 0.7
  let shearAmt = 0
  let baseLift = SAND_MIN_CLEARANCE
  let crestRise = 0

  if (params.look === SAND_GUST_LOOKS.filaments) {
    halfLen = Math.min(10.0, (4.5 + params.h3 * 4.5) * (0.94 + 0.12 * params.storm))
    halfThick = (0.28 + params.h2 * 0.34) * (0.88 + 0.58 * params.storm)
    meanderAmp = 0.35 + params.h2 * 0.35
    meanderFreq = 2.6
    slantAmt = (0.55 + params.h1 * 0.50) * slantSign
    baseLift = SAND_MIN_CLEARANCE
      + (0.02 + params.h2 * 0.14) * Math.max(params.liftScale - 0.6, 0.35)
      + params.h3 * params.storm * 1.35
      + params.hop * (0.04 + params.storm * 0.20)
    crestRise = vEdge * smooth01(0.30, 1.0, uEdge) * (0.12 + params.h2 * 0.16)
  } else if (params.look === SAND_GUST_LOOKS.saltationBillow) {
    if (isBillow === 0) {
      halfLen = Math.min(9.5, (4.0 + params.h3 * 3.5) * (0.92 + 0.16 * params.storm))
      halfThick = (0.16 + params.h2 * 0.16) * (0.90 + 0.50 * params.storm)
      meanderAmp = 0.22 + params.h2 * 0.22
      meanderFreq = 3.0
      slantAmt = (0.95 + params.h1 * 0.65) * slantSign
      baseLift = SAND_MIN_CLEARANCE
        + (0.01 + params.h2 * 0.05) * Math.max(params.liftScale - 0.6, 0.30)
        + params.h3 * params.storm * 0.85
        + params.hop * (0.03 + params.storm * 0.14)
    } else {
      halfLen = Math.min(10.0, (5.2 + params.h3 * 4.2) * (0.92 + 0.12 * params.storm))
      halfThick = (0.72 + params.h2 * 0.66) * (0.90 + 0.48 * params.storm)
      meanderAmp = 0.50 + params.h2 * 0.45
      meanderFreq = 2.1
      slantAmt = (0.55 + params.h1 * 0.55) * slantSign
      baseLift = SAND_MIN_CLEARANCE
        + (0.12 + params.h2 * 0.26) * Math.max(params.liftScale - 0.5, 0.42)
        + params.h3 * params.storm * 1.85
        + params.hop * (0.06 + params.storm * 0.24)
      crestRise = Math.sin(uEdge * Math.PI) * (0.14 + params.h2 * 0.22)
    }
  } else {
    // Variant C: Cinematographic Dune Wind Streamers
    halfLen = Math.min(10.0, (5.6 + params.h3 * 4.2) * (0.94 + 0.10 * params.storm))
    halfThick = (0.38 + params.h2 * 0.44) * (0.90 + 0.52 * params.storm)
    meanderAmp = 0.55 + params.h2 * 0.55
    meanderFreq = 2.2
    slantAmt = (0.45 + params.h1 * 0.45) * slantSign
    shearAmt = vEdge * (0.75 + params.h3 * 0.90)
    baseLift = SAND_MIN_CLEARANCE
      + (0.03 + params.h2 * 0.17) * Math.max(params.liftScale - 0.6, 0.38)
      + params.h3 * params.storm * 1.65
      + params.hop * (0.05 + params.storm * 0.22)
    crestRise = vEdge * smooth01(0.25, 0.95, uEdge) * (0.26 + params.h2 * 0.32)
  }

  const meander = Math.sin(params.quadX * meanderFreq + params.h3 * 19.0 - params.bendPhase * 0.55) * meanderAmp
  const along = params.quadX * halfLen + shearAmt
  const across = meander + vEdge * slantAmt
  const vx = params.wx + hx * along + cx * across
  const vz = params.wz + hz * along + cz * across
  const { h: groundY, slope } = params.sampleGround(vx, vz)
  const slopeBoost = Math.min(slope, SAND_SLOPE_CLEARANCE_CAP) * SAND_SLOPE_CLEARANCE_GAIN
  const waveRipple = (Math.sin(params.quadX * 2.4 + params.h3 * 13.7 - params.bendPhase * 1.2) * 0.5 + 0.5)
    * (0.03 + params.storm * 0.14)
  const vy = groundY + baseLift + slopeBoost + waveRipple + crestRise + vEdge * (2.0 * halfThick)
  const slopeFade = 1 - smooth01(SAND_SLOPE_FADE_START, SAND_SLOPE_FADE_END, slope)
  return { vx, vy, vz, groundY, slope, slopeFade, clearance: vy - groundY, halfLen, halfThick }
}

/**
 * Pure CPU mirror of the minimum sunlit irradiance ratio on Variants A/B/C (#2129):
 * guarantees suspended airborne sand receives isotropic direct-sun scatter + sunlit dune bounce
 * strictly brighter than a flat sunlit dune (`sinElev / PI`) at noon (`hour 11.8`, `forward = 0`)
 * and near sunset while decaying cleanly to 0 at night (`sinElev <= 0`).
 */
export function sandGustDirectScatterFactor(sunY: number, forward: number, coreShade = 0.92): number {
  const sinElev = clamp01(sunY)
  const fwd = clamp01(forward)
  const mie = Math.pow(fwd, 3.5) * 0.78 + Math.pow(fwd, 1.4) * 0.24
  const directBase = 0.34 + 0.12 * sinElev
  return coreShade * (directBase + mie) + 0.06 * sinElev
}

const clearanceFwd = new T.Vector3()
/**
 * Keep the narrow corridor between the camera and Rey or the player's vehicle free of close-up
 * blown-sand veils (#2129, matching `Spindrift.ts` `snowClearance`). Eases smoothly back to the
 * default `2.4 m` foreground when framing open dunes or looking away from the player.
 */
export function sandClearance(camera: T.Camera, player?: T.Vector3 | null): number {
  if (!player) return 2.4
  const dx = player.x - camera.position.x
  const dy = player.y - camera.position.y
  const dz = player.z - camera.position.z
  const dist = Math.hypot(dx, dy, dz)
  if (!(dist > 2.0 && dist < 18.0)) return 2.4
  clearanceFwd.set(0, 0, -1).applyQuaternion(camera.quaternion)
  const cos = (clearanceFwd.x * dx + clearanceFwd.y * dy + clearanceFwd.z * dz) / dist
  const inView = smooth01(0.75, 0.96, cos)
  const clearDist = Math.min(dist + 0.85, 11.5)
  return 2.4 + (clearDist - 2.4) * inView * (1 - smooth01(12.0, 18.0, dist))
}

/** Desert and Mars linear sand albedo tints (sunlit airborne quartz gold vs iron-oxide butterscotch). */
export const SAND_GUST_TINTS = {
  desert: [0.92, 0.75, 0.46] as readonly [number, number, number],
  mars: [0.84, 0.50, 0.30] as readonly [number, number, number],
} as const

/** Warm sunset backlit rim tints for Desert (amber gold) and Mars/Rift (butterscotch copper, #2090). */
export const SAND_GUST_RIM_TINTS = {
  desert: [1.46, 0.94, 0.36] as readonly [number, number, number],
  mars: [1.42, 0.72, 0.32] as readonly [number, number, number],
} as const

type GustGround = Pick<Terrain, 'size' | 'heightAt' | 'liquidHeightAt' | 'lookIndex' | 'onRegenerate' | 'regeneratedByReshape'>
type GustSky = Pick<Environment, 'sunColor' | 'lightDirection' | 'horizonColor'> & {
  readonly weather?: Pick<WeatherState, 'at'>
}

function makePlaceholderHeight(): T.DataTexture {
  const tex = new T.DataTexture(new Float32Array([0]), 1, 1, T.RedFormat, T.FloatType)
  tex.name = 'sand-gust-height-empty'
  tex.minFilter = tex.magFilter = T.NearestFilter
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.generateMipmaps = false
  stampSwappableTexture(tex)
  tex.needsUpdate = true
  return tex
}

export class SandGusts implements System {
  readonly mesh: T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>
  private readonly geometry: T.InstancedBufferGeometry
  private readonly material: T.MeshBasicNodeMaterial
  private heightTex: T.DataTexture
  private readonly heightTexNode: N
  private heightAllocated = false
  private bakedWorldSize = 0
  private bakedLook: number | null = null
  private patchMinIx = 0
  private patchMinIz = 0
  private patchInitialized = false
  private dirtyHeight = true
  private disposed = false
  private readonly unlisten?: () => void

  // Uniforms updated once per frame (zero JS vertex buffer uploads).
  // x = elapsed seconds, y = integral(storm * dt) so storm ramps never rescale elapsed time (#1692).
  private readonly uClock = uniform(new T.Vector2(0, 0)).setGroup(renderGroup)
  private readonly uWind = uniform(new T.Vector4(0.82, 0.57, 0.4, SAND_GUST_COUNTS.full)).setGroup(renderGroup) // live dx, live dz, strength, tier cap
  private readonly uDrift = uniform(new T.Vector4(0, 0, 0.82, 0.57)).setGroup(renderGroup) // driftX, driftZ, baseDx, baseDz
  // invCell, texRes, seaFloor, maxLocal (texRes - 1.001 when active, 0 for 1x1 placeholder)
  private readonly uWorld = uniform(new T.Vector4(1 / SAND_HEIGHT_CELL, 1, -1e4, 0)).setGroup(renderGroup)
  // Camera-local toroidal height patch: patchMinX, patchMinZ, originModX, originModZ (#2066)
  private readonly uHeightPatch = uniform(new T.Vector4(0, 0, 0, 0)).setGroup(renderGroup)
  private readonly uTint = uniform(new T.Vector3(...SAND_GUST_TINTS.desert)).setGroup(renderGroup)
  private readonly uRimTint = uniform(new T.Vector3(...SAND_GUST_RIM_TINTS.desert)).setGroup(renderGroup)
  private readonly uSunCol = uniform(new T.Vector3(1, 0.96, 0.88)).setGroup(renderGroup)
  private readonly uSunDir = uniform(new T.Vector3(0.4, 0.8, 0.4)).setGroup(renderGroup)
  private readonly uSkyCol = uniform(new T.Vector3(0.42, 0.44, 0.48)).setGroup(renderGroup)
  private readonly uOpacity = uniform(0).setGroup(renderGroup)
  private readonly uCount = uniform(SAND_GUST_COUNTS.full).setGroup(renderGroup)
  // storm (0..1), liftScale (1..7.4), veilScale (1..1.95), gustPace (0.36..1.04)
  private readonly uStorm = uniform(new T.Vector4(0.13, 1.5, 1.12, 0.45)).setGroup(renderGroup)
  // Uniform look selector (`0` baseline, `1` Variant A, `2` Variant B, `3` Variant C): zero shader builds on switch (#2090).
  private readonly uLook = uniform(sandGustLookIndex()).setGroup(renderGroup)
  // Dynamic foreground player/Rey corridor near-fade start (m) for Looks 1..3 (#2129).
  private readonly uNearClear = uniform(2.4).setGroup(renderGroup)

  private clockSec = 0
  private stormClockSec = 0
  private driftX = 0
  private driftZ = 0
  private lastBaseHeading = 0
  private lastLiveHeading = 0
  private fade = 0
  private stormSmooth = -1
  private readonly weatherAtOut = emptyWeather()
  private lastProfile: SandGustStormProfile = sandGustStormProfile(0.5, 0.5, 0)

  constructor(
    private readonly game: Pick<Game, 'scene' | 'camera'>,
    private readonly ground: GustGround,
    private readonly sky: GustSky,
  ) {
    this.heightTex = makePlaceholderHeight()
    this.heightTexNode = texture(this.heightTex)

    // Purely static subdivided ribbon (`16x1` segments): ZERO per-instance buffers, ZERO dynamic uploads (#2066).
    const quad = new T.PlaneGeometry(2, 2, SAND_RIBBON_SEGMENTS, 1)
    this.geometry = new T.InstancedBufferGeometry()
    this.geometry.setIndex(quad.index)
    this.geometry.setAttribute('position', quad.attributes.position)
    this.geometry.setAttribute('uv', quad.attributes.uv)
    this.geometry.instanceCount = 0

    this.material = new T.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      fog: true,
    })
    this.buildMaterial()
    applyCurve(this.material)

    this.mesh = new T.Mesh(this.geometry, this.material)
    this.mesh.name = 'sand-gusts'
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    // Transparent world effect: registered above water and unregistered on dispose (#736).
    registerAcrossWater(this.mesh, 'above')
    game.scene.add(this.mesh)

    this.unlisten = ground.onRegenerate?.(() => {
      if (!ground.regeneratedByReshape?.()) {
        this.dirtyHeight = true
      }
    })
  }

  /** Number of GPU bytes currently held by the lazily allocated world heightfield (`0` when inactive). */
  get heightBytes(): number {
    return this.heightAllocated ? SAND_HEIGHT_RES * SAND_HEIGHT_RES * 4 : 0
  }

  /** Latest storm-synchronized response telemetry for diagnostics and verification tests (#1692). */
  get liveStormState(): SandGustStormProfile & { readonly instanceCount: number; readonly effectiveOpacity: number } {
    return {
      ...this.lastProfile,
      instanceCount: this.geometry.instanceCount,
      effectiveOpacity: this.uOpacity.value,
    }
  }

  /** Latest integrated clocks, 2D world drift vector, and wind headings for motion regression tests (#1692). */
  get liveMotionState(): {
    readonly clockSec: number
    readonly stormClockSec: number
    readonly driftX: number
    readonly driftZ: number
    readonly baseHeading: number
    readonly liveHeading: number
    readonly storm: number
    readonly driftSpeed: number
  } {
    return {
      clockSec: this.clockSec,
      stormClockSec: this.stormClockSec,
      driftX: this.driftX,
      driftZ: this.driftZ,
      baseHeading: this.lastBaseHeading,
      liveHeading: this.lastLiveHeading,
      storm: this.lastProfile.storm,
      driftSpeed: this.lastProfile.driftSpeed,
    }
  }

  /** Active look index (`0` baseline, `1` A, `2` B, `3` C) currently bound to `uLook` (#2090). */
  get activeLook(): SandGustLookId {
    return sandGustLookIndex(this.uLook.value)
  }

  /** Snapshot of the active camera-local height patch for quantitative terrain-draping tests (#2066). */
  get heightPatchState(): {
    readonly data: Float32Array | null
    readonly res: number
    readonly cell: number
    readonly minIx: number
    readonly minIz: number
  } {
    const raw = this.heightAllocated ? (this.heightTex.image?.data as Float32Array | undefined) : undefined
    return {
      data: raw ?? null,
      res: SAND_HEIGHT_RES,
      cell: SAND_HEIGHT_CELL,
      minIx: this.patchMinIx,
      minIz: this.patchMinIz,
    }
  }

  private buildMaterial(): void {
    // 4-tap toroidal bilinear height & slope lookup from the camera-local 0.625 m/texel patch
    // using `load` (0 samplers in vertex AND fragment, #2066).
    const sampleGroundInfo = (wx: N, wz: N): N => Fn(() => {
      const invCell = this.uWorld.x
      const res = this.uWorld.y
      const maxLocal = this.uWorld.w
      const lx = clamp(wx.sub(this.uHeightPatch.x).mul(invCell), float(0), maxLocal).toVar()
      const lz = clamp(wz.sub(this.uHeightPatch.y).mul(invCell), float(0), maxLocal).toVar()
      const ixLocal = floor(lx).toVar()
      const izLocal = floor(lz).toVar()
      const fx = lx.sub(ixLocal).toVar()
      const fz = lz.sub(izLocal).toVar()
      const resI = int(res)
      const x0 = int(ixLocal).add(int(this.uHeightPatch.z)).mod(resI)
      const z0 = int(izLocal).add(int(this.uHeightPatch.w)).mod(resI)
      const x1 = x0.add(int(1)).mod(resI)
      const z1 = z0.add(int(1)).mod(resI)
      const h00 = this.heightTexNode.load(ivec2(x0, z0)).r.toVar()
      const h10 = this.heightTexNode.load(ivec2(x1, z0)).r.toVar()
      const h01 = this.heightTexNode.load(ivec2(x0, z1)).r.toVar()
      const h11 = this.heightTexNode.load(ivec2(x1, z1)).r.toVar()
      const h0 = mix(h00, h10, fx)
      const h1 = mix(h01, h11, fx)
      const h = mix(h0, h1, fz)
      const dhdx = mix(h10.sub(h00), h11.sub(h01), fz).mul(invCell)
      const dhdz = mix(h01.sub(h00), h11.sub(h10), fx).mul(invCell)
      const slope = dhdx.mul(dhdx).add(dhdz.mul(dhdz)).max(float(0)).sqrt()
      return vec2(h, slope)
    })()

    // Deterministic Hoskins-style hash from `@builtin(instance_index)`: zero per-instance buffers.
    const idx = float(instanceIndex)
    const h0 = fract(idx.mul(0.1031).add(0.713)).toVar()
    const h1 = fract(idx.mul(0.11369).add(h0.mul(19.37))).toVar()
    const h2 = fract(idx.mul(0.13787).add(h1.mul(31.19))).toVar()
    const h3 = fract(h0.mul(43.73).add(h2.mul(17.21))).toVar()

    // Lifetime-fixed instance role chosen purely from index and tier cap (`uWind.w`) so ramping
    // storm intensity never flips an in-flight instance's role or `speedScale` (#1692 v4):
    //   - `idx < 0.69 * cap`: veil when `fract(idx * phi) >= 0.388`, else grain (~540 veils, ~343 grains at full).
    //   - `idx >= 0.69 * cap`: always grain (~397 more; full storm totals ~540 veils + ~740 grains).
    const storm = this.uStorm.x
    const cap = this.uWind.w
    const inVeilBand = idx.lessThan(cap.mul(SAND_VEIL_BAND_SHARE))
    const veilPick = fract(idx.mul(SAND_ROLE_HASH)).greaterThanEqual(SAND_VEIL_BAND_GRAIN_CUT)
    const isVeil = select(inVeilBand, select(veilPick, float(1), float(0)), float(0)).toVar()
    // Variant B lifetime-fixed sub-layer split inside veils: ~64% low saltation veil, ~36% rolling billow (#2090).
    const isBillow = select(fract(idx.mul(SAND_BILLOW_HASH).add(0.17)).greaterThanEqual(SAND_BILLOW_CUT), float(1), float(0)).toVar()
    const slotFade = float(1).sub(smoothstep(this.uCount.sub(max(this.uCount.mul(0.14), 16)), this.uCount, idx))

    // Uniform-only look weights (`isLook0 + isLook1 + isLook2 + isLook3 === 1`): switching builds ZERO shaders (#2090).
    const isLook0 = select(this.uLook.lessThan(0.5), float(1), float(0)).toVar()
    const isLook1 = select(this.uLook.sub(1.0).abs().lessThan(0.5), float(1), float(0)).toVar()
    const isLook2 = select(this.uLook.sub(2.0).abs().lessThan(0.5), float(1), float(0)).toVar()
    const isLook3 = select(this.uLook.greaterThanEqual(2.5), float(1), float(0)).toVar()
    const isNewLook = float(1).sub(isLook0).toVar()

    const windDx = this.uWind.x
    const windDz = this.uWind.y
    const driftX = this.uDrift.x
    const driftZ = this.uDrift.y
    const baseDx = this.uDrift.z
    const baseDz = this.uDrift.w
    const baseCrossDx = baseDz.negate()
    const baseCrossDz = baseDx
    const liftScale = this.uStorm.y
    const veilScale = this.uStorm.z
    // Smooth calm-end factor (1.0 at calm/default, 0.0 by storm >= 0.72) so active storm stays untouched (#1692 v3).
    const calmVeil = float(1).sub(smoothstep(0.18, 0.72, storm))

    // Individual speed multiplier: gentle stratified drift in calm air, sweeping rush in storms.
    // Dual-clock phases (`uClock.x * base + uClock.y * storm`) guarantee changing storm intensity
    // never rescales historical elapsed time (#1692).
    const speedScale = mix(float(0.75).add(h3.mul(0.55)), float(0.55).add(h3.mul(0.40)), isVeil)
    const swayPhase = this.uClock.x.mul(SAND_PHASE_RATES.swayBase)
      .add(this.uClock.y.mul(SAND_PHASE_RATES.swayStorm))
      .add(h2.mul(6.28318))
    const sway = sin(swayPhase).mul(float(0.95).add(storm.mul(0.85)))

    // Fixed world-axis toroidal wrap around camera in x and z with CPU-accumulated 2D drift:
    // eliminates the world-origin lever arm when prevailing wind heading turns far from origin (#1692).
    const worldOriginX = h0.mul(SAND_GUST_BOX_SPAN).add(driftX.mul(speedScale)).add(baseCrossDx.mul(sway))
    const worldOriginZ = h1.mul(SAND_GUST_BOX_SPAN).add(driftZ.mul(speedScale)).add(baseCrossDz.mul(sway))
    const relX = fract(worldOriginX.sub(cameraPosition.x).div(SAND_GUST_BOX_SPAN).add(0.5)).sub(0.5).mul(SAND_GUST_BOX_SPAN).toVar()
    const relZ = fract(worldOriginZ.sub(cameraPosition.z).div(SAND_GUST_BOX_SPAN).add(0.5)).sub(0.5).mul(SAND_GUST_BOX_SPAN).toVar()

    const wx = cameraPosition.x.add(relX).toVar()
    const wz = cameraPosition.z.add(relZ).toVar()

    // Travelling gust wave envelope aligned with stationary `prevailingWindBaseHeading()` so
    // live heading swings never whip the wave phase across the desert (#1692).
    const gustTimePhase = this.uClock.x.mul(SAND_PHASE_RATES.gustBase).add(this.uClock.y.mul(SAND_PHASE_RATES.gustStorm))
    const gustPhase = wx.mul(baseDx).add(wz.mul(baseDz)).mul(0.042)
      .sub(gustTimePhase)
      .add(sin(wx.mul(baseCrossDx).add(wz.mul(baseCrossDz)).mul(0.065)).mul(1.1))
    const gustWave = sin(gustPhase).mul(0.5).add(0.5).toVar()
    // Variant C sharpens gust waves into dramatic surging fronts with calm breaths between them (#2090).
    const baseGustEnv = float(0.24).add(gustWave.mul(gustWave).mul(0.76))
    const cineGustEnv = float(0.14).add(pow(gustWave, float(2.1)).mul(0.86))
    const gustEnvelope = mix(baseGustEnv, cineGustEnv, isLook3).toVar()

    const farFade = float(1).sub(smoothstep(SAND_GUST_HALF_SPAN * 0.60, SAND_GUST_HALF_SPAN * 0.96, max(relX.abs(), relZ.abs())))
    const baseActive = farFade.mul(gustEnvelope).mul(slotFade).toVar()
    const alive = select(baseActive.greaterThan(0.005), float(1), float(0))

    // Fine wind-aligned saltation grains capped at <= 0.35 m full length; terrain-hugging ribbons scaled per variant (#2090).
    const quadXY = positionGeometry.xy
    const uEdge = quadXY.x.mul(0.5).add(0.5).toVar()
    const vEdge = quadXY.y.mul(0.5).add(0.5).toVar()
    const horizDist = relX.mul(relX).add(relZ.mul(relZ)).max(float(0)).sqrt()
    const grainLen = float(SAND_GRAIN_HALF_LEN_BASE).add(h3.mul(SAND_GRAIN_HALF_LEN_SPREAD))
      .mul(float(SAND_GRAIN_LEN_CALM_SCALE).add(storm.mul(SAND_GRAIN_LEN_STORM_ADD)))
    const grainThick = float(0.011).add(h2.mul(0.010)).add(horizDist.mul(0.00050))

    // Look 0 (Baseline eac161d06): exact original 3.7 to 8 m veil dimensions.
    const veilLen0 = float(1.10).add(h3.mul(1.30)).mul(veilScale).mul(float(1).add(calmVeil.mul(SAND_CALM_VEIL_LEN_MUL - 1)))
    const veilThick0 = float(0.24).add(h2.mul(0.30)).mul(veilScale).mul(float(1).sub(calmVeil.mul(1 - SAND_CALM_VEIL_THICK_MUL)))

    // Look 1 (Variant A): 9 to 18 m silky Spindrift-grade dune-crest filament ribbons.
    const veilLen1 = min(float(10.0), float(4.5).add(h3.mul(4.5)).mul(float(0.94).add(storm.mul(0.12))))
    const veilThick1 = float(0.28).add(h2.mul(0.34)).mul(float(0.88).add(storm.mul(0.58)))

    // Look 2 (Variant B): dual-layer — razor-low saltation ribbons (8 to 15 m) + taller rolling billows (10.4 to 18.8 m).
    const veilLen2Salt = min(float(9.5), float(4.0).add(h3.mul(3.5)).mul(float(0.92).add(storm.mul(0.16))))
    const veilThick2Salt = float(0.16).add(h2.mul(0.16)).mul(float(0.90).add(storm.mul(0.50)))
    const veilLen2Billow = min(float(10.0), float(5.2).add(h3.mul(4.2)).mul(float(0.92).add(storm.mul(0.12))))
    const veilThick2Billow = float(0.72).add(h2.mul(0.66)).mul(float(0.90).add(storm.mul(0.48)))
    const veilLen2 = mix(veilLen2Salt, veilLen2Billow, isBillow)
    const veilThick2 = mix(veilThick2Salt, veilThick2Billow, isBillow)

    // Look 3 (Variant C): 11.2 to 20 m dramatic Dune-style wind-shear streamers.
    const veilLen3 = min(float(10.0), float(5.6).add(h3.mul(4.2)).mul(float(0.94).add(storm.mul(0.10))))
    const veilThick3 = float(0.38).add(h2.mul(0.44)).mul(float(0.90).add(storm.mul(0.52)))

    const veilLen = veilLen0.mul(isLook0).add(veilLen1.mul(isLook1)).add(veilLen2.mul(isLook2)).add(veilLen3.mul(isLook3))
    const veilThick = veilThick0.mul(isLook0).add(veilThick1.mul(isLook1)).add(veilThick2.mul(isLook2)).add(veilThick3.mul(isLook3))

    const streakLen = mix(grainLen, veilLen, isVeil).mul(alive).toVar()
    const streakThick = mix(grainThick, veilThick, isVeil).mul(alive).toVar()

    // Horizontal ribbon axis in XZ:
    //  - Look 0 keeps exact #1692 `camRightXZ` blend so baseline captures match eac161d06.
    //  - Looks 1/2/3 stay aligned with true live wind (+ slight per-ribbon yaw spread) and use a
    //    gentle cross-wind ribbon slant + S-curve meander so streamers stay visible from EVERY
    //    azimuth without ever flipping into broadside billboards or ridge semi-circles (#2090).
    const windXZ = vec2(windDx, windDz)
    const camRightRaw = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xz
    const camRightLen = camRightRaw.length().max(float(0.001))
    const camRightXZ = camRightRaw.div(camRightLen)
    const camUp = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize()
    const windRight = windXZ.dot(camRightXZ)
    const blendToRight = float(1).sub(smoothstep(0.35, 0.85, windRight.abs()))
    const veilSign = select(windRight.greaterThanEqual(0), float(1), float(-1))
    const veilHorizRaw0 = mix(windXZ, camRightXZ.mul(veilSign), blendToRight)
    const veilHoriz0 = veilHorizRaw0.div(veilHorizRaw0.length().max(float(0.001)))

    const yawSpread = mix(float(0.30), float(0.24), isLook3)
    const yaw = h2.sub(0.5).mul(yawSpread)
    const cy = cos(yaw)
    const sy = sin(yaw)
    const veilHorizNew = vec2(windDx.mul(cy).sub(windDz.mul(sy)), windDx.mul(sy).add(windDz.mul(cy)))
    const veilHorizXZ = mix(veilHoriz0, veilHorizNew, isNewLook)

    const horizXZ = mix(windXZ, veilHorizXZ, isVeil)
    const horizAxis = horizXZ.div(horizXZ.length().max(float(0.001))).toVar()
    const crossAxis = vec2(horizAxis.y.negate(), horizAxis.x).toVar()

    // Per-variant horizontal S-curve meander, cross-wind ribbon slant, and Variant C boundary-layer wind shear (#2090).
    const bendPhaseV = this.uClock.x.mul(SAND_PHASE_RATES.bendBase).add(this.uClock.y.mul(SAND_PHASE_RATES.bendStorm)).toVar()
    const slantSign = select(h0.lessThan(0.5), float(-1), float(1))
    const meanderAmp1 = float(0.35).add(h2.mul(0.35))
    const meanderAmp2 = mix(float(0.22).add(h2.mul(0.22)), float(0.50).add(h2.mul(0.45)), isBillow)
    const meanderAmp3 = float(0.55).add(h2.mul(0.55))
    const meanderAmp = meanderAmp1.mul(isLook1).add(meanderAmp2.mul(isLook2)).add(meanderAmp3.mul(isLook3))
    const meanderFreq = float(2.6).mul(isLook1).add(mix(float(3.0), float(2.1), isBillow).mul(isLook2)).add(float(2.2).mul(isLook3))
    const meander = sin(quadXY.x.mul(meanderFreq).add(h3.mul(19.0)).sub(bendPhaseV.mul(0.55))).mul(meanderAmp).mul(isNewLook).mul(isVeil).mul(alive)

    const slant1 = float(0.55).add(h1.mul(0.50))
    const slant2 = mix(float(0.95).add(h1.mul(0.65)), float(0.55).add(h1.mul(0.55)), isBillow)
    const slant3 = float(0.45).add(h1.mul(0.45))
    const slantMag = slant1.mul(isLook1).add(slant2.mul(isLook2)).add(slant3.mul(isLook3))
    const slantSigned = slantMag.mul(slantSign).mul(isNewLook).mul(isVeil).mul(alive).toVar()
    const shearFwd = vEdge.mul(float(0.75).add(h3.mul(0.90))).mul(isLook3).mul(isVeil).mul(alive)

    // Per-vertex world XZ: evaluate BEFORE heightfield sampling so even slanted/sheared/meandering
    // vertices query exact local ground elevation and stay strictly above curved dunes (#2066, #2090).
    const along = quadXY.x.mul(streakLen).add(shearFwd)
    const across = meander.add(vEdge.mul(slantSigned))
    const grainCrossXZ = camUp.xz.mul(quadXY.y.mul(streakThick)).mul(float(1).sub(isVeil))
    const vx = wx.add(horizAxis.x.mul(along)).add(crossAxis.x.mul(across)).add(grainCrossXZ.x).toVar()
    const vz = wz.add(horizAxis.y.mul(along)).add(crossAxis.y.mul(across)).add(grainCrossXZ.y).toVar()

    // Sample exact bilinear terrain height & slope AT EVERY VERTEX `(vx, vz)` from the 0.625 m/texel patch (#2066).
    const groundInfo = sampleGroundInfo(vx, vz).toVar()
    const groundY = groundInfo.x.toVar()
    const slope = groundInfo.y.toVar()
    const slopeBoost = min(slope, float(SAND_SLOPE_CLEARANCE_CAP)).mul(SAND_SLOPE_CLEARANCE_GAIN)
    const slopeFade = float(1).sub(smoothstep(float(SAND_SLOPE_FADE_START), float(SAND_SLOPE_FADE_END), slope))

    // Dual-clock vertical saltation & gentle lengthwise undulation, strictly positive above ground (#2066).
    const hopPhase = this.uClock.x.mul(float(SAND_PHASE_RATES.hopBase).add(h2.mul(SAND_PHASE_RATES.hopSpread)))
      .add(this.uClock.y.mul(SAND_PHASE_RATES.hopStorm))
      .add(h3.mul(18.7))
    const hop = sin(hopPhase).mul(0.5).add(0.5)
    const waveRippleAmp = mix(float(0.04).add(storm.mul(0.16)), float(0.03).add(storm.mul(0.14)), isNewLook)
    const waveRipple = sin(quadXY.x.mul(2.4).add(h3.mul(13.7)).sub(bendPhaseV.mul(1.2))).mul(0.5).add(0.5).mul(waveRippleAmp)

    // Grains keep their lively saltation hop with a hard positive clearance floor above `groundY`.
    const grainLift = float(0.05).add(storm.mul(0.18))
      .add(hop.mul(float(0.12).add(h2.mul(0.36))).mul(liftScale))
      .add(h2.mul(h2).mul(storm).mul(2.1))
    const grainY = max(
      groundY.add(grainLift).add(camUp.y.mul(quadXY.y.mul(streakThick))),
      groundY.add(float(SAND_GRAIN_MIN_CLEARANCE).add(slopeBoost)),
    )

    // Veils anchor their bottom edge (`v = 0`) strictly above `groundY + SAND_MIN_CLEARANCE + slopeBoost`
    // and drape cleanly across every dune crest & lee slip-face (#2066, #2090).
    const veilLift0 = float(SAND_MIN_CLEARANCE)
      .add(float(0.03).add(h2.mul(0.22)).mul(max(liftScale.sub(0.6), float(0.4))))
      .add(h3.mul(storm).mul(1.6))
      .add(hop.mul(float(0.05).add(storm.mul(0.25))))
    const veilLift1 = float(SAND_MIN_CLEARANCE)
      .add(float(0.02).add(h2.mul(0.14)).mul(max(liftScale.sub(0.6), float(0.35))))
      .add(h3.mul(storm).mul(1.35))
      .add(hop.mul(float(0.04).add(storm.mul(0.20))))
    const veilLift2Salt = float(SAND_MIN_CLEARANCE)
      .add(float(0.01).add(h2.mul(0.05)).mul(max(liftScale.sub(0.6), float(0.30))))
      .add(h3.mul(storm).mul(0.85))
      .add(hop.mul(float(0.03).add(storm.mul(0.14))))
    const veilLift2Billow = float(SAND_MIN_CLEARANCE)
      .add(float(0.12).add(h2.mul(0.26)).mul(max(liftScale.sub(0.5), float(0.42))))
      .add(h3.mul(storm).mul(1.85))
      .add(hop.mul(float(0.06).add(storm.mul(0.24))))
    const veilLift2 = mix(veilLift2Salt, veilLift2Billow, isBillow)
    const veilLift3 = float(SAND_MIN_CLEARANCE)
      .add(float(0.03).add(h2.mul(0.17)).mul(max(liftScale.sub(0.6), float(0.38))))
      .add(h3.mul(storm).mul(1.65))
      .add(hop.mul(float(0.05).add(storm.mul(0.22))))
    const veilBaseLift = veilLift0.mul(isLook0)
      .add(veilLift1.mul(isLook1))
      .add(veilLift2.mul(isLook2))
      .add(veilLift3.mul(isLook3))
      .add(slopeBoost)
      .add(waveRipple)

    // Subtle wind-peel crest rise along downwind tails (Variants A/C) and gentle arch on Variant B billows.
    const crestRise1 = vEdge.mul(smoothstep(0.30, 1.0, uEdge)).mul(float(0.12).add(h2.mul(0.16)))
    const crestRise2 = sin(uEdge.mul(Math.PI)).mul(float(0.14).add(h2.mul(0.22))).mul(isBillow)
    const crestRise3 = vEdge.mul(smoothstep(0.25, 0.95, uEdge)).mul(float(0.26).add(h2.mul(0.32)))
    const crestRise = crestRise1.mul(isLook1).add(crestRise2.mul(isLook2)).add(crestRise3.mul(isLook3))

    const veilY = groundY.add(veilBaseLift).add(crestRise).add(vEdge.mul(streakThick.mul(2.0)))

    const vy = mix(grainY, veilY, isVeil).toVar()
    const worldPos = vec3(vx, vy, vz)
    this.material.positionNode = worldPos

    // Suppress particles over water/sea basins and fade gently against near camera and steep rock cliffs (#1692, #2066).
    const dryLand = smoothstep(this.uWorld.z.add(0.2), this.uWorld.z.add(0.95), groundY)
    const toVert = worldPos.sub(cameraPosition)
    const dist = toVert.length().toVar()
    const grainNearFade = smoothstep(SAND_GRAIN_NEAR_FADE_START, SAND_GRAIN_NEAR_FADE_END, dist)
    const veilNearStart = mix(float(2.4), this.uNearClear, isNewLook)
    const veilNearFade = smoothstep(veilNearStart, veilNearStart.add(3.4), dist)
    const nearFade = mix(grainNearFade, veilNearFade, isVeil)

    // Grazing edge-on fade for slanted wind-aligned ribbons (Variants A/B/C): prevents wire-thin edge
    // lines while keeping slanted sheets clearly visible from cross-wind, diagonal, and downwind angles.
    const viewRay = toVert.div(max(dist, 0.001)).toVar()
    const ribbonH = max(streakThick.mul(2.0), float(0.05))
    const surfNRaw = vec3(horizAxis.y.negate().mul(ribbonH), slantSigned.negate(), horizAxis.x.mul(ribbonH))
    const surfN = surfNRaw.div(surfNRaw.length().max(float(0.001)))
    const facingFade = smoothstep(0.05, 0.24, surfN.dot(viewRay).abs())
    const angleFade = mix(float(1), facingFade, isNewLook.mul(isVeil))

    const active = baseActive.mul(dryLand).mul(nearFade).mul(mix(float(1), slopeFade, isVeil)).mul(angleFade).toVar()

    // Baseline lighting (preserved identically for Look 0) + forward scatter dot passed to fragment for Looks 1..3.
    const forward = clamp(viewRay.dot(this.uSunDir), 0, 1).toVar()
    const forwardGlow = pow(forward, float(3.0)).mul(0.55).add(0.26)
    const lit = this.uTint.mul(this.uSkyCol.mul(0.68).add(this.uSunCol.mul(forwardGlow)))
    const qDir = float(1).sub(blendToRight)
    const vColor = varying(vec4(lit, qDir), 'vSandGustCol')
    const vMeta = varying(vec4(active, isVeil, h3, gustWave), 'vSandGustParam')
    const vExtra = varying(vec4(forward, h2, isBillow, h0), 'vSandGustExtra')

    // Shared per-fragment procedural field helper evaluated once via 3 hardware-f16 `fastNoise3` calls
    // (0 textures, 0 samplers; shared across color & opacity so shading matches density structure, #2090).
    const evalField = Fn(() => {
      const fUv = uv()
      const u = fUv.x
      const v = fUv.y
      const look0 = select(this.uLook.lessThan(0.5), float(1), float(0))
      const look1 = select(this.uLook.sub(1.0).abs().lessThan(0.5), float(1), float(0))
      const look2 = select(this.uLook.sub(2.0).abs().lessThan(0.5), float(1), float(0))
      const look3 = select(this.uLook.greaterThanEqual(2.5), float(1), float(0))
      const billow = vExtra.z
      const seedH3 = vMeta.z
      const seedH2 = vExtra.y
      const seedH0 = vExtra.w

      // Dual-clock internal downwind flow (strictly monotonic on storm ramps, #2090).
      const flow = this.uClock.x.mul(SAND_FLOW_RATES.base).add(this.uClock.y.mul(SAND_FLOW_RATES.storm)).toVar()
      const xFlow1 = u.mul(11.0).add(seedH3.mul(73.0)).sub(flow.mul(1.15))
      const xFlow2Salt = u.mul(13.0).add(seedH3.mul(79.0)).sub(flow.mul(1.55))
      const xFlow2Billow = u.mul(7.5).add(seedH3.mul(61.0)).sub(flow.mul(0.70))
      const xFlow2 = mix(xFlow2Salt, xFlow2Billow, billow)
      const xFlow3 = u.mul(10.5).add(seedH3.mul(67.0)).sub(flow.mul(1.30))
      const xFlow = xFlow1.mul(look1).add(xFlow2.mul(look2)).add(xFlow3.mul(look3)).toVar()

      // Coordinate scales per look so the same 3 `fastNoise3` calls carve 3 unmistakable aesthetics.
      const warpXScale = float(0.34).mul(look1).add(mix(float(0.42), float(0.24), billow).mul(look2)).add(float(0.30).mul(look3))
      const warpY = float(1.85).mul(look1)
        .add(mix(float(2.40), float(1.45), billow).mul(look2))
        .add(float(2.00).mul(look3))
        .mul(v)
        .sub(u.mul(0.90).mul(look3))
        .sub(flow.mul(0.14).mul(look2).mul(billow))
      const nWarp = fastNoise3(vec3(xFlow.mul(warpXScale), warpY, seedH2.mul(19.0))).toVar()

      const mainXScale = float(0.56).mul(look1).add(mix(float(0.72), float(0.42), billow).mul(look2)).add(float(0.48).mul(look3))
      const mainX = xFlow.mul(mainXScale).add(nWarp.mul(0.65).mul(look2).mul(billow))
      const mainYScale = float(5.6).mul(look1).add(mix(float(8.2), float(2.35), billow).mul(look2)).add(float(4.6).mul(look3))
      const mainWarpAmp = float(2.5).mul(look1).add(mix(float(2.2), float(1.25), billow).mul(look2)).add(float(2.4).mul(look3))
      const mainY = v.mul(mainYScale).add(nWarp.mul(mainWarpAmp))
        .sub(u.mul(2.1).mul(look3))
        .sub(flow.mul(0.20).mul(look2).mul(billow))
      const nMain = fastNoise3(vec3(mainX, mainY, seedH3.mul(41.0))).toVar()

      const detXScale = float(2.2).mul(look1).add(mix(float(2.8), float(1.15), billow).mul(look2)).add(float(1.35).mul(look3))
      const detX = xFlow.mul(detXScale).sub(nWarp.mul(0.5).mul(look2).mul(billow))
      const detYScale = float(13.5).mul(look1).add(mix(float(16.0), float(4.8), billow).mul(look2)).add(float(10.5).mul(look3))
      const detWarpAmp = float(3.0).mul(look1).add(mix(float(2.4), float(1.8), billow).mul(look2)).add(float(3.2).mul(look3))
      const detY = v.mul(detYScale).add(nWarp.mul(detWarpAmp))
        .sub(u.mul(3.6).mul(look3))
        .sub(flow.mul(0.32).mul(look2).mul(billow))
      const nDetail = fastNoise3(vec3(detX, detY, seedH0.mul(53.0))).toVar()

      // Variant A: silky Spindrift-grade parallel filaments + crisp fine hair-strands + saltation grain shimmer.
      // Calibrated to `fastNoise3`'s +/-0.55 amplitude so crisp silk threads read unmistakably with clean air gaps.
      const uEnvA = smoothstep(0.0, 0.16, u).mul(float(1).sub(smoothstep(0.56, 1.0, u)))
      const vEnvA = min(float(1.0), smoothstep(0.0, 0.14, v).mul(pow(clamp(float(1).sub(v), 0, 1), float(1.10))).mul(1.48))
      const threadsA = smoothstep(-0.34, 0.32, nMain)
      const fineA = sin(v.mul(34.0).add(nWarp.mul(10.5)).add(xFlow.mul(1.5))).mul(0.28).add(0.80)
      const sparkleA = smoothstep(0.14, 0.50, nDetail)
      const shapeA = uEnvA.mul(vEnvA).mul(clamp(threadsA.mul(fineA).add(sparkleA.mul(threadsA).mul(0.45)), 0, 1.2))

      // Variant B: dual-layer — razor-crisp low saltation streaks + tattered turbulent rolling dust billows.
      const uEnvBs = smoothstep(0.0, 0.14, u).mul(float(1).sub(smoothstep(0.54, 1.0, u)))
      const vEnvBs = min(float(1.0), smoothstep(0.0, 0.12, v).mul(pow(clamp(float(1).sub(v), 0, 1), float(1.35))).mul(1.55))
      const threadsBs = smoothstep(-0.28, 0.30, nMain)
      const fineBs = sin(v.mul(42.0).add(nWarp.mul(8.5)).add(xFlow.mul(2.0))).mul(0.28).add(0.80)
      const sparkleBs = smoothstep(0.16, 0.52, nDetail)
      const shapeBs = uEnvBs.mul(vEnvBs).mul(clamp(threadsBs.mul(fineBs).add(sparkleBs.mul(threadsBs).mul(0.40)), 0, 1.2))

      const uEnvBb = smoothstep(0.0, 0.22, u).mul(float(1).sub(smoothstep(0.52, 1.0, u)))
      const vEnvBb = min(float(1.0), smoothstep(0.0, 0.18, v).mul(pow(clamp(float(1).sub(v), 0, 1), float(1.05))).mul(1.42))
      const billowField = nMain.mul(0.65).add(nDetail.mul(0.35))
      // Turbulent wind-eroded rolling billow silhouette inside soft margins: lush curls, zero smooth oval/semi-circle.
      const erodedBb = smoothstep(-0.14, 0.38, uEnvBb.mul(vEnvBb).add(billowField.mul(0.58)).sub(0.16))
      const marginBb = smoothstep(0.0, 0.10, u).mul(float(1).sub(smoothstep(0.88, 1.0, u)))
        .mul(smoothstep(0.0, 0.08, v)).mul(float(1).sub(smoothstep(0.84, 1.0, v)))
      const shapeBb = erodedBb.mul(marginBb)
      const shapeB = mix(shapeBs, shapeBb, billow)

      // Variant C: high-contrast diagonal wind-shear ribbons + asymmetric surging gust front.
      const uEnvC = pow(smoothstep(0.0, 0.48, u), float(0.75)).mul(float(1).sub(smoothstep(0.74, 1.0, u)))
      const vEnvC = smoothstep(0.0, 0.15, v).mul(pow(clamp(float(1).sub(v), 0, 1), float(1.35)))
      const shearMain = smoothstep(-0.18, 0.42, nMain)
      const whipSub = smoothstep(-0.02, 0.52, nDetail)
      const shapeC = uEnvC.mul(vEnvC).mul(clamp(shearMain.mul(0.88).add(whipSub.mul(0.42)), 0, 1.15))

      const newShape = shapeA.mul(look1).add(shapeB.mul(look2)).add(shapeC.mul(look3))
      // Return (newShape, coreDensity, sparkle/whip detail, look0 flag).
      const coreDens = threadsA.mul(look1)
        .add(mix(threadsBs, smoothstep(-0.22, 0.44, billowField), billow).mul(look2))
        .add(shearMain.mul(look3))
      const fineAccent = sparkleA.mul(look1)
        .add(mix(sparkleBs, smoothstep(0.06, 0.54, billowField), billow).mul(look2))
        .add(whipSub.mul(look3))
      return vec4(newShape, coreDens, fineAccent, look0)
    })

    // Evaluate shared field ONCE per fragment in the main fragment scope (3 `fastNoise3` calls total,
    // shared across both `colorNode` and `opacityNode` via TSL DAG deduplication, #2090).
    const fragField = evalField()
    const fragUv = uv()
    const fragV = fragUv.y
    const fragLook0 = fragField.w
    const fragLook1 = select(this.uLook.sub(1.0).abs().lessThan(0.5), float(1), float(0))
    const fragLook2 = select(this.uLook.sub(2.0).abs().lessThan(0.5), float(1), float(0))
    const fragLook3 = select(this.uLook.greaterThanEqual(2.5), float(1), float(0))
    const fragBillow = vExtra.z
    const fragFwd = vExtra.x

    // Fragment color: Look 0 stays exact baseline `vColor.xyz`; Looks 1..3 apply sunlit-dune-matched
    // airborne sand radiometry (#2129: never darker than the sunlit dune behind Rey/vehicles at noon
    // or sunset in Desert or Rift), Mie forward scatter, and sun-elevation-gated backlit sunset rims (#2090).
    const sinElev = clamp(this.uSunDir.y, 0, 1)
    const lowSun = smoothstep(0.42, 0.04, this.uSunDir.y).mul(smoothstep(-0.06, 0.04, this.uSunDir.y))
    const dayAmt = smoothstep(-0.05, 0.18, this.uSunDir.y)
    const mie = pow(fragFwd, float(3.5)).mul(0.78).add(pow(fragFwd, float(1.4)).mul(0.24))
    // Isotropic direct sunlight + upward bounce from the bright sunlit dune beneath the ribbon:
    // strictly scales with `uSunCol` and `sinElev` so noon (`sun.intensity=12`) stays luminous and
    // night (`sinElev=0`) decays cleanly to calm moonlit darkness (#2129).
    const directSun = float(0.34).add(sinElev.mul(0.12)).add(mie)
    const sunlitBounce = this.uTint.mul(this.uSunCol).mul(sinElev.mul(0.06))
    const ambientFill = this.uSkyCol.mul(0.72).add(sunlitBounce)
    const coreDens = fragField.y
    const fineAccent = fragField.z

    // Variant A: crisp sunlit silky filaments with delicate sunlit grain shimmer & low-sun golden rim.
    const rimA = this.uRimTint.mul(float(1).sub(coreDens.mul(0.45))).mul(lowSun).mul(float(0.16).add(fragFwd.mul(0.36)))
    const colA = this.uTint.mul(ambientFill.add(this.uSunCol.mul(directSun.add(fineAccent.mul(dayAmt).mul(0.14))))).add(rimA)

    // Variant B: crisp bright low saltation veil + airy sunlit rolling dust billows (core floor >= 0.94,
    // achieving sculptural depth by lifting sunlit upper curls rather than darkening below the dune, #2129).
    const colBs = this.uTint.mul(ambientFill.mul(1.04).add(this.uSunCol.mul(directSun.mul(1.05).add(fineAccent.mul(dayAmt).mul(0.20)))))
      .add(this.uRimTint.mul(lowSun).mul(float(0.10).add(fragFwd.mul(0.24))))
    const curlLiftBb = mix(float(1.16), float(0.94), coreDens.mul(float(1).sub(fragV.mul(0.70))))
    const mieRimBb = this.uRimTint.mul(smoothstep(0.15, 0.85, fragV)).mul(lowSun).mul(float(0.24).add(pow(fragFwd, float(2.2)).mul(0.68)))
    const colBb = this.uTint.mul(curlLiftBb).mul(ambientFill.add(this.uSunCol.mul(directSun.add(mie.mul(0.22))))).add(mieRimBb)
    const colB = mix(colBs, colBb, fragBillow)

    // Variant C: sculptural Dune wind streamers — core stays strictly >= 0.92 of sunlit sand radiance (#2129)
    // while sunlit crests & backlit amber/butterscotch rims blaze at sunset and stay grounded at noon & night.
    const crestLiftC = mix(float(1.18), float(0.92), coreDens.mul(float(1).sub(fragV.mul(0.65))))
    const rimMaskC = smoothstep(0.20, 0.88, fragV).mul(float(1).sub(coreDens.mul(0.42))).mul(float(0.38).add(fragFwd.mul(0.62))).mul(lowSun)
    const colC = this.uTint.mul(crestLiftC).mul(ambientFill.add(this.uSunCol.mul(directSun.add(mie.mul(0.18)))))
      .add(this.uRimTint.mul(rimMaskC).mul(0.92))
      .add(this.uRimTint.mul(fineAccent).mul(lowSun).mul(0.22))

    const newCol = colA.mul(fragLook1).add(colB.mul(fragLook2)).add(colC.mul(fragLook3))
    const grainNewCol = this.uTint.mul(ambientFill.add(this.uSunCol.mul(directSun.mul(1.06))))
    this.material.colorNode = mix(mix(grainNewCol, newCol, vMeta.y), vColor.xyz, fragLook0)

    // Fragment opacity: ZERO textures, ZERO samplers. Look 0 preserves exact baseline; Looks 1..3 render
    // crisp, high-dynamic-range procedural filaments/billows/streamers with zero oval/pill outlines (#2090).
    const q = fragUv.sub(0.5).mul(2.0)
    const qx = mix(q.x.mul(q.x), q.x, vColor.w)
    const bendPhase = this.uClock.x.mul(SAND_PHASE_RATES.bendBase).add(this.uClock.y.mul(SAND_PHASE_RATES.bendStorm))
    const bend = sin(qx.mul(3.1).add(vMeta.z.mul(17.0)).sub(bendPhase)).mul(0.22).mul(vMeta.y)
    const qy = q.y.add(bend)
    const r2 = q.x.mul(q.x).add(qy.mul(qy))
    const core = float(1).sub(r2).clamp(0, 1)
    const grainSoft = core.mul(core)
    const edgeMask = float(1).sub(smoothstep(float(0.74), float(1.0), q.y.abs()))
      .mul(float(1).sub(smoothstep(float(0.78), float(1.0), q.x.abs())))
    const veilSoft0 = core.mul(core).mul(core).mul(edgeMask)
    const wispA = sin(qy.mul(5.2).add(qx.mul(2.3)).add(vMeta.z.mul(19.0))).mul(0.5).add(0.5)
    const wispB = sin(qx.mul(6.8).sub(qy.mul(3.1)).add(vMeta.w.mul(9.0))).mul(0.5).add(0.5)
    const wisp0 = float(0.55).add(wispA.mul(wispB).mul(0.45))
    const calmVeilFrag = float(1).sub(smoothstep(0.18, 0.72, this.uStorm.x))
    const grainBase = mix(float(SAND_GRAIN_BASE_ALPHA_CALM), float(SAND_GRAIN_BASE_ALPHA_STORM), this.uStorm.x)
    const veilBase0 = mix(float(0.105), float(0.145), this.uStorm.x).mul(float(1).add(calmVeilFrag.mul(SAND_CALM_VEIL_OPACITY_MUL - 1)))

    // Calibrated filament/billow/streamer peak alpha (carved with crisp air gaps so average density stays airy),
    // with gentle night grounding (`nightRestrain`) so night wisps stay delicate and moonlit instead of chalky.
    const nightRestrain = mix(float(0.42), float(1.0), dayAmt)
    const veilBase1 = mix(float(0.44), float(0.56), this.uStorm.x).mul(float(1).add(calmVeilFrag.mul(0.32))).mul(nightRestrain)
    const veilBase2 = mix(
      mix(float(0.46), float(0.58), this.uStorm.x).mul(float(1).add(calmVeilFrag.mul(0.30))),
      mix(float(0.38), float(0.50), this.uStorm.x).mul(float(1).add(calmVeilFrag.mul(0.28))),
      fragBillow,
    ).mul(nightRestrain)
    const veilBase3 = mix(float(0.40), float(0.52), this.uStorm.x).mul(float(1).add(calmVeilFrag.mul(0.26))).mul(nightRestrain)
    const veilBase = veilBase0.mul(fragLook0).add(veilBase1.mul(fragLook1)).add(veilBase2.mul(fragLook2)).add(veilBase3.mul(fragLook3))

    const veilShape = mix(fragField.x, veilSoft0.mul(wisp0), fragLook0)
    const baseAlpha = mix(grainBase, veilBase, vMeta.y)
    const shape = mix(grainSoft, veilShape, vMeta.y)
    this.material.opacityNode = shape.mul(baseAlpha).mul(vMeta.x).mul(this.uOpacity).clamp(0, 0.55)
  }

  private releaseHeightfield(): void {
    if (!this.heightAllocated) return
    const prev = this.heightTex
    this.heightTex = makePlaceholderHeight()
    this.heightTexNode.value = this.heightTex
    this.heightAllocated = false
    this.patchInitialized = false
    this.bakedLook = null
    this.bakedWorldSize = 0
    this.dirtyHeight = true
    this.uWorld.value.set(1 / SAND_HEIGHT_CELL, 1, -1e4, 0)
    this.uHeightPatch.value.set(0, 0, 0, 0)
    deferTextureDispose(prev)
  }

  private ensureHeightfield(centerX: number, centerZ: number): void {
    const size = Math.max(64, this.ground.size)
    const look = this.ground.lookIndex?.() ?? -1
    const n = SAND_HEIGHT_RES
    const mask = n - 1
    const cell = SAND_HEIGHT_CELL
    const cx = Number.isFinite(centerX) ? centerX : 0
    const cz = Number.isFinite(centerZ) ? centerZ : 0
    const newMinIx = Math.floor(cx / cell) - (n >> 1)
    const newMinIz = Math.floor(cz / cell) - (n >> 1)

    const needsFullBake = !this.heightAllocated
      || !this.patchInitialized
      || this.dirtyHeight
      || this.bakedWorldSize !== size
      || this.bakedLook !== look
      || Math.abs(newMinIx - this.patchMinIx) >= n
      || Math.abs(newMinIz - this.patchMinIz) >= n

    const data = this.heightAllocated
      && this.heightTex.image?.data instanceof Float32Array
      && this.heightTex.image.data.length === n * n
      ? this.heightTex.image.data
      : new Float32Array(n * n)

    const writeCell = (ix: number, iz: number): void => {
      const h = this.ground.heightAt((ix + 0.5) * cell, (iz + 0.5) * cell)
      data[((iz & mask) * n) + (ix & mask)] = Number.isFinite(h) ? h : 0
    }

    let uploaded = false
    if (needsFullBake) {
      for (let iz = newMinIz, zEnd = newMinIz + n; iz < zEnd; iz++) {
        const wz = (iz + 0.5) * cell
        const row = (iz & mask) * n
        for (let ix = newMinIx, xEnd = newMinIx + n; ix < xEnd; ix++) {
          const h = this.ground.heightAt((ix + 0.5) * cell, wz)
          data[row + (ix & mask)] = Number.isFinite(h) ? h : 0
        }
      }
      uploaded = true
    } else if (newMinIx !== this.patchMinIx || newMinIz !== this.patchMinIz) {
      const dx = newMinIx - this.patchMinIx
      const dz = newMinIz - this.patchMinIz
      // Bake newly entered columns across the full updated Z range.
      if (dx > 0) {
        for (let ix = this.patchMinIx + n, xEnd = newMinIx + n; ix < xEnd; ix++) {
          for (let iz = newMinIz, zEnd = newMinIz + n; iz < zEnd; iz++) writeCell(ix, iz)
        }
      } else if (dx < 0) {
        for (let ix = newMinIx; ix < this.patchMinIx; ix++) {
          for (let iz = newMinIz, zEnd = newMinIz + n; iz < zEnd; iz++) writeCell(ix, iz)
        }
      }
      // Bake newly entered rows across the surviving X range.
      const xStart = dx > 0 ? newMinIx : this.patchMinIx
      const xEnd = dx > 0 ? this.patchMinIx + n : newMinIx + n
      if (dz > 0) {
        for (let iz = this.patchMinIz + n, zEnd = newMinIz + n; iz < zEnd; iz++) {
          for (let ix = xStart; ix < xEnd; ix++) writeCell(ix, iz)
        }
      } else if (dz < 0) {
        for (let iz = newMinIz; iz < this.patchMinIz; iz++) {
          for (let ix = xStart; ix < xEnd; ix++) writeCell(ix, iz)
        }
      }
      uploaded = true
    }

    if (!this.heightAllocated) {
      const prev = this.heightTex
      const tex = new T.DataTexture(data, n, n, T.RedFormat, T.FloatType)
      tex.name = 'sand-gust-height'
      tex.minFilter = tex.magFilter = T.NearestFilter
      tex.wrapS = tex.wrapT = T.RepeatWrapping
      tex.generateMipmaps = false
      stampSwappableTexture(tex)
      tex.needsUpdate = true
      this.heightTex = tex
      this.heightTexNode.value = tex
      this.heightAllocated = true
      deferTextureDispose(prev)
    } else if (uploaded) {
      this.heightTex.needsUpdate = true
    }

    this.patchMinIx = newMinIx
    this.patchMinIz = newMinIz
    this.patchInitialized = true
    this.bakedWorldSize = size
    this.bakedLook = look
    this.dirtyHeight = false
    this.uWorld.value.set(1 / cell, n, seaLevel(), n - 1.001)
    this.uHeightPatch.value.set(
      (newMinIx + 0.5) * cell,
      (newMinIz + 0.5) * cell,
      newMinIx & mask,
      newMinIz & mask,
    )
  }

  private eligible(): boolean {
    if (this.disposed) return false
    if (sandGustInstanceCount() <= 0) return false
    if (!(atmosphereValue() > 0.02)) return false
    return sandGustBiome(this.ground.lookIndex?.()) !== null
  }

  update(dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    const biome = sandGustBiome(this.ground.lookIndex?.())
    const count = sandGustInstanceCount()
    const air = atmosphereValue()
    const active = !this.disposed && biome !== null && count > 0 && air > 0.02

    if (!active) {
      this.fade = 0
      this.stormSmooth = -1
      this.mesh.visible = false
      this.geometry.instanceCount = 0
      this.uOpacity.value = 0
      // Release heightfield VRAM when leaving Desert/Mars or turning gusts off.
      if (this.heightAllocated) this.releaseHeightfield()
      return
    }

    const eye = this.game.camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) {
      this.mesh.visible = false
      return
    }

    const groundH = this.ground.heightAt(eye.x, eye.z)
    const liquidH = this.ground.liquidHeightAt?.(eye.x, eye.z) ?? -Infinity
    const aboveGround = eye.y - groundH
    const inAirBand = aboveGround > -2 && aboveGround < 55 && eye.y > liquidH

    this.fade = inAirBand
      ? Math.min(1, safeDt > 0 ? this.fade + safeDt * 1.8 : 1)
      : Math.max(0, safeDt > 0 ? this.fade - safeDt * 2.5 : 0)

    if (!(this.fade > 0.002)) {
      this.mesh.visible = false
      this.uOpacity.value = 0
      return
    }

    this.ensureHeightfield(eye.x, eye.z)

    const heading = prevailingWindHeading()
    const baseHeading = prevailingWindBaseHeading()
    const rawWind = prevailingWindStrength()
    const localSample = this.sky.weather?.at(eye.x, eye.z, weatherTime(), this.weatherAtOut, eye.y)
    const localStorm = localStormFromWeather(localSample)
    const targetProfile = sandGustStormProfile(storminess.value, rawWind, localStorm)

    // Glide smoothly during live play so storm onset/decay never snaps; snap cleanly on first frame or dt=0 capture.
    if (this.stormSmooth < 0 || safeDt <= 0) {
      this.stormSmooth = targetProfile.storm
    } else {
      const blend = 1 - Math.exp(-safeDt * 1.1)
      this.stormSmooth += (targetProfile.storm - this.stormSmooth) * blend
    }
    const storm = clamp01(this.stormSmooth)
    const profile: SandGustStormProfile = {
      storm,
      densityShare: 0.68 + 0.32 * storm,
      driftSpeed: 1.6 + 5.8 * Math.pow(storm, 1.15),
      liftScale: 1.0 + 6.4 * Math.pow(storm, 1.25),
      veilScale: 1.0 + 0.95 * storm,
      opacity: 0.34 + 0.58 * Math.pow(storm, 0.85),
      gustPace: 0.36 + 0.68 * storm,
    }
    this.lastProfile = profile

    const windStr = Math.min(1, Math.max(0.12, rawWind * (0.55 + 0.45 * storm)))
    const dx = Math.cos(heading)
    const dz = Math.sin(heading)
    const baseDx = Math.cos(baseHeading)
    const baseDz = Math.sin(baseHeading)
    this.lastLiveHeading = heading
    this.lastBaseHeading = baseHeading
    this.clockSec += safeDt
    this.stormClockSec += safeDt * profile.storm
    this.driftX += safeDt * profile.driftSpeed * dx
    this.driftZ += safeDt * profile.driftSpeed * dz

    const tierCap = sandGustTierCap(sandGusts.value)
    this.uClock.value.set(this.clockSec, this.stormClockSec)
    this.uWind.value.set(dx, dz, windStr, tierCap)
    this.uDrift.value.set(this.driftX, this.driftZ, baseDx, baseDz)
    this.uStorm.value.set(profile.storm, profile.liftScale, profile.veilScale, profile.gustPace)
    this.uWorld.value.z = seaLevel()
    this.uLook.value = sandGustLookIndex(sandGustLook.value)
    const playerPos = (this.game.scene as T.Scene & { userData?: { playerVehicleCache?: { active?: { object?: { position?: T.Vector3 } } } } })
      .userData?.playerVehicleCache?.active?.object?.position ?? null
    this.uNearClear.value = sandClearance(this.game.camera, playerPos)
    const tint = SAND_GUST_TINTS[biome]
    this.uTint.value.set(tint[0], tint[1], tint[2])
    const rimTint = SAND_GUST_RIM_TINTS[biome]
    this.uRimTint.value.set(rimTint[0], rimTint[1], rimTint[2])
    this.uSunCol.value.setFromColor(this.sky.sunColor)
    this.uSunDir.value.copy(this.sky.lightDirection).normalize()
    const horizonLum = this.sky.horizonColor.r * 0.2126 + this.sky.horizonColor.g * 0.7152 + this.sky.horizonColor.b * 0.0722
    const nightAmt = 1 - smooth01(0.03, 0.16, horizonLum)
    // Gentle moonlit/starlit ambient floor at night so default desert wind wisps stay faintly,
    // delightfully visible over dark dunes without glowing or altering daytime lighting (#1692).
    this.uSkyCol.value.setFromColor(this.sky.horizonColor).multiplyScalar(0.55).addScalar(0.01 + nightAmt * 0.09)

    // Mars runs under thin dusty air (`world.atmosphere = 0.32`), so give Mars its own visibility floor
    // at default weather while still scaling up in storms and fading to zero in vacuum (#1692).
    const biomeStrength = biome === 'mars' ? 0.92 : 1.0
    const airScale = biome === 'mars' ? Math.min(1, air * 2.4) : Math.min(1, air * 1.6)
    const effectiveProfileOpacity = biome === 'mars' ? Math.max(profile.opacity, 0.56) : profile.opacity
    const nightOpacityBoost = 1 + nightAmt * 0.30
    const activeCount = sandGustInstanceCount(sandGusts.value, flashSwitches.sandCraft0, profile.densityShare)
    this.uOpacity.value = Math.min(1, this.fade * biomeStrength * effectiveProfileOpacity * airScale * nightOpacityBoost)
    this.uCount.value = activeCount
    this.geometry.instanceCount = activeCount
    this.mesh.visible = this.uOpacity.value > 0.005 && activeCount > 0
  }

  prepareWorldCapture(): void {
    this.update(0)
  }

  *precompileMeshes(): Generator<T.Mesh> {
    if (this.eligible()) {
      const eye = this.game.camera.position
      this.ensureHeightfield(eye.x, eye.z)
      this.uLook.value = sandGustLookIndex(sandGustLook.value)
      this.uWind.value.w = sandGustTierCap(sandGusts.value)
      this.geometry.instanceCount = Math.max(1, sandGustInstanceCount())
      yield this.mesh
    }
  }

  precompileQualityMeshes(): Generator<T.Mesh> {
    return this.precompileMeshes()
  }

  dispose(): void {
    this.disposed = true
    this.unlisten?.()
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
    const tex = this.heightTex
    this.heightAllocated = false
    deferTextureDispose(tex)
    retire(this.mesh)
  }
}
