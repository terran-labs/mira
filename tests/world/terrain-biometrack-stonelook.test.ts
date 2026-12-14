import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings, terrainRoadStyle } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createOpaqueStoneMaterial } from '../../src/world/terrain/BenthicReef'
import { createCaveRock, caveRockGeometry } from '../../src/world/terrain/caves/rockMaterial'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'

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

function makeStoneMesh(mat: T.Material): T.InstancedMesh {
  const g = new T.BoxGeometry(1, 1, 1)
  const n = g.attributes.position.count
  g.setAttribute('color', new T.BufferAttribute(new Float32Array(n * 3).fill(1), 3))
  g.setAttribute('surf', new T.BufferAttribute(new Float32Array(n * 2), 2))
  return new T.InstancedMesh(g, mat, 1)
}

function makeCaveMesh(mat: T.Material): T.Mesh {
  const g = caveRockGeometry('test', {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    skin: new Float32Array([0, 0, 0]),
    light: new Float32Array([1, 1, 1]),
    glow: new Float32Array([0, 0, 0]),
    volcanic: new Float32Array([0, 0, 0]),
    indices: new Uint32Array([0, 1, 2]),
    fill: new Float32Array([0, 0, 0]),
    mouth: new Float32Array([0, 0, 0]),
  })
  return new T.Mesh(g, mat)
}

describe('Wave 33A compile-time biomeTrack terrain & mobile stoneLook trim (#151/#445)', () => {
  afterEach(() => {
    params.set(terrainRoadStyle.def.id, terrainRoadStyle.def.default)
    params.set(qualityProfile.def.id, qualityProfile.def.default)
    params.set(qualityLevel.def.id, qualityLevel.def.default)
  })

  it('specializes terrain road/pad shaders on biomeTrack and rebuilds cleanly on setLook and terrain.roadStyle changes', () => {
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 3)
    applyPlanet('archipelago', 4)
    const archSettings = currentTerrainSettings()
    const tm = createTerrainMaterial()
    const mesh = makeTerrainMesh(tm.material)
    try {
      // Archipelago defaults to natural track (track=1).
      tm.setLook(archSettings.look, false, false, 99999)
      const trackColorNode = tm.material.colorNode
      const archF16 = buildWgslF16(mesh)
      expect(validateShaderMesh(mesh)).toEqual([])
      expect(archF16).toContain('terrainPadSignalsTrackF16')
      expect(archF16).not.toContain('terrainPadSignalsMadeF16')

      // Live toggle terrain.roadStyle -> 1 (forced made road) rebuilds to the made-road variant.
      params.set(terrainRoadStyle.def.id, 1)
      const madeColorNode = tm.material.colorNode
      expect(madeColorNode).not.toBe(trackColorNode)
      const madeF16 = buildWgslF16(mesh)
      expect(validateShaderMesh(mesh)).toEqual([])
      expect(madeF16).toContain('terrainPadSignalsMadeF16')
      expect(madeF16).not.toContain('terrainPadSignalsTrackF16')

      // Toggling back to 0 (planet default natural track) reuses the cached track variant.
      params.set(terrainRoadStyle.def.id, 0)
      expect(tm.material.colorNode).toBe(trackColorNode)

      // Switching world to Alpine (made road, track=0) compiles only made-road signals.
      applyPlanet('alpine', 4)
      const alpineSettings = currentTerrainSettings()
      tm.setLook(alpineSettings.look, false, false, 18)
      const alpineF16 = buildWgslF16(mesh)
      expect(validateShaderMesh(mesh)).toEqual([])
      expect(alpineF16).toContain('terrainPadSignalsMadeF16')
      expect(alpineF16).not.toContain('terrainPadSignalsTrackF16')
    } finally {
      mesh.geometry.dispose()
      tm.dispose()
    }
  })

  it('trims 21/m sand noise and laminae in stoneLook strictly on mobile while keeping desktop intact', () => {
    params.set(qualityLevel.def.id, 3)
    applyPlanet('archipelago', 4)
    const archSettings = currentTerrainSettings()

    const measure = (profileVal: 1 | 2) => {
      params.set(qualityProfile.def.id, profileVal)
      const tm = createTerrainMaterial()
      tm.setLook(archSettings.look, false, false, 99999)
      const benthicMat = createOpaqueStoneMaterial({ name: 'benthic-stone' })
      const bMesh = makeStoneMesh(benthicMat)
      const cave = createCaveRock(tm)
      const cMesh = makeCaveMesh(cave.material)
      try {
        expect(validateShaderMesh(bMesh)).toEqual([])
        expect(validateShaderMesh(cMesh)).toEqual([])
        return {
          benthicF16: buildWgslF16(bMesh),
          benthicGlsl: buildStages(bMesh, T.GLSLNodeBuilder).fragment,
          caveF16: buildWgslF16(cMesh),
          caveGlsl: buildStages(cMesh, T.GLSLNodeBuilder).fragment,
        }
      } finally {
        bMesh.geometry.dispose()
        cMesh.geometry.dispose()
        benthicMat.dispose()
        cave.dispose()
        tm.dispose()
      }
    }

    const mobile = measure(1)
    const desktop = measure(2)
    expect(mobile.benthicF16.length).toBeLessThan(desktop.benthicF16.length - 700)
    expect(mobile.benthicGlsl.length).toBeLessThan(desktop.benthicGlsl.length - 700)
    expect(mobile.caveF16.length).toBeLessThan(desktop.caveF16.length - 1000)
    expect(mobile.caveGlsl.length).toBeLessThan(desktop.caveGlsl.length - 700)
  })
})
