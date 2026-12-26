/**
 * The Murmur (issue #1094): settings for how the flock is drawn on this screen.
 *
 * Client scope only. Where a bird is never depends on any of these: the count decides how many
 * of the same birds are drawn, so two players at different graphics levels still see one drawing.
 */
import { defineParam } from '../../../shared/params'

const C = { group: 'Mars: Murmur', scope: 'client' as const }

/** Most birds the flock's one mesh holds. The quality table picks a count at or below this. */
export const MURMUR_CAPACITY = 10000

/** Birds drawn. Set per graphics level by `PRESET_TABLE` in src/core/quality.ts. */
export const murmurBirds = defineParam<number>({
  ...C, id: 'murmur.birds', label: 'Murmur birds drawn', default: 4000, min: 0, max: MURMUR_CAPACITY, step: 100,
})
/** Wingspan of one bird, metres. */
export const murmurBirdSize = defineParam<number>({
  ...C, id: 'murmur.birdSize', label: 'Murmur bird wingspan (m)', default: 0.8, min: 0.3, max: 2, step: 0.05,
})
/** Length of a drawing in the sky, metres: the same for every vehicle, so a phone held upright holds any of them. */
export const murmurDrawingLength = defineParam<number>({
  ...C, id: 'murmur.drawingLength', label: 'Murmur drawing length (m)', default: 34, min: 12, max: 80, step: 1,
})
