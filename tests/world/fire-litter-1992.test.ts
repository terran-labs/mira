import { expect, it } from 'vitest'
import { CANOPY_SCALE, packRoadCanopy, ROAD_STEPS } from '../../src/world/terrain/canopyCover'
import { LITTER_MARK, litterSites, markFireLitter, SOIL_STEP } from '../../src/world/terrain/fireLitter'
import type { TerrainData } from '../../src/world/terrain/generate'

it('leaves the road, bare glass and every soil level intact under overlapping crowns across the seam', () => {
  const data = { cell: 1, size: 16, resolution: 17 } as TerrainData
  const tree = { x: -8, y: 0, z: -8, yaw: 0, scale: 1, kind: 'araucaria' } as const
  litterSites.set(data, [tree, tree])
  const atlas = new Float32Array(16 * 16 * 4)
  for (const road of [0, 3, 64]) for (let level = 0; level <= 254; level++) {
    const value = Math.fround(packRoadCanopy(road, level / 254))
    atlas.fill(value)
    markFireLitter(data, atlas)
    const marked = atlas[4 * 255 + 2]
    const amount = marked - Math.floor(marked)
    const recovered = Math.round(Math.fround(amount * Math.fround(1 / SOIL_STEP)))
    const litter = Math.round((amount - recovered * SOIL_STEP) / LITTER_MARK)
    if (Math.floor(marked) !== road * ROAD_STEPS || recovered !== level || litter !== Number(level > 0)
      || atlas[4 * 136 + 2] !== value || atlas[2] !== marked || atlas[3] !== value
      || Math.abs(amount / CANOPY_SCALE - level / 254) > .001) throw Error('Corrupt terrain at road ' + road + ' and level ' + level)
  }
  expect(atlas[2]).toBeGreaterThan(atlas[4 * 136 + 2])
})
