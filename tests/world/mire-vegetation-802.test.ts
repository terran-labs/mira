import * as T from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { MireFlora } from '../../src/world/terrain/mireFlora/MireFlora'
import { createGrove, mireSites, poolFits } from '../../src/world/terrain/mireFlora/grove'
import { species } from '../../src/world/terrain/mireFlora/flora'
import { validateShaderMesh } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'
import { spaceBaseBlocker } from './spaceBaseBlocker'

function world(id: 'swamp' | 'volcanic' = 'swamp') {
  applyPlanet(id, 1)
  snapSeaLevel()
  return new HeightSampler(sharedTerrain(1, currentTerrainSettings()))
}
const level = () => 0
afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it('leaves spawn, roads, bases and mushroom clearings open on both sides of the seam', () => {
  const sampler = world(), { data } = sampler
  const pad = materializationPointOf(sampler)
  const g = mireSites(sampler, level, [])[0]
  const sites = mireSites(sampler, level, [g])
  expect(new Set(sites.map(s => s.kind))).toEqual(new Set(species))
  expect(mireSites(sampler, level, [g])).toEqual(sites)
  const structures = structuralOccupancy(data)
  for (const p of sites) {
    const distance = (s: { x: number; z: number }) => wrapDistance(s.x, s.z, p.x, p.z, data.size)
    expect(distance(g)).toBeGreaterThanOrEqual(28)
    for (const spawn of [pad, ...data.layout.spawns]) expect(distance(spawn)).toBeGreaterThanOrEqual(42)
    expect(spaceBaseBlocker(data.spaceBases, d => wrapDelta(0, d, data.size))(p.x, p.z, 0)).toBe(false)
    expect(structures.overlaps(p.x, p.z, 1)).toBe(false)
    if (p.floating) expect(poolFits(sampler, level, p.x, p.z, p.y, p.scale)).toBe(true)
    else expect(sampler.heightAt(p.x, p.z)).toBeGreaterThan(0)
  }
})

it('rejects a pad with water at its centre but exposed mud under one lobe', () => {
  const sampler = world()
  const height = vi.spyOn(sampler, 'heightAt').mockImplementation(x => x > 1.45 ? .1 : -1)
  expect(poolFits(sampler, level, 0, 0, 0, 1)).toBe(false)
  height.mockRestore()
})

it('keeps the lobby and other worlds empty and cancels a late Mire import', async () => {
  const scene = new T.Scene(), sampler = world()
  let entered = false
  const flora = new MireFlora(scene, sampler, new T.PerspectiveCamera(), () => entered, () => [], level, () => 1)
  flora.update(.1)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(scene.children).toHaveLength(0)
  entered = true
  flora.update(.1)
  flora.clear()
  sampler.data = world('volcanic').data
  flora.rebuild()
  flora.update(.1)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(scene.children).toHaveLength(0)
  expect(createGrove(scene, sampler, level, [])).toBeNull()
  flora.dispose()
})

// 1 is the phone, whose solid plants hand over without a mask; 2 the desktop, which has one (#1015).
it.each([1, 2])('has room for every plant, holds the glow when paused and releases every batch on exit, profile %i', profile => {
  params.set(qualityProfile.def.id, profile)
  const scene = new T.Scene(), sampler = world()
  const grove = createGrove(scene, sampler, level, [])!
  const meshes = scene.children.filter((m): m is T.InstancedMesh => m instanceof T.InstancedMesh)
  for (const { material } of [grove.skin, grove.afloat]) expect(validateShaderMesh(meshes.find(m => m.material === material)!)).toEqual([])
  const disposed = Array.from(new Set(meshes.map(m => m.geometry)), g => vi.spyOn(g, 'dispose'))
  const materials = [grove.skin, grove.afloat].map(s => vi.spyOn(s.material, 'dispose'))
  const eye = new T.Vector3()
  for (const kind of species) for (const m of meshes.filter(m => m.name.includes(' ' + kind + ' ')))
    expect(m.instanceMatrix.count, m.name).toBeGreaterThanOrEqual(grove.sites.filter(s => s.kind === kind).length)
  let drawn = 0
  for (const p of grove.sites) {
    eye.set(p.x, p.y + 2, p.z)
    grove.update(.016, eye, .2)
    drawn = Math.max(drawn, meshes.filter(m => m.visible).length)
  }
  expect(drawn).toBeGreaterThan(0)
  const time = grove.skin.seconds.value
  grove.update(0, eye, -1)
  expect(grove.skin.seconds.value).toBe(time)
  expect(grove.skin.daylight.value).toBe(1)
  grove.dispose()
  expect(scene.children).toHaveLength(0)
  for (const dispose of [...disposed, ...materials]) expect(dispose).toHaveBeenCalledOnce()
})

it('draws a world made again with the material it already has, so shaping the ground builds no shader in view (#542)', async () => {
  const scene = new T.Scene(), sampler = world()
  const flora = new MireFlora(scene, sampler, new T.PerspectiveCamera(), () => true, () => [], level, () => 1)
  const made = async () => {
    flora.update(.1)
    await vi.waitFor(() => expect(scene.children.length).toBeGreaterThan(0))
    return (scene.children[0] as T.Mesh).material as T.Material
  }
  const first = await made()
  const dispose = vi.spyOn(first, 'dispose')
  flora.rebuild()
  expect(scene.children).toHaveLength(0)
  expect(await made()).toBe(first)
  expect(dispose).not.toHaveBeenCalled()
  flora.dispose()
  expect(dispose).toHaveBeenCalledOnce()
})

it('warms every Mire material behind the entry cover with hidden meshes', async () => {
  const scene = new T.Scene(), sampler = world(), camera = new T.PerspectiveCamera()
  let entered = false
  const flora = new MireFlora(scene, sampler, camera, () => entered, () => [], level, () => 1)
  flora.prepareCoveredDraw()
  await flora.warmCpuDuringBatch(async () => {})
  expect([...flora.precompileMeshes()]).toHaveLength(0)
  expect(scene.children).toHaveLength(0)

  entered = true
  const yields: string[] = []
  flora.prepareCoveredDraw()
  await flora.warmCpuDuringBatch(async (label) => { yields.push(label) })
  expect(yields).toEqual(['Mire flora'])
  const warm = [...flora.precompileMeshes()]
  // Every material the grove draws with, so none is built in view.
  const drawn: T.Mesh['material'][] = []
  scene.traverse(m => { if (m instanceof T.Mesh) drawn.push(m.material) })
  expect(new Set(warm.map(m => m.material))).toEqual(new Set(drawn))
  expect(warm).toHaveLength(new Set(drawn).size)
  for (const mesh of warm) {
    if (mesh instanceof T.InstancedMesh && mesh.name === 'Mire flora warm-up') expect(mesh.count).toBe(1)
    expect(mesh.visible).toBe(false)
  }
  flora.dispose()
  expect(scene.children).toHaveLength(0)
})
