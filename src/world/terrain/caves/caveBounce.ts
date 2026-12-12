/**
 * The cave fill light's strength (#602). The owner chose "Slow seasons and add cave fill" on
 * 11 December 2026: "the cave floor stays readable whatever the season". It is sunlight bounced in
 * through a cavern's mouth onto its deep rock (rockMaterial.ts), as a multiple of the sunlight on
 * open ground outside. Its target is a readable floor at the hours the sun can't look in, and never
 * a deep floor brighter than the sunlit ground outside; that is checked in frames on #602, not
 * assumed from the arithmetic. None round the portal, none at night. 0 is off.
 * In preview: on by default on beta, off in production until the owner signs it off.
 */
import { defineParam } from '../../../../shared/params'

export const caveBounce = defineParam({
  id: 'light.caveBounce', label: 'Cave bounce light (sunlight bounced in through the mouth)', group: 'Light', scope: 'client',
  default: 0, betaDefault: 1.5, min: 0, max: 2, step: 0.01,
})

/**
 * How much of the bounce takes the colour of the planet's open ground outside (sand on a sand
 * planet) rather than the cave rock's own hue. The light reaching the deep rock has bounced off
 * both: the sunlit ground in front of the mouth first, then the rock. 0 is the rock's hue alone.
 */
/**
 * Where the bounce gives way (#602 review): it fills a shortfall, so it fades out as the rock's own
 * light approaches this share of the sunlit open ground outside, with a soft knee from half of it.
 * A dark cave gets the full fill; a cave the sun already lights gets little or none.
 */
export const caveBounceKnee = defineParam({
  id: 'light.caveBounceKnee', label: 'Cave bounce light: fades out as rock reaches this share of sunlit ground', group: 'Light', scope: 'client',
  default: 0.5, min: 0.05, max: 1, step: 0.01,
})

export const caveBounceGround = defineParam({
  id: 'light.caveBounceGround', label: 'Cave bounce light: share of outside ground colour', group: 'Light', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.01,
})
