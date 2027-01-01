import { afterEach, describe, expect, it, vi } from 'vitest'
import { Connection, closePreconnectedSocket, preconnectRoomSocket } from '../../src/net/Connection'
import { Room } from '../../server/room'
import { Shell } from '../../src/ui/Shell'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'
import { currentPlanet } from '../../src/world/planets'

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.CONNECTING
  binaryType = 'blob'
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  sent: unknown[] = []

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this)
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data })
  }

  send(data: unknown): void {
    this.sent.push(data)
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    this.closed = true
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code, reason, wasClean: true })
  }
}

afterEach(() => {
  closePreconnectedSocket()
  FakeWebSocket.instances = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('non-visual room WebSocket preconnect during galaxy descent (#151)', () => {
  it('adopts an already-open preconnected socket and flushes buffered text/binary frames in FIFO order', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const url = 'wss://beta.mira.cc/ws?room=archipelago&assign=1'
    expect(preconnectRoomSocket(url)).toBe(true)
    expect(FakeWebSocket.instances).toHaveLength(1)
    const ws = FakeWebSocket.instances[0]
    expect(ws.binaryType).toBe('arraybuffer')

    // Socket finishes handshake and buffers incoming frames during the galaxy dive.
    ws.emitOpen()
    const bin = new Uint8Array([1, 2, 3, 4]).buffer
    ws.emitMessage('{"type":"welcome","id":7}')
    ws.emitMessage(bin)
    ws.emitMessage('{"type":"roster","count":2}')

    // Connection.open() adopts the existing socket without creating a second WebSocket.
    const events: string[] = []
    const conn = new Connection(url)
    conn.onOpen = () => { events.push('open'); conn.send('{"type":"hello"}') }
    conn.onText = (text) => { events.push(`text:${text}`) }
    conn.onBinary = (buf) => { events.push(`bin:${buf.byteLength}`) }
    conn.open()

    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(conn.state).toBe('open')
    expect(ws.sent).toEqual(['{"type":"hello"}'])
    expect(events).toEqual([
      'open',
      'text:{"type":"welcome","id":7}',
      'bin:4',
      'text:{"type":"roster","count":2}',
    ])
    conn.close()
  })

  it('adopts an in-flight CONNECTING socket and closes stale sockets on URL mismatch or cancel', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const urlA = 'wss://beta.mira.cc/ws?room=archipelago&assign=1'
    const urlB = 'wss://beta.mira.cc/ws?room=desert&assign=1'

    // 1. In-flight CONNECTING adoption.
    expect(preconnectRoomSocket(urlA)).toBe(true)
    const ws1 = FakeWebSocket.instances[0]
    const conn1 = new Connection(urlA)
    const opened = vi.fn()
    conn1.onOpen = opened
    conn1.open()
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(opened).not.toHaveBeenCalled()
    ws1.emitOpen()
    expect(opened).toHaveBeenCalledOnce()
    conn1.close()

    // 2. URL mismatch closes the stale preconnected socket cleanly and opens a fresh one.
    expect(preconnectRoomSocket(urlA)).toBe(true)
    const wsStale = FakeWebSocket.instances[1]
    const conn2 = new Connection(urlB)
    conn2.open()
    expect(wsStale.closed).toBe(true)
    expect(FakeWebSocket.instances).toHaveLength(3)
    expect(FakeWebSocket.instances[2].url).toBe(urlB)
    conn2.close()

    // 3. Explicit cancel closes unadopted preconnected socket with zero leak.
    expect(preconnectRoomSocket(urlA)).toBe(true)
    const wsCancel = FakeWebSocket.instances[3]
    closePreconnectedSocket()
    expect(wsCancel.closed).toBe(true)
  })

  it('triggers onPreconnect only after Play, cancels on aborted dive, and rejoins once during revisit dive', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    vi.stubGlobal('document', { hidden: false, getElementById: () => null })
    const input = new EventTarget()
    vi.stubGlobal('addEventListener', input.addEventListener.bind(input))

    const makeShell = (descendResult: boolean) => {
      const galaxy = Object.assign(Object.create(Galaxy.prototype), {
        descend: vi.fn(async () => descendResult),
        setSurfaceWorld: vi.fn(),
        home: vi.fn(),
      })
      const release = vi.fn()
      const net = {
        room: 'public',
        connected: false,
        arrivalPlacementPending: true,
        joinStatus: '',
        returnToWorld: vi.fn(),
        leaveWorld: vi.fn(),
      }
      const shell = Object.assign(Object.create(Shell.prototype), {
        game: { holdDraws: false, prefetchEntryFleet: vi.fn() },
        ground: { staged: false, ready: true },
        overlay: Object.assign(new EventTarget(), { inert: false, style: { removeProperty: vi.fn() } }),
        audio: { holdLoadingAudio: vi.fn(() => release), cutLoadingFade: vi.fn() },
        element: { classList: { add: vi.fn(), remove: vi.fn() } },
        galaxy,
        abort: new AbortController(),
        descentPose: vi.fn(() => vi.fn()),
        warmEntryGraphics: vi.fn(async () => {}),
        releaseCursor: vi.fn(),
        closeMenu: vi.fn(),
        showHelp: vi.fn(),
        sessionNet: () => net,
        canSwitchPublicPlanet: () => false,
        onPreconnect: vi.fn(),
        onCancelPreconnect: vi.fn(),
      })
      return { shell, galaxy, net }
    }

    // (a) Before Play is called, onPreconnect has not fired.
    const first = makeShell(false)
    expect(first.shell.onPreconnect).not.toHaveBeenCalled()
    // Cancelled first-play dive fires onPreconnect then cleans up via onCancelPreconnect.
    const aborted = first.shell.descent('archipelago', vi.fn())
    await vi.runAllTimersAsync()
    await aborted
    expect(first.shell.onPreconnect).toHaveBeenCalledWith('archipelago', undefined)
    expect(first.shell.onCancelPreconnect).toHaveBeenCalledOnce()

    // (b) Revisit calls returnToWorld(true) ONCE during descent and still waits for connected && !arrivalPlacementPending.
    const revisit = makeShell(true)
    revisit.shell.started = true
    revisit.shell.leftWorld = true
    const planetId = currentPlanet().id
    const entering = revisit.shell.descent(planetId)
    expect(revisit.net.returnToWorld).toHaveBeenCalledTimes(1)
    expect(revisit.net.returnToWorld).toHaveBeenCalledWith(true)
    expect(revisit.shell.onPreconnect).not.toHaveBeenCalled()

    // Let descent reach waitForEntryWorld while still pending arrival placement.
    await vi.advanceTimersByTimeAsync(64)
    expect(revisit.shell.warmEntryGraphics).not.toHaveBeenCalled()
    expect(revisit.net.returnToWorld).toHaveBeenCalledTimes(1)

    // Once connected and arrival placement settles, waitForEntryWorld unblocks without re-calling returnToWorld.
    revisit.net.connected = true
    revisit.net.arrivalPlacementPending = false
    await vi.runAllTimersAsync()
    await entering
    expect(revisit.net.returnToWorld).toHaveBeenCalledTimes(1)
    expect(revisit.shell.warmEntryGraphics).toHaveBeenCalledOnce()

    // (c) Cancelled revisit dive calls leaveWorld() cleanly so no socket leaks in the lobby.
    const revisitCancel = makeShell(false)
    revisitCancel.shell.started = true
    revisitCancel.shell.leftWorld = true
    const cancelledRevisit = revisitCancel.shell.descent(planetId)
    await vi.runAllTimersAsync()
    await cancelledRevisit
    expect(revisitCancel.net.returnToWorld).toHaveBeenCalledTimes(1)
    expect(revisitCancel.net.leaveWorld).toHaveBeenCalledTimes(1)

    // (d) A tapped planet names the seed its landing sets; Play lands on the world in hand and names none.
    const other = planetId === 'desert' ? 'ice' : 'desert'
    for (const [setsWorld, seed] of [[undefined, 5512], [false, undefined]] as const) {
      const tapped = makeShell(false)
      tapped.shell.galaxyWorlds = [{ id: other, seed: 5512 }]
      const dive = tapped.shell.descent(other, vi.fn(), undefined, undefined, setsWorld)
      await vi.runAllTimersAsync()
      await dive
      expect(tapped.shell.onPreconnect).toHaveBeenCalledWith(other, seed)
    }
  })

  it('a refused early socket leaves the entry to open its own, as it did without one (#866)', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const url = 'wss://beta.mira.cc/ws?room=p-abc'
    preconnectRoomSocket(url)
    FakeWebSocket.instances[0].close(1006)
    const conn = new Connection(url)
    conn.open()
    expect(FakeWebSocket.instances).toHaveLength(2)
    expect(conn.state).toBe('connecting')
    conn.close()
  })

  it('a dive that is backed out of leaves nobody and nothing in the room (#866)', () => {
    const room = new Room('p-abc')
    const early = { send: vi.fn(), close: vi.fn() }
    room.connect(early)
    // Until it says hello the room tells it nothing, so nothing can arrive before the entry asks.
    room.tick()
    expect(early.send).not.toHaveBeenCalled()
    expect(room.playerCount).toBe(0)
    room.disconnect(early)
    expect(room.connectionCount).toBe(0)
    expect(room.heldCount).toBe(0)
  })
})
