/**
 * Bufferless `@builtin(instance_index)` / TSL wind-transport sand gusts for Desert and Mars (#1430, #2066).
 *
 * Complements Glacial/Alpine `Spindrift.ts` (never duplicates snow streams) and Mars `DustDevils.ts`.
 * Texture counts below cover gust generation. The shared contact fade samples opaque depth
 * separately on devices that support a depth copy.
 *  - Zero CPU per-particle updates and zero per-frame JS vertex-buffer uploads.
 *  - One static subdivided unit ribbon geometry (`PlaneGeometry(2, 2, 16, 1)`, `StaticDrawUsage`,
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
import { softenParticle } from '../../fx/softDepth'
import * as T from 'three/webgpu'
import {
  Fn, cameraPosition, cameraWorldMatrix, clamp, float, floor, fract, instanceIndex, int, ivec2,
  max, min, mix, positionGeometry, pow, renderGroup, select, sin, smoothstep, texture, uniform,
  uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { sandGusts } from '../../../shared/params'
import { flashSwitches } from '../../core/flashSwitches'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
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
/** Lengthwise subdivisions on the static unit ribbon so strands bend cleanly over dune crests (#2066). */
export const SAND_RIBBON_SEGMENTS = 16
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

/** Desert and Mars linear sand albedo tints (warm dune gold vs iron-oxide butterscotch). */
export const SAND_GUST_TINTS = {
  desert: [0.88, 0.69, 0.40] as readonly [number, number, number],
  mars: [0.78, 0.44, 0.25] as readonly [number, number, number],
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
  private readonly uSunCol = uniform(new T.Vector3(1, 0.96, 0.88)).setGroup(renderGroup)
  private readonly uSunDir = uniform(new T.Vector3(0.4, 0.8, 0.4)).setGroup(renderGroup)
  private readonly uSkyCol = uniform(new T.Vector3(0.42, 0.44, 0.48)).setGroup(renderGroup)
  private readonly uOpacity = uniform(0).setGroup(renderGroup)
  private readonly uCount = uniform(SAND_GUST_COUNTS.full).setGroup(renderGroup)
  // storm (0..1), liftScale (1..7.4), veilScale (1..1.95), gustPace (0.36..1.04)
  private readonly uStorm = uniform(new T.Vector4(0.13, 1.5, 1.12, 0.45)).setGroup(renderGroup)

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
    const slotFade = float(1).sub(smoothstep(this.uCount.sub(max(this.uCount.mul(0.14), 16)), this.uCount, idx))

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
    const gustEnvelope = float(0.24).add(gustWave.mul(gustWave).mul(0.76)).toVar()

    const farFade = float(1).sub(smoothstep(SAND_GUST_HALF_SPAN * 0.60, SAND_GUST_HALF_SPAN * 0.96, max(relX.abs(), relZ.abs())))
    const baseActive = farFade.mul(gustEnvelope).mul(slotFade).toVar()
    const alive = select(baseActive.greaterThan(0.005), float(1), float(0))

    // Fine wind-aligned saltation grains capped at <= 0.35 m full length; soft terrain-hugging sand veils scaling into storm curtains.
    const quadXY = positionGeometry.xy
    const horizDist = relX.mul(relX).add(relZ.mul(relZ)).max(float(0)).sqrt()
    const grainLen = float(SAND_GRAIN_HALF_LEN_BASE).add(h3.mul(SAND_GRAIN_HALF_LEN_SPREAD))
      .mul(float(SAND_GRAIN_LEN_CALM_SCALE).add(storm.mul(SAND_GRAIN_LEN_STORM_ADD)))
    const grainThick = float(0.011).add(h2.mul(0.010)).add(horizDist.mul(0.00050))
    const veilLen = float(1.10).add(h3.mul(1.30)).mul(veilScale).mul(float(1).add(calmVeil.mul(SAND_CALM_VEIL_LEN_MUL - 1)))
    const veilThick = float(0.24).add(h2.mul(0.30)).mul(veilScale).mul(float(1).sub(calmVeil.mul(1 - SAND_CALM_VEIL_THICK_MUL)))

    const streakLen = mix(grainLen, veilLen, isVeil).mul(alive).toVar()
    const streakThick = mix(grainThick, veilThick, isVeil).mul(alive).toVar()

    // Horizontal ribbon axis in XZ: grains follow live wind strictly; veils blend smoothly onto
    // horizontal `camRightXZ` when viewing straight downwind/upwind so curtains stay broad and
    // never mirror-flicker (`qDir` passes blend weight to the even/odd fragment pattern, #1692).
    const windXZ = vec2(windDx, windDz)
    const camRightRaw = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xz
    const camRightLen = camRightRaw.length().max(float(0.001))
    const camRightXZ = camRightRaw.div(camRightLen)
    const camUp = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize()
    const windRight = windXZ.dot(camRightXZ)
    const blendToRight = float(1).sub(smoothstep(0.35, 0.85, windRight.abs()))
    const veilSign = select(windRight.greaterThanEqual(0), float(1), float(-1))
    const veilHorizRaw = mix(windXZ, camRightXZ.mul(veilSign), blendToRight)
    const veilHorizXZ = veilHorizRaw.div(veilHorizRaw.length().max(float(0.001)))
    const horizXZ = mix(windXZ, veilHorizXZ, isVeil)
    const horizAxis = horizXZ.div(horizXZ.length().max(float(0.001))).toVar()

    // Per-vertex world XZ: veils keep strictly vertical cross-sections (`(vx, vz)` independent of
    // `quadXY.y`) so bottom and top edges share exact ground elevation; tiny grains billboard via `camUp` (#2066).
    const along = quadXY.x.mul(streakLen)
    const grainCrossXZ = camUp.xz.mul(quadXY.y.mul(streakThick)).mul(float(1).sub(isVeil))
    const vx = wx.add(horizAxis.x.mul(along)).add(grainCrossXZ.x).toVar()
    const vz = wz.add(horizAxis.y.mul(along)).add(grainCrossXZ.y).toVar()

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
    const bendPhaseV = this.uClock.x.mul(SAND_PHASE_RATES.bendBase).add(this.uClock.y.mul(SAND_PHASE_RATES.bendStorm))
    const waveRipple = sin(quadXY.x.mul(2.4).add(h3.mul(13.7)).sub(bendPhaseV.mul(1.2))).mul(0.5).add(0.5)
      .mul(float(0.04).add(storm.mul(0.16)))

    // Grains keep their lively saltation hop with a hard positive clearance floor above `groundY`.
    const grainLift = float(0.05).add(storm.mul(0.18))
      .add(hop.mul(float(0.12).add(h2.mul(0.36))).mul(liftScale))
      .add(h2.mul(h2).mul(storm).mul(2.1))
    const grainY = max(
      groundY.add(grainLift).add(camUp.y.mul(quadXY.y.mul(streakThick))),
      groundY.add(float(SAND_GRAIN_MIN_CLEARANCE).add(slopeBoost)),
    )

    // Veils anchor their bottom edge (`v = 0`) strictly above `groundY + SAND_MIN_CLEARANCE + slopeBoost`
    // and rise vertically by `v * 2 * streakThick`, draping smoothly over every dune crest & slip-face (#2066).
    const veilBaseLift = float(SAND_MIN_CLEARANCE)
      .add(float(0.03).add(h2.mul(0.22)).mul(max(liftScale.sub(0.6), float(0.4))))
      .add(h3.mul(storm).mul(1.6))
      .add(hop.mul(float(0.05).add(storm.mul(0.25))))
      .add(slopeBoost)
      .add(waveRipple)
    const vEdge = quadXY.y.mul(0.5).add(0.5)
    const veilY = groundY.add(veilBaseLift).add(vEdge.mul(streakThick.mul(2.0)))

    const vy = mix(grainY, veilY, isVeil).toVar()
    const worldPos = vec3(vx, vy, vz)
    this.material.positionNode = worldPos

    // Suppress particles over water/sea basins and fade gently against near camera and steep rock cliffs (#1692, #2066).
    const dryLand = smoothstep(this.uWorld.z.add(0.2), this.uWorld.z.add(0.95), groundY)
    const toVert = worldPos.sub(cameraPosition)
    const dist = toVert.length().toVar()
    const grainNearFade = smoothstep(SAND_GRAIN_NEAR_FADE_START, SAND_GRAIN_NEAR_FADE_END, dist)
    const veilNearFade = smoothstep(2.4, 5.8, dist)
    const nearFade = mix(grainNearFade, veilNearFade, isVeil)
    const active = baseActive.mul(dryLand).mul(nearFade).mul(mix(float(1), slopeFade, isVeil)).toVar()

    // Lighting with Mie-like forward scatter toward low sun; cleanly darkens at twilight/night.
    const viewRay = toVert.div(max(dist, 0.001))
    const forward = clamp(viewRay.dot(this.uSunDir), 0, 1)
    const forwardGlow = pow(forward, float(3.0)).mul(0.55).add(0.26)
    const lit = this.uTint.mul(this.uSkyCol.mul(0.68).add(this.uSunCol.mul(forwardGlow)))
    const qDir = float(1).sub(blendToRight)
    const vColor = varying(vec4(lit, qDir), 'vSandGustCol')
    const vMeta = varying(vec4(active, isVeil, h3, gustWave), 'vSandGustParam')

    this.material.colorNode = vColor.xyz

    // The plume shape is analytical. Only contact fading samples scene depth.
    this.material.opacityNode = Fn(() => {
      const q = uv().sub(0.5).mul(2.0)
      // Smoothly transition q.x to C-infinity-even q.x^2 when viewing straight downwind (qDir -> 0)
      // so crossing windAxis·camRight == 0 never mirror-flickers or kinks any storm curtain (#1692).
      const qx = mix(q.x.mul(q.x), q.x, vColor.w)
      const bendPhase = this.uClock.x.mul(SAND_PHASE_RATES.bendBase).add(this.uClock.y.mul(SAND_PHASE_RATES.bendStorm))
      // Gentle slow S-curve wave bends the veil axis organically so wind wisps never look rigid or jittery.
      const bend = sin(qx.mul(3.1).add(vMeta.z.mul(17.0)).sub(bendPhase)).mul(0.22).mul(vMeta.y)
      const qy = q.y.add(bend)
      const r2 = q.x.mul(q.x).add(qy.mul(qy))
      const core = float(1).sub(r2).clamp(0, 1)
      const grainSoft = core.mul(core)
      // Tuck opacity cleanly to 0 at every geometric ribbon boundary so bend never exposes a hard edge (#2066).
      const edgeMask = float(1).sub(smoothstep(float(0.74), float(1.0), q.y.abs()))
        .mul(float(1).sub(smoothstep(float(0.78), float(1.0), q.x.abs())))
      const veilSoft = core.mul(core).mul(core).mul(edgeMask)
      // Multi-harmonic wispy dust breakup inside drifting sand veils, fading cleanly to 0 at every tip.
      const wispA = sin(qy.mul(5.2).add(qx.mul(2.3)).add(vMeta.z.mul(19.0))).mul(0.5).add(0.5)
      const wispB = sin(qx.mul(6.8).sub(qy.mul(3.1)).add(vMeta.w.mul(9.0))).mul(0.5).add(0.5)
      const wisp = float(0.55).add(wispA.mul(wispB).mul(0.45))
      const calmVeilFrag = float(1).sub(smoothstep(0.18, 0.72, this.uStorm.x))
      const grainBase = mix(float(SAND_GRAIN_BASE_ALPHA_CALM), float(SAND_GRAIN_BASE_ALPHA_STORM), this.uStorm.x)
      const veilBase = mix(float(0.105), float(0.145), this.uStorm.x).mul(float(1).add(calmVeilFrag.mul(SAND_CALM_VEIL_OPACITY_MUL - 1)))
      const baseAlpha = mix(grainBase, veilBase, vMeta.y)
      const shape = mix(grainSoft, veilSoft.mul(wisp), vMeta.y)
      return shape.mul(baseAlpha).mul(vMeta.x).mul(this.uOpacity).clamp(0, 0.55)
    })()
    softenParticle(this.material, .32)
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
    const tint = SAND_GUST_TINTS[biome]
    this.uTint.value.set(tint[0], tint[1], tint[2])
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
