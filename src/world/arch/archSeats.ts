import { createdPublicRoom, exactPublicRoom, MAX_PUBLIC_ROOMS, PUBLIC_EMPTY_MS, type PublicPlanetSeeds, type PublicRoomClock, type PublicRoomRow } from '../../../shared/publicRooms'
import { publicRoomFor, type PublicPreviews } from '../../core/publicWorlds'
import { effectiveDayLength, hourAt } from '../sky/dayCycle'
import type { ArchDestination } from './contract'

/** The hour at `now` (room seconds) in a room on `recipe`, by the clock it told. */
export const clockHour = (clock: PublicRoomClock, recipe: string, now: number): number =>
  hourAt(clock[0], clock[1], effectiveDayLength(clock[2], recipe, -clock[2]), now)

/** Registry order without a meet request. Only the server knows about later reservations and refusals. */
export function publicSeat(preferred: string | null, rows: PublicRoomRow[]): number | null {
  const open = (r: PublicRoomRow) => r.joinable && r.players + r.held < r.capacity
  // An empty numbered room loses its preference even during the grace period. Show and ask for the first free slot.
  const back = rows.find(r => r.room === preferred && open(r))
  if (back) return back.slot
  const slots = new Map(rows.map(r => [r.slot, r]))
  for (let slot = 1; slot <= MAX_PUBLIC_ROOMS; slot++) {
    const row = slots.get(slot)
    if (!row || open(row)) return slot
  }
  return null
}

/** A manually picked seat has no tab preference. Remember it for the same return window as its planet. */
export class ArchSeats {
  private readonly left = new Map<string, { room: string; until: number }>()

  constructor(
    readonly previews: PublicPreviews,
    private readonly saved: (base: string) => string | null,
    private readonly forget?: (base: string) => void,
  ) {}

  remember(recipe: string, room: string, pair: PublicPlanetSeeds & { clock?: PublicRoomClock }, others: number): void {
    const base = publicRoomFor(recipe), until = Date.now() + PUBLIC_EMPTY_MS
    room = exactPublicRoom(room) ?? room
    if (room !== base && (!room.startsWith(base + '#') || createdPublicRoom(room))) return
    // The room keeps this planet for the grace period, whoever is sent to it: with the first room full, the driver is.
    this.previews.show(room, pair, until)
    if (room !== base && others === 0) {
      // The registry takes no wish for an empty overflow room. Leave the first room's own pair alone.
      if (this.saved(base) === room) this.forget?.(base)
      this.left.set(base, { room: base, until })
      return
    }
    this.left.set(base, { room, until })
  }

  /** The hour at `now` (room seconds) in the public room pictured, by its own clock, or null when that is not known. */
  hour({ recipe, seed, preferredRoom }: ArchDestination, now: number): number | null {
    const clock = this.previews.clock(preferredRoom ?? publicRoomFor(recipe), seed)
    return clock ? clockHour(clock, recipe, now) : null
  }

  pick(base: string) {
    const back = this.left.get(base)
    return back && Date.now() < back.until ? back : { room: this.saved(base), until: Infinity }
  }
}
