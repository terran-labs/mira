/**
 * The grottos wait for their place in the entry (#904). The bug this would catch is one a player
 * meets: grottos left standing as the last world or setting had them.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { Grottos, worldGrottoSeed } from '../../src/world/terrain/Grottos'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(worldGrottoSeed.def.id, worldGrottoSeed.def.default)
})

describe('the grottos', () => {
  it('leave a changed setting to the rebuild that is coming, and take it up when none is', () => {
    applyPlanet('archipelago', 4)
    const data = generateTerrain(4, currentTerrainSettings()); sealSeam(data)
    const sampler = new HeightSampler(data), world = createWorld(9.81)
    const grottos = new Grottos(new THREE.Scene(), world, sampler, new THREE.PerspectiveCamera(), () => 0, (x, z) => sampler.heightAt(x, z) < 0, true)
    let coming = true
    grottos.holdRebuild = () => coming
    try {
      const before = grottos.layout()
      expect(before.length).toBeGreaterThan(0)
      params.set(worldGrottoSeed.def.id, worldGrottoSeed.value + 1)
      grottos.update()
      expect(grottos.layout()).toBe(before)
      coming = false
      grottos.update()
      expect(grottos.layout()).not.toBe(before)
      // The rebuild itself never waits.
      const second = grottos.layout()
      coming = true
      grottos.rebuild()
      expect(grottos.layout()).not.toBe(second)
    } finally { grottos.dispose(); world.free() }
  }, 60_000)
})
