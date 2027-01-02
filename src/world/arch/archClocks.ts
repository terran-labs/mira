import { ARCH_CLOCKS_GAP_MS } from '../../../shared/protocol'
import { PUBLIC_ROOM_TTL_MS, publicRoomClock, type PublicRoomClock } from '../../../shared/publicRooms'
import { archDestinationRoom, archGroupRecipe } from './archCrossing'
import { clockHour } from './archSeats'
import type { ArchDestination } from './contract'

/** A little over the room's own limit, which counts from when it heard the last question. */
const ASK_GAP_MS = ARCH_CLOCKS_GAP_MS + 2000

/**
 * The hours in a private group's other worlds, for its rings (#993). No directory lists them, so the page asks the room it
 * is in, naming none: on coming near a ring, and now and then while it stays there, for somebody in the far world may
 * set another hour. Without an answer (nobody there, no connection, an older server) the ring follows the rule for an empty world.
 */
export class ArchClocks {
  private readonly clocks = new Map<string, PublicRoomClock>()
  /** The group's own room, which every room of the group names. */
  private group = ''
  private room = ''
  private recipe = ''
  private near = false
  private held = false
  private asked = -Infinity
  private due = 0
  private answer?: () => void

  /** `here`: the private room the player is in, and its world. `ask` sends the question, or says that it cannot. */
  constructor(
    private readonly here: () => { room: string; recipe: string },
    private readonly ask: (told: (clocks: unknown) => void) => boolean,
    private readonly now = () => performance.now(),
  ) {}

  /** Each frame, with the worlds the two rings lead to. A page that is paused or out of sight draws none, and so asks nothing. */
  approach(near: boolean, [next, previous]: readonly ArchDestination[]): void {
    const { room, recipe } = this.here(), now = this.now()
    if (room !== this.room || recipe !== this.recipe) {
      // Come through a ring, or moved on. Another room has not been asked anything yet, and another group has other clocks.
      const group = archDestinationRoom(room, recipe, archGroupRecipe(room) ?? recipe)?.room ?? room
      if (group !== this.group) this.clocks.clear()
      if (room !== this.room) this.asked = -Infinity
      this.near = this.held = false
      this.answer = undefined
      this.group = group
      this.room = room
      this.recipe = recipe
    }
    if (near && !this.near) this.due = this.asked + ASK_GAP_MS
    this.near = near
    if (!near || this.held || now < this.due || !next || !previous) return
    const told = (clocks: unknown): void => {
      // Another world stands here by now, and its rings lead elsewhere.
      const at = this.here()
      if (at.room !== room || at.recipe !== recipe || !Array.isArray(clocks)) return
      const take = (): void => [next, previous].forEach(({ recipe }, i) => {
        const clock = publicRoomClock(clocks[i])
        if (clock) this.clocks.set(recipe, clock)
        else this.clocks.delete(recipe)
      })
      if (this.held) this.answer = take
      else take()
    }
    if (!this.ask(told)) return
    this.asked = now
    this.due = now + PUBLIC_ROOM_TTL_MS
  }

  /** A place is kept in the far room: the driver goes in with the hour they see, as at a public ring (`ArchPreviews.reserve`). */
  reserve(held: boolean): void {
    this.held = held
    const { answer } = this
    if (held || !answer) return
    this.answer = undefined
    answer()
  }

  /** The hour at `now` (room seconds) in that world's room, by its own clock, or null when that is not known. */
  hour({ recipe }: ArchDestination, now: number): number | null {
    const clock = this.clocks.get(recipe)
    return clock ? clockHour(clock, recipe, now) : null
  }
}
