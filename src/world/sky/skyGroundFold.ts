import { float, max, mix, smoothstep } from 'three/tsl'

/**
 * Lays the lit ground into the lower half of the sky's reflection map, for both of its filters (SkyEnvironmentMap's
 * fragment one and skyComputePmrem's).
 *
 * At dusk and by night `max` lifts dark shadow sides (#549). On sunlit Mars (`replace` up to 0.85) the lower half blends
 * toward the rust ground itself, so stainless steel shows a crisp line between ground and dusty sky. On Fire by day
 * (`replace` 1) the ground also ends at the horizon: its usual soft edge reaches nine degrees up, and took two fifths
 * of the thin blue glow that black glass is there to mirror (#1813). `dip`: the sine of how far that horizon lies under
 * level. On a small planet the blue glow is there and not at level: from a hill 80 m up it is 17 degrees down, and a
 * ground that began at level covered all of it. It closes within a texel: just under the planet's edge the sky shader
 * paints a pale pink line, which a wider edge let through as the brightest red in the map.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function foldGround(sky: any, dirY: any, bounce: any, gain: any, replace: any, dip: any): any {
  const sharp = smoothstep(0.85, 1, replace)
  const mask = float(1).sub(smoothstep(mix(float(-0.22), float(-0.01), sharp), mix(float(0.16), float(0.015), sharp), dirY.add(dip.mul(sharp))))
  const ground = bounce.mul(gain)
  const nadirShade = float(0.72).add(dirY.negate().clamp(0, 1).mul(0.38))
  return mix(sky, mix(max(sky, ground), ground.mul(nadirShade), replace), mask)
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const blend = (a: number, b: number, t: number): number => a + (b - a) * t
const smooth = (a: number, b: number, v: number): number => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t) }
/** `foldGround` in plain numbers, for a sky that is worked out without a renderer (arch/farAir.ts, #993): how much of the map is ground in a direction `dirY` up, and how bright `bounce * gain` is there. */
export function groundFold(dirY: number, replace: number, dip: number): { mask: number; shade: number } {
  const sharp = smooth(0.85, 1, replace)
  return { mask: 1 - smooth(blend(-0.22, -0.01, sharp), blend(0.16, 0.015, sharp), dirY + dip * sharp), shade: 0.72 + clamp01(-dirY) * 0.38 }
}
