/**
 * The owner's verdicts and notes on the In This Build cards. Kept in localStorage under one
 * key, so they survive leaving for a world and coming back to the Sun, and turned into
 * Markdown he can paste. No DOM here: showcaseView.ts draws it.
 */
import type { BuildFeature } from './buildManifest'

export const FEEDBACK_KEY = 'mira.sunFeedback.v1'
export const VERDICTS = ['Approve', 'Needs Work', 'Turn Off'] as const
export type Verdict = (typeof VERDICTS)[number]
export interface CardFeedback { verdict?: Verdict; note?: string }
export type Feedback = Record<string, CardFeedback>
type Store = Pick<Storage, 'getItem' | 'setItem'>

const NOTE_MOST = 2000
const isVerdict = (v: unknown): v is Verdict => VERDICTS.includes(v as Verdict)

/** What is stored, whatever is stored: anything malformed reads as no feedback. */
export function loadFeedback(store: Store | null | undefined): Feedback {
  const out: Feedback = {}
  let raw: unknown
  try { raw = JSON.parse(store?.getItem(FEEDBACK_KEY) ?? 'null') } catch { return out }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue
    const { verdict, note } = entry as Record<string, unknown>
    const card: CardFeedback = {}
    if (isVerdict(verdict)) card.verdict = verdict
    if (typeof note === 'string' && note.trim()) card.note = note.slice(0, NOTE_MOST)
    if (card.verdict || card.note) out[id] = card
  }
  return out
}

/** Private browsing and a full disk both refuse: the feedback then lasts for this visit only. */
export function saveFeedback(store: Store | null | undefined, feedback: Feedback): boolean {
  try { store?.setItem(FEEDBACK_KEY, JSON.stringify(feedback)); return !!store } catch { return false }
}

/** A pill pressed again clears it. Returns the card's feedback after the change. */
export function toggleVerdict(feedback: Feedback, id: string, verdict: Verdict): CardFeedback {
  const card = { ...feedback[id] }
  if (card.verdict === verdict) delete card.verdict
  else card.verdict = verdict
  return put(feedback, id, card)
}

export function setNote(feedback: Feedback, id: string, note: string): CardFeedback {
  const card = { ...feedback[id] }
  if (note.trim()) card.note = note.slice(0, NOTE_MOST)
  else delete card.note
  return put(feedback, id, card)
}

function put(feedback: Feedback, id: string, card: CardFeedback): CardFeedback {
  if (card.verdict || card.note) feedback[id] = card
  else delete feedback[id]
  return card
}

/** A card counts as reviewed once it has a verdict. A note alone is a thought in progress. */
export function reviewedCount(features: readonly BuildFeature[], feedback: Feedback): number {
  return features.reduce((n, f) => n + (feedback[f.id]?.verdict ? 1 : 0), 0)
}

const issues = (feature: BuildFeature) => feature.issues.map(n => `#${n}`).join(' ')
const oneLine = (note: string) => note.trim().replace(/\s*\n\s*/g, ' / ')

/** One card as a line of Markdown: its verdict, its issues and the note. */
export function cardMarkdown(feature: BuildFeature, card: CardFeedback | undefined): string {
  const verdict = card?.verdict ?? 'No verdict'
  return `- **${verdict}**: ${feature.title} (${issues(feature)})${card?.note ? `: ${oneLine(card.note)}` : ''}`
}

/**
 * Everything, ready to paste: reviewed cards grouped by verdict in the manifest's order, then
 * notes left without a verdict, then what has not been looked at.
 */
export function allMarkdown(features: readonly BuildFeature[], feedback: Feedback, build = ''): string {
  const lines = [`## Forge feedback${build ? ` on ${build}` : ''}`, `${reviewedCount(features, feedback)} / ${features.length} reviewed`]
  for (const verdict of VERDICTS) {
    const cards = features.filter(f => feedback[f.id]?.verdict === verdict)
    if (!cards.length) continue
    lines.push('', `### ${verdict}`, ...cards.map(f => `- ${f.title} (${issues(f)})${feedback[f.id]?.note ? `: ${oneLine(feedback[f.id]!.note!)}` : ''}`))
  }
  const noted = features.filter(f => !feedback[f.id]?.verdict && feedback[f.id]?.note)
  if (noted.length) lines.push('', '### Notes without a verdict', ...noted.map(f => `- ${f.title} (${issues(f)}): ${oneLine(feedback[f.id]!.note!)}`))
  const open = features.filter(f => !feedback[f.id]?.verdict && !feedback[f.id]?.note)
  if (open.length) lines.push('', '### Not reviewed', ...open.map(f => `- ${f.title} (${issues(f)})`))
  return lines.join('\n')
}

/** What is sent to the game's event endpoint: verdicts and notes by card, nothing about the visitor. */
export function feedbackEvent(features: readonly BuildFeature[], feedback: Feedback, build = '') {
  return {
    event: 'sun_feedback', build, reviewed: reviewedCount(features, feedback), of: features.length,
    cards: features.filter(f => feedback[f.id]).map(f => ({ id: f.id, issue: f.issues[0], ...feedback[f.id] })),
  }
}
