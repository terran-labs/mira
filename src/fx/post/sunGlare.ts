/**
 * How the sun glare and the lens flare read cloud over the sun's disc (issue 495).
 *
 * The glare darkens the frame round a sun whose disc is covered, by the share of the disc the
 * probe does not see (PostChain.ts sunSeen, post.sunGlare). The probe reads depth over the disc
 * and the cloud at the sun. It must read the cloud by how covered the disc looks: thin cloud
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
import { float, smoothstep } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Openness of the sun's disc behind cloud of this opacity: 1 up to `thin`, 0 from `solid`, smooth between. */
export function sunProbeCloudOpen(opacity: N, thin: number, solid: number): N {
  return float(1).sub(smoothstep(thin, solid, opacity))
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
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
