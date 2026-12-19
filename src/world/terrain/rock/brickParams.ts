/**
 * Rock bricks on the parameter registry (#762, S3b): a switch to compare with and without, and
 * the per-level budget. The levels set the budget (src/core/quality.ts, the rock bricks block of
 * PRESET_TABLE and MOBILE_PRESET_OVERRIDES); the defaults here are High on a desktop.
 *
 * Client scope: drawing is the player's. Collision is not: every client collides with the same
 * 2 m rock wherever bricks exist on the world, whatever these say (RockBricks.ts).
 */
import { defineParam } from '../../../../shared/params'

const G = { group: 'Graphics', scope: 'client' } as const

/** 1 draws rock bricks on worlds that have them; 0 shows the height grid alone, for comparison. */
export const rockBricksOn = defineParam({
  ...G, id: 'terrain.rockBricks', label: 'Granite rock bricks on cliffs (#762)', default: 1, min: 0, max: 1, step: 1,
})
export const rockBrickTriangles = defineParam({
  ...G, id: 'terrain.rockBrickTriangles', label: 'Rock bricks: triangle budget', default: 70_000, min: 0, max: 300_000, step: 1000,
})
/** Finest lattice drawn, metres: 1, 2 or 4. */
export const rockBrickFinest = defineParam({
  ...G, id: 'terrain.rockBrickFinest', label: 'Rock bricks: finest voxel (m)', default: 1, min: 1, max: 4, step: 1,
})
export const rockBrickNear = defineParam({
  ...G, id: 'terrain.rockBrickNear', label: 'Rock bricks: 1 m detail within (m)', default: 50, min: 0, max: 300, step: 5,
})
export const rockBrickMiddle = defineParam({
  ...G, id: 'terrain.rockBrickMiddle', label: 'Rock bricks: 2 m detail within (m)', default: 160, min: 0, max: 500, step: 10,
})
export const rockBrickFar = defineParam({
  ...G, id: 'terrain.rockBrickFar', label: 'Rock bricks: drawn within (m)', default: 320, min: 0, max: 800, step: 10,
})
