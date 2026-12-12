import { currentTerrainSettings } from './terrain/settings'
/**
 * Seam: the one place that decides which terrain the game uses.
 * Owner: terrain work. The procedural world lives in ./terrain.
 */
import type { Game } from '../core/Game'
import type { Terrain } from './Terrain'
import { ProceduralTerrain, prepareFirstTerrain } from './terrain/ProceduralTerrain'

export function createTerrain(game: Game, seed: number): Terrain {
  return new ProceduralTerrain(game, seed)
}

export { prepareFirstTerrain }
export async function createPreparedTerrain(game: Game, currentSeed: () => number, job: ReturnType<typeof prepareFirstTerrain>): Promise<Terrain> {
  const result = await job.result
  const seed = currentSeed()
  const key = JSON.stringify([seed, currentTerrainSettings()])
  if (job.worker && key === job.key && result && 'data' in result) {
    performance.mark('mira:first worker adopted')
    return new ProceduralTerrain(game, seed, result, job.worker)
  }
  job.worker?.terminate()
  performance.mark('mira:first worker fallback')
  return createTerrain(game, seed)
}
