/**
 * The one guard for every route that makes solids appear in a world (#542): placing a piece,
 * undo and redo, pieces returning when the solo gate lifts, and pieces arriving from a room.
 *
 * A solid set down around a vehicle would trap it or throw it, and the game never moves a vehicle
 * for where it is (AGENTS.md, "nothing but physics moves a player for where they drove"). So a
 * piece does not appear while a vehicle stands where its solid parts go.
 */
import { wrapDelta } from '../../shared/wrap'
import { pieceFootprint, pieceKind, pieceRadius, pieceTops, type BuildPiece } from './playerBase'

export interface Driver { readonly x: number; readonly y: number; readonly z: number }

/** How close to a vehicle a solid may appear, m, and how far above or below it a deck is no obstacle. */
export const VEHICLE_MARGIN = 3
export const VEHICLE_HEADROOM = 6
/** playerBase.ts foundation: the skirt starts this far past the piece and spreads this much per metre of fall. */
const SKIRT_LIP = 1.6
const SKIRT_SPREAD = 0.85

/**
 * How far a piece's solid parts reach from its centre. A piece on the ground stands on a
 * foundation whose skirt collides and spreads downhill (playerBase.ts foundation: 1.6 m past the
 * piece, then 0.85 m out for every metre it falls, over the fall under the piece plus 2.5 m,
 * between 3 and 42 m).
 */
export function solidReach(piece: BuildPiece, groundAt: (x: number, z: number) => number): number {
  const r = pieceRadius(piece)
  if (!piece.g || pieceKind(piece.k)?.form) return r
  let low = groundAt(piece.x, piece.z)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    low = Math.min(low, groundAt(piece.x + Math.cos(a) * r, piece.z + Math.sin(a) * r))
  }
  const depth = Math.max(3, Math.min(42, Math.max(0, piece.y - (Number.isFinite(low) ? low : piece.y)) + 2.5))
  return r + SKIRT_LIP + depth * SKIRT_SPREAD
}

/**
 * True when a vehicle stands where this piece's solid parts would be. A piece well above or below
 * the vehicle (a terrace over a plaza it stands on) is no obstacle. A ramp or bridge counts along
 * its whole length. A piece on the ground counts out to the foot of its foundation skirt, where
 * the vehicle is below the skirt. `size` is the side of the wrapping world (0: no wrapping).
 */
export function blockedByVehicle(
  piece: BuildPiece, drivers: readonly Driver[], size: number, groundAt: (x: number, z: number) => number,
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
      if (Math.hypot(ax - bx * t, az - bz * t) > f.r + VEHICLE_MARGIN) continue
      if (Math.abs(piece.y + ((piece.y2 ?? piece.y) - piece.y) * t - v.y) < VEHICLE_HEADROOM) return true
      continue
    }
    const away = Math.hypot(wrapDelta(f.x, v.x, size), wrapDelta(f.z, v.z, size))
    if (away <= f.r + VEHICLE_MARGIN) {
      if (piece.g === 1 || Math.abs(piece.y - v.y) < VEHICLE_HEADROOM) return true
      continue
    }
    if (piece.g !== 1 || away > solidReach(piece, groundAt) + VEHICLE_MARGIN) continue
    // Out on the skirt: it falls away from the piece, so only a vehicle below it there is in it.
    const skirt = piece.y - (away - f.r - SKIRT_LIP - VEHICLE_MARGIN) / SKIRT_SPREAD
    if (v.y < skirt + 2) return true
  }
  return false
}

/**
 * The first piece that a change of the save from `now` to `then` would bring into the world around
 * a vehicle, or null when the change is safe. Pieces already standing are never counted: a vehicle
 * may be parked on its own pad.
 */
export function returningBlocked(
  now: readonly BuildPiece[], then: readonly BuildPiece[], drivers: readonly Driver[], size: number,
  groundAt: (x: number, z: number) => number,
): BuildPiece | null {
  if (!drivers.length) return null
  return then.find(p => !now.includes(p) && blockedByVehicle(p, drivers, size, groundAt)) ?? null
}

/**
 * Where a vehicle arriving in a world goes when its saved pose is inside something built there
 * since: onto the deck above it when it is under one, else the nearest clear ground, looking
 * outward from where it was in widening rings. Null when it is in nothing, or already stands on a
 * deck. Used at the moment of joining a room only (BuildMode.arriveClear).
 */
export function clearArrival(
  at: Driver, pieces: readonly BuildPiece[], size: number, groundAt: (x: number, z: number) => number,
): { x: number; y: number; z: number } | null {
  const inside = (v: Driver) => pieces.some(p => blockedByVehicle(p, [v], size, groundAt))
  // Standing on a deck (a pad, a terrace, a roof) is where a vehicle may be.
  const decks = pieces.flatMap(p => pieceTops(p)).filter(t => {
    const away = Math.hypot(wrapDelta(t.x, at.x, size), wrapDelta(t.z, at.z, size))
    return away <= t.r && away >= t.inner
  })
  if (decks.some(t => at.y >= t.y - 0.5 && at.y <= t.y + VEHICLE_HEADROOM)) return null
  if (!inside(at)) return null
  // Under a deck: the lowest one above it is the floor it comes up onto.
  const above = decks.filter(t => t.y > at.y).sort((a, b) => a.y - b.y)[0]
  if (above) return { x: at.x, y: above.y, z: at.z }
  for (let ring = 1; ring <= 24; ring++) {
    const reach = ring * 8
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2
      const x = at.x + Math.cos(a) * reach, z = at.z + Math.sin(a) * reach
      const y = groundAt(x, z)
      if (Number.isFinite(y) && !inside({ x, y: y + 1, z })) return { x, y, z }
    }
  }
  return null
}
