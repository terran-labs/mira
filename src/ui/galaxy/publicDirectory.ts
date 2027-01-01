import type { RecipeId } from '../../../shared/recipes'
import {
  exactPublicRoom, MAX_PUBLIC_ROOMS, PUBLIC_ROOM_AVAILABILITY_TTL_MS, PUBLIC_ROOM_PAGE_SIZE,
  publicAvailabilitySlot, publicRoomAddress, publicRoomId,
  type PublicRankedRoomPage, type PublicRoomAvailability, type PublicRoomPage, type PublicRoomRow, type PublicRoomSummary,
} from '../../../shared/publicRooms'

const POLL_MS = 30_000
const TIMEOUT_MS = 10_000

export class PublicDirectoryCursorExpired extends Error {}

export type RankedPublicRoom = PublicRankedRoomPage['rows'][number]

export function rankedRoomJoinable(room: RankedPublicRoom): boolean {
  return room.joinable && room.availableSeats > 0 && room.players + room.held < room.capacity
}

/**
 * The room of the planet's own public world a visitor's link leads to (`?meet=`, #1065), as far as the list knows: the first that is
 * not full, the order the server fills them in (server/registry.ts PublicSeats). Never one a player made, whose land has a seed of its
 * own. It names the world on the button; the server gives the seat.
 */
export function linkedPublicSlot(base: string, rows: readonly RankedPublicRoom[], softCap?: number): number {
  const crowded = (row: RankedPublicRoom) =>
    !rankedRoomJoinable(row) || (softCap !== undefined && row.players + row.held >= softCap)
  const canonical = rows.filter(row => row.slot <= MAX_PUBLIC_ROOMS && row.room === publicRoomId(base, row.slot))
  // Under a viral burst (24+ rooms live), page 1 lists joinable higher-slot rooms before full lower slots;
  // if slot 1 was pushed off page 1 while higher joinable canonical rooms fill the page, name the lowest of those.
  if (rows.length >= PUBLIC_ROOM_PAGE_SIZE && canonical.length > 0 && !canonical.some(row => row.slot === 1)) {
    const open = canonical.filter(row => !crowded(row)).sort((a, b) => a.slot - b.slot)
    if (open.length > 0) return open[0].slot
  }
  const full = new Set(canonical.filter(crowded).map(row => row.room))
  let slot = 1
  while (full.has(publicRoomId(base, slot))) slot++
  return slot
}

/** Follow the server order within each group. Occupancy can change while paging. */
export function mergeRankedPublicRooms(previous: readonly RankedPublicRoom[], incoming: readonly RankedPublicRoom[]): RankedPublicRoom[] {
  const rooms = new Map(previous.map(room => [room.room, room]))
  for (const room of incoming) {
    if (room.players > 0) rooms.set(room.room, room)
    else rooms.delete(room.room)
  }
  return [...rooms.values()].sort((a, b) => Number(rankedRoomJoinable(b)) - Number(rankedRoomJoinable(a)))
}

/** Prefer the focused and visible rows, with a fixed cap even after many More clicks. */
export function publicRoomRefreshTargets(focused: string | undefined, visible: Iterable<string>, previous: Iterable<string>): string[] {
  const targets = new Set(focused ? [focused] : [])
  for (const rooms of [visible, previous]) {
    for (const room of rooms) {
      targets.add(room)
      if (targets.size >= PUBLIC_ROOM_PAGE_SIZE) return [...targets]
    }
  }
  return [...targets]
}

/** Apply only an already validated exact-address batch. Omission outside it says nothing. */
export function applyPublicRoomAvailability(previous: readonly RankedPublicRoom[], batch: PublicRoomAvailability): RankedPublicRoom[] {
  const requested = new Set(batch.addresses.map(exactPublicRoom))
  const updates = new Map(batch.rows.map(row => [row.room, row]))
  const rows = previous.flatMap(row => {
    if (!requested.has(row.room)) return [row]
    const update = updates.get(row.room)
    return update ? [update] : []
  })
  return mergeRankedPublicRooms(rows, [])
}

const ORBIT_PHASES = [72, -72] as const
export const PUBLIC_ORBIT_EXTRAS = ORBIT_PHASES.length

/** The directory can have a thousand rooms per biome. This selects only the render sample. */
export function samplePublicOrbits(samples: ReadonlyMap<string, PublicRoomRow>,
  previous: readonly { id: string; roomPhase?: number }[], capacity: number) {
  const placements: { room: PublicRoomRow; phase: number }[] = []
  const phasesByRecipe = new Map<string, Set<number>>()
  const rooms = new Set<string>()
  const place = (room: PublicRoomRow, phase: number) => {
    const phases = phasesByRecipe.get(room.recipeId) ?? new Set<number>()
    phases.add(phase)
    phasesByRecipe.set(room.recipeId, phases)
    placements.push({ room, phase })
    rooms.add(room.room)
  }
  // Keep the phase and order of surviving rooms so refreshes do not move their planets.
  for (const world of previous) {
    if (placements.length >= capacity) return placements
    const room = samples.get(world.id), phase = world.roomPhase
    if (room && room.slot > 1 && phase !== undefined && ORBIT_PHASES.some(value => value === phase) &&
      !rooms.has(room.room) && !phasesByRecipe.get(room.recipeId)?.has(phase)) place(room, phase)
  }
  const byRecipe = new Map<string, PublicRoomRow[]>()
  for (const room of samples.values()) {
    if (room.slot <= 1 || rooms.has(room.room)) continue
    if (!byRecipe.has(room.recipeId)) byRecipe.set(room.recipeId, [])
    byRecipe.get(room.recipeId)!.push(room)
  }
  // Offer each biome one space before offering any biome its second.
  for (let count = 0; count < PUBLIC_ORBIT_EXTRAS; count++) {
    for (const [recipe, candidates] of byRecipe) {
      if (placements.length >= capacity) return placements
      const phases = phasesByRecipe.get(recipe)
      if ((phases?.size ?? 0) !== count) continue
      const room = candidates.shift(), phase = ORBIT_PHASES.find(value => !phases?.has(value))
      if (room && phase !== undefined) place(room, phase)
    }
  }
  return placements
}

export async function fetchPublicDirectory<T extends PublicRoomSummary | PublicRoomPage | PublicRoomAvailability>(query: URLSearchParams, signal: AbortSignal): Promise<T> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
  const response = await fetch(`/public-rooms?${query}`, {
    cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
    signal: requestSignal,
  })
  if (response.status === 409 && query.has('cursor')) throw new PublicDirectoryCursorExpired('Public planet directory cursor expired')
  if (!response.ok) throw new Error('Public planets are unavailable')
  const result: T = await response.json()
  requestSignal.throwIfAborted()
  if (!result || result.version !== 1 || !Number.isFinite(result.generatedAt) || result.generatedAt > Date.now() + 5000 ||
      !Number.isFinite(result.ttlMs) || result.ttlMs <= 0 || Date.now() >= result.generatedAt + result.ttlMs) {
    throw new Error('Public planet directory has expired')
  }
  return result
}

export async function fetchPublicRoomAvailability(recipe: RecipeId, rooms: readonly string[], signal: AbortSignal): Promise<PublicRoomAvailability> {
  if (rooms.length === 0 || rooms.length > PUBLIC_ROOM_PAGE_SIZE) throw new Error('Invalid availability batch size')
  const query = new URLSearchParams({ recipe, order: 'availability' })
  const requested = new Map<string, string>()
  for (const room of rooms) {
    const address = publicRoomAddress(room)
    if (!address || publicAvailabilitySlot(recipe, address) === null || requested.has(room)) throw new Error('Invalid availability request')
    requested.set(room, address)
    query.append('room', address)
  }
  const startedAt = Date.now()
  const batch = await fetchPublicDirectory<PublicRoomAvailability>(query, signal)
  const addresses = [...requested.values()]
  if (batch.kind !== 'availability' || batch.recipeId !== recipe ||
    batch.generatedAt < startedAt - 5000 || batch.ttlMs > PUBLIC_ROOM_AVAILABILITY_TTL_MS ||
    !Array.isArray(batch.addresses) || batch.addresses.length !== addresses.length ||
    !addresses.every((address, index) => batch.addresses[index] === address) ||
    !Array.isArray(batch.rows) || batch.rows.length > addresses.length) throw new Error('Invalid availability response')

  const seen = new Set<string>()
  for (const row of batch.rows) {
    const address = row && requested.get(row.room)
    if (!address || seen.has(row.room) || row.recipeId !== recipe || row.slot !== publicAvailabilitySlot(recipe, address) ||
      ![row.active, row.players, row.held, row.capacity, row.availableSeats].every(value => Number.isSafeInteger(value) && value >= 0) ||
      row.players === 0 || row.active > row.players || row.capacity === 0 ||
      row.availableSeats > Math.max(0, row.capacity - row.players - row.held) ||
      row.joinable !== (row.availableSeats > 0) || (row.name !== undefined && typeof row.name !== 'string')) {
      throw new Error('Invalid availability row')
    }
    seen.add(row.room)
  }
  return batch
}

export async function fetchRecommendedPublicRooms(recipe: RecipeId, cursor: string | null, signal: AbortSignal): Promise<PublicRankedRoomPage> {
  const query = new URLSearchParams({ recipe, order: 'recommended' })
  if (cursor !== null) query.set('cursor', cursor)
  const page = await fetchPublicDirectory<PublicRankedRoomPage>(query, signal)
  if (!Array.isArray(page.rows) || (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor || page.nextCursor === cursor))) {
    throw new Error('Invalid public room page')
  }
  const base = `public-${recipe}`
  const matchesAddress = (room: RankedPublicRoom) => room.slot <= MAX_PUBLIC_ROOMS
    ? room.room === publicRoomId(base, room.slot)
    : room.room.startsWith(`${base}#${room.slot}~`) && publicRoomAddress(room.room) === room.room
  const rows = page.rows.slice(0, PUBLIC_ROOM_PAGE_SIZE).filter(room => room && room.recipeId === recipe &&
    Number.isSafeInteger(room.slot) && room.slot >= 1 && typeof room.room === 'string' &&
    matchesAddress(room) && typeof room.joinable === 'boolean' &&
    [room.active, room.players, room.held, room.availableSeats, room.capacity].every(value => Number.isSafeInteger(value) && value >= 0) &&
    room.active <= room.players && room.capacity > 0 && room.availableSeats <= room.capacity)
  return { ...page, rows }
}

/** Summary polling follows the visible Galaxy. The list has its own on-demand page request. */
export class PublicDirectoryFeed {
  private active = false
  private request?: AbortController
  private poll?: ReturnType<typeof setTimeout>
  private expiry?: ReturnType<typeof setTimeout>

  constructor(private readonly changed: (summary: PublicRoomSummary | null) => void) {}

  setActive(active: boolean): void {
    if (active === this.active) return
    this.active = active
    if (active) void this.refresh()
    else {
      clearTimeout(this.poll)
      clearTimeout(this.expiry)
      this.request?.abort()
      this.request = undefined
      this.changed(null)
    }
  }

  private async refresh(): Promise<void> {
    const request = this.request = new AbortController()
    try {
      const summary = await fetchPublicDirectory<PublicRoomSummary>(new URLSearchParams(), request.signal)
      if (this.request !== request || !Array.isArray(summary.byRecipe)) return
      clearTimeout(this.expiry)
      this.changed(summary)
      this.expiry = setTimeout(() => this.changed(null), Math.max(0, summary.generatedAt + summary.ttlMs - Date.now()))
    } catch {
      // A temporary network failure keeps the previous snapshot until it expires.
    } finally {
      if (this.request === request) {
        this.request = undefined
        this.poll = setTimeout(() => { void this.refresh() }, POLL_MS)
      }
    }
  }
}
