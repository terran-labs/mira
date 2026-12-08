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
 *             forward lobe, times how open the pixel is. Open is continuous: open sky less
 *             cloud, by the cloud's own transmittance raised to a power, never a threshold.
 *   cascade   two radial blurs toward the sun, each of `godRayTaps` taps. The first covers a
 *             short span finely, the second steps by that span, so together they are taps
 *             squared evenly spaced samples (64 or 144) for the cost of 16 or 24. Weights
 *             decay along the ray from the pixel toward the sun, and the first pass is
 *             jittered, so a beam is feathered along its length and across it.
 *   composite the blurred light, streaked a little by the lobby's own three octave pattern
 *             (sunburst.ts, uncubed). It lifts the pixel's own colour by a share of itself (a
 *             beam shows on a bright dusty sky as it does on a dark blue one, and blue stays
 *             blue) and adds warm light, the two together under a filmic shoulder so no beam
 *             reaches white. Where the way to
 *             the sun is shut the air is a little darker. Terrain takes it by its distance, as
 *             haze; near things take none.
 *
 * Three looks (post.shaftStyle) are sets of numbers for the same shader, so choosing one
 * builds nothing. Everything here that is not a node is plain maths, for the tests.
 */
import { Vector3, Vector4 } from 'three/webgpu'
import { Fn, If, Loop, clamp, dot, exp, float, fract, interleavedGradientNoise, inverseSqrt, max, screenCoordinate, sqrt, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import type { PostTier } from './gate'
import { lowSunAmount } from './gate'

type N = any // TSL node

/** Radial blurs in the cascade. */
export const GOD_RAY_PASSES = 2
/** Taps each blur takes: taps squared evenly spaced samples along the way to the sun. */
export function godRayTaps(tier: PostTier): number {
  return tier === 'full' ? 12 : tier === 'lite' ? 8 : 0
}
/** A streak never takes a beam below this share of itself: gaps are shade, never holes. */
export const STREAK_FLOOR = 0.3
/**
 * The streaks come in over these angles from the sun (radians), so the corona next to the disc
 * is a round glow and the streaks are wide where they start: fine ones at the disc read as needles.
 */
export const STREAK_FROM = 0.03, STREAK_FULL = 0.24
const INV_STREAK_SPAN = 1 / (STREAK_FULL - STREAK_FROM)
const INV_NEAR_SPAN = 1 / (0.98 - 0.35)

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
  /** How much darker air is where the way to the sun is shut. */
  shade: Pair
  /** How strongly the lobby's streak pattern shapes the beams. */
  streak: number
  /** The shoulder's ceiling, in exposed brightness: no beam adds more. */
  cap: number
  /** Power on a cloud's transmittance: higher and thin cloud blocks more. */
  cloudPower: number
  /**
   * Half the angle (radians, round the sun) the second blur spreads its taps over. A beam
   * through a small gap widens with distance as a real one does, and a ridge's jagged edge
   * in front of the sun throws soft rays, not needles.
   */
  spread: number
}

export const GOD_RAY_LOOKS: Readonly<Record<GodRayStyle, GodRayLook>> = {
  // The lobby's sun on a planet: a round warm glow, long silky streaks, gold.
  1: {
    name: 'Lobby Golden Silk', beams: [0.75, 2.2], core: [2.0, 0.036], wide: [0.5, 0.3], mie: [0.25, 0.76], far: [0.3, 1],
    tintHigh: [1.0, 0.92, 0.76], tintLow: [1.0, 0.68, 0.36], warm: [0.4, 0.9], lift: [0.5, 0.7], length: 0.72, falloff: 0.3,
    shade: [0.1, 0.22], streak: 0.7, cap: 1.5, cloudPower: 1.5, spread: 0.03,
  },
  // Light in air by the book: a smooth forward lobe, long soft beams, little streaking.
  2: {
    name: 'Cinematic Atmospheric Mie', beams: [0.6, 2.2], core: [1.4, 0.034], wide: [0.35, 0.36], mie: [0.6, 0.82], far: [0.35, 1],
    tintHigh: [1.0, 0.96, 0.88], tintLow: [1.0, 0.76, 0.5], warm: [0.25, 0.7], lift: [0.6, 0.8], length: 0.85, falloff: 0.2,
    shade: [0.16, 0.3], streak: 0.25, cap: 1.3, cloudPower: 1.8, spread: 0.045,
  },
  // Sunset drama: the longest beams, deep amber, the darkest shade between them.
  3: {
    name: 'Dramatic Golden-Hour Crepuscular', beams: [0.9, 3.6], core: [2.0, 0.04], wide: [0.6, 0.34], mie: [0.4, 0.8], far: [0.35, 1],
    tintHigh: [1.0, 0.88, 0.68], tintLow: [1.0, 0.56, 0.22], warm: [0.5, 1.0], lift: [0.6, 1.1], length: 0.95, falloff: 0.12,
    shade: [0.24, 0.42], streak: 0.55, cap: 1.8, cloudPower: 2.2, spread: 0.03,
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
  silk: number
  warmth: number
  shade: number
  ceiling: number
  /** post.shaftLength, whose default is LENGTH_DEFAULT. */
  length: number
}
export const LENGTH_DEFAULT = 0.9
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
  streak: number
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
  const th = look.tintHigh, tl = look.tintLow
  const t0 = Math.max(0, 1 + (lerp(th[0], tl[0], low) - 1) * warmth)
  const t1 = Math.max(0, 1 + (lerp(th[1], tl[1], low) - 1) * warmth)
  const t2 = Math.max(0, 1 + (lerp(th[2], tl[2], low) - 1) * warmth)
  const far = pick(look.far)
  const strength = Math.max(0, finite(tuning.amount, 0)) * air * pick(look.beams) * Math.max(0, finite(tuning.beams, 1))
  const core0 = look.core[0] * corona, core1 = look.core[1]
  const wide0 = look.wide[0] * corona * far, wide1 = look.wide[1]
  const mie0 = look.mie[0] * far, mie1 = look.mie[1]
  const warm = clamp01(pick(look.warm) * Math.min(1, warmth))
  const lift = pick(look.lift)
  const shade = clamp01(pick(look.shade) * Math.max(0, finite(tuning.shade, 1))) * air
  const streak = Math.min(2, Math.max(0, look.streak * finite(tuning.silk, 1)))
  const cap = Math.max(0.05, look.cap * Math.max(0, finite(tuning.ceiling, 1)))
  const length = Math.min(LENGTH_MAX, Math.max(0.05, look.length * finite(tuning.length, LENGTH_DEFAULT) / LENGTH_DEFAULT))
  if (out) {
    out.strength = strength
    out.tint[0] = t0; out.tint[1] = t1; out.tint[2] = t2
    out.core[0] = core0; out.core[1] = core1
    out.wide[0] = wide0; out.wide[1] = wide1
    out.mie[0] = mie0; out.mie[1] = mie1
    out.warm = warm
    out.lift = lift
    out.shade = shade
    out.streak = streak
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
    streak,
    cap,
    cloudPower: look.cloudPower,
    spread: look.spread,
    length,
    falloff: look.falloff,
  }
}

/** Luminance of a look's beam colour. */
const tintLuminance = (frame: GodRayFrame) => 0.2126 * frame.tint[0] + 0.7152 * frame.tint[1] + 0.0722 * frame.tint[2]
/**
 * The exposed brightness a beam adds to a pixel whose own exposed brightness is `pixel`: the
 * blurred emitter, streaked, lifting the pixel and adding warm light, the sum under the
 * shoulder. The same arithmetic as `godRayLight`, for the tests.
 */
export function godRayAddCpu(blurred: number, swing: number, share: number, frame: GodRayFrame, pixel = 0): number {
  const x = Math.max(0, blurred) * Math.max(STREAK_FLOOR, 1 + swing * frame.streak) * share * frame.strength
  return shoulder(x * (Math.max(0, pixel) * frame.lift + frame.warm * tintLuminance(frame)), frame.cap)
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
  /** Streak amount, cloud power, angular spread, lift. */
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
  ;(u.shape.value as Vector4).set(frame.streak, frame.cloudPower, frame.spread, frame.lift)
  ;(u.norm.value as Vector4).set(_cascadeFineInv, _cascadeCoarseInv, 0.2126 * t0 + 0.7152 * t1 + 0.0722 * t2, 1 / frame.cap)
}

/** How open a pixel is past a cloud of this opacity (a node of `cloudTransmittance`). */
export function godRayCloudOpen(opacity: N, g: GodRayUniforms): N {
  return Fn(() => {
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
  return Fn(() => {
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
 * One radial blur of the cascade. Reads light in r and openness in g of `source` at `taps`
 * points from the pixel toward the sun and returns their decayed mean in r and g. The first
 * pass (`spread` null) is jittered along the ray by a share of its own step, which the second
 * pass's taps average away. The second turns each tap a little round the sun, by up to
 * `spread` radians either way in an order that differs per pixel, so a beam is feathered
 * across its width as well as along it.
 */
export function godRayBlur(source: N, sunUv: N, stepShare: N, decay: N, invWeight: N, taps: number, aspect: N, invAspect: N, spread: N | null): N {
  return Fn(() => {
    const p = uv().toVar()
    const toSun = sunUv.sub(p).toVar()
    const step = toSun.mul(stepShare).toVar()
    const noise = interleavedGradientNoise(screenCoordinate)
    const sum = vec2(0).toVar()
    const w = float(1).toVar()
    if (spread) {
      // Square to the way to the sun, on a screen that is not square: a turn of one radian,
      // pre-scaled by angular spread outside the tap loop.
      const turnSpread = vec2(toSun.y.negate().mul(invAspect), toSun.x.mul(aspect)).mul(spread).toVar()
      // The golden ratio spreads the taps' turns evenly; the pixel's noise shifts the whole set.
      const sidePhase = noise.toVar()
      const left = float(1).toVar()
      Loop({ start: 0, end: taps, type: 'int' }, () => {
        const side = fract(sidePhase).mul(2).sub(1)
        const s = source.sample(p.add(turnSpread.mul(side.mul(left)))).level(float(0))
        sum.addAssign(s.rg.mul(w))
        p.addAssign(step)
        w.mulAssign(decay)
        sidePhase.addAssign(0.6180339887)
        left.subAssign(stepShare)
      })
    } else {
      p.addAssign(step.mul(noise))
      Loop({ start: 0, end: taps, type: 'int' }, () => {
        const s = source.sample(p).level(float(0))
        sum.addAssign(s.rg.mul(w))
        p.addAssign(step)
        w.mulAssign(decay)
      })
    }
    return vec4(sum.mul(float(invWeight)), 0, 1)
  })()
}

/**
 * A pixel with the sun's light through the air on it. `colour` is the scene's (not exposed),
 * `blurred` the cascade's light (r) and openness (g) here, `share` how much of the air's light
 * this pixel shows (1 in open sky, the haze share in front of cloud and far terrain, 0 near),
 * `swing` the streak pattern (sunburst.burstSwing, mean 0) and `cosAngle` the cosine of the
 * angle between the sight line and the sun.
 */
export function godRayLight(colour: N, blurred: N, share: N, swing: N, cosAngle: N, exposure: N, invExposure: N, g: GodRayUniforms): N {
  return Fn(() => {
    const lum = vec3(0.2126, 0.7152, 0.0722)
    const cosVal = cosAngle.toVar()
    const shareVal = share.toVar()
    const out = vec3(colour).toVar()
    // Foreground terrain/vehicles (share === 0) and night/airless frames skip darkening, streak, luminance, and shoulder math.
    If(g.light.x.greaterThan(0.0005).or(g.light.y.greaterThan(0.0005)).and(shareVal.greaterThan(0.0005)), () => {
      // Skip darkening Hermite when blurred.g >= 0.999 or cosVal <= 0.35.
      If(g.light.y.greaterThan(0.0005).and(blurred.g.lessThan(0.999)).and(cosVal.greaterThan(0.35)), () => {
        const near = float(1).toVar()
        If(cosVal.lessThan(0.98), () => {
          const nearT = cosVal.sub(0.35).mul(INV_NEAR_SPAN).toVar()
          near.assign(nearT.mul(nearT).mul(float(3).sub(nearT.mul(2))))
        })
        const dark = float(1).sub(g.light.y.mul(float(1).sub(blurred.g)).mul(near).mul(shareVal))
        out.mulAssign(dark)
      })
      // Skip streak sqrt, luminance dot, and shoulder division when beam light is zero.
      If(blurred.r.greaterThan(0.0001).and(g.light.x.greaterThan(0.0005)), () => {
        const streakMul = float(1).toVar()
        const swingVal = swing.toVar()
        If(g.shape.x.greaterThan(0.0005).and(swingVal.abs().greaterThan(0.0005)), () => {
          // Beyond STREAK_FULL (0.24 rad => cos <= 1 - 0.5*0.24^2 = 0.9712, >96% of screen), streaked == 1: skip sqrt + Hermite.
          const streaked = float(1).toVar()
          If(cosVal.greaterThan(1 - 0.5 * STREAK_FULL * STREAK_FULL), () => {
            If(cosVal.greaterThanEqual(1 - 0.5 * STREAK_FROM * STREAK_FROM), () => {
              streaked.assign(0)
            }).Else(() => {
              const streakT = clamp(sqrt(max(float(1).sub(cosVal), 0).mul(2)).sub(STREAK_FROM).mul(INV_STREAK_SPAN), 0, 1).toVar()
              streaked.assign(streakT.mul(streakT).mul(float(3).sub(streakT.mul(2))))
            })
          })
          streakMul.assign(max(swingVal.mul(streaked).mul(g.shape.x).add(1), STREAK_FLOOR))
        })
        const x = blurred.r.mul(streakMul).mul(shareVal).mul(g.light.x).toVar()
        // The beam lifts the pixel's own colour by a share of itself (blue sky stays blue, and a beam
        // shows on a bright sky) and adds warm light.
        const lift = x.mul(g.shape.w).toVar()
        const warm = x.mul(g.light.z).toVar()
        // The shoulder, on the exposed brightness the two add together: never more than the ceiling,
        // however bright the source or the pixel.
        const added = dot(colour, lum).mul(exposure).mul(lift).add(g.norm.z.mul(warm))
        const rolled = float(1).div(added.mul(g.norm.w).add(1))
        out.addAssign(colour.mul(lift).add(g.tint.mul(warm).mul(invExposure)).mul(rolled))
      })
    })
    return out
  })()
}
