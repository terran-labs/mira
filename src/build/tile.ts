/**
 * The world tile build mode's saves live on (#542). The world wraps: a point saved just past the
 * edge (a brush hit, an old save) is the same place as its image inside. Saves are brought into
 * the tile when read, and comparisons across the edge go by the shortest way round.
 */
import { tileSize } from '../../shared/protocol'
import { wrapCoord } from '../../shared/wrap'
import { terrainPlanetSize } from '../world/terrain/settings'

/** Anything saved further out than this is junk, not a place: dropped before any arithmetic. */
export const MAX_SAVED_COORD = 1e6

/** The current world's tile size, m. */
export function buildTileSize(): number { return tileSize(terrainPlanetSize.value) }

/** A coordinate brought into the tile [-size/2, size/2). */
export function intoTile(v: number, size = buildTileSize()): number { return wrapCoord(v, size) }

/** The shortest difference a - b on the wrapping world. */
export function tileDelta(a: number, b: number, size = buildTileSize()): number { return wrapCoord(a - b, size) }
