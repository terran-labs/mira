/**
 * Mire Bioluminescent Spore-Veil atmosphere invariants (#1321).
 *
 * Verifies:
 *  - Mire (terrain.look === 8) defaults to Option B (Bioluminescent Spore-Veil) identically on
 *    beta and production (#680, zero betaDefault).
 *  - Zero bleed onto Alpine, Glacial, Volcanic/Fire, Archipelago/Tropic, Desert, Obsidian,
 *    Badlands, Moon, and Mars.
 *  - No airborne spore volume follows the camera on Mire, even during world switches.
 *  - AlienSkyMesh compiles cleanly in WGSL and GLSL with zero scope errors.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Underwater } from '../../src/world/water/underwater'
import { defaultForChannel, params, spindrift } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { CLOUD_STRATA, cloudPalette, strataFor } from '../../src/fx/post/cloudLook'
import { BIOME_LOOKS } from '../../src/fx/post/looks'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { MIRE_LOOK, mireSporeVeil, mireSporeVeilActive } from '../../src/world/weather/mireSporeVeil'
import { localSolarHour } from '../../src/world/sky/localHour'
import { fogLighting, hazeNow, updateFogLighting } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { Spindrift } from '../../src/world/weather/Spindrift'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved) })

function mireSpindriftFixture(look: number, waterHeight = -Infinity) {
  const game = { scene: new T.Scene(), camera: new T.PerspectiveCamera() }
  const ground = {
    lookIndex: () => look,
    surfaceAt: (): 'grass' | 'snow' => 'grass',
    heightAt: () => 18,
    liquidHeightAt: () => waterHeight,
  }
  const system = new Spindrift(game, ground, {
    sunColor: new T.Color(1, 1, 1),
    lightDirection: new T.Vector3(0, 1, 0),
    sunDirection: new T.Vector3(0, -0.5, 0),
    horizonColor: new T.Color(0.2, 0.5, 0.4),
  })
  game.camera.position.set(0, 41.6, 0)
  return { game, ground, system }
}

describe('Mire Bioluminescent Spore-Veil atmosphere (#1321)', () => {
  it('refreshes shared materials on both legs of a Mire trip even with underwater glow off', () => {
    params.set('terrain.look', LOOK_ALPINE)
    params.set('world.seaKind', 1)
    params.set('water.mireNightGlow', 0)
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardNodeMaterial())
    scene.add(mesh)
    const terrain = { heightAt: () => -20, liquidKindAt: () => 'water', liquidHeightAt: () => 0 } as unknown as Terrain
    camera.position.y = 20
    const effect = new Underwater({ scene, camera } as Game, terrain)
    try {
      effect.update(0)
      for (const look of [MIRE_LOOK, LOOK_ALPINE]) {
        const fog = scene.fogNode, version = mesh.material.version
        params.set('terrain.look', look)
        effect.reset()
        effect.update(0)
        expect(scene.fogNode).not.toBe(fog)
        expect(mesh.material.version).toBeGreaterThan(version)
        const settled = scene.fogNode
        effect.update(0)
        expect(scene.fogNode).toBe(settled)
      }
    } finally {
      effect.dispose()
      mesh.material.dispose()
      mesh.geometry.dispose()
    }
  })

  it('activates by default on Mire identically across beta and production (#680)', () => {
    expect('betaDefault' in mireSporeVeil.def).toBe(false)
    expect(mireSporeVeil.def.default).toBe(1)
    expect(defaultForChannel(mireSporeVeil.def, 'production')).toBe(1)
    expect(defaultForChannel(mireSporeVeil.def, 'beta')).toBe(1)

    applyPlanet('swamp', 134752, { source: 'preset' })
    expect(Number(params.get('terrain.look')?.value)).toBe(MIRE_LOOK)
    expect(mireSporeVeilActive()).toBe(true)
    expect(mireSporeVeilActive(MIRE_LOOK)).toBe(true)

    // Deep emerald-teal sky scattering (G and B strongly above R).
    const rR = Number(params.get('sky.rayleighR')?.value)
    const rG = Number(params.get('sky.rayleighG')?.value)
    const rB = Number(params.get('sky.rayleighB')?.value)
    expect(rG).toBeGreaterThan(rR * 4)
    expect(rB).toBeGreaterThan(rR * 4)

    // Wispy vapour cloud strata with deep emerald-teal shadows and pale jade rims.
    const mireStrata = strataFor(MIRE_LOOK, 1.42)
    expect(mireStrata).toBe(CLOUD_STRATA[MIRE_LOOK])
    expect(mireStrata.billow).toBeLessThanOrEqual(0.15)
    const pal = cloudPalette(mireStrata, 0)
    expect(pal.lit[1]).toBeGreaterThan(pal.lit[0] * 2)
    expect(pal.shade[1]).toBeGreaterThan(pal.shade[0] * 2)
    expect(BIOME_LOOKS.swamp.contrast).toBeGreaterThanOrEqual(0.35)

    // Cleanly disables when toggled off.
    params.set(mireSporeVeil.def.id, 0)
    expect(mireSporeVeilActive()).toBe(false)
    expect(mireSporeVeilActive(MIRE_LOOK)).toBe(false)
  })

  it('thins the haze and low banks only through the middle of the local day on Mire (#1824)', () => {
    const previousHour = localSolarHour.value
    applyPlanet('swamp', 7, { source: 'preset' })
    const banks = createFogBanks({ size: 0 } as Terrain)
    const eye = new T.Vector3()
    const sample = (hour: number) => {
      localSolarHour.value = hour
      updateFogLighting(0) // Isolate the solar hour from the general night fade.
      banks.update(hour, eye)
      const { x, y } = banks.input.weights.value
      return [fogLighting.densityScale, hazeNow().density, x, y]
    }
    try {
      const morning = sample(7), evening = sample(18)
      for (const hour of [12, 15]) {
        sample(hour).forEach((value, i) => {
          expect(value).toBeGreaterThan(0)
          expect(value).toBeLessThan(Math.min(morning[i], evening[i]))
        })
      }
      expect(sample(12 + 24)).toEqual(sample(12))
      applyPlanet('alpine', 7, { source: 'preset' })
      expect(sample(12)[0]).toBe(sample(7)[0])
    } finally {
      banks.dispose()
      localSolarHour.value = previousHour
      params.applySnapshot(saved)
      updateFogLighting(0)
    }
  })

  it('never bleeds onto any non-Mire biome', () => {
    const nonMire = PLANETS.filter(p => p.id !== 'swamp')
    expect(nonMire.map(p => p.id)).toEqual(
      expect.arrayContaining(['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'ares']),
    )
    for (const planet of nonMire) {
      const look = RECIPE_IDS.indexOf(planet.id as (typeof RECIPE_IDS)[number])
      expect(look).not.toBe(MIRE_LOOK)
      applyPlanet(planet.id, 7, { source: 'preset' })
      expect(mireSporeVeilActive(), `${planet.id} active look`).toBe(false)
      expect(mireSporeVeilActive(look), `${planet.id} explicit look`).toBe(false)
    }
  })

  it('keeps the camera volume exclusive to snow worlds, including at depth on Mire', () => {
    params.set(spindrift.def.id, 2)
    for (const look of [0, 1, 3, 5, 6, 7, MIRE_LOOK, 9]) {
      const other = mireSpindriftFixture(look)
      try {
        expect([...other.system.precompileMeshes()]).toHaveLength(0)
        for (const y of [26, -56.2]) {
          other.game.camera.position.set(909.9, y, 94.7)
          other.system.update(1)
          expect(other.system.motes.visible || other.system.ribbons.visible).toBe(false)
        }
      } finally {
        other.system.dispose()
      }
    }

    // Glacial and snowy Alpine keep normal snow behavior untouched.
    params.set(spindrift.def.id, 2)
    for (const snowLook of [LOOK_GLACIAL, LOOK_ALPINE]) {
      const snow = mireSpindriftFixture(snowLook)
      try {
        expect([...snow.system.precompileMeshes()]).toEqual([snow.system.ribbons, snow.system.motes])
      } finally {
        snow.system.dispose()
      }
    }
  })

  it('compiles AlienSkyMesh with Mire Spore-Veil dome cloud uniforms cleanly in WGSL and GLSL', () => {
    for (const [lang, Builder] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
      const sky = new AlienSkyMesh()
      try {
        const { vertex, fragment } = buildStages(sky, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      } finally {
        sky.geometry.dispose()
        ;(sky.material as T.Material).dispose()
      }
    }
  })
})
