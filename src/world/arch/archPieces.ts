/**
 * Keep the arch clear of player pieces, including their foundations and anything resting
 * on a hidden support. Each client checks the rounded build against its ground. Hidden
 * pieces keep their owners and return when clear. Heights follow the ground as elsewhere.
 */
import { wrapDelta } from '../../../shared/wrap'
import { SKIRT_LIP, SKIRT_MAX_DEPTH, SKIRT_SPREAD, onPieceTop, pieceCenter, pieceAsSaved, pieceKind, pieceRadius, pieceTops, PlacementCache, type BuildPiece, type BuildWorld } from '../../build/playerBase'
import { spaceBaseOverhangs, spaceBaseSolids } from '../architecture/baseFootprint'
import type { SpaceBasePlacement } from '../architecture/spaceBaseLayout'
import { archClearingDiscs } from './archClearing'
import type { ArchSite } from './contract'

/** What build mode says when the arch needs this spot. */
export const ARCH_WAY_OPEN = 'The way through the arch stays open.'

/** What a part builds past its planned radius, m: rails, sloped rims, and widest the apron of a deck set on another. */
const TRIM = 2
/** The furthest any piece's body reaches past its own radius, m: a foundation at its deepest. */
const BODY_PAST_RADIUS = SKIRT_LIP + SKIRT_MAX_DEPTH * SKIRT_SPREAD + TRIM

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

/** Bound the hidden decks once per build. A stack can extend beyond the crossing itself. */
export function archPreview(site: ArchSite, pieces: readonly BuildPiece[], size: number) {
  const [x, , z] = site.pose.p, hidden = pieces.map(pieceAsSaved)
  let reach = 0
  for (const p of hidden) for (const t of pieceTops(p)) {
    reach = Math.max(reach, Math.hypot(wrapDelta(x, t.x, size), wrapDelta(z, t.z, size)) + t.r + 3)
  }
  return { hidden, reach, plan: null as SpaceBasePlacement | null }
}

/** Check the body build mode would make. A nearby preview can reuse the same plan. */
export function pieceInArchWay(site: ArchSite, piece: BuildPiece, world: BuildWorld, size: number, preview?: ReturnType<typeof archPreview>): boolean {
  const p = pieceAsSaved(piece), at = pieceCenter(p), [x, , z] = site.pose.p
  const distance = Math.hypot(wrapDelta(at.x, x, size), wrapDelta(at.z, z, size)) - pieceRadius(p)
  if (preview) {
    preview.plan = null
    if (distance <= preview.reach && restsOnHidden(p, preview.hidden, size)) return true
  }
  if (distance > wayOf(site).reach + BODY_PAST_RADIUS) return false
  if (!pieceKind(p.k)) return false
  const plan = PlacementCache.geometry(p, world)
  if (!plan) return false
  const blocks = (b: { x: number; z: number; r: number }) => inArchWay(site, b.x, b.z, size, b.r + TRIM)
  if (spaceBaseSolids(plan).some(blocks) || spaceBaseOverhangs(plan).some(blocks)) return true
  if (preview) preview.plan = plan
  return false
}

/** One hidden deck takes everything resting on it, even if there is another top at that level. */
function restsOnHidden(p: BuildPiece, hidden: readonly BuildPiece[], size: number): boolean {
  if (p.g && p.g2 !== 0) return false
  const span = p.x2 !== undefined
  return hidden.some(q => {
    const tops = pieceTops(q)
    return (!p.g && (span || q.y < p.y) && onPieceTop(tops, p.x, p.y, p.z, size, span ? 3 : 1))
      || (span && !p.g2 && onPieceTop(tops, p.x2!, p.y2!, p.z2!, size, 3))
  })
}

/** Work from the ground up. Spans have no top, so they come last. Return the original objects for ownership and undo. */
export function standingByArch(site: ArchSite, pieces: readonly BuildPiece[], world: BuildWorld, size: number): readonly BuildPiece[] {
  const out = new Set(pieces.filter(p => pieceInArchWay(site, p, world, size)))
  if (!out.size) return pieces
  const hidden = [...out].map(pieceAsSaved)
  const order = (p: BuildPiece) => p.x2 === undefined ? p.y : Infinity
  for (const piece of pieces.filter(p => (!p.g || p.g2 === 0) && !out.has(p)).sort((a, b) => order(a) - order(b))) {
    const p = pieceAsSaved(piece)
    if (restsOnHidden(p, hidden, size)) { hidden.push(p); out.add(piece) }
  }
  return pieces.filter(p => !out.has(p))
}
