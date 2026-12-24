/**
 * How a room appears in an address and in words.
 *
 * The public room was one room called "lobby" on the wire and in storage; older frozen clients
 * still join it. Current clients join a public room per planet, "public-<recipe>"
 * (core/publicWorlds.ts), and never "lobby". People never see that name: an address for the
 * public room carries no ?room= at all, and the interface calls it the public room. Any other
 * room keeps ?room=<name>, which is what makes it joinable.
 */

import { exactPublicBase, publicRoomAddress } from '../../shared/publicRooms'

/** The former shared lobby's internal name. */
export const DEFAULT_ROOM = 'lobby'

const NON_ROOM_RE = /[^a-z0-9_-]+/g
const TRIM_DASH_RE = /^-+|-+$/g
const PARALLEL_ROOM_RE = /^p-[a-z0-9]{22}$/

/** The server's room name rules (server/util.ts roomName): one room, however it is typed. */
export function canonicalRoom(room: string): string {
  const address = room.trim().toLowerCase()
  if (exactPublicBase(address)) return address
  return address.replace(NON_ROOM_RE, '-').replace(TRIM_DASH_RE, '').slice(0, 32) || DEFAULT_ROOM
}

/**
 * True for a public room: no room at all, old links that said ?room=lobby, and a planet's public
 * room by its internal name, "public-<recipe>" (core/publicWorlds.ts). None is ever written into
 * an address. DEFAULT_ROOM stays the sentinel for "the public room of whichever planet".
 */
export function isDefaultRoom(room: string | null | undefined): boolean {
  if (!room || !room.trim()) return true
  const canonical = canonicalRoom(room)
  return canonical === DEFAULT_ROOM || (!canonical.includes('#') && publicRoomAddress(canonical) !== null)
}

/** The room an address asks for. No ?room= means the public room. */
export function roomFromQuery(query: URLSearchParams): string {
  return query.get('room')?.trim().slice(0, 64) || DEFAULT_ROOM
}

/**
 * True when a link asked the player into this room (#1004). An invite names its room, or for a
 * public room only its planet (ui/LobbyAddress.ts, inviteAddress), so an ordinary planet link
 * counts too: nothing in it tells the two apart. `autoplay` marks the page's own reload.
 */
export function linkInvitesTo(link: URLSearchParams, room: string, planet: string): boolean {
  if (link.has('autoplay')) return false
  const asked = roomFromQuery(link)
  if (!isDefaultRoom(asked)) return canonicalRoom(asked) === canonicalRoom(room)
  return link.get('planet')?.trim().toLowerCase() === planet
}

/** Write `room` into `url`: the public room is written as no parameter. Returns `url`. */
export function writeRoom(url: URL, room: string): URL {
  if (isDefaultRoom(room)) url.searchParams.delete('room')
  else url.searchParams.set('room', room)
  return url
}

/** The room in words for people: "Public room" for the default, otherwise its name. */
/** A parallel universe (net/parallel.ts, "p-" and 22 random characters) is never named in words. */
export function roomLabel(room: string): string {
  if (!room.trim()) return 'Public room'
  const canonical = canonicalRoom(room)
  if (isDefaultRoom(canonical) || exactPublicBase(canonical)) return 'Public room'
  return PARALLEL_ROOM_RE.test(canonical) ? 'Parallel universe' : room
}
