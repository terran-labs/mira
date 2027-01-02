/**
 * Keep protected world zones clear of player pieces, including their foundations and anything
 * resting on a hidden support (#993, #2184). Each client checks the rounded build against its
 * ground. Hidden pieces keep their owners and return when clear. Heights follow the ground as
 * elsewhere.
 */
import { wrapDelta } from '../../shared/wrap'
import {
  PlacementCache, SKIRT_LIP, SKIRT_MAX_DEPTH, SKIRT_SPREAD,
  onPieceTop, pieceAsSaved, pieceCenter, pieceKind, pieceRadius, pieceTops,
  type BuildPiece, type BuildWorld,
} from './playerBase'
import { spaceBaseOverhangs, spaceBaseSolids } from '../world/architecture/baseFootprint'
import type { SpaceBasePlacement } from '../world/architecture/spaceBaseLayout'

/** One circular patch of ground a protected zone keeps clear. */
export interface ClearDisc {
  readonly x: number
  readonly z: number
  readonly radius: number
}

/** One named protected zone with the discs it keeps clear and the words build mode says for it. */
export interface ClearZone {
  readonly reason: string
  readonly discs: readonly ClearDisc[]
}

/** What a part builds past its planned radius, m: rails, sloped rims, and widest the apron of a deck set on another. */
const TRIM = 2
/** The furthest any piece's body reaches past its own radius, m: a foundation at its deepest. */
const BODY_PAST_RADIUS = SKIRT_LIP + SKIRT_MAX_DEPTH * SKIRT_SPREAD + TRIM

export interface ClearPreview {
  readonly hidden: readonly BuildPiece[]
  readonly hiddenReasons: ReadonlyMap<BuildPiece, string>
  plan: SpaceBasePlacement | null
}

/** True when (x, z) grown by `radius` overlaps any disc of `discs`. */
export function inClearDiscs(discs: readonly ClearDisc[], x: number, z: number, size: number, radius = 0): boolean {
  return discs.some(d => Math.hypot(wrapDelta(x, d.x, size), wrapDelta(z, d.z, size)) < radius + d.radius)
}

/** The reason the first matching zone gives for refusing (x, z) grown by `radius`, or null. */
export function pointClearReason(zones: readonly ClearZone[], x: number, z: number, size: number, radius = 0): string | null {
  for (const zone of zones) if (inClearDiscs(zone.discs, x, z, size, radius)) return zone.reason
  return null
}

/** Bound the hidden pieces once per build, along with why each was hidden. */
export function makeClearPreview(hiddenMap: ReadonlyMap<BuildPiece, string>): ClearPreview {
  const hidden: BuildPiece[] = []
  const hiddenReasons = new Map<BuildPiece, string>()
  for (const [piece, reason] of hiddenMap) {
    const saved = pieceAsSaved(piece)
    hidden.push(saved)
    hiddenReasons.set(saved, reason)
  }
  return { hidden, hiddenReasons, plan: null }
}

/** One hidden deck takes everything resting on it, even if there is another top at that level. */
function restingOnHidden(p: BuildPiece, hidden: readonly BuildPiece[], size: number): BuildPiece | null {
  if (p.g && p.g2 !== 0) return null
  const span = p.x2 !== undefined
  for (const q of hidden) {
    const tops = pieceTops(q)
    if ((!p.g && (span || q.y < p.y) && onPieceTop(tops, p.x, p.y, p.z, size, span ? 3 : 1))
      || (span && !p.g2 && onPieceTop(tops, p.x2!, p.y2!, p.z2!, size, 3))) return q
  }
  return null
}

/**
 * Check the body build mode would make against `zones`. Returns the refusing zone's reason, or null
 * when the piece may stand. A nearby preview can reuse the computed placement plan.
 */
export function pieceClearReason(
  zones: readonly ClearZone[],
  piece: BuildPiece,
  world: BuildWorld,
  size: number,
  preview?: ClearPreview,
): string | null {
  if (preview) preview.plan = null
  if (!zones.length) return null
  const p = pieceAsSaved(piece), at = pieceCenter(p), r = pieceRadius(p)
  if (preview && preview.hidden.length) {
    const under = restingOnHidden(p, preview.hidden, size)
    if (under) return preview.hiddenReasons.get(under) ?? zones[0].reason
  }
  const near = zones.filter(z => inClearDiscs(z.discs, at.x, at.z, size, r + BODY_PAST_RADIUS + 1))
  if (!near.length) return null
  if (!pieceKind(p.k)) return null
  const plan = PlacementCache.geometry(p, world)
  if (!plan) return null
  const solids = spaceBaseSolids(plan), overhangs = spaceBaseOverhangs(plan)
  for (const zone of near) {
    const blocks = (b: { x: number; z: number; r: number }) => inClearDiscs(zone.discs, b.x, b.z, size, b.r + TRIM)
    if (solids.some(blocks) || overhangs.some(blocks)) return zone.reason
  }
  if (preview) preview.plan = plan
  return null
}

/**
 * Work from the ground up. Spans have no top, so they come last. Returns the standing pieces (original
 * objects for ownership and undo) plus a map from each hidden piece to the reason it was left out.
 */
export function standingClearOf(
  zones: readonly ClearZone[],
  pieces: readonly BuildPiece[],
  world: BuildWorld,
  size: number,
): { standing: readonly BuildPiece[]; hidden: ReadonlyMap<BuildPiece, string> } {
  if (!zones.length || !pieces.length) return { standing: pieces, hidden: new Map() }
  const hidden = new Map<BuildPiece, string>()
  const hiddenSaved: BuildPiece[] = []
  const savedReasons = new Map<BuildPiece, string>()
  for (const piece of pieces) {
    const reason = pieceClearReason(zones, piece, world, size)
    if (reason) {
      hidden.set(piece, reason)
      const saved = pieceAsSaved(piece)
      hiddenSaved.push(saved)
      savedReasons.set(saved, reason)
    }
  }
  if (!hidden.size) return { standing: pieces, hidden }
  const order = (p: BuildPiece) => p.x2 === undefined ? p.y : Infinity
  for (const piece of pieces.filter(p => (!p.g || p.g2 === 0) && !hidden.has(p)).sort((a, b) => order(a) - order(b))) {
    const p = pieceAsSaved(piece)
    const under = restingOnHidden(p, hiddenSaved, size)
    if (under) {
      const reason = savedReasons.get(under) ?? zones[0].reason
      hidden.set(piece, reason)
      hiddenSaved.push(p)
      savedReasons.set(p, reason)
    }
  }
  return { standing: pieces.filter(p => !hidden.has(p)), hidden }
}
