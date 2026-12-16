import { worldNameSeed, worldSeed } from '../../../shared/params'
import type { RecipeId } from '../../../shared/recipes'
import { parallelRoomName } from '../../net/parallel'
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
): NewWorldProposal {
  let seed = drawTerrain()
  if (seed === preview.seed) seed = seed % worldSeed.def.max! + 1
  const previewName = worldName(preview.nameSeed ?? 0, preview.seed)
  let nameSeed = drawName()
  let name = generatedWorldName(nameSeed)
  while (nameSeed === preview.nameSeed || name === previewName) {
    nameSeed = nameSeed % worldNameSeed.def.max! + 1
    name = generatedWorldName(nameSeed)
  }
  return { seed, nameSeed, name }
}

interface NewWorldNavigation {
  roomURL(room: string): URL
  navigate(url: URL): void
  newRoom?: () => string
}

/** Keep one action for the lobby lifetime. Successful navigation replaces the page. */
export function createNewWorldForMe({ roomURL, navigate, newRoom = parallelRoomName }: NewWorldNavigation) {
  let navigating = false
  return (recipe: RecipeId, proposal: NewWorldProposal): boolean => {
    if (navigating) return false
    navigating = true
    try {
      const url = roomURL(newRoom())
      url.searchParams.set('world', twinWorldCode(recipe, proposal.seed, proposal.nameSeed))
      navigate(url)
      return true
    } catch (error) {
      navigating = false
      throw error
    }
  }
}
