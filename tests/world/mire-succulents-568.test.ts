/**
 * Issue #568: Giant Mire succulent groves (mixed tall branching jade paddles + low spiral rosettes).
 * Verifies Mire-only placement, driving corridor & wide-vehicle clearance, mushroom coexistence,
 * #681 fog parity (full weatherFog desktop / leanFog='fx' mobile), #151 mobile/GPU hygiene,
 * WGSL f16/f32 + GLSL compilation, toroidal wrap matrix sync, and Rapier trunk collider streaming.
 */
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { Terrain } from '../../src/world/Terrain'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import {
  buildMixedSucculentLayout,
  buildSucculentGeometries,
  LOOK_MIRE,
  SucculentGroves,
} from '../../src/world/terrain/SucculentGroves'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { countVertexBuffers, shaderScopeErrors, validateShaderMesh, WEBGPU_MAX_VERTEX_BUFFERS } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

beforeAll(async () => { await initPhysics() })

function buildWithMireFog(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const terrain = {
    size: 2048,
    heightAt: () => 5,
    liquidKindAt: () => null,
    liquidHeightAt: () => 0,
  } as unknown as Terrain
  const banks = createFogBanks(terrain)
  const fogColor = uniform(new THREE.Color(0x6ea07a))
  const sunDir = new THREE.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new THREE.Color(1, 0.96, 0.9)
  const haze = heightFog(
    fogColor,
    uniform(0.00067),
    { direction: () => sunDir, color: () => sunCol, sky: () => sky.color, fxColor: fogColor },
    banks.input,
  )
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera } as unknown as Game
  const underwater = new Underwater(game, terrain)
  const prevParent = mesh.parent
  if (prevParent) prevParent.remove(mesh)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      fogNode: unknown
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    if (prevParent) prevParent.add(mesh)
    underwater.dispose()
    banks.dispose()
  }
}

describe('Giant Mire succulent groves (#568)', () => {
  afterEach(() => {
    params.set(qualityProfile.def.id, qualityProfile.def.default)
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  })

  it('builds deterministic mixed jade-paddle + spiral-rosette groves strictly on Mire with clear driving corridors, wide-vehicle headroom, and mushroom spacing', () => {
    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    expect(Math.round(data.settings.look)).toBe(LOOK_MIRE)
    const sampler = new HeightSampler(data)
    const sea = 0
    const liquidTop = (x: number, z: number) => (data.lava ? lavaSurfaceAt(data.lava, x, z, sea) : sea)
    const wet = (x: number, z: number) => sampler.heightAt(x, z) <= liquidTop(x, z)

    const layoutA = buildMixedSucculentLayout(data, sampler, liquidTop, wet)
    const layoutB = buildMixedSucculentLayout(data, sampler, liquidTop, wet)
    expect(layoutA).toEqual(layoutB)
    expect(layoutA.paddles.length).toBeGreaterThanOrEqual(40)
    expect(layoutA.rosettes.length).toBeGreaterThanOrEqual(35)
    expect(layoutA.paddles.length + layoutA.rosettes.length).toBeLessThanOrEqual(120)
    expect(layoutA.groveCenters.length).toBeGreaterThanOrEqual(6)

    const pad0 = materializationPointOf(sampler)
    const slopeAt = (x: number, z: number) => {
      const gx = (sampler.heightAt(x + 2, z) - sampler.heightAt(x - 2, z)) / 4
      const gz = (sampler.heightAt(x, z + 2) - sampler.heightAt(x, z - 2)) / 4
      return Math.hypot(gx, gz)
    }
    const grottos = buildGrottoLayout(data, (x, z) => sampler.heightAt(x, z), slopeAt, liquidTop, wet, 1, 0, 0.5)
    const half = data.size * 0.5
    const roadDistAt = (x: number, z: number) => {
      const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((x + half) / data.cell)))
      const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((z + half) / data.cell)))
      return data.roadDist[iz * data.resolution + ix]
    }

    const all = [...layoutA.paddles, ...layoutA.rosettes]
    for (let i = 0; i < all.length; i++) {
      const a = all[i]
      // Dry bank margin & finite coordinates
      expect(Number.isFinite(a.x + a.y + a.z + a.scale)).toBe(true)
      expect(wet(a.x, a.z)).toBe(false)
      expect(a.y - liquidTop(a.x, a.z)).toBeGreaterThanOrEqual(2.0)
      // Road & spawn pad clearance
      expect(roadDistAt(a.x, a.z)).toBeGreaterThanOrEqual(a.kind === 'paddles' ? 18 : 11.5)
      expect(Math.hypot(wrapDelta(a.x, pad0.x, data.size), wrapDelta(a.z, pad0.z, data.size))).toBeGreaterThanOrEqual(46)
      // Mushroom grotto clearance
      for (const g of grottos) {
        expect(Math.hypot(wrapDelta(a.x, g.x, data.size), wrapDelta(a.z, g.z, data.size))).toBeGreaterThanOrEqual(15)
      }
      // Tall paddle drive-under clearance (Cyber Leviathan / Omega headroom >= 3.99 m, trunk collider strictly below canopy)
      if (a.kind === 'paddles') {
        expect(a.minCanopyClearY).toBeGreaterThanOrEqual(3.99)
        expect(a.colliderHalfH * 2 - 0.15).toBeLessThan(a.minCanopyClearY)
      }
      // Trunk-to-trunk gap leaves wide driving corridors between every pair of succulents
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j]
        const gap = Math.hypot(wrapDelta(a.x, b.x, data.size), wrapDelta(a.z, b.z, data.size)) - a.trunkRadius - b.trunkRadius
        expect(gap).toBeGreaterThan(4.5)
      }
    }
  })

  it('produces zero succulent plants, meshes, and colliders on non-Mire planets', () => {
    for (const [planet, seed] of [['alpine', 7], ['archipelago', 7], ['desert', 558900], ['volcanic', 1], ['ares', 42]] as const) {
      applyPlanet(planet, seed)
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const groves = new SucculentGroves(scene, undefined, sampler, camera, () => 0, () => false)
      try {
        expect(groves.active, planet).toBe(false)
        expect(groves.layout().length, planet).toBe(0)
        expect(groves.group.children.length, planet).toBe(0)
      } finally {
        groves.dispose()
      }
    }
  })

  it('enforces #681 fog parity, #151 mobile shadow/buffer hygiene, and compiles cleanly in WGSL f16/f32 and GLSL', () => {
    const pGeo = buildSucculentGeometries('paddles')
    const rGeo = buildSucculentGeometries('rosettes')
    expect(pGeo.metrics.lod1Triangles).toBeLessThan(pGeo.metrics.lod0Triangles)
    expect(rGeo.metrics.lod1Triangles).toBeLessThan(rGeo.metrics.lod0Triangles)
    pGeo.lod0.dispose(); pGeo.lod1.dispose()
    rGeo.lod0.dispose(); rGeo.lod1.dispose()

    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    const sampler = new HeightSampler(data)

    // Desktop: full weatherFog (leanFog unset), receiveShadow = true
    params.set(qualityProfile.def.id, 2)
    const sceneD = new THREE.Scene()
    const camD = new THREE.PerspectiveCamera()
    const grovesD = new SucculentGroves(sceneD, undefined, sampler, camD, () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    try {
      expect(grovesD.active).toBe(true)
      expect(grovesD.material.userData.leanFog).toBeUndefined()
      const meshesD: THREE.Mesh[] = []
      grovesD.group.traverse((o) => { if (o instanceof THREE.Mesh) meshesD.push(o) })
      expect(meshesD.length).toBeGreaterThan(0)
      for (const m of meshesD) {
        expect(m.receiveShadow, m.name).toBe(true)
        expect(m.castShadow, m.name).toBe(false)
        const vb = countVertexBuffers(m)
        expect(vb.count, `${m.name} buffers`).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
      }
      const sampleD = meshesD[0]
      expect(validateShaderMesh(sampleD), 'desktop WGSL f32 + GLSL').toEqual([])
      const fogF32 = buildWithMireFog(sampleD, THREE.WGSLNodeBuilder, false)
      expect(shaderScopeErrors(fogF32.vertex, fogF32.fragment, 'wgsl'), 'desktop Mire fog WGSL f32').toEqual([])
      const fogGlsl = buildWithMireFog(sampleD, THREE.GLSLNodeBuilder, false)
      expect(shaderScopeErrors(fogGlsl.vertex, fogGlsl.fragment, 'glsl'), 'desktop Mire fog GLSL').toEqual([])
    } finally {
      grovesD.dispose()
    }

    // Mobile: leanFog = 'fx', receiveShadow = false, WGSL f16 clean
    params.set(qualityProfile.def.id, 1)
    const sceneM = new THREE.Scene()
    const camM = new THREE.PerspectiveCamera()
    const grovesM = new SucculentGroves(sceneM, undefined, sampler, camM, () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    try {
      expect(grovesM.material.userData.leanFog).toBe('fx')
      const meshesM: THREE.Mesh[] = []
      grovesM.group.traverse((o) => { if (o instanceof THREE.Mesh) meshesM.push(o) })
      expect(meshesM.length).toBeGreaterThan(0)
      for (const m of meshesM) expect(m.receiveShadow, `mobile ${m.name}`).toBe(false)
      const fogF16 = buildWithMireFog(meshesM[0], THREE.WGSLNodeBuilder, true)
      expect(shaderScopeErrors(fogF16.vertex, fogF16.fragment, 'wgsl'), 'mobile leanFog=fx WGSL f16').toEqual([])
    } finally {
      grovesM.dispose()
    }
  })

  it('wraps grove roots across the torus seam with synced matrixWorld, switches LOD, and streams Rapier trunk colliders cleanly', () => {
    applyPlanet('swamp', 562949)
    snapSeaLevel()
    const data = sharedTerrain(562949, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const groves = new SucculentGroves(scene, world, sampler, camera, () => 0, (x, z) => sampler.heightAt(x, z) <= 0)
    try {
      const c0 = groves.centers()[0]
      expect(c0).toBeDefined()
      // Move camera to Grove 0: LOD0 active, colliders streamed in
      camera.position.set(c0.x, 10, c0.z)
      groves.update()
      groves.syncColliders(c0.x, c0.z)
      expect(groves.colliderCount()).toBeGreaterThan(0)

      // Shift camera one full tile away across the torus seam: grove wraps cleanly and matrixWorld matches position
      const wrappedX = c0.x + data.size
      camera.position.set(wrappedX, 10, c0.z)
      groves.update()
      const root0 = groves.group.children[0]
      expect(Math.abs(root0.position.x - wrappedX)).toBeLessThan(1)
      expect(Math.abs(root0.matrixWorld.elements[12] - root0.position.x)).toBeLessThan(1e-3)

      // Move far away from all groves: colliders prune cleanly
      groves.syncColliders(c0.x + 900, c0.z + 900)
      expect(groves.colliderCount()).toBeLessThan(groves.layout().length)
    } finally {
      groves.dispose()
      expect(groves.colliderCount()).toBe(0)
      world.free()
    }
  })
})
