import type { PublicRoomPage, PublicRoomRow, PublicRoomSummary } from '../../../shared/publicRooms'

const POLL_MS = 30_000
const TIMEOUT_MS = 10_000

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

export async function fetchPublicDirectory<T extends PublicRoomSummary | PublicRoomPage>(query: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/public-rooms?${query}`, {
    cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  })
  if (!response.ok) throw new Error('Public planets are unavailable')
  const result: T = await response.json()
  if (result.version !== 1 || !Number.isFinite(result.generatedAt) || result.generatedAt > Date.now() + 5000 ||
      !Number.isFinite(result.ttlMs) || result.ttlMs <= 0 || Date.now() >= result.generatedAt + result.ttlMs) {
    throw new Error('Public planet directory has expired')
  }
  return result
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
