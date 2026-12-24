/**
 * Close the Omega's windows and roof before it goes under (issue 451): look ahead along the
 * truck's path and say how soon its cabin would be below a liquid's surface, so the windows
 * are up and the roof shut by the time it gets there, not a second after the water is in.
 *
 * The path: on the ground the truck follows the ground (its rest height over the terrain at each
 * point ahead, so driving down a bank into a lake is read as going under); in the air it falls
 * under gravity, never below the ground under it. Every point is checked against the liquid there.
 * Pure: the terrain is passed in, nothing is cast.
 */
export interface SealTerrain {
  heightAt(x: number, z: number): number
  liquidHeightAt?(x: number, z: number): number
  liquidKindAt?(x: number, z: number): 'lava' | 'water' | null
}

export interface SealPath {
  /** The body's origin now, and its velocity, world frame. */
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  /** True with a wheel on the ground. */
  grounded: boolean
  /** Gravity's pull, m/s^2, positive. */
  gravity: number
  /** The origin's height over level ground at rest (Vehicle.restHeight). */
  restHeight: number
  /** How far below the origin the cabin's sill is that a liquid must reach to count, metres (negative is below). */
  sillY: number
}

/** Points checked along the path. */
export const SEAL_SAMPLES = 8

/**
 * Seconds until the cabin's sill would be under a liquid's surface, looking up to `lookahead`
 * seconds ahead; Infinity when it would not be (or the terrain has no liquids). 0 when it is
 * already under.
 */
export function secondsToSubmerge(path: SealPath, terrain: SealTerrain, lookahead: number, samples = SEAL_SAMPLES): number {
  if (!terrain.liquidHeightAt || !(lookahead > 0) || !Number.isFinite(lookahead)) return Infinity
  const n = Number.isFinite(samples) ? Math.max(1, Math.min(256, Math.floor(samples))) : SEAL_SAMPLES
  for (let k = 0; k <= n; k++) {
    const t = lookahead * k / n
    const x = path.x + path.vx * t, z = path.z + path.vz * t
    const kind = terrain.liquidKindAt ? terrain.liquidKindAt(x, z) : 'water'
    if (kind !== 'water' && kind !== 'lava') continue
    const floor = terrain.heightAt(x, z) + path.restHeight
    const y = path.grounded ? floor : Math.max(floor, path.y + path.vy * t - 0.5 * path.gravity * t * t)
    // Now is now: the truck is where it is, not where the ground says it would rest.
    const at = k === 0 ? path.y : y
    const surface = terrain.liquidHeightAt(x, z)
    if (Number.isFinite(surface) && surface > at + path.sillY) return t
  }
  return Infinity
}

/**
 * Whether to start closing now: the time to go under is less than the time closing takes from
 * where the roof is (`open` 0 to 1, over `closeTime` seconds) plus a margin.
 */
export function shouldSealAhead(timeToSubmerge: number, open: number, closeTime: number, margin = 0.25): boolean {
  if (!Number.isFinite(timeToSubmerge)) return false
  const safeOpen = Number.isFinite(open) ? Math.max(0, open) : 0
  const safeClose = Number.isFinite(closeTime) ? Math.max(0, closeTime) : 0
  const safeMargin = Number.isFinite(margin) ? Math.max(0, margin) : 0
  return timeToSubmerge <= safeOpen * safeClose + safeMargin
}
