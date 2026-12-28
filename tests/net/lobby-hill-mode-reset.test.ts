/**
 * Regression tests for Lobby HillMarker hiding (outsideWorld) and in-SPA room-switch
 * KotH/Tag mode & hill-zone reset so leaving a match or switching planets never leaks
 * a glowing hill beacon into the Lobby or starts KotH on a fresh public world.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { MODE_EXPLORE, MODE_KOTH, MODE_TAG, PROTOCOL_VERSION } from '../../shared/protocol'
import { params } from '../../shared/params'
import { parseResume, prepareResume, ResumeSession } from '../../src/core/resume'
import { gameMode } from '../../src/modes/params'
import { NetClient } from '../../src/net'
import { emptyInputLike } from './helpers'

function makeNetHarness(room = 'public-alpine') {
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
  })
  return { net, sockets, matchStates }
}

const kothZone = { x: 82.5, z: -387.2, inner: 0, outer: 14, yMin: 287, yMax: 327 }

afterEach(() => {
  params.set(gameMode.def.id, MODE_EXPLORE, 'remote')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Lobby HillMarker hiding and in-SPA room-switch mode reset', () => {
  it('hides HillMarker immediately on leaveWorld() and keeps it hidden while outsideWorld in Lobby', () => {
    const { net, sockets, matchStates } = makeNetHarness('public-alpine')
    const hill = (net as unknown as { hill: { visible: boolean } }).hill
    try {
      net.conn.open()
      sockets[0].onopen?.()
      sockets[0].onmessage?.({
        data: JSON.stringify({
          type: 'welcome', v: PROTOCOL_VERSION, id: 1, slot: 0, room: 'public-alpine',
          players: [{ id: 1, name: 'Host', slot: 0, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] }],
          params: { 'game.mode': MODE_KOTH },
          game: {
            it: 0, scores: { 1: 3 }, host: 1, locked: false, mode: MODE_KOTH,
            koth: { zone: kothZone, holder: 1, contested: false, winner: 0, resetAt: 0, out: {} },
          },
          serverTime: 100,
        }),
      })
      net.update(0.1)
      expect(hill.visible).toBe(true)
      expect(gameMode.value).toBe(MODE_KOTH)

      // Leave world to Lobby: HillMarker, MatchHud, and local game.mode clear immediately.
      net.leaveWorld()
      expect(hill.visible).toBe(false)
      expect(gameMode.value).toBe(MODE_EXPLORE)
      expect(matchStates.at(-1)).toBeNull()

      // Even if a slider or stale call runs updateHill while outsideWorld, Lobby never shows a hill beacon.
      params.set(gameMode.def.id, MODE_KOTH, 'local')
      net.update(1.5)
      ;(net as unknown as { updateHill(dt: number, koth: boolean): void }).updateHill(1.5, true)
      expect(hill.visible).toBe(false)
    } finally {
      net.dispose()
    }
  })

  it('resets game.mode and hill state on in-SPA switchRoom so a fresh planet does not inherit KotH', () => {
    const { net, sockets, matchStates } = makeNetHarness('public-alpine')
    const hill = (net as unknown as { hill: { visible: boolean } }).hill
    try {
      net.conn.open()
      sockets[0].onopen?.()
      sockets[0].onmessage?.({
        data: JSON.stringify({
          type: 'welcome', v: PROTOCOL_VERSION, id: 1, slot: 0, room: 'public-alpine',
          players: [{ id: 1, name: 'Host', slot: 0, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] }],
          params: { 'game.mode': MODE_KOTH },
          game: {
            it: 0, scores: { 1: 4 }, host: 1, locked: false, mode: MODE_KOTH,
            koth: { zone: kothZone, holder: 1, contested: false, winner: 0, resetAt: 0, out: {} },
          },
          serverTime: 100,
        }),
      })
      net.update(0.1)
      expect(hill.visible).toBe(true)
      expect(net.zone).toEqual(kothZone)

      // Switch in-SPA to public-volcanic without going through a full reload.
      net.switchRoom('public-volcanic')
      expect(gameMode.value).toBe(MODE_EXPLORE)
      expect(net.mode).toBe(MODE_EXPLORE)
      expect(net.zone).toBeNull()
      expect(hill.visible).toBe(false)
      expect(matchStates.at(-1)).toBeNull()

      // Hello sent to public-volcanic must not propose KotH from the previous Alpine room.
      const volcSocket = sockets.at(-1)!
      volcSocket.onopen?.()
      const helloMsg = volcSocket.sent
        .filter((m): m is string => typeof m === 'string')
        .map(m => JSON.parse(m))
        .find(m => m.type === 'hello')
      expect(helloMsg).toBeTruthy()
      expect(helloMsg.params['game.mode']).not.toBe(MODE_KOTH)
      expect(helloMsg.params['game.mode'] ?? MODE_EXPLORE).toBe(MODE_EXPLORE)

      // Explicit mode override inside beforeOpen (e.g. deliberate mode link) still works.
      net.switchRoom('custom-tag-room', () => {
        params.set(gameMode.def.id, MODE_TAG, 'preset')
      })
      const tagSocket = sockets.at(-1)!
      tagSocket.onopen?.()
      const tagHello = tagSocket.sent
        .filter((m): m is string => typeof m === 'string')
        .map(m => JSON.parse(m))
        .find(m => m.type === 'hello')
      expect(tagHello.params['game.mode']).toBe(MODE_TAG)
    } finally {
      net.dispose()
    }
  })

  // Each room numbers its players from 1. Bug caught: a stranger silenced from the first second
  // in the next world, under a log that still showed the last one's conversation (#985).
  it('leaves personal mutes and the chat log behind in the last room, and keeps both on a reconnect', () => {
    const { net, sockets } = makeNetHarness('public-alpine')
    const deliver = (msg: object) => sockets.at(-1)!.onmessage?.({ data: JSON.stringify(msg) })
    const welcome = (room: string, other: string) => {
      sockets.at(-1)!.onopen?.()
      deliver({
        type: 'welcome', v: PROTOCOL_VERSION, id: 1, slot: 0, room,
        players: ['Me', other].map((name, i) => ({ id: i + 1, name, slot: i, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] })),
        params: {}, game: { it: 0, scores: {}, host: 1, locked: false, mode: MODE_EXPLORE, koth: {} }, serverTime: 100,
      })
    }
    const said = () => net.chat.visible().map((l) => `${l.name}: ${l.text}`)
    try {
      net.conn.open()
      welcome('public-alpine', 'Bob')
      deliver({ type: 'chat', from: 1, text: 'hello', t: 0 })
      net.chat.mute(2)
      deliver({ type: 'chat', from: 2, text: 'noise', t: 0 })
      expect(said()).toEqual(['Me: hello'])

      // The same room again after a dropout: still muted, and the log still there.
      welcome('public-alpine', 'Bob')
      expect(net.chat.muted.has(2)).toBe(true)
      expect(said()).toEqual(['Me: hello'])

      // Another world, and then the overflow copy of it that a full room passes us on to.
      net.switchRoom('public-volcanic')
      welcome('public-volcanic', 'Carol')
      deliver({ type: 'chat', from: 2, text: 'hi there', t: 0 })
      expect(said()).toEqual(['Carol: hi there'])
      net.chat.mute(2)
      welcome('public-volcanic#2', 'Dave')
      deliver({ type: 'chat', from: 2, text: 'welcome', t: 0 })
      expect(said()).toEqual(['Dave: welcome'])
    } finally {
      net.dispose()
    }
  })

  it('preserves offline solo KotH mode and HillMarker when still inside the world', () => {
    const { net } = makeNetHarness('solo-offline')
    const hill = (net as unknown as { hill: { visible: boolean } }).hill
    try {
      params.set(gameMode.def.id, MODE_KOTH, 'local')
      net.update(1.5)
      expect(net.mode).toBe(MODE_KOTH)
      expect(hill.visible).toBe(true)
    } finally {
      net.dispose()
    }
  })
})

// #1071: the departure cleared who was host before the saved spot was written, so a host's own settings
// were refused on every reload. Both halves are the real ones, in the order the page runs them.
describe('a page that closes or reloads', () => {
  const closeAs = (host: number, inherits = false) => {
    const { net, sockets } = makeNetHarness('my-own-world')
    const writes: string[] = [], gravity = params.get('world.gravity')!
    const pose = { p: [1, 11, 2], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] }
    const session = new ResumeSession({
      game: { input: { state: { special: false } } },
      player: { kind: 'buggy', colors: { body: '#112233', accent: '#ffffff' }, wingsOpen: false, getState: () => pose },
      terrain: {}, room: 'my-own-world', saved: null, network: net, entrySearch: '?room=my-own-world',
      storage: { setItem: (_key: string, value: string) => { writes.push(value) } },
    } as never)
    try {
      net.conn.open()
      sockets[0].onopen?.()
      sockets[0].onmessage?.({
        data: JSON.stringify({
          type: 'welcome', v: PROTOCOL_VERSION, id: 1, slot: 0, room: 'my-own-world',
          players: [1, 2].map(id => ({ id, name: `P${id}`, slot: id - 1, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] })),
          params: {},
          game: {
            it: 0, scores: {}, host, locked: false, mode: MODE_EXPLORE,
            koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} },
          },
          serverTime: 100,
        }),
      })
      session.update(0.1)
      params.set(gravity.def.id, 3, inherits ? 'remote' : 'local')
      if (inherits) sockets[0].onmessage?.({
        data: JSON.stringify({
          type: 'game', event: 'host', actor: 1, target: 2,
          game: {
            it: 0, scores: {}, host: 1, locked: false, mode: MODE_EXPLORE,
            koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} },
          },
        }),
      })
      window.dispatchEvent(new Event('pagehide'))
      const raw = writes.at(-1)!
      params.set(gravity.def.id, gravity.def.default, 'remote')
      const back = prepareResume(new URLSearchParams('room=my-own-world'), { getItem: () => raw })
      return { saved: parseResume(raw), back, gravity: gravity.value }
    } finally {
      session.dispose()
      net.dispose()
      params.set(gravity.def.id, gravity.def.default, 'remote')
    }
  }

  it('brings a host back to the settings they changed', () => {
    const { saved, back, gravity } = closeAs(1)
    expect(saved?.wasHost).toBe(true)
    expect(back).not.toBeNull()
    expect(gravity).toBe(3)
  })

  // Bug caught (#963 with #1071): the seat passes to a tab in the background, which saves nothing until it
  // closes. By then it has left the room, and it saved an empty world with a host's authority.
  it('brings back the room\'s world to a guest who was made host just before closing', () => {
    const { saved, gravity } = closeAs(2, true)
    expect(saved?.wasHost).toBe(true)
    expect(saved?.world['world.gravity']).toBe(3)
    expect(gravity).toBe(3)
  })

  it('never brings a guest back to settings of their own', () => {
    const { saved, back, gravity } = closeAs(2)
    expect(saved?.wasHost).toBe(false)
    expect(back).not.toBeNull()
    expect(gravity).toBe(params.get('world.gravity')!.def.default)
  })
})
