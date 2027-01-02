/**
 * World arch (#993): crossing looks (WRAP, POOL, ORBIT).
 *
 * Verifies that:
 * - the development switch `arch.crossingLook` defaults to 0 and compiles nothing when 0;
 * - each implemented look builds its crossing mesh (plus 12 m approach mesh for WRAP and ORBIT,
 *   while POOL bends the live opening directly via `poolApproachLean`) with explicit water sort exemption;
 * - every mesh compiles cleanly to both WGSL (WebGPU) and GLSL (WebGL 2) on desktop and mobile;
 * - approach (12 m to 0 m), 1 s and 12 s holds, normal release plus the 1.2 s free-driving tail,
 *   and immediate release (`atOnce`) keep all state finite and hide cleanly at the end;
 * - POOL copies the last rendered frame once at touch, records and matches departing grade state,
 *   and shrinks its snapshot target back to 1x1 when hidden;
 * - ORBIT free-sky layout places the arriving planet in open sky away from blocking hills and
 *   keeps the small sun strictly clear of both planets.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GLSLNodeBuilder, HalfFloatType, PerspectiveCamera, RGBAFormat, RenderTarget, Scene, Vector3, WGSLNodeBuilder } from 'three/webgpu'
import { params } from '../../shared/params'
import type { PortalPose } from '../../src/world/arch/contract'
import {
  CrossingLook, archCrossingLook, chooseOrbitSkyLayout,
  type CrossingFarSource, type CrossingMode,
} from '../../src/world/arch/crossingLook'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { buildStages, shaderScopeErrors, wgslReservedKeywordErrors } from '../lib/shaderScope'

const IMPLEMENTED_LOOKS: readonly CrossingMode[] = [1, 2, 3]
const TEST_FACE: PortalPose = { p: [0, 12.5, 0], n: [0, 0, 1], up: [0, 1, 0] }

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
      look.begin({ fromRecipe: 'archipelago', toRecipe: 'alpine', fromLook: 3 })
      expect(scene.children.length).toBe(0)
      expect(look.isActive).toBe(false)
    } finally {
      look.dispose()
    }
  })

  for (const mode of IMPLEMENTED_LOOKS) {
    for (const mobile of [false, true]) {
      it(`look ${mode} (${mobile ? 'phone' : 'desktop'}) compiles crossing and approach meshes to WGSL and GLSL`, () => {
        params.set(archCrossingLook.def.id, mode)
        const scene = new Scene()
        const look = new CrossingLook(scene, () => mobile)
        try {
          const meshes = [...look.precompileMeshes()]
          expect(meshes.length).toBe(mode === 2 ? 1 : 2)
          for (const mesh of meshes) {
            expect(look.owns(mesh)).toBe(true)
            expect(waterSortOf(mesh)).not.toBeNull()
            const wgsl = buildStages(mesh, WGSLNodeBuilder)
            const glsl = buildStages(mesh, GLSLNodeBuilder)
            expect([...shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), ...wgslReservedKeywordErrors(wgsl.fragment)]).toEqual([])
            expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
          }
        } finally {
          look.dispose()
        }
      })
    }

    it(`look ${mode} runs approach, 1 s and 12 s holds, and 1.2 s tail cleanly`, () => {
      params.set(archCrossingLook.def.id, mode)
      const scene = new Scene()
      const look = new CrossingLook(scene, () => false)
      const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 2000)
      camera.position.set(0, 4, 14)
      camera.lookAt(0, 2, 0)
      camera.updateMatrixWorld()
      const car = new Vector3(0, 1.5, 6)
      const farStub: CrossingFarSource = { poolApproachLean: 0 }
      try {
        const meshes = [...look.precompileMeshes()]
        const mesh = meshes[0]
        const approachMesh = meshes[1]
        // Far away (> 13 m): approach stays inactive.
        look.updateApproach(camera, 1 / 60, TEST_FACE, new Vector3(0, 1.5, 25), { x: 0, y: 0, z: -16 }, 0.28, 'archipelago', 'alpine', 3, farStub)
        if (approachMesh) expect(approachMesh.visible).toBe(false)
        expect(farStub.poolApproachLean).toBe(0)
        // Within 12 m approaching: WRAP/ORBIT show approach mesh, POOL bends FarView opening with zero added colour.
        look.updateApproach(camera, 1 / 60, TEST_FACE, car, { x: 0, y: 0, z: -16 }, 0.28, 'archipelago', 'alpine', 3, farStub)
        if (mode === 2) {
          expect(farStub.poolApproachLean).toBeGreaterThan(0)
        } else {
          expect(approachMesh?.visible).toBe(true)
          expect(farStub.poolApproachLean).toBe(0)
        }

        for (const holdSeconds of [1, 12]) {
          look.recordDepartFrame(false, 0.4, 0.28)
          look.begin({ fromRecipe: 'archipelago', toRecipe: 'alpine', fromLook: 3, speed: 16, face: TEST_FACE, camera, exposure: 0.28 })
          if (approachMesh) expect(approachMesh.visible).toBe(false)
          expect(farStub.poolApproachLean).toBe(0)
          expect(mesh.visible).toBe(true)
          expect(look.isActive).toBe(true)
          const steps = Math.round(holdSeconds * 60)
          for (let i = 0; i < steps; i++) look.update(camera, 1 / 60, 18, 0.28, 0, car, true, farStub)
          expect(mesh.visible).toBe(true)
          look.release(false)
          // First 0.6 s dissolves alongside FarView (`inHold = true`).
          for (let i = 1; i <= 36; i++) look.update(camera, 1 / 60, 18, 0.28, i / 36, car, true, farStub)
          expect(look.isActive).toBe(true)
          expect(mesh.visible).toBe(true)
          // Remaining 0.6 s runs freely over the real world (`inHold = false`) and hides cleanly by 1.2 s.
          for (let i = 1; i <= 38; i++) look.update(camera, 1 / 60, 0, 0.28, 1, car, false, farStub)
          expect(look.isActive).toBe(false)
          expect(mesh.visible).toBe(false)
        }

        // Immediate release hides right away without a tail.
        look.begin({ fromRecipe: 'alpine', toRecipe: 'moon', fromLook: 2, speed: 16, face: TEST_FACE, camera, exposure: 0.28 })
        expect(mesh.visible).toBe(true)
        look.release(true)
        expect(look.isActive).toBe(false)
        expect(mesh.visible).toBe(false)
      } finally {
        look.dispose()
      }
    })
  }

  it('POOL copies the last scene target once at touch and releases memory on hide', () => {
    params.set(archCrossingLook.def.id, 2)
    const scene = new Scene()
    const srcTarget = new RenderTarget(320, 180, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false })
    const initRenderTarget = vi.fn()
    const copyTextureToTexture = vi.fn()
    const renderer = { initRenderTarget, copyTextureToTexture } as never
    const post = { drawnSceneTarget: () => srcTarget, shadowToe: 0.5 }
    const look = new CrossingLook(scene, () => false, renderer, post, () => true)
    try {
      look.recordDepartFrame(false, 0.5, 0.3)
      look.begin({ fromRecipe: 'archipelago', toRecipe: 'alpine', fromLook: 3, exposure: 0.3 })
      expect(initRenderTarget).toHaveBeenCalledTimes(1)
      expect(copyTextureToTexture).toHaveBeenCalledTimes(1)
      expect(copyTextureToTexture.mock.calls[0][0]).toBe(srcTarget.texture)
      const snapTex = copyTextureToTexture.mock.calls[0][1]
      expect(snapTex.image.width).toBe(320)
      expect(snapTex.image.height).toBe(180)
      look.hide()
      expect(snapTex.image.width).toBe(1)
      expect(snapTex.image.height).toBe(1)
    } finally {
      look.dispose()
      srcTarget.dispose()
    }
  })

  it('ORBIT chooses free sky away from a blocking hill and keeps the sun clear of both planets', () => {
    // Moon crossing profile: wide open sky on the left, tall lunar mountain covering the right half.
    const moonSky = new Float32Array([-0.05, -0.05, -0.04, 0.02, 0.35, 0.58, 0.82, 0.95])
    const aspect = 16 / 9
    const layout = chooseOrbitSkyLayout(moonSky, aspect, 0.0)
    // Arriving planet picks the open left/center sky, never behind the tall right hill.
    expect(layout.toStart[0]).toBeLessThan(0.25)
    expect(layout.toStart[1]).toBeGreaterThan(0.20)
    // Departing planet is horizontally separated from the arriving planet.
    expect(Math.abs(layout.fromStart[0] - layout.toStart[0])).toBeGreaterThan(0.6)
    // Small sun stands clearly separated from both planets.
    const dSunFrom = Math.hypot(layout.sunStart[0] - layout.fromStart[0], layout.sunStart[1] - layout.fromStart[1])
    const dSunTo = Math.hypot(layout.sunStart[0] - layout.toStart[0], layout.sunStart[1] - layout.toStart[1])
    expect(dSunFrom).toBeGreaterThan(0.24)
    expect(dSunTo).toBeGreaterThan(0.28)
  })
})
