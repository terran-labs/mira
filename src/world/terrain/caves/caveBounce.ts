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
  default: 0, betaDefault: 0.25, min: 0, max: 2, step: 0.01,
})
