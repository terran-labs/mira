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
 * When the bounce gives way (#602 review): it makes up a shortfall, judged coarsely from the light
 * a cavern's rock already gets (the sky's light times the baked cave value, plus the sun on the
 * share of its floor the sun reaches, sunReach.ts), fading out as that nears this share of the
 * sunlight on open ground. A dim cavern gets the full fill; a well-lit one little or none.
 */
export const caveBounceKnee = defineParam({
  id: 'light.caveBounceKnee', label: 'Cave bounce light: gone once the cave gets this share of open sunlight', group: 'Light', scope: 'client',
  default: 0.5, min: 0.05, max: 1, step: 0.01,
})

export const caveBounceGround = defineParam({
  id: 'light.caveBounceGround', label: 'Cave bounce light: share of outside ground colour', group: 'Light', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.01,
})
