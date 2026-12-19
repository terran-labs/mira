/**
 * What rock bricks may cost at each quality level, and which cube gets which detail within it
 * (#762, stage S3a). The renderer (S3b) calls `assignBrickDetail` each time the camera moves a
 * cube's distance band; it never draws more than the level's triangle budget, whatever the world.
 *
 * Each cube's cost at a level is estimated from its far (4 m) mesh, which the renderer builds for
 * every chosen cube first: each halving of the voxel about quadruples the triangles (measured on
 * Sierra 373048, 18 December 2026: about 270, 1,050 and 4,100 at most per cube at 4, 2 and 1 m).
 *
 * Detail is handed out nearest first: every cube within reach starts at the coarsest level, then
 * the nearest are refined while the budget allows. A cube that cannot be drawn at all is left
 * out from the farthest end, and a collider is only ever made for a drawn cube (S3b), so nothing
 * stands in the way that cannot be seen.
 *
 * Levels follow src/core/quality.ts LEVELS: Minimal, Low, Medium, High, Cinematic, Ultra. These
 * numbers are proposals until measured on the reference phone and become PRESET_TABLE rows with
 * registry parameters in S3b (docs/PERFORMANCE-STANDARDS.md).
 *
 * Pure: no three.js.
 */
import type { BrickVoxel } from './brickField'

export interface BrickLevelBudget {
  /** Triangles every drawn rock cube together may carry. */
  triangles: number
  /** Finest voxel this level draws. */
  finest: BrickVoxel
  /** Metres to the cube within which it may take the finest voxel, then 2 m (when finer), then 4 m. */
  nearReach: number
  middleReach: number
  /** Beyond this no rock is drawn (the height grid and the shader carry the cliff). */
  farReach: number
  /** Milliseconds of meshing the worker may be given each frame. */
  buildMsPerFrame: number
}

export const BRICK_LEVEL_BUDGETS: readonly BrickLevelBudget[] = [
  { triangles: 12_000, finest: 4, nearReach: 0, middleReach: 0, farReach: 140, buildMsPerFrame: 2 },
  { triangles: 20_000, finest: 4, nearReach: 0, middleReach: 0, farReach: 200, buildMsPerFrame: 2 },
  { triangles: 40_000, finest: 2, nearReach: 0, middleReach: 120, farReach: 260, buildMsPerFrame: 3 },
  { triangles: 70_000, finest: 1, nearReach: 50, middleReach: 160, farReach: 320, buildMsPerFrame: 4 },
  { triangles: 110_000, finest: 1, nearReach: 80, middleReach: 200, farReach: 400, buildMsPerFrame: 6 },
  { triangles: 160_000, finest: 1, nearReach: 110, middleReach: 260, farReach: 480, buildMsPerFrame: 8 },
]

export interface BrickCubeCost {
  /** Metres from the camera to the nearest point of the cube. */
  distance: number
  /** Triangles of its 4 m mesh. */
  far: number
}

/** Estimated triangles of a cube at a voxel, from its 4 m mesh. */
export function cubeTriangles(cube: BrickCubeCost, voxel: BrickVoxel): number {
  return cube.far * (voxel === 4 ? 1 : voxel === 2 ? 4 : 16)
}

/**
 * The voxel each cube is drawn at, or 0 for not drawn, under `budget`: never more than its
 * triangles in all. Ties in distance go to the lower index.
 */
export function assignBrickDetail(cubes: readonly BrickCubeCost[], budget: BrickLevelBudget): (BrickVoxel | 0)[] {
  const out: (BrickVoxel | 0)[] = cubes.map(() => 0)
  const order = cubes.map((_, i) => i).filter(i => cubes[i].distance <= budget.farReach)
    .sort((a, b) => cubes[a].distance - cubes[b].distance || a - b)
  // Every cube in reach at 4 m, nearest first, while it fits.
  let total = 0
  for (const i of order) {
    const t = cubeTriangles(cubes[i], 4)
    if (total + t > budget.triangles) break
    out[i] = 4
    total += t
  }
  // Refine nearest first: to 2 m within the middle reach, then to 1 m within the near reach.
  for (const voxel of [2, 1] as const) {
    if (budget.finest > voxel) continue
    const reach = voxel === 2 ? budget.middleReach : budget.nearReach
    for (const i of order) {
      if (cubes[i].distance > reach || out[i] === 0) continue
      const extra = cubeTriangles(cubes[i], voxel) - cubeTriangles(cubes[i], out[i] as BrickVoxel)
      if (total + extra > budget.triangles) break
      out[i] = voxel
      total += extra
    }
  }
  return out
}
