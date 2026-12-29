/**
 * What a player made by hand in a world (#542): the ground they shaped, the roads and rivers they
 * laid, the plants they painted and the pieces plants keep off. It is part of what a world is
 * generated from, so it is part of what tells one world from another: the terrain, its worker and
 * the first world built behind the lobby (#866) all name a world by `terrainKey` in bootTerrain.ts,
 * which takes it in.
 */
import { params, worldLavaAltitude } from '../../../shared/params'
import { recipeIdForLook } from '../../../shared/recipes'
import { archSeatKey, type ArchSeat } from '../arch/archGround'
import { worldArch } from '../arch/params'
import { currentTerrainSettings, worldSeaKind, type TerrainSettings } from './settings'
import { currentSculpt, sculptKey, type SculptStamp } from './sculpt'
import { NO_PATHS, currentPaths, hasPaths, pathsKey, type PlayerPaths } from './playerPaths'
import { currentKeepOut, currentScatter, type KeepOut, type ScatterStamp } from './scatter'

/** Everything made by hand that a world is generated with. */
export interface HandWork {
  readonly sculpt: readonly SculptStamp[]
  readonly paths: PlayerPaths
  readonly scatter: readonly ScatterStamp[]
  readonly keepOut: readonly KeepOut[]
  /** Hold the ground of this arch before applying any work. */
  readonly arch?: ArchSeat
}
export const hasHandWork = (work: HandWork): boolean =>
  !!(work.sculpt.length || hasPaths(work.paths) || work.scatter.length || work.keepOut.length)

/** A world as its seed makes it. */
export const NO_HAND_WORK: HandWork = { sculpt: [], paths: NO_PATHS, scatter: [], keepOut: [] }
/** Use the room setting, never the local sea animation. */
export const archSeaNow = () => ({ level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true && worldSeaKind.value === 1 })
const archSeatNow = (settings: TerrainSettings): ArchSeat | undefined => worldArch.value
  ? { recipe: recipeIdForLook(Math.round(settings.look)) ?? 'volcanic', sea: archSeaNow() } : undefined

/** What the world now in the parameters is made with. */
export const handWork = (settings = currentTerrainSettings()): HandWork => ({
  sculpt: currentSculpt(), paths: currentPaths(), scatter: currentScatter(), keepOut: currentKeepOut(),
  ...(worldArch.value ? { arch: archSeatNow(settings) } : {}),
})

/** The part of a world's name that decides its heights: not the plants. */
export function groundKey(seed: number, settings: TerrainSettings, sculpt = currentSculpt(), laid = currentPaths(), arch: ArchSeat | null | undefined = archSeatNow(settings)): string {
  const paths = pathsKey(laid), shape = sculptKey(sculpt)
  return `${seed | 0}:${JSON.stringify(settings)}:${shape}${paths ? `:${paths}` : ''}${arch && (shape || paths) ? `:arch ${archSeatKey(arch)}` : ''}`
}
