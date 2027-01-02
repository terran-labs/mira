/**
 * A WebSocket that reconnects. Binary frames arrive as ArrayBuffer, text as string.
 */
import { longFrames } from '../core/longFrames'
import { releaseOf } from '../../shared/protocol'

/** The build's calendar version, from the bundler (vite.config.ts); absent on a development build. */
declare const __MIRA_BUILD__: string | undefined
export type ConnectionState = 'connecting' | 'open' | 'closed'

/** Close code for a socket this client gave up on because its open handler failed. */
const CLOSE_HANDLER_FAILED = 4010
/** Upper bound on frames buffered on a preconnected socket before Connection.open() adopts it. */
const MAX_PRECONNECT_BUFFERED = 512

type Handler = 'open' | 'text' | 'binary' | 'close' | 'failed'

interface PreconnectedEntry {
  readonly url: string
  readonly ws: WebSocket
  readonly buffered: (string | ArrayBuffer)[]
  closed: boolean
}

let preconnectedSocket: PreconnectedEntry | null = null

/**
 * Open a room WebSocket early (after Play is clicked, overlapping the galaxy dive) and buffer
 * any incoming frames in memory until `Connection.open()` adopts it under cover (#151).
 */
export function preconnectRoomSocket(url: string): boolean {
  closePreconnectedSocket()
  if (typeof WebSocket === 'undefined') return false
  let ws: WebSocket
  try {
    ws = new WebSocket(url)
  } catch {
    return false
  }
  ws.binaryType = 'arraybuffer'
  const entry: PreconnectedEntry = { url, ws, buffered: [], closed: false }
  preconnectedSocket = entry
  ws.onmessage = (e) => {
    if (preconnectedSocket !== entry || entry.closed) return
    const raw = e.data
    if (typeof raw !== 'string' && !(raw instanceof ArrayBuffer)) return
    if (entry.buffered.length >= MAX_PRECONNECT_BUFFERED) {
      // Drop the oldest binary snapshot first so welcome/config text frames survive a slow dive.
      const binIdx = entry.buffered.findIndex(item => item instanceof ArrayBuffer)
      if (binIdx >= 0) entry.buffered.splice(binIdx, 1)
      else if (raw instanceof ArrayBuffer) return
      else entry.buffered.shift()
    }
    entry.buffered.push(raw)
  }
  ws.onclose = () => {
    entry.closed = true
    entry.buffered.length = 0
    if (preconnectedSocket === entry) preconnectedSocket = null
  }
  ws.onerror = () => {}
  return true
}

/** Close and discard any unadopted preconnected room socket (cancel, abort, or test teardown). */
export function closePreconnectedSocket(): void {
  const entry = preconnectedSocket
  preconnectedSocket = null
  if (!entry || entry.closed) return
  entry.closed = true
  entry.buffered.length = 0
  entry.ws.onopen = null
  entry.ws.onmessage = null
  entry.ws.onclose = null
  entry.ws.onerror = null
  try { entry.ws.close() } catch { /* already closing */ }
}

function takePreconnectedSocket(url: string): PreconnectedEntry | null {
  const entry = preconnectedSocket
  if (!entry) return null
  preconnectedSocket = null
  if (entry.closed || entry.url !== url || (entry.ws.readyState !== WebSocket.CONNECTING && entry.ws.readyState !== WebSocket.OPEN)) {
    entry.closed = true
    entry.buffered.length = 0
    entry.ws.onopen = null
    entry.ws.onmessage = null
    entry.ws.onclose = null
    entry.ws.onerror = null
    try { entry.ws.close() } catch { /* already closing */ }
    return null
  }
  return entry
}

/**
 * Reconnection never depends on a handler succeeding: the retry is scheduled before the close
 * handler runs, and every handler runs guarded. A handler that throws is reported with
 * console.error the first time (with its stack) and counted after that, so a handler that
 * fails on every message does not flood the console. A page whose renderer had lost its GPU
 * once threw from the disconnect handler inside onclose, before the retry, and sat "closed"
 * until the room gave its place away.
 */
export class Connection {
  state: ConnectionState = 'closed'
  /** Seconds until the next attempt while closed, for the HUD. */
  retryAt = 0
  /** Opens after the first, so diagnostics can tell a dropped and recovered connection. */
  reconnects = 0
  /** The last few closes, newest last: what ended each socket, for diagnostics. */
  readonly closes: { code: number; reason: string; clean: boolean; wasOpen: boolean; at: number; openMs: number; rxMs: number; txMs: number }[] = []
  /** When the current socket opened, and last received or sent anything (performance.now()). */
  private openedAt = 0
  private lastRx = 0
  private lastTx = 0
  /** Handler failures by handler, for diagnostics; only the first of each is logged. */
  readonly handlerErrors: Partial<Record<Handler, number>> = {}
  private opened = false
  onOpen: () => void = () => {}
  onText: (text: string) => void = () => {}
  onBinary: (data: ArrayBuffer) => void = () => {}
  /** An open socket closed; the room's close code and reason, when it gave one. */
  onClose: (code?: number, reason?: string) => void = () => {}

  private ws: WebSocket | null = null
  private backoff = 500
  private timer: ReturnType<typeof setTimeout> | null = null
  /** retryAt can outlive a cancelled retry. Diagnostics need the actual timer state. */
  get retryPending(): boolean { return this.timer !== null }
  private stopped = false
  /** True when the browser reports offline and retries are paused until the window 'online' event. */
  waitingForOnline = false
  private listeningOnline = false
  private readonly onOnline = (): void => {
    if (this.stopped || this.state !== 'closed' || (!this.timer && !this.waitingForOnline)) return
    this.waitingForOnline = false
    this.backoff = 500
    this.connect()
  }
  /**
   * The page is in view again while a retry is pending: try now, and start over with short waits.
   * A locked phone cuts the page off from the network without saying it is offline, so the tries
   * made meanwhile failed and the wait has grown to five seconds (#2028).
   */
  private readonly onVisible = (): void => {
    if (!document.hidden && this.timer) this.onOnline()
  }
  /** Attempts in a row that closed before opening (analytics: ws_fail, ws_connect). */
  private failedInARow = 0
  /** An attempt closed before it opened; `inARow` counts since the last open. */
  onFailedAttempt: (inARow: number) => void = () => {}

  /** The address, or a function giving it afresh for each attempt (a reconnect may ask for a different public room). */
  constructor(readonly url: string | (() => string)) {}

  open(): void {
    this.stopped = false
    this.waitingForOnline = false
    this.backoff = 500
    this.attachOnline()
    this.connect()
  }

  close(): void {
    // Closing our own socket is rare and deliberate; say where from, for the drop diagnostics.
    if (this.ws) console.info('Mira: closing the room connection', new Error().stack?.split('\n').slice(2, 5).join(' | '))
    this.stopped = true
    this.waitingForOnline = false
    this.backoff = 500
    this.detachOnline()
    this.clearTimer()
    const ws = this.ws
    this.ws = null
    this.state = 'closed'
    if (ws) {
      try { ws.close() } catch { /* already closing */ }
    }
  }

  private attachOnline(): void {
    if (this.listeningOnline || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    window.addEventListener('online', this.onOnline)
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', this.onVisible)
    this.listeningOnline = true
  }

  private detachOnline(): void {
    if (!this.listeningOnline || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return
    window.removeEventListener('online', this.onOnline)
    if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', this.onVisible)
    this.listeningOnline = false
  }

  /**
   * Drop the active socket (if any) and schedule a fresh connection attempt after `delayMs`.
   * Used when an overflow or busy close asks for an immediate retry on another seat URL.
   */
  reconnectSoon(delayMs = 150): void {
    if (this.stopped) return
    this.clearTimer()
    const ws = this.ws
    this.ws = null
    if (ws) {
      try { ws.close() } catch { /* already closing */ }
    }
    this.state = 'closed'
    this.backoff = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 150
    this.scheduleRetry()
    this.backoff = 500
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(data)
        this.lastTx = performance.now()
      } catch { /* socket closing or dropped mid-send; onclose schedules retry */ }
    }
  }

  /** Record a handler throw (logged first time, counted thereafter). */
  private recordHandlerError(name: Handler, error: unknown): void {
    const n = (this.handlerErrors[name] ?? 0) + 1
    this.handlerErrors[name] = n
    if (n === 1) console.error(`Connection: the ${name} handler threw; the connection carries on.`, error)
  }

  /** Run a handler; a throw is reported (first time) and counted, never propagated. */
  private guard(name: Handler, fn: () => void): boolean {
    try {
      fn()
      return true
    } catch (error) {
      this.recordHandlerError(name, error)
      return false
    }
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private connect(): void {
    // One socket at a time: a retry still pending, or a socket still in hand, is replaced.
    this.clearTimer()
    const previous = this.ws
    this.ws = null
    if (previous) {
      console.info('Mira: replacing the room connection', new Error().stack?.split('\n').slice(2, 5).join(' | '))
      try { previous.close() } catch { /* already closing */ }
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.state = 'closed'
      this.retryAt = 0
      this.waitingForOnline = true
      this.failedInARow++
      this.guard('failed', () => this.onFailedAttempt(this.failedInARow))
      return
    }
    this.waitingForOnline = false
    this.state = 'connecting'
    let targetUrl: string
    try {
      targetUrl = typeof this.url === 'function' ? this.url() : this.url
    } catch {
      this.scheduleRetry()
      return
    }
    const adopted = takePreconnectedSocket(targetUrl)
    let ws: WebSocket
    if (adopted) {
      ws = adopted.ws
    } else {
      try {
        ws = new WebSocket(targetUrl)
      } catch {
        this.scheduleRetry()
        return
      }
      ws.binaryType = 'arraybuffer'
    }
    this.ws = ws
    const deliverMessage = (raw: unknown) => {
      if (this.ws !== ws || this.stopped) return
      this.lastRx = performance.now()
      if (typeof raw === 'string') {
        const start = longFrames.start()
        try { this.onText(raw) }
        catch (error) { this.recordHandlerError('text', error) }
        finally { longFrames.end('network.text', start) }
      } else if (raw instanceof ArrayBuffer) {
        const start = longFrames.start()
        try { this.onBinary(raw) }
        catch (error) { this.recordHandlerError('binary', error) }
        finally { longFrames.end('network.binary', start) }
      }
    }
    const handleOpen = () => {
      if (this.ws !== ws || this.stopped) return
      this.state = 'open'
      this.openedAt = this.lastRx = this.lastTx = performance.now()
      if (this.opened) this.reconnects++
      this.opened = true
      this.failedInARow = 0
      if (this.guard('open', () => this.onOpen())) {
        this.backoff = 500
        return true
      }
      // Without its hello this socket is no use: close it, and the close retries with the
      // backoff still growing, so a handler that keeps failing does not spin at 500 ms.
      try { ws.close(CLOSE_HANDLER_FAILED, 'open handler failed') } catch { /* closing */ }
      return false
    }
    ws.onopen = () => { handleOpen() }
    ws.onmessage = (e) => { deliverMessage(e.data) }
    ws.onclose = (e) => {
      if (this.ws !== ws) return
      this.ws = null
      const wasOpen = this.state === 'open'
      const now = performance.now(), since = (t: number) => wasOpen ? Math.round(now - t) : -1
      this.closes.push({ code: e.code, reason: e.reason, clean: e.wasClean, wasOpen, at: Math.round(now), openMs: since(this.openedAt), rxMs: since(this.lastRx), txMs: since(this.lastTx) })
      if (this.closes.length > 10) this.closes.shift()
      this.state = 'closed'
      // The retry first: nothing a handler does can then stop it, except a deliberate close().
      this.scheduleRetry()
      if (!wasOpen) { this.failedInARow++; this.guard('failed', () => this.onFailedAttempt(this.failedInARow)) }
      if (wasOpen) this.guard('close', () => this.onClose(e.code, e.reason))
    }
    // onclose always follows onerror, which is where we retry.
    ws.onerror = () => {}
    if (adopted && ws.readyState === WebSocket.OPEN) {
      if (handleOpen()) {
        const queued = adopted.buffered.splice(0)
        for (const raw of queued) deliverMessage(raw)
      }
    }
  }

  private scheduleRetry(): void {
    this.state = 'closed'
    if (this.stopped) return
    this.clearTimer()
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.retryAt = 0
      this.waitingForOnline = true
      return
    }
    this.waitingForOnline = false
    this.retryAt = performance.now() + this.backoff
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.stopped) return
      try {
        this.connect()
      } catch (error) {
        console.error('Connection: a reconnect attempt failed; trying again.', error)
        this.scheduleRetry()
      }
    }, this.backoff)
    this.backoff = Math.min(5000, this.backoff * 2)
  }
}

/**
 * Where the room server is: VITE_SERVER_URL when the build names one, else the page's own host.
 * `extra` adds query parameters after the room (public overflow: assign, prefer, full).
 */
export function serverUrl(room: string, extra: Record<string, string> = {}): string {
  let q = `/ws?room=${encodeURIComponent(room)}`
  for (const [k, v] of Object.entries(extra)) q += `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`
  // Players share a room only on the same release (#836): the room server seats a client that
  // names another release than its own with that release's players. A development build has none.
  const release = releaseOf(typeof __MIRA_BUILD__ === 'string' ? __MIRA_BUILD__ : null)
  if (release) q += `&rel=${release}`
  // A build whose pages are not served by the room server (the Android app in
  // tools/android-webview carries them inside the package) names the server at build time.
  // An HTTPS page can only open secure sockets, so there a plain ws:// setting (a development
  // room server behind the preview broker) is ignored in favour of the page's own origin.
  const configured = import.meta.env.VITE_SERVER_URL as string | undefined
  const secure = location.protocol === 'https:'
  if (configured && (!secure || configured.startsWith('wss:'))) return configured.replace(/\/+$/, '').replace(/\/ws$/, '') + q
  // Production, or a dev server behind the preview broker: the page's own origin; the dev
  // server proxies /ws to the room server.
  if (import.meta.env.PROD || secure) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${proto}//${location.host}${q}`
  }
  // HTTP development uses Vite's same-origin proxy, including isolated room ports.
  return `ws://${location.host}${q}`
}
