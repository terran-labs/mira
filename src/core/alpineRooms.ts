/**
 * Which public Alpine rooms stood on the current ground when this visit was last in them (#1481).
 *
 * A public Alpine can still stand on the ground it was opened with, and only its welcome says so.
 * Until then, start in the mountains. A return uses the last ground the room sent.
 * The welcome still replaces the whole world if that memory has gone stale.
 */
import { params } from '../../shared/params'
import { createdPublicRoom, exactPublicBase, publicRoomAddress } from '../../shared/publicRooms'
import { currentAlpineGround, currentPlanet } from '../world/planets'

const rooms = new Map<string, boolean>()

/** Call once a room's own world has been applied. */
export function noteAlpineRoom(room: string | null | undefined): void {
  const address = room ? publicRoomAddress(room) : null
  const base = address && exactPublicBase(address)
  if (!address || base !== 'public-alpine') return
  const current = currentPlanet().id === 'alpine'
    && Object.entries(currentAlpineGround()).every(([id, value]) => params.get(id)?.value === value)
  rooms.set(address, current)
  // "Any seat" names only the planet: the player most likely comes back to the room they had.
  if (!createdPublicRoom(address)) rooms.set(base, current)
}

/** Prefer the last welcome, including an explicit old ground. The base name asks for any seat. */
export function onCurrentAlpineGround(room: string): boolean {
  return rooms.get(room) ?? (room === 'public-alpine' || exactPublicBase(room) === 'public-alpine')
}
