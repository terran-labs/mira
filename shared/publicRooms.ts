import { cleanRecipeId, type RecipeId } from './recipes'

export const MAX_PUBLIC_ROOMS = 1024
export const PUBLIC_ROOM_PAGE_SIZE = 24
export const PUBLIC_ROOM_TTL_MS = 45_000

export interface PublicRoomRow {
  room: string
  recipeId: RecipeId
  slot: number
  players: number
  active: number
  held: number
  capacity: number
  joinable: boolean
}

export interface PublicRoomPage {
  version: 1
  generatedAt: number
  ttlMs: number
  total: number
  rows: PublicRoomRow[]
  next: number | null
}

export interface PublicRankedRoomPage extends PublicRoomPage {
  rows: (PublicRoomRow & { availableSeats: number })[]
  next: null
  /** Continue the same ranking, or reload from the first page if this cursor expires. */
  nextCursor: string | null
}

export interface PublicRoomSummary {
  version: 1
  generatedAt: number
  ttlMs: number
  byRecipe: { recipeId: RecipeId; total: number; sample: PublicRoomRow[] }[]
}

export function publicSlot(value: string | null): number | null {
  if (value === null || !/^[1-9][0-9]{0,3}$/.test(value)) return null
  const slot = Number(value)
  return slot <= MAX_PUBLIC_ROOMS ? slot : null
}

export function publicRoomId(base: string, slot: number): string {
  return slot === 1 ? base : `${base}#${slot}`
}

/** Recognises the exact address namespace, including malformed slot suffixes. */
export function exactPublicBase(address: string): string | null {
  const hash = address.indexOf('#')
  if (hash < 0) return null
  const base = address.slice(0, hash)
  const recipe = base.slice(7)
  return base.startsWith('public-') && cleanRecipeId(recipe) === recipe ? base : null
}

/** Converts a player's exact public address to the Durable Object room ID. */
export function exactPublicRoom(address: string): string | null {
  const base = exactPublicBase(address)
  const slot = base && publicSlot(address.slice(base.length + 1))
  return base && slot ? publicRoomId(base, slot) : null
}

/** Converts an actual public room ID to an exact address suitable for sharing. */
export function publicRoomAddress(room: string): string | null {
  if (room.includes('#')) return exactPublicRoom(room) === room ? room : null
  return exactPublicBase(`${room}#1`) ? `${room}#1` : null
}
