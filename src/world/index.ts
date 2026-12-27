/**
 * Seam: the one place that decides which terrain the game uses.
 * Owner: terrain work. The procedural world lives in ./terrain.
 */
import type { Game } from '../core/Game'
import type { Terrain } from './Terrain'
import type { GroundSteps, WorldSteps } from './terrain/firstWorld'
import { ownGroundSteps } from './terrain/ownGround'
import { ProceduralTerrain } from './terrain/ProceduralTerrain'
import { currentTerrainSettings } from './terrain/settings'

export function createTerrain(game: Game, seed: number): Terrain {
  return new ProceduralTerrain(game, seed)
}

/** The same terrain a piece at a time, for the first world (terrain/firstWorld.ts). */
export const terrainSteps: WorldSteps<Terrain> = (game, seed, ground) => ProceduralTerrain.build(game, seed, ground)

/** The first world's ground when the worker does not give it, a piece at a time too (terrain/ownGround.ts). */
export const groundSteps: GroundSteps = seed => ownGroundSteps(seed, currentTerrainSettings())
