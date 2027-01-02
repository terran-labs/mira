import { createdPublicRoom, exactPublicRoom, MAX_PUBLIC_ROOMS, PUBLIC_EMPTY_MS, type PublicPlanetSeeds, type PublicRoomRow } from '../../../shared/publicRooms'
import { nextUtcMidnightMs, publicRoomSlot, UTC_DAY_MS } from '../../../shared/publicWorldIdentity'
import { dailyPublicPlanetFor } from '../../../shared/dailyPublicNames'
import { publicRoomFor, type PublicPreviews } from '../../core/publicWorlds'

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

  remember(recipe: string, room: string, pair: PublicPlanetSeeds, others: number): void {
    const now = Date.now()
    const base = publicRoomFor(recipe)
    const slot = publicRoomSlot(room) ?? 1
    const today = dailyPublicPlanetFor(recipe, now, slot)
    const yesterday = dailyPublicPlanetFor(recipe, now - UTC_DAY_MS, slot)
    const staleYesterday = others === 0 && pair.seed === yesterday.seed && pair.nameSeed === yesterday.nameSeed
      && (pair.seed !== today.seed || pair.nameSeed !== today.nameSeed)
    const until = staleYesterday ? 0 : Math.min(now + PUBLIC_EMPTY_MS, nextUtcMidnightMs(now))
    room = exactPublicRoom(room) ?? room
    if (room !== base && (!room.startsWith(base + '#') || createdPublicRoom(room))) return
    // The room keeps this planet for the same-day return window; after midnight UTC an empty room rolls to today's planet (#2063).
    if (until > now) this.previews.show(room, pair, until)
    if (room !== base && others === 0) {
      // The registry takes no wish for an empty overflow room. Leave the first room's own pair alone.
      if (this.saved(base) === room) this.forget?.(base)
      if (until > now) this.left.set(base, { room: base, until })
      else this.left.delete(base)
      return
    }
    if (until > now) this.left.set(base, { room, until })
    else this.left.delete(base)
  }

  pick(base: string) {
    const back = this.left.get(base)
    return back && Date.now() < back.until ? back : { room: this.saved(base), until: Infinity }
  }
}
