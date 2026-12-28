import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { RETIRE_FRAMES, clearRetired, freeRetired } from '../../src/core/retire'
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
  LOOK_DESERT,
} from '../../src/world/terrain/biomeFlora/BiomeFloraSystem'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { lodLevelMesh } from '../../src/world/lod/lodInstances'
import { buildDesertVariants } from '../../src/world/terrain/biomeFlora/biomeFloraForest'
import { desertAtlas } from '../../src/world/terrain/biomeFlora/biomeFloraAtlas'
import { buildDesertFloraLayout } from '../../src/world/terrain/biomeFlora/desertLayout'
import {
  countVertexBuffers,
  shaderScopeErrors,
  validateShaderMesh,
  WEBGPU_MAX_VERTEX_BUFFERS,
} from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'
import { spaceBaseBlocker } from './spaceBaseBlocker'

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
    params.set(qualityLevel.def.id, qualityLevel.def.default)
    params.set(qualityProfile.def.id, qualityProfile.def.default)
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  })

  it('keeps four complete indexed plants inside the triangle and vertex buffer budgets', () => {
    const variants = buildDesertVariants()
    const mat = new THREE.MeshBasicNodeMaterial()
    expect(variants.map(v => v.species)).toEqual(['Sunvault', 'Ember Harp', 'Dawnwheel', 'Windbells'])
    for (const v of variants) {
      for (const [geo, budget] of [[v.hero, 14000], [v.mid, 3500], [v.far, 550]] as const) {
        expect(geo.index!.count / 3).toBeLessThanOrEqual(budget)
        expect(geo.index!.count).toBeGreaterThan(0)
        expect(geo.boundingSphere!.radius).toBeGreaterThan(0)
        for (const key of ['position', 'normal', 'color', 'sap', 'uv']) {
          expect(geo.getAttribute(key).array.every(Number.isFinite)).toBe(true)
        }
        // As drawn: the hand-over between levels takes a buffer of its own (#1015).
        const inst = lodLevelMesh(geo, mat, 1, v.species).mesh
        expect(countVertexBuffers(inst).count).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
        inst.dispose()
        geo.dispose()
      }
    }
    mat.dispose()
  })

  it('keeps canopy coverage in the filtered atlas without exceeding one 512px RGBA mip chain', () => {
    const { atlas, bytes } = desertAtlas(802)
    expect(bytes).toBeLessThanOrEqual(1398100)
    expect(atlas.mipmaps).toHaveLength(10)
    let coverage = 0
    for (const { data, width } of atlas.mipmaps as unknown as {data: Uint8Array; width: number}[]) {
      if (width < 32) break
      let hits = 0
      for (let y = width / 2; y < width; y++) for (let x = 0; x < width / 2; x++) {
        if (data[(y * width + x) * 4 + 3] >= 128) hits++
      }
      const share = hits * 4 / (width * width)
      coverage ||= share
      expect(share).toBeGreaterThan(.25)
      expect(Math.abs(share - coverage)).toBeLessThan(.08)
    }
    atlas.dispose()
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
    expect(layoutA).toEqual(layoutB)
    // The way a driver faces follows live settings. The trunks are solid, so they may not (#1119).
    const facing = materializationPointOf(sampler).heading
    params.set('arrival.welcome', false)
    try {
      expect(materializationPointOf(sampler).heading).not.toBe(facing)
      expect(buildDesertFloraLayout(data, sampler, liquidTop, wet)).toEqual(layoutA)
    } finally {
      params.set('arrival.welcome', true)
    }
    expect(layoutA.groves.length).toBeGreaterThanOrEqual(6)
    expect(layoutA.sites.length).toBeGreaterThanOrEqual(100)

    const speciesPresent = new Set(layoutA.sites.map(s => s.species))
    expect(speciesPresent).toEqual(
      new Set(['Sunvault', 'Ember Harp', 'Dawnwheel', 'Windbells']),
    )

    // Clearances: spawn pads, arrival pad, roads, Space Bases & Desert Sanctuaries + ramps (#542), water
    const half = data.size * 0.5
    const invCell = 1 / data.cell
    const arrival = materializationPointOf(sampler)
    const pads = [...data.layout.spawns, { x: arrival.x, z: arrival.z }]

    for (const s of layoutA.sites) {
      expect(Number.isFinite(s.x + s.y + s.z)).toBe(true)
      expect(wet(s.x, s.z)).toBe(false)
      const row = Math.min(data.resolution - 1, Math.max(0, Math.round((s.z + half) * invCell)))
      const col = Math.min(data.resolution - 1, Math.max(0, Math.round((s.x + half) * invCell)))
      expect(data.roadDist[row * data.resolution + col]).toBeGreaterThanOrEqual(ROAD_FLAT_HALF + 8)
      for (const pad of pads) {
        const d = Math.hypot(wrapDelta(s.x, pad.x, data.size), wrapDelta(s.z, pad.z, data.size))
        expect(d).toBeGreaterThanOrEqual(Math.max(38, PAD_VEGETATION_CLEAR))
      }
      expect(spaceBaseBlocker(data.spaceBases, d => wrapDelta(0, d, data.size))(s.x, s.z, 9 - 1e-3)).toBe(false)
      expect(nearCavern(data, s.x, s.z, 18)).toBe(false)
      if (data.monument) {
        const m = data.monument
        expect(Math.hypot(wrapDelta(s.x, m.x, data.size), wrapDelta(s.z, m.z, data.size))).toBeGreaterThanOrEqual(m.radius + 10)
      }
      const g = layoutA.groves[s.groveId]
      const dx = wrapDelta(g.x, s.x, data.size), dz = wrapDelta(g.z, s.z, data.size)
      const c = Math.cos(g.corridorAngle), d = Math.sin(g.corridorAngle)
      expect(Math.abs(-dx * d + dz * c - 4.5 * Math.sin(.065 * (dx * c + dz * d)))).toBeGreaterThanOrEqual(7.5)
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
    sys.update(1)
    expect(sys.active).toBe(false)
    expect(sys.plantCount).toBe(0)
    expect(sys.atlasInfo).toBeNull()
    expect(sys.materialHandle).toBeUndefined()
    expect(sys.colliderCount()).toBe(0)

    // Switch to Desert on Desktop: activates with 1 shared material, compiles WGSL & GLSL with unified weatherFog
    params.set(qualityProfile.def.id, 2)
    params.set(qualityLevel.def.id, 4)
    applyPlanet('desert', 8021)
    snapSeaLevel()
    const desertData = sharedTerrain(8021, currentTerrainSettings())
    sampler.data = desertData
    sys.rebuild()
    // Mushrooms reserve these plants during loading. Drawing must use the same sites.
    for (const _ of sys.planSteps()) { /* finish the staged planting */ }
    const reserved = sys.canopySpace()
    expect(reserved?.count).toBeGreaterThan(0)
    const shell = { classList: { contains: (name: string): boolean => name === 'is-galaxy' } }
    vi.stubGlobal('document', { querySelector: () => shell })
    try {
      sys.update(1)
      expect(sys.atlasInfo).toBeNull()
      expect(sys.group.children).toHaveLength(0)
    } finally {
      vi.unstubAllGlobals()
    }
    shell.classList.contains = name => name === 'is-playing'
    sys.update(1)
    expect(sys.canopySpace()).toBe(reserved)
    expect(sys.layout()).toEqual(buildDesertFloraLayout(desertData, sampler))

    expect(sys.active).toBe(true)
    expect(sys.plantCount).toBeGreaterThan(80)
    expect(sys.atlasInfo?.width).toBe(512)
    const mat = sys.materialHandle!
    expect(mat).toBeTruthy()
    expect(mat.userData.leanFog).toBeUndefined()

    const firstSite = sys.layout().sites[0]
    camera.position.set(firstSite.x, firstSite.y + 4, firstSite.z + 18)
    camera.lookAt(firstSite.x, firstSite.y + 3, firstSite.z)
    camera.updateProjectionMatrix()
    sys.update(1)
    const st = sys.stats()
    expect(st.hero + st.mid).toBeGreaterThan(0)

    // Validate shared TSL material compiles cleanly with unified weatherFog on WGSL and GLSL
    const meshes = sys.group.children as THREE.InstancedMesh[]
    expect(new Set(meshes.map(m => m.material))).toEqual(new Set([mat]))
    const testMesh = meshes[0]
    {
      expect(validateShaderMesh(testMesh)).toEqual([])
      const wgsl = buildWithDesertFog(testMesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      const glsl = buildWithDesertFog(testMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      // Texture budget (#772): fragment shader samples only the 1 procedural atlas (+ weatherFog), well under 13
      const sampled = [...wgsl.fragment.matchAll(/var\s+\w+\s*:\s*texture_2d</g)]
      expect(sampled.length).toBeLessThanOrEqual(6)
    }

    const count = world.colliders.len()
    const sunvault = sys.layout().sites.find(s => s.species === 'Sunvault')
    expect(sunvault).toBeDefined()
    sys.syncColliders(sunvault!.x, sunvault!.z)
    // A Sunvault can have several solid pieces. The counter tracks trees,
    // even when the first batch has only built part of a tree.
    expect(sys.colliderCount()).toBeGreaterThan(0)
    expect(sys.colliderCount()).toBeLessThan(sys.layout().sites.length)
    expect(world.colliders.len() - count).toBeGreaterThanOrEqual(sys.colliderCount())
    const resources = sys['resources']!
    const daylight = resources.surface.daylight
    daylight.value = .123
    sys.update(0)
    sys.update(-1)
    expect(daylight.value).toBe(.123)
    const disposed = vi.fn()
    const owned = [...new Set([mat, resources.atlas.atlas, ...meshes, ...meshes.map(m => m.geometry)])]
    mat.addEventListener('dispose', disposed)
    resources.atlas.atlas.addEventListener('dispose', disposed)
    for (const mesh of meshes) {
      mesh.addEventListener('dispose', disposed)
      mesh.geometry.addEventListener('dispose', disposed)
    }
    sampler.data = volcData
    sys.rebuild()
    // Leaving mid-build must remove every piece and cancel the pending ones.
    expect(sys.colliderCount()).toBe(0)
    expect(world.colliders.len()).toBe(count)
    sys.syncColliders(sunvault!.x, sunvault!.z)
    expect(world.colliders.len()).toBe(count)
    // The shadow casters are freed a few drawn frames later (#1058).
    clearRetired()
    expect(disposed).toHaveBeenCalledTimes(owned.length)
    expect(sys.group.children).toHaveLength(0)
    expect(sys.atlasInfo).toBeNull()
    expect(sys.stats().drawCalls).toBe(0)
    sys.dispose()

    sampler.data = desertData
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 2)
    const mobile = new BiomeFloraSystem(scene, world, sampler, camera)
    mobile.update(1)
    expect(mobile.materialHandle?.userData.leanFog).toBe('fx')
    for (const g of mobile.layout().groves) {
      camera.position.set(g.x, sampler.heightAt(g.x, g.z) + 3, g.z)
      camera.lookAt(g.x + 10, camera.position.y, g.z)
      mobile.update(1)
      const stats = mobile.stats()
      expect(stats.drawCalls).toBeLessThanOrEqual(12)
      // A plant picks its level by its own size on screen (#1015), so any number may share one. A
      // level short of slots would leave plants out of a dense grove.
      for (const m of mobile.group.children as THREE.InstancedMesh[]) {
        const planted = mobile.layout().sites.filter(s => m.name.startsWith(s.species)).length
        expect(m.instanceMatrix.count, m.name).toBeGreaterThanOrEqual(planted)
      }
      const draws = (mobile.group.children as THREE.InstancedMesh[]).filter(m => m.visible && !m.castShadow)
      expect(draws).toHaveLength(stats.drawCalls)
      expect(draws.reduce((sum, m) => sum + m.count * m.geometry.index!.count / 3, 0)).toBe(stats.triangles)
    }
    mobile.dispose()
    expect(scene.children).toHaveLength(0)
    world.free()
  })

  it('keeps its painted skin and its compiled material when a brush stroke plants it again in view (#542)', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), scene = new THREE.Scene()
    params.set(qualityProfile.def.id, 2)
    params.set(qualityLevel.def.id, 4)
    applyPlanet('desert', 8021)
    snapSeaLevel()
    const desert = sharedTerrain(8021, currentTerrainSettings()), sampler = new HeightSampler(desert)
    const sys = new BiomeFloraSystem(scene, world, sampler, new THREE.PerspectiveCamera(55, 16 / 9, 0.2, 2000))
    sys.update(1)
    const plants = sys.plantCount, material = sys.materialHandle!, disposed = vi.fn()
    expect(plants).toBeGreaterThan(80)
    material.addEventListener('dispose', disposed)
    const gone = vi.fn(), old = sys.group.children as THREE.InstancedMesh[]
    for (const mesh of old) mesh.addEventListener('dispose', gone)
    const count = old.length
    sys.rebuild()
    sys.update(1)
    // The compiled shader goes with the last mesh that uses it, so the old ones outlive the first frame of the new.
    expect(gone, 'an old plant freed before the new ones have drawn').not.toHaveBeenCalled()
    for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired({})
    expect(gone, 'old plants freed after that').toHaveBeenCalledTimes(count)
    expect(sys.plantCount).toBe(plants)
    expect(sys.materialHandle, 'a new material compiles in view').toBe(material)
    expect(disposed, 'the skin was thrown away').not.toHaveBeenCalled()
    // Leaving the planet still frees it.
    applyPlanet('volcanic', 42)
    snapSeaLevel()
    sampler.data = sharedTerrain(42, currentTerrainSettings())
    sys.rebuild()
    expect(disposed).toHaveBeenCalledTimes(1)
    expect(sys.atlasInfo).toBeNull()
    sys.dispose()
    world.free()
  })

  it('prepares surface, warm-up pipeline meshes, and sliced CPU forest behind entry cover without idle-lobby work', async () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.2, 2000)
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 2)
    applyPlanet('desert', 8021)
    snapSeaLevel()
    const desertData = sharedTerrain(8021, currentTerrainSettings())
    const sampler = new HeightSampler(desertData)
    const sys = new BiomeFloraSystem(scene, world, sampler, camera)

    const classes = new Set<string>(['is-galaxy'])
    const overlay = { inert: false }
    let progressMounted = false
    const progressEl = {}
    const shell = {
      classList: { contains: (name: string) => classes.has(name) },
      querySelector: (selector: string) => (selector === '.shell-overlay' ? overlay : null),
    }
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === '.mira-shell' ? shell : selector === '.entry-warm-progress' && progressMounted ? progressEl : null,
    })

    try {
      // 1. Idle lobby stays completely cold.
      sys.prepareCoveredDraw()
      expect(sys.atlasInfo).toBeNull()
      expect(sys.active).toBe(false)
      expect([...sys.precompileMeshes()]).toHaveLength(0)

      // 2. Entry starts: prepareCoveredDraw stages atlas+surface and precompileMeshes yields count=1 warm meshes.
      overlay.inert = true
      progressMounted = true
      sys.prepareCoveredDraw()
      expect(sys.atlasInfo?.width).toBe(512)
      const warmMeshes = [...sys.precompileMeshes()] as THREE.InstancedMesh[]
      expect(warmMeshes.length).toBeGreaterThanOrEqual(1)
      for (const m of warmMeshes) {
        expect(m.count).toBe(1)
        expect(m.material).toBe(sys.materialHandle)
      }

      // 3. warmCpuDuringBatch finishes layout + variant meshes behind cover with frame yields.
      const yields: string[] = []
      await sys.warmCpuDuringBatch(async (label) => { yields.push(label) })
      expect(yields.length).toBeGreaterThanOrEqual(2)
      expect(sys.active).toBe(true)
      expect(sys.plantCount).toBeGreaterThan(80)
      const matBeforeReveal = sys.materialHandle
      // A different vertex format makes WebGPU compile again as the cover lifts.
      for (const plant of sys.group.children) {
        if (!(plant instanceof THREE.InstancedMesh) || !plant.instanceColor) continue
        for (const name of Object.keys(plant.geometry.attributes)) {
          expect(warmMeshes[0].geometry.getAttribute(name)?.itemSize, name).toBe(plant.geometry.getAttribute(name).itemSize)
        }
      }

      // 4. Handoff gap (progress removed before is-playing arrives while overlay is inert) retains warmed resources.
      progressMounted = false
      sys.update(1 / 60)
      expect(sys.active).toBe(true)
      expect(sys.materialHandle).toBe(matBeforeReveal)

      // 5. Reveal arrives: reuses the exact same material and forest with zero rebuild.
      classes.delete('is-galaxy')
      classes.add('is-playing')
      sys.update(1 / 60)
      expect(sys.active).toBe(true)
      expect(sys.materialHandle).toBe(matBeforeReveal)

      // 6. Returning to idle lobby releases cleanly.
      classes.delete('is-playing')
      classes.add('is-galaxy')
      overlay.inert = false
      sys.update(1 / 60)
      expect(sys.active).toBe(false)
      expect(sys.atlasInfo).toBeNull()
      expect(sys.group.children).toHaveLength(0)
    } finally {
      vi.unstubAllGlobals()
      sys.dispose()
      world.free()
    }
  })
})
