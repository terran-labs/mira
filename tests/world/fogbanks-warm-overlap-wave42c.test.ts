/**
 * Wave 42C boot CPU overlap (#151):
 * - Opt-in `deferInitialBuild` on `createFogBanks` and `deferFogMap` on `createEnvironment`
 *   defer `buildFogMap` and `fogCloudBridge.update()` out of synchronous world boot and into
 *   `Environment.warmCpuDuringBatch()` while preserving the exact `DataTexture` instance,
 *   bit-identical fog/weather maps, byte-identical shaders, and full synchronous fallbacks.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { postCloudFogBridge } from '../../src/fx/post/params'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { heightFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { shaderScopeErrors } from '../lib/shaderScope'

type BuiltShader = {
  scene: THREE.Scene
  camera: THREE.Camera
  lightsNode: THREE.LightsNode
  build(): void
  vertexShader: string
  fragmentShader: string
}

function buildFogShader(
  fogNode: unknown,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16 = false,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (f: string) => f16 && f === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  ;(scene as unknown as { fogNode: unknown }).fogNode = fogNode
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x8090a0 })
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as BuiltShader
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh, sky)
    mesh.geometry.dispose()
    mat.dispose()
  }
}

function makeWorldTerrain(planet: 'archipelago' | 'volcanic', seed = 4) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  const data = generateTerrain(seed, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 1 })
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const regenListeners: Array<() => void> = []
  const terrain = {
    size: data.size,
    heightAt: (x: number, z: number) => sampler.heightAt(x, z),
    liquidKindAt: (x: number, z: number) =>
      sampler.heightAt(x, z) < 0 ? (planet === 'volcanic' ? 'lava' : 'water') : null,
    liquidHeightAt: () => 0,
    spawnPoint: (i: number) => ({ position: new THREE.Vector3(i * 40 - 140, 10, i * 25 - 80), yaw: 0 }),
    onRegenerate: (fn: () => void) => {
      regenListeners.push(fn)
      return () => {
        const idx = regenListeners.indexOf(fn)
        if (idx >= 0) regenListeners.splice(idx, 1)
      }
    },
  } as unknown as Terrain
  return { terrain, fireRegenerate: () => { for (const fn of [...regenListeners]) fn() } }
}

function makeGameStub(coveredIdle = false) {
  return {
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    renderer: { toneMappingExposure: 1 },
    worldDrawDue: () => false,
    coveredIdle,
  }
}

describe('Wave 42C deferred FogBanks & Environment warmCpuDuringBatch (#151)', () => {
  const saved = params.snapshot('all')

  afterEach(() => {
    params.applySnapshot(saved)
    postCloudFogBridge.value = postCloudFogBridge.def.default
  })

  it('keeps standalone createFogBanks synchronous by default and builds bit-identically when deferred', async () => {
    for (const planet of ['archipelago', 'volcanic'] as const) {
      const { terrain } = makeWorldTerrain(planet, 4)
      const eager = createFogBanks(terrain)
      const deferred = createFogBanks(terrain, { deferInitialBuild: true })
      try {
        expect(eager.pending).toBe(false)
        expect(eager.map).not.toBeNull()
        const eagerTex = (eager.input.map as unknown as { value: THREE.DataTexture }).value
        const eagerData = eagerTex.image.data as Uint16Array
        expect(eagerData.some(v => v !== 0)).toBe(true)

        expect(deferred.pending).toBe(true)
        expect(deferred.map).toBeNull()
        const deferredTex = (deferred.input.map as unknown as { value: THREE.DataTexture }).value

        // Shaders compiled while deferred must be byte-identical to eager across WGSL f16, WGSL f32, and GLSL.
        if (planet === 'archipelago') {
          const eagerFog = heightFog(vec3(0.5, 0.6, 0.7), uniform(0.0002), undefined, eager.input)
          const deferFog = heightFog(vec3(0.5, 0.6, 0.7), uniform(0.0002), undefined, deferred.input)
          for (const [Builder, f16, lang] of [
            [THREE.WGSLNodeBuilder, true, 'wgsl'],
            [THREE.WGSLNodeBuilder, false, 'wgsl'],
            [THREE.GLSLNodeBuilder, false, 'glsl'],
          ] as const) {
            const a = buildFogShader(eagerFog, Builder, f16)
            const b = buildFogShader(deferFog, Builder, f16)
            expect(b.vertex).toBe(a.vertex)
            expect(b.fragment).toBe(a.fragment)
            expect(shaderScopeErrors(b.vertex, b.fragment, lang)).toEqual([])
          }
        }

        const labels: string[] = []
        await deferred.warmCpuDuringBatch(async label => { labels.push(label) })
        expect(labels).toEqual(['Building fog map'])
        expect(deferred.pending).toBe(false)
        expect(deferred.map).not.toBeNull()
        // Same DataTexture instance is preserved (no WebGPU bind-group rebind).
        expect((deferred.input.map as unknown as { value: THREE.DataTexture }).value).toBe(deferredTex)
        const deferData = deferredTex.image.data as Uint16Array
        expect(deferData.length).toBe(eagerData.length)
        expect(Array.from(deferData)).toEqual(Array.from(eagerData))
      } finally {
        eager.dispose()
        deferred.dispose()
      }
    }
  })

  it('handles direct update fallback, terrain regeneration before warm, and mid-yield disposal safely', async () => {
    const { terrain, fireRegenerate } = makeWorldTerrain('archipelago', 4)

    // 1. Direct update() flushes synchronously when pending.
    const direct = createFogBanks(terrain, { deferInitialBuild: true })
    try {
      expect(direct.pending).toBe(true)
      direct.update(6.5, new THREE.Vector3(0, 10, 0), 0.3, 300)
      expect(direct.pending).toBe(false)
      expect(direct.map).not.toBeNull()
    } finally {
      direct.dispose()
    }

    // 2. terrain.onRegenerate clears pending and turns warmCpuDuringBatch into a no-op.
    const regen = createFogBanks(terrain, { deferInitialBuild: true })
    try {
      expect(regen.pending).toBe(true)
      fireRegenerate()
      expect(regen.pending).toBe(false)
      const builtMap = regen.map
      expect(builtMap).not.toBeNull()
      let yielded = false
      await regen.warmCpuDuringBatch(async () => { yielded = true })
      expect(yielded).toBe(false)
      expect(regen.map).toBe(builtMap)
    } finally {
      regen.dispose()
    }

    // 3. dispose() mid-yield cancels build cleanly.
    const midDispose = createFogBanks(terrain, { deferInitialBuild: true })
    await midDispose.warmCpuDuringBatch(async () => {
      midDispose.dispose()
    })
    expect(midDispose.pending).toBe(false)
    expect(midDispose.map).toBeNull()
  })

  it('defers fog map and cloud bridge across covered Environment ticks and matches eager bit-for-bit after warmCpuDuringBatch', async () => {
    const { terrain } = makeWorldTerrain('archipelago', 4)
    postCloudFogBridge.value = 1

    const eagerGame = makeGameStub(true)
    const deferGame = makeGameStub(true)
    const eagerEnv = createEnvironment(eagerGame as unknown as Game, terrain)
    const deferEnv = createEnvironment(deferGame as unknown as Game, terrain, undefined, { deferFogMap: true })
    try {
      expect(eagerEnv.fogBanks.pending).toBe(false)
      expect(eagerEnv.fogBanks.map).not.toBeNull()

      // Covered 5 Hz boot ticks must NOT prematurely flush buildFogMap before warmCpuDuringBatch.
      expect(deferEnv.fogBanks.pending).toBe(true)
      expect(deferEnv.fogBanks.map).toBeNull()
      deferEnv.update!(1 / 5, 0.2)
      deferEnv.update!(1 / 5, 0.4)
      expect(deferEnv.fogBanks.pending).toBe(true)
      expect(deferEnv.fogBanks.map).toBeNull()

      // Running warmCpuDuringBatch populates both the fog map texture and the fog-cloud bridge bit-identically.
      const yieldLabels: string[] = []
      await deferEnv.warmCpuDuringBatch!(async label => { yieldLabels.push(label) })
      expect(yieldLabels).toEqual(['Building fog map'])
      expect(deferEnv.fogBanks.pending).toBe(false)
      expect(deferEnv.fogBanks.map).not.toBeNull()

      eagerEnv.update!(1 / 60, 0.6)
      deferGame.coveredIdle = false
      deferEnv.update!(1 / 60, 0.6)

      const eagerFogTex = (eagerEnv.fogBanks.input.map as unknown as { value: THREE.DataTexture }).value.image.data as Uint16Array
      const deferFogTex = (deferEnv.fogBanks.input.map as unknown as { value: THREE.DataTexture }).value.image.data as Uint16Array
      expect(Array.from(deferFogTex)).toEqual(Array.from(eagerFogTex))
      expect(deferEnv.clouds.weatherMap).toBeDefined()
      expect(eagerEnv.clouds.weatherMap).toBeDefined()
      expect(Array.from(deferEnv.clouds.weatherMap!.map.data)).toEqual(Array.from(eagerEnv.clouds.weatherMap!.map.data))
    } finally {
      eagerEnv.dispose?.()
      deferEnv.dispose?.()
    }
  })

  it('flushes deferred Environment fog map synchronously on uncovered update and cancels cleanly on mid-yield dispose', async () => {
    const { terrain } = makeWorldTerrain('volcanic', 4)

    // Uncovered update() fallback without warmCpuDuringBatch().
    const fallbackGame = makeGameStub(false)
    const fallbackEnv = createEnvironment(fallbackGame as unknown as Game, terrain, undefined, { deferFogMap: true })
    try {
      expect(fallbackEnv.fogBanks.pending).toBe(true)
      fallbackEnv.update!(1 / 60, 0.016)
      expect(fallbackEnv.fogBanks.pending).toBe(false)
      expect(fallbackEnv.fogBanks.map).not.toBeNull()
    } finally {
      fallbackEnv.dispose?.()
    }

    // Mid-yield Environment.dispose() cancels safely.
    const disposeGame = makeGameStub(true)
    const disposeEnv = createEnvironment(disposeGame as unknown as Game, terrain, undefined, { deferFogMap: true })
    await disposeEnv.warmCpuDuringBatch!(async () => {
      disposeEnv.dispose?.()
    })
    expect(disposeEnv.fogBanks.pending).toBe(false)
    expect(disposeEnv.fogBanks.map).toBeNull()
  })
})
