/**
 * A world stands behind the lobby and another is tapped (#1480). The tapped world must be prepared for what it holds
 * itself: the earlier one's sea, lava and stones cost a phone seconds of shaders nobody sees. And it must keep all it
 * does hold, or a shader is built in view of the player.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { Game } from '../../src/core/Game'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import type { Terrain } from '../../src/world/Terrain'
import { CaveGlowWorms } from '../../src/world/terrain/caves/glowWorms/CaveGlowWorms'
import { cavernHostsGlowWorms } from '../../src/world/terrain/caves/glowWorms/plan'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { Underwater } from '../../src/world/water/underwater'

const saved = { level: qualityLevel.value, profile: qualityProfile.value }
afterEach(() => {
  params.set(qualityLevel.def.id, saved.level)
  params.set(qualityProfile.def.id, saved.profile)
  vi.restoreAllMocks()
})
afterAll(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }) })

type Air = { waterInGraph: boolean; lavaInGraph: boolean; mireInGraph: boolean; marshMistInGraph: boolean }
const air = (u: Underwater) => {
  const { waterInGraph, lavaInGraph, mireInGraph, marshMistInGraph } = u as unknown as Air
  return { waterInGraph, lavaInGraph, mireInGraph, marshMistInGraph }
}
const phone = () => { params.set(qualityLevel.def.id, 3); params.set(qualityProfile.def.id, 1) }

/** The air as the game owns it: one Underwater for the page, whatever world stands. */
function page() {
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(60, 1, 0.1, 1000)
  const here = { kind: null as 'water' | 'lava' | null }
  const terrain = {
    wrapSize: 2048, heightAt: () => -20, liquidKindAt: () => here.kind, liquidHeightAt: () => (here.kind ? 0 : -Infinity),
  } as unknown as Terrain
  camera.position.set(0, 40, 0)
  return { scene, camera, here, make: () => new Underwater({ scene, camera } as Game, terrain) }
}

/** Change of world as the page makes it: its settings arrive one after another, and frames may fall in between. */
function tap(planet: string, effect: Underwater): void {
  const off = params.onChange(() => effect.update(1 / 60, 0))
  try { applyPlanet(planet, 4, { nameSeed: 1 }) } finally { off() }
  effect.update(1 / 60, 0)
}

describe('a world tapped in the lobby', () => {
  it.each(['moon', 'desert', 'volcanic', 'archipelago', 'ice', 'swamp', 'alpine'])('%s has the air of its own link, after the Tropic and after Fire', planet => {
    for (const before of ['archipelago', 'volcanic']) {
      const p = page()
      applyPlanet(before, 4, { nameSeed: 1 })
      const tapped = p.make()
      tapped.update(1 / 60, 0)
      tap(planet, tapped)
      tapped.forgetLobbyWorld()
      tapped.update(1 / 60, 0)
      const direct = page().make()
      direct.update(1 / 60, 0)
      try { expect(air(tapped), `${planet} after ${before}`).toEqual(air(direct)) } finally { tapped.dispose(); direct.dispose() }
    }
  })

  it('the Moon carries neither water nor lava, and rebuilds the materials that did', () => {
    const p = page()
    const rock = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardNodeMaterial())
    p.scene.add(rock)
    applyPlanet('archipelago', 4, { nameSeed: 1 })
    const effect = p.make()
    try {
      effect.update(1 / 60, 0)
      tap('moon', effect)
      expect(air(effect).waterInGraph, 'without forgetting, the Tropic sea stays in the air of the Moon').toBe(true)
      const version = rock.material.version
      effect.forgetLobbyWorld()
      expect(air(effect)).toMatchObject({ waterInGraph: false, lavaInGraph: false })
      expect(rock.material.version).toBeGreaterThan(version)
      const settled = rock.material.version
      effect.forgetLobbyWorld()
      expect(rock.material.version, 'nothing to forget, nothing to rebuild').toBe(settled)
    } finally { effect.dispose() }
  })

  it('keeps the water a saved pose or a link lands in, on a world with no sea', () => {
    const p = page()
    applyPlanet('archipelago', 4, { nameSeed: 1 })
    const effect = p.make()
    try {
      tap('desert', effect)
      p.here.kind = 'water'
      p.camera.position.set(0, -3, 0)
      effect.forgetLobbyWorld()
      expect(air(effect).waterInGraph).toBe(true)
    } finally { effect.dispose() }
  })

  it('has the sky of its own link too', () => {
    phone()
    applyPlanet('moon', 4, { nameSeed: 1 })
    const sky = new AlienSkyMesh(), colour = () => (sky.material as unknown as { colorNode: unknown }).colorNode
    sky.syncShaderFeatures()
    const own = colour()
    sky.ensureLiquidMedia(true, true)
    expect(colour(), 'an earlier sea and lava are in the sky').not.toBe(own)
    sky.forgetLiquidMedia()
    expect(colour()).toBe(own)
    // What the world has itself is not forgotten.
    applyPlanet('archipelago', 4, { nameSeed: 1 })
    sky.syncShaderFeatures()
    const sea = colour()
    sky.forgetLiquidMedia()
    expect(colour()).toBe(sea)
  })

  it('leaves out bank stones and embers where no lava flows, and keeps them on Fire', () => {
    phone()
    const make = (planet: string) => {
      applyPlanet(planet, 4, { nameSeed: 1 })
      snapSeaLevel()
      const data = generateTerrain(4, currentTerrainSettings())
      sealSeam(data)
      return data
    }
    const sampler = new HeightSampler(make('volcanic')), camera = new T.PerspectiveCamera()
    camera.position.set(0, 20, 0)
    const volcanics = new Volcanics(new T.Scene(), sampler, () => 1, () => 1, camera, () => true)
    const dress = () => volcanics as unknown as { bankRocks: unknown; bankEmbers: unknown }
    try {
      expect(volcanics.banksWanted).toBe(true)
      expect(dress().bankRocks).not.toBeNull()
      volcanics.forgetLobbyWorld()
      expect(volcanics.banksWanted, 'Fire keeps its own banks').toBe(true)
      expect(dress().bankRocks).not.toBeNull()
      sampler.data = make('archipelago')
      volcanics.rebuild()
      volcanics.forgetLobbyWorld()
      expect(volcanics.banksWanted).toBe(false)
      expect(dress()).toMatchObject({ bankRocks: null, bankEmbers: null })
      // Fire chosen later in play plants them again.
      sampler.data = make('volcanic')
      volcanics.rebuild()
      expect(volcanics.banksWanted).toBe(true)
      expect(dress().bankRocks).not.toBeNull()
    } finally { volcanics.dispose() }
  }, 120000)

  it('leaves out the glow worms where no cave holds any, and keeps them where one does', () => {
    applyPlanet('alpine', 4, { nameSeed: 1 })
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    const hosts = (data.caverns ?? []).filter(c => cavernHostsGlowWorms(data, c))
    expect(hosts.length).toBeGreaterThan(0)
    const sampler = { data }, scene = new T.Scene()
    const worms = new CaveGlowWorms(scene, sampler as unknown as HeightSampler, new T.PerspectiveCamera())
    const material = () => (worms as unknown as { material: unknown }).material
    try {
      worms.forgetLobbyWorld()
      expect(material(), 'a world that hosts them keeps their shader').not.toBeNull()
      sampler.data = { ...data, caverns: [] }
      worms.rebuild()
      worms.forgetLobbyWorld()
      expect(material()).toBeNull()
      sampler.data = data
      worms.rebuild()
      expect(material(), 'and makes it again for a later world').not.toBeNull()
    } finally { worms.dispose() }
  }, 120000)
})

it('forgets once, before the first world is prepared, and never again on that page', async () => {
  const order: string[] = []
  const system = { forgetLobbyWorld: () => { order.push('forget') }, prepareEntryMaterials: () => { order.push('prepare') } }
  const game = Object.assign(Object.create(Game.prototype), { systems: [system], backend: 'webgpu', renderer: {}, warmEntry: async () => true })
  await game.precompile()
  // Vehicles and gear are alive now: a return to the lobby and another tap is a change of world.
  await game.precompile()
  expect(order).toEqual(['forget', 'prepare', 'prepare'])
})
