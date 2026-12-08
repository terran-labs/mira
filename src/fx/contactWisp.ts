/**
 * The gas a vehicle stirs up where it sits in lava (issue 263). The owner, 3 December 2026: the
 * flames round a submerged vehicle looked comically terrible; the subtle swirling gases across
 * the lava's surface are liked, and the particles near a vehicle should be equally subtle.
 *
 * So this is the surface gas itself: the same wisp (material.ts flameWisp and wispOutput, under
 * the same fire look) that LavaAmbient draws over open lava, on the vehicle's own particle
 * batch. One thin layer of glowing gas per particle, carrying little light and hiding almost
 * nothing, rooted on the surface and fading out upward. It replaced a nearly solid teardrop
 * that was born yellow white and flew up the bodywork.
 *
 * The batch's quad is square and turns to the camera. The wisp is drawn inside the middle of
 * it, clear of the batch's round mask: its root on a line below the centre and its top as far
 * above that as lava.contactGasHeight and lava.flameHeight say. Both are uniforms, so tuning
 * them builds no shader.
 */
import type { Node } from 'three/webgpu'
import { Fn, If, float, renderGroup, uniform, vec2, vec4 } from 'three/tsl'
import { fireBody, type Sprite } from '../vehicles/effects/sprites'
import { flameWisp, wispOutput } from './material'
import { contactGasHeight, flameHeight, flameTurbulence } from './params'

/** Share of the quad's half width the wisp spans, inside the batch's round mask. */
export const WISP_SPAN = 0.7
/** Where the wisp's root sits on the quad, -1 (bottom edge) to 1. */
export const WISP_ROOT = -0.6
/** The tallest a wisp may stand in the quad, in half heights: its top stays inside the mask. */
const WISP_TOP = 1.3

/** Quad size, metres, for a wisp `width` metres across. */
export const wispQuad = (width: number): number => width / WISP_SPAN
/** How far above the lava the quad's centre sits so the wisp's root is `sink` metres under it. */
export const wispCentre = (quad: number, sink = 0.12): number => -WISP_ROOT * quad * 0.5 - sink

// TSL nodes are dynamically typed; sprites.ts uses the same alias.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any

const hermite = (x: N, lo: number, invSpan: number): Node<'float'> => {
  const s = (lo === 0 ? x : x.sub(lo)).mul(invSpan).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}
const invHermite = (x: N, hi: number, invSpan: number): Node<'float'> => {
  const s = float(hi).sub(x).mul(invSpan).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}
let shared: { turbulence: N; invRise: N } | null = null
const live = (read: () => number): N => (uniform(read()) as unknown as { setGroup(g: unknown): { onRenderUpdate(f: () => number): N } }).setGroup(renderGroup).onRenderUpdate(read)

export const contactWispSprite: Sprite = (p, seed, age, _octaves, life = float(0)) => {
  shared ??= {
    turbulence: live(() => flameTurbulence.value),
    // Reciprocal of height over width, as a share of the quad: 1 metre of height on a quad `wispQuad(w)` across.
    invRise: live(() => 1 / Math.min(WISP_TOP, Math.max(0.15, 2 * WISP_SPAN * contactGasHeight.value * flameHeight.value))),
  }
  const q = vec2(p.x.mul(1 / WISP_SPAN), p.y.sub(WISP_ROOT).mul(shared.invRise))
  // Skip multi-octave flameWisp FBM and 5-stop wispOutput outside the wisp vertical/horizontal envelope.
  const out = Fn(() => {
    const res = vec4(0, 0, 0, 0).toVar()
    const qv = q.toVar()
    const qy = qv.y
    If(qy.greaterThan(0).and(qy.lessThan(1)).and(qv.x.abs().lessThan(1.3)), () => {
      // Nothing above the wisp's top or below its root: the envelope is zero there already, and this
      // keeps the noise outside it from leaking through the haze. (0.04 < 0.5 => skip Hermite across middle 92% of height).
      const qyEdge = qy.min(float(1).sub(qy)).toVar()
      const inside = float(1).toVar()
      If(qyEdge.lessThan(0.04), () => { inside.assign(hermite(qyEdge, 0, 25)) })
      // It swells in [0, 0.25] and sinks back [0.55, 1.0]: non-overlapping ranges skip both Hermites across middle 30%.
      const breath = float(1).toVar()
      If(life.lessThan(0.25), () => { breath.assign(hermite(life, 0, 4)) })
        .ElseIf(life.greaterThan(0.55), () => { breath.assign(invHermite(life, 1, 1 / 0.45)) })
      const str = breath.mul(inside).toVar()
      // Skip multi-octave flameWisp FBM and wispOutput whenever combined strength is below wispOutput's 0.001 gate.
      If(str.greaterThan(0.001), () => {
        // The same climb rate as a wisp over open lava (LavaAmbient).
        const flow = age.mul(float(1.5).add(seed.x.mul(0.9))).add(seed.y.mul(17))
        const shape = flameWisp(qv, seed, flow, shared!.turbulence)
        const lit = wispOutput(shape, str, fireBody())
        res.assign(vec4(lit.rgb, lit.alpha))
      })
    })
    return res
  })().toVar()
  return { rgb: out.xyz, alpha: out.w }
}
