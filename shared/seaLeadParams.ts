/**
 * Open leads and polynyas in a frozen sea (issue #892): their shape. On for everyone (the owner,
 * 23 December 2026: "Open leads, on for everyone"); these set how many and how big, not whether.
 * World scoped, so every player in a room sees the same leads. Declared here, where the room reads
 * it (server/room.ts imports this file).
 */
import { defineParam } from './params'

const P = { group: 'Water', scope: 'world' as const }

/** Long cracks across the ice. */
export const seaLeadCount = defineParam({ ...P, id: 'sea.leads.count', label: 'Ice leads (cracks)', default: 7, min: 0, max: 24, step: 1 })
/** Rounded open pools (polynyas). */
export const seaLeadPools = defineParam({ ...P, id: 'sea.leads.pools', label: 'Ice pools (polynyas)', default: 6, min: 0, max: 24, step: 1 })
/** Open width of a lead at its widest, metres. A pool is up to about three times this across. */
export const seaLeadWidth = defineParam({ ...P, id: 'sea.leads.width', label: 'Lead width (m)', default: 18, min: 6, max: 60, step: 1 })
/** Length of a lead, metres. */
export const seaLeadLength = defineParam({ ...P, id: 'sea.leads.length', label: 'Lead length (m)', default: 240, min: 60, max: 700, step: 10 })
/**
 * How gently a lead's edge shelves, metres: the ice slopes down under the water 2.6 m for every this
 * many metres in, all the way to the bed, so a vehicle in the water, floating or sunk on the bottom,
 * meets a ramp it can drive out up, never a wall. Wider is gentler.
 */
export const seaLeadShelf = defineParam({ ...P, id: 'sea.leads.shelf', label: 'Lead edge shelf (m)', default: 10, min: 6, max: 24, step: 1 })

// Giant cracks and floe basins (#1019, the owner, 24 December 2026: "giant cracks in this ice").
/** Great leads on a 2 km world (scaled by the world's area, at most 5). */
export const seaLeadGreatCount = defineParam({ ...P, id: 'sea.leads.greatCount', label: 'Great leads (per 2 km world)', default: 2, min: 0, max: 5, step: 1 })
/** Length of a great lead, metres (each varies from 82 to 118 percent of this). */
export const seaLeadGreatLength = defineParam({ ...P, id: 'sea.leads.greatLength', label: 'Great lead length (m)', default: 1100, min: 300, max: 1800, step: 50 })
/** Widest open water of a great lead, metres (each varies from 78 to 120 percent); it tapers to about 6 m at its ends. */
export const seaLeadGreatWidth = defineParam({ ...P, id: 'sea.leads.greatWidth', label: 'Great lead width (m)', default: 58, min: 20, max: 120, step: 1 })
/** Broad basins of open water where ice floes drift, on a 2 km world. */
export const seaFloeBasins = defineParam({ ...P, id: 'sea.floes.basins', label: 'Floe basins (per 2 km world)', default: 3, min: 0, max: 8, step: 1 })
/** Widest across a floe basin, metres; a tight world shrinks one in steps to 200 m. */
export const seaFloeBasinSize = defineParam({ ...P, id: 'sea.floes.basinSize', label: 'Floe basin size (m)', default: 420, min: 200, max: 600, step: 10 })
/**
 * How ragged a lead's edge is: 1 is the designed wobble (about 2.5 m over 24 m, 0.9 m over 8 m and
 * 0.3 m over 2.7 m, terrain/seaLeads.ts RAGGED_OCTAVES), 0 a clean cut. The physics, the map and the
 * drawn edge all follow it.
 */
export const seaLeadRagged = defineParam({ ...P, id: 'sea.leads.ragged', label: 'Lead edge raggedness', default: 1, min: 0, max: 1.5, step: 0.1 })

/** Whether these settings open any water in a frozen sea: what must be ready before the first lead is reached. */
export const seaLeadsWanted = (): boolean =>
  seaLeadCount.value > 0 || seaLeadPools.value > 0 || seaLeadGreatCount.value > 0 || seaFloeBasins.value > 0
