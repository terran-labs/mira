/**
 * Fire's sun: a star you can look at (#1994; the owner chose "Living star").
 *
 * The violet dome used to leave a ball of six degrees round the sun open, and the plain grey air in it read as a solid
 * glow. The dome now closes up to the sun, and the star stands in it: a boiling face that darkens to its rim, low flames
 * that curl off it, and a rose air that thins outward. Nothing in it is a ray or a hairline (#470).
 *
 * Plain arithmetic: no texture, no sampler. The patterns are worked out only on the face and just off the rim, which is
 * well under a hundredth of the sky. The light the land is lit by is not this: that stays the sun's own.
 */
import { clamp, cross, dot, exp, float, If, max, mix, normalize, smoothstep, sqrt, vec2, vec3 } from 'three/tsl'

// TSL arithmetic over scalar and vector nodes.
type N = any

export const FIRE_STAR = {
  /** The face's radius in the sky, radians: 2.9 degrees. */
  radius: 0.051,
  /** Where its air begins to end and is gone, radians. */
  airFrom: 0.32,
  airTo: 0.5,
  /** The flames end this far off the rim, in radii. */
  flames: 1.8,
  deep: [0.75, 0.05, 0.015] as const,
  hot: [1.9, 0.42, 0.07] as const,
  white: [3.4, 2.0, 0.85] as const,
  flame: [2.2, 0.44, 0.10] as const,
  air: [0.86, 0.236, 0.448] as const,
}
const S = FIRE_STAR, GONE = Math.cos(S.airTo)

/**
 * `body` is the star itself, which stands behind moons and planets; `air` is the glow before them. `clear`: 1 where the
 * sky's own glow round the sun may stay, 0 under the face. `facing`: cosine between `direction` and the sun.
 */
export function fireStarNode(noise: (p: N) => N, time: N, direction: N, sun: N, facing: N, lean: boolean): { body: N, air: N, clear: N } {
  const body = vec3(0).toVar() as N, air = vec3(0).toVar() as N, clear = float(1).toVar() as N
  If(facing.greaterThan(GONE), () => {
    const angle = sqrt(max(float(2).sub(facing.mul(2)), 0)).toVar() as N
    const r = angle.div(S.radius).toVar() as N
    const high = max(r.sub(1), 0).toVar() as N
    const face = smoothstep(0.97, 1.02, r).oneMinus().toVar() as N
    clear.assign(smoothstep(1, 2.2, r))
    const fire = vec3(0).toVar() as N
    If(high.lessThan(S.flames), () => {
      // The sky's plane at the sun, in radii.
      const right = normalize(vec3(sun.z.negate(), 1e-5, sun.x)).toVar() as N
      const plane = vec2(dot(direction, right), dot(direction, cross(right, sun))).div(S.radius).toVar() as N
      If(face.greaterThan(0), () => {
        const mu = sqrt(max(float(1).sub(r.mul(r)), 0)).toVar() as N
        // Spread towards the rim, as on a ball.
        const ball = plane.div(mu.mul(0.45).add(0.55)).toVar() as N
        const slow = noise(ball.mul(2.1).add(vec2(time.mul(0.03), 3.1))).toVar() as N
        const quick = noise(ball.mul(5.2).add(vec2(slow.mul(1.2), time.mul(-0.05)))) as N
        const heat = clamp(mu.mul(0.8).add(0.10).add(slow.mul(0.24)).add(quick.mul(0.17)), 0, 1).toVar() as N
        const red = mix(vec3(...S.deep), vec3(...S.hot), smoothstep(0, 0.45, heat))
        fire.assign(mix(red, vec3(...S.white), smoothstep(0.4, 1, heat)).mul(face))
      })
      If(face.lessThan(1), () => {
        // A pattern in the sky's plane, not by angle, so the flames curl and never stand as spokes.
        const bend = noise(plane.mul(1.5).add(vec2(time.mul(0.02), 1.7))).toVar() as N
        const warp = vec2(bend, lean ? bend.negate() : noise(plane.mul(1.5).add(vec2(5.3, time.mul(-0.017))))) as N
        const pattern = clamp(noise(plane.mul(2.1).add(warp.mul(1.4))).mul(0.6).add(0.5), 0, 1)
        const from = high.mul(0.5).add(0.36)
        const curl = smoothstep(from, from.add(0.56), pattern).mul(exp(high.mul(-2.4))).mul(smoothstep(S.flames * 0.6, S.flames, high).oneMinus())
        fire.addAssign(vec3(...S.flame).mul(curl.add(exp(high.mul(-9)).mul(0.9))).mul(face.oneMinus()))
      })
    })
    body.assign(fire)
    const thin = exp(high.mul(-0.62)).mul(0.30).add(exp(high.mul(-0.2)).mul(0.07))
    air.assign(vec3(...S.air).mul(thin).mul(face.oneMinus()).mul(smoothstep(S.airFrom, S.airTo, angle).oneMinus()))
  })
  return { body, air, clear }
}
