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
 * and above (refraction.ts). Twelve steps growing from 1.5 m to 600 m. A hit counts only if the
 * scene point lies just in front of the ray (within a thickness that grows with distance), above the
 * water's own height, and no nearer the camera than this pixel of water (a hull or the near bank
 * must not smear across the reflection). Its weight fades at the screen's edges, where the ray turns
 * back toward the camera, and toward the end of the march.
 *
 * A step is several metres long where a low bank stands, and a rising ray could pass over the bank
 * between two of them. So a step first looks where the ray comes to the depth of the last thing it
 * saw, which is the hit itself on a wall or a steep bank; a gap between needles does not make it
 * forget the tree. And where one step sees only what lies under the water and the next is over it
 * already, the bank's foot is between the two: two halvings find it, and the ray looks there. Only
 * what is found by a step's own length is closed in on by four halvings.
 *
 * Every pixel takes the same steps. They once began at a phase of their own in each pixel, to hide
 * bands where rays passed over the bank; that broke the edge of every reflection into single pixels,
 * strings of white dots beside low ice, and the sharpening drew a ring round each (#1235).
 */
import {
  Break, If, Loop, cameraProjectionMatrix, cameraProjectionMatrixInverse, cameraWorldMatrix, float, getScreenPosition,
  getViewPosition, min, pow, select, smoothstep, vec4,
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
/** Halvings to the foot of a bank that one step passed on the screen. */
const SSR_FOOT = 2
/** Depth 1 is the far plane: the sky behind everything, never a hit. */
const SKY_DEPTH = 1
/** Share of a step the ray goes past the depth of the thing it saw, so that it is behind it and not level with it. */
const SSR_PAST = 0.01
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
  const found = float(0).toVar()
  const near = float(0).toVar()
  const far = float(0).toVar()
  const uvAt = (t: N) => getScreenPosition(origin.add(dir.mul(t)), cameraProjectionMatrix)
  // The scene on the line of sight through the ray at t: how far in front of the ray it is (x, below
  // zero while it is still beyond it), its view depth (y), its height over the water (z) and its
  // distance from the camera (w). Nothing there, or off the screen: beyond the ray and under the water.
  const lookAt = (t: N) => {
    const seen = vec4(-1, 0, -1, 0).toVar()
    const point = origin.add(dir.mul(t)).toVar()
    const uv = getScreenPosition(point, cameraProjectionMatrix).toVar()
    If(point.z.lessThan(-0.1).and(uv.x.greaterThan(0)).and(uv.x.lessThan(1)).and(uv.y.greaterThan(0)).and(uv.y.lessThan(1)), () => {
      const sampled = depth.sample(uv).level(float(0)).r.toVar()
      If(sampled.lessThan(SKY_DEPTH), () => {
        const scene = getViewPosition(uv, sampled, cameraProjectionMatrixInverse).toVar()
        seen.assign(vec4(scene.z.sub(point.z), scene.z, cameraWorldMatrix.mul(vec4(scene, 1)).y.sub(surfaceY), scene.length()))
      })
    })
    return seen
  }
  // Is what was seen just in front of the ray, by no more than `slack`? The slack is the step that
  // reached it: a ray stepping 20 m at a time must not pass through a crown between two samples (the
  // stipple of the first frames).
  // Capped: at the far steps an uncapped slack (some 300 m) let a ray grazing the horizon
  // 'hit' any far pixel along its path, a hard-edged pale patch on the Archipelago sea.
  const isHit = (seen: N, slack: N) => seen.x.greaterThan(0)
    .and(seen.x.lessThan(slack.mul(1.25).add(0.6).min(SSR_MAX_THICKNESS)))
    .and(seen.y.lessThan(origin.z.add(0.5)))
    .and(seen.z.greaterThan(0.15))
  // Loops, not unrolled steps: each step's projection and depth test is emitted once (the first,
  // unrolled version added 37 KB to the desktop water shader).
  const previous = float(0).toVar()
  // The last thing seen over the water, and whether the step before saw only what lies under it.
  const last = vec4(-1, 0, -1, 0).toVar()
  const low = float(1).toVar()
  const hit = vec4(0).toVar()
  const over = (seen: N) => seen.w.greaterThan(0).and(seen.z.greaterThan(0))
  const under = (seen: N) => seen.w.greaterThan(0).and(seen.z.lessThanEqual(0))
  // Is the thing seen the hit itself, where the ray at t comes to its depth?
  const strike = (seen: N, t: N, slack: N, struck: () => void) => If(isHit(seen, slack), () => {
    found.assign(1)
    hit.assign(seen)
    near.assign(t)
    far.assign(t)
    struck()
  })
  Loop(SSR_STEPS, ({ i }: { i: N }) => {
    const t = float(SSR_START).mul(pow(float(SSR_GROWTH), float(i))).toVar()
    // The last thing seen, still ahead of the ray: does the ray come to it on this step?
    If(last.x.lessThan(0).and(last.z.greaterThan(0)), () => {
      const level = last.y.sub(origin.z).div(dir.z.min(-1e-4)).toVar()
      If(level.greaterThan(previous).and(level.lessThan(t)), () => {
        const past = t.sub(previous).mul(SSR_PAST).toVar()
        const there = level.add(past).min(t).toVar()
        last.assign(lookAt(there))
        strike(last, there, past, () => { Break() })
        previous.assign(there)
      })
    })
    const now = lookAt(t)
    If(isHit(now, t.sub(previous)), () => {
      found.assign(1)
      hit.assign(now)
      near.assign(previous)
      far.assign(t)
      Break()
    })
    // From under the water's height to over it in one step: the foot of what stands there is between.
    If(low.greaterThan(0.5).and(under(now).not()), () => {
      const below = previous.toVar(), above = t.toVar(), foot = vec4(-1, 0, -1, 0).toVar(), at = float(0).toVar()
      Loop({ start: 0, end: SSR_FOOT, name: 'halving' } as never, () => {
        const mid = below.add(above).mul(0.5).toVar()
        const seen = lookAt(mid)
        If(under(seen), () => { below.assign(mid) }).Else(() => {
          above.assign(mid)
          If(over(seen), () => { foot.assign(seen); at.assign(mid) })
        })
      })
      If(over(foot), () => {
        const slack = t.sub(previous).toVar()
        strike(foot, at, slack, () => { Break() })
        const level = foot.y.sub(origin.z).div(dir.z.min(-1e-4)).toVar()
        If(foot.x.lessThan(0).and(level.lessThan(t)), () => {
          const past = slack.mul(SSR_PAST).toVar()
          const there = level.add(past).min(t).toVar()
          const seen = lookAt(there)
          strike(seen, there, past, () => { Break() })
        }).ElseIf(over(now).not(), () => { now.assign(foot) })
      })
    })
    low.assign(select(under(now), float(1), float(0)))
    If(over(now), () => { last.assign(now) })
    previous.assign(t)
  })
  If(found.greaterThan(0.5), () => {
    If(near.lessThan(far), () => {
      Loop(SSR_REFINE, () => {
        const mid = near.add(far).mul(0.5).toVar()
        const seen = lookAt(mid)
        If(isHit(seen, far.sub(near)), () => { far.assign(mid); hit.assign(seen) }).Else(() => { near.assign(mid) })
      })
    })
    const hitFade = float(1).sub(smoothstep(FADE_DISTANCE[0], FADE_DISTANCE[1], hit.w))
      .mul(float(1).sub(smoothstep(FADE_HEIGHT[0], FADE_HEIGHT[1], hit.z)))
    const uv = uvAt(far).toVar()
    const edge = min(min(uv.x, uv.y), min(uv.x.oneMinus(), uv.y.oneMinus()))
    // A ray turning back toward the camera leaves the screen through what is in front of it.
    const away = smoothstep(0.05, -0.25, dir.z)
    const reach = float(1).sub(smoothstep(SSR_END * 0.45, SSR_END, far))
    const confidence = smoothstep(0, 0.07, edge).mul(away).mul(reach).mul(hitFade)
    out.assign(vec4(colour.sample(uv).level(float(0)).rgb, confidence))
  })
  return out
}
