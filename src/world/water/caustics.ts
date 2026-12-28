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

/**
 * How each pixel works the caustics out (#1469, causticOptics.ts): 1 steps once back along its ray,
 * which sharpens the folds; 0 reads the surface straight above it, at about half the work. A level
 * sets it (core/quality.ts).
 */
export const waterCausticRefine = defineParam<number>({
  id: 'water.causticRefine', label: 'Caustics: follow each ray back', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
/**
 * The sky's light on the bed beside an overhead sun's. Only the sun's own light can be focused, so
 * this sets how fast the pattern quietens as the sun nears the horizon (causticSunShare).
 */
export const waterCausticSky = defineParam<number>({
  id: 'water.causticSky', label: 'Caustics: sky light beside the sun', group: 'Water', scope: 'client',
  default: 0.06, min: 0, max: 0.5, step: 0.01,
})
/** How fast the waves that make the caustics run: 1 is about half the speed of real ripples, which reads calm. */
export const waterCausticSpeed = defineParam<number>({
  id: 'water.causticSpeed', label: 'Caustic wave speed', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})

/** Metres of water over which the bank's contact shade fades out. */
export const CONTACT_DEPTH = 0.35
/** How dark the bed is right at the waterline, as a share of its light. */
export const CONTACT_FLOOR = 0.58
