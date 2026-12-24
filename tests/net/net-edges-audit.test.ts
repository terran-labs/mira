import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Object3D } from 'three/webgpu'
import { Connection, closePreconnectedSocket, preconnectRoomSocket } from '../../src/net/Connection'
import { PausedHeartbeat } from '../../src/net/PausedHeartbeat'
import { RemoteArrivals, type ParkableVehicle } from '../../src/net/arrivals'
import { BotRamReporter } from '../../src/net/botRams'
import { botGameOptions, hillHold } from '../../src/net/bots'
import { colliderReach } from '../../src/net/ramContacts'
import { ChatChannel } from '../../src/net/chat'
import { installPerfReporting, reportEvent, resetPerfReport, setReportTransport } from '../../src/net/analytics'
import { perfFacts } from '../../src/net/deviceFacts'
import { MOVE_KEY, onRefused, takeMove } from '../../src/net/parallel'

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  readyState = 0
  binaryType = ''
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  onerror: (() => void) | null = null
  throwOnSend = false
  throwOnClose = false
  constructor(readonly url: string) { createdSockets.push(this) }
  send(): void { if (this.throwOnSend) throw new Error('send failed') }
  close(): void { this.readyState = 2; if (this.throwOnClose) throw new Error('close failed') }
  accept(): void { this.readyState = 1; this.onopen?.() }
}

let createdSockets: FakeSocket[] = []

describe('src/net connection, heartbeat, arrivals, rams, chat, analytics & parallel edges audit', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    createdSockets = []
  })
  afterEach(() => {
    closePreconnectedSocket()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('Connection bounds preconnect buffer while preserving text frames and isolates send/close/url throws', () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    expect(preconnectRoomSocket('ws://fixture/ws?room=busy')).toBe(true)
    const pre = createdSockets[0]
    pre.readyState = FakeSocket.OPEN
    pre.onmessage?.({ data: '{"type":"welcome"}' })
    for (let i = 0; i < 600; i++) pre.onmessage?.({ data: new ArrayBuffer(4) })

    const texts: string[] = []
    let binaries = 0
    const conn = new Connection('ws://fixture/ws?room=busy')
    conn.onText = (t) => texts.push(t)
    conn.onBinary = () => binaries++
    conn.open()
    expect(texts).toEqual(['{"type":"welcome"}'])
    expect(binaries).toBeLessThanOrEqual(512)

    // Throwing send and close must not crash callers, and late callbacks on replaced sockets are ignored.
    pre.throwOnSend = true
    pre.throwOnClose = true
    expect(() => conn.send('ping')).not.toThrow()
    conn.reconnectSoon(Number.NaN)
    expect(Number.isFinite(conn.retryAt)).toBe(true)
    pre.onmessage?.({ data: 'stale' })
    expect(texts).toEqual(['{"type":"welcome"}'])
    expect(() => conn.close()).not.toThrow()

    // Throwing url() callback schedules a retry instead of throwing out of open().
    let tries = 0
    const failingUrl = new Connection(() => {
      if (tries++ === 0) throw new Error('url unavailable')
      return 'ws://fixture/ws?room=recovered'
    })
    expect(() => failingUrl.open()).not.toThrow()
    vi.advanceTimersByTime(500)
    expect(createdSockets[createdSockets.length - 1].url).toBe('ws://fixture/ws?room=recovered')
    failingUrl.close()
  })

  it('PausedHeartbeat stays stopped for good after stop() and guards non-finite interval', () => {
    const sent: number[] = []
    const hb = new PausedHeartbeat({ interval: Number.NaN, send: () => sent.push(Date.now()), resumed: () => {} })
    hb.setPaused(true)
    expect(sent).toHaveLength(1)
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(2)

    hb.stop()
    hb.setPaused(true)
    hb.visibility(true)
    vi.advanceTimersByTime(5000)
    expect(sent).toHaveLength(2)
    expect(hb.paused).toBe(false)
  })

  it('RemoteArrivals deduplicates re-admitted ids and ignores non-finite now/interval', async () => {
    const shown: ParkableVehicle[] = []
    let gap = Number.NaN
    const arrivals = new RemoteArrivals(v => shown.push(v), () => gap, () => Promise.resolve())
    const makeV = (): ParkableVehicle => ({ object: new Object3D(), setParked: vi.fn() })
    const v1 = makeV(), v2 = makeV(), v3 = makeV()

    arrivals.admit(10, v1, false)
    arrivals.admit(10, v2, false)
    arrivals.admit(11, v3, false)
    expect(arrivals.pending).toBe(2)
    await Promise.resolve()

    // Non-finite timestamp must not poison last into NaN.
    arrivals.update(Number.NaN)
    expect(shown).toHaveLength(0)

    gap = 2
    arrivals.update(1000)
    expect(shown).toEqual([v2])
    arrivals.update(1500)
    expect(shown).toEqual([v2])
    arrivals.update(3100)
    expect(shown).toEqual([v2, v3])
  })

  it('BotRamReporter ignores non-finite timestamps and never picks a NaN-speed bot over a finite-speed bot', () => {
    const reporter = new BotRamReporter(1)
    reporter.enabled = true
    expect(reporter.step(Number.NaN, [[1000, 'a', 10], [1001, 'b', 5]], () => true)).toEqual([])
    const hits = reporter.step(10, [[1000, 'a', 5], [1001, 'b', Number.NaN]], () => true)
    expect(hits).toEqual([{ bot: 1000, other: 1001 }])
  })

  it('hillHold wraps ring direction across +-1024 m seam and guards NaN; botGameOptions guards non-finite rates', () => {
    const ring = { x: 1000, z: 0, inner: 40, outer: 60 }
    // Near point at x = -1000 is +48 m across the 2048 m seam (to the +x side of the ring).
    const wrapped = hillHold(ring, { x: -1000, z: 0 }, 2048)
    expect(wrapped.x).toBeCloseTo(1050, 4)
    expect(wrapped.z).toBeCloseTo(0, 4)

    const fallback = hillHold(ring, { x: Number.NaN, z: Number.NaN }, 2048)
    expect(Number.isFinite(fallback.x + fallback.z + fallback.radius)).toBe(true)

    const gear = [{ id: 'bungee' as const, range: 50, cooldown: 5 }, { id: 'red' as const, range: 120, cooldown: 5 }]
    expect(botGameOptions('hill', gear, { fireRate: 6, grappleRate: Number.NaN, thunderShare: 0.5, lasers: true, jitter: Number.NaN })).toEqual([])
    const tag = botGameOptions('tag', gear, { fireRate: 6, grappleRate: 6, thunderShare: 0.5, lasers: true, jitter: Number.NaN })
    expect(tag.every(o => Number.isFinite(o.cooldown))).toBe(true)
  })

  it('colliderReach returns Infinity when convex/trimesh vertices are unavailable', () => {
    const fakeCollider = {
      translationWrtParent: () => ({ x: 0, y: 0, z: 0 }),
      shape: { type: 9 },
      vertices: () => undefined,
    } as unknown as Parameters<typeof colliderReach>[0]
    expect(colliderReach(fakeCollider)).toBe(Infinity)
  })

  it('ChatChannel clamps hostile rate-limit waits, drops non-finite sender ids, and stops timers on dispose', () => {
    let nowMs = 1000
    const sent: unknown[] = []
    const chat = new ChatChannel({
      selfId: () => 1,
      nameOf: id => `P${id}`,
      colorOf: () => '#fff',
      connected: () => true,
      send: m => sent.push(m),
    }, () => nowMs)

    chat.receive({ type: 'chat-refused', reason: 'rate', wait: Number.POSITIVE_INFINITY } as never)
    nowMs += 61_000
    expect(chat.send('back after clamped cooldown')).toBe(true)
    expect(sent).toHaveLength(1)

    const beforeLines = chat.lines.length
    chat.receive({ type: 'chat', from: Number.NaN, text: 'ghost' } as never)
    expect(chat.lines.length).toBe(beforeLines)

    chat.dispose()
    expect(chat.send('after dispose')).toBe(false)
    vi.advanceTimersByTime(10_000)
    expect(chat.lines.length).toBe(beforeLines)
  })

  it('analytics isolates throwing perf callbacks and sanitizes non-finite attempts and perfFacts', () => {
    const payloads: string[] = []
    setReportTransport(body => payloads.push(body))
    reportEvent('ws_fail', Number.NaN)
    expect(JSON.parse(payloads[0]).attempt).toBe(0)

    resetPerfReport()
    const docListeners = new Map<string, () => void>()
    const winListeners = new Map<string, () => void>()
    installPerfReporting(
      () => { throw new Error('snapshot broke') },
      () => { throw new Error('clock broke') },
      { visibilityState: 'hidden', addEventListener: (t: string, fn: () => void) => { docListeners.set(t, fn) } } as never,
      { addEventListener: (t: string, fn: () => void) => { winListeners.set(t, fn) } } as never,
    )
    expect(() => docListeners.get('visibilitychange')?.()).not.toThrow()
    expect(() => winListeners.get('pagehide')?.()).not.toThrow()

    const fakeGame = {
      renderer: undefined,
      quality: {
        getPerformanceSnapshot: () => ({
          quality: { level: 'high', auto: true },
          history: [{ p50Ms: 16, p95Ms: 20 }],
          longFrames: { over50: 0 },
        }),
      },
    } as unknown as Parameters<typeof perfFacts>[0]
    const pf = perfFacts(fakeGame, Number.NaN, Number.NaN)
    expect(pf).not.toBeNull()
    expect(pf!.start).toBe(0)
    expect(pf!.seconds).toBe(0)
  })

  it('parallel takeMove and onRefused reject tampered storage, NaN hops, and unsafe back URLs', () => {
    const map = new Map<string, string>()
    const store = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
      removeItem: (k: string) => { map.delete(k) },
    }
    // Far-future timestamp and negative hops must be rejected.
    map.set(MOVE_KEY, JSON.stringify({ reason: 'full', asked: 'alpine', hops: 1, at: 9_999_999 }))
    expect(takeMove(store, 1000)).toBeNull()
    map.set(MOVE_KEY, JSON.stringify({ reason: 'full', asked: 'alpine', hops: -5, at: 900 }))
    expect(takeMove(store, 1000)).toBeNull()
    map.set(MOVE_KEY, JSON.stringify({ reason: 'bogus', asked: 'alpine', hops: 1, at: 900 }))
    expect(takeMove(store, 1000)).toBeNull()

    // Unsafe javascript: back URL must not be followed by onRefused.
    const ref = onRefused({ reason: 'returning', asked: 'alpine', back: 'javascript:alert(1)', hops: Number.NaN, at: 900 }, 'alpine', 1000, () => 'p-0123456789abcdefghijkl')
    expect(ref.go).toBe('universe')
    if (ref.go === 'universe') expect(ref.move.hops).toBe(1)
  })
})
