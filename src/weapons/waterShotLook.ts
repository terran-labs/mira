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

/** Maximum radius of the comet's head, in metres. Thunder is RED_PUFF times this. */
export const waterPuffSize = defineParam({
  id: 'laser.waterPuff', label: 'Comet radius', group, scope: 'client',
  default: 0.7, min: 0.1, max: 3, step: 0.05,
})

/** Brightness of the comet and soft impact, relative to the beam's halo in air. */
export const waterPuffGlow = defineParam({
  id: 'laser.waterGlow', label: 'Underwater glow', group, scope: 'client',
  default: 1, min: 0, max: 4, step: 0.05,
})

/** Length of the tag comet behind its moving head, in metres. Thunder scales with RED_PUFF. */
export const waterCometLength = defineParam({
  id: 'laser.waterCometLength', label: 'Comet tail length', group, scope: 'client',
  default: 4.25, min: 0.5, max: 8, step: 0.05,
})

/** Lifetime of the soft flecks around the impact bloom. Keep the saved parameter ID. */
export const waterImpactMoteLife = defineParam({
  id: 'laser.waterTrail', label: 'Impact glow linger (s)', group, scope: 'client',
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
