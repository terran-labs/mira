import { publicAvailabilitySlot, publicRoomAddress, type PublicRoomRow } from './publicRooms'
import { cleanRecipeId } from './recipes'

export type PublicSearchRoom = Pick<PublicRoomRow, 'room' | 'recipeId' | 'slot' | 'joinable'>
export const PUBLIC_SEARCH_LIMIT = 12
export const PUBLIC_SEARCH_QUERY_MAX = 64
export const PUBLIC_SEARCH_BODY_MAX = 512

export interface PublicSearchHit {
  kind: 'world' | 'player'
  label: string
  world: string
  room: PublicSearchRoom
}

export function foldPublicSearch(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/gu, ' ')
}

export function publicSearchQuery(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > PUBLIC_SEARCH_QUERY_MAX) return null
  const query = foldPublicSearch(value)
  return query.length <= PUBLIC_SEARCH_QUERY_MAX && /[\p{L}\p{N}]/u.test(query) ? query : null
}

export function publicPlayerQuery(query: string): boolean {
  return (query.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 3
}

export function publicSearchPrefix(text: string): string {
  return (text.match(/[\p{L}\p{N}]/gu) ?? []).slice(0, 3).join('')
}

export function isPublicSearchRoom(value: unknown): value is PublicSearchRoom {
  if (!value || typeof value !== 'object') return false
  const room = value as Partial<PublicSearchRoom>
  const recipe = cleanRecipeId(room.recipeId)
  const address = typeof room.room === 'string' && room.room.length <= 128 ? publicRoomAddress(room.room) : null
  return recipe !== null && recipe === room.recipeId && address !== null &&
    publicAvailabilitySlot(recipe, address) === room.slot && typeof room.joinable === 'boolean'
}
