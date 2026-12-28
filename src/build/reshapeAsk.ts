/**
 * When a change to the build in play asks the world to regenerate (#542).
 *
 * The ask itself is cheap (the world regenerates only when it is not made with what is in play),
 * but what is in play counts every built piece, because trees keep off them (scatter.ts
 * keepOffPieces). In a room that carries builds, asking after every change would rebuild the
 * world, under a cover, for every piece anyone set down. So the ask is made only when it changes
 * something a player would see:
 *  - the shaped ground, the paths or the painted plants are not what they were; or
 *  - a piece that was not standing at the last pass has a tree, a plant or a rock in its footprint, or an animal's way; or
 *  - a piece that was is gone from where one of those makes room for it: they come back, as whoever comes later has them.
 * A piece set down in an open meadow asks for nothing, and neither does one taken away from there.
 *
 * Everything here is read from what the room holds and the world as generated, the same on every
 * screen, so a host and their guests decide alike and grow the same trees.
 */
import { pieceFootprint, type BuildPiece } from './playerBase'

/** What the world was last asked to be made with. */
export interface MadeWith {
  /** The shaped ground, paths and painted plants, as one key. */
  readonly ground: string
  /** Each piece then standing, by its mark. */
  readonly pieces: ReadonlyMap<string, BuildPiece>
}
export const MADE_WITH_NOTHING: MadeWith = { ground: '', pieces: new Map() }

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
 * `standsIn`: whether anything in a footprint would make room for a piece, or comes back when the one there is `gone` (BuildHost.standsIn). Absent: never.
 */
export function reshapeAsk(
  last: MadeWith, ground: string, standing: readonly BuildPiece[],
  standsIn: ((footprint: { x: number; z: number; x2: number; z2: number; r: number }, gone: boolean) => boolean) | undefined,
  force = false, own = false,
): ReshapeAsk {
  const made: MadeWith = { ground, pieces: new Map(standing.map(piece => [mark(piece), piece])) }
  if (force) return { ask: 'now', made }
  if (ground !== last.ground && !own) return { ask: 'now', made }
  const inTheWay = !!standsIn && [[made, last], [last, made]].some(([these, those]) => [...these.pieces].some(([key, piece]) => {
    if (those.pieces.has(key)) return false
    const footprint = pieceFootprint(piece)
    return !!footprint && standsIn(footprint, these === last)
  }))
  return { ask: inTheWay ? (own ? 'soon' : 'now') : 'no', made }
}
