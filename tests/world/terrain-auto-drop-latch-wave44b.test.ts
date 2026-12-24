/**
 * Wave 44B Automatic Quality Transition Stall fixes (#408):
 * 1. One-way session latch for `geologyOn`, `geoTier2`, `rich`, and `leanMobile` (on `qualityLevel`
 *    drops) in `src/world/terrain/material.ts`, eliminating ~1.5-2.2 s mid-drive `fragment_terrain`
 *    recompiles on every Mobile (4->3->2->1->0) and Desktop (3->2->1->0) Auto drop while preserving
 *    lean cold-entry shaders and clean upward promotion.
 * 2. Fix `'vehicle.shading'` -> `'gfx.vehicleShading'` typo in `Game.manualQualityReady()`.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import { terrainCliffGeology } from '../../shared/previewParams'
import { Game } from '../../src/core/Game'
import { QUALITY, presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { createTerrainMaterial, terrainCliffGeologyDetail } from '../../src/world/terrain/material'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildWgslF16(mesh: T.Mesh): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (f: string) => f === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sky = new T.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: T.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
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

function applyPresetLevel(profile: 1 | 2, level: QualityLevel) {
  params.set(qualityProfile.def.id, profile)
  params.set(qualityLevel.def.id, level)
  const pName = profile === 1 ? 'mobile' : 'desktop'
  for (const [k, v] of Object.entries(presetFor(level, pName))) {
    if (params.get(k)) params.set(k, v as ParamValue)
  }
}

function assertAllBackendsClean(mesh: T.Mesh, label: string): { f16Bytes: number; f32Bytes: number; glslBytes: number } {
  const f16 = buildWgslF16(mesh)
  const f32 = buildStages(mesh, T.WGSLNodeBuilder)
  const glsl = buildStages(mesh, T.GLSLNodeBuilder)
  expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${label} WGSL f16`).toEqual([])
  expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${label} WGSL f32`).toEqual([])
  expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} GLSL`).toEqual([])
  return { f16Bytes: f16.fragment.length, f32Bytes: f32.fragment.length, glslBytes: glsl.fragment.length }
}

describe('Wave 44B terrain one-way session latch & Game veil guard (#408)', () => {
  const saved = params.snapshot('all')

  afterEach(() => {
    params.applySnapshot(saved)
    applyPlanet('archipelago', 4)
  })

  it('keeps lean cold-entry shaders on Medium/Minimal and triggers zero rebuilds on Mobile and Desktop Auto drops', () => {
    applyPlanet('archipelago', 4)
    const archSettings = currentTerrainSettings()

    // 1. Cold-entry lean check: booting at Mobile Medium (cliffGeologyDetail=0) omits geology completely.
    applyPresetLevel(1, 2)
    const tmMed = createTerrainMaterial()
    const meshMed = makeTerrainMesh(tmMed.material)
    let medBytes = 0
    try {
      tmMed.setLook(archSettings.look, false, false, 99999)
      tmMed.setDetail(QUALITY[2].detail)
      medBytes = assertAllBackendsClean(meshMed, 'mobile-medium-boot').f16Bytes
    } finally {
      meshMed.geometry.dispose()
      tmMed.dispose()
    }

    // 2. Mobile Cinematic (4) -> High (3) -> Medium (2) -> Low (1) -> Minimal (0): ZERO rebuilds!
    applyPresetLevel(1, 4)
    const tmMobCin = createTerrainMaterial()
    const meshMobCin = makeTerrainMesh(tmMobCin.material)
    try {
      tmMobCin.setLook(archSettings.look, false, false, 99999)
      tmMobCin.setDetail(QUALITY[4].detail)
      const cinBytes = assertAllBackendsClean(meshMobCin, 'mobile-cinematic-boot').f16Bytes
      expect(medBytes).toBeLessThan(cinBytes - 2000)

      const v0 = tmMobCin.material.version
      const color0 = tmMobCin.material.colorNode
      for (const level of [3, 2, 1, 0] as const) {
        applyPresetLevel(1, level)
        tmMobCin.setDetail(QUALITY[level].detail)
        expect(tmMobCin.material.version, `mobile 4->${level} version`).toBe(v0)
        expect(tmMobCin.material.colorNode, `mobile 4->${level} colorNode`).toBe(color0)
      }
      // Also toggling terrain.cliffGeology off triggers zero rebuilds.
      params.set(terrainCliffGeology.def.id, false)
      expect(tmMobCin.material.version).toBe(v0)
      expect(tmMobCin.material.colorNode).toBe(color0)
      params.set(terrainCliffGeology.def.id, true)
    } finally {
      meshMobCin.geometry.dispose()
      tmMobCin.dispose()
    }

    // 3. Mobile High (3) -> Medium (2) -> Low (1) -> Minimal (0): ZERO rebuilds!
    applyPresetLevel(1, 3)
    const tmMobHigh = createTerrainMaterial()
    const meshMobHigh = makeTerrainMesh(tmMobHigh.material)
    try {
      tmMobHigh.setLook(archSettings.look, false, false, 99999)
      tmMobHigh.setDetail(QUALITY[3].detail)
      const highBytes = assertAllBackendsClean(meshMobHigh, 'mobile-high-boot').f16Bytes
      expect(medBytes).toBeLessThan(highBytes - 1000)

      const v0 = tmMobHigh.material.version
      const color0 = tmMobHigh.material.colorNode
      for (const level of [2, 1, 0] as const) {
        applyPresetLevel(1, level)
        tmMobHigh.setDetail(QUALITY[level].detail)
        expect(tmMobHigh.material.version, `mobile 3->${level} version`).toBe(v0)
        expect(tmMobHigh.material.colorNode, `mobile 3->${level} colorNode`).toBe(color0)
      }
    } finally {
      meshMobHigh.geometry.dispose()
      tmMobHigh.dispose()
    }

    // 4. Desktop High (3) -> Medium (2) -> Low (1) -> Minimal (0): ZERO rebuilds!
    applyPresetLevel(2, 3)
    const tmDeskHigh = createTerrainMaterial()
    const meshDeskHigh = makeTerrainMesh(tmDeskHigh.material)
    try {
      tmDeskHigh.setLook(archSettings.look, false, false, 99999)
      tmDeskHigh.setDetail(QUALITY[3].detail)
      assertAllBackendsClean(meshDeskHigh, 'desktop-high-boot')

      const v0 = tmDeskHigh.material.version
      const color0 = tmDeskHigh.material.colorNode
      for (const level of [2, 1, 0] as const) {
        applyPresetLevel(2, level)
        tmDeskHigh.setDetail(QUALITY[level].detail)
        expect(tmDeskHigh.material.version, `desktop 3->${level} version`).toBe(v0)
        expect(tmDeskHigh.material.colorNode, `desktop 3->${level} colorNode`).toBe(color0)
      }
    } finally {
      meshDeskHigh.geometry.dispose()
      tmDeskHigh.dispose()
    }
  })

  it('latches upward cleanly on 0 -> 1 -> 2 cliff geology promotion and stays latched on subsequent drops', () => {
    applyPlanet('archipelago', 4)
    const archSettings = currentTerrainSettings()
    applyPresetLevel(1, 2) // cliffGeologyDetail = 0
    const tm = createTerrainMaterial()
    const mesh = makeTerrainMesh(tm.material)
    try {
      tm.setLook(archSettings.look, false, false, 99999)
      const v0 = tm.material.version
      const c0 = tm.material.colorNode
      const b0 = assertAllBackendsClean(mesh, 'geo-0').f16Bytes

      // Promote 0 -> 1: latches geologyOn = true, rebuilds cleanly.
      params.set(terrainCliffGeologyDetail.def.id, 1)
      const v1 = tm.material.version
      const c1 = tm.material.colorNode
      expect(v1).toBeGreaterThan(v0)
      expect(c1).not.toBe(c0)
      const b1 = assertAllBackendsClean(mesh, 'geo-1').f16Bytes
      expect(b1).toBeGreaterThan(b0 + 1000)

      // Drop 1 -> 0: stays latched with 0 rebuilds.
      params.set(terrainCliffGeologyDetail.def.id, 0)
      expect(tm.material.version).toBe(v1)
      expect(tm.material.colorNode).toBe(c1)

      // Promote 0 -> 2: latches geoTier2 = true, rebuilds cleanly.
      params.set(terrainCliffGeologyDetail.def.id, 2)
      const v2 = tm.material.version
      const c2 = tm.material.colorNode
      expect(v2).toBeGreaterThan(v1)
      expect(c2).not.toBe(c1)
      const b2 = assertAllBackendsClean(mesh, 'geo-2').f16Bytes
      expect(b2).toBeGreaterThan(b1 + 1000)

      // Drop 2 -> 1 -> 0: stays latched with 0 rebuilds.
      params.set(terrainCliffGeologyDetail.def.id, 1)
      expect(tm.material.version).toBe(v2)
      expect(tm.material.colorNode).toBe(c2)
      params.set(terrainCliffGeologyDetail.def.id, 0)
      expect(tm.material.version).toBe(v2)
      expect(tm.material.colorNode).toBe(c2)
    } finally {
      mesh.geometry.dispose()
      tm.dispose()
    }
  })

  it('uses gfx.vehicleShading (not vehicle.shading) in Game.manualQualityReady veil guard', () => {
    const gameSrc = readFileSync(resolve(process.cwd(), 'src/core/Game.ts'), 'utf8')
    expect(gameSrc).not.toContain("'vehicle.shading'")
    expect(gameSrc).toContain("'gfx.vehicleShading'")

    // Desktop Low (1) has gfx.vehicleShading=0, Desktop Medium (2) has gfx.vehicleShading=1
    // (while headlights, landShadow, cloudShadows, ionoLayers, limbShafts are identical; only
    // gfx.vehicleShading and terrain.cliffGeologyDetail differ -> manualQualityReady MUST return false).
    params.set(qualityProfile.def.id, 2)
    const stub = {
      incompleteEntryLevel: null,
      quality: {
        getQualityState: () => ({ level: 2 as QualityLevel, easing: null, overrides: {} }),
        renderPreset: () => ({}),
      },
      scene: { userData: {} },
      manualVehicleLevels: new WeakMap(),
      postChain: { hasRenderPreset: () => true },
    }
    expect(Game.prototype.manualQualityReady.call(stub, 1)).toBe(false)
    // Mobile Medium (2) vs High (3) both have gfx.vehicleShading=2, headlights=false, landShadow=1,
    // cloudShadows=0, ionoLayers=0, limbShafts=0, and only cliffGeologyDetail differs (0 vs 1) -> false.
    params.set(qualityProfile.def.id, 1)
    expect(Game.prototype.manualQualityReady.call(stub, 3)).toBe(false)
    // Same level without easing returns true.
    expect(Game.prototype.manualQualityReady.call(stub, 2)).toBe(true)
  })
})
