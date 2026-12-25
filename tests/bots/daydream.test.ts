import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Quaternion, Scene, Vector3 } from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { emptyInput, type InputState } from '../../src/core/Input'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain } from '../../src/world/Terrain'
import { Daydream, isDaydreamExitKey } from '../../src/bots/Daydream'
import { camMode } from '../../src/core/ChaseCamera'
import { DAYDREAM_OFF_POSITION, daydreamLabel, daydreamPositionFor, daydreamSecondsAt } from '../../src/bots/daydreamControl'
import { Mind } from '../../src/bots/mind/Mind'
import { personalityFor } from '../../src/bots/mind/personality'
import { createGroundPilot } from '../../src/bots/pilot/ground'
import { params } from '../../shared/params'
import '../../src/bots/params'
import { clearWildlifeSources, registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { vi } from 'vitest'
vi.mock('../../src/vehicles/effects', () => ({ attachVehicleEffects: () => () => {} }))

const DT = 0.02
const flat = (size: number, extra: Partial<Terrain> = {}): Terrain => ({
  size, heightAt: () => 0, normalAt: (_x, _z, out) => out.set(0, 1, 0),
  spawnPoint: (i) => ({ position: new Vector3(i * 4, 2, 0), heading: 0 }), dispose() {}, ...extra,
})
let world: RAPIER.World
beforeAll(initPhysics)
beforeEach(() => {
  for (const p of params.all().filter(p => ['Bots', 'Daydream'].includes(p.def.group))) params.set(p.def.id, p.def.default)
  world = createWorld(9.81)
  world.createCollider(RAPIER.ColliderDesc.cuboid(600, 0.5, 600).setTranslation(0, -0.5, 0).setFriction(1))
})
afterEach(() => { clearWildlifeSources(); world.free() })

function harness() {
  const systems: System[] = []
  const input = { state: emptyInput(), external: {} as Partial<InputState>, suspended: false }
  const game = {
    world, scene: new Scene(), tick: 0, input,
    add<T extends System>(s: T) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  } as unknown as Game
  const step = () => { for (const s of systems) s.fixedUpdate?.(DT); world.step(); for (const s of systems) s.postPhysics?.(DT); game.tick++ }
  return { game, input, systems, step }
}
const upY = (v: { body: RAPIER.RigidBody }) => new Vector3(0, 1, 0).applyQuaternion(new Quaternion().copy(v.body.rotation())).y

describe('Daydream slider', () => {
  it('runs 10 seconds at the far left to 5 minutes, with off at the far right', () => {
    expect(daydreamSecondsAt(0)).toBe(10)
    expect(daydreamSecondsAt(DAYDREAM_OFF_POSITION - 1)).toBe(300)
    expect(daydreamSecondsAt(DAYDREAM_OFF_POSITION)).toBe(0)
    let last = 0
    for (let p = 0; p < DAYDREAM_OFF_POSITION; p++) { const s = daydreamSecondsAt(p); expect(s).toBeGreaterThanOrEqual(last); last = s }
  })
  it('maps 30 seconds a third of the way along and round trips', () => {
    expect(daydreamSecondsAt(daydreamPositionFor(30))).toBe(30)
    expect(daydreamPositionFor(30)).toBeGreaterThan(25); expect(daydreamPositionFor(30)).toBeLessThan(40)
    expect(daydreamPositionFor(0)).toBe(DAYDREAM_OFF_POSITION)
    expect(daydreamLabel(0)).toBe('off'); expect(daydreamLabel(30)).toBe('after 30 seconds'); expect(daydreamLabel(120)).toBe('after 2 minutes'); expect(daydreamLabel(95)).toBe('after 1 min 35 s')
  })
})

describe('personality', () => {
  it('is a pure function of its seed and differs between seeds', () => {
    expect(personalityFor('7:bot-1')).toEqual(personalityFor('7:bot-1'))
    const kinds = new Set(Array.from({ length: 40 }, (_, i) => personalityFor(`7:bot-${i}`).archetype))
    expect(kinds.size).toBeGreaterThanOrEqual(4)
    for (let i = 0; i < 40; i++) for (const t of ['boldness', 'curiosity', 'sociability', 'mischief', 'patience'] as const) {
      const v = personalityFor(`s${i}`)[t]; expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1)
    }
  })
})

describe('ground pilot', () => {
  it('drives the Mira buggy round a square and stops inside the radius', () => {
    const { game, step } = harness(), terrain = flat(800)
    const buggy = game.add(new MiraBuggy(game, terrain, new Vector3(0, 1, 0))); buggy.isLocal = false
    const pilot = createGroundPilot(buggy)
    const corners = [[0, -60], [60, -60], [60, 0], [0, 0]]
    let steps = 0
    for (const [x, z] of corners) {
      const last = x === 0 && z === 0
      for (let i = 0; i < 1500; i++, steps++) {
        pilot.drive({ x, z, speed: 12, stopWithin: last ? 4 : undefined }, buggy.input, DT); step()
        const p = buggy.body.translation()
        if (!last && Math.hypot(p.x - x, p.z - z) < 6) break
      }
      const p = buggy.body.translation()
      expect(Math.hypot(p.x - x, p.z - z)).toBeLessThan(7)
    }
    for (let i = 0; i < 150; i++) { pilot.drive({ x: 0, z: 0, speed: 12, stopWithin: 4 }, buggy.input, DT); step() }
    const p = buggy.body.translation(), v = buggy.body.linvel()
    expect(Math.hypot(p.x, p.z)).toBeLessThan(4.5); expect(Math.hypot(v.x, v.z)).toBeLessThan(0.5)
    expect(upY(buggy)).toBeGreaterThan(0.8)
    // 240 m of square at about 10 m/s: well under a minute of simulated time.
    expect(steps * DT).toBeLessThan(60)
  })
})

describe('mind', () => {
  it('abandons a removed leader before reading its physics body', () => {
    const { game } = harness(), terrain = flat(400)
    const follower = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const leader = new MiraBuggy(game, terrain, new Vector3(40, 1, 0))
    const mind = new Mind(follower, terrain, createGroundPilot(follower), { seed: 'removed-leader', others: () => [leader] })
    mind.pursue(leader, 30)
    world.removeRigidBody(leader.body)
    // Trap the invalid read without poisoning Rapier's WASM borrow state for later tests.
    const translation = vi.spyOn(leader.body, 'translation').mockImplementation(() => { throw new Error('Read removed leader') })
    expect(() => mind.step(DT, follower.input)).not.toThrow()
    expect(translation).not.toHaveBeenCalled()
    expect(mind.activity.leader).not.toBe(leader)
    expect(() => world.step()).not.toThrow()
    translation.mockRestore()
  })
  it.each(['a', 'b', 'c'])('explores for 90 seconds without entering liquid or leaving the world (seed %s)', seed => {
    const { game, step } = harness()
    const terrain = flat(400, { liquidHeightAt: (x: number) => x > 70 ? 2 : -Infinity })
    const buggy = game.add(new MiraBuggy(game, terrain, new Vector3(0, 1, 0))); buggy.isLocal = false
    const mind = new Mind(buggy, terrain, createGroundPilot(buggy), { seed })
    let maxX = -Infinity, edge = 0, path = 0, last = new Vector3().copy(buggy.body.translation())
    const kinds = new Set<string>()
    for (let i = 0; i < 4500; i++) {
      mind.step(DT, buggy.input); step(); kinds.add(mind.activity.kind)
      const p = buggy.body.translation()
      maxX = Math.max(maxX, p.x); edge = Math.max(edge, Math.abs(p.x), Math.abs(p.z))
      path += Math.hypot(p.x - last.x, p.z - last.z); last.copy(p)
    }
    expect(maxX).toBeLessThan(70); expect(edge).toBeLessThan(198)
    expect(path).toBeGreaterThan(300); expect(kinds.size).toBeGreaterThanOrEqual(2)
    expect(upY(buggy)).toBeGreaterThan(0.5); expect(mind.explored).toBeGreaterThan(0.1)
  })
  it('takes the same drive twice from the same seed', () => {
    const run = () => {
      const w = createWorld(9.81); w.createCollider(RAPIER.ColliderDesc.cuboid(600, 0.5, 600).setTranslation(0, -0.5, 0).setFriction(1))
      const game = { world: w, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const terrain = flat(400), buggy = new MiraBuggy(game, terrain, new Vector3(0, 1, 0)); buggy.isLocal = false
      const mind = new Mind(buggy, terrain, createGroundPilot(buggy), { seed: 'same' })
      for (let i = 0; i < 1000; i++) { mind.step(DT, buggy.input); buggy.fixedUpdate(DT); w.step(); buggy.postPhysics(DT) }
      const p = buggy.body.translation(), out = [p.x, p.z]; w.free(); return out
    }
    expect(run()).toEqual(run())
  })
})

describe('Daydream', () => {
  it('marks ownership only after setup and clears it on hand-back, swap and disposal', () => {
    const { game } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const next = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const pilot = createGroundPilot(player)
    const reset = vi.spyOn(pilot, 'reset')
    reset.mockImplementationOnce(() => { throw new Error('pilot setup failed') })
    const daydream = new Daydream(game, terrain, player, { pilot })
    expect(() => daydream.update(15)).toThrow('pilot setup failed')
    expect(daydream.active).toBe(false)
    expect(daydream.mind).toBeNull()
    expect(player.object.userData.autopilot).toBeUndefined()
    daydream.update(15)
    expect(player.object.userData.autopilot).toBe(true)
    daydream.noteActivity()
    expect(player.object.userData.autopilot).toBeUndefined()
    daydream.update(0); daydream.update(15)
    expect(player.object.userData.autopilot).toBe(true)
    daydream.setPlayer(next)
    expect(player.object.userData.autopilot).toBeUndefined()
    expect(next.object.userData.autopilot).toBeUndefined()
    daydream.update(15)
    expect(next.object.userData.autopilot).toBe(true)
    daydream.dispose()
    expect(next.object.userData.autopilot).toBeUndefined()
  })
  it.each(['disabled', 'suspended', 'blocked'])('clears ownership before physics when %s', reason => {
    const { game, input } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    let blocked = false
    const daydream = new Daydream(game, terrain, player, { blocked: () => blocked })
    daydream.update(15)
    expect(player.object.userData.autopilot).toBe(true)
    if (reason === 'disabled') params.set('daydream.seconds', 0)
    if (reason === 'suspended') input.suspended = true
    if (reason === 'blocked') blocked = true
    daydream.fixedUpdate(DT)
    expect(daydream.active).toBe(false)
    expect(player.object.userData.autopilot).toBeUndefined()
    daydream.dispose()
  })
  // #542: on a phone a tap on the ground is not a driving input, so somebody building looks idle.
  it('never drives a parked vehicle off while its player builds, and starts counting when they stop', () => {
    const { game } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    let building = true
    const daydream = new Daydream(game, terrain, player)
    daydream.setBlocker(() => building)
    for (let s = 0; s < 120; s++) { daydream.update(1); daydream.fixedUpdate(DT) }
    expect(daydream.active).toBe(false)
    building = false
    daydream.update(14); expect(daydream.active).toBe(false)
    daydream.update(1); expect(daydream.active).toBe(true)
    daydream.dispose()
    // The wiring in main.ts, which no unit test runs.
    expect(readFileSync('src/main.ts', 'utf8')).toMatch(/daydream\.setBlocker\([^\n]*isBuilding\(\)[^\n]*[\s\S]*isBuilding = \(\) => build\.isActive/)
  })
  it('keeps Daydream active during camera controls and releases immediately on driving/gameplay inputs', () => {
    const events = new EventTarget()
    Object.assign(events, { location: { search: '' } })
    const canvas = {}
    vi.stubGlobal('window', events)
    vi.stubGlobal('document', { hidden: false, pointerLockElement: null })
    const { game } = harness(), terrain = flat(800)
    ;(game as unknown as { canvas: unknown }).canvas = canvas
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const daydream = new Daydream(game, terrain, player)
    try {
      daydream.update(15)
      expect(daydream.active).toBe(true)

      // Camera controls MUST NOT exit Daydream: mouse look, wheel zoom, camera keys, right/middle/Alt/unlocked drag, raw touch.
      for (const code of ['KeyC', 'KeyX', 'Equal', 'Minus']) {
        events.dispatchEvent(Object.assign(new Event('keydown'), { code }))
        expect(daydream.active, `camera key ${code}`).toBe(true)
      }
      events.dispatchEvent(Object.assign(new Event('pointermove'), { movementX: 14, movementY: -6 }))
      events.dispatchEvent(new Event('wheel'))
      events.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'mouse', button: 2 }))
      events.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'mouse', button: 1 }))
      events.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'mouse', button: 0, altKey: true }))
      events.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'mouse', button: 0, altKey: false }))
      events.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'touch', button: 0 }))
      events.dispatchEvent(new Event('touchstart'))
      events.dispatchEvent(new Event('touchmove'))
      expect(daydream.active).toBe(true)

      // Roam mode (camMode === 4): WASD/QE/ShiftLeft fly the roam camera without exiting Daydream.
      params.set(camMode.def.id, 4)
      for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft']) {
        expect(isDaydreamExitKey(code, true)).toBe(false)
        events.dispatchEvent(Object.assign(new Event('keydown'), { code }))
        expect(daydream.active, `roam key ${code}`).toBe(true)
      }
      params.set(camMode.def.id, 0)

      // Driving/action keys release Daydream immediately without waiting for a frame.
      for (const code of ['KeyW', 'ArrowUp', 'Space', 'ShiftLeft', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'KeyZ', 'KeyU', 'KeyL', 'Enter']) {
        expect(isDaydreamExitKey(code, false)).toBe(true)
        if (!daydream.active) { daydream.update(0); daydream.update(15) }
        expect(daydream.active).toBe(true)
        events.dispatchEvent(Object.assign(new Event('keydown'), { code }))
        expect(daydream.active, `drive key ${code}`).toBe(false)
        expect(daydream.idleFor).toBe(0)
      }

      // Pointer-locked left-click (fire) exits Daydream.
      daydream.update(0); daydream.update(15)
      expect(daydream.active).toBe(true)
      ;(document as unknown as { pointerLockElement: unknown }).pointerLockElement = canvas
      events.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType: 'mouse', button: 0, altKey: false }))
      expect(daydream.active).toBe(false)

      // Touch driving stick / touch action button (`mira:driveActivity`) exits Daydream.
      daydream.update(0); daydream.update(15)
      expect(daydream.active).toBe(true)
      events.dispatchEvent(new Event('mira:driveActivity'))
      expect(daydream.active).toBe(false)
    } finally {
      params.set(camMode.def.id, 0)
      daydream.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('engages immediately via engageNow() even when daydream.seconds is 0 and clears manual mode on release', () => {
    const { game } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const daydream = new Daydream(game, terrain, player)
    params.set('daydream.seconds', 0)
    expect(daydream.engageNow()).toBe(true)
    expect(daydream.active).toBe(true)
    expect(player.object.userData.autopilot).toBe(true)
    // Stays active across update and fixedUpdate despite daydream.seconds === 0.
    daydream.fixedUpdate(DT)
    daydream.update(DT)
    expect(daydream.active).toBe(true)
    // Taking over releases manual mode, and idle time does not re-engage while daydream.seconds === 0.
    daydream.noteActivity()
    expect(daydream.active).toBe(false)
    daydream.update(30)
    expect(daydream.active).toBe(false)
    daydream.dispose()
  })
  it('waits fifteen fresh seconds after UI closes and releases before physics when UI opens', () => {
    const { game, input } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    let blocked = true
    const daydream = new Daydream(game, terrain, player, { blocked: () => blocked })
    for (let i = 0; i < 1000; i++) daydream.update(DT)
    expect(daydream.active).toBe(false); expect(daydream.idleFor).toBe(0)
    blocked = false
    for (let i = 0; i < 700; i++) daydream.update(DT)
    expect(daydream.active).toBe(false)
    for (let i = 0; i < 60; i++) daydream.update(DT)
    expect(daydream.active).toBe(true)
    daydream.fixedUpdate(DT)
    blocked = true
    daydream.fixedUpdate(DT)
    expect(daydream.active).toBe(false)
    expect(daydream.idleFor).toBe(0)
    expect([input.state.x, input.state.y, input.state.z, input.state.w]).toEqual([0, 0, 0, 0])
    daydream.dispose()
  })
  it('defaults to fifteen idle seconds, drives, and hands back on input with the wings as they were', () => {
    const { game, input, step } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const daydream = game.add(new Daydream(game, terrain, player)); game.add(player)
    expect(params.get('daydream.seconds')!.value).toBe(15)
    const frame = () => { step(); daydream.update(DT) }
    for (let i = 0; i < 700; i++) frame()
    expect(daydream.active).toBe(false)
    for (let i = 0; i < 100; i++) frame()
    expect(daydream.active).toBe(true)
    const start = new Vector3().copy(player.body.translation())
    let path = 0; const last = start.clone()
    for (let i = 0; i < 1500; i++) { frame(); const p = player.body.translation(); path += Math.hypot(p.x - last.x, p.z - last.z); last.copy(p) }
    expect(path).toBeGreaterThan(100)
    expect(input.state.fire).toBe(false)
    daydream.noteActivity()
    expect(daydream.active).toBe(false)
    frame()
    expect(daydream.active).toBe(false); expect(daydream.idleFor).toBe(0)
    expect([input.state.x, input.state.y, input.state.z, input.state.w, input.state.brakes, input.state.special]).toEqual([0, 0, 0, 0, false, false])
    expect([input.external.x, input.external.y, input.external.brakes]).toEqual([0, 0, false])
  })
  // #1194: whoever opened a link to the Yetis and only watched was driven away from their fire.
  it('leaves a vehicle parked beside an animal that notices it, across the seam too, and sets off once alone', () => {
    const { game, input } = harness(), terrain = flat(800, { wrapSize: 800 })
    const player = new MiraBuggy(game, terrain, new Vector3(390, 1, 0))
    const daydream = new Daydream(game, terrain, player), limit = params.get('daydream.seconds')!.value as number
    const wait = (seconds: number) => { for (let i = 0; i < seconds / DT; i++) daydream.update(DT) }
    let x = -390
    registerWildlifeSource(visit => { visit(x, 0, 0, 1, 6, 'friend', 'a friend', true, 34); visit(388, 0, 0, 1, 6, 'crab', 'a crab', undefined, 0) })
    wait(120)
    expect(daydream.active).toBe(false)
    expect([input.state.x, input.state.y, input.state.z, input.state.w]).toEqual([0, 0, 0, 0])
    x = -350
    wait(limit + 1)
    expect(daydream.active, 'nobody who notices visitors is near').toBe(true)
    daydream.dispose()
  })
  // #1065: an animal that walks off, or one that never looks up, must not cost a link's visitor the picture they came for.
  it("keeps a link visitor's vehicle parked until the controls are first touched", () => {
    const { game, input } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const daydream = new Daydream(game, terrain, player), limit = params.get('daydream.seconds')!.value as number
    const wait = (seconds: number) => { for (let i = 0; i < seconds / DT; i++) daydream.update(DT) }
    // The arrival counts as activity first, then the link's start is taken (net/index.ts placeArrivalAfterWelcome).
    daydream.noteActivity(); daydream.waitsForDriver = true
    wait(limit * 4)
    expect(daydream.active).toBe(false)
    input.state.y = 1; wait(DT); input.state.y = 0
    wait(limit + 1)
    expect(daydream.active, 'touched once, then left alone').toBe(true)
    daydream.noteActivity(); daydream.waitsForDriver = true
    expect(daydream.engageNow(), 'from Pause').toBe(true)
    daydream.dispose()
  })
  it('starts from Pause beside an animal and drives on past one', () => {
    const { game } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const daydream = new Daydream(game, terrain, player)
    registerWildlifeSource(visit => visit(5, 0, 0, 1, 6, 'friend', 'a friend', true, 34))
    expect(daydream.engageNow()).toBe(true)
    for (let i = 0; i < 40 / DT; i++) { daydream.fixedUpdate(DT); daydream.update(DT) }
    expect(daydream.active).toBe(true)
    daydream.dispose()
  })
  it('stays out of it while a key is held, in a menu, when switched off, and for a vehicle with no pilot', () => {
    const { game, input } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    const daydream = new Daydream(game, terrain, player)
    params.set('daydream.seconds', 10)
    input.state.y = 1
    for (let i = 0; i < 700; i++) daydream.update(DT)
    expect(daydream.active).toBe(false)
    input.state.y = 0; input.suspended = true
    for (let i = 0; i < 700; i++) daydream.update(DT)
    expect(daydream.active).toBe(false)
    input.suspended = false; params.set('daydream.seconds', 0)
    for (let i = 0; i < 700; i++) daydream.update(DT)
    expect(daydream.active).toBe(false)
    params.set('daydream.seconds', 10)
    const none = new Daydream(game, terrain, player, { pilot: null })
    for (let i = 0; i < 700; i++) none.update(DT)
    expect(none.active).toBe(false)
    for (let i = 0; i < 700; i++) daydream.update(DT)
    expect(daydream.active).toBe(true)
    input.suspended = true; daydream.update(DT)
    expect(daydream.active).toBe(false)
  })
})

describe('bots with a mind', () => {
  const run = async (free: number) => {
    const { BotManager } = await import('../../src/bots/BotManager')
    const { game, step } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0)); player.isLocal = false
    player.body.setBodyType(RAPIER.RigidBodyType.Fixed, true)
    params.set('bots.freeSpirit', free); params.set('bots.count', 4); params.set('bots.tagBeams', false)
    const manager = game.add(new BotManager(game, terrain, player)); manager.update()
    expect(manager.vehicles).toHaveLength(4)
    let nearest = Infinity, farthest = 0
    for (let i = 0; i < 3000; i++) {
      step()
      for (const bot of manager.vehicles) { const p = bot.body.translation(), d = Math.hypot(p.x, p.z); nearest = Math.min(nearest, d); if (i > 1500) farthest = Math.max(farthest, d) }
    }
    manager.dispose()
    return { nearest, farthest }
  }
  it('chases relentlessly at 0 and wanders off on its own agenda at 1', async () => {
    const chase = await run(0), roam = await run(1)
    expect(chase.nearest).toBeLessThan(6)
    expect(chase.farthest).toBeLessThan(60)
    expect(roam.farthest).toBeGreaterThan(90)
  })
})

describe('mixed fleet', () => {
  it('spawns buggies, a hovercraft and a jet, and each drives with its own pilot', async () => {
    const { BotManager } = await import('../../src/bots/BotManager')
    const { game, step } = harness(), terrain = flat(800)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0)); player.isLocal = false
    params.set('bots.fleet', 1); params.set('bots.count', 4); params.set('bots.tagBeams', false); params.set('bots.freeSpirit', 0.5)
    const manager = game.add(new BotManager(game, terrain, player)); manager.update()
    expect(manager.vehicles.map(v => v.kind)).toEqual(['buggy', 'hovercraft', 'buggy', 'jet'])
    const prev = manager.vehicles.map(v => new Vector3().copy(v.body.translation()))
    const traveled = manager.vehicles.map(() => 0)
    let jetTop = 0
    for (let i = 0; i < 2500; i++) {
      step()
      manager.vehicles.forEach((v, idx) => {
        const p = v.body.translation()
        const stepXZ = Math.hypot(p.x - prev[idx].x, p.z - prev[idx].z)
        // Exclude rare teleport/rescue hops so only genuine driven motion counts.
        if (stepXZ < 5) traveled[idx] += stepXZ
        prev[idx].set(p.x, p.y, p.z)
      })
      jetTop = Math.max(jetTop, manager.vehicles[3].body.translation().y)
    }
    manager.vehicles.forEach((v, i) => {
      const p = v.body.translation()
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
      // The world is 800 m across. A flier may swing a little wide of the edge while turning back.
      expect(Math.abs(p.x)).toBeLessThan(430); expect(Math.abs(p.z)).toBeLessThan(430)
      // A duckling bot spawned 8 m from the player shadows it around KEEP_GAP (7 m), so its
      // endpoint can stay near its start even after actively driving: measure driven path length.
      expect(traveled[i]).toBeGreaterThan(5)
    })
    expect(jetTop).toBeGreaterThan(6)
    manager.dispose()
  })
})

describe('chasing with the route planner', () => {
  it('goes round a lake to reach its target instead of driving in', async () => {
    const { BotBrain } = await import('../../src/bots/BotBrain')
    const { createNavigator } = await import('../../src/bots/nav')
    const { game, step } = harness()
    // A lake 120 m wide lies across the direct line; the dry way is round either end.
    // The shore slopes at 1 in 4, as real shores do: the liquid surface meets the ground at
    // the waterline and is half a metre under it two metres out. A lake with vertical sides
    // would leave the planner's half metre of clearance no width at all.
    const inside = (x: number, z: number) => Math.min(60 - Math.abs(x), -30 - z, z + 70)
    const depth = (x: number, z: number) => inside(x, z) > -2 ? Math.min(2, 0.25 * inside(x, z)) : -Infinity
    const terrain = flat(600, { liquidHeightAt: depth })
    const target = new MiraBuggy(game, terrain, new Vector3(0, 1, -100)); target.isLocal = false
    target.body.setBodyType(RAPIER.RigidBodyType.Fixed, true)
    const bot = new MiraBuggy(game, terrain, new Vector3(0, 1, 0)); bot.isLocal = false
    params.set('bots.tagBeams', false)
    const brain = game.add(new BotBrain(game, terrain, bot, target)); game.add(bot)
    brain.navigator = createNavigator(terrain)
    brain.mind = new Mind(bot, terrain, createGroundPilot(bot), { seed: 'chaser', navigator: brain.navigator })
    params.set('bots.freeSpirit', 0)
    let wetTime = 0, nearest = Infinity
    // At default aggression a bot stops a polite gap short of its target (KEEP_GAP, 7 m
    // centre to centre) instead of ramming it: arriving is getting within 10 m.
    for (let i = 0; i < 3000 && nearest > 10; i++) {
      step(); const p = bot.body.translation()
      if (depth(p.x, p.z) > 0.3) wetTime += DT
      nearest = Math.min(nearest, Math.hypot(p.x, p.z + 100))
    }
    expect(wetTime).toBeLessThan(0.5); expect(nearest).toBeLessThan(10); expect(brain.rescues).toBe(0)
  })
})

describe('bots that know the game', () => {
  const setup = async (count: number) => {
    const { BotManager } = await import('../../src/bots/BotManager')
    const h = harness(), terrain = flat(800)
    const player = new MiraBuggy(h.game, terrain, new Vector3(0, 1, 0)); player.isLocal = false
    player.body.setBodyType(RAPIER.RigidBodyType.Fixed, true)
    params.set('bots.count', count); params.set('bots.tagBeams', false)
    const manager = h.game.add(new BotManager(h.game, terrain, player)); manager.update()
    return { ...h, player, manager }
  }
  const far = (v: { body: RAPIER.RigidBody }, x = 0, z = 0) => { const p = v.body.translation(); return Math.hypot(p.x - x, p.z - z) }
  // Mira's Tag (server/room.ts): "it" is the role everyone wants; ramming or beaming "it"
  // takes it. Bugs caught: bots that ignore whoever is "it"; more than two bots on one person.
  it('tag, the player is it: at most two bots go after the player, and they reach them', async () => {
    const { step, player, manager } = await setup(3)
    manager.setMatch({ mode: 'tag', it: player })
    let closest = Infinity, most = 0
    for (let i = 0; i < 2500; i++) {
      step()
      most = Math.max(most, manager.brainList.filter(b => b.gameTarget === player).length)
      for (const bot of manager.vehicles) closest = Math.min(closest, far(bot))
    }
    expect(most).toBeGreaterThan(0)
    expect(most).toBeLessThanOrEqual(2)
    expect(closest).toBeLessThan(8)
    manager.dispose()
  })
  it('tag, a bot is it: the others go after it and reach it', async () => {
    const { step, manager } = await setup(3)
    const hunter = manager.vehicles[0]
    manager.setMatch({ mode: 'tag', it: hunter })
    let nearest = Infinity
    for (let i = 0; i < 3000; i++) {
      step()
      const q = hunter.body.translation()
      for (const other of manager.vehicles) if (other !== hunter) { const p = other.body.translation(); nearest = Math.min(nearest, Math.hypot(p.x - q.x, p.z - q.z)) }
    }
    expect(nearest).toBeLessThan(8)
    manager.dispose()
  })
  // Bug caught: with bot-on-bot rams counting, every bot on a bot "it" kept the role among
  // themselves and left the person watching.
  it('tag, a bot is it: at most two bots go after it, the rest stay out of it', async () => {
    const { step, manager } = await setup(4)
    for (let i = 0; i < 200; i++) step()
    const it = manager.vehicles[0]
    manager.setMatch({ mode: 'tag', it })
    let most = 0
    for (let i = 0; i < 1500; i++) { step(); most = Math.max(most, manager.brainList.filter(b => b.gameTarget === it).length) }
    expect(most).toBeGreaterThan(0)
    expect(most).toBeLessThanOrEqual(2)
    manager.dispose()
  })
  it('hill: most bots go to the zone and stay in it', async () => {
    const { step, manager } = await setup(3)
    const zone = { x: 90, z: -70, radius: 14 }
    manager.setMatch({ mode: 'hill', zone })
    for (let i = 0; i < 2500; i++) step()
    expect(manager.vehicles.filter(bot => far(bot, zone.x, zone.z) < zone.radius).length, manager.vehicles.map(bot => far(bot, zone.x, zone.z).toFixed(0)).join(' ')).toBeGreaterThanOrEqual(2)
    manager.setMatch(null); manager.dispose()
  })
})
