/**
 * Keep the arch clear of player pieces, including their foundations and anything resting
 * on a hidden support. Each client checks the rounded build against its ground. Hidden
 * pieces keep their owners and return when clear. Heights follow the ground as elsewhere.
 */
import {
  inClearDiscs, makeClearPreview, pieceClearReason, standingClearOf,
  type ClearPreview, type ClearZone,
} from '../../build/clearZone'
import type { BuildPiece, BuildWorld } from '../../build/playerBase'
import { archClearingDiscs } from './archClearing'
import type { ArchSite } from './contract'

/** What build mode says when the arch needs this spot. */
export const ARCH_WAY_OPEN = 'The way through the arch stays open.'

const zones = new WeakMap<ArchSite, ClearZone>()

/** The clear zone of one arch, cached per site. */
export function archClearZone(site: ArchSite): ClearZone {
  let zone = zones.get(site)
  if (!zone) zones.set(site, zone = { reason: ARCH_WAY_OPEN, discs: archClearingDiscs(site) })
  return zone
}

/** The same discs hold the ground under a brush and keep out the bodies of pieces. */
export function inArchWay(site: ArchSite, x: number, z: number, size: number, radius = 0): boolean {
  return inClearDiscs(archClearZone(site).discs, x, z, size, radius)
}

/** Bound the hidden decks once per build. A stack can extend beyond the crossing itself. */
export function archPreview(_site: ArchSite, pieces: readonly BuildPiece[], _size: number): ClearPreview {
  return makeClearPreview(new Map(pieces.map(p => [p, ARCH_WAY_OPEN])))
}

/** Check the body build mode would make. A nearby preview can reuse the same plan. */
export function pieceInArchWay(site: ArchSite, piece: BuildPiece, world: BuildWorld, size: number, preview?: ClearPreview): boolean {
  return pieceClearReason([archClearZone(site)], piece, world, size, preview) !== null
}

/** Work from the ground up. Spans have no top, so they come last. Return the original objects for ownership and undo. */
export function standingByArch(site: ArchSite, pieces: readonly BuildPiece[], world: BuildWorld, size: number): readonly BuildPiece[] {
  return standingClearOf([archClearZone(site)], pieces, world, size).standing
}
