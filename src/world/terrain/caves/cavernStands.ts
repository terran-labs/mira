import type { TerrainData } from '../generate'
import { sameValue, type GroundTiles } from '../groundTiles'
import type { CavernPlacement } from './cavernShape'

/** How far beside its patch of ground a cavern's shading looks (m). */
const PATCH_BESIDE = 24

/**
 * True when a reshape (#542) left cavern `was` as it is: `now` is the same cave, and no ground in or just beside its
 * patch moved. Its rock, its floor and the glow worms on its roof can all stay.
 */
export function cavernStands(was: CavernPlacement, now: CavernPlacement, data: Pick<TerrainData, 'size' | 'cell'>, changed: GroundTiles): boolean {
  const { size, cell } = data, g = now.ground, x = g.ix0 * cell - size / 2, z = g.iz0 * cell - size / 2
  return sameValue(was, now, true)
    && !changed.touchesBox(x - PATCH_BESIDE, z - PATCH_BESIDE, x + g.nx * cell + PATCH_BESIDE, z + g.nz * cell + PATCH_BESIDE)
}

/**
 * The caves of a world without the hill each remembers, for whoever asks whether they are the caves they were. A player's
 * stroke goes into that hill up to 130 m from the cave (shapedHill.ts); where it moved the ground, `GroundTiles` says. Asked
 * with the hill, one such stroke laid every lake again and let daylight into every cave until its darkness was worked out anew.
 */
export const cavesAlone = (data: Pick<TerrainData, 'caverns'>) => data.caverns?.map(c => ({ ...c, ground: null }))
