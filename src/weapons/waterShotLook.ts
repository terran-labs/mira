/**
 * How a shot looks and sounds under water (#733). The owner, 15 December 2026: "More like little
 * glowing clouds, less like high-caliber laser weapons. Slower. Less splashes and bursts, both
 * where they're firing and where they impact." and "This principle applies to both the green and
 * the red lasers."
 *
 * Client scope: looks only. What every player must agree on (the speeds and the reach under water)
 * is in params.ts and bigRedParams.ts at world scope. Three.js free.
 */
import { defineParam } from '../../shared/params'

const group = 'Tag beams under water'

/** Radius of a tag shot's glowing puff under water, metres. A Thunder puff is RED_PUFF times this. */
export const waterPuffSize = defineParam({
  id: 'laser.waterPuff', label: 'Puff size', group, scope: 'client',
  default: 0.7, min: 0.1, max: 3, step: 0.05,
})

/** Brightness of the puff and its trail, relative to the beam's halo in air. */
export const waterPuffGlow = defineParam({
  id: 'laser.waterGlow', label: 'Puff glow', group, scope: 'client',
  default: 1, min: 0, max: 4, step: 0.05,
})

/** Seconds a mote of the trail a puff leaves behind it hangs in the water before it has faded. */
export const waterTrailLife = defineParam({
  id: 'laser.waterTrail', label: 'Trail hang time (s)', group, scope: 'client',
  default: 1.6, min: 0, max: 6, step: 0.1,
})

/** The firing glow under water, as a share of the one in air. No sparks or flash at all. */
export const waterMuzzle = defineParam({
  id: 'laser.waterMuzzle', label: 'Launch glow', group, scope: 'client',
  default: 0.45, min: 0, max: 1, step: 0.05,
})

/** Radius of the soft bloom where a shot ends under water, metres (Thunder's is RED_PUFF times this). */
export const waterImpactSize = defineParam({
  id: 'laser.waterImpact', label: 'Impact bloom size', group, scope: 'client',
  default: 1.6, min: 0, max: 6, step: 0.1,
})

/** The soft ring of light where a shot crosses the water's surface, as a share of a tag impact's ring. 0 for none. */
export const waterSurfaceRing = defineParam({
  id: 'laser.waterRing', label: 'Surface ring', group, scope: 'client',
  default: 0.35, min: 0, max: 1, step: 0.05,
})

/** Loudness of firing and hit sounds under water, as a share of their loudness in air. */
export const waterSound = defineParam({
  id: 'laser.waterSound', label: 'Sound', group, scope: 'client',
  default: 0.35, min: 0, max: 1, step: 0.05,
})

/** A Thunder puff, bloom and trail are this much larger than a tag shot's. */
export const RED_PUFF = 1.7
