/**
 * Screen-space reflections on the water (#762, the owner's reference frame).
 *
 * The water already takes a copy of the frame's colour and depth as it stands when the water
 * draws (refraction.ts, core/midPassCopy.ts: one copy each a frame, shared by every reader). The
 * reflected ray, bent by the ripples, is marched through that depth: where it passes behind
 * something drawn above the water (a tree on the bank, a boulder, a peak, a cloud bank), that
 * pixel of the copy is what the water mirrors. Real crowns and rocks then reflect as themselves,
 * broken by the ripples, instead of as the sky or the shore landscape traced from the bed height
 * map (calmOptics.ts), which remain the fallback wherever the march finds nothing.
 *
 * No extra render pass: it only reads the copies refraction already makes, on WebGPU at Medium
 * and above (refraction.ts). Twelve steps growing from 1.5 m to 600 m with a per-pixel jitter
 * so the steps never read as bands, then four halvings of the first bracket. A hit counts only if
 * the scene point lies just behind the ray (within a thickness that grows with distance), above
 * the water's own height, and no nearer the camera than this pixel of water (a hull or the near
 * bank must not smear across the reflection). Its weight fades at the screen's edges, where the
 * ray turns back toward the camera, and toward the end of the march.
 */
import {
  Break, If, Loop, cameraProjectionMatrix, cameraProjectionMatrixInverse, cameraWorldMatrix, float, fract, getScreenPosition,
  getViewPosition, min, pow, screenCoordinate, smoothstep, vec2, vec4, dot,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Screen-space reflections on: 1, off: 0 (before and after comparisons, `?water.ssr=0`). */
export const waterSsr = defineParam<number>({
  id: 'water.ssr', label: 'Screen-space reflections', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

/** Steps of the march and its range, metres. */
export const SSR_STEPS = 12
const SSR_START = 1.5
const SSR_END = 600
const SSR_GROWTH = Math.pow(SSR_END / SSR_START, 1 / (SSR_STEPS - 1))
/** Halvings of the first bracket that holds a hit. */
const SSR_REFINE = 4
/** Depth 1 is the far plane: the sky behind everything, never a hit. */
const SKY_DEPTH = 1
/** Most a hit may lie in front of the ray, metres. */
const SSR_MAX_THICKNESS = 60
/**
 * Hits fade out with distance from the camera and with height over the water, so cloud banks and
 * far haze reflect through the sky fallback smoothly instead of as cut-outs, while a lake's
 * nearest peaks (a few hundred metres up, within a kilometre) still mirror.
 */
const FADE_DISTANCE: [number, number] = [700, 1100]
const FADE_HEIGHT: [number, number] = [450, 700]

/**
 * March the reflected ray `dir` (view space, unit) from `origin` (view space) through the copied
 * depth. Returns the copied colour where it hits and its confidence in w (0: nothing found).
 * `surfaceY` is the water surface's world height at this pixel.
 */
export function traceReflection(origin: N, dir: N, surfaceY: N, colour: N, depth: N): N {
  const out = vec4(0).toVar()
  // Interleaved gradient noise on the pixel grid: each pixel starts its march at its own phase.
  const ign = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))))
  const jitter = ign.mul(0.3).add(0.85).toVar()
  const found = float(0).toVar()
  const hitFade = float(1).toVar()
  const near = float(0).toVar()
  const far = float(0).toVar()
  const sceneAt = (t: N) => {
    const point = origin.add(dir.mul(t)).toVar()
    const uv = getScreenPosition(point, cameraProjectionMatrix).toVar()
    return { point, uv }
  }
  // Is the scene, along this sample's line of sight, just in front of the ray at t, by no more
  // than `slack`? The slack is the step that reached t: a ray stepping 20 m at a time must not
  // pass through a crown between two samples (the stipple of the first frames).
  const hitAt = (t: N, slack: N) => {
    const result = float(0).toVar()
    const { point, uv } = sceneAt(t)
    If(point.z.lessThan(-0.1).and(uv.x.greaterThan(0)).and(uv.x.lessThan(1)).and(uv.y.greaterThan(0)).and(uv.y.lessThan(1)), () => {
      const sampled = depth.sample(uv).level(float(0)).r.toVar()
      If(sampled.lessThan(SKY_DEPTH), () => {
        const scene = getViewPosition(uv, sampled, cameraProjectionMatrixInverse).toVar()
        const ahead = scene.z.sub(point.z)
        // Capped: at the far steps an uncapped slack (some 300 m) let a ray grazing the horizon
        // 'hit' any far pixel along its path, a hard-edged pale patch on the Archipelago sea.
        const thickness = slack.mul(1.25).add(0.6).min(SSR_MAX_THICKNESS)
        If(ahead.greaterThan(0).and(ahead.lessThan(thickness)).and(scene.z.lessThan(origin.z.add(0.5))), () => {
          const worldY = cameraWorldMatrix.mul(vec4(scene, 1)).y
          If(worldY.greaterThan(surfaceY.add(0.15)), () => {
            result.assign(1)
            hitFade.assign(float(1).sub(smoothstep(FADE_DISTANCE[0], FADE_DISTANCE[1], scene.length()))
              .mul(float(1).sub(smoothstep(FADE_HEIGHT[0], FADE_HEIGHT[1], worldY.sub(surfaceY)))))
          })
        })
      })
    })
    return result
  }
  // Loops, not unrolled steps: each step's projection and depth test is emitted once (the first,
  // unrolled version added 37 KB to the desktop water shader).
  const previous = float(0).toVar()
  Loop(SSR_STEPS, ({ i }: { i: N }) => {
    const t = float(SSR_START).mul(pow(float(SSR_GROWTH), float(i))).mul(jitter).toVar()
    If(hitAt(t, t.sub(previous)).greaterThan(0.5), () => {
      found.assign(1)
      near.assign(previous)
      far.assign(t)
      Break()
    })
    previous.assign(t)
  })
  If(found.greaterThan(0.5), () => {
    Loop(SSR_REFINE, () => {
      const mid = near.add(far).mul(0.5).toVar()
      If(hitAt(mid, far.sub(near)).greaterThan(0.5), () => { far.assign(mid) }).Else(() => { near.assign(mid) })
    })
    const { uv } = sceneAt(far)
    const edge = min(min(uv.x, uv.y), min(uv.x.oneMinus(), uv.y.oneMinus()))
    // A ray turning back toward the camera leaves the screen through what is in front of it.
    const away = smoothstep(0.05, -0.25, dir.z)
    const reach = float(1).sub(smoothstep(SSR_END * 0.45, SSR_END, far))
    const confidence = smoothstep(0, 0.07, edge).mul(away).mul(reach).mul(hitFade)
    out.assign(vec4(colour.sample(uv).level(float(0)).rgb, confidence))
  })
  return out
}
