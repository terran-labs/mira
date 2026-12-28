import * as THREE from 'three/webgpu'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { startupReportLines } from '../../src/core/diagnostics'
import { FarGroup } from '../../src/core/farGroup'
import { Game, type System } from '../../src/core/Game'
import { entryFarAway, qualityProfile } from '../../src/core/quality'
import type { GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { createYetiCamp } from '../../src/world/yetiCamp'

const saved = { range: faunaRange.value, profile: qualityProfile.value }
beforeEach(() => { params.set(qualityProfile.def.id, 1); faunaRange.value = .6 })
afterEach(() => { params.set(qualityProfile.def.id, saved.profile); faunaRange.value = saved.range; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const size = 2048, hearth = { x: size / 2 - 2, y: 15, z: 4 }
/** A camp at the world's seam, on a phone that draws it from 270 m. */
function camp() {
  const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene(), systems: System[] = []
  /** Metres east of the fire, over the seam. */
  const stand = (metres: number) => camera.position.set(-size / 2 - 2 + metres, hearth.y, hearth.z)
  stand(600)
  const game = { scene, camera, world: {}, isPaused: false, add: (system: System) => { systems.push(system) }, remove: vi.fn() }
  const ctx = { game, data: { size, settings: { look: LOOK_GLACIAL } }, sampler: { heightAt: () => hearth.y } } as unknown as WorldFaunaContext
  const family = { group: new THREE.Group(), plans: { yeti: hearth, gathering: { seed: 526290, phase: 0, hearth, approach: { x: 1, z: 0 }, seats: [] } },
    shownSeconds: NaN, gatheringState: 'present', gatheringMargin: Infinity, residents: { yeti: [] }, update() {}, dispose() {} } as unknown as GlacialResidentsHandle
  const handle = createYetiCamp(ctx, family), root = scene.getObjectByName('Yeti camp')!, warm = systems.find(s => s.farGroups)!
  const [far] = warm.farGroups!() as FarGroup[]
  let time = 0
  return { camera, stand, handle, root, warm, far, step: () => handle.update(++time), seen: () => root.visible }
}

it('leaves the camp for later only where nobody at the landing can see it or reach it soon', () => {
  const { far, camera, stand, handle } = camp(), here = () => [camera.position]
  stand(295)
  expect(far.unseenFrom(here())).toBe(true)
  expect(far.unseenFrom([...here(), new THREE.Vector3(hearth.x + 40, hearth.y, hearth.z)]), 'the vehicle stands beside it').toBe(false)
  faunaRange.value = 1
  expect(far.unseenFrom(here()), 'this level draws it from there').toBe(false)
  faunaRange.value = .3
  stand(entryFarAway.value - 10)
  expect(far.unseenFrom(here()), 'hidden, but two seconds away').toBe(false)
  handle.dispose()
})

it('keeps the camp out of the picture until its shaders are there, and shows it then', () => {
  const { far, warm, stand, step, seen, handle } = camp(), withdraw = vi.fn()
  let built = () => {}
  const asked = far.leave((_meshes, ready) => { built = ready; return withdraw })
  expect(new Set(asked), 'all that the entry prepared before').toEqual(new Set(warm.precompileMeshes!()))
  stand(200); step()
  expect(seen()).toBe(false)
  built(); step()
  expect(seen()).toBe(true)
  far.leave((_meshes, _ready) => withdraw)
  handle.dispose()
  expect(withdraw, 'a world that goes takes back what it asked for').toHaveBeenCalledOnce()
})

it('never leaves its solid things invisible beside a player, and logs that as a fault', () => {
  const { far, stand, step, seen, handle } = camp(), fault = vi.spyOn(console, 'error').mockImplementation(() => {})
  far.leave(() => () => {})
  stand(110); step(); step()
  expect(seen()).toBe(true)
  expect(fault).toHaveBeenCalledOnce()
  expect(startupReportLines().join('\n')).toContain('Far scenery not ready in time')
  handle.dispose()
})

it('asks for the nearest far thing first, whatever order the world keeps them in', () => {
  const group = (name: string, metres: number, shown = false) => new FarGroup(name, () => [Object.assign(new THREE.Mesh(), { name })], () => metres, () => shown)
  const game = Object.assign(Object.create(Game.prototype), { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), distantMeshes: new Map(),
    systems: [{ farGroups: () => [group('gone', Infinity), group('far', 900), group('in sight', 500, true)] }, {}, { farGroups: () => [group('near', 240), group('middle', 400)] }] })
  game.leaveFar()
  expect([...game.distantMeshes.keys()].map(mesh => mesh.name)).toEqual(['near', 'middle', 'far', 'gone'])
})

it('does not wait for a far thing at the entry, and waits for the same thing nearby (#1477)', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const enter = async (metres: number) => {
    const scene = new THREE.Scene(), home = new THREE.Group(), done = new Map<object, () => void>(), order: string[] = []
    const mesh = (name: string) => Object.assign(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ name })), { name })
    const ground = mesh('ground'), tent = mesh('tent'), twin = Object.assign(new THREE.Mesh(tent.geometry, tent.material), { name: 'twin' }), sled = mesh('sled')
    home.visible = false
    home.add(tent, twin, sled); scene.add(ground, home)
    const far = new FarGroup('home', () => [tent, twin, sled], () => metres, () => false)
    const backend = {
      device: { queue: { onSubmittedWorkDone: async () => {} } }, draw() {},
      createRenderPipeline({ object }: { object: THREE.Mesh }, pending: Promise<void>[] | null) { order.push(object.name); pending?.push(new Promise<void>(resolve => done.set(object, resolve))) },
    }
    const render = () => scene.traverseVisible(object => {
      if ((object as THREE.Mesh).isMesh && object.layers.mask && !done.has(object)) backend.createRenderPipeline({ object, scene, material: (object as THREE.Mesh).material, geometry: (object as THREE.Mesh).geometry, pipeline: {} } as never, null)
    })
    const game = Object.assign(Object.create(Game.prototype), {
      systems: [{ precompileMeshes: () => [tent, twin, sled], farGroups: () => [far] }], scene, backend: 'webgpu', camera: new THREE.PerspectiveCamera(), distantMeshes: new Map(),
      postChain: { render }, confirmedVehicleLooks: () => new Set(), drawVehicleLook: () => true,
      quality: { governor: { level: 3, auto: false }, renderPreset: (level: number) => ({ level }), markVehicleShadingWarmed() {} },
      renderer: { render() {}, _nodes: { nodeFrame: { frameId: 0 } }, backend },
    })
    let entered = false
    void game.precompile().then(() => { entered = true })
    await vi.advanceTimersByTimeAsync(200)
    expect(entered, 'the ground is still to come').toBe(false)
    done.get(ground)!()
    await vi.advanceTimersByTimeAsync(200)
    const before = entered
    for (const object of [tent, twin, sled]) done.get(object)!()
    await vi.advanceTimersByTimeAsync(200)
    return { before, entered, order, ready: far.ready, hidden: !home.visible, left: game.distantMeshes.size }
  }
  const late = await enter(300)
  expect(late).toEqual({ before: true, entered: true, order: ['ground', 'tent', 'twin', 'sled'], ready: true, hidden: true, left: 0 })
  expect(await enter(100)).toMatchObject({ before: false, entered: true, ready: true, hidden: true, left: 0 })
})
