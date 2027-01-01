import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { alpineIceLine } from '../../src/world/terrain/alpineIce'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildMeshStages(
  mesh: THREE.Mesh,
  lang: 'wgsl' | 'glsl',
  f16 = false,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const prevParent = mesh.parent
  scene.add(mesh, sky, sun)
  try {
    const Builder = lang === 'wgsl' ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky, sun])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    if (prevParent) prevParent.add(mesh)
  }
}

function collectCoveredSignatures(volcanics: Volcanics, scene: THREE.Scene): string[] {
  volcanics.prepareCoveredDraw()
  const sigs = new Set<string>()
  const add = (obj: THREE.Object3D) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh || !mesh.material) return
    const mat = mesh.material as THREE.Material
    const attrs = Object.keys(mesh.geometry.attributes).sort().join(',')
    const idx = mesh.geometry.index ? 'idx' : 'nonidx'
    const inst = (mesh as THREE.InstancedMesh).isInstancedMesh ? 'inst' : 'mesh'
    const sc = mesh.userData.staticCurve ? 'sc' : 'dyn'
    sigs.add(`${mat.name || mat.type}|${inst}|${idx}|${sc}|cs=${mesh.castShadow}|rs=${mesh.receiveShadow}|[${attrs}]`)
  }
  scene.traverse(o => { if (o.visible) add(o) })
  for (const m of volcanics.precompileMeshes()) add(m)
  return [...sigs].sort()
}

interface VolcanicsPriv {
  meshes: { mesh: THREE.Mesh }[]
  warmInlandMesh: THREE.Mesh | null
  pendingInland: unknown
  bankRocks: { planted: number } | null
  hasFalls: boolean
}

function priv(v: Volcanics): VolcanicsPriv {
  return v as unknown as VolcanicsPriv
}

function totalVerts(v: Volcanics): number {
  return priv(v).meshes.reduce((acc, m) => acc + m.mesh.geometry.attributes.position.count, 0)
}

describe('Volcanics inland warmCpuDuringBatch overlap (Wave 40A, #151)', () => {
  const savedLevel = qualityLevel.value
  const savedProfile = qualityProfile.value

  beforeAll(async () => {
    await initPhysics()
  })

  afterEach(() => {
    params.set(qualityLevel.def.id, savedLevel)
    params.set(qualityProfile.def.id, savedProfile)
  })

  afterAll(() => {
    params.set(qualityLevel.def.id, savedLevel)
    params.set(qualityProfile.def.id, savedProfile)
  })

  it('defers Archipelago inland water meshes into warmCpuDuringBatch with exact covered material/WGSL/GLSL parity and clean fallback', async () => {
    applyPlanet('archipelago', 4)
    params.set(qualityLevel.def.id, 3)
    params.set(qualityProfile.def.id, 1) // mobile
    snapSeaLevel()
    const data = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 1 })
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)
    cam.position.set(0, 20, 0)
    cam.updateMatrixWorld()

    const sceneEager = new THREE.Scene()
    const sceneDefer = new THREE.Scene()
    const eager = new Volcanics(sceneEager, sampler, () => 1, () => 1, cam, () => true)
    const deferred = new Volcanics(sceneDefer, sampler, () => 1, () => 1, cam, () => true, undefined, true)
    try {
      // Eager stays 100% synchronous by default.
      expect(priv(eager).pendingInland).toBeNull()
      expect(priv(eager).meshes.length).toBeGreaterThan(0)

      // Deferred skips heavy inland still + river meshes in ctor while keeping waterfall mist live.
      expect(priv(deferred).pendingInland).not.toBeNull()
      expect(priv(deferred).meshes.length).toBe(0)
      expect(priv(deferred).hasFalls).toBe(priv(eager).hasFalls)
      expect(priv(deferred).warmInlandMesh).not.toBeNull()

      // Covered discovery + precompileMeshes expose exact same material/attribute signatures.
      expect(collectCoveredSignatures(deferred, sceneDefer)).toEqual(collectCoveredSignatures(eager, sceneEager))

      // Warmup mesh compiles byte-identically to real Inland water in WGSL f16/f32 and GLSL.
      const warmMesh = priv(deferred).warmInlandMesh!
      const realMesh = priv(eager).meshes.find(m => (m.mesh.material as THREE.Material).name === 'Inland water')!.mesh
      for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
        const w = buildMeshStages(warmMesh, lang, f16)
        const r = buildMeshStages(realMesh, lang, f16)
        expect(shaderScopeErrors(w.vertex, w.fragment, lang)).toEqual([])
        expect(shaderScopeErrors(r.vertex, r.fragment, lang)).toEqual([])
        expect(w.vertex).toBe(r.vertex)
        expect(w.fragment).toBe(r.fragment)
      }

      // Running warmCpuDuringBatch yields and produces identical mesh & vertex counts, then disposes warmup mesh.
      const labels: string[] = []
      await deferred.warmCpuDuringBatch(async label => { labels.push(label) })
      expect(labels.length).toBeGreaterThanOrEqual(2)
      expect(priv(deferred).pendingInland).toBeNull()
      expect(priv(deferred).warmInlandMesh).toBeNull()
      expect(priv(deferred).meshes.length).toBe(priv(eager).meshes.length)
      expect(totalVerts(deferred)).toBe(totalVerts(eager))

      // Safety fallback: update() when uncovered flushes without warmCpuDuringBatch().
      const sceneFallback = new THREE.Scene()
      const fallback = new Volcanics(sceneFallback, sampler, () => 1, () => 1, cam, () => false, undefined, true)
      try {
        expect(priv(fallback).meshes.length).toBe(0)
        fallback.update()
        expect(priv(fallback).pendingInland).toBeNull()
        expect(priv(fallback).warmInlandMesh).toBeNull()
        expect(priv(fallback).meshes.length).toBe(priv(eager).meshes.length)
        expect(totalVerts(fallback)).toBe(totalVerts(eager))
      } finally {
        fallback.dispose()
      }

      // Revision guard: rebuild() mid-yield cancels stale warmCpuDuringBatch cleanly.
      const sceneCancel = new THREE.Scene()
      const cancel = new Volcanics(sceneCancel, sampler, () => 1, () => 1, cam, () => true, undefined, true)
      try {
        let ticks = 0
        await cancel.warmCpuDuringBatch(async () => {
          ticks++
          if (ticks === 1) cancel.rebuild()
        })
        expect(ticks).toBe(1)
        expect(priv(cancel).pendingInland).not.toBeNull()
        await cancel.warmCpuDuringBatch(async () => {})
        expect(priv(cancel).meshes.length).toBe(priv(eager).meshes.length)
        expect(totalVerts(cancel)).toBe(totalVerts(eager))
      } finally {
        cancel.dispose()
      }
    } finally {
      eager.dispose()
      deferred.dispose()
    }
  })

  it('defers Volcanic lava surfaces and bank stones while preserving immediate banksWanted and exact covered parity', async () => {
    applyPlanet('volcanic', 4)
    params.set(qualityLevel.def.id, 3)
    params.set(qualityProfile.def.id, 1) // mobile
    snapSeaLevel()
    const data = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 1 })
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)
    cam.position.set(0, 20, 0)
    cam.updateMatrixWorld()

    const sceneEager = new THREE.Scene()
    const sceneDefer = new THREE.Scene()
    const eager = new Volcanics(sceneEager, sampler, () => 1, () => 1, cam, () => true)
    const deferred = new Volcanics(sceneDefer, sampler, () => 1, () => 1, cam, () => true, undefined, true)
    try {
      // banksWanted must be immediately true in ctor so ProceduralTerrain enables terrain lava banks.
      expect(eager.banksWanted).toBe(true)
      expect(deferred.banksWanted).toBe(true)
      expect(priv(deferred).meshes.length).toBe(0)
      expect(priv(deferred).bankRocks).toBeNull()

      // The early draw must use the actual eruption meshes, even with a dormant geyser.
      const early = [...deferred.precompileLongestMeshes()]
      const banks = early.filter(m => (m.material as THREE.Material).name.startsWith('Lava bank'))
      expect(banks.length).toBeGreaterThan(0)
      expect(priv(deferred).pendingInland).not.toBeNull()
      expect(priv(deferred).bankRocks!.planted).toBeLessThan(priv(eager).bankRocks!.planted)
      for (const mesh of deferred.precompileMeshes()) {
        if ((mesh.material as THREE.Material).name.startsWith('Lava bank')) expect(banks).toContain(mesh)
      }
      const eruption = [...deferred.precompileMeshes()].filter(mesh => mesh.parent?.name === 'magma-geyser')
      expect(eruption.length).toBeGreaterThan(0)
      for (const mesh of eruption) expect(early).toContain(mesh)

      // Covered discovery + precompileMeshes match eager signatures without building all 6,000+ bank stones.
      expect(collectCoveredSignatures(deferred, sceneDefer)).toEqual(collectCoveredSignatures(eager, sceneEager))

      // Byte-identical shader parity for lava-inland-warm and warmed Lava bank stones.
      const warmLava = priv(deferred).warmInlandMesh!
      const realLava = priv(eager).meshes.find(m => (m.mesh.material as THREE.Material).name === 'lava-surface')!.mesh
      const warmRock = [...deferred.precompileMeshes()].find(m => (m.material as THREE.Material).name === 'Lava bank stones')!
      const realRock = [...eager.precompileMeshes()].find(m => (m.material as THREE.Material).name === 'Lava bank stones')!
      for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
        const wl = buildMeshStages(warmLava, lang, f16)
        const rl = buildMeshStages(realLava, lang, f16)
        expect(shaderScopeErrors(wl.vertex, wl.fragment, lang)).toEqual([])
        expect(wl.vertex).toBe(rl.vertex)
        expect(wl.fragment).toBe(rl.fragment)

        const wr = buildMeshStages(warmRock, lang, f16)
        const rr = buildMeshStages(realRock, lang, f16)
        expect(shaderScopeErrors(wr.vertex, wr.fragment, lang)).toEqual([])
        expect(wr.vertex).toBe(rr.vertex)
        expect(wr.fragment).toBe(rr.fragment)
      }

      // warmCpuDuringBatch completes all lava meshes and full bank-stone placement identically to eager.
      await deferred.warmCpuDuringBatch(async () => {})
      expect(priv(deferred).pendingInland).toBeNull()
      expect(priv(deferred).warmInlandMesh).toBeNull()
      expect(priv(deferred).meshes.length).toBe(priv(eager).meshes.length)
      expect(totalVerts(deferred)).toBe(totalVerts(eager))
      expect(priv(deferred).bankRocks!.planted).toBe(priv(eager).bankRocks!.planted)
    } finally {
      eager.dispose()
      deferred.dispose()
    }
  })

  it('preserves Desert waterfall sheets synchronously and keeps Alpine frozen ice colliders synchronous', async () => {
    // Desert: waterfall sheets + mist stay synchronous, heavy water ribbons defer cleanly.
    applyPlanet('desert', 4)
    params.set(qualityLevel.def.id, 3)
    snapSeaLevel()
    const desertData = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 1 })
    sealSeam(desertData)
    const desertSampler = new HeightSampler(desertData)
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)
    cam.position.set(0, 20, 0)
    cam.updateMatrixWorld()

    const scDE = new THREE.Scene()
    const scDD = new THREE.Scene()
    const desertEager = new Volcanics(scDE, desertSampler, () => 1, () => 1, cam, () => true)
    const desertDefer = new Volcanics(scDD, desertSampler, () => 1, () => 1, cam, () => true, undefined, true)
    try {
      expect(collectCoveredSignatures(desertDefer, scDD)).toEqual(collectCoveredSignatures(desertEager, scDE))
      await desertDefer.warmCpuDuringBatch(async () => {})
      expect(priv(desertDefer).meshes.length).toBe(priv(desertEager).meshes.length)
      expect(totalVerts(desertDefer)).toBe(totalVerts(desertEager))
    } finally {
      desertEager.dispose()
      desertDefer.dispose()
    }

    // Alpine: finite iceLine stays synchronous so alpineIceGround + Rapier ice colliders exist immediately.
    applyPlanet('alpine', 4)
    params.set(qualityLevel.def.id, 3)
    snapSeaLevel()
    const alpineData = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 1 })
    sealSeam(alpineData)
    expect(Number.isFinite(alpineIceLine(alpineData))).toBe(true)
    const alpineSampler = new HeightSampler(alpineData)
    const world = createWorld(9.81)
    const scA = new THREE.Scene()
    const alpine = new Volcanics(scA, alpineSampler, () => 1, () => 1, cam, () => true, world, true)
    try {
      expect(priv(alpine).pendingInland).toBeNull()
      expect(priv(alpine).warmInlandMesh).toBeNull()
      expect(priv(alpine).meshes.length).toBeGreaterThan(0)
      expect(world.colliders.len()).toBeGreaterThan(0)
    } finally {
      alpine.dispose()
      world.free()
    }
  })
})
