/** The ice harp that is being played near by, if one is (#1437). The camp writes it each frame it is in view, and the
 * mixer reads it. Plain numbers on the room's clock, so it is there whether or not sound is on. */
export interface HarpPart {
  x: number; y: number; z: number
  /** The pitch of each blade. */
  hz: readonly number[]
  /** The strokes of this piece, or what it answers a passer-by. Empty while it is silent. */
  notes: readonly { time: number; blade: number; force: number }[]
}

/** Seconds in which a blade's own note falls by 60 dB. */
export const BLADE_RINGS = 3.6

export const harpStage = { part: undefined as HarpPart | undefined }
/** Separate location and schedule. The drum uses one pitch from the same tuning. */
export const drumStage: typeof harpStage & { cancelPending?: () => void } = { part: undefined }
