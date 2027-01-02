/**
 * Seam: the one place that decides which terrain the game uses.
 * Owner: terrain work. The procedural world lives in ./terrain.
 */
import type { Game } from '../core/Game'
import type { Terrain } from './Terrain'
import type { WorldSteps } from './terrain/firstWorld'
import { fetchGroundFor, ProceduralTerrain } from './terrain/ProceduralTerrain'
import { prefetchBiomeFloraForSettings } from './terrain/biomeFloraLoader'
import { currentTerrainSettings } from './terrain/settings'

export function createTerrain(game: Game, seed: number): Terrain {
  return new ProceduralTerrain(game, seed)
}

/** The same terrain a piece at a time, for the first world (terrain/firstWorld.ts). */
export const terrainSteps: WorldSteps<Terrain> = (game, seed, ground) => ProceduralTerrain.build(game, seed, ground)

/**
 * The page is going straight into the world in the parameters, or a player has tapped it before it was
 * built: start on its ground's files before there is a renderer or a terrain, behind whatever the first
 * frame needs. Never for a world only on show.
 */
export function beginWorldAtStart(): void {
  fetchGroundFor(undefined, 'low')
  void prefetchBiomeFloraForSettings(currentTerrainSettings())
}
