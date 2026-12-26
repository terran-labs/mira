/**
 * Launch analytics, the client's part (the server's is server/analytics.ts). The owner approved
 * an anonymous id explicitly. Everything here goes only to our own server: the hello's fields,
 * and small crash and health reports posted to /e. No third-party script or request.
 *
 * - Anonymous id: 32 random hex characters kept in localStorage. With storage blocked there is
 *   no id; the session still counts. It is never shown and tied to nothing.
 * - Entry campaign tag (?ref=): read once at first load, cleaned (lower-case letters, digits,
 *   dash, at most 24 characters, else dropped), kept for the tab, and sent with each hello.
 *   It never selects a room or a world; src/ui/LobbyAddress.ts removes it from the bar.
 * - Reports to /e: at most CRASHES_PER_PAGE crash reports (one per distinct stack) and
 *   EVENTS_PER_PAGE health events per page load, sent with sendBeacon (fetch with keepalive
 *   as a fallback), never awaited, never retried. A crash loop costs a handful of requests.
 */
import { levelNumber, qualityLevel } from '../core/quality'
import { deviceClassSync as deviceClass } from '../core/device'
import { localStore, sessionStore } from '../core/safeStorage'
import { cleanFrames, errorName, reduceMessage } from '../../shared/crashText'
import type { InviteEvent } from '../../shared/inviteEvents'

declare const __MIRA_BUILD__: string | undefined

export const CRASHES_PER_PAGE = 5
export const EVENTS_PER_PAGE = 10
export const ENTRY_MAX_SECONDS = 999
const AID_KEY = 'mira.aid'
const REF_KEY = 'mira.ref'
const REF_ARRIVED_KEY = 'mira.ref.arrived'

const AID_RE = /^[0-9a-f]{32}$/
const REF_RE = /^[a-z0-9-]{1,24}$/
const BUILD_RE = /^[0-9A-Za-z.+_-]{1,40}$/
const FRAME_RE = /(https?:\/\/[^\s/()]+)?(\/(?:assets|src)\/[A-Za-z0-9/._-]+\.(?:js|ts))(?:\?[^:\s)]*)?:(\d+)(?::(\d+))?/
const HEX_LUT = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))

const hex = (bytes: number): string => {
  const buf = crypto.getRandomValues(new Uint8Array(bytes))
  let out = ''
  for (let i = 0; i < buf.length; i++) out += HEX_LUT[buf[i]]
  return out
}

/** This page load's own random key: the rate-limit key on /e when there is no anonymous id. */
export const PAGE_KEY = hex(8)

let aid: string | null | undefined
/** The anonymous id, made on first use; '' when storage is blocked. */
export function anonymousId(storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeLocal()): string {
  if (aid !== undefined && storage === safeLocal()) return aid ?? ''
  let id = ''
  try {
    if (storage) {
      id = storage.getItem(AID_KEY) ?? ''
      if (!AID_RE.test(id)) { id = hex(16); storage.setItem(AID_KEY, id) }
      if (storage.getItem(AID_KEY) !== id) id = '' // storage that does not keep what it is given
    }
  } catch { id = '' }
  if (storage === safeLocal()) aid = id || null
  return id
}

/** The shared safe wrappers (src/core/safeStorage.ts): blocked storage reads as none. */
const safeLocal = localStore
const safeSession = sessionStore

/** A campaign tag from an entry query, cleaned; '' when absent or not of the allowed shape. */
export function cleanRef(raw: string | null | undefined): string {
  const v = (raw ?? '').trim().toLowerCase()
  return REF_RE.test(v) ? v : ''
}

/** The tab's campaign tag: the entry address's ?ref= the first time, kept for the tab. */
let arrivedNoStorage = false
export function entryRef(search: string = typeof location === 'undefined' ? '' : location.search, store: Storage | null = safeSession()): string {
  try {
    const kept = store?.getItem(REF_KEY)
    if (kept !== null && kept !== undefined) return cleanRef(kept)
    const ref = cleanRef(new URLSearchParams(search).get('ref'))
    store?.setItem(REF_KEY, ref)
    if (ref) {
      if (store) {
        if (store.getItem(REF_ARRIVED_KEY) !== '1') {
          store.setItem(REF_ARRIVED_KEY, '1')
          reportEvent('arrive', 0, ref)
        }
      } else if (!arrivedNoStorage) {
        arrivedNoStorage = true
        reportEvent('arrive', 0, ref)
      }
    }
    return ref
  } catch {
    const ref = cleanRef(new URLSearchParams(search).get('ref'))
    if (ref && !arrivedNoStorage) {
      arrivedNoStorage = true
      reportEvent('arrive', 0, ref)
    }
    return ref
  }
}
// Populated at module load below once the report transport is initialized, before the lobby cleans the bar.
let REF = ''

/** Phone, tablet or desktop: the one rule, in src/core/device.ts (shared with the players card's labels). */
export { deviceClass }

export const buildVersion = (): string => {
  const b = typeof __MIRA_BUILD__ === 'string' ? __MIRA_BUILD__ : ''
  return BUILD_RE.test(b) ? b : ''
}

/** Facts about this client, sent with the hello and with every report. */
export function clientFacts(backend: 'webgpu' | 'webgl' | string | undefined): { aid?: string; build?: string; device: string; backend?: string; quality: number; ref?: string; auto?: 1 } {
  const out: { aid?: string; build?: string; device: string; backend?: string; quality: number; ref?: string; auto?: 1 } = { device: deviceClass(), quality: levelNumber(qualityLevel.value) }
  // A page under browser automation says so (the standard navigator.webdriver flag, no other
  // signal), so the lobby's player counts leave it out (#759).
  if (typeof navigator !== 'undefined' && navigator.webdriver === true) out.auto = 1
  const id = anonymousId(), build = buildVersion()
  if (id) out.aid = id
  if (build) out.build = build
  if (backend === 'webgpu') out.backend = 'webgpu'
  else if (backend === 'webgl') out.backend = 'webgl2'
  if (REF) out.ref = REF
  return out
}

// ---------------------------------------------------------------------------------------------
// Reports to /e

export type ClientEvent = 'arrive' | 'physics_retry' | 'physics_fail' | 'ws_fail' | 'entry_done' | 'entry_giveup'
export type CrashKind = 'device_lost' | 'error' | 'rejection' | 'physics_wasm' | 'ws_connect'

/** What the game can say about where it is, read when a report is made. Never throws out. */
export interface ReportContext { backend?: string; recipe?: string; vehicle?: string; name?: string; room?: string }
let context: () => ReportContext = () => ({})
export function setReportContext(read: () => ReportContext): void { context = read }

let crashes = 0, events = 0, entrySent = false
const stacksSent = new Set<string>()
/** The rate key travels in the address (?k=), so the server can limit before reading a body. */
type Send = (body: string, key: string, privatePost?: boolean) => void
/**
 * Default transport for POST /e. Prefers fetch with keepalive and referrerPolicy: 'no-referrer'
 * so an entry URL carrying a private ?room= never leaks into the Referer header. Falls back to
 * sendBeacon only when fetch is unavailable, the post is not private, and the current address
 * carries no ?room=.
 */
export function defaultReportTransport(body: string, key: string, privatePost = false): void {
  try {
    const url = `/e?k=${key}`
    if (typeof fetch === 'function') {
      void Promise.resolve(fetch(url, {
        method: 'POST',
        body,
        keepalive: true,
        referrerPolicy: 'no-referrer',
        ...(privatePost ? { credentials: 'omit' as const } : {}),
        headers: { 'content-type': 'application/json' },
      })).catch(() => {})
      return
    }
    if (privatePost) return
    const hasRoomQuery = typeof location !== 'undefined' && new URLSearchParams(location.search).has('room')
    if (!hasRoomQuery && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))
    }
  } catch { /* never affects play */ }
}
let send: Send = defaultReportTransport
let invited = false
let inviteCount = 0
/** Tests: replace the transport and reset the per-page counts. */
export function setReportTransport(fn: Send): void {
  send = fn
  crashes = 0
  events = 0
  entrySent = false
  arrivedNoStorage = false
  invited = false
  inviteCount = 0
  stacksSent.clear()
}

/** Tests. */
export function resetEntryReport(): void { entrySent = false }

export function reportInvite(kind: InviteEvent): void {
  try {
    if (inviteCount >= 100) return
    inviteCount++
    send(JSON.stringify({ type: 'invite', kind }), PAGE_KEY, true)
  } catch { /* never affects play */ }
}

/** Both named rooms and public planets have shareable room links. */
export function recordRoomEntry(search: string): void {
  const query = new URLSearchParams(search)
  invited = Boolean(query.get('room')?.trim() || query.get('planet')?.trim())
  if (invited) reportInvite('arrival')
}

export function recordInvitedPlay(): void {
  if (!invited) return
  invited = false
  reportInvite('play')
}

function readContext(): ReportContext {
  try { return context() } catch { return {} }
}
function base(c: ReportContext): { key: string; body: Record<string, unknown> } {
  const facts = clientFacts(c.backend)
  return { key: facts.aid || PAGE_KEY, body: { ...facts, ...(c.recipe ? { recipe: c.recipe } : {}) } }
}

/** A health or tagged-arrival event (bounded per page). */
export function reportEvent(kind: ClientEvent, attempt = 0, ref?: string): void {
  try {
    if (kind === 'entry_done' || kind === 'entry_giveup') {
      reportEntry(kind === 'entry_done' ? 'done' : 'giveup', Number.isFinite(attempt) ? attempt * 1000 : 0)
      return
    }
    if (events >= EVENTS_PER_PAGE) return
    events++
    const { key, body } = base(readContext())
    if (ref !== undefined) {
      const tag = cleanRef(ref)
      if (tag) body.ref = tag
      else delete body.ref
    }
    const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.round(attempt)) : 0
    send(JSON.stringify({ ...body, type: 'event', kind, attempt: safeAttempt }), key)
  } catch { /* never affects play */ }
}

/**
 * First entry warm-up duration (whole seconds) and outcome, posted at most once per page (#1134).
 * Automated browsers (navigator.webdriver === true) are excluded using the same signal as
 * clientFacts (#759). Never awaited, never retried, never throws.
 */
export function reportEntry(outcome: 'done' | 'giveup', durationMs: number, backendOverride?: string): void {
  try {
    if (entrySent) return
    if (typeof navigator !== 'undefined' && navigator.webdriver === true) return
    entrySent = true
    const c = readContext()
    const ctx = backendOverride && !c.backend ? { ...c, backend: backendOverride } : c
    const { key, body } = base(ctx)
    const seconds = Number.isFinite(durationMs)
      ? Math.min(ENTRY_MAX_SECONDS, Math.max(0, Math.round(durationMs / 1000)))
      : 0
    const kind: ClientEvent = outcome === 'done' ? 'entry_done' : 'entry_giveup'
    send(JSON.stringify({ ...body, type: 'event', kind, attempt: seconds }), key)
  } catch { /* never affects play */ }
}

// Read the tab's campaign tag once at module load, before the lobby cleans the bar (#583).
REF = entryRef()

/** 32-bit FNV-1a of `text`, 8 hex characters. */
export function stackHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}

/**
 * The top three of our own frames, as same-origin paths with :line:col (shared/crashText.ts
 * cleanFrames). A frame from any other origin, an extension or an inline script is left out.
 */
export function topFrames(stack: string, origin: string = typeof location === 'undefined' ? '' : location.origin): string {
  const frames: string[] = []
  for (const line of stack.split('\n')) {
    const m = FRAME_RE.exec(line)
    if (!m || (m[1] && m[1] !== origin)) continue
    frames.push(`${m[2]}:${m[3]}${m[4] ? ':' + m[4] : ''}`)
    if (frames.length === 3) break
  }
  return cleanFrames(frames.join(' < '))
}

/** A crash (bounded per page, one per distinct stack). */
export function reportCrash(kind: CrashKind, error: unknown): void {
  try {
    if (crashes >= CRASHES_PER_PAGE) return
    const e = error as { message?: unknown; stack?: unknown } | null
    const message = (typeof e?.message === 'string' ? e.message : typeof error === 'string' ? error : '').slice(0, 400)
    const stack = typeof e?.stack === 'string' ? e.stack : ''
    const hash = stackHash(`${kind}\n${stack || message}`)
    if (stacksSent.has(hash)) return
    stacksSent.add(hash)
    crashes++
    const c = readContext()
    const { key, body } = base(c)
    send(JSON.stringify({
      ...body, type: 'crash', kind, name: errorName((e as { name?: unknown } | null)?.name),
      message: reduceMessage(message, { name: c.name, room: c.room }), stack: hash, frames: topFrames(stack), vehicle: c.vehicle ?? '',
    }), key)
  } catch { /* never affects play */ }
}

/**
 * How the game ran this page (src/net/deviceFacts.ts perfFacts), posted at most once per page:
 * the first time the page is hidden after at least PERF_AFTER_S seconds of play, or at
 * pagehide. One row; nothing per frame.
 */
export const PERF_AFTER_S = 60
let perfSent = false
export function reportPerf(perf: object | null): void {
  try {
    if (perfSent || !perf) return
    perfSent = true
    const { key, body } = base(readContext())
    send(JSON.stringify({ ...body, type: 'perf', perf }), key)
  } catch { /* never affects play */ }
}
export function installPerfReporting(read: () => object | null, playedSeconds: () => number, target: Pick<Document, 'addEventListener' | 'visibilityState'> = document, win: Pick<Window, 'addEventListener'> = window): void {
  const send = (force: boolean) => {
    try {
      if (!perfSent && (force || playedSeconds() >= PERF_AFTER_S)) reportPerf(read())
    } catch { /* never affects play */ }
  }
  target.addEventListener('visibilitychange', () => { if (target.visibilityState === 'hidden') send(false) })
  win.addEventListener('pagehide', () => {
    try { send(playedSeconds() >= 10) } catch { /* never affects play */ }
  })
}
/** Tests. */
export function resetPerfReport(): void { perfSent = false }

let installed = false
/** Uncaught errors and unhandled rejections, reported as crashes. Once per page. */
export function installCrashReporting(target: Pick<Window, 'addEventListener'> = window): void {
  if (installed) return
  installed = true
  target.addEventListener('error', (e) => { const ev = e as ErrorEvent; if (ev.error || ev.message) reportCrash('error', ev.error ?? ev.message) })
  target.addEventListener('unhandledrejection', (e) => reportCrash('rejection', (e as PromiseRejectionEvent).reason))
}
