/**
 * One public world per planet (the owner, 25 November 2026: "two planets in each orbit, one
 * private to the user and one public and shared"; the private twin is net/parallel.ts).
 *
 * Tapping Alpine with no ?room= joins Alpine's public room, internally "public-alpine", never
 * the single room "lobby" that every planet used to share, which put everyone on whichever
 * planet it happened to be on. The name is internal: addresses and invites leave it out
 * (roomAddress.ts isDefaultRoom), as they always left out "lobby".
 *
 * The address stays put. Its planet lasts until the room goes vacant.
 *
 * Older frozen clients still join "lobby" and never meet these rooms, nor do these clients ever
 * join "lobby".
 */
import { canonicalRoom, isDefaultRoom } from './roomAddress'
import { linkSeed } from './resume'
import {
  dailyNameSeed, dailyPublicPlanet, dailySeed, nextUtcMidnightMs, publicRecipeOf, publicRoomSlot, randomPublicPlanet, utcDayKey,
} from '../../shared/publicWorldIdentity'
import { dailyPublicPlanetFor } from '../../shared/dailyPublicNames'
import { exactPublicBase, exactPublicRoom, type PublicPlanetSeeds, type PublicRoomSummary } from '../../shared/publicRooms'
import { isParallelRoom } from '../net/parallel'

export type PublicPreviewDraw = (room: string, now: number) => PublicPlanetSeeds

function defaultDailyPreview(room: string, now: number): PublicPlanetSeeds {
  const recipe = publicRecipeOf(room)
  if (!recipe) return randomPublicPlanet()
  const slot = publicRoomSlot(room) ?? 1
  return dailyPublicPlanetFor(recipe, now, slot)
}

/**
 * Lobby and World Arch previews for default public biome rooms (#2063, #2065).
 * Empty rooms resolve deterministically to today's UTC daily planet (slot-aware and collision-free)
 * all day and roll over at 00:00 UTC. Occupied rooms follow the live server's reported seeds.
 */
export class PublicPreviews {
  private readonly worlds = new Map<string, PublicPlanetSeeds>()
  private readonly days = new Map<string, string>()
  private readonly live = new Map<string, number>()

  constructor(private readonly draw: PublicPreviewDraw = defaultDailyPreview) {}

  get(room: string, now = Date.now()): PublicPlanetSeeds {
    const key = exactPublicRoom(room) ?? room
    const until = this.live.get(key)
    if (until !== undefined && until <= now) {
      this.live.delete(key)
      this.worlds.set(key, this.draw(key, now))
      this.days.set(key, utcDayKey(now))
      return this.worlds.get(key)!
    }
    const today = utcDayKey(now)
    const staleDay = until === undefined && this.draw === defaultDailyPreview && this.days.get(key) !== today
    if (!this.worlds.has(key) || staleDay) {
      this.worlds.set(key, this.draw(key, now))
      this.days.set(key, today)
    }
    return this.worlds.get(key)!
  }

  offer(room: string, pair: PublicPlanetSeeds, now = Date.now()): void {
    const key = exactPublicRoom(room) ?? room
    this.worlds.set(key, pair)
    this.days.set(key, utcDayKey(now))
  }

  show(room: string, { seed, nameSeed }: PublicPlanetSeeds, until = Infinity): void {
    const key = exactPublicRoom(room) ?? room
    this.live.set(key, until)
    this.worlds.set(key, { seed, nameSeed })
  }

  nextExpiry(now = Date.now()): number {
    let next = this.draw === defaultDailyPreview ? nextUtcMidnightMs(now) : Infinity
    for (const [room, until] of this.live) {
      if (until <= now) this.get(room, now)
      else next = Math.min(next, until)
    }
    return next
  }

  update(summary: PublicRoomSummary, now = Date.now()): void {
    const reported = new Set<string>()
    for (const { recipeId, sample } of summary.byRecipe) {
      if (!Array.isArray(sample)) continue
      const room = publicRoomFor(recipeId)
      const row = sample.find(r => r.room === room)
      if (row?.seed !== undefined && row.nameSeed !== undefined && Number.isSafeInteger(row.seed) && Number.isSafeInteger(row.nameSeed)) {
        this.show(room, { seed: row.seed, nameSeed: row.nameSeed })
        reported.add(room)
      }
    }
    for (const row of summary.returning ?? []) {
      const room = publicRoomFor(row.recipeId)
      if (!reported.has(room) && row.until > now) this.show(room, row, row.until)
    }
    for (const [room, until] of this.live) {
      if (until === Infinity && !reported.has(room)) this.live.set(room, 0)
    }
  }
}

export const PUBLIC_PREFIX = 'public-'

/** The internal name of `recipe`'s public room. */
export const publicRoomFor = (recipe: string): string => PUBLIC_PREFIX + recipe.toLowerCase().replace(/[^a-z0-9]+/g, '')
export {
  canonicalNameSeed, canonicalSeed, dailyNameSeed, dailyPublicPlanet, dailySeed, nextUtcMidnightMs, publicRecipeOf, publicRoomSlot, utcDayKey,
} from '../../shared/publicWorldIdentity'
export { dailyPublicPlanetFor, dailyPublicPlanetName } from '../../shared/dailyPublicNames'

/**
 * The room a join goes to. Any public request (no room, the old "lobby", or a public room's own
 * name typed into ?room=) goes to a planet's public room: the named planet's, else the current
 * one's. `recipe` identifies the public biome. It is null for a
 * private room, which keeps whatever world the page has.
 */
/** The planet a world code names ("alpine.123~..."), or null. */
export const recipeOfWorld = (code: string | null | undefined): string | null => /^([a-z0-9]+)\./.exec((code ?? '').trim().toLowerCase())?.[1] ?? null

/**
 * A link that names a world by its seed (?seed=, ?world=) with no room, while the world in hand is
 * still that seed: links shared before planets had public worlds of their own named their seed
 * that way, so such a link opens its world in a fresh parallel universe (net/parallel.ts), never a
 * planet's public world. A planet alone (?planet=alpine) is its public world.
 */
export function namesItsOwnWorld(query: URLSearchParams, currentSeed: number): boolean {
  const seed = linkSeed(query)
  return seed !== null && seed === currentSeed
}

/** A room name entered by the player can address an existing world or a new one. */
export function isNamedWorldRoom(room: string): boolean {
  return !isDefaultRoom(room) && !exactPublicBase(canonicalRoom(room)) && !isParallelRoom(room)
}

/** Decide at Play, after the last Room edit and any automatic private room assignment. */
export function proposesNamedAlpine(room: string, recipe: string, freshAlpineSelection: boolean): boolean {
  return freshAlpineSelection && recipe === 'alpine' && isNamedWorldRoom(room)
}

export function joinRoom(asked: string, currentRecipe: string): { room: string; recipe: string | null } {
  const address = canonicalRoom(asked)
  const exactBase = exactPublicBase(address)
  if (exactBase) return { room: address, recipe: publicRecipeOf(exactBase) }
  if (!isDefaultRoom(asked)) return { room: asked, recipe: null }
  const recipe = publicRecipeOf(asked) ?? currentRecipe
  return { room: publicRoomFor(recipe), recipe }
}
