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
import { If, mix, normalWorld, normalWorldGeometry, vec3 } from 'three/tsl'
import type { GroundNode as N } from '../material'
import { MAGMA_LIGHT } from './cavernVolume'

/**
 * How much brighter the light that arrives is than a glow of the same number. This glassy rock throws back about 3
 * percent of what falls on it, so without it no strength up to 1 could be seen at all. Judged by eye.
 */
export const MAGMA_LIGHT_ON_ROCK = 14
/** How low the pool lies before a wall: 0 is straight ahead, 1 would leave level ground without a direction. */
const FROM_BELOW = 0.9
/** How far round a slope the light reaches, as the cosine it adds: a pool metres wide still lights rock that tips away from it. */
const BROAD = 0.5
/** What a slope that faces right away still gets. The slopes come in blocks of 2 by 2 pixels, and a black block beside a lit one shows as a step. */
const LEAST = 0.1

/** With the strength at 0 no corner carries such light, and the shader is the one without it. */
export const magmaLightCompiled = (hot: boolean): boolean => hot && (MAGMA_LIGHT as number) > 0

/**
 * The colour `rock` without its baked darkening, times how much more light its relief catches from a broad source at
 * `from` than the bare surface would. `from` has to lie in front of the bare surface.
 */
function rockLitFrom(from: N, rock: N, cave: N): N {
  const relief = normalWorld.dot(from).add(BROAD).max(LEAST).div(normalWorldGeometry.dot(from).add(BROAD))
  return rock.div(cave.max(0.25)).mul(relief)
}

/**
 * Turns the glow in `out` into light on rock where the mesh says so. `signed` is the glow with its sign, `amount` the
 * same interpolated without it, `rock` the rock's colour, `cave` the baked darkening that colour already carries and
 * this light must not.
 */
export function magmaLightOnRock(out: N, signed: N, amount: N, rock: N, cave: N): void {
  // A triangle from glowing floor to lit rock goes over from one to the other, with no line where the sign turns.
  const share = signed.div(amount.max(1e-4)).mul(-0.5).add(0.5).clamp(0, 1).toVar()
  If(share.greaterThan(0.001), () => {
    const from = normalWorldGeometry.sub(vec3(0, FROM_BELOW, 0)).normalize().toVar()
    out.mulAssign(mix(vec3(1), rockLitFrom(from, rock, cave).mul(MAGMA_LIGHT_ON_ROCK), share))
  })
}
