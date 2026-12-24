import { pperlin, smoothstep } from '../noise'

interface WallTuning {
  troughGrade: number
  troughSpur: number
  troughPitch: number
  troughLedge: number
  troughBed: number
  troughReport: number
  troughProbeX: number
  troughProbeZ: number
}

// Read the unmodified surface, even where a buttress crosses the wrap seam.
function sample(field: Float64Array, n: number, x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z)
  const l = (i % n + n) % n, r = (l + 1) % n
  const a = (j % n + n) % n, b = (a + 1) % n
  const u = x - i, v = z - j
  return (1 - v) * ((1 - u) * field[a * n + l] + u * field[a * n + r])
    + v * ((1 - u) * field[b * n + l] + u * field[b * n + r])
}

/** The 8 m stations tell us which face we are on. Move that face sideways
 * and expose its beds on the final 4 m surface, after talus has settled. */
export function troughLedges(n: number, cell: number, seed: number, T: WallTuning) {
  const walls = new Float32Array(n * n)
  const shiftX = new Float32Array(n * n), shiftZ = new Float32Array(n * n)
  const span = n * 2
  const size = span * cell
  const inv = 1 / span
  const periods = Math.max(1, Math.round(size / 74))
  const audit = T.troughReport ? coverage(T, cell, span) : null

  function mark(k: number, i: number, j: number, high: number, dist: Float64Array) {
    walls[k] = high
    if (!(T.troughSpur > 0)) return
    // Follow the valley normal across three lattice intervals either way.
    // Read the same rib at the lip and the foot by projecting both onto
    // a common contour. A raw 2D offset instead makes dimples in the face.
    const row = j * n
    const dx = dist[row + (i + 3) % n] - dist[row + (i + n - 3) % n]
    const dz = dist[((j + 3) % n) * n + i] - dist[((j + n - 3) % n) * n + i]
    const scale = 1 / Math.max(cell * 4, Math.sqrt(dx * dx + dz * dz))
    const across = Math.min(48, Math.max(-48, dist[k] - 32)) * scale
    const x = (i * 2 * cell - dx * across) * periods / size
    const z = (j * 2 * cell - dz * across) * periods / size
    const rib = pperlin(x, z, seed + 1, periods, periods)
    const offset = T.troughSpur * (smoothstep(-0.43, 0.43, rib) - 0.5) * scale / cell
    shiftX[k] = dx * offset
    shiftZ[k] = dz * offset
  }

  function shape(i: number, j: number, floor: number, y: number, relief: Float64Array,
    original: number, weight: number) {
    const x = i >> 1, z = j >> 1
    const a = z * n, b = (j & 1) ? ((z + 1) % n) * n : a
    const r = (i & 1) ? (x + 1) % n : x
    const p = a + x, q = a + r, u = b + x, v = b + r
    const high = (walls[p] + walls[q] + walls[u] + walls[v]) * 0.25
    if (high < 20) return y

    const row = j * span
    const dx = relief[row + (i + 1) % span] - relief[row + (i + span - 1) % span]
    const dz = relief[((j + 1) % span) * span + i] - relief[((j + span - 1) % span) * span + i]
    const slope = Math.sqrt(dx * dx + dz * dz) / (2 * cell)
    const bed = T.troughBed + 9 * pperlin(i * inv * 4, j * inv * 4, seed, 4, 4)
    // A zero corner is the edge of a ramp or the end of the trough.
    // Let the rock die out there, and leave the gentle alp above it alone.
    const support = Number(walls[p] > 0) + Number(walls[q] > 0) + Number(walls[u] > 0) + Number(walls[v] > 0)
    const envelope = smoothstep(0.32, 0.75, slope) * smoothstep(1, 4, support)
      * smoothstep(0, 6, y - floor) * smoothstep(-4, 5, high - (y - floor))
    let moved = y
    if (envelope > 0 && T.troughSpur > 0) {
      const sx = (shiftX[p] + shiftX[q] + shiftX[u] + shiftX[v]) * 0.25
      const sz = (shiftZ[p] + shiftZ[q] + shiftZ[u] + shiftZ[v]) * 0.25
      const delta = sample(relief, span, i + sx, j + sz) - relief[row + i]
      moved += envelope * Math.max(floor - y, Math.min(Math.max(0, floor + high - y), delta))
    }

    // All beds dip together. Each thins independently along the strike.
    // Return to the undisturbed profile halfway between two beds, so the
    // step stays continuous even where its neighbour pinches out.
    let shaped = moved
    const pitch = T.troughPitch
    if (envelope > 0 && pitch > 0 && T.troughLedge > 0) {
      const layer = Math.round((moved - bed) / pitch)
      const level = bed + layer * pitch
      const edge = Math.min(level - floor, floor + high - level)
      if (edge > 3) {
        const outcrop = pperlin(i * inv * 10, j * inv * 10, seed + 7 + layer, 10, 10)
        const spanY = Math.min(pitch * 0.5, edge)
        // On a steady grade the riser takes the rest of the pitch. Narrow
        // the tread where the uncut face is already steep.
        const share = Math.max(0.34, Math.min(0.54, 1 - slope / 2.7))
        const tread = Math.min(share * spanY, T.troughLedge * 0.5) * smoothstep(-0.52, -0.04, outcrop)
        const h = moved - level
        const rise = Math.max(0, Math.abs(h) - tread) * spanY / (spanY - tread)
        if (Math.abs(h) < spanY) {
          shaped += envelope * smoothstep(3, 8, edge) * ((h < 0 ? -rise : rise) - h)
        }
      }
    }
    audit?.record(i, j, floor, high, y, slope, bed, moved, shaped, original, weight)
    return shaped
  }

  return { mark, shape, audit }
}

/** Lab only. Replay the first single ledge on the same pre-cut sample.
 * Count actual changes to the stored height including the pad blend, not
 * just visits to a candidate wall. The probe is a 128 m square. */
function coverage(T: WallTuning, cell: number, span: number) {
  function counters() {
    return { candidates: 0, outside: 0, short: 0, gentle: 0, firstChanged: 0, firstLowered: 0,
      firstTread: 0, firstFullTread: 0, shifted: 0, bedded: 0, changed: 0 }
  }
  const world = counters(), probe = counters()
  function record(i: number, j: number, floor: number, high: number, y: number, slope: number,
    bed: number, moved: number, shaped: number, original: number, weight: number) {
    const run = Math.min(bed - floor, floor + high - bed) / T.troughGrade
    const d = Math.abs(y - bed) / T.troughGrade
    const half = Math.min(6, run - 2 * cell, 0.27 * run)
    const outside = y <= floor || y >= floor + high || d >= run
    const remaining = outside || half <= 0 ? d : d <= half ? 0 : (d - half) * run / (run - half)
    const fade = smoothstep(0.32, 0.8, slope) * smoothstep(0, cell, half)
    const shift = T.troughGrade * (d - remaining) * fade
    const stored = (value: number) => Math.fround(original + (value - original) * weight)
    const initial = stored(y), first = stored(y > bed ? y - shift : y + shift)
    function count(c: typeof world) {
      c.candidates++
      if (outside) c.outside++
      else if (half <= 0) c.short++
      else if (!fade) c.gentle++
      if (first !== initial) c.firstChanged++
      if (first < initial) c.firstLowered++
      if (!outside && d <= half && fade > 0) {
        c.firstTread++
        if (fade === 1 && weight === 1) c.firstFullTread++
      }
      if (stored(moved) !== initial) c.shifted++
      if (stored(shaped) !== stored(moved)) c.bedded++
      if (stored(shaped) !== initial) c.changed++
    }
    count(world)
    if (Math.abs((i - span / 2) * cell - T.troughProbeX) <= 64
      && Math.abs((j - span / 2) * cell - T.troughProbeZ) <= 64) count(probe)
  }
  return { record, print: () => console.log('Trough cells', JSON.stringify({ world, probe })) }
}
