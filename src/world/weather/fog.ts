/**
 * Height fog: haze that is densest at sea level and thins with altitude, so valleys and the
 * shore are veiled while a summit stands clear above it.
 *
 * The haze's extinction falls off exponentially with height, sigma(y) = d * exp(-(y - sea) / H).
 * Its optical depth along the straight view ray from the camera to a pixel has a closed form,
 * the ray length times the mean of that exponential between the two heights:
 *
 *   tau = d * L * (exp(-a_c) - exp(-a_p)) / (a_p - a_c),   a = (y - sea) / H
 *
 * which is exp(-a_c) when the heights are equal. The scene's existing uniform fog
 * (`weather.fogDensity`, squared exponential) is kept and added to it, and the pixel is mixed
 * toward the fog colour by 1 - exp(-tau).
 *
 * Fog banks sample flat map coordinates. Optical path length and direction follow the
 * same spherical projection as rendered terrain.
 *
 * Each planet has its own character through three sliders the recipes set: density at sea
 * level, scale height and a tint. An airless world (world.atmosphere 0) has none at all.
 * Storminess thickens it a little and lifts it a little.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, asin, cameraPosition, cos, cameraWorldMatrix, clamp, min, dot, exp, float, inverseSqrt, max, mix, modelWorldMatrix, output, positionView, positionWorld, renderGroup, select, sin, smoothstep, uniform, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { defineParam, params } from '../../../shared/params'
import { alpineRevisionParam, fogDayDensity, fogNightDensity, fogNightLight, fogValleyFalloff, weatherAlpineValleyMist } from '../../../shared/previewParams'
import { seaLevel } from '../seaLevel'
import { FOG_BANK_ALBEDO, FOG_BANK_LIT_SATURATION, FOG_BANK_SUN_FLOOR, FOG_BANK_SATURATION, FOG_BANK_TAU_MAX, FOG_BANK_WARM } from './fogMap'
import { sceneMistDensity } from './mistLayer'
import { atmosphereValue, storminess } from './params'
import { unifiedFogOn } from './unifiedFog'
import { RAYLEIGH_SCALE_SHARE, atmoLive } from '../sky/planetaryAtmo'
import { aerialLive, aerialOn, aerialScatteringNode, evalAerialInScope } from '../sky/aerialPerspective'
import { HORIZON_BALANCED_A, horizonBlendWeight, horizonTerrainUniform, horizonWaterUniform, veilGrazing, veilGrazingNode } from './horizonBlend'
import { curveStateNode, curveWorldOffset, horizonMeltWidth, horizonState } from '../curve'
import { seaShieldLevel } from '../water/seaShield'
import { airVolumeOf } from './airVolume'
import { MIRE_SPORE_VEIL, isMireWorld, mireSporeVeilActive } from './mireSporeVeil'
import { localSolarHour } from '../sky/localHour'
import { mireFogScale } from './weatherSample'

type N = any // TSL node

const w = 'world' as const
const group = 'Weather'

/** Defaults are the volcanic world's ash haze, the default world. */
/** Extinction per metre at sea level. 0.001 hides about two thirds of a hill 1 km away at the shore. */
export const hazeDensity = defineParam({
  id: 'weather.hazeDensity', label: 'Haze at sea level', group, scope: w,
  default: 0.00075, min: 0, max: 0.006, step: 0.00001,
})
/** Metres over which the haze thins to a third. Low for valley mist, high for a dust storm. */
export const hazeHeight = defineParam({
  id: 'weather.hazeHeight', label: 'Haze height (m)', group, scope: w,
  default: 80, min: 5, max: 400, step: 1,
})
/** Haze colour as a hue shift of the sky's own fog colour, so night stays dark. */
export const hazeTintR = defineParam({ id: 'weather.hazeTintR', label: 'Haze tint red', group, scope: w, default: 0.72, min: 0, max: 1, step: 0.01 })
export const hazeTintG = defineParam({ id: 'weather.hazeTintG', label: 'Haze tint green', group, scope: w, default: 0.62, min: 0, max: 1, step: 0.01 })
export const hazeTintB = defineParam({ id: 'weather.hazeTintB', label: 'Haze tint blue', group, scope: w, default: 0.56, min: 0, max: 1, step: 0.01 })
/** 0 the sky's colour, 1 the tint's hue at the sky's brightness. */
export const hazeTintAmount = defineParam({ id: 'weather.hazeTintAmount', label: 'Haze tint amount', group, scope: w, default: 0.35, min: 0, max: 1, step: 0.01 })

/**
 * Aerial perspective: a second, thin, high layer that makes distant ridges separate into
 * layers and shift toward the sky's own hue. 0 leaves the picture exactly as it was. Asked
 * for by the Post Effects lane for the owner's cinematic look. Enabled at unit strength
 * for ordinary play; the slider still allows players to turn it off.
 */
export const aerial = defineParam({ id: 'weather.aerial', label: 'Aerial perspective', group, scope: w, default: 1, min: 0, max: 3, step: 0.01 })
/** Extinction per metre at sea level of the aerial layer at weather.aerial 1, and its scale height. */
export const AERIAL_DENSITY = 0.0001
export const AERIAL_HEIGHT = 1600
/** Strength of the aerial layer's forward glow around the sun. */
export const AERIAL_SUN_GLOW = 0.25

let rayleighRParam = params.get('sky.rayleighR')
let rayleighGParam = params.get('sky.rayleighG')
let rayleighBParam = params.get('sky.rayleighB')
let lastRayR = NaN
let lastRayG = NaN
let lastRayB = NaN
let cachedAerialX = 1
let cachedAerialY = 1
let cachedAerialZ = 1

/**
 * Per channel weights for the aerial layer: the sky's Rayleigh scattering (sky.rayleighR, G
 * and B over their mean), pulled halfway to grey so far terrain does not all turn one hue.
 */
export function aerialWeights(out = new THREE.Vector3()): THREE.Vector3 {
  if (!rayleighRParam) rayleighRParam = params.get('sky.rayleighR')
  if (!rayleighGParam) rayleighGParam = params.get('sky.rayleighG')
  if (!rayleighBParam) rayleighBParam = params.get('sky.rayleighB')
  const r = Number(rayleighRParam?.value ?? 1), g = Number(rayleighGParam?.value ?? 1), b = Number(rayleighBParam?.value ?? 1)
  if (r !== lastRayR || g !== lastRayG || b !== lastRayB) {
    lastRayR = r; lastRayG = g; lastRayB = b
    const mean = (r + g + b) * (1 / 3) || 1
    const halfInvMean = 0.5 / mean
    cachedAerialX = 0.5 + r * halfInvMean
    cachedAerialY = 0.5 + g * halfInvMean
    cachedAerialZ = 0.5 + b * halfInvMean
  }
  return out.set(cachedAerialX, cachedAerialY, cachedAerialZ)
}

/**
 * The aerial layer's extinction per metre at sea level now: 0 with weather.aerial 0 or no air. The mist
 * every level shares is drawn by this layer too (mistLayer.ts, post.mistMatch 1; 0 otherwise).
 */
export function aerialDensityNow(): number {
  const air = Math.max(0, atmosphereValue()), mist = sceneMistDensity(air)
  // The planet's own air stands in for this layer (weather.aerialScattering): never both.
  if (aerialLive.on > 0) return mist
  return AERIAL_DENSITY * aerial.value * air * Math.min(1, fogLighting.densityScale) + mist
}

/**
 * The aerial layer's scale height now. With the planetary atmosphere on (sky.planetaryAtmo) it
 * is the air's own, so the layer thins as the camera climbs out of the air it stands for.
 */
export function aerialHeightNow(): number {
  return atmoLive.on > 0 ? atmoLive.height * RAYLEIGH_SCALE_SHARE : AERIAL_HEIGHT
}

/** How much a gale (storminess 1) thickens and lifts the haze, beyond the calm values. */
export const STORM_THICKEN = 0.6
export const STORM_LIFT = 0.3

// Pool the existing height haze lower at night. Scaling density and height
// inversely keeps the vertical optical depth unchanged, with no second layer
// or altitude cutoff. The sky, airAt and the arch all use this profile.
export const valleyCompression = (moon: number): number => 1 + 0.32 * moon

/** Shared by the scene fog, sky, clouds, headlight cones and volumetric fog. */
export const fogLighting = {
  densityScale: 1, compression: 1, scatter: new THREE.Vector3(),
  /** The moon's light in a valley's mist (#1844), and how far the moon is up: 0 by day. */
  moonMist: new THREE.Vector3(), moonUp: 0,
}
/**
 * The share of the moonlight (its irradiance) that valley mist sends on to the eye: three times what light scattered once and
 * evenly would give, for what the droplets pass on between them. Once alone did not show in pictures (#1844). Under a white
 * surface's 1 / pi.
 */
export const MOON_MIST = 3 / (4 * Math.PI)
/** How much more of a valley the mist fills in moonlight. */
export const MOON_MIST_THICKER = 1.5
/** Lights the valley mist by the moon: `key` its light on the land, `up` how far it is up. Environment calls it once the night's light is final. */
export function lightValleyMist(key: { r: number; g: number; b: number }, up: number): void {
  const share = Number.isFinite(up) ? Math.max(0, Math.min(1, up)) : 0
  fogLighting.moonUp = share
  fogLighting.moonMist.set(key.r, key.g, key.b).multiplyScalar(share * MOON_MIST)
}
let lastNightTintR = NaN, lastNightTintG = NaN, lastNightTintB = NaN
let cachedNightR = 0, cachedNightG = 0, cachedNightB = 0
/** `nightLevel` (#715) scales the night mist's radiance with the rest of the night's ambient, and the moon's light with it (#1844); 1 leaves it. */
export function updateFogLighting(night: number, nightLevel = 1, moon = 0): void {
  fogLighting.compression = valleyCompression(moon)
  fogLighting.densityScale = fogDayDensity.value + (fogNightDensity.value - fogDayDensity.value) * night
  if (isMireWorld()) fogLighting.densityScale *= mireFogScale(localSolarHour.value)
  const rgb = fogLighting.scatter
  if (night <= 0) {
    if (rgb.x !== 0 || rgb.y !== 0 || rgb.z !== 0) rgb.set(0, 0, 0)
    return
  }
  // Preserve the recipe's ash, violet or ice-blue hue even after the sun has set.
  const r = hazeTintR.value, g = hazeTintG.value, b = hazeTintB.value
  if (r !== lastNightTintR || g !== lastNightTintG || b !== lastNightTintB) {
    lastNightTintR = r; lastNightTintG = g; lastNightTintB = b
    const r2 = r * r, g2 = g * g, b2 = b * b
    const r4 = r2 * r2, g4 = g2 * g2, b4 = b2 * b2
    const maxC = r4 > g4 ? (r4 > b4 ? r4 : b4) : (g4 > b4 ? g4 : b4)
    // Preserve dark-smoke luminance (maxRaw < 1) instead of normalizing dark tints back up to 1.0 (#666).
    const maxRaw = Math.max(0, Math.min(1, Math.max(r, g, b)))
    const invMax = maxRaw / (maxC > 1e-6 ? maxC : 1e-6)
    cachedNightR = r4 * invMax; cachedNightG = g4 * invMax; cachedNightB = b4 * invMax
  }
  const scale = night * fogNightLight.value * Math.max(0, nightLevel)
  rgb.set(cachedNightR * scale, cachedNightG * scale, cachedNightB * scale)
}

/** Height-banded Alpine valley mist (#762): analytic three-plane depth with zero extra texture reads. */
export const ALPINE_MIST_DENSITY = 0.00145
export const ALPINE_MIST_HEIGHT = 25
export const ALPINE_MIST_START = 118
export const ALPINE_MIST_RAMP = 235
export const ALPINE_MIST_MAX_OPACITY = 0.30
export const ALPINE_MIST_BAND_LOW = 22
export const ALPINE_MIST_BAND_HIGH = 82
export const ALPINE_MIST_CLIFF_KEEP = 0.16

/** Active Alpine valley mist strength: strictly 0 on non-Alpine worlds and revision 0 saves. */
export function alpineValleyMistStrengthNow(): number {
  if (alpineRevisionParam.value < 1 || atmosphereValue() <= 0) return 0
  return Math.max(0, weatherAlpineValleyMist.value)
}

/** Pure CPU twin of the height-banded Alpine valley mist opacity factor in heightFog(). */
export function alpineValleyMistFactorCpu(
  camY: number,
  pointY: number,
  dist: number,
  sea: number,
  strength: number,
): number {
  if (!(strength > 1e-5) || dist <= ALPINE_MIST_START) return 0
  const dEff = dist - ALPINE_MIST_START
  const tOn = Math.max(0, Math.min(1, (dist - ALPINE_MIST_START) / (ALPINE_MIST_RAMP - ALPINE_MIST_START)))
  const onset = tOn * tOn * (3 - 2 * tOn)
  const invH = 1 / ALPINE_MIST_HEIGHT
  const ac = Math.max(camY - sea, -5) * invH
  const ap = Math.max(pointY - sea, -5) * invH
  const d = ap - ac
  const ec = Math.exp(-ac)
  const pathMean = Math.abs(d) < 1e-3 ? ec * (1 - d * 0.5) : ap >= 14 ? (ec > 1e-6 ? ec / d : 0) : (ec - Math.exp(-ap)) / d
  const tBand = Math.max(0, Math.min(1, (pointY - sea - ALPINE_MIST_BAND_LOW) / (ALPINE_MIST_BAND_HIGH - ALPINE_MIST_BAND_LOW)))
  const cliffFade = 1 - tBand * tBand * (3 - 2 * tBand) * (1 - ALPINE_MIST_CLIFF_KEEP)
  const tau = ALPINE_MIST_DENSITY * strength * dEff * onset * pathMean * cliffFade
  const maxOpacity = Math.min(0.50, ALPINE_MIST_MAX_OPACITY * Math.min(1.6, strength))
  return Math.min(1 - Math.exp(-tau), maxOpacity)
}

/** The haze numbers the shader uses now, from the sliders, storminess and the atmosphere. */
export function hazeNow(out = { density: 0, height: 70, sea: 0 }): { density: number; height: number; sea: number } {
  const air = Math.max(0, atmosphereValue())
  const s = storminess.value
  out.density = air > 0 ? hazeDensity.value * fogLighting.densityScale * fogLighting.compression * air * (1 + STORM_THICKEN * s) : 0
  out.height = hazeHeight.value * (1 + STORM_LIFT * s) / fogLighting.compression
  out.sea = seaLevel()
  return out
}

/**
 * Optical depth of the haze between two points, for tests and for anything on the CPU that
 * wants to know how hidden something is. Same formula as the shader.
 */
export function hazeDepth(h: { density: number; height: number; sea: number }, from: THREE.Vector3Like, to: THREE.Vector3Like): number {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z
  const L = Math.sqrt(dx * dx + dy * dy + dz * dz)
  const invH = 1 / h.height
  const ac = Math.max(from.y - h.sea, -5) * invH
  const ap = Math.max(to.y - h.sea, -5) * invH
  const d = ap - ac
  const mean = Math.abs(d) < 1e-3 ? Math.exp(-ac) * (1 - d * 0.5) : (Math.exp(-ac) - Math.exp(-ap)) / d
  return h.density * L * mean
}

/** The sun as the aerial layer's glow needs it, read at render time. */
export interface FogSun {
  direction: () => THREE.Vector3
  color: () => THREE.Color
  /** 0 to 1, how far the air in front of this surface is in sunlight (Environment's airLit). */
  lit?: N
  /** Lazy TSL builder for `lit`, evaluated strictly inside the sunward lobe guard. */
  litFn?: () => N
  /** The sky's light on an upward face (Environment's hemisphere light colour), for lit mist. */
  sky?: () => THREE.Color
  /** Real solar elevation sin(elev) in [-1, 1], distinct from night starlight key direction (#683). */
  sunElevation?: () => number
  /** True ambient night-sky/haze horizon radiance (fogState.side), free of terrain albedo fill (#683). */
  nightAmbient?: () => THREE.Vector3
  /**
   * This surface's share of the camera's sky light (terminatorNodes.fogScaleAt), for the air's own
   * light (weather.aerialScattering). Passed in: this module is in the planet map worker's bundle,
   * and the terminator's nodes are not.
   */
  place?: N
  /** Lazy builder for `place` so evalInScope skips fogScaleAt on zero-haze / airless fragments. */
  placeFn?: (world: N | undefined, dist: N) => N
  /** Lazy builder for a colour added to the fog's colour at a point: the cave minimum's floor (#715). */
  floorFn?: (world?: N) => N
  /** Optional single-scope horizon colour builder reusing apply()'s view dir and distance. */
  baseColorFn?: (dir: N, dist: N, normal?: N) => N
  /** Optional single-scope airLit builder reusing apply()'s distance. */
  litAtDistFn?: (dist: N, normal?: N) => N
  /** Simple uniform horizon fog colour for lightweight transparent FX/sprite fog (no terminator/aerial/banks). */
  fxColor?: N
  /** CPU reader for the base FX fog colour so `fxFog.tintedColor` applies haze tint once per render with zero lag (#681). */
  fxColorRead?: () => THREE.Vector3 | THREE.Color
}

/**
 * Mean of exp(-a) between two scaled heights, the closed form shared by both layers. `ec` is
 * exp(-ac): the camera's term, the same for every pixel, so it arrives as a uniform.
 */
const meanExp = Fn(([ac, ec, ap]: [N, N, N]) => {
  const d = ap.sub(ac).toVar() as N
  const out = float(0).toVar() as N
  // Skip exp(-ap) and division on near-level sight lines (flat plains, roads, sea level)
  // and skip exp(-ap) when ap >= 14 (exp(-14) < 8.4e-7, high peaks or above valley banks).
  If(abs(d).lessThan(1e-3), () => {
    out.assign(ec.mul(float(1).sub(d.mul(0.5))))
  }).ElseIf(ap.greaterThanEqual(14), () => {
    If(ec.greaterThan(1e-6), () => {
      out.assign(ec.div(d))
    })
  }).Else(() => {
    out.assign(ec.sub(exp(ap.negate())).div(d))
  })
  return out
}).setLayout({
  name: 'meanExp',
  type: 'float',
  inputs: [
    { name: 'ac', type: 'float' },
    { name: 'ec', type: 'float' },
    { name: 'ap', type: 'float' },
  ],
})

/**
 * Apply the active haze tint (`weather.hazeTintR/G/B`, `weather.hazeTintAmount`) to a linear
 * base fog colour while preserving Rec. 709 luminance, matching the heightFog fragment shader (#681).
 */
export function tintFogColor(
  base: { r: number; g: number; b: number } | { x: number; y: number; z: number },
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const br = 'r' in base ? base.r : base.x
  const bg = 'g' in base ? base.g : base.y
  const bb = 'b' in base ? base.b : base.z
  const amt = hazeTintAmount.value
  if (amt <= 0.001) return out.set(br, bg, bb)
  const tr = hazeTintR.value, tg = hazeTintG.value, tb = hazeTintB.value
  const invLum = 1 / Math.max(tr * 0.2126 + tg * 0.7152 + tb * 0.0722, 0.05)
  const lum = br * 0.2126 + bg * 0.7152 + bb * 0.0722
  return out.set(
    br + (tr * invLum * lum - br) * amt,
    bg + (tg * invLum * lum - bg) * amt,
    bb + (tb * invLum * lum - bb) * amt,
  )
}

/**
 * Pure CPU reference matching `leanAirKeepFn` and `heightFog`'s height-haze + uniform-fog +
 * Balanced A foreground damp transmittance (without aerial perspective, horizon veil, or fog banks, #681).
 */
export function leanAirTransmittance(
  h: { density: number; height: number; sea: number },
  from: THREE.Vector3Like,
  to: THREE.Vector3Like,
  opts: { uniformDensity?: number; planetary?: boolean; aerialHeight?: number; horizonBlend?: number } = {},
): number {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z
  const L = Math.sqrt(dx * dx + dy * dy + dz * dz)
  const hazeTau = h.density > 1e-7 ? hazeDepth(h, from, to) : 0
  const uDens = opts.uniformDensity ?? 0
  let uniTau = 0
  if (uDens > 1e-7) {
    let aerialMean = 1
    if (opts.planetary) {
      const aH = opts.aerialHeight ?? aerialHeightNow()
      const ac = Math.max(from.y - h.sea, -5) / aH
      const ap = Math.max(to.y - h.sea, -5) / aH
      const d = ap - ac
      aerialMean = Math.abs(d) < 1e-3 ? Math.exp(-ac) * (1 - d * 0.5) : (Math.exp(-ac) - Math.exp(-ap)) / d
    }
    const u = L * uDens * aerialMean
    uniTau = u * u
  }
  const tau = hazeTau + uniTau
  const hazeFactor = tau > 1e-7 ? (tau >= 14 ? 1 : 1 - Math.exp(-tau)) : 0
  const damp = HORIZON_BALANCED_A.terrainLowHazeDamp * Math.max(0, Math.min(1, opts.horizonBlend ?? horizonBlendWeight()))
  const hazeKeep = 1 - damp * veilGrazing(from.y - to.y, L)
  return 1 - Math.max(0, Math.min(1, hazeFactor * hazeKeep))
}

/**
 * Pure CPU reference for short-range unlit FX haze using CPU-hoisted `fx.camFog`
 * `(camDensity, camUniformDensity, oneMinusDamp)`. Matches `leanAirTransmittance` identically
 * at `to.y === from.y` (camera altitude) while requiring only 1 `exp()` per fragment (#151).
 */
export function shortFxAirTransmittance(camFog: { x: number; y: number; z: number }, dist: number): number {
  const u = dist * camFog.y
  const tau = dist * camFog.x + u * u
  const hazeFactor = 1 - Math.exp(-Math.min(tau, 14))
  return 1 - hazeFactor * camFog.z
}

/**
 * Closed-form height-aware air transmittance for leanFog tiers ('fx', 'underwater', 'vehicle'):
 * matches heightFog's exponential height falloff (`meanExp`), planetary uniform-fog thinning,
 * and Balanced A foreground haze damp (`horizonTerrainUniform.w`) with zero fog-bank textures,
 * zero aerial scattering, zero orbital terminator, and zero caustics (#681).
 *
 * Inline `Fn` (no separate layout wrapper) because every material evaluates it at most once;
 * calling `meanExp` directly from `main()` also keeps top-level WGSL helper declaration order
 * deterministic across the 1st and 2nd builds sharing one `Underwater` fogNode (so `lavaSea`
 * and `lavaRiver` deduplicate into a single WebGPU pipeline, #151).
 */
export const leanAirKeepFn = Fn(
  ([dist, y, camY, sea, density, invHeight, uniformDensity, planetary, ah, camU, damp]: [N, N, N, N, N, N, N, N, N, N, N]) => {
    const above = max(y.sub(sea), -5.0).toVar() as N
    const hazeTau = float(0).toVar() as N
    If(density.greaterThan(1e-7), () => {
      hazeTau.assign(density.mul(dist).mul(meanExp(camU.x, camU.y, above.mul(invHeight))))
    })
    const uniTau = float(0).toVar() as N
    If(uniformDensity.greaterThan(1e-7), () => {
      const aerialMean = float(1).toVar() as N
      If(planetary.greaterThan(0.5), () => {
        aerialMean.assign(meanExp(camU.z, camU.w, above.mul(ah)))
      })
      const u = dist.mul(uniformDensity).mul(aerialMean).toVar() as N
      uniTau.assign(u.mul(u))
    })
    const tau = hazeTau.add(uniTau).toVar() as N
    const hazeFactor = float(0).toVar() as N
    If(tau.greaterThan(1e-7), () => {
      If(tau.greaterThanEqual(14), () => {
        hazeFactor.assign(1)
      }).Else(() => {
        hazeFactor.assign(float(1).sub(exp(tau.negate())))
      })
    })
    const horizonShare = veilGrazingNode(camY.sub(y), dist)
    const hazeKeep = float(1).sub(damp.mul(horizonShare))
    return float(1).sub(clamp(hazeFactor.mul(hazeKeep), float(0), float(1)))
  },
)

const bankProfile = Fn(([lo, hi, topV, invSoft]: [N, N, N, N]) => {
  const res = float(1).toVar() as N
  // When both ray endpoints lie below the bank top, profile is identically 1; skip div + both exp() calls.
  If(hi.greaterThan(topV), () => {
    const aHi = hi.sub(topV).mul(invSoft) as N
    If(lo.lessThan(topV), () => {
      const below = clamp(topV.sub(lo).div(max(hi.sub(lo), 1e-3)), 0.0, 1.0).toVar() as N
      res.assign(below.add(float(1).sub(below).mul(meanExp(float(0), float(1), aHi))))
    }).Else(() => {
      // Both endpoints lie above the bank top (below == 0): skip division and below blend.
      // Above 14 scale heights (exp(-14) < 8.4e-7), skip both exp() calls and meanExp division completely.
      const aLo = lo.sub(topV).mul(invSoft).toVar() as N
      If(aLo.lessThan(14), () => {
        res.assign(meanExp(aLo, exp(aLo.negate()), aHi))
      }).Else(() => {
        res.assign(0)
      })
    })
  })
  return res
}, { lo: 'float', hi: 'float', topV: 'float', invSoft: 'float', return: 'float' })

const hazeTransmittanceFn = Fn(([L, y, sea, density, invHeight, uniformDensity, planetary, aerialDensity, ah, camU, weights]: [N, N, N, N, N, N, N, N, N, N, N]) => {
  const above = max(y.sub(sea), -5.0).toVar() as N
  const aerialMean = float(1).toVar() as N
  If(aerialDensity.greaterThan(1e-7).or(planetary.greaterThan(0.5).and(uniformDensity.greaterThan(1e-7))), () => {
    aerialMean.assign(meanExp(camU.z, camU.w, above.mul(ah)))
  })
  const dist = L.mul(uniformDensity).mul(select(planetary.greaterThan(0.5), aerialMean, 1.0)).toVar() as N
  const hazeTau = float(0).toVar() as N
  If(density.greaterThan(1e-7), () => {
    hazeTau.assign(density.mul(L).mul(meanExp(camU.x, camU.y, above.mul(invHeight))))
  })
  const tau = hazeTau.add(dist.mul(dist)).toVar() as N
  const tauA = aerialDensity.mul(L).mul(aerialMean).toVar() as N
  const t = vec3(1).toVar() as N
  If(tau.add(tauA).greaterThan(1e-7), () => {
    If(tau.greaterThanEqual(14), () => {
      t.assign(vec3(0))
    }).Else(() => {
      t.assign(exp(vec3(tau, tau, tau).add(weights.mul(tauA)).negate()))
    })
  })
  const share = tauA.div(tau.add(tauA).add(1e-6))
  return vec4(t, share)
}, {
  L: 'float', y: 'float', sea: 'float', density: 'float', invHeight: 'float',
  uniformDensity: 'float', planetary: 'float', aerialDensity: 'float', ah: 'float',
  camU: 'vec4', weights: 'vec3', return: 'vec4',
})

const bankProfileF16 = wgslFn(`
fn bankProfileF16(lo : f32, hi : f32, topV : f32, invSoft : f32) -> f32 {
  if (hi <= topV) { return 1.0; }
  let aHi = (hi - topV) * invSoft;
  if (lo < topV) {
    let below = f16(clamp((topV - lo) / max(hi - lo, 1e-3), 0.0, 1.0));
    var m : f16 = 0.0h;
    if (abs(aHi) < 1e-3) {
      m = 1.0h - f16(aHi * 0.5);
    } else if (aHi >= 14.0) {
      m = f16(1.0 / aHi);
    } else {
      m = f16((1.0 - exp(-aHi)) / aHi);
    }
    return f32(below + (1.0h - below) * m);
  }
  let aLo = (lo - topV) * invSoft;
  if (aLo >= 14.0) { return 0.0; }
  let ec = exp(-aLo);
  let d = aHi - aLo;
  if (abs(d) < 1e-3) { return ec * (1.0 - d * 0.5); }
  if (aHi >= 14.0) { return select(0.0, ec / d, ec > 1e-6); }
  return (ec - exp(-aHi)) / d;
}
`)

const bankDepthF16 = wgslFn(`
fn bankDepthF16(
  camY : f32, endY : f32, surfaceY : f32, sea : f32, rayL : f32,
  weights : vec2<f32>, bridgeWeight : f32,
  atCam : vec3<f32>, bridgeAtCam : f32,
  atPixel : vec4<f32>, hasMid : f32, mid : vec4<f32>,
  invValleySoft : f32, invCoastSoft : f32, invBridgeReach : f32,
  bankHeight : f32, invSummitSpan : f32, unifiedOn : f32, isOpen : f32
) -> f32 {
  let hasCoast = weights.x > 0.0001;
  let hasValley = weights.y > 0.0001;
  let hasBridge = bridgeWeight > 0.000001;
  var coast : f32 = 0.0;
  var valley : f32 = 0.0;
  var bridge : f32 = 0.0;
  if (hasMid > 0.5) {
    let yMid = (camY + endY) * 0.5;
    let lo1 = min(camY, yMid);
    let hi1 = max(camY, yMid);
    let lo2 = min(yMid, endY);
    let hi2 = max(yMid, endY);
    if (hasCoast) {
      let c1 = f16(atCam.x + mid.x);
      let c2 = f16(mid.x + atPixel.x);
      if (c1 > 0.0h) { coast += f32(c1) * bankProfileF16(lo1, hi1, sea, invCoastSoft); }
      if (c2 > 0.0h) { coast += f32(c2) * bankProfileF16(lo2, hi2, sea, invCoastSoft); }
      coast *= 0.25 * weights.x;
    }
    if (hasValley) {
      var vSum : f32 = 0.0;
      if (atCam.y > 0.0) { vSum += atCam.y * bankProfileF16(lo1, hi1, sea + atCam.z, invValleySoft); }
      if (mid.y > 0.0) {
        let midTop = sea + mid.z;
        vSum += mid.y * (bankProfileF16(lo1, hi1, midTop, invValleySoft) + bankProfileF16(lo2, hi2, midTop, invValleySoft));
      }
      if (atPixel.y > 0.0) { vSum += atPixel.y * bankProfileF16(lo2, hi2, sea + atPixel.z, invValleySoft); }
      valley = vSum * 0.25 * weights.y;
    }
    if (hasBridge) {
      var bSum : f32 = 0.0;
      if (bridgeAtCam > 0.0) { bSum += bridgeAtCam * bankProfileF16(lo1, hi1, sea + atCam.z, invBridgeReach); }
      if (mid.w > 0.0) {
        let midTop = sea + mid.z;
        bSum += mid.w * (bankProfileF16(lo1, hi1, midTop, invBridgeReach) + bankProfileF16(lo2, hi2, midTop, invBridgeReach));
      }
      if (atPixel.w > 0.0) { bSum += atPixel.w * bankProfileF16(lo2, hi2, sea + atPixel.z, invBridgeReach); }
      bridge = bSum * 0.25 * bridgeWeight;
    }
  } else {
    let lo = min(camY, endY);
    let hi = max(camY, endY);
    if (hasCoast) {
      let cSum = f16(atCam.x + atPixel.x);
      if (cSum > 0.0h) { coast = f32(cSum) * 0.5 * weights.x * bankProfileF16(lo, hi, sea, invCoastSoft); }
    }
    if (hasValley) {
      var vSum : f32 = 0.0;
      if (atCam.y > 0.0) { vSum += atCam.y * bankProfileF16(lo, hi, sea + atCam.z, invValleySoft); }
      if (atPixel.y > 0.0) { vSum += atPixel.y * bankProfileF16(lo, hi, sea + atPixel.z, invValleySoft); }
      valley = vSum * 0.5 * weights.y;
    }
    if (hasBridge) {
      var bSum : f32 = 0.0;
      if (bridgeAtCam > 0.0) { bSum += bridgeAtCam * bankProfileF16(lo, hi, sea + atCam.z, invBridgeReach); }
      if (atPixel.w > 0.0) { bSum += atPixel.w * bankProfileF16(lo, hi, sea + atPixel.z, invBridgeReach); }
      bridge = bSum * 0.5 * bridgeWeight;
    }
  }
  let total = coast + valley + bridge;
  // Skip empty air. A density epsilon here becomes visible when multiplied by a long ray.
  if (total <= 0.0) { return 0.0; }
  let raw = min(rayL * total, ${FOG_BANK_TAU_MAX.toFixed(1)});
  if (isOpen > 0.5 || unifiedOn > 0.5) { return raw; }
  let bankTop = sea + max(bankHeight, max(atPixel.z, atCam.z));
  if (surfaceY <= bankTop) { return raw; }
  return raw * (1.0 - smoothstep(0.0, 1.0, (surfaceY - bankTop) * invSummitSpan));
}
`, [bankProfileF16 as N])

/** meanExp's closed form in WGSL, written once for hazeTransmittanceF16 and alpineMistOpacityF16 (#743). */
const meanExpF16 = wgslFn(`
fn meanExpF16(ac : f32, ec : f32, ap : f32) -> f32 {
  let d = ap - ac;
  if (abs(d) < 1e-3) { return ec * (1.0 - d * 0.5); }
  if (ap >= 14.0) { return select(0.0, ec / d, ec > 1e-6); }
  return (ec - exp(-ap)) / d;
}
`)

const hazeTransmittanceF16 = wgslFn(`
fn hazeTransmittanceF16(
  L : f32, y : f32, sea : f32, density : f32, invHeight : f32,
  uniformDensity : f32, planetary : f32, aerialDensity : f32, ah : f32,
  camU : vec4<f32>, weights : vec3<f32>
) -> vec4<f32> {
  let above = max(y - sea, -5.0);
  var aerialMean = 1.0;
  if (aerialDensity > 1e-7 || (planetary > 0.5 && uniformDensity > 1e-7)) {
    aerialMean = meanExpF16(camU.z, camU.w, above * ah);
  }
  let dist = L * uniformDensity * select(1.0, aerialMean, planetary > 0.5);
  var hazeTau = 0.0;
  if (density > 1e-7) {
    hazeTau = density * L * meanExpF16(camU.x, camU.y, above * invHeight);
  }
  let tau = hazeTau + dist * dist;
  let tauA = aerialDensity * L * aerialMean;
  var t = vec3<f16>(1.0h);
  if (tau + tauA > 1e-7) {
    if (tau >= 14.0) {
      t = vec3<f16>(0.0h);
    } else {
      let opt = vec3<f16>(f16(tau)) + vec3<f16>(weights) * f16(min(tauA, 20.0));
      t = exp(max(-opt, vec3<f16>(-20.0h)));
    }
  }
  let share = tauA / (tau + tauA + 1e-6);
  return vec4<f32>(vec3<f32>(t), share);
}
`, [meanExpF16 as N])

const callBankProfile = (lo: N, hi: N, topV: N, invSoft: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return bankProfileF16({ lo, hi, topV, invSoft })
  }
  return bankProfile(lo, hi, topV, invSoft)
})()

const alpineMistOpacityF16 = wgslFn(`
fn alpineMistOpacityF16(dist : f32, relY : f32, m : vec4<f32>) -> f32 {
  let dEff = dist - ${ALPINE_MIST_START.toFixed(1)};
  if (dEff <= 0.0) { return 0.0; }
  let onset = smoothstep(${ALPINE_MIST_START.toFixed(1)}, ${ALPINE_MIST_RAMP.toFixed(1)}, dist);
  let pm = meanExpF16(m.z, m.w, max(relY, -5.0) * ${(1 / ALPINE_MIST_HEIGHT).toFixed(6)});
  let cf = 1.0 - smoothstep(${ALPINE_MIST_BAND_LOW.toFixed(1)}, ${ALPINE_MIST_BAND_HIGH.toFixed(1)}, relY) * ${(1 - ALPINE_MIST_CLIFF_KEEP).toFixed(4)};
  return min(1.0 - exp(-(m.x * dEff * onset * pm * cf)), m.y);
}
`, [meanExpF16 as N])

const callAlpineMistOpacity = (dist: N, relY: N, m: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return alpineMistOpacityF16({ dist, relY, m })
  }
  const out = float(0).toVar() as N
  const dEff = dist.sub(ALPINE_MIST_START).toVar() as N
  If(dEff.greaterThan(0), () => {
    const onset = smoothstep(ALPINE_MIST_START, ALPINE_MIST_RAMP, dist)
    const ap = max(relY, float(-5)).mul(1 / ALPINE_MIST_HEIGHT)
    const pathMean = meanExp(m.z, m.w, ap)
    const cliffFade = float(1).sub(
      smoothstep(ALPINE_MIST_BAND_LOW, ALPINE_MIST_BAND_HIGH, relY).mul(1 - ALPINE_MIST_CLIFF_KEEP),
    )
    const tauMist = m.x.mul(dEff).mul(onset).mul(pathMean).mul(cliffFade)
    out.assign(min(float(1).sub(exp(tauMist.negate())), m.y))
  })
  return out
})()

const callHazeTransmittance = (L: N, y: N, sea: N, density: N, invHeight: N, uniformDensity: N, planetary: N, aerialDensity: N, ah: N, camU: N, weights: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return hazeTransmittanceF16({ L, y, sea, density, invHeight, uniformDensity, planetary, aerialDensity, ah, camU, weights })
  }
  return hazeTransmittanceFn(L, y, sea, density, invHeight, uniformDensity, planetary, aerialDensity, ah, camU, weights)
})()

/**
 * The scene fog node for a colour and a per channel factor. three's own `fog()` takes one
 * factor for all channels; the aerial layer needs three.
 */
export const weatherFogNode = Fn(([color, factor]: [N, N]) => vec4(mix((output as N).rgb, color, factor), (output as N).a))

/**
 * The scene fog's layers, for a surface that treats them apart.
 *
 *   color       the whole fog's colour toward this pixel
 *   factor      the whole fog: mix(output, color, factor), what the scene fog node applies
 *   hazeColor   the height haze's colour; hazeFactor its share, per channel
 *   bankColor   the fog banks' colour (lit mist); bankFactor their share, grey
 *
 * factor = 1 - (1 - hazeFactor) * (1 - bankFactor), and color weights the two layers' colours so
 * mix(output, color, factor) = mix(mix(output, hazeColor, hazeFactor), bankColor, bankFactor). A surface that eases the haze by its own
 * rule (the water does, near the camera: surface.ts hazeCurve) should ease hazeFactor only and
 * apply bankFactor in full, so a fog bank lying on the sea shows on the sea:
 *
 *   const L = fogLayersOf(builder.fogNode)            // null without the weather fog
 *   const haze = L.hazeFactor.mul(easedShare)         // the surface's own curve
 *   mix(mix(output.rgb, L.hazeColor, haze), L.bankColor, L.bankFactor)
 */
export interface FogLayerValues {
  hazeColor: N
  hazeFactor: N
  skyHorizonColor: N
  /** Sunlit open-air horizon radiance before endpoint cave sky-access darkening, for distant valley mist. */
  openSkyHorizonColor: N
  dist: N
  veilLimit: N
  bankColor: N
  bankFactor: N
  hasBanks: boolean
}

export interface FxFogUniforms {
  color: N
  tintedColor: N
  density: N
  invHeight: N
  sea: N
  uniformDensity: N
  camU: N
  ah: N
  planetary: N
  /** Camera-altitude-adjusted haze (camDensity, camUniformDensity, oneMinusDamp) for short-range unlit FX (#151). */
  camFog: N
}

export interface FogLayers {
  color: N; factor: N; hazeColor: N; hazeFactor: N; bankColor: N; bankFactor: N
  /**
   * Single-scope fog application for `weatherFog`: evaluates fogDir, aerialPoints, aerialThrough,
   * and banks once per fragment instead of re-emitting them across separate color/factor graphs.
   */
  apply?: (rgb: N) => N
  /**
   * Single-scope evaluator for height haze, aerial scattering, and fog banks.
   * Call inside an existing `Fn()` scope so `hazeCurve` and `Underwater` share one evaluation
   * instead of re-emitting air fog and fog bank texture fetches multiple times.
   */
  evalInScope?: () => FogLayerValues
  /**
   * The whole atmosphere (haze, aerial scattering, the horizon veil and fog banks) between the
   * camera and `at` (this fragment when absent), as one transmit and in-scatter pair. Land and
   * every kind of water take this same evaluation (src/world/weather/atmosphere.ts, #631).
   */
  airAt?: (at?: AirPoint, scatter?: boolean, allowValleyMist?: boolean) => AirSample
  /**
   * The fog banks' optical depth along a sight line that ends on nothing (the sky's), by the
   * same sums as a surface's, and the sea level they stand on. Absent with no banks.
   */
  openBank?: { depth: (ray: BankRay) => N; sea: N; input: FogBanksInput }
  /** Lightweight height-aware fog uniforms for leanFog tiers ('fx', 'underwater', 'vehicle', #681). */
  fxFog?: FxFogUniforms
}
/** The air between the camera and a point, as `rgb * transmit + inscatter` (linear, before tone mapping). */
export interface AirSample { transmit: N; inscatter: N }
/**
 * A point the air is measured to: flat world position, the rendered sight line's length and,
 * optionally, its unit direction and the facing of the surface there (the fragment's own normal
 * when absent; the air volume has no surface and takes the face turned to the camera).
 */
export interface AirPoint { world: N; dist: N; dir?: N; normal?: N }
/** A sight line from `cam` to the flat world place `pXZ` at height `y`, `L` metres long. */
export interface BankRay { cam: N; pXZ: N; y: N; L: N }
const layersByNode = new WeakMap<object, FogLayers>()

/** SpriteNodeMaterial builds the billboard in view space, bypassing positionLocal. Recover
 * the drawn world point and undo the same centre offset applyCurve used for all four vertices. */
export function airAtFragment(layers: FogLayers, material: N): AirSample {
  const scatter = material.blending !== THREE.AdditiveBlending
  const allowValleyMist = !material?.userData?.noAlpineMist
  if (!material.isSpriteNodeMaterial) return layers.airAt!(undefined, scatter, allowValleyMist)
  const drawn = cameraWorldMatrix.mul(vec4(positionView, 1)).xyz
  const center = modelWorldMatrix.mul(vec4(vec3(material.positionNode ?? 0), 1)).xyz
  const world = material.curved
    ? drawn.sub(curveWorldOffset(center, curveStateNode).toVarying('vFogSpriteOffset'))
    : drawn
  return layers.airAt!({ world: world.toVar(), dist: fogLength, dir: fogDir }, scatter, allowValleyMist)
}

/**
 * Whether a material reads its air from the air volume (airVolume.ts, #771) rather than
 * compiling the whole air graph: the small things the picture holds many of. The land, caves
 * and liquid surfaces keep the per-pixel air (they span the distance the air changes over).
 */
export function usesAirVolume(material: N): boolean {
  const ud = material?.userData as { leanFog?: string; airVolume?: boolean } | undefined
  if (!ud || ud.airVolume === false) return false
  // The set the cheap fog tiers covered before #743: tagged props and vehicles, and every unlit
  // sprite, ribbon, beam and point (particles, sparks, smoke, spray, glows).
  // (PointsNodeMaterial extends SpriteNodeMaterial, so the points test only names it.)
  return ud.leanFog === 'vehicle' || ud.leanFog === 'fx' || ud.leanFog === 'underwater'
    || Boolean(material.isSpriteNodeMaterial || material.isMeshBasicNodeMaterial || material.isMeshBasicMaterial || material.isPointsNodeMaterial)
}

/**
 * The air to this fragment for `material`: from the air volume where the material reads it,
 * else the whole graph here. `allowVolume` false keeps the per-pixel air (liquid surfaces).
 */
export function materialAir(layers: FogLayers, material: N, allowVolume = true): AirSample {
  const volume = allowVolume && usesAirVolume(material) ? airVolumeOf(layers) : null
  return volume ? volume.sample() : airAtFragment(layers, material)
}

/** Compose linear air with the source coverage that the blend actually replaces. */
export function fogSource(source: N, air: AirSample, material: THREE.Material): N {
  return vec4(fogSourceRgb(source, air, material), source.a)
}

export function fogSourceRgb(source: N, air: AirSample, material: THREE.Material): N {
  const transmitted = source.rgb.mul(air.transmit)
  if (material.blending === THREE.AdditiveBlending) return transmitted
  // Custom One / OneMinusSrcAlpha materials already store covered (premultiplied) RGB.
  // Three's premultipliedAlpha flag is handled later by setupOutput.
  const covered = material.blending === THREE.CustomBlending
    && material.blendSrc === THREE.OneFactor && material.blendDst === THREE.OneMinusSrcAlphaFactor
  return transmitted.add(covered ? air.inscatter.mul(source.a) : air.inscatter)
}

/** Per-draw fog control for pooled materials, shared by air-only and liquid scenes. */
export function scaleSourceFog(source: N, material: THREE.Material, fogged: () => N): N {
  const scale = material.userData.fogScaleNode as N
  if (!scale && !material.transparent) return fogged()
  const result = vec4(source).toVar()
  // A custom premultiplied blend can emit RGB independently of alpha.
  const visible = material.transparent && (material.blending !== THREE.CustomBlending || material.blendSrc === THREE.SrcAlphaFactor)
    ? source.a.greaterThan(0)
    : undefined
  const enabled = scale ? scale.greaterThan(0) : undefined
  const assign = () => {
    const seen = fogged()
    result.assign(scale ? mix(source, seen, scale) : seen)
  }
  if (visible || enabled) If(visible && enabled ? visible.and(enabled) : visible ?? enabled, assign)
  else assign()
  return result
}

/** The weather fog node for `layers`, remembered so fogLayersOf can find the layers again. */
export function weatherFog(layers: FogLayers): N {
  const node = layers.airAt
    ? Fn(([], builder: N) => {
        const source = vec4(output).toVar()
        return scaleSourceFog(source, builder.material, () =>
          fogSource(source, materialAir(layers, builder.material), builder.material))
      })()
    : layers.apply
    ? Fn(() => vec4(layers.apply!((output as N).rgb), (output as N).a))()
    : weatherFogNode(layers.color, layers.factor)
  layersByNode.set(node, layers)
  return node
}
/** The layers behind a scene fog node made by weatherFog, or null for any other fog. */
export function fogLayersOf(fogNode: unknown): FogLayers | null {
  return fogNode && typeof fogNode === 'object' ? layersByNode.get(fogNode) ?? null : null
}

/**
 * Fog colour and per channel factor for `weatherFogNode`: `color` (the sky's directional fog
 * colour) and `uniformDensity` (the existing `weather.fogDensity` uniform) come from
 * Environment, and `sun` for the aerial layer's glow. Uniforms update once per render from
 * the sliders; dragging one never recompiles.
 */
/**
 * Fog banks for heightFog (fogMap.ts), as nodes Environment keeps current: the map texture,
 * how much of each kind the hour shows times the world's strength, the bank height, the
 * detail (0 off, 1 one tap, 2 three), and the density at the camera, worked out on the CPU.
 */
export interface FogBanksInput {
  map: N
  /** (coast weight, valley weight) already times strength and FOG_BANK_DENSITY. */
  weights: N
  /** 1 / the map's world size. */
  invSize: N
  height: N
  /** Optional precomputed 1 / height uniform. */
  invHeight?: N
  detail: N
  /** The map's (coast, valley, valley fog top) at the camera's ground position. */
  atCamera: N
  /** How much brighter than the haze a bank's mist is: 1 at night, more by day. */
  glow: N
  /**
   * The mist rising from the banks toward the cloud (fogBridge.ts, the map's fourth channel): its weight
   * (0 with post.cloudFogBridge off), 1 / the metres it thins to a third over, and the map's value at the camera.
   */
  bridge?: N
  invBridgeReach?: N
  bridgeAtCamera?: N
}

// positionView already carries the planet-curve bend applied in setupPositionView (curve.ts),
// so rotating it by cameraWorldMatrix recovers the curved world sight ray and length(positionView)
// recovers its exact length without running curveWorldOffset (sqrt, sin, cos, 2x div) per fragment.
export const fogRay = (cameraWorldMatrix as N).mul(vec4(positionView, 0)).xyz as N
const fogLenSq = max(dot(positionView, positionView), 1e-8).toVar() as N
const invFogLen = inverseSqrt(fogLenSq).toVar() as N
export const fogLength = fogLenSq.mul(invFogLen).toVar() as N
export const fogDir = (fogRay as N).mul(invFogLen).toVar() as N

/**
 * Lit fog-bank mist colour on the CPU (#683): by day and at sunrise, fog banks scatter sky + sun
 * light directly; once the real sun drops below the horizon, bank radiance eases smoothly into
 * true ambient night-sky/haze radiance (`nightSide`) instead of ingesting the fixed-angle starlight
 * key or terrain `starlightAlbedoScale` compensation.
 */
export function computeBankLitColor(
  skyC: { r: number; g: number; b: number },
  sunC: { r: number; g: number; b: number },
  sunY: number,
  scatter: { x: number; y: number; z: number },
  nightSide?: { x: number; y: number; z: number } | null,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const dT = Math.max(0, Math.min(1, (sunY + 0.05) / 0.11))
  const dayW = dT * dT * (3 - 2 * dT)
  let dr = 0, dg = 0, db = 0
  if (dayW > 0) {
    const t = Math.max(0, Math.min(1, sunY * (1 / 0.18)))
    const onTop = Math.max(sunY, 0) + t * t * (3 - 2 * t) * FOG_BANK_SUN_FLOOR
    const lr = (skyC.r + sunC.r * onTop) * FOG_BANK_ALBEDO
    const lg = (skyC.g + sunC.g * onTop) * FOG_BANK_ALBEDO
    const lb = (skyC.b + sunC.b * onTop) * FOG_BANK_ALBEDO
    const lum = lr * 0.2126 + lg * 0.7152 + lb * 0.0722
    dr = lum + (lr - lum) * FOG_BANK_LIT_SATURATION + scatter.x
    dg = lum + (lg - lum) * FOG_BANK_LIT_SATURATION + scatter.y
    db = lum + (lb - lum) * FOG_BANK_LIT_SATURATION + scatter.z
  }
  if (dayW >= 1) return out.set(dr, dg, db)
  let nr: number, ng: number, nb: number
  if (nightSide) {
    const nLum = nightSide.x * 0.2126 + nightSide.y * 0.7152 + nightSide.z * 0.0722
    nr = nLum + (nightSide.x - nLum) * FOG_BANK_LIT_SATURATION
    ng = nLum + (nightSide.y - nLum) * FOG_BANK_LIT_SATURATION
    nb = nLum + (nightSide.z - nLum) * FOG_BANK_LIT_SATURATION
  } else {
    const lr = skyC.r * FOG_BANK_ALBEDO
    const lg = skyC.g * FOG_BANK_ALBEDO
    const lb = skyC.b * FOG_BANK_ALBEDO
    const lum = lr * 0.2126 + lg * 0.7152 + lb * 0.0722
    nr = lum + (lr - lum) * FOG_BANK_LIT_SATURATION + scatter.x
    ng = lum + (lg - lum) * FOG_BANK_LIT_SATURATION + scatter.y
    nb = lum + (lb - lum) * FOG_BANK_LIT_SATURATION + scatter.z
  }
  return out.set(
    nr + (dr - nr) * dayW,
    ng + (dg - ng) * dayW,
    nb + (db - nb) * dayW,
  )
}

export function heightFog(color: N, uniformDensity: N, sun?: FogSun, banks?: FogBanksInput): FogLayers {
  const state = hazeNow()
  // Pre-normalize tint by its Rec. 709 luminance once per frame on CPU so every fragment skips
  // dot(tint, LUM) + max + div across the whole scene.
  const tintNorm = new THREE.Vector3(1, 1, 1)
  let tintAmount = 0
  const live = <T,>(initial: T, read: (frame?: { camera?: THREE.Camera | null; renderId?: number }) => T) => (uniform(initial as never) as N).setGroup(renderGroup).onRenderUpdate(read)
  let lastHazeRenderId = -1
  const readHaze = (frame?: { renderId?: number }) => {
    const rid = frame?.renderId
    if (rid === undefined || rid !== lastHazeRenderId) {
      hazeNow(state)
      if (rid !== undefined) lastHazeRenderId = rid
    }
    return state
  }
  const density = live(state.density, (f) => readHaze(f).density)
  const invHeight = live(1 / state.height, (f) => 1 / readHaze(f).height)
  const sea = live(state.sea, (f) => readHaze(f).sea)
  let lastTintR = NaN, lastTintG = NaN, lastTintB = NaN
  const tintNormU = live(tintNorm, () => {
    const r = hazeTintR.value, g = hazeTintG.value, b = hazeTintB.value
    if (r !== lastTintR || g !== lastTintG || b !== lastTintB) {
      lastTintR = r; lastTintG = g; lastTintB = b
      const invLum = 1 / Math.max(r * 0.2126 + g * 0.7152 + b * 0.0722, 0.05)
      tintNorm.set(r * invLum, g * invLum, b * invLum)
    }
    return tintNorm
  })
  const tintAmountU = live(tintAmount, () => (tintAmount = hazeTintAmount.value))

  let lastValleyFalloff = NaN, cachedInvValleyFalloff = 1
  const valleySoftU = live(Math.max(fogValleyFalloff.value, 1e-4), () => Math.max(fogValleyFalloff.value, 1e-4))
  const invValleyFalloff = live(1 / Math.max(fogValleyFalloff.value, 1e-4), () => {
    const v = fogValleyFalloff.value
    if (v !== lastValleyFalloff) { lastValleyFalloff = v; cachedInvValleyFalloff = 1 / Math.max(v, 1e-4) }
    return cachedInvValleyFalloff
  })
  const cam = cameraPosition as N
  const pXZ = (positionWorld as N).xz
  const y = (positionWorld as N).y
  const surfaceHeight = y
  const L = fogLength as N
  // The camera's scaled height in each layer and its exp, once per render rather than per
  // pixel: (haze a_c, exp(-a_c), aerial a_c, exp(-a_c)). Same camera as `cameraPosition`.
  const camTerms = new THREE.Vector4(0, 1, 0, 1)
  let lastCamY = NaN, lastCamSea = NaN, lastCamH = NaN, lastCamAH = NaN
  const camU = live(camTerms, (frame?: { camera?: THREE.Camera | null; renderId?: number }) => {
    const h = readHaze(frame)
    const camY = frame?.camera ? frame.camera.matrixWorld.elements[13] : 0
    const ahNow = aerialHeightNow()
    if (camY !== lastCamY || h.sea !== lastCamSea || h.height !== lastCamH || ahNow !== lastCamAH) {
      lastCamY = camY; lastCamSea = h.sea; lastCamH = h.height; lastCamAH = ahNow
      const above = Math.max(camY - h.sea, -5)
      const a = above / h.height, b = above / ahNow
      camTerms.set(a, Math.exp(-a), b, Math.exp(-b))
    }
    return camTerms
  })
  // The aerial layer's mean density along the sight line, for its own depth below. With the
  // planetary atmosphere on, the uniform fog thins by it too: looking down from 500 m the
  // sight line is mostly thin air, and an even fog over its whole length veiled the island.
  const ah = live(1 / AERIAL_HEIGHT, () => 1 / aerialHeightNow())
  const aerialDensity = live(0, () => aerialDensityNow())
  const planetary = live(0, () => atmoLive.on)
  // Camera-altitude-adjusted haze terms for short-range unlit FX/sprites/beams/particles:
  // (density * exp(-above / height), uniformDensity * (planetary ? exp(-above / aerialHeight) : 1), 1 - lowHazeDamp).
  const camFogVec = new THREE.Vector3(0, 0, 1)
  const camFog = live(camFogVec, (frame?: { camera?: THREE.Camera | null; renderId?: number }) => {
    const h = readHaze(frame)
    const camY = frame?.camera ? frame.camera.matrixWorld.elements[13] : 0
    const above = Math.max(camY - h.sea, -5)
    const camDens = h.density > 1e-7 ? h.density * Math.exp(-above / h.height) : 0
    const rawUni = Number((uniformDensity as { value?: number } | undefined)?.value ?? 0)
    const camUni = rawUni > 1e-7
      ? rawUni * (atmoLive.on > 0.5 ? Math.exp(-above / aerialHeightNow()) : 1)
      : 0
    const oneMinusDamp = 1 - HORIZON_BALANCED_A.terrainLowHazeDamp * horizonBlendWeight()
    return camFogVec.set(camDens, camUni, oneMinusDamp)
  })
  // Analytic height-banded Alpine valley mist (#762): (density, maxOpacity, camA, exp(-camA)).
  // Strictly zero outside revision >= 1 Alpine worlds so other worlds skip the branch completely.
  const valleyMistVec = new THREE.Vector4(0, 0, 0, 1)
  const valleyMistU = live(valleyMistVec, (frame?: { camera?: THREE.Camera | null; renderId?: number }) => {
    const strength = alpineValleyMistStrengthNow() * (1 + MOON_MIST_THICKER * fogLighting.moonUp)
    if (strength <= 1e-5) return valleyMistVec.set(0, 0, 0, 1)
    const h = readHaze(frame)
    const camY = frame?.camera ? frame.camera.matrixWorld.elements[13] : 0
    const ac = Math.max(camY - h.sea, -5) / ALPINE_MIST_HEIGHT
    const maxOpacity = Math.min(0.50, ALPINE_MIST_MAX_OPACITY * Math.min(1.6, strength))
    return valleyMistVec.set(ALPINE_MIST_DENSITY * strength, maxOpacity, ac, Math.exp(-ac))
  })
  const moonMistU = live(fogLighting.moonMist, () => fogLighting.moonMist)
  // Zero-sampler analytic rolling marsh mist for Mire Bioluminescent Spore-Veil (#1321).
  // Strictly zero on all non-Mire worlds and when weather.mireSporeVeil === 0.
  const mireMist = MIRE_SPORE_VEIL.marshMist
  const mireMistVec = new THREE.Vector4(0, 0, 0, 1)
  const mireMistU = live(mireMistVec, (frame?: { camera?: THREE.Camera | null; renderId?: number }) => {
    if (!(atmosphereValue() > 0) || !mireSporeVeilActive()) return mireMistVec.set(0, 0, 0, 1)
    const h = readHaze(frame)
    const camY = frame?.camera ? frame.camera.matrixWorld.elements[13] : 0
    const ac = Math.max(camY - h.sea, -5) / mireMist.height
    // Thin the far cap too, or long sight lines still end in the same solid jade veil.
    const scale = mireFogScale(localSolarHour.value)
    return mireMistVec.set(mireMist.density * scale, mireMist.maxOpacity * scale, ac, Math.exp(-ac))
  })
  // The fog banks' own optical depth, kept apart so a surface can treat the two layers apart.
  let tauBank: N = float(0)
  let evalBankDepth: ((len: N) => N) | null = null
  let openBankDepth: ((ray: BankRay) => N) | undefined
  let pointBankDepth: ((pXZ: N, y: N, len: N) => N) | null = null

  // Fog banks (fogMap.ts): sampled where the sight line ends and, at full detail, half way
  // along it, using flat map coordinates, averaged with the camera's.
  if (banks) {
    // Hoist 1 / (max(banks.height, valleyFalloff) * 3) to CPU so fog-bank summit fade skips per-pixel max + div.
    const summitSpan = () => 1 / (3 * Math.max(Number(banks.height?.value) || 1, fogValleyFalloff.value, 1e-4))
    const invSummitSpan = live(summitSpan(), summitSpan)
    // Inside its own shader function: If needs one, and heightFog builds its graph outside any.
    // One builder for every sight line: this surface's (no argument), and one that ends on nothing,
    // the sky's (unifiedFog.ts), so a hill and the sky beside it cross the same mist (issue 389).
    const surfaceCam = cam, surfaceXZ = pXZ, surfaceY = y
    const bankDepthFor = (open?: BankRay, point?: { pXZ: N; y: N }) => Fn(([len]: [N], builder: N) => {
      const cam = open?.cam ?? surfaceCam, pXZ = open?.pXZ ?? point?.pXZ ?? surfaceXZ, y = open?.y ?? point?.y ?? surfaceY, rayL = open?.L ?? len
      const out = float(0).toVar() as N
      const bridgeWeight: N = banks.bridge ?? float(0)
      const invCoastSoft: N = banks.invHeight ?? float(1).div(banks.height)
      const invReach: N = banks.invBridgeReach ?? float(0.01)
      const hereBridge: N = banks.bridgeAtCamera ?? float(0)
      If(banks.detail.greaterThan(0.5).and(banks.weights.x.add(banks.weights.y).add(bridgeWeight).greaterThan(0)), () => {
        const mapAtXZ = (xz: N): N => banks.map.sample(xz.mul(banks.invSize).add(0.5)).level(float(0)) as N
        const hasCoast = banks.weights.x.greaterThan(0.0001).toVar()
        const hasValley = banks.weights.y.greaterThan(0.0001).toVar()
        const hasBridge = bridgeWeight.greaterThan(0.000001).toVar()
        const camXZ = vec2(cam.x, cam.z)
        // Bound rising surface rays to the active fog-bank ceiling so distant dry summits never
        // sample outside the foreground bank and invert near-vs-far optical depth (#683).
        // Sample the surface first so perched upland valleys (`atPixel.g > 0`) raise the active
        // ceiling to their own top and skip any extra map lookup; only dry summits above the
        // ceiling resample at the ceiling-exit point `pEndXZ`.
        const atPixel = (open ? vec4(banks.atCamera, hereBridge) : mapAtXZ(pXZ)).toVar()
        let activeL: N = rayL
        let endY: N = y
        let pEndXZ: N = pXZ
        if (!open) {
          const camValleyTop = select(banks.atCamera.y.greaterThan(0).or(hereBridge.greaterThan(0)), banks.atCamera.z, float(0))
          const surfValleyTop = select(atPixel.g.greaterThan(0).or(atPixel.a.greaterThan(0)), atPixel.b, float(0))
          const valleyTopRef = max(camValleyTop, surfValleyTop)
          const coastCeil = select(hasCoast, sea.add(banks.height.mul(3)), float(-1e9))
          const valleyCeil = select(hasValley, sea.add(valleyTopRef).add(valleySoftU.mul(3)), float(-1e9))
          const bridgeCeil = select(hasBridge, sea.add(valleyTopRef).add(float(3).div(max(invReach, float(1e-4)))), float(-1e9))
          const rawCeil = max(max(coastCeil, valleyCeil), bridgeCeil)
          const ceilSoft = max(select(hasCoast, banks.height, float(0)), max(select(hasValley, valleySoftU, float(0)), float(1)))
          const activeCeil = max(rawCeil, cam.y.add(ceilSoft))
          const dyRay = y.sub(cam.y).toVar() as N
          const tActive = select(dyRay.greaterThan(1e-4), clamp(activeCeil.sub(cam.y).div(max(dyRay, float(1e-4))), float(0), float(1)), float(1)).toVar() as N
          activeL = rayL.mul(tActive).toVar() as N
          endY = cam.y.add(dyRay.mul(tActive)).toVar() as N
          pEndXZ = mix(camXZ, pXZ, tActive).toVar() as N
          If(tActive.lessThan(1), () => {
            atPixel.assign(mapAtXZ(pEndXZ))
          })
        }
        // Dropping the midpoint on short rays changed the integral in a single
        // pixel on slopes crossing 28 m. Only the quality setting chooses the
        // sampling rule, as in bankDepthCpu. The sky still uses the camera tap.
        const fullBank = banks.detail.greaterThan(1.5)
        if (useShaderF16(builder)) {
          enableF16(builder)
          const hasMid = float(0).toVar() as N
          const midVal = vec4(0, 0, 0, 0).toVar() as N
          if (!open) {
            If(fullBank, () => {
              hasMid.assign(1)
              midVal.assign(mapAtXZ(camXZ.add(pEndXZ).mul(0.5)))
            })
          }
          out.assign(bankDepthF16({
            camY: cam.y, endY, surfaceY: y, sea, rayL: activeL,
            weights: banks.weights, bridgeWeight,
            atCam: banks.atCamera, bridgeAtCam: hereBridge,
            atPixel, hasMid, mid: midVal,
            invValleySoft: invValleyFalloff, invCoastSoft, invBridgeReach: invReach,
            bankHeight: banks.height, invSummitSpan, unifiedOn: unifiedFogOn, isOpen: float(open ? 1 : 0),
          }))
          return
        }
        const invValleySoft = invValleyFalloff as N
        const coast = float(0).toVar() as N
        const valley = float(0).toVar() as N
        const bridge = float(0).toVar() as N
        const evalTwoEnd = () => {
          const lo = min(cam.y, endY).toVar() as N, hi = max(cam.y, endY).toVar() as N
          If(hasCoast, () => {
            const cSum = banks.atCamera.x.add(atPixel.r).toVar() as N
            If(cSum.greaterThan(0), () => {
              coast.assign(cSum.mul(0.5).mul(banks.weights.x).mul(callBankProfile(lo, hi, sea, invCoastSoft)))
            })
          })
          If(hasValley, () => {
            const vSum = float(0).toVar() as N
            If(banks.atCamera.y.greaterThan(0), () => {
              vSum.addAssign(banks.atCamera.y.mul(callBankProfile(lo, hi, sea.add(banks.atCamera.z), invValleySoft)))
            })
            If(atPixel.g.greaterThan(0), () => {
              vSum.addAssign(atPixel.g.mul(callBankProfile(lo, hi, sea.add(atPixel.b), invValleySoft)))
            })
            valley.assign(vSum.mul(0.5).mul(banks.weights.y))
          })
          If(hasBridge, () => {
            const bSum = float(0).toVar() as N
            If(hereBridge.greaterThan(0), () => {
              bSum.addAssign(hereBridge.mul(callBankProfile(lo, hi, sea.add(banks.atCamera.z), invReach)))
            })
            If(atPixel.a.greaterThan(0), () => {
              bSum.addAssign(atPixel.a.mul(callBankProfile(lo, hi, sea.add(atPixel.b), invReach)))
            })
            bridge.assign(bSum.mul(0.5).mul(bridgeWeight))
          })
        }
        // Compile-time JS guard keeps open sky-bank shaders (PostChain) free of any dead mapAtXZ fetch.
        if (open) {
          evalTwoEnd()
        } else {
          If(fullBank, () => {
            const mid = mapAtXZ(camXZ.add(pEndXZ).mul(0.5)).toVar()
            const yMid = cam.y.add(endY).mul(0.5).toVar() as N
            const lo1 = min(cam.y, yMid).toVar() as N, hi1 = max(cam.y, yMid).toVar() as N
            const lo2 = min(yMid, endY).toVar() as N, hi2 = max(yMid, endY).toVar() as N
            If(hasCoast, () => {
              const c1 = banks.atCamera.x.add(mid.r).toVar() as N
              const c2 = mid.r.add(atPixel.r).toVar() as N
              const cSum = float(0).toVar() as N
              If(c1.greaterThan(0), () => { cSum.addAssign(c1.mul(callBankProfile(lo1, hi1, sea, invCoastSoft))) })
              If(c2.greaterThan(0), () => { cSum.addAssign(c2.mul(callBankProfile(lo2, hi2, sea, invCoastSoft))) })
              coast.assign(cSum.mul(0.25).mul(banks.weights.x))
            })
            If(hasValley, () => {
              const vSum = float(0).toVar() as N
              If(banks.atCamera.y.greaterThan(0), () => {
                vSum.addAssign(banks.atCamera.y.mul(callBankProfile(lo1, hi1, sea.add(banks.atCamera.z), invValleySoft)))
              })
              If(mid.g.greaterThan(0), () => {
                const midTop = sea.add(mid.b).toVar() as N
                vSum.addAssign(mid.g.mul(callBankProfile(lo1, hi1, midTop, invValleySoft).add(callBankProfile(lo2, hi2, midTop, invValleySoft))))
              })
              If(atPixel.g.greaterThan(0), () => {
                vSum.addAssign(atPixel.g.mul(callBankProfile(lo2, hi2, sea.add(atPixel.b), invValleySoft)))
              })
              valley.assign(vSum.mul(0.25).mul(banks.weights.y))
            })
            If(hasBridge, () => {
              const bSum = float(0).toVar() as N
              If(hereBridge.greaterThan(0), () => {
                bSum.addAssign(hereBridge.mul(callBankProfile(lo1, hi1, sea.add(banks.atCamera.z), invReach)))
              })
              If(mid.a.greaterThan(0), () => {
                const midTop = sea.add(mid.b).toVar() as N
                bSum.addAssign(mid.a.mul(callBankProfile(lo1, hi1, midTop, invReach).add(callBankProfile(lo2, hi2, midTop, invReach))))
              })
              If(atPixel.a.greaterThan(0), () => {
                bSum.addAssign(atPixel.a.mul(callBankProfile(lo2, hi2, sea.add(atPixel.b), invReach)))
              })
              bridge.assign(bSum.mul(0.25).mul(bridgeWeight))
            })
          }).Else(evalTwoEnd)
        }
        const total = coast.add(valley).add(bridge).toVar() as N
        If(total.greaterThan(0), () => {
          if (open) {
            out.assign(min(activeL.mul(total), float(FOG_BANK_TAU_MAX)))
          } else {
            const bankTop = sea.add(max(banks.height, max(atPixel.b, banks.atCamera.z))).toVar()
            If(y.lessThanEqual(bankTop).or(unifiedFogOn.greaterThan(0.5)), () => {
              out.assign(min(activeL.mul(total), float(FOG_BANK_TAU_MAX)))
            }).Else(() => {
              const keep = float(1).sub(smoothstep(0, 1, y.sub(bankTop).mul(invSummitSpan)))
              out.assign(min(activeL.mul(total), float(FOG_BANK_TAU_MAX)).mul(keep))
            })
          }
        })
      })
      return out
    })
    const surfaceBankDepth = bankDepthFor()
    evalBankDepth = (len: N) => surfaceBankDepth(len)
    tauBank = surfaceBankDepth(L).toVar()
    openBankDepth = (ray: BankRay) => bankDepthFor(ray)(ray.L)
    pointBankDepth = (pXZ: N, y: N, len: N) => bankDepthFor(undefined, { pXZ, y })(len)
  }

  // The aerial layer, per channel. Zero when weather.aerial is 0 or there is no air.
  const weights = live(new THREE.Vector3(1, 1, 1), () => aerialWeights(weightsValue))
  const sunDirU = sun ? live(new THREE.Vector3(0, 1, 0), sun.direction) : null
  const sunColorU = sun ? live(new THREE.Color(), sun.color) : null
  // The height haze and aerial layer, per channel, and the fog banks, grey: the whole fog is
  // what both let through, 1 - tHaze * tBank. Computed in one typed WGSL helper so the aerial
  // and non-aerial branches never duplicate hazeTau/aerialMean in every fogged fragment shader.
  const hazeRes = callHazeTransmittance(L, y, sea, density, invHeight, uniformDensity, planetary, aerialDensity, ah, camU, weights).toVar() as N
  const tHaze = hazeRes.xyz as N
  const aerialShare = hazeRes.w as N
  const tBank = Fn(() => {
    const out = float(1).toVar() as N
    const tb = float(tauBank as N).toVar() as N
    If(tb.greaterThan(0), () => { out.assign(exp(tb.negate())) })
    return out
  })().toVar() as N
  // Aerial perspective from the planet's own air (weather.aerialScattering, sky/aerialPerspective.ts):
  // what that air lets through joins the haze's, so every surface that takes the fog takes it. Off,
  // `through` is exactly 1 and the layer above is the whole of it, as shipped.
  const air = sun ? aerialScatteringNode(y, L, fogDir as N, sunDirU!, sun.litFn, sun.place ?? float(1)) : null
  const tGround = tHaze
  const tAll = (air ? tGround.mul(air.through).toVar() : tGround) as N
  const hazeFactor = vec3(1, 1, 1).sub(tAll).toVar()
  const bankFactor = float(1).sub(tBank).toVar()
  const factor = vec3(1, 1, 1).sub(tAll.mul(tBank)).toVar()

  // Shift the hue toward the tint and keep the sky colour's brightness (equivalent to hazeTinted,
  // using the CPU-normalized tintNormU and skipping fog colour + tint on zero-haze/airless pixels).
  const hasHaze = tGround.x.add(tGround.y).add(tGround.z).lessThan(2.9999).toVar() as N
  let fogged = Fn(() => {
    const out = vec3(0).toVar() as N
    If(hasHaze, () => {
      const baseCol = (color as N).toVar() as N
      If((tintAmountU as N).greaterThan(0.001), () => {
        const lum = dot(baseCol, vec3(0.2126, 0.7152, 0.0722)) as N
        out.assign(mix(baseCol, (tintNormU as N).mul(lum), tintAmountU))
      }).Else(() => {
        out.assign(baseCol)
      })
    })
    return out
  })().toVar() as N
  if (sun) {
    // A low sun fills the far air: a forward lobe, in the aerial layer's share of the fog only.
    const view = fogDir as N
    const sunGlow = Fn(([sDir, sCol]: [N, N]) => {
      const out = vec3(0).toVar() as N
      // Guard skips c^8, share division, and sun.lit when aerial is off, haze is zero, or c1 <= 0.25.
      If((aerialDensity as N).greaterThan(1e-7).and(hasHaze), () => {
        const c1 = dot(view, sDir).toVar() as N
        If(c1.greaterThan(0.25), () => {
          // The eighth power as three squarings: pow costs a log and an exp per pixel.
          const c2 = c1.mul(c1).toVar() as N
          const c4 = c2.mul(c2).toVar() as N
          const lobe = c4.mul(c4) as N
          out.assign(vec3(sCol).mul(lobe.mul(aerialShare).mul(AERIAL_SUN_GLOW).mul(sun.litFn ? sun.litFn() : (sun.lit ?? float(1)))))
        })
      })
      return out
    })
    fogged = fogged.add(sunGlow(sunDirU!, sunColorU!)).toVar()
  }
  if (air) {
    // One colour for the haze and the air together: each layer's light by its own share, over what
    // the two hide between them. About half the air's light is scattered in front of the haze.
    const ground = fogged
    fogged = Fn(() => {
      const out = (ground as N).toVar() as N
      If(aerialOn, () => {
        const mean = dot(tGround, vec3(1 / 3)).mul(0.5).add(0.5)
        out.assign((ground as N).mul(vec3(1, 1, 1).sub(tGround)).add(air.light.mul(mean)).div(max(hazeFactor, vec3(1e-4))))
      })
      return out
    })().toVar() as N
  }
  // Fog banks are lit mist: by day brighter than the haze round them (banks.glow), so a bank
  // reads as a pale mass from outside without hiding more of what is behind it.
  // Mostly grey at its own brightness, leaning a little warm: mist, never mistaken for water
  // by taking the planet's blue haze tint or the ground's green.
  let bankColor: N
  const bankColorIsUniform = Boolean(banks && sun?.sky)
  if (banks && sun?.sky) {
    // Lit mist colour depends only on per-frame sky/sun uniforms; evaluate once per render on CPU.
    const bankLitValue = new THREE.Vector3()
    let lastBankRenderId = -1
    bankColor = live(bankLitValue, (frame?: { renderId?: number }) => {
      const rid = frame?.renderId
      if (rid !== undefined && rid === lastBankRenderId) return bankLitValue
      if (rid !== undefined) lastBankRenderId = rid
      const sunY = sun.sunElevation ? sun.sunElevation() : sun.direction().y
      computeBankLitColor(sun.sky!(), sun.color(), sunY, fogLighting.scatter, sun.nightAmbient?.(), bankLitValue)
      if (mireSporeVeilActive()) {
        const bt = mireMist.bankTint
        bankLitValue.set(bankLitValue.x * bt[0], bankLitValue.y * bt[1], bankLitValue.z * bt[2])
      }
      return bankLitValue
    })
  } else {
    bankColor = banks ? mix(vec3(dot(fogged, vec3(0.2126, 0.7152, 0.0722))), fogged, FOG_BANK_SATURATION).mul(vec3(...FOG_BANK_WARM)).mul(banks.glow) : fogged
  }
  // One colour for the whole fog that gives mix(mix(o, haze, a), bank, c) when the scene fog
  // applies mix(o, color, factor): each layer's colour weighted by its share of the factor.
  // Guard skips the vec3 blend and vec3 division on every clear-air pixel where bankFactor is 0.
  const wholeColor = banks
    ? Fn(() => {
      const out = (fogged as N).toVar() as N
      If((bankFactor as N).greaterThan(0.0001), () => {
        out.assign(fogged.mul(hazeFactor).mul(tBank).add(bankColor.mul(bankFactor)).div(max(factor, vec3(1e-4))))
      })
      return out
    })() as N
    : fogged

  // Single-scope fog layer evaluator used by both `weatherFog` (`apply`) and `surface.ts` (`hazeCurve`):
  // computes fogDir, aerialPointsFn, aerialThroughFn, and fog banks once per fragment instead of
  // duplicating them across separate color/factor or above/underwater fog trees.
  // `at` measures the air to another point (the water's bed behind its surface, #631); absent,
  // this fragment. Every term reads the point's height, place and distance from `at` alike.
  // Environment survives travel. Read the look when building the material, while
  // the live uniform still lets a player switch the veil on and off within Mire.
  const evalAt = (at?: AirPoint, scatter = true, allowValleyMist = true, marsh = allowValleyMist && isMireWorld()): FogLayerValues => {
    const lenSq = max(dot(positionView, positionView), 1e-8).toVar() as N
    const invL = inverseSqrt(lenSq).toVar() as N
    const distL = (at ? (at.dist as N) : lenSq.mul(invL)).toVar() as N
    const y = (at ? (at.world as N).y : surfaceHeight) as N
    const litOnceFn = sun?.litAtDistFn ? () => sun.litAtDistFn!(distL, at?.normal) : sun?.litFn
    const hRes = callHazeTransmittance(distL, y, sea, density, invHeight, uniformDensity, planetary, aerialDensity, ah, camU, weights).toVar() as N
    const tG = hRes.xyz as N
    const aShare = hRes.w as N
    const hazeAmount = float(3).sub(tG.x.add(tG.y).add(tG.z)).toVar() as N
    const hasH = hazeAmount.greaterThan(0) as N
    // When height haze is the only air, it bounds the veil's opacity. Even far away,
    // a barely visible haze tail cannot introduce a visible veil edge.
    const hazeLimit = max(hazeAmount.div(3), float(0))
    const veilLimit = sun ? select(aerialOn, float(1), hazeLimit) : hazeLimit
    const dir = vec3(0, 1, 0).toVar() as N
    const placeVal = (sun?.placeFn ? float(1) : (sun?.place ?? float(1))).toVar() as N
    const hasAirBase = sun ? hasH.or(aerialOn) : hasH
    const air = allowValleyMist ? hasAirBase.or(valleyMistU.x.greaterThan(1e-6)) : hasAirBase
    const hasAir = (marsh ? air.or(mireMistU.x.greaterThan(1e-6)) : air).toVar() as N
    const fCol = vec3(0).toVar() as N
    const skyHorizonCol = vec3(0).toVar() as N
    const separateOpenSky = Boolean(sun?.baseColorFn || sun?.floorFn)
    const openSkyHorizonCol = (separateOpenSky ? vec3(0).toVar() : skyHorizonCol) as N
    if (scatter) If(hasAir, () => {
      dir.assign(at?.dir ?? (cameraWorldMatrix as N).mul(vec4(positionView, 0)).xyz.mul(invL))
      if (sun?.placeFn) placeVal.assign(sun.placeFn(at?.world, distL))
      // Keep just the two colours needed later by the valley mist and veil.
      openSkyHorizonCol.assign(sun?.baseColorFn ? sun.baseColorFn(dir, distL, at?.normal) : color)
      if (separateOpenSky) {
        const placed = sun?.baseColorFn ? openSkyHorizonCol.mul(placeVal) : openSkyHorizonCol
        skyHorizonCol.assign(sun?.floorFn ? placed.max(sun.floorFn(at?.world)) : placed)
      }
      const baseCol = skyHorizonCol
      If((tintAmountU as N).greaterThan(0.001), () => {
        const lum = dot(baseCol, vec3(0.2126, 0.7152, 0.0722)) as N
        fCol.assign(mix(baseCol, (tintNormU as N).mul(lum), tintAmountU))
      }).Else(() => {
        fCol.assign(baseCol)
      })
      if (sun) {
        If((aerialDensity as N).greaterThan(1e-7), () => {
          const c1 = dot(dir, sunDirU!).toVar() as N
          If(c1.greaterThan(0.25), () => {
            const c2 = c1.mul(c1).toVar() as N
            const c4 = c2.mul(c2).toVar() as N
            const glow = vec3(sunColorU!).mul(c4.mul(c4).mul(aShare).mul(AERIAL_SUN_GLOW).mul(litOnceFn ? litOnceFn() : (sun.lit ?? float(1)))).toVar()
            fCol.addAssign(glow)
            skyHorizonCol.addAssign(glow)
          })
        })
      }
    })
    const hFac: N = vec3(1, 1, 1).sub(tG).toVar() as N
    if (sun) {
      If(aerialOn, () => {
        const airOnce = evalAerialInScope(y, distL, dir, sunDirU!, litOnceFn, placeVal, scatter)
        const tA = tG.mul(airOnce.through)
        hFac.assign(vec3(1, 1, 1).sub(tA))
        if (scatter) {
          const mean = dot(tG, vec3(1 / 3)).mul(0.5).add(0.5)
          fCol.assign(fCol.mul(vec3(1, 1, 1).sub(tG)).add(airOnce.light.mul(mean)).div(max(hFac, vec3(1e-4))))
        }
      })
    }
    if (!banks) {
      return { hazeColor: fCol, hazeFactor: hFac, skyHorizonColor: skyHorizonCol, openSkyHorizonColor: openSkyHorizonCol, dist: distL, veilLimit, bankColor: fCol, bankFactor: float(0), hasBanks: false }
    }
    const tB = float(1).toVar() as N
    const tb = (at && pointBankDepth ? pointBankDepth((at.world as N).xz, y, distL) : evalBankDepth!(distL)).toVar() as N
    If(tb.greaterThan(0), () => { tB.assign(exp(tb.negate())) })
    const bFac = float(1).sub(tB).toVar() as N
    const bCol = bankColorIsUniform
      ? bankColor
      : mix(vec3(dot(fCol, vec3(0.2126, 0.7152, 0.0722))), fCol, FOG_BANK_SATURATION).mul(vec3(...FOG_BANK_WARM)).mul(banks.glow)
    return { hazeColor: fCol, hazeFactor: hFac, skyHorizonColor: skyHorizonCol, openSkyHorizonColor: openSkyHorizonCol, dist: distL, veilLimit, bankColor: bCol, bankFactor: bFac, hasBanks: true }
  }

  const evalInScope = (): FogLayerValues => evalAt()

  // The land's composition (Balanced horizons, #559): the height haze and air eased by the shallow
  // haze damp, then the horizon veil on near-level sight lines (#607), then the fog banks. Written as
  // one transmit and in-scatter pair so water applies exactly the same air to its own surface (#631).
  // Camera over the sea: depth coefficient h(1 + h/2R), k = 1 + h/R and horizon dip.
  // A zero coefficient disables the melt when there is no sea or the eye is submerged.
  const seaCam = new THREE.Vector3()
  const seaHere = live(seaCam, (frame) => {
    const level = seaShieldLevel()
    const camY = frame?.camera ? frame.camera.matrixWorld.elements[13] : 0
    if (level === null || !(camY > level)) return seaCam.set(0, 1, 0)
    const h = Math.max(camY - level, 0.05)
    const k = 1 + h * horizonState().invR
    return seaCam.set(h * (1 + k) * 0.5, k, Math.acos(Math.min(1, 1 / k)))
  })
  /** Height above the sea, metres, over which the open-water horizon melt fades out on what stands there. */
  const SEA_MELT_SHORE = { from: 3, to: 15 }
  const seaHorizonMelt = (rayDir: N | undefined, dist: N): N => {
    const out = float(0).toVar() as N
    If(seaHere.x.greaterThan(0), () => {
      const dir = (rayDir ?? (cameraWorldMatrix as N).mul(vec4(positionView, 0)).xyz.normalize()) as N
      // The ray's angle below level, mirrored about the horizon line for rays above it; then the sea's
      // grazing sine where such a ray meets it, exact on the sphere: (R + h) cos(angle) = R cos(grazing).
      const angle = asin(clamp(dir.y.negate(), -1, 1))
      const below = min(max(angle, seaHere.z.mul(2).sub(angle)), Math.PI / 2)
      const c = seaHere.y.mul(cos(below))
      // A hill can cut the ray short before it reaches the sea (#1728). By the cosine
      // rule the sea at the fragment's range d has grazing sine ((R+h)²-R²-d²)/(2Rd).
      // Bound the angular melt by that range. At a real sea hit the two sines agree.
      const atDepth = seaHere.x.div(max(dist, 1e-3)).sub(dist.mul(curveStateNode.z).mul(0.5))
      const grazing = max(max(float(1).sub(c.mul(c)), 0).sqrt(), atDepth)
      const width = horizonMeltWidth(vec3(0, sea, 0), cam).mul(horizonWaterUniform.w)
      const t = clamp(dist.sub(12).mul(1 / 68), 0, 1)
      out.assign(float(1).sub(smoothstep(0, width, grazing)).mul(t.mul(t).mul(float(3).sub(t.mul(2)))))
    })
    return out
  }

  const airAt = (at?: AirPoint, scatter = true, allowValleyMist = true): AirSample => {
    const transmit = vec3(1).toVar() as N
    const inscatter = vec3(0).toVar() as N
    {
      const marsh = allowValleyMist && isMireWorld()
      const L = evalAt(at, scatter, allowValleyMist, marsh)
      const py = (at ? (at.world as N).y : surfaceHeight) as N
      // The foreground haze reduction belongs to the horizon treatment. Keep the
      // full height haze when looking down into it, over land and water alike.
      const horizonShare = veilGrazingNode(cam.y.sub(py), L.dist).toVar()
      const hazeKeep = float(1).sub(horizonTerrainUniform.w.mul(horizonShare))
      const a = clamp(L.hazeFactor.mul(hazeKeep), vec3(0), vec3(1)).toVar()
      transmit.assign(vec3(1).sub(a))
      if (scatter) inscatter.assign(L.hazeColor.mul(a))
      // The open-water horizon (the owner, 11 December 2026: "I love how it looks ... when it's just
      // water to the horizon"). Near the sea's own horizon a sight line takes its whole haze path toward
      // the horizon colour. It is read from the sight line, not the surface: a ray dipping d below level
      // from a camera whose sea horizon dips t meets the sea at the grazing sine the sea's own surface
      // gives there, and a ray just above the horizon line takes the mirrored value, so land and inland
      // water standing at that horizon melt with the sea (#631). Only what stands at the waterline melts:
      // the sea, its waves, a shore or an island's foot; cliffs on the horizon line keep the land's air.
      // It acts on the haze stage only, before the veil and the banks, so it never undoes them (a melt
      // that replaced the composed air thinned the Balanced veil at the waterline: a dark strip at an
      // island's foot and just under the sea's tangent, #631).
      const melt = seaHorizonMelt(at?.dir, L.dist).mul(float(1).sub(smoothstep(SEA_MELT_SHORE.from, SEA_MELT_SHORE.to, py.sub(sea))))
      const hF = L.hazeFactor
      transmit.assign(mix(transmit, vec3(1).sub(hF), melt))
      if (scatter) {
        const target = mix(L.hazeColor, L.skyHorizonColor, horizonWaterUniform.z)
        inscatter.assign(mix(inscatter, target.mul(hF), melt))
      }
      const aerialDens = horizonTerrainUniform.y
      const veilLimit = L.veilLimit.toVar()
      If(aerialDens.greaterThan(0).and(veilLimit.greaterThan(0)), () => {
        const dEff = max(L.dist.sub(horizonTerrainUniform.x), float(0)).toVar()
        If(dEff.greaterThan(0), () => {
          const altFactor = exp(max(py.sub(sea), float(0)).mul(float(HORIZON_BALANCED_A.terrainAerialInvH)).negate())
          const tauAerial = dEff.mul(aerialDens).mul(altFactor.mul(0.35).add(0.65))
          const veil = min(float(1).sub(exp(tauAerial.negate())), min(horizonTerrainUniform.z, veilLimit))
            .mul(horizonShare)
          transmit.mulAssign(float(1).sub(veil))
          if (scatter) inscatter.assign(mix(inscatter, L.skyHorizonColor, veil))
        })
      })
      // Height-banded pale blue-grey Alpine valley mist (#762): leaves foreground (< 80 m) crisp,
      // softly washes mid-distance lakeside pines (120 to 500 m), and clears above the lower cliffs.
      if (allowValleyMist) If(valleyMistU.x.greaterThan(1e-6), () => {
        const mist = callAlpineMistOpacity(L.dist, py.sub(sea), valleyMistU).toVar() as N
        If(mist.greaterThan(0), () => {
          transmit.mulAssign(float(1).sub(mist))
          if (scatter) {
            // Distant valley mist (> 118 m) lies in sunlit open air across the lake, not inside a far cave mouth.
            const lum = dot(L.openSkyHorizonColor, vec3(0.2126, 0.7152, 0.0722))
            const mistCol = mix(vec3(lum).mul(vec3(0.80, 0.93, 1.12)), L.openSkyHorizonColor, float(0.32)).mul(0.76).add(moonMistU)
            inscatter.assign(mix(inscatter, mistCol, mist))
          }
        })
      })
      // Height-banded undulating jade marsh mist for Mire Bioluminescent Spore-Veil (#1321): zero extra samplers,
      // keeps the near foreground crisp and pools in valleys so foreground ridges silhouette cleanly.
      if (marsh) If(mireMistU.x.greaterThan(1e-6), () => {
        const dEff = L.dist.sub(mireMist.start).toVar() as N
        If(dEff.greaterThan(0), () => {
          const tOn = clamp(dEff.mul(1 / (mireMist.ramp - mireMist.start)), float(0), float(1)).toVar() as N
          const onset = tOn.mul(tOn).mul(float(3).sub(tOn.mul(2)))
          const relY = py.sub(sea).toVar() as N
          const pathMean = meanExp(mireMistU.z, mireMistU.w, max(relY, float(-5)).mul(1 / mireMist.height))
          const tBand = clamp(relY.sub(mireMist.bandLow).mul(1 / (mireMist.bandHigh - mireMist.bandLow)), float(0), float(1)).toVar() as N
          const ridgeFade = float(1).sub(tBand.mul(tBand).mul(float(3).sub(tBand.mul(2))).mul(1 - mireMist.ridgeKeep))
          const pxz = (at ? (at.world as N).xz : pXZ) as N
          const billow = sin(pxz.x.mul(0.011).add(pxz.y.mul(0.007))).mul(cos(pxz.y.mul(0.013).sub(pxz.x.mul(0.006)))).mul(0.26).add(0.82)
          const tauMist = mireMistU.x.mul(dEff).mul(onset).mul(pathMean).mul(ridgeFade).mul(billow)
          const mist = min(float(1).sub(exp(tauMist.negate())), mireMistU.y).toVar() as N
          If(mist.greaterThan(0.001), () => {
            transmit.mulAssign(float(1).sub(mist))
            if (scatter) {
              const lum = dot(L.openSkyHorizonColor, vec3(0.2126, 0.7152, 0.0722))
              const tintNode = vec3(mireMist.tint[0], mireMist.tint[1], mireMist.tint[2])
              const tinted = tintNode.mul(lum.mul(0.58))
              const mistCol = mix(L.openSkyHorizonColor.mul(0.62), tinted, mireMist.tintWeight).add(tintNode.mul(mireMist.nightGlow))
              inscatter.assign(mix(inscatter, mistCol, mist))
            }
          })
        })
      })
      // A fog bank lying across a shore reads the same on land and water, at the horizon too. (Easing it
      // out under the melt, as the old sea path did, left a dark band along the waterline, #631.)
      if (L.hasBanks) {
        transmit.mulAssign(float(1).sub(L.bankFactor))
        if (scatter) inscatter.assign(mix(inscatter, L.bankColor, L.bankFactor))
      }
    }
    return { transmit, inscatter }
  }

  const apply = (rgb: N): N => Fn(() => {
    const air = airAt()
    return rgb.mul(air.transmit).add(air.inscatter)
  })()
  const rawFxColor = sun?.fxColor ?? color
  const fxTintedValue = new THREE.Vector3()
  const fxRead = sun?.fxColorRead ?? (() => {
    const v = (rawFxColor as { value?: unknown } | undefined)?.value
    if (v && typeof v === 'object' && ('r' in v || 'x' in v)) {
      return v as THREE.Color | THREE.Vector3
    }
    return null
  })
  const hasCpuFxRead = Boolean(sun?.fxColorRead) || (() => {
    const v = (rawFxColor as { value?: unknown } | undefined)?.value
    return Boolean(v && typeof v === 'object' && ('r' in v || 'x' in v))
  })()
  const fxTintedColor = hasCpuFxRead
    ? live(fxTintedValue, () => {
      const base = fxRead()
      return base ? tintFogColor(base, fxTintedValue) : fxTintedValue
    })
    : Fn(() => {
      const baseCol = vec3(rawFxColor).toVar() as N
      const out = vec3(baseCol).toVar() as N
      If((tintAmountU as N).greaterThan(0.001), () => {
        const lum = dot(baseCol, vec3(0.2126, 0.7152, 0.0722)) as N
        out.assign(mix(baseCol, (tintNormU as N).mul(lum), tintAmountU))
      })
      return out
    })()

  return {
    color: wholeColor, factor, hazeColor: fogged, hazeFactor, bankColor, bankFactor, apply, evalInScope, airAt,
    openBank: banks && openBankDepth ? { depth: openBankDepth, sea, input: banks } : undefined,
    fxFog: {
      color: rawFxColor,
      tintedColor: fxTintedColor,
      density,
      invHeight,
      sea,
      uniformDensity,
      camU,
      ah,
      planetary,
      camFog,
    },
  }
}
const weightsValue = new THREE.Vector3()
