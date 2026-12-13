/**
 * Balanced horizon blending and strictly distance-monotonic terrain aerial depth (Issue #559).
 *
 * Driven by `weather.horizonBlend` (`default: 0` in production, `betaDefault: 1` in beta).
 * Packs all water and terrain parameters into two shared `renderGroup` `vec4` uniforms updated
 * on render with zero per-frame allocations and zero shader recompiles:
 * - Curved ocean surfaces use `bentGrazing` to melt smoothly into the directional sky horizon
 *   while keeping foreground water vivid and easing near-camera fog-bank washout.
 * - Terrain aerial perspective never uses `bentGrazing` (which peaks at nearer tangent shoulders
 *   and drops on taller peaks behind them, inverting near/far mountain depth). Instead it uses a
 *   strictly distance-monotonic Beer-Lambert optical depth with a tall 1200 m scale height and
 *   0.72 skyline cap so near < mid < far fogging holds across height differences.
 *   It belongs to sight lines that run near level (skylines, far ridges, the sea's horizon). A
 *   sight line that drops steeply onto the land, from a hilltop, a jet or a climb to orbit, keeps
 *   the land's colour: the veil eases out between VEIL_GRAZE.from and VEIL_GRAZE.to (#607).
 */
import * as THREE from 'three/webgpu'
import { float, max, renderGroup, smoothstep, uniform } from 'three/tsl'
import { aerialRayleigh, weatherHorizonBlend } from '../../../shared/previewParams'

type N = any // TSL node

/** Shipped production baseline for `WATER_HAZE.near` in `src/world/water/surface.ts`. */
export const WATER_HAZE_NEAR_SHIPPED = 0.15

/** Owner-selected Balanced A constants (verified in #559 study commit b14dc3b3f). */
export const HORIZON_BALANCED_A = {
  waterNearHaze: 0.06,
  waterNearBankKeep: 0.72,
  waterHorizonSkyBlend: 1.0,
  waterMeltWidthScale: 1.35,
  terrainAerialStart: 140,
  terrainAerialDensity: 0.00110,
  terrainAerialInvH: 1 / 1200,
  terrainAerialCap: 0.72,
  terrainLowHazeDamp: 0.35,
} as const

export interface HorizonBlendState {
  waterNearHaze: number
  waterNearBankKeep: number
  waterHorizonSkyBlend: number
  waterMeltWidthScale: number
  terrainAerialStart: number
  terrainAerialDensity: number
  terrainAerialInvH: number
  terrainAerialCap: number
  terrainLowHazeDamp: number
}

/** Clamped [0, 1] blend weight from `weather.horizonBlend` (0 = shipped production, 1 = Balanced A). */
export function horizonBlendWeight(): number {
  const v = Number(weatherHorizonBlend.value)
  if (!Number.isFinite(v) || v <= 0) return 0
  return v >= 1 ? 1 : v
}

/**
 * The sight line's drop per metre of sight (the sine of its angle below level, in the flat world)
 * over which the horizon veil eases out. Level and rising sight lines take all of it.
 */
export const VEIL_GRAZE = { from: 0.15, to: 0.45 } as const

/** Share of the horizon veil a sight line takes: 1 near level, 0 when it drops steeply. */
export function veilGrazing(drop: number, dist: number): number {
  if (!(dist > 0)) return 1
  return 1 - THREE.MathUtils.smoothstep(drop / dist, VEIL_GRAZE.from, VEIL_GRAZE.to)
}

/** veilGrazing as nodes: `drop` is the camera's height above the point, `dist` the sight line's length. */
export function veilGrazingNode(drop: N, dist: N): N {
  return float(1).sub(smoothstep(VEIL_GRAZE.from, VEIL_GRAZE.to, drop.div(max(dist, 1e-3))))
}

/** Reference `weather.aerialRayleigh` shared by standard planets (Volcanic, Desert, Alpine, Archipelago, Ice, Badlands). */
export const TERRAIN_VEIL_RAYLEIGH_REF = 0.5

/**
 * Scale the Balanced A terrain aerial veil by a planet's own Rayleigh aerial setting so worlds
 * with deliberately restrained aerial scattering (Obsidian, Mars) keep crisp spires and silhouettes
 * while standard 0.5 worlds stay bit-for-bit unchanged (#666).
 */
export function terrainVeilScale(rayleigh = Number(aerialRayleigh.value)): number {
  if (!Number.isFinite(rayleigh) || rayleigh <= 0) return 0
  return Math.min(1, rayleigh / TERRAIN_VEIL_RAYLEIGH_REF)
}

/** Resolve exact water and terrain parameters for blend weight `t` in [0, 1]. */
export function horizonBlendState(t = horizonBlendWeight(), rayleigh = Number(aerialRayleigh.value)): HorizonBlendState {
  const k = Math.max(0, Math.min(1, t))
  const v = k * terrainVeilScale(rayleigh)
  return {
    waterNearHaze: WATER_HAZE_NEAR_SHIPPED + (HORIZON_BALANCED_A.waterNearHaze - WATER_HAZE_NEAR_SHIPPED) * k,
    waterNearBankKeep: HORIZON_BALANCED_A.waterNearBankKeep * k,
    waterHorizonSkyBlend: HORIZON_BALANCED_A.waterHorizonSkyBlend * k,
    waterMeltWidthScale: 1 + (HORIZON_BALANCED_A.waterMeltWidthScale - 1) * k,
    terrainAerialStart: HORIZON_BALANCED_A.terrainAerialStart,
    terrainAerialDensity: HORIZON_BALANCED_A.terrainAerialDensity * v,
    terrainAerialInvH: HORIZON_BALANCED_A.terrainAerialInvH,
    terrainAerialCap: HORIZON_BALANCED_A.terrainAerialCap * v,
    terrainLowHazeDamp: HORIZON_BALANCED_A.terrainLowHazeDamp * k,
  }
}

const waterVec = new THREE.Vector4(WATER_HAZE_NEAR_SHIPPED, 0, 0, 1)
const terrainVec = new THREE.Vector4(HORIZON_BALANCED_A.terrainAerialStart, 0, 0, 0)

/**
 * Packed water horizon uniform (`renderGroup`):
 * - `x`: near-camera water aerial haze share (0.15 shipped, 0.06 Balanced A)
 * - `y`: near-camera fog-bank washout relief on water (0 shipped, 0.72 Balanced A)
 * - `z`: ocean horizon melt sky-color blend (0 shipped, 1.0 Balanced A)
 * - `w`: ocean curved-horizon melt width scale (1.0 shipped, 1.35 Balanced A)
 */
export const horizonWaterUniform = uniform(waterVec).setGroup(renderGroup).onRenderUpdate(() => {
  const k = horizonBlendWeight()
  return waterVec.set(
    WATER_HAZE_NEAR_SHIPPED + (HORIZON_BALANCED_A.waterNearHaze - WATER_HAZE_NEAR_SHIPPED) * k,
    HORIZON_BALANCED_A.waterNearBankKeep * k,
    HORIZON_BALANCED_A.waterHorizonSkyBlend * k,
    1 + (HORIZON_BALANCED_A.waterMeltWidthScale - 1) * k,
  )
})

/**
 * Packed terrain aerial depth uniform (`renderGroup`):
 * - `x`: foreground clear onset distance in metres (140 m)
 * - `y`: per-metre extinction coefficient (0 shipped, 0.00110 Balanced A)
 * - `z`: skyline preservation cap (0 shipped, 0.72 Balanced A)
 * - `w`: shallow low-altitude haze damping share (0 shipped, 0.35 Balanced A)
 */
export const horizonTerrainUniform = uniform(terrainVec).setGroup(renderGroup).onRenderUpdate(() => {
  const k = horizonBlendWeight()
  const v = k * terrainVeilScale()
  return terrainVec.set(
    HORIZON_BALANCED_A.terrainAerialStart,
    HORIZON_BALANCED_A.terrainAerialDensity * v,
    HORIZON_BALANCED_A.terrainAerialCap * v,
    HORIZON_BALANCED_A.terrainLowHazeDamp * k,
  )
})

/**
 * Pure CPU reference matching the GPU terrain aerial veil formula in `src/world/weather/fog.ts`.
 * Returns the distance-monotonic aerial veil opacity in [0, terrainAerialCap] and direct
 * transmittance `1 - veil`.
 */
export function evalHorizonAerialVeil(
  dist: number,
  y: number,
  sea: number,
  blend = horizonBlendWeight(),
  drop = 0,
  rayleigh = Number(aerialRayleigh.value),
): { veil: number; transmittance: number; tau: number } {
  const s = horizonBlendState(blend, rayleigh)
  if (!(s.terrainAerialDensity > 0) || !(s.terrainAerialCap > 0)) {
    return { veil: 0, transmittance: 1, tau: 0 }
  }
  const dEff = Math.max(0, dist - s.terrainAerialStart)
  const altFactor = Math.exp(-Math.max(0, y - sea) * s.terrainAerialInvH)
  const tau = dEff * s.terrainAerialDensity * (0.65 + 0.35 * altFactor)
  const veil = Math.min(s.terrainAerialCap, 1 - Math.exp(-tau)) * veilGrazing(drop, dist)
  return { veil, transmittance: 1 - veil, tau }
}
