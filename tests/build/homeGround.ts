import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { passesForWorld, playerPasses, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import type { SculptStamp } from '../../src/world/terrain/sculpt'

/** Give the cast both versions of the hill with the same openings as the driver sees. */
export function openGround(data: TerrainData) {
  for (const world of data.made ? [data.made, data] : [data]) {
    sealSeam(world)
    applyRealHoleOpenings(world)
  }
  return data
}

/** Never open a cave in sharedTerrain itself. Replay the player's passes on a fresh copy
 * before opening the caves, including the pass that carries a stroke into the saved hill. */
export function homeGround(plain: TerrainData) {
  const made = openGround(structuredClone(plain))
  function shape(sculpt: readonly SculptStamp[]) {
    const data = structuredClone(plain)
    sealSeam(data)
    const base = passesForWorld(data)
    for (const pass of playerPasses(base, { sculpt }).slice(base.length)) pass.run(data)
    data.shaped = true
    openGround(data)
    data.made = made
    return data
  }
  return { made, shape }
}
