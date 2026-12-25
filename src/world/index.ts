/**
 * Seam: the one place that decides which terrain the game uses.
 * Owner: terrain work. The procedural world lives in ./terrain.
 */
import type { Game } from '../core/Game'
import type { Terrain } from './Terrain'
import { ProceduralTerrain } from './terrain/ProceduralTerrain'
import { holdTerrainPbrPacks } from './terrain/pbrTerrainPacks'

/** `behindLobby`: nobody has chosen this world yet, so its ground pack waits for `beginEntry` (#926). */
export function createTerrain(game: Game, seed: number, behindLobby = false): Terrain {
  if (behindLobby) holdTerrainPbrPacks()
  return new ProceduralTerrain(game, seed)
}
