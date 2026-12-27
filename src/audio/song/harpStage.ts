/** The ice harp that is being played near by, if one is (#1437). The camp writes it each frame it is in view, and the
 * mixer reads it. Plain numbers on the room's clock, so it is there whether or not sound is on. */
export interface HarpPart {
  x: number; y: number; z: number
  /** The pitch of each blade. */
  hz: readonly number[]
  /** The strokes of this piece. Empty while nobody plays. */
  notes: readonly { time: number; blade: number; force: number }[]
}

export const harpStage = { part: undefined as HarpPart | undefined }
