/**
 * Regression guard for #408: `Monument.precompileMeshes()` always yields a camera-proximal,
 * `frustumCulled = false`, shadow-casting `architectural-solid` warm mesh so every CSM shadow
 * cascade compiles the shadow-casting variant behind the loading cover even on worlds like Moon
 * where the central monument sits ~930 m away beyond horizon and shadow range from spawn.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

describe('Monument precompile shadow-cascade warm mesh (#408)', () => {
  it('yields a camera-proximal frustumCulled=false shadow-casting warm mesh on moon.1 matching split-kickers and sky-overlook', async () => {
    applyPlanet('moon', 1, { nameSeed: 0 })
    const data = generateTerrain(1, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const spawn = data.layout.spawns[0] ?? { x: 0, z: -930 }

    const scene = new THREE.Scene()
    const world = createWorld(1.62)
    const cam = new THREE.PerspectiveCamera(65, 16 / 9, 0.2, 4000)
    cam.position.set(spawn.x, sampler.heightAt(spawn.x, spawn.z) + 3, spawn.z)
    cam.lookAt(spawn.x, cam.position.y, spawn.z + 20)
    cam.updateMatrixWorld(true)

    const mon = new Monument(scene, world, sampler, cam, true, true)
    try {
      const preBefore = [...mon.precompileMeshes()]
      const warmArch = preBefore.find(m => m.name === 'monument-architecture-warm')
      expect(warmArch, 'yields camera-proximal monument-architecture-warm before warmCpuDuringBatch').toBeDefined()
      expect(warmArch!.visible).toBe(false)
      expect(warmArch!.frustumCulled).toBe(false)
      expect(warmArch!.castShadow).toBe(true)
      expect(warmArch!.receiveShadow).toBe(true)
      expect(warmArch!.userData.rigidCurveRoot).toBe(true)
      expect((warmArch!.material as THREE.Material).name).toBe('architectural-solid')
      expect(warmArch!.position.distanceTo(cam.position)).toBeCloseTo(4, 2)

      // After warmCpuDuringBatch finishes and builds the distant main monument, precompileMeshes()
      // and precompileQualityMeshes() still keep the camera-proximal shadow-casting warm mesh.
      await mon.warmCpuDuringBatch(async () => {})
      expect(mon.mainBuilt).toBe(true)
      const preAfter = [...mon.precompileMeshes()]
      const warmAfter = preAfter.find(m => m.name === 'monument-architecture-warm')
      expect(warmAfter).toBe(warmArch)
      expect([...mon.precompileQualityMeshes()]).toEqual(preAfter)

      // Exact attribute & index compatibility with real built monument/architecture meshes.
      const realSolid = scene.getObjectByName('monument-structure') as THREE.Mesh
      expect(realSolid).toBeInstanceOf(THREE.Mesh)
      expect(warmAfter!.material).toBe(realSolid.material)
      expect(Object.keys(warmAfter!.geometry.attributes).sort()).toEqual(
        Object.keys(realSolid.geometry.attributes).sort(),
      )
      expect(warmAfter!.geometry.index?.array.constructor.name).toBe(
        realSolid.geometry.index?.array.constructor.name,
      )

      // Zero WGSL/GLSL shader scope errors.
      const wgsl = buildStages(warmAfter!, THREE.WGSLNodeBuilder)
      const glsl = buildStages(warmAfter!, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      mon.dispose()
      expect(scene.children).toHaveLength(0)
      world.free()
    }
  }, 60_000)
})
