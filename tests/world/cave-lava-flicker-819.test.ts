/**
 * Lava inside caves flickers in a world that also has springs (#819). The bug this catches: the shell
 * once built over each spring drove the cave rock's clock, and without it every cave's lava stood still.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

describe('cave lava (#819)', () => {
  it('keeps flickering in a world that also has springs', () => {
    applyPlanet('volcanic', 4, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    const ground = new HeightSampler(data)
    const physics = createWorld(9.81), scene = new THREE.Scene()
    const look = createTerrainMaterial(), rock = createCaveRock(look)
    const caverns = new Caverns(scene, physics, ground, undefined, look, rock)
    try {
      const before = rock.clock.value
      caverns.update(0.5)
      caverns.update(Number.NaN)
      expect(rock.clock.value).toBeCloseTo(before + 0.5)
    } finally {
      caverns.dispose(); rock.dispose(); look.dispose(); physics.free()
    }
  }, 60_000)
})
