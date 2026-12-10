/**
 * The physical sun's ice optics in the sky shader (issue 470; numbers from sunOptics.ts): the 22
 * degree halo, the parhelic band and the sundogs. Inside the sun look's guarded block, so it is
 * clipped by the planet and the terrain like the rest of the sun. Each part costs nothing unless
 * its strength is above zero and the pixel is near enough to it to be lit: the ring is tested on
 * the cosine (17 to 32 degrees), the band and the sundogs on the height (within 0.03 of the sun's).
 */
import { Fn, If, abs, acos, clamp, dot, exp, inverseSqrt, max, smoothstep, vec3 } from 'three/tsl'
import { HALO_EDGE, HALO_RADIUS, HALO_TINT, SUNDOG_EDGE, SUNDOG_TINT } from './sunOptics'

type N = any // TSL node

const DEG = Math.PI / 180
const COS_INNER = Math.cos(17 * DEG), COS_OUTER = Math.cos(32 * DEG)
/** Brightness of each part against the halo strength, in the sun look's glow units (#470, #494). */
const RING_GAIN = 0.54, BAND_GAIN = 0.14, DOG_GAIN = 3.2
/** Half widths in radians: crisp parhelic line, taller jewel-like prismatic sundogs (~4 deg tall, never clipped by dy guard). */
const BAND_HALF = 0.006, DOG_HALF = 0.036
const BAND_DY_GUARD = 0.11

const iceHaloFn = Fn(([ray, sun, cosTheta, halo, band, dogs, dogAngle]: [N, N, N, N, N, N, N]) => {
  const out = vec3(0).toVar()
  // The ring: nothing inside its inner edge, a sharp rise faintly red, a soft fall to blue white.
  If(cosTheta.lessThan(COS_INNER).and(cosTheta.greaterThan(COS_OUTER)), () => {
    const deg = acos(cosTheta).sub(HALO_RADIUS).mul(1 / DEG).toVar()
    const e = vec3(deg).sub(vec3(...HALO_EDGE)).toVar()
    out.assign(smoothstep(-0.45, 0.1, e).mul(exp(max(e, vec3(0)).mul(-0.55))).mul(vec3(...HALO_TINT)).mul(halo.mul(RING_GAIN)))
  })
  // The band and the sundogs lie at the sun's own height (wider vertical window so full ~4 deg sundog flares never clip).
  const dy = ray.y.sub(sun.y).toVar()
  If(band.greaterThan(0.0005).or(dogs.greaterThan(0.0005)).and(abs(dy).lessThan(BAND_DY_GUARD)), () => {
    // Height difference as an angle, near enough at the sun's elevation.
    const level = dy.mul(inverseSqrt(max(sun.y.mul(sun.y).oneMinus(), 0.04))).toVar()
    const across = dot(ray.xz, sun.xz).mul(inverseSqrt(max(dot(ray.xz, ray.xz).mul(dot(sun.xz, sun.xz)), 1e-8)))
    const az = acos(clamp(across, -1, 1)).toVar()
    // Brightest by the sun and fading round the sky.
    const reach = exp(az.mul(-1.2)).mul(0.65).add(0.35)
    const line = exp(level.mul(level).mul(-1 / (BAND_HALF * BAND_HALF)))
    out.addAssign(vec3(1.0, 0.99, 0.97).mul(line.mul(reach).mul(band).mul(BAND_GAIN)))
    If(dogs.greaterThan(0.0005), () => {
      // Crisp prismatic sundog (parhelion): ruby-amber inner edge facing the sun + luminous pale cyan-white horizontal tail (#470, #494).
      const off = vec3(az.sub(dogAngle).mul(1 / DEG)).sub(vec3(...SUNDOG_EDGE)).toVar()
      const head = smoothstep(-0.75, 0.18, off).mul(exp(max(off, vec3(0)).mul(-0.52)))
      const tail = smoothstep(-0.3, 0.9, off).mul(exp(max(off, vec3(0)).mul(-0.22))).mul(0.42)
      const tall = exp(level.mul(level).mul(-1 / (DOG_HALF * DOG_HALF)))
      out.addAssign(head.add(tail).mul(vec3(...SUNDOG_TINT)).mul(tall.mul(dogs).mul(DOG_GAIN)))
    })
  })
  return out
}, { ray: 'vec3', sun: 'vec3', cosTheta: 'float', halo: 'float', band: 'float', dogs: 'float', dogAngle: 'float', return: 'vec3' })

/** Ice optics toward `ray` (unit, world) with the sun toward `sun`; strengths from sunOptics. */
export function iceHaloSky(ray: N, sun: N, cosTheta: N, halo: N, band: N, dogs: N, dogAngle: N): N {
  return iceHaloFn(ray, sun, cosTheta, halo, band, dogs, dogAngle)
}

/** For the tests: the ring's angular window, radians. */
export const RING_WINDOW = [17 * DEG, 32 * DEG] as const
