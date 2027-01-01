/**
 * The one guard for every route that makes solids appear in a world (#542): placing a piece,
 * undo and redo, pieces returning when the solo gate lifts, and pieces arriving from a room.
 *
 * A solid set down around a vehicle would trap it or throw it, and the game never moves a vehicle
 * for where it is (AGENTS.md, "nothing but physics moves a player for where they drove"). So a
 * piece does not appear while a vehicle stands where its solid parts go.
 */
import { wrapDelta } from '../../shared/wrap'
import { mark } from './reshapeAsk'
import { placeOf } from './seating'
import { SKIRT_LIP, SKIRT_SPREAD, pieceFootprint, pieceKind, pieceRadius, pieceTops, skirtDepth, type BuildPiece } from './playerBase'

export interface Driver { readonly x: number; readonly y: number; readonly z: number }

/** How close to a vehicle a solid may appear, m, and how far above or below it a deck is no obstacle. */
export const VEHICLE_MARGIN = 3
export const VEHICLE_HEADROOM = 6

/**
 * How far a piece's solid parts reach from its centre. A piece on the ground stands on a
 * foundation whose skirt collides and spreads downhill (playerBase.ts SKIRT_LIP past the
 * piece, then SKIRT_SPREAD out for every metre it falls, over the fall under the piece plus SKIRT_EXTRA,
 * between SKIRT_MIN_DEPTH and SKIRT_MAX_DEPTH).
 */
export function solidReach(piece: BuildPiece, groundAt: (x: number, z: number) => number): number {
  const r = pieceRadius(piece)
  if (!piece.g || pieceKind(piece.k)?.form) return r
  let low = groundAt(piece.x, piece.z)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    low = Math.min(low, groundAt(piece.x + Math.cos(a) * r, piece.z + Math.sin(a) * r))
  }
  const depth = skirtDepth(Math.max(0, piece.y - (Number.isFinite(low) ? low : piece.y)))
  return r + SKIRT_LIP + depth * SKIRT_SPREAD
}

/** The pillars of a ramp or bridge stand on its middle line, this wide (meshBuilder.ts emitRibbon), m. */
const PILLAR = 1.15

const fromDriver = (p: { x: number; z: number }, v: Driver, size: number): number => Math.hypot(wrapDelta(p.x, v.x, size), wrapDelta(p.z, v.z, size))

/** True when another of `among` has a floor between two heights that reaches well past the vehicle: nothing from above comes down through it. */
function floorBetween(piece: BuildPiece, v: Driver, among: readonly BuildPiece[], size: number, low: number, high: number): boolean {
  return among.some(p => p !== piece && pieceTops(p).some(t => {
    const away = fromDriver(t, v, size)
    return t.y > low && t.y < high && away + VEHICLE_MARGIN <= t.r && (t.inner <= 0 || away - VEHICLE_MARGIN >= t.inner)
  }))
}

/** True when a column of this piece could come down on the vehicle: it is under the deck, and none of `among` is a floor between the two. */
function underColumns(piece: BuildPiece, v: Driver, among: readonly BuildPiece[], size: number): boolean {
  return !!pieceKind(piece.k)?.columns && v.y <= piece.y + VEHICLE_HEADROOM && fromDriver(piece, v, size) <= pieceRadius(piece) + VEHICLE_MARGIN
    && !floorBetween(piece, v, among, size, v.y, piece.y + 1)
}

/**
 * True when a vehicle stands where this piece's solid parts would be. A piece well above or below
 * the vehicle (a terrace over a plaza it stands on) is no obstacle, unless it is a deck whose columns
 * come down there: `among` is what stands with it, whose floors they stop at. A ramp or bridge counts along
 * its whole length, and all the way down under its middle line, where its pillars stand, unless there is a floor
 * under it: they never go through one. A piece on the ground counts out to the foot of its foundation skirt, where
 * the vehicle is below the skirt. `size` is the side of the wrapping world (0: no wrapping).
 */
export function blockedByVehicle(
  piece: BuildPiece, drivers: readonly Driver[], size: number, groundAt: (x: number, z: number) => number,
  among: readonly BuildPiece[] = [],
): boolean {
  const f = pieceFootprint(piece)
  if (!f) return false
  const span = pieceKind(piece.k)?.form === 'span'
  for (const v of drivers) {
    if (span) {
      const ax = wrapDelta(f.x, v.x, size), az = wrapDelta(f.z, v.z, size)
      const bx = wrapDelta(f.x, f.x2, size), bz = wrapDelta(f.z, f.z2, size)
      const len2 = bx * bx + bz * bz
      const t = len2 > 0 ? Math.max(0, Math.min(1, (ax * bx + az * bz) / len2)) : 0
      const aside = Math.hypot(ax - bx * t, az - bz * t), y = piece.y + ((piece.y2 ?? piece.y) - piece.y) * t
      if (aside > f.r + VEHICLE_MARGIN) continue
      if (Math.abs(y - v.y) < VEHICLE_HEADROOM) return true
      if (v.y < y && aside <= PILLAR + VEHICLE_MARGIN && !floorBetween(piece, v, among, size, -Infinity, y)) return true
      continue
    }
    const away = Math.hypot(wrapDelta(f.x, v.x, size), wrapDelta(f.z, v.z, size))
    if (away <= f.r + VEHICLE_MARGIN) {
      if (piece.g === 1 || Math.abs(piece.y - v.y) < VEHICLE_HEADROOM || underColumns(piece, v, among, size)) return true
      continue
    }
    if (piece.g !== 1 || away > solidReach(piece, groundAt) + VEHICLE_MARGIN) continue
    // Out on the skirt: it falls away from the piece, so only a vehicle below it there is in it.
    const skirt = piece.y - (away - f.r - SKIRT_LIP - VEHICLE_MARGIN) / SKIRT_SPREAD
    if (v.y < skirt + 2) return true
  }
  return false
}

/** True when a vehicle is on one of this piece's decks, or just under it. */
function byItsDeck(piece: BuildPiece, drivers: readonly Driver[], size: number): boolean {
  return pieceTops(piece).some(t => drivers.some(v => {
    const away = Math.hypot(wrapDelta(t.x, v.x, size), wrapDelta(t.z, v.z, size))
    return away <= t.r + VEHICLE_MARGIN && away >= t.inner - VEHICLE_MARGIN && Math.abs(t.y - v.y) < VEHICLE_HEADROOM
  }))
}

/** The pieces of `next` that the ground has moved (seating.ts), each with itself as it still stands at another height. */
export function movedFrom(standing: readonly BuildPiece[], next: readonly BuildPiece[]): ReadonlyMap<BuildPiece, BuildPiece> {
  const there = new Set(standing.map(mark)), wanted = new Set(next.map(mark))
  const old = new Map(standing.filter(p => !wanted.has(mark(p))).map(p => [placeOf(p), p]))
  return new Map(old.size ? next.flatMap(p => { const was = there.has(mark(p)) ? undefined : old.get(placeOf(p)); return was ? [[p, was] as const] : [] }) : [])
}

/**
 * The ids of the pieces to keep out of this player's world for now, because one of `drivers` stands
 * where one would appear. The builder's game refuses to build on a vehicle it can see, but it sees
 * where a moving guest was a moment ago, so the guest's own game has the last word for them.
 * `standing` is what is in the world already: none of that is ever taken away. A piece the ground
 * has moved also waits for whoever is on it where it still stands, and stays there until they are clear.
 */
export function piecesToHold(
  standing: readonly BuildPiece[], next: readonly BuildPiece[], drivers: readonly Driver[], size: number,
  groundAt: (x: number, z: number) => number,
): Set<number> {
  if (!drivers.length) return new Set()
  const there = new Set(standing.map(mark)), from = movedFrom(standing, next)
  return new Set(next.filter(p => {
    if (there.has(mark(p))) return false
    const was = from.get(p)
    return blockedByVehicle(p, drivers, size, groundAt, next)
      || (!!was && (blockedByVehicle(was, drivers, size, groundAt) || byItsDeck(was, drivers, size) || byItsDeck(p, drivers, size)))
  }).map(p => p.id))
}

/**
 * The floors that `next` no longer has and that have to stay a while: with one of them gone, a deck that stands above it
 * would set its columns down on the vehicle under both. They are pieces of `standing`, and go once the vehicle has.
 */
export function floorsToKeep(standing: readonly BuildPiece[], next: readonly BuildPiece[], drivers: readonly Driver[], size: number): BuildPiece[] {
  if (!drivers.length) return []
  const there = new Set(standing.map(mark)), wanted = new Set(next.map(mark)), risen = new Set(movedFrom(standing, next).values())
  const gone = standing.filter(p => !wanted.has(mark(p)) && !risen.has(p) && pieceTops(p).length)
  if (!gone.length) return []
  const decks = next.filter(p => pieceKind(p.k)?.columns && there.has(mark(p)))
  // Anywhere under it, out to the walls of a hangar whose roof is narrower: a floor kept once too often costs nothing.
  return gone.filter(p => drivers.some(v => fromDriver(p, v, size) <= pieceRadius(p) + VEHICLE_MARGIN && decks.some(d =>
    underColumns(d, v, next, size) && pieceTops(p).some(t => t.y > v.y && t.y < d.y + 1))))
}

/**
 * Where a vehicle arriving in a world goes when its saved pose is in the solid parts of something
 * built there since, or null when it stays where it is. Used at the moment of joining a room only
 * (BuildMode.arriveClear).
 *
 * `solidAt` is the judge, and it asks the built colliders (builtSolid.ts): a vehicle inside a
 * hangar or a dome, under a terrace or on a deck is in a place, and is not moved. One in a wall, a
 * column or a tower's shaft, or under the floor of a foundation, is. Without a judge nothing is
 * known to be solid and nothing is moved.
 *
 * `at` is the vehicle's body centre, `rest` its height above what the wheels stand on. The answer
 * is a floor: the deck straight above when there is one to come up onto, else the nearest clear
 * ground, looking outward in widening rings.
 */
export function clearArrival(
  at: Driver, rest: number, pieces: readonly BuildPiece[], size: number,
  groundAt: (x: number, z: number) => number, solidAt?: (x: number, y: number, z: number) => boolean,
): { x: number; y: number; z: number } | null {
  if (!solidAt || !solidAt(at.x, at.y, at.z)) return null
  const clear = (x: number, floor: number, z: number) => Number.isFinite(floor) && !solidAt(x, floor + rest, z)
  // Under a deck: the lowest clear one above it is the floor it comes up onto.
  const above = pieces.flatMap(p => pieceTops(p)).filter(t => {
    const away = Math.hypot(wrapDelta(t.x, at.x, size), wrapDelta(t.z, at.z, size))
    return away <= t.r - 2 && away >= t.inner + 2 && t.y > at.y - rest
  }).sort((a, b) => a.y - b.y)
  for (const t of above) if (clear(at.x, t.y, at.z)) return { x: at.x, y: t.y, z: at.z }
  for (let ring = 1; ring <= 30; ring++) {
    const reach = ring * 6
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2
      const x = at.x + Math.cos(a) * reach, z = at.z + Math.sin(a) * reach
      const y = groundAt(x, z)
      if (clear(x, y, z)) return { x, y, z }
    }
  }
  return null
}
