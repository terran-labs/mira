import type { Contact } from './duet'

/** Each instrument publishes the score and the exact pose it just drew.
 * Without a held, visible mallet there is no part on the stage. */
export interface HarpPart {
  x: number; y: number; z: number
  hz: readonly number[]
  notes: readonly Contact[]
  time: number
}

interface Stage { part?: HarpPart }
export const harpStage: Stage = {}
export const drumStage: Stage = {}
