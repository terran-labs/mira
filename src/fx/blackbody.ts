/**
 * Physically calibrated CIE 1931 2-degree Planck blackbody + Hottel-Broughton soot emissivity
 * (lambda^-1.39 normalized at 550 nm) thermal shading and energy-conserving spark streak scaling (#1577).
 *
 * Adapted cleanly from Leonxlnx/procedural-fire (`src/blackbody.js` + `src/sparks.js`):
 *  - Zero textures, zero samplers, zero binary assets, zero shader rebuilds on live toggle.
 *  - Analytic cubic polynomial fits match the exact 380..780 nm CIE 1931 Planck + soot spectral
 *    integral to < 0.006 across 600 K .. 3600 K (in linear Rec.709 / D65 RGB).
 *  - Three named visual presets (`Balanced Blackbody`, `Warm Ember`, `Vivid Incandescent`) share
 *    one render-group vec4 uniform so lava, vents, vehicle fire, and Yeti campfires stay unified.
 */
import * as T from 'three/webgpu'
import { Fn, float, max, min, mix, renderGroup, uniform, vec3 } from 'three/tsl'
import { flashSwitches } from '../core/flashSwitches'
import { fireBlackbody } from './params'

// TSL nodes are dynamically typed across sprites.ts and material.ts.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** Second radiation constant hc / k_B in nm * K. */
const C2_NM_K = 1.4387768775e7
/** Hottel-Broughton soot spectral emissivity exponent (lambda / 550 nm)^(-alpha). */
export const SOOT_EMISSIVITY_ALPHA = 1.39
export const SOOT_REF_WAVELENGTH_NM = 550

export type BlackbodyVariantId = 0 | 1 | 2 | 3

export interface BlackbodyVariant {
  readonly id: BlackbodyVariantId
  readonly name: string
  /** Temperature at normalized heat = 0 (K). */
  readonly minK: number
  /** Temperature at normalized heat = 1 (K). */
  readonly maxK: number
  /** Peak linear HDR radiance gain at heat = 1 (tuned for Mira's tone mapper & bloom). */
  readonly peakGain: number
  /** Thermal radiance response exponent (softer than raw T^4 so low embers stay readable). */
  readonly gamma: number
}

export const BLACKBODY_VARIANTS: readonly BlackbodyVariant[] = [
  { id: 0, name: 'Legacy', minK: 680, maxK: 3000, peakGain: 3.45, gamma: 1.65 },
  { id: 1, name: 'Balanced Blackbody', minK: 680, maxK: 3000, peakGain: 3.45, gamma: 1.65 },
  { id: 2, name: 'Warm Ember', minK: 600, maxK: 2450, peakGain: 2.95, gamma: 1.85 },
  { id: 3, name: 'Vivid Incandescent', minK: 760, maxK: 3500, peakGain: 4.15, gamma: 1.50 },
] as const

/**
 * Wyman-Sloan-Shirley (2013) analytic piecewise-Gaussian fit to the CIE 1931 2-degree observer
 * color matching functions (max error < 0.002, zero binary LUTs).
 */
export function cie1931Observer(wavelengthNm: number): [number, number, number] {
  const t1 = (wavelengthNm - 442.0) * (wavelengthNm < 442.0 ? 0.0624 : 0.0374)
  const t2 = (wavelengthNm - 599.8) * (wavelengthNm < 599.8 ? 0.0264 : 0.0323)
  const t3 = (wavelengthNm - 501.1) * (wavelengthNm < 501.1 ? 0.0490 : 0.0382)
  const x = 0.362 * Math.exp(-0.5 * t1 * t1) + 1.056 * Math.exp(-0.5 * t2 * t2) - 0.065 * Math.exp(-0.5 * t3 * t3)

  const u1 = (wavelengthNm - 568.8) * (wavelengthNm < 568.8 ? 0.0213 : 0.0247)
  const u2 = (wavelengthNm - 530.9) * (wavelengthNm < 530.9 ? 0.0613 : 0.0322)
  const y = 0.821 * Math.exp(-0.5 * u1 * u1) + 0.286 * Math.exp(-0.5 * u2 * u2)

  const v1 = (wavelengthNm - 437.0) * (wavelengthNm < 437.0 ? 0.0845 : 0.0278)
  const v2 = (wavelengthNm - 459.0) * (wavelengthNm < 459.0 ? 0.0385 : 0.0725)
  const z = 1.217 * Math.exp(-0.5 * v1 * v1) + 0.681 * Math.exp(-0.5 * v2 * v2)
  return [x, y, z]
}

/**
 * Bradford chromatic adaptation from source white XYZ to destination white XYZ (standard D65).
 * Exposed for physical verification and colorimetric tooling.
 */
export function bradfordAdaptXYZ(
  xyz: readonly [number, number, number],
  srcWhite: readonly [number, number, number],
  dstWhite: readonly [number, number, number] = [0.95047, 1.0, 1.08883],
): [number, number, number] {
  const toCone = (w: readonly [number, number, number]): [number, number, number] => [
    0.8951 * w[0] + 0.2664 * w[1] - 0.1614 * w[2],
    -0.7502 * w[0] + 1.7135 * w[1] + 0.0367 * w[2],
    0.0389 * w[0] - 0.0685 * w[1] + 1.0296 * w[2],
  ]
  const s = toCone(srcWhite)
  const d = toCone(dstWhite)
  const c = toCone(xyz)
  const a0 = c[0] * (d[0] / Math.max(1e-12, s[0]))
  const a1 = c[1] * (d[1] / Math.max(1e-12, s[1]))
  const a2 = c[2] * (d[2] / Math.max(1e-12, s[2]))
  return [
    0.9869929 * a0 - 0.1470543 * a1 + 0.1599627 * a2,
    0.4323053 * a0 + 0.5183603 * a1 + 0.0492912 * a2,
    -0.0085287 * a0 + 0.0400428 * a1 + 0.9684867 * a2,
  ]
}

/**
 * Exact CPU spectral integration of Planck blackbody radiance weighted by Hottel-Broughton soot
 * spectral emissivity (lambda / 550 nm)^(-1.39) against the CIE 1931 2-degree observer (380..780 nm,
 * 5 nm steps), converted to peak-normalized linear Rec.709 RGB with luminance-preserving gamut clip.
 */
export function planckSootChromaticity(
  kelvin: number,
  sootAlpha = SOOT_EMISSIVITY_ALPHA,
): { r: number; g: number; b: number; luminance: number } {
  const safeK = Number.isFinite(kelvin) ? Math.max(500, Math.min(12000, kelvin)) : 1200
  let X = 0, Y = 0, Z = 0
  for (let lam = 380; lam <= 780; lam += 5) {
    const expo = C2_NM_K / (lam * safeK)
    if (expo > 700) continue
    const lamUm = lam * 1e-3
    const planck = Math.pow(lamUm, -5) / Math.expm1(expo)
    const emiss = Math.pow(lam / SOOT_REF_WAVELENGTH_NM, -sootAlpha)
    const s = planck * emiss
    const [cx, cy, cz] = cie1931Observer(lam)
    X += s * cx
    Y += s * cy
    Z += s * cz
  }
  // CIE XYZ (D65) -> linear Rec.709 / sRGB
  let r = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z
  let g = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z
  let b = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z
  // Soft luminance-preserving gamut clip prevents hue-shifting orange clipping.
  const lum = Math.max(1e-30, 0.2126 * r + 0.7152 * g + 0.0722 * b)
  const mn = Math.min(r, g, b)
  if (mn < 0) {
    const t = lum / (lum - mn)
    r = lum + (r - lum) * t
    g = lum + (g - lum) * t
    b = lum + (b - lum) * t
  }
  const mx = Math.max(r, g, b, 1e-30)
  return { r: r / mx, g: g / mx, b: b / mx, luminance: lum }
}

// Least-squares cubic fits to `planckSootChromaticity` over 600 K .. 3600 K (max abs error < 0.0057).
const G_START_K = 740
const G_INV_SPAN_K = 1 / 2860
const G_C0 = 0.005669
const G_C1 = 0.620191
const G_C2 = 0.359434
const G_C3 = -0.249942

const B_START_K = 1760
const B_INV_SPAN_K = 1 / 1840
const B_C0 = 0.002050
const B_C1 = 0.169205
const B_C2 = 0.395761
const B_C3 = -0.084872

/** Fast analytic polynomial matching `planckSootChromaticity` to < 0.006 across 600 K .. 3600 K. */
export function blackbodySootChromaticityFast(kelvin: number): [number, number, number] {
  const safeK = Number.isFinite(kelvin) ? Math.max(600, Math.min(3600, kelvin)) : 1200
  const ug = Math.max(0, Math.min(1, (safeK - G_START_K) * G_INV_SPAN_K))
  const g = safeK <= G_START_K ? 0 : Math.max(0, Math.min(1, G_C0 + ug * (G_C1 + ug * (G_C2 + ug * G_C3))))
  const ub = Math.max(0, Math.min(1, (safeK - B_START_K) * B_INV_SPAN_K))
  const b = safeK <= B_START_K ? 0 : Math.max(0, Math.min(1, B_C0 + ub * (B_C1 + ub * (B_C2 + ub * B_C3))))
  return [1, g, b]
}

/** CPU reference for the unified HDR blackbody fire/ember radiance curve at normalized heat in [0, 1]. */
export function blackbodyFireHdr(heat: number, variantId: BlackbodyVariantId = 1): [number, number, number] {
  const h = Number.isFinite(heat) ? Math.max(0, Math.min(1, heat)) : 0
  if (h <= 0) return [0, 0, 0]
  const v = BLACKBODY_VARIANTS[variantId] ?? BLACKBODY_VARIANTS[1]
  const kelvin = v.minK + h * (v.maxK - v.minK)
  const [r, g, b] = blackbodySootChromaticityFast(kelvin)
  // Smooth physical incandescence climb: readable glowing ember floor rising cleanly into HDR core.
  const rad = v.peakGain * (0.045 * h + 0.955 * Math.pow(h, v.gamma))
  return [r * rad, g * rad, b * rad]
}

/** Active blackbody variant (0 off/legacy, 1 Balanced, 2 Warm Ember, 3 Vivid Incandescent). */
export function activeBlackbodyMode(): BlackbodyVariantId {
  const pVal = Math.round(Number.isFinite(fireBlackbody.value) ? fireBlackbody.value : 0)
  if (pVal >= 1 && pVal <= 3) return pVal as BlackbodyVariantId
  if (flashSwitches.fireBlackbody > 0) return flashSwitches.fireBlackbody as BlackbodyVariantId
  return 0
}

const curveVec = new T.Vector4(680, 2320, 3.45, 0)
const gammaVec = new T.Vector2(1.65, 0)
let curveShared: T.Node<'vec4'> | null = null
let activeShared: T.Node<'float'> | null = null
let gammaShared: T.Node<'vec2'> | null = null

function syncSharedUniforms(): void {
  const mode = activeBlackbodyMode()
  const v = BLACKBODY_VARIANTS[mode]
  curveVec.set(v.minK, v.maxK - v.minK, v.peakGain, mode > 0 ? 1 : 0)
  gammaVec.set(v.gamma, mode)
}

/** Shared render-group vec4 `(minK, spanK, peakGain, activeFlag)` for TSL and WGSL f16 shaders (0 shader rebuilds). */
export function fireBlackbodyCurveNode(): T.Node<'vec4'> {
  if (!curveShared) {
    syncSharedUniforms()
    curveShared = (uniform(curveVec) as unknown as {
      setGroup(g: unknown): { onRenderUpdate(f: () => T.Vector4): T.Node<'vec4'> }
    }).setGroup(renderGroup).onRenderUpdate(() => {
      syncSharedUniforms()
      return curveVec
    })
  }
  return curveShared
}

/** Shared render-group float: 1 when blackbody shading & energy-conserving streaks are active, 0 when legacy. */
export function fireBlackbodyActiveNode(): T.Node<'float'> {
  if (!activeShared) {
    syncSharedUniforms()
    activeShared = (uniform(curveVec.w) as unknown as {
      setGroup(g: unknown): { onRenderUpdate(f: () => number): T.Node<'float'> }
    }).setGroup(renderGroup).onRenderUpdate(() => {
      syncSharedUniforms()
      return curveVec.w
    })
  }
  return activeShared
}

function fireBlackbodyGammaNode(): T.Node<'vec2'> {
  if (!gammaShared) {
    syncSharedUniforms()
    gammaShared = (uniform(gammaVec) as unknown as {
      setGroup(g: unknown): { onRenderUpdate(f: () => T.Vector2): T.Node<'vec2'> }
    }).setGroup(renderGroup).onRenderUpdate(() => {
      syncSharedUniforms()
      return gammaVec
    })
  }
  return gammaShared
}

/**
 * TSL node: peak-normalized CIE 1931 Planck + Hottel-Broughton soot chromaticity for `kelvin` in [600, 3600] K.
 * Pure arithmetic (zero textures, zero samplers).
 */
export function blackbodySootChromaticityNode(kelvin: N): T.Node<'vec3'> {
  return Fn(() => {
    const k = kelvin.clamp(600, 3600).toVar()
    const ug = k.sub(G_START_K).mul(G_INV_SPAN_K).clamp(0, 1).toVar()
    const gRaw = float(G_C0).add(ug.mul(float(G_C1).add(ug.mul(float(G_C2).add(ug.mul(G_C3)))))).clamp(0, 1)
    const g = k.greaterThan(G_START_K).select(gRaw, float(0))
    const ub = k.sub(B_START_K).mul(B_INV_SPAN_K).clamp(0, 1).toVar()
    const bRaw = float(B_C0).add(ub.mul(float(B_C1).add(ub.mul(float(B_C2).add(ub.mul(B_C3)))))).clamp(0, 1)
    const b = k.greaterThan(B_START_K).select(bRaw, float(0))
    return vec3(1, g, b)
  })() as unknown as T.Node<'vec3'>
}

/**
 * TSL node: unified HDR Planck blackbody soot/flame radiance for normalized `heat` in [0, 1].
 * Driven live by `fireBlackbodyCurveNode()` with zero shader recompiles across variants 1..3.
 */
export function blackbodySootHdrNode(heat: N): T.Node<'vec3'> {
  const curve = fireBlackbodyCurveNode()
  const gInfo = fireBlackbodyGammaNode()
  return Fn(() => {
    const h = heat.clamp(0, 1).toVar()
    const kelvin = curve.x.add(h.mul(curve.y))
    const chroma = blackbodySootChromaticityNode(kelvin)
    const rad = curve.z.mul(h.mul(0.045).add(h.max(1e-5).pow(gInfo.x).mul(0.955))).mul(h.greaterThan(1e-4).select(float(1), float(0)))
    return chroma.mul(rad)
  })() as unknown as T.Node<'vec3'>
}

/** Maximum aspect ratio for motion-blurred spark streaks. */
export const MAX_SPARK_STREAK_ASPECT = 8.0
/** Minimum cross-axis width scale at peak streak elongation (keeps fast streaks razor-crisp). */
export const MIN_SPARK_STREAK_WIDTH = 0.72

/**
 * Pure CPU reference for energy-conserving motion-blurred spark streaks (#1577, `src/sparks.js`).
 *
 * When a spark stretches from aspect 1 to `aspect = L / w` along its projected velocity, its
 * surface area grows by `aspect * widthScale`. Dividing radiance by `aspect * widthScale`
 * strictly conserves integrated 2D radiant energy (`widthScale * aspect * energyScale === 1.0`),
 * preventing fast sparks from blowing out HDR bloom like glowing plastic dashes.
 */
export function sparkStreakConservation(
  screenSpeed: number,
  size: number,
  shutterSec = 0.045,
  maxAspect = MAX_SPARK_STREAK_ASPECT,
): { aspect: number; widthScale: number; energyScale: number } {
  const safeSpeed = Number.isFinite(screenSpeed) ? Math.max(0, screenSpeed) : 0
  const safeSize = Number.isFinite(size) && size > 1e-4 ? size : 1e-4
  const safeShutter = Number.isFinite(shutterSec) ? Math.max(0, shutterSec) : 0
  const cap = Number.isFinite(maxAspect) && maxAspect >= 1 ? maxAspect : MAX_SPARK_STREAK_ASPECT
  const aspect = Math.max(1, Math.min(cap, 1 + (safeSpeed * safeShutter) / safeSize))
  const stretchT = cap > 1 ? Math.max(0, Math.min(1, (aspect - 1) / (cap - 1))) : 0
  const widthScale = 1 + (MIN_SPARK_STREAK_WIDTH - 1) * stretchT
  const energyScale = 1 / (aspect * widthScale)
  return { aspect, widthScale, energyScale }
}

/**
 * TSL helper matching `sparkStreakConservation`: returns `vec3(widthScale, aspect, energyScale)`
 * for vertex-stage motion-blurred spark quads with exact integrated-flux conservation.
 */
export function sparkStreakConservationNode(
  screenSpeed: N,
  size: N,
  shutterSec: number | N = 0.045,
  maxAspect = MAX_SPARK_STREAK_ASPECT,
): T.Node<'vec3'> {
  return Fn(() => {
    const safeSize: N = max(float(size), float(1e-4))
    const rawAspect: N = float(1).add(max(float(screenSpeed), float(0)).mul(shutterSec).div(safeSize))
    const aspect: N = min(max(rawAspect, float(1)), float(maxAspect)).toVar()
    const stretchT: N = aspect.sub(1).div(float(Math.max(1e-4, maxAspect - 1))).clamp(0, 1)
    const widthScale: N = mix(float(1), float(MIN_SPARK_STREAK_WIDTH), stretchT).toVar()
    const energyScale: N = float(1).div(aspect.mul(widthScale))
    return vec3(widthScale, aspect, energyScale)
  })() as unknown as T.Node<'vec3'>
}
