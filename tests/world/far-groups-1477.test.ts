import * as THREE from 'three/webgpu'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { startupReportLines } from '../../src/core/diagnostics'
import { FarGroup } from '../../src/core/farGroup'
import { Game, type System } from '../../src/core/Game'
import { entryFarAway, qualityProfile } from '../../src/core/quality'
import type { GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import { readLinkStart } from '../../src/world/linkStart'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { HARP_RADII } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { createYetiCamp, HARP_WARMTH } from '../../src/world/yetiCamp'
import { HARP_SIZE } from '../../src/world/yetiCamp/iceHarpShape'
import { buildStages } from '../lib/shaderScope'

const saved = { range: faunaRange.value, profile: qualityProfile.value }
beforeEach(() => { params.set(qualityProfile.def.id, 1); faunaRange.value = .6 })
afterEach(() => { params.set(qualityProfile.def.id, saved.profile); faunaRange.value = saved.range; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** One tent as a far group, 15 m across, drawn from 270 m. */
function tent(early: 'there' | 'hidden' = 'there') {
  const mesh = Object.assign(new THREE.Mesh(), { name: 'tent' }), eye = new THREE.Vector3()
  const far = new FarGroup('Tent', () => [mesh], at => Math.abs(at.x) - 15, at => Math.abs(at.x) < 270, early)
  return { far, mesh, eye, stand: (metres: number) => eye.setX(metres), seen: () => Math.abs(eye.x) < 270 && far.mayDraw(eye) }
}

it('leaves a thing for later only where nobody at the landing can see it or reach it soon', () => {
  const { far, eye, stand } = tent()
  stand(295)
  expect(far.unseenFrom([eye])).toBe(true)
  expect(far.unseenFrom([eye, new THREE.Vector3(40, 0, 0)]), 'the vehicle stands beside it').toBe(false)
  stand(260)
  expect(far.unseenFrom([eye]), 'drawn from there').toBe(false)
  const hidden = new FarGroup('Hidden', () => [], () => entryFarAway.value - 10, () => false, 'there')
  expect(hidden.unseenFrom([eye]), 'hidden, but two seconds away').toBe(false)
  // A frog drawn from 20 m: as much way to drive before it has to be there as to a tent.
  const frog = (metres: number) => new FarGroup('Frog', () => [], () => metres, () => false, 'hidden', 20).unseenFrom([eye])
  expect([entryFarAway.value - 99, entryFarAway.value - 101].map(frog)).toEqual([true, false])
})

it('keeps it out of the picture until its shaders are there, and shows it then', () => {
  const { far, mesh, stand, seen } = tent(), withdraw = vi.fn()
  let built = () => {}
  expect(far.leave((_meshes, ready) => { built = ready; return withdraw })).toEqual([mesh])
  stand(200)
  expect(seen()).toBe(false)
  built()
  expect(seen()).toBe(true)
  far.leave(() => withdraw)
  far.dispose()
  expect(withdraw, 'a world that goes takes back what it asked for').toHaveBeenCalledOnce()
})

it('never leaves a solid thing invisible beside a player, and logs that as a fault', () => {
  const { far, stand, seen } = tent(), fault = vi.spyOn(console, 'error').mockImplementation(() => {})
  far.leave(() => () => {})
  stand(110)
  expect([seen(), seen()]).toEqual([true, true])
  expect(fault).toHaveBeenCalledOnce()
  expect(startupReportLines().join('\n')).toContain('Far scenery not ready in time')
})

it('keeps what nobody can hit out of the picture beside a player until their shaders are there, and logs that once', () => {
  const { far, stand, seen } = tent('hidden'), fault = vi.spyOn(console, 'error').mockImplementation(() => {}), withdraw = vi.fn()
  let built = () => {}
  for (const entry of [1, 2]) {
    stand(300)
    far.leave((_meshes, ready) => { built = ready; return withdraw })
    stand(110)
    expect([seen(), seen()], 'nothing is built in view').toEqual([false, false])
    expect(fault, 'once at every entry').toHaveBeenCalledTimes(entry)
    expect(withdraw, 'still asked for').toHaveBeenCalledTimes(entry - 1)
    built()
    expect(seen(), 'its shaders have come').toBe(true)
    far.leave(() => withdraw)
    far.dispose()
  }
})

it('never leaves the Yeti camp for later: it is drawn from far off, and a driver must not see it appear. The frost before its harp can wait', () => {
  const camera = new THREE.PerspectiveCamera(), systems: System[] = [], hearth = { x: 1022, y: 15, z: 4 }
  camera.position.set(-1026 + 600, hearth.y, hearth.z)
  const game = { scene: new THREE.Scene(), camera, world: {}, isPaused: false, add: (system: System) => { systems.push(system) }, remove: vi.fn() }
  const ctx = { game, data: { size: 2048, settings: { look: LOOK_GLACIAL } }, sampler: { heightAt: () => hearth.y } } as unknown as WorldFaunaContext
  const family = { group: new THREE.Group(), plans: { yeti: hearth, gathering: { seed: 526290, phase: 0, hearth, approach: { x: 1, z: 0 }, seats: [] }, harp: { x: 1040, y: hearth.y, z: 4, hx: 1, hz: 0 } },
    shownSeconds: NaN, gatheringState: 'present', gatheringMargin: Infinity, residents: { yeti: [] }, update() {}, dispose() {} } as unknown as GlacialResidentsHandle
  const handle = createYetiCamp(ctx, family), camp = systems.find(s => s.precompileMeshes)!
  expect([...camp.precompileMeshes!()].length).toBeGreaterThan(0)
  const late = systems.flatMap(s => [...(s.farGroups?.() ?? [])] as FarGroup[])
  expect(late.map(group => group.name)).toEqual(['Ice harp frost'])
  expect(late[0].unseenFrom([camera.position]), 'nobody near the camp').toBe(true)
  expect(late[0].unseenFrom([camera.position, new THREE.Vector3(960, hearth.y, 4)]), 'a vehicle stands 80 m from the harp').toBe(false)
  expect(late[0].leave(() => () => {}).map(mesh => mesh.name), 'the blades and the sled are seen from afar').toEqual(['Ice harp frost'])
  // Its sled stands in the open, and the landing waits for its shader. That one has to be the camp's own, not another 38,000 characters.
  const shader = (name: string) => buildStages([...camp.precompileMeshes!()].find(mesh => mesh.name === name)! as THREE.Mesh, THREE.WGSLNodeBuilder)
  const sled = shader('Ice harp sled 0'), frame = shader('Yeti camp frame 0')
  expect(sled.fragment.length, 'a whole shader').toBeGreaterThan(5000)
  expect(sled.vertex === frame.vertex, 'vertex stage').toBe(true)
  expect(sled.fragment === frame.fragment, 'fragment stage').toBe(true)
  // It looks as it did without the fire's light, on every world: no harp stands so near that any of its wood is lit.
  expect(Math.min(...HARP_RADII) - HARP_SIZE.width / 2, 'metres from the fire to the nearest wood').toBeGreaterThan(HARP_WARMTH)
  handle.dispose()
})

it('asks for the nearest far thing first, whatever order the world keeps them in, and not for what this world has none of', () => {
  const group = (name: string, metres: number, shown = false) => new FarGroup(name, () => [Object.assign(new THREE.Mesh(), { name })], () => metres, () => shown, 'there')
  const game = Object.assign(Object.create(Game.prototype), { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), distantMeshes: new Map(),
    systems: [{ farGroups: () => [group('gone', Infinity), group('far', 900), group('in sight', 500, true)] }, {}, { farGroups: () => [group('near', 240), group('middle', 400)] }] })
  const left = game.leaveFar()
  expect([...game.distantMeshes.keys()].map(mesh => mesh.name)).toEqual(['near', 'middle', 'far'])
  expect([...left].map((mesh: any) => mesh.name), 'kept out of the covered draws all the same').toContain('gone')
})

it('takes in play what the player can reach soonest, by where they are now, not in the order it was left', () => {
  const group = (name: string, x: number, close?: number) => new FarGroup(name, () => [Object.assign(new THREE.Mesh(), { name })], eye => Math.abs(eye.x - x), () => false, 'there', close)
  const game = Object.assign(Object.create(Game.prototype), { backend: 'webgpu', scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), distantMeshes: new Map(),
    distantVisibleMs: 1000, distantGoing: 0, systems: [{ farGroups: () => [group('floes', 300), group('walrus', -310), group('tracks', 260, 44)] }] })
  game.leaveFar()
  const next = () => { const mesh = game.nextDistantMesh(16); game.distantMeshes.delete(mesh); return mesh.name }
  expect(next(), 'seen from 120 m, where tracks show from 44').toBe('floes')
  game.camera.position.x = -200
  expect(next(), 'turned round').toBe('walrus')
  expect(next()).toBe('tracks')
})

it('asks for what the world had none of once it has, and shows it when its shaders are there', () => {
  const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
  let metres = Infinity, built = () => {}
  const mesh = new THREE.Mesh(), far = new FarGroup('Crabs', () => [mesh], () => metres, () => false, 'there'), eye = new THREE.Vector3()
  const warm = vi.fn((_meshes: THREE.Mesh[], ready: () => void) => { built = ready; return () => {} })
  far.leave(warm, true)
  expect(far.mayDraw(eye)).toBe(false)
  expect(warm).not.toHaveBeenCalled()
  metres = 0
  expect([far.mayDraw(eye), far.mayDraw(eye)], 'nothing is built in view').toEqual([false, false])
  expect(warm).toHaveBeenCalledOnce()
  built()
  expect(far.mayDraw(eye)).toBe(true)
  expect(fault).not.toHaveBeenCalled()
})

it('covers the pad, camera and pending reload together before offline placement', () => {
  const left = (v: number[], resume = true) => {
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), pad = new THREE.Object3D()
    pad.position.x = 400
    scene.userData.playerVehicleCache = { active: { object: pad } }
    const groups = [0, 400, 800, 1200].map(x => new FarGroup(String(x),
      () => [Object.assign(new THREE.Mesh(), { name: String(x) })], eye => Math.abs(eye.x - x), () => false, 'there'))
    const systems: System[] = [{ farGroups: () => groups }, { pendingResume: () => resume ? { p: [818, 0, 0], v } : undefined }]
    const game = Object.assign(Object.create(Game.prototype), { scene, camera, systems, distantMeshes: new Map() })
    return [...game.leaveFar()].map((mesh: THREE.Mesh) => mesh.name)
  }
  expect(left([0, 0, 0])).toEqual(['1200'])
  expect(left([0, 0, 0], false)).toEqual(['800', '1200'])
  expect(left([40, 0, 40])).toEqual([])
})

it('prepares what stands at a link\'s animal when no room has answered, and only until the link\'s start is taken', () => {
  const scene = new THREE.Scene(), pad = new THREE.Object3D()
  scene.userData.playerVehicleCache = { active: { object: pad } }
  const terrain = { size: 4096, wrapSize: 4096, meetWhere: (animal: string) => animal === 'polar-bear' ? { x: 1000, y: 0, z: 0 } : undefined, meetStart: () => undefined }
  const left = (query: string, planet: string, arrived = false) => {
    const link = readLinkStart(new URLSearchParams(query), () => {})
    if (arrived) link.take({ terrain, planet, opens: false, setHour() {} })
    const holes = new FarGroup('Fishing holes', () => [new THREE.Mesh()], eye => Math.abs(eye.x - 1030), () => false, 'there')
    const systems: System[] = [{ farGroups: () => [holes] }, { pendingResume: () => { const at = link.coming({ terrain, planet }); return at && { p: [at.x, at.y, at.z], v: [0, 0, 0] } } }]
    return Object.assign(Object.create(Game.prototype), { scene, camera: new THREE.PerspectiveCamera(), systems, distantMeshes: new Map() }).leaveFar().size
  }
  expect(left('planet=ice&meet=polar-bear', 'ice'), 'offline, the vehicle still on the pad').toBe(0)
  expect(left('planet=ice&meet=polar-bear', 'ice', true), 'the start is taken: the vehicle itself says where').toBe(1)
  expect(left('planet=ice&meet=polar-bear', 'alpine'), 'another planet').toBe(1)
  expect(left('planet=ice', 'ice'), 'an ordinary visit').toBe(1)
})

it('leaves nothing for later when the player comes back at speed: a jet is there before the shaders', () => {
  const at = (speed: number) => {
    const scene = new THREE.Scene(), far = new FarGroup('Tent', () => [new THREE.Mesh()], () => 300, () => false, 'there')
    scene.userData.playerVehicleCache = { active: { object: new THREE.Object3D(), body: { linvel: () => ({ x: 0, y: speed * .6, z: speed * .8 }) } } }
    const game = Object.assign(Object.create(Game.prototype), { scene, camera: new THREE.PerspectiveCamera(), distantMeshes: new Map(), systems: [{ farGroups: () => [far] }] })
    return game.leaveFar().size
  }
  expect([0, 49, 51, 110].map(at)).toEqual([1, 1, 0, 0])
})

it('does not wait for a far thing at the entry, and waits for the same thing nearby (#1477)', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const enter = async (metres: number) => {
    const scene = new THREE.Scene(), home = new THREE.Group(), done = new Map<object, () => void>(), order: string[] = []
    const mesh = (name: string) => Object.assign(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ name })), { name })
    const ground = mesh('ground'), hearth = mesh('hearth'), tent = mesh('tent'), twin = Object.assign(new THREE.Mesh(tent.geometry, tent.material), { name: 'twin' }), sled = mesh('sled')
    home.visible = false
    // The hearth is prepared with the world, as the Yeti camp's is, and opens the group it shares with the far things.
    home.add(tent, twin, sled, hearth); scene.add(ground, home)
    const far = new FarGroup('home', () => [tent, twin, sled], () => metres, () => false, 'there')
    const backend = {
      device: { queue: { onSubmittedWorkDone: async () => {} } }, draw() {},
      createRenderPipeline({ object }: { object: THREE.Mesh }, pending: Promise<void>[] | null) { order.push(object.name); pending?.push(new Promise<void>(resolve => done.set(object, resolve))) },
    }
    const render = () => scene.traverseVisible(object => {
      if ((object as THREE.Mesh).isMesh && object.layers.mask && !done.has(object)) backend.createRenderPipeline({ object, scene, material: (object as THREE.Mesh).material, geometry: (object as THREE.Mesh).geometry, pipeline: {} } as never, null)
    })
    const game = Object.assign(Object.create(Game.prototype), {
      systems: [{ precompileMeshes: () => [tent, twin, sled, hearth], farGroups: () => [far] }], scene, backend: 'webgpu', camera: new THREE.PerspectiveCamera(), distantMeshes: new Map(),
      postChain: { render }, confirmedVehicleLooks: () => new Set(), drawVehicleLook: () => true,
      quality: { governor: { level: 3, auto: false }, renderPreset: (level: number) => ({ level }), markVehicleShadingWarmed() {} },
      renderer: { render() {}, _nodes: { nodeFrame: { frameId: 0 } }, backend },
    })
    let entered = false
    void game.precompile().then(() => { entered = true })
    await vi.advanceTimersByTimeAsync(200)
    expect(entered, 'the ground is still to come').toBe(false)
    done.get(ground)!()
    done.get(hearth)!()
    await vi.advanceTimersByTimeAsync(100)
    const soon = entered
    await vi.advanceTimersByTimeAsync(400)
    const before = entered
    // Far things asked for in play come one after another once the landing is over.
    if (before) { game.distantVisibleMs = 1000; game.lateList.pump() }
    for (const object of [tent, twin, sled]) {
      done.get(object)!()
      await vi.advanceTimersByTimeAsync(10)
      if (before) {
        game.lateList.presented(false)
        game.lateList.presented(false)
        game.lateList.pump()
      }
    }
    await vi.advanceTimersByTimeAsync(200)
    return { soon, before, entered, order, ready: far.ready, hidden: !home.visible, left: game.distantMeshes.size, shown: tent.visible && twin.visible && sled.visible }
  }
  const late = await enter(300)
  expect(late, 'one that is still being built holds the picture for a moment, not until it is there').toEqual({ soon: false, before: true, entered: true, order: ['ground', 'hearth', 'tent', 'twin', 'sled'], ready: true, hidden: true, left: 0, shown: true })
  expect(await enter(100)).toMatchObject({ before: false, entered: true, ready: true, hidden: true, left: 0 })
})
