/** Open leads in Glacial ice used to host jellyfish and mantas, including in Search. */
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { seaLeadCount, seaLeadLength, seaLeadPools, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { qualityLevel } from '../../src/core/quality'
import { GLACIAL_RESIDENTS_RECIPE } from '../../src/world/creatures/glacialFauna'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { ICE_FAMILY, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { planIce } from '../../src/world/creatures/iceFauna/plan'
import { TROPIC_SEA_FAMILY } from '../../src/world/creatures/seaFauna'
import { planTropicSea } from '../../src/world/creatures/seaFauna/world'
import { CREATURE_SOURCES, surveyDeepSea } from '../../src/world/guide/creatures'
import { creatureFinds } from '../../src/world/guide/worldIndex'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { BENTHIC_KIND, BENTHIC_STRIDE, worldReefLayout } from '../../src/world/terrain/benthic'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { planLeads } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildVentEcosystemLayout } from '../../src/world/terrain/ventFauna'
import { AbyssalFauna, layoutCell, type FaunaTerrain } from '../../src/world/water/AbyssalFauna'
import { setActiveAbyssalFauna } from '../../src/world/water/activeAbyssalFauna'
import { buildWaterBodies, waterPropertiesAt, waterWorldOf } from '../../src/world/water/waterProperties'
import { planWorldWhaleSharks } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from '../world/sharedTerrain'

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function ocean(planet: string, seed: number) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  // Make the water available even on the ice recipe. A frozen sea would mask the bug.
  const sea = { sea: seaLevel(), seaKind: 1, frozen: false }
  const index = buildWaterBodies(waterWorldOf(data, sea.sea))
  const body = { kind: 'sea', liquid: 'water', frozen: false } as const
  const probe = { body, level: sea.sea, depth: 40 }
  // A uniformly deep patch gives both species room, independent of the shape of a lead.
  const water: FaunaTerrain = {
    size: 880, lookIndex: () => data.settings.look,
    heightAt: () => sea.sea - probe.depth, liquidBodyAt: () => body, liquidLevelAt: () => sea.sea,
    waterPropertiesAt: (x, z, out) => waterPropertiesAt(index, x, z, probe, out),
  }
  return { data, sea, water, props: waterPropertiesAt(index, 0, 0, probe)! }
}

it.each([526290, 373048, 4242])('Glacial seed %i has no warm-water animals even with the ice open', seed => {
  const { data, sea, water, props } = ocean('ice', seed)
  expect(data.settings.look).toBe(4)
  expect(props.temperature).toBe('cold')
  expect(props.habitat).toMatchObject({ pelagic: true, whales: true, jellies: false, reef: false })
  for (let i = 0; i < 32; i++) {
    expect(layoutCell(water, i * 44, 0, 44, seed + i)).toEqual({ jellies: [], mantas: [] })
  }
  expect(planWorldWhaleSharks(data, sea).families).toEqual([])
  expect(TROPIC_SEA_FAMILY.matches(data)).toBe(false)
  const tropic = planTropicSea(data, sea)
  for (const group of [tropic.eels, tropic.octopuses, tropic.puffers]) expect(group.dwellers).toEqual([])
  const bed = buildSeabedLifeLayout(data, sea.sea, 1, false, true)
  // The seals' silver shoals stay. The Tropic palette includes red and gold fish.
  expect(bed.fish.length).toBeGreaterThan(0)
  expect(bed.fish.every(f => f.b > f.r && f.g > f.r)).toBe(true)
  const rocks = worldReefLayout(data, sea.sea).instances
  const kinds = new Set<number>()
  for (let i = 5; i < rocks.length; i += BENTHIC_STRIDE) kinds.add(rocks[i])
  expect(kinds.size).toBeGreaterThan(0)
  for (const kind of kinds) expect([BENTHIC_KIND.boulderCluster, BENTHIC_KIND.rockSpire]).toContain(kind)
  const vent = bed.vents[0]
  if (vent) {
    const plume = buildVentEcosystemLayout(bed.vents, vent, new HeightSampler(data), sea.sea)
    expect(plume.bubbles.length).toBeGreaterThan(0)
    expect(plume.creatures).toEqual([])
  }
})

it.each(['archipelago', 'alpine'])('%s keeps swimmers and Search drops their homes on entering Glacial', planet => {
  const { data, sea, water, props } = ocean(planet, 7)
  expect(props.habitat.jellies).toBe(true)
  expect(planWorldWhaleSharks(data, sea).families.length).toBeGreaterThan(0)
  expect(buildSeabedLifeLayout(data, sea.sea, 1, false).fish.length).toBeGreaterThan(0)

  const camera = new PerspectiveCamera()
  camera.position.y = sea.sea - 12
  const fauna = new AbyssalFauna(new Scene(), water, camera)
  const quality = qualityLevel.value
  const search = () => {
    expect(surveyDeepSea(Infinity)).toBe(true)
    return creatureFinds(CREATURE_SOURCES, camera.position, water.size!).map(f => f.name)
  }
  try {
    params.set('gfx.quality', 3)
    setActiveAbyssalFauna(fauna)
    fauna.update(0.016, [])
    expect(search()).toEqual(expect.arrayContaining(['Jellyfish', 'Manta ray']))
    for (const seed of [526290, 373048, 4242]) {
      Object.assign(water, ocean('ice', seed).water)
      fauna.update(1, [])
      expect(fauna.jellies.geometry.instanceCount).toBe(0)
      expect(fauna.mantas.geometry.instanceCount).toBe(0)
      expect(surveyDeepSea(1)).toBe(true)
      expect(search()).toEqual([])
    }
  } finally {
    setActiveAbyssalFauna(null)
    fauna.dispose()
    params.set('gfx.quality', quality)
  }
})

it('keeps reef dwellers on a Tropic seed with dens and clear sand', () => {
  const { data, sea } = ocean('archipelago', 373048)
  expect(TROPIC_SEA_FAMILY.matches(data)).toBe(true)
  const reef = planTropicSea(data, sea)
  for (const group of [reef.eels, reef.octopuses, reef.puffers]) expect(group.dwellers.length).toBeGreaterThan(0)
})

it('keeps the ice animals, polar bears and Yeti, with a narwhal pod where a lead fits it', () => {
  const { data, sea } = ocean('ice', 373048)
  expect(ICE_FAMILY.matches(data)).toBe(true)
  expect(GLACIAL_RESIDENTS_RECIPE.matches(data)).toBe(true)
  const sampler = new HeightSampler(data)
  const leads = planLeads(data, sea.sea, {
    leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value * 2.5,
    length: seaLeadLength.value, shelf: seaLeadShelf.value,
  })
  const world = iceWorldOf(data, sampler, sea.sea, undefined, leads)
  expect(planNarwhals(world, leads, data.cell)?.members.length).toBeGreaterThan(0)
  const ice = planIce(world)
  for (const group of [ice.files, ice.foxes, ice.seals]) expect(group.length).toBeGreaterThan(0)
  const residents = planResidents(data, sampler)
  expect(residents.bears.length).toBeGreaterThan(0)
  expect(residents.yeti).toBeDefined()
})
