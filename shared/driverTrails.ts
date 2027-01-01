/** A room partitions its history by ground. Only grid positions and a coarse time
 * bucket cross the wire. Even the worst case fits a normal 8 KiB room message. */
export const TRAIL_LIMIT = 12
export const TRAIL_POINTS = 32
export const TRAIL_GRID = 2
export const TRAIL_BUCKET_MS = 15 * 60_000
export const TRAIL_DAY = 24 * 60 * 60_000 / TRAIL_BUCKET_MS
export const TRAIL_GAP = 32

export interface DriverTrail {
  bucket: number
  xz: number[]
}

export function trailWorld(seed: number, look: number): string {
  return Math.round(seed) + ':' + Math.round(look)
}

/** Rebuild from an allowlist even for a restored record. Never spread a
 * source object, or let a bad coordinate turn into an unbounded subdivision. */
export function readTrails(raw: unknown, now: number): DriverTrail[] {
  if (!Array.isArray(raw)) return []
  const trails: DriverTrail[] = []
  const current = Math.floor(now / TRAIL_BUCKET_MS)
  for (const item of raw.slice(-TRAIL_LIMIT)) {
    const bucket = item?.bucket, xz = item?.xz
    if (!Number.isSafeInteger(bucket) || bucket > current || current - bucket >= TRAIL_DAY ||
        !Array.isArray(xz) || xz.length < 6 || xz.length % 2 || xz.length > 2 * TRAIL_POINTS) continue
    const points = Array.from(xz)
    if (points.every((n): n is number => typeof n === 'number' && Number.isInteger(n)
      && Math.abs(n) <= 100_000 && n % TRAIL_GRID === 0)) trails.push({ bucket, xz: points })
  }
  return trails
}
