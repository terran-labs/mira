/**
 * Dark-gated player report flow (#249 Part 2):
 * - Capability gating (`welcome.canReport` absent without binding, `true` with binding)
 * - Strict CR/LF/control-char header injection stripping + RFC 2047 Subject encoding
 * - Self, bot, missing-target, and malformed-reason rejection
 * - Per-sender and per-room rate limits (checked before consuming either bucket)
 * - Privacy: email carries only display names, room, UTC time, and reason (no chat transcript or PII)
 * - Graceful failure when `send()` throws or binding is absent (zero room crash, non-leaky error)
 * - RoomDO integration with optional `PLAYER_REPORT_EMAIL` binding
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'

const emailMockState = vi.hoisted(() => ({ available: true }))

class MockEmailMessage {
  constructor(public readonly from: string, public readonly to: string, public readonly raw: string) {}
}

vi.mock('cloudflare:email', () => ({
  get EmailMessage() {
    return emailMockState.available ? MockEmailMessage : undefined
  },
}))

import { type Peer, Room } from '../../server/room'
import {
  buildReportMime, createReportSender, REPORT_ROOM_BURST, REPORT_ROOM_REFILL_S,
  REPORT_SENDER_BURST, REPORT_SENDER_REFILL_S, type PlayerReportPayload, type SendEmailBinding,
} from '../../server/report'
import { RoomDO } from '../../server/worker'
import { NetClient } from '../../src/net'
import { BOT_ID_BASE, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { cleanReportReason, cleanReportText, MAX_REPORT_NOTE_LENGTH, REPORT_ADDRESS } from '../../shared/report'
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
function makeRoom(reportPlayer: ((payload: PlayerReportPayload) => Promise<void>) | null = null, tracked?: Promise<unknown>[]) {
  return new Room('canyon-run', {
    now: () => clock,
    reportPlayer,
    track: tracked ? (p => { tracked.push(p) }) : undefined,
  })
}

function join(room: Room, name: string, extra: Record<string, unknown> = {}): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params: {}, ...extra }))
  return { peer, id: peer.last('welcome')!.id }
}

const send = (room: Room, peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))
const flush = async (tracked: Promise<unknown>[]) => {
  await Promise.allSettled(tracked)
  tracked.length = 0
}

beforeEach(() => {
  clock = Date.UTC(2026, 11, 13, 12, 0, 0)
  emailMockState.available = true
})

afterEach(() => {
  emailMockState.available = true
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('player report sanitization & RFC 5322 formatting (#249)', () => {
  it('strips CR, LF, NUL, control chars, Unicode line separators and bidi overrides to prevent header injection', () => {
    const hostile = 'Bad\r\nBcc: evil@attacker.test\nX-Injected: 1\u0000\u2028\u2029\u202e\u200bname'
    const cleaned = cleanReportText(hostile, 96)
    expect(cleaned).not.toMatch(/[\r\n\u0000-\u001f\u007f-\u009f\u2028\u2029\u202e\u200b]/)
    expect(cleaned).toBe('Bad Bcc: evil@attacker.test X-Injected: 1 name')

    const mime = buildReportMime({
      reporterName: 'Alice\r\nCc: spy@evil.test',
      reportedName: 'Bob\nBcc: other@evil.test',
      room: 'lobby\r\nReply-To: phish@evil.test',
      atMs: Date.UTC(2026, 11, 13, 12, 34, 56),
      reason: 'Abusive chat:\r\nSubject: Hijacked\r\n\r\nFake body',
    })
    expect(mime.from).toBe(REPORT_ADDRESS)
    expect(mime.to).toBe(REPORT_ADDRESS)

    const [headerBlock, ...bodyParts] = mime.raw.split('\r\n\r\n')
    const bodyBlock = bodyParts.join('\r\n\r\n')
    const headerNames = headerBlock.split('\r\n').map(line => line.split(':')[0])
    expect(headerNames).toEqual([
      'From', 'To', 'Subject', 'Date', 'Message-ID',
      'MIME-Version', 'Content-Type', 'Content-Transfer-Encoding', 'Auto-Submitted',
    ])
    expect(headerBlock).not.toMatch(/^(Bcc|Cc|Reply-To):/im)
    expect(bodyBlock).toContain('Reported player: Bob Bcc: other@evil.test')
    expect(bodyBlock).toContain('Reported by: Alice Cc: spy@evil.test')
    expect(bodyBlock).toContain('Room: lobby Reply-To: phish@evil.test')
    expect(bodyBlock).toContain('Time (UTC): 2026-12-13T12:34:56.000Z')
    expect(bodyBlock).toContain('Reason: Abusive chat: Subject: Hijacked Fake body')
  })

  it('RFC 2047 encodes non-ASCII subjects cleanly without raw non-ASCII header bytes', () => {
    const mime = buildReportMime({
      reporterName: 'René',
      reportedName: 'ドライバー🚗',
      room: 'café-world',
      atMs: clock,
      reason: 'Abusive name',
    })
    const subjectLine = mime.raw.split('\r\n\r\n')[0].split('\r\n').find(l => l.startsWith('Subject: '))!
    expect(subjectLine).toContain('=?UTF-8?B?')
    // Header section must remain strictly printable ASCII.
    expect(/^[\x20-\x7e\r\n]+$/.test(mime.raw.split('\r\n\r\n')[0])).toBe(true)
  })

  it('encodes ASCII subjects containing RFC 2047 lookalike sequences (=?) instead of passing them raw', () => {
    const mime = buildReportMime({
      reporterName: 'Alice',
      reportedName: '=?UTF-8?B?U1BPT0Y=?=',
      room: 'lobby',
      atMs: clock,
      reason: 'Abusive name',
    })
    const subjectLine = mime.raw.split('\r\n\r\n')[0].split('\r\n').find(l => l.startsWith('Subject: '))!
    expect(subjectLine.startsWith('Subject: =?UTF-8?B?')).toBe(true)
    expect(subjectLine).not.toContain('U1BPT0Y=')
  })

  it('clamps out-of-range atMs values safely instead of throwing RangeError on Date formatting', () => {
    const mime = buildReportMime({
      reporterName: 'Alice',
      reportedName: 'Bob',
      room: 'lobby',
      atMs: 1e20,
      reason: 'Abusive chat',
    })
    expect(mime.raw).toMatch(/Message-ID: <report-\d+-[0-9a-f]{12}@mira\.cc>/)
    expect(mime.raw).toMatch(/Time \(UTC\): \d{4}-\d{2}-\d{2}T/)
  })

  it('validates preset reasons and bounds optional notes', () => {
    expect(cleanReportReason('unknown')).toBeNull()
    expect(cleanReportReason(123)).toBeNull()
    expect(cleanReportReason('chat', 42)).toBeNull()
    expect(cleanReportReason('chat', 'x'.repeat(MAX_REPORT_NOTE_LENGTH * 8 + 1))).toBeNull()
    const ok = cleanReportReason('grief', '  blocking\r\nspawn  ')
    expect(ok).toEqual({
      id: 'grief',
      label: 'Harassment or griefing',
      note: 'blocking spawn',
      summary: 'Harassment or griefing: blocking spawn',
    })
    const bounded = cleanReportReason('other', 'a'.repeat(MAX_REPORT_NOTE_LENGTH + 50))
    expect(bounded!.note.length).toBe(MAX_REPORT_NOTE_LENGTH)
  })
})

describe('room capability gating, validation, rate limits and privacy (#249)', () => {
  it('omits canReport from welcome and answers unavailable when no email binding is wired', () => {
    const room = makeRoom(null)
    const a = join(room, 'Alice')
    const b = join(room, 'Bob')
    expect(a.peer.last('welcome')!.canReport).toBeUndefined()
    send(room, a.peer, { type: 'report', id: b.id, reason: 'chat' })
    expect(a.peer.last('report-result')).toEqual({ type: 'report-result', id: b.id, ok: false, status: 'unavailable' })
  })

  it('advertises canReport: true when wired and delivers only display names, room, UTC time and reason (no chat or PII)', async () => {
    const sent: unknown[] = []
    const binding: SendEmailBinding = { send: async (msg) => { sent.push(msg) } }
    const tracked: Promise<unknown>[] = []
    const room = makeRoom(createReportSender(binding), tracked)
    const a = join(room, 'Alice', { aid: 'anon-reporter-secret', resume: 'resume-secret-a', deviceLabel: 'Mac', shareLocation: true })
    const bPeer = new FakePeer()
    room.connect(bPeer)
    room.setGeo(bPeer, { country: 'US', continent: 'NA', channel: 'beta', region: 'Texas', regionCode: 'TX' })
    room.receive(bPeer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Bob', params: {}, aid: 'anon-target-secret', resume: 'resume-secret-b', deviceLabel: 'iPhone', shareLocation: true }))
    const b = { peer: bPeer, id: bPeer.last('welcome')!.id }

    expect(a.peer.last('welcome')!.canReport).toBe(true)

    // Chat happens in the room before reporting; the report email must never include it.
    send(room, b.peer, { type: 'chat', text: 'PRIVATE_CHAT_TRANSCRIPT_LINE_42' })
    send(room, a.peer, { type: 'report', id: b.id, reason: 'chat', note: 'Repeated spamming' })
    await flush(tracked)

    expect(a.peer.last('report-result')).toEqual({ type: 'report-result', id: b.id, ok: true, status: 'sent' })
    expect(b.peer.all('report-result')).toHaveLength(0)
    expect(sent).toHaveLength(1)
    const msg = sent[0] as { from: string; to: string; raw: string }
    expect(msg.from).toBe(REPORT_ADDRESS)
    expect(msg.to).toBe(REPORT_ADDRESS)
    expect(msg.raw).toContain('Reported player: Bob')
    expect(msg.raw).toContain('Reported by: Alice')
    expect(msg.raw).toContain('Room: canyon-run')
    expect(msg.raw).toContain(`Time (UTC): ${new Date(clock).toISOString()}`)
    expect(msg.raw).toContain('Reason: Abusive chat: Repeated spamming')
    expect(msg.raw).not.toContain('PRIVATE_CHAT_TRANSCRIPT_LINE_42')
    expect(msg.raw).not.toContain('anon-reporter-secret')
    expect(msg.raw).not.toContain('anon-target-secret')
    expect(msg.raw).not.toContain('resume-secret-a')
    expect(msg.raw).not.toContain('resume-secret-b')
    expect(msg.raw).not.toContain('Texas')
    expect(msg.raw).not.toContain('iPhone')
  })

  it('rejects self, missing target, bots, and malformed reasons without calling sender or burning rate budget', async () => {
    const calls: PlayerReportPayload[] = []
    const tracked: Promise<unknown>[] = []
    const room = makeRoom(async p => { calls.push(p) }, tracked)
    const a = join(room, 'Alice')
    const b = join(room, 'Bob')
    send(room, a.peer, { type: 'bot', id: BOT_ID_BASE, kind: 'buggy' })

    send(room, a.peer, { type: 'report', id: a.id, reason: 'name' })
    expect(a.peer.last('report-result')).toEqual({ type: 'report-result', id: a.id, ok: false, status: 'invalid' })

    send(room, a.peer, { type: 'report', id: 999, reason: 'name' })
    expect(a.peer.last('report-result')).toEqual({ type: 'report-result', id: 999, ok: false, status: 'invalid' })

    send(room, a.peer, { type: 'report', id: BOT_ID_BASE, reason: 'grief' })
    expect(a.peer.last('report-result')).toEqual({ type: 'report-result', id: BOT_ID_BASE, ok: false, status: 'invalid' })

    send(room, a.peer, { type: 'report', id: b.id, reason: 'not-a-reason' })
    expect(a.peer.last('report-result')).toEqual({ type: 'report-result', id: b.id, ok: false, status: 'invalid' })

    expect(calls).toHaveLength(0)

    // Rate budget must still be completely full after rejected invalid attempts.
    for (let i = 0; i < REPORT_SENDER_BURST; i++) {
      send(room, a.peer, { type: 'report', id: b.id, reason: 'name' })
    }
    await flush(tracked)
    expect(calls).toHaveLength(REPORT_SENDER_BURST)
  })

  it('enforces per-sender and per-room rate limits without cross-draining buckets', async () => {
    const calls: PlayerReportPayload[] = []
    const tracked: Promise<unknown>[] = []
    const room = makeRoom(async p => { calls.push(p) }, tracked)
    const target = join(room, 'Target')
    const s1 = join(room, 'Sender1', { aid: 'aid-1' })

    // Exhaust s1's sender bucket.
    for (let i = 0; i < REPORT_SENDER_BURST; i++) {
      send(room, s1.peer, { type: 'report', id: target.id, reason: 'grief' })
    }
    await flush(tracked)
    send(room, s1.peer, { type: 'report', id: target.id, reason: 'grief' })
    await flush(tracked)
    const rate1 = s1.peer.last('report-result')!
    expect(rate1.ok).toBe(false)
    expect(rate1.status).toBe('rate')
    expect(rate1.wait).toBeGreaterThan(0)
    expect(calls).toHaveLength(REPORT_SENDER_BURST)

    // Exhaust the remaining room bucket using distinct senders.
    const remaining = REPORT_ROOM_BURST - REPORT_SENDER_BURST
    for (let i = 0; i < remaining; i++) {
      const s = join(room, `Other${i}`, { aid: `aid-other-${i}` })
      send(room, s.peer, { type: 'report', id: target.id, reason: 'chat' })
    }
    await flush(tracked)
    expect(calls).toHaveLength(REPORT_ROOM_BURST)

    // A fresh sender now hits the room limit, and must NOT lose its own sender token.
    const fresh = join(room, 'Fresh', { aid: 'aid-fresh' })
    send(room, fresh.peer, { type: 'report', id: target.id, reason: 'voice' })
    expect(fresh.peer.last('report-result')?.status).toBe('rate')

    // After room refills by 1 token, fresh still has its full sender burst available (1 accepted immediately).
    clock += REPORT_ROOM_REFILL_S * 1000
    send(room, fresh.peer, { type: 'report', id: target.id, reason: 'voice' })
    await flush(tracked)
    expect(fresh.peer.last('report-result')).toEqual({ type: 'report-result', id: target.id, ok: true, status: 'sent' })

    // After sender refill time (keeping target and s1 alive across SILENT_MS), s1 can report again too.
    for (let step = 0; step < 3; step++) {
      clock += (REPORT_SENDER_REFILL_S * 1000) / 3
      send(room, target.peer, { type: 'ping', t: step + 1 })
      send(room, s1.peer, { type: 'ping', t: step + 1 })
    }
    send(room, s1.peer, { type: 'report', id: target.id, reason: 'name' })
    await flush(tracked)
    expect(s1.peer.last('report-result')).toEqual({ type: 'report-result', id: target.id, ok: true, status: 'sent' })
  })

  it('fails gracefully with non-leaky status when send() throws synchronously or rejects, keeping the room alive', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const tracked: Promise<unknown>[] = []
    let mode: 'reject' | 'throw' = 'reject'
    const room = makeRoom(() => {
      if (mode === 'throw') throw new Error('SECRET_SMTP_INTERNAL_DETAIL')
      return Promise.reject(new Error('SECRET_UPSTREAM_TOKEN'))
    }, tracked)
    const a = join(room, 'Alice')
    const b = join(room, 'Bob')

    send(room, a.peer, { type: 'report', id: b.id, reason: 'chat' })
    await flush(tracked)
    const res1 = a.peer.last('report-result')!
    expect(res1).toEqual({ type: 'report-result', id: b.id, ok: false, status: 'failed' })
    expect(JSON.stringify(res1)).not.toContain('SECRET_')

    mode = 'throw'
    send(room, a.peer, { type: 'report', id: b.id, reason: 'name' })
    await flush(tracked)
    const res2 = a.peer.last('report-result')!
    expect(res2).toEqual({ type: 'report-result', id: b.id, ok: false, status: 'failed' })
    expect(JSON.stringify(res2)).not.toContain('SECRET_')

    // Room continues operating normally.
    send(room, a.peer, { type: 'ping', t: 1 })
    expect(a.peer.last('pong')?.t).toBe(1)
  })

  it('fails cleanly without caching null when cloudflare:email EmailMessage is unavailable, and recovers once available', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.resetModules()
    emailMockState.available = false
    const freshReport = await import('../../server/report')
    const freshRoomMod = await import('../../server/room')

    const sent: unknown[] = []
    const tracked: Promise<unknown>[] = []
    const room = new freshRoomMod.Room('canyon-run', {
      now: () => clock,
      reportPlayer: freshReport.createReportSender({ send: async (m) => { sent.push(m) } }),
      track: p => { tracked.push(p) },
    })
    const a = new FakePeer()
    const b = new FakePeer()
    room.connect(a)
    room.receive(a, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Alice', params: {} }))
    room.connect(b)
    room.receive(b, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Bob', params: {} }))
    const bobId = b.last('welcome')!.id

    room.receive(a, JSON.stringify({ type: 'report', id: bobId, reason: 'name' }))
    await flush(tracked)
    expect(a.last('report-result')).toEqual({ type: 'report-result', id: bobId, ok: false, status: 'failed' })
    expect(sent).toHaveLength(0)

    // Once EmailMessage is available again, the next send succeeds (failure was never cached).
    emailMockState.available = true
    room.receive(a, JSON.stringify({ type: 'report', id: bobId, reason: 'name' }))
    await flush(tracked)
    expect(a.last('report-result')).toEqual({ type: 'report-result', id: bobId, ok: true, status: 'sent' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toBeInstanceOf(MockEmailMessage)
  })
})

describe('NetClient reportPlayer lifecycle on switchRoom() and dispose() (#249)', () => {
  function setupNetClient() {
    const sockets: Array<{
      url: string
      sent: (string | ArrayBufferView)[]
      readyState: number
      onopen: (() => void) | null
      onmessage: ((e: { data: string | ArrayBuffer }) => void) | null
      onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null
      close: ReturnType<typeof vi.fn>
      send: ReturnType<typeof vi.fn>
    }> = []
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
      constructor(public url: string) { sockets.push(this) }
    }
    vi.stubGlobal('WebSocket', MockWS)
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
    const docEl = { className: '', hidden: false, style: {}, ownerDocument: ownerDoc, setAttribute() {}, remove() {}, appendChild() {}, addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [] }
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, body: { ...docEl }, createElement: () => ({ ...docEl }) }))
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('location', new URL('https://beta.mira.cc/'))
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
    const net = new NetClient({
      game: fakeGame as never,
      terrain: fakeTerrain as never,
      player: fakeVehicle as never,
      bots: bots as never,
      room: 'public-volcanic',
      setStatus() {},
    })
    return { net, sockets }
  }

  function welcomeWithReport(ws: { onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null }, room: string, canReport: boolean) {
    ws.onopen?.()
    ws.onmessage?.({
      data: JSON.stringify({
        type: 'welcome', v: PROTOCOL_VERSION, id: 1, slot: 0, room,
        players: [
          { id: 1, name: 'Me', slot: 0, score: 0, kind: 'buggy', colors: ['#112233', '#ffffff'] },
          { id: 2, name: 'Bob', slot: 1, score: 0, kind: 'buggy', colors: ['#332211', '#ffffff'] },
        ],
        params: {}, game: { it: 0, scores: {}, host: 1, locked: false, mode: 2, koth: {} }, serverTime: 100,
        ...(canReport ? { canReport: true } : {}),
      }),
    })
  }

  it('clears pending report timers and resets roomCanReport in closeRoom() on switchRoom() and dispose()', async () => {
    vi.useFakeTimers()
    const { net, sockets } = setupNetClient()
    net.conn.open()
    welcomeWithReport(sockets[0], 'public-volcanic', true)
    expect(net.canReport).toBe(true)

    const inFlightSwitch = net.reportPlayer(2, 'chat', 'spam')
    const pendingMap = (net as unknown as { pendingReports: Map<number, unknown[]> }).pendingReports
    expect(pendingMap.size).toBe(1)

    // switchRoom() must settle in-flight report immediately, reset canReport, and clear the 15 s timer.
    net.switchRoom('public-alpine')
    expect(net.canReport).toBe(false)
    expect(pendingMap.size).toBe(0)
    await expect(inFlightSwitch).resolves.toEqual({ ok: false, status: 'failed' })

    // Re-welcome into Alpine with canReport, start another report, then dispose().
    welcomeWithReport(sockets[1], 'public-alpine', true)
    expect(net.canReport).toBe(true)
    const inFlightDispose = net.reportPlayer(2, 'grief')
    expect(pendingMap.size).toBe(1)

    net.dispose()
    expect(net.canReport).toBe(false)
    expect(pendingMap.size).toBe(0)
    await expect(inFlightDispose).resolves.toEqual({ ok: false, status: 'failed' })
    // Advancing past the 15 s report timeout leaves zero lingering timers or errors.
    vi.advanceTimersByTime(20_000)
  })
})

describe('RoomDO optional PLAYER_REPORT_EMAIL wiring (#249)', () => {
  function fakeEnv(email?: SendEmailBinding) {
    const sockets: FakeSocket[] = []
    const waited: Promise<unknown>[] = []
    class FakeSocket {
      attachment: unknown = null
      sent: ServerMessage[] = []
      serializeAttachment(v: unknown) { this.attachment = v }
      deserializeAttachment() { return this.attachment }
      send(data: string | Uint8Array) { if (typeof data === 'string') this.sent.push(JSON.parse(data)) }
      close() {}
    }
    vi.stubGlobal('WebSocketPair', class {
      0 = new FakeSocket()
      1 = new FakeSocket()
    })
    const RealResponse = globalThis.Response
    vi.stubGlobal('Response', class {
      status = 200
      webSocket?: unknown
      constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
        if (init?.status === 101) {
          this.status = 101
          this.webSocket = init.webSocket
          return this
        }
        return new RealResponse(body, init) as unknown as this
      }
      static json = RealResponse.json.bind(RealResponse)
    })
    const state = {
      storage: {
        get: async () => undefined,
        put: async () => {},
        delete: async () => true,
        deleteAll: async () => {},
        setAlarm: async () => {},
      },
      waitUntil: (p: Promise<unknown>) => { waited.push(p) },
      acceptWebSocket: (ws: FakeSocket) => { sockets.push(ws) },
      getWebSockets: () => sockets,
      blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn(),
    }
    const env = {
      ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
      ASSETS: { fetch: async () => new Response('ok') },
      ...(email ? { PLAYER_REPORT_EMAIL: email } : {}),
    }
    const doInst = new RoomDO(state as never, env as never)
    return { doInst, sockets, waited }
  }

  it('hides canReport when PLAYER_REPORT_EMAIL is absent and dispatches through waitUntil when bound', async () => {
    const off = fakeEnv(undefined)
    await off.doInst.fetch(new Request('https://beta.mira.cc/ws?room=alpha'))
    off.doInst.webSocketMessage(off.sockets[0] as never, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Solo', params: {} }))
    const offWelcome = off.sockets[0].sent.find(m => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>
    expect(offWelcome.canReport).toBeUndefined()

    const dispatched: unknown[] = []
    const on = fakeEnv({ send: async (m) => { dispatched.push(m) } })
    await on.doInst.fetch(new Request('https://beta.mira.cc/ws?room=alpha'))
    await on.doInst.fetch(new Request('https://beta.mira.cc/ws?room=alpha'))
    on.doInst.webSocketMessage(on.sockets[0] as never, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Alice', params: {} }))
    on.doInst.webSocketMessage(on.sockets[1] as never, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name: 'Bob', params: {} }))
    const aliceWelcome = on.sockets[0].sent.find(m => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>
    const bobWelcome = on.sockets[1].sent.find(m => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>
    expect(aliceWelcome.canReport).toBe(true)

    on.doInst.webSocketMessage(on.sockets[0] as never, JSON.stringify({ type: 'report', id: bobWelcome.id, reason: 'name', note: 'Offensive handle' }))
    await Promise.allSettled(on.waited)
    expect(dispatched).toHaveLength(1)
    const mail = dispatched[0] as { from: string; to: string; raw: string }
    expect(mail.from).toBe(REPORT_ADDRESS)
    expect(mail.to).toBe(REPORT_ADDRESS)
    expect(mail.raw).toContain('Reported player: Bob')
    expect(mail.raw).toContain('Reported by: Alice')
    expect(mail.raw).toContain('Room: alpha')
    expect(mail.raw).toContain('Reason: Abusive name: Offensive handle')
    const result = on.sockets[0].sent.find(m => m.type === 'report-result')
    expect(result).toEqual({ type: 'report-result', id: bobWelcome.id, ok: true, status: 'sent' })
  })
})
