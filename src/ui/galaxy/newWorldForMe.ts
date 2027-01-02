import { worldNameSeed, worldSeed } from '../../../shared/params'
import type { RecipeId } from '../../../shared/recipes'
import { randomSeed } from '../../world/planets'
import { generatedWorldName, randomNameSeed, worldName, worldNameCore } from '../../world/worldName'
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
  avoidNames?: Iterable<string>,
): NewWorldProposal {
  let seed = drawTerrain()
  while (seed === preview.seed || seed === previous?.seed) seed = seed % worldSeed.def.max! + 1
  const previewName = worldName(preview.nameSeed ?? 0, preview.seed)
  const blockedNames = new Set<string>([previewName])
  const blockedCores = new Set<string>([worldNameCore(previewName)])
  if (previous?.name) {
    blockedNames.add(previous.name)
    blockedCores.add(worldNameCore(previous.name))
  }
  if (avoidNames) {
    for (const raw of avoidNames) {
      if (!raw) continue
      blockedNames.add(raw)
      blockedCores.add(worldNameCore(raw))
    }
  }
  let nameSeed = drawName()
  let name = generatedWorldName(nameSeed)
  for (let tries = 0; tries < 64 && (nameSeed === preview.nameSeed || blockedNames.has(name) || blockedCores.has(worldNameCore(name))); tries++) {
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
}

/** A second click cannot claim another room. A retry of the same suggestion reuses its attempt. */
export function createNewWorldForMe({ roomURL, navigate, claim, newAttempt = () => crypto.randomUUID() }: NewWorldNavigation) {
  const attempts = new WeakMap<NewWorldProposal, string>()
  let busy = false
  return async (
    recipe: RecipeId,
    proposal: NewWorldProposal,
    stillSelected: () => boolean,
    enter?: (world: ClaimedPublicWorld) => Promise<boolean>,
  ): Promise<boolean> => {
    if (busy || !stillSelected()) return false
    busy = true
    let navigated = false
    try {
      const attempt = attempts.get(proposal) ?? newAttempt()
      attempts.set(proposal, attempt)
      const world = await claim(recipe, proposal, attempt)
      if (!stillSelected()) return false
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
