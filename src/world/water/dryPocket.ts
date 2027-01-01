/**
 * Air pockets under the sea: the inside of a seabed dome (#542).
 *
 * The liquid is a height per column of the map (Terrain.liquidHeightAt), so a column cannot be wet
 * above a glass roof and dry beneath it. A pocket is the exception, asked for by height: a query
 * that passes the point's own y and lands inside a pocket gets the pocket's inner water level, which
 * lies below it, so the point reads as above the water. A point in the moonpool's well below that
 * level gets the same level as its surface, so a vehicle rising through the moonpool breaks a flat
 * surface there exactly as it would at the open sea.
 *
 * A pocket is a hemisphere of air standing on a floor (`baseY`), plus the moonpool's shaft from the
 * floor down to the inner water level (`waterY`), and the well under it down to `bedY`:
 *
 *            .-""""-.        air: inside the hemisphere above baseY
 *          /          \
 *    =====|====    ====|===== baseY, the floor, with the moonpool hole of radius wellR
 *         |  ~~~~~~~~  |      waterY, the moonpool's surface
 *         |   water    |      well: down to bedY, the surface reads as waterY
 *
 * Nothing allocates. With no pockets, Terrain.liquidHeightAt takes one branch on `DRY_POCKETS.count`
 * and does what it always did; a caller that passes no y is never affected at all.
 */

import { defineParam } from '../../../shared/params'

/**
 * Off: the seabed dome is not offered, and any already built is neither drawn nor kept dry, and
 * no moonpool water is compiled at entry. The same on beta and production. Declared here, beside
 * the pockets, so the world's water can read it without importing build mode.
 */
export const seabedDome = defineParam<boolean>({ id: 'build.seabedDome', label: 'Seabed dome piece', group: 'World', scope: 'client', default: true })

/** Values per pocket in the packed array. */
const STRIDE = 7
const CX = 0, CZ = 1, BASE_Y = 2, WATER_Y = 3, RADIUS = 4, WELL_R = 5, BED_Y = 6
/** At most this many pockets are kept. Build mode sets no more domes than this in one world: the next would have glass and no air. */
export const MAX_DRY_POCKETS = 16

export interface DryPocket {
  /** The dome's centre on the floor, world metres. */
  readonly x: number
  readonly z: number
  /** The floor the dome stands on. */
  readonly baseY: number
  /** The moonpool's water level, below the floor. */
  readonly waterY: number
  /** The air's radius, inside the glass. */
  readonly radius: number
  /** The moonpool's radius. */
  readonly wellR: number
  /** How far down the moonpool's well reads its surface as `waterY`. */
  readonly bedY: number
}

/** The live pocket list. `count` is read on the physics hot path; everything else is private. */
export const DRY_POCKETS = { count: 0, size: 0 }
const packed = new Float64Array(MAX_DRY_POCKETS * STRIDE)
let current: readonly DryPocket[] = []
const listeners = new Set<(pockets: readonly DryPocket[]) => void>()

/** The pockets now in force, as last set. */
export function dryPockets(): readonly DryPocket[] { return current }

/** Called with the pockets each time they are replaced (the moonpools' water follows them). */
export function onDryPockets(listener: (pockets: readonly DryPocket[]) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Replaces the pockets. `size` is the world's tile size, so a pocket near a seam is found from the
 * other side of it; 0 for a world that does not wrap.
 */
export function setDryPockets(list: readonly DryPocket[], size = 0): void {
  const n = Math.min(list.length, MAX_DRY_POCKETS)
  for (let i = 0; i < n; i++) {
    const p = list[i], o = i * STRIDE
    packed[o + CX] = p.x; packed[o + CZ] = p.z
    packed[o + BASE_Y] = p.baseY; packed[o + WATER_Y] = p.waterY
    packed[o + RADIUS] = p.radius; packed[o + WELL_R] = p.wellR; packed[o + BED_Y] = p.bedY
  }
  DRY_POCKETS.count = n
  DRY_POCKETS.size = size
  const was = current
  current = list.slice(0, n)
  // Nothing to tell when there were none and are none: a plain world's every rebuild stays quiet.
  if (was.length || n) for (const listener of listeners) listener(current)
}

/**
 * The liquid surface a point at (x, y, z) sees from inside a pocket, or NaN when the point is in
 * no pocket and the open liquid applies.
 */
export function pocketSurface(x: number, y: number, z: number): number {
  const size = DRY_POCKETS.size
  for (let i = 0, n = DRY_POCKETS.count; i < n; i++) {
    const o = i * STRIDE
    let dx = x - packed[o + CX], dz = z - packed[o + CZ]
    if (size > 0) { dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size) }
    const flat = dx * dx + dz * dz
    const r = packed[o + RADIUS]
    if (flat >= r * r) continue
    const baseY = packed[o + BASE_Y]
    if (y >= baseY) {
      const up = y - baseY
      if (flat + up * up < r * r) return packed[o + WATER_Y]
      continue
    }
    // Below the floor only the moonpool's shaft and well belong to the pocket.
    const w = packed[o + WELL_R]
    if (flat < w * w && y >= packed[o + BED_Y]) return packed[o + WATER_Y]
  }
  return NaN
}
