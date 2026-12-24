import { PUBLIC_SEARCH_LIMIT, PUBLIC_SEARCH_QUERY_MAX, publicPlayerQuery, publicSearchQuery, type PublicSearchHit } from '../shared/publicSearch'
import { postKey } from './analytics'
import { sha256Hex } from './log'

/** Search uses a separate page-key budget from one-off health reports. */
export class PublicSearchRate {
  private readonly counts = new Map<string, number>()
  private total = 0
  private minute = -1

  constructor(private readonly now: () => number) {}

  allow(key: string): boolean {
    const minute = Math.floor(this.now() / 60_000)
    if (minute !== this.minute) {
      this.minute = minute
      this.counts.clear()
      this.total = 0
    }
    const count = this.counts.get(key) ?? 0
    if (count >= 60 || this.total >= 300) return false
    this.counts.set(key, count + 1)
    this.total++
    return true
  }
}

const searchRate = new PublicSearchRate(Date.now)
export function allowPublicSearch(key: unknown): boolean {
  const cleaned = postKey(key)
  return Boolean(cleaned && searchRate.allow(cleaned))
}

export function readSearchQuery(body: string | null): string | null {
  if (!body) return null
  try {
    return publicSearchQuery(JSON.parse(body)?.query)
  } catch {
    return null
  }
}

/** Store room candidates under short prefixes. No player name or identifier belongs in the registry. */
export class PublicPrefixIndex {
  private readonly prefixes = new Map<string, Set<string>>()
  private readonly rooms = new Map<string, ReadonlySet<string>>()

  replace(room: string, prefixes: readonly string[]): void {
    const before = this.rooms.get(room)
    if (!before && !prefixes.length) return
    const after = new Set(prefixes)
    if (before && before.size === after.size && prefixes.every(key => before.has(key))) return
    for (const key of before ?? []) {
      if (after.has(key)) continue
      const rooms = this.prefixes.get(key)!
      rooms.delete(room)
      if (!rooms.size) this.prefixes.delete(key)
    }
    for (const key of after) {
      if (before?.has(key)) continue
      const rooms = this.prefixes.get(key) ?? new Set<string>()
      rooms.add(room)
      this.prefixes.set(key, rooms)
    }
    if (after.size) this.rooms.set(room, after)
    else this.rooms.delete(room)
  }

  matching(key: string): Iterable<string> {
    return this.prefixes.get(key) ?? []
  }
}

const HINT_SIZE = 12
const HINT = /^[a-f0-9]{12}$/

/** A hint can pick a candidate, never authorize a match. The room compares the name live. */
export function searchPlayerHint(kind: 'exact' | 'prefix', query: string): string {
  return sha256Hex(`public-search:${kind}:${query}`).slice(0, HINT_SIZE)
}

/** The input is already folded; compute the list only when eligible room names change. */
export function playerSearchHints(name: string): string[] {
  const hints: string[] = []
  let query = ''
  for (const char of name) {
    if (query.length + char.length > PUBLIC_SEARCH_QUERY_MAX) break
    query += char
    if (char !== ' ' && publicPlayerQuery(query)) hints.push(searchPlayerHint('prefix', query))
  }
  if (query === name && hints.length) hints.push(searchPlayerHint('exact', name))
  return hints
}

export function cleanSearchPrefixes(value: unknown, cap: number): string[] {
  if (!Array.isArray(value) || value.length > cap * (PUBLIC_SEARCH_QUERY_MAX + 1)) return []
  return value.filter((key): key is string => typeof key === 'string' && HINT.test(key))
}

export function publicSearchResponse(worlds: readonly PublicSearchHit[], players: readonly PublicSearchHit[]): Response {
  const playerCount = Math.min(players.length, Math.max(6, PUBLIC_SEARCH_LIMIT - worlds.length))
  return Response.json({ hits: [...worlds.slice(0, PUBLIC_SEARCH_LIMIT - playerCount), ...players.slice(0, playerCount)] },
    { headers: { 'cache-control': 'no-store' } })
}
