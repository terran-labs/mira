import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { alpineLandformPass } from '../../src/world/terrain/alpineLandform'
import { defaultPasses, generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'

const alpine = PLANETS.find(planet => planet.id === 'alpine')!

describe('Alpine launch landforms', () => {
  it.each([1, 373048])('shapes seed %i while preserving the launch surface, road grid and water beds', seed => {
    const snapshot: { heights?: Float32Array } = {}
    const passes = defaultPasses().map(pass => pass === alpineLandformPass ? {
      name: pass.name,
      run(data: TerrainData) {
        snapshot.heights = data.heights.slice()
        pass.run(data)
      },
    } : pass)
    const data = generateTerrain(seed, { ...settingsForRecipe(alpine), alpineAscent: 1 }, { passes })
    const native = snapshot.heights
    expect(native).toBeDefined()
    if (!native) return
    const changed = data.heights.some((height, i) => height !== native[i])
    expect(changed).toBe(true)
    expect(data.heights.every((height, i) => height <= native[i])).toBe(true)
    expect(data.heights.every((height, i) => data.roadDist[i] > ROAD_FLAT_HALF + ROAD_SHOULDER || height === native[i])).toBe(true)

    const previous = new HeightSampler({ ...data, heights: native })
    const current = new HeightSampler(data)
    expect(materializationPointOf(current)).toEqual(materializationPointOf(previous))
    const { x, z } = materializationPointOf(current)
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4
      const px = x + Math.cos(angle) * 6.8, pz = z + Math.sin(angle) * 6.8
      expect(current.heightAt(px, pz)).toBe(previous.heightAt(px, pz))
    }
    for (const pool of [data.lava.lake, ...data.lava.pools]) {
      if (!pool) continue
      for (const [dx, dz] of [[0, 0], [.75, 0], [-.75, 0], [0, .75], [0, -.75]]) {
        const px = pool.x + pool.radius * dx, pz = pool.z + pool.radius * dz
        expect(current.heightAt(px, pz)).toBe(previous.heightAt(px, pz))
      }
    }
  })
})
