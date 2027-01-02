import { cleanRecipeId, type RecipeId } from '../shared/recipes'
import {
  createdPublicRoom, isPublicWorldAttempt, MAX_PUBLIC_DIRECTORY_SLOT, MAX_PUBLIC_ROOMS,
  type CreatedPublicWorld, type PublicWorldCreationError, type PublicWorldProposal,
} from '../shared/publicRooms'
import { canonicalNameSeed, canonicalSeed } from '../shared/publicWorldIdentity'
import { dailyPublicPlanetFor } from '../shared/dailyPublicNames'
import { worldName, worldNameCore } from '../src/world/worldName'

const CLAIM_MS = 90_000
const CLAIM_SETTLE_MS = 15_000
const PENDING_LIMIT_PER_BIOME = 64
/**
 * How long a made planet keeps its address after anyone was last there (#1443). Nobody is listed on
 * it meanwhile, but whoever was there can come back: a locked phone, a tab asleep overnight, a
 * reload. It used to be forgotten as its last hold ran out, 30 seconds after a lone driver dropped.
 */
export const WORLD_KEEP_MS = 7 * 24 * 60 * 60_000
/** An occupied planet's `seenAt` is saved at most this often. */
const SEEN_SAVE_MS = 60 * 60_000
export const PUBLIC_WORLD_STORAGE_PREFIX = 'public-world:'
export const PUBLIC_WORLD_HEADER = 'x-mira-public-world'

export interface PublicWorldClaim extends CreatedPublicWorld {
  attempt: string
  claimed?: true
  /** When someone was last known to be there, to within SEEN_SAVE_MS. */
  seenAt?: number
  /** The name its host gave it since. `nameSeed` stays the one it was reserved under. */
  renamed?: number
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

  private async retire(room: string): Promise<void> {
    const claim = this.byRoom.get(room)
    if (!claim) return
    this.byRoom.delete(room)
    if (this.byAttempt.get(claim.attempt) === claim) this.byAttempt.delete(claim.attempt)
    this.byRecipe.get(claim.recipeId)?.delete(room)
    await this.storage?.remove(room)
  }

  /** Occupied, or about to be: its seeds, name and creation attempt are taken. */
  private inUse(claim: PublicWorldClaim, now: number): boolean {
    return now < claim.expiresAt + (claim.claimed ? CLAIM_SETTLE_MS : 0) || this.isLive(claim.room, now)
  }

  private lastSeen(claim: PublicWorldClaim): number { return claim.seenAt ?? claim.expiresAt }

  /** Its address still leads there, whether or not anyone is there now. */
  private kept(claim: PublicWorldClaim, now: number): boolean {
    return this.inUse(claim, now) || claim.claimed === true && now < this.lastSeen(claim) + WORLD_KEEP_MS
  }

  private world(claim: PublicWorldClaim): CreatedPublicWorld {
    return { ...publicWorldMetadata(claim), nameSeed: claim.renamed ?? claim.nameSeed }
  }

  async reserve(proposal: PublicWorldProposal, now: number): Promise<CreatedPublicWorld | PublicWorldCreationError> {
    const previous = this.byAttempt.get(proposal.attempt)
    if (previous && this.inUse(previous, now)) {
      if (previous.recipeId !== proposal.recipeId || previous.seed !== proposal.seed || previous.nameSeed !== proposal.nameSeed) return 'attempt-mismatch'
      return publicWorldMetadata(previous)
    }

    const retired: Promise<void>[] = []
    const used = new Set<number>()
    const conflicts: { seed: number; nameSeed: number }[] = []
    let pending = 0
    let longestEmpty: PublicWorldClaim | undefined
    for (const room of this.byRecipe.get(proposal.recipeId) ?? []) {
      const claim = this.byRoom.get(room)
      const exact = createdPublicRoom(room)
      if (!claim || !exact) continue
      if (!this.kept(claim, now)) { retired.push(this.retire(room)); continue }
      used.add(exact.slot)
      // An empty planet keeps its address, but holds no name or seed back from a new one.
      if (!this.inUse(claim, now)) {
        if (!longestEmpty || this.lastSeen(claim) < this.lastSeen(longestEmpty)) longestEmpty = claim
        continue
      }
      conflicts.push({ seed: claim.seed, nameSeed: claim.renamed ?? claim.nameSeed })
      if (!this.isLive(room, now)) pending++
    }
    const name = worldName(proposal.nameSeed, proposal.seed)
    const core = worldNameCore(name)
    conflicts.push(
      { seed: canonicalSeed(proposal.recipeId), nameSeed: canonicalNameSeed(proposal.recipeId) },
      dailyPublicPlanetFor(proposal.recipeId, now, 1),
      dailyPublicPlanetFor(proposal.recipeId, now, 2),
      dailyPublicPlanetFor(proposal.recipeId, now, 3),
      dailyPublicPlanetFor(proposal.recipeId, now, 4),
    )
    for (const world of this.worldsInBiome(proposal.recipeId, now)) {
      if (world.seed !== undefined && world.nameSeed !== undefined) conflicts.push({ seed: world.seed, nameSeed: world.nameSeed })
    }
    const conflict = conflicts.some(world => {
      if (world.seed === proposal.seed || world.nameSeed === proposal.nameSeed) return true
      const existing = worldName(world.nameSeed, world.seed)
      return existing === name || worldNameCore(existing) === core
    })
    let slot = MAX_PUBLIC_ROOMS + 1
    while (used.has(slot)) slot++
    // Every number taken: the planet that has stood empty longest gives up its own.
    if (slot > MAX_PUBLIC_DIRECTORY_SLOT && longestEmpty && !conflict && pending < PENDING_LIMIT_PER_BIOME) {
      slot = createdPublicRoom(longestEmpty.room)!.slot
      retired.push(this.retire(longestEmpty.room))
    }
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

  /**
   * Whether a socket may reach this planet's room, and whether its first hello still needs proof.
   * Only an address this directory issued has an answer. A planet someone has entered stays open to
   * everybody holding its address, occupied or not (#1443): how recently its room last reported
   * says nothing about whether the player at the door was just there.
   */
  forSocket(room: string, now: number): { world: CreatedPublicWorld; pending: boolean } | null {
    const claim = this.byRoom.get(room)
    if (!claim || (!claim.claimed && now >= claim.expiresAt)) return null
    return { world: this.world(claim), pending: !claim.claimed }
  }

  forGuest(room: string): CreatedPublicWorld | null {
    const claim = this.byRoom.get(room)
    return claim?.claimed ? this.world(claim) : null
  }

  /**
   * Check the creator's proof before admitting the first hello. The same proof is good again: the
   * connection that spent it can drop before its welcome arrives.
   */
  async consume(room: string, attempt: unknown, now: number): Promise<boolean> {
    const claim = this.byRoom.get(room)
    if (!claim || attempt !== claim.attempt) return false
    if (claim.claimed) return true
    if (now >= claim.expiresAt) return false
    claim.claimed = true
    claim.seenAt = now
    await this.storage?.put(claim)
    return true
  }

  /** An empty report may not list a planet nobody has reported from. */
  canReport(room: string, players: number, held: number): boolean {
    return this.byRoom.get(room)?.claimed === true && (this.occupancy(room) !== null || players + held > 0)
  }

  /** A room of this planet reported, on whichever release: keep its address, and the name it has now. */
  async seen(room: string, now: number, nameSeed?: unknown): Promise<void> {
    const claim = this.byRoom.get(room)
    if (!claim?.claimed) return
    const renamed = typeof nameSeed === 'number' && Number.isSafeInteger(nameSeed) && nameSeed > 0
      && nameSeed !== (claim.renamed ?? claim.nameSeed)
    if (!renamed && now - this.lastSeen(claim) < SEEN_SAVE_MS) return
    claim.seenAt = now
    if (renamed) claim.renamed = nameSeed
    await this.storage?.put(claim)
  }
}
