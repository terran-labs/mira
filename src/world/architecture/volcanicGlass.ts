/**
 * The finish of a blade of volcanic glass (#542): the Shard Crown's nine.
 *
 * They wore the satin trim of the railings, weathering and all, and read as dark planks. Obsidian is nearly black and has
 * no grain, so all there is to see of it is what it reflects. Struck, it breaks in flakes, and each leaves a shallow bowl
 * with ripples round the point of the blow. Where two bowls meet there is a ridge. That is what is bent into the normal
 * here: every scar holds its own patch of sky, and hands it to the next as you drive past.
 *
 * The scars lie in the base's own space, so a blade needs no data for them and wears the same ones at every level of detail.
 * No texture, material, draw or vertex is added. A fragment that is not glass pays a comparison and two derivatives.
 */
import { Fn, If, float, fract, max, modelViewMatrix, normalView, positionLocal, sin, smoothstep, vec3, vec4 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Throwaway: which look to show. */
const LOOK = Number(new URLSearchParams(globalThis.location?.search ?? '').get('glass') ?? 2)
/** A highlight must be wider than a scar tips the face, or it goes on and off from ripple to ripple. */
export const VOLCANIC_GLASS_SURFACE: readonly [number, number, number, number] = LOOK === 1 ? [0.24, 0, 0, 0] : LOOK === 3 ? [0.29, 0.92, 0, 0] : [0.24, 0.92, 0, 0]
/** What it reflects, seen straight on, linear. */
export const VOLCANIC_GLASS_TINT: readonly [number, number, number] | null = LOOK === 1 ? null : LOOK === 3 ? [0.2, 0.185, 0.225] : [0.125, 0.115, 0.145]
export const VOLCANIC_GLASS_BODY = 0.6
export const VOLCANIC_GLASS_SCARRED = LOOK !== 4

/** Metres from one blow to the next, across and up a blade. */
const APART = [6.5, 11, 6.5] as const
/** How hard a bowl curves, 1/m, and its ripples: [m from one to the next, how far it tips the face]. */
const BOWL = LOOK === 3 ? 1 / 32 : 1 / 52, RIPPLE = [1.5, 0.022] as const

/** The view space normal, scarred where `glass` (a bool node) is true. */
export const volcanicGlassNormal = (glass: N): N => Fn(() => {
  const p = positionLocal
  // Read outside the branch: a derivative inside one is undefined.
  const span = max(p.dFdx().length(), p.dFdy().length()).toVar()
  const n = (normalView as N).toVar()
  If(glass, () => {
    const at = p.div(vec3(...APART)).toVar(), low = at.floor().toVar()
    // The nearest blow, how hard it was, and how much farther off the next one is.
    const from = vec4(0, 0, 0, 1e4).toVar(), next = float(1e4).toVar()
    for (let i = 0; i < 8; i++) {
      const cell = low.add(vec3(i & 1, i >> 1 & 1, i >> 2))
      const luck = fract(sin(vec3(cell.dot(vec3(127.1, 311.7, 74.7)), cell.dot(vec3(269.5, 183.3, 246.1)), cell.dot(vec3(113.5, 271.9, 124.6)))).mul(43758.5453)).toVar()
      const off = at.sub(cell).add(luck.sub(0.5).mul(0.6)).mul(vec3(...APART)).toVar(), far = off.length().toVar()
      If(far.lessThan(from.w), () => {
        next.assign(from.w)
        from.assign(vec4(off, far))
      }).Else(() => { next.assign(next.min(far)) })
    }
    const [every, tip] = RIPPLE, across = fract(from.w.div(every)).toVar(), pixels = span.div(every)
    // A ripple is a small bowl of its own, and its rim is never sharper than the screen can show.
    const rim = pixels.mul(2.5).clamp(0.1, 0.5)
    const ripple = across.mul(2).sub(1).mul(smoothstep(0, rim, across)).mul(smoothstep(0, rim, float(1).sub(across))).mul(tip).mul(float(1).sub(smoothstep(0.02, 0.07, pixels)))
    const ridge = smoothstep(0, span.mul(2.5).max(0.05), next.sub(from.w)), seen = float(1).sub(smoothstep(0.06, 0.2, span.div(APART[0])))
    const slope = from.w.mul(BOWL).add(ripple).mul(ridge).mul(seen)
    n.assign(n.sub(modelViewMatrix.mul(vec4(from.xyz.div(from.w.max(0.001)).mul(slope), 0)).xyz).normalize())
  })
  return n
})()
