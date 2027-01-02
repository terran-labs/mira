/**
 * Far terrain as error-bounded RTIN chunks (#762): the switch and the screen error budget.
 *
 * Client scope: how the ground is drawn is the player's; the ground itself (heights, collision) is
 * the same with it on or off. The same defaults on every channel.
 */
import { defineParam } from '../../../../shared/params'

/** 1 draws the far terrain as static error-bounded chunks; 0 is the shipped clipmap to the horizon. */
export const rtinOn = defineParam({
  id: 'terrain.rtin', label: 'Far terrain keeps its shape (error-bounded chunks)', group: 'Terrain', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
/** Most a chunk's shape may be off on screen, in pixels: each chunk takes the coarsest level within it. */
export const rtinPixels = defineParam({
  id: 'terrain.rtinPixels', label: 'Far terrain: screen error budget (px)', group: 'Terrain', scope: 'client',
  default: 1.5, min: 0.5, max: 8, step: 0.25,
})
/**
 * The finest level held, metres of error (1, 2, 4 or 8). Set by the quality level (quality.ts): a
 * phone at Medium keeps 8 m and 4 m only, so it neither builds nor holds the finer meshes.
 */
export const rtinFinest = defineParam({
  id: 'terrain.rtinFinest', label: 'Far terrain: finest level kept (m)', group: 'Terrain', scope: 'client',
  default: 1, min: 1, max: 8, step: 1,
})
/**
 * Silhouette-curvature and slope-gradient weighting for RTIN screen-space error (#1840):
 * 1 tightens sky-silhouette ridges and steep walls while relaxing flat valley interiors;
 * 0 restores the uniform pixel budget across all chunks.
 */
export const rtinSilhouetteWeight = defineParam({
  id: 'terrain.rtinSilhouetteWeight', label: 'Far terrain: silhouette & slope weighting', group: 'Terrain', scope: 'client',
  default: 1, min: 0, max: 1.5, step: 0.05,
})
/** Minimum screen-space error multiplier on sky-silhouette ridges (~0.5 px effective error at 1.0 px budget, #1840). */
export const rtinSilhouetteFloor = defineParam({
  id: 'terrain.rtinSilhouetteFloor', label: 'Far terrain: silhouette error factor', group: 'Terrain', scope: 'client',
  default: 0.5, min: 0.25, max: 1, step: 0.05,
})
/** Maximum screen-space error multiplier on flat valley interiors so total triangles stay bounded (#1840). */
export const rtinValleyRelax = defineParam({
  id: 'terrain.rtinValleyRelax', label: 'Far terrain: flat valley error factor', group: 'Terrain', scope: 'client',
  default: 2.0, min: 1, max: 3.5, step: 0.1,
})

/**
 * Whether far chunks are built and drawn this frame (RtinTerrain sets it). The clipmap stops its
 * rings at the grid's spacing only while this holds, so the horizon never goes missing while the
 * terrain worker is still building the chunks (rtinWorkerClient.ts).
 * `finest`: the finest level of the chunks that are drawn, which a change of quality moves only when its own are here.
 */
export const rtinDrawn = { ready: false, finest: 1 }
