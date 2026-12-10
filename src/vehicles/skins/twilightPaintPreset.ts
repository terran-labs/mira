import * as T from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'

export type TwilightPaintPresetId = 'baseline' | 'a' | 'b' | 'c'

export interface TwilightPaintPreset {
  id: TwilightPaintPresetId
  label: string
  /** Lower-hemisphere terrain ground bounce strength folded into SkyEnvironmentMap IBL (0 = current main). */
  iblGroundBounceGain: number
  /** Multiplier on paint.gloss envMapIntensity for metallic-clearcoat paint materials. */
  metalEnvGain: number
  /** Metallic basecoat roughness under the clearcoat (baseline 0.42). */
  metalRoughness: number
  /** Metallic basecoat metalness under the clearcoat (baseline 0.82). */
  metalMetalness: number
  /** Grazing colour flop strength on metallic basecoat (baseline 0.50). */
  metalFlop: number
  /** 1 = skip redundant tier-3 colour-flip darkening on metallic-clearcoat paint (baseline 0). */
  skipMetallicFlip: number
  /** Procedural aluminum/mica micro-flake specular glint gain on metallic paint (0 = off / baseline). */
  metalSparkleGain: number
  /** Iridescent/pearl colour shift strength on micro-flake glints (0 = silver-tinted body hue, higher = vivid pearl). */
  metalPearlShift: number
  /** Grazing twilight sky-rim sheen on metallic paint upper shoulders (0 = off). */
  twilightRimGain: number
  /** Headlight auto-on sun height thresholds: full on at <= sunFull, ramp ends at sunStart. */
  sunFull: number
  sunStart: number
  /** Headlight auto-on ground irradiance thresholds: full on at <= groundFull, ramp ends at groundStart. */
  groundFull: number
  groundStart: number
  /** Multiplier on vehicle headlight SpotLight beam intensity (baseline 1.0). */
  headlightSpotGain: number
  /** Minimum atmospheric dust floor for headlight volumetric cones in clear dry air (baseline 0). */
  clearAirConeDust: number
}

export const TWILIGHT_PAINT_PRESETS: Record<TwilightPaintPresetId, TwilightPaintPreset> = {
  baseline: {
    id: 'baseline',
    label: 'Baseline (current main)',
    iblGroundBounceGain: 0,
    metalEnvGain: 1.0,
    metalRoughness: 0.42,
    metalMetalness: 0.82,
    metalFlop: 0.50,
    skipMetallicFlip: 0,
    metalSparkleGain: 0,
    metalPearlShift: 0,
    twilightRimGain: 0,
    sunFull: 0.025,
    sunStart: 0.125,
    groundFull: 0.04,
    groundStart: 0.16,
    headlightSpotGain: 1.0,
    clearAirConeDust: 0,
  },
  a: {
    id: 'a',
    label: 'Option A: Balanced Twilight Bounce + Refined OEM Metallic Flake',
    iblGroundBounceGain: 1.05,
    metalEnvGain: 1.35,
    metalRoughness: 0.34,
    metalMetalness: 0.72,
    metalFlop: 0.30,
    skipMetallicFlip: 1,
    metalSparkleGain: 0.90,
    metalPearlShift: 0.12,
    twilightRimGain: 0.0,
    sunFull: 0.060,
    sunStart: 0.200,
    groundFull: 0.08,
    groundStart: 0.24,
    headlightSpotGain: 1.65,
    clearAirConeDust: 0.00065,
  },
  b: {
    id: 'b',
    label: 'Option B: Rich Dusk Readability + Crisp Sparkly Aluminum/Mica Micro-Flakes',
    iblGroundBounceGain: 1.35,
    metalEnvGain: 1.55,
    metalRoughness: 0.28,
    metalMetalness: 0.64,
    metalFlop: 0.24,
    skipMetallicFlip: 1,
    metalSparkleGain: 1.75,
    metalPearlShift: 0.24,
    twilightRimGain: 0.18,
    sunFull: 0.068,
    sunStart: 0.215,
    groundFull: 0.09,
    groundStart: 0.25,
    headlightSpotGain: 2.10,
    clearAirConeDust: 0.00105,
  },
  c: {
    id: 'c',
    label: 'Option C: Vivid Candy-Pearl Sparkle + Twilight Sky-Rim Sheen & Bold Headlights',
    iblGroundBounceGain: 1.60,
    metalEnvGain: 1.75,
    metalRoughness: 0.24,
    metalMetalness: 0.66,
    metalFlop: 0.22,
    skipMetallicFlip: 1,
    metalSparkleGain: 2.65,
    metalPearlShift: 0.65,
    twilightRimGain: 0.55,
    sunFull: 0.078,
    sunStart: 0.235,
    groundFull: 0.10,
    groundStart: 0.27,
    headlightSpotGain: 2.75,
    clearAirConeDust: 0.00175,
  },
}

/** Mutable active state read by CPU paths (merged palette fill, bindSky, headlightDaylight, SpotLight intensity). */
export const twilightPaintState: TwilightPaintPreset & { revision: number } = {
  ...TWILIGHT_PAINT_PRESETS.baseline,
  revision: 0,
}

/** Shared renderGroup uniforms updated live on preset switch with zero shader recompiles. */
export const twilightUniforms = {
  iblGroundBounceGain: uniform(TWILIGHT_PAINT_PRESETS.baseline.iblGroundBounceGain).setGroup(renderGroup),
  metalRoughness: uniform(TWILIGHT_PAINT_PRESETS.baseline.metalRoughness).setGroup(renderGroup),
  metalMetalness: uniform(TWILIGHT_PAINT_PRESETS.baseline.metalMetalness).setGroup(renderGroup),
  metalFlop: uniform(TWILIGHT_PAINT_PRESETS.baseline.metalFlop).setGroup(renderGroup),
  skipMetallicFlip: uniform(TWILIGHT_PAINT_PRESETS.baseline.skipMetallicFlip).setGroup(renderGroup),
  metalSparkleGain: uniform(TWILIGHT_PAINT_PRESETS.baseline.metalSparkleGain).setGroup(renderGroup),
  metalPearlShift: uniform(TWILIGHT_PAINT_PRESETS.baseline.metalPearlShift).setGroup(renderGroup),
  twilightRimGain: uniform(TWILIGHT_PAINT_PRESETS.baseline.twilightRimGain).setGroup(renderGroup),
  clearAirConeDust: uniform(TWILIGHT_PAINT_PRESETS.baseline.clearAirConeDust).setGroup(renderGroup),
  /** Live world-space key light direction, linear light colour, and twilight sky rim colour fed from Environment.ts. */
  sunDir: uniform(new T.Vector3(0.4, 0.8, 0.4)).setGroup(renderGroup),
  sunColor: uniform(new T.Vector3(1, 1, 1)).setGroup(renderGroup),
  skyRimColor: uniform(new T.Vector3(0.2, 0.25, 0.35)).setGroup(renderGroup),
}

export function applyTwilightPaintPreset(id: TwilightPaintPresetId): TwilightPaintPreset {
  const preset = TWILIGHT_PAINT_PRESETS[id]
  Object.assign(twilightPaintState, preset)
  twilightPaintState.revision++
  twilightUniforms.iblGroundBounceGain.value = preset.iblGroundBounceGain
  twilightUniforms.metalRoughness.value = preset.metalRoughness
  twilightUniforms.metalMetalness.value = preset.metalMetalness
  twilightUniforms.metalFlop.value = preset.metalFlop
  twilightUniforms.skipMetallicFlip.value = preset.skipMetallicFlip
  twilightUniforms.metalSparkleGain.value = preset.metalSparkleGain
  twilightUniforms.metalPearlShift.value = preset.metalPearlShift
  twilightUniforms.twilightRimGain.value = preset.twilightRimGain
  twilightUniforms.clearAirConeDust.value = preset.clearAirConeDust
  return preset
}

export function updateShowroomLightUniforms(
  dir: T.Vector3,
  sunCol: T.Color,
  skyCol: T.Color,
  twilightWeight: number,
): void {
  ;(twilightUniforms.sunDir.value as T.Vector3).copy(dir)
  ;(twilightUniforms.sunColor.value as T.Vector3).set(sunCol.r, sunCol.g, sunCol.b)
  // Scale sky rim colour gently by twilight weight plus a subtle baseline overhead ambient tint.
  const w = 0.25 + 0.75 * twilightWeight
  ;(twilightUniforms.skyRimColor.value as T.Vector3).set(skyCol.r * w, skyCol.g * w, skyCol.b * w)
}
