/**
 * Night & pre-dawn twilight terrain readability invariants (#696):
 *
 * Bugs these catch:
 * 1. Obsidian's diffuse albedo dropping into sub-1% Vantablack so starlight, twilight, and vehicle
 *    headlights crush slopes and roads into unreadable RGB < 8 black once milky fog is removed (#683).
 * 2. Starlight directional key dividing by midnight `nightRefExp` instead of `liveExposure` during
 *    pre-dawn/post-dusk twilight (sunY ~ -0.091, exposure ~ 0.45), collapsing 3D terrain relief by ~5x.
 * 3. Headlight beam boost failing to compensate when bright twilight horizons pull auto-exposure
 *    below 1.2 while leaving dusk (>= 1.4) and deep-night (>= 5.0) calibration unchanged.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Color, HemisphereLight, PerspectiveCamera, Scene } from 'three/webgpu'
import { params } from '../../shared/params'
import { skyStarlightBrightness } from '../../shared/previewParams'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import * as orbit from '../../src/world/sky/ephemeris'
import { paletteFor } from '../../src/world/terrain/palettes'
import { NIGHT_SKY_DIR_Y, starlightAlbedoScale } from '../../src/world/sky/starlightNight'
import { twilightBeamBoost } from '../../src/vehicles/effects/index'

afterEach(() => {
  applyPlanet('volcanic', 1)
})

describe('Obsidian twilight and midnight terrain readability (#696)', () => {
  it('keeps Obsidian dark yet physically reflective above sub-1% black so terrain and headlights read', () => {
    const obs = paletteFor(5)
    const desert = paletteFor(1)
    const darkRock = new Color(obs.darkRockA)
    const groundDark = new Color(obs.groundDark)
    const groundLight = new Color(obs.groundLight)
    const roadLight = new Color(obs.roadLight)
    const desertGround = new Color(desert.groundDark)

    // Still genuinely dark volcanic glass (much darker than Desert soil)...
    expect(groundLight.g).toBeLessThan(desertGround.g * 0.35)
    // ...but never sub-1% Vantablack that crushes diffuse shading and headlights to pure black.
    expect(darkRock.g).toBeGreaterThan(0.005)
    expect(groundDark.g).toBeGreaterThan(0.015)
    expect(groundLight.g).toBeGreaterThan(0.04)
    expect(roadLight.g).toBeGreaterThan(0.08)

    // Standard worlds (nightSkyFill = 0.38) stay exact 1.0; Obsidian (1.8) receives dark-glass lift.
    expect(starlightAlbedoScale(0.38)).toBe(1)
    expect(starlightAlbedoScale(1.8)).toBeGreaterThan(2.8)
  })

  it('keeps Obsidian terrain, road, and 3D starlight key clearly readable at pre-dawn sunY = -0.091 and midnight', () => {
    const saved = params.snapshot('all')
    applyPlanet('obsidian', 685348, { timeOfDay: 5.62 })
    params.set('sun.dayLength', 0)
    const scene = new Scene()
    const renderer = { toneMappingExposure: 1 }
    const game = { scene, camera: new PerspectiveCamera(), renderer, worldDrawDue: () => false }
    const terrain = { size: 2048, heightAt: () => 260 }
    const env = createEnvironment(game as unknown as Game, terrain as unknown as Terrain)
    const orbitSpy = vi.spyOn(orbit, 'surfaceSky')
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const groundDark = new Color(paletteFor(5).groundDark)
    const roadLight = new Color(paletteFor(5).roadLight)
    const hemi = scene.children.find(o => o instanceof HemisphereLight)!
    // Calibrated at night level 1 (#696). The owner tunes the night level (0.25 since 15 December 2026,
    // "0.25, moody", #715) and exposed ground scales with it, so the margins move with the registry.
    const displayStep = skyStarlightBrightness.def.default / (255 * 12.92)
    try {
      for (const sunY of [-0.091, -0.5]) {
        orbitSpy.mockImplementation((_id, _time, _hour, _lat, _az, sun) => {
          sun.splice(0, 3, Math.sqrt(1 - sunY * sunY), sunY, 0)
          return []
        })
        env.update!(1, 0)
        const exp = renderer.toneMappingExposure
        const exposedDirectG = exp * env.sunColor.g * NIGHT_SKY_DIR_Y
        const exposedHemiG = exp * hemi.color.g
        const exposedTotalG = exposedDirectG + exposedHemiG

        // Exposed ground and road response must clear well above a single display code step (not RGB 1-2 black).
        expect((exposedTotalG / Math.PI) * groundDark.g, `sunY=${sunY} groundDark`).toBeGreaterThan(displayStep * 20)
        expect((exposedTotalG / Math.PI) * roadLight.g, `sunY=${sunY} roadLight`).toBeGreaterThan(displayStep * 80)
        // Directional starlight key stays calibrated to liveExposure (never crushed 5x by twilight auto-exposure):
        // at sunY = -0.091 moonAmount is ~0.21 (~10% key share vs ~2% crushed); at midnight (-0.5) full ~50%.
        const minKeyShare = sunY < -0.25 ? 0.38 : 0.08
        expect(exposedDirectG / exposedTotalG, `sunY=${sunY} 3D key share`).toBeGreaterThan(minKeyShare)
      }
    } finally {
      nowSpy.mockRestore()
      orbitSpy.mockRestore()
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('compensates headlight beams when bright twilight horizons pull exposure below 1.2 while preserving dusk/night calibration', () => {
    expect(twilightBeamBoost(0, 0.45)).toBe(1)
    expect(twilightBeamBoost(1, 0.45)).toBeGreaterThan(2.6)
    expect(twilightBeamBoost(1, 0.45)).toBeLessThanOrEqual(3.5)
    expect(twilightBeamBoost(1, 1.4)).toBeCloseTo(1.45, 5)
    expect(twilightBeamBoost(1, 8.0)).toBeCloseTo(1.15, 5)
  })
})
