/**
 * A built base as a link (#877).
 *
 * The owner chose this from the Factory ideas card, 23 December 2026: "Copy base link" while
 * building, and a way to set down the base that comes in one.
 *
 * A built base is a short list of pieces from the library, so the whole design fits in the link,
 * after its #: no server is sent that part, and none limits its length. The link carries a
 * blueprint: the pieces relative to the middle of the base and to its lowest footing, so it can be
 * set down on any ground in any world.
 *
 * A link is untrusted input. It is decoded into the same shape as a save and read by the save's
 * own parser (parseSave), so unknown kinds, broken numbers and oversize lists are dropped there.
 */
import { parseSave, pieceCenter, pieceKind, pieceRadius, type BuildPiece, type BuildSave } from './playerBase'
import { tileDelta } from './tile'

/** What comes before the code in a link, and the version tag every code starts with. */
const SHARE_MARK = '#base='
const TAG = 'b1.'
/** Read as the page loads: the game rewrites its own address later. */
const ARRIVED = typeof location === 'undefined' ? '' : location.hash
/** A blueprint reaches no further than this from its middle, m, and no higher or lower. */
const MAX_REACH = 900
const MAX_RISE = 400
/** Longest code read, characters. A full base of 240 pieces is well under this. */
const MAX_CODE = 60_000

/** A base ready to place: pieces relative to its middle (x, z) and its lowest footing (y). */
export interface Blueprint {
  readonly pieces: readonly BuildPiece[]
  /** Furthest any piece reaches from the middle, m. */
  readonly radius: number
  /** How far over its ground each piece was lifted, m (seating.ts clearances). */
  readonly clear: readonly number[]
}

const round = (v: number, places = 1): number => { const f = 10 ** places; return Math.round(v * f) / f }

/** The pieces of a save, moved so the middle of the base is the origin and its lowest footing is 0. */
export function blueprintOf(save: BuildSave, clear: readonly number[] = []): Blueprint {
  const pieces = save.pieces
  if (!pieces.length) return { pieces: [], radius: 0, clear: [] }
  let cx = 0, cz = 0
  for (const p of pieces) { const c = pieceCenter(p); cx += c.x; cz += c.z }
  cx /= pieces.length
  cz /= pieces.length
  const footings = pieces.filter(p => p.g === 1)
  const floor = Math.min(...(footings.length ? footings : pieces).map(p => p.y))
  const moved = pieces.map(p => ({
    ...p, x: p.x - cx, y: p.y - floor, z: p.z - cz,
    ...(p.x2 !== undefined ? { x2: p.x2 - cx, y2: p.y2! - floor, z2: p.z2! - cz } : {}),
  }))
  return { pieces: moved, radius: blueprintRadius(moved), clear: moved.map((_, i) => clear[i] ?? 0) }
}

function blueprintRadius(pieces: readonly BuildPiece[]): number {
  let radius = 0
  for (const p of pieces) {
    const c = pieceCenter(p)
    radius = Math.max(radius, Math.hypot(c.x, c.z) + pieceRadius(p))
  }
  return radius
}

/**
 * Every piece brought beside the first, the short way round the world. A base over the world's edge has pieces at both ends
 * of the map: their middle came out half a planet away, and the link lost all of them while the card said it was copied.
 */
function together(pieces: readonly BuildPiece[]): BuildPiece[] {
  const first = pieces[0]
  return pieces.map(p => {
    const dx = first.x + tileDelta(p.x, first.x) - p.x, dz = first.z + tileDelta(p.z, first.z) - p.z
    return { ...p, x: p.x + dx, z: p.z + dz, ...(p.x2 === undefined ? {} : { x2: p.x2 + dx, z2: p.z2! + dz }) }
  })
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(code: string): string {
  const binary = atob(code.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

/**
 * The code for a save: each piece as a short row [kind, x, y, z, turn, size, onGround, extras?],
 * positions to 10 cm, then base64 that is safe in a link. Empty when there is nothing to share.
 */
export function encodeBase(save: BuildSave, over: readonly number[] = []): string {
  const { pieces, clear } = blueprintOf({ ...save, pieces: together(save.pieces) }, over)
  if (!pieces.length) return ''
  const rows = pieces.map((p, i) => {
    const extras = {
      ...(p.x2 !== undefined ? { x2: round(p.x2), y2: round(p.y2!), z2: round(p.z2!), g2: p.g2 ?? 1 } : {}),
      ...(p.seed !== undefined ? { seed: p.seed } : {}),
      ...(p.c ? { c: p.c } : {}),
      ...(round(clear[i]) ? { h: round(clear[i]) } : {}),
    }
    const row: unknown[] = [p.k, round(p.x), round(p.y), round(p.z), round(p.r, 3), round(p.s, 2), p.g]
    if (Object.keys(extras).length) row.push(extras)
    return row
  })
  return TAG + toBase64Url(JSON.stringify(rows))
}

/** Read a code from a link. Anything malformed gives null, never a throw. */
export function decodeBase(code: string | null | undefined): Blueprint | null {
  if (!code || !code.startsWith(TAG) || code.length > MAX_CODE) return null
  let rows: unknown
  try { rows = JSON.parse(fromBase64Url(code.slice(TAG.length))) } catch { return null }
  if (!Array.isArray(rows)) return null
  const raw = rows.map((row, i) => {
    if (!Array.isArray(row)) return null
    const [k, x, y, z, r, s, g, extras] = row as unknown[]
    return { ...(extras && typeof extras === 'object' ? extras : {}), id: i + 1, k, x, y, z, r, s, g }
  })
  // The save's own parser is the gate: kinds, numbers and the piece limit are checked there.
  // Its places are from the middle of the base, not of any world, so no world's edge wraps them.
  const save = parseSave({ v: 1, n: 1, pieces: raw }, 0)
  const within = (p: BuildPiece): boolean =>
    Math.abs(p.x) <= MAX_REACH && Math.abs(p.z) <= MAX_REACH && Math.abs(p.y) <= MAX_RISE &&
    (p.x2 === undefined || (Math.abs(p.x2) <= MAX_REACH && Math.abs(p.z2!) <= MAX_REACH && Math.abs(p.y2!) <= MAX_RISE))
  const pieces = save.pieces.filter(within)
  if (!pieces.length) return null
  // The save has no room for how high a piece was lifted, so that is read here.
  const clear = pieces.map(p => { const h = (raw[p.id - 1] as { h?: unknown }).h; return typeof h === 'number' && h > 0 && h <= MAX_RISE ? h : 0 })
  // Re-centre, so a code edited by hand still places around the cursor.
  return blueprintOf({ v: 1, n: 1, pieces }, clear)
}

/**
 * The blueprint's pieces set down at a place: turned by `yaw` about the middle, its lowest
 * footing at `y`, with fresh ids from `firstId`. The turn follows the base system's own:
 * world = [x cos + z sin, -x sin + z cos].
 */
export function placeBlueprint(
  blueprint: Blueprint, at: { x: number; y: number; z: number }, yaw: number, firstId: number,
): BuildPiece[] {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const turn = (x: number, z: number): [number, number] => [at.x + x * c + z * s, at.z - x * s + z * c]
  return blueprint.pieces.map((p, i) => {
    const [x, z] = turn(p.x, p.z)
    const span = p.x2 !== undefined ? turn(p.x2, p.z2!) : null
    return {
      ...p, id: firstId + i, x, z, y: p.y + at.y,
      // A span is drawn between its two ends and has no turn of its own.
      r: pieceKind(p.k)?.form === 'span' ? 0 : p.r + yaw,
      ...(span ? { x2: span[0], z2: span[1], y2: p.y2! + at.y } : {}),
    }
  })
}

/** The base that came in this page's link, or null. */
export function arrivedBase(hash = ARRIVED): Blueprint | null {
  return hash.startsWith(SHARE_MARK) ? decodeBase(hash.slice(SHARE_MARK.length)) : null
}

/**
 * The link for a save, on this page's own address with everything else in it dropped, and how many pieces it leaves out: a
 * link reaches MAX_REACH from the middle of the base. Read back as whoever opens it will read it. Empty where none would come.
 */
export function shareLink(save: BuildSave, clear: readonly number[], origin: string, path = '/'): { link: string; left: number } {
  const code = encodeBase(save, clear), come = decodeBase(code)?.pieces.length ?? 0
  return { link: come ? `${origin}${path}${SHARE_MARK}${code}` : '', left: save.pieces.length - come }
}
