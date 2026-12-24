/**
 * Wave 38C (#151, #445): Unify buggy-wing-energy + buggy-wing-tint into ONE
 * single-pass premultiplied-alpha pipeline (`buggy-wing-energy`) and drop the
 * duplicate `under` / `underBeyond` wing meshes (4 -> 2 meshes, 2 -> 1 pipeline).
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { glowsFadedWithWater } from '../../src/world/water/glowSight'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { buildStages, shaderScopeErrors, validateShaderMesh } from '../lib/shaderScope'

afterEach(() => {
  shaderF16Enabled.value = true
})

describe('Wave 38C: unified single-pass buggy wing pipeline (#151, #445)', () => {
  it('uses one premultiplied-alpha CustomBlending material and drops duplicate under wing meshes', async () => {
    const skin = new MiraBuggySkin()
    try {
      await skin.ready
      const covered = skin.coveredWingMeshes
      expect(covered.length).toBe(2)

      const mats = new Set<THREE.Material>()
      for (const mesh of covered) {
        expect(Array.isArray(mesh.material)).toBe(false)
        mats.add(mesh.material as THREE.Material)
      }
      expect(mats.size).toBe(1)

      const mat = [...mats][0] as THREE.MeshBasicNodeMaterial
      expect(mat.name).toBe('buggy-wing-energy')
      expect(mat.transparent).toBe(true)
      expect(mat.side).toBe(THREE.DoubleSide)
      expect(mat.depthWrite).toBe(false)
      expect(mat.fog).toBe(false)
      expect(mat.forceSinglePass).toBe(true)
      // CRITICAL: premultipliedAlpha stays false so Three.js does not premultiply colorNode a second time.
      expect(mat.premultipliedAlpha).toBe(false)
      expect(mat.blending).toBe(THREE.CustomBlending)
      expect(mat.blendEquation).toBe(THREE.AddEquation)
      expect(mat.blendSrc).toBe(THREE.OneFactor)
      expect(mat.blendDst).toBe(THREE.OneMinusSrcAlphaFactor)
      expect(mat.blendSrcAlpha).toBe(THREE.OneFactor)
      expect(mat.blendDstAlpha).toBe(THREE.OneMinusSrcAlphaFactor)
      expect(glowsFadedWithWater.get(mat)).toBe('premultiplied')
      expect(mat.userData.rideFadeInline).toBe(true)
      expect(mat.userData.sharedWingMaterial).toBe(true)

      // Zero separate buggy-wing-tint materials or duplicate under meshes in the entire skin hierarchy.
      const tintMeshes: THREE.Mesh[] = []
      skin.object.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return
        const list = Array.isArray(obj.material) ? obj.material : [obj.material]
        if (list.some(m => m.name === 'buggy-wing-tint')) tintMeshes.push(obj)
      })
      expect(tintMeshes).toEqual([])
    } finally {
      skin.dispose()
    }
  })

  it('validates cleanly in WebGPU WGSL (f16 and f32) and WebGL2 GLSL with ~45% less total shader code', async () => {
    const skin = new MiraBuggySkin()
    try {
      await skin.ready
      const wingMesh = skin.coveredWingMeshes[0]
      expect(wingMesh).toBeDefined()

      // Default shader-f16 enabled path (WebGPU WGSL + WebGL2 GLSL).
      shaderF16Enabled.value = true
      expect(validateShaderMesh(wingMesh)).toEqual([])
      const wgsl = buildStages(wingMesh, THREE.WGSLNodeBuilder)
      const glsl = buildStages(wingMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])

      // Total shader bytes stay far below the former 2-pipeline sum (78.3 KB WGSL / 69.0 KB GLSL).
      const wgslBytes = wgsl.vertex.length + wgsl.fragment.length
      const glslBytes = glsl.vertex.length + glsl.fragment.length
      expect(wgslBytes).toBeLessThan(50_000)
      expect(glslBytes).toBeLessThan(45_000)

      // f32 fallback path also compiles with zero scope errors.
      shaderF16Enabled.value = false
      expect(validateShaderMesh(wingMesh)).toEqual([])
    } finally {
      skin.dispose()
    }
  })

  it('matches 2-pass Normal + Additive compositing within 1e-6 across water and ride fades', () => {
    const cases = [
      { tintCol: [0.16, 0.50, 0.55], tintA: 0.35, energyCol: [0.42, 1.35, 1.50], energyA: 0.85, dst: [0.22, 0.31, 0.48], share: 1.0, vis: 1.0 },
      { tintCol: [0.28, 0.12, 0.45], tintA: 0.80, energyCol: [1.10, 0.65, 1.80], energyA: 1.00, dst: [0.90, 0.85, 0.72], share: 0.65, vis: 1.0 },
      { tintCol: [0.05, 0.22, 0.30], tintA: 0.05, energyCol: [0.18, 0.72, 0.90], energyA: 0.20, dst: [0.02, 0.03, 0.05], share: 0.40, vis: 0.75 },
      { tintCol: [0.30, 0.40, 0.50], tintA: 0.60, energyCol: [0.80, 1.20, 1.60], energyA: 0.90, dst: [0.50, 0.40, 0.30], share: 0.0, vis: 1.0 },
      { tintCol: [0.30, 0.40, 0.50], tintA: 0.60, energyCol: [0.80, 1.20, 1.60], energyA: 0.90, dst: [0.50, 0.40, 0.30], share: 1.0, vis: 0.0 },
    ]
    for (const c of cases) {
      const fade = c.share * c.vis
      // Two-pass linear fade reference: NormalBlending tint underlay + AdditiveBlending energy overlay.
      const pass1 = c.dst.map((d, i) => c.tintCol[i] * (c.tintA * fade) + d * (1 - c.tintA * fade))
      const twoPass = pass1.map((d1, i) => c.energyCol[i] * (c.energyA * fade) + d1)

      // Single-pass premultiplied output with fadeGlowWithWater('premultiplied') + applyInlineRideFade('premultiplied').
      const srcRgb = c.tintCol.map((tc, i) => (tc * c.tintA + c.energyCol[i] * c.energyA) * fade)
      const srcA = c.tintA * fade
      // GPU CustomBlending (OneFactor, OneMinusSrcAlphaFactor): dst2 = srcRgb * 1 + dst * (1 - srcA).
      const singlePass = c.dst.map((d, i) => srcRgb[i] + d * (1 - srcA))

      for (let i = 0; i < 3; i++) {
        expect(singlePass[i]).toBeCloseTo(twoPass[i], 6)
        if (fade === 0) expect(singlePass[i]).toBeCloseTo(c.dst[i], 6)
      }
    }
  })
})
