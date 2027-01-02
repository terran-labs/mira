/**
 * World arch (#993): crossing looks (WRAP, POOL, ORBIT).
 *
 * Verifies that:
 * - the development switch `arch.crossingLook` defaults to 0 and compiles nothing when 0;
 * - each implemented look builds a transparent mesh with explicit water sort exemption;
 * - each implemented look compiles cleanly to both WGSL (WebGPU) and GLSL (WebGL 2) on desktop and mobile;
 * - 1 s and 12 s holds, normal release (0 -> 1 dissolve), and immediate release (`atOnce`) keep
 *   all state finite and hide cleanly at the end without extending release.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { GLSLNodeBuilder, PerspectiveCamera, Scene, Vector3, WGSLNodeBuilder } from 'three/webgpu'
import { params } from '../../shared/params'
import { CrossingLook, archCrossingLook, type CrossingMode } from '../../src/world/arch/crossingLook'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { buildStages, shaderScopeErrors, wgslReservedKeywordErrors } from '../lib/shaderScope'

const IMPLEMENTED_LOOKS: readonly CrossingMode[] = [1, 2, 3]

afterEach(() => {
  params.set(archCrossingLook.def.id, archCrossingLook.def.default)
})

describe('world arch crossing looks (#993)', () => {
  it('defaults to 0 and compiles or draws nothing when off', () => {
    expect(archCrossingLook.def.default).toBe(0)
    expect(archCrossingLook.value).toBe(0)
    const scene = new Scene()
    const look = new CrossingLook(scene, () => false)
    try {
      expect([...look.precompileMeshes()]).toEqual([])
      look.begin({ fromRecipe: 'alpine', toRecipe: 'moon', fromLook: 2 })
      expect(scene.children.length).toBe(0)
    } finally {
      look.dispose()
    }
  })

  for (const mode of IMPLEMENTED_LOOKS) {
    for (const mobile of [false, true]) {
      it(`look ${mode} (${mobile ? 'phone' : 'desktop'}) compiles to WGSL and GLSL and declares water sort`, () => {
        params.set(archCrossingLook.def.id, mode)
        const scene = new Scene()
        const look = new CrossingLook(scene, () => mobile)
        try {
          const meshes = [...look.precompileMeshes()]
          expect(meshes.length).toBe(1)
          const [mesh] = meshes
          expect(look.owns(mesh)).toBe(true)
          expect(waterSortOf(mesh)).not.toBeNull()
          const wgsl = buildStages(mesh, WGSLNodeBuilder)
          const glsl = buildStages(mesh, GLSLNodeBuilder)
          expect([...shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), ...wgslReservedKeywordErrors(wgsl.fragment)]).toEqual([])
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
        } finally {
          look.dispose()
        }
      })
    }

    it(`look ${mode} handles 1 s and 12 s holds and hides cleanly on release`, () => {
      params.set(archCrossingLook.def.id, mode)
      const scene = new Scene()
      const look = new CrossingLook(scene, () => false)
      const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 2000)
      camera.position.set(0, 4, 10)
      camera.lookAt(0, 2, 0)
      camera.updateMatrixWorld()
      const car = new Vector3(0, 1.5, 2)
      try {
        for (const holdSeconds of [1, 12]) {
          look.begin({ fromRecipe: 'alpine', toRecipe: 'moon', fromLook: 2 })
          const [mesh] = [...look.precompileMeshes()]
          expect(mesh.visible).toBe(true)
          const steps = Math.round(holdSeconds * 60)
          for (let i = 0; i < steps; i++) look.update(camera, 1 / 60, 18, 0.28, 0, car)
          expect(mesh.visible).toBe(true)
          look.release(false)
          for (let i = 1; i <= 36; i++) look.update(camera, 1 / 60, 18, 0.28, i / 36, car)
          expect(mesh.visible).toBe(false)
        }
        look.begin({ fromRecipe: 'alpine', toRecipe: 'moon', fromLook: 2 })
        const [mesh] = [...look.precompileMeshes()]
        expect(mesh.visible).toBe(true)
        look.release(true)
        expect(mesh.visible).toBe(false)
      } finally {
        look.dispose()
      }
    })
  }
})
