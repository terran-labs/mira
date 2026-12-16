import { PUBLIC_SEARCH_LIMIT, publicSearchPrefix, publicSearchQuery, type PublicSearchHit } from '../shared/publicSearch'
import { postKey, PostLimiter } from './analytics'

const searchRate = new PostLimiter(() => Date.now())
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
  private readonly rooms = new Map<string, readonly string[]>()

  replace(room: string, prefixes: readonly string[]): void {
    const before = this.rooms.get(room) ?? []
    if (before.length === prefixes.length && before.every(key => prefixes.includes(key))) return
    const after = [...new Set(prefixes)]
    for (const key of before) {
      if (after.includes(key)) continue
      const rooms = this.prefixes.get(key)!
      rooms.delete(room)
      if (!rooms.size) this.prefixes.delete(key)
    }
    for (const key of after) {
      if (before.includes(key)) continue
      const rooms = this.prefixes.get(key) ?? new Set<string>()
      rooms.add(room)
      this.prefixes.set(key, rooms)
    }
    if (after.length) this.rooms.set(room, after)
    else this.rooms.delete(room)
  }

  matching(query: string): Iterable<string> {
    return this.prefixes.get(publicSearchPrefix(query)) ?? []
  }
}

export function cleanSearchPrefixes(value: unknown, cap: number): string[] {
  if (!Array.isArray(value) || value.length > cap) return []
  return [...new Set(value.filter((key): key is string =>
    typeof key === 'string' && /^[\p{L}\p{N}]{3}$/u.test(key) && publicSearchQuery(key) === key))]
}

export function publicSearchResponse(worlds: readonly PublicSearchHit[], players: readonly PublicSearchHit[]): Response {
  const playerCount = Math.min(players.length, Math.max(6, PUBLIC_SEARCH_LIMIT - worlds.length))
  return Response.json({ hits: [...worlds.slice(0, PUBLIC_SEARCH_LIMIT - playerCount), ...players.slice(0, playerCount)] },
    { headers: { 'cache-control': 'no-store' } })
}
