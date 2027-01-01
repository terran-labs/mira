/**
 * The native plants of Fire's obsidian country (issues #864, #1093): how many a world has, and what they may cost
 * on this device.
 *
 * No renderer imports here: the room server loads this file, so that it can check the first of them.
 */
import { defineParam } from './params'

/**
 * How many of those plants the world has. World scoped, so every player in a room has the same ones.
 * Less leaves out whole groups and moves none of the rest, so the ground opens between them. 0 grows none.
 * Not one of the terrain's settings: a change there makes the whole world again and ends a race.
 */
export const obsidianFloraDensity = defineParam<number>({
  id: 'flora.obsidianDensity', label: 'Obsidian country plants: how many', group: 'World', scope: 'world',
  default: 1, min: 0, max: 1, step: 0.05,
})

// The two below are owned by the graphics level (PRESET_TABLE in src/core/quality.ts) and change only what is drawn.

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
