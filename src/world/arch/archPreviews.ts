import type { RecipeId } from '../../../shared/recipes'
import type { PublicRoomSummary, PublicRoomAvailability } from '../../../shared/publicRooms'
import { publicRoomFor } from '../../core/publicWorlds'
import type { ArchSeats } from './archSeats'
import { fetchPublicDirectory, fetchPublicRoomAvailability } from '../../ui/galaxy/publicDirectory'
import type { ArchDestination } from './contract'

/** While a public ring is showing a planet, keep one copy of its pair for the picture and the drive.
 * Look once when the view opens, then on a fresh approach if the directory has expired. */
export class ArchPreviews {
  private request?: AbortController
  private until = 0
  private near = false
  private recipe = ''
  private preferred: string | null = null
  private returnUntil = 0

  constructor(
    private readonly seats: ArchSeats,
    private readonly show: (planet: ArchDestination) => void,
    private readonly read = (signal: AbortSignal, recipe: string, room: string | null): Promise<PublicRoomSummary | PublicRoomAvailability> =>
      room?.includes('#')
        ? fetchPublicRoomAvailability(recipe as RecipeId, [room, publicRoomFor(recipe)], signal)
        : fetchPublicDirectory<PublicRoomSummary>(new URLSearchParams(), signal),
  ) {}

  select(recipe: string): void {
    if (this.recipe !== recipe || Date.now() >= this.returnUntil) {
      this.close()
      this.recipe = recipe
      const pick = this.seats.pick(publicRoomFor(recipe))
      this.preferred = pick.room
      this.returnUntil = pick.until
      this.until = 0
    }
    this.paint()
    this.refresh()
  }

  approach(near: boolean): void {
    if (this.near === near) return
    this.near = near
    if (near) {
      // A manually selected return seat can expire before the directory does.
      this.select(this.recipe)
    }
  }

  private paint(): void {
    const recipe = this.recipe
    const preferredRoom = this.preferred
    const { seed, nameSeed } = this.seats.previews.get(preferredRoom ?? publicRoomFor(recipe))
    this.show({ recipe, seed, nameSeed, ...(preferredRoom ? { preferredRoom } : {}) })
  }

  private refresh(): void {
    if (this.request || Date.now() < this.until) return
    const request = this.request = new AbortController()
    void this.read(request.signal, this.recipe, this.preferred).then(summary => {
      if (request.signal.aborted) return
      this.until = summary.generatedAt + summary.ttlMs
      const { previews } = this.seats
      if ('byRecipe' in summary) previews.update(summary)
      else {
        // The summary only samples three rooms. Ask for the numbered seat itself. The
        // server falls back to ordinary assignment if that room has emptied.
        const row = summary.rows.find(r => r.room === this.preferred) ?? summary.rows.find(r => r.room === publicRoomFor(this.recipe))
        if (!row && this.returnUntil === Infinity) this.preferred = null
        if (row && row.seed !== undefined && row.nameSeed !== undefined && Number.isSafeInteger(row.seed) && Number.isSafeInteger(row.nameSeed)) {
          this.preferred = row.room
          previews.show(row.room, { seed: row.seed, nameSeed: row.nameSeed })
        }
      }
      this.paint()
    }).catch(() => {
      // Offline or stale. The room still has the last word at welcome.
    }).finally(() => { if (this.request === request) this.request = undefined })
  }

  /** Before the hold starts, or when the arch goes away. */
  close(): void {
    this.request?.abort()
    this.request = undefined
  }
}
