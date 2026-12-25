import type { WorldPlant } from '../../creatures/plantClearance'
import type { FireSite } from './layout'
import type { Species } from './plants'

/** The widest any near mesh of a kind gets from its foot, and the foot of its stem, at scale 1. A crown counts, though it is overhead. */
const spread: Record<Species, { reach: number; trunk: number }> = {
  araucaria: { reach: 6, trunk: .72 }, fern: { reach: 5.5, trunk: .63 }, cycad: { reach: 2.6, trunk: .39 }, rosette: { reach: 1.7, trunk: 0 },
}

export function fireFootprint({ x, z, kind, scale }: FireSite): WorldPlant {
  return { x, z, trunkRadius: spread[kind].trunk * scale, reach: spread[kind].reach * scale }
}
