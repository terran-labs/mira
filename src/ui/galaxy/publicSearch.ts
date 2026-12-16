import { BIOME_NAMES, RECIPE_IDS } from '../../../shared/recipes'
import {
  foldPublicSearch, isPublicSearchRoom, PUBLIC_SEARCH_LIMIT, publicPlayerQuery, publicSearchQuery,
  type PublicSearchHit, type PublicSearchRoom,
} from '../../../shared/publicSearch'

export interface PublicSearchResult {
  kind: 'world' | 'player'
  /** A local list key only. The exact public room is the destination. */
  id: string
  label: string
  detail: string
  room: PublicSearchRoom
}

let requestKey: string | undefined

export async function searchPublicRooms(input: string, signal: AbortSignal): Promise<readonly PublicSearchResult[]> {
  signal.throwIfAborted()
  const query = publicSearchQuery(input)
  if (query === null) return []
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)])
  requestKey ??= crypto.randomUUID().replaceAll('-', '')
  const response = await fetch('/public-rooms', {
    method: 'POST', cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
    headers: { 'content-type': 'application/json', 'x-mira-search-key': requestKey },
    body: JSON.stringify({ query }), signal: requestSignal,
  })
  if (!response.ok) throw new Error('Public search is unavailable')
  const body: { hits?: unknown } | null = await response.json()
  requestSignal.throwIfAborted()
  if (!Array.isArray(body?.hits) || body.hits.length > PUBLIC_SEARCH_LIMIT) throw new Error('Invalid public search response')

  const rows = new Map<string, PublicSearchResult>()
  for (const item of body.hits) {
    if (!item || typeof item !== 'object') continue
    const hit = item as Partial<PublicSearchHit>
    if ((hit.kind !== 'world' && hit.kind !== 'player') || !isPublicSearchRoom(hit.room) ||
        typeof hit.label !== 'string' || !hit.label.trim() || hit.label.length > 64 ||
        typeof hit.world !== 'string' || !hit.world.trim() || hit.world.length > 64) continue
    if (hit.kind === 'player' && (!publicPlayerQuery(query) || !foldPublicSearch(hit.label).startsWith(query) ||
      /^player \d+(?: \d+)?$/u.test(foldPublicSearch(hit.label)))) continue
    const { room, recipeId, slot, joinable } = hit.room
    const id = JSON.stringify([hit.kind, room, hit.label])
    const biome = BIOME_NAMES[RECIPE_IDS.indexOf(recipeId)]
    const place = hit.kind === 'player' ? `${hit.world} · ${biome}` : biome
    rows.set(id, { kind: hit.kind, id, label: hit.label, detail: joinable ? place : `${place} · Full`, room: { room, recipeId, slot, joinable } })
  }
  const results = [...rows.values()]
  const locations = new Map<string, number>()
  for (const result of results) {
    const name = JSON.stringify([result.kind, foldPublicSearch(result.label), result.detail])
    locations.set(name, (locations.get(name) ?? 0) + 1)
  }
  const order = new Map<string, number>()
  for (const result of results) {
    const name = JSON.stringify([result.kind, foldPublicSearch(result.label), result.detail])
    if ((locations.get(name) ?? 0) <= 1) continue
    const index = (order.get(name) ?? 0) + 1
    order.set(name, index)
    result.detail += ` · Match ${index}`
  }
  return results
}
