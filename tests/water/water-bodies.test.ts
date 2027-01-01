/**
 * Every body of water describes itself (#762, water/waterBody.ts). What must stay true:
 *  - Archipelago keeps tropical scatter and Mire keeps green water through the depth zones.
 *    (Every sea's underwater look changing.)
 *  - The glacial Alpine basin's main body is a fresh lake with the glacial scatter. (Beach
 *    turquoise under a mountain lake: the owner's complaint.)
 *  - A volcanic world's inland bodies are lava, and the lookup finds the body whose surface stands
 *    over the ground, or none above it. (Diving into lava as if into water; water in the air.)
 *  - Bodies a pass lists outright win over derived ones. (Inland lakes ignored.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { primaryWaterBody, waterBodiesOf, waterBodyAt, type WaterBody } from '../../src/world/water/waterBody'
import { GLACIAL_SCATTER, TROPICAL_SCATTER, UNDERWATER_DEFAULTS, underwaterLook } from '../../src/world/water/waterEffectsMath'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

const noLava = { lake: null, rivers: [], pools: [] }

describe('water bodies (#762)', () => {
  it('a sea world has a marine ocean', () => {
    applyPlanet('archipelago', 1, { nameSeed: 1, fresh: true })
    const world = { settings: currentTerrainSettings(), lava: noLava }
    const sea = primaryWaterBody(world, 0, 1)!
    expect(sea.kind).toBe('ocean')
    expect(sea.salinity).toBe(1)
    expect(sea.underwaterScatter).toBe(TROPICAL_SCATTER)
    expect(waterBodyAt(world, 10, 10, -5, 0, 1)).toBe(sea)
    expect(waterBodyAt(world, 10, 10, 5, 0, 1)).toBeNull()
  })

  it('keeps the Mire ocean green from the surface to the abyss (#1816)', () => {
    applyPlanet('swamp', 83514, { nameSeed: 1, fresh: true })
    const sea = primaryWaterBody({ settings: currentTerrainSettings(), lava: noLava }, 0, 1)!
    const settings = {
      ...UNDERWATER_DEFAULTS, shallow: sea.shallowColor, deep: sea.deepColor, scatter: sea.underwaterScatter,
    }
    for (const [r, g, b] of [settings.shallow, settings.deep]) expect(g).toBeGreaterThan(Math.max(r, b))
    for (const zones of [0, 1]) {
      for (const depth of [1, 17, 35]) {
        const { red, green, blue } = underwaterLook(depth, settings, undefined, zones)
        expect(green).toBeGreaterThan(Math.max(red, blue))
      }
    }
  })

  it('the glacial basin\'s water is a fresh lake', () => {
    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const world = { settings: { ...currentTerrainSettings(), alpineAscent: 1, alpineRelief: 4, alpineRevision: 1, landlocked: 0 }, lava: noLava }
    const lake = primaryWaterBody(world, 0, 1)!
    expect(lake.kind).toBe('lake')
    expect(lake.salinity).toBe(0)
    expect(lake.underwaterScatter).toBe(GLACIAL_SCATTER)
  })

  it('a volcanic world\'s inland bodies are lava', () => {
    applyPlanet('volcanic', 1, { nameSeed: 1, fresh: true })
    const world = { settings: currentTerrainSettings(), lava: { lake: { x: 0, z: 0, radius: 80, surface: 12, floor: 2 }, rivers: [], pools: [] } }
    const inland = waterBodiesOf(world, -100, 0).filter(b => b.center)
    expect(inland.map(b => b.kind)).toEqual(['lava'])
    expect(waterBodyAt(world, 10, 10, 5, -100, 0)?.kind).toBe('lava')
    expect(waterBodyAt(world, 200, 10, 5, -100, 0)).toBeNull()
  })

  it('bodies a pass lists win over derived ones', () => {
    applyPlanet('alpine', 1, { nameSeed: 1, fresh: true })
    const tarn: WaterBody = {
      id: 'tarn-0', kind: 'tarn', salinity: 0, elevation: 180, center: { x: 50, z: 50 }, radius: 60, clarity: 30,
      shallowColor: [0, 0.1, 0.1], deepColor: [0, 0, 0.05], underwaterScatter: GLACIAL_SCATTER, calmness: 1,
    }
    const world = { settings: currentTerrainSettings(), lava: noLava, waterBodies: [tarn] }
    expect(waterBodiesOf(world, -1000, 1)).toEqual([tarn])
    expect(waterBodyAt(world, 60, 40, 170, -1000, 1)).toEqual(tarn)
    expect(primaryWaterBody(world, -1000, 1)).toEqual(tarn)
  })
})
