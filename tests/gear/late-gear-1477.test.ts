/**
 * Gear whose shaders a covered entry asks for last (#1477). Bugs these catch: a press lost while they are built; gear
 * shown half, a cord without its rope or a shot without its sparks; a Grapple that launches after the finger has gone;
 * gear that never works because a shader never came; gear left late although somebody beside the player can use it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { BOT_ID_BASE, MODE_EXPLORE, MODE_KOTH, MODE_TAG } from '../../shared/protocol'
import { coverPose, warmCoveredFleet } from '../../src/core/coveredFleet'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { Game, type System } from '../../src/core/Game'
import { GEAR_PIECES, GEAR_WAIT_MS, gearAsked, gearAtWork, gearWaits, gearWearing, isLateGear, type GearPiece } from '../../src/core/lateGear'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { vehiclePartsWait } from '../../src/core/lateVehicleParts'
import { GearRack, type GearId } from '../../src/gear/Gear'
import { BigRed } from '../../src/gear/BigRed'
import { Lasers } from '../../src/gear/Lasers'
import { PortalGun, type PortalVehicle } from '../../src/gear/portal/PortalGun'
import { gatewayGunOffered } from '../../src/gear/portal/params'
import { NetClient } from '../../src/net/index'
import { warmZorbShields } from '../../src/vehicles/zorb'
import type { Terrain } from '../../src/world/Terrain'
import { harness } from '../vehicles2/harness'
import { Tank } from '../../src/vehicles/Tank'

const ALLOWED = ['bungee.allowed', 'yoink.allowed', 'bigRed.allowed', 'pester.allowed', 'laser.allowed', 'portal.allowed']
let now = 0
/** What is still being built in this test: every test ends with all of it built. */
const unbuilt = new Map<string, () => void>()
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const ask = (...materials: string[]) => gearAsked(materials.map(material => ({ material, ready: new Promise<void>(done => unbuilt.set(material, done)) })))
const build = async (...materials: string[]) => { for (const m of materials) { unbuilt.get(m)?.(); unbuilt.delete(m) } await settle() }

beforeAll(initPhysics)
beforeEach(() => {
  now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  for (const id of ALLOWED) params.set(id, true)
  params.set(gatewayGunOffered.def.id, true)
})
afterEach(async () => {
  await build(...unbuilt.keys())
  params.set(gatewayGunOffered.def.id, false)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** The fire button as Input.poll hands it on, and a gear that notes every step it sees it down. */
function hand(gear: GearId) {
  const clear: (() => void)[] = []
  const input = { state: { fire: false }, external: {} as { fire?: boolean }, onClear: (f: () => void) => { clear.push(f); return () => {} }, fireGate: null as ((fire: boolean) => boolean) | null }
  const rack = new GearRack({ input } as unknown as Game, { addEventListener() {} } as unknown as Window)
  rack.select(gear)
  let finger = false
  const seen: boolean[] = []
  return {
    rack, input, seen,
    press: (down: boolean) => { finger = down }, menu: () => { finger = false; for (const f of clear) f() },
    /** One frame of 16 ms with its physics steps. */
    frame: (n = 1, steps = 1) => { for (let i = 0; i < n; i++) {
      now += 16
      input.state.fire = input.fireGate!(finger || !!input.external.fire)
      for (let s = 0; s < steps; s++) { seen.push(input.state.fire); rack.fixedUpdate() }
    } },
    shots: () => seen.filter((fire, i) => fire && !seen[i - 1]).length,
  }
}

describe('a press before the gear can be seen working', () => {
  it('starts a button still held when the last of its shaders is there, not at half', async () => {
    const h = hand('red')
    ask('thunder charge', 'spark-batch-additive', 'gear scorch')
    h.press(true); h.frame(5)
    await build('thunder charge', 'gear scorch'); h.frame(3)
    expect(h.shots(), 'its sparks are still missing').toBe(0)
    await build('spark-batch-additive'); h.frame(10)
    expect(h.seen.slice(8), 'held on from there').toEqual(Array(10).fill(true))
  })

  it.each(['beam', 'red', 'pester', 'portal'] as const)('sends a tap of %s once, for one step, after the finger has gone', async gear => {
    const h = hand(gear)
    ask('spark-batch-additive')
    h.press(true); h.frame(); h.press(false); h.frame(4)
    expect(h.shots()).toBe(0)
    await build('spark-batch-additive')
    h.frame(1, 0) // A frame without a physics step loses nothing.
    h.frame(20)
    expect(h.seen.filter(Boolean)).toHaveLength(1)
  })

  it.each([['bungee', 'gear bungee tether'], ['yoink', 'gear yoink lift field']] as const)('starts no %s once the finger has gone', async (gear, material) => {
    const h = hand(gear)
    ask(material)
    h.press(true); h.frame(3); h.press(false); h.frame(2)
    await build(material); h.frame(20)
    expect(h.shots()).toBe(0)
    h.press(true); h.frame()
    expect(h.shots(), 'the next press does').toBe(1)
  })

  it('keeps a one press button of the Grapple, which has no finger to lift', async () => {
    const h = hand('bungee'), launch = vi.fn()
    h.rack.bind({ bungee: { launch, mine: null }, yoink: { holding: null }, bigRed: { charge: -1 }, pesters: {} } as never)
    ask('gear bungee tether')
    h.rack.controls().actions[0].start(); h.frame(3)
    expect([launch.mock.calls.length, h.shots()]).toEqual([0, 0])
    await build('gear bungee tether'); h.frame(10)
    expect(h.seen.filter(Boolean)).toHaveLength(1)
    h.rack.controls().actions[0].start()
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it('forgets the press when a menu opens or other gear is taken up', async () => {
    const h = hand('beam')
    ask('gear beam glow', 'gear bungee tether')
    h.press(true); h.frame(); h.menu(); h.frame()
    h.press(true); h.frame(); h.press(false); h.rack.select('bungee'); h.frame(); h.rack.select('beam')
    await build('gear beam glow', 'gear bungee tether'); h.frame(5)
    expect(h.shots()).toBe(0)
  })

  it('works without its effect after a second, and says so', () => {
    const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = hand('beam')
    ask('gear beam glow')
    h.frame(100) // Nobody waits yet.
    h.press(true)
    while (now < 100 * 16 + GEAR_WAIT_MS) h.frame()
    expect(h.shots()).toBe(0)
    h.frame(2)
    expect(h.shots()).toBe(1)
    expect(fault).toHaveBeenCalledTimes(1)
  })

  it('waits only for its own shaders', () => {
    ask('gear bungee tether')
    expect(GEAR_PIECES.filter(piece => gearWaits(piece, false))).toEqual(['bungee'])
  })

  it('places a portal asked for by its own key as soon as it can be seen', async () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 }), keys = new EventTarget()
    vi.stubGlobal('window', keys)
    let time = 10
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1.2, 0))
    const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: new EventTarget(), input: { state: { fire: false }, suspended: false }, get time() { return time } } as unknown as Game
    const gun = new PortalGun(game, { self: () => 1, localVehicle: () => ({ body, object: new THREE.Object3D() }) as unknown as PortalVehicle, terrain: () => ({ size: 512, heightAt: () => 0 }) as unknown as Terrain, wrapSize: () => 512, inHand: () => true })
    try {
      const aim = vi.spyOn(gun, 'placeFromAim')
      ask('portal-vortex-b')
      keys.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyE', repeat: false }))
      gun.fixedUpdate(1 / 60)
      expect(aim).toHaveBeenCalledTimes(1)
      await build('portal-vortex-b')
      for (let i = 0; i < 30; i++) { time += 1 / 60; gun.fixedUpdate(1 / 60) }
      expect(aim.mock.calls, 'asked again once, for the same portal').toEqual([[1], [1]])
    } finally { gun.dispose(); world.free() }
  })

  it('opens the Zorb with its shield, and at once when nothing is missing', async () => {
    const h = harness(9.81), v = new Tank(h.game, h.terrain, new THREE.Vector3(0, 3, 0))
    try {
      v.isLocal = true
      ask('zorb-shield')
      h.game.input.state.zorb = true
      h.step(v)
      expect(v.zorb.active).toBe(false)
      await build('zorb-shield')
      h.step(v)
      expect(v.zorb.active).toBe(true)
      expect(v.zorb.shown, 'no words while the ball is still inside the vehicle').toBe(false)
      for (let i = 0; i < 120 && !v.zorb.shown; i++) h.step(v)
      expect(v.zorb.shown).toBe(true)
      expect(v.zorb.radius).toBeGreaterThan(v.zorb.target / 4)
      h.game.input.state.zorb = false
      for (let i = 0; i < 300 && v.zorb.active; i++) { h.step(v); expect(v.zorb.shown).toBe(v.zorb.active) }
      expect(v.zorb.shown).toBe(false)
    } finally { v.dispose() }
  })
})

describe('gear somebody could use at the landing', () => {
  function landing(o: { mode?: number; own?: number[]; others?: [number, number][]; zorb?: boolean }) {
    const at = (x: number) => ({ object: { position: new THREE.Vector3(x, 0, 0) } })
    const net = Object.assign(Object.create(NetClient.prototype), {
      ctx: { player: at(1000), terrain: { wrapSize: 2048 }, game: { input: { state: { zorb: !!o.zorb } } } },
      conn: { state: 'open' }, welcomed: true, game: { mode: o.mode ?? MODE_EXPLORE }, bots: { remote: false, vehicles: (o.own ?? []).map(at) },
      remotes: new Map((o.others ?? []).map(([id, x]) => [id, { vehicle: at(x) }])),
    }) as NetClient
    return [...new Set(net.nearGear())].sort()
  }
  const all = [...GEAR_PIECES].sort()

  it('is all of it beside another player, across the seam too, and none of it alone', () => {
    expect(landing({})).toEqual([])
    expect(landing({ others: [[2, 600]], own: [600] })).toEqual([])
    expect(landing({ others: [[2, 1290]] })).toEqual(all)
    expect(landing({ others: [[2, -1000]] })).toEqual(all)
  })

  it('is what a bot takes up in this mode', () => {
    expect(landing({ own: [1100] })).toEqual(['bungee', 'zorb'])
    expect(landing({ others: [[BOT_ID_BASE, 1100]], mode: MODE_KOTH })).toEqual(['bungee', 'zorb'])
    expect(landing({ own: [1100], mode: MODE_TAG })).toEqual(all)
    const before = params.get('bots.tagBeams')!.value
    params.set('bots.tagBeams', true)
    try { expect(landing({ own: [1100] })).toEqual(all) } finally { params.set('bots.tagBeams', before) }
  })

  it('is the ball a player comes back in', () => { expect(landing({ zorb: true })).toEqual(['zorb']) })

  it('is what is at work in the world, and not what lies idle in it', async () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 }), systems: System[] = []
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    const game = {
      world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: new EventTarget(), time: 1, input: { state: { fire: false }, suspended: false },
      add: (s: System) => { systems.push(s); return s }, remove: (s: System) => { systems.splice(systems.indexOf(s), 1) },
    } as unknown as Game
    const lasers = new Lasers(game, {} as never)
    const red = new BigRed(game, { body: () => body, object: () => new THREE.Object3D(), inHand: () => true, fire() {} })
    const shields = warmZorbShields(game)
    const gun = new PortalGun(game, { self: () => 1, localVehicle: () => ({ body, object: new THREE.Object3D() }) as unknown as PortalVehicle, terrain: () => ({ size: 512, heightAt: () => 0 }) as unknown as Terrain, wrapSize: () => 512, inHand: () => true })
    const atWork = () => { const near = new Set<GearPiece>(); gearAtWork(game.scene, near); return near }
    try {
      expect([...atWork()]).toEqual([])
      const materials = new Set<string>()
      game.scene.traverse(o => { if ((o as THREE.Mesh).isMesh) materials.add(((o as THREE.Mesh).material as THREE.Material).name) })
      expect([...materials].filter(name => gearWearing(name).length).length, 'their names are the ones the list knows').toBeGreaterThan(6)
      gun.placeLocalPose(0, { p: [0, 2.6, 400], n: [0, 0, 1], up: [0, 1, 0] })
      expect(atWork().has('portal'), 'open behind the player, far away').toBe(true)
    } finally { gun.dispose(); red.dispose(); lasers.dispose(); shields.dispose!(); world.free() }
  })

  it('makes late only what no near piece wears', () => {
    expect(isLateGear('spark-batch-additive', new Set())).toBe(true)
    expect(isLateGear('spark-batch-additive beyond water', new Set<GearPiece>(['portal']))).toBe(false)
    expect(isLateGear('gear scorch', new Set<GearPiece>(['bungee', 'zorb']))).toBe(true)
    expect(isLateGear('crab burrow', new Set())).toBe(false)
  })
})

describe('the entry', () => {
  function entry() {
    const scene = new THREE.Scene(), asked: string[] = [], done = new Map<string, () => void>()
    const backend = { device: {}, draw: vi.fn(), createRenderPipeline: vi.fn((o: { material: { name: string } }, pending: Promise<void>[] | null) => {
      asked.push(o.material.name)
      pending?.push(new Promise<void>(resolve => done.set(o.material.name, resolve)))
    }) }
    const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as THREE.WebGPURenderer
    const mesh = (name: string) => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ name }))
    const game = Object.assign(Object.create(Game.prototype), { scene, renderer, camera: { position: new THREE.Vector3() }, systems: [] as System[], distantMeshes: new Map() })
    return { scene, asked, done, backend, renderer, mesh, game, batch: CoveredPipelines.forRenderer(renderer, scene)! }
  }

  it('asks for gear first of all that is late, and waits for what came near meanwhile', async () => {
    const e = entry(), meshes = ['ground', 'glass showroom 2', 'gear bungee tether', 'spark-batch-additive'].map(e.mesh)
    e.batch.hold = e.game.lateByName()
    e.batch.run(true, () => { for (const object of meshes) e.backend.createRenderPipeline({ scene: e.scene, object, material: object.material } as never, null) })
    expect(e.asked).toEqual(['ground'])
    e.game.systems.push({ nearGear: () => ['bungee'] })
    e.done.get('ground')!()
    await settle()
    e.game.leaveHeldBack(e.batch, e.game.lateByName())
    e.game.lateList.cover(() => e.batch.waitedFor)
    expect(e.asked.slice(1)).toEqual(['gear bungee tether', 'spark-batch-additive', 'glass showroom 2'])
    expect(e.batch.answered, 'the Grapple is waited for').toBe(false)
    expect([gearWaits('bungee', false), gearWaits('beam', false)]).toEqual([false, true])
    e.done.get('gear bungee tether')!()
    expect(await e.batch.ready(), 'the rest is not').toBe(true)
    e.done.get('spark-batch-additive')!()
    await settle()
    expect(gearWaits('beam', false), 'a car\'s panes do not keep gear waiting').toBe(false)
    expect(vehiclePartsWait('omega')).not.toBeNull()
    e.done.get('glass showroom 2')!()
    await settle()
  })

  it('waits for all gear before the picture, and never for another vehicle or a far thing', async () => {
    const e = entry(), meshes = ['ground', 'glass showroom 2', 'gear scorch', 'zorb-shield'].map(e.mesh), crabs = e.mesh('crabs'), done = (...names: string[]) => { for (const name of names) e.done.get(name)!() }
    crabs.visible = false
    e.scene.add(crabs)
    e.game.renderer.render = () => { if (crabs.visible) e.backend.createRenderPipeline({ scene: e.scene, object: crabs, material: crabs.material } as never, null) }
    e.game.warmHiddenMeshes([crabs])
    e.batch.hold = e.game.lateByName()
    e.batch.run(true, () => { for (const object of meshes) e.backend.createRenderPipeline({ scene: e.scene, object, material: object.material } as never, null) })
    await e.game.askLateShaders(e.batch, async () => {})
    expect(e.asked, 'the ground first, and no place is free for the others yet').toEqual(['ground', 'gear scorch', 'zorb-shield'])
    expect([gearWaits('zorb', false), vehiclePartsWait('omega') !== null], 'only the Omega is left for later').toEqual([false, true])
    let there = false
    const ready = e.batch.ready().then(() => { there = true })
    done('ground', 'gear scorch')
    await settle()
    expect(there, 'the shield is still being built').toBe(false)
    expect(e.asked.slice(3), 'the free places are used').toEqual(['glass showroom 2', 'crabs'])
    done('zorb-shield')
    await ready
    expect(vehiclePartsWait('omega'), 'nobody waited for its panes').not.toBeNull()
    done('glass showroom 2', 'crabs')
    await settle()
    expect(vehiclePartsWait('omega')).toBeNull()
  })

  it('takes a look it holds back for no fault, and one that fails to draw still for one', async () => {
    const e = entry(), late = e.mesh('gear scorch'), broken = e.mesh('paint')
    const looks = async (meshes: THREE.Mesh[]) => {
      const batch = CoveredPipelines.forRenderer(e.renderer, e.scene)!
      batch.hold = e.game.lateByName()
      const objects = new Map<object, object>()
      return warmCoveredFleet(async warm => {
        for (const mesh of meshes) coverPose(warm, mesh.uuid, mesh, draw => { e.scene.add(mesh); try { draw(undefined, mesh, mesh.uuid) } finally { mesh.removeFromParent() } })
      }, new Set(), batch, async () => {}, work => work, roots => {
        for (const object of roots as THREE.Mesh[]) {
          const item = objects.get(object) ?? { scene: e.scene, object, material: object.material, geometry: object.geometry, pipeline: {} }
          if (!objects.has(object)) { objects.set(object, item); e.backend.createRenderPipeline(item as never, null) }
          else if (object !== late) (e.backend.draw as (...args: unknown[]) => void)(item, { render: { drawCalls: 0 } })
        }
        for (const resolve of e.done.values()) resolve()
      }, () => undefined)
    }
    expect(await looks([late])).toBe(true)
    expect(await looks([late, broken])).toBe(false)
  })
})
