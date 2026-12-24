/**
 * A yes-or-no question about the ground, asked at the points of a square lattice and remembered (#1093).
 *
 * A planner asks the same few things (is there lava here, is this glass) about every cell of its
 * grid and a ring of points round each, so most points are asked many times over. Each point is
 * worked out once, at the lattice point the asking point rounds to, and kept in square tiles of
 * small integers: no number is boxed and no hash is taken per question, and a run of nearby
 * questions finds its tile at once. The answers are exactly what asking afresh would give.
 */

/** Lattice points along each side of a tile. */
const TILE = 64
/** Tiles each way from the origin that are remembered; a question further out is answered afresh. */
const SPAN = 16384

/**
 * `answer(x, z)` remembered on a lattice of `step` metres: a question at (x, z) is answered at
 * the lattice point nearest it, `(Math.round(x / step) * step, Math.round(z / step) * step)`.
 */
export function latticeMemo(step: number, answer: (x: number, z: number) => boolean): (x: number, z: number) => boolean {
  const tiles = new Map<number, Int8Array>()
  let lastKey = -1, last: Int8Array | undefined
  return (x: number, z: number): boolean => {
    const i = Math.round(x / step), j = Math.round(z / step)
    const ti = Math.floor(i / TILE), tj = Math.floor(j / TILE)
    // Far outside any world, or not a number: nothing to remember it by.
    if (!(ti > -SPAN && ti < SPAN && tj > -SPAN && tj < SPAN)) return answer(i * step, j * step)
    // Below 2^30, so the key stays a small integer.
    const key = (ti + SPAN) * (2 * SPAN) + (tj + SPAN)
    let tile = key === lastKey ? last : tiles.get(key)
    if (!tile) { tile = new Int8Array(TILE * TILE); tiles.set(key, tile) }
    lastKey = key; last = tile
    const k = (j - tj * TILE) * TILE + (i - ti * TILE)
    let v = tile[k]
    if (v === 0) { v = answer(i * step, j * step) ? 2 : 1; tile[k] = v }
    return v === 2
  }
}
