import { params } from './params'
import { MAX_ROOM_PLAYERS } from './protocol'
import { cleanRecipeId, type RecipeId } from './recipes'

export const MAX_PUBLIC_ROOMS = 1024
export const MAX_CREATED_PUBLIC_ROOMS = 1024
/**
 * Soft human crowd target per public room for `?meet=<animal>` arrivals (#1274).
 * Set to `MAX_ROOM_PLAYERS` (12) for all worlds per owner direction (25 Dec 2026),
 * so every public room fills cleanly to 12 players before overflowing to #2, #3, ..., #1024
 * (up to 12,288 concurrent visitors per planet) while deterministic multi-ring arrival slots
 * keep all 12 simultaneous arrivals cleanly separated with 0% spawn-pad fallback.
 */
export const MEET_ROOM_SOFT_CAP = MAX_ROOM_PLAYERS
export const MAX_PUBLIC_DIRECTORY_SLOT = MAX_PUBLIC_ROOMS + MAX_CREATED_PUBLIC_ROOMS
export const PUBLIC_ROOM_PAGE_SIZE = 24
export const PUBLIC_ROOM_TTL_MS = 45_000
export const PUBLIC_ROOM_AVAILABILITY_TTL_MS = 30_000

/** Public rooms stay on the same planet through brief disconnects. */
export const PUBLIC_EMPTY_MS = 15_000

export interface PublicPlanetSeeds {
  seed: number
  nameSeed: number
}

/**
 * A room's day, as its settings hold it. An hour. The moment it was that hour, in room seconds, 0 in a world
 * that started over by itself. And the seconds in a day: 0 stopped, below 0 the planet's own day, and at
 * least that many seconds.
 * From it anyone can work out the hour there now, however old the copy is, until somebody in the room sets another.
 */
export type PublicRoomClock = readonly [hour: number, at: number, dayLength: number]

/** A clock from outside, rounded to what an eye could tell, or undefined when it is missing or makes no sense. */
export function publicRoomClock(raw: unknown): PublicRoomClock | undefined {
  if (!Array.isArray(raw)) return undefined
  const [hour, at, day] = raw as number[]
  if (!Number.isFinite(hour) || !Number.isFinite(at) || !Number.isFinite(day)) return undefined
  // Kept inside the settings' own limits, as every page keeps them: an hour of 25 is midnight there, and so it is here.
  const most = (id: string) => params.get(id)?.def.max ?? Infinity
  return [
    Math.round(Math.max(0, Math.min(24, hour)) * 1000) / 1000,
    Math.round(Math.max(0, Math.min(most('sun.dayEpoch'), at)) * 10) / 10,
    Math.round(Math.max(-most('sun.dayFloor'), Math.min(most('sun.dayLength'), day)) * 10) / 10,
  ]
}

export interface PublicRoomRow extends Partial<PublicPlanetSeeds> {
  room: string
  recipeId: RecipeId
  slot: number
  players: number
  active: number
  held: number
  capacity: number
  joinable: boolean
  /** The live name, including any host rename. */
  name?: string
  /** Absent from a room or a server that does not tell it. */
  clock?: PublicRoomClock
}

export interface PublicWorldProposal {
  recipeId: RecipeId
  seed: number
  nameSeed: number
  attempt: string
}

export interface CreatedPublicWorld {
  room: string
  recipeId: RecipeId
  seed: number
  nameSeed: number
  expiresAt: number
}

export type PublicWorldCreationError = 'invalid-proposal' | 'proposal-conflict' | 'attempt-mismatch' | 'capacity'

const WORLD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function isPublicWorldAttempt(value: unknown): value is string {
  return typeof value === 'string' && WORLD_UUID.test(value)
}

export function createdPublicRoom(room: string | null | undefined): { recipeId: RecipeId; slot: number } | null {
  if (typeof room !== 'string') return null
  const match = /^public-([a-z0-9]+)#([1-9][0-9]{3})~([0-9a-f-]+)$/.exec(room)
  if (!match || !WORLD_UUID.test(match[3])) return null
  const recipeId = cleanRecipeId(match[1])
  const slot = Number(match[2])
  return recipeId === match[1] && slot > MAX_PUBLIC_ROOMS && slot <= MAX_PUBLIC_DIRECTORY_SLOT ? { recipeId, slot } : null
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

/** A successful batch accounts for every requested address, including absent rooms. */
export interface PublicRoomAvailability {
  version: 1
  kind: 'availability'
  recipeId: RecipeId
  generatedAt: number
  ttlMs: number
  addresses: string[]
  rows: PublicRankedRoomPage['rows']
}

export interface PublicRoomSummary {
  /** Empty base rooms still within their return window. Never counted as occupied. */
  returning?: (PublicPlanetSeeds & { recipeId: RecipeId; until: number; clock?: PublicRoomClock })[]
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

export function publicDirectorySlot(value: string | null): number | null {
  if (value === null || !/^[1-9][0-9]{0,3}$/.test(value)) return null
  const slot = Number(value)
  return slot <= MAX_PUBLIC_DIRECTORY_SLOT ? slot : null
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
  if (createdPublicRoom(address)) return address
  const base = exactPublicBase(address)
  const slot = base && publicSlot(address.slice(base.length + 1))
  return base && slot ? publicRoomId(base, slot) : null
}

/** Converts an actual public room ID to an exact address suitable for sharing. */
export function publicRoomAddress(room: string): string | null {
  if (room.includes('#')) return exactPublicRoom(room) === room ? room : null
  return exactPublicBase(`${room}#1`) ? `${room}#1` : null
}

/** Resolve only canonical exact addresses for this biome, including the anchor's #1. */
export function publicAvailabilitySlot(recipe: RecipeId, address: string): number | null {
  if (exactPublicBase(address) !== `public-${recipe}`) return null
  const room = exactPublicRoom(address)
  if (!room || publicRoomAddress(room) !== address) return null
  return createdPublicRoom(room)?.slot ?? publicSlot(address.slice(address.indexOf('#') + 1))
}
