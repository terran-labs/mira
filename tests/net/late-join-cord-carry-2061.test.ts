/**
 * Regression tests for #2061: late joiners receive active Bungee cords and Yoink carries
 * immediately upon welcome, attach visuals on the initial snapshot, preserve them across the
 * welcome terrain rebuild, and tear down cleanly when a cord or carry ends before or after join.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { type Peer, Room } from '../../server/room'
import { params } from '../../shared/params'
import {
  BOT_ID_BASE,
  PROTOCOL_VERSION,
  type ServerMessage,
  type WireState,
  decodeState,
  encodeState,
} from '../../shared/protocol'
import type { Game } from '../../src/core/Game'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Bungee } from '../../src/gear/bungee/Bungee'
import { bungeeAllowed, bungeeVehicles } from '../../src/gear/bungee/params'
import { Yoink } from '../../src/gear/yoink/Yoink'
import { yoinkAllowed } from '../../src/gear/yoink/params'
import { NetClient } from '../../src/net/index'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { emptyInputLike } from './helpers'

type RecordedFrame =
  | { kind: 'json'; msg: ServerMessage }
  | { kind: 'state'; state: WireState }
  | { kind: 'binary'; bytes: Uint8Array }

class RecordingPeer implements Peer {
  frames: RecordedFrame[] = []
  json: ServerMessage[] = []
  rawJson: string[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') {
      const msg = JSON.parse(data) as ServerMessage
      this.rawJson.push(data)
      this.json.push(msg)
      this.frames.push({ kind: 'json', msg })
    } else {
      const decoded = decodeState(data)
      if (decoded) this.frames.push({ kind: 'state', state: decoded })
      else this.frames.push({ kind: 'binary', bytes: data })
    }
  }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter(m => m.type === type) as never
  }
}

const WORLD_PARAMS = {
  'bungee.allowed': true,
  'bungee.vehicles': true,
  'bungee.length': 60,
  'yoink.allowed': true,
  'terrain.planetSize': 0,
}

let clock = 0
let room: Room

function join(
  name: string,
  roomParams: Record<string, number | boolean> = {},
  extra: Record<string, unknown> = {},
): { peer: RecordingPeer; id: number } {
  const peer = new RecordingPeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({
    type: 'hello',
    v: PROTOCOL_VERSION,
    largeWelcome: true,
    name,
    params: roomParams,
    ...extra,
  }))
  const welcome = peer.all('welcome')[0]!
  return { peer, id: welcome.id }
}

function stateBytes(p: [number, number, number], extra: Partial<WireState> = {}): Uint8Array {
  const s: WireState = {
    id: 0,
    t: clock / 1000,
    p,
    q: [0, 0, 0, 1],
    v: [0, 0, 0],
    w: [0, 0, 0],
    input: emptyInputLike(),
    ...extra,
  }
  return encodeState(s)
}

function sendJson(peer: Peer, msg: object): void {
  room.receive(peer, JSON.stringify(msg))
}

describe('Room late-join replay of active Bungee cords and Yoink carries (#2061)', () => {
  beforeEach(() => {
    clock = 100_000
    room = new Room('late-join-2061', { now: () => clock })
  })

  it('replays active vehicle, ground, shark, and bot Bungee cords plus human and bot Yoink carries after initial vehicle states', () => {
    const host = join('Host', WORLD_PARAMS)
    const bob = join('Bob')
    const cara = join('Cara')
    const dan = join('Dan')
    const botA = BOT_ID_BASE
    const botB = BOT_ID_BASE + 1

    clock += 250
    room.receive(host.peer, stateBytes([0, 2, 0]))
    room.receive(bob.peer, stateBytes([0, 2, -20]))
    room.receive(cara.peer, stateBytes([12, 2, 0]))
    room.receive(dan.peer, stateBytes([12, 2, -12]))
    room.receive(host.peer, stateBytes([25, 2, 0], { bot: true, id: botA }))
    room.receive(host.peer, stateBytes([25, 2, -14], { bot: true, id: botB }))

    // Active cords: vehicle-to-vehicle (with nose ends), ground anchor, whale shark, and bot-owned ground cord.
    sendJson(host.peer, { type: 'cord', cord: { s: 'on', to: bob.id, e: 'nose', oe: 'nose', r: 19.5 } })
    sendJson(bob.peer, { type: 'cord', cord: { s: 'on', at: [0, 0, -35], n: [0, 1, 0], r: 15 } })
    sendJson(dan.peer, { type: 'cord', cord: { s: 'on', at: [12, 10, -24], n: [0, 1, 0], r: 18, sh: 7, sn: [1.5, 0.25, -2] } })
    sendJson(host.peer, { type: 'cord', bot: botA, cord: { s: 'on', at: [30, 0, -5], n: [0, 1, 0], r: 10 } })

    // Active Yoink carries: human carrying human, and bot carrying bot.
    sendJson(cara.peer, { type: 'yoink', y: { s: 'grab', to: dan.id } })
    sendJson(host.peer, { type: 'yoink', bot: botA, y: { s: 'grab', to: botB } })

    // Late joiner connects (both standard and legacy split-welcome clients).
    clock += 250
    const late = join('Late')
    const legacy = join('Legacy', {}, { largeWelcome: false })

    for (const newcomer of [late, legacy]) {
      const welcomeIdx = newcomer.peer.frames.findIndex(f => f.kind === 'json' && f.msg.type === 'welcome')
      const lastStateIdx = newcomer.peer.frames.reduce((acc, f, i) => (f.kind === 'state' ? i : acc), -1)
      const firstCordIdx = newcomer.peer.frames.findIndex(f => f.kind === 'json' && f.msg.type === 'cord')
      const firstYoinkIdx = newcomer.peer.frames.findIndex(f => f.kind === 'json' && f.msg.type === 'yoink')

      expect(welcomeIdx).toBe(0)
      expect(lastStateIdx).toBeGreaterThan(welcomeIdx)
      expect(firstCordIdx).toBeGreaterThan(lastStateIdx)
      expect(firstYoinkIdx).toBeGreaterThan(lastStateIdx)

      expect(newcomer.peer.all('cord')).toEqual([
        { type: 'cord', from: host.id, cord: { s: 'on', to: bob.id, e: 'nose', oe: 'nose', r: 19.5 }, t: clock / 1000 },
        { type: 'cord', from: bob.id, cord: { s: 'on', at: [0, 0, -35], n: [0, 1, 0], r: 15 }, t: clock / 1000 },
        { type: 'cord', from: dan.id, cord: { s: 'on', at: [12, 10, -24], n: [0, 1, 0], r: 18, sh: 7, sn: [1.5, 0.25, -2] }, t: clock / 1000 },
        { type: 'cord', from: botA, cord: { s: 'on', at: [30, 0, -5], n: [0, 1, 0], r: 10 }, t: clock / 1000 },
      ])
      expect(newcomer.peer.all('yoink')).toEqual([
        { type: 'yoink', from: cara.id, y: { s: 'grab', to: dan.id } },
        { type: 'yoink', from: botA, y: { s: 'grab', to: botB } },
      ])
    }

    // Teardown after join: ending cords/carries notifies the late joiner cleanly.
    sendJson(host.peer, { type: 'cord', cord: { s: 'off' } })
    sendJson(cara.peer, { type: 'yoink', y: { s: 'drop', to: dan.id } })
    expect(late.peer.all('cord').at(-1)).toEqual({ type: 'cord', from: host.id, cord: { s: 'off' }, t: clock / 1000 })
    expect(late.peer.all('yoink').at(-1)).toEqual({ type: 'yoink', from: cara.id, y: { s: 'drop', to: dan.id } })
  })

  it('does not replay cords or carries that ended before join (off, hook, drop, fling, disconnect, held, timeout, disabled, seed change, reset)', () => {
    const a = join('A', { ...WORLD_PARAMS, 'game.rejoin': true }, { resume: 'a'.repeat(32) })
    const b = join('B', {}, { resume: 'b'.repeat(32) })
    const c = join('C')
    const d = join('D')

    let bConnected = true
    const placeAll = () => {
      clock += 250
      room.receive(a.peer, stateBytes([0, 2, 0]))
      if (bConnected) room.receive(b.peer, stateBytes([0, 2, -15]))
      room.receive(c.peer, stateBytes([10, 2, 0]))
      room.receive(d.peer, stateBytes([10, 2, -15]))
    }
    placeAll()

    // 1. Mid-flight hook and explicitly ended cord/carry must not replay.
    sendJson(a.peer, { type: 'cord', cord: { s: 'hook', o: [0, 2, -1], d: [0, 0, -100], t: clock / 1000 } })
    sendJson(b.peer, { type: 'cord', cord: { s: 'on', at: [0, 0, -20], n: [0, 1, 0], r: 10 } })
    sendJson(b.peer, { type: 'cord', cord: { s: 'off' } })
    sendJson(c.peer, { type: 'yoink', y: { s: 'grab', to: d.id } })
    sendJson(c.peer, { type: 'yoink', y: { s: 'drop', to: d.id } })
    const l1 = join('L1')
    expect(l1.peer.all('cord')).toEqual([])
    expect(l1.peer.all('yoink')).toEqual([])

    // 2. Carry ended by fling must not replay; cord severed by Yoink grab must not replay.
    clock += 1000
    placeAll()
    sendJson(d.peer, { type: 'cord', cord: { s: 'on', to: c.id, r: 14 } })
    sendJson(c.peer, { type: 'yoink', y: { s: 'grab', to: d.id } })
    // Grab severed D's cord to C; now fling ends C's carry.
    sendJson(c.peer, { type: 'yoink', y: { s: 'fling', to: d.id, v: [0, 5, -20] } })
    const l2 = join('L2')
    expect(l2.peer.all('cord')).toEqual([])
    expect(l2.peer.all('yoink')).toEqual([])

    // 3. Disconnecting a held seat drops its cord/carry and any ties to it before a late joiner enters.
    clock += 1000
    placeAll()
    sendJson(a.peer, { type: 'cord', cord: { s: 'on', to: b.id, r: 14 } })
    sendJson(c.peer, { type: 'yoink', y: { s: 'grab', to: b.id } })
    room.disconnect(b.peer)
    bConnected = false
    const l3 = join('L3')
    expect(l3.peer.all('cord')).toEqual([])
    expect(l3.peer.all('yoink')).toEqual([])

    // 4. Turning bungee.vehicles off drops active vehicle cords while keeping ground cords.
    placeAll()
    sendJson(a.peer, { type: 'cord', cord: { s: 'on', to: c.id, r: 12 } })
    sendJson(c.peer, { type: 'cord', cord: { s: 'on', at: [10, 0, -20], n: [0, 1, 0], r: 15 } })
    sendJson(a.peer, { type: 'param', id: 'bungee.vehicles', value: false })
    const l4 = join('L4')
    expect(l4.peer.all('cord')).toEqual([
      { type: 'cord', from: c.id, cord: { s: 'on', at: [10, 0, -20], n: [0, 1, 0], r: 15 }, t: clock / 1000 },
    ])

    // 5. Terrain seed change clears active ground cords and carries before join.
    sendJson(a.peer, { type: 'param', id: 'bungee.vehicles', value: true })
    clock += 1000
    placeAll()
    sendJson(a.peer, { type: 'yoink', y: { s: 'grab', to: d.id } })
    sendJson(a.peer, { type: 'param', id: 'world.seed', value: 12345 })
    const l5 = join('L5')
    expect(l5.peer.all('cord')).toEqual([])
    expect(l5.peer.all('yoink')).toEqual([])

    // 6. Carry timeout and room reset both clear before late join.
    clock += 1000
    placeAll()
    sendJson(c.peer, { type: 'cord', cord: { s: 'on', at: [10, 0, -20], n: [0, 1, 0], r: 15 } })
    sendJson(a.peer, { type: 'yoink', y: { s: 'grab', to: d.id } })
    // Advance past Yoink carry time limit (4s + slack) while keeping everyone responding.
    for (let t = 0; t < 6000; t += 250) placeAll()
    const l6 = join('L6')
    expect(l6.peer.all('yoink')).toEqual([])
    expect(l6.peer.all('cord')).toHaveLength(1)

    // Host world reset clears remaining cords before next join.
    sendJson(a.peer, { type: 'reset' })
    const l7 = join('L7')
    expect(l7.peer.all('cord')).toEqual([])
    expect(l7.peer.all('yoink')).toEqual([])
  })
})

describe('Client visual attachment and teardown on late-join replay (#2061)', () => {
  const initialWorld = params.snapshot('world')
  const initialBungeeAllowed = bungeeAllowed.value
  const initialBungeeVehicles = bungeeVehicles.value
  const initialYoinkAllowed = yoinkAllowed.value

  beforeAll(initPhysics)

  afterEach(() => {
    params.applySnapshot(initialWorld, 'preset')
    params.set(bungeeAllowed.def.id, initialBungeeAllowed)
    params.set(bungeeVehicles.def.id, initialBungeeVehicles)
    params.set(yoinkAllowed.def.id, initialYoinkAllowed)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('attaches Bungee cord geometry and Yoink tractor field immediately upon replay and tears down cleanly on end or leave', () => {
    params.set(bungeeAllowed.def.id, true)
    params.set(bungeeVehicles.def.id, true)
    params.set(yoinkAllowed.def.id, true)

    const world = createWorld(0)
    const makeVehicle = (x: number, y: number, z: number) => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z))
      world.createCollider(RAPIER.ColliderDesc.ball(1), body)
      const object = new THREE.Group()
      object.position.set(x, y, z)
      return { body, object } as unknown as Vehicle
    }
    const vehicles = new Map<number, Vehicle>([
      [1, makeVehicle(0, 2, 0)],
      [2, makeVehicle(0, 2, -20)],
      [3, makeVehicle(15, 2, 0)],
    ])
    vi.stubGlobal('window', { performance, addEventListener() {}, removeEventListener() {} })
    vi.stubGlobal('document', { pointerLockElement: null })
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(0, 10, 15)
    camera.updateMatrixWorld()
    const game = {
      world,
      scene: new THREE.Scene(),
      camera,
      canvas: {},
      renderer: { toneMappingExposure: 1, domElement: { height: 720, clientHeight: 720 }, getPixelRatio: () => 1 },
      time: 10,
      input: { state: emptyInputLike(), suspended: false, typing: false, onClear: () => () => {} },
    } as unknown as Game
    world.step()

    const bungee = new Bungee(game, {
      self: () => 1,
      vehicleOf: id => vehicles.get(id),
      idOfBody: h => [...vehicles].find(([, v]) => v.body.handle === h)?.[0] ?? null,
      owns: id => id === 1,
      lagOf: () => 0,
      wrapSize: () => 0,
      now: () => game.time,
      inHand: () => false,
    })
    const yoink = new Yoink(game, {
      self: () => 1,
      vehicleOf: id => vehicles.get(id),
      vehicleIds: () => [...vehicles.keys()],
      owns: id => id === 1,
      lagOf: () => 0,
      wrapSize: () => 0,
      inHand: () => false,
    })

    try {
      // Late joiner receives replayed remote vehicle cord (2 -> 3) and a remote Yoink carry (3 -> 4)
      // where vehicle 4 spawns one tick later (verifying remote carry survives spawn ordering).
      bungee.applyRemote(2, { s: 'on', to: 3, e: 'nose', oe: 'nose', r: 22 }, 0)
      yoink.applyRemote(3, { s: 'grab', to: 4 })

      // Before vehicle 4 spawns: carry stays registered, field hidden; Bungee cord draws immediately.
      bungee.fixedUpdate(1 / 60)
      bungee.update(1 / 60, 1)
      yoink.fixedUpdate(1 / 60)
      yoink.update(1 / 60)

      const cordMap = (bungee as unknown as { cords: Map<number, { drawn: THREE.Vector3[] | null }> }).cords
      const carryMap = (yoink as unknown as { carries: Map<number, { holder: number; field: THREE.Mesh }> }).carries
      expect(bungee.count).toBe(1)
      expect(cordMap.get(2)?.drawn?.length).toBeGreaterThan(2)
      expect(yoink.holderOf(4)).toBe(3)
      expect(carryMap.get(4)?.field.visible).toBe(false)

      // Vehicle 4 spawns on initial snapshot: Yoink tractor field immediately attaches visually.
      vehicles.set(4, makeVehicle(15, 5, -10))
      game.time += 1 / 60
      yoink.fixedUpdate(1 / 60)
      yoink.update(1 / 60)
      expect(carryMap.get(4)?.field.visible).toBe(true)
      expect(carryMap.get(4)?.field.position.x).toBeCloseTo(15, 3)
      expect(carryMap.get(4)?.field.position.z).toBeCloseTo(-10, 3)

      // Teardown via off and drop clears both visuals immediately.
      bungee.applyRemote(2, { s: 'off' }, 0)
      yoink.applyRemote(3, { s: 'drop', to: 4 })
      expect(bungee.count).toBe(0)
      expect(yoink.holderOf(4)).toBeNull()
      expect(yoink.count).toBe(0)

      // Teardown via participant leave (`forget`) also clears active replayed ties cleanly.
      bungee.applyRemote(2, { s: 'on', to: 3, r: 20 }, 0)
      yoink.applyRemote(3, { s: 'grab', to: 4 })
      bungee.forget(3)
      yoink.forget(3)
      expect(bungee.count).toBe(0)
      expect(yoink.holderOf(4)).toBeNull()
      expect(yoink.count).toBe(0)
    } finally {
      bungee.dispose()
      yoink.dispose()
      world.free()
    }
  })

  it('NetClient applies Room welcome replays, keeps them across the queued welcome terrain rebuild, and clears on teardown or reset', () => {
    class FakeWS {
      static OPEN = 1
      readyState = 1
      binaryType = 'arraybuffer'
      sent: (string | Uint8Array)[] = []
      onopen?: () => void
      onclose?: (e: { code: number; reason: string; wasClean: boolean }) => void
      onmessage?: (e: { data: string | ArrayBuffer }) => void
      onerror?: () => void
      constructor(public url: string) { sockets.push(this) }
      send(d: string | Uint8Array) { this.sent.push(d) }
      close() { this.readyState = 3 }
    }
    const sockets: FakeWS[] = []
    vi.stubGlobal('WebSocket', FakeWS)
    const store = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    })
    const ownerDoc = { body: {}, defaultView: null }
    const docEl = {
      className: '', hidden: false, style: {}, ownerDocument: ownerDoc,
      setAttribute() {}, remove() {}, appendChild() {}, addEventListener() {}, removeEventListener() {},
      querySelectorAll: () => [],
    }
    const docTarget = Object.assign(new EventTarget(), {
      hidden: false,
      body: { ...docEl },
      createElement: () => ({ ...docEl }),
    })
    vi.stubGlobal('document', docTarget)
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('location', new URL('https://mira.cc/'))
    vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })

    const fakeVehicle = {
      kind: 'buggy',
      colors: { body: '#112233', accent: '#ffffff' },
      bottomOffset: 0.9,
      object: Object.assign(new THREE.Scene(), { userData: {} }),
      body: {
        handle: 1,
        isValid: () => true,
        translation: () => ({ x: 0, y: 10, z: 0 }),
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
        linvel: () => ({ x: 0, y: 0, z: 0 }),
        angvel: () => ({ x: 0, y: 0, z: 0 }),
        numColliders: () => 0,
      },
      zorb: { active: false, remove() {} },
      teleport() {},
      restHeight: () => 0.9,
      getState: () => ({ p: [0, 10, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }),
    }
    const regenListeners = new Set<() => void>()
    const fakeTerrain = {
      size: 1024,
      heightAt: () => 10,
      spawnPoint: () => ({ position: new THREE.Vector3(0, 11, 0), heading: 0 }),
      onRegenerate: (fn: () => void) => { regenListeners.add(fn); return () => regenListeners.delete(fn) },
    }
    const domElement = new EventTarget() as unknown as HTMLCanvasElement
    const fakeGame = {
      world: { getRigidBody: () => null, contactPair: () => {} },
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      renderer: { domElement, toneMappingExposure: 1 },
      input: { state: emptyInputLike(), external: {}, suspended: false, typing: false, onClear: () => () => {} },
      time: 10,
      backend: 'webgl',
      add<T>(s: T) { return s },
      remove() {},
      invalidatePostHistory() {},
    }

    // Drive a real Room so NetClient receives the exact production wire sequence.
    clock = 200_000
    room = new Room('net-late-2061', { now: () => clock })
    const alice = join('Alice', { ...WORLD_PARAMS, 'world.seed': 4242 })
    const bob = join('Bob')
    const cara = join('Cara')
    clock += 250
    room.receive(alice.peer, stateBytes([0, 2, 0]))
    room.receive(bob.peer, stateBytes([0, 2, -20]))
    room.receive(cara.peer, stateBytes([10, 2, -10]))
    sendJson(alice.peer, { type: 'cord', cord: { s: 'on', to: bob.id, e: 'nose', r: 19 } })
    sendJson(cara.peer, { type: 'yoink', y: { s: 'grab', to: alice.id } })

    const net = new NetClient({
      game: fakeGame as never,
      terrain: fakeTerrain as never,
      player: fakeVehicle as never,
      bots: { remote: true, vehicles: [], setPlayerCount: vi.fn(), setGear: vi.fn() } as never,
      room: 'net-late-2061',
      nameplates: { shell: docTarget.body as never, visible: () => true, presentation: () => false },
      setStatus: () => {},
    })

    try {
      net.conn.open()
      sockets[0].onopen?.()

      // Capture the exact JSON frames the real Room sends to a late joiner.
      clock += 250
      const late = join('LateClient')
      for (const raw of late.peer.rawJson) sockets[0].onmessage?.({ data: raw })

      expect(net.bungee.count).toBe(1)
      expect(net.yoink.holderOf(alice.id)).toBe(cara.id)
      expect(net.yoink.count).toBe(1)

      // Queued welcome terrain rebuild (same room seed/ground) must preserve replayed cords & carries.
      for (const fn of regenListeners) fn()
      expect(net.bungee.count).toBe(1)
      expect(net.yoink.holderOf(alice.id)).toBe(cara.id)
      expect(net.yoink.count).toBe(1)

      // Subsequent live teardown from the room removes both cleanly.
      const before = late.peer.rawJson.length
      sendJson(alice.peer, { type: 'cord', cord: { s: 'off' } })
      sendJson(cara.peer, { type: 'yoink', y: { s: 'drop', to: alice.id } })
      for (const raw of late.peer.rawJson.slice(before)) sockets[0].onmessage?.({ data: raw })

      expect(net.bungee.count).toBe(0)
      expect(net.yoink.holderOf(alice.id)).toBeNull()
      expect(net.yoink.count).toBe(0)

      // Re-attach and confirm a room reset clears all active remote ties.
      clock += 1000
      room.receive(alice.peer, stateBytes([0, 2, 0]))
      room.receive(bob.peer, stateBytes([0, 2, -20]))
      room.receive(cara.peer, stateBytes([10, 2, -10]))
      const before2 = late.peer.rawJson.length
      sendJson(alice.peer, { type: 'cord', cord: { s: 'on', to: bob.id, r: 19 } })
      sendJson(cara.peer, { type: 'yoink', y: { s: 'grab', to: bob.id } })
      for (const raw of late.peer.rawJson.slice(before2)) sockets[0].onmessage?.({ data: raw })
      expect(net.bungee.count).toBe(1)
      expect(net.yoink.holderOf(bob.id)).toBe(cara.id)

      const beforeReset = late.peer.rawJson.length
      sendJson(alice.peer, { type: 'reset' })
      for (const raw of late.peer.rawJson.slice(beforeReset)) sockets[0].onmessage?.({ data: raw })
      expect(net.bungee.count).toBe(0)
      expect(net.yoink.holderOf(bob.id)).toBeNull()
      expect(net.yoink.count).toBe(0)

      // Joining an empty room via a fresh welcome also clears any stale remote ties cleanly.
      const before3 = late.peer.rawJson.length
      clock += 1000
      room.receive(alice.peer, stateBytes([0, 2, 0]))
      room.receive(bob.peer, stateBytes([0, 2, -20]))
      room.receive(cara.peer, stateBytes([10, 2, -10]))
      sendJson(alice.peer, { type: 'cord', cord: { s: 'on', to: bob.id, r: 19 } })
      sendJson(cara.peer, { type: 'yoink', y: { s: 'grab', to: bob.id } })
      for (const raw of late.peer.rawJson.slice(before3)) sockets[0].onmessage?.({ data: raw })
      expect(net.bungee.count).toBe(1)
      expect(net.yoink.holderOf(bob.id)).toBe(cara.id)

      const emptyRoom = new Room('empty-room-2061', { now: () => clock })
      const freshPeer = new RecordingPeer()
      emptyRoom.connect(freshPeer)
      emptyRoom.receive(freshPeer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, largeWelcome: true, name: 'LateClient', params: {} }))
      for (const raw of freshPeer.rawJson) sockets[0].onmessage?.({ data: raw })
      expect(net.bungee.count).toBe(0)
      expect(net.yoink.holderOf(bob.id)).toBeNull()
      expect(net.yoink.count).toBe(0)
    } finally {
      net.dispose()
    }
  })
})
