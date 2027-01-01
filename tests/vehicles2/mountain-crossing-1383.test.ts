import { afterAll, beforeAll, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { driveIn } from './caveDriveScenarios'

const saved = params.snapshot('all')
beforeAll(initPhysics)
afterAll(() => params.applySnapshot(saved, 'preset'))

it('drives the entire Alpine ridge in a Buggy, Omega Behemoth and Cyber on the tiled collider', () => {
  applyPlanet('alpine', 856324, { fresh: true, nameSeed: 625311224 })
  const data = generateTerrain(856324, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const ground = new HeightSampler(data)
  const cave = data.caverns!.find(c => c.archetype === 'grand-cathedral')!
  expect(cave.realHole).toBe(true)
  const pool = cave.mineralPool!
  const bed = supportBelowAt(data, pool.x, pool.surface, pool.z, ground.heightAt(pool.x, pool.z))
  expect(bed.kind).toBe('cave')
  expect(bed.y).toBeLessThan(pool.surface)
  const gravity = Number(params.get('world.gravity')?.value ?? 9.81)
  for (const [kind, config] of [['buggy', 0], ['omega', 1], ['cyber', 0]] as const) {
    const distance = driveIn({ cave, ground, data, label: 'Alpine', exit: false }, kind, config, gravity, true)
    expect.soft(distance + cave.portal, kind).toBeGreaterThan(cave.length)
  }
}, 60000)
