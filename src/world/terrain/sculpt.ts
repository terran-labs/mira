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
 */
import type { TerrainData, TerrainPass } from './generate'

export const SCULPT = { raise: 0, carve: 1, level: 2, smooth: 3 } as const
export type SculptKind = (typeof SCULPT)[keyof typeof SCULPT]

export interface SculptStamp {
  /** SCULPT kind. */
  readonly t: SculptKind
  readonly x: number
  readonly z: number
  /** Brush radius, m. */
  readonly r: number
  /** Raise and carve: metres at the centre. Level: the height to level to. Smooth: strength 0..1. */
  readonly a: number
}

export const MAX_STAMPS = 1500
export const MIN_BRUSH = 8
export const MAX_BRUSH = 160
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

/** Read stamps from untrusted JSON, dropping anything malformed. */
export function parseSculpt(raw: unknown): SculptStamp[] {
  if (!Array.isArray(raw)) return []
  const out: SculptStamp[] = []
  for (const item of raw) {
    if (out.length >= MAX_STAMPS) break
    if (!item || typeof item !== 'object') continue
    const { t, x, z, r, a } = item as Record<string, unknown>
    if (t !== 0 && t !== 1 && t !== 2 && t !== 3) continue
    if (![x, z, r, a].every(v => typeof v === 'number' && Number.isFinite(v))) continue
    out.push({
      t, x: x as number, z: z as number,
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
  for (const s of stamps) {
    const cx = (s.x + half) / cell, cz = (s.z + half) / cell
    const reach = Math.ceil(s.r / cell)
    const x0 = Math.floor(cx) - reach, x1 = Math.ceil(cx) + reach
    const z0 = Math.floor(cz) - reach, z1 = Math.ceil(cz) + reach
    // Smoothing reads the ground as it was before this stamp.
    const before = s.t === SCULPT.smooth ? new Float32Array(heights) : null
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
        else if (before) {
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

/** The pass: runs straight after the planet's own shape, before anything is placed on it. */
export function sculptPass(stamps: readonly SculptStamp[]): TerrainPass {
  return { name: 'sculpt', run: data => applySculpt(data, stamps) }
}
