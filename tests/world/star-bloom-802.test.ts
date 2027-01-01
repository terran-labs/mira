import { initPhysics, RAPIER } from '../../src/core/physics'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { landChainKey, landChainLeanOf } from '../../src/world/terrain/chainSlots'
import * as T from 'three/webgpu'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import { RETIRE_FRAMES, freeRetired } from '../../src/core/retire'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SPAWN_BLEND_RADIUS } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { bloomGeometry } from '../../src/world/terrain/starBloom/bloomGeometry'
import { bloomSites, createStarBlooms, freeBloomSkin, type BloomSkin } from '../../src/world/terrain/starBloom/StarBlooms'
import { validateShaderMesh } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved); snapSeaLevel() })

function mire() {
  applyPlanet('swamp', 1)
  snapSeaLevel()
  const data = sharedTerrain(1, currentTerrainSettings())
  return { sampler: new HeightSampler(data), water: (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, 0) }
}

describe('Mire star-blooms', () => {
  for (const [level, limit] of [['hero', 18000], ['mid', 6000], ['far', 600]] as const) {
    it(level + ' stays in budget and keeps both poses inside the plant bounds', () => {
      const geometry = bloomGeometry(level)
      const triangles = geometry.index!.count / 3
      expect(triangles).toBeGreaterThan(0)
      expect(triangles).toBeLessThanOrEqual(limit)
      for (const key of ['position', 'openPosition']) {
        const position = geometry.getAttribute(key) as T.BufferAttribute
        const box = new T.Box3().setFromBufferAttribute(position)
        expect(box.max.y).toBeGreaterThanOrEqual(3)
        expect(box.max.y).toBeLessThanOrEqual(4.5)
        expect(box.min.y).toBeLessThanOrEqual(0)
        const point = new T.Vector3()
        let outside = 0
        for (let i = 0; i < position.count; i++) {
          if (!geometry.boundingSphere!.containsPoint(point.fromBufferAttribute(position, i))) outside++
        }
        expect(outside).toBe(0)
      }
      geometry.dispose()
    })
  }

  it('does no sampling, painting or scene work on other worlds', () => {
    const scene = new T.Scene(), paint = vi.fn(), water = vi.fn()
    const other = { data: { settings: { look: 3 } } } as HeightSampler
    expect(createStarBlooms(scene, other, water, [], paint)).toBeNull()
    expect(paint).not.toHaveBeenCalled()
    expect(water).not.toHaveBeenCalled()
    expect(scene.children).toHaveLength(0)
  })

  it('leaves the driving surface, roads, pads, graded ramps and grotto centres clear', () => {
    const { sampler, water } = mire()
    const { data } = sampler
    const centre = bloomSites(sampler, water, [])[0]
    expect(centre).toBeDefined()
    const before = data.heights.slice()
    const sites = bloomSites(sampler, water, [centre])
    expect(sites.length).toBeGreaterThan(0)
    expect(sites.some(p => Math.abs(water(p.x, p.z) - p.y) < 1)).toBe(true)
    expect(data.heights.every((v, i) => v === before[i])).toBe(true)
    for (const p of sites) {
      const distance = (q: { x: number; z: number }) => wrapDistance(p.x, p.z, q.x, q.z, data.size)
      for (const pad of data.layout.spawns) expect(distance(pad)).toBeGreaterThan(SPAWN_BLEND_RADIUS)
      for (const base of data.spaceBases ?? []) expect(distance(base)).toBeGreaterThan(base.gradeRadius ?? base.footprintRadius)
      expect(distance(centre)).toBeGreaterThan(30)
      const cell = (x: number) => Math.round((x + data.size / 2) / data.cell)
      expect(data.roadDist[cell(p.z) * data.resolution + cell(p.x)]).toBeGreaterThan(ROAD_FLAT_HALF + 3)
    }
  })

  it('pushes back at the neck while the flower still opens for a visitor', async () => {
    await initPhysics()
    const seed = canonicalSeed('swamp')
    applyPlanet('swamp', seed)
    snapSeaLevel()
    const sampler = new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
    const scene = new T.Scene(), world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const blooms = createStarBlooms(scene, sampler, () => 0, [], () => new T.Texture(), world)!
    const p = blooms.sites[0]
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(p.x, p.y + .9, p.z + 1.4).setLinvel(0, 0, -2))
    world.createCollider(RAPIER.ColliderDesc.cuboid(.6, .3, .6), body)
    const key = landChainKey(scene.children[0].userData.chainPatch, 0)
    try {
      for (let i = 0; i < 12; i++) {
        blooms.physics.syncColliders(p.x, p.z)
        blooms.physics.stepSprings(body, world.timestep)
        world.step()
        blooms.update(world.timestep, p, body.translation(), 1)
      }
      expect(body.linvel().z).toBeGreaterThan(-2)
      expect(p.response).toBeGreaterThan(0)
      expect(landChainLeanOf(key)).toBeDefined()
    } finally {
      blooms.dispose()
      world.removeRigidBody(body)
      expect(world.colliders.len()).toBe(0)
      expect(landChainLeanOf(key)).toBeUndefined()
      world.free()
    }
  })

  it('adds only render instances, shares one surface, freezes on pause and frees all batches', () => {
    const { sampler, water } = mire()
    const scene = new T.Scene(), atlas = new T.CanvasTexture({} as HTMLCanvasElement)
    const paint = vi.fn(() => atlas)
    const blooms = createStarBlooms(scene, sampler, water, [], paint)!
    expect(paint).toHaveBeenCalledOnce()
    const meshes = [...scene.children] as T.InstancedMesh[]
    expect(meshes).toHaveLength(3)
    const p = blooms.sites[0]
    blooms.update(1, p, p, 1)
    expect(p.response).toBeGreaterThan(0)
    const response = p.response
    for (const dt of [0, -1]) {
      blooms.update(dt, p, undefined, 0)
      expect(blooms.surface.seconds.value).toBe(1)
      expect(blooms.surface.daylight.value).toBe(1)
      expect(p.response).toBe(response)
    }
    // Offline builders have no device to query for the instance uniform limit.
    const builder = T.NodeBuilder.prototype as T.NodeBuilder & { getUniformBufferLimit(): number }
    const limit = vi.spyOn(builder, 'getUniformBufferLimit').mockReturnValue(65536)
    try {
      for (const mesh of meshes) {
        expect(mesh.isInstancedMesh).toBe(true)
        expect(mesh.material).toBe(blooms.surface.material)
        expect(mesh.instanceColor).toBeNull()
        expect(validateShaderMesh(mesh)).toEqual([])
      }
    } finally { limit.mockRestore() }
    expect(blooms.surface.material.transparent).toBe(false)
    expect(blooms.surface.material.fog).toBe(true)
    const freed = [atlas, blooms.surface.material, ...meshes, ...meshes.map(m => m.geometry)]
      .map(resource => vi.spyOn(resource, 'dispose'))
    blooms.dispose()
    expect(scene.children).toHaveLength(0)
    // A mesh goes a few drawn frames later, once its replacement holds the shader.
    for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired({})
    for (const dispose of freed) expect(dispose).toHaveBeenCalledOnce()
  })

  it('keeps its atlas and material for a world made again, and frees them once with their keeper (#542)', () => {
    const { sampler, water } = mire()
    const scene = new T.Scene(), atlas = new T.CanvasTexture({} as HTMLCanvasElement), paint = vi.fn(() => atlas)
    const kept: { skin?: BloomSkin } = {}
    const first = createStarBlooms(scene, sampler, water, [], paint, undefined, undefined, kept)!, meshes = [...scene.children]
    first.update(1, first.sites.at(-1)!, undefined, 1)
    const dispose = vi.spyOn(first.surface.material, 'dispose')
    first.dispose()
    expect(scene.children).toHaveLength(0)
    const again = createStarBlooms(scene, sampler, water, [], paint, undefined, undefined, kept)!
    expect(scene.children, 'the meshes, whose shaders are built').toEqual(meshes)
    expect(again.surface.material).toBe(first.surface.material)
    expect(paint).toHaveBeenCalledOnce()
    // Every plant stands where new meshes would have it: nothing of the last planting is left on these.
    const apart = new T.Scene(), other = createStarBlooms(apart, sampler, water, [], () => new T.CanvasTexture({} as HTMLCanvasElement))!
    const eye = { ...again.sites[0] }
    for (const blooms of [again, other]) blooms.update(1, eye, undefined, 1)
    const drawn = (from: T.Scene) => (from.children as T.InstancedMesh[]).map(mesh => ({ name: mesh.name, visible: mesh.visible, count: mesh.count,
      at: [...mesh.instanceMatrix.array.slice(0, 16 * mesh.count)], pose: [...mesh.geometry.getAttribute('bloomPose').array.slice(0, 4 * mesh.count)] }))
    expect(drawn(scene)).toEqual(drawn(apart))
    expect(drawn(scene).some(tier => tier.count > 0)).toBe(true)
    other.dispose()
    again.dispose()
    expect(dispose).not.toHaveBeenCalled()
    freeBloomSkin(kept.skin)
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('warms the three hidden LOD meshes and their shared transition material under cover (#408, #1647)', () => {
    const { sampler, water } = mire()
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const atlas = new T.CanvasTexture({} as HTMLCanvasElement)
    const blooms = createStarBlooms(scene, sampler, water, [], () => atlas)!
    const warm = [...blooms.precompileMeshes(camera)] as T.InstancedMesh[]
    const solids = warm.filter(m => m.material === blooms.surface.material)
    expect(solids.map(m => m.name)).toEqual(['Mire star-bloom hero', 'Mire star-bloom mid', 'Mire star-bloom far'])
    const edges = warm.filter(m => m.material !== blooms.surface.material)
    expect(edges.map(m => m.name)).toEqual(['Mire star-bloom hero edge'])
    const mask = edges[0].material as T.NodeMaterial
    expect(mask.maskNode).toBeTruthy()
    const released = vi.spyOn(mask, 'dispose')
    for (const mesh of warm) {
      expect(mesh.count).toBe(1)
      expect(mesh.visible).toBe(false)
      expect(mesh.frustumCulled).toBe(false)
      expect(mesh.parent).toBe(scene)
    }
    blooms.dispose()
    expect(scene.children).toHaveLength(0)
    expect(released).toHaveBeenCalledOnce()
  })
})
