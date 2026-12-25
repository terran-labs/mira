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

function buildWgslF16(mesh: T.Mesh): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (f: string) => f === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), sky = new T.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; build(): void; fragmentShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return b.fragmentShader
  } finally {
    scene.remove(mesh)
  }
}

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

describe('Wave 36B compile-time terrain & sky shader pruning (#151/#445)', () => {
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

  it('prunes volcanic accent seams off non-Volcanic terrain and shoreWet off Volcanic/dry terrain', () => {
    setProfileLevel(1, 3)
    applyPlanet('archipelago', 4)
    const archSettings = currentTerrainSettings()
    const tm = createTerrainMaterial()
    const mesh = makeTerrainMesh(tm.material)
    try {
      // Archipelago: wet water sea (shoreWet present), accent = 0 (no volcanic bed seams)
      tm.setLook(archSettings.look, false, false, 99999)
      const archWgsl = buildWgslF16(mesh)
      expect(validateShaderMesh(mesh)).toEqual([])
      expect(archWgsl).toContain('terrainShoreWetEvalF16')
      expect(archWgsl).toContain('terrainShoreWetF16')
      expect(archWgsl).toContain('terrainWettedRoughF16')

      // Live toggle terrain.wetShores -> 0 prunes all shoreWet functions
      params.set(terrainWetShores.def.id, 0)
      const dryShoreWgsl = buildWgslF16(mesh)
      expect(validateShaderMesh(mesh)).toEqual([])
      expect(dryShoreWgsl).not.toContain('terrainShoreWetEvalF16')
      expect(dryShoreWgsl).not.toContain('terrainShoreWetF16')
      expect(dryShoreWgsl).not.toContain('terrainWettedRoughF16')
      params.set(terrainWetShores.def.id, 1)

      // Volcanic: lava sea -> shoreWet pruned, volcanic accent bands compiled when enabled
      applyPlanet('volcanic', 4)
      const volcSettings = currentTerrainSettings()
      tm.setLook(volcSettings.look, true, true, 99999)
      const volcWgsl = buildWgslF16(mesh)
      expect(validateShaderMesh(mesh)).toEqual([])
      expect(volcWgsl).not.toContain('terrainShoreWetEvalF16')
      expect(volcWgsl).not.toContain('terrainShoreWetF16')
      expect(volcWgsl).not.toContain('terrainWettedRoughF16')

      // Disabling volcanicAccentBands rebuilds a smaller volcanic shader without bed-seam math
      params.set(volcanicAccentBands.def.id, 0)
      const volcNoBandsWgsl = buildWgslF16(mesh)
      expect(validateShaderMesh(mesh)).toEqual([])
      expect(volcNoBandsWgsl.length).toBeLessThan(volcWgsl.length)
    } finally {
      mesh.geometry.dispose()
      tm.dispose()
    }
  })

  it('prunes dead Tier-2 cliff geology and sub-pixel micro-octaves on Mobile High while keeping Desktop full', () => {
    applyPlanet('archipelago', 4)
    const archSettings = currentTerrainSettings()

    // Mobile High (profile=1, level=3): cliffGeologyDetail=1 -> geoTier2=false, leanMobile=true
    setProfileLevel(1, 3)
    const tmMob = createTerrainMaterial()
    const meshMob = makeTerrainMesh(tmMob.material)
    let mobWgsl = ''
    let mobTier2Wgsl = ''
    try {
      tmMob.setLook(archSettings.look, false, false, 99999)
      mobWgsl = buildWgslF16(meshMob)
      expect(validateShaderMesh(meshMob)).toEqual([])

      // Explicitly raising cliffGeologyDetail -> 2 on Mobile builds full Tier-2 cleanly
      params.set(terrainCliffGeologyDetail.def.id, 2)
      mobTier2Wgsl = buildWgslF16(meshMob)
      expect(validateShaderMesh(meshMob)).toEqual([])
      expect(mobTier2Wgsl.length).toBeGreaterThan(mobWgsl.length + 1000)
    } finally {
      meshMob.geometry.dispose()
      tmMob.dispose()
    }

    // Desktop High (profile=2, level=3): cliffGeologyDetail=2 -> geoTier2=true, leanMobile=false
    setProfileLevel(2, 3)
    const tmDesk = createTerrainMaterial()
    const meshDesk = makeTerrainMesh(tmDesk.material)
    try {
      tmDesk.setLook(archSettings.look, false, false, 99999)
      const deskWgsl = buildWgslF16(meshDesk)
      expect(validateShaderMesh(meshDesk)).toEqual([])
      // Mobile High saves both Tier-2 geology AND 23/m + 1.8/m micro-octaves vs Desktop High
      expect(mobWgsl.length).toBeLessThan(deskWgsl.length - 1500)
      // Even with Tier-2 manually enabled, leanMobile still trims 23/m + 1.8/m micro-octaves vs Desktop
      expect(mobTier2Wgsl.length).toBeLessThan(deskWgsl.length)
    } finally {
      meshDesk.geometry.dispose()
      tmDesk.dispose()
    }
  })

  it('prunes ice halos, draws meteors in one loop, masks liquid media, and trims Mobile Milky Way with zero Mobile 2<->3 sky recompiles', () => {
    for (const planet of ['archipelago', 'volcanic', 'alpine'] as const) {
      applyPlanet(planet, 4)
      setProfileLevel(1, 2)
      const sky = new AlienSkyMesh()
      try {
        sky.syncShaderFeatures()
        const key2 = (sky.material as T.Material).customProgramCacheKey?.()
        const wgsl2 = buildWgslF16(sky)
        expect(validateShaderMesh(sky)).toEqual([])

        // Mobile 2 <-> 3 transition MUST keep the exact same sky cache key (#408 invariant)
        setProfileLevel(1, 3)
        sky.syncShaderFeatures()
        const key3 = (sky.material as T.Material).customProgramCacheKey?.()
        expect(key3).toBe(key2)

        // Single meteorStreakF16 call site, inside the loop
        expect((wgsl2.match(/\bmeteorStreakF16\s*\(/g) ?? []).length).toBe(2) // 1 definition + 1 call inside loop

        // Mobile lean Milky Way emits 8 galacticNoise3F16 calls (2-octave fbm) instead of 10
        expect((wgsl2.match(/\bgalacticNoise3F16\s*\(/g) ?? []).length).toBe(9) // 1 definition + 8 calls

        if (planet === 'archipelago') {
          expect(wgsl2).not.toContain('iceHaloSkyF16')
          expect(wgsl2).not.toContain('iceHaloF16')
          expect(wgsl2).not.toContain('lavaMediumGlowF16')
          expect(wgsl2).toContain('underwaterShaftsF16')
          // Forcing sunDogFrequency -> 1 compiles iceHaloSkyF16 on demand
          params.set('weather.sunDogFrequency', 1)
          sky.syncShaderFeatures()
          const forcedWgsl = buildWgslF16(sky)
          expect(validateShaderMesh(sky)).toEqual([])
          expect(forcedWgsl).toContain('iceHaloSkyF16')
          params.set('weather.sunDogFrequency', 0.5)
        } else if (planet === 'volcanic') {
          expect(wgsl2).not.toContain('iceHaloSkyF16')
          expect(wgsl2).not.toContain('iceHaloF16')
          expect(wgsl2).toContain('lavaMediumGlowF16')
          expect(wgsl2).not.toContain('underwaterShaftsF16')
        } else {
          // Alpine: snowLine < 1.5 -> physical iceHaloSkyF16 kept, legacy iceHaloF16 pruned (sunLook=4)
          expect(wgsl2).toContain('iceHaloSkyF16')
          expect(wgsl2).not.toContain('iceHaloF16')
          expect(wgsl2).not.toContain('lavaMediumGlowF16')
        }
      } finally {
        ;(sky.material as T.Material).dispose()
        sky.geometry.dispose()
      }
    }

    // Desktop High preserves full 3-octave Milky Way (10 galacticNoise3F16 calls)
    applyPlanet('archipelago', 4)
    setProfileLevel(2, 3)
    const deskSky = new AlienSkyMesh()
    try {
      deskSky.syncShaderFeatures()
      const deskWgsl = buildWgslF16(deskSky)
      expect(validateShaderMesh(deskSky)).toEqual([])
      expect((deskWgsl.match(/\bgalacticNoise3F16\s*\(/g) ?? []).length).toBe(11) // 1 definition + 10 calls
      expect(deskWgsl).not.toContain('iceHaloF16')
    } finally {
      ;(deskSky.material as T.Material).dispose()
      deskSky.geometry.dispose()
    }
  })
})
