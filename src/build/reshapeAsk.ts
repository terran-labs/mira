/**
 * When a change to the build in play asks the world to regenerate (#542).
 *
 * The ask itself is cheap (the world regenerates only when it is not made with what is in play),
 * but what is in play counts every built piece, because trees keep off them (scatter.ts
 * keepOffPieces). In a room that carries builds, asking after every change would rebuild the
 * world, under a cover, for every piece anyone set down. So the ask is made only when it changes
 * something a player would see:
 *  - the shaped ground, the paths or the painted plants are not what they were; or
 *  - a piece that was not standing at the last pass has a tree in its footprint.
 * A piece set down in an open meadow asks for nothing, and neither does a piece taken away: the
 * trees it kept off come back at the next generation.
 *
 * Everything here is read from what the room holds and the world as generated, the same on every
 * screen, so a host and their guests decide alike and grow the same trees.
 */
import { pieceFootprint, type BuildPiece } from './playerBase'

/** What the world was last asked to be made with. */
export interface MadeWith {
  /** The shaped ground, paths and painted plants, as one key. */
  readonly ground: string
  /** A mark for each piece then standing. */
  readonly pieces: ReadonlySet<string>
}
export const MADE_WITH_NOTHING: MadeWith = { ground: '', pieces: new Set() }

/** The same for a piece on every screen: pieces arrive from a room as new objects each time. */
export const mark = (p: BuildPiece) => `${p.k}|${p.x}|${p.y}|${p.z}|${p.s}|${p.x2 ?? ''}|${p.z2 ?? ''}`

export interface ReshapeAsk {
  /** 'now': ask at once. 'soon': ask after the brush's pause. 'no': nothing to ask for. */
  readonly ask: 'now' | 'soon' | 'no'
  readonly made: MadeWith
}

/**
 * Decide the ask for the build now in play.
 * `force`: ask regardless (another world, or no room carrying builds).
 * `own`: the host's own edit coming round. Its ground, paths and plants have already asked, after
 * the brush's pause, so only something standing under a new piece asks, and after the same pause.
 * `standsIn`: whether anything in a footprint would make room for a piece (BuildHost.standsIn). Absent: never.
 */
export function reshapeAsk(
  last: MadeWith, ground: string, standing: readonly BuildPiece[],
  standsIn: ((footprint: { x: number; z: number; x2: number; z2: number; r: number }) => boolean) | undefined,
  force = false, own = false,
): ReshapeAsk {
  const marks = standing.map(mark)
  const made: MadeWith = { ground, pieces: new Set(marks) }
  if (force) return { ask: 'now', made }
  if (ground !== last.ground && !own) return { ask: 'now', made }
  const inTheWay = !!standsIn && standing.some((piece, i) => {
    if (last.pieces.has(marks[i])) return false
    const footprint = pieceFootprint(piece)
    return !!footprint && standsIn(footprint)
  })
  return { ask: inTheWay ? (own ? 'soon' : 'now') : 'no', made }
}
