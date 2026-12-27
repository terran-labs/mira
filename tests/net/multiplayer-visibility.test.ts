/**
 * Multiplayer visibility, room switching, hibernation pose preservation, and overflow client wiring (#141, #142).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { PAUSE_PERSIST_MS, Room, type Peer, type RoomSnapshot } from '../../server/room'
import { RoomDO } from '../../server/worker'
import {
  BOT_ID_BASE,
  CLOSE_BUSY,
  decodeState,
  encodeState,
  PROTOCOL_VERSION,
} from '../../shared/protocol'
import { applyStartWorld } from '../../src/core/startWorld'
import { canonicalNameSeed, canonicalSeed } from '../../src/core/publicWorlds'
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { currentPlanet } from '../../src/world/planets'
import { createWorld, initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { RemotePlayer } from '../../src/net/RemotePlayer'
import { NetClient } from '../../src/net'
import { emptyInputLike } from './helpers'
import { island } from '../bots/island'

const TOKEN = 'visibility-token-1234567890'
// The current client declares Alpine relief 4; a fresh public Alpine room refuses a hello without it.
const hello = (name: string, resume?: string) =>
  JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, largeWelcome: true, modes: 2, alpineRelief4: true, name, params: { 'game.rejoin': true }, ...(resume ? { resume } : {}) })
const state = (pos: [number, number, number], paused = false, userPaused = false, id = 0, bot = false) =>
  encodeState({ id, t: 12, p: pos, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused, userPaused, bot })

beforeAll(initPhysics)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  params.set(worldSeed.def.id, 1)
})

describe('invite links vs saved public sessions', () => {
  const saved = (room: string) => ({
    getItem: () => JSON.stringify({
      version: 1, savedAt: Date.now(), room, seed: 777, wasHost: false, world: {}, kind: 'buggy',
      colors: { body: '#123456', accent: '#abcdef' }, p: [10, 12, 20], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
      wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
    }),
  })

  it('opens the explicit ?planet= invite target instead of resuming a different saved public planet', () => {
    const { source, saved: s } = applyStartWorld(new URLSearchParams('planet=alpine'), saved('public-volcanic'), () => 4242)
    expect(source).toBe('link')
    expect(s).toBeNull()
    expect(currentPlanet().id).toBe('alpine')
  })

  it('still resumes when ?planet= matches the saved public planet', () => {
    const { source } = applyStartWorld(new URLSearchParams('planet=alpine'), saved('public-alpine'), () => 4242)
    expect(source).toBe('resume')
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(canonicalSeed('alpine'))
    expect(worldNameSeed.value).toBe(canonicalNameSeed('alpine'))
  })
})

describe('hibernation state recovery & host-pause bot continuity', () => {
  it('RoomDO preserves existing paused players’ pose across hibernation wake so newcomers see them at once', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    class FakeSocket {
      sent: (string | Uint8Array)[] = []
      constructor(public attachment: unknown) {}
      send(d: string | Uint8Array) { this.sent.push(d) }
      close() {}
      serializeAttachment(v: unknown) { this.attachment = v }
      deserializeAttachment() { return this.attachment }
    }
    const store = new Map<string, unknown>()
    const makeDO = (sockets: FakeSocket[]) => {
      const storageState = {
        storage: {
          get: async (k: string) => store.get(k),
          put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)) },
          delete: async (k: string) => store.delete(k),
          deleteAll: async () => { store.clear() },
          setAlarm: async () => {},
        },
        waitUntil: () => {},
        acceptWebSocket: () => {},
        getWebSockets: () => sockets,
        blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
      }
      const env = { ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) } }
      return new RoomDO(storageState as never, env as never)
    }

    const wsA = new FakeSocket({ room: 'public-alpine', at: 1 })
    const before = makeDO([wsA])
    await Promise.resolve(); await Promise.resolve()
    const samePage = JSON.stringify({ ...JSON.parse(hello('Alice', TOKEN)), page: 'a'.repeat(32) })
    before.webSocketMessage(wsA as never, samePage)
    before.webSocketMessage(wsA as never, state([120, 15, -80], true, true) as never)
    expect((wsA.attachment as { state?: string }).state).toBeTruthy()

    // Eviction + wake: new RoomDO adopts wsA and admits Bob.
    const wsB = new FakeSocket({ room: 'public-alpine', at: 2 })
    const reconnect = new FakeSocket({ room: 'public-alpine', at: 3 })
    const after = makeDO([wsA, wsB, reconnect])
    await Promise.resolve(); await Promise.resolve()
    after.webSocketMessage(wsB as never, hello('Bob'))

    const decodedStates = wsB.sent
      .filter((m): m is Uint8Array => m instanceof Uint8Array || ArrayBuffer.isView(m))
      .map(b => decodeState(b instanceof Uint8Array ? b : new Uint8Array((b as ArrayBufferView).buffer)))
      .filter(Boolean)
    expect(decodedStates.some(s => s!.id === 1 && Math.abs(s!.p[0] - 120) < 0.01 && Math.abs(s!.p[2] + 80) < 0.01 && s!.paused)).toBe(true)
    after.webSocketMessage(reconnect as never, samePage)
    after.webSocketClose(wsA as never, 4003, 'replaced', true)
    const welcome = reconnect.sent.filter((m): m is string => typeof m === 'string').map(m => JSON.parse(m)).find(m => m.type === 'welcome')
    expect(welcome.id).toBe(1)
    expect(welcome.players.map((p: { name: string }) => p.name).sort()).toEqual(['Alice', 'Bob'])
  })

  it('Room.snapshot + restore preserves player state even after an empty rebuild', () => {
    let now = 1_000_000
    let saved: RoomSnapshot | undefined
    const before = new Room('alpine-snap', { now: () => now, onPersist: s => { saved = s } })
    const a: Peer = { send() {}, close() {} }
    before.connect(a)
    before.receive(a, hello('Alice', TOKEN))
    before.receive(a, state([42, 8, -19], true, true))
    now += PAUSE_PERSIST_MS
    before.receive(a, state([42, 8, -19], true, true))
    expect(saved?.roster?.[0].state).toBeTruthy()

    const after = new Room('alpine-snap', { now: () => now })
    after.restore(structuredClone(saved!))
    const bSent: (string | Uint8Array)[] = []
    const b: Peer = { send(d) { bSent.push(d) }, close() {} }
    after.connect(b)
    after.receive(b, hello('Bob'))
    const aliceState = bSent
      .filter((m): m is Uint8Array => m instanceof Uint8Array)
      .map(m => decodeState(m))
      .find(s => s?.id === 1)
    expect(aliceState).toBeTruthy()
    expect(aliceState!.p[0]).toBeCloseTo(42, 1)
    expect(aliceState!.p[2]).toBeCloseTo(-19, 1)
  })

  it('Room.expireBots preserves bots during active userPaused host heartbeats and cleans botKinds when bots expire', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let now = 10_000
    const room = new Room('pause-bots', { now: () => now })
    const events: object[] = []
    const hostPeer: Peer = { send(d) { if (typeof d === 'string') events.push(JSON.parse(d)) }, close() {} }
    const botId = BOT_ID_BASE
    room.connect(hostPeer)
    room.receive(hostPeer, hello('Host'))
    room.receive(hostPeer, state([0, 2, 0], false, false))
    room.receive(hostPeer, JSON.stringify({ type: 'bot', id: botId, kind: 'jet' }))
    room.receive(hostPeer, state([10, 5, 10], false, false, botId, true))

    // Host pauses via Escape and sends paused+userPaused heartbeats for 8 s (> 5 s BOT_EXPIRY_MS).
    for (let s = 0; s < 8; s++) {
      now += 1000
      room.receive(hostPeer, state([0, 2, 0], true, true))
      room.tick()
    }
    expect(events.some(e => (e as { type: string; id?: number }).type === 'leave' && (e as { id?: number }).id === botId)).toBe(false)

    // Host goes completely silent for 6 s -> bots expire and botKinds clears so a future respawn re-announces.
    now += 6000
    room.tick()
    expect(events.some(e => (e as { type: string; id?: number }).type === 'leave' && (e as { id?: number }).id === botId)).toBe(true)
  })
})

describe('RemotePlayer.reseat and NetClient overflow / room switching', () => {
  it('RemotePlayer.reseat preserves valid snapshot pose when preserveNewest is true', () => {
    const world = createWorld(9.81)
    const terrain = island(world, 1)
    const game = { world, scene: new Scene(), camera: new PerspectiveCamera(), tick: 0 } as unknown as ConstructorParameters<typeof NetClient>[0]['game']
    const v = createVehicle(game, terrain, 'buggy', new Vector3(12, 5, 18), 0)
    const remote = new RemotePlayer({ id: 3, name: 'Bob', slot: 1, score: 0, kind: 'buggy', colors: ['#112233', '#ddeeff'] }, v)
    try {
      remote.push({ id: 3, t: 10, p: [12, 8, 18], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused: true }, 10, 20, false)
      remote.reseat(() => 2, true, true)
      expect(remote.buffer.newest).toBeTruthy()
      const sample = remote.buffer.sample(11, 0.25)
      expect(sample.mode).toBe('extrapolate')
      expect(sample.paused).toBe(true)
      expect(sample.p[1]).toBeGreaterThanOrEqual(8)
    } finally {
      v.dispose()
      world.free()
    }
  })

  it('NetClient sends assign=1/prefer/full URLs, handles CLOSE_BUSY fast retry, and switches public rooms cleanly', () => {
    const sockets: MockWS[] = []
    class MockWS {
      static OPEN = 1
      readyState = 1
      binaryType = 'arraybuffer'
      onopen: (() => void) | null = null
      onmessage: ((e: { data: string | ArrayBuffer }) => void) | null = null
      onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null
      onerror: (() => void) | null = null
      sent: (string | ArrayBufferView)[] = []
      close = vi.fn(() => { this.readyState = 3 })
      send = vi.fn((d: string | ArrayBufferView) => { this.sent.push(d) })
      constructor(public url: string) {
        sockets.push(this)
      }
    }
    vi.stubGlobal('WebSocket', MockWS)
    const store = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    })

    const fakeVehicle = {
      kind: 'buggy',
      colors: { body: '#112233', accent: '#ffffff' },
      object: Object.assign(new Scene(), { userData: {} }),
      body: {
        handle: 1,
        translation: () => ({ x: 0, y: 2, z: 0 }),
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
        linvel: () => ({ x: 0, y: 0, z: 0 }),
        numColliders: () => 0,
      },
      zorb: { active: false, remove() {} },
      teleport(pos: Vector3) { vehiclePosition.copy(pos) },
      restHeight: () => 0.69,
      getState: () => ({ p: vehiclePosition.toArray(), q: [0, 0, 0, 1] as [number, number, number, number], v: [0, 0, 0] as [number, number, number], w: [0, 0, 0] as [number, number, number], input: emptyInputLike() }),
    }
    const ownerDoc = { body: {}, defaultView: null }
    const vehiclePosition = new Vector3()
    const docEl = { className: '', hidden: false, style: {}, ownerDocument: ownerDoc, setAttribute() {}, remove() {}, appendChild() {}, addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [] }
    const docTarget = Object.assign(new EventTarget(), {
      hidden: false,
      body: { ...docEl },
      createElement: () => ({ ...docEl }),
    })
    const winTarget = new EventTarget()
    vi.stubGlobal('document', docTarget)
    vi.stubGlobal('window', winTarget)
    vi.stubGlobal('location', new URL('https://mira.cc/'))
    vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
    const domElement = new EventTarget() as unknown as HTMLCanvasElement
    const fakeGame = {
      world: { getRigidBody: () => null, contactPair: () => {} },
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      renderer: { domElement },
      input: { state: emptyInputLike(), external: {} },
      time: 10,
      backend: 'webgl',
      add<T>(s: T) { return s },
      remove() {},
    }
    const fakeTerrain = {
      size: 2048,
      heightAt: () => 1,
      spawnPoint: () => ({ position: new Vector3(0, 2, 0), heading: 0 }),
    }
    const bots = { remote: true, vehicles: [], setPlayerCount: vi.fn(), setGear: vi.fn() }
    const movedOn: (string | null)[] = []
    const net = new NetClient({
      game: fakeGame as never,
      terrain: fakeTerrain as never,
      player: fakeVehicle as never,
      bots: bots as never,
      room: 'public-volcanic',
      nameplates: { shell: docTarget.body as never, visible: () => true, presentation: () => false },
      setStatus: () => {},
      onWelcome: movedTo => { movedOn.push(movedTo) },
    })

    // First connection carries assign=1 on public base.
    net.conn.open()
    expect(sockets).toHaveLength(1)
    expect(sockets[0].url).toContain('room=public-volcanic&assign=1')

    // Connecting-window param edits (between hello and welcome) are kept in unsentWorld.
    sockets[0].onopen?.()
    ;(net as unknown as { onParamChange(id: string, v: number, src: string): void }).onParamChange('bots.count', 7, 'local')
    expect((net as unknown as { unsentWorld: Map<string, unknown> }).unsentWorld.get('bots.count')).toBe(7)

    // Assigned overflow seat is persisted and sent on prefer= on reconnect; immediate paused heartbeat fires on paused welcome.
    net.setPaused(true, 'user')
    sockets[0].onmessage?.({
      data: JSON.stringify({
        type: 'welcome', v: PROTOCOL_VERSION, id: 1, slot: 0, room: 'public-volcanic#2',
        players: [{ id: 1, name: 'A', slot: 0, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] }],
        params: {}, game: { it: 0, scores: {}, host: 1, locked: false, mode: 2, koth: {} }, serverTime: 100,
      }),
    })
    expect(store.get('mira.publicSeat.public-volcanic')).toBe('public-volcanic#2')
    // The server chose the next planet for a newcomer: that is worth a word (#1447).
    expect(movedOn).toEqual(['public-volcanic#2'])
    const binOnWelcome = sockets[0].sent.filter(x => x instanceof Uint8Array || ArrayBuffer.isView(x))
    expect(binOnWelcome.length).toBeGreaterThanOrEqual(1)
    const wsUrlAfterWelcome = (net as unknown as { wsUrl(): string }).wsUrl()
    expect(wsUrlAfterWelcome).toContain('assign=1&prefer=public-volcanic%232')

    // CLOSE_BUSY triggers fast reconnectSoon instead of long stall.
    vi.useFakeTimers()
    sockets[0].onclose?.({ code: CLOSE_BUSY, reason: 'busy', wasClean: false })
    vi.advanceTimersByTime(300)
    expect(sockets).toHaveLength(2)
    vi.useRealTimers()

    // Switch planet cleanly closes old room socket, clears botKinds/players/room seat, opens Alpine.
    ;(net as unknown as { botKinds: Map<number, string> }).botKinds.set(BOT_ID_BASE, 'jet')
    net.switchRoom('public-alpine')
    expect(sockets[1].sent).toContain(JSON.stringify({ type: 'leave' }))
    expect(net.room).toBe('public-alpine')
    expect((net as unknown as { botKinds: Map<number, string> }).botKinds.size).toBe(0)
    expect(sockets.at(-1)!.url).toContain('room=public-alpine&assign=1')
    expect(sockets.at(-1)!.url).not.toContain('volcanic')

    // Pause through the whole arrival, including the timeout for missing occupant poses.
    const alpine = sockets.at(-1)!
    alpine.onopen?.()
    vi.useFakeTimers()
    alpine.onmessage?.({ data: JSON.stringify({
      type: 'welcome', v: PROTOCOL_VERSION, id: 2, slot: 1, room: 'public-alpine',
      players: [{ id: 1, name: 'Other' }], params: {},
      game: { it: 0, scores: {}, host: 1, mode: 2, koth: {} }, serverTime: 100,
    }) })
    expect(alpine.sent.filter(ArrayBuffer.isView)).toHaveLength(0)
    vi.advanceTimersByTime(1000)
    ;(net as unknown as { sendHeartbeat(): void }).sendHeartbeat()
    const first = alpine.sent.find(ArrayBuffer.isView) as Uint8Array
    expect(decodeState(first)?.paused).toBe(true)
    expect(decodeState(first)?.p[1]).toBeCloseTo(fakeTerrain.heightAt() + fakeVehicle.restHeight())
    vi.useRealTimers()

    net.dispose()
  })
})
