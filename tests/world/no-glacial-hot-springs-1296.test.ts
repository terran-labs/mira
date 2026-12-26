import { expect, it } from 'vitest'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { alpineIceLine } from '../../src/world/terrain/alpineIce'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain, passesForWorld, type TerrainData, type TerrainPass } from '../../src/world/terrain/generate'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { lavaPass } from '../../src/world/terrain/lava'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const glacial = settingsForRecipe(planetById('ice')!)
const springs = (data: TerrainData) => data.lava.pools.filter(p => p.hotSpring)

// On seed 1, freeing a single former bank moved the base and put the hearth in its yard.
it.each([526290, 1])('removes only optional springs without moving the base, camp or groves on Glacial seed %i', seed => {
  // Reproduce the former survey on the same Glacial ground. Only the water pass
  // gets permission to place springs, then every later planner sees Glacial again.
  const withSprings: TerrainPass = {
    name: lavaPass.name,
    run(data) {
      const settings = data.settings
      data.settings = { ...settings, look: LOOK_ALPINE, alpineIceLine: 0 }
      lavaPass.run(data)
      data.settings = settings
    },
  }
  const passes = passesForWorld({ settings: glacial }).map(pass => pass === lavaPass ? withSprings : pass)
  const before = generateTerrain(seed, glacial, { passes })
  const after = generateTerrain(seed, glacial)
  expect(springs(before).length).toBeGreaterThan(0)
  expect(springs(after)).toEqual([])
  expect(after.lava).toEqual({ ...before.lava, pools: before.lava.pools.filter(p => !p.hotSpring) })
  expect(after.caves).toEqual(before.caves)
  expect(after.roads).toEqual(before.roads)
  expect(after.spaceBases).toEqual(before.spaceBases)

  function placements(data: TerrainData) {
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    const camp = planResidents(data, sampler).gathering
    expect(camp).toBeDefined()
    // Roots follow the restored ground wherever the former banks changed elevation.
    const flora = planGlacialFlora(sampler).map(({ y, ...plant }) => plant)
    return { hearth: camp!.hearth, approach: camp!.approach, parking: camp!.parking, flora }
  }
  expect(placements(after)).toEqual(placements(before))
})

it('keeps Glacial free of hot springs even with inland ice switched off', () => {
  expect(springs(sharedTerrain(3, { ...glacial, alpineIceLine: 0 }))).toEqual([])
  expect(springs(sharedTerrain(17, glacial))).toEqual([])
})

it('keeps the same unfrozen Alpine springs and never replaces frozen sites', () => {
  const alpine = settingsForRecipe(planetById('alpine')!)
  const warm = sharedTerrain(1, { ...alpine, alpineIceLine: 0 })
  const sites = springs(warm)
  // Put the highest spring exactly on the ice line, with lower sites still liquid.
  const snowLine = Math.max(...sites.map(p => p.surface)) / warm.layout.summitHeight
  const cold = sharedTerrain(1, { ...alpine, alpineIceLine: 1, snowLine })
  const line = Math.fround(alpineIceLine(cold))
  const liquid = sites.filter(p => Math.fround(p.surface) < line)
  expect(liquid.length).toBeGreaterThan(0)
  expect(liquid.length).toBeLessThan(sites.length)
  expect(springs(cold)).toEqual(liquid)
})
