import { ARCH_CLOCKS_GAP_MS } from '../../../shared/protocol'
import { PUBLIC_ROOM_TTL_MS, publicRoomClock, type PublicRoomClock } from '../../../shared/publicRooms'
import { archDestinationRoom } from './archCrossing'
import { clockHour } from './archSeats'
import type { ArchDestination } from './contract'

/** A little over the room's own limit, which counts from when it heard the last question. */
const ASK_GAP_MS = ARCH_CLOCKS_GAP_MS + 2000
/** Two looks long. After that somebody over there may well have left, or set another hour. */
const KEEP_MS = 2 * PUBLIC_ROOM_TTL_MS

/**
 * The hours in a private group's other worlds, for its rings (#993). No directory lists them, so the page asks the room it
 * is in, naming none: on coming near a ring, and now and then while it stays there, for somebody in the far world may
 * set another hour. Without an answer (nobody there, no connection, an older server) the ring follows the rule for an empty world.
 */
export class ArchClocks {
  /** By the room they were told for, so that no other world's hour is taken for it. */
  private readonly clocks = new Map<string, { clock: PublicRoomClock; until: number }>()
  private room = ''
  private recipe = ''
  private near = false
  private held = false
  private asked = -Infinity
  private due = 0
  private answer?: () => void

  /** `here`: the private room the player is in, its world, and whether it is connected and knows the question `ask` sends. */
  constructor(
    private readonly here: () => { room: string; recipe: string; open: boolean },
    private readonly ask: (told: (clocks: unknown) => void) => void,
    private readonly now = () => performance.now(),
  ) {}

  /** Each frame, with the worlds the two rings lead to. A page that is paused or out of sight draws none, and so asks nothing. */
  approach(near: boolean, [next, previous]: readonly ArchDestination[]): void {
    const { room, recipe, open } = this.here(), now = this.now()
    if (room !== this.room || recipe !== this.recipe) {
      this.room = room
      this.recipe = recipe
      this.near = false
      this.due = 0
      this.answer = undefined
    }
    if (!this.held) for (const [name, { until }] of this.clocks) if (now >= until) this.clocks.delete(name)
    if (!open) this.due = 0 // The first thing to ask once the line is back.
    if (near && !this.near) this.due = Math.min(this.due, this.asked + ASK_GAP_MS)
    this.near = near
    if (!near || !open || this.held || now < this.due || !next || !previous) return
    this.asked = now
    this.due = now + ASK_GAP_MS
    const rooms = [next, previous].map(to => this.roomOf(to.recipe))
    this.ask(clocks => {
      // Another world stands here by now, and its rings lead elsewhere.
      const at = this.here(), told = this.now()
      if (at.room !== room || at.recipe !== recipe || !Array.isArray(clocks)) return
      const take = (): void => {
        this.due = now + PUBLIC_ROOM_TTL_MS
        rooms.forEach((name, i) => this.keep(name, clocks[i], told))
      }
      if (this.held) this.answer = take
      else take()
    })
  }

  /** A place is kept in the far room: the driver goes in with the hour they see, as at a public ring (`ArchPreviews.reserve`). */
  reserve(held: boolean): void {
    this.held = held
    const { answer } = this
    if (held || !answer) return
    this.answer = undefined
    answer()
  }

  /** The crossing has begun. What the opening shows stays as it is until the far world is there. */
  close(): void {
    this.held = false
    this.answer = undefined
  }

  /** On the way out, with others staying behind: this world's own clock, for the ring that leads back. */
  leave(clock: PublicRoomClock): void {
    const { room, recipe } = this.here()
    if (this.roomOf(recipe) === room) this.keep(room, clock, this.now())
  }

  /** The hour at `now` (room seconds) in that world's room, by its own clock, or null when that is not known. */
  hour({ recipe }: ArchDestination, now: number): number | null {
    const told = this.clocks.get(this.roomOf(recipe))
    return told ? clockHour(told.clock, recipe, now) : null
  }

  private roomOf(recipe: string): string {
    const { room, recipe: from } = this.here()
    return archDestinationRoom(room, from, recipe)?.room ?? ''
  }

  private keep(room: string, raw: unknown, at: number): void {
    const clock = publicRoomClock(raw)
    if (clock) this.clocks.set(room, { clock, until: at + KEEP_MS })
    else this.clocks.delete(room)
  }
}
