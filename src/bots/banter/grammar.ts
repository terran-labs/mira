/**
 * Template expansion for bot lines. No DOM, no Three.js: tests run it by the thousand.
 *
 *   {name}       a slot from the context (speaker, the other bot, the player, a place...)
 *   {@frag}      a fragment list from FRAGMENTS, expanded recursively
 *   [a|b|c]      pick one, inline; may nest and contain slots
 *
 * Picking never repeats a template within a session until its pool is used up (`Picker`).
 */
import { FRAGMENTS } from './data/fragments'

export type Rand = () => number
export type Context = Record<string, string | number | undefined>

export const pickOne = <T>(items: readonly T[], r: Rand): T => items[Math.floor(r() * items.length) % items.length]

/** Expand one template. Unknown slots become empty and a double space is tidied. */
export function expand(template: string, ctx: Context, r: Rand, depth = 0): string {
  if (depth > 6) return template
  let s = template
  // Innermost alternations first, so "[a|[b|c]]" works.
  for (let guard = 0; guard < 40 && s.includes('['); guard++) {
    const next = s.replace(/\[([^[\]]*)\]/, (_, body: string) => pickOne(body.split('|'), r))
    if (next === s) break
    s = next
  }
  if (s.indexOf('{@') !== -1) {
    s = s.replace(/\{@([a-zA-Z]+)\}/g, (_, key: string, at: number, whole: string) => {
      const list = FRAGMENTS[key]
      if (!list) return ''
      const text = expand(pickOne(list, r), ctx, r, depth + 1)
      // Mid-sentence, a fragment written as a sentence of its own starts in lower case
      // ("Mind you, my instructor..."), unless it starts with "I" or an acronym.
      const before = whole.slice(0, at).trimEnd()
      const midSentence = before.length > 0 && !/[.!?:]$/.test(before)
      return midSentence && /^[A-Z](?:[a-z]|\s)/.test(text) && !/^I\b/.test(text) ? text[0].toLowerCase() + text.slice(1) : text
    })
  }
  if (s.indexOf('{') !== -1) {
    s = s.replace(/\{([a-zA-Z]+)\}/g, (_, key: string) => {
      const v = ctx[key]
      return v === undefined ? '' : String(v)
    })
  }
  return tidy(s)
}

/** Collapse doubled spaces, fix " ," and capitalise the first letter. */
export function tidy(s: string): string {
  const t = s.replace(/\s+/g, ' ').replace(/\s+([,.!?;:])/g, '$1').trim()
  return t ? t[0].toUpperCase() + t.slice(1) : t
}

const ORDINALS = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'] as const

/** English ordinal for callbacks: 2 -> "second". */
export function ordinal(n: number): string {
  if (n < ORDINALS.length) return ORDINALS[n]
  // Past a dozen nobody is counting precisely any more.
  return 'umpteenth'
}

/**
 * Chooses templates without repeats: each pool remembers what it has used, and only starts
 * again once every template in it has been said. The whole session also remembers each
 * finished line, so two templates cannot produce the same words twice.
 */
export class Picker {
  private readonly used = new Map<string, Set<number>>()
  /** Order of use in the current round, per pool. */
  private readonly order = new Map<string, number[]>()
  private readonly said = new Set<string>()

  constructor(private readonly r: Rand) {}

  /** A fresh template index from `pool` (key `key`), or -1 when the pool is empty. */
  index(key: string, size: number): number {
    if (size <= 0) return -1
    let used = this.used.get(key), order = this.order.get(key)
    if (!used || !order) { this.used.set(key, (used = new Set())); this.order.set(key, (order = [])) }
    if (used.size >= size) {
      // A new round. The most recent half of the last one sits it out, so a line can never
      // come straight back at the turn of a round.
      const half = Math.floor(size / 2)
      const start = order.length - half
      used.clear()
      if (half > 0) {
        for (let k = 0; k < half; k++) {
          const val = order[start + k]
          order[k] = val
          used.add(val)
        }
        order.length = half
      } else {
        order.length = 0
      }
    }
    const freeCount = size - used.size
    let target = Math.floor(this.r() * freeCount) % freeCount
    let picked = 0
    for (let i = 0; i < size; i++) {
      if (used.has(i)) continue
      if (target === 0) { picked = i; break }
      target--
    }
    used.add(picked); order.push(picked)
    return picked
  }

  /** Templates in `key` not yet used in this round. */
  remaining(key: string, size: number): number {
    return size - (this.used.get(key)?.size ?? 0)
  }

  /** The last lines said, newest last: none of these is said again while it is here. */
  private readonly recent: string[] = []
  private readonly recentCounts = new Map<string, number>()
  private recentHead = 0
  static readonly RECENT = 80

  /**
   * Expand a fresh template from `pool`, trying a few times for words not said recently.
   * With `strict`, returns null rather than a recent line, so the caller can try elsewhere.
   */
  line(key: string, pool: readonly string[], ctx: Context, strict = false): string | null {
    if (!pool.length) return null
    let fallback: string | null = null
    const maxAttempts = pool.length + 2 < 8 ? pool.length + 2 : 8
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const text = expand(pool[this.index(key, pool.length)], ctx, this.r)
      const isRecent = this.recentCounts.has(text)
      if (!isRecent && !this.said.has(text)) return this.remember(text)
      if (!isRecent) fallback ??= text
    }
    if (fallback) return this.remember(fallback)
    return strict ? null : this.remember(expand(pool[this.index(key, pool.length)], ctx, this.r))
  }

  private remember(text: string): string {
    this.said.add(text)
    if (this.recent.length < Picker.RECENT) {
      this.recent.push(text)
    } else {
      const evicted = this.recent[this.recentHead]
      const prevCount = (this.recentCounts.get(evicted) ?? 1) - 1
      if (prevCount <= 0) this.recentCounts.delete(evicted)
      else this.recentCounts.set(evicted, prevCount)
      this.recent[this.recentHead] = text
      this.recentHead = (this.recentHead + 1) % Picker.RECENT
    }
    this.recentCounts.set(text, (this.recentCounts.get(text) ?? 0) + 1)
    return text
  }

  /** Lines said this session, for tests. */
  get history(): ReadonlySet<string> { return this.said }
}
