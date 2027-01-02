import { atan, cos, float, max, mix, sin, smoothstep } from 'three/tsl'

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
 *
 * When `horizonBand > 0` (`?vehicleReflections=1..3`, #2105), adds a procedural azimuth-varying
 * terrain-ridge horizon silhouette with dark grounded lower-hemisphere contrast so metallic and
 * clearcoat vehicles reflect a crisp horizon break across every biome at zero extra GPU passes.
 * When `horizonBand == 0` (baseline mode 0), output is mathematically identical to origin/beta.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function foldGround(sky: any, dir: any, bounce: any, gain: any, replace: any, dip: any, horizonBand?: any): any {
  const dirY = typeof dir?.y !== 'undefined' ? dir.y : dir
  const sharp = smoothstep(0.85, 1, replace)
  const mask = float(1).sub(smoothstep(mix(float(-0.22), float(-0.01), sharp), mix(float(0.16), float(0.015), sharp), dirY.add(dip.mul(sharp))))
  const ground = bounce.mul(gain)
  const nadirShade = float(0.72).add(dirY.negate().clamp(0, 1).mul(0.38))
  const baseline = mix(sky, mix(max(sky, ground), ground.mul(nadirShade), replace), mask)
  if (!horizonBand || typeof dir?.x === 'undefined') return baseline

  // Synthetic terrain-ridge silhouette band (Variant 1 / Option C, #2105):
  // Multi-harmonic mountain/ridge horizon around the compass [0.005 .. +0.105] rad, giving flat
  // brushed steel doors and clearcoat panels a rich dark terrain silhouette below a bright sky
  // horizon ribbon instead of a uniform washed-out lower hemisphere.
  const az = atan(dir.z, dir.x)
  const ridgeY = float(0.032)
    .add(sin(az.mul(2.0).add(0.65)).mul(0.038))
    .add(sin(az.mul(5.0).sub(1.25)).mul(0.022))
    .add(cos(az.mul(9.0).add(2.1)).mul(0.012))
    .sub(dip.mul(sharp))
  const belowRidge = float(1).sub(smoothstep(ridgeY.sub(0.026), ridgeY.add(0.018), dirY))
  // Crisp dark ridge-shadow band immediately beneath the skyline, transitioning into realistic
  // darker ground bounce toward nadir (never brighter than the horizon sky).
  const ridgeShadow = smoothstep(ridgeY.sub(0.24), ridgeY.sub(0.01), dirY)
  const darkTerrain = ground.mul(mix(float(0.52), float(0.24), ridgeShadow)).add(sky.mul(0.12))
  // Subtle luminous sky ribbon right above the ridge line for classic studio/outdoor metallic contrast.
  const skyRibbon = smoothstep(ridgeY, ridgeY.add(0.045), dirY).mul(float(1).sub(smoothstep(ridgeY.add(0.05), ridgeY.add(0.24), dirY)))
  const enrichedSky = sky.mul(float(1).add(skyRibbon.mul(0.18)))
  const enriched = mix(enrichedSky, darkTerrain, belowRidge)
  return mix(baseline, enriched, horizonBand)
}
