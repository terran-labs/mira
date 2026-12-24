/**
 * Player report rules shared by client and room server (#249).
 *
 * No browser or Node dependencies. Reporting is gated on the server advertising `canReport: true`
 * in `welcome` (only when the optional email binding is configured). Reports carry display names,
 * room, UTC time and a short sanitized reason: never chat transcripts or private details.
 */

/** Destination and From address chosen by the owner (issue #249, 10 December 2026). */
export const REPORT_ADDRESS = 'bug@mira.cc'

/** Preset short reasons shown in the inline report picker. */
export const REPORT_REASONS = [
  { id: 'name', label: 'Abusive name' },
  { id: 'chat', label: 'Abusive chat' },
  { id: 'voice', label: 'Abusive voice' },
  { id: 'grief', label: 'Harassment or griefing' },
  { id: 'other', label: 'Other' },
] as const

export type ReportReasonId = (typeof REPORT_REASONS)[number]['id']

export type ReportStatus = 'sent' | 'rate' | 'unavailable' | 'invalid' | 'failed'

export interface ReportResult {
  ok: boolean
  status: ReportStatus
  /** Whole seconds to wait when `status === 'rate'`. */
  wait?: number
}

/** Longest optional player note, in Unicode code points, after cleaning. */
export const MAX_REPORT_NOTE_LENGTH = 160
/** Longest sanitized header/body field (display name, room name), in code points. */
export const MAX_REPORT_FIELD_LENGTH = 96

const REASON_LABEL = new Map<string, string>(REPORT_REASONS.map(r => [r.id, r.label]))

/**
 * Strip all CR, LF, NUL, C0/C1 control chars, Unicode line/paragraph separators, and invisible
 * format/bidi characters so user text can never inject email headers or spoof display order.
 */
const CONTROL_AND_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
const INVISIBLE_FORMAT = /[\p{Cf}\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0\ufff0-\ufffb]/gu
const MULTI_SPACE = /\s+/g

/** Clean arbitrary text into one bounded single-line plain-text string (no CR/LF/control chars). */
export function cleanReportText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string' || !Number.isFinite(maxLen) || maxLen <= 0) return ''
  const limit = Math.floor(maxLen)
  if (limit <= 0) return ''
  // Hard cap before regex work so a hostile payload cannot burn CPU.
  const bounded = raw.length > limit * 8 ? raw.slice(0, limit * 8) : raw
  const single = bounded
    .replace(CONTROL_AND_LINE, ' ')
    .replace(INVISIBLE_FORMAT, '')
    .replace(MULTI_SPACE, ' ')
    .trim()
  if (!single) return ''
  if (single.length <= limit) return single
  const chars = Array.from(single)
  return chars.length > limit ? chars.slice(0, limit).join('').trimEnd() : single
}

export interface CleanedReportReason {
  id: ReportReasonId
  label: string
  note: string
  summary: string
}

/** Validate a preset reason id and optional short note. Returns null when malformed or oversized. */
export function cleanReportReason(rawReason: unknown, rawNote?: unknown): CleanedReportReason | null {
  if (typeof rawReason !== 'string') return null
  const label = REASON_LABEL.get(rawReason)
  if (!label) return null
  if (rawNote !== undefined && rawNote !== null) {
    if (typeof rawNote !== 'string') return null
    if (rawNote.length > MAX_REPORT_NOTE_LENGTH * 8) return null
  }
  const note = typeof rawNote === 'string' ? cleanReportText(rawNote, MAX_REPORT_NOTE_LENGTH) : ''
  const id = rawReason as ReportReasonId
  return { id, label, note, summary: note ? `${label}: ${note}` : label }
}

/** Short player-facing status copy for the inline report result line. */
export function reportStatusWords(status: ReportStatus, wait?: number): string {
  switch (status) {
    case 'sent': return 'Report sent. Thank you.'
    case 'rate': {
      const secs = typeof wait === 'number' && Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : 0
      return secs > 0 ? `Please wait ${secs} s before sending another report.` : 'Please wait a moment before sending another report.'
    }
    case 'unavailable': return 'Reporting is not available in this room.'
    case 'invalid': return 'Could not send that report.'
    default: return 'Could not send the report right now. Please try again.'
  }
}
