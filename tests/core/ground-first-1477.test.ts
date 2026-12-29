/**
 * The ground's shader is the longest of an entry, and a phone builds three at a time in the order they are asked for.
 * Bug this catches: on Alpine 38 others stood before it, and the picture waited for the ground alone (#1477).
 */
import { afterEach, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Game, type System } from '../../src/core/Game'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

async function enter(systems: (named: Record<string, THREE.Mesh>, scene: THREE.Scene) => System[], firstAsksDue = false) {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const scene = new THREE.Scene(), order: string[] = [], built = new Set<object>()
  const named = Object.fromEntries(['sky', 'tree', 'mist', 'ground'].map(name => [name, Object.assign(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ name })), { name })]))
  scene.add(...Object.values(named))
  const backend = {
    device: { queue: { onSubmittedWorkDone: async () => {} } }, draw() {},
    createRenderPipeline({ object }: { object: THREE.Mesh }, pending: Promise<void>[] | null) { order.push(object.name); pending?.push(Promise.resolve()) },
  }
  const render = () => scene.traverseVisible(object => {
    if (!(object as THREE.Mesh).isMesh || !object.layers.mask || built.has(object)) return
    built.add(object)
    backend.createRenderPipeline({ object, scene, material: (object as THREE.Mesh).material, geometry: (object as THREE.Mesh).geometry, pipeline: {} } as never, null)
  })
  const game = Object.assign(Object.create(Game.prototype), {
    systems: systems(named, scene), firstAsksDue, scene, backend: 'webgpu', camera: new THREE.PerspectiveCamera(), distantMeshes: new Map(),
    postChain: { render }, confirmedVehicleLooks: () => new Set(), drawVehicleLook: () => true,
    quality: { governor: { level: 3, auto: false }, renderPreset: (level: number) => ({ level }), markVehicleShadingWarmed() {} },
    renderer: { render() {}, _nodes: { nodeFrame: { frameId: 0 } }, backend },
  })
  const run = game.precompile()
  await vi.advanceTimersByTimeAsync(500)
  await run
  return { order, masks: Object.values(named).map(mesh => mesh.layers.mask) }
}

it('asks for the ground before the mist and the rest of the world, once', async () => {
  const { order, masks } = await enter(({ ground, mist }) => [{ drawEntryMist: draw => draw(mist) }, { entryGround: () => ground }])
  expect(order).toEqual(['ground', 'mist', 'sky', 'tree'])
  expect(masks, 'everything is drawn again').toEqual([1, 1, 1, 1])
})

it('enters a world whose ground is not there yet as before', async () => {
  expect((await enter(({ mist }) => [{ drawEntryMist: draw => draw(mist) }, { entryGround: () => undefined }])).order).toEqual(['mist', 'sky', 'tree', 'ground'])
})

/** Bug this catches: opened by a link, the Mire planted its seabed for 72 ms before the first of its shaders was asked for (#1477). */
it('makes what waited for the first shaders right after them, and asks for its own before the vehicles', async () => {
  const reef = Object.assign(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()), { name: 'reef' })
  let made = 0
  const waits = (_: unknown, scene: THREE.Scene): System[] => [{ afterFirstAsks: () => { made++; scene.add(reef); return [reef] } }]
  expect((await enter(waits, true)).order).toEqual(['sky', 'tree', 'mist', 'ground', 'reef'])
  expect(made).toBe(1)
  await enter(waits)
  expect(made, 'nothing waited: nobody went straight in').toBe(1)
})
