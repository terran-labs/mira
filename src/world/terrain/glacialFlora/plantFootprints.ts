import type { WorldPlant } from '../../creatures/plantClearance'
import type { PlacedGlacialPlant } from './glacialPlacement'

// Widest horizontal extent of the near meshes at unit girth, crown included.
// Keep the same footprint even on a phone drawing only the distant shape.
const spread = { bristlecone: 6.86, sunrose: 2.46, chimes: 2.77 }
export const BRISTLECONE_TRUNK = .62

export function glacialFootprint(p: PlacedGlacialPlant): WorldPlant {
  return { x: p.x, z: p.z, trunkRadius: p.kind === 'bristlecone' ? BRISTLECONE_TRUNK * p.girth : 0,
    reach: spread[p.kind] * p.girth }
}
