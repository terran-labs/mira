/**
 * The Field guide's two settings (issue #885). Both are this player's own: nothing here is
 * shared with a room, and the guide is off until the player turns it on. The same on every
 * channel.
 */
import { defineParam } from '../../../shared/params'

/** Off: nothing is drawn, stored or computed (FieldGuideWatch.update returns at once). */
export const fieldGuideOn = defineParam({
  id: 'guide.fieldGuide', label: 'Field guide', group: 'World: Animals', scope: 'client', default: false,
})

/** How close, in metres, counts as meeting an animal. Measured to its body, not its centre. */
export const fieldGuideRange = defineParam<number>({
  id: 'guide.meetDistance', label: 'Field guide meeting distance (m)', group: 'World: Animals', scope: 'client',
  default: 30, min: 5, max: 120, step: 1,
})
