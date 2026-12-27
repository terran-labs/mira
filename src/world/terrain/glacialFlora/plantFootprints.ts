import type { WorldPlant } from '../../creatures/plantClearance'
import type { PlacedGlacialPlant } from './glacialPlacement'

// Widest horizontal extent of the near meshes at unit girth, crown included.
// Keep the same footprint even on a phone drawing only the distant shape.
const spread = { bristlecone: 6.86, sunrose: 2.46, chimes: 2.77 }
export const BRISTLECONE_TRUNK = .62

// The footprint list and its source share one pending layout. Key it by the
// first entry so independent plans on the same terrain never share moves.
export interface CampPlanting {
  plants: PlacedGlacialPlant[]
  move?: (i: number, x: number, z: number) => PlacedGlacialPlant | null
  changed?: () => void
  survey?: readonly WorldPlant[]
}
export const campPlantings = new WeakMap<PlacedGlacialPlant | WorldPlant, CampPlanting>()

export function glacialFootprint(p: PlacedGlacialPlant): WorldPlant {
  const disc = { x: p.x, z: p.z, trunkRadius: p.kind === 'bristlecone' ? BRISTLECONE_TRUNK * p.girth : 0,
    reach: spread[p.kind] * p.girth }
  const layout = campPlantings.get(p)
  if (layout) campPlantings.set(disc, layout)
  return disc
}
