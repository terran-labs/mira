import { Color, HemisphereLight, PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import * as orbit from '../../src/world/sky/ephemeris'
import { paletteFor } from '../../src/world/terrain/palettes'

it.each(PLANETS)('keeps $label terrain readable at midnight', recipe => {
  const saved = params.snapshot('all')
  applyPlanet(recipe.id, 4, { timeOfDay: 0 })
  params.set('sun.dayLength', 0)
  const scene = new Scene()
  const game = { scene, camera: new PerspectiveCamera(), renderer: {}, worldDrawDue: () => false }
  const terrain = { size: 2048, heightAt: () => 0 }
  const env = createEnvironment(game as unknown as Game, terrain as unknown as Terrain)
  const orbitSpy = vi.spyOn(orbit, 'surfaceSky')
  const basalt = new Color(paletteFor(Number(recipe.values['terrain.look'])).darkRockA)
  const hemi = scene.children.find(o => o instanceof HemisphereLight)!
  try {
    for (const celestial of [0, 1]) for (const atmo of [0, 1]) {
      params.set('sky.lobbyCelestial', celestial)
      params.set('sky.planetaryAtmo', atmo)
      const samples = [0, 1].map(phase => {
        orbitSpy.mockImplementation((_id, _time, _hour, _lat, _az, sun) => {
          sun.splice(0, 3, 0, -1, 0)
          return [{ id: 'moon', direction: [0, 1, 0], light: [0, -1, 0], phase,
            radius: 0.25, orbitalRadius: 0.25, color: 0xffffff, parent: false }]
        })
        env.update!(1, 0)
        const direct = env.sunColor.clone().multiply(basalt)
        const ambient = hemi.color.clone().multiply(basalt)
        // A linear response below one display code at sRGB black is effectively lost.
        const displayStep = 1 / (255 * 12.92)
        expect(direct.g).toBeGreaterThan(displayStep)
        if (celestial) expect(ambient.g).toBeGreaterThan(displayStep)
        else expect(ambient.g).toBeGreaterThan(0)
        return direct.g + ambient.g
      })
      if (celestial) expect(samples[1]).toBeGreaterThan(samples[0])
      else expect(samples[1]).toBe(samples[0]) // Legacy sky has a fixed moon.
    }
  } finally {
    orbitSpy.mockRestore()
    env.dispose?.()
    params.applySnapshot(saved)
  }
})
