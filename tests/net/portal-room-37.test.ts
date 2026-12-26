/**
 * Shared-room multiplayer Portal Gun protocol & room server tests (#37):
 *  - Server validates finite coordinates, normalized non-zero normals, slot bounds, rate limit.
 *  - Strictly 1 active A/B pair per connected player (bounded by room player count).
 *  - Impersonation impossible: server always stamps authenticated sender `from`.
 *  - Late joiners receive active portals on `welcome`.
 *  - Disconnect, `portal.allowed = false`, and terrain seed changes auto-clear portals cleanly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { type Peer, Room } from '../../server/room'
import { params } from '../../shared/params'
import { MODE_EXPLORE, PROTOCOL_VERSION, type ClientMessage, type ServerMessage, encodeState } from '../../shared/protocol'
import { gatewayGunOffered, portalAllowed } from '../../src/gear/portal/params'
import { NetClient } from '../../src/net/index'
import { applyPlanet } from '../../src/world/planets'
import { emptyInputLike } from './helpers'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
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

/** Join, and be somewhere: a portal is taken only within its owner's reach (portal-reach-1038.test.ts). */
function join(name: string): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name, params: {} }))
  room.receive(peer, encodeState({ id: 0, t: clock / 1000, p: [0, 5, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }))
  return { peer, id: peer.last('welcome')!.id }
}

const send = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))

beforeEach(() => {
  clock = 200_000
  room = new Room('portal-test', { now: () => clock })
})

describe('shared-room Portal Gun server validation & sync (#37)', () => {
  it('relays valid A/B pairs, normalizes normals, caps at 1 pair per player, and replays to late joiners', () => {
    const p1 = join('Alice')
    const p2 = join('Bob')
    expect(p1.peer.last('welcome')?.portalSync).toBe(true)

    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [10, 5, -20], n: [0, 0, 1.2], up: [0, 1.1, 0] } })
    clock += 200
    send(p1.peer, { type: 'portal', portal: { slot: 1, p: [80, 12, 30], n: [1, 0, 0], up: [0, 1, 0] } })

    const relayed = p2.peer.all('portal')
    expect(relayed).toHaveLength(2)
    expect(relayed[0].from).toBe(p1.id)
    expect(relayed[0].portal).toMatchObject({ slot: 0, p: [10, 5, -20], n: [0, 0, 1], up: [0, 1, 0] })
    expect(relayed[1].from).toBe(p1.id)
    expect(relayed[1].portal).toMatchObject({ slot: 1, p: [80, 12, 30], n: [1, 0, 0], up: [0, 1, 0] })

    // Replacing slot 0 overwrites in place: still at most 2 portals for p1.
    clock += 200
    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [15, 6, -10], n: [0, 0, -1], up: [0, 1, 0] } })

    // Late joiner receives p1's exact latest A/B pair on welcome.
    const p3 = join('Cara')
    const welcome = p3.peer.last('welcome')!
    expect(welcome.portals).toHaveLength(2)
    expect(welcome.portals!.find(e => e.slot === 0)?.p).toEqual([15, 6, -10])
    expect(welcome.portals!.find(e => e.slot === 1)?.p).toEqual([80, 12, 30])
  })

  it('rejects non-finite coordinates, zero normals, out-of-bounds positions, rapid floods, and impersonation', () => {
    const p1 = join('Alice')
    const p2 = join('Bob')

    // Hostile malformed messages (NaN serializes as null, zero normals, huge coords, bad slot).
    send(p1.peer, { type: 'portal', from: p2.id, portal: { slot: 0, p: [NaN, 0, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [0, 0, 0], n: [0, 0, 0], up: [0, 1, 0] } })
    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [999999, 0, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    send(p1.peer, { type: 'portal', portal: { slot: 2, p: [0, 0, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p2.peer.all('portal')).toHaveLength(0)

    // Impersonation attempt with forged `from: p2.id` is stamped with real sender `p1.id`.
    send(p1.peer, { type: 'portal', from: p2.id, portal: { slot: 0, p: [1, 2, 3], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p2.peer.all('portal')).toHaveLength(1)
    expect(p2.peer.last('portal')!.from).toBe(p1.id)

    // Rapid flood (< 150 ms) is dropped cleanly.
    clock += 50
    send(p1.peer, { type: 'portal', portal: { slot: 1, p: [20, 2, 3], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p2.peer.all('portal')).toHaveLength(1)
  })

  it('auto-clears portals on disconnect, portal.allowed = false, and world seed change', () => {
    const p1 = join('Alice')
    const p2 = join('Bob')

    send(p1.peer, { type: 'portal', portal: { slot: 0, p: [10, 4, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    clock += 200
    send(p1.peer, { type: 'portal', portal: { slot: 1, p: [50, 4, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p2.peer.all('portal')).toHaveLength(2)

    // Disconnect auto-clears p1's pair and notifies p2.
    room.disconnect(p1.peer)
    expect(p2.peer.last('portal')).toEqual({ type: 'portal', from: p1.id, portal: { slot: 'clear' } })

    // Late joiner sees 0 portals.
    const p3 = join('Cara')
    expect(p3.peer.last('welcome')!.portals).toEqual([])

    // Changing world.seed clears Bob's active portal.
    clock += 200
    send(p2.peer, { type: 'portal', portal: { slot: 0, p: [12, 4, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p3.peer.last('portal')?.from).toBe(p2.id)
    send(p2.peer, { type: 'param', id: 'world.seed', value: 777 })
    expect(p3.peer.last('portal')).toEqual({ type: 'portal', from: p2.id, portal: { slot: 'clear' } })

    // Turning portal.allowed off blocks new placements.
    send(p2.peer, { type: 'param', id: 'portal.allowed', value: false })
    clock += 200
    const before = p3.peer.all('portal').length
    send(p2.peer, { type: 'portal', portal: { slot: 0, p: [12, 4, 0], n: [0, 0, 1], up: [0, 1, 0] } })
    expect(p3.peer.all('portal').length).toBe(before)
  })
})

function makePortalNetHarness(roomName = 'portal-rebuild') {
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

  const pos = new THREE.Vector3(0, 10, 2)
  const vel = new THREE.Vector3(0, 0, -18)
  const rot = new THREE.Quaternion()
  let transits = 0
  let simTime = 10
  const fakeVehicle = {
    kind: 'buggy',
    colors: { body: '#112233', accent: '#ffffff' },
    bottomOffset: 0.9,
    object: Object.assign(new THREE.Scene(), { userData: {} }),
    body: {
      handle: 1,
      isValid: () => true,
      translation: () => ({ x: pos.x, y: pos.y, z: pos.z }),
      rotation: () => ({ x: rot.x, y: rot.y, z: rot.z, w: rot.w }),
      linvel: () => ({ x: vel.x, y: vel.y, z: vel.z }),
      angvel: () => ({ x: 0, y: 0, z: 0 }),
      numColliders: () => 0,
    },
    zorb: { active: false, remove() {} },
    teleport(next: THREE.Vector3) { pos.copy(next) },
    teleportPose(nextPos: THREE.Vector3, nextRot: THREE.Quaternion, nextVel: THREE.Vector3) {
      transits++
      pos.copy(nextPos)
      rot.copy(nextRot)
      vel.copy(nextVel)
    },
    restHeight: () => 0.9,
    getState: () => ({
      p: pos.toArray(),
      q: [rot.x, rot.y, rot.z, rot.w] as [number, number, number, number],
      v: vel.toArray(),
      w: [0, 0, 0] as [number, number, number],
      input: emptyInputLike(),
    }),
  }

  const regenListeners = new Set<() => void>()
  const fakeTerrain = {
    size: 2048,
    heightAt: () => 10,
    spawnPoint: () => ({ position: new THREE.Vector3(0, 11, 0), heading: 0 }),
    onRegenerate: (listener: () => void) => {
      regenListeners.add(listener)
      return () => { regenListeners.delete(listener) }
    },
  }
  const domElement = new EventTarget() as unknown as HTMLCanvasElement
  const fakeGame = {
    world: { getRigidBody: () => null, contactPair: () => {} },
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    renderer: { domElement },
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
    player: fakeVehicle as never,
    bots: { remote: true, vehicles: [], setPlayerCount: vi.fn(), setGear: vi.fn() } as never,
    room: roomName,
    nameplates: { shell: docTarget.body as never, visible: () => true, presentation: () => false },
    setStatus: () => {},
  })
  const sentJson = (socketIdx = 0): ClientMessage[] =>
    (sockets[socketIdx]?.sent ?? [])
      .filter((m): m is string => typeof m === 'string')
      .map(m => JSON.parse(m) as ClientMessage)
  const regenerate = () => { for (const listener of regenListeners) listener() }
  const advanceTime = (dt: number) => { simTime += dt }
  return { net, sockets, sentJson, regenerate, pos, vel, advanceTime, get transits() { return transits } }
}

describe('Gateway pairs across terrain rebuilds, world switches, and room resets (#987)', () => {
  const initialWorld = params.snapshot('world')
  const initialAllowed = portalAllowed.value
  const initialOffered = gatewayGunOffered.value

  afterEach(() => {
    params.applySnapshot(initialWorld, 'preset')
    params.set(portalAllowed.def.id, initialAllowed)
    params.set(gatewayGunOffered.def.id, initialOffered)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const poseA = { p: [0, 11, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
  const poseB = { p: [40, 11, 0] as [number, number, number], n: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
  const poseC = { p: [-40, 11, 10] as [number, number, number], n: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
  const poseD = { p: [-80, 11, 10] as [number, number, number], n: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] }

  const sendWelcome = (socket: { onmessage?: (e: { data: string }) => void }, overrides: Partial<Extract<ServerMessage, { type: 'welcome' }>> = {}) => {
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'welcome',
        v: PROTOCOL_VERSION,
        id: 1,
        slot: 0,
        room: 'portal-rebuild',
        players: [
          { id: 1, name: 'Alice', slot: 0, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] },
          { id: 7, name: 'Bob', slot: 1, score: 0, kind: 'buggy', colors: ['#223344', '#ffee00'] },
        ],
        params: params.snapshot('world'),
        game: {
          it: 0, scores: {}, host: 1, locked: false, mode: MODE_EXPLORE,
          koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} },
        },
        serverTime: 100,
        portalSync: true,
        portals: [],
        ...overrides,
      }),
    })
  }

  it('keeps own and peer gateway pairs across a same-world terrain rebuild, avoids phantom crossing on re-seat, and closes cleanly for everyone', () => {
    const h = makePortalNetHarness('portal-rebuild')
    try {
      h.net.conn.open()
      h.sockets[0].onopen?.()
      sendWelcome(h.sockets[0])

      // Alice places her own pair and receives Bob's pair from the room.
      expect(h.net.portals.placeLocalPose(0, poseA)).toBe(true)
      h.advanceTime(0.5)
      expect(h.net.portals.placeLocalPose(1, poseB)).toBe(true)
      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'portal', from: 7, portal: { slot: 0, ...poseC } }) })
      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'portal', from: 7, portal: { slot: 1, ...poseD } }) })
      expect(h.net.portals.activeCount).toBe(4)

      // Seed crossing history in front of Portal A, then trigger a same-world rebuild (e.g. graphics quality step).
      h.pos.set(0, 11, 2)
      h.vel.set(0, 0, -18)
      h.net.portals.fixedUpdate(1 / 60)

      // Move vehicle to the far side of Portal A right across the rebuild: re-seating must NOT count as a crossing.
      h.regenerate()
      h.pos.set(0, 11, -0.4)
      h.advanceTime(1 / 60)
      h.net.portals.fixedUpdate(1 / 60)
      expect(h.transits).toBe(0)

      // Both pairs stay standing on the rebuilt screen and no spurious clear was sent.
      expect(h.net.portals.activeCount).toBe(4)
      expect(h.net.portals.getPair(1).a).not.toBeNull()
      expect(h.net.portals.getPair(1).b).not.toBeNull()
      expect(h.net.portals.getPair(7).a).not.toBeNull()
      expect(h.net.portals.getPair(7).b).not.toBeNull()
      const clearsBefore = h.sentJson().filter(m => m.type === 'portal' && m.portal.slot === 'clear')
      expect(clearsBefore).toHaveLength(0)

      // Subsequent deliberate driving through Portal A still transits normally.
      h.pos.set(0, 11, 1.8)
      h.advanceTime(1 / 60)
      h.net.portals.fixedUpdate(1 / 60)
      h.pos.set(0, 11, -0.3)
      h.advanceTime(1 / 60)
      h.net.portals.fixedUpdate(1 / 60)
      expect(h.transits).toBe(1)

      // Closing own pair removes only Alice's pair locally and tells the room so peers close it too.
      h.net.portals.clearOwn()
      expect(h.net.portals.activeCount).toBe(2)
      expect(h.net.portals.getPair(1)).toEqual({ a: null, b: null })
      expect(h.net.portals.getPair(7).a).not.toBeNull()
      const clearsAfter = h.sentJson().filter(m => m.type === 'portal' && m.portal.slot === 'clear')
      expect(clearsAfter).toHaveLength(1)

      // Explicit close action still notifies the room even when local state is already idle.
      h.net.portals.clearOwn()
      expect(h.sentJson().filter(m => m.type === 'portal' && m.portal.slot === 'clear')).toHaveLength(2)

      // Turning gatewayGunOffered off while already idle does not emit an extra clear.
      params.set(gatewayGunOffered.def.id, true)
      params.set(gatewayGunOffered.def.id, false)
      expect(h.sentJson().filter(m => m.type === 'portal' && m.portal.slot === 'clear')).toHaveLength(2)
    } finally {
      h.net.dispose()
    }
  })

  it('clears pairs on named-world terrain seed changes, server clears, and room resets, while preserving welcome-replayed pairs across their async rebuild', () => {
    params.set('world.nameSeed', 42, 'preset')
    params.set('world.seed', 100, 'preset')
    const h = makePortalNetHarness('portal-named')
    try {
      h.net.conn.open()
      h.sockets[0].onopen?.()
      sendWelcome(h.sockets[0])

      // Server-initiated clear for our own id (e.g. room cleared portals on a peer's terrain change) is obeyed immediately.
      expect(h.net.portals.placeLocalPose(0, poseA)).toBe(true)
      expect(h.net.portals.activeCount).toBe(1)
      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'portal', from: 1, portal: { slot: 'clear' } }) })
      expect(h.net.portals.activeCount).toBe(0)

      // Changing world.seed in a named world (worldIdentity unchanged, ground changed) clears all pairs on rebuild.
      h.advanceTime(0.5)
      expect(h.net.portals.placeLocalPose(0, poseA)).toBe(true)
      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'portal', from: 7, portal: { slot: 0, ...poseC } }) })
      expect(h.net.portals.activeCount).toBe(2)
      params.set('world.seed', 200, 'remote')
      h.regenerate()
      expect(h.net.portals.activeCount).toBe(0)

      // A room reset clears all local pairs even when terrain params stay identical (as on a versioned Alpine reset).
      h.advanceTime(0.5)
      expect(h.net.portals.placeLocalPose(0, poseA)).toBe(true)
      h.sockets[0].onmessage?.({ data: JSON.stringify({ type: 'portal', from: 7, portal: { slot: 0, ...poseC } }) })
      expect(h.net.portals.activeCount).toBe(2)
      h.sockets[0].onmessage?.({
        data: JSON.stringify({
          type: 'reset', reason: 'host', from: 1,
          params: params.snapshot('world', true),
          game: {
            it: 0, scores: {}, host: 1, locked: false, mode: MODE_EXPLORE,
            koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} },
          },
        }),
      })
      expect(h.net.portals.activeCount).toBe(0)

      // Joining a room whose welcome replays active portals keeps them when the room's queued terrain rebuild finishes.
      sendWelcome(h.sockets[0], {
        params: { ...params.snapshot('world'), 'world.seed': 9001 },
        portals: [
          { from: 7, slot: 0, ...poseC },
          { from: 7, slot: 1, ...poseD },
        ],
      })
      expect(h.net.portals.activeCount).toBe(2)
      h.regenerate()
      expect(h.net.portals.activeCount).toBe(2)
      expect(h.net.portals.getPair(7).a).not.toBeNull()
      expect(h.net.portals.getPair(7).b).not.toBeNull()
    } finally {
      h.net.dispose()
    }
  })

  it('in solo play, preserves own gateway pair on same-world rebuild and clears it on terrain seed change or planet switch', () => {
    params.set('world.nameSeed', 42, 'preset')
    params.set('world.seed', 300, 'preset')
    const h = makePortalNetHarness('solo-portal')
    try {
      expect(h.net.portals.placeLocalPose(0, poseA)).toBe(true)
      h.advanceTime(0.5)
      expect(h.net.portals.placeLocalPose(1, poseB)).toBe(true)
      expect(h.net.portals.activeCount).toBe(2)

      // Same-world rebuild keeps solo pair.
      h.regenerate()
      expect(h.net.portals.activeCount).toBe(2)

      // Terrain seed change in same named world clears solo pair.
      params.set('world.seed', 301, 'preset')
      h.regenerate()
      expect(h.net.portals.activeCount).toBe(0)

      // Switching to another planet clears solo pair.
      h.advanceTime(0.5)
      expect(h.net.portals.placeLocalPose(0, poseA)).toBe(true)
      expect(h.net.portals.activeCount).toBe(1)
      applyPlanet('alpine', 555, { source: 'preset' })
      h.regenerate()
      expect(h.net.portals.activeCount).toBe(0)
    } finally {
      h.net.dispose()
    }
  })
})
