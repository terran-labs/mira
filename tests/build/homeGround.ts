import { layRift } from '../../src/world/riftTraffic/plan'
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

const planets = new WeakMap<TerrainData, TerrainData>()
/** A copy of the whole planet, before anything a player builds: Mars with its landing, road, town and port (#2180). */
function planetOf(plain: TerrainData): TerrainData {
  let planet = planets.get(plain)
  if (!planet) {
    planets.set(plain, planet = structuredClone(plain))
    layRift(planet, riftPlanningSea())
  }
  return structuredClone(planet)
}

export type PlayerEditOptions = Pick<GenerateOptions, 'sculpt' | 'paths' | 'pathTuning' | 'scatter' | 'scatterKeepOut'>

/**
 * Replay player-only passes onto a fresh clone of an unsealed base `plain` terrain
 * (such as one from `sharedTerrain`), matching `generateTerrain(..., options)` + `openGround`
 * without re-running the full planet generation pipeline.
 */
export function shapeOpenGround(
  plain: TerrainData,
  options?: PlayerEditOptions,
  made?: TerrainData,
): TerrainData {
  const data = planetOf(plain)
  if (!options) return openGround(data)
  const base = passesForWorld(data)
  const after = playerPasses(base, options).slice(base.length)
  if (!after.length) return openGround(data)
  sealSeam(data)
  for (const pass of after) pass.run(data)
  data.shaped = true
  openGround(data)
  if (made) data.made = made
  else data.made = openGround(planetOf(plain))
  return data
}

/** Never open a cave in sharedTerrain itself. Replay the player's passes on a fresh copy
 * before opening the caves, including the pass that carries a stroke into the saved hill. */
export function homeGround(plain: TerrainData) {
  const made = openGround(planetOf(plain))
  function shape(sculpt: readonly SculptStamp[]) {
    return shapeOpenGround(plain, { sculpt }, made)
  }
  return { made, shape }
}
