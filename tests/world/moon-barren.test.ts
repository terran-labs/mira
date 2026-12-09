import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyChannelDefaults, params } from '../../shared/params'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { FLORA } from '../../src/world/terrain/flora'
import { forestPass } from '../../src/world/terrain/forest'
import { buildGrottoLayout, worldGrottos } from '../../src/world/terrain/Grottos'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyChannelDefaults('production')
  applyPlanet('volcanic', 1)
  params.set(worldGrottos.def.id, worldGrottos.def.default)
})

describe('airless Moon (#478) and barren Mars (#485) spawn zero flora', () => {
  it.each([
    { id: 'moon' as const, look: 7 },
    { id: 'ares' as const, look: 9 },
  ])('$id (look $look) spawns zero mushrooms, grottos, trees, or ground cover across prod and beta channels', ({ id, look }) => {
    const world = PLANETS.find(p => p.id === id)
    expect(world).toBeDefined()
    expect(world!.values['terrain.look']).toBe(look)
    expect(world!.values['terrain.treeCover']).toBe(0)
    expect(world!.values['terrain.groundCover']).toBe(0)
    expect(world!.values['world.grottos']).toBe(0)

    // Ground cover flora table has zero layers for both Moon (7) and Mars (9).
    expect(FLORA[look].layers(100)).toHaveLength(0)

    for (const channel of ['production', 'beta'] as const) {
      applyChannelDefaults(channel)
      applyPlanet(id, 1)
      expect(worldGrottos.value, `${channel} channel keeps world.grottos off on ${id}`).toBe(0)

      const data = sharedTerrain(1, currentTerrainSettings())
      expect(data.trees.length, `${channel} channel spawns 0 trees on ${id}`).toBe(0)

      const s = new HeightSampler(data)
      const n = new THREE.Vector3()
      const heightAt = (x: number, z: number) => s.heightAt(x, z)
      const slopeAt = (x: number, z: number) => 1 - s.normalAt(x, z, n).y
      const liquidTop = () => -80
      const wet = () => false

      // Even if a caller forces treatment 1..4 at maximum density, Moon and Mars stay barren.
      for (let treatment = 0; treatment <= 4; treatment++) {
        const sites = buildGrottoLayout(data, heightAt, slopeAt, liquidTop, wet, treatment, 0, 1)
        expect(sites, `${channel} ${id} treatment=${treatment}`).toHaveLength(0)
      }

      // Even if treeCover is forced > 0, forestPass emits zero trees.
      const forced = { ...data, settings: { ...data.settings, treeCover: 1 } }
      forestPass.run(forced)
      expect(forced.trees.length, `${channel} ${id} forced treeCover`).toBe(0)
    }
  })
})
