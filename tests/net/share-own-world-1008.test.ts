/**
 * A world opened alone becomes shared without a reload or a move of the vehicle (#1008).
 *
 * Bug it guards: New World for me refused to open a world while the room service was away.
 * The fix opens the world in a private room at once and, when a claim lands later, moves the
 * session into the public room. That move must not re-seat the player at a spawn pad, and a
 * room that refuses the move (a claim that expired on the way) must not stop play or say so.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { CLOSE_ROOM_UNAVAILABLE, PROTOCOL_VERSION } from '../../shared/protocol'
import { params } from '../../shared/params'
import { NetClient } from '../../src/net'
import { Room } from '../../server/room'
import { applyPlanet } from '../../src/world/planets'
import { bindDayClock, currentHour, hourAt, setDayClock } from '../../src/world/sky/dayCycle'
import { emptyInputLike } from './helpers'

function makeNetHarness(room: string) {
  const notices: string[] = [], refusals: string[] = [], arrivals = { count: 0 }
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

  const vehiclePosition = new Vector3()
  const fakeVehicle = {
    kind: 'buggy',
    colors: { body: '#112233', accent: '#ffffff' },
    object: Object.assign(new Scene(), { userData: {} }),
    body: {
      handle: 1,
      translation: () => ({ x: vehiclePosition.x, y: vehiclePosition.y, z: vehiclePosition.z }),
      rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
      linvel: () => ({ x: 0, y: 0, z: 0 }),
      numColliders: () => 0,
    },
    zorb: { active: false, remove() {} },
    teleport(pos: Vector3) { vehiclePosition.copy(pos) },
    restHeight: () => 0.69,
    getState: () => ({
      p: vehiclePosition.toArray(),
      q: [0, 0, 0, 1] as [number, number, number, number],
      v: [0, 0, 0] as [number, number, number],
      w: [0, 0, 0] as [number, number, number],
      input: emptyInputLike(),
    }),
  }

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
    heightAt: () => 10,
    spawnPoint: () => ({ position: new Vector3(0, 11, 0), heading: 0 }),
  }
  const matchStates: unknown[] = []
  const net = new NetClient({
    game: fakeGame as never,
    terrain: fakeTerrain as never,
    player: fakeVehicle as never,
    bots: { remote: true, vehicles: [], setPlayerCount: vi.fn(), setGear: vi.fn() } as never,
    room,
    nameplates: { shell: docTarget.body as never, visible: () => true, presentation: () => false },
    setStatus: () => {},
    setMatchState: (state) => { matchStates.push(state) },
    onJoinStatus: message => { notices.push(message) },
    onShareRefused: back => { refusals.push(back) },
    onFreshArrival: () => { arrivals.count++ },
  })
  return { net, sockets, notices, refusals, arrivals, vehiclePosition }
}

const own = 'p-0123456789abcdefghijkl'
const shared = 'public-volcanic#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
const welcome = (room: string) => JSON.stringify({
  type: 'welcome', v: PROTOCOL_VERSION, id: 1, slot: 3, room,
  players: [{ id: 1, name: 'Host', slot: 3, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] }],
  params: {},
  game: { it: 0, scores: {}, host: 1, locked: false, mode: 0, koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} } },
  serverTime: 100,
})
const hello = (socket: { sent: (string | Uint8Array)[] }) => socket.sent
  .filter((m): m is string => typeof m === 'string').map(m => JSON.parse(m)).find(m => m.type === 'hello')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a world opened alone becomes shared in place', () => {
  it('room service unreachable: the player is seated and driving with no room at all', () => {
    const { net, sockets, notices, vehiclePosition } = makeNetHarness(own)
    try {
      net.conn.open()
      // The socket never opens. The entry finishes its placement without a welcome.
      net.finishArrivalPlacement()
      expect(net.arrivalPlacementPending).toBe(false)
      expect(net.connected).toBe(false)
      expect(net.inWorld).toBe(true)
      expect(net.hasCompany).toBe(false)
      expect(notices).toEqual([])
      expect(Number.isFinite(vehiclePosition.y)).toBe(true)
      expect(sockets.length).toBeGreaterThan(0)
    } finally {
      net.dispose()
    }
  })

  it('moves into the public room with a hello there and leaves the vehicle where it is', () => {
    const { net, sockets, notices, refusals, arrivals, vehiclePosition } = makeNetHarness(own)
    try {
      net.conn.open()
      net.finishArrivalPlacement()
      const arrivalsBefore = arrivals.count
      vehiclePosition.set(310, 42, -95) // the player drove off while alone
      net.shareInto(shared)
      expect(net.room).toBe(shared)
      expect(net.arrivalPlacementPending).toBe(false)
      const socket = sockets.at(-1)!
      expect(new URL(socket.url).searchParams.get('room')).toBe(shared)
      socket.onopen?.()
      expect(hello(socket)).toBeTruthy()
      socket.onmessage?.({ data: welcome(shared) })
      expect(net.connected).toBe(true)
      expect(vehiclePosition.toArray()).toEqual([310, 42, -95])
      expect(arrivals.count).toBe(arrivalsBefore)
      expect(notices).toEqual([])
      expect(refusals).toEqual([])
    } finally {
      net.dispose()
    }
  })

  it('keeps the hour on screen when this device\'s clock is minutes from the room\'s', () => {
    vi.useFakeTimers({ now: 1_798_000_000_000 })
    setDayClock(() => Date.now() / 1000)
    const unbind = bindDayClock()
    const { net, sockets } = makeNetHarness(own)
    try {
      net.onRoomClock(setDayClock)
      params.set('sun.dayLength', 720, 'preset')
      params.set('sun.timeOfDay', 9, 'preset')
      net.conn.open()
      net.finishArrivalPlacement()
      const before = currentHour()
      net.shareInto(shared)
      const socket = sockets.at(-1)!
      socket.onopen?.()
      // The room took the world as sent, and its clock is three minutes ahead of this device.
      const roomSeconds = () => Date.now() / 1000 + 180
      const message = JSON.parse(welcome(shared))
      socket.onmessage?.({ data: JSON.stringify({ ...message, params: hello(socket).params, serverTime: roomSeconds() }) })
      net.update(1.1)
      const ping = socket.sent.filter((m): m is string => typeof m === 'string').map(m => JSON.parse(m)).find(m => m.type === 'ping')
      expect(ping).toBeTruthy()
      socket.onmessage?.({ data: JSON.stringify({ type: 'pong', t: ping.t, serverTime: roomSeconds() }) })
      net.update(0.1)
      expect(net.clock.synced).toBe(true)
      expect(net.clock.now()).toBeCloseTo(roomSeconds(), 0)
      const step = Math.abs(currentHour() - before)
      expect(Math.min(step, 24 - step)).toBeLessThan(0.1)
    } finally {
      net.dispose()
      unbind()
      setDayClock(() => Date.now() / 1000)
      vi.useRealTimers()
    }
  })

  it('keeps the hour on screen when the public room answers with its recipe\'s hour, for guests too', () => {
    vi.useFakeTimers({ now: 1_798_000_000_000 })
    setDayClock(() => Date.now() / 1000)
    const unbind = bindDayClock()
    const { net, sockets } = makeNetHarness(own)
    try {
      applyPlanet('volcanic', 82341, { nameSeed: 88432, timeOfDay: 3.5 })
      net.conn.open()
      net.finishArrivalPlacement()
      vi.advanceTimersByTime(20_000)
      const before = currentHour()
      net.shareInto(shared)
      const socket = sockets.at(-1)!
      // The room server itself, as a claim leaves it: seeds and recipe pinned, nobody inside.
      const room = new Room(shared, {
        now: () => Date.now(),
        createdWorld: { room: shared, recipeId: 'volcanic', seed: 82341, nameSeed: 88432, expiresAt: Date.now() + 60_000 },
      })
      const peer = { send: (data: string | Uint8Array) => { if (typeof data === 'string') socket.onmessage?.({ data }) }, close() {} }
      room.connect(peer)
      let passed = 0
      const deliver = () => { for (; passed < socket.sent.length; passed++) { const m = socket.sent[passed]; if (typeof m === 'string') room.receive(peer, m) } }
      socket.onopen?.()
      deliver(); deliver()
      expect(net.connected).toBe(true)
      expect(net.isHost).toBe(true)
      const apart = (hour: number) => Math.min(Math.abs(hour - before), 24 - Math.abs(hour - before))
      expect(apart(currentHour())).toBeLessThan(0.1)
      const kept = room.snapshot().params
      expect(apart(hourAt(Number(kept['sun.timeOfDay']), Number(kept['sun.dayEpoch']), Number(kept['sun.dayLength']), Date.now() / 1000))).toBeLessThan(0.1)
      expect(kept['world.seed']).toBe(82341)
    } finally {
      net.dispose()
      unbind()
      for (const p of params.all()) if (p.def.scope === 'world') params.set(p.def.id, p.def.default, 'remote')
      setDayClock(() => Date.now() / 1000)
      vi.useRealTimers()
    }
  })

  it('a refused move returns to the private room without a notice and without moving the vehicle', () => {
    const { net, sockets, notices, refusals, vehiclePosition } = makeNetHarness(own)
    try {
      net.conn.open()
      net.finishArrivalPlacement()
      vehiclePosition.set(12, 30, 77)
      net.shareInto(shared)
      const socket = sockets.at(-1)!
      socket.onopen?.()
      socket.readyState = 3
      socket.onclose?.({ code: CLOSE_ROOM_UNAVAILABLE, reason: 'room unavailable', wasClean: true })
      expect(net.room).toBe(own)
      expect(refusals).toEqual([own])
      expect(notices).toEqual([])
      expect(net.inWorld).toBe(true)
      expect(net.arrivalPlacementPending).toBe(false)
      expect(vehiclePosition.toArray()).toEqual([12, 30, 77])
      expect(new URL(sockets.at(-1)!.url).searchParams.get('room')).toBe(own)
    } finally {
      net.dispose()
    }
  })
})
