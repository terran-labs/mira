/**
 * The finish of a blade of volcanic glass (#542): the Shard Crown's nine.
 *
 * They wore the satin trim of the railings, weathering and all, and read as dark planks. Obsidian is
 * nearly black and has no grain, so all there is to see of it is what it reflects. Where it breaks, the
 * break spreads like a wave and freezes: rings round the point it started from. Those rings are bent
 * into the normal here, so the sky slides across them as you drive past.
 *
 * Rings round one point at the middle of the crown are circles on every flat face, each round its own
 * centre, so no blade needs data of its own. No texture, material, draw or vertex is added: a fragment
 * that is not glass pays one comparison.
 */
import { Fn, If, cos, float, modelViewMatrix, normalView, positionLocal, sin, smoothstep, vec3, vec4 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** [roughness, metalness, emissive, pulse] of the blades. The trim they wore has 0.57 and 0.28. */
export const VOLCANIC_GLASS_SURFACE: readonly [number, number, number, number] = [0.17, 0, 0, 0]
/** Share of the trim's own colour left in the body of the glass. */
export const VOLCANIC_GLASS_BODY = 0.6

/** Where the rings spread from, base frame: over the middle of the crown, above its gallery, m. */
const STRUCK = [0, 16, 0] as const
/** [m from ring to ring, how far it tips the face], the broad swell and the fine ripple on it. */
const SWELL = [6.4, 0.075] as const, RIPPLE = [1.35, 0.028] as const

/** The view space normal, rippled where `glass` (a bool node) is true. */
export const volcanicGlassNormal = (glass: N): N => Fn(() => {
  const p = positionLocal
  // Read outside the branch: a derivative inside one is undefined.
  const span = p.dFdx().length().max(p.dFdy().length()).toVar()
  const n = (normalView as N).toVar()
  If(glass, () => {
    const from = p.sub(vec3(...STRUCK)).toVar(), far = from.length().max(0.001).toVar()
    // Rings that wander a little, so nine blades of one size do not show the same circles.
    const wander = sin(p.y.mul(0.31).add(p.x.mul(0.23))).mul(1.9).add(sin(p.z.mul(0.27).sub(p.y.mul(0.17))).mul(1.4))
    const wave = ([every, tip]: readonly [number, number]): N => {
      // Gone before it is finer than the screen can show.
      const seen = float(1).sub(smoothstep(0.18, 0.48, span.div(every)))
      return cos(far.add(wander).mul(Math.PI * 2 / every)).mul(tip).mul(seen)
    }
    const bent = from.div(far).mul(wave(SWELL).add(wave(RIPPLE)))
    n.assign(n.sub(modelViewMatrix.mul(vec4(bent, 0)).xyz).normalize())
  })
  return n
})()
