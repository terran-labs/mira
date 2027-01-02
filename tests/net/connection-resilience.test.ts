/**
 * Reconnection must not depend on any handler succeeding.
 *
 * Bug: on a hosted check runner whose WebGPU instance had been dropped, a forced close left the
 * client "closed" with no retry for 30 s, so the room's hold expired and the player lost their
 * place. The disconnect handler (which disposes remote vehicles) threw inside ws.onclose, before
 * the retry was scheduled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Connection } from '../../src/net/Connection'

class Socket {
  static OPEN = 1
  readyState = 0
  binaryType = ''
  closed: { code?: number; reason?: string } | null = null
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  onerror: (() => void) | null = null
  sent: unknown[] = []
  constructor(readonly url: string) { sockets.push(this) }
  send(data: unknown): void { this.sent.push(data) }
  close(code?: number, reason?: string): void { this.closed = { code, reason }; this.readyState = 2 }
  /** The server accepted the connection. */
  accept(): void { this.readyState = 1; this.onopen?.() }
  /** The connection ended, as the browser reports it. */
  end(code = 4000, reason = 'closed'): void { this.readyState = 3; this.onclose?.({ code, reason, wasClean: true }) }
}
let sockets: Socket[]
const boom = () => { throw new Error('Instance dropped in popErrorScope') }

beforeEach(() => {
  vi.useFakeTimers()
  sockets = []
  vi.stubGlobal('WebSocket', Socket)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A connection whose first socket is open. */
function connected(): Connection {
  const c = new Connection('ws://fixture/ws?room=lobby')
  c.open()
  sockets[0].accept()
  return c
}
/** Sockets not yet closed by the connection or ended by the server. */
const live = () => sockets.filter((s) => !s.closed && s.readyState !== 3)

describe('a throwing handler never strands the connection', () => {
  it('a throwing close handler still schedules the retry, which reconnects', () => {
    const c = connected()
    c.onClose = boom
    sockets[0].end(4000)
    expect(c.state).toBe('closed')
    vi.advanceTimersByTime(500)
    expect(sockets).toHaveLength(2)
    sockets[1].accept()
    expect(c.state).toBe('open')
    expect(c.reconnects).toBe(1)
    // Reported once, with the error, not swallowed.
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(console.error).mock.calls[0])).toContain('Instance dropped')
  })

  it('a throwing open handler closes that socket and tries again, backing off', () => {
    const c = new Connection('ws://fixture/ws?room=lobby')
    c.onOpen = boom
    c.open()
    // Each failed open closes its socket; the waits before the next grow 500, 1000, 2000,
    // 4000 rather than looping at 500.
    for (const wait of [500, 1000, 2000, 4000]) {
      const s = sockets[sockets.length - 1]
      s.accept()
      // The hello was never sent: this socket is useless and is closed, not left open.
      expect(s.closed).not.toBeNull()
      s.end(s.closed!.code ?? 1000)
      const n = sockets.length
      vi.advanceTimersByTime(wait - 1)
      expect(sockets).toHaveLength(n)
      vi.advanceTimersByTime(1)
      expect(sockets).toHaveLength(n + 1)
    }
    expect(live()).toHaveLength(1)
    // Once the handler works, the connection opens and the backoff resets.
    c.onOpen = () => {}
    sockets[4].accept()
    expect(c.state).toBe('open')
    sockets[4].end()
    vi.advanceTimersByTime(500)
    expect(sockets).toHaveLength(6)
    expect(console.error).toHaveBeenCalledTimes(1)
  })

  it('a throwing message handler leaves the connection open and reports once, not per message', () => {
    const c = connected()
    c.onText = boom
    c.onBinary = boom
    for (let i = 0; i < 100; i++) {
      sockets[0].onmessage!({ data: 'text' })
      sockets[0].onmessage!({ data: new ArrayBuffer(8) })
    }
    expect(c.state).toBe('open')
    expect(sockets).toHaveLength(1)
    expect(console.error).toHaveBeenCalledTimes(2) // one per handler
    expect(c.handlerErrors).toEqual({ text: 100, binary: 100 })
    c.onText = vi.fn()
    sockets[0].onmessage!({ data: 'welcome' })
    expect(c.onText).toHaveBeenCalledWith('welcome')
  })

  it('a throwing connect attempt schedules the next one', () => {
    const c = connected()
    let fail = 2
    vi.stubGlobal('WebSocket', class extends Socket {
      constructor(url: string) {
        if (fail-- > 0) throw new Error('blocked')
        super(url)
      }
    })
    sockets[0].end()
    vi.advanceTimersByTime(500) // throws
    vi.advanceTimersByTime(1000) // throws
    expect(sockets).toHaveLength(1)
    vi.advanceTimersByTime(2000)
    expect(sockets).toHaveLength(2)
    sockets[1].accept()
    expect(c.state).toBe('open')
  })
})

describe('reconnection as before', () => {
  it('backs off 500, 1000, 2000, 4000, 5000 while the server is down, and resets on open', () => {
    const c = connected()
    sockets[0].end()
    const waits = [500, 1000, 2000, 4000, 5000, 5000]
    for (const wait of waits) {
      const n = sockets.length
      vi.advanceTimersByTime(wait - 1)
      expect(sockets).toHaveLength(n)
      vi.advanceTimersByTime(1)
      expect(sockets).toHaveLength(n + 1)
      sockets[n].end(1006) // refused: never opened
    }
    vi.advanceTimersByTime(5000)
    sockets[sockets.length - 1].accept()
    expect(c.state).toBe('open')
    sockets[sockets.length - 1].end()
    const n = sockets.length
    vi.advanceTimersByTime(500)
    expect(sockets).toHaveLength(n + 1)
  })

  it('never holds two sockets: opening again replaces the one in hand', () => {
    const c = connected()
    c.open()
    expect(sockets).toHaveLength(2)
    expect(live()).toHaveLength(1)
    expect(sockets[0].closed).not.toBeNull()
    // The replaced socket's late close neither reports nor schedules a second retry.
    c.onClose = vi.fn()
    sockets[0].end()
    vi.advanceTimersByTime(10_000)
    expect(c.onClose).not.toHaveBeenCalled()
    expect(sockets).toHaveLength(2)
  })

  it('a retry pending when the connection is opened again does not add a second socket', () => {
    const c = connected()
    sockets[0].end()
    c.open()
    vi.advanceTimersByTime(10_000)
    expect(sockets).toHaveLength(2)
    expect(live()).toHaveLength(1)
  })

  it('reconnects immediately on window online while waiting in backoff, resets backoff on open(), and detaches listener on close()', () => {
    const listeners = new Map<string, Set<() => void>>()
    const fakeWindow = {
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      },
    }
    vi.stubGlobal('window', fakeWindow)

    const c = connected()
    sockets[0].end(1006)
    // Back off to 4000 ms (500 -> 1000 -> 2000 -> 4000 pending).
    for (const wait of [500, 1000, 2000]) {
      vi.advanceTimersByTime(wait)
      sockets[sockets.length - 1].end(1006)
    }
    expect(sockets).toHaveLength(4)
    expect(listeners.get('online')?.size).toBe(1)

    // Browser regains connectivity: reconnect fires immediately instead of waiting 4000 ms.
    for (const fn of listeners.get('online') ?? []) fn()
    expect(sockets).toHaveLength(5)
    expect(live()).toHaveLength(1)

    // Deliberate close removes the online listener and resets backoff for the next fresh open().
    c.close()
    expect(listeners.get('online')?.size).toBe(0)
    for (const fn of listeners.get('online') ?? []) fn()
    expect(sockets).toHaveLength(5)

    // Re-opening starts with a fresh 500 ms backoff instead of inheriting the old 4000 ms wait.
    c.open()
    expect(sockets).toHaveLength(6)
    sockets[5].end(1006)
    vi.advanceTimersByTime(500)
    expect(sockets).toHaveLength(7)
    c.close()
    expect(listeners.get('online')?.size).toBe(0)
  })

  it('tries at once when a locked phone is unlocked, and again after half a second if that fails (#2028)', () => {
    const page = Object.assign(new EventTarget(), { hidden: false })
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', page)
    const show = (visible: boolean) => { page.hidden = !visible; page.dispatchEvent(new Event('visibilitychange')) }

    const c = connected()
    show(false)
    sockets[0].end(1006)
    for (const wait of [500, 1000, 2000, 4000, 5000]) {
      vi.advanceTimersByTime(wait)
      sockets[sockets.length - 1].end(1006)
    }
    expect(sockets).toHaveLength(6)

    // The phone's network may need a moment more, so this first try fails as well.
    show(true)
    expect(sockets).toHaveLength(7)
    sockets[6].end(1006)
    vi.advanceTimersByTime(500)
    expect(sockets).toHaveLength(8)
    sockets[7].accept()

    // A connection that works is left alone, and so is one that was closed on purpose.
    show(false)
    show(true)
    c.close()
    show(true)
    vi.advanceTimersByTime(10_000)
    expect(sockets).toHaveLength(8)
  })
})

describe('host migration and bot authority handoff hygiene', () => {
  it('cancels departing bot replicas before flipping bots.remote = false and applies host bot overrides on welcome and host takeover', async () => {
    const { NetClient } = await import('../../src/net')
    const { BOT_ID_BASE } = await import('../../shared/protocol')
    const order: string[] = []
    const cancelRemoteDeparture = vi.fn(() => order.push('cancel-departing'))
    const depVehicle = { dispose: vi.fn() }
    let isRemote = true
    const bots = {
      vehicles: [],
      get remote() { return isRemote },
      set remote(v: boolean) { isRemote = v; order.push(`remote:${v}`) },
      setBotTraits: vi.fn((idx: number, t: unknown) => order.push(`traits:${idx}:${JSON.stringify(t)}`)),
      applyBotKindOverride: vi.fn((idx: number, k: string) => order.push(`kind:${idx}:${k}`)),
      setPlayerCount: vi.fn(),
    }
    const net = Object.create(NetClient.prototype)
    const departing = new Map<number, { vehicle: unknown; finish: () => void }>()
    departing.set(BOT_ID_BASE, {
      vehicle: depVehicle,
      finish: () => { departing.delete(BOT_ID_BASE); order.push('finish-departing') },
    })
    Object.assign(net, {
      id: 2,
      conn: { state: 'open' },
      welcomed: true,
      localAfterFull: false,
      hostThroughDrop: false,
      wasHost: false,
      game: { host: 2, scores: {}, it: 0, locked: false, mode: 0, koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} } },
      players: new Map([[2, { id: 2, name: 'HostB', bot: false }]]),
      remotes: new Map(),
      departing,
      bots,
      botGear: new Map(),
      botKinds: new Map(),
      botTraits: new Map([[BOT_ID_BASE, { daring: 0.91 }]]),
      botKindOverrides: new Map([[BOT_ID_BASE, 'hovercraft']]),
      ctx: { cancelRemoteDeparture },
      event: vi.fn(),
    })

    net.updateBotRole()
    net.applyHostBotOverrides()

    expect(cancelRemoteDeparture).toHaveBeenCalledWith(depVehicle)
    expect(departing.size).toBe(0)
    expect(isRemote).toBe(false)
    expect(order).toEqual([
      'cancel-departing',
      'finish-departing',
      'remote:false',
      'traits:0:{"daring":0.91}',
      'kind:0:hovercraft',
    ])
    expect(net.botKinds.get(BOT_ID_BASE)).toBe('hovercraft')

    // Losing host via onGame immediately switches bots.remote = true without waiting for a render frame.
    net.onGame({
      type: 'game',
      event: 'host',
      actor: 3,
      game: { host: 3, scores: {}, it: 0, locked: false, mode: 0, koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} } },
    })
    expect(isRemote).toBe(true)
  })
})

describe('the game client on a lost connection', () => {
  async function client() {
    const { NetClient } = await import('../../src/net')
    const net = Object.create(NetClient.prototype)
    const removed: number[] = []
    Object.assign(net, {
      ctx: { onJoinStatus: vi.fn() }, conn: { state: 'closed', close: vi.fn() }, game: {},
      bots: { remote: true, vehicles: [] }, botKinds: new Map(), players: new Map([[1, {}]]), wasHost: false,
      remotes: new Map([[2, {}], [3, {}], [4, {}]]), welcomed: true, pingsSent: 5,
      clock: { reset: vi.fn() }, raceBridge: { disconnect: vi.fn() }, resetGear: vi.fn(), event: vi.fn(),
      // Disposing the first remote throws, as on a page whose GPU instance was dropped.
      removeRemote(id: number) { net.remotes.delete(id); removed.push(id); if (id === 2) boom() },
    })
    return { net, removed }
  }

  it('runs every cleanup step when one throws, then throws for the Connection to report', async () => {
    const { net, removed } = await client()
    expect(() => net.onDisconnect()).toThrow('Instance dropped')
    expect(removed).toEqual([2, 3, 4])
    expect(net.welcomed).toBe(false)
    expect(net.pingsSent).toBe(0)
    expect(net.event).toHaveBeenCalledWith('Disconnected, reconnecting')
  })

  it('still tells the player why when stopping after a throwing cleanup', async () => {
    const { net } = await client()
    expect(() => net.onReplaced()).toThrow('Instance dropped')
    expect(net.conn.close).toHaveBeenCalledOnce()
    expect(net.players.size).toBe(0)
    expect(net.ctx.onJoinStatus).toHaveBeenCalledWith('This game continued in another tab.')
  })
})
