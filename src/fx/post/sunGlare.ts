/**
 * How the sun glare and the lens flare read cloud over the sun's disc (issue 495).
 *
 * The glare darkens the frame round a sun whose disc is covered, by the share of the disc the
 * probe's depth does not see (PostChain.ts sunSeen, post.sunGlare): terrain and objects, not cloud.
 * Cloud already takes the sun's glow where it covers the disc (the dome's own subtraction and the
 * volume's transmittance), and a glare that answered to it too dug a dark well round a sun hidden
 * in solid cloud (#792). The lens flare reads the depth and the cloud at the sun. It must read the
 * cloud by how covered the disc looks: thin cloud
 * veils a sun that still shows (cloudStrata.ts caps a thin layer at THIN_LAYER_CAP for exactly
 * that), and only cloud that looks solid takes the disc away.
 *
 * Before this, with the reworked shafts (post.shaftRework, a beta preview) the probe took the
 * shafts' own continuous transmittance, (1 - opacity) to a power of 1.5 to 2.2. That is right for
 * a beam's soft edge, but a thin veil of 0.3 to 0.45 then read as a disc only a third to half
 * seen, and the glare took most of the light round a sun that was plainly in view. On Desert's
 * thin high veil at a low sun the disc's glow went dark. The shafts keep their transmittance for
 * their beams; the probe now uses these thresholds on every path.
 */
import { Fn, If, clamp, exp, float, max, min, mix, smoothstep } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * Post-extinction base sky radiance floor inside solar-disc occlusion (#699).
 * Direct solar-disc extinction activates smoothly above `CLOUD_SUN_TRIGGER_LO`..`CLOUD_SUN_TRIGGER_HI`.
 * Measured non-disc planetary sky + horizon haze peaks across every world (noon to low sun):
 * Tropic/Alpine 12.6, Mire 13.1, Desert 15.6, Obsidian 18.3, Badlands 21.2, Ares 23.6, Volcanic 29.7,
 * Glacial Sea 47.9 (48.8 with physical aureole); direct solar disc is 24,755..60,800 (2 deg..noon).
 * Starting at 100..200 keeps every bright daylight horizon and cloud edge on exact linear `(1 - cloud.a)`
 * with zero grey-stone horizon clouds (#1562) and zero dark outline rings (#438), while keeping solid
 * clouds completely opaque to the solar disc (#699).
 */
export const CLOUD_SUN_HDR_CEIL = 1.1
/** Lower/upper linear HDR thresholds separating bright daylight sky/haze (<= ~49) from the direct solar disc (~24,700..60,800). */
export const CLOUD_SUN_TRIGGER_LO = 100.0
export const CLOUD_SUN_TRIGGER_HI = 200.0
/** Cloud opacity up to which thin veils (cirrus/mid) keep linear transmittance so the sun shows softly. */
export const CLOUD_SUN_THIN = 0.20
/** Cumulus opacity at which direct solar-disc HDR excess is fully extinguished. */
export const CLOUD_SUN_SOLID = 0.46
/** Optical extinction exponent over dense clouds so 60,800-radiance sun discs fade smoothly to zero. */
export const CLOUD_SUN_EXTINCTION = 15.0

/** Openness of the sun's disc behind cloud of this opacity: 1 up to `thin`, 0 from `solid`, smooth between. */
export function sunProbeCloudOpen(opacity: N, thin: number, solid: number): N {
  return float(1).sub(smoothstep(thin, solid, opacity))
}

const cloudSolarExcessTransFn = Fn(([opacity]: [N]) => {
  const a = clamp(opacity, 0, 1).toVar()
  const t = float(1).sub(a).toVar()
  const trans = t.toVar()
  If(a.greaterThan(CLOUD_SUN_THIN), () => {
    const dense = smoothstep(CLOUD_SUN_THIN, CLOUD_SUN_SOLID, a).toVar()
    trans.assign(t.mul(exp(dense.mul(-CLOUD_SUN_EXTINCTION))).mul(float(1).sub(dense)))
  })
  return trans
}, { opacity: 'float', return: 'float' })

/**
 * Physical Beer-Lambert transmittance of direct solar-disc HDR radiance through cloud of `opacity`.
 * Exact linear `(1 - opacity)` up to `CLOUD_SUN_THIN`, smoothly dropping to `0` by `CLOUD_SUN_SOLID`
 * so `60,800` sun-disc pixels cannot punch through opaque cumulus cores (#699).
 */
export function cloudSolarExcessTrans(opacity: N): N {
  return cloudSolarExcessTransFn(opacity)
}

export const cloudHdrBackgroundScale = Fn(([bg, opacity]: [N, N]) => {
  const a = clamp(opacity, 0, 1).toVar()
  const t = float(1).sub(a).toVar()
  const scale = t.toVar()
  const peak = max(bg.r, max(bg.g, bg.b)).toVar()
  If(a.greaterThan(CLOUD_SUN_THIN).and(peak.greaterThan(CLOUD_SUN_TRIGGER_LO)), () => {
    const dense = smoothstep(CLOUD_SUN_THIN, CLOUD_SUN_SOLID, a).toVar()
    const solarTrans = t.mul(exp(dense.mul(-CLOUD_SUN_EXTINCTION))).mul(float(1).sub(dense))
    const baseShare = float(CLOUD_SUN_HDR_CEIL).div(peak)
    const solarScale = baseShare.mul(t).add(float(1).sub(baseShare).mul(solarTrans))
    const sunExcess = smoothstep(CLOUD_SUN_TRIGGER_LO, CLOUD_SUN_TRIGGER_HI, peak)
    scale.assign(mix(t, solarScale, sunExcess))
  })
  return scale
}, { bg: 'vec3', opacity: 'float', return: 'float' })

/**
 * Composite premultiplied volumetric `cloud` over HDR background `bg` with physical dense-cloud
 * solar-disc extinction (#699). Clear sky (`cloud.a === 0`), thin veils (`<= CLOUD_SUN_THIN`), and
 * ordinary daylight sky/terrain/aurora/stars (`peak <= CLOUD_SUN_TRIGGER_LO`) use exact linear `1 - cloud.a`.
 */
export const cloudCompositeHdr = Fn(([bg, cloud]: [N, N]) => {
  return bg.mul(cloudHdrBackgroundScale(bg, cloud.a)).add(cloud.rgb)
}, { bg: 'vec3', cloud: 'vec4', return: 'vec3' })

/** Thin clouds scatter enough diffuse light to blend into the sky at their edges.
 * Pass both colours in the same form, either straight or premultiplied. */
export function sierraCloudEdgeRadiance(light: N, diffuseSky: N, opacity: N, daylight: N): N {
  const edge = float(1).sub(smoothstep(0.14, 0.60, opacity))
  return mix(light, max(light, diffuseSky.mul(0.98)), daylight.mul(edge))
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/** The glare a covered sun takes, before its reach: `seen` is the disc as the depth alone sees it, never through cloud (#792). */
export const coveredSunGlare = (glare: N, seen: N, inAir: N): N => glare.mul(float(1).sub(seen)).mul(inAir)
/**
 * What a covered sun leaves of a sky pixel's light (#823). `glareKept` is what the lost glare leaves and
 * `shadeKept` what the ridge's shade leaves. Both read the same covered sun, so the stronger one counts
 * and they never multiply: together they stood a near black slab over a peak at dusk.
 */
export const coveredSunKept = (glareKept: N, shadeKept: N): N => min(glareKept, shadeKept)
/** CPU mirror of coveredSunKept. */
export const coveredSunKeptCpu = (glareKept: number, shadeKept: number): number => Math.min(glareKept, shadeKept)
/** Share of the ridge's shade that counts with `seen` of the sun's disc in view: whole in plain view, `covered` (post.shaftShadeCovered) with none of it. */
export function shaftShadeShareCpu(covered: number, seen: number): number {
  const c = Math.min(1, Math.max(0, Number.isFinite(covered) ? covered : 1))
  return c + (1 - c) * Math.min(1, Math.max(0, Number.isFinite(seen) ? seen : 0))
}

/**
 * How far one frame moves the glare's and the shade's reading of the disc toward what the probe sees now: `ease` seconds
 * to cover about two thirds of a change, the same at any frame rate. Slow to take hold (post.coveredSunEase),
 * quick to let go (post.coveredSunRelease), so a sun that comes out has its glow (#495). 1, at once, on a
 * `fresh` reading (a cut, or a probe that did not run last frame), so nothing eases in from an old view.
 */
export function coveredSunStep(dt: number, ease: number, fresh: boolean): number {
  if (fresh || !(ease > 1e-3) || !Number.isFinite(dt)) return 1
  return 1 - Math.exp(-Math.max(0, dt) / ease)
}

/**
 * The eased reading of the disc: last frame's (`was`) moved toward this frame's (`now`) by `step.x` as the sun
 * is covered and `step.y` as it comes out. A whole step, or a `was` that is not a number, takes `now` alone:
 * mix would carry a NaN from one bad frame into every later one.
 */
export const easedDiscSeen = (was: N, now: N, step: N): N => {
  const part = now.greaterThan(was).select(step.y, step.x)
  return part.lessThan(1).and(was.greaterThanEqual(0)).select(mix(was, now, part), now)
}

/** CPU mirror of cloudSolarExcessTrans. */
export function cloudSolarExcessTransCpu(opacity: number): number {
  const a = Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 0
  const t = 1 - a
  if (a <= CLOUD_SUN_THIN) return t
  const dense = smooth(CLOUD_SUN_THIN, CLOUD_SUN_SOLID, a)
  return t * Math.exp(-CLOUD_SUN_EXTINCTION * dense) * (1 - dense)
}

/** CPU mirror of the background multiplier inside cloudCompositeHdr. */
export function cloudHdrBackgroundScaleCpu(r: number, g: number, b: number, opacity: number): number {
  const a = Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 0
  const t = 1 - a
  const peak = Math.max(Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0)
  if (!(a > CLOUD_SUN_THIN) || !(peak > CLOUD_SUN_TRIGGER_LO)) return t
  const solarTrans = cloudSolarExcessTransCpu(a)
  const baseShare = CLOUD_SUN_HDR_CEIL / peak
  const solarScale = baseShare * t + (1 - baseShare) * solarTrans
  const sunExcess = smooth(CLOUD_SUN_TRIGGER_LO, CLOUD_SUN_TRIGGER_HI, peak)
  return t + (solarScale - t) * sunExcess
}

/** Smooth quadratic visibility weight for optical lens flare behind diffusing cloud edges (#699). */
export function cloudFlareVisibilityCpu(seenSun: number): number {
  const s = Number.isFinite(seenSun) ? Math.min(1, Math.max(0, seenSun)) : 0
  return s * s
}

/**
 * CPU mirror of the backlit thick-core scattering attenuation in cloudStrata.ts (#699).
 * Returns extra multipliers on single forward/silver scatter and multiple-scattered direct light.
 */
export function cloudBacklitCoreOcclusionCpu(tau: number, cosSun: number): { single: number; multi: number } {
  const t = Number.isFinite(tau) ? Math.max(0, tau) : 0
  const bk = Number.isFinite(cosSun) ? smooth(0.45, 0.94, cosSun) : 0
  if (!(bk > 0.001)) return { single: 1, multi: 1 }
  const single = Math.exp(-t * bk * 2.6)
  const coreOcc = smooth(0.25, 1.3, t) * bk
  const multi = 1 - coreOcc * 0.78
  return { single, multi }
}

/** CPU mirror of sunProbeCloudOpen. */
export function sunProbeCloudOpenCpu(opacity: number, thin: number, solid: number): number {
  return Number.isFinite(opacity) ? 1 - smooth(thin, solid, opacity) : 1
}

/**
 * CPU mirror of the probe's reading: the share of the disc seen, from the depth taps' openness
 * (each 0 for something in front, 1 for sky) and the cloud's openness at the sun.
 */
export function sunSeenCpu(depthOpen: readonly number[], cloudOpen: number): number {
  if (!depthOpen.length) return 0
  let sum = 0
  for (const v of depthOpen) sum += Math.min(1, Math.max(0, v))
  return (sum / depthOpen.length) * Math.min(1, Math.max(0, cloudOpen))
}

/**
 * CPU mirror of the glare in the composite: the multiplier on a sky pixel `distance` screen heights
 * from the sun, with glare strength `glare` (post.sunGlare times the air and fades) and reach
 * `reach` (post.sunGlareReach), never taking more than 90%.
 */
export function sunGlareFactorCpu(glare: number, seen: number, distance: number, reach: number): number {
  const weight = Math.min(0.9, Math.max(0, glare * (1 - seen)))
  return 1 - weight * Math.exp(-distance / Math.max(1e-4, reach))
}
