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
 * The way includes any part of the bank where the arch changed the player's ground.
 * A deck or bridge can put columns down from any height.
 */
import { wrapDelta } from '../../../shared/wrap'
import { SKIRT_LIP, SKIRT_MAX_DEPTH, SKIRT_SPREAD, onPieceTop, pieceCenter, pieceFootprint, pieceKind, pieceRadius, pieceTops, PlacementCache, type BuildPiece, type BuildWorld } from '../../build/playerBase'
import { MOVED, seatHeight } from '../../build/seating'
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
export function pieceInArchWay(site: ArchSite, piece: BuildPiece, world: BuildWorld, size: number, change?: GroundChange): boolean {
  if (!pieceKind(piece.k)) return false
  if (change && changedUnder(piece, change)) return true
  const { reach } = wayOf(site), [ax, , az] = site.pose.p, at = pieceCenter(piece)
  // Nearly every piece is far from the arch, and costs one distance.
  if (Math.hypot(wrapDelta(at.x, ax, size), wrapDelta(at.z, az, size)) > reach + pieceRadius(piece) + BODY_PAST_RADIUS) return false
  const placement = PlacementCache.geometry(piece, world)
  return !!placement && spaceBaseSolids(placement).some(b => inArchWay(site, b.x, b.z, size, b.r))
}

type GroundChange = (x: number, z: number) => number

/** Sample the change itself across the footprint. A high corner can mask a pit below the other side. */
function changedUnder(piece: BuildPiece, change: GroundChange): boolean {
  const f = pieceFootprint(piece)
  if (!f) return false
  const dx = f.x2 - f.x, dz = f.z2 - f.z
  const steps = Math.ceil(Math.hypot(dx, dz) / f.r)
  for (let i = 0; i <= steps; i++) {
    const t = steps ? i / steps : 0
    if (seatHeight(f.x + t * dx, f.z + t * dz, f.r, false, change) > MOVED) return true
  }
  return false
}

/**
 * Resolve support from the complete save on each build change. Grounded pieces stand on their
 * own. Only pieces which have lost every supporting top to this arch go with a hidden foundation.
 * A floating piece which already had no support belongs to the player as they left it.
 */
export function standingByArch(site: ArchSite, pieces: readonly BuildPiece[], world: BuildWorld, size: number, change?: GroundChange): readonly BuildPiece[] {
  const hidden = new Set(pieces.filter(p => pieceInArchWay(site, p, world, size, change)))
  if (!hidden.size) return pieces
  const tops = pieces.map(pieceTops)
  const supports = new Map<BuildPiece, BuildPiece[]>()
  for (const p of pieces) {
    if (hidden.has(p) || p.g || p.g2) continue
    const span = p.x2 !== undefined
    const below = pieces.filter((q, j) => q !== p && (
      ((span || q.y < p.y) && onPieceTop(tops[j], p.x, p.y, p.z, size, span ? 3 : 1)) ||
      (span && onPieceTop(tops[j], p.x2!, p.y2!, p.z2!, size, 3))))
    if (below.length) supports.set(p, below)
  }
  // Every supporting floor is below its load. A span has no top, so it comes last.
  const order = (p: BuildPiece) => p.x2 === undefined ? p.y : Infinity
  for (const [p, below] of [...supports].sort(([a], [b]) => order(a) - order(b))) {
    if (below.every(q => hidden.has(q))) hidden.add(p)
  }
  return pieces.filter(p => !hidden.has(p))
}
