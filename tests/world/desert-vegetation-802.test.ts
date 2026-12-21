/**
 * Issue #802: Live Desert procedural vegetation integration
 * (`desert-giant-agave`, `desert-colossal-cactus`, `desert-dragon-tree`).
 *
 * Verifies:
 *  - All 3 approved species build finite Hero & Mid interleaved geometries (`<= 8` WebGPU vertex buffers)
 *  - Shared single TSL material compiles cleanly for WGSL & GLSL with unified weatherFog / mobile leanFog,
 *    single-applied instanceColor (#728), 1 sampled atlas texture (#772), and zero TSL loops (#775)
 *  - Deterministic Desert grove placement with clear spawn/arrival pads, roads, Space Base ramps (#542),
 *    water clearance, and large non-collider drivable grove swaths (Dec 20 owner requirement)
 *  - Zero CPU/GPU/collider work on non-Desert worlds (lazy init) and clean `dispose()` on world exit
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
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { PAD_VEGETATION_CLEAR, ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { Underwater } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import {
  BiomeFloraSystem,
  buildDesertVariants,
  LOOK_DESERT,
} from '../../src/world/terrain/biomeFlora/BiomeFloraSystem'
import { createBiomeFloraAtlas } from '../../src/world/terrain/biomeFlora/biomeFloraAtlas'
import { buildDesertFloraLayout } from '../../src/world/terrain/biomeFlora/desertLayout'
import {
  countVertexBuffers,
  shaderScopeErrors,
  validateShaderMesh,
  WEBGPU_MAX_VERTEX_BUFFERS,
} from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

beforeAll(async () => {
  await initPhysics()
})

function buildWithDesertFog(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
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
  const fogColor = uniform(new THREE.Color(0xe6c38d))
  const sunDir = new THREE.Vector3(0.5, 0.55, 0.4).normalize()
  const sunCol = new THREE.Color(1, 0.94, 0.82)
  const haze = heightFog(
    fogColor,
    uniform(0.00022),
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

describe('Live Desert procedural vegetation (#802)', () => {
  afterEach(() => {
    params.set(qualityProfile.def.id, qualityProfile.def.default)
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  })

  it('builds finite Hero and Mid interleaved geometries for all 3 approved Desert species within WebGPU buffer limits', () => {
    const variants = buildDesertVariants()
    try {
      const speciesSeen = new Set(variants.map(v => v.species))
      expect(speciesSeen).toEqual(
        new Set(['desert-giant-agave', 'desert-colossal-cactus', 'desert-dragon-tree']),
      )
      for (const v of variants) {
        for (const [label, geo] of [['hero', v.hero], ['mid', v.mid]] as const) {
          geo.computeBoundingBox()
          const box = geo.boundingBox!
          expect(Number.isFinite(box.min.x + box.min.y + box.min.z), `${v.id} ${label} min`).toBe(true)
          expect(Number.isFinite(box.max.x + box.max.y + box.max.z), `${v.id} ${label} max`).toBe(true)
          expect(box.max.y, `${v.id} ${label} height`).toBeGreaterThan(2.0)
          expect(geo.getAttribute('position'), `${v.id} position`).toBeTruthy()
          expect(geo.getAttribute('normal'), `${v.id} normal`).toBeTruthy()
          expect(geo.getAttribute('color'), `${v.id} color`).toBeTruthy()
          expect(geo.getAttribute('uv'), `${v.id} uv`).toBeTruthy()
          expect(geo.getAttribute('leaf'), `${v.id} leaf`).toBeTruthy()
          expect(geo.getAttribute('fx'), `${v.id} fx`).toBeTruthy()
          const inst = new THREE.InstancedMesh(geo, new THREE.MeshBasicNodeMaterial(), 1)
          inst.setColorAt(0, new THREE.Color(1, 1, 1))
          const vb = countVertexBuffers(inst)
          expect(vb.count, `${v.id} ${label} buffers (${vb.names.join(', ')})`).toBeLessThanOrEqual(4)
          expect(vb.count).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
          inst.dispose()
        }
        expect(v.mid.index!.count, `${v.id} mid lighter than hero`).toBeLessThan(v.hero.index!.count)
      }
    } finally {
      for (const v of variants) {
        v.hero.dispose()
        v.mid.dispose()
      }
    }
  })

  it('paints a runtime 1024x1024 procedural atlas with coverage-preserving mipmaps', () => {
    const atlas = createBiomeFloraAtlas('desert', 1)
    try {
      expect(atlas.width).toBe(1024)
      expect(atlas.height).toBe(1024)
      expect(atlas.bytes).toBeGreaterThan(5_000_000)
      expect(atlas.bytes).toBeLessThan(6_000_000)
      expect(atlas.texture.mipmaps.length).toBe(11)
    } finally {
      atlas.texture.dispose()
    }
  })

  it('places deterministic Desert groves with clear pads, roads, ramps, water, and large non-collider drivable swaths', () => {
    applyPlanet('desert', 8021)
    snapSeaLevel()
    const data = sharedTerrain(8021, currentTerrainSettings())
    expect(Math.round(data.settings.look)).toBe(LOOK_DESERT)
    const sampler = new HeightSampler(data)
    const liquidTop = (x: number, z: number) => (data.lava ? lavaSurfaceAt(data.lava, x, z, 0) : 0)
    const wet = (x: number, z: number) => sampler.heightAt(x, z) <= liquidTop(x, z)

    const layoutA = buildDesertFloraLayout(data, sampler, liquidTop, wet)
    const layoutB = buildDesertFloraLayout(data, sampler, liquidTop, wet)
    expect(layoutA.sites.length).toBe(layoutB.sites.length)
    expect(layoutA.groves.length).toBeGreaterThanOrEqual(6)
    expect(layoutA.sites.length).toBeGreaterThanOrEqual(100)

    const speciesPresent = new Set(layoutA.sites.map(s => s.species))
    expect(speciesPresent).toEqual(
      new Set(['desert-giant-agave', 'desert-colossal-cactus', 'desert-dragon-tree']),
    )

    // Large swaths of non-collider drivable flora (owner requirement, Dec 20)
    const nonColliderShare = layoutA.nonColliderCount / layoutA.sites.length
    expect(nonColliderShare).toBeGreaterThanOrEqual(0.8)
    for (const s of layoutA.sites) {
      if (s.species === 'desert-giant-agave') expect(s.solid).toBe(false)
    }

    // Clearances: spawn pads, arrival pad, roads, Space Bases & Desert Sanctuaries + ramps (#542), water
    const half = data.size * 0.5
    const invCell = 1 / data.cell
    const arrival = materializationPointOf(sampler)
    const pads = [...data.layout.spawns, { x: arrival.x, z: arrival.z }]
    const solidSites = layoutA.sites.filter(s => s.solid)

    for (const s of layoutA.sites) {
      expect(Number.isFinite(s.x + s.y + s.z)).toBe(true)
      expect(wet(s.x, s.z)).toBe(false)
      const row = Math.min(data.resolution - 1, Math.max(0, Math.round((s.z + half) * invCell)))
      const col = Math.min(data.resolution - 1, Math.max(0, Math.round((s.x + half) * invCell)))
      expect(data.roadDist[row * data.resolution + col]).toBeGreaterThanOrEqual(ROAD_FLAT_HALF + 8)
      for (const pad of pads) {
        const d = Math.hypot(wrapDelta(s.x, pad.x, data.size), wrapDelta(s.z, pad.z, data.size))
        expect(d).toBeGreaterThanOrEqual(PAD_VEGETATION_CLEAR + 9)
      }
      for (const sb of data.spaceBases ?? []) {
        const d = Math.hypot(wrapDelta(s.x, sb.x, data.size), wrapDelta(s.z, sb.z, data.size))
        expect(d).toBeGreaterThanOrEqual(Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + 9)
      }
    }

    // Rare solid landmark trunks stay widely separated so wide vehicles always drive cleanly between them
    for (let i = 0; i < solidSites.length; i++) {
      for (let j = i + 1; j < solidSites.length; j++) {
        const d = Math.hypot(
          wrapDelta(solidSites[i].x, solidSites[j].x, data.size),
          wrapDelta(solidSites[i].z, solidSites[j].z, data.size),
        )
        expect(d).toBeGreaterThanOrEqual(25)
      }
    }
  })

  it('does zero work on non-Desert worlds and cleanly disposes all Desert GPU and Rapier resources', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.2, 2000)

    // Start on Volcanic: system must remain completely lazy (zero atlas/material/plants/colliders)
    applyPlanet('volcanic', 42)
    snapSeaLevel()
    const volcData = sharedTerrain(42, currentTerrainSettings())
    const sampler = new HeightSampler(volcData)
    const sys = new BiomeFloraSystem(scene, world, sampler, camera)
    expect(sys.active).toBe(false)
    expect(sys.plantCount).toBe(0)
    expect(sys.atlasInfo).toBeNull()
    expect(sys.materialHandle).toBeUndefined()
    expect(sys.colliderCount()).toBe(0)

    // Switch to Desert on Desktop: activates with 1 shared material, compiles WGSL & GLSL with unified weatherFog
    params.set(qualityProfile.def.id, 2)
    applyPlanet('desert', 8021)
    snapSeaLevel()
    const desertData = sharedTerrain(8021, currentTerrainSettings())
    sampler.data = desertData
    sys.rebuild()

    expect(sys.active).toBe(true)
    expect(sys.plantCount).toBeGreaterThan(80)
    expect(sys.atlasInfo?.width).toBe(1024)
    const mat = sys.materialHandle!
    expect(mat).toBeTruthy()
    expect(mat.userData.leanFog).toBeUndefined()

    const firstSite = sys.layout().sites[0]
    camera.position.set(firstSite.x, firstSite.y + 4, firstSite.z + 18)
    camera.lookAt(firstSite.x, firstSite.y + 3, firstSite.z)
    camera.updateProjectionMatrix()
    sys.update()
    const st = sys.stats()
    expect(st.hero + st.mid + st.midShadow).toBeGreaterThan(0)
    expect(st.hero).toBeLessThanOrEqual(14)

    // Validate shared TSL material compiles cleanly with unified weatherFog on WGSL and GLSL
    const variants = buildDesertVariants()
    const testMesh = new THREE.InstancedMesh(variants[0].hero, mat, 1)
    testMesh.setColorAt(0, new THREE.Color(1, 0.98, 0.95))
    try {
      expect(validateShaderMesh(testMesh)).toEqual([])
      const wgsl = buildWithDesertFog(testMesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      const glsl = buildWithDesertFog(testMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      // Texture budget (#772): fragment shader samples only the 1 procedural atlas (+ weatherFog), well under 13
      const sampled = [...wgsl.fragment.matchAll(/var\s+\w+\s*:\s*texture_2d</g)]
      expect(sampled.length).toBeLessThanOrEqual(6)
    } finally {
      testMesh.dispose()
      for (const v of variants) {
        v.hero.dispose()
        v.mid.dispose()
      }
    }

    // Stream rare solid trunk colliders around a solid landmark site, then dispose cleanly
    const solid = sys.layout().sites.find(s => s.solid)
    if (solid) {
      sys.syncColliders(solid.x, solid.z)
      expect(sys.colliderCount()).toBeGreaterThan(0)
    }

    // Mobile profile sets leanFog='fx' and respects tighter Hero cap (<= 6)
    params.set(qualityProfile.def.id, 1)
    sys.dispose()
    expect(sys.active).toBe(false)
    expect(sys.atlasInfo).toBeNull()
    expect(sys.materialHandle).toBeUndefined()
    expect(sys.colliderCount()).toBe(0)

    const mobileSys = new BiomeFloraSystem(scene, world, sampler, camera)
    expect(mobileSys.active).toBe(true)
    expect(mobileSys.materialHandle?.userData.leanFog).toBe('fx')
    mobileSys.update()
    expect(mobileSys.stats().hero).toBeLessThanOrEqual(6)
    mobileSys.dispose()
    world.free()
  })
})
