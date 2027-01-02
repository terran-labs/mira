/**
 * The thinning edge of far plants and stones is asked for under the entry's cover and used in play (#1477).
 * The bugs this catches: an edge handed over early that never becomes ready, so far things end at a hard line for
 * good; one drawn before its shader is built, so they vanish; and a ring of a world that is gone still asking.
 */
import { expect, it } from 'vitest'
import { Group, InstancedMesh, Mesh, MeshBasicNodeMaterial, PlaneGeometry, Scene } from 'three/webgpu'
import { LodRing } from '../../src/world/lod/lodRing'
import { lodRings, lodWarmers } from '../../src/world/lod/lodWarm'

it('starts in play once the shader asked for early is there, and forgets it with the world', () => {
  const scene = new Scene(), other = new Scene(), group = new Group(), queue: { meshes: Mesh[]; ready: () => void; cancelled: boolean }[] = []
  const game = {
    worldInView: false,
    warmHiddenMeshes(meshes: Mesh[], ready: () => void) { const one = { meshes, ready, cancelled: false }; queue.push(one); return () => { one.cancelled = true } },
  }
  lodWarmers.set(scene, game); scene.add(group)
  const source = new InstancedMesh(new PlaneGeometry(), new MeshBasicNodeMaterial(), 3), ring = new LodRing()
  group.add(source)
  const edge = ring.copy(source, () => new MeshBasicNodeMaterial())
  expect(ring.start(group), 'under the cover its owner does not start it').toBe(false)
  expect(queue).toHaveLength(0)

  for (const one of lodRings) one.askEarly(other)
  expect(queue, 'another game\'s world').toHaveLength(0)
  for (const one of lodRings) { one.askEarly(scene); one.askEarly(scene) }
  expect(queue.map(q => q.meshes), 'once').toEqual([[edge]])
  expect(edge.visible).toBe(false)

  game.worldInView = true
  expect(ring.start(group), 'not before its shader is there').toBe(false)
  expect(ring.ready).toBe(false)
  queue[0].ready()
  expect(ring.start(group)).toBe(true)
  expect(ring.ready).toBe(true)
  expect(queue, 'nothing asked for again in play').toHaveLength(1)

  // Leaving keeps the ring for the next arrival, whose entry has to ask for it again.
  ring.leave()
  expect([queue[0].cancelled, ring.ready, edge.parent]).toEqual([true, false, null])
  for (const one of lodRings) one.askEarly(scene)
  expect(queue.map(q => q.meshes)).toEqual([[edge], [edge]])
  expect(ring.start(group), 'not on the word of the last visit').toBe(false)
  queue[1].ready()
  expect(ring.start(group)).toBe(true)

  ring.clear()
  expect(queue[1].cancelled).toBe(true)
  expect(lodRings.has(ring)).toBe(false)
})

it('warms both uniform and storage instanced buckets when one ring spans 1024 matrices (#1971)', () => {
  const scene = new Scene(), group = new Group(), asked: Mesh[][] = []
  const game = {
    worldInView: false,
    warmHiddenMeshes(meshes: Mesh[], ready: () => void) { asked.push(meshes); ready(); return () => {} },
  }
  lodWarmers.set(scene, game); scene.add(group)
  const small = new InstancedMesh(new PlaneGeometry(), new MeshBasicNodeMaterial(), 16)
  const large = new InstancedMesh(new PlaneGeometry(), new MeshBasicNodeMaterial(), 1200)
  group.add(small, large)
  const ring = new LodRing(), edgeMat = new MeshBasicNodeMaterial()
  const smallEdge = ring.copy(small, edgeMat)
  const largeEdge = ring.copy(large, edgeMat)
  ring.askEarly(scene)
  expect(asked).toEqual([[smallEdge, largeEdge]])
  expect(ring.warmedMeshes(scene)).toEqual([smallEdge, largeEdge])
  ring.clear()
})
