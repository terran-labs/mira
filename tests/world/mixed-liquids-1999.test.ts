import { fireLightAt } from '../../src/world/creatures/fireLight'
import { waterSeaFrozen } from '../../src/world/water/params'
import { describe, expect, it, vi } from 'vitest'
import { DirectionalLight, PerspectiveCamera, Scene, Vector4 } from 'three/webgpu'
import { lavaProximity } from '../../src/audio/WorldAudio'
import { podCorridorClear } from '../../src/bots/play/HoverPodBreach'
import { allowsUnderwaterLens } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { classifyImpact } from '../../src/gear/impact/recipes'
import { hasWaterContact } from '../../src/vehicles/buoyancy'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_VOLCANIC, terrainKind, worldSeaKind } from '../../src/world/terrain/settings'
import { bakeMapColours, MAP_GRID } from '../../src/world/terrain/mapColours'
import type { CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { fireBaseGround } from '../../src/world/terrain/fireFlora/layout'
import { flowAt } from '../../src/world/terrain/groundcover'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { describeWaterBodies } from '../../src/world/water/waterBody'
import { WaterEffects } from '../../src/world/water/WaterEffects'
import { Underwater, cameraMediumFor } from '../../src/world/water/underwater'

function fire(radius = 60) {
  const data = generateTerrain(982014, { ...defaultTerrainSettings(), look: 0, kind: KIND_VOLCANIC,
    landlocked: 1, dry: 0, riverSeating: 0 }, { size: 1024, resolution: 65, passes: [] })
  data.heights.fill(14)
  data.roadDist.fill(100)
  data.layout = { ...data.layout, summitHeight: 100 }
  const water = { x: 200, z: 200, radius, surface: 32, liquid: 'water' as const }
  const lava = { ...water, z: -200, liquid: 'lava' as const }
  data.lava = { lake: { ...lava, floor: 14 }, pools: [water], rivers: [water, lava].map(pool => ({
    liquid: pool.liquid, pool, width: 40, drops: [],
    points: [{ x: -200, z: pool.z, y: 34 }, { x: 200, z: pool.z, y: 32 }],
    bounds: { minX: -200, maxX: 200, minZ: pool.z, maxZ: pool.z },
  })) }
  const sampler = new HeightSampler(data)
  // Exercise the real ring cache, surface, waves and callers without constructing a GPU scene.
  const terrain: ProceduralTerrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    data, sampler, version: 1, inlandBoundsVer: -1, iceTop: -Infinity, heightAt: () => 14,
    // No meshes for the lens to visit. Leave the renderer absent so ice queries use their normal fallback.
    listeners: new Set(), vents: () => [], visitLensWater: () => {}, bodies: {
      sea: { kind: 'sea', liquid: 'lava', frozen: false },
      inland: { kind: 'inland', liquid: 'water', frozen: false },
      spring: { kind: 'inland', liquid: 'water', frozen: false, still: true },
    },
  })
  return { terrain, data, sampler }
}

describe('Fire with a freshwater and a molten catchment', () => {
  it('keeps both kinds through alternating lake, river, seam and cached wheel samples', () => {
    const { terrain, data } = fire()
    const first = terrain.liquidBodyAt(200, 200)
    for (const x of [200, 0, 1024, 200]) {
      expect(terrain.liquidKindAt(x, -200)).toBe('lava')
      expect(terrain.liquidKindAt(x, 200)).toBe('water')
      expect(terrain.liquidKindAt(x, 0)).toBeNull()
    }
    expect(first?.liquid).toBe('water')
    expect(describeWaterBodies(data, 0, 0).map(b => b.kind === 'lava')).toEqual([true, false])
  })

  it('keeps the river level and current across the seam until a higher still pool covers it', () => {
    const { terrain, data } = fire()
    const river = data.lava.rivers[0]
    // As on Fire 255104, the river runs 9.31 m beyond the south edge.
    const z = -data.size / 2 - 9.31
    data.lava.size = data.size
    for (const point of river.points) point.z = z
    river.bounds.minZ = river.bounds.maxZ = river.pool.z = z
    river.pool.surface = 36
    const wrapped = z + data.size
    const out = { x: 0, z: 0 }
    for (const at of [wrapped, z, wrapped + 5]) {
      const level = terrain.liquidLevelAt(0, at)
      expect(level).toBeGreaterThan(14)
      expect(terrain.liquidKindAt(0, at)).toBe('water')
      expect(terrain.liquidLevelAt(0, at)).toBe(level)
      expect(terrain.liquidFlowAt(0, at, out).x).toBeGreaterThan(0)
    }
    expect(terrain.liquidKindAt(175, wrapped)).toBe('water')
    expect(terrain.liquidLevelAt(175, wrapped)).toBe(river.pool.surface)
    expect(terrain.liquidFlowAt(175, wrapped, out)).toEqual({ x: 0, z: 0 })
  })

  it('keeps freshwater out of the molten sea lighting on both terrain meshes', () => {
    const { terrain, data } = fire()
    const material = () => ({ setGlacialField: vi.fn(), setLook: vi.fn(), setLake: vi.fn(), setInlandWater: vi.fn() })
    const near = material(), far = material()
    Object.assign(terrain, { look: far, clip: { look: near } })
    const sea = worldSeaKind.value
    try {
      worldSeaKind.value = 0
      const refresh = () => (terrain as unknown as { lightLake(): void }).lightLake()
      refresh()
      for (const m of [near, far]) {
        expect(m.setLook.mock.calls[0].slice(1, 3)).toEqual([false, true])
        expect(m.setInlandWater.mock.calls[0][0]).toContainEqual(expect.objectContaining({ x: 200, z: 200 }))
        expect(m.setLake).toHaveBeenCalledWith(200, -200, 60, 32)
      }
      data.settings.landlocked = 0
      refresh()
      for (const m of [near, far]) expect(m.setLook.mock.calls[1].slice(1, 3)).toEqual([true, true])
    } finally { worldSeaKind.value = sea }
  })

  it('floats the wheels in water alone', () => {
    const { terrain } = fire()
    for (const z of [200, -200]) {
      // The free river drapes over the bed at 14 m, well below its planned line.
      const body = { translation: () => ({ x: 0, y: 15, z }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }) }
      expect(hasWaterContact(body as Parameters<typeof hasWaterContact>[0], terrain)).toBe(z > 0)
    }
  })

  it('hears the molten shore alone', () => {
    const { terrain } = fire()
    expect(lavaProximity(terrain, { x: 200, y: 32, z: 200 })).toBe(0)
    expect(lavaProximity(terrain, { x: 200, y: 32, z: -200 })).toBeGreaterThan(0.9)
  })

  it('prepares both sprays and sends a liquid impact to the local spray', () => {
    const { terrain } = fire()
    const spray = { prepareClimb: vi.fn() }, lavaSpray = { prepareClimb: vi.fn() }
    const effects = Object.assign(Object.create(WaterEffects.prototype), { terrain, spray, lavaSpray })
    const kind = terrainKind.value, sea = worldSeaKind.value
    try {
      terrainKind.value = KIND_VOLCANIC
      worldSeaKind.value = 0
      effects.prepareClimb()
      expect(spray.prepareClimb).toHaveBeenCalledOnce()
      expect(lavaSpray.prepareClimb).toHaveBeenCalledOnce()
      expect(classifyImpact({ x: 0, z: 200 }, false, terrain, true)).toBe('water')
      expect(classifyImpact({ x: 0, z: -200 }, false, terrain, true)).toBe('lava')
    } finally { terrainKind.value = kind; worldSeaKind.value = sea }
  })

  it('allows a regular underwater lens only in the freshwater lake', () => {
    const { terrain } = fire()
    for (const z of [200, -200]) expect(allowsUnderwaterLens(terrain, { x: 200, y: 28, z }, null, true)).toBe(z > 0)
  })

  it('switches the fog medium as the lens crosses between rivers', () => {
    const { terrain } = fire()
    const scene = new Scene(), camera = new PerspectiveCamera()
    scene.add(new DirectionalLight())
    const fog = new Underwater({ scene, camera } as Game, terrain)
    try {
      for (const z of [200, -200, 200]) {
        camera.position.set(0, 15, z)
        camera.updateMatrixWorld()
        fog.update(0.1)
        expect(cameraMediumFor(camera)?.kind).toBe(z > 0 ? 'water' : 'lava')
      }
    } finally { fog.dispose() }
  })

  it('permits a water pod run only across the deep freshwater lake', () => {
    // Fit the whole 140 m run and both wings in each lake. The river is too shallow.
    const { terrain } = fire(90)
    expect(podCorridorClear(terrain, 130, 200, 1, 0)).toBe(true)
    expect(podCorridorClear(terrain, 130, -200, 1, 0)).toBe(false)
    expect(podCorridorClear(terrain, -100, 200, 1, 0)).toBe(false)
  })

  it('draws only the molten catchment orange on the map', () => {
    const { data, sampler } = fire()
    const map = bakeMapColours(data, sampler, { sea: -Infinity, lava: true, frozen: false, snow: 100 })
    const at = (x: number, z: number) => map[Math.floor((z / data.size + 0.5) * MAP_GRID) * MAP_GRID + Math.floor((x / data.size + 0.5) * MAP_GRID)]
    expect(at(200, -200)).toBe(0xff7a1a)
    expect(at(0, -200)).toBe(at(200, -200))
    expect(at(200, 200)).not.toBe(at(200, -200))
    expect(at(0, 200)).toBe(at(200, 200))
  })

  it('keeps both lakes off dry footing and only lava in the light and warmth field', () => {
    const { sampler } = fire()
    const ground = fireBaseGround(sampler)
    expect(ground.liquid(200, 200)).toBe(32)
    expect(ground.banks.discs.map(p => p.z)).toEqual([-200])
    expect(fireLightAt(sampler, ground.banks, 264, 34, 200, false, new Vector4()).w).toBe(0)
    expect(fireLightAt(sampler, ground.banks, 264, 34, -200, false, new Vector4()).w).toBeGreaterThan(0)
    expect(ground.molten(0, 200)).toBe(-Infinity)
    expect(ground.molten(0, -200)).toBeGreaterThan(14)
    expect(flowAt(sampler, 260, 200, -1)).toBe(0)
    expect(flowAt(sampler, 0, 200, -1)).toBe(0)
    expect(flowAt(sampler, 0, -200, -1)).toBe(1)
    const survey = faunaGround(sampler, 50)
    expect(survey.stillWater(0, 0)).toBe(-Infinity)
    expect(survey.stillWater(200, 200)).toBe(32)
  })

  it('keeps cascades audible and dry sinks dark with the sea slider set to lava', () => {
    const { terrain, data } = fire()
    const sea = worldSeaKind.value
    try {
      worldSeaKind.value = 0
      for (const river of data.lava.rivers) {
        river.drops.push({ start: 0, end: 1, height: 2, steepest: { start: 0, end: 1, height: 2 } })
      }
      expect(terrain.ddgiLavaSea()).toBe(false)
      expect(terrain.waterfallProximity({ x: -200, y: 34, z: 200 })).toBe(1)
      expect(terrain.waterfallProximity({ x: -200, y: 34, z: -200 })).toBe(0)
    } finally { worldSeaKind.value = sea }
  })

  it('stops water currents alone when the world freezes', () => {
    const { terrain } = fire()
    const frozen = waterSeaFrozen.value
    try {
      waterSeaFrozen.value = true
      const out = { x: 0, z: 0 }
      expect(terrain.liquidFlowAt(0, 200, out).x).toBe(0)
      expect(terrain.liquidFlowAt(0, -200, out).x).toBeGreaterThan(0)
    } finally { waterSeaFrozen.value = frozen }
  })

  it('finds separate pools below the former sea, without wetting the hill above', () => {
    const { terrain, data } = fire()
    data.caverns = [{ pools: [
      { liquid: 'water', x: -80, z: 0, radius: 12, surface: -41, depth: 4 },
      { liquid: 'lava', x: 80, z: 0, radius: 15, surface: -39, depth: 2 },
    ] } as CavernPlacement]
    expect(terrain.liquidLevelAt(-80, 0)).toBe(-41)
    expect(terrain.liquidKindAt(-80, 0)).toBe('water')
    expect(terrain.liquidKindAt(80, 0)).toBe('lava')
    expect(terrain.liquidKindAt(0, 0)).toBeNull()
    expect(terrain.liquidHeightAt(-80, 0, 14)).toBeLessThan(14)
    const ground = fireBaseGround({ data })
    expect(ground.liquid(-80, 0)).toBe(-41)
    expect(ground.molten(-80, 0)).toBe(-Infinity)
    expect(ground.molten(80, 0)).toBe(-39)
    expect(ground.liquid(0, 0)).toBe(-Infinity)
  })
})
