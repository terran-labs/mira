import { worldNameSeed, worldSeed } from '../../../shared/params'
import type { RecipeId } from '../../../shared/recipes'
import { newWorldGrace } from '../../net/params'
import { randomSeed } from '../../world/planets'
import { generatedWorldName, randomNameSeed, worldName } from '../../world/worldName'
import { twinWorldCode } from './twinActions'

export interface NewWorldProposal {
  seed: number
  nameSeed: number
  name: string
}

/** One proposal per opened biome. Terrain and display name can change independently. */
export function proposeNewWorld(
  preview: { seed: number; nameSeed?: number },
  drawTerrain = randomSeed,
  drawName = randomNameSeed,
  previous?: NewWorldProposal,
): NewWorldProposal {
  let seed = drawTerrain()
  while (seed === preview.seed || seed === previous?.seed) seed = seed % worldSeed.def.max! + 1
  const previewName = worldName(preview.nameSeed ?? 0, preview.seed)
  let nameSeed = drawName()
  let name = generatedWorldName(nameSeed)
  while (nameSeed === preview.nameSeed || name === previewName || name === previous?.name) {
    nameSeed = nameSeed % worldNameSeed.def.max! + 1
    name = generatedWorldName(nameSeed)
  }
  return { seed, nameSeed, name }
}

export interface ClaimedPublicWorld {
  room: string
  seed: number
  nameSeed: number
}

interface NewWorldNavigation {
  roomURL(room: string): URL
  navigate(url: URL): void
  claim(recipe: RecipeId, proposal: NewWorldProposal, attempt: string): Promise<ClaimedPublicWorld>
  newAttempt?: () => string
  /** How long the room service may take before the player drives off alone. Default: net.newWorldGrace. */
  graceMs?: number
  /** The first and the longest pause between quiet retries of the claim. */
  retryMs?: readonly [first: number, longest: number]
  wait?: (ms: number) => Promise<void>
}

/**
 * How the world opens when the room service is slow, refusing or unreachable (#1008).
 * `enter` drives the suggested world alone at once. `share` moves the session into the public
 * room once a claim lands, with no reload and no move of the vehicle. `wanted` is false once
 * the player has left that world, switched away or been joined by a friend through its link.
 */
export interface DriveAlone {
  enter(): Promise<boolean>
  share(world: ClaimedPublicWorld): void
  wanted(): boolean
}

/** The room service answered, and its answer is that this suggestion is taken. */
export function suggestionTaken(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'proposal-conflict' || code === 'attempt-mismatch'
}

const RETRY_MS = [2000, 30_000] as const

/**
 * New World for me always opens a world (the owner, 24 December 2026, #1008). The room service
 * is how friends join; it never stands between a player and driving. Given `alone`, a claim that
 * fails or has not answered within `graceMs` opens the same suggested world for the player
 * alone, and the claim is retried quietly behind them until the world can be shared.
 *
 * A second click cannot claim another room. A retry of the same suggestion reuses its attempt.
 */
export function createNewWorldForMe({
  roomURL, navigate, claim, newAttempt = () => crypto.randomUUID(),
  graceMs, retryMs = RETRY_MS,
  wait = ms => new Promise<void>(resolve => setTimeout(resolve, ms)),
}: NewWorldNavigation) {
  const attempts = new WeakMap<NewWorldProposal, string>()
  let busy = false

  /** Behind a player already driving: keep asking, with the same attempt, until the world is shared. */
  const pursue = async (
    recipe: RecipeId, proposal: NewWorldProposal, attempt: string, alone: DriveAlone,
    inFlight: Promise<ClaimedPublicWorld> | null,
  ): Promise<void> => {
    let pause = retryMs[0]
    for (;;) {
      if (!inFlight) {
        await wait(pause)
        pause = Math.min(retryMs[1], pause * 2)
        if (!alone.wanted()) return
        inFlight = claim(recipe, proposal, attempt)
      }
      try {
        const world = await inFlight
        if (alone.wanted()) alone.share(world)
        return
      } catch (error) {
        // Taken while the player drove: the world stays their own, and friends join by its link.
        if (suggestionTaken(error)) return
      }
      inFlight = null
    }
  }

  return async (
    recipe: RecipeId,
    proposal: NewWorldProposal,
    stillSelected: () => boolean,
    enter?: (world: ClaimedPublicWorld) => Promise<boolean>,
    alone?: DriveAlone,
  ): Promise<boolean> => {
    if (busy || !stillSelected()) return false
    busy = true
    let navigated = false
    try {
      const attempt = attempts.get(proposal) ?? newAttempt()
      attempts.set(proposal, attempt)
      const claiming = claim(recipe, proposal, attempt)
      let world: ClaimedPublicWorld
      if (alone) {
        type Outcome = { world: ClaimedPublicWorld } | { error: unknown } | null
        const outcome = await Promise.race<Outcome>([
          claiming.then(claimed => ({ world: claimed }), error => ({ error })),
          wait(graceMs ?? newWorldGrace.value * 1000).then(() => null),
        ])
        if (!stillSelected()) { claiming.catch(() => {}); return false }
        if (!outcome || 'error' in outcome) {
          if (outcome && suggestionTaken(outcome.error)) throw outcome.error
          // Slow, refusing, full, offline: none of them is the player's problem. Drive now.
          claiming.catch(() => {})
          if (!await alone.enter()) return false
          void pursue(recipe, proposal, attempt, alone, outcome ? null : claiming)
          return true
        }
        world = outcome.world
      } else {
        world = await claiming
        if (!stillSelected()) return false
      }
      if (enter) return await enter(world)
      const url = roomURL(world.room)
      url.searchParams.set('world', twinWorldCode(recipe, world.seed, world.nameSeed))
      navigate(url)
      return navigated = true
    } finally {
      busy = navigated
    }
  }
}
