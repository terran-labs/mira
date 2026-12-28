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
 * The bank stays open except where a player's ground edit reaches the piece. On sea ice
 * the arch can close a lead even where nobody dug. Ordinary seating follows the ice there.
 */
import { wrapDelta } from '../../../shared/wrap'
import { SKIRT_LIP, SKIRT_MAX_DEPTH, SKIRT_SPREAD, onPieceTop, pieceCenter, pieceAsSaved, pieceKind, pieceRadius, pieceTops, PlacementCache, type BuildPiece, type BuildWorld } from '../../build/playerBase'
import type { TerrainData } from '../terrain/generate'
import { HOLD_FADE } from '../terrain/heldGround'
import { MIN_POND, POND_REACH, SCULPT, type SculptStamp } from '../terrain/sculpt'
import { RIVER_BANK_REACH, RIVER_WET_SHARE, type PlayerPaths } from '../terrain/playerPaths'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../terrain/roadConstants'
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

/** Saved brushes and road lines, plus the actual courses made from the saved river sources. */
export interface ArchEdits {
  sculpt: readonly SculptStamp[]
  paths: PlayerPaths
  terrain?: Pick<TerrainData, 'cell' | 'lava'>
}

type Disc = { x: number; z: number; r: number }

/** Distance to the whole stroke, including the short way across a tile seam. */
function editReaches(d: Disc, edits: ArchEdits, size: number): boolean {
  const { sculpt, paths, terrain } = edits
  const r = d.r + (terrain?.cell ?? 4)
  const near = (x: number, z: number, width: number) =>
    Math.hypot(wrapDelta(x, d.x, size), wrapDelta(z, d.z, size)) <= r + width
  const leg = (x: number, z: number, x2: number, z2: number, width: number) => {
    const dx = wrapDelta(x, x2, size), dz = wrapDelta(z, z2, size)
    const px = wrapDelta(x + dx / 2, d.x, size), pz = wrapDelta(z + dz / 2, d.z, size)
    const t = Math.max(-0.5, Math.min(0.5, (px * dx + pz * dz) / (dx * dx + dz * dz || 1)))
    return Math.hypot(px - t * dx, pz - t * dz) <= r + width
  }
  // landStore saves brush positions and radii to tenths of a metre.
  const tenth = (v: number) => Math.round(v * 10) / 10
  for (const s of sculpt) {
    const radius = tenth(s.r)
    if (near(tenth(s.x), tenth(s.z), s.t === SCULPT.pond ? Math.max(MIN_POND, radius) * POND_REACH : radius)) return true
  }
  for (const line of paths.r) for (let i = 2; i < line.length; i += 2) {
    if (leg(line[i - 2], line[i - 1], line[i], line[i + 1], ROAD_FLAT_HALF + ROAD_SHOULDER)) return true
  }
  if (!terrain || !paths.s.length) return false
  for (const river of terrain.lava.rivers) {
    if (!river.player) continue
    const width = river.width / (2 * RIVER_WET_SHARE) + RIVER_BANK_REACH
    for (let i = 1; i < river.points.length; i++) {
      const a = river.points[i - 1], b = river.points[i]
      if (leg(a.x, a.z, b.x, b.z, width)) return true
    }
  }
  return terrain.lava.pools.some(p => p.player && near(p.x, p.z, p.radius))
}

/** One decision for the piece in hand, the saved build and a room's copy. */
export function pieceInArchWay(site: ArchSite, piece: BuildPiece, world: BuildWorld, size: number, edits?: ArchEdits): boolean {
  const p = pieceAsSaved(piece)
  const { reach } = wayOf(site), [ax, , az] = site.pose.p, at = pieceCenter(p)
  if (Math.hypot(wrapDelta(at.x, ax, size), wrapDelta(at.z, az, size)) > reach + HOLD_FADE + pieceRadius(p) + BODY_PAST_RADIUS) return false
  if (!pieceKind(p.k)) return false
  const placement = PlacementCache.geometry(p, world)
  if (!placement) return false
  const body = spaceBaseSolids(placement)
  if (body.some(b => inArchWay(site, b.x, b.z, size, b.r))) return true
  return !!edits && body.some(b => inArchWay(site, b.x, b.z, size, b.r + HOLD_FADE)) && body.some(b => editReaches(b, edits, size))
}

/** One hidden deck takes everything resting on it, even if there is another top at that level. */
export function restsOnHidden(p: BuildPiece, hidden: readonly BuildPiece[], size: number): boolean {
  if (p.g || p.g2) return false
  const span = p.x2 !== undefined
  return hidden.some(q => {
    const tops = pieceTops(q)
    return ((span || q.y < p.y) && onPieceTop(tops, p.x, p.y, p.z, size, span ? 3 : 1))
      || (span && onPieceTop(tops, p.x2!, p.y2!, p.z2!, size, 3))
  })
}

/** Work from the ground up. Spans have no top, so they come last. Return the original objects for ownership and undo. */
export function standingByArch(site: ArchSite, pieces: readonly BuildPiece[], world: BuildWorld, size: number, edits?: ArchEdits): readonly BuildPiece[] {
  const out = new Set(pieces.filter(p => pieceInArchWay(site, p, world, size, edits)))
  if (!out.size) return pieces
  const hidden = [...out].map(pieceAsSaved)
  const order = (p: BuildPiece) => p.x2 === undefined ? p.y : Infinity
  for (const piece of pieces.filter(p => !p.g && !p.g2 && !out.has(p)).sort((a, b) => order(a) - order(b))) {
    const p = pieceAsSaved(piece)
    if (restsOnHidden(p, hidden, size)) { hidden.push(p); out.add(piece) }
  }
  return pieces.filter(p => !out.has(p))
}
