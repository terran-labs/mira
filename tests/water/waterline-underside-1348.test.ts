/**
 * Issue 1348: when the lens straddles the waterline, the sea's back-facing underside must not
 * bleed into the air-side feather above the line or punch opaque pre-water sky blocks over the
 * air-side waves through refraction.ts, while genuine underwater Snell's window stays intact.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { setCopyDeviceForTest } from '../../src/core/midPassCopy'
import { undersideVisibilityCpu } from '../../src/world/water/drawnSurface'
import { createWaterSurface, waterFaceVisibility } from '../../src/world/water/surface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
  setCopyDeviceForTest(undefined)
})

function buildMaterial(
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

describe('waterline underside stays below the line across quality tiers (#1348)', () => {
  it('holds underside visibility strictly at 0 across the entire air side and eases smoothly to 1 underwater', () => {
    // Air side including exact waterline (inWater <= 0.5): zero underside contribution.
    for (const w of [-0.5, 0, 0.001, 0.1, 0.25, 0.49, 0.5]) {
      expect(undersideVisibilityCpu(w), `inWater=${w}`).toBe(0)
      expect(waterFaceVisibility(-1, w), `back inWater=${w}`).toBe(0)
    }
    // Just below the waterline: zero discontinuity (C1 start at 0.5).
    expect(undersideVisibilityCpu(0.501)).toBeLessThan(1e-4)

    // Water side of the feather (0.5 < inWater < 1): strictly increasing from 0 to 1.
    let prev = 0
    for (let i = 1; i < 20; i++) {
      const w = 0.5 + (i / 20) * 0.5
      const v = undersideVisibilityCpu(w)
      expect(v, `inWater=${w}`).toBeGreaterThan(prev)
      expect(v, `inWater=${w}`).toBeLessThan(1)
      prev = v
    }

    // Fully submerged (inWater >= 1): full underside visibility (Snell's window + TIR preserved).
    expect(undersideVisibilityCpu(1)).toBe(1)
    expect(undersideVisibilityCpu(1.5)).toBe(1)
    expect(waterFaceVisibility(-1, 1)).toBe(1)
    expect(waterFaceVisibility(1, 1)).toBe(0)
  })

  it('compiles desktop sea with and without mid-pass refraction (Minimal/WebGL2 vs Medium/High/Ultra) and gates the underside', () => {
    params.set(qualityProfile.def.id, 2)
    const geo = new THREE.PlaneGeometry(16, 16, 2, 2)
    geo.setAttribute('groundHeight', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(-10), 1))
    try {
      for (const refract of [false, true]) {
        setCopyDeviceForTest(refract ? { webkit: false, touch: false } : { webkit: true, touch: true })
        const sea = createWaterSurface('sea')
        const mesh = new THREE.Mesh(geo, sea.material)
        try {
          for (const [Builder, lang] of [
            [THREE.WGSLNodeBuilder, 'wgsl'],
            [THREE.GLSLNodeBuilder, 'glsl'],
          ] as const) {
            if (refract && lang === 'glsl') continue
            const stages = buildStages(mesh, Builder)
            expect(shaderScopeErrors(stages.vertex, stages.fragment, lang), `desktop refract=${refract} (${lang})`).toEqual([])
            // The underside gate smoothstep(0.5, 1.0, ...) must be emitted in the fragment shader.
            expect(stages.fragment, `underside smoothstep gate refract=${refract} (${lang})`).toMatch(/smoothstep\(\s*0\.5\s*,\s*1\.0\s*,/)
          }
        } finally {
          sea.material.dispose()
        }
      }
    } finally {
      geo.dispose()
    }
  })

  it('compiles mobile sea and river (f16, f32, GLSL) with the underside gate and byte-identical single-pipeline shaders', () => {
    params.set(qualityProfile.def.id, 1)
    const geo = new THREE.PlaneGeometry(16, 16, 2, 2)
    geo.setAttribute('groundHeight', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(-10), 1))
    const sea = createWaterSurface('sea')
    const river = createWaterSurface('river')
    const seaMesh = new THREE.Mesh(geo, sea.material)
    const riverMesh = new THREE.Mesh(geo, river.material)
    try {
      for (const [Builder, lang, f16] of [
        [THREE.WGSLNodeBuilder, 'wgsl', true],
        [THREE.WGSLNodeBuilder, 'wgsl', false],
        [THREE.GLSLNodeBuilder, 'glsl', false],
      ] as const) {
        const s = buildMaterial(seaMesh, Builder, f16)
        const r = buildMaterial(riverMesh, Builder, f16)
        expect(shaderScopeErrors(s.vertex, s.fragment, lang), `mobile sea (${lang} f16=${f16})`).toEqual([])
        expect(s.vertex, `mobile sea/river vertex parity (${lang} f16=${f16})`).toBe(r.vertex)
        expect(s.fragment, `mobile sea/river fragment parity (${lang} f16=${f16})`).toBe(r.fragment)
        expect(s.fragment, `mobile underside gate (${lang} f16=${f16})`).toMatch(/smoothstep\(\s*0\.5\s*,\s*1\.0\s*,/)
      }
    } finally {
      geo.dispose()
      sea.material.dispose()
      river.material.dispose()
    }
  })
})
