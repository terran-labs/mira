/**
 * Wave 38C (#151, #445): Unify buggy-wing-energy + buggy-wing-tint into ONE
 * single-pass premultiplied-alpha pipeline (`buggy-wing-energy`). What stays here is the fault a
 * player would see: the wing shader must compile on WebGPU (f16 and f32) and on WebGL 2.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { buildStages, shaderScopeErrors, validateShaderMesh } from '../lib/shaderScope'

afterEach(() => {
  shaderF16Enabled.value = true
})

describe('Wave 38C: unified single-pass buggy wing pipeline (#151, #445)', () => {
  it('validates cleanly in WebGPU WGSL (f16 and f32) and WebGL2 GLSL', async () => {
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

      // f32 fallback path also compiles with zero scope errors.
      shaderF16Enabled.value = false
      expect(validateShaderMesh(wingMesh)).toEqual([])
    } finally {
      skin.dispose()
    }
  })
})
