/**
 * How what a player built comes to stand on ground that has moved since (#542).
 *
 * The owner, 24 December 2026, of worlds people have saved: "saving a world should take you to that
 * world with the improved terrain" (#1054). So the hill under a base can be higher or lower in the
 * next version of the game, and a world's own sliders move it too.
 *
 * For every end of every piece that stands on the ground, this browser keeps how far above its seat
 * (seatHeight) the builder set it. When the ground under it is no longer where it was, and it was
 * not their own brush that moved it:
 *  - what stands together moves together, straight up or down and never sideways or apart, by the
 *    most the ground rose under any of it. So nothing is buried; the foundations reach down where
 *    the ground rose less;
 *  - the foot of a ramp or bridge follows its own ground, unless that would make it too steep;
 *  - what touches the ground nowhere stays at its height;
 *  - a seabed dome follows the sea's floor, not the water over it.
 * The clearances kept are the builder's and stay as they were, so ground that goes back takes the
 * base back with it. On water they are above the level at rest, which no wave changes. Whoever
 * started the world keeps them, and their game does the moving (BuildMode.followGround).
 *
 * Nothing is moved, and clearances are taken afresh at the heights found, when the brushwork is not
 * the one they were taken on. So where a friend shaped the ground while whoever started the world was
 * away, and they come back in a version with other ground, the base stays as high as it was.
 */
import { pathsKey, type PathTuning, type PlayerPaths } from '../world/terrain/playerPaths'
import { sculptKey, type SculptStamp } from '../world/terrain/sculpt'
import { wrapDelta } from '../../shared/wrap'
import { pieceFootprint, pieceKind, pieceRadius, spanAllowed, standingTogether, type BuildPiece } from './playerBase'

const STORE = 'mira.seats.v1:'
/** Ground that moved less than this under a base has not moved, m: a wheel does not notice it. */
export const MOVED = 0.25

/** The height at a point: of the ground or the water over it, or with `bed` of the ground under the water. */
type Surface = (x: number, z: number, bed?: boolean) => number
/** How far above its seat a piece's base was set, and a ramp's far end; null for an end that is not on the ground. */
type Clearance = readonly [number | null, (number | null)?]
export interface Seats {
  /** The hand shaping and paths the ground had when these were taken. */
  readonly ground: string
  readonly at: ReadonlyMap<string, Clearance>
}

const NO_TUNING: PathTuning = { half: 0, depth: 0, bank: 0, pond: 0, length: 0 }
/** Tells ground this player shaped from ground the game made differently: the same for the same brushwork in every version. */
export const brushwork = (stamps: readonly SculptStamp[], paths: PlayerPaths): string => `${sculptKey(stamps)}|${pathsKey(paths, NO_TUNING)}`

/**
 * The height that sets a footprint on the ground. A piece's floor clears all of the ground under it, so
 * no grass comes up through the paving; the foundation fills in below on the downhill side.
 * Saved bases keep their height above this (Seats): a change here moves every base already built.
 */
export function seatHeight(x: number, z: number, radius: number, whole: boolean, surface: Surface): number {
  const at = (d: number, turn: number) => surface(x + Math.cos(turn) * d, z + Math.sin(turn) * d)
  if (whole) {
    // A whole base sits at its site's upper ground, as the world's own do, not on its highest rock.
    const heights = [surface(x, z)]
    for (const f of [0.4, 0.8]) for (let i = 0; i < 8; i++) heights.push(at(radius * f, (i / 8) * Math.PI * 2))
    heights.sort((a, b) => a - b)
    return heights[Math.floor(heights.length * 0.7)]
  }
  // Closer together than the ground's own samples (4 m), so no hummock stands between two of them.
  const reach = radius * 0.95, gap = 2.5, rings = Math.ceil(reach / gap)
  let top = surface(x, z)
  for (let ring = 1; ring <= rings; ring++) {
    const d = (reach * ring) / rings, round = Math.ceil((d * Math.PI * 2) / gap)
    for (let i = 0; i < round; i++) top = Math.max(top, at(d, (i / round) * Math.PI * 2))
  }
  return top
}

/** The highest sea floor under a seabed dome, so no leg or ramp toe is buried. */
export function bedHeight(x: number, z: number, radius: number, surface: Surface): number {
  let floor = surface(x, z, true)
  for (const f of [0.5, 1]) for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    floor = Math.max(floor, surface(x + Math.cos(a) * radius * f, z + Math.sin(a) * radius * f, true))
  }
  return floor
}

const isSpan = (p: BuildPiece): boolean => pieceKind(p.k)?.form === 'span'
const round = (v: number): number => Math.round(v * 100) / 100
/**
 * A piece whatever its height: what a room or a reload hands back is another object, with another id.
 * Its seed tells it from another of its kind over the same spot.
 */
export const placeOf = (p: BuildPiece): string => `${p.k}|${round(p.x)}|${round(p.z)}${p.x2 === undefined ? '' : `|${round(p.x2)}|${round(p.z2!)}`}${p.seed === undefined ? '' : `|s${p.seed}`}`

/** Where the ground would have each end of a piece. */
function seatsOf(p: BuildPiece, surface: Surface): Clearance {
  if (isSpan(p)) return [p.g ? surface(p.x, p.z) : null, p.g2 ? surface(p.x2!, p.z2!) : null]
  if (pieceKind(p.k)?.seabed) return [p.g ? bedHeight(p.x, p.z, pieceRadius(p), surface) : null]
  return [p.g ? seatHeight(p.x, p.z, pieceRadius(p), pieceKind(p.k)?.form === 'base', surface) : null]
}

/**
 * The clearances of these pieces: as `known` has them, and measured now for any it has not. Pieces
 * that touch the ground nowhere are not in it. Two that cannot be told apart, from a save older than
 * seeds, are not in it either: they stay at their heights rather than take each other's.
 */
export function takeSeats(pieces: readonly BuildPiece[], known: Seats | null, ground: string, surface: Surface): Seats {
  const at = new Map<string, Clearance>(), heights = new Map<string, number>(), alike = new Set<string>()
  for (const p of pieces) {
    if (!p.g && !p.g2) continue
    const place = placeOf(p), y = heights.get(place)
    if (y !== undefined) { if (y !== p.y) alike.add(place); continue }
    heights.set(place, p.y)
    const [a, b] = known?.at.get(place) ?? seatsOf(p, surface).map((seat, end) => seat === null || seat === undefined ? null : round((end ? p.y2! : p.y) - seat))
    at.set(place, isSpan(p) ? [a, b ?? null] : [a])
  }
  for (const place of alike) at.delete(place)
  return { ground, at }
}

/** The pieces in their groups: each group is what stands together. */
function groupsOf(pieces: readonly BuildPiece[]): Iterable<BuildPiece[]> {
  const groups = new Map<number, BuildPiece[]>()
  standingTogether(pieces).forEach((root, i) => { const g = groups.get(root); if (g) g.push(pieces[i]); else groups.set(root, [pieces[i]]) })
  return groups.values()
}

/** A piece this much higher. */
const raised = (p: BuildPiece, by: number): BuildPiece => ({ ...p, y: round(p.y + by), ...(p.y2 === undefined ? {} : { y2: round(p.y2 + by) }) })

/** The pieces that have to move for the ground they stand on, each with the piece it becomes. Nothing else about them changes. */
export function reseated(pieces: readonly BuildPiece[], seats: Seats, surface: Surface): Map<BuildPiece, BuildPiece> {
  const moved = new Map<BuildPiece, BuildPiece>()
  for (const group of groupsOf(pieces)) {
    /** How far the ground under each end has risen, null for an end not on it. */
    const rises = new Map(group.map(p => {
      const was = seats.at.get(placeOf(p)), now = was ? seatsOf(p, surface) : []
      const rise = (end: 0 | 1): number | null => {
        const seat = now[end], clearance = was?.[end]
        if (seat === null || seat === undefined || clearance === null || clearance === undefined) return null
        const by = seat + clearance - (end ? p.y2! : p.y)
        return Number.isFinite(by) ? (Math.abs(by) < MOVED ? 0 : by) : null
      }
      return [p, [rise(0), rise(1)] as const]
    }))
    const known = (list: readonly BuildPiece[]) => list.flatMap(p => rises.get(p)!).filter(v => v !== null)
    const solid = known(group.filter(p => !isSpan(p)))
    // The floors say how far they all go. A ramp or a bridge on its own goes by its feet.
    const by = solid.length ? solid : known(group)
    if (!by.length) continue
    const lift = Math.max(...by)
    for (const p of group) {
      if (!isSpan(p)) { if (lift) moved.set(p, raised(p, lift)); continue }
      const [a, b] = rises.get(p)!
      let y = round(p.y + (a ?? lift)), y2 = round(p.y2! + (b ?? lift))
      if (!spanAllowed(p.x, y, p.z, p.x2!, y2, p.z2!)) { y = round(p.y + lift); y2 = round(p.y2! + lift) }
      if (y !== p.y || y2 !== p.y2) moved.set(p, { ...p, y, y2 })
    }
  }
  return moved
}

/**
 * The same for pieces taken away that undo can bring back. Each goes as far as what it stood with has
 * gone (`moved`, of `standing`), and one that stood with nothing left goes by its own ground.
 */
export function reseatedToo(gone: readonly BuildPiece[], standing: readonly BuildPiece[], moved: ReadonlyMap<BuildPiece, BuildPiece>, seats: Seats | null, surface: Surface): Map<BuildPiece, BuildPiece> {
  const too = new Map<BuildPiece, BuildPiece>(), still = new Set(standing), alone: BuildPiece[] = []
  for (const group of groupsOf([...standing, ...gone])) {
    const away = group.filter(p => !still.has(p)), left = group.filter(p => still.has(p))
    if (!left.length) { alone.push(...away); continue }
    const floors = left.filter(p => !isSpan(p))
    const by = Math.max(...(floors.length ? floors : left).map(p => (moved.get(p) ?? p).y - p.y))
    if (by) for (const p of away) too.set(p, raised(p, by))
  }
  if (seats) for (const [was, is] of reseated(alone, seats, surface)) too.set(was, is)
  return too
}

/** How far over its ground each piece was lifted when it was set down, m: 0 for one that sits on it, or on other pieces. */
export const clearances = (pieces: readonly BuildPiece[], surface: Surface): number[] =>
  pieces.map(p => p.g && !isSpan(p) ? Math.max(0, round(p.y - seatsOf(p, surface)[0]!)) : 0)

const DEEP = 1000
/**
 * A base brought from other ground (shareBase.ts), set on the ground it finds here. Each part of it
 * that stands together goes up or down as one until every floor clears the ground, by as much as the
 * lowest of them did where it was built (`clear`). Ramps reach down to the ground. What stands on
 * nothing goes with what is nearest to it.
 */
export function settled(pieces: readonly BuildPiece[], clear: readonly number[], surface: Surface): BuildPiece[] {
  // From far below, so that every part has to move: small steps are left alone by `reseated`. Known
  // here by their numbers, so that two over one spot are two.
  const below = pieces.map((p, i) => ({ ...raised(p, -DEEP), seed: i })), at = new Map<string, Clearance>()
  for (const group of groupsOf(below)) {
    const over = Math.min(...group.filter(p => p.g && !isSpan(p)).map(p => clear[p.seed!] ?? 0))
    for (const p of group) if (p.g || p.g2) at.set(placeOf(p), [p.g ? isSpan(p) ? 0 : over : null, p.g2 ? 0 : null])
  }
  const up = reseated(below, { ground: '', at }, surface)
  const stood = below.filter(p => up.has(p))
  return below.map((p, i) => {
    let is = up.get(p)
    if (!is && stood.length) {
      const away = (o: BuildPiece) => Math.hypot(o.x - p.x, o.z - p.z), near = stood.reduce((a, b) => away(b) < away(a) ? b : a)
      is = raised(p, up.get(near)!.y - near.y)
    }
    return is ? { ...pieces[i], y: is.y, ...(is.y2 === undefined ? {} : { y2: is.y2 }) } : pieces[i]
  })
}

/**
 * How far up or down what a vehicle was on or in has gone: the highest piece that was under it. `moved` is
 * each piece as it was with what it is now, `now` all that stands: one that stayed put carries nobody,
 * whatever has moved below it, and neither does a bridge over the vehicle's head. Nought where nothing did.
 */
export function carriedBy(at: { x: number; y: number; z: number }, moved: ReadonlyMap<BuildPiece, BuildPiece>, now: readonly BuildPiece[], size: number): number {
  // By where they stand and how high: a room hands back other objects for the pieces it was sent.
  const same = (p: BuildPiece): string => `${placeOf(p)}|${round(p.y)}`, came = new Set([...moved.values()].map(same))
  let under = -Infinity, by = 0
  for (const [was, is] of [...moved, ...now.filter(p => !came.has(same(p))).map(p => [p, p] as const)]) {
    const f = pieceFootprint(was)
    if (!f) continue
    const ax = wrapDelta(f.x, at.x, size), az = wrapDelta(f.z, at.z, size), bx = wrapDelta(f.x, f.x2, size), bz = wrapDelta(f.z, f.z2, size)
    const long = bx * bx + bz * bz, t = long > 0 ? Math.max(0, Math.min(1, (ax * bx + az * bz) / long)) : 0
    if (Math.hypot(ax - bx * t, az - bz * t) > f.r) continue
    const level = (p: BuildPiece) => p.y + ((p.y2 ?? p.y) - p.y) * t
    const floor = level(was)
    if (at.y >= floor && floor > under) { under = floor; by = level(is) - floor }
  }
  return by
}

export function readSeats(key: string): Seats | null {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE + key) ?? 'null') as { ground?: unknown; at?: unknown } | null
    if (!raw || typeof raw.ground !== 'string' || !raw.at || typeof raw.at !== 'object') return null
    const height = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null
    return {
      ground: raw.ground,
      at: new Map(Object.entries(raw.at).filter(([, v]) => Array.isArray(v)).map(([place, v]) => [place, (v as unknown[]).slice(0, 2).map(height) as unknown as Clearance])),
    }
  } catch { return null }
}

export function keepSeats(key: string, seats: Seats): void {
  try {
    if (seats.at.size) localStorage.setItem(STORE + key, JSON.stringify({ ground: seats.ground, at: Object.fromEntries(seats.at) }))
    else localStorage.removeItem(STORE + key)
  } catch { /* A full or forbidden store loses the clearances: the base then stands as it was saved. */ }
}
