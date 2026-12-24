/**
 * #819: nothing is built over a mountain spring. The owner, 24 December 2026: "Why do you still have
 * the Eskimo hut shape for every single cave that water flows out of?"
 *
 * Holds two things a player would see: a spring is open to the sky in every world that has one, and
 * lava inside caves keeps its flicker there (the removed shell used to drive that clock).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { insideEnclosureAt } from '../../src/world/terrain/caves/enclosurePlan'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { worldEnclosures } from '../../src/world/terrain/caves/skyAccess'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function world(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return { data, ground: new HeightSampler(data) }
}

describe('mountain springs are open to the sky (#819)', () => {
  it('casts no roof, shelter or cave light over any spring', () => {
    let springs = 0
    for (const [planet, seed] of [['alpine', 349433], ['alpine', 894493], ['ice', 1], ['archipelago', 8526], ['volcanic', 1]] as const) {
      const { data, ground } = world(planet, seed)
      expect(worldEnclosures(data).length).toBe(data.caverns?.length ?? 0)
      for (const c of data.caves ?? []) {
        // A real cavern may run beside a spring; only ground of the spring's own is asked about.
        for (const back of [0, c.poolCenterBack * 0.5, c.poolCenterBack]) {
          const x = c.x - c.dirX * back, z = c.z - c.dirZ * back
          if (nearCavern(data, x, z, 2)) continue
          springs++
          expect(insideEnclosureAt(data, x, ground.heightAt(x, z) + 1, z), `${planet} ${seed} spring ${back.toFixed(0)} m in`).toBe(false)
        }
      }
    }
    expect(springs).toBeGreaterThan(5)
  }, 60_000)

  it('keeps cave lava flickering in a world that also has springs', () => {
    const { data, ground } = world('volcanic', 4)
    expect(data.caves?.length).toBeGreaterThan(0)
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
