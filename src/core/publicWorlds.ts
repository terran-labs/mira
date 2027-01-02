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
import { worldName } from '../world/worldName'
import { randomPublicPlanet } from '../../shared/publicWorldIdentity'
import { exactPublicBase, exactPublicRoom, publicRoomClock, type PublicPlanetSeeds, type PublicRoomClock, type PublicRoomSummary } from '../../shared/publicRooms'
import { isParallelRoom } from '../net/parallel'

/** One draw per empty room per lobby. A directory refresh never rerolls an unused preview. */
export class PublicPreviews {
  private readonly worlds = new Map<string, PublicPlanetSeeds>()
  private readonly live = new Map<string, number>()
  private readonly clocks = new Map<string, PublicRoomClock>()

  constructor(private readonly draw = randomPublicPlanet) {}

  get(room: string, now = Date.now()): PublicPlanetSeeds {
    const key = exactPublicRoom(room) ?? room
    const until = this.live.get(key)
    if (until !== undefined && until <= now) {
      this.live.delete(key)
      const prior = this.worlds.get(key)!
      const fresh = this.draw()
      if (fresh.seed === prior.seed) fresh.seed = fresh.seed % 999998 + 1
      while (worldName(fresh.nameSeed, fresh.seed) === worldName(prior.nameSeed, prior.seed)) {
        fresh.nameSeed = fresh.nameSeed % 999999998 + 1
      }
      this.worlds.set(key, fresh)
      this.clocks.delete(key)
    }
    if (!this.worlds.has(key)) this.worlds.set(key, this.draw())
    return this.worlds.get(key)!
  }

  offer(room: string, pair: PublicPlanetSeeds): void {
    const key = exactPublicRoom(room) ?? room
    this.worlds.set(key, pair)
    this.clocks.delete(key)
  }

  show(room: string, { seed, nameSeed, clock }: PublicPlanetSeeds & { clock?: PublicRoomClock }, until = Infinity): void {
    const key = exactPublicRoom(room) ?? room
    this.live.set(key, until)
    this.worlds.set(key, { seed, nameSeed })
    const told = publicRoomClock(clock)
    if (told) this.clocks.set(key, told)
    else this.clocks.delete(key)
  }

  /** The day of the planet `seed` as its room last told it, or undefined: nobody is there, or nobody said (#993). */
  clock(room: string, seed: number): PublicRoomClock | undefined {
    const key = exactPublicRoom(room) ?? room
    return this.worlds.get(key)?.seed === seed && (this.live.get(key) ?? 0) > Date.now() ? this.clocks.get(key) : undefined
  }

  /** The directory was asked for this room and has nobody there. A world just left keeps its day until it is given up. */
  quiet(room: string): void {
    const key = exactPublicRoom(room) ?? room
    if (this.live.get(key) === Infinity) this.clocks.delete(key)
  }

  nextExpiry(): number {
    let next = Infinity
    const now = Date.now()
    for (const [room, until] of this.live) {
      if (until <= now) this.get(room, now)
      else next = Math.min(next, until)
    }
    return next
  }

  update(summary: PublicRoomSummary): void {
    const reported = new Set<string>()
    for (const { recipeId, sample } of summary.byRecipe) {
      if (!Array.isArray(sample)) continue
      const room = publicRoomFor(recipeId)
      const row = sample.find(r => r.room === room)
      if (row?.seed !== undefined && row.nameSeed !== undefined && Number.isSafeInteger(row.seed) && Number.isSafeInteger(row.nameSeed)) {
        this.show(room, { seed: row.seed, nameSeed: row.nameSeed, clock: row.clock })
        reported.add(room)
      }
    }
    for (const row of summary.returning ?? []) {
      const room = publicRoomFor(row.recipeId)
      if (!reported.has(room) && row.until > Date.now()) this.show(room, row, row.until)
    }
    for (const [room, until] of this.live) {
      if (until === Infinity && !reported.has(room)) this.live.set(room, 0)
    }
  }
}

export const PUBLIC_PREFIX = 'public-'

/** The internal name of `recipe`'s public room. */
export const publicRoomFor = (recipe: string): string => PUBLIC_PREFIX + recipe.toLowerCase().replace(/[^a-z0-9]+/g, '')
export { canonicalNameSeed, canonicalSeed, publicRecipeOf } from '../../shared/publicWorldIdentity'
import { publicRecipeOf } from '../../shared/publicWorldIdentity'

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
