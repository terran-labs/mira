import { noticeIcon } from '../core/noticeAction'
/**
 * Parallel universes in play (net/parallel.ts): a full room sends the player to a fresh universe
 * of the world they were entering; the Players card offers one to anyone in the public
 * room, and from a universe the way back. Every move is the existing exit and entry flow: a
 * navigation to the room's entry address with autoplay, as a vehicle change by reload does.
 */
import { DEFAULT_ROOM, canonicalRoom, isDefaultRoom, writeRoom } from '../core/roomAddress'
import { arrivalLine, isParallelRoom, onRefused, parallelRoomName, putMove, storageWorks, takeMove, type RoomMove } from '../net/parallel'
import { ROOM_FULL_STATUS, forgetPublicSeat } from '../net'
import { extraPlanetName } from '../../shared/publicPlanetNames'
import { createdPublicRoom, exactPublicBase, publicSlot } from '../../shared/publicRooms'
import { recipeOfWorld } from '../core/publicWorlds'

export interface NoticeAction { icon: 'copy' | 'reload' | 'lobby'; label: string; run(): void }

/** What the loading veil says during a move (net/parallel.ts RoomMove): the main world only when it is the one asked for. */
export function moveVeilLine(move: Pick<RoomMove, 'reason' | 'asked'>): string {
  // Any public room, "lobby" or a planet's own (core/publicWorlds.ts), is the main world.
  const main = isDefaultRoom(move.asked)
  switch (move.reason) {
    case 'full': return 'This world is full. Opening a parallel universe of it.'
    case 'chosen': return 'Opening a parallel universe of this planet.'
    case 'returning': return main ? 'Trying the main world.' : 'Trying that world again.'
    case 'still-full': return main ? 'The main world is still full. Back to your parallel universe.' : 'That world is still full. Back to your parallel universe.'
  }
}
/**
 * Keep the loading veil up (index.html, html[data-room-move]) with `text` on its status line (or
 * the line it has, when null) until `onScreen()` says the game is showing or the page's failure
 * message shows. Never released on a timer: a lobby appearing a minute into an entry the player
 * did not cancel is worse than a line that says so. After 45 seconds the line becomes "This is
 * taking a while." with a Reload, the same as the veil's own inline watch (index.html), which
 * owns the hold on a page the move opened even if this script never arrives.
 */
export function holdVeil(text: string | null, onScreen: () => boolean, doc: Document = document): void {
  const root = doc.documentElement
  const veil = doc.querySelector<HTMLElement>('.boot-veil')
  const status = doc.querySelector<HTMLElement>('.boot-status')
  // Once the veil has said it is taking a while (index.html's own watch), that warning stays.
  let warned = !!doc.getElementById('move-reload')
  if (status && text !== null && !warned) status.textContent = text
  root.dataset.bootLate = ''
  root.dataset.roomMove = ''
  // The veil's 60-second failsafe animation has long finished for anyone who waited in the lobby.
  if (veil) veil.style.animation = 'none'
  const started = Date.now()
  let fatal = doc.getElementById('fatal')
  const timer = setInterval(() => {
    if (!fatal) fatal = doc.getElementById('fatal')
    const failed = !!fatal && fatal.style.display !== '' && fatal.style.display !== 'none'
    if (onScreen() || failed) { clearInterval(timer); delete root.dataset.roomMove; return }
    if (!warned && status && Date.now() - started > 45_000) {
      warned = true
      if (!doc.getElementById('move-reload')) {
        status.textContent = 'This is taking a while.'
        const reload = Object.assign(doc.createElement('button'), { id: 'move-reload', type: 'button', className: 'boot-retry', innerHTML: noticeIcon('reload') + 'Reload' })
        reload.addEventListener('click', () => location.reload())
        status.parentElement?.append(reload)
      }
    }
  }, 200)
}
/** The game is on screen: in play, past the descent, and not waiting behind the tap that lets sound start. */
export const gameOnScreen = (doc: Document = document): boolean => {
  if (doc.documentElement.dataset.boot === 'ready') return false
  const shell = doc.querySelector('.mira-shell')
  return !!shell && shell.classList.contains('is-playing') && !shell.classList.contains('is-descending')
}
/**
 * The line for a player seated on the next planet because the first was full (#1447, #2065);
 * null when `room` is not an overflow copy of `planet`.
 * Supports both legacy canonical-seed overflow rooms (via `extraPlanetName`) and modern rooms
 * whose own `currentName` differs from the primary planet's `first` name.
 */
export function nextPlanetLine(room: string | null, planet: { id: string; label: string }, first: string, nameSeed: number, currentName?: string): string | null {
  const legacy = extraPlanetName(room, planet.id, nameSeed)
  if (legacy) return `${first} is full, so you're on ${legacy}, the next ${planet.label} planet.`
  if (!room || createdPublicRoom(room)) return null
  const base = exactPublicBase(room)
  if (base !== `public-${planet.id}`) return null
  const slot = publicSlot(room.slice(base.length + 1))
  if (!slot || slot < 2 || !currentName) return null
  return first && first !== currentName
    ? `${first} is full, so you're on ${currentName}, the next ${planet.label} planet.`
    : `The main ${planet.label} planet is full, so you're on ${currentName}, the next ${planet.label} planet.`
}
export type UniverseState = { kind: 'public'; enter(): void } | { kind: 'parallel'; copy(): void; back(): void } | null
export interface UniverseDeps {
  /** The room this page asked for. */
  room(): string
  /** The entry address (LobbyAddress.playURL): the visit's own flags, ?v= included. */
  entryURL(): URL
  /** The current world's code (planets.ts encodeWorld). */
  world(): string
  navigate(url: URL, move: RoomMove): void
  notice(text: string, actions: NoticeAction[]): void
  setUniverse(state: UniverseState): void
  copyLink(): void
}

export class ParallelUniverses {
  /** Why this page is in its room, if it came here by a move; read once at start. */
  readonly arrived: RoomMove | null
  private welcomed = false
  private leaving = false
  constructor(private readonly d: UniverseDeps, arrived: RoomMove | null = takeMove()) { this.arrived = arrived }

  /** The entry address of `room` with this world: what a reload or a friend's link opens. */
  roomURL(room: string): URL {
    const url = this.d.entryURL()
    writeRoom(url, room)
    url.searchParams.delete('world'); url.searchParams.delete('planet'); url.searchParams.delete('seed')
    // A public room by its planet alone (core/publicWorlds.ts): a seed would open a universe of it.
    if (isDefaultRoom(room)) { const planet = recipeOfWorld(this.d.world()); if (planet) url.searchParams.set('planet', planet) }
    else url.searchParams.set('world', this.d.world())
    url.searchParams.set('autoplay', '1')
    return url
  }
  private go(url: URL, move: RoomMove): void {
    if (this.leaving) return
    this.leaving = true
    putMove(move)
    this.d.navigate(url, move)
  }

  /** Networking's join status. Returns true when the refusal was taken care of here. */
  onJoinStatus(message: string): boolean {
    if (message !== ROOM_FULL_STATUS) return false
    // No storage to carry the move: stay in the local play networking has already started.
    if (!storageWorks()) { this.d.notice("This world is full, so you're exploring on your own with bots.", []); return true }
    const next = onRefused(this.arrived, this.d.room())
    if (next.go === 'universe') this.go(this.roomURL(next.room), next.move)
    else if (next.go === 'back') {
      let safeBack: URL | null = null
      try {
        const parsed = new URL(next.url)
        if (parsed.origin === this.d.entryURL().origin) safeBack = parsed
      } catch { /* Corrupted storage URL falls back to a fresh parallel universe. */ }
      if (safeBack) this.go(safeBack, next.move)
      else this.go(this.roomURL(parallelRoomName()), { reason: 'full', asked: canonicalRoom(this.d.room()), hops: next.move.hops, at: next.move.at })
    }
    else this.d.notice("Every room we tried was full, so you're exploring on your own with bots.", [])
    return true
  }

  /** Each welcome: the arrival line once, and the card's room block. `next` says that the server moved the player on (nextPlanetLine). */
  onWelcome(next: string | null = null): void {
    const room = this.d.room()
    if (isDefaultRoom(room)) this.d.setUniverse({ kind: 'public', enter: () => this.enterUniverse() })
    else if (isParallelRoom(room)) this.d.setUniverse({ kind: 'parallel', copy: () => this.d.copyLink(), back: () => this.tryAgain(DEFAULT_ROOM) })
    else this.d.setUniverse(null)
    if (next) {
      this.welcomed = true
      this.d.notice(next, [
        { icon: 'copy', label: 'Copy link', run: () => this.d.copyLink() },
        // Without the seat this tab was just given, which would lead straight back here.
        { icon: 'reload', label: 'Try the main world again', run: () => { forgetPublicSeat(room); this.tryAgain(room) } },
      ])
      return
    }
    if (this.welcomed) return
    this.welcomed = true
    const line = arrivalLine(this.arrived)
    if (!line) return
    const actions: NoticeAction[] = [{ icon: 'copy', label: 'Copy link', run: () => this.d.copyLink() }]
    if (this.arrived?.reason === 'full') actions.push({ icon: 'reload', label: isDefaultRoom(this.arrived.asked) ? 'Try the main world again' : 'Try that room again', run: () => this.tryAgain(this.arrived!.asked) })
    this.d.notice(line, actions)
  }

  /** The card's button: a fresh universe of this world. */
  enterUniverse(): void {
    this.go(this.roomURL(parallelRoomName()), { reason: 'chosen', asked: canonicalRoom(this.d.room()), hops: 0, at: Date.now() })
  }
  /** One attempt at `room`; if it is full, back to this very universe, said once (onRefused). */
  tryAgain(room: string): void {
    this.go(this.roomURL(room), { reason: 'returning', asked: canonicalRoom(room), back: this.roomURL(this.d.room()).href, hops: 0, at: Date.now() })
  }
}
