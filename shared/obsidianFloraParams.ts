/**
 * What the native plants of Fire's obsidian country may cost on this device (issue #864). Both are owned by the
 * graphics level (PRESET_TABLE in src/core/quality.ts). They change only what is drawn: where the
 * plants stand is the world's, decided by `flora.livingArrival` (shared/livingArrivalParams.ts).
 */
import { defineParam } from './params'

/** Metres to which a plant of ordinary height is drawn. Low ones stop sooner, the flowering spires later. */
export const obsidianFloraReach = defineParam<number>({
  id: 'flora.obsidianReach', label: 'Obsidian country plants: draw distance (m)', group: 'Graphics', scope: 'client',
  default: 140, min: 0, max: 260, step: 5,
})

/** The most triangles those plants may draw in one frame. */
export const obsidianFloraBudget = defineParam<number>({
  id: 'flora.obsidianBudget', label: 'Obsidian country plants: triangles a frame', group: 'Graphics', scope: 'client',
  default: 90000, min: 0, max: 200000, step: 1000,
})
