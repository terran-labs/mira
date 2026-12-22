import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { type Peer, Room } from '../../server/room'
import { PROTOCOL_VERSION, type ServerMessage, type WireState, type YoinkWire, encodeState } from '../../shared/protocol'
import type { Game } from '../../src/core/Game'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Bungee } from '../../src/weapons/bungee/Bungee'
import { Yoink } from '../../src/weapons/yoink/Yoink'
import { gustPush, holdAccel, type V3 } from '../../src/weapons/yoink/hold'

const DT = 1 / 50
const G = 9.81

describe('Yoink carry', () => {
  const t = { omega: 3.2, zeta: 0.9, maxAccel: 3 * G, gravity: G }

  it('lifts a vehicle to the carry point and holds it there against gravity', () => {
    let p: V3 = [0, 0, 0], v: V3 = [0, 0, 0]
    for (let i = 0; i < 4 / DT; i++) {
      const a = holdAccel(p, v, [0, 5, -8], [0, 0, 0], t)
      for (let k = 0; k < 3; k++) v[k] += (a[k] - (k === 1 ? G : 0)) * DT
      p = [p[0] + v[0] * DT, p[1] + v[1] * DT, p[2] + v[2] * DT]
    }
    expect(p[1]).toBeCloseTo(5, 1)
    expect(p[2]).toBeCloseTo(-8, 1)
  })

  it('follows a holder driving at 25 m/s seen 250 ms late, without swinging wild', () => {
    let p: V3 = [0, 0, 0], v: V3 = [0, 0, 0]
    let worst = 0
    for (let i = 0; i < 8 / DT; i++) {
      const time = i * DT
      // The holder as seen late, carried forward by its known lag: exactly right at constant speed.
      const seen = 25 * (time - 0.25) + 25 * 0.25
      const a = holdAccel(p, v, [0, 3, seen - 8], [0, 0, 25], t)
      for (let k = 0; k < 3; k++) v[k] += (a[k] - (k === 1 ? G : 0)) * DT
      p = [p[0] + v[0] * DT, p[1] + v[1] * DT, p[2] + v[2] * DT]
      // p has moved on one step, to time + DT.
      if (time > 4) worst = Math.max(worst, Math.abs(p[2] - (25 * (time + DT) - 8)))
    }
    expect(worst).toBeLessThan(0.5)
  })

  it('never pushes harder than the grip', () => {
    const a = holdAccel([0, 0, 0], [0, 0, 0], [1000, 0, 0], [0, 0, 0], t)
    expect(Math.hypot(...a)).toBeCloseTo(t.maxAccel)
  })

  it('gusts strongest up close and not at all past reach', () => {
    expect(gustPush([0, 0, -1], 2, 18, 14)![2]).toBeLessThan(-10)
    expect(gustPush([0, 0, -1], 17, 18, 14)![2]).toBeGreaterThan(-1)
    expect(gustPush([0, 0, -1], 20, 18, 14)).toBeNull()
  })
})

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter((m) => m.type === type) as never
  }
}

let clock = 0
let room: Room
function join(name: string, params: Record<string, number | boolean> = {}) {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name, params }))
  return { peer, id: peer.all('welcome')[0]!.id }
}
function state(p: [number, number, number]): Uint8Array {
  const s: WireState = { id: 0, t: clock / 1000, p, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false } }
  return encodeState(s)
}
const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))

describe('Yoink in the room', () => {
  beforeEach(() => { clock = 100_000; room = new Room('test', { now: () => clock }) })

  it('relays grabs and flings within reach, and nothing while Yoink is off', () => {
    const a = join('A', { 'yoink.allowed': false })
    const b = join('B')
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([0, 0, -20]))
    send(a.peer, { type: 'yoink', y: { s: 'grab', to: b.id } })
    expect(b.peer.all('yoink')).toHaveLength(0)
    send(a.peer, { type: 'param', id: 'yoink.allowed', value: true })
    send(a.peer, { type: 'yoink', y: { s: 'grab', to: b.id, junk: 1 } })
    send(a.peer, { type: 'yoink', y: { s: 'fling', to: b.id, v: [0, 5, -28] } })
    expect(b.peer.all('yoink').map((m) => m.y)).toEqual([{ s: 'grab', to: b.id }, { s: 'fling', to: b.id, v: [0, 5, -28] }])
    expect(b.peer.all('yoink')[0].from).toBe(a.id)
  })

  it('rejects far targets, yourself, nobody, and flings faster than the room allows', () => {
    const a = join('A', { 'yoink.allowed': true })
    const b = join('B')
    room.receive(a.peer, state([0, 0, 0]))
    room.receive(b.peer, state([0, 0, -500]))
    send(a.peer, { type: 'yoink', y: { s: 'grab', to: b.id } })
    send(a.peer, { type: 'yoink', y: { s: 'grab', to: a.id } })
    send(a.peer, { type: 'yoink', y: { s: 'grab', to: 4242 } })
    room.receive(b.peer, state([0, 0, -20]))
    send(a.peer, { type: 'yoink', y: { s: 'fling', to: b.id, v: [0, 0, -900] } })
    send(a.peer, { type: 'yoink', y: { s: 'yeet', to: b.id } })
    expect(b.peer.all('yoink')).toHaveLength(0)
  })
})

describe('Yoink & Bungee interruption guards (Pause, Chat, weapon switch)', () => {
  beforeAll(initPhysics)
  afterEach(() => {
    params.set('yoink.allowed', true)
    params.set('bungee.allowed', true)
    vi.unstubAllGlobals()
  })

  function setupScene() {
    params.set('yoink.allowed', true)
    params.set('bungee.allowed', true)
    const world = createWorld(0)
    world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0))
    const make = (z: number) => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 3, z))
      world.createCollider(RAPIER.ColliderDesc.ball(1), body)
      return { body, object: new THREE.Group() } as unknown as Vehicle
    }
    const vehicles = new Map<number, Vehicle>([[1, make(0)], [2, make(-10)]])
    const clearListeners = new Set<() => void>()
    vi.stubGlobal('window', { performance, addEventListener() {}, removeEventListener() {} })
    vi.stubGlobal('document', { pointerLockElement: null })
    const input = {
      state: { fire: false, brakes: false },
      suspended: false,
      typing: false,
      onClear(fn: () => void) { clearListeners.add(fn); return () => clearListeners.delete(fn) },
    }
    const game = {
      world,
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      canvas: {},
      renderer: { toneMappingExposure: 1 },
      time: 10,
      input,
    } as unknown as Game
    world.step()
    const common = {
      self: () => 1,
      vehicleOf: (id: number) => vehicles.get(id),
      idOfBody: (h: number) => [...vehicles].find(([, v]) => v.body.handle === h)?.[0] ?? null,
      owns: () => true,
      lagOf: () => 0,
      wrapSize: () => 0,
      now: () => game.time,
    }
    return { world, game, input, vehicles, clearListeners, common, close: () => world.free() }
  }

  it('drops Yoink carry gently on input.onClear (Pause/blur) without flinging on resume and unsubscribes on dispose', () => {
    const s = setupScene()
    const wires: YoinkWire[] = []
    const yoink = new Yoink(s.game, {
      ...s.common,
      vehicleIds: () => [1, 2],
      inHand: () => true,
      send: y => wires.push(y),
    })
    try {
      s.input.state.fire = true
      s.game.time += DT
      yoink.fixedUpdate(DT)
      expect(yoink.holding).toBe(2)
      expect(yoink.count).toBe(1)

      // Synchronous Pause/blur clear drops the carry immediately before the loop freezes.
      for (const fn of s.clearListeners) fn()
      s.input.state.fire = false
      expect(yoink.holding).toBeNull()
      expect(yoink.count).toBe(0)
      expect(wires.at(-1)).toEqual({ s: 'drop', to: 2 })
      expect(yoink.stats.flings).toBe(0)
      expect(yoink.stats.drops).toBe(1)

      // Resuming after Pause must not emit a late fling.
      s.game.time += DT
      yoink.fixedUpdate(DT)
      expect(yoink.stats.flings).toBe(0)
      expect(wires.some(w => w.s === 'fling')).toBe(false)
    } finally {
      yoink.dispose()
      expect(s.clearListeners.size).toBe(0)
      s.close()
    }
  })

  it('drops Yoink carry gently without flinging on weapon switch and Chat typing', () => {
    const s = setupScene()
    const wires: YoinkWire[] = []
    let inHand = true
    const yoink = new Yoink(s.game, {
      ...s.common,
      vehicleIds: () => [1, 2],
      inHand: () => inHand,
      send: y => wires.push(y),
    })
    try {
      // 1. Grab and switch weapon while fire is still held -> gentle drop, zero fling.
      s.input.state.fire = true
      s.game.time += DT
      yoink.fixedUpdate(DT)
      expect(yoink.holding).toBe(2)

      inHand = false
      s.game.time += DT
      yoink.fixedUpdate(DT)
      expect(yoink.holding).toBeNull()
      expect(yoink.stats.flings).toBe(0)
      expect(yoink.stats.drops).toBe(1)
      expect(wires.at(-1)).toEqual({ s: 'drop', to: 2 })

      // 2. Return to hand after cooldown, grab again, then open Chat (typing = true) -> gentle drop, zero fling.
      s.input.state.fire = false
      inHand = true
      s.game.time += 2
      yoink.fixedUpdate(DT)
      s.input.state.fire = true
      s.game.time += DT
      yoink.fixedUpdate(DT)
      expect(yoink.holding).toBe(2)

      s.input.typing = true
      s.game.time += DT
      yoink.fixedUpdate(DT)
      expect(yoink.holding).toBeNull()
      expect(yoink.stats.flings).toBe(0)
      expect(yoink.stats.drops).toBe(2)
      expect(wires.at(-1)).toEqual({ s: 'drop', to: 2 })

      // Leaving Chat while fire is still down must not re-grab until a fresh press.
      s.input.typing = false
      s.game.time += 2
      yoink.fixedUpdate(DT)
      expect(yoink.holding).toBeNull()
    } finally {
      yoink.dispose()
      s.close()
    }
  })

  it('blocks Bungee launch while Chat typing or input is suspended', () => {
    const s = setupScene()
    const bungee = new Bungee(s.game, { ...s.common, inHand: () => true })
    try {
      s.input.typing = true
      s.input.state.fire = true
      s.game.time += DT
      bungee.fixedUpdate(DT)
      expect(bungee.mine).toBeUndefined()

      s.input.typing = false
      s.input.suspended = true
      s.game.time += DT
      bungee.fixedUpdate(DT)
      expect(bungee.mine).toBeUndefined()

      // Once input resumes cleanly, a fresh press launches normally.
      s.input.suspended = false
      s.input.state.fire = false
      s.game.time += DT
      bungee.fixedUpdate(DT)
      s.input.state.fire = true
      s.game.time += DT
      bungee.fixedUpdate(DT)
      expect(bungee.mine).toBeDefined()
    } finally {
      bungee.dispose()
      s.close()
    }
  })
})
