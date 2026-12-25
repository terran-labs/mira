import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainWetShores } from '../../shared/previewParams'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial, terrainCliffGeologyDetail, volcanicAccentBands } from '../../src/world/terrain/material'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { validateShaderMesh } from '../lib/shaderScope'

function makeTerrainMesh(mat: T.Material): T.Mesh {
  const g = new T.PlaneGeometry(10, 10)
  const n = g.attributes.position.count
  g.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
  g.setAttribute('cavity', new T.BufferAttribute(new Float32Array(n), 1))
  g.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
  return new T.Mesh(g, mat)
}

function setProfileLevel(profile: 1 | 2, level: 0 | 1 | 2 | 3 | 4 | 5) {
  params.set(qualityProfile.def.id, profile)
  params.set(qualityLevel.def.id, level)
  const pName = profile === 1 ? 'mobile' : 'desktop'
  for (const [k, v] of Object.entries(presetFor(level, pName))) {
    if (params.get(k)) params.set(k, v)
  }
}

describe('Wave 36B terrain and sky shader variants build (#151/#445)', () => {
  afterEach(() => {
    params.set(qualityProfile.def.id, qualityProfile.def.default)
    params.set(qualityLevel.def.id, qualityLevel.def.default)
    params.set(volcanicAccentBands.def.id, volcanicAccentBands.def.default)
    params.set(terrainWetShores.def.id, terrainWetShores.def.default)
    params.set(terrainCliffGeologyDetail.def.id, terrainCliffGeologyDetail.def.default)
    if (params.get('weather.sunDogFrequency')) params.set('weather.sunDogFrequency', 0.5)
    if (params.get('terrain.dry')) params.set('terrain.dry', false)
    if (params.get('world.seaFrozen')) params.set('world.seaFrozen', false)
    applyPlanet('archipelago', 4)
  })

  it('builds a valid terrain shader on a water world, with wet shores off, on a lava world and with accent bands off', () => {
    setProfileLevel(1, 3)
    applyPlanet('archipelago', 4)
    const archSettings = currentTerrainSettings()
    const tm = createTerrainMaterial()
    const mesh = makeTerrainMesh(tm.material)
    try {
      tm.setLook(archSettings.look, false, false, 99999)
      expect(validateShaderMesh(mesh)).toEqual([])

      params.set(terrainWetShores.def.id, 0)
      expect(validateShaderMesh(mesh)).toEqual([])
      params.set(terrainWetShores.def.id, 1)

      applyPlanet('volcanic', 4)
      const volcSettings = currentTerrainSettings()
      tm.setLook(volcSettings.look, true, true, 99999)
      expect(validateShaderMesh(mesh)).toEqual([])

      params.set(volcanicAccentBands.def.id, 0)
      expect(validateShaderMesh(mesh)).toEqual([])
    } finally {
      mesh.geometry.dispose()
      tm.dispose()
    }
  })

  it('builds a valid terrain shader on Mobile High, with full cliff geology forced on, and on Desktop High', () => {
    applyPlanet('archipelago', 4)
    const archSettings = currentTerrainSettings()
    for (const profile of [1, 2] as const) {
      setProfileLevel(profile, 3)
      const tm = createTerrainMaterial()
      const mesh = makeTerrainMesh(tm.material)
      try {
        tm.setLook(archSettings.look, false, false, 99999)
        expect(validateShaderMesh(mesh)).toEqual([])
        params.set(terrainCliffGeologyDetail.def.id, 2)
        expect(validateShaderMesh(mesh)).toEqual([])
      } finally {
        mesh.geometry.dispose()
        tm.dispose()
      }
    }
  })

  it('builds a valid sky on three planets and never changes the sky shader between Mobile Medium and High (#408)', () => {
    for (const planet of ['archipelago', 'volcanic', 'alpine'] as const) {
      applyPlanet(planet, 4)
      setProfileLevel(1, 2)
      const sky = new AlienSkyMesh()
      try {
        sky.syncShaderFeatures()
        const key2 = (sky.material as T.Material).customProgramCacheKey?.()
        expect(validateShaderMesh(sky)).toEqual([])

        // A different key here means the sky recompiles in view when the governor moves a phone
        // between Medium and High.
        setProfileLevel(1, 3)
        sky.syncShaderFeatures()
        expect((sky.material as T.Material).customProgramCacheKey?.()).toBe(key2)

        if (planet === 'archipelago') {
          // Turning sun dogs on adds the ice halo to the sky; it must still build.
          params.set('weather.sunDogFrequency', 1)
          sky.syncShaderFeatures()
          expect(validateShaderMesh(sky)).toEqual([])
          params.set('weather.sunDogFrequency', 0.5)
        }
      } finally {
        ;(sky.material as T.Material).dispose()
        sky.geometry.dispose()
      }
    }

    applyPlanet('archipelago', 4)
    setProfileLevel(2, 3)
    const deskSky = new AlienSkyMesh()
    try {
      deskSky.syncShaderFeatures()
      expect(validateShaderMesh(deskSky)).toEqual([])
    } finally {
      ;(deskSky.material as T.Material).dispose()
      deskSky.geometry.dispose()
    }
  })
})
