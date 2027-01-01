/**
 * The sun's light through the air, reworked (issue 360; beta preview post.shaftRework).
 *
 * The owner on the shipped rays, 5 December 2026: "Your latest god ray effects from the sun look
 * absolutely terrible. Make these good, as beautiful as the ones from our lobby." The shipped
 * pass copied the cloud's cutout beside the sun along every line out from it, so a mid-day sky
 * carried hard white cones. This one is the radial light shaft of the big engines (GPU Gems 3,
 * Unreal's light shafts), in the lobby sun's warm colours:
 *
 *   emitter   what the sun puts into the air toward each pixel: a warm corona round the disc
 *             (two layers, as the lobby's inner bloom and wide haze) plus a Henyey-Greenstein
 *             forward lobe, times how open the pixel is (r), the openness itself (g), and the
 *             same emitter as if nothing stood in the way (b), on every pixel, terrain too. Open
 *             is continuous: open sky less cloud, by the cloud's own transmittance raised to a
 *             power, never a threshold.
 *   cascade   two radial blurs toward the sun, each of `godRayTaps` taps. The first covers a
 *             short span finely, the second steps by that span, so together they are taps
 *             squared evenly spaced samples (36 or 144) for the cost of 12 or 24. Weights
 *             decay along the ray from the pixel toward the sun, and the first pass is
 *             jittered, so a beam is feathered along its length and across it.
 *   composite the DIFFERENCE occlusion makes, and nothing else (issue 493). The sky already holds
 *             the sun's light in its air, drawn by the sky's own march and the sun's look, so a
 *             ray whose way to the sun is open gains nothing here: its occluded blur (r) equals
 *             its unoccluded one (b) by construction, the same taps of the same numbers. Where
 *             terrain or cloud shuts the way, the air loses the share of that light the occluders
 *             take, up to the look's `shade`: soft crepuscular shade between the lit beams, no
 *             streak pattern (the owner, 8 December 2026, issue 470: a beam's shape comes from
 *             occlusion alone). Terrain takes it by its distance, as haze; near things take none.
 *             The pass used to ADD the blurred light to every lit pixel, the zenith included:
 *             an even pale veil over the whole sky at a low sun, widest in dusty air (Mars).
 *
 * Three looks (post.shaftStyle) are sets of numbers for the same shader, so choosing one
 * builds nothing. With the physical sun (sky.sunLook 4, src/world/sky/sunOptics.ts) the beams'
 * strength, the corona's width and the light's colour follow the world's live air on top of the
 * look. Everything here that is not a node is plain maths, for the tests.
 */
import { Vector3, Vector4 } from 'three/webgpu'
import { Fn, If, Loop, dot, exp, float, fract, interleavedGradientNoise, inverseSqrt, max, screenCoordinate, smoothstep, sqrt, uniform, uv, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import type { PostTier } from './gate'
import { lowSunAmount } from './gate'

type N = any // TSL node

/** Radial blurs in the cascade. */
export const GOD_RAY_PASSES = 2
/** Taps each blur takes: taps squared evenly spaced samples along the way to the sun. */
export function godRayTaps(tier: PostTier): number {
  return tier === 'full' ? 12 : tier === 'lite' ? 6 : 0
}

/**
 * Share of the air's light shown in front of cloud. Cloud is far off, with most of the lit air
 * in front of it: a low share left every thin veil of cloud as a dark shape cut out of the glow.
 */
export const CLOUD_AIR_SHARE = 0.8

export type GodRayStyle = 1 | 2 | 3

/** A pair is the value with the sun high and with it on the horizon. */
type Pair = readonly [high: number, low: number]
export interface GodRayLook {
  name: string
  /** Strength of the beams. */
  beams: Pair
  /** The corona's inner layer: brightness and the angle (radians) it fades over. */
  core: readonly [gain: number, width: number]
  /** Its wide layer. */
  wide: readonly [gain: number, width: number]
  /** The forward lobe: brightness and Henyey-Greenstein g. */
  mie: readonly [gain: number, g: number]
  /**
   * How much of the wide layer and the forward lobe is left: all of it at a low sun, whose
   * light crosses the whole sky, a share with the sun high, where the glow stays close round
   * the disc and the rest of a blue sky keeps its depth.
   */
  far: Pair
  tintHigh: readonly [number, number, number]
  tintLow: readonly [number, number, number]
  /** How much of a beam is added as warm light, whatever is behind it. */
  warm: Pair
  /** How much a beam lifts the pixel's own colour, as a share of it: what shows a beam on a bright sky. */
  lift: Pair
  /** How far toward the sun the cascade reaches, as a share of the way. */
  length: number
  /** Weight left on the sample nearest the sun, against 1 at the pixel. */
  falloff: number
  /**
   * How much darker air is where the way to the sun is shut: since issue 493 the whole of the shafts' contrast
   * (the pass adds no light), so about twice what the looks had beside their added beams.
   */
  shade: Pair
  /** The shoulder's ceiling, in exposed brightness: no beam adds more. */
  cap: number
  /** Power on a cloud's transmittance: higher and thin cloud blocks more. */
  cloudPower: number
  /**
   * Half the angle (radians, round the sun) the first blur spreads its taps over. A beam
   * through a small gap widens with distance as a real one does, and a ridge's jagged edge
   * in front of the sun throws soft rays, not needles.
   */
  spread: number
}

export const GOD_RAY_LOOKS: Readonly<Record<GodRayStyle, GodRayLook>> = {
  // The lobby's sun on a planet: a round warm glow, bold smooth crepuscular shafts, gold.
  1: {
    name: 'Lobby Golden Silk', beams: [0.85, 2.4], core: [2.0, 0.036], wide: [0.5, 0.3], mie: [0.25, 0.76], far: [0.3, 1],
    tintHigh: [1.0, 0.92, 0.76], tintLow: [1.0, 0.68, 0.36], warm: [0.4, 0.9], lift: [0.5, 0.7], length: 0.78, falloff: 0.42,
    shade: [0.24, 0.58], cap: 1.5, cloudPower: 1.5, spread: 0.032,
  },
  // Light in air by the book: a smooth forward lobe, long bold atmospheric shafts.
  2: {
    name: 'Cinematic Atmospheric Mie', beams: [0.72, 2.4], core: [1.4, 0.034], wide: [0.35, 0.36], mie: [0.6, 0.82], far: [0.35, 1],
    tintHigh: [1.0, 0.96, 0.88], tintLow: [1.0, 0.76, 0.5], warm: [0.25, 0.7], lift: [0.6, 0.8], length: 0.88, falloff: 0.36,
    shade: [0.28, 0.62], cap: 1.3, cloudPower: 1.8, spread: 0.045,
  },
  // Sunset drama: the longest architectural shafts, deep amber, bold crepuscular contrast.
  3: {
    name: 'Dramatic Golden-Hour Crepuscular', beams: [1.0, 3.6], core: [2.0, 0.04], wide: [0.6, 0.34], mie: [0.4, 0.8], far: [0.35, 1],
    tintHigh: [1.0, 0.88, 0.68], tintLow: [1.0, 0.56, 0.22], warm: [0.5, 1.0], lift: [0.6, 1.1], length: 0.95, falloff: 0.28,
    shade: [0.34, 0.72], cap: 1.8, cloudPower: 2.2, spread: 0.032,
  },
}

/** The look for a setting: anything out of range is the first. */
export function godRayStyle(value: number): GodRayStyle {
  const style = Math.round(value)
  return style === 2 || style === 3 ? style : 1
}

// ---- Plain maths ----------------------------------------------------------------------
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const finite = (x: number, fallback: number) => Number.isFinite(x) ? x : fallback
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** The filmic shoulder: x for small x, never more than `cap`. */
export function shoulder(x: number, cap: number): number {
  return x / (1 + x / Math.max(1e-4, cap))
}

/** Henyey-Greenstein, scaled to 1 straight at the sun. */
export function forwardLobe(cosAngle: number, g: number): number {
  const den = Math.max(1e-6, 1 + g * g - 2 * g * cosAngle)
  return (1 - g) ** 3 / (den * Math.sqrt(den))
}

/** How much of the sun's light a cloud of this opacity lets through: continuous, 1 to 0. */
export function cloudTransmittance(opacity: number, power: number): number {
  return Math.pow(clamp01(1 - opacity), power)
}

/**
 * The cascade's step and decay per pass, as shares of the way from a pixel to the sun. Pass 0
 * takes `taps` steps of length / taps squared; pass 1 takes `taps` steps of length / taps, each
 * landing where pass 0's span begins again. The decays multiply out to `falloff` at the far end.
 */
export function godRayCascade(taps: number, length: number, falloff: number): { fineStep: number; coarseStep: number; fineDecay: number; coarseDecay: number } {
  const n = Math.max(1, taps)
  const fineDecay = Math.pow(Math.min(1, Math.max(1e-3, falloff)), 1 / (n * n))
  return { fineStep: length / (n * n), coarseStep: length / n, fineDecay, coarseDecay: Math.pow(fineDecay, n) }
}

/** The emitter toward an angle from the sun, before openness, for a look. */
export function godRayEmitterCpu(angle: number, frame: GodRayFrame): number {
  return frame.core[0] * Math.exp(-angle / frame.core[1]) + frame.wide[0] * Math.exp(-angle / frame.wide[1])
    + frame.mie[0] * forwardLobe(Math.cos(angle), frame.mie[1])
}

/**
 * How much of the shafts the air at the camera carries, from its share of the ground's air
 * (planetaryAtmo.airAt): all of them wherever the sky is still a sky, a jet's ceiling
 * included, none in space or on a world with no air. The share itself falls too fast: at
 * 126 m, where the owner's screenshot was taken, it is already a quarter.
 */
export const AIR_FULL = 0.2
export function shaftAir(air: number): number {
  const t = clamp01(finite(air, 0) / AIR_FULL)
  return t * t * (3 - 2 * t)
}

/** What the player's sliders add to a look. All default to 1 (length: post.shaftLength's own default). */
export interface GodRayTuning {
  /** post.shafts times how much of the rays the post chain draws this frame. */
  amount: number
  /** How much of the shafts the air carries (shaftAir): 0 in space and on a world with none. */
  air: number
  beams: number
  corona: number
  warmth: number
  shade: number
  ceiling: number
  /** post.shaftLength, whose default is LENGTH_DEFAULT. */
  length: number
  /**
   * The physical sun's air (sunOptics.ts), present while sky.sunLook is 4: the beams scale by
   * `shafts`, the wide corona by `coronaWidth`, and the light takes `tint`.
   */
  physical?: { shafts: number; coronaWidth: number; tint: readonly [number, number, number] } | null
}
export const LENGTH_DEFAULT = 0.9
/**
 * The least share of the way to the sun the cascade reaches (issue 493): the shade is cast by what stands next to
 * the sun, so the march must get there. At the looks' own 0.72 a ridge 2 degrees from a low sun shaded only the
 * sky within 7 degrees of it, too little to see.
 */
export const SHADE_REACH = 0.95
/**
 * Where round the sun the shade lives (issue 493), as cosines of the angle from it: none on the disc and the
 * core (inside 1.5 degrees), whole from 4 to 20 degrees, gone by 45. The screen-space march cannot tell how far
 * an occluder is, so a spire beside a low sun counted against every sky pixel whose way to the sun ended in the
 * land at the sun's height, and darkened a whole sky.
 */
export const SHADE_CORE_COS = Math.cos(1.5 * Math.PI / 180)
export const SHADE_IN_COS = Math.cos(4 * Math.PI / 180)
export const SHADE_OUT_COS = Math.cos(24 * Math.PI / 180)
export const SHADE_GONE_COS = Math.cos(45 * Math.PI / 180)
/** Rational contrast knee on occluded light fraction: 0 -> 0 (open sky untouched), 1 -> 1, lifts partial ridge/cloud shadows (#494). */
export const SHADE_CONTRAST_KNEE = 0.45
/** Strength gain before clamping to 1 so moderate-air worlds (Alpine, Desert) show bold shafts behind ridges (#494). */
export const SHADE_STRENGTH_GAIN = 1.65
/** The cascade never reaches the sun itself: the last sample would sit on the disc for every pixel. */
export const LENGTH_MAX = 0.98

export interface GodRayFrame {
  strength: number
  tint: [number, number, number]
  core: [gain: number, width: number]
  wide: [gain: number, width: number]
  mie: [gain: number, g: number]
  warm: number
  lift: number
  shade: number
  cap: number
  cloudPower: number
  spread: number
  length: number
  falloff: number
}

/**
 * A look's numbers for this frame: the sun's height moves each pair from its high value to its
 * low one (golden hour is warmer, stronger and darker between the beams), and the sliders
 * scale them. Every output is finite and bounded whatever comes in.
 */
export function godRayFrame(style: GodRayStyle, sunY: number, tuning: GodRayTuning, out?: GodRayFrame): GodRayFrame {
  const look = GOD_RAY_LOOKS[style]
  const low = lowSunAmount(finite(sunY, 1))
  const pick = (pair: Pair) => lerp(pair[0], pair[1], low)
  const air = clamp01(finite(tuning.air, 0))
  const warmth = Math.min(2, Math.max(0, finite(tuning.warmth, 1)))
  const corona = Math.max(0, finite(tuning.corona, 1))
  // Warmth 0 is white light, 1 the look's own colour, 2 as far again from white.
  // With the physical sun the light is the air's own colour: white-warm high, the world's low-sun tint low.
  const physical = tuning.physical ?? null
  const th = look.tintHigh, tl = look.tintLow
  const base = (i: 0 | 1 | 2) => physical ? Math.min(4, Math.max(0, finite(physical.tint[i], lerp(th[i], tl[i], low)))) : lerp(th[i], tl[i], low)
  const t0 = Math.max(0, 1 + (base(0) - 1) * warmth)
  const t1 = Math.max(0, 1 + (base(1) - 1) * warmth)
  const t2 = Math.max(0, 1 + (base(2) - 1) * warmth)
  const far = pick(look.far)
  const airShafts = physical ? Math.min(4, Math.max(0, finite(physical.shafts, 0))) : 1
  const strength = Math.max(0, finite(tuning.amount, 0)) * air * pick(look.beams) * Math.max(0, finite(tuning.beams, 1)) * airShafts
  const widen = physical ? Math.min(4, Math.max(0.5, finite(physical.coronaWidth, 1))) : 1
  const core0 = look.core[0] * corona, core1 = look.core[1]
  const wide0 = look.wide[0] * corona * far, wide1 = look.wide[1] * widen
  const mie0 = look.mie[0] * far, mie1 = look.mie[1]
  const warm = clamp01(pick(look.warm) * Math.min(1, warmth))
  const lift = pick(look.lift)
  const shade = clamp01(pick(look.shade) * Math.max(0, finite(tuning.shade, 1))) * air
  const cap = Math.max(0.05, look.cap * Math.max(0, finite(tuning.ceiling, 1)))
  const length = Math.min(LENGTH_MAX, Math.max(0.05, Math.max(look.length, SHADE_REACH) * finite(tuning.length, LENGTH_DEFAULT) / LENGTH_DEFAULT))
  if (out) {
    out.strength = strength
    out.tint[0] = t0; out.tint[1] = t1; out.tint[2] = t2
    out.core[0] = core0; out.core[1] = core1
    out.wide[0] = wide0; out.wide[1] = wide1
    out.mie[0] = mie0; out.mie[1] = mie1
    out.warm = warm
    out.lift = lift
    out.shade = shade
    out.cap = cap
    out.cloudPower = look.cloudPower
    out.spread = look.spread
    out.length = length
    out.falloff = look.falloff
    return out
  }
  return {
    strength,
    tint: [t0, t1, t2],
    core: [core0, core1],
    wide: [wide0, wide1],
    mie: [mie0, mie1],
    warm,
    lift,
    shade,
    cap,
    cloudPower: look.cloudPower,
    spread: look.spread,
    length,
    falloff: look.falloff,
  }
}

const smoothCpu = (e0: number, e1: number, x: number) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t) }
/** Where round the sun the shade lives: 0 on the disc and core, 1 from 4 to 20 degrees, 0 beyond 45 (SHADE_* cosines). */
export function godRayShadeWindow(cosAngle: number): number {
  const c = finite(cosAngle, -1)
  return smoothCpu(SHADE_GONE_COS, SHADE_OUT_COS, c) * (1 - smoothCpu(SHADE_IN_COS, SHADE_CORE_COS, c))
}
/**
 * The CPU mirror of `godRayShade`: the multiplier on a pixel's colour, from the cascade's occluded
 * light `occluded` (r) and unoccluded light `reference` (b) at the pixel. Exactly 1 when they are equal,
 * which is every pixel whose way to the sun is open. Never below 1 - the look's shade.
 */
export function godRayShadeCpu(reference: number, occluded: number, share: number, cosAngle: number, frame: GodRayFrame): number {
  const missing = finite(reference, 0) - finite(occluded, 0)
  if (!(missing > 1e-5) || !(share > 0.0005)) return 1
  const near = godRayShadeWindow(cosAngle)
  if (near === 0) return 1
  const taken = Math.min(1, missing / Math.max(reference, 1e-4))
  // Smooth rational lift: strictly 0 when unblocked (taken=0), 1 when fully blocked, bold contrast for partial ridges/clouds (#494).
  const shaped = (taken * (1 + SHADE_CONTRAST_KNEE)) / (taken + SHADE_CONTRAST_KNEE)
  return 1 - frame.shade * Math.min(1, frame.strength * SHADE_STRENGTH_GAIN) * shaped * near * Math.min(1, share)
}
/**
 * The cascade's blur on the CPU, for the tests: the decayed mean of `values` taken from the pixel (index 0)
 * toward the sun, as godRayBlur takes one channel. Used for both the occluded and the unoccluded light.
 */
export function godRayBlurCpu(values: readonly number[], decay: number): number {
  let sum = 0, weight = 0, w = 1
  for (const v of values) { sum += v * w; weight += w; w *= decay }
  return weight > 0 ? sum / weight : 0
}

// ---- Nodes ----------------------------------------------------------------------------
export interface GodRayUniforms {
  /** Beam colour. */
  tint: N
  /** Corona: inner gain, -1 / inner width, wide gain, -1 / wide width. */
  corona: N
  /** Forward lobe: gain * (1 - g) cubed, 2g, 1 + g squared, (1 - g) cubed. */
  mie: N
  /** Cascade: fine step, coarse step, fine decay, coarse decay. */
  march: N
  /** Strength, shade, warm share, ceiling. */
  light: N
  /** Unused (was the streak, removed in issue 470), cloud power, angular spread, lift. */
  shape: N
  /** Precomputed scalars: fine blur invWeight, coarse blur invWeight, tint luminance, 1 / ceiling. */
  norm: N
}

export function createGodRayUniforms(): GodRayUniforms {
  return {
    tint: uniform(new Vector3(1, 0.9, 0.75)), corona: uniform(new Vector4(1, -30, 0.3, -6)), mie: uniform(new Vector4(0.0014, 1.5, 1.6, 0.014)),
    march: uniform(new Vector4(0.005, 0.06, 0.99, 0.9)), light: uniform(new Vector4(0, 0, 0.5, 1.5)), shape: uniform(new Vector4(1, 1.5, 0.03, 0.5)),
    norm: uniform(new Vector4(1 / 12, 1 / 12, 0.9102, 1 / 1.5)),
  }
}

let _cascadeTaps = -1, _cascadeLen = NaN, _cascadeFalloff = NaN
let _cascadeFineStep = 0, _cascadeCoarseStep = 0, _cascadeFineDecay = 1, _cascadeCoarseDecay = 1
let _cascadeFineInv = 1 / 12, _cascadeCoarseInv = 1 / 12

const cascadeInvWeight = (decay: number, taps: number): number => {
  const n = Math.max(1, taps)
  const oneMinus = 1 - decay
  return Math.abs(oneMinus) > 1e-5 ? oneMinus / Math.max(1 - Math.pow(decay, n), 1e-6) : 1 / n
}

/** Write a frame's numbers. `taps` is the built graph's (godRayTaps of its tier). */
export function writeGodRayFrame(u: GodRayUniforms, frame: GodRayFrame, taps: number): void {
  const t0 = frame.tint[0], t1 = frame.tint[1], t2 = frame.tint[2]
  ;(u.tint.value as Vector3).set(t0, t1, t2)
  ;(u.corona.value as Vector4).set(frame.core[0], -1 / frame.core[1], frame.wide[0], -1 / frame.wide[1])
  const g = frame.mie[1], oneMinusG = 1 - g, gCube = oneMinusG * oneMinusG * oneMinusG
  ;(u.mie.value as Vector4).set(frame.mie[0] * gCube, 2 * g, 1 + g * g, gCube)
  if (taps !== _cascadeTaps || frame.length !== _cascadeLen || frame.falloff !== _cascadeFalloff) {
    const cascade = godRayCascade(taps, frame.length, frame.falloff)
    _cascadeTaps = taps; _cascadeLen = frame.length; _cascadeFalloff = frame.falloff
    _cascadeFineStep = cascade.fineStep; _cascadeCoarseStep = cascade.coarseStep
    _cascadeFineDecay = cascade.fineDecay; _cascadeCoarseDecay = cascade.coarseDecay
    _cascadeFineInv = cascadeInvWeight(cascade.fineDecay, taps)
    _cascadeCoarseInv = cascadeInvWeight(cascade.coarseDecay, taps)
  }
  ;(u.march.value as Vector4).set(_cascadeFineStep, _cascadeCoarseStep, _cascadeFineDecay, _cascadeCoarseDecay)
  ;(u.light.value as Vector4).set(frame.strength, frame.shade, frame.warm, frame.cap)
  ;(u.shape.value as Vector4).set(0, frame.cloudPower, frame.spread, frame.lift)
  ;(u.norm.value as Vector4).set(_cascadeFineInv, _cascadeCoarseInv, 0.2126 * t0 + 0.7152 * t1 + 0.0722 * t2, 1 / frame.cap)
}

const godRayCloudOpenF16 = wgslFn(`
fn godRayCloudOpenF16(op: f32, power: f32) -> f32 {
  let o = f16(op);
  if (o <= 0.0005h) { return 1.0; }
  if (o >= 0.9995h) { return 0.0; }
  return f32(pow(1.0h - o, f16(power)));
}
`)

const godRayEmitterF16 = wgslFn(`
fn godRayEmitterF16(cosVal: f32, mie: vec4<f32>, corona: vec4<f32>) -> f32 {
  let c = f16(cosVal);
  let angle = sqrt(max(1.0h - c, 0.0h) * 2.0h);
  let invSqrtDen = inverseSqrt(max(f16(mie.z) - f16(mie.y) * c, 1e-4h));
  var sum = f16(mie.x) * invSqrtDen * invSqrtDen * invSqrtDen;
  let coreArg = angle * f16(corona.y);
  if (coreArg > -12.0h) { sum += f16(corona.x) * exp(coreArg); }
  let wideArg = angle * f16(corona.w);
  if (wideArg > -12.0h) { sum += f16(corona.z) * exp(wideArg); }
  return f32(sum);
}
`)

const godRayShadeF16 = wgslFn(`
fn godRayShadeF16(col: vec3<f32>, blurred: vec4<f32>, share: f32, cosVal: f32, light: vec4<f32>) -> vec3<f32> {
  let b = f16(blurred.b);
  let missing = b - f16(blurred.r);
  let sh = f16(share);
  let cv = f16(cosVal);
  if (missing > 0.0001h && sh > 0.0005h && cv > ${SHADE_GONE_COS.toFixed(5)}h && cv < ${SHADE_CORE_COS.toFixed(5)}h) {
    let near = smoothstep(${SHADE_GONE_COS.toFixed(5)}h, ${SHADE_OUT_COS.toFixed(5)}h, cv) * (1.0h - smoothstep(${SHADE_IN_COS.toFixed(5)}h, ${SHADE_CORE_COS.toFixed(5)}h, cv));
    let taken = min(missing / max(b, 0.0001h), 1.0h);
    let shaped = (taken * ${(1 + SHADE_CONTRAST_KNEE).toFixed(4)}h) / (taken + ${SHADE_CONTRAST_KNEE.toFixed(4)}h);
    let depth = f16(light.y) * min(f16(light.x) * ${SHADE_STRENGTH_GAIN.toFixed(4)}h, 1.0h);
    return col * f32(1.0h - depth * shaped * near * sh);
  }
  return col;
}
`)

/** How open a pixel is past a cloud of this opacity (a node of `cloudTransmittance`). */
export function godRayCloudOpen(opacity: N, g: GodRayUniforms): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return godRayCloudOpenF16({ op: opacity, power: g.shape.y })
    }
    const op = float(opacity).toVar()
    const out = float(1).toVar()
    // Clear sky (op <= 0) returns 1 and solid clouds (op >= 1) return 0 without calling pow().
    If(op.greaterThan(0.0005), () => {
      If(op.lessThan(0.9995), () => {
        out.assign(float(1).sub(op).pow(g.shape.y))
      }).Else(() => {
        out.assign(0)
      })
    })
    return out
  })()
}

/** The emitter toward a direction whose cosine with the sun is `cosAngle`, before openness. */
export function godRayEmitter(cosAngle: N, g: GodRayUniforms): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return godRayEmitterF16({ cosVal: cosAngle, mie: g.mie, corona: g.corona })
    }
    // Small angles: the chord is the angle, without acos.
    const cosVal = float(cosAngle).toVar()
    const angle = sqrt(max(float(1).sub(cosVal), 0).mul(2)).toVar()
    const invSqrtDen = inverseSqrt(max(g.mie.z.sub(g.mie.y.mul(cosVal)), 1e-6)).toVar()
    const out = g.mie.x.mul(invSqrtDen).mul(invSqrtDen).mul(invSqrtDen).toVar()
    const coreArg = angle.mul(g.corona.y).toVar()
    If(coreArg.greaterThan(-12), () => { out.addAssign(g.corona.x.mul(exp(coreArg))) })
    const wideArg = angle.mul(g.corona.w).toVar()
    If(wideArg.greaterThan(-12), () => { out.addAssign(g.corona.z.mul(exp(wideArg))) })
    return out
  })()
}

/**
 * One radial blur of the cascade. Reads the light in r, the openness in g and the unoccluded light
 * in b of `source` at `taps` points from the pixel toward the sun and returns their decayed means. The first
 * pass samples across the beam within each short stretch of the ray. Only its distance
 * along the ray is jittered. The second pass combines these stretches on the centre line.
 */
export function godRayBlur(source: N, sunUv: N, stepShare: N, decay: N, invWeight: N, taps: number, aspect: N, invAspect: N, spread: N | null, inCone: N | null = null, ditherOffset: N | null = null): N {
  return Fn(() => {
    const out = vec4(0, 0, 0, 1).toVar()
    const run = () => {
      const p = uv().toVar()
      const toSun = sunUv.sub(p).toVar()
      const step = toSun.mul(stepShare).toVar()
      const sum = vec3(0).toVar()
      const w = float(1).toVar()
      if (spread) {
        const noise = interleavedGradientNoise(ditherOffset ? screenCoordinate.add(ditherOffset) : screenCoordinate).toVar()
        p.addAssign(step.mul(noise))
        // Square to the way to the sun, on a screen that is not square: a turn of one radian,
        // pre-scaled by angular spread outside the tap loop.
        const turnSpread = vec2(toSun.y.negate().mul(invAspect), toSun.x.mul(aspect)).mul(spread).toVar()
        // A different turn per pixel in the final blur stamped the noise lattice
        // onto every shadow edge (#1537). Centre the golden sequence so opposite
        // taps turn equally far either side, even on the six tap phone pass.
        const turn = 0.6180339887
        const sidePhase = float(0.5 - (taps - 1) * turn / 2).toVar()
        const left = float(1).sub(stepShare.mul(noise)).toVar()
        Loop({ start: 0, end: taps, type: 'int' }, () => {
          const side = fract(sidePhase).mul(2).sub(1)
          const s = source.sample(p.add(turnSpread.mul(side.mul(left)))).level(float(0))
          sum.addAssign(s.rgb.mul(w))
          p.addAssign(step)
          w.mulAssign(decay)
          sidePhase.addAssign(turn)
          left.subAssign(stepShare)
        })
      } else {
        Loop({ start: 0, end: taps, type: 'int' }, () => {
          const s = source.sample(p).level(float(0))
          sum.addAssign(s.rgb.mul(w))
          p.addAssign(step)
          w.mulAssign(decay)
        })
      }
      out.assign(vec4(sum.mul(float(invWeight)), 1))
    }
    if (inCone) If(inCone, run)
    else run()
    return out
  })()
}

/**
 * A pixel with the shade of the sun's light through the air on it (issue 493). `colour` is the scene's,
 * `blurred` the cascade's occluded light (r), openness (g) and unoccluded light (b) here, `share` how much of
 * the air's light this pixel shows (1 in open sky, the haze share in front of cloud and far terrain, 0 near)
 * and `cosAngle` the cosine between the sight line and the sun. The pixel is darkened by the share of the
 * air's light the occluders take, (b - r) / b, up to the look's shade, from 4 to 20 degrees round the sun and
 * fading to none on the disc and by 45 degrees (godRayShadeWindow).
 * An unblocked ray has r equal to b and is left exactly as drawn. No pattern multiplies it (issue 470).
 */
export function godRayShade(colour: N, blurred: N, share: N, cosAngle: N, g: GodRayUniforms): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return godRayShadeF16({ col: colour, blurred, share, cosVal: cosAngle, light: g.light })
    }
    const cosVal = cosAngle.toVar()
    const out = vec3(colour).toVar()
    const missing = blurred.b.sub(blurred.r).toVar()
    If(missing.greaterThan(1e-5).and(share.greaterThan(0.0005)).and(cosVal.greaterThan(SHADE_GONE_COS)).and(cosVal.lessThan(SHADE_CORE_COS)), () => {
      // None on the disc and the core, whole from 3.5 to 24 degrees, gone by 45 (godRayShadeWindow).
      const near = smoothstep(SHADE_GONE_COS, SHADE_OUT_COS, cosVal).mul(float(1).sub(smoothstep(SHADE_IN_COS, SHADE_CORE_COS, cosVal)))
      const taken = missing.div(max(blurred.b, 1e-4)).min(1).toVar()
      // Smooth rational contrast curve: strictly 0 when unblocked, bold smooth shaft contrast behind ridges & clouds (#494).
      const shaped = taken.mul(1 + SHADE_CONTRAST_KNEE).div(taken.add(SHADE_CONTRAST_KNEE))
      // How much darker: the look's shade (g.light.y), scaled by atmosphere shaft strength (g.light.x).
      const depth = g.light.y.mul(g.light.x.mul(SHADE_STRENGTH_GAIN).min(1))
      out.mulAssign(float(1).sub(depth.mul(shaped).mul(near).mul(share)))
    })
    return out
  })()
}
