import type { Terrain } from '../../Terrain'
import type { Vec2XZ } from '../worldFauna/lakeHabitat'

/** Biomes samples this at a world X,Z on the shelf. All lengths in metres.
 * A missing sample leaves that part of the shelf unoccupied. */
export interface NewtHabitat {
  readonly liquid: ReturnType<NonNullable<Terrain['liquidKindAt']>>
  readonly bedY: number
  readonly depth: number
  /** Unobstructed water column around the sample. Stop at any solid
   * or the edge of the lava exclusion area, even below an overhang. */
  readonly clearRadius: number
  readonly shoreDistance: number
  /** Horizontal unit vector toward the shallow beach, across wrap if needed. */
  readonly beachDirection: Vec2XZ
}

/** Screen a candidate only. The route must clear the whole animal at every pose. */
export function newtShelf(sample: NewtHabitat | undefined, radius: number): boolean {
  if (!sample || sample.liquid !== 'water') return false
  const {bedY,depth,clearRadius,shoreDistance,beachDirection} = sample
  const heading = Math.hypot(beachDirection.x,beachDirection.z)
  return Number.isFinite(bedY) && depth >= .5 && depth <= 4 && radius > 0 &&
    Number.isFinite(clearRadius) && clearRadius >= radius &&
    Number.isFinite(shoreDistance) && shoreDistance >= radius &&
    Math.abs(heading - 1) < .001
}
