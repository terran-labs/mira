/**
 * A magma pool's light on the rock of its chamber (#1028).
 *
 * The cave's mesh carries how much of the pool's light arrives at each corner (cavernVolume.ts), one value per metre
 * of rock. Added to the rock as it is, that value painted the wall beside the pool one flat orange: nothing of the
 * rock was in it. Here it falls on the rock: on its own colour, and on its relief as light from low in front shows it.
 *
 * The mesh stores the light that arrives as a negative glow, and ground that glows by itself as a positive one. So the
 * shader needs no value it did not have, and only a world with lava compiles this at all.
 */
import { abs, cos, diffuseColor, If, max, mix, normalGeometry, normalWorld, normalWorldGeometry, sign, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import type { GroundNode as N } from '../material'
import { MAGMA_LIGHT } from './cavernVolume'

/**
 * How much brighter the light that arrives is than a glow of the same number. This glassy rock throws back about 3
 * percent of what falls on it, so without it no strength up to 1 could be seen at all. Judged by eye.
 */
export const MAGMA_LIGHT_ON_ROCK = 12
/** How low the pool lies before a wall: 0 is straight ahead, 1 would leave level ground without a direction. */
const FROM_BELOW = 0.9
/** How far round a slope the light reaches, as the cosine it adds: a pool metres wide still lights rock that tips away from it. */
const BROAD = 0.5
/** What a slope that faces right away still gets. The slopes come in blocks of 2 by 2 pixels, and a black block beside a lit one shows as a step. */
const LEAST = 0.1

/** How strongly a glowing vein lights the rock right beside it (#1028). 0 leaves it out of the shader. Judged by eye. */
export const VEIN_LIGHT = 0.35
/** How far a vein's light reaches along the rock, in metres. Veins run about 1.7 m apart, so halfway between two it is dark. */
const VEIN_REACH = 0.45

/** With the strength at 0 no corner carries such light, and the shader is the one without it. */
export const magmaLightCompiled = (hot: boolean): boolean => hot && (MAGMA_LIGHT as number) > 0

/**
 * The rock's own colour without its baked darkening, times how much more light its relief catches from a broad source at
 * `from` than the bare surface would. Both callers keep `from` in front of the bare surface.
 */
function rockLitFrom(from: N, cave: N): N {
  const relief = normalWorld.dot(from).add(BROAD).max(LEAST).div(normalWorldGeometry.dot(from).add(BROAD))
  return diffuseColor.rgb.div(cave.max(0.25)).mul(relief)
}

/**
 * Turns the glow in `out` into light on rock where the mesh says so. `signed` is the glow with its sign, `amount` the
 * same interpolated without it, `cave` the baked darkening the rock's colour already carries and this light must not.
 */
export function magmaLightOnRock(out: N, signed: N, amount: N, cave: N): void {
  // A triangle from glowing floor to lit rock goes over from one to the other, with no line where the sign turns.
  const share = signed.div(amount.max(1e-4)).mul(-0.5).add(0.5).clamp(0, 1).toVar()
  If(share.greaterThan(0.001), () => {
    const from = normalWorldGeometry.sub(vec3(0, FROM_BELOW, 0)).normalize().toVar()
    out.mulAssign(mix(vec3(1), rockLitFrom(from, cave).mul(MAGMA_LIGHT_ON_ROCK), share))
  })
}

/** The two sets of faults the veins glow in, as rockMaterial.ts draws them. */
export interface Veins {
  /** Phase across each set of faults: a vein runs where its sine is 0. */
  joint: N
  /** The phase's rise per metre, one direction for each set. */
  a: N
  b: N
  /** Half the opening, in the sine's own measure. */
  width: N
  /** How far the second set is pinched shut. */
  pinch: N
}

/**
 * Adds to `out` the dim light a glowing vein throws on the rock beside it (#1028): strongest at its edge, gone `VEIN_REACH`
 * away. `amount` is how much the vein itself glows here, `cave` as above. It reads only what the veins are drawn from.
 */
export function veinLightOnRock(out: N, amount: N, { joint, a, b, width, pinch }: Veins, cave: N): void {
  // The faults cut the rock at a slant: only the part of the rise that runs along the surface counts as distance on it.
  const alongA = a.sub(normalGeometry.mul(normalGeometry.dot(a))).toVar()
  const alongB = b.sub(normalGeometry.mul(normalGeometry.dot(b))).toVar()
  const s = sin(joint).toVar()
  const metres = abs(s).sub(width).max(0).div(vec2(alongA.length(), alongB.length()).max(0.2))
  const near = vec2(1).sub(metres.div(VEIN_REACH)).max(0).toVar()
  // A fault that is pinched shut shows no fire, so it throws no light either.
  const fall = near.mul(near).mul(vec2(1, smoothstep(0, width, pinch).oneMinus())).toVar()
  const most = max(fall.x, fall.y).toVar()
  If(most.greaterThan(0.001), () => {
    // From the vein's side, low over the rock, so the relief that faces the vein catches it.
    const side = sign(s.mul(cos(joint))).mul(fall)
    const from = normalWorldGeometry.sub(alongA.mul(side.x)).sub(alongB.mul(side.y)).normalize().toVar()
    out.addAssign(rockLitFrom(from, cave).mul(vec3(1.32, 0.269, 0.028)).mul(amount).mul(most).mul(VEIN_LIGHT).mul(MAGMA_LIGHT_ON_ROCK))
  })
}
