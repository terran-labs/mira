import { PerspectiveCamera, Scene, type Color } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import * as orbit from '../../src/world/sky/ephemeris'
import { luminance } from '../../src/world/sky/skyMath'

it('keeps the blue sunset out of Rift shade without changing exposure or the energy in the lights', () => {
  const saved = params.snapshot('all')
  applyPlanet('ares', 102488)
  params.applySnapshot({ 'sun.dayLength': 0, 'sky.lobbyCelestial': 1, 'sky.planetaryAtmo': 1 })
  let height = 0.228
  const sky = vi.spyOn(orbit, 'surfaceSky').mockImplementation((_id, _time, _hour, _lat, _az, sun) => {
    sun.splice(0, 3, Math.sqrt(1 - height * height), height, 0)
    return []
  })
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
  const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const sample = (dust: number) => {
    params.set('sky.marsRealism', dust)
    env.update!(1, 0)
    const lights = [env.hemiSky, env.horizonColor, env.hemiGround]
    return {
      energy: lights.map((c: Color) => luminance([c.r, c.g, c.b])),
      colours: lights.map(c => c.clone()),
      direct: env.sunColor.toArray(),
      exposure: game.renderer.toneMappingExposure,
    }
  }
  try {
    for (height of [0.228, 0.84, 0, -0.1, -0.5]) {
      const original = sample(0), dusty = sample(1)
      expect(dusty.direct).toEqual(original.direct)
      expect(dusty.exposure).toBe(original.exposure)
      dusty.energy.forEach((value, i) => expect(value).toBeCloseTo(original.energy[i], 11))
      if (height === 0.228) for (const c of dusty.colours) expect(c.r).toBeGreaterThan(c.b)
      if (height === -0.5) expect(dusty.colours).toEqual(original.colours)
    }
  } finally {
    env.dispose?.()
    sky.mockRestore()
    params.applySnapshot(saved)
  }
})
