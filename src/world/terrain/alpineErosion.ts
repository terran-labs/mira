import { MAX_GRADE } from './roadConstants'

type Grid = { cell: number; resolution: number; heights: Float32Array }
type Bounds = { firstX: number; lastX: number; firstZ: number; lastZ: number }

/** Greatest quantized cut field below the proposal and the native edge limits.
 * Each proposed cut is a source in a bounded shortest-path pass. A flat or
 * sloped shelf can move together, while the zero-cut protected cells stay fixed. */
export function limitAlpineCutDifferences({ cell, resolution: n, heights }: Grid, cuts: Float32Array, bounds: Bounds): boolean {
  const x0 = bounds.firstX - 1, z0 = bounds.firstZ - 1
  const width = bounds.lastX + 2 - x0, rows = bounds.lastZ + 2 - z0
  const count = width * rows, ticksPerMetre = 32
  const ticks = (metres: number) => Math.floor(Math.max(0, metres) * ticksPerMetre)
  const across = new Uint16Array(count).fill(ticks(.55 * cell))
  const down = across.slice()
  const diagonal = ticks(.55 * cell * Math.SQRT2)
  const depth = new Uint16Array(count)
  const nativeIndex = (i: number) => (z0 + Math.floor(i / width)) * n + x0 + i % width
  const buckets: number[][] = []
  const enqueue = (i: number, d: number) => { (buckets[d] ??= []).push(i) }
  for (let i = 0; i < count; i++) {
    depth[i] = ticks(cuts[nativeIndex(i)])
    enqueue(i, depth[i])
  }
  const triangle = (corner: number, legX: number, legZ: number, horizontal: number, vertical: number) => {
    const grade = Math.hypot(heights[legX] - heights[corner], heights[legZ] - heights[corner]) / cell
    if (grade <= MAX_GRADE) {
      const budget = ticks((MAX_GRADE - grade) * cell / Math.SQRT2)
      across[horizontal] = Math.min(across[horizontal], budget)
      down[vertical] = Math.min(down[vertical], budget)
    }
  }
  for (let z = 0; z < rows - 1; z++) for (let x = 0; x < width - 1; x++) {
    const i = z * width + x, j = (z0 + z) * n + x0 + x
    triangle(j, j + 1, j + n, i, i)
    triangle(j + n + 1, j + n, j + 1, i + width, i + 1)
  }
  const relax = (i: number, d: number) => {
    if (d < depth[i]) {
      depth[i] = d
      enqueue(i, d)
    }
  }
  for (let d = 0; d < buckets.length; d++) {
    const bucket = buckets[d]
    if (!bucket) continue
    for (let j = 0; j < bucket.length; j++) {
      const i = bucket[j]
      if (depth[i] !== d) continue
      const x = i % width, z = Math.floor(i / width)
      if (x > 0) relax(i - 1, d + across[i - 1])
      if (x < width - 1) relax(i + 1, d + across[i])
      if (z > 0) relax(i - width, d + down[i - width])
      if (z < rows - 1) relax(i + width, d + down[i])
      if (x > 0 && z > 0) relax(i - width - 1, d + diagonal)
      if (x < width - 1 && z > 0) relax(i - width + 1, d + diagonal)
      if (x > 0 && z < rows - 1) relax(i + width - 1, d + diagonal)
      if (x < width - 1 && z < rows - 1) relax(i + width + 1, d + diagonal)
    }
  }

  // Verify actual Float32 collider heights on both triangles, including the
  // unchanged border. The caller keeps the native terrain if the audit fails.
  const audited = (corner: number, legX: number, legZ: number) => {
    const a = heights[nativeIndex(corner)], b = heights[nativeIndex(legX)], c = heights[nativeIndex(legZ)]
    if (Math.hypot(b - a, c - a) > MAX_GRADE * cell) return true
    const y = Math.fround(a - depth[corner] / ticksPerMetre)
    const x = Math.fround(b - depth[legX] / ticksPerMetre)
    const z = Math.fround(c - depth[legZ] / ticksPerMetre)
    return Math.hypot(x - y, z - y) <= (MAX_GRADE + .0001) * cell
  }
  for (let z = 0; z < rows - 1; z++) for (let x = 0; x < width - 1; x++) {
    const i = z * width + x
    if (!audited(i, i + 1, i + width) || !audited(i + width + 1, i + width, i + 1)) return false
  }
  for (let i = 0; i < count; i++) cuts[nativeIndex(i)] = depth[i] / ticksPerMetre
  return true
}
