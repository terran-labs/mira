import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { createWaterSurface, waterFaceVisibility } from '../../src/world/water/surface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

function buildWithF16(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

describe('underwater camera hides front-facing outside wave tops (#702)', () => {
  it('hides front-facing wave tops underwater and keeps the underside off the air side (#702, #1348)', () => {
    // Camera in air: only front-facing wave tops are visible; back-facing underside is hidden.
    expect(waterFaceVisibility(1, 0)).toBe(1)
    expect(waterFaceVisibility(-1, 0)).toBe(0)

    // Camera submerged in water: front-facing distant outside wave tops are hidden; underside is visible.
    expect(waterFaceVisibility(1, 1)).toBe(0)
    expect(waterFaceVisibility(-1, 1)).toBe(1)

    // Air side of the split-waterline feather (inWater <= 0.5): front face feathers softly while
    // the underside stays strictly hidden so grazing back faces never draw over air-side waves.
    for (const w of [0.1, 0.25, 0.5]) {
      expect(waterFaceVisibility(1, w)).toBeCloseTo(1 - w, 6)
      expect(waterFaceVisibility(-1, w)).toBe(0)
    }
    // Water side of the split-waterline feather (inWater > 0.5): underside eases smoothly from 0 to 1.
    let prevBack = 0
    for (const w of [0.6, 0.75, 0.9]) {
      expect(waterFaceVisibility(1, w)).toBeCloseTo(1 - w, 6)
      const back = waterFaceVisibility(-1, w)
      expect(back).toBeGreaterThan(prevBack)
      expect(back).toBeLessThan(1)
      prevBack = back
    }
    expect(waterFaceVisibility(1, -0.5)).toBe(1)
    expect(waterFaceVisibility(1, 1.5)).toBe(0)
    expect(waterFaceVisibility(-1, -0.5)).toBe(0)
    expect(waterFaceVisibility(-1, 1.5)).toBe(1)
  })

  it('compiles desktop sea, still, and river water surfaces cleanly on WGSL and GLSL with zero scope errors', () => {
    params.set(qualityProfile.def.id, 2)
    for (const mode of ['sea', 'still', 'river'] as const) {
      const surface = createWaterSurface(mode)
      const geo = new THREE.PlaneGeometry(16, 16, 2, 2)
      geo.setAttribute('groundHeight', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(-10), 1))
      const mesh = new THREE.Mesh(geo, surface.material)
      try {
        for (const [Builder, lang] of [
          [THREE.WGSLNodeBuilder, 'wgsl'],
          [THREE.GLSLNodeBuilder, 'glsl'],
        ] as const) {
          const stages = buildStages(mesh, Builder)
          expect(shaderScopeErrors(stages.vertex, stages.fragment, lang), `${mode} (${lang})`).toEqual([])
        }
      } finally {
        geo.dispose()
        surface.material.dispose()
      }
    }
  })

  it('compiles mobile sea and river surfaces cleanly on WGSL (f16 + f32) and GLSL with byte-identical single-pipeline shaders', () => {
    params.set(qualityProfile.def.id, 1)
    const sea = createWaterSurface('sea')
    const river = createWaterSurface('river')
    expect(sea.material).toBeInstanceOf(THREE.MeshBasicNodeMaterial)
    expect(river.material).toBeInstanceOf(THREE.MeshBasicNodeMaterial)
    const geo = new THREE.PlaneGeometry(16, 16, 2, 2)
    geo.setAttribute('groundHeight', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(-10), 1))
    const seaMesh = new THREE.Mesh(geo, sea.material)
    const riverMesh = new THREE.Mesh(geo, river.material)
    try {
      for (const [Builder, lang, f16] of [
        [THREE.WGSLNodeBuilder, 'wgsl', true],
        [THREE.WGSLNodeBuilder, 'wgsl', false],
        [THREE.GLSLNodeBuilder, 'glsl', false],
      ] as const) {
        const s = buildWithF16(seaMesh, Builder, f16)
        const r = buildWithF16(riverMesh, Builder, f16)
        expect(shaderScopeErrors(s.vertex, s.fragment, lang), `mobile sea (${lang} f16=${f16})`).toEqual([])
        expect(shaderScopeErrors(r.vertex, r.fragment, lang), `mobile river (${lang} f16=${f16})`).toEqual([])
        expect(r.vertex, `mobile sea/river vertex parity (${lang} f16=${f16})`).toBe(s.vertex)
        expect(r.fragment, `mobile sea/river fragment parity (${lang} f16=${f16})`).toBe(s.fragment)
      }
    } finally {
      geo.dispose()
      sea.material.dispose()
      river.material.dispose()
    }
  })
})
