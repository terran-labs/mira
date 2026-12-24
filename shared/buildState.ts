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
 * apart by length). Each half is sent whole, in parts small enough for the ordinary message budget.
 */
export const MAX_BUILD_PIECES = 240
export const MAX_BUILD_STAMPS = 1500
/** Poured ponds among the stamps (sculpt.ts, MAX_PONDS): the terrain makes no more than this many. */
export const MAX_BUILD_PONDS = 24
export const MAX_BUILD_SCATTER = 600
export const MAX_BUILD_ROADS = 16
export const MAX_BUILD_ROAD_POINTS = 64
export const MAX_BUILD_RIVERS = 12
export const BUILD_PIECES_PER_PART = 40
export const BUILD_STAMPS_PER_PART = 150
export const BUILD_SCATTER_PER_PART = 100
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
export const BUILD_FINISHES: readonly string[] = ['mire', 'utopian', 'alpine', 'desert', 'volcanic']

export type BuildHalf = 'p' | 's' | 'c' | 'r'
export const BUILD_HALVES: readonly BuildHalf[] = ['s', 'r', 'c', 'p']
export const isBuildHalf = (h: unknown): h is BuildHalf => h === 'p' || h === 's' || h === 'c' || h === 'r'
export interface WirePiece {
  id: number; k: string; x: number; y: number; z: number; r: number; s: number; g: 0 | 1
  x2?: number; y2?: number; z2?: number; g2?: 0 | 1; seed?: number; c?: string
}
export type WireStamp = [t: number, x: number, z: number, r: number, a: number]

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const within = (v: unknown, limit: number): v is number => num(v) && Math.abs(v) <= limit
/** Rounded, and never minus zero: JSON writes that as 0, and both ends must hold the same value. */
const round = (v: number, places: number): number => { const f = 10 ** places; return Math.round(v * f) / f + 0 }
/** Farther than any world reaches from its centre, and higher than any ground or deck. */
const FAR = 8192
const HIGH = 6000

/** A world's name on the wire: short, plain characters only. */
export function cleanBuildKey(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_KEY && /^[\w:.\-]+$/.test(raw) ? raw : null
}

/** Pieces from untrusted JSON: unknown kinds, repeated ids and broken numbers are dropped. */
export function cleanBuildPieces(raw: unknown): WirePiece[] {
  if (!Array.isArray(raw)) return []
  const out: WirePiece[] = []
  const seen = new Set<number>()
  for (const item of raw) {
    if (out.length >= MAX_BUILD_PIECES) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const p = item as Record<string, unknown>
    const form = typeof p.k === 'string' && Object.prototype.hasOwnProperty.call(BUILD_KINDS, p.k) ? BUILD_KINDS[p.k] : undefined
    if (!form || !num(p.id) || !Number.isInteger(p.id) || p.id < 1 || p.id > 1e9 || seen.has(p.id)) continue
    if (!within(p.x, FAR) || !within(p.y, HIGH) || !within(p.z, FAR)) continue
    const span = form === 'span'
    if (span && !(within(p.x2, FAR) && within(p.y2, HIGH) && within(p.z2, FAR))) continue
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

/** Stamps from untrusted JSON, as `[t, x, z, r, a]`; anything else is dropped. */
export function cleanBuildStamps(raw: unknown): WireStamp[] {
  if (!Array.isArray(raw)) return []
  const out: WireStamp[] = []
  let ponds = 0
  for (const item of raw) {
    if (out.length >= MAX_BUILD_STAMPS) break
    if (!Array.isArray(item) || item.length !== 5) continue
    const [t, x, z, r, a] = item as unknown[]
    if (t !== 0 && t !== 1 && t !== 2 && t !== 3 && t !== 4) continue
    if (t === 4 && ++ponds > MAX_BUILD_PONDS) continue
    if (!within(x, FAR) || !within(z, FAR) || !num(r) || !within(a, 4000)) continue
    out.push([t, round(x, 1), round(z, 1), round(Math.max(8, Math.min(160, r)), 1), round(Math.max(-2000, a), 1)])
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

/** Collects the parts of one send. A part out of order, or of another send, starts over. */
export class BuildAssembler {
  private q = -1
  private half: BuildHalf = 'p'
  private key = ''
  private parts: unknown[][] = []

  /** Returns the whole raw list once its last part has arrived. */
  add(half: BuildHalf, key: string, q: number, i: number, n: number, d: unknown): unknown[] | null {
    if (!Array.isArray(d) || d.length > buildPartSize(half) || !Number.isInteger(i) || !Number.isInteger(n)
      || n < 1 || n > buildMaxParts(half) || i < 0 || i >= n) { this.q = -1; return null }
    if (i === 0) { this.q = q; this.half = half; this.key = key; this.parts = [] }
    else if (q !== this.q || half !== this.half || key !== this.key || i !== this.parts.length) { this.q = -1; return null }
    this.parts.push(d)
    if (i < n - 1) return null
    this.q = -1
    return this.parts.flat()
  }
}
