/**
 * Where a player's hand-shaped ground is kept (#542): in this browser, per world, beside the
 * pieces they built. The terrain reads it at every generation (sculpt.ts, setSculptSource), so a
 * shaped world comes back shaped.
 */
import { worldSeed } from '../../shared/params'
import { currentPlanet } from '../world/planets'
import { parseSculpt, type SculptStamp } from '../world/terrain/sculpt'

/** The world a base is kept under: its planet and seed. Not its name, which its host may change with the base standing. */
export const buildKey = (planet = currentPlanet().id as string, seed = worldSeed.value): string => `${planet}:${seed}`

const STORE = 'mira.land.v1:'
const cache = new Map<string, readonly SculptStamp[]>()

export function landFor(key: string): readonly SculptStamp[] {
  const known = cache.get(key)
  if (known) return known
  let stamps: readonly SculptStamp[] = []
  try { stamps = parseSculpt(JSON.parse(localStorage.getItem(STORE + key) ?? 'null')) } catch { stamps = [] }
  // A handful of worlds at most are visited in one sitting.
  if (cache.size > 16) cache.clear()
  cache.set(key, stamps)
  return stamps
}

const round = (v: number) => Math.round(v * 10) / 10

export function saveLand(key: string, stamps: readonly SculptStamp[]): void {
  // Held as stored: the terrain is made with exactly what a reload reads back, and what a room
  // hands back compares equal to it (BuildMode.sameAsOwn).
  const kept = parseSculpt(stamps).map(s => ({ t: s.t, x: round(s.x), z: round(s.z), r: round(s.r), a: round(s.a) }))
  cache.set(key, kept)
  try {
    if (kept.length) localStorage.setItem(STORE + key, JSON.stringify(kept))
    else localStorage.removeItem(STORE + key)
  } catch { /* A full or forbidden store loses the save, never the session. */ }
}

/** The room's side of the question, as the stores need it (roomBuild.ts). */
export interface RoomSide {
  readonly live: boolean
  /** True when this player started the world: only their save becomes the room's. */
  readonly isBuilder: boolean
  readonly heldWorld: string | null
}
export interface RoomLand extends RoomSide { land(key: string): readonly SculptStamp[] | null }

/**
 * Outside a room that carries builds (an older room server), building is for a world the player
 * has to themself (#542): with anyone else there the world is exactly what its seed makes for
 * everyone, so no guest ever sees a host driving on ground or decks that are not there for them.
 */
export function buildAllowed(othersInRoom: number): boolean {
  return !(othersInRoom > 0)
}

/**
 * Whose build the world is made with, for any part of it (ground, plants, paths, pieces).
 *  - In a room that carries builds: the room's, for everyone. Whoever started the world brings their
 *    own while the room holds nothing for it yet, which build mode then sends (BuildMode.takeUp).
 *  - Otherwise the player's own when alone, none in company.
 * `held` is the room's part for this world, null when the room holds none or it has not arrived.
 */
export function inPlay<T>(key: string, othersInRoom: number, room: RoomSide | undefined, held: T | null | undefined, own: () => T, none: T): T {
  if (room?.live) {
    if (room.heldWorld === key) return held ?? none
    return room.isBuilder ? own() : none
  }
  return buildAllowed(othersInRoom) ? own() : none
}

/** The stamps the terrain should generate with (inPlay). */
export function landInPlay(key: string, othersInRoom: number, room?: RoomLand): readonly SculptStamp[] {
  return inPlay(key, othersInRoom, room, room?.land(key), () => landFor(key), NO_LAND)
}
const NO_LAND: readonly SculptStamp[] = []
