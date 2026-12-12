/**
 * The cave fill light's strength (#602). The owner chose "Slow seasons and add cave fill" on
 * 11 December 2026: "the cave floor stays readable whatever the season". It is the daylight let in
 * through a cavern's mouth, bounced round the cavity onto its deep rock (rockMaterial.ts): extra
 * daylight indirect light, none round the portal, rising inward as the baked darkening deepens.
 * Nothing at night. 0 is off.
 * In preview: on by default on beta, off in production until the owner signs it off.
 */
import { defineParam } from '../../../../shared/params'

export const caveBounce = defineParam({
  id: 'light.caveBounce', label: 'Cave bounce light (daylight inside caverns)', group: 'Light', scope: 'client',
  default: 0, betaDefault: 8, min: 0, max: 24, step: 0.1,
})
