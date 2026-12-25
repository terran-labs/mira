/**
 * Seam: the one place that decides which terrain the game uses.
 * Owner: terrain work. The procedural world lives in ./terrain.
 */
import type { Game } from '../core/Game'
import type { Terrain } from './Terrain'
import { fetchGroundFor, ProceduralTerrain } from './terrain/ProceduralTerrain'

export function createTerrain(game: Game, seed: number): Terrain {
  return new ProceduralTerrain(game, seed)
}

/**
 * The page is going straight into the world in the parameters: start on its ground's files before there
 * is a renderer or a terrain, behind whatever the first frame needs. Never for a world only on show.
 */
export function beginWorldAtStart(): void { fetchGroundFor(undefined, 'low') }
