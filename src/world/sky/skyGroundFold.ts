import { float, max, mix, smoothstep } from 'three/tsl'

/**
 * Lays the lit ground into the lower half of the sky's reflection map, for both of its filters (SkyEnvironmentMap's
 * fragment one and skyComputePmrem's).
 *
 * At dusk and by night `max` lifts dark shadow sides (#549). On sunlit Mars (`replace` up to 0.85) the lower half blends
 * toward the rust ground itself, so stainless steel shows a crisp line between ground and dusty sky. On Fire by day
 * (`replace` 1) the ground also ends at the horizon: its usual soft edge reaches nine degrees up, and took two fifths
 * of the thin blue glow that black glass is there to mirror (#1813).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function foldGround(sky: any, dirY: any, bounce: any, gain: any, replace: any): any {
  const sharp = smoothstep(0.85, 1, replace)
  const mask = float(1).sub(smoothstep(mix(float(-0.22), float(-0.05), sharp), mix(float(0.16), float(0), sharp), dirY))
  const ground = bounce.mul(gain)
  const nadirShade = float(0.72).add(dirY.negate().clamp(0, 1).mul(0.38))
  return mix(sky, mix(max(sky, ground), ground.mul(nadirShade), replace), mask)
}
