/**
 * World arch (#993): nothing a player builds stands in the way through the arch, or over it.
 *
 * One wall in the opening of a public room would shut the door for everybody. The room cannot
 * judge it: it has no ground and does not know where the arch is. So every page asks here, of the
 * arch it has itself, and the answer is the same on all of them:
 *  - build mode refuses the spot (BuildMode.propose);
 *  - a piece already there, from before the arch was turned on or from an altered client, is left
 *    out of what stands (BuildMode.standing). It is then neither drawn nor solid, so nobody sees a
 *    wall and drives through it. The build keeps it, and it stands again when the arch goes.
 *
 * The way is the ground kept clear of plants and held under a brush (archClearing.ts), without the
 * fade beyond it. Height does not matter: a deck or a bridge puts its columns down to the ground
 * from any height.
 */
import { wrapDelta } from '../../../shared/wrap'
import { SKIRT_LIP, SKIRT_MAX_DEPTH, SKIRT_SPREAD, pieceCenter, pieceKind, pieceRadius, PlacementCache, type BuildPiece, type BuildWorld } from '../../build/playerBase'
import { spaceBaseSolids } from '../architecture/baseFootprint'
import { archClearingDiscs } from './archClearing'
import type { ArchSite } from './contract'

/** What build mode says when the arch needs this spot. */
export const ARCH_WAY_OPEN = 'The way through the arch stays open.'

/** The furthest any piece's body reaches past its own radius, m: a foundation at its deepest. */
const BODY_PAST_RADIUS = SKIRT_LIP + SKIRT_MAX_DEPTH * SKIRT_SPREAD

const ways = new WeakMap<ArchSite, { readonly discs: ReturnType<typeof archClearingDiscs>; readonly reach: number }>()

/** The way of one arch, and how far from the arch it goes. */
function wayOf(site: ArchSite) {
  let way = ways.get(site)
  if (!way) {
    const [x, , z] = site.pose.p, discs = archClearingDiscs(site)
    ways.set(site, way = { discs, reach: Math.max(...discs.map(d => Math.hypot(d.x - x, d.z - z) + d.radius)) })
  }
  return way
}

/** The same discs hold the ground under a brush and keep out the bodies of pieces. */
export function inArchWay(site: ArchSite, x: number, z: number, size: number, radius = 0): boolean {
  return wayOf(site).discs.some(d => Math.hypot(wrapDelta(x, d.x, size), wrapDelta(z, d.z, size)) < radius + d.radius)
}

/**
 * True when a piece's body, seen from above, reaches into the way through the arch. The body is its
 * decks, ramps, walls and foundations where they really stand, not the circle round the piece: a whole
 * base beside the way stays though its circle touches. `size` is the side of the wrapping world (0: none).
 */
export function pieceInArchWay(site: ArchSite, piece: BuildPiece, world: BuildWorld, size: number): boolean {
  if (!pieceKind(piece.k)) return false
  const { reach } = wayOf(site), [ax, , az] = site.pose.p, at = pieceCenter(piece)
  // Nearly every piece is far from the arch, and costs one distance.
  if (Math.hypot(wrapDelta(at.x, ax, size), wrapDelta(at.z, az, size)) > reach + pieceRadius(piece) + BODY_PAST_RADIUS) return false
  const placement = PlacementCache.geometry(piece, world)
  return !!placement && spaceBaseSolids(placement).some(b => inArchWay(site, b.x, b.z, size, b.r))
}
