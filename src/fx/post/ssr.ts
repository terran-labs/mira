/**
 * Screen-space reflections on the sea and sea ice (issue 432 stage 2, post.ssr).
 *
 * The sea reflected only the sky's capture: no cliff, peak or island stood in the water under
 * it. This pass marches each sea pixel's mirrored sight line through the frame the scene pass
 * has already drawn, and where it meets something on screen, that is what the water shows.
 *
 * What is true and what is chosen:
 *  - The water writes no depth (it is transparent), so the post chain cannot read where it is.
 *    The sea is found by geometry: it is the sphere curve.ts draws, centred under the camera
 *    (a plane on a flat world). A pixel is sea when its sight line meets that sphere in front
 *    of whatever the depth buffer holds there (the bed under the water), or, on a frozen sea,
 *    at it (the ice is opaque and lies on the sea).
 *  - So it is the sea and sea ice only. Lakes, pools, rivers, wet shores and glossy ground are
 *    not in it: the post chain has no mask or roughness for them.
 *  - The mirror is the calm sea's: the sphere's own normal, not each wave's. Rough water would
 *    scatter a mirror image, so the reflection thins as the weather rises.
 *  - Mixed toward the hit by Schlick's Fresnel, lifted (SSR_HIT_POWER, a grade): at a grazing
 *    view the water takes the hit whole; looking down it is nearly all the bed and takes little.
 *  - A mirrored line that leaves the screen, or passes behind something thinner than it can
 *    tell, shows nothing, and the water keeps the sky it had. Faded at the screen's edge and
 *    toward the end of its reach, so nothing pops.
 *  - Half resolution, one sample of jitter, no history: the blur of the upsample is its filter.
 *
 * Plain numbers first (the tests hold them), then the same sums as shader nodes.
 */
import * as THREE from 'three/webgpu'
import { Break, Fn, If, Loop, abs, clamp, dot, float, fract, getScreenPosition, getViewPosition, length, max, mix, reflect, rtt, screenCoordinate, sqrt, uv, vec2, vec3, vec4 } from 'three/tsl'

type N = any // TSL node

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const ease = (lo: number, hi: number, x: number) => { const t = clamp01((x - lo) / (hi - lo)); return t * t * (3 - 2 * t) }

/** Water's reflectance looking straight down (Schlick's F0 for an index of 1.33). */
export const SSR_F0 = 0.02
/**
 * Grading, not physics: a hit's share is Fresnel's raised to this power. On a planet 770 m in
 * radius the sea in view is a disc some 70 m across, and a cliff's top mirrors only at steep
 * angles where water reflects a twentieth: by Fresnel alone the sea took the coast's pale foot
 * and nothing one could recognise (Chrome, 8 December 2026). Only where the line has hit land:
 * the sky's reflection is the water material's own and is not touched.
 */
export const SSR_HIT_POWER = 0.6
/** The power for a lift setting (post.ssrLift, 0 to 1): 1 at 0, which is Fresnel's own; SSR_HIT_POWER at the default 0.5; 0.2 at 1. */
export const ssrHitPower = (lift: number): number => 1 - (1 - SSR_HIT_POWER) * 2 * Math.min(1, Math.max(0, Number.isFinite(lift) ? lift : 0.5))
/** On a frozen sea the ice is the sea: a pixel is ice when what was drawn lies this near the sea along the sight line, as a share of the distance, and no more than this share. */
export const SSR_ICE_SLACK = 0.3, SSR_ICE_SLACK_MOST = 0.12
/** A hit this near the screen's edge (as a share of the screen) has faded to nothing; whole from twice that in. */
export const SSR_EDGE = 0.06
/** The reflection fades over the last quarter of a mirrored line's reach. */
export const SSR_REACH_FADE = 0.75
/**
 * The reach of a mirrored line, metres: twice the distance to the water plus this, within these
 * bounds. Long: water near the camera mirrors a cliff hundreds of metres off (at 120 m the line
 * reached only the beach, Chrome, 8 December 2026).
 */
export const SSR_REACH: readonly [number, number, number] = [500, 500, 2500]
/** A step counts as a hit when the line is behind the scene by less than this: metres, plus this many times the step just taken. */
export const SSR_THICKNESS: readonly [number, number] = [1.5, 1.6]
/** Halvings that close in on the surface between the last clear step and the first behind it. */
export const SSR_REFINE = 4
/** How much of the mirror is left in the roughest weather (storminess 1). */
export const SSR_STORM_LEAST = 0.35
/** The camera must be this far above the sea, metres, for the pass to run. */
export const SSR_MIN_HEIGHT = 0.3

/** Schlick's Fresnel for water: the share reflected at a cosine between the sight line and the surface's normal. */
export function ssrFresnel(cosine: number): number {
  const c = 1 - clamp01(Number.isFinite(cosine) ? cosine : 1)
  return SSR_F0 + (1 - SSR_F0) * c * c * c * c * c
}
/** The share of a hit the sea shows at that cosine: Fresnel, lifted (SSR_HIT_POWER). */
export const ssrHitShare = (cosine: number, lift = 0.5): number => Math.pow(ssrFresnel(cosine), ssrHitPower(lift))
/** How much of a hit at a screen place (0 to 1 each way) is kept: none at the edge, all of it inside. */
export function ssrEdgeFade(x: number, y: number): number {
  if (!Number.isFinite(x + y)) return 0
  return ease(SSR_EDGE, SSR_EDGE * 2, Math.min(x, 1 - x, y, 1 - y))
}
/** How much of a hit `share` of the way along the line's reach is kept. */
export const ssrReachFade = (share: number): number => 1 - ease(SSR_REACH_FADE, 1, Number.isFinite(share) ? share : 1)
/** The mirror's strength in the weather: whole when calm, SSR_STORM_LEAST in a gale. */
export const ssrCalm = (storminess: number): number => 1 - (1 - SSR_STORM_LEAST) * clamp01(Number.isFinite(storminess) ? storminess : 0)
/** How far a mirrored line is marched from water `distance` metres away. */
export const ssrReach = (distance: number): number => Math.min(SSR_REACH[2], Math.max(SSR_REACH[1], (Number.isFinite(distance) ? distance : 0) * 2 + SSR_REACH[0]))
/** Where step `i` of `steps` stands along the reach, as a share: close together near the water, where a reflection's foot is. */
export const ssrStepShare = (i: number, steps: number, jitter: number): number => { const f = (i + clamp01(jitter)) / Math.max(1, steps); return f * f }

/**
 * Where a sight line from a camera `height` metres above the sea, pointing `dirY` up (the
 * direction's vertical part, a unit vector's), meets the sea: metres along it, or -1 if it
 * does not. `radius` is the drawn planet's (0 or less for a flat world).
 */
export function seaHit(height: number, dirY: number, radius: number): number {
  if (!Number.isFinite(height + dirY + radius) || !(height > 0)) return -1
  if (!(radius > 1)) return dirY < -1e-4 ? -height / dirY : -1
  // The sea is a sphere of the planet's radius whose top is `height` below the camera.
  const k = height + radius, b = k * dirY
  const disc = b * b - height * (height + 2 * radius)
  if (!(disc > 0) || !(b < 0)) return -1
  return -b - Math.sqrt(disc)
}
/** The sea's upward normal where that line meets it: (across, up), across along the line's level part. */
export function seaNormal(height: number, dirY: number, radius: number, distance: number): [number, number] {
  if (!(radius > 1)) return [0, 1]
  const across = Math.sqrt(Math.max(0, 1 - dirY * dirY)) * distance, up = height + radius + dirY * distance
  const l = Math.hypot(across, up) || 1
  return [across / l, up / l]
}
/** Whether a pixel is sea: its sight line meets the sea at `sea` metres, and the depth buffer holds something at `scene` metres. */
export function isSeaPixel(sea: number, scene: number, frozen: boolean, height = 10): boolean {
  if (!(sea > 0.5) || !Number.isFinite(scene)) return false
  // Water: the bed (or nothing) lies beyond the surface.
  if (!frozen) return scene > sea * 1.002 + 0.15
  // Ice: the surface is what was drawn. At a grazing view a few centimetres between the ice and the
  // sea's level are metres along the sight line, the more the lower the camera: the slack grows as it drops.
  return Math.abs(scene - sea) < sea * Math.min(SSR_ICE_SLACK_MOST, SSR_ICE_SLACK / Math.max(height, 0.1)) + 0.4
}
/** How much the pass runs at all this frame: the setting, a water (or frozen) sea, the lens in air, the camera above the sea. */
export function ssrAmount(on: boolean, lava: boolean, inLiquid: number, height: number, storminess: number): number {
  if (!on || lava || !Number.isFinite(height + inLiquid)) return 0
  return ease(SSR_MIN_HEIGHT, SSR_MIN_HEIGHT * 3, height) * (1 - clamp01(inLiquid)) * ssrCalm(storminess)
}

// Shader nodes -----------------------------------------------------------------------------------

export interface SsrUniforms {
  projInv: N; proj: N; camWorld: N; camView: N; camPos: N
  /** (sea level, the drawn planet's radius or 0 when flat, 1 on a frozen sea, how much the pass runs). */
  ssr: N
  /** The power a hit's Fresnel share is raised to (ssrHitPower of post.ssrLift). */
  ssrPower: N
}

/** The sea under a pixel: (metres to it along the sight line or -1, 1 if the pixel is sea) and the line's unit direction in view space. */
function seaUnder(p: N, depth: N, u: SsrUniforms): { at: N; view: N; world: N } {
  const scene = getViewPosition(p, depth.sample(p).level(float(0)).r, u.projInv).toVar()
  const sceneDist = length(scene).toVar()
  const view = scene.div(max(sceneDist, 1e-4)).toVar()
  const world = u.camWorld.mul(vec4(view, 0)).xyz.toVar()
  const at = Fn(() => {
    const out = vec2(-1, 0).toVar()
    const height = u.camPos.y.sub(u.ssr.x).toVar()
    If(height.greaterThan(0), () => {
      const t = float(-1).toVar()
      If(u.ssr.y.greaterThan(1), () => {
        const k = height.add(u.ssr.y).toVar(), b = k.mul(world.y).toVar()
        const disc = b.mul(b).sub(height.mul(height.add(u.ssr.y.mul(2)))).toVar()
        If(disc.greaterThan(0).and(b.lessThan(0)), () => { t.assign(b.negate().sub(sqrt(disc))) })
      }).Else(() => {
        If(world.y.lessThan(-1e-4), () => { t.assign(height.negate().div(world.y)) })
      })
      If(t.greaterThan(0.5), () => {
        const water = sceneDist.greaterThan(t.mul(1.002).add(0.15))
        const ice = u.ssr.z.greaterThan(0.5).and(abs(sceneDist.sub(t)).lessThan(t.mul(float(SSR_ICE_SLACK).div(max(height, 0.1)).min(SSR_ICE_SLACK_MOST)).add(0.4)))
        out.assign(vec2(t, water.or(ice).select(1, 0)))
      })
    })
    return out
  })().toVar()
  return { at, view, world }
}

/**
 * The reflection pass: a half resolution target of (what the sea reflects there times its
 * share, the share), and `apply`, which mixes it into the frame. `color` and `depth` are the scene
 * pass's own textures; `steps` is the level's (PRESET_TABLE post.ssrSteps).
 */
export function seaReflections(color: N, depth: N, u: SsrUniforms, steps: number): { target: N; apply: (hdr: N) => N } {
  const march = Fn(() => {
    const out = vec4(0).toVar()
    If(u.ssr.w.greaterThan(0.001), () => {
      const p = uv()
      const sea = seaUnder(p, depth, u)
      If(sea.at.y.greaterThan(0.5), () => {
        const t = sea.at.x
        const height = u.camPos.y.sub(u.ssr.x)
        // The sea's normal: the sphere's own, straight up on a flat world.
        const normal = vec3(0, 1, 0).toVar()
        If(u.ssr.y.greaterThan(1), () => { normal.assign(vec3(sea.world.x.mul(t), height.add(u.ssr.y).add(sea.world.y.mul(t)), sea.world.z.mul(t)).normalize()) })
        const c = float(1).sub(dot(sea.world.negate(), normal).clamp()).toVar()
        const c2 = c.mul(c).toVar()
        const weight = float(SSR_F0).add(c2.mul(c2).mul(c).mul(1 - SSR_F0)).pow(u.ssrPower).mul(u.ssr.w).toVar()
        If(weight.greaterThan(0.01), () => {
          const from = sea.view.mul(t).toVar()
          const along = u.camView.mul(vec4(reflect(sea.world, normal), 0)).xyz.toVar()
          const reach = clamp(t.mul(2).add(SSR_REACH[0]), SSR_REACH[1], SSR_REACH[2]).toVar()
          // Interleaved gradient noise: each pixel starts its steps a little differently, so the gaps between steps do not line up.
          const jitter = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189)).toVar()
          const hit = vec3(0, 0, -1).toVar()
          // Where the line stood a step ago, and where it found itself behind the scene: the surface lies between.
          const before = float(0).toVar(), found = float(-1).toVar()
          const behindAt = (s: N): N => {
            const q = from.add(along.mul(s)).toVar()
            const at = getScreenPosition(q, u.proj).toVar()
            return vec3(at, getViewPosition(at, depth.sample(at).level(float(0)).r, u.projInv).z.sub(q.z))
          }
          Loop(steps, ({ i }: N) => {
            const f = float(i).add(jitter).mul(1 / steps).toVar()
            const s = reach.mul(f).mul(f).toVar()
            const q = from.add(along.mul(s)).toVar()
            // Behind the camera: nothing there to show.
            If(q.z.greaterThan(-0.1), () => { Break() })
            const at = getScreenPosition(q, u.proj).toVar()
            If(at.x.lessThan(0).or(at.x.greaterThan(1)).or(at.y.lessThan(0)).or(at.y.greaterThan(1)), () => { Break() })
            const behind = getViewPosition(at, depth.sample(at).level(float(0)).r, u.projInv).z.sub(q.z).toVar()
            // Land is solid: a step that ends inside it has crossed its face, however deep. Past a step and a
            // little more it is something thin the line has passed behind (a mast, a far ridge), and no hit.
            If(behind.greaterThan(0).and(behind.lessThan(s.sub(before).mul(SSR_THICKNESS[1]).add(SSR_THICKNESS[0]))), () => {
              found.assign(s)
              Break()
            })
            before.assign(s)
          })
          If(found.greaterThan(0), () => {
            // Close in on the face between the last clear step and the first one behind it.
            const lo = before.toVar(), hi = found.toVar()
            Loop(SSR_REFINE, () => {
              const mid = lo.add(hi).mul(0.5).toVar()
              If(behindAt(mid).z.greaterThan(0), () => { hi.assign(mid) }).Else(() => { lo.assign(mid) })
            })
            const end = behindAt(hi).toVar()
            const share = hi.div(reach)
            hit.assign(vec3(end.xy, share))
          })
          If(hit.z.greaterThanEqual(0), () => {
            const edgeT = clamp(hit.x.min(float(1).sub(hit.x)).min(hit.y).min(float(1).sub(hit.y)).sub(SSR_EDGE).mul(1 / SSR_EDGE), 0, 1).toVar()
            const reachT = clamp(hit.z.sub(SSR_REACH_FADE).mul(1 / (1 - SSR_REACH_FADE)), 0, 1).toVar()
            const keep = edgeT.mul(edgeT).mul(float(3).sub(edgeT.mul(2))).mul(float(1).sub(reachT.mul(reachT).mul(float(3).sub(reachT.mul(2)))))
            // Colour times its share: the upsample then blends a hit with its empty neighbours without darkening the edge.
            const share = weight.mul(keep).clamp().toVar()
            out.assign(vec4(color.sample(hit.xy).level(float(0)).rgb.mul(share), share))
          })
        })
      })
    })
    return out
  })
  const target: N = rtt(march(), null, null, { resolutionScale: 0.5, type: THREE.HalfFloatType })
  target.renderTarget!.texture.name = 'Sea reflections, colour and share'
  const apply = Fn(([inHdr]: [N]) => {
    const out = vec3(inHdr).toVar()
    If(u.ssr.w.greaterThan(0.001), () => {
      const p = uv()
      const got = target.sample(p).toVar()
      If(got.a.greaterThan(0.003), () => {
        // The half resolution target bleeds a little over a hull or a rock at the water's edge: only the sea takes it.
        const sea = seaUnder(p, depth, u)
        If(sea.at.y.greaterThan(0.5), () => { out.assign(out.mul(float(1).sub(got.a.clamp())).add(got.rgb)) })
      })
    })
    return out
  })
  return { target, apply }
}
