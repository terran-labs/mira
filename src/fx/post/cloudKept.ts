/**
 * The cloud volume while the governor has switched every other effect off (issues 433 and 1835).
 *
 * It used to be a quarter of the picture's size in twelve steps at every level. On a wide screen each cloud
 * pixel was then five screen pixels across, which the owner saw as blocks and comb teeth, and twelve steps
 * are too few for a cloud's outline (OUTLINE_STEPS), so the clouds changed shape as the effects went. A
 * computer now keeps enough of both for the same clouds. A phone keeps the old, cheapest volume: no phone
 * level draws the outline, and its picture is a third as wide.
 */
import { OUTLINE_STEPS } from './cloudRelief'

/**
 * The share of the picture's width and height a computer's kept clouds are drawn at. The steps hold the clouds'
 * shape, so they stay; side by side 0.28 looks the same as 0.35, which costs nearly twice as much over the old, quarter-size volume.
 */
export const KEPT_SCALE = 0.28

/** Never more than the level draws with its effects on, so a shed can only make the clouds cheaper. */
export function keptClouds(phone: boolean, levelScale: number, levelSteps: number): { scale: number; steps: number } {
  if (phone) return { scale: 0.25, steps: 12 }
  return { scale: Math.max(0.25, Math.min(KEPT_SCALE, levelScale)), steps: Math.max(12, Math.min(OUTLINE_STEPS, levelSteps)) }
}
