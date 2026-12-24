import { pperlin, smoothstep } from '../noise'

/**
 * The trough rises through a gently dipping bed. Leave a tread where it
 * crops out, returning its rise to the two faces. Do this at the final grid
 * spacing, after talus has settled, or the tread is lost in the 8 m steps.
 */
export function troughLedges(n: number, cell: number, grade: number, width: number,
  elevation: number, seed: number) {
  const walls = new Float32Array(n * n)
  const span = n * 2
  const inv = 1 / span

  function shape(i: number, j: number, floor: number, y: number, relief: Float64Array): number {
    // The 4 m samples coincide with a wall station, an edge midpoint or
    // a cell centre. A zero corner shortens the usable face near an opening.
    const x = i >> 1, z = j >> 1
    const a = z * n, b = (j & 1) ? ((z + 1) % n) * n : a
    const r = (i & 1) ? (x + 1) % n : x
    const high = (walls[a + x] + walls[a + r] + walls[b + x] + walls[b + r]) * 0.25
    if (high < 20 || y <= floor || y >= floor + high) return y

    // A single periodic surface in world metres crosses successive bays
    // without climbing a taller buttress or following a dip in its lip.
    const bed = elevation + 9 * pperlin(i * inv * 4, j * inv * 4, seed, 4, 4)
    const run = Math.min(bed - floor, floor + high - bed) / grade
    const offset = y - bed
    const d = Math.abs(offset) / grade
    if (d >= run) return y

    // Keep at least two cells of face either side. Spend at most 27% of
    // each half on the tread, taking a nominal 1.6 grade to at most 2.20.
    const half = Math.min(width * 0.5, run - 2 * cell, 0.27 * run)
    if (half <= 0) return y

    // Some of the original wall is already drivable after stream cutting.
    // Read the unmodified relief so the cut cannot feed back along a row.
    const row = j * span
    const dx = relief[row + (i + 1) % span] - relief[row + (i + span - 1) % span]
    const dz = relief[((j + 1) % span) * span + i] - relief[((j + span - 1) % span) * span + i]
    const slope = Math.sqrt(dx * dx + dz * dz) / (2 * cell)
    const weight = smoothstep(0.32, 0.8, slope) * smoothstep(0, cell, half)
    const remaining = d <= half ? 0 : (d - half) * run / (run - half)
    const shift = grade * (d - remaining) * weight
    return offset > 0 ? y - shift : y + shift
  }

  return { walls, shape }
}
