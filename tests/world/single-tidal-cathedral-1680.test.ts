/**
 * Regression invariants for #1680 (Part of #1581):
 * Every Mire world has one single vaulted Tidal Cathedral Gecko Rave (`kind: 'cave'`, `tidal` set)
 * and zero legacy bare-beach `kind: 'reef'` clusters. Search and `?meet=gecko` always route directly
 * to that single vaulted Tidal Cathedral.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { wrapCoord } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { placeFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { geckoVisit } from '../../src/world/terrain/mireFlora/geckoMeet'
import { circleSteps } from '../../src/world/terrain/mireFlora/geckoSites'
import { bloomsLaid, mireLaid } from '../../src/world/terrain/mireFlora/planting'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

describe('#1680 single vaulted Tidal Cathedral Gecko Rave on Mire', () => {
  it.each([517214, 326029, 562949, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    'spawns exactly one vaulted Tidal Cathedral and zero bare-beach reef raves on Mire seed %i',
    seed => {
      applyPlanet('swamp', seed)
      snapSeaLevel()
      const sea = seaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
      const sampler = new HeightSampler(data)
      const water = (x: number, z: number) => lavaSurfaceAt(data.lava, wrapCoord(x, data.size), wrapCoord(z, data.size), sea)
      const waterIn = (x: number, z: number, of = data) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea)
      const { plants, lobes } = mireLaid(sampler, waterIn, [])
      const blooms = bloomsLaid(sampler, waterIn, [])
      const sites = drain(circleSteps(sampler, water, plants, lobes, blooms))

      expect(sites).toHaveLength(1)
      expect(sites.some(s => s.kind === 'reef')).toBe(false)
      const [cathedral] = sites
      expect(cathedral.kind).toBe('cave')
      expect(cathedral.tidal).toBeDefined()
      expect(cathedral.tidal?.tidalHall).toBeDefined()

      // Search always yields exactly one Gecko Rave entry pointing to the Tidal Cathedral.
      const finds = placeFinds({ size: data.size, heightAt: (x, z) => sampler.heightAt(x, z), geckoRaves: sites })
      const raves = finds.filter(f => f.name === 'Gecko Rave')
      expect(raves).toHaveLength(1)
      expect(raves[0]).toMatchObject({ group: 'gathering', name: 'Gecko Rave', kind: 'Tidal Cathedral', x: cathedral.x, y: cathedral.y, z: cathedral.z })

      const fromSpawn = { x: 0, z: 0 }
      for (const query of ['Gecko Rave', 'Tidal Cathedral', 'gecko', 'rave', 'geckos', 'music', 'dj']) {
        const hit = searchFinds(finds, query, fromSpawn, data.size)
        expect(hit[0], `query "${query}" on seed ${seed}`).toMatchObject({
          name: 'Gecko Rave',
          kind: 'Tidal Cathedral',
          x: cathedral.x,
          y: cathedral.y,
          z: cathedral.z,
        })
      }

      // ?meet=gecko routes directly to the vaulted Tidal Cathedral.
      const find = geckoVisit({
        sampler,
        data,
        grove: { geckos: () => sites, waterAt: waterIn, grottos: [] },
      })
      expect(find()).toMatchObject({ x: cathedral.x, y: cathedral.y, z: cathedral.z })
    },
  )

  it('never lists legacy kind=reef sites in Search even if passed directly to placeFinds', () => {
    const finds = placeFinds({
      size: 2048,
      heightAt: () => 1,
      geckoRaves: [
        { x: -359, y: 0.4, z: -943, kind: 'reef' },
        { x: -715.4, y: 1.38, z: 50.2, kind: 'cave' },
      ],
    })
    const raves = finds.filter(f => f.name === 'Gecko Rave')
    expect(raves).toHaveLength(1)
    expect(raves[0]).toMatchObject({ name: 'Gecko Rave', kind: 'Tidal Cathedral', x: -715.4, y: 1.38, z: 50.2 })
  })
})
