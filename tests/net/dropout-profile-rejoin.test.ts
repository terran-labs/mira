/**
 * Regression invariants for #949: vehicle kind, configuration, paint colours, trim, skin,
 * display name and location-sharing changes made while the connection is down (or
 * while hello is in flight) must be announced to the room after welcome, while
 * preserving normal-join silence and the held-slot rename contract (tests/net/rename.test.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { type Peer, Room } from '../../server/room'
import { CLOSE_BUSY, DEFAULT_SKIN, DEFAULT_TRIM, PROTOCOL_VERSION, RENAME_INTERVAL_MS, type PlayerInfo, type ServerMessage } from '../../shared/protocol'
import { NetClient, type PlayerColors } from '../../src/net'
import { defaultReportTransport, PAGE_KEY, setReportTransport } from '../../src/net/analytics'
import { emptyInputLike } from './helpers'

class ObserverPeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
  }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter((m) => m.type === type) as never
  }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    return this.all(type).at(-1)
  }
}

type VehicleChoice = { kind?: 'buggy' | 'jet' | 'cyber'; config?: number; colors?: PlayerColors }

function makeRoomHarness(opts: VehicleChoice & { holdMessages?: boolean; room?: string } = {}) {
  let clock = 100_000
  const address = opts.room ?? 'public-alpine'
  const room = new Room(address, { now: () => clock })
  const observer = new ObserverPeer()
  room.connect(observer)
  room.receive(observer, JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, modes: 2, alpineRelief4: true, terrainRevision: 99, name: 'Observer', params: {},
  }))
  expect(observer.last('welcome')).toBeTruthy()

  const geo = { country: 'US', region: 'CA', regionCode: 'CA', continent: 'NA', channel: 'prod' }
  const sockets: RoomSocket[] = []
  let holdServerMessages = opts.holdMessages ?? false

  class RoomSocket {
    static OPEN = 1
    readyState = 1
    binaryType = 'arraybuffer'
    sent: (string | Uint8Array)[] = []
    pendingServer: (string | Uint8Array)[] = []
    onopen?: () => void
    onclose?: (e: { code: number; reason: string; wasClean: boolean }) => void
    onmessage?: (e: { data: string | ArrayBuffer }) => void
    onerror?: () => void
    readonly peer: Peer

    constructor(public url: string) {
      this.peer = {
        send: (data: string | Uint8Array) => {
          if (this.readyState !== 1) return
          if (holdServerMessages) {
            this.pendingServer.push(data)
            return
          }
          this.deliver(data)
        },
        close: (code = 1000, reason = '') => {
          if (this.readyState === 3) return
          this.readyState = 3
          this.onclose?.({ code, reason, wasClean: code === 1000 })
        },
      }
      sockets.push(this)
    }

    deliver(data: string | Uint8Array): void {
      if (typeof data === 'string') this.onmessage?.({ data })
      else this.onmessage?.({ data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer })
    }

    flushServer(): void {
      while (this.pendingServer.length) {
        const next = this.pendingServer.shift()!
        this.deliver(next)
      }
    }

    openOnRoom(): void {
      this.readyState = 1
      room.setGeo(this.peer, geo)
      room.connect(this.peer)
      this.onopen?.()
    }

    drop(code = 1006): void {
      this.readyState = 3
      room.disconnect(this.peer)
      this.onclose?.({ code, reason: '', wasClean: false })
    }

    send(data: string | Uint8Array): void {
      this.sent.push(data)
      if (this.readyState === 1) room.receive(this.peer, data)
    }

    close(code = 1000, reason = ''): void {
      if (this.readyState === 3) return
      this.readyState = 3
      room.disconnect(this.peer)
      this.onclose?.({ code, reason, wasClean: code === 1000 })
    }

    sentProfiles(): Record<string, unknown>[] {
      return this.sent
        .filter((m): m is string => typeof m === 'string')
        .map((m) => JSON.parse(m) as Record<string, unknown>)
        .filter((m) => m.type === 'profile')
    }
  }

  vi.stubGlobal('WebSocket', RoomSocket)
  const session = new Map<string, string>()
  const local = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => session.get(k) ?? null,
    setItem: (k: string, v: string) => { session.set(k, v) },
    removeItem: (k: string) => { session.delete(k) },
  })
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => { local.set(k, v) },
    removeItem: (k: string) => { local.delete(k) },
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

  const createClient = (clientOpts: VehicleChoice = {}) => {
    const vehiclePosition = new Vector3()
    const kind = clientOpts.kind ?? opts.kind ?? 'buggy'
    const colors = clientOpts.colors ?? opts.colors ?? { body: '#112233', accent: '#445566' }
    const fakeVehicle = {
      kind,
      config: clientOpts.config ?? opts.config ?? 0,
      colors: { ...colors },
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
    return new NetClient({
      game: fakeGame as never,
      terrain: fakeTerrain as never,
      player: fakeVehicle as never,
      kind,
      colors,
      bots: { remote: true, vehicles: [], setPlayerCount: vi.fn(), setGear: vi.fn() } as never,
      room: address,
      nameplates: { shell: docTarget.body as never, visible: () => true, presentation: () => false },
      setStatus: () => {},
    })
  }

  const net = createClient()
  const selfInfo = (client = net): PlayerInfo | undefined =>
    (client as unknown as { players: Map<number, PlayerInfo>; id: number }).players.get(
      (client as unknown as { id: number }).id,
    )

  return {
    room,
    observer,
    sockets,
    net,
    createClient,
    selfInfo,
    advance(ms: number) { clock += ms },
    setHoldServer(hold: boolean) { holdServerMessages = hold },
  }
}

afterEach(() => {
  setReportTransport(defaultReportTransport)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('explains a visible but disconnected page, reassignment and stop without copying private text', () => {
  vi.useFakeTimers()
  const h = makeRoomHarness({ holdMessages: true })
  const reports: unknown[] = []
  setReportTransport((body, key, privatePost) => reports.push({ ...JSON.parse(body), key, privatePost }))
  try {
    Object.assign(document, { hasFocus: () => false })
    h.net.conn.open()
    const first = h.sockets[0]
    first.openOnRoom()
    // A first assignment to overflow is normal. Being sent back to the base after a drop is a move.
    first.pendingServer = first.pendingServer.map(data => {
      if (typeof data !== 'string') return data
      const msg = JSON.parse(data)
      return msg.type === 'welcome' ? JSON.stringify({ ...msg, room: 'public-alpine#2' }) : data
    })
    first.flushServer()
    expect(reports).toHaveLength(0)
    first.drop()
    expect(h.net.diagnosticLine()).toMatch(/closed.*host false, retry in \d+ ms, visible true, focus false.*recent closes 1006/)
    h.setHoldServer(false)
    vi.advanceTimersByTime(5000)
    const next = h.sockets.at(-1)!
    next.openOnRoom()
    expect(h.net.diagnosticLine()).toContain('move (public seat reassigned, 1006)')
    next.peer.close(4003, 'sensitive text')
    expect(h.net.diagnosticLine()).toMatch(/retry none.*recent closes 1006, 4003.*stop \(replaced, 4003\)/)
    expect(reports).toEqual([['room_drop', 1006], ['room_move', 1006], ['room_stop', 4003]].map(([kind, code]) =>
      expect.objectContaining({ type: 'event', kind, code, key: PAGE_KEY, privatePost: true })))
    expect(h.net.diagnosticLine() + JSON.stringify(reports)).not.toMatch(/public-alpine|sensitive text|Observer/)
  } finally { h.net.dispose() }
})

describe('profile changes during a connection dropout (#949)', () => {
  it('replays vehicle, build, paint, trim, skin, name and location preference in one profile after a held rejoin', () => {
    vi.useFakeTimers()
    const h = makeRoomHarness()
    try {
      h.net.setName('Ann')
      h.net.conn.open()
      h.sockets[0].openOnRoom()
      const firstId = h.selfInfo()!.id
      expect(h.selfInfo()).toMatchObject({
        id: firstId,
        name: 'Ann',
        kind: 'buggy',
        colors: ['#112233', '#445566'],
        country: 'US',
        region: 'CA',
      })
      // Clean initial join sends no redundant profile message.
      expect(h.sockets[0].sentProfiles()).toHaveLength(0)

      // Connection drops and the room holds our slot.
      h.sockets[0].drop(1006)
      expect(h.net.connected).toBe(false)

      // Player switches vehicle, config, paint colours, trim, name and location sharing while disconnected.
      h.net.setProfile({
        kind: 'cyber',
        config: 1,
        colors: { body: '#aa2233', accent: '#11cc88', trim: '#f0b429', skin: '#21bfad' },
      })
      h.net.setName('Pippo')
      h.net.setShareLocation(false)

      // Reconnect within the held window (same resume secret).
      h.advance(5_000)
      vi.advanceTimersByTime(500)
      const rejoinSocket = h.sockets.at(-1)!
      expect(rejoinSocket).not.toBe(h.sockets[0])
      rejoinSocket.openOnRoom()
      expect(rejoinSocket.sentProfiles()).toHaveLength(1)

      // Same held player id, and both our roster and the observer received every offline change.
      expect(h.selfInfo()?.id).toBe(firstId)
      const expected = {
        id: firstId,
        name: 'Pippo',
        kind: 'cyber',
        vcfg: 1,
        colors: ['#aa2233', '#11cc88'],
        trim: '#f0b429',
        skin: '#21bfad',
      }
      expect(h.selfInfo()).toMatchObject(expected)
      expect(h.selfInfo()?.country).toBeUndefined()
      expect(h.selfInfo()?.region).toBeUndefined()
      const observed = h.observer.last('profile')?.player
      expect(observed).toMatchObject(expected)
      expect(observed?.country).toBeUndefined()
      expect(observed?.region).toBeUndefined()

      // Resetting a custom build, trim and skin must clear all three on peers.
      rejoinSocket.drop(1006)
      h.net.setProfile({
        kind: 'cyber',
        config: 0,
        colors: { body: '#aa2233', accent: '#11cc88', trim: DEFAULT_TRIM, skin: DEFAULT_SKIN },
      })
      h.advance(RENAME_INTERVAL_MS + 1000)
      vi.advanceTimersByTime(500)
      const thirdSocket = h.sockets.at(-1)!
      thirdSocket.openOnRoom()
      expect(h.selfInfo()?.vcfg).toBeUndefined()
      expect(h.selfInfo()?.trim).toBeUndefined()
      expect(h.observer.last('profile')?.player.vcfg).toBeUndefined()
      expect(h.observer.last('profile')?.player.trim).toBeUndefined()
      expect(h.observer.last('profile')?.player.skin).toBeUndefined()
    } finally {
      h.net.setName('')
      h.net.dispose()
    }
  })

  it('sends a skin-only change once even when paint and trim match the held profile', () => {
    vi.useFakeTimers()
    const paint = { body: '#112233', accent: '#445566', trim: '#334455' }
    const h = makeRoomHarness({ colors: { ...paint, skin: '#21bfad' } })
    try {
      h.net.conn.open()
      h.sockets[0].openOnRoom()
      expect(h.selfInfo()?.skin).toBe('#21bfad')
      expect(h.sockets[0].sentProfiles()).toHaveLength(0)
      h.sockets[0].drop()
      h.net.setProfile({ colors: { ...paint, skin: '#f0b429' } })
      vi.advanceTimersByTime(500)
      h.sockets[1].openOnRoom()
      expect(h.sockets[1].sentProfiles()).toHaveLength(1)
      expect(h.observer.last('profile')?.player).toMatchObject({
        colors: [paint.body, paint.accent], trim: paint.trim, skin: '#f0b429',
      })
      h.sockets[1].drop()
      vi.advanceTimersByTime(500)
      h.sockets[2].openOnRoom()
      expect(h.sockets[2].sentProfiles()).toHaveLength(0)
    } finally {
      h.net.dispose()
    }
  })

  it('recovers an offline rename and the selected build and colours on reload into a held public world', () => {
    vi.useFakeTimers()
    const h = makeRoomHarness({ room: 'public-alpine#1025~3dc0856d-e59d-4239-83c5-db296a418104' })
    let reloaded: NetClient | undefined
    try {
      h.net.setName('Ann')
      h.net.conn.open()
      h.sockets[0].openOnRoom()
      const id = h.selfInfo()!.id
      h.sockets[0].drop()
      const choice = {
        kind: 'cyber' as const, config: 1,
        colors: { body: '#aa2233', accent: '#11cc88', trim: '#f0b429', skin: '#21bfad' },
      }
      h.net.setProfile(choice)
      h.net.setName('Nova')
      window.dispatchEvent(new Event('pagehide'))
      h.net.dispose()
      h.advance(5_000)
      reloaded = h.createClient(choice)
      reloaded.setName('Nova')
      reloaded.conn.open()
      const socket = h.sockets.at(-1)!
      socket.openOnRoom()
      expect(socket.sentProfiles()).toHaveLength(1)
      const expected = { id, name: 'Nova', kind: 'cyber', vcfg: 1, colors: ['#aa2233', '#11cc88'], trim: '#f0b429', skin: '#21bfad' }
      expect(h.selfInfo(reloaded)).toMatchObject(expected)
      expect(h.observer.last('profile')?.player).toMatchObject(expected)
    } finally {
      reloaded?.setName('')
      reloaded?.dispose()
    }
  })

  // #1443: three busy answers, about a second of a deploy, took the driver off the planet for good.
  it('stays with a made planet through any number of busy answers and another room\'s welcome', () => {
    vi.useFakeTimers()
    const address = 'public-alpine#1025~3dc0856d-e59d-4239-83c5-db296a418104'
    const h = makeRoomHarness({ room: address })
    try {
      h.net.conn.open()
      h.sockets[0].openOnRoom()
      const id = h.selfInfo()!.id
      h.sockets[0].drop()
      const next = () => { vi.advanceTimersByTime(5_000); return h.sockets.at(-1)! }
      for (let i = 0; i < 6; i++) {
        const socket = next()
        socket.onopen?.()
        socket.peer.close(CLOSE_BUSY, 'busy')
      }
      const astray = next()
      astray.onopen?.()
      astray.deliver(JSON.stringify({ type: 'welcome', room: 'public-alpine-1025-3dc0856d-e59d', params: {} }))
      expect(h.sockets).toHaveLength(8)
      expect(h.net.joinStatus).toBe('')
      next().openOnRoom()
      expect(h.net.connected).toBe(true)
      expect(h.net.room).toBe(address)
      expect(h.selfInfo()!.id).toBe(id)
    } finally {
      h.net.dispose()
    }
  })

  it('re-announces vehicle, colour and name changes made after hello is sent while awaiting welcome', () => {
    const h = makeRoomHarness({ holdMessages: true })
    try {
      h.net.setName('Ann')
      h.net.conn.open()
      h.sockets[0].openOnRoom()
      // Hello left the socket, welcome has not arrived yet.
      expect(h.net.connected).toBe(false)

      h.net.setProfile({ kind: 'jet', colors: { body: '#336699', accent: '#eedd88', skin: '#997755' } })
      h.net.setName('Nova')

      // Welcome arrives carrying the pre-change hello values; client immediately syncs the changes.
      h.setHoldServer(false)
      h.sockets[0].flushServer()

      expect(h.selfInfo()).toMatchObject({
        name: 'Nova',
        kind: 'jet',
        colors: ['#336699', '#eedd88'],
      })
      expect(h.observer.last('profile')?.player).toMatchObject({
        name: 'Nova',
        kind: 'jet',
        colors: ['#336699', '#eedd88'],
        skin: '#997755',
      })
    } finally {
      h.net.setName('')
      h.net.dispose()
    }
  })

  // Bug caught (#542): after a deploy everybody reconnects to a new room, and the first one back was taken for whoever started the world.
  it('says on the way back whether the room it lost had this player down as who started its world', () => {
    vi.useFakeTimers()
    const h = makeRoomHarness()
    const back = () => {
      h.sockets.at(-1)!.drop(1006)
      h.advance(2_000)
      vi.advanceTimersByTime(500)
      h.sockets.at(-1)!.openOnRoom()
    }
    const said = () => (JSON.parse(h.sockets.at(-1)!.sent.find((m): m is string => typeof m === 'string')!) as { startedWorld?: boolean }).startedWorld
    try {
      h.net.conn.open()
      h.sockets[0].openOnRoom()
      expect(said()).toBeUndefined()
      back()
      expect(said()).toBe(false)
      // Whoever started it goes home with nothing built, so it is this player's now.
      h.room.disconnect(h.observer)
      back()
      expect(said()).toBe(true)
    } finally {
      h.net.dispose()
    }
  })

  it('sends no redundant profile on clean rejoin, on startup deduplicated name, and preserves server rename on reload', () => {
    vi.useFakeTimers()
    const h = makeRoomHarness()
    let reloaded: NetClient | undefined
    try {
      // Name collides with Observer so the room deduplicates it to "Observer 2" on first hello.
      h.net.setName('Observer')
      h.net.conn.open()
      h.sockets[0].openOnRoom()
      expect(h.selfInfo()?.name).toBe('Observer 2')
      expect(h.sockets[0].sentProfiles()).toHaveLength(0)

      // Rename while connected to Pippo, then drop without changing anything offline.
      h.advance(RENAME_INTERVAL_MS + 100)
      h.net.setName('Pippo')
      expect(h.selfInfo()?.name).toBe('Pippo')
      h.sockets[0].drop(1006)
      h.advance(2_000)
      vi.advanceTimersByTime(500)
      const cleanRejoin = h.sockets.at(-1)!
      cleanRejoin.openOnRoom()
      expect(h.selfInfo()?.name).toBe('Pippo')
      expect(cleanRejoin.sentProfiles()).toHaveLength(0)

      // Simulate a page reload within the held window: a fresh NetClient seeds an old startup name
      // ("Ann") before connecting, and chooses a different vehicle ("jet").
      // Server keeps the in-room name "Pippo" (rename.test.ts invariant) while taking the new vehicle.
      cleanRejoin.drop(1006)
      h.net.dispose()
      reloaded = h.createClient({ kind: 'jet', colors: { body: '#224466', accent: '#88aaee' } })
      reloaded.setName('Ann')
      reloaded.conn.open()
      const reloadSocket = h.sockets.at(-1)!
      reloadSocket.openOnRoom()
      expect(h.selfInfo(reloaded)).toMatchObject({
        name: 'Pippo',
        kind: 'jet',
        colors: ['#224466', '#88aaee'],
      })
      expect(h.observer.last('profile')?.player).toMatchObject({
        name: 'Pippo',
        kind: 'jet',
        colors: ['#224466', '#88aaee'],
      })
    } finally {
      reloaded?.setName('')
      reloaded?.dispose()
      h.net.setName('')
      h.net.dispose()
    }
  })

  it('clears pending offline rename and location toggle across switchRoom so they do not bleed into the next room', () => {
    const h = makeRoomHarness()
    try {
      h.net.setName('Ann')
      h.net.conn.open()
      h.sockets[0].openOnRoom()
      expect(h.selfInfo()?.name).toBe('Ann')

      // Drop and queue an offline rename, then switch to another room where hello carries the new name.
      h.sockets[0].drop(1006)
      h.net.setName('Observer')
      h.net.setShareLocation(false)
      h.net.switchRoom('public-volcanic')
      const nextSocket = h.sockets.at(-1)!
      nextSocket.openOnRoom()
      // Hello on the new room already carried the name (deduplicated to Observer 2) and shareLocation; no extra profile message is sent.
      expect(h.selfInfo()?.name).toBe('Observer 2')
      expect(nextSocket.sentProfiles()).toHaveLength(0)
    } finally {
      h.net.setName('')
      h.net.dispose()
    }
  })
})
