/**
 * Late-join replay for active Bungee cords and Yoink carries (#2061):
 *  - Room snapshots active Bungee cords (player, bot, ground, and whale-shark anchors) and
 *    active Yoink carries (player and bot) into `welcome` for late joiners.
 *  - Ended, flung, severed, expired, disabled, disconnected, or reset cords/carries are never replayed.
 *  - Legacy clients without `largeWelcome` receive oversized welcomes under MAX_JSON_BYTES followed
 *    by standard `cord` and `yoink` messages.
 *  - Late-joining `NetClient` attaches replayed cords and carries immediately on `welcome`,
 *    preserves them across pre-spawn physics ticks and the queued welcome terrain rebuild,
 *    renders their tether / lift field as soon as remote vehicles spawn, and cleans up on end or leave.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { type Peer, Room } from '../../server/room'
import { params } from '../../shared/params'
import {
  BOT_ID_BASE, MAX_EXTRA_ROOM_PARAMS, MAX_JSON_BYTES, MODE_EXPLORE, PROTOCOL_VERSION,
  type ServerMessage, type WireState, encodeState,
} from '../../shared/protocol'
import { bungeeAllowed, bungeeVehicles } from '../../src/gear/bungee/params'
import { yoinkAllowed } from '../../src/gear/yoink/params'
import { NetClient } from '../../src/net/index'
import { emptyInputLike } from './helpers'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  raw: string[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') {
      this.raw.push(data)
      this.json.push(JSON.parse(data))
    }
  }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter(m => m.type === type) as never
  }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    return this.all(type).at(-1)
  }
}

let clock = 0
let room: Room

const state = (p: [number, number, number], extra: Partial<WireState> = {}) =>
  encodeState({
    id: 0,
    t: clock / 1000,
    p,
    q: [0, 0, 0, 1],
    v: [0, 0, 0],
    w: [0, 0, 0],
    input: emptyInputLike(),
    ...extra,
  })

function join(
  name: string,
  pos: [number, number, number] = [0, 5, 0],
  helloExtra: Record<string, unknown> = { largeWelcome: true },
  roomParams: Record<string, number | boolean> = {},
): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({
    type: 'hello',
    v: PROTOCOL_VERSION,
    modes: 2,
    name,
    params: roomParams,
    ...helloExtra,
  }))
  room.receive(peer, state(pos))
  return { peer, id: peer.last('welcome')!.id }
}

const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))

describe('Room late-join replay for active Bungee cords and Yoink carries (#2061)', () => {
  beforeEach(() => {
    clock = 300_000
    room = new Room('late-join-2061', { now: () => clock })
  })

  it('replays active player, bot, ground, and whale-shark Bungee cords and Yoink carries on welcome', () => {
    const worldParams = {
      'terrain.planetSize': 0,
      'bungee.allowed': true,
      'bungee.vehicles': true,
      'bungee.length': 60,
      'yoink.allowed': true,
    }
    const alice = join('Alice', [0, 5, 0], { largeWelcome: true }, worldParams)
    const bob = join('Bob', [10, 5, 0])
    const cara = join('Cara', [18, 5, 0])
    const dave = join('Dave', [22, 5, 0])
    const botA = BOT_ID_BASE
    const botB = BOT_ID_BASE + 1

    // Host announces and places two bots.
    send(alice.peer, { type: 'bot', id: botA, kind: 'buggy' })
    send(alice.peer, { type: 'bot', id: botB, kind: 'buggy' })
    room.receive(alice.peer, state([6, 5, 4], { id: botA, bot: true }))
    room.receive(alice.peer, state([14, 5, 4], { id: botB, bot: true }))

    // 1. Player-to-player Bungee cord with nose flags preserved.
    send(alice.peer, { type: 'cord', cord: { s: 'on', to: bob.id, e: 'nose', oe: 'nose', r: 16 } })
    // 2. Player-to-ground Bungee cord.
    send(bob.peer, { type: 'cord', cord: { s: 'on', at: [12, 2, -10], n: [0, 1, 0], r: 22 } })
    // 3. Whale-shark moving anchor Bungee cord.
    send(dave.peer, { type: 'cord', cord: { s: 'on', at: [24, 3, -4], n: [0, 1, 0], sh: 3, sn: [0, 1.5, -2], r: 18 } })
    // 4. Bot-to-player Bungee cord.
    send(alice.peer, { type: 'cord', bot: botA, cord: { s: 'on', to: cara.id, r: 15 } })
    // 5. Player-carrying-bot Yoink carry.
    send(cara.peer, { type: 'yoink', y: { s: 'grab', to: botB } })
    // 6. Bot-carrying-player Yoink carry (on Dave, whose cord is a shark anchor, not on botB).
    send(alice.peer, { type: 'yoink', bot: botA, y: { s: 'grab', to: dave.id } })

    const late = join('Late', [40, 5, 0])
    const welcome = late.peer.last('welcome')!

    expect(welcome.cords).toEqual(expect.arrayContaining([
      { from: alice.id, cord: { s: 'on', to: bob.id, e: 'nose', oe: 'nose', r: 16 } },
      { from: bob.id, cord: { s: 'on', at: [12, 2, -10], n: [0, 1, 0], r: 22 } },
      { from: dave.id, cord: { s: 'on', at: [24, 3, -4], n: [0, 1, 0], sh: 3, sn: [0, 1.5, -2], r: 18 } },
      { from: botA, cord: { s: 'on', to: cara.id, r: 15 } },
    ]))
    expect(welcome.cords).toHaveLength(4)

    expect(welcome.carries).toEqual(expect.arrayContaining([
      { from: cara.id, to: botB },
      { from: botA, to: dave.id },
    ]))
    expect(welcome.carries).toHaveLength(2)
  })

  it('does not replay ended, flung, disconnected, expired, disabled, or reset cords and carries', () => {
    const worldParams = {
      'terrain.planetSize': 0,
      'bungee.allowed': true,
      'bungee.vehicles': true,
      'bungee.length': 60,
      'yoink.allowed': true,
      'yoink.holdTime': 6,
    }
    const alice = join('Alice', [0, 5, 0], { largeWelcome: true }, worldParams)
    const bob = join('Bob', [8, 5, 0])
    const cara = join('Cara', [14, 5, 0])
    const bot = BOT_ID_BASE
    send(alice.peer, { type: 'bot', id: bot, kind: 'buggy' })
    room.receive(alice.peer, state([4, 5, 4], { id: bot, bot: true }))

    // Attach cords and carries, then end them in different ways.
    send(alice.peer, { type: 'cord', cord: { s: 'on', to: bob.id, r: 12 } })
    send(bob.peer, { type: 'cord', cord: { s: 'on', at: [8, 2, -8], n: [0, 1, 0], r: 14 } })
    send(cara.peer, { type: 'yoink', y: { s: 'grab', to: bot } })

    // End Alice's cord via off and Cara's carry via drop.
    send(alice.peer, { type: 'cord', cord: { s: 'off' } })
    send(cara.peer, { type: 'yoink', y: { s: 'drop', to: bot } })

    const check1 = join('Check1', [30, 5, 0])
    expect(check1.peer.last('welcome')!.cords).toEqual([
      { from: bob.id, cord: { s: 'on', at: [8, 2, -8], n: [0, 1, 0], r: 14 } },
    ])
    expect(check1.peer.last('welcome')!.carries).toEqual([])

    // Re-attach Alice->Bob cord, then switch Alice to a flying hook (must clear attached cord).
    send(alice.peer, { type: 'cord', cord: { s: 'on', to: bob.id, r: 12 } })
    send(alice.peer, { type: 'cord', cord: { s: 'hook', o: [0, 5, 0], d: [0, 0, -40], t: clock / 1000 } })
    const checkHook = join('CheckHook', [32, 5, 0])
    expect(checkHook.peer.last('welcome')!.cords!.find(c => c.from === alice.id)).toBeUndefined()

    // Cara grabs bot again, then flings it (ends carry).
    clock += 5_000
    room.receive(alice.peer, state([0, 5, 0]))
    room.receive(bob.peer, state([8, 5, 0]))
    room.receive(cara.peer, state([14, 5, 0]))
    room.receive(alice.peer, state([4, 5, 4], { id: bot, bot: true }))
    send(cara.peer, { type: 'yoink', y: { s: 'grab', to: bot } })
    send(cara.peer, { type: 'yoink', y: { s: 'fling', to: bot, v: [0, 5, -10] } })
    const checkFling = join('CheckFling', [34, 5, 0])
    expect(checkFling.peer.last('welcome')!.carries).toEqual([])

    // Disconnecting a target releases cords and carries tied to them.
    clock += 5_000
    room.receive(alice.peer, state([0, 5, 0]))
    room.receive(bob.peer, state([8, 5, 0]))
    room.receive(cara.peer, state([14, 5, 0]))
    send(alice.peer, { type: 'cord', cord: { s: 'on', to: cara.id, r: 16 } })
    send(bob.peer, { type: 'yoink', y: { s: 'grab', to: cara.id } })
    room.disconnect(cara.peer)
    const checkLeave = join('CheckLeave', [36, 5, 0])
    expect(checkLeave.peer.last('welcome')!.cords!.find(c => c.from === alice.id)).toBeUndefined()
    expect(checkLeave.peer.last('welcome')!.carries).toEqual([])

    // Turning bungee.vehicles off drops vehicle cords but keeps ground cords.
    send(alice.peer, { type: 'cord', cord: { s: 'on', to: bob.id, r: 12 } })
    send(alice.peer, { type: 'param', id: 'bungee.vehicles', value: false })
    const checkVehOff = join('CheckVehOff', [38, 5, 0])
    expect(checkVehOff.peer.last('welcome')!.cords).toEqual([
      { from: bob.id, cord: { s: 'on', at: [8, 2, -8], n: [0, 1, 0], r: 14 } },
    ])

    // Expired Yoink carry is excluded even before tick() runs.
    clock += 5_000
    room.receive(alice.peer, state([0, 5, 0]))
    room.receive(bob.peer, state([8, 5, 0]))
    room.receive(alice.peer, state([4, 5, 4], { id: bot, bot: true }))
    send(bob.peer, { type: 'yoink', y: { s: 'grab', to: bot } })
    clock += 9_000 // Past holdTime (6s) + slack (2s), keep states fresh.
    room.receive(bob.peer, state([8, 5, 0]))
    room.receive(alice.peer, state([4, 5, 4], { id: bot, bot: true }))
    const checkExpired = join('CheckExpired', [40, 5, 0])
    expect(checkExpired.peer.last('welcome')!.carries).toEqual([])

    // Room reset clears remaining cords and carries.
    send(alice.peer, { type: 'reset' })
    const checkReset = join('CheckReset', [42, 5, 0])
    expect(checkReset.peer.last('welcome')!.cords).toEqual([])
    expect(checkReset.peer.last('welcome')!.carries).toEqual([])
  })

  it('replays cords and carries via follow-up messages for frozen clients whose welcome exceeds MAX_JSON_BYTES', () => {
    const extra: Record<string, number | boolean> = {
      'terrain.planetSize': 0,
      'bungee.allowed': true,
      'bungee.vehicles': true,
      'bungee.length': 60,
      'yoink.allowed': true,
      ...Object.fromEntries(Array.from({ length: MAX_EXTRA_ROOM_PARAMS }, (_, i) =>
        [`world.setting.${i}.${'x'.repeat(43)}`, i + 0.25])),
    }
    const alice = join('Alice', [0, 5, 0], { largeWelcome: true }, extra)
    const bob = join('Bob', [10, 5, 0])
    const bot = BOT_ID_BASE
    send(alice.peer, { type: 'bot', id: bot, kind: 'buggy' })
    room.receive(alice.peer, state([5, 5, 5], { id: bot, bot: true }))

    send(alice.peer, { type: 'cord', cord: { s: 'on', to: bob.id, r: 16 } })
    send(bob.peer, { type: 'yoink', y: { s: 'grab', to: bot } })

    const legacy = join('Legacy', [50, 5, 0], {}) // No largeWelcome flag.
    const welcomeIdx = legacy.peer.json.findIndex(m => m.type === 'welcome')
    expect(welcomeIdx).toBeGreaterThanOrEqual(0)
    expect(legacy.peer.raw[welcomeIdx].length).toBeLessThanOrEqual(MAX_JSON_BYTES)

    const welcome = legacy.peer.json[welcomeIdx] as Extract<ServerMessage, { type: 'welcome' }>
    expect(welcome.cords).toBeUndefined()
    expect(welcome.carries).toBeUndefined()
    expect(legacy.peer.all('cord')).toContainEqual(expect.objectContaining({
      type: 'cord',
      from: alice.id,
      cord: { s: 'on', to: bob.id, r: 16 },
    }))
    expect(legacy.peer.all('yoink')).toContainEqual({
      type: 'yoink',
      from: bob.id,
      y: { s: 'grab', to: bot },
    })
  })
})

function makeFakeVehicle(handle: number, x: number, y: number, z: number) {
  const pos = new THREE.Vector3(x, y, z)
  const rot = new THREE.Quaternion()
  const object = Object.assign(new THREE.Object3D(), { userData: {} })
  object.position.copy(pos)
  object.quaternion.copy(rot)
  return {
    kind: 'buggy',
    colors: { body: '#224466', accent: '#ffcc00' },
    bottomOffset: 0.9,
    teleportSeq: 0,
    object,
    body: {
      handle,
      isValid: () => true,
      isKinematic: () => false,
      mass: () => 600,
      translation: () => ({ x: pos.x, y: pos.y, z: pos.z }),
      rotation: () => ({ x: rot.x, y: rot.y, z: rot.z, w: rot.w }),
      linvel: () => ({ x: 0, y: 0, z: 0 }),
      angvel: () => ({ x: 0, y: 0, z: 0 }),
      numColliders: () => 0,
      applyImpulse() {},
      applyImpulseAtPoint() {},
      setLinvel() {},
      setAngvel() {},
    },
    zorb: { active: false, remove() {} },
    restHeight: () => 0.9,
    getState: () => ({
      p: pos.toArray() as [number, number, number],
      q: [rot.x, rot.y, rot.z, rot.w] as [number, number, number, number],
      v: [0, 0, 0] as [number, number, number],
      w: [0, 0, 0] as [number, number, number],
      input: emptyInputLike(),
    }),
  }
}

function makeNetClientHarness(roomName = 'late-join-client') {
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

  let simTime = 10
  const player = makeFakeVehicle(1, 0, 5, 0)
  const regenListeners = new Set<() => void>()
  const fakeTerrain = {
    size: 2048,
    renderCellSize: 4,
    heightAt: () => 2,
    spawnPoint: () => ({ position: new THREE.Vector3(0, 5, 0), heading: 0 }),
    onRegenerate: (listener: () => void) => {
      regenListeners.add(listener)
      return () => { regenListeners.delete(listener) }
    },
  }
  const domElement = new EventTarget() as unknown as HTMLCanvasElement
  const fakeGame = {
    world: { gravity: { x: 0, y: -9.81, z: 0 }, getRigidBody: () => null, contactPair: () => {} },
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    renderer: { domElement, toneMappingExposure: 1 },
    input: { state: emptyInputLike(), external: {}, suspended: false, typing: false },
    get time() { return simTime },
    backend: 'webgl',
    add<T>(s: T) { return s },
    remove() {},
    invalidatePostHistory() {},
  }
  const net = new NetClient({
    game: fakeGame as never,
    terrain: fakeTerrain as never,
    player: player as never,
    bots: { remote: true, vehicles: [], setPlayerCount: vi.fn(), setGear: vi.fn() } as never,
    room: roomName,
    nameplates: { shell: docTarget.body as never, visible: () => true, presentation: () => false },
    setStatus: () => {},
  })
  const regenerate = () => { for (const listener of regenListeners) listener() }
  const advanceTime = (dt: number) => { simTime += dt }
  const attachRemoteReplica = (id: number, x: number, y: number, z: number) => {
    const vehicle = makeFakeVehicle(100 + id, x, y, z)
    const remotes = (net as unknown as { remotes: Map<number, unknown> }).remotes
    remotes.set(id, {
      vehicle,
      delay: 0,
      responding: true,
      releasePose() {},
      disposeEffects() {},
    })
    return vehicle
  }
  return { net, sockets, regenerate, advanceTime, attachRemoteReplica, scene: fakeGame.scene }
}

describe('NetClient late-join attachment, survival across rebuilds, and cleanup (#2061)', () => {
  const initialWorld = params.snapshot('world')
  const initialBungee = bungeeAllowed.value
  const initialBungeeVehicles = bungeeVehicles.value
  const initialYoink = yoinkAllowed.value

  afterEach(() => {
    params.applySnapshot(initialWorld, 'preset')
    params.set(bungeeAllowed.def.id, initialBungee)
    params.set(bungeeVehicles.def.id, initialBungeeVehicles)
    params.set(yoinkAllowed.def.id, initialYoink)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('attaches replayed Bungee cords and Yoink carries immediately on welcome, survives pre-spawn ticks and async terrain rebuild, and renders once vehicles spawn', () => {
    const h = makeNetClientHarness('late-join-attach')
    const botId = BOT_ID_BASE
    try {
      h.net.conn.open()
      h.sockets[0].onopen?.()

      // Welcome arrives with a different world.seed plus active player, bot, and ground cords and a carry.
      const welcome: Extract<ServerMessage, { type: 'welcome' }> = {
        type: 'welcome',
        v: PROTOCOL_VERSION,
        id: 1,
        slot: 0,
        room: 'late-join-attach',
        players: [
          { id: 1, name: 'Late', slot: 0, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] },
          { id: 7, name: 'Alice', slot: 1, score: 0, kind: 'buggy', colors: ['#223344', '#ffee00'] },
          { id: 8, name: 'Bob', slot: 2, score: 0, kind: 'buggy', colors: ['#334455', '#00eeff'] },
          { id: botId, name: 'Scout', slot: 3, score: 0, kind: 'buggy', colors: ['#445566', '#ff8800'], bot: true },
        ],
        params: {
          ...params.snapshot('world'),
          'world.seed': 4242,
          'bungee.allowed': true,
          'bungee.vehicles': true,
          'yoink.allowed': true,
        },
        game: {
          it: 0, scores: {}, host: 7, locked: false, mode: MODE_EXPLORE,
          koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} },
        },
        serverTime: 100,
        cords: [
          { from: 7, cord: { s: 'on', to: 8, e: 'nose', oe: 'nose', r: 16 } },
          { from: botId, cord: { s: 'on', at: [14, 2, -18], n: [0, 1, 0], r: 20 } },
        ],
        carries: [
          { from: 8, to: botId },
        ],
      }
      h.sockets[0].onmessage?.({ data: JSON.stringify(welcome) })

      // Immediately attached upon welcome, before any WireState binary frames arrive.
      expect(h.net.bungee.cordOf(7)).toEqual({ flying: false, to: 8 })
      expect(h.net.bungee.cordOf(botId)).toEqual({ flying: false, to: null })
      expect(h.net.yoink.holderOf(botId)).toBe(8)

      // Physics and draw ticks BEFORE remote vehicles spawn must not drop replayed cords or carries.
      for (let i = 0; i < 3; i++) {
        h.advanceTime(1 / 60)
        h.net.bungee.fixedUpdate(1 / 60)
        h.net.bungee.update(1 / 60)
        h.net.yoink.fixedUpdate(1 / 60)
        h.net.yoink.update(1 / 60)
      }
      expect(h.net.bungee.cordOf(7)).toEqual({ flying: false, to: 8 })
      expect(h.net.bungee.cordOf(botId)).toEqual({ flying: false, to: null })
      expect(h.net.yoink.holderOf(botId)).toBe(8)

      // Queued async terrain rebuild for the welcomed world keeps replayed cords and carries intact.
      h.regenerate()
      expect(h.net.bungee.cordOf(7)).toEqual({ flying: false, to: 8 })
      expect(h.net.bungee.cordOf(botId)).toEqual({ flying: false, to: null })
      expect(h.net.yoink.holderOf(botId)).toBe(8)

      // Once remote replicas spawn from initial WireState frames, cords and lift field attach visually.
      h.attachRemoteReplica(7, 0, 5, -10)
      h.attachRemoteReplica(8, 10, 5, -10)
      const botVeh = h.attachRemoteReplica(botId, 16, 6, -12)

      h.advanceTime(1 / 60)
      h.net.bungee.fixedUpdate(1 / 60)
      h.net.bungee.update(1 / 60)
      h.net.yoink.fixedUpdate(1 / 60)
      h.net.yoink.update(1 / 60)

      // Two active cords (7->8 vehicle cord + botId->ground cord with its ground anchor = 3 parts).
      expect(h.net.bungee.count).toBe(3)
      // Both Bungee cords were drawn into tether geometry immediately once vehicles spawned.
      const cordsMap = (h.net.bungee as unknown as { cords: Map<number, { drawn: THREE.Vector3[] | null }> }).cords
      expect(cordsMap.get(7)?.drawn?.length).toBeGreaterThan(2)
      expect(cordsMap.get(botId)?.drawn?.length).toBeGreaterThan(2)
      // Yoink lift field is visible and centered on the carried bot vehicle.
      const carriesMap = (h.net.yoink as unknown as { carries: Map<number, { field: THREE.Mesh }> }).carries
      const field = carriesMap.get(botId)?.field
      expect(field).toBeDefined()
      expect(field!.visible).toBe(true)
      expect(field!.position.x).toBeCloseTo(botVeh.object.position.x, 3)
      expect(field!.position.y).toBeCloseTo(botVeh.object.position.y - 0.3, 3)
      expect(field!.position.z).toBeCloseTo(botVeh.object.position.z, 3)

      // Clean cleanup when a cord ends via `cord off` and carry ends via `yoink drop`.
      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'cord', from: 7, cord: { s: 'off' }, t: 101 }) })
      expect(h.net.bungee.cordOf(7)).toBeNull()
      expect(h.net.bungee.cordOf(botId)).toEqual({ flying: false, to: null })

      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'yoink', from: 8, y: { s: 'drop', to: botId } }) })
      expect(h.net.yoink.holderOf(botId)).toBeNull()
      expect(h.net.yoink.count).toBe(0)

      // Clean cleanup when owner leaves.
      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'leave', id: botId }) })
      expect(h.net.bungee.cordOf(botId)).toBeNull()
      expect(h.net.bungee.count).toBe(0)
    } finally {
      h.net.dispose()
    }
  })

  it('cleans up replayed cords and carries on pre-spawn leave, room reset, world seed change, and handles legacy welcomes without cords/carries', () => {
    const h = makeNetClientHarness('late-join-cleanup')
    const botId = BOT_ID_BASE
    try {
      h.net.conn.open()
      h.sockets[0].onopen?.()

      // End-to-end replay from a real Room into NetClient.
      let now = 400_000
      const serverRoom = new Room('late-join-cleanup', { now: () => now })
      const hostPeer = new FakePeer()
      const guestPeer = new FakePeer()
      serverRoom.connect(hostPeer)
      serverRoom.receive(hostPeer, JSON.stringify({
        type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name: 'Host',
        params: { 'terrain.planetSize': 0, 'bungee.allowed': true, 'bungee.vehicles': true, 'yoink.allowed': true },
      }))
      const hostId = hostPeer.last('welcome')!.id
      serverRoom.receive(hostPeer, encodeState({ id: 0, t: now / 1000, p: [0, 5, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }))

      serverRoom.connect(guestPeer)
      serverRoom.receive(guestPeer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name: 'Guest', params: {} }))
      const guestId = guestPeer.last('welcome')!.id
      serverRoom.receive(guestPeer, encodeState({ id: 0, t: now / 1000, p: [8, 5, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }))

      serverRoom.receive(hostPeer, JSON.stringify({ type: 'bot', id: botId, kind: 'buggy' }))
      serverRoom.receive(hostPeer, encodeState({ id: botId, bot: true, t: now / 1000, p: [4, 5, 4], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }))

      serverRoom.receive(hostPeer, JSON.stringify({ type: 'cord', cord: { s: 'on', to: guestId, r: 14 } }))
      serverRoom.receive(guestPeer, JSON.stringify({ type: 'yoink', y: { s: 'grab', to: botId } }))

      const latePeer = new FakePeer()
      serverRoom.connect(latePeer)
      serverRoom.receive(latePeer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name: 'Late', params: {} }))

      // Deliver Room's real welcome JSON directly into NetClient.
      const lateWelcomeIdx = latePeer.json.findIndex(m => m.type === 'welcome')
      expect(lateWelcomeIdx).toBeGreaterThanOrEqual(0)
      const lateWelcomeRaw = latePeer.raw[lateWelcomeIdx]
      h.sockets[0].onmessage?.({ data: lateWelcomeRaw })
      expect(h.net.bungee.cordOf(hostId)).toEqual({ flying: false, to: guestId })
      expect(h.net.yoink.holderOf(botId)).toBe(guestId)

      // Leaving BEFORE remote replicas ever spawn still cleans up both owner and target ties.
      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'leave', id: guestId }) })
      expect(h.net.bungee.cordOf(hostId)).toBeNull()
      expect(h.net.yoink.holderOf(botId)).toBeNull()

      // Re-deliver welcome, then verify room reset clears replayed cords and carries.
      h.sockets[0].onmessage?.({ data: lateWelcomeRaw })
      expect(h.net.bungee.cordOf(hostId)).toEqual({ flying: false, to: guestId })
      expect(h.net.yoink.holderOf(botId)).toBe(guestId)
      h.sockets[0].onmessage?.({
        data: JSON.stringify({
          type: 'reset', reason: 'host', from: hostId,
          params: params.snapshot('world', true),
          game: {
            it: 0, scores: {}, host: hostId, locked: false, mode: MODE_EXPLORE,
            koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} },
          },
        }),
      })
      expect(h.net.bungee.cordOf(hostId)).toBeNull()
      expect(h.net.yoink.holderOf(botId)).toBeNull()

      // Re-deliver welcome, then change world.seed and regenerate: old-world cords/carries clear.
      h.sockets[0].onmessage?.({ data: lateWelcomeRaw })
      expect(h.net.bungee.cordOf(hostId)).toEqual({ flying: false, to: guestId })
      params.set('world.seed', 99999, 'remote')
      h.regenerate()
      expect(h.net.bungee.cordOf(hostId)).toBeNull()
      expect(h.net.yoink.holderOf(botId)).toBeNull()

      // Legacy server welcome omitting cords/carries is accepted cleanly.
      const legacyWelcome = JSON.parse(lateWelcomeRaw) as Record<string, unknown>
      delete legacyWelcome.cords
      delete legacyWelcome.carries
      expect(() => h.sockets[0].onmessage?.({ data: JSON.stringify(legacyWelcome) })).not.toThrow()
      expect(h.net.bungee.count).toBe(0)
      expect(h.net.yoink.count).toBe(0)
    } finally {
      h.net.dispose()
    }
  })
})
