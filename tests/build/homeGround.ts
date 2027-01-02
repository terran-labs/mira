import { finishRift } from '../../src/world/riftTraffic/plan'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { passesForWorld, playerPasses, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import type { SculptStamp } from '../../src/world/terrain/sculpt'
import { riftPlanningSea } from '../../src/world/terrain/terrainWorkerClient'

/** Give the cast both versions of the hill with the same openings as the driver sees. */
export function openGround(data: TerrainData) {
  for (const world of data.made ? [data.made, data] : [data]) {
    sealSeam(world)
    applyRealHoleOpenings(world)
  }
  return data
}

export type PlayerEditOptions = Pick<GenerateOptions, 'sculpt' | 'paths' | 'pathTuning' | 'scatter' | 'scatterKeepOut'>

/**
 * Replay player-only passes onto a fresh clone of an unsealed base `plain` terrain
 * (such as one from `sharedTerrain`), matching `generateTerrain(..., options)` + `openGround`
 * without re-running the full planet generation pipeline. Mars gets its canyon landing, or gives it up once somebody has
 * shaped it, as in the game (#2177). Its unshaped world is the one a newcomer is sent, which never had the landing.
 */
export function shapeOpenGround(
  plain: TerrainData,
  options?: PlayerEditOptions,
  made?: TerrainData,
): TerrainData {
  const data = shapedGround(plain, options, made)
  finishRift(data, riftPlanningSea())
  return data
}

function shapedGround(plain: TerrainData, options?: PlayerEditOptions, made?: TerrainData): TerrainData {
  const data = structuredClone(plain)
  if (!options) return openGround(data)
  const base = passesForWorld(data)
  const after = playerPasses(base, options).slice(base.length)
  if (!after.length) return openGround(data)
  sealSeam(data)
  for (const pass of after) pass.run(data)
  data.shaped = true
  openGround(data)
  if (made) data.made = made
  else data.made = openGround(structuredClone(plain))
  return data
}

/** Never open a cave in sharedTerrain itself. Replay the player's passes on a fresh copy
 * before opening the caves, including the pass that carries a stroke into the saved hill. */
export function homeGround(plain: TerrainData) {
  const made = openGround(structuredClone(plain))
  function shape(sculpt: readonly SculptStamp[]) {
    return shapeOpenGround(plain, { sculpt }, made)
  }
  return { made, shape }
}
