/**
 * A car put back by a safety net is at its pad at once on every screen (#1201).
 *
 * The bug it catches: the nets for a car that fell out of the world, or whose position broke, did not
 * say they had moved it. Other screens slid their copy the whole way to the pad in a tenth of a
 * second, through any car on the line; in Tag that touch passes "it". A bot that gives up and hops back
 * to a pad did the same, and does it far more often. So did a car that is given another place while it arrives.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { BOT_ID_BASE, decodeState, type WireState } from '../../shared/protocol'
import { BotManager } from '../../src/bots/BotManager'
import { botCount, botsKeepCount } from '../../src/bots/params'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { BoundsGuard } from '../../src/modes/Tag'
import { NetClient } from '../../src/net'
import { RemotePlayer } from '../../src/net/RemotePlayer'
import { createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => { vi.restoreAllMocks(); for (const p of params.all()) params.set(p.def.id, p.def.default) })

const LOST = new THREE.Vector3(40, -400, 0)
const info = { id: 2, name: 'Remote', slot: 1, score: 0, kind: 'buggy' as const, colors: ['#ffffff', '#000000'] as [string, string] }

/** The real network client with nothing behind it: `last` is the state it sent, as another screen reads it. */
function client(parts: object) {
  const sent: Uint8Array[] = [], clock = { t: 0, now: () => clock.t }
  const net = Object.assign(Object.create(NetClient.prototype), {
    clock, stats: {}, botKinds: new Map(), botTimers: new WeakMap(), send: () => {},
    conn: { state: 'open', send: (bytes: Uint8Array) => sent.push(bytes) }, ...parts,
  }) as { sendState(): void; sendBot(id: number, bot: Vehicle): void; checkBotsStuck(): void; placeAsCoverLifts(): void; finishArrivalPlacement(): void; sendHeartbeat(): void }
  return { net, clock, last: (): WireState => decodeState(sent.at(-1)!)! }
}

/** The states a car's owner sends. */
function sender(v: Vehicle) {
  const { net, clock, last } = client({ ctx: { player: v, terrain: {} } })
  return (t: number): WireState => { clock.t = t; net.sendState(); return { ...last(), id: 2 } }
}

/** Another player's screen: a parked car halfway along the straight line from where the copy was last seen to its new place. */
function expectNobodyPushed(sent: readonly WireState[], from: { x: number; z: number }, to: { x: number; z: number }) {
  const other = harness(), parked = createVehicle(other.game, other.terrain, 'buggy', new THREE.Vector3((from.x + to.x) / 2, 1, (from.z + to.z) / 2))
  const copy = createVehicle(other.game, other.terrain, 'buggy', new THREE.Vector3(from.x, 1, from.z))
  parked.isLocal = true; copy.isLocal = false
  try {
    other.step(parked, 100)
    const remote = new RemotePlayer(info, copy), stood = { ...parked.body.translation() }
    for (const s of sent) remote.push(s, s.t, 20)
    let nearest = Infinity
    for (let t = 1; t < 1.4; t += FIXED_DT) {
      remote.steer(t, 0.1, parked.body.translation(), 40, 0.1)
      copy.fixedUpdate(FIXED_DT); parked.fixedUpdate(FIXED_DT); other.world.step()
      copy.postPhysics(FIXED_DT); parked.postPhysics(FIXED_DT)
      const a = copy.body.translation(), b = parked.body.translation()
      nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.z - b.z))
    }
    const at = copy.body.translation(), after = parked.body.translation()
    expect(Math.hypot(at.x - to.x, at.z - to.z), 'the copy is at its new place').toBeLessThan(1)
    expect(nearest, 'and was never beside the parked car').toBeGreaterThan(10)
    expect(Math.hypot(after.x - stood.x, after.y - stood.y, after.z - stood.z), 'which has not moved').toBeLessThan(0.1)
  } finally { copy.dispose(); parked.dispose(); other.world.free() }
}

describe('a car given another place while it arrives', () => {
  it.each(['as the cover lifts', 'when the others are heard from', 'when they are heard from and the page is paused'] as const)('jumps there on every screen: %s', when => {
    const own = harness(), car = createVehicle(own.game, own.terrain, 'buggy', new THREE.Vector3(40, 1, 0)), paused = when.endsWith('paused')
    car.isLocal = true
    const place = { position: new THREE.Vector3(0, 0, 0), heading: 0, beside: [] }
    const { net, clock, last } = client({
      welcomed: true, slot: 0, kind: 'buggy', remotes: new Map(), spotNormal: new THREE.Vector3(), besideStart: [], arrivalSpawnNeeded: false,
      pendingPadStack: null, heartbeat: { paused }, pauseReason: null,
      ctx: { player: car, terrain: own.terrain, arrivalStart: () => place },
    })
    const seq = car.teleportSeq
    const state = (t: number): WireState => { clock.t = t; if (paused) net.sendHeartbeat(); else net.sendState(); return { ...last(), id: 2 } }
    try {
      const sent = [state(1), state(1.05)]
      clock.t = 1.1
      if (when === 'as the cover lifts') { net.placeAsCoverLifts(); sent.push(state(1.1)) } else {
        Object.assign(net, { pendingPadStack: { pad: place.position, heading: 0, expected: new Set(), seen: new Set(), occupants: [], waited: 0, counted: 0 } })
        net.finishArrivalPlacement()
        sent.push({ ...last(), id: 2 })
      }
      sent.push(state(1.15), state(1.2))
      expect(sent.map(s => Boolean(s.teleported)), 'told once').toEqual([false, false, true, false, false])
      const to = car.body.translation()
      expect(Math.hypot(to.x, to.z), 'the car was moved').toBeLessThan(5)
      expect(car.teleportSeq, "the player's own camera is left alone").toBe(seq)
      expectNobodyPushed(sent, { x: 40, z: 0 }, to)
    } finally { car.dispose(); own.world.free() }
  })
})

describe('a car put back by a safety net', () => {
  it.each(['its own net', 'the bounds guard'] as const)('counts as a jump: %s', net => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = harness()
    const v = createVehicle(h.game, h.terrain, 'buggy', LOST.clone())
    v.isLocal = true
    try {
      v.body.setTranslation(LOST, true)
      const before = v.teleportSeq
      if (net === 'its own net') h.step(v)
      else new BoundsGuard(v, h.terrain).postPhysics()
      expect(v.body.translation().y, 'back above the ground').toBeGreaterThan(-1)
      expect(v.teleportSeq).toBe(before + 1)
      // Setting a car down where it stands is not a jump: the camera and the cords keep hold of it.
      v.teleport(new THREE.Vector3(3, 1, 0), 0)
      expect(v.teleportSeq).toBe(before + 1)
    } finally { v.dispose(); h.world.free() }
  })

  it('pushes nobody who stands on the way, on another screen', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // The owner's screen: the car falls out of the world and is put back.
    const own = harness(), car = createVehicle(own.game, own.terrain, 'buggy', LOST.clone())
    car.isLocal = true
    car.body.setTranslation({ x: 40, y: 1, z: 0 }, true)
    const state = sender(car), sent = [state(1), state(1.05)]
    car.body.setTranslation(LOST, true)
    own.step(car)
    const pad = car.body.translation()
    sent.push(state(1.1), state(1.15), state(1.2))
    // The copy last seen on the ground 40 m off, so the line runs along the ground.
    try { expectNobodyPushed(sent, { x: 40, z: 0 }, pad) } finally { car.dispose(); own.world.free() }
  })

  it.each(['its own hop', 'the hop of a bot nobody manages', 'the lift out of lava'] as const)('and so does a stuck bot: %s', how => {
    const h = harness()
    const game = Object.assign(h.game, {
      camera: new THREE.PerspectiveCamera(), tick: 0, time: 0, frames: 1, input: { state: emptyInput(), external: emptyInput(), suspended: false },
      add: <T>(system: T): T => system, remove: (system: { dispose?(): void }, dispose = true) => { if (dispose) system.dispose?.() },
    })
    h.terrain.spawnPoint = i => ({ position: new THREE.Vector3(20 + i * 25, 1, 0), heading: 0 })
    h.terrain.onRegenerate = () => () => {}
    const player = createVehicle(game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    params.set(botsKeepCount.def.id, true); params.set(botCount.def.id, 1)
    const bots = new BotManager(game, h.terrain, player)
    try {
      bots.update(1 / 60)
      const bot = bots.vehicles[0], brain = bots.brainList[0], { net, last } = client({ bots, ctx: { game, terrain: h.terrain, player } })
      const state = () => { net.sendBot(BOT_ID_BASE, bot); return last() }
      bot.body.setTranslation({ x: -100, y: 1, z: 50 }, true)
      state()
      expect(state().teleported, 'standing still').toBeFalsy()
      if (how === 'the lift out of lava') {
        h.terrain.liquidKindAt = () => 'lava'; h.terrain.liquidHeightAt = () => 2
        net.checkBotsStuck(); game.time = 60; net.checkBotsStuck()
      } else {
        if (how !== 'its own hop') brain.requestRecovery = undefined
        brain.recover()
      }
      const hopped = state()
      expect(hopped.p[0], 'back at a pad').toBeGreaterThan(20)
      expect(hopped.teleported, 'told as a jump').toBe(true)
      expect(state().teleported, 'and only once').toBeFalsy()
    } finally { bots.dispose(); player.dispose(); h.world.free() }
  })
})
