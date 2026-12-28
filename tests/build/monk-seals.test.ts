import { Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { createCast, reshapeCast } from '../../src/world/creatures/cast'
import { homeOf } from '../../src/world/creatures/home'
import { MONK_SEALS, monkHome } from '../../src/world/creatures/monkSeals'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { changedGround, NotingSampler } from '../../src/world/terrain/groundTiles'
import { sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

it('keeps the monk seals and their trail through a distant hill, a lost beach and undo', async () => {
  const seed = 8526
  applyPlanet('archipelago', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const settings = currentTerrainSettings(), made = generateTerrain(seed, settings)
  sealSeam(made)
  const sampler = new NotingSampler(made), scene = new Scene()
  const game = { scene, camera: new PerspectiveCamera() } as unknown as WorldFaunaContext['game']
  const context = (): WorldFaunaContext => {
    const data = sampler.data, forest = forestOccupancy(data)
    return { data, sampler, game, clear: (x,z,r) => !forest.overlaps(x,z,r), liquidHeightAt: () => -Infinity }
  }
  let cast = createCast(context(), [MONK_SEALS])!
  const beach = () => scene.getObjectByName('Tropic monk seals')!.userData.fauna.beach
  const start = beach()
  const meshes = new Map<Mesh, Mesh['material']>()
  scene.traverse(node => { if (node instanceof Mesh) meshes.set(node, node.material) })
  const trail = scene.getObjectByName('Belly and flipper marks in damp sand') as Mesh
  const positions = trail.geometry.attributes.position
  const original = positions.array.slice()
  function shape(x: number, z: number) {
    const old = sampler.data
    const data = generateTerrain(seed, settings, { sculpt: [{ t: SCULPT.raise, x, z, r: 30, a: 12 }] })
    sealSeam(data)
    data.made = made
    sampler.data = data
    const change = changedGround(old, data)!
    cast = reshapeCast(cast, context(), asked => !change.meets(asked))!
  }
  try {
    shape(start.x+300, start.z)
    expect(beach()).toBe(start)
    expect(homeOf(context(), monkHome).asMade).toBe(true)
    shape(start.x, start.z)
    expect(beach()).toBe(start)
    const joined = homeOf(context(), monkHome)
    expect(joined.asMade).toBe(false)
    await vi.waitFor(() => expect(beach()).not.toBe(start), { timeout: 3500 })
    expect([beach()?.x, beach()?.z]).toEqual([joined.plan?.x, joined.plan?.z])
    if (joined.plan) expect(positions.array).not.toEqual(original)
    // Each stroke in this fixture replaces the previous one. Undo the
    // hill at home while leaving the distant hill standing.
    shape(start.x+300, start.z)
    await vi.waitFor(() => expect(beach()).toBe(start), { timeout: 3500 })
    expect(positions.array).toEqual(original)
    for (const [mesh, material] of meshes) {
      expect(scene.getObjectById(mesh.id) === mesh, mesh.name).toBe(true)
      expect(mesh.material === material, mesh.name).toBe(true)
    }
  } finally { cast.dispose() }
}, 10_000)
