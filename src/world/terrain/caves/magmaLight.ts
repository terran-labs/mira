/**
 * TSL shader lighting for magma-pool under-glow on Fire cave rock (#2109, #1028).
 *
 * The cave mesh packs magma bounce irradiance into the signed `cavernData.z` glow attribute as a
 * negative value, while self-luminous floor fissures stay positive. Reusing that existing channel
 * adds zero render passes, zero textures, zero extra attributes, and zero extra varyings, and
 * compiles strictly on lava worlds (`hot()`).
 */
import { If, mix, normalWorld, normalWorldGeometry, smoothstep, vec3 } from 'three/tsl'
import type { GroundNode as N } from '../material'
import { MAGMA_LIGHT } from './magmaPoolLight'

/**
 * Reflectance compensation for dark basalt and volcanic glass (~3% diffuse reflectance), so
 * magma bounce up to 1.0 reads with rich, physically grounded illumination on rock albedo.
 */
export const MAGMA_LIGHT_ON_ROCK = 14
/** Vertical bias for the low-from-below relief light vector (strong upward bounce from pools). */
const FROM_BELOW = 0.9
/** Broad area-light wrap around normal-mapped rock ridges so curved vaults stay smooth. */
const BROAD = 0.5
/** Floor on micro-relief shading to avoid dark 2x2 quad artifacts on grazing facets. */
const LEAST = 0.12

/** Compile magma bounce rock shading only on hot worlds when magma light is enabled. */
export const magmaLightCompiled = (hot: boolean): boolean => hot && (MAGMA_LIGHT as number) > 0

/**
 * Modulate rock albedo (with baked depth darkening undone) by normal-mapped under-lit relief
 * and subtle downward-facing micro-overhang emphasis from a broad molten source below.
 */
function rockLitFromBelow(from: N, rock: N, cave: N): N {
  const relief = normalWorld.dot(from).add(BROAD).max(LEAST).div(normalWorldGeometry.dot(from).add(BROAD))
  // Downward-facing micro-ledges in the normal map catch warmer bounce from the molten pool below.
  const underFace = normalWorld.y.negate().clamp(0, 1).mul(0.28).add(1)
  return rock.max(vec3(0)).div(cave.max(0.25)).mul(relief).mul(underFace)
}

/**
 * Convert negative signed glow in `out` into physically grounded orange-amber bounce illumination
 * over the rock's own colour and relief, with a smooth sign-crossing transition so floor fissures
 * and lit walls meet without a seam.
 */
export function magmaLightOnRock(out: N, signed: N, amount: N, rock: N, cave: N): void {
  const share = signed.div(amount.max(1e-4)).mul(-0.5).add(0.5).clamp(0, 1).toVar()
  If(share.greaterThan(0.001), () => {
    const from = normalWorldGeometry.sub(vec3(0, FROM_BELOW, 0)).normalize().toVar()
    // Closer, stronger molten bounce shifts warmer toward amber-gold; distant dim bounce stays deep ember.
    const warmth = mix(vec3(0.95, 0.85, 0.72), vec3(1.12, 1.38, 1.65), smoothstep(0.05, 0.48, amount))
    out.mulAssign(mix(vec3(1), rockLitFromBelow(from, rock, cave).mul(warmth).mul(MAGMA_LIGHT_ON_ROCK), share))
  })
}
