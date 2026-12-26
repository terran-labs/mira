import { defineParam } from '../../../shared/params'

/** River controls for the shared receiver projector in underwater.ts. */
export const riverCaustics = defineParam<number>({
  id: 'water.riverCaustics', label: 'River caustic strength', group: 'Water', scope: 'client',
  default: 0.45, min: 0, max: 1, step: 0.01,
})
export const riverCausticScale = defineParam<number>({
  id: 'water.riverCausticScale', label: 'River caustic ripple rate', group: 'Water', scope: 'client',
  default: 2.6, min: 0.5, max: 6, step: 0.1,
})

/** Metres of water over which the bank's contact shade fades out. */
export const CONTACT_DEPTH = 0.35
/** How dark the bed is right at the waterline, as a share of its light. */
export const CONTACT_FLOOR = 0.58
