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

// Match the rise used by the landform reach flood on a periodic grid.
function grade2(field: Float64Array | Float32Array, k: number, span: number) {
  const x = k % span
  const dx = field[x === span - 1 ? k + 1 - span : k + 1] - field[x ? k - 1 : k - 1 + span]
  const n = span * span
  const dz = field[k + span < n ? k + span : k + span - n] - field[k >= span ? k - span : k - span + n]
  return dx * dx + dz * dz
}

/** Find the mouths of the strongest chutes on the eroded wall. Several
 * adjacent stations can describe one mouth. Keep the deepest, and merge
 * neighbouring deposits by their upper surface, never by addition. */
function screeFans(mouths: number[], channels: Float32Array, relief: Float64Array, span: number, cell: number) {
  const n = span / 2
  const fans = new Float32Array(span * span)
  const cones: number[] = []
  const sep = 42 / cell
  mouths.sort((a, b) => channels[b] - channels[a])
  for (const k of mouths) {
    const x = 2 * (k % n), z = 2 * Math.floor(k / n)
    const p = x + z * span
    const h = relief[p]
    if (h < 7 || h > 18 || grade2(relief, p, span) < cell * cell) continue
    if (cones.some(other => {
      const dx = Math.abs(x - other % span), dz = Math.abs(z - Math.floor(other / span))
      return Math.min(dx, span - dx) ** 2 + Math.min(dz, span - dz) ** 2 < sep * sep
    })) continue
    cones.push(p)
    // A 32 degree upper cone runs into a shallow toe (about 10 degrees).
    // Both cover half the radius. Grass follows the existing slope mask.
    const radius = h / 0.4
    const extent = Math.ceil(radius / cell)
    for (let j = -extent; j <= extent; j++) {
      const row = ((z + span + j) % span) * span
      for (let i = -extent; i <= extent; i++) {
        const d = Math.sqrt(i * i + j * j) * cell
        if (d >= radius) continue
        const t = row + (x + span + i) % span
        const y = d < radius * 0.5 ? h - 0.62 * d : 0.18 * (radius - d)
        if (y > fans[t]) fans[t] = y
      }
    }
  }
  return fans
}

/** The 8 m stations tell us which face we are on. Move that face sideways
 * and expose its beds on the final 4 m surface, after talus has settled. */
export function troughLedges(n: number, cell: number, seed: number, T: WallTuning) {
  const walls = new Float32Array(n * n)
  const shiftX = new Float32Array(n * n), shiftZ = new Float32Array(n * n)
  const channels = new Float32Array(n * n)
  const mouths: number[] = []
  let fans: Float32Array | undefined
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
    const across = Math.min(90, Math.max(-48, dist[k] - 32)) * scale
    const x = (i * 2 * cell - dx * across) * periods / size
    const z = (j * 2 * cell - dz * across) * periods / size
    const rib = pperlin(x, z, seed + 1, periods, periods)
    const relief = smoothstep(24, 90, high)
    // Deepen a few of the most recessed bays into chutes. The projected
    // field carries the same drainage line from the lip to the scree.
    const chute = smoothstep(0.28, 0.59, -rib)
    channels[k] = chute
    if (chute > 0.38) mouths.push(k)
    const offset = T.troughSpur * ((0.85 + 0.35 * relief) * (smoothstep(-0.43, 0.43, rib) - 0.5)
      - chute * (0.22 + 0.42 * relief)) * scale / cell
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
    const k = j * span + i
    if (!fans && mouths.length) fans = screeFans(mouths, channels, relief, span, cell)
    const deposit = fans ? fans[k] : 0
    if (high < 20 && !deposit) {
      audit?.record(i, j, y, y, y, original, weight, high, false, false, false)
      return y
    }

    // A cell can stand on a ramp yet lose its route when the next sample
    // moves, because the grade spans both neighbours. Keep that stencil
    // intact at gentle crossings. The lab repeats this on the finished world.
    const g = grade2(relief, k, span)
    const limit = (2 * cell * 0.28) ** 2
    const row = j * span
    const protect = g <= limit
      || grade2(relief, row + (i + 1) % span, span) <= limit
      || grade2(relief, row + (i + span - 1) % span, span) <= limit
      || grade2(relief, ((j + 1) % span) * span + i, span) <= limit
      || grade2(relief, ((j + span - 1) % span) * span + i, span) <= limit
    if (protect) {
      audit?.record(i, j, y, y, y, original, weight, high, false, false, false)
      return y
    }

    const slope = Math.sqrt(g) / (2 * cell)
    const support = Number(walls[p] > 0) + Number(walls[q] > 0) + Number(walls[u] > 0) + Number(walls[v] > 0)
    const chute = (channels[p] + channels[q] + channels[u] + channels[v]) * 0.25
    const envelope = high < 20 ? 0 : smoothstep(0.3, 0.68, slope) * smoothstep(1, 4, support)
      * smoothstep(0, 6, y - floor) * smoothstep(-4 - 9 * chute, 5 - 4 * chute, high - (y - floor))
    let moved = y
    if (envelope > 0 && T.troughSpur > 0) {
      const sx = (shiftX[p] + shiftX[q] + shiftX[u] + shiftX[v]) * 0.25
      const sz = (shiftZ[p] + shiftZ[q] + shiftZ[u] + shiftZ[v]) * 0.25
      const delta = sample(relief, span, i + sx, j + sz) - relief[k]
      moved += envelope * Math.max(floor - y, Math.min(Math.max(0, floor + high - y), delta))
    }

    // Use one spacing in world metres. A low wall intersects one hard
    // bed, a tall wall exposes a stack. Reserve more run for the main
    // ledges and pinch the intervening beds out along the strike.
    let shaped = moved
    let onTread = false
    const pitch = T.troughPitch
    if (envelope > 0 && pitch > 0 && T.troughLedge > 0) {
      const bed = T.troughBed + 9 * pperlin(i * inv * 4, j * inv * 4, seed, 4, 4)
      const layer = Math.round((moved - bed) / pitch)
      const level = bed + layer * pitch
      const edge = Math.min(level - floor, floor + high - level)
      const h = moved - level
      const spanY = Math.min(pitch * 0.5, edge)
      if (edge > 3 && Math.abs(h) < spanY) {
        const outcrop = pperlin(i * inv * 10, j * inv * 10, seed + 7 + layer, 10, 10)
        const main = layer % 2 === 0 || high < 42
        const width = T.troughLedge * (main ? 1.35 : 0.8)
        const share = Math.min(0.68, Math.max(0.38, 1 - slope / 2.65))
        const tread = Math.min(share * spanY, 0.5 * width * Math.max(1, slope))
          * smoothstep(-0.58, main ? -0.23 : 0.09, outcrop)
        const rise = Math.max(0, Math.abs(h) - tread) * spanY / (spanY - tread)
        const exposure = envelope * smoothstep(3, 7, edge) * (1 - smoothstep(0.22, 0.78, chute))
        shaped += exposure * ((h < 0 ? -rise : rise) - h)
        onTread = Math.abs(h) <= tread && exposure > 0
      }
    }
    const fan = deposit > 0 && floor + deposit > shaped
    if (fan) shaped = floor + deposit
    audit?.record(i, j, y, moved, shaped, original, weight, high, onTread && !fan, chute > 0.38, fan)
    return shaped
  }
  return { mark, shape, audit }
}

/** Lab only. Check the actual blended heights at the end of composition.
 * The old firstFullTread counted the blend factor of the single-bed trial.
 * Here a full tread must contain a square at least 6 m wide and all its
 * triangles must stand below the climb angle. Unobserved ground stays out. */
function coverage(T: WallTuning, cell: number, span: number) {
  const after = new Float32Array(span * span).fill(NaN)
  const ramp = new Uint8Array(after.length)
  const treads: number[] = []
  const climb = Math.tan(14 * Math.PI / 180)
  const step = climb * cell
  let shifted = 0, bedded = 0, changed = 0, probe = 0, fans = 0, gullies = 0
  function record(i: number, j: number, y: number, moved: number, shaped: number, original: number,
    weight: number, support: number, tread: boolean, chute: boolean, fan: boolean) {
    const k = j * span + i
    const initial = Math.fround(original + (y - original) * weight)
    const warp = Math.fround(original + (moved - original) * weight)
    after[k] = Math.fround(original + (shaped - original) * weight)
    if (support === 0 && initial === after[k]) ramp[k] = 1
    if (tread) treads.push(k)
    if (initial !== warp) shifted++
    if (warp !== after[k] && !fan) bedded++
    if (initial === after[k]) return
    if (fan) fans++
    if (chute) gullies++
    changed++
    if (Math.abs((i - span / 2) * cell - T.troughProbeX) <= 64
      && Math.abs((j - span / 2) * cell - T.troughProbeZ) <= 64) probe++
  }
  function print() {
    const at = (x: number, z: number) => ((z + span) % span) * span + (x + span) % span
    const reachable = new Uint8Array(after.length)
    const queue: number[] = []
    for (let k = 0; k < after.length; k++) {
      if (Number.isFinite(after[k]) && grade2(after, k, span) <= 4 * step * step) {
        reachable[k] = ramp[k] ? 2 : 1
        if (ramp[k]) queue.push(k)
      }
    }
    // Connection to a gentle unmodified approach, distinct from the lab's
    // subsequent flood from the pad after roads and water have been built.
    for (let b = 0; b < queue.length; b++) {
      const k = queue[b], x = k % span, z = Math.floor(k / span)
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const t = at(x + dx, z + dz)
        if (reachable[t] !== 1 || Math.abs(after[k] - after[t]) > step * Math.sqrt(dx * dx + dz * dz)) continue
        reachable[t] = 2
        queue.push(t)
      }
    }
    const radius = Math.ceil(3 / cell)
    let fullTread = 0, joined = 0
    let example: number[] | undefined
    for (const k of treads) {
      const x = k % span, z = Math.floor(k / span)
      let full = true
      for (let j = z - radius; j < z + radius; j++) for (let i = x - radius; i < x + radius; i++) {
        const a = after[at(i, j)], b = after[at(i + 1, j)]
        const c = after[at(i, j + 1)], d = after[at(i + 1, j + 1)]
        // Rapier splits from the upper right corner to the lower left.
        if (!(Math.hypot(a - b, a - c) < step && Math.hypot(d - b, d - c) < step)) full = false
      }
      if (!full) continue
      fullTread++
      if (reachable[k] === 2) {
        joined++
        example ??= [(x - span / 2) * cell, after[k], (z - span / 2) * cell]
      }
    }
    console.log('Trough cells', JSON.stringify({ shifted, bedded, changed, probe, gullies, fans,
      tread: treads.length, width: 2 * radius * cell, fullTread, joined, example }))
  }
  return { record, print }
}
