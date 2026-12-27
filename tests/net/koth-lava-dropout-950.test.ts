/**
 * King of the Hill lava rescue resync across connection dropouts (#950).
 *
 * Bugs these catch:
 * 1. Driving out of lava during a dropout leaves the player marked in `koth.out` on the room
 *    for up to HELD_STUCK_S (600 s) after rejoining as the same held player, preventing hill
 *    captures and leaving "STUCK" on their tag for other players.
 * 2. Driving into lava during a dropout lets the player count on the hill after rejoining
 *    because the room never receives the dropped `stuck` report.
 * 3. Receiving `freed` on the room without broadcasting the updated game snapshot leaves
 *    other clients displaying stale "STUCK" tags until an unrelated hill event fires.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { MODE_EXPLORE, MODE_KOTH, PROTOCOL_VERSION, encodeState, type ServerMessage } from '../../shared/protocol'
import { params } from '../../shared/params'
import { type Peer, Room } from '../../server/room'
import { gameMode } from '../../src/modes/params'
import { NetClient } from '../../src/net'
import { emptyInputLike } from './helpers'

const HILL_ZONE = { x: 100, z: 0, inner: 0, outer: 20, yMin: 0, yMax: 40 }
const ON_HILL: [number, number, number] = [100, 10, 0]
const IN_LAVA: [number, number, number] = [100, -1, 0]
const DRY_GROUND: [number, number, number] = [0, 10, 0]

class ObserverPeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
  }
  close(): void {}
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.json.length - 1; i >= 0; i--) if (this.json[i].type === type) return this.json[i] as never
    return undefined
  }
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter((m) => m.type === type) as never
  }
}

function makeKothRoomHarness() {
  vi.useFakeTimers()
  let clock = 10_000
  const room = new Room('koth-950-test', { now: () => clock })

  // Host observer peer starts the room in King of the Hill with a known hill zone.
  const host = new ObserverPeer()
  room.connect(host)
  room.receive(host, JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, largeWelcome: true, sparseWorld: true, modes: 2,
    name: 'Host', params: { 'game.mode': MODE_KOTH },
  }))
  const hostId = host.last('welcome')!.id
  room.receive(host, JSON.stringify({ type: 'zone', zone: HILL_ZONE }))

  interface BridgedWS {
    readyState: number
    sent: (string | Uint8Array)[]
    sentJson: Record<string, unknown>[]
    open(): void
    send(data: string | Uint8Array): void
    drop(): void
  }

  const sockets: BridgedWS[] = []
  class FakeWS implements BridgedWS {
    static OPEN = 1
    readyState = 0
    binaryType = 'arraybuffer'
    sent: (string | Uint8Array)[] = []
    sentJson: Record<string, unknown>[] = []
    onopen?: () => void
    onclose?: (e: { code: number; reason: string; wasClean: boolean }) => void
    onmessage?: (e: { data: string | ArrayBuffer }) => void
    onerror?: () => void
    private readonly peer: Peer
    constructor(public url: string) {
      const self = this
      this.peer = {
        send(data: string | Uint8Array) {
          if (self.readyState !== 1) return
          if (typeof data === 'string') {
            self.onmessage?.({ data })
          } else {
            const copy = new Uint8Array(data.byteLength)
            copy.set(data)
            self.onmessage?.({ data: copy.buffer })
          }
        },
        close() {
          self.readyState = 3
        },
      }
      sockets.push(this)
    }
    open(): void {
      this.readyState = 1
      room.connect(this.peer)
      this.onopen?.()
    }
    send(data: string | Uint8Array): void {
      this.sent.push(data)
      if (typeof data === 'string') {
        this.sentJson.push(JSON.parse(data))
        room.receive(this.peer, data)
      } else {
        room.receive(this.peer, data)
      }
    }
    drop(): void {
      if (this.readyState === 3) return
      this.readyState = 3
      room.disconnect(this.peer)
      this.onclose?.({ code: 1006, reason: '', wasClean: false })
    }
    close(): void {
      this.readyState = 3
      room.disconnect(this.peer)
    }
  }

  vi.stubGlobal('WebSocket', FakeWS)
  const store = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  })

  const vehiclePosition = new Vector3(...DRY_GROUND)
  const fakeVehicle = {
    kind: 'buggy',
    detached: false,
    colors: { body: '#112233', accent: '#ffffff' },
    object: Object.assign(new Scene(), { userData: {} }),
    body: {
      handle: 1,
      isValid: () => true,
      translation: () => ({ x: vehiclePosition.x, y: vehiclePosition.y, z: vehiclePosition.z }),
      rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
      linvel: () => ({ x: 0, y: 0, z: 0 }),
      setLinvel: () => {},
      numColliders: () => 0,
    },
    zorb: { active: false, remove() {} },
    teleport(pos: Vector3) { vehiclePosition.copy(pos) },
    snapPose(pos: Vector3) { vehiclePosition.copy(pos) },
    restHeight: () => 0.69,
    getState: () => ({
      p: vehiclePosition.toArray() as [number, number, number],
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
    ready: true,
    heightAt: () => 10,
    liquidHeightAt: () => 0,
    liquidKindAt: () => 'lava' as const,
    spawnPoint: () => ({ position: new Vector3(...DRY_GROUND), heading: 0 }),
  }

  const net = new NetClient({
    game: fakeGame as never,
    terrain: fakeTerrain as never,
    player: fakeVehicle as never,
    bots: { remote: true, vehicles: [], setPlayerCount: vi.fn(), setGear: vi.fn() } as never,
    room: 'koth-950-test',
    nameplates: { shell: docTarget.body as never, visible: () => true, presentation: () => false },
    setStatus: () => {},
    setMatchState: () => {},
  })

  // Tell RaceBridge the player is actively driving (not in the lobby, #944), matching real play.
  net.configureRaces({ isDriving: () => true })
  // Connect initial socket and welcome into King of the Hill.
  net.conn.open()
  expect(sockets.length).toBe(1)
  sockets[0].open()
  const playerId = net.id
  expect(playerId).toBeGreaterThan(0)
  expect(playerId).not.toBe(hostId)

  const stepPhysics = (seconds: number, pos?: [number, number, number]) => {
    if (pos) vehiclePosition.set(...pos)
    const steps = Math.max(1, Math.round(seconds * 5))
    const dt = seconds / steps
    for (let i = 0; i < steps; i++) {
      fakeGame.time += dt
      clock += Math.round(dt * 1000)
      net.postPhysics(dt)
    }
  }

  const tickRoom = (seconds: number, playerPos?: [number, number, number]) => {
    if (playerPos) vehiclePosition.set(...playerPos)
    const ws = sockets[sockets.length - 1]
    for (let i = 0; i < seconds * 4; i++) {
      clock += 250
      room.receive(host, encodeState({
        id: hostId, t: clock / 1000, p: DRY_GROUND, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(),
      }))
      if (ws.readyState === 1) {
        ws.send(encodeState({
          id: playerId, t: clock / 1000, p: vehiclePosition.toArray() as [number, number, number],
          q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike(),
        }))
      }
    }
  }

  const reconnect = () => {
    const beforeCount = sockets.length
    vi.advanceTimersByTime(5000)
    expect(sockets.length).toBeGreaterThan(beforeCount)
    const nextWs = sockets[sockets.length - 1]
    nextWs.open()
    return nextWs
  }

  return { room, host, hostId, net, playerId, sockets, vehiclePosition, fakeGame, stepPhysics, tickRoom, reconnect }
}

afterEach(() => {
  params.set(gameMode.def.id, MODE_EXPLORE, 'remote')
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('King of the Hill lava rescue across connection dropouts (#950)', () => {
  it('clears the held stuck mark and restores hill capture when the player drives out of lava during a dropout', () => {
    const { host, net, playerId, sockets, stepPhysics, tickRoom, reconnect } = makeKothRoomHarness()

    // Drive into lava while connected: room marks player out and broadcasts stuck.
    stepPhysics(0.2, IN_LAVA)
    expect(host.last('game')!.game.koth.out[playerId]).toBeGreaterThan(0)
    tickRoom(2, IN_LAVA)
    expect(host.last('game')!.game.koth.holder).not.toBe(playerId)

    // Connection drops into a held seat; player drives clear of lava while offline (> 0.5 s CLEAR_TIME).
    sockets[0].drop()
    stepPhysics(1.0, DRY_GROUND)

    // Rejoin as the same held player: client resyncs freed immediately on welcome.
    const rejoinWs = reconnect()
    expect(net.id).toBe(playerId)
    expect(rejoinWs.sentJson.some((m) => m.type === 'freed')).toBe(true)

    // Other players immediately lose the stale "STUCK" tag even before the player reaches the hill.
    expect(host.last('game')!.game.koth.out[playerId]).toBeUndefined()

    // Standing on the hill now captures immediately instead of staying locked out for 600 s.
    tickRoom(3, ON_HILL)
    expect(host.last('game')!.game.koth.holder).toBe(playerId)
    net.dispose()
  })

  it('keeps a player off the hill when they drive into lava during a dropout and rejoin still stuck', () => {
    const { host, net, playerId, sockets, stepPhysics, tickRoom, reconnect } = makeKothRoomHarness()

    // Drop connection while free, then sink into lava during the dropout.
    sockets[0].drop()
    stepPhysics(0.4, IN_LAVA)

    // Rejoin still stuck in lava: client reports stuck on welcome so the player cannot capture the hill.
    const rejoinWs = reconnect()
    expect(net.id).toBe(playerId)
    expect(rejoinWs.sentJson.some((m) => m.type === 'stuck' && m.held === true)).toBe(true)
    expect(host.last('game')!.game.koth.out[playerId]).toBeGreaterThan(0)

    tickRoom(3, IN_LAVA)
    expect(host.last('game')!.game.koth.holder).not.toBe(playerId)
    net.dispose()
  })

  it('does not double-broadcast stuck when staying stuck across a dropout, and sends nothing outside KotH', () => {
    const { room, host, net, playerId, sockets, stepPhysics, reconnect } = makeKothRoomHarness()

    stepPhysics(0.2, IN_LAVA)
    const stuckEventsBefore = host.all('game').filter((m) => m.event === 'stuck' && m.actor === playerId).length
    expect(stuckEventsBefore).toBe(1)

    sockets[0].drop()
    stepPhysics(0.4, IN_LAVA)
    reconnect()
    const stuckEventsAfter = host.all('game').filter((m) => m.event === 'stuck' && m.actor === playerId).length
    expect(stuckEventsAfter).toBe(1)

    // Switch room out of KotH during a dropout: welcome in Explore sends neither stuck nor freed.
    sockets[sockets.length - 1].drop()
    room.receive(host, JSON.stringify({ type: 'param', id: 'game.mode', value: MODE_EXPLORE }))
    const exploreWs = reconnect()
    expect(exploreWs.sentJson.some((m) => m.type === 'stuck' || m.type === 'freed')).toBe(false)
    net.dispose()
  })
})
