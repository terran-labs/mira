/**
 * What a player made by hand in a world (#542): the ground they shaped, the roads and rivers they
 * laid, the plants they painted and the pieces plants keep off. It is part of what a world is
 * generated from, so it is part of what tells one world from another: the terrain, its worker and
 * the first world built behind the lobby (#866) all name a world by `terrainKey` in bootTerrain.ts,
 * which takes it in.
 */
import type { TerrainSettings } from './settings'
import { currentSculpt, sculptKey, type SculptStamp } from './sculpt'
import { NO_PATHS, currentPaths, pathsKey, type PlayerPaths } from './playerPaths'
import { currentKeepOut, currentScatter, type KeepOut, type ScatterStamp } from './scatter'

/** Everything made by hand that a world is generated with. */
export interface HandWork {
  readonly sculpt: readonly SculptStamp[]
  readonly paths: PlayerPaths
  readonly scatter: readonly ScatterStamp[]
  readonly keepOut: readonly KeepOut[]
}
/** A world as its seed makes it. */
export const NO_HAND_WORK: HandWork = { sculpt: [], paths: NO_PATHS, scatter: [], keepOut: [] }
/** What the world now in the parameters is made with. */
export const handWork = (): HandWork => ({ sculpt: currentSculpt(), paths: currentPaths(), scatter: currentScatter(), keepOut: currentKeepOut() })

/** The part of a world's name that decides its heights: not the plants. */
export function groundKey(seed: number, settings: TerrainSettings, sculpt = currentSculpt(), laid = currentPaths()): string {
  const paths = pathsKey(laid)
  return `${seed | 0}:${JSON.stringify(settings)}:${sculptKey(sculpt)}${paths ? `:${paths}` : ''}`
}
