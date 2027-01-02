import { PUBLIC_EMPTY_MS, createdPublicRoom } from '../../shared/publicRooms'
import { dailyPublicPlanetFor } from '../../shared/dailyPublicNames'
import type { RecipeId } from '../../shared/recipes'
import { sessionStore } from '../core/safeStorage'
import { randomNameSeed } from '../world/worldName'

const CLAIM_KEY = 'mira.publicWorldClaim'
const REQUEST_TIMEOUT_MS = 10_000
const MAX_CLAIM_TTL_MS = 90_000

interface PublicWorldSeeds {
  seed: number
  nameSeed: number
}

interface PublicWorldDestination extends PublicWorldSeeds {
  room: string
  recipeId: RecipeId
}

interface PublicWorldReservation extends PublicWorldDestination {
  expiresAt: number
  ttlMs: number
}

type PublicWorldErrorCode = 'proposal-conflict' | 'attempt-mismatch' | 'capacity' |
  'unavailable' | 'storage' | 'request-failed'

export class PublicWorldError extends Error {
  constructor(readonly code: PublicWorldErrorCode) {
    super('The public world request could not be completed.')
  }
}

/**
 * The world a page offers a planet's public room when it connects. Default public rooms stay on
 * today's UTC daily planet across the full 24-hour day (#2063), rolling over to the new UTC day's
 * planet only when reconnecting past `PUBLIC_EMPTY_MS` (and never replacing the ground under a
 * base this player built while `ownBase` holds, #542).
 */
export function publicOffer(
  shown: PublicWorldSeeds,
  awayMs: number,
  ownBase: boolean,
  recipe?: string | null,
  nowMs = Date.now(),
  slot = 1,
): PublicWorldSeeds {
  if (awayMs < PUBLIC_EMPTY_MS || ownBase) return shown
  return recipe ? dailyPublicPlanetFor(recipe, nowMs, slot) : shown
}

async function publicWorldRequest(path: string, init: RequestInit): Promise<unknown> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  try {
    const response = await fetch(path, { ...init, cache: 'no-store', credentials: 'same-origin', signal })
    if (response.ok) return await response.json()
    if (response.status === 404) throw new PublicWorldError('unavailable')
    if (response.status === 409 || response.status === 503) {
      const body = await response.json() as { code?: unknown } | null
      if (body?.code === 'proposal-conflict' || body?.code === 'attempt-mismatch' || body?.code === 'capacity') {
        throw new PublicWorldError(body.code)
      }
    }
  } catch (error) {
    if (error instanceof PublicWorldError) throw error
    if (init.signal?.aborted) throw init.signal.reason
  }
  throw new PublicWorldError('request-failed')
}

function destinationOf(body: unknown, wantedRoom?: string): PublicWorldDestination {
  const value = body as Partial<PublicWorldDestination> | null
  const room = value?.room
  const identity = createdPublicRoom(room)
  if (!value || typeof room !== 'string' || !identity || identity.recipeId !== value.recipeId ||
      (wantedRoom !== undefined && wantedRoom !== room) ||
      !validSeed(value.seed, 999_999) || !validSeed(value.nameSeed, 999_999_999)) {
    throw new PublicWorldError('request-failed')
  }
  return { room, recipeId: identity.recipeId, seed: value.seed, nameSeed: value.nameSeed }
}

function validSeed(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= max
}

/** The caller keeps the same attempt for retries of this exact proposal. */
export async function createPublicWorld(recipeId: RecipeId, proposal: PublicWorldSeeds, attempt: string, signal?: AbortSignal): Promise<PublicWorldReservation> {
  const storage = sessionStore()
  if (!storage) throw new PublicWorldError('storage')
  const body = await publicWorldRequest('/public-worlds', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recipeId, seed: proposal.seed, nameSeed: proposal.nameSeed, attempt }),
  })
  const world = destinationOf(body)
  signal?.throwIfAborted()
  const { expiresAt, ttlMs } = body as PublicWorldReservation
  if (world.recipeId !== recipeId || world.seed !== proposal.seed || world.nameSeed !== proposal.nameSeed ||
      !Number.isFinite(expiresAt) || !Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_CLAIM_TTL_MS) {
    throw new PublicWorldError('request-failed')
  }
  try {
    // A page navigation or vehicle reload can occur before the creator's first hello.
    // Use a duration because the phone and server clocks can disagree. The server still enforces expiry.
    storage.setItem(CLAIM_KEY, JSON.stringify({ room: world.room, attempt, expiresAt: Date.now() + ttlMs }))
  } catch {
    throw new PublicWorldError('storage')
  }
  return { ...world, expiresAt, ttlMs }
}

export async function lookupPublicWorld(room: string, signal?: AbortSignal): Promise<PublicWorldDestination> {
  if (!createdPublicRoom(room)) throw new PublicWorldError('unavailable')
  const query = new URLSearchParams({ room })
  return destinationOf(await publicWorldRequest(`/public-worlds?${query}`, { signal }), room)
}

/** Only the directory can issue a replacement. Never retry a conflict with a different seed. */
export async function reopenPublicWorld(recipeId: RecipeId, { seed, nameSeed }: PublicWorldSeeds, signal?: AbortSignal) {
  if (!validSeed(seed, 999_999)) return
  try {
    const proposal = { seed, nameSeed: validSeed(nameSeed, 999_999_999) ? nameSeed : randomNameSeed() }
    return await createPublicWorld(recipeId, proposal, crypto.randomUUID(), signal)
  } catch {
    // No storage, a conflicting proposal or a failed reservation: use ordinary public assignment.
    return undefined
  }
}

/** Only a missing directory entry lets the link propose seeds. Live rooms always supply their own. */
export async function resolvePublicWorldLink(room: string, query: URLSearchParams) {
  const created = createdPublicRoom(room)
  if (!created || publicWorldClaim(room)) return { room }
  try {
    return { room, world: await lookupPublicWorld(room) }
  } catch (error) {
    if (!(error instanceof PublicWorldError && error.code === 'unavailable')) throw error
  }
  const { recipeId } = created
  const code = query.get('world')?.trim()
  const link = code?.match(/^([a-z]+)\.(\d+)(?:~(.*))?$/)
  const seed = link?.[1] === recipeId ? Number(link[2])
    : !code && (!query.has('planet') || query.get('planet') === recipeId) ? Number(query.get('seed')) : 0
  const nameSeed = Number(link?.[3]?.match(/(?:^|,)world\.nameSeed=(\d+)(?:,|$)/)?.[1])
  const world = await reopenPublicWorld(recipeId, { seed, nameSeed })
  return { room: world?.room ?? `public-${recipeId}`, world, recovered: recipeId }
}

interface StoredClaim {
  room?: string
  attempt?: string
  expiresAt?: number
}

function storedClaim(storage: Storage | null): StoredClaim | null {
  try { return JSON.parse(storage?.getItem(CLAIM_KEY) ?? 'null') as StoredClaim | null } catch { return null }
}

/** Send the proof only in the matching generated world's hello. */
export function publicWorldClaim(room: string): string | undefined {
  const claim = storedClaim(sessionStore())
  if (claim?.room === room && typeof claim.attempt === 'string' &&
      typeof claim.expiresAt === 'number' && claim.expiresAt > Date.now()) return claim.attempt
  return undefined
}

export function clearPublicWorldClaim(room: string): void {
  const storage = sessionStore()
  if (storedClaim(storage)?.room !== room) return
  try { storage?.removeItem(CLAIM_KEY) } catch { /* Expiry still limits reuse. */ }
}
