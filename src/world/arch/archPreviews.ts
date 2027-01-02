import type { RecipeId } from '../../../shared/recipes'
import { exactPublicRoom, publicRoomId, PUBLIC_ROOM_TTL_MS, type PublicRoomSummary, type PublicRoomAvailability, type PublicRoomPage, type PublicRoomRow } from '../../../shared/publicRooms'
import { publicRoomFor } from '../../core/publicWorlds'
import { publicSeat, type ArchSeats } from './archSeats'
import { fetchPublicDirectory, fetchPublicRoomAvailability } from '../../ui/galaxy/publicDirectory'
import type { ArchDestination } from './contract'

/** While a public ring is showing a planet, keep one copy of its pair for the picture and the drive.
 * Look once when the view opens, then on a fresh approach if the directory has expired, and now and
 * then while the driver stays near: somebody there may set another hour. */
export class ArchPreviews {
  private request?: AbortController
  private until = 0
  private asked = 0
  private near = false
  private recipe = ''
  private reserved = false
  private held = false
  private pending?: ArchDestination
  private answer?: () => void
  private preferred: string | null = null
  private returnUntil = 0
  private again?: ReturnType<typeof setTimeout>

  constructor(
    private readonly seats: ArchSeats,
    private readonly show: (planet: ArchDestination) => void,
    private readonly read = (signal: AbortSignal, recipe: string, room: string | null): Promise<PublicRoomSummary | PublicRoomAvailability> =>
      room?.includes('#')
        ? fetchPublicRoomAvailability(recipe as RecipeId, [...new Set([room, ...[1, 2, 3].map(slot => publicRoomId(publicRoomFor(recipe), slot))])], signal)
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
    clearTimeout(this.again)
    if (near) {
      // A manually selected return seat can expire before the directory does.
      // If both rooms emptied in the same 15 seconds, an unknown first planet can still differ at welcome.
      this.select(this.recipe)
    }
  }

  /**
   * A directory report can count our own reservation as the last place taken, so the picture waits. `held`: a place
   * is reserved, in this world or in the other ring's. One answer tells of both, so until it is given up nothing is
   * asked and an answer on its way waits: the driver goes in with the planet and the hour they see.
   */
  reserve(on: boolean, held = on): void {
    const was = this.held, { answer, pending } = this
    this.reserved = on
    this.held = held
    if (!on) this.pending = undefined
    if (held) clearTimeout(this.again)
    else if (was) this.answer = undefined
    if (was && !held && answer) answer()
    else if (!on && pending) this.show(pending)
    if (was && !held) this.lookAgain()
  }

  private paint(): void {
    const recipe = this.recipe
    const preferredRoom = this.preferred
    const { seed, nameSeed } = this.seats.previews.get(preferredRoom ?? publicRoomFor(recipe))
    const next = { recipe, seed, nameSeed, ...(preferredRoom ? { preferredRoom } : {}) }
    if (this.reserved) this.pending = next
    else this.show(next)
  }

  private refresh(): void {
    if (this.request || this.held) return
    if (Date.now() < this.until) { this.lookAgain(); return }
    this.asked = Date.now()
    const request = this.request = new AbortController()
    const recipe = this.recipe, base = publicRoomFor(recipe), preferred = this.preferred
    void this.read(request.signal, recipe, preferred).then(async summary => {
      if (request.signal.aborted) return
      const group = 'byRecipe' in summary ? summary.byRecipe.find(g => g.recipeId === recipe) : undefined
      const rows: PublicRoomRow[] = 'rows' in summary ? summary.rows.slice() : group?.sample.slice() ?? []
      let slot = publicSeat(preferred, rows)
      // The summary samples the first three occupied slots. Read further only if all three
      // are full, in registry order, stopping at the first gap or room with a free seat.
      let after: number | null = group && group.total <= rows.length ? null : 3
      while (after !== null && slot !== null && slot > after && !rows.some(r => r.slot === slot)) {
        const page: PublicRoomPage = await fetchPublicDirectory<PublicRoomPage>(new URLSearchParams({ recipe, after: String(after) }), request.signal)
        if (request.signal.aborted) return
        rows.push(...page.rows)
        slot = publicSeat(null, rows)
        after = page.next !== null && page.next > after ? page.next : null
      }
      // By this page's clock. The server's stands in the answer, and a page's may be minutes off.
      const until = Date.now() + summary.ttlMs
      const take = (): void => {
        this.until = until
        const { previews } = this.seats
        if ('byRecipe' in summary) previews.update(summary)
        else if ('addresses' in summary) for (const address of summary.addresses) {
          const asked = exactPublicRoom(address)
          if (asked && !rows.some(r => r.room === asked)) previews.quiet(asked)
        }
        const room = slot === null ? null : publicRoomId(base, slot)
        const row = rows.find(r => r.room === room)
        this.preferred = room === base && !preferred ? null : room
        if (row && row.seed !== undefined && row.nameSeed !== undefined && Number.isSafeInteger(row.seed) && Number.isSafeInteger(row.nameSeed)) {
          previews.show(row.room, { seed: row.seed, nameSeed: row.nameSeed, clock: row.clock })
        }
        this.paint()
      }
      if (this.held) this.answer = take
      else take()
    }).catch(() => {
      // Offline or stale. The room still has the last word at welcome.
    }).finally(() => {
      if (this.request !== request) return
      this.request = undefined
      this.lookAgain()
    })
  }

  /** Once the last answer has expired, and never sooner after the last question than a directory lasts. */
  private lookAgain(): void {
    clearTimeout(this.again)
    if (!this.near || this.held) return
    const next = Math.max(this.until, this.asked + PUBLIC_ROOM_TTL_MS)
    this.again = setTimeout(() => this.select(this.recipe), Math.max(1000, next - Date.now()))
  }

  /** Before the hold starts, or when the arch goes away. */
  close(): void {
    clearTimeout(this.again)
    this.request?.abort()
    this.request = this.answer = undefined
  }
}
