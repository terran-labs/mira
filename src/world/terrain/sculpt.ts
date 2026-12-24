/**
 * Ground a player shaped by hand (#542).
 *
 * The owner, 23 December 2026: a build mode with "terrain sculpting tools" and "paint brushes to
 * raise hills, carve valleys".
 *
 * A world's ground is generated from its seed, so a player's shaping is kept as a short list of
 * brush stamps and applied as one more generation pass, straight after the planet's own shape.
 * Everything that follows reads the shaped ground: the sea floods what is carved below it, roads
 * route across it, lakes, bases and plants are placed on it. Nothing downstream needs to know.
 *
 * The stamps travel with the request to the terrain worker, so a shaped world still generates
 * off the main thread.
 *
 * A pond stamp ("have water flow around the terrain according to gravity") is not a height
 * change but a pour: the liquid stands in the hollow under the brush, its surface just under
 * the lowest point of the brush's rim, so it never stands higher than the ground that holds it.
 * It becomes one of the world's pools, exactly as an inland lake does (inlandLakes.ts), so the
 * surface, the swimming, the wakes and the maps already know it. On a lava planet it is lava.
 */
import type { TerrainData, TerrainPass } from './generate'
import { carveLake } from './inlandLakes'
import { wrapCoord } from '../../../shared/wrap'
import { PAD_VEGETATION_CLEAR } from './roadConstants'

export const SCULPT = { raise: 0, carve: 1, level: 2, smooth: 3, pond: 4 } as const
export type SculptKind = (typeof SCULPT)[keyof typeof SCULPT]

export interface SculptStamp {
  /** SCULPT kind. */
  readonly t: SculptKind
  readonly x: number
  readonly z: number
  /** Brush radius, m. */
  readonly r: number
  /** Raise and carve: metres at the centre. Level: the height to level to. Smooth: strength 0..1. Pond: unused. */
  readonly a: number
}

export const MAX_STAMPS = 1500
export const MIN_BRUSH = 8
export const MAX_BRUSH = 160
/** Ponds a world keeps, and the narrowest one, m. Each is a water body the world draws. */
export const MAX_PONDS = 24
export const MIN_POND = 18
/** A pond keeps this far from a road's centre line, m, so no road is drowned or undercut. */
const POND_ROAD_CLEAR = 10
/** A pond's water keeps this far beyond an arrival pad's staging surface (PAD_VEGETATION_CLEAR), m. */
export const POND_PAD_CLEAR = 4
/** Whether a pond of radius `r` at (x, z) would cover an arrival pad: the dock says so (BuildMode). */
export function pondCoversPad(data: Pick<TerrainData, 'layout' | 'size'>, x: number, z: number, r: number): boolean {
  const radius = Math.max(MIN_POND, r)
  return !!data.layout?.spawns?.some(p => Math.hypot(wrapCoord(x - p.x, data.size), wrapCoord(z - p.z, data.size)) < radius + PAD_VEGETATION_CLEAR + POND_PAD_CLEAR)
}
/** Hand shaping never lifts or digs the ground past this many metres from where the planet put it. */
const MAX_CHANGE = 220

let source: (() => readonly SculptStamp[]) | null = null

/** Name where the current world's stamps come from. Read at every generation. */
export function setSculptSource(read: (() => readonly SculptStamp[]) | null): void { source = read }

export function currentSculpt(): readonly SculptStamp[] {
  try { return source?.() ?? [] } catch { return [] }
}

/** A short text that changes whenever the stamps do, for cache keys. */
export function sculptKey(stamps: readonly SculptStamp[]): string {
  if (!stamps.length) return ''
  let h = 2166136261
  for (const s of stamps) {
    for (const v of [s.t, s.x, s.z, s.r, s.a]) {
      h ^= Math.round(v * 100) | 0
      h = Math.imul(h, 16777619)
    }
  }
  return `${stamps.length}.${(h >>> 0).toString(36)}`
}

/** Stamps saved further out than this are junk, not places: dropped before any arithmetic (#542 review, finding 7). */
export const MAX_STAMP_COORD = 1e6

/**
 * Read stamps from untrusted JSON, dropping anything malformed. With the world's tile `size`, each
 * stamp is brought into the tile (an old save may hold a brush hit just past the edge).
 */
export function parseSculpt(raw: unknown, size = 0): SculptStamp[] {
  if (!Array.isArray(raw)) return []
  const out: SculptStamp[] = []
  for (const item of raw) {
    if (out.length >= MAX_STAMPS) break
    if (!item || typeof item !== 'object') continue
    const { t, x, z, r, a } = item as Record<string, unknown>
    if (t !== 0 && t !== 1 && t !== 2 && t !== 3 && t !== 4) continue
    if (![x, z, r, a].every(v => typeof v === 'number' && Number.isFinite(v))) continue
    if (Math.abs(x as number) > MAX_STAMP_COORD || Math.abs(z as number) > MAX_STAMP_COORD) continue
    out.push({
      t, x: size > 0 ? wrapCoord(x as number, size) : x as number, z: size > 0 ? wrapCoord(z as number, size) : z as number,
      r: Math.max(MIN_BRUSH, Math.min(MAX_BRUSH, r as number)),
      a: Math.max(-2000, Math.min(4000, a as number)),
    })
  }
  return out
}

/** Soft brush: full at the centre, level and smooth at the rim. */
function falloff(t: number): number {
  if (t >= 1) return 0
  const u = 1 - t * t
  return u * u
}

/**
 * Apply the stamps to the heights, in order. The world wraps, so a brush over an edge shapes
 * both sides. The last row and column are the image of the first and are sealed afterwards
 * (sealSeam), so only the first n - 1 are written.
 */
export function applySculpt(data: TerrainData, stamps: readonly SculptStamp[]): void {
  if (!stamps.length) return
  const { resolution: n, cell, heights, size } = data
  const m = n - 1
  const half = size / 2
  const original = new Float32Array(heights)
  const wrap = (i: number): number => ((i % m) + m) % m
  let before: Float32Array | null = null
  for (const s of stamps) {
    if (s.t === SCULPT.pond) continue
    // Into the tile first: a far coordinate in float arithmetic never steps the loops below forward.
    const cx = (wrapCoord(s.x, size) + half) / cell, cz = (wrapCoord(s.z, size) + half) / cell
    const reach = Math.ceil(s.r / cell)
    const x0 = Math.floor(cx) - reach, x1 = Math.ceil(cx) + reach
    const z0 = Math.floor(cz) - reach, z1 = Math.ceil(cz) + reach
    if (s.t === SCULPT.smooth) {
      // Smoothing reads the ground as it was before this stamp: copy the cells it will read.
      before ??= new Float32Array(heights.length)
      for (let iz = z0 - 1; iz <= z1 + 1; iz++) {
        const row = wrap(iz) * n
        for (let ix = x0 - 1; ix <= x1 + 1; ix++) before[row + wrap(ix)] = heights[row + wrap(ix)]
      }
    }
    for (let iz = z0; iz <= z1; iz++) {
      const row = wrap(iz) * n
      for (let ix = x0; ix <= x1; ix++) {
        const w = falloff(Math.hypot(ix - cx, iz - cz) * cell / s.r)
        if (w <= 0) continue
        const i = row + wrap(ix)
        let h = heights[i]
        if (s.t === SCULPT.raise) h += s.a * w
        else if (s.t === SCULPT.carve) h -= s.a * w
        else if (s.t === SCULPT.level) h += (s.a - h) * Math.min(1, w * 1.6)
        else if (s.t === SCULPT.smooth && before) {
          const l = before[row + wrap(ix - 1)], r = before[row + wrap(ix + 1)]
          const u = before[wrap(iz - 1) * n + wrap(ix)], d = before[wrap(iz + 1) * n + wrap(ix)]
          h += ((l + r + u + d) * 0.25 - h) * Math.min(1, w * Math.max(0, Math.min(1, s.a)))
        }
        const base = original[i]
        heights[i] = Math.max(base - MAX_CHANGE, Math.min(base + MAX_CHANGE, h))
      }
    }
  }
  // Keep the tile exactly periodic.
  for (let i = 0; i < n; i++) {
    heights[i * n + m] = heights[i * n]
    heights[m * n + i] = heights[i]
  }
}

/**
 * Pour the ponds: for each pond stamp, find the level the hollow under it can hold, deepen the
 * hollow's bed a little so there is always water to see, and add it to the world's pools.
 * A dry planet has nothing to pour. A pond that would reach a road is left out.
 */
export function applyPonds(data: TerrainData, stamps: readonly SculptStamp[]): void {
  if (data.settings.dry > 0) return
  const { resolution: n, cell, heights, size } = data
  const m = n - 1
  const half = size / 2
  const wrap = (i: number): number => ((i % m) + m) % m
  const cellAt = (x: number, z: number): number => wrap(Math.round((z + half) / cell)) * n + wrap(Math.round((x + half) / cell))
  let made = 0
  for (const stamp of stamps) {
    if (stamp.t !== SCULPT.pond) continue
    // The pond's centre in the tile, so its carving, its rim and the pool it adds agree (#542).
    const s = { ...stamp, x: wrapCoord(stamp.x, size), z: wrapCoord(stamp.z, size) }
    if (made >= MAX_PONDS) break
    const radius = Math.max(MIN_POND, s.r)
    // The level the ground can hold: just under the lowest point of the rim.
    let rim = Infinity
    for (let k = 0; k < 48; k++) {
      const a = (k / 48) * Math.PI * 2
      rim = Math.min(rim, heights[cellAt(s.x + Math.cos(a) * radius, s.z + Math.sin(a) * radius)])
    }
    if (!Number.isFinite(rim)) continue
    const reach = Math.ceil(radius / cell)
    const ci = Math.round((s.x + half) / cell), cj = Math.round((s.z + half) / cell)
    let road = false
    for (let dj = -reach; dj <= reach && !road; dj++) {
      for (let di = -reach; di <= reach; di++) {
        if (Math.hypot(di, dj) * cell > radius) continue
        if (data.roadDist[wrap(cj + dj) * n + wrap(ci + di)] < POND_ROAD_CLEAR) { road = true; break }
      }
    }
    if (road) continue
    // Nor over an arrival pad: its water stays clear of the pad's staging surface by POND_PAD_CLEAR (#542).
    // Near home is fine; on the pad, where a player arrives, it is not.
    if (pondCoversPad(data, s.x, s.z, s.r)) continue
    const surface = rim - 0.5
    const depth = Math.max(3, Math.min(14, radius * 0.15))
    carveLake(data, { x: s.x, z: s.z, radius, surface, depth, primary: false, keepAbove: 5 }, data.seed)
    // A brush on a hilltop holds nothing: only a hollow with ground under the surface is a pond.
    if (heights[cellAt(s.x, s.z)] > surface - 0.5) {
      let wet = false
      for (let k = 0; k < 16 && !wet; k++) {
        const a = (k / 16) * Math.PI * 2
        wet = heights[cellAt(s.x + Math.cos(a) * radius * 0.4, s.z + Math.sin(a) * radius * 0.4)] < surface - 0.5
      }
      if (!wet) continue
    }
    // Into the tile: the water is found by distance to the pool's centre, so a centre past the edge left a dry hole.
    data.lava.pools.push({ x: wrapCoord(s.x, size), z: wrapCoord(s.z, size), radius, surface, player: true })
    made++
  }
}

export function hasPonds(stamps: readonly SculptStamp[]): boolean { return stamps.some(s => s.t === SCULPT.pond) }

/** The pour: runs once the world's own lakes and pools exist, before anything grows or is built. */
export function pondPass(stamps: readonly SculptStamp[]): TerrainPass {
  return { name: 'ponds', run: data => applyPonds(data, stamps) }
}

/** The pass: runs straight after the planet's own shape, before anything is placed on it. */
export function sculptPass(stamps: readonly SculptStamp[]): TerrainPass {
  return { name: 'sculpt', run: data => applySculpt(data, stamps) }
}
