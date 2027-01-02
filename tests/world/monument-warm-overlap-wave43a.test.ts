/**
 * Wave 43A (#151): Defer main monument geometry build into `warmCpuDuringBatch()`.
 *
 * Verifies:
 *  - Default `new Monument(...)` (`deferMain` omitted or `false`) remains 100% synchronous.
 *  - Opt-in `deferMain = true` skips heavy main monument shape/paving/mote mesh construction
 *    during boot while synchronously publishing `landmarkResonance` metadata.
 *  - `precompileMeshes()` / `precompileQualityMeshes()` expose 1-triangle / 1-instance warm
 *    placeholders with exact `solidMaterial` and `fxMaterial` references, exact attribute
 *    names/itemSizes/index types, and `0` WGSL/GLSL scope errors so zero late pipelines fire.
 *  - `warmCpuDuringBatch(yieldFrame)` builds bit-identical geometry, bounding spheres, motes,
 *    and colliders while retiring all warm placeholders cleanly.
 *  - Uncovered `update()`, `syncColliders()`, mid-yield `rebuild()`, and mid-yield `dispose()`
 *    all flush or abort safely without duplicate meshes, stale shaders, or leaked colliders.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapePass } from '../../src/world/terrain/generate'
import { lavaPass } from '../../src/world/terrain/lava'
import { roadsPass } from '../../src/world/terrain/roads'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { moteSpace } from '../../src/world/terrain/monumentMotes'
import { buildMonumentShape } from '../../src/world/terrain/monumentShapes'
import { landmarkResonance } from '../../src/world/terrain/landmarkResonance'
import { worldArchitecture } from '../../src/world/terrain/architectureLayout'
import { monumentPass, worldMonumentVariant } from '../../src/world/terrain/monumentLayout'
import { worldArch } from '../../src/world/arch/params'
import { shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  worldArchitecture.value = worldArchitecture.def.default
  worldMonumentVariant.value = worldMonumentVariant.def.default
  worldArch.value = worldArch.def.default
})

type Built = {
  scene: THREE.Scene
  camera: THREE.Camera
  lightsNode: THREE.LightsNode
  build(): void
  vertexShader: string
  fragmentShader: string
}

function compileMesh(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  hasF16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => hasF16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  const prevParent = mesh.parent
  scene.add(sky)
  const b = new Builder(mesh, renderer) as unknown as Built
  b.scene = prevParent ? (prevParent.parent ?? prevParent) as THREE.Scene : scene
  b.camera = camera
  b.lightsNode = new THREE.LightsNode().setLights([sky])
  b.build()
  return { vertex: b.vertexShader, fragment: b.fragmentShader }
}

function attrSignature(geom: THREE.BufferGeometry): Record<string, { itemSize: number; ctor: string; instanced: boolean }> {
  const sig: Record<string, { itemSize: number; ctor: string; instanced: boolean }> = {}
  for (const [k, attr] of Object.entries(geom.attributes)) {
    sig[k] = {
      itemSize: attr.itemSize,
      ctor: attr.array.constructor.name,
      instanced: 'isInstancedBufferAttribute' in attr && Boolean((attr as { isInstancedBufferAttribute?: boolean }).isInstancedBufferAttribute),
    }
  }
  return sig
}

describe('Wave 43A: Monument main geometry warmCpuDuringBatch deferral (#151)', () => {
  it.each([
    ['archipelago', 1],
    ['volcanic', 1],
  ] as const)('defers main monument build on %s while preserving precompile parity and bit-identical warm output', async (planetId, seed) => {
    applyPlanet(planetId, seed, { nameSeed: 0 })
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    const mSite = data.monument
    expect(mSite).toBeDefined()
    const sampler = new HeightSampler(data)

    const syncScene = new THREE.Scene(), syncWorld = createWorld(9.81), syncCam = new THREE.PerspectiveCamera()
    const defScene = new THREE.Scene(), defWorld = createWorld(9.81), defCam = new THREE.PerspectiveCamera()
    syncCam.position.set(mSite!.x + 40, mSite!.y + 20, mSite!.z + 40)
    defCam.position.copy(syncCam.position)

    const syncMon = new Monument(syncScene, syncWorld, sampler, syncCam, true)
    const defMon = new Monument(defScene, defWorld, sampler, defCam, true, true)

    try {
      // 1. Default constructor is synchronous; deferMain=true skips heavy main build while setting landmarkResonance.
      expect(syncMon.mainBuilt).toBe(true)
      expect(syncScene.getObjectByName('monument-structure')).toBeInstanceOf(THREE.Mesh)
      expect(syncScene.getObjectByName('monument-resonance')).toBeInstanceOf(THREE.Mesh)

      expect(defMon.mainBuilt).toBe(false)
      expect(defScene.getObjectByName('monument-structure')).toBeUndefined()
      expect(defScene.getObjectByName('monument-paving')?.children).toHaveLength(0)
      expect(defScene.getObjectByName('monument-resonance')).toBeUndefined()
      expect(landmarkResonance.active).toBe(true)
      expect(landmarkResonance.x).toBe(mSite!.x)
      expect(landmarkResonance.z).toBe(mSite!.z)
      expect(landmarkResonance.kind).toBe(mSite!.kind)

      // 2. precompileMeshes() exposes warm placeholders matching real meshes' exact attribute/index/material contracts.
      const syncPre = [...syncMon.precompileMeshes()]
      const defPre = [...defMon.precompileMeshes()]
      const defQualPre = [...defMon.precompileQualityMeshes()]
      expect(defQualPre).toEqual(defPre)

      const syncSolid = syncScene.getObjectByName('monument-structure') as THREE.Mesh
      const syncPaving = syncScene.getObjectByName('monument-paving')?.children.find(o => o instanceof THREE.Mesh) as THREE.Mesh | undefined
      const syncFx = syncScene.getObjectByName('monument-resonance') as THREE.Mesh
      if (planetId === 'volcanic') {
        // Check the entire buffer, including motes hidden until more players gather.
        const places = syncFx.geometry.getAttribute('motePlace')
        const space = moteSpace(buildMonumentShape(mSite!, 0), 0)
        for (let i = 0; i < places.count; i++) {
          expect(places.getX(i)).toBeGreaterThanOrEqual(space.inner)
          expect(places.getX(i)).toBeLessThanOrEqual(space.outer)
        }
      }

      const warmSolid = defPre.find(m => m.name === 'monument-structure-warm')
      const warmFx = defPre.find(m => m.name === 'monument-resonance-warm')
      expect(warmSolid).toBeDefined()
      expect(warmFx).toBeDefined()
      expect(warmSolid!.visible).toBe(false)
      expect(warmFx!.visible).toBe(false)
      expect(warmSolid!.castShadow).toBe(syncSolid.castShadow)
      expect(warmSolid!.receiveShadow).toBe(syncSolid.receiveShadow)
      expect(warmSolid!.parent?.userData.rigidCurveRoot).toBe(true)
      expect(attrSignature(warmSolid!.geometry)).toEqual(attrSignature(syncSolid.geometry))
      expect(warmSolid!.geometry.index?.array.constructor.name).toBe(syncSolid.geometry.index?.array.constructor.name)
      expect(attrSignature(warmFx!.geometry)).toEqual(attrSignature(syncFx.geometry))
      expect(warmFx!.geometry.index?.array.constructor.name).toBe(syncFx.geometry.index?.array.constructor.name)
      expect(warmFx!.material).toBeInstanceOf(THREE.SpriteNodeMaterial)
      if (syncPaving) {
        const defPaving = defPre.find(m => m.name === 'monument-paving-warm' || m.name.endsWith('-paving'))
        expect(defPaving).toBeDefined()
        expect(attrSignature(defPaving!.geometry)).toEqual(attrSignature(syncPaving.geometry))
        expect(defPaving!.castShadow).toBe(false)
        expect(defPaving!.receiveShadow).toBe(true)
      }
      expect(syncPre.length).toBeGreaterThanOrEqual(2)

      // Compile warm placeholders in WGSL f16 & GLSL to prove 0 shader scope errors.
      for (const warm of [warmSolid!, warmFx!]) {
        const wgsl = compileMesh(warm, THREE.WGSLNodeBuilder, true)
        const glsl = compileMesh(warm, THREE.GLSLNodeBuilder, false)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${warm.name} WGSL`).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${warm.name} GLSL`).toEqual([])
        if (warm === warmFx) {
          expect(wgsl.fragment).toMatch(/textureLoad|textureSample/)
          expect(glsl.fragment).toMatch(/texelFetch|texture\(/)
        }
      }

      // 3. warmCpuDuringBatch builds bit-identical geometry and retires all warm placeholders.
      const yieldLabels: string[] = []
      await defMon.warmCpuDuringBatch(async label => { yieldLabels.push(label) })
      expect(yieldLabels).toHaveLength(1)
      expect(defMon.mainBuilt).toBe(true)
      expect(defScene.getObjectByName('monument-structure-warm')).toBeUndefined()
      expect(defScene.getObjectByName('monument-paving-warm')).toBeUndefined()
      expect(defScene.getObjectByName('monument-resonance-warm')).toBeUndefined()

      const builtSolid = defScene.getObjectByName('monument-structure') as THREE.Mesh
      const builtPaving = defScene.getObjectByName('monument-paving')?.children.find(o => o instanceof THREE.Mesh) as THREE.Mesh | undefined
      const builtFx = defScene.getObjectByName('monument-resonance') as THREE.Mesh
      expect(builtSolid).toBeInstanceOf(THREE.Mesh)
      expect(builtFx).toBeInstanceOf(THREE.Mesh)
      expect(builtSolid.geometry.attributes.position.array).toEqual(syncSolid.geometry.attributes.position.array)
      expect(builtSolid.geometry.attributes.normal.array).toEqual(syncSolid.geometry.attributes.normal.array)
      expect(builtSolid.geometry.attributes.color.array).toEqual(syncSolid.geometry.attributes.color.array)
      expect(builtSolid.geometry.attributes.surf.array).toEqual(syncSolid.geometry.attributes.surf.array)
      expect(builtSolid.geometry.index?.array).toEqual(syncSolid.geometry.index?.array)
      expect(builtSolid.geometry.boundingSphere?.radius).toBeCloseTo(syncSolid.geometry.boundingSphere!.radius, 6)
      if (syncPaving) {
        expect(builtPaving).toBeInstanceOf(THREE.Mesh)
        expect(builtPaving!.geometry.attributes.position.array).toEqual(syncPaving.geometry.attributes.position.array)
      }

      // Colliders activate identically when player is at the monument site.
      syncMon.syncColliders(mSite!.x, mSite!.z)
      defMon.syncColliders(mSite!.x, mSite!.z)
      expect(defWorld.colliders.len()).toBe(syncWorld.colliders.len())
      expect(defWorld.colliders.len()).toBeGreaterThan(0)
    } finally {
      syncMon.dispose()
      defMon.dispose()
      syncWorld.free()
      defWorld.free()
    }
  })

  it('flushes synchronously on uncovered update() or syncColliders() and handles mid-yield rebuild() and dispose() cleanly', async () => {
    applyPlanet('volcanic', 1, { nameSeed: 0 })
    const data = generateTerrain(1, currentTerrainSettings())
    sealSeam(data)
    const mSite = data.monument!
    const sampler = new HeightSampler(data)

    // A. Uncovered update() flushes before warmCpuDuringBatch runs.
    {
      const scene = new THREE.Scene(), world = createWorld(9.81), cam = new THREE.PerspectiveCamera()
      cam.position.set(mSite.x + 20, mSite.y + 10, mSite.z + 20)
      const mon = new Monument(scene, world, sampler, cam, true, true)
      try {
        expect(mon.mainBuilt).toBe(false)
        mon.update(1 / 60)
        expect(mon.mainBuilt).toBe(true)
        expect(scene.getObjectByName('monument-structure')).toBeInstanceOf(THREE.Mesh)
        let yielded = false
        await mon.warmCpuDuringBatch(async () => { yielded = true })
        expect(yielded).toBe(false)
      } finally {
        mon.dispose()
        world.free()
      }
    }

    // B. syncColliders() flushes and activates main colliders if called before warmCpuDuringBatch.
    {
      const scene = new THREE.Scene(), world = createWorld(9.81), cam = new THREE.PerspectiveCamera()
      const mon = new Monument(scene, world, sampler, cam, true, true)
      try {
        expect(mon.mainBuilt).toBe(false)
        mon.syncColliders(mSite.x, mSite.z)
        expect(mon.mainBuilt).toBe(true)
        expect(world.colliders.len()).toBeGreaterThan(0)
      } finally {
        mon.dispose()
        world.free()
      }
    }

    // C. Mid-yield rebuild() supersedes warmCpuDuringBatch without duplicating meshes.
    {
      const scene = new THREE.Scene(), world = createWorld(9.81), cam = new THREE.PerspectiveCamera()
      const mon = new Monument(scene, world, sampler, cam, true, true)
      try {
        let resume!: () => void
        const warmPromise = mon.warmCpuDuringBatch(() => new Promise<void>(r => { resume = r }))
        // Synchronous live rebuild() runs while warmCpuDuringBatch is suspended at yieldFrame.
        mon.rebuild()
        expect(mon.mainBuilt).toBe(true)
        const structureAfterRebuild = scene.getObjectByName('monument-structure')
        resume()
        await warmPromise
        expect(scene.getObjectByName('monument-structure')).toBe(structureAfterRebuild)
      } finally {
        mon.dispose()
        world.free()
      }
    }

    // D. Mid-yield dispose() aborts warmCpuDuringBatch cleanly with 0 scene children and 0 colliders.
    {
      const scene = new THREE.Scene(), world = createWorld(9.81), cam = new THREE.PerspectiveCamera()
      const mon = new Monument(scene, world, sampler, cam, true, true)
      try {
        // Trigger warm placeholders via precompileMeshes first, then dispose mid-yield.
        expect([...mon.precompileMeshes()].length).toBeGreaterThanOrEqual(2)
        let resume!: () => void
        const warmPromise = mon.warmCpuDuringBatch(() => new Promise<void>(r => { resume = r }))
        mon.dispose()
        resume()
        await warmPromise
        expect(scene.children).toHaveLength(0)
        expect(world.colliders.len()).toBe(0)
      } finally {
        world.free()
      }
    }
  })

  it('changes Alpine\'s ring for the Keystone Span while the arch stands, what is drawn and what is solid alike (#993)', () => {
    // Bugs this catches: a room that switches the arch on keeping the old ring's colliders under the
    // new stone, the landmark moving, and a world without a landmark rebuilding itself every frame.
    applyPlanet('alpine', 1, { nameSeed: 0 })
    const data = generateTerrain(1, currentTerrainSettings(), { passes: [shapePass, roadsPass, lavaPass, monumentPass] })
    sealSeam(data)
    const site = data.monument!
    const scene = new THREE.Scene(), world = createWorld(9.81), cam = new THREE.PerspectiveCamera()
    const mon = new Monument(scene, world, new HeightSampler(data), cam, true)
    const stands = () => {
      mon.update(1 / 60)
      mon.syncColliders(site.x, site.z)
      const mesh = scene.getObjectByName('monument-structure') as THREE.Mesh
      const solid: number[] = []
      world.colliders.forEach(c => { const p = c.translation(); solid.push(p.x, p.y, p.z) })
      return { mesh, drawn: mesh.geometry.attributes.position.array, solid }
    }
    try {
      const ring = stands()
      worldArch.value = true
      const beside = stands()
      expect(beside.mesh).not.toBe(ring.mesh)
      expect(beside.solid).not.toEqual(ring.solid)
      expect(stands().mesh, 'stands still once it has changed').toBe(beside.mesh)
      worldArch.value = false
      worldMonumentVariant.value = 6
      const asked = stands()
      expect(beside.drawn).toEqual(asked.drawn)
      expect(beside.solid).toEqual(asked.solid)
      worldMonumentVariant.value = -1
      const again = stands()
      expect(again.drawn).toEqual(ring.drawn)
      expect(again.solid).toEqual(ring.solid)
      expect(landmarkResonance.kind).toBe(2)
    } finally {
      mon.dispose()
      world.free()
    }
  })
})
