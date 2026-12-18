import { Camera, Scene } from 'three/webgpu'
import { expect, it } from 'vitest'
import { BENTHIC_KIND, BENTHIC_STRIDE, worldReefLayout } from '../../src/world/terrain/benthic'
import { generateTerrain } from '../../src/world/terrain/generate'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { defaultTerrainSettings, KIND_ALPINE, KIND_DESERT, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { AbyssalFauna, waterDepthAt, type FaunaWater } from '../../src/world/water/AbyssalFauna'
import { planWorldWhaleSharks, whaleSharkWorldOf } from '../../src/world/water/whaleSharks/world'

const sea = { sea: 0, seaKind: 1, frozen: false }

function lakeBed(alpineRelief: number, alpineAscent = 1, kind = KIND_ALPINE) {
  const data = generateTerrain(373048, {
    ...defaultTerrainSettings(), kind, look: LOOK_ALPINE, dry: 0, alpineAscent, alpineRelief,
  }, { size: 1024, resolution: 129, passes: [] })
  // One shallow shelf and a broad deep bed, both wet at the same datum.
  for (let z = 0; z < data.resolution; z++) {
    const start = z * data.resolution
    data.heights.fill(-6, start, start + 48)
    data.heights.fill(-30, start + 48, start + data.resolution)
  }
  return data
}

it('keeps freshwater habitat and only natural solid formations in relief 4', () => {
  const data = lakeBed(4)
  const life = buildSeabedLifeLayout(data, sea.sea, sea.seaKind, sea.frozen, true)
  expect(life.cobbles.length).toBeGreaterThan(0)
  expect(life.grass.length).toBeGreaterThan(0)
  expect(life.fish.length).toBeGreaterThan(0)
  expect(life.kelp).toEqual([])
  expect(life.seaweed).toEqual([])
  expect(life.lanterns).toEqual([])
  expect(life.vents).toEqual([])

  const { instances, colliders } = worldReefLayout(data, sea.sea)
  const count = instances.length / BENTHIC_STRIDE
  expect(count).toBeGreaterThan(0)
  for (let i = 0; i < count; i++) expect(instances[i * BENTHIC_STRIDE + 5]).toBe(BENTHIC_KIND.boulderCluster)
  for (const collider of colliders) {
    expect(collider.index).toBeLessThan(count)
    expect(collider.kind).toBe(instances[collider.index * BENTHIC_STRIDE + 5])
  }
  expect(whaleSharkWorldOf(data, sea).oceanDepthAt(300, 0)).toBe(0)
  expect(planWorldWhaleSharks(data, sea).families).toEqual([])
})

it.each([[0, 0, KIND_ALPINE], [2, 1, KIND_ALPINE], [3, 1, KIND_ALPINE], [4, 0, KIND_ALPINE], [4, 1, KIND_DESERT]])(
  'retains marine habitat at relief %i, ascent %i and terrain kind %i',
  (alpineRelief, alpineAscent, kind) => {
    const data = lakeBed(alpineRelief, alpineAscent, kind)
    expect(buildSeabedLifeLayout(data, 0, 1, false).kelp.length).toBeGreaterThan(0)
    expect(whaleSharkWorldOf(data, sea).oceanDepthAt(-300, 0)).toBeGreaterThan(0)
  },
)

it('clears live abyssal draws on basin entry and restores ocean eligibility on return', () => {
  const ocean = lakeBed(3)
  const water = {
    data: ocean,
    heightAt: () => -30,
    liquidBodyAt: () => ({ kind: 'sea', liquid: 'water', frozen: false }),
    liquidLevelAt: () => 0,
  } satisfies FaunaWater
  const fauna = new AbyssalFauna(new Scene(), water, new Camera())
  try {
    expect(waterDepthAt(water, 0, 0)).toBeGreaterThan(0)
    for (const mesh of fauna.meshes) {
      mesh.geometry.instanceCount = 1
      mesh.visible = true
    }
    water.data = lakeBed(4)
    expect(waterDepthAt(water, 0, 0)).toBe(0)
    expect(fauna.needsStimuli()).toBe(false)
    fauna.update(0, [])
    for (const mesh of fauna.meshes) {
      expect(mesh.geometry.instanceCount).toBe(0)
      expect(mesh.visible).toBe(false)
    }
    water.data = ocean
    expect(waterDepthAt(water, 0, 0)).toBeGreaterThan(0)
  } finally {
    fauna.dispose()
  }
})
