import { cleanRecipeId, type RecipeId } from '../shared/recipes'
import {
  createdPublicRoom, isPublicWorldAttempt, MAX_PUBLIC_DIRECTORY_SLOT, MAX_PUBLIC_ROOMS,
  type CreatedPublicWorld, type PublicWorldCreationError, type PublicWorldProposal,
} from '../shared/publicRooms'
import { canonicalNameSeed, canonicalSeed } from '../shared/publicWorldIdentity'
import { worldName } from '../src/world/worldName'

const CLAIM_MS = 90_000
const CLAIM_SETTLE_MS = 15_000
const PENDING_LIMIT_PER_BIOME = 64
export const PUBLIC_WORLD_STORAGE_PREFIX = 'public-world:'
export const PUBLIC_WORLD_HEADER = 'x-mira-public-world'

export interface PublicWorldClaim extends CreatedPublicWorld {
  attempt: string
  claimed?: true
}

export interface WorldOccupancy {
  at: number
  players: number
  held?: number
  seed?: number
  nameSeed?: number
}

export function cleanPublicWorldProposal(value: unknown): PublicWorldProposal | null {
  const input = value as Partial<PublicWorldProposal> | null
  const recipeId = cleanRecipeId(input?.recipeId)
  if (!input || !recipeId || recipeId !== input.recipeId || !isPublicWorldAttempt(input.attempt)) return null
  if (typeof input.seed !== 'number' || !Number.isSafeInteger(input.seed) || input.seed < 1 || input.seed > 999999) return null
  if (typeof input.nameSeed !== 'number' || !Number.isSafeInteger(input.nameSeed) || input.nameSeed < 1 || input.nameSeed > 999999999) return null
  return { recipeId, seed: input.seed, nameSeed: input.nameSeed, attempt: input.attempt }
}

export function publicWorldMetadata({ room, recipeId, seed, nameSeed, expiresAt }: CreatedPublicWorld): CreatedPublicWorld {
  return { room, recipeId, seed, nameSeed, expiresAt }
}

/** The creator uses a relative deadline locally. Only the server's expiry authorizes hello. */
export function publicWorldReservation(world: CreatedPublicWorld, now = Date.now()): CreatedPublicWorld & { ttlMs: number } {
  return { ...world, ttlMs: Math.max(0, Math.min(CLAIM_MS, world.expiresAt - now)) }
}

export function readPublicWorldHeader(raw: string | null | undefined, room: string): CreatedPublicWorld | undefined {
  if (!raw) return
  try {
    const value = JSON.parse(raw) as CreatedPublicWorld
    if (value.room === room && createdPublicRoom(room)?.recipeId === value.recipeId
        && Number.isSafeInteger(value.seed) && Number.isSafeInteger(value.nameSeed)
        && Number.isFinite(value.expiresAt)) return value
  } catch { /* Only the Worker supplies this internal header. */ }
}

interface ClaimsStorage {
  put(claim: PublicWorldClaim): Promise<void>
  remove(room: string): Promise<void>
}

export class PublicWorldClaims {
  private readonly byRoom = new Map<string, PublicWorldClaim>()
  private readonly byAttempt = new Map<string, PublicWorldClaim>()
  private readonly byRecipe = new Map<RecipeId, Set<string>>()

  constructor(
    private readonly occupancy: (room: string) => WorldOccupancy | null,
    private readonly isLive: (room: string, now: number) => boolean,
    private readonly worldsInBiome: (recipe: RecipeId, now: number) => WorldOccupancy[],
    private readonly storage?: ClaimsStorage,
    saved: Iterable<PublicWorldClaim> = [],
  ) {
    for (const claim of saved) {
      if (createdPublicRoom(claim.room)?.recipeId === claim.recipeId && isPublicWorldAttempt(claim.attempt)) this.put(claim)
    }
  }

  private put(claim: PublicWorldClaim): void {
    this.byRoom.set(claim.room, claim)
    this.byAttempt.set(claim.attempt, claim)
    let rooms = this.byRecipe.get(claim.recipeId)
    if (!rooms) this.byRecipe.set(claim.recipeId, rooms = new Set())
    rooms.add(claim.room)
  }

  async retire(room: string): Promise<void> {
    const claim = this.byRoom.get(room)
    if (!claim) return
    this.byRoom.delete(room)
    this.byAttempt.delete(claim.attempt)
    this.byRecipe.get(claim.recipeId)?.delete(room)
    await this.storage?.remove(room)
  }

  private claimStillReserved(claim: PublicWorldClaim, now: number): boolean {
    return now < claim.expiresAt + (claim.claimed ? CLAIM_SETTLE_MS : 0) || this.isLive(claim.room, now)
  }

  async reserve(proposal: PublicWorldProposal, now: number): Promise<CreatedPublicWorld | PublicWorldCreationError> {
    const previous = this.byAttempt.get(proposal.attempt)
    if (previous && this.claimStillReserved(previous, now)) {
      if (previous.recipeId !== proposal.recipeId || previous.seed !== proposal.seed || previous.nameSeed !== proposal.nameSeed) return 'attempt-mismatch'
      return publicWorldMetadata(previous)
    }

    const retired: Promise<void>[] = []
    if (previous) retired.push(this.retire(previous.room))
    const used = new Set<number>()
    const conflicts: { seed: number; nameSeed: number }[] = []
    let pending = 0
    for (const room of this.byRecipe.get(proposal.recipeId) ?? []) {
      const claim = this.byRoom.get(room)
      const exact = createdPublicRoom(room)
      if (!claim || !exact) continue
      if (!this.claimStillReserved(claim, now)) { retired.push(this.retire(room)); continue }
      used.add(exact.slot)
      conflicts.push(claim)
      if (!this.isLive(room, now)) pending++
    }
    const name = worldName(proposal.nameSeed, proposal.seed)
    conflicts.push({ seed: canonicalSeed(proposal.recipeId), nameSeed: canonicalNameSeed(proposal.recipeId) })
    for (const world of this.worldsInBiome(proposal.recipeId, now)) {
      if (world.seed !== undefined && world.nameSeed !== undefined) conflicts.push({ seed: world.seed, nameSeed: world.nameSeed })
    }
    const conflict = conflicts.some(world => world.seed === proposal.seed || world.nameSeed === proposal.nameSeed
      || worldName(world.nameSeed, world.seed) === name)
    let slot = MAX_PUBLIC_ROOMS + 1
    while (used.has(slot)) slot++
    if (conflict || slot > MAX_PUBLIC_DIRECTORY_SLOT || pending >= PENDING_LIMIT_PER_BIOME) {
      await Promise.all(retired)
      return conflict ? 'proposal-conflict' : 'capacity'
    }
    const room = `public-${proposal.recipeId}#${slot}~${crypto.randomUUID()}`
    const claim = { ...proposal, room, expiresAt: now + CLAIM_MS }
    this.put(claim)
    await Promise.all([...retired, this.storage?.put(claim)])
    return publicWorldMetadata(claim)
  }

  /** An upgrade can reach the exact object while its claim is pending. Hello still needs proof. */
  forSocket(room: string, now: number): { world: CreatedPublicWorld; pending: boolean } | 'joining' | null {
    const claim = this.byRoom.get(room)
    if (!claim) return null
    const live = this.isLive(room, now)
    if (!live && claim.claimed && now < claim.expiresAt + CLAIM_SETTLE_MS) return 'joining'
    if (!live && (now >= claim.expiresAt || claim.claimed)) return null
    return { world: publicWorldMetadata(claim), pending: !live }
  }

  forGuest(room: string, now: number): CreatedPublicWorld | null {
    const claim = this.byRoom.get(room)
    if (!claim?.claimed || !this.isLive(room, now)) return null
    const entry = this.occupancy(room)
    return { ...publicWorldMetadata(claim), ...(entry?.nameSeed !== undefined ? { nameSeed: entry.nameSeed } : {}) }
  }

  /** Atomically spend the proof before admitting the first hello. */
  async consume(room: string, attempt: unknown, now: number): Promise<boolean> {
    const claim = this.byRoom.get(room)
    if (!claim || claim.claimed || now >= claim.expiresAt || attempt !== claim.attempt) return false
    claim.claimed = true
    await this.storage?.put(claim)
    return true
  }

  canReport(room: string, players: number, held: number, now: number): boolean {
    const claim = this.byRoom.get(room)
    if (!claim?.claimed) return false
    // The first positive report may arrive just after the pending deadline. It cannot revive a retired claim.
    return this.occupancy(room) !== null || (players + held > 0 && now < claim.expiresAt + CLAIM_SETTLE_MS)
  }
}
