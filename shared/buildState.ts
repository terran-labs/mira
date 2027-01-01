/**
 * What a room carries of a world's player-built bases and hand-shaped ground (#542), and the
 * checks the room applies to it. The room never trusts a client's JSON and never needs the mesh
 * code: it knows the library's kind names, which of them are spans, and the ranges numbers must
 * sit in. `tests/build/room-sync.test.ts` holds this list equal to the client's library.
 *
 * A build has four halves that travel separately, so setting down a piece does not resend the
 * ground: `p` pieces (the objects `serializeSave` writes), `s` sculpt stamps (`[t, x, z, r, a]`),
 * `c` painted plants (`[k, x, z, r, d, s, ...v]`, scatter.ts) and `r` roads and river sources
 * (playerPaths.ts: a road is its flat `[x0, z0, x1, z1, ...]`, a river source is `[x, z]`, told
 * apart by length).
 *
 * The room numbers every item as it accepts it and keeps who made it, so several people can build
 * at once: a change is a small edit (`build-edit`: items to add, numbers to take away), everybody
 * holds the items in number order, and so everybody makes the same world. A whole half (`build`,
 * in parts small enough for the ordinary message budget) starts a world's build or replaces much
 * of it, and brings a joiner everything.
 */
import { defineParam } from './params'
import { wrapDelta } from './wrap'

export const MAX_BUILD_PIECES = 240
export const MAX_BUILD_STAMPS = 1500
/** Poured ponds among the stamps (sculpt.ts, MAX_PONDS): the terrain makes no more than this many. */
export const MAX_BUILD_PONDS = 24
export const MAX_BUILD_SCATTER = 600
export const MAX_BUILD_ROADS = 16
export const MAX_BUILD_ROAD_POINTS = 64
export const MAX_BUILD_RIVERS = 12
export const BUILD_PIECES_PER_PART = 34
export const BUILD_STAMPS_PER_PART = 150
export const BUILD_SCATTER_PER_PART = 80
/** Vehicles one stamp of trees may say it keeps off (scatter.ts MAX_PARKED). */
export const MAX_BUILD_PARKED = 2
/** Roads and river sources to a part: a full road is 128 numbers. */
export const BUILD_PATHS_PER_PART = 5
/** Whole sends of any half a player may make in ten seconds. */
export const BUILD_SENDS_PER_10S = 20
const MAX_KEY = 96

/** Library kind names and their form. */
export const BUILD_KINDS: Readonly<Record<string, 'piece' | 'span' | 'base'>> = {
  pad: 'piece', plaza: 'piece', terrace: 'piece', ring: 'piece', dome: 'piece', garden: 'piece', hangar: 'piece', seabed: 'piece',
  onion: 'piece', spire: 'piece', minaret: 'piece', arch: 'piece', ogee: 'piece', pool: 'piece', rosette: 'piece',
  span: 'span', ramp: 'piece', spiral: 'piece', kicker: 'piece', gate: 'piece', landing: 'piece',
  'base-overpass': 'base', 'base-skydeck': 'base', 'base-hangar': 'base', 'base-atrium': 'base',
  'base-citadel': 'base', 'base-colonnade': 'base', 'base-star': 'base',
}
/**
 * What a piece counts as against MAX_BUILD_PIECES: one for about every 0.6 MB a device in the world
 * keeps for it, so that a full world is about 140 MB whatever it is full of. Measured on 24 December
 * 2026 with all three levels of detail, at the largest size: whole bases 5.5 to 11.7 MB, the garden
 * 1.6, the minaret, onion dome, halo deck and spiral 0.9 to 1, everything else 0.6 or less, and a
 * bridge on piers 0.6 for every 50 m. Held by tests/build/piece-weight.test.ts.
 */
export const BUILD_BASE_WEIGHT = 20
export const BUILD_SPAN_PER_PIECE = 50
const BUILD_HEAVY: Readonly<Record<string, number>> = { garden: 3, minaret: 2, onion: 2, ring: 2, spiral: 2 }
export const BUILD_FINISHES: readonly string[] = ['mire', 'utopian', 'alpine', 'desert', 'volcanic', 'moon']

export type BuildHalf = 'p' | 's' | 'c' | 'r'
export const BUILD_HALVES: readonly BuildHalf[] = ['s', 'r', 'c', 'p']
export const isBuildHalf = (h: unknown): h is BuildHalf => h === 'p' || h === 's' || h === 'c' || h === 'r'
export interface WirePiece {
  id: number; k: string; x: number; y: number; z: number; r: number; s: number; g: 0 | 1
  x2?: number; y2?: number; z2?: number; g2?: 0 | 1; seed?: number; c?: string
}
export type WireStamp = [t: number, x: number, z: number, r: number, a: number, shape?: number]
/** The shapes a brush may have (src/world/terrain/stencils.ts STENCILS). A stroke of the first, the round one, is sent without it;
 *  for the others it is 360 times the shape and the degrees it is turned, one number so that a full part stays under the room's message limit. */
export const BRUSH_SHAPES = 6

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const within = (v: unknown, limit: number): v is number => num(v) && Math.abs(v) <= limit
/** Rounded, and never minus zero: JSON writes that as 0, and both ends must hold the same value. */
const round = (v: number, places: number): number => { const f = 10 ** places; return Math.round(v * f) / f + 0 }
/** The shortest and the longest a ramp or bridge may be, m, and a little more than the steepest build mode lays (playerBase.ts BUILD_RAMP_TAN). */
export const BUILD_SPAN_LEAST = 8
export const BUILD_SPAN_MOST = 220
const SPAN_STEEPEST = 0.5
/** Farther than any world reaches from its centre, and higher than any ground or deck. */
const FAR = 8192
const HIGH = 6000

/** A world's name on the wire: short, plain characters only. */
export function cleanBuildKey(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_KEY && /^[\w:.\-]+$/.test(raw) ? raw : null
}

/** What a piece of a known kind counts as. A bridge with no ends yet counts as the shortest. */
export function pieceWeight(p: Pick<WirePiece, 'k'> & Partial<WirePiece>): number {
  const form = BUILD_KINDS[p.k]
  if (form === 'base') return BUILD_BASE_WEIGHT
  if (form !== 'span') return BUILD_HEAVY[p.k] ?? 1
  if (p.x === undefined || p.z === undefined || p.x2 === undefined || p.z2 === undefined) return 1
  // Between the ends as they are sent, and to the centimetre again: 50 m is 50.00000000000001 at some
  // places, and a bridge must count the same wherever it stands, on a page and in the room.
  return Math.max(1, Math.ceil(round(Math.hypot(round(p.x2, 2) - round(p.x, 2), round(p.z2, 2) - round(p.z, 2)), 2) / BUILD_SPAN_PER_PIECE))
}

/** Pieces from untrusted JSON: unknown kinds, repeated ids and broken numbers are dropped. */
export function cleanBuildPieces(raw: unknown): WirePiece[] {
  if (!Array.isArray(raw)) return []
  const out: WirePiece[] = []
  const seen = new Set<number>()
  let weight = 0
  for (const item of raw) {
    if (weight >= MAX_BUILD_PIECES) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const p = item as Record<string, unknown>
    const form = typeof p.k === 'string' && Object.prototype.hasOwnProperty.call(BUILD_KINDS, p.k) ? BUILD_KINDS[p.k] : undefined
    if (!form || !num(p.id) || !Number.isInteger(p.id) || p.id < 1 || p.id > 1e9 || seen.has(p.id)) continue
    if (!within(p.x, FAR) || !within(p.y, HIGH) || !within(p.z, FAR)) continue
    const span = form === 'span'
    if (span) {
      if (!within(p.x2, FAR) || !within(p.y2, HIGH) || !within(p.z2, FAR)) continue
      // To the centimetre the ends are rounded to: one laid at the very limit still passes.
      const run = Math.hypot(p.x2 - p.x, p.z2 - p.z)
      if (run < BUILD_SPAN_LEAST - 0.02 || run > BUILD_SPAN_MOST + 0.02 || Math.abs(p.y2 - p.y) > run * SPAN_STEEPEST) continue
    }
    const adds = pieceWeight(p as unknown as WirePiece)
    if (weight + adds > MAX_BUILD_PIECES) continue
    weight += adds
    seen.add(p.id)
    out.push({
      id: p.id, k: p.k as string, x: round(p.x, 2), y: round(p.y, 2), z: round(p.z, 2),
      r: within(p.r, 1000) ? round(p.r, 4) : 0,
      s: num(p.s) ? round(Math.max(0.6, Math.min(1.8, p.s)), 3) : 1,
      g: p.g === 0 ? 0 : 1,
      ...(span ? { x2: round(p.x2 as number, 2), y2: round(p.y2 as number, 2), z2: round(p.z2 as number, 2), g2: p.g2 === 0 ? 0 as const : 1 as const } : {}),
      ...(num(p.seed) && p.seed >= 0 && p.seed <= 0xffffffff ? { seed: Math.floor(p.seed) } : {}),
      ...(typeof p.c === 'string' && BUILD_FINISHES.includes(p.c) ? { c: p.c } : {}),
    })
  }
  return out
}

/** Stamps from untrusted JSON, as `[t, x, z, r, a]` and the shape where it has one; anything else is dropped. */
export function cleanBuildStamps(raw: unknown): WireStamp[] {
  if (!Array.isArray(raw)) return []
  const out: WireStamp[] = []
  let ponds = 0
  for (const item of raw) {
    if (out.length >= MAX_BUILD_STAMPS) break
    if (!Array.isArray(item) || (item.length !== 5 && item.length !== 6)) continue
    const [t, x, z, r, a, shape] = item as unknown[]
    if (t !== 0 && t !== 1 && t !== 2 && t !== 3 && t !== 4) continue
    if (item.length === 6 && (t === 4 || !Number.isInteger(shape) || (shape as number) < 360 || (shape as number) >= 360 * BRUSH_SHAPES)) continue
    if (t === 4 && ++ponds > MAX_BUILD_PONDS) continue
    if (!within(x, FAR) || !within(z, FAR) || !num(r) || !within(a, 4000)) continue
    out.push([t, round(x, 1), round(z, 1), round(Math.max(8, Math.min(160, r)), 1), round(Math.max(-2000, a), 1), ...(item.length === 6 ? [shape as number] : []) as [number?]])
  }
  return out
}

export type WireScatter = [k: number, x: number, z: number, r: number, d: number, s: number, ...v: number[]]
/** A road, `[x0, z0, x1, z1, ...]` of two to 64 points, or a river source, `[x, z]`. */
export type WirePath = number[]

/** Painted plants from untrusted JSON, as `[k, x, z, r, d, s]`, trees with up to two vehicles' `x, z` after; anything else is dropped. */
export function cleanBuildScatter(raw: unknown): WireScatter[] {
  if (!Array.isArray(raw)) return []
  const out: WireScatter[] = []
  for (const item of raw) {
    if (out.length >= MAX_BUILD_SCATTER) break
    if (!Array.isArray(item) || item.length < 6 || item.length % 2 || item.length > 6 + MAX_BUILD_PARKED * 2) continue
    const [k, x, z, r, d, seed, ...parked] = item as unknown[]
    if (k !== 0 && k !== 1 && k !== 2) continue
    if (parked.length && (k !== 0 || !parked.every(v => within(v, FAR)))) continue
    if (!within(x, FAR) || !within(z, FAR) || !num(r) || !num(d) || !within(seed, 0xffffffff)) continue
    out.push([k, round(x, 1), round(z, 1), round(Math.max(8, Math.min(160, r)), 1), round(Math.max(0, Math.min(1, d)), 1), Math.abs(Math.trunc(seed)) % 2147483647, ...(parked as number[]).map(v => round(v, 1))])
  }
  return out
}

/** Roads and river sources from untrusted JSON; anything that is neither is dropped. */
export function cleanBuildPaths(raw: unknown): WirePath[] {
  if (!Array.isArray(raw)) return []
  const out: WirePath[] = []
  let roads = 0, rivers = 0
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2 || item.length % 2 || item.length > MAX_BUILD_ROAD_POINTS * 2) continue
    if (!item.every(v => within(v, FAR))) continue
    if (item.length === 2 ? ++rivers > MAX_BUILD_RIVERS : ++roads > MAX_BUILD_ROADS) continue
    out.push((item as number[]).map(v => round(v, 1)))
  }
  return out
}

const PART_SIZE: Readonly<Record<BuildHalf, number>> = { p: BUILD_PIECES_PER_PART, s: BUILD_STAMPS_PER_PART, c: BUILD_SCATTER_PER_PART, r: BUILD_PATHS_PER_PART }
const MAX_ITEMS: Readonly<Record<BuildHalf, number>> = { p: MAX_BUILD_PIECES, s: MAX_BUILD_STAMPS, c: MAX_BUILD_SCATTER, r: MAX_BUILD_ROADS + MAX_BUILD_RIVERS }
export const buildPartSize = (half: BuildHalf): number => PART_SIZE[half]
export const buildMaxParts = (half: BuildHalf): number => Math.ceil(MAX_ITEMS[half] / PART_SIZE[half])

/** One half from untrusted JSON, by its letter. */
export function cleanBuildHalf(half: BuildHalf, raw: unknown): unknown[] {
  return half === 'p' ? cleanBuildPieces(raw) : half === 's' ? cleanBuildStamps(raw) : half === 'c' ? cleanBuildScatter(raw) : cleanBuildPaths(raw)
}

/** Split one half into parts; an empty half is one empty part. */
export function buildParts<T>(half: BuildHalf, items: readonly T[]): T[][] {
  const size = buildPartSize(half)
  const parts: T[][] = []
  for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size))
  return parts.length ? parts : [[]]
}

/** One part of a whole half: its items, with the room's number and the author of each where it says them. */
export interface BuildPart { i: number; n: number; d: unknown; ns?: unknown; as?: unknown }

/** Collects the parts of one send. A part out of order, or of another send, starts over. */
export class BuildAssembler {
  private q = -1
  private half: BuildHalf = 'p'
  private key = ''
  private parts: { d: unknown[]; ns: unknown[]; as: unknown[] }[] = []

  /** Returns the whole raw list once its last part has arrived. */
  add(half: BuildHalf, key: string, q: number, part: BuildPart): { d: unknown[]; ns: unknown[]; as: unknown[] } | null {
    const { i, n, d } = part
    if (!Array.isArray(d) || d.length > buildPartSize(half) || !Number.isInteger(i) || !Number.isInteger(n)
      || n < 1 || n > buildMaxParts(half) || i < 0 || i >= n) { this.q = -1; return null }
    if (i === 0) { this.q = q; this.half = half; this.key = key; this.parts = [] }
    else if (q !== this.q || half !== this.half || key !== this.key || i !== this.parts.length) { this.q = -1; return null }
    // Beside every item or not at all: a short list would give the rest the wrong maker.
    const beside = (raw: unknown): unknown[] => Array.isArray(raw) && raw.length === d.length ? raw : d.map(() => undefined)
    this.parts.push({ d, ns: beside(part.ns), as: beside(part.as) })
    if (i < n - 1) return null
    this.q = -1
    return { d: this.parts.flatMap(p => p.d), ns: this.parts.flatMap(p => p.ns), as: this.parts.flatMap(p => p.as) }
  }
}

// ---------------------------------------------------------------------------------------------
// Building together

/** What a limit counts. A pond is a stroke as well, and counts as both. */
export type BuildType = 'piece' | 'stroke' | 'pond' | 'plant' | 'road' | 'river'
export const BUILD_LIMITS: Readonly<Record<BuildType, number>> = {
  piece: MAX_BUILD_PIECES, stroke: MAX_BUILD_STAMPS, pond: MAX_BUILD_PONDS, plant: MAX_BUILD_SCATTER, road: MAX_BUILD_ROADS, river: MAX_BUILD_RIVERS,
}
/** The part of each limit guests may use between them, so whoever started the world can always build. */
export const BUILD_GUESTS_PART = 0.75

/**
 * Whether everyone in the world may build in it, or only whoever started it (the owner, 24 December
 * 2026: "By default, only the host may build, but I want the host to be able to turn on building for
 * all players in any world they are the host of"). The room takes these four from whoever started
 * the world and from nobody else, host seat or not.
 */
export const buildEveryone = defineParam<boolean>({
  id: 'build.everyone', label: 'Everyone can build', group: 'Build', scope: 'world', default: false,
})
export const buildGuestShare = defineParam<number>({
  id: 'build.guestShare', label: 'Each guest\'s share of what a world holds (%)', group: 'Build', scope: 'world', default: 17, min: 1, max: 75, step: 1,
})
export const buildGuestBrush = defineParam<number>({
  id: 'build.guestBrush', label: 'Widest brush a guest may use (m)', group: 'Build', scope: 'world', default: 60, min: 8, max: 160, step: 1,
})
export const buildClearance = defineParam<number>({
  id: 'build.clearance', label: 'Room guests leave around other vehicles (m)', group: 'Build', scope: 'world', default: 15, min: 0, max: 60, step: 1,
})
export const BUILDER_PARAMS: ReadonlySet<string> = new Set([buildEveryone.def.id, buildGuestShare.def.id, buildGuestBrush.def.id, buildClearance.def.id])

/** How many of a type one guest may have standing. */
export const guestLimit = (type: BuildType, sharePercent: number): number => Math.max(1, Math.floor(BUILD_LIMITS[type] * sharePercent / 100))

/** The types an item counts as. */
export function buildTypes(half: BuildHalf, item: unknown): readonly BuildType[] {
  if (half === 'p') return ['piece']
  if (half === 'c') return ['plant']
  if (half === 'r') return [(item as WirePath).length > 2 ? 'road' : 'river']
  return (item as WireStamp)[0] === 4 ? ['stroke', 'pond'] : ['stroke']
}

/** How much an item takes of each limit it counts against: one, but for the heavier pieces. */
export function buildWeight(half: BuildHalf, item: unknown): number {
  return half === 'p' ? pieceWeight(item as WirePiece) : 1
}

/** One checked item from untrusted JSON, or undefined. A piece's own id means nothing here: the room's number names it. */
export function cleanBuildItem(half: BuildHalf, raw: unknown): unknown {
  const item = half === 'p' && raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw, id: 1 } : raw
  return cleanBuildHalf(half, [item])[0]
}

/** The same for the same item on every screen, whatever number it has. */
export function buildText(half: BuildHalf, item: unknown): string {
  if (half !== 'p') return JSON.stringify(item)
  const { id: _, ...rest } = item as WirePiece
  return JSON.stringify(rest)
}

/** A piece set higher or lower where it stands: its number, its height, and for a ramp or bridge its far end's. */
export type WireLift = readonly [n: number, y: number, y2?: number]

/** A piece at the heights a lift gives it, or undefined when that is not a piece that passes: too steep a ramp, or a height for an end it has not got. */
export function liftedPiece(piece: WirePiece, lift: readonly unknown[]): WirePiece | undefined {
  if (lift.length !== (piece.x2 === undefined ? 2 : 3)) return undefined
  const lifted = cleanBuildItem('p', { ...piece, y: lift[1], ...(lift.length === 3 ? { y2: lift[2] } : {}) }) as WirePiece | undefined
  return lifted && { ...lifted, id: piece.id }
}

/** An item as the room holds it. `n`: its number, rising with every item the room accepts. `a`: its author's place in the authors table. */
export interface BuildRow { n: number; a: number; d: unknown }

/** A whole half as rows: items that do not pass, and any past what a world may hold, are dropped. */
export function cleanBuildRows(half: BuildHalf, raw: { d: readonly unknown[]; ns: readonly unknown[]; as: readonly unknown[] }): BuildRow[] {
  const out: BuildRow[] = [], count: Partial<Record<BuildType, number>> = {}
  const whole = (v: unknown): number => typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0
  raw.d.forEach((item, i) => {
    const d = cleanBuildItem(half, item)
    if (d === undefined) return
    const types = buildTypes(half, d), weight = buildWeight(half, d)
    if (types.some(t => (count[t] ?? 0) + weight > BUILD_LIMITS[t])) return
    for (const t of types) count[t] = (count[t] ?? 0) + weight
    out.push({ n: whole(raw.ns[i]), a: whole(raw.as[i]), d })
  })
  return out
}

/** The most an edit may carry: items added, numbers taken away (or pieces lifted), and characters in all, far under what any message may be. */
export const BUILD_EDIT_ADDS = 64
export const BUILD_EDIT_DROPS = 128
export const BUILD_EDIT_CHARS = 2048
/** Edits a second and at once, for a guest and for whoever started the world. */
export const BUILD_EDIT_RATE = { guest: { perSecond: 4, burst: 12 }, builder: { perSecond: 10, burst: 40 } } as const
/** People a build remembers as its makers, whoever started the world among them. */
export const MAX_BUILD_AUTHORS = 64

/**
 * Why the room refused an edit. All of it is refused or none, so sender and room never hold different parts of it.
 * `closed`: this player may not build here. `world`: the room holds another world's build. `size`: too
 * much, too wide a brush, or an item that does not pass. `rate`: too soon. `owner`: somebody else's
 * item, or ground under one. `near`: on somebody's vehicle. `budget`: no room left for it.
 */
export type BuildRefusal = 'closed' | 'world' | 'size' | 'rate' | 'owner' | 'near' | 'budget'

/** How far each piece reaches from its middle at its usual size, m, as the library says (held by the test). */
export const BUILD_REACH: Readonly<Record<string, number>> = {
  pad: 14, plaza: 26, terrace: 13, ring: 21, dome: 16, garden: 14, hangar: 22, seabed: 18, onion: 15, spire: 6, minaret: 5, arch: 10, ogee: 10,
  pool: 9, rosette: 6, ramp: 17, spiral: 23, gate: 9, kicker: 15, landing: 21,
  'base-overpass': 74, 'base-skydeck': 101, 'base-hangar': 90, 'base-atrium': 81, 'base-citadel': 80, 'base-colonnade': 80, 'base-star': 80,
}
/** Half the width of a ramp or bridge, and of the ground a laid road is graded over, m. */
export const BUILD_SPAN_HALF = 4.8
const ROAD_HALF = 8

/** A vehicle this near where a stamp of trees says it stood is the one it means, m: trees keep 7 m off that place (scatter.ts VEHICLE_REACH). */
const NAMED = 5
/** How far past the brush its outermost tree still reaches a vehicle, m. */
const TRUNK = 3

interface Disc { x: number; z: number; r: number }
/** The ground an item covers, as discs: one, or a row of them along a ramp or a road. */
function discsOf(half: BuildHalf, item: unknown): Disc[] {
  const along = (x: number, z: number, x2: number, z2: number, r: number, into: Disc[]) => {
    const steps = Math.min(64, Math.max(1, Math.ceil(Math.hypot(x2 - x, z2 - z) / r)))
    for (let i = 0; i <= steps; i++) into.push({ x: x + (x2 - x) * i / steps, z: z + (z2 - z) * i / steps, r })
    return into
  }
  if (half === 'p') {
    const p = item as WirePiece
    if (p.x2 !== undefined && p.z2 !== undefined) return along(p.x, p.z, p.x2, p.z2, BUILD_SPAN_HALF, [])
    return [{ x: p.x, z: p.z, r: (BUILD_REACH[p.k] ?? 0) * p.s }]
  }
  if (half === 'r') {
    const line = item as WirePath, out: Disc[] = []
    if (line.length === 2) return [{ x: line[0], z: line[1], r: ROAD_HALF }]
    for (let i = 0; i + 3 < line.length; i += 2) along(line[i], line[i + 1], line[i + 2], line[i + 3], ROAD_HALF, out)
    return out
  }
  const [, x, z, r] = item as WireStamp
  return [{ x, z, r }]
}

/** The least distance between the ground two items cover, m, below nought where they overlap. `size`: the side of the wrapping world. */
export function buildGap(half: BuildHalf, item: unknown, otherHalf: BuildHalf, other: unknown, size: number): number {
  let least = Infinity
  const others = discsOf(otherHalf, other)
  for (const a of discsOf(half, item)) for (const b of others) least = Math.min(least, Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size)) - a.r - b.r)
  return least
}

/** The least distance from the ground an item covers to a point, m, below nought inside it. */
export function buildDistance(half: BuildHalf, item: unknown, x: number, z: number, size: number): number {
  let least = Infinity
  for (const a of discsOf(half, item)) least = Math.min(least, Math.hypot(wrapDelta(a.x, x, size), wrapDelta(a.z, z, size)) - a.r)
  return least
}

/** The rules a guest's item is held to, and what they need to know. The guest's own game asks first, so the room rarely has to refuse. */
export interface GuestRules {
  /** Where everyone else's vehicle is. */
  vehicles: readonly { x: number; z: number }[]
  clearance: number
  brush: number
  size: number
  /** Every piece that is not this guest's. */
  others: readonly unknown[]
}

/**
 * Why a guest's item may not go where it is, or null.
 *  - A piece keeps clear of other people's vehicles. Shaped ground only has to leave the ground they
 *    are on alone: a hill beside a parked vehicle moves nobody.
 *  - Nobody reshapes, floods or paves the ground under what somebody else built.
 *  - Painted trees keep off the vehicles their stamp names, so everybody's under the brush must be named.
 */
export function guestRefusal(half: BuildHalf, item: unknown, rules: GuestRules): 'size' | 'near' | 'owner' | null {
  if (half === 's' || half === 'c') if ((item as WireStamp)[3] > rules.brush) return 'size'
  // Everything build mode makes is inside the world's tile (a ramp by its first end).
  if (rules.size > 0 && discsOf(half, item).slice(0, 1).some(d => Math.max(Math.abs(d.x), Math.abs(d.z)) > rules.size / 2 + 0.1)) return 'size'
  if (half === 'c') {
    const [kind, , , , , , ...named] = item as WireScatter
    const clearOf = (v: { x: number; z: number }) => {
      for (let i = 0; i + 1 < named.length; i += 2) if (Math.hypot(wrapDelta(named[i], v.x, rules.size), wrapDelta(named[i + 1], v.z, rules.size)) < NAMED) return true
      return false
    }
    return kind === 0 && rules.vehicles.some(v => buildDistance(half, item, v.x, v.z, rules.size) < TRUNK && !clearOf(v)) ? 'near' : null
  }
  const clear = half === 'p' ? rules.clearance : 0
  if (rules.vehicles.some(v => buildDistance(half, item, v.x, v.z, rules.size) < clear)) return 'near'
  if (half !== 'p' && rules.others.some(p => buildGap(half, item, 'p', p, rules.size) < 0)) return 'owner'
  return null
}
