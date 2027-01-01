/**
 * #954: Deterministic regression guard for CausticMap.draw pass count, submitted triangle count,
 * and texture mip level cap (single-pass forceSinglePass = true, MOST_LEVEL = 5 mip cap, and
 * clear collapsed into render() without an extra renderer.clear() pass).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import {
  BASELINE_SAMPLED_TEXTURES, CAUSTIC_MAP_TEXTURES, GROUND_SAMPLED_TEXTURES,
  noteGrantedSampledTextures,
} from '../../src/core/textureBudget'
import {
  CAUSTIC_MAP_GRID, CAUSTIC_MAP_MAX_MIP_LEVEL, CAUSTIC_MAP_MIP_LEVELS, CAUSTIC_MAP_TEXELS,
  CausticMap, waterCausticMap,
} from '../../src/world/water/causticMap'

const saved = params.snapshot('all')

function grant(limit: number): void {
  noteGrantedSampledTextures({
    backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: limit } } },
  })
}

interface SpyDrawCapture {
  clearCalls: number
  renderCalls: number
  renderTargetAtRender: THREE.RenderTarget | null
  sceneAtRender: THREE.Scene | null
  clearColorAtRender: number
  clearAlphaAtRender: number
  autoClearAtRender: boolean
  autoClearColorAtRender: boolean
}

function makeSpyWebGPURenderer(initialAutoClear = false, initialAutoClearColor = false) {
  let target: THREE.RenderTarget | null = null
  const clearColor = new THREE.Color(0x123456)
  let clearAlpha = 0.75
  const capture: SpyDrawCapture = {
    clearCalls: 0,
    renderCalls: 0,
    renderTargetAtRender: null,
    sceneAtRender: null,
    clearColorAtRender: -1,
    clearAlphaAtRender: -1,
    autoClearAtRender: false,
    autoClearColorAtRender: false,
  }
  const renderer = {
    backend: { isWebGPUBackend: true },
    autoClear: initialAutoClear,
    autoClearColor: initialAutoClearColor,
    getRenderTarget: () => target,
    setRenderTarget: (rt: THREE.RenderTarget | null) => { target = rt },
    getClearColor: (out: THREE.Color) => out.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c: number | THREE.Color, a = 1) => {
      if (typeof c === 'number') clearColor.setHex(c)
      else clearColor.copy(c)
      clearAlpha = a
    },
    clear: () => { capture.clearCalls++ },
    render: (scene: THREE.Scene) => {
      capture.renderCalls++
      capture.renderTargetAtRender = target
      capture.sceneAtRender = scene
      capture.clearColorAtRender = clearColor.getHex()
      capture.clearAlphaAtRender = clearAlpha
      capture.autoClearAtRender = renderer.autoClear
      capture.autoClearColorAtRender = renderer.autoClearColor
    },
  }
  return { renderer: renderer as unknown as THREE.WebGPURenderer, capture, clearColor }
}

afterEach(() => {
  params.applySnapshot(saved)
  grant(BASELINE_SAMPLED_TEXTURES)
})

describe('#954 CausticMap single-pass draw, mip level cap, and clear-pass trim', () => {
  it('draws in a single pass with 331,776 submitted triangles, 6 total render passes, and MOST_LEVEL = 5 mip cap', () => {
    waterCausticMap.value = 1
    qualityProfile.value = 2 // desktop
    grant(GROUND_SAMPLED_TEXTURES + CAUSTIC_MAP_TEXTURES)

    const { renderer, capture } = makeSpyWebGPURenderer(false, false)
    const map = new CausticMap()
    try {
      map.draw(renderer, 1.25, true)

      // 1. Resolution and grid stay untouched (zero visual change).
      expect(CAUSTIC_MAP_TEXELS).toBe(768)
      expect(CAUSTIC_MAP_GRID).toBe(288)
      expect(CAUSTIC_MAP_MAX_MIP_LEVEL).toBe(5)
      expect(CAUSTIC_MAP_MIP_LEVELS).toBe(CAUSTIC_MAP_MAX_MIP_LEVEL + 1)

      // 2. No separate renderer.clear() pass; render() clears cleanly via autoClear + autoClearColor.
      expect(capture.clearCalls).toBe(0)
      expect(capture.renderCalls).toBe(1)
      expect(capture.clearColorAtRender).toBe(0x000000)
      expect(capture.clearAlphaAtRender).toBe(0)
      expect(capture.autoClearAtRender).toBe(true)
      expect(capture.autoClearColorAtRender).toBe(true)

      // Renderer state is fully restored after draw().
      expect(renderer.getRenderTarget()).toBeNull()
      expect(renderer.getClearColor(new THREE.Color()).getHex()).toBe(0x123456)
      expect(renderer.getClearAlpha()).toBe(0.75)
      expect(renderer.autoClear).toBe(false)
      expect(renderer.autoClearColor).toBe(false)

      // 3. Render target texture caps mip levels to 0..MOST_LEVEL (6 levels -> 5 mipgen passes, not 10).
      const rt = capture.renderTargetAtRender!
      expect(rt).not.toBeNull()
      expect(rt.width).toBe(CAUSTIC_MAP_TEXELS * 2)
      expect(rt.height).toBe(CAUSTIC_MAP_TEXELS)
      expect(rt.depthBuffer).toBe(false)
      expect(rt.texture.generateMipmaps).toBe(true)
      const mipLevels = rt.texture.mipmaps.length
      expect(mipLevels).toBe(CAUSTIC_MAP_MIP_LEVELS)
      for (let lod = 0; lod < mipLevels; lod++) {
        const desc = rt.texture.mipmaps[lod] as { width: number; height: number }
        expect(desc.width).toBe(Math.max(1, (CAUSTIC_MAP_TEXELS * 2) >> lod))
        expect(desc.height).toBe(Math.max(1, CAUSTIC_MAP_TEXELS >> lod))
      }

      // 4. Single-pass caustic draw: forceSinglePass = true prevents Three.js transparent + DoubleSide 2-pass split.
      const scene = capture.sceneAtRender!
      expect(scene).not.toBeNull()
      const meshes: THREE.InstancedMesh[] = []
      scene.traverse((obj) => {
        if ((obj as THREE.InstancedMesh).isInstancedMesh) meshes.push(obj as THREE.InstancedMesh)
      })
      expect(meshes).toHaveLength(1)
      const mesh = meshes[0]
      const mat = mesh.material as THREE.Material
      expect(mat.blending).toBe(THREE.AdditiveBlending)
      expect(mat.transparent).toBe(true)
      expect(mat.depthTest).toBe(false)
      expect(mat.depthWrite).toBe(false)
      expect(mat.side).toBe(THREE.DoubleSide)
      expect(mat.forceSinglePass).toBe(true)

      // Count exact submitted draws, triangles, and WebGPU render passes for one CausticMap.draw call:
      // Three.js 0.188 splits transparent + DoubleSide into 2 draws unless forceSinglePass === true.
      const drawSubmissions = (mat.transparent && mat.side === THREE.DoubleSide && !mat.forceSinglePass) ? 2 : 1
      const indexCount = mesh.geometry.getIndex()!.count
      const trisPerInstance = indexCount / 3
      const submittedTriangles = drawSubmissions * trisPerInstance * mesh.count
      const mipgenPasses = Math.max(0, mipLevels - 1)
      const totalRenderPasses = capture.clearCalls + capture.renderCalls + mipgenPasses

      expect(drawSubmissions).toBe(1)
      expect(mesh.count).toBe(2)
      expect(trisPerInstance).toBe(CAUSTIC_MAP_GRID * CAUSTIC_MAP_GRID * 2)
      expect(submittedTriangles).toBe(331_776)
      expect(mipgenPasses).toBe(5)
      expect(totalRenderPasses).toBe(6)
    } finally {
      map.dispose()
    }
  })
})
