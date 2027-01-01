import { isDefaultRoom, writeRoom } from '../core/roomAddress'
import { recipeOfWorld } from '../core/publicWorlds'
import { createdPublicRoom, exactPublicBase } from '../../shared/publicRooms'
import { isVanityAliasPath, stripVanityPath } from '../../shared/vanityAliases'

/**
 * The address bar. Keeps what the page was opened with (the entry URL, needed to resume or
 * reload into a world) separate from what the bar shows. No navigation occurs.
 *
 * - Galaxy lobby: the bar has no query at all, except on arrival by a link that names a room, world
 *   or planet: the link stays until the player enters, so a reload, a discarded tab, a handover to
 *   another browser or a copied address keeps the invite (#984).
 * - In a world in the public room: no ?room=, and no ?world=, ?planet= or ?seed= either. The
 *   room holds its world for everyone in it, and a reload resumes from the tab's saved session
 *   (src/core/resume.ts), so neither needs the address. The entry URL keeps them for reloads
 *   the game makes itself. Everything else the player typed (?v=, ?wordmark=, ?gfx= and other
 *   flags) stays as typed.
 * - In a world in another room: ?room=<name> plus the entry query, as it is what makes the
 *   room joinable.
 *
 * An old ?room=lobby link is read as the public room and the bar is cleaned at once.
 * A query-based frozen version is restored in play; reloading the cleaned root lobby
 * intentionally requests latest. Frozen pathnames stay intact.
 */
export class LobbyAddress {
  private retained: URL
  private returnAddress?: URL
  private lobby = false
  private returnedFromForge = false
  /** The last address this class wrote, to tell its own writes from a change made in play. */
  private written: string

  constructor(
    private readonly location: Pick<Location, 'href'>,
    private readonly history: Pick<History, 'state' | 'replaceState'>,
  ) {
    this.retained = withoutDefaultRoom(new URL(location.href))
    this.written = location.href
    this.replace(this.retained)
  }

  /** The address to reload or resume into a world with: the entry intent, never ?room=lobby. */
  playURL(): URL {
    if (!this.lobby) this.capture()
    return new URL(this.retained.href)
  }

  vehicleReloadURL(room: string, planet: string): URL {
    const url = this.playURL()
    if (isDefaultRoom(room)) {
      url.searchParams.delete('world')
      url.searchParams.delete('seed')
      url.searchParams.set('planet', planet)
    }
    url.searchParams.set('autoplay', '1')
    return url
  }

  /**
   * The player changed vehicle: the one the page was opened in is no longer what they asked for. Left in the address, it
   * made a reload refuse the place they had driven to (src/core/resume.ts, #1181).
   */
  dropVehicle(): void {
    if (!this.lobby) this.capture()
    if (!this.retained.searchParams.has('vehicle')) return
    this.retained.searchParams.delete('vehicle')
    if (!this.lobby) this.replace(visiblePlayURL(this.retained))
  }

  /** Consume the one-shot link in both the address bar and the retained play intent. */
  closeForge(): void {
    this.retained.searchParams.delete('forge')
    this.returnedFromForge = true
    this.lobby = true
    this.replace(this.retained)
  }

  /**
   * Remove stale created/exact public room parameters immediately when a reload or refresh lands
   * in the lobby, while keeping unrelated diagnostic switches intact until full lobby settle (#1668).
   */
  clearStalePublicRoom(): void {
    const room = this.retained.searchParams.get('room')
    if (room === null || exactPublicBase(room) === null) return
    this.retained.pathname = stripVanityPath(this.retained.pathname)
    this.retained.searchParams.delete('room')
    for (const key of ROOM_HELD) this.retained.searchParams.delete(key)
    this.replace(this.retained)
  }

  /** The lobby this page opened on: a link to somewhere stays in the bar until it has been used (#984). */
  arriveInLobby(): void {
    if (INVITES.some(key => this.retained.searchParams.has(key)) || isVanityAliasPath(this.retained.pathname)) return
    this.showLobby()
  }

  showLobby(): void {
    if (this.returnedFromForge) return
    if (!this.lobby) this.capture()
    this.lobby = true
    const clean = new URL(this.retained.href)
    clean.pathname = stripVanityPath(clean.pathname)
    clean.search = ''; clean.hash = ''
    this.replace(clean)
  }

  /** An explicit exit consumes the link. Only returning to the same room can restore its world. */
  leaveWorld(): void {
    this.returnedFromForge = false
    this.showLobby()
    for (const key of ['autoplay', 'meet', 'time']) this.retained.searchParams.delete(key)
    this.returnAddress = this.retained
    this.retained = new URL(this.returnAddress.href)
    for (const key of ['room', ...ROOM_HELD]) this.retained.searchParams.delete(key)
  }

  showPlay(room?: string, world?: string): void {
    this.returnedFromForge = false
    const url = this.returnAddress && this.returnAddress.searchParams.get('room') === room
      ? this.returnAddress : this.playURL()
    this.returnAddress = undefined
    url.pathname = stripVanityPath(url.pathname)
    if (room !== undefined) {
      const previous = url.searchParams.get('room')
      if (world !== undefined || (previous !== room && (createdPublicRoom(previous) || exactPublicBase(room)))) {
        for (const key of ROOM_HELD) url.searchParams.delete(key)
      }
      writeRoom(url, room)
    }
    if (world !== undefined) url.searchParams.set('world', world)
    this.retained = url
    this.lobby = false
    this.replace(visiblePlayURL(url))
  }

  /** Invite/QR generation must not derive a frozen version from the cleaned bar. */
  inviteURL(room: string, world: string): string {
    return inviteAddress(this.playURL(), room, world)
  }

  /** Someone changed the bar in play (not us): that is the new intent. */
  private capture(): void {
    if (this.location.href !== this.written) this.retained = withoutDefaultRoom(new URL(this.location.href))
  }

  private replace(url: URL): void {
    if (url.href !== this.location.href) this.history.replaceState(this.history.state, '', url.href)
    this.written = this.location.href
  }
}

/** World intent the public room already holds; shown only for other rooms. */
const ROOM_HELD = ['world', 'planet', 'seed']
/** What makes a link an invite to somewhere (inviteAddress writes these). */
const INVITES = ['room', 'world', 'planet']

const MULTI_SLASH = /\/{2,}/g

function withoutDefaultRoom(url: URL): URL {
  const room = url.searchParams.get('room')
  if (room !== null && isDefaultRoom(room)) url.searchParams.delete('room')
  // The entry campaign tag is read once for analytics (src/net/analytics.ts entryRef) and
  // never shown, reloaded with or passed on in an invite.
  url.searchParams.delete('ref')
  return url
}

/** What the bar shows in a world. Exported for tests. */
export function visiblePlayURL(entry: URL): URL {
  const url = withoutDefaultRoom(new URL(entry.href))
  url.pathname = stripVanityPath(url.pathname)
  if (!url.searchParams.has('room')) for (const key of ROOM_HELD) url.searchParams.delete(key)
  return url
}

/**
 * A link into a room from `entry`'s page: its path, its pinned ?v=, the room (none for the
 * public room) and the world, so an empty room rebuilds the same one.
 */
export function inviteAddress(entry: URL, room: string, world?: string): string {
  // The path with repeated slashes collapsed: "//" alone would read as a link to another host,
  // and an address like https://mira.cc// threw here at startup.
  const pathname = stripVanityPath(entry.pathname.replace(MULTI_SLASH, '/'))
  const url = new URL(pathname, entry.origin)
  const version = entry.searchParams.get('v')
  if (version !== null) url.searchParams.set('v', version)
  writeRoom(url, room)
  // A public room is its planet's canonical world (core/publicWorlds.ts): the link names the planet
  // only, so a seed in it would open a parallel universe of that seed instead.
  if (world && isDefaultRoom(room)) { const planet = recipeOfWorld(world); if (planet) url.searchParams.set('planet', planet) }
  else if (world) url.searchParams.set('world', world)
  return url.href
}
