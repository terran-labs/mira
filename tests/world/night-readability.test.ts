import { Color, HemisphereLight, PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { skyStarlightBrightness } from '../../shared/previewParams'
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
  // Freeze wall-clock time so spaceWeather(dayNow()) does not drift between phase samples.
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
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
        // A linear response below one display code at sRGB black is effectively lost. Calibrated at night
        // level 1; the owner tunes the night level (0.25 since 15 December 2026, #715), and the night's
        // light on rock scales with it, so the expectation moves with the registry.
        const displayStep = skyStarlightBrightness.def.default / (255 * 12.92)
        expect(direct.g).toBeGreaterThan(displayStep)
        // Shade under the moon is cobalt (#1844), so it is the blue the screen still shows there.
        if (celestial) expect(Math.max(ambient.g, ambient.b)).toBeGreaterThan(displayStep)
        else expect(ambient.g).toBeGreaterThan(0)
        return direct.g + ambient.g
      })
      // Graduated uniform starlight night (#659, sky.starlightNight = 1) keeps midnight steady across moon phases.
      expect(samples[1]).toBeCloseTo(samples[0], 9)
    }
    // Legacy moon-phase path (sky.starlightNight = 0) still scales midnight brightness with phase.
    params.set('sky.starlightNight', 0)
    params.set('sky.lobbyCelestial', 1)
    params.set('sky.planetaryAtmo', 1)
    const legacy = [0, 1].map(phase => {
      orbitSpy.mockImplementation((_id, _time, _hour, _lat, _az, sun) => {
        sun.splice(0, 3, 0, -1, 0)
        return [{ id: 'moon', direction: [0, 1, 0], light: [0, -1, 0], phase,
          radius: 0.25, orbitalRadius: 0.25, color: 0xffffff, parent: false }]
      })
      env.update!(1, 0)
      return env.sunColor.clone().multiply(basalt).g + hemi.color.clone().multiply(basalt).g
    })
    expect(legacy[1]).toBeGreaterThan(legacy[0])
  } finally {
    nowSpy.mockRestore()
    orbitSpy.mockRestore()
    env.dispose?.()
    params.applySnapshot(saved)
  }
})

it.each(PLANETS)('lights the road through dusk on $label', recipe => {
  const saved = params.snapshot('all')
  applyPlanet(recipe.id, 4)
  params.set('sky.lobbyCelestial', 1)
  const scene = new Scene()
  const game = { scene, camera: new PerspectiveCamera(), renderer: {}, worldDrawDue: () => false }
  const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const orbitSpy = vi.spyOn(orbit, 'surfaceSky')
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
  try {
    for (const y of [1, 0.02, 0, -0.105, -0.208, -1]) {
      orbitSpy.mockImplementation((_id, _time, _hour, _lat, _az, sun) => {
        sun.splice(0, 3, Math.sqrt(1 - y * y), y, 0)
        return []
      })
      env.update!(1, 0)
      expect(env.sunDirection.y).toBe(y)
      const level = scene.userData.headlightLevel
      if (y === 1) {
        expect(level).toBe(0)
        // Keep the sun overhead and extinguish all light reaching the ground (including the #510 airless starlight floor).
        const direct = params.get('sun.intensity')!.value, ambient = params.get('sun.ambient')!.value
        const airless = params.get('light.airlessFloor')!.value
        params.set('sun.intensity', 0)
        params.set('sun.ambient', 0)
        params.set('light.airlessFloor', 0)
        env.update!(1, 0)
        expect(scene.userData.headlightLevel).toBe(1)
        params.set('sun.intensity', direct)
        params.set('sun.ambient', ambient)
        params.set('light.airlessFloor', airless)
      } else expect(level).toBe(1)
    }
  } finally {
    nowSpy.mockRestore()
    orbitSpy.mockRestore()
    env.dispose?.()
    params.applySnapshot(saved)
  }
})
