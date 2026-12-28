import { createdPublicRoom, exactPublicRoom, PUBLIC_EMPTY_MS, type PublicPlanetSeeds } from '../../../shared/publicRooms'
import { publicRoomFor, type PublicPreviews } from '../../core/publicWorlds'

/** A manually picked seat has no tab preference. Remember it for the same return window as its planet. */
export class ArchSeats {
  private readonly left = new Map<string, { room: string; until: number }>()

  constructor(readonly previews: PublicPreviews, private readonly saved: (base: string) => string | null) {}

  remember(recipe: string, room: string, pair: PublicPlanetSeeds): void {
    const base = publicRoomFor(recipe), until = Date.now() + PUBLIC_EMPTY_MS
    room = exactPublicRoom(room) ?? room
    if (room !== base && (!room.startsWith(base + '#') || createdPublicRoom(room))) return
    this.left.set(base, { room, until })
    this.previews.show(room, pair, until)
  }

  pick(base: string) {
    const back = this.left.get(base)
    return back && Date.now() < back.until ? back : { room: this.saved(base), until: Infinity }
  }
}
