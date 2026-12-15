/**
 * Player report email formatting and delivery (#249 Part 2).
 *
 * Wired only when the Worker receives the optional `PLAYER_REPORT_EMAIL` Cloudflare Email Routing
 * binding (`[[send_email]]`). Never adds wrangler config or legal copy on its own; both stay
 * untouched until the owner confirms Cloudflare Email Routing for `bug@mira.cc`.
 *
 * Security & privacy invariants:
 * - Carries only reporter display name, reported display name, room ID, UTC timestamp, and short
 *   sanitized reason: never chat transcripts, IP addresses, anonymous IDs, tokens, or location.
 * - Strips all CR, LF, NUL, C0/C1 control chars, Unicode line separators, and invisible format
 *   characters before building RFC 5322 headers and body so header injection is impossible.
 */
import {
  cleanReportText, MAX_REPORT_FIELD_LENGTH, MAX_REPORT_NOTE_LENGTH, REPORT_ADDRESS,
} from '../shared/report'

/** Minimal Workers `[[send_email]]` binding shape (no `@cloudflare/workers-types` dependency). */
export interface SendEmailBinding {
  send(message: unknown): Promise<void>
}

export interface PlayerReportPayload {
  reporterName: string
  reportedName: string
  room: string
  atMs: number
  reason: string
}

export type ReportSender = (payload: PlayerReportPayload) => Promise<void>

/** Per-sender report allowance: 2 reports burst, then 1 every 3 minutes. */
export const REPORT_SENDER_BURST = 2
export const REPORT_SENDER_REFILL_S = 180
/** Per-room report allowance: 6 reports burst, then 1 per minute across all players in the room. */
export const REPORT_ROOM_BURST = 6
export const REPORT_ROOM_REFILL_S = 60

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/
const SUBJECT_MAX_CHARS = 160
const REASON_MAX_CHARS = MAX_REPORT_NOTE_LENGTH + 40

/**
 * Encode a sanitized single-line Subject value per RFC 2047 when non-ASCII characters appear.
 * Plain printable ASCII passes through unchanged; UTF-8 bytes are base64-chunked to <= 75 chars.
 */
function encodeSubjectHeader(value: string): string {
  const clean = cleanReportText(value, SUBJECT_MAX_CHARS)
  if (!clean) return 'Mira player report'
  if (PRINTABLE_ASCII.test(clean) && !clean.includes('=?')) return clean
  const bytes = new TextEncoder().encode(clean)
  // 42 UTF-8 bytes -> 56 base64 chars; `=?UTF-8?B?` (10) + 56 + `?=` (2) = 68 <= 75 chars.
  const chunks: string[] = []
  let offset = 0
  while (offset < bytes.length) {
    let end = Math.min(bytes.length, offset + 42)
    // Never split a multi-byte UTF-8 sequence across encoded-words.
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--
    if (end <= offset) end = Math.min(bytes.length, offset + 42)
    let bin = ''
    for (let i = offset; i < end; i++) bin += String.fromCharCode(bytes[i])
    chunks.push(`=?UTF-8?B?${btoa(bin)}?=`)
    offset = end
  }
  return chunks.join('\r\n ')
}

function randomMessageHex(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(6)
    crypto.getRandomValues(bytes)
    let hex = ''
    for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0')
    return hex
  }
  return Math.floor(Math.random() * 0xffffffffffff).toString(16).padStart(12, '0')
}

export interface BuiltReportMime {
  from: string
  to: string
  subject: string
  raw: string
}

/** Build a strict CRLF RFC 5322 plain-text report message with zero CR/LF header injection risk. */
export function buildReportMime(payload: PlayerReportPayload): BuiltReportMime {
  const reported = cleanReportText(payload.reportedName, MAX_REPORT_FIELD_LENGTH) || 'Unknown'
  const reporter = cleanReportText(payload.reporterName, MAX_REPORT_FIELD_LENGTH) || 'Unknown'
  const room = cleanReportText(payload.room, MAX_REPORT_FIELD_LENGTH) || 'unknown'
  const reason = cleanReportText(payload.reason, REASON_MAX_CHARS) || 'Other'
  const ts = Number.isFinite(payload.atMs) ? Math.floor(payload.atMs) : Date.now()
  const candidate = new Date(ts)
  const date = Number.isFinite(candidate.getTime()) ? candidate : new Date()
  const safeTs = date.getTime()
  const iso = date.toISOString()
  const rfcDate = date.toUTCString()
  const subjectPlain = cleanReportText(`Mira player report: ${reported} in ${room}`, SUBJECT_MAX_CHARS)
  const subjectHeader = encodeSubjectHeader(subjectPlain)
  const messageId = `<report-${safeTs}-${randomMessageHex()}@mira.cc>`

  const headers = [
    `From: Mira Reports <${REPORT_ADDRESS}>`,
    `To: ${REPORT_ADDRESS}`,
    `Subject: ${subjectHeader}`,
    `Date: ${rfcDate}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    'Auto-Submitted: auto-generated',
  ]
  const body = [
    'Mira player report',
    '',
    `Reported player: ${reported}`,
    `Reported by: ${reporter}`,
    `Room: ${room}`,
    `Time (UTC): ${iso}`,
    `Reason: ${reason}`,
  ]
  const raw = `${headers.join('\r\n')}\r\n\r\n${body.join('\r\n')}\r\n`
  return { from: REPORT_ADDRESS, to: REPORT_ADDRESS, subject: subjectPlain, raw }
}

type EmailMessageCtor = new (from: string, to: string, raw: string) => unknown
let cachedEmailMessage: EmailMessageCtor | undefined

/**
 * Load Cloudflare Workers' built-in `cloudflare:email` `EmailMessage` at runtime.
 * Caches only a valid constructor so a transient failure never poisons future sends, and throws
 * cleanly if unavailable so `Room.onReport` logs and returns `{ ok: false, status: 'failed' }`.
 */
async function loadWorkersEmailMessage(): Promise<EmailMessageCtor> {
  if (cachedEmailMessage) return cachedEmailMessage
  const mod = await import('cloudflare:email')
  if (typeof mod?.EmailMessage !== 'function') {
    throw new Error('cloudflare:email EmailMessage is unavailable')
  }
  cachedEmailMessage = mod.EmailMessage
  return cachedEmailMessage
}

/**
 * Create a `ReportSender` backed by Cloudflare's `SendEmail` binding.
 * Optional `makeMessage` lets tests inject a custom message wrapper; otherwise `cloudflare:email`
 * `EmailMessage` is instantiated directly.
 */
export function createReportSender(
  binding: SendEmailBinding,
  makeMessage?: (from: string, to: string, raw: string) => unknown,
): ReportSender {
  return async (payload) => {
    const mime = buildReportMime(payload)
    const message = makeMessage
      ? makeMessage(mime.from, mime.to, mime.raw)
      : new (await loadWorkersEmailMessage())(mime.from, mime.to, mime.raw)
    await binding.send(message)
  }
}
