/**
 * Seam: the one place that decides which terrain the game uses.
 * Owner: terrain work. The procedural world lives in ./terrain.
 */
import type { Game } from '../core/Game'
import { DESERT_STUDY_TERRAIN, type DesertStudy } from '../core/desertStudy'
import type { Terrain } from './Terrain'
import { ProceduralTerrain } from './terrain/ProceduralTerrain'

export function createTerrain(game: Game, seed: number, study?: DesertStudy | null): Terrain {
  return study ? new ProceduralTerrain(game, study.seed, DESERT_STUDY_TERRAIN) : new ProceduralTerrain(game, seed)
}
