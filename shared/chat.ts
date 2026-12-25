/**
 * Chat: the rules every client and the room server agree on. No browser or Node dependencies.
 *
 * The room is the authority. It cleans and limits every line (`cleanChatText`), masks the
 * worst words (`filterChat`), rate limits each speaker (`ChatBucket`) and stamps the sender's
 * real id. Nothing here is stored: a line exists only on the wire and in each screen's log.
 */
import { botCount, defineParam } from './params'
import { MAP_HOST_ONLY_PARAM_IDS } from './mapParams'
import { WEATHER_HOST_ONLY_PARAM_IDS } from './previewParams'

/** Longest line, in characters (code points), after cleaning. */
export const MAX_CHAT_LENGTH = 200

/** A person may say this many lines at once, then one every CHAT_REFILL_S seconds. */
export const CHAT_BURST = 4
export const CHAT_REFILL_S = 2
/** The bot simulator speaks for every bot through one shared, slower bucket. */
export const BOT_CHAT_BURST = 4
export const BOT_CHAT_REFILL_S = 3

// Room settings. Only the host may change these (the room enforces it), whether or not the
// shared sliders are locked: a guest turning chat off for everyone is not a guest's call.

/** Chat between people in this room. */
export const chatOn = defineParam({ id: 'chat.on', label: 'Room chat (host only)', group: 'Game', scope: 'world', default: true })
/** Bots talk in the chat (src/bots/banter). */
export const botChatter = defineParam({ id: 'bots.chatter', label: 'Bot chatter (host only)', group: 'Bots', scope: 'world', default: true })
/** How often bots talk: 0 quiet, 1 normal, 2 chatty. */
export const botChatterLevel = defineParam({ id: 'bots.chatterLevel', label: 'Bot chatter: 0 quiet, 1 normal, 2 chatty (host only)', group: 'Bots', scope: 'world', default: 1, min: 0, max: 2, step: 1 })
/**
 * Unprompted bot talk as a share of what it was before (1). 0.25: a quarter, as longer quiet
 * stretches. Answers to people and the rescue lines a player needs are not counted
 * (src/bots/banter/budget.ts).
 */
export const botChatterAmount = defineParam({ id: 'bots.chatterAmount', label: 'Bot chatter amount (1 = as before) (host only)', group: 'Bots', scope: 'world', default: 0.25, min: 0, max: 1, step: 0.05 })
/**
 * A rescue's news lines (the call for help, the start, the outcome) go past the chatter budget
 * only when a person is within this many metres of the stuck bot or its rescuer; farther off
 * they are colour like any other line. A bot asking a person for help is always news.
 */
export const botRescueNewsRange = defineParam({ id: 'bots.rescueNewsRange', label: 'Rescue news within (m) (host only)', group: 'Bots', scope: 'world', default: 150, min: 0, max: 2000, step: 10 })
/** Bots go and free a stuck bot with the grapple (src/bots/rescue). Works with chatter off. */
export const botRescue = defineParam({ id: 'bots.rescue', label: 'Bots rescue each other (host only)', group: 'Bots', scope: 'world', default: true })

/** Parameters only the host may change. */
export const HOST_ONLY_PARAMS: ReadonlySet<string> = new Set([
  botCount.def.id,
  chatOn.def.id,
  botChatter.def.id,
  botChatterLevel.def.id,
  botChatterAmount.def.id,
  botRescueNewsRange.def.id,
  botRescue.def.id,
  ...MAP_HOST_ONLY_PARAM_IDS,
  ...WEATHER_HOST_ONLY_PARAM_IDS,
])

// Personal settings, never sent.

/** See chat at all. Off hides the panel and stops this player sending. */
export const chatShow = defineParam({ id: 'chat.show', label: 'Show chat', group: 'Chat', scope: 'client', default: true })
/**
 * Arriving lines also appear over the play view (the recent-lines strip and a mark on the
 * speaker's vehicle label). Off: they go only into the chat log, and the chat button counts
 * them. Remembered per device; off by default on phones and tablets (src/ui/chat/overlayPreference.ts).
 * Switched in the Me card's Interface group, among the interface controls (the owner, 22 November
 * 2026), not in the Chat card.
 */
export const chatOverlay = defineParam({ id: 'chat.overlay', label: 'Show new chat over the game', group: 'Interface', scope: 'client', default: true })
/** Hide lines from bots on this screen only. */
export const chatHideBots = defineParam({ id: 'chat.hideBots', label: 'Hide bot chatter', group: 'Chat', scope: 'client', default: false })

/**
 * Control characters, bidirectional overrides, zero width and other invisible format
 * characters. Removing them stops a line from reordering the text around it, hiding
 * characters inside a filtered word or drawing an empty line.
 */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ￰-￻]/g
const TAB_OR_EOL = /[\t\n\r]+/g
const MULTI_SPACE = /\s+/g
const COMBINING_MARK = /\p{M}/u

/** Trim, strip invisible characters, collapse runs of space, limit length. Null when empty or not text. */
export function cleanChatText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // A sender cannot make the room do much work: anything far over the limit is refused outright.
  if (raw.length > MAX_CHAT_LENGTH * 8) return null
  const s = raw.replace(TAB_OR_EOL, ' ').replace(INVISIBLE, '').replace(MULTI_SPACE, ' ').trim()
  if (!s) return null
  if (s.length <= MAX_CHAT_LENGTH) return s
  const chars = Array.from(s)
  return chars.length > MAX_CHAT_LENGTH ? chars.slice(0, MAX_CHAT_LENGTH).join('').trimEnd() : s
}

// ---------------------------------------------------------------------------------------
// Word filter
// ---------------------------------------------------------------------------------------
//
// A short, honest list. It masks the commonest slurs and a few phrases of the worst abuse,
// spelled plainly or with the usual disguises: capitals, accents, look-alike digits and
// symbols (0 for o, 3 for e, @ for a), repeated letters ("niiiice" style stretching) and
// letters spaced or dotted apart (s.l.u.r). It does NOT catch: words in other languages,
// deliberate misspellings that change letters, Cyrillic or other look-alike alphabets
// beyond the few mapped below, words split across two messages, abuse phrased in ordinary
// words, emoji or pictures made of characters. It also over-masks a few innocent words (the
// country Niger, "a chink in the armour"). It is a speed bump, not moderation.
//
// Entries are stems after normalising (lower case, digits mapped, repeated letters
// collapsed). `whole` stems only match a whole word, so short stems do not mask innocent
// words that contain them; `part` stems match anywhere inside a word.

export const MASKED_WORDS: readonly string[] = [
  'fag', 'fags', 'kike', 'kikes', 'spic', 'spics', 'chink', 'chinks', 'gok', 'goks', 'wetback', 'tranny', 'trannies',
  'nigger', 'niggers', 'nigga', 'niggas', 'niggaz', 'retard', 'retards', 'retarded', 'kys', 'coon', 'coons', 'paki', 'pakis', 'raghead', 'towelhead', 'rape', 'raped', 'rapist', 'rapists',
]
const PART: readonly string[] = [
  'faggot', 'fagot', 'kikes', 'beaner', 'sandnig', 'junglebunny', 'porchmonkey', 'golliwog',
  'dyke', 'shemale', 'killyourself', 'killurself', 'hangyourself',
]

/** Look-alike digits, symbols and a few Cyrillic letters, to their Latin letter. */
const LOOKALIKE: Record<string, string> = {
  '0': 'o', '1': 'i', '!': 'i', '|': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', '$': 's', '7': 't', '+': 't', '8': 'b', '9': 'g', '6': 'g',
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'к': 'k', 'ı': 'i',
}

/** Lower case, accents off, look-alikes mapped, anything else not a letter dropped, repeats collapsed. */
export function normalizeForFilter(word: string): string {
  let ascii = true
  for (let i = 0; i < word.length; i++) if (word.charCodeAt(i) >= 128) { ascii = false; break }
  let out = '', last = ''
  if (ascii) {
    for (let i = 0; i < word.length; i++) {
      const code = word.charCodeAt(i)
      const ch = code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : word[i]
      const c = LOOKALIKE[ch] ?? ch
      if (c < 'a' || c > 'z' || c === last) continue
      out += c; last = c
    }
    return out
  }
  for (const ch of word.normalize('NFKD').toLowerCase()) {
    if (COMBINING_MARK.test(ch)) continue
    const c = LOOKALIKE[ch] ?? ch
    if (c < 'a' || c > 'z' || c === last) continue
    out += c; last = c
  }
  return out
}

// Stems compared after the same collapsing of repeats ("faggot" becomes "fagot").
const collapse = (s: string) => normalizeForFilter(s)
const WHOLE_SET = new Set(MASKED_WORDS.map(collapse))
const PART_LIST = [...new Set(PART.map(collapse))]

function badWord(norm: string): boolean {
  if (!norm) return false
  if (WHOLE_SET.has(norm)) return true
  for (let i = 0; i < PART_LIST.length; i++) if (norm.includes(PART_LIST[i])) return true
  return false
}

const mask = (s: string) => '*'.repeat(Math.max(3, Array.from(s).length))
const isSingleCodePoint = (w: string) => w.length === 1 || (w.length === 2 && w.charCodeAt(0) >= 0xd800 && w.charCodeAt(0) <= 0xdbff && w.charCodeAt(1) >= 0xdc00 && w.charCodeAt(1) <= 0xdfff)

/**
 * Mask filtered words with asterisks. Words are runs between spaces; a run of one-letter
 * words ("s l u r") and pairs of neighbouring words ("kill your self") are also tested
 * joined up.
 */
export function filterChat(text: string): string {
  const words = text.split(' ')
  const len = words.length
  const norms = new Array<string>(len)
  const hit = new Uint8Array(len)
  const single = new Uint8Array(len)
  let anyHit = false
  for (let i = 0; i < len; i++) {
    const n = normalizeForFilter(words[i])
    norms[i] = n
    if (badWord(n)) { hit[i] = 1; anyHit = true }
    if (isSingleCodePoint(words[i])) single[i] = 1
  }
  // Joined neighbours: two or three words, or any run of single letters. A group counts only
  // when none of its words is a match alone, so a match does not spread to the words beside it.
  for (let i = 0; i < len; i++) {
    if (single[i] && (i === 0 || !single[i - 1])) {
      let j = i
      while (j < len && single[j]) j++
      if (j - i >= 3) {
        let joinedNorm = ''
        for (let k = i; k < j; k++) joinedNorm += norms[k]
        if (badWord(normalizeForFilter(joinedNorm))) {
          for (let k = i; k < j; k++) hit[k] = 1
          anyHit = true
        }
      }
    }
    if (i + 2 <= len && !hit[i] && !hit[i + 1]) {
      if (badWord(normalizeForFilter(norms[i] + norms[i + 1]))) {
        hit[i] = 1; hit[i + 1] = 1; anyHit = true
      }
    }
    if (i + 3 <= len && !hit[i] && !hit[i + 1] && !hit[i + 2]) {
      if (badWord(normalizeForFilter(norms[i] + norms[i + 1] + norms[i + 2]))) {
        hit[i] = 1; hit[i + 1] = 1; hit[i + 2] = 1; anyHit = true
      }
    }
  }
  if (!anyHit) return text
  for (let i = 0; i < len; i++) if (hit[i]) words[i] = mask(words[i])
  return words.join(' ')
}

/** True when the filter would change this text. */
export function chatFiltered(text: string): boolean {
  return filterChat(text) !== text
}

const NAME_FORMAT = /\p{Cf}/gu
const NAME_SEPARATORS = /[_./\\-]+/gu

/**
 * Normalise a player name for word-filter checks (#249): strips invisible/zero-width format
 * characters, replaces separator punctuation (`_`, `-`, `.`, `/`, `\`) with spaces, and
 * collapses whitespace so separator-joined WHOLE words are checked individually without
 * changing ordinary chat filtering.
 */
export function cleanNameForFilter(name: string): string {
  return name.replace(INVISIBLE, '').replace(NAME_FORMAT, '').replace(NAME_SEPARATORS, ' ').replace(MULTI_SPACE, ' ').trim()
}

/** True when a player name contains a filtered word, including separator- or invisible-char-obfuscated forms. */
export function nameFiltered(name: string): boolean {
  const normalized = cleanNameForFilter(name)
  if (chatFiltered(normalized)) return true
  const stripped = name.replace(INVISIBLE, '').replace(NAME_FORMAT, '').replace(MULTI_SPACE, ' ').trim()
  return stripped !== normalized && chatFiltered(stripped)
}

/** Mask a stored player name (e.g. banish list or saved race winner) when it contains a filtered word. */
export function filterName(name: string): string {
  const normalized = cleanNameForFilter(name)
  const maskedNorm = filterChat(normalized)
  if (maskedNorm !== normalized) return maskedNorm
  const stripped = name.replace(INVISIBLE, '').replace(NAME_FORMAT, '').replace(MULTI_SPACE, ' ').trim()
  const maskedStripped = filterChat(stripped)
  if (maskedStripped !== stripped) return maskedStripped
  return name.replace(/\s+/gu, ' ')
}

/**
 * A token bucket: `burst` lines at once, then one per `refill` seconds. Time is milliseconds
 * from whatever clock the caller uses.
 */
export class ChatBucket {
  private readonly burst: number
  private readonly refillS: number
  private tokens: number
  private at: number
  constructor(burst: number, refillS: number, now: number) {
    this.burst = Number.isFinite(burst) && burst > 0 ? burst : 1
    this.refillS = Number.isFinite(refillS) && refillS > 0 ? refillS : 1
    this.tokens = this.burst
    this.at = Number.isFinite(now) ? now : 0
  }

  /** Spend one token if there is one. */
  take(now: number): boolean {
    this.refill(now)
    if (this.tokens < 1) return false
    this.tokens -= 1
    return true
  }

  /** Seconds until the next token, 0 if one is ready. */
  wait(now: number): number {
    this.refill(now)
    return this.tokens >= 1 ? 0 : (1 - this.tokens) * this.refillS
  }

  private refill(now: number): void {
    if (!Number.isFinite(now)) return
    if (!Number.isFinite(this.at)) this.at = now
    const dt = Math.max(0, now - this.at) / 1000
    this.at = now
    this.tokens = Math.min(this.burst, this.tokens + dt / this.refillS)
  }
}
