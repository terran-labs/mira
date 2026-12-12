/**
 * The cave fill light's strength (#602). The owner chose "Slow seasons and add cave fill" on
 * 11 December 2026: "the cave floor stays readable whatever the season". It is sunlight bounced in
 * through a cavern's mouth onto its deep rock (rockMaterial.ts): the share of the sunlight on open
 * ground outside that reaches the deepest floor. At 1 or less the deep rock is never lit brighter
 * than the ground outside. None round the portal, none at night. 0 is off.
 * In preview: on by default on beta, off in production until the owner signs it off. The beta
 * value is provisional until it is chosen from frames against that target (#602).
 */
import { defineParam } from '../../../../shared/params'

export const caveBounce = defineParam({
  id: 'light.caveBounce', label: 'Cave bounce light (share of outside sunlight reaching deep rock)', group: 'Light', scope: 'client',
  default: 0, betaDefault: 0.25, min: 0, max: 1, step: 0.01,
})
