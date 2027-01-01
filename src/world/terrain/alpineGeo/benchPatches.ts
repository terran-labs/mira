/**
 * Bench patches and the ramps between them (#820), read from finished ground.
 *
 * The goats (#820) need to know where on a mountain there is level ground to stand and which treads join
 * which. Rather than trust the passes that made the ground to report it (shelves, goat ledges, and whatever
 * landform #1009 builds), this reads it back from the heights, so it holds whatever shaped them.
 *
 *  - A patch is a connected run of near level cells above the meadow line, big enough for a herd. Its
 *    standing spot is its widest point, or, when a ramp leaves it, the widest point near the ramp's foot
 *    (a herd's round reaches about 44 m: a ramp further away goes unused).
 *  - A link is a corridor of walkable ground (goat or Buggy) joining two patches at different levels.
 *    `drive` when the whole corridor is within the Buggy's climb, `bound` when within a goat's bound.
 *
 * A pure function of the heights and the pad: never of graphics settings. Lengths in metres, grades as
 * rise over run. The 4 m grid carries nothing narrower than two cells, so neither does this.
 */
import { wrapDelta } from '../../../../shared/wrap'
import { stepGrade, type ShelfGrid } from './shelves'

export interface BenchPatch {
  /** Standing spot (world metres) and its ground height. */
  x: number
  z: number
  y: number
  /** Area of the patch (m²). */
  area: number
  /** Width across the patch at the standing spot: twice the distance to its nearest edge (m). */
  minWidth: number
  /** Joined to the arrival pad by ground within the Buggy's climb. */
  drivable: boolean
  /** Step up the mountain: whole bandHeights above the meadow line. */
  band: number
  /**
   * Grassy alp, not rock: the patch stands no more than alpRise above the lowest ground around it (the
   * local valley floor). Goats never settle on one (the owner, 24 December 2026: goats "standing in a
   * meadow eating grass"); a Buggy route may still cross it.
   */
  alp: boolean
}

export interface BenchLink {
  /** Indices into the patch list, lower patch first. */
  a: number
  b: number
  /** Where the corridor leaves patch a and arrives on patch b (world metres). */
  ax: number
  az: number
  bx: number
  bz: number
  walk: true
  /** Every cell within a goat's bound (it can scurry up, not only walk). */
  bound: boolean
  /** Every cell within the Buggy's climb. */
  drive: boolean
}

export const BENCH_PATCHES = {
  /** A tread's own gradient at most (about 8 degrees): level enough to read as a bench, not a ramp. */
  tread: 0.14,
  /** The Buggy's tested climb (tan 14 degrees; tests/vehicles2/buggy-shared-chassis-570). */
  climb: 0.249,
  /** A goat walks up to this gradient (38.7 degrees) and bounds up to the next (35.8 degrees). */
  goatWalk: 0.8,
  goatBound: 0.72,
  /** The smallest patch a herd uses (m²) and its narrowest standing width (two 4 m cells). */
  minArea: 256,
  minWidth: 8,
  /** Height above the arrival pad below which ground is meadow, not mountain. */
  meadowRise: 15,
  /** Height of one band for `band`. */
  bandHeight: 15,
  /** Longest corridor a link may follow (m). */
  maxLink: 160,
  /** Smallest height difference between two patches for a link to count (m): less is one tread. */
  minLinkRise: 4,
  /** How near a ramp's foot the standing spot moves when the patch is wide enough there (m). */
  herdReach: 40,
  /**
   * Height above the local valley floor (the lowest ground within valleyReach) up to which a patch is
   * an alp. The glaciated range's alps rise to about 48 m before the rock begins (#1009); read here from
   * the ground, not from that pass's tuning.
   */
  alpRise: 48,
  valleyReach: 300,
} as const

export interface BenchPatchOptions {
  /** Arrival pad (world metres): the meadow line and `drivable` are measured from it. */
  pad: { x: number; z: number }
  /**
   * Per grid vertex (resolution², row major like the heights), 1 where nothing stands or drives: water,
   * roads. Never a patch, never on a link, impassable to the pad flood. Goats do not live on roads.
   */
  blocked?: Uint8Array
  /**
   * Per grid vertex, 1 on open water: impassable to the pad flood and to links. Roads are not in it: a
   * vehicle drives them (the arrival pad itself sits on one), they are only never a patch.
   */
  water?: Uint8Array
}

/**
 * Patches and links on `grid`. Toroidal like the world: indices wrap. Cost is a few passes over the
 * grid (about 263k cells at 513²) and a multi-source flood: tens of milliseconds.
 */
export function findBenchPatches(grid: ShelfGrid, options: BenchPatchOptions, tuning: Partial<typeof BENCH_PATCHES> = {}): { patches: BenchPatch[]; links: BenchLink[] } {
  const T = { ...BENCH_PATCHES, ...tuning }
  const n = grid.resolution, m = n - 1, h = grid.heights, c = grid.cell, half = grid.size / 2
  const wrap = (i: number) => i >= 0 && i < m ? i : ((i % m) + m) % m
  const at = (i: number, j: number) => h[wrap(j) * n + wrap(i)]
  const N = m * m
  const blocked = options.blocked
  const open = (k: number) => !blocked || !blocked[Math.floor(k / m) * n + (k % m)]
  const wet = options.water
  const dry = (k: number) => !wet || !wet[Math.floor(k / m) * n + (k % m)]

  // Gradient across 8 m, the same measure the shelf tests hold a vehicle to.
  const slope = new Float32Array(N)
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++)
    slope[j * m + i] = Math.hypot(at(i + 1, j) - at(i - 1, j), at(i, j + 1) - at(i, j - 1)) / (2 * c)

  const pi = wrap(Math.round((options.pad.x + half) / c)), pj = wrap(Math.round((options.pad.z + half) / c))
  const meadow = at(pi, pj) + T.meadowRise

  // Ground joined to the pad within the climb.
  const driven = new Uint8Array(N)
  {
    const q = new Int32Array(N)
    let a = 0, b = 0
    driven[pj * m + pi] = 1; q[b++] = pj * m + pi
    while (a < b) {
      const k = q[a++], i = k % m, j = (k - i) / m
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const ii = wrap(i + di), jj = wrap(j + dj), r = jj * m + ii
        if (driven[r] || slope[r] > T.climb || !dry(r)) continue
        if (stepGrade(at, i, j, di, dj, c) > T.climb) continue
        driven[r] = 1; q[b++] = r
      }
    }
  }

  // Patches: near level cells above the meadow, joined where neighbours stay within a tread's grade.
  const label = new Int32Array(N).fill(-1)
  const cells: number[][] = []
  {
    const q = new Int32Array(N)
    for (let s = 0; s < N; s++) {
      if (label[s] >= 0 || slope[s] > T.tread || !open(s) || h[Math.floor(s / m) * n + (s % m)] <= meadow) continue
      const id = cells.length, list: number[] = []
      let a = 0, b = 0
      label[s] = id; q[b++] = s
      while (a < b) {
        const k = q[a++], i = k % m, j = (k - i) / m
        list.push(k)
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue
          const ii = wrap(i + di), jj = wrap(j + dj), r = jj * m + ii
          if (label[r] >= 0 || slope[r] > T.tread || !open(r)) continue
          const yr = at(ii, jj)
          if (yr <= meadow || stepGrade(at, i, j, di, dj, c) > T.tread) continue
          label[r] = id; q[b++] = r
        }
      }
      cells.push(list)
    }
  }

  // Distance from each patch cell to the nearest cell outside its patch (two pass chamfer, metres).
  const dist = new Float32Array(N)
  for (let k = 0; k < N; k++) dist[k] = label[k] >= 0 ? 1e9 : 0
  const D = c, DD = c * Math.SQRT2
  const relax = (k: number, r: number, d: number) => { if (dist[r] + d < dist[k]) dist[k] = dist[r] + d }
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const k = j * m + i
    if (!dist[k]) continue
    relax(k, wrap(j - 1) * m + wrap(i - 1), DD); relax(k, wrap(j - 1) * m + i, D)
    relax(k, wrap(j - 1) * m + wrap(i + 1), DD); relax(k, j * m + wrap(i - 1), D)
  }
  for (let j = m - 1; j >= 0; j--) for (let i = m - 1; i >= 0; i--) {
    const k = j * m + i
    if (!dist[k]) continue
    relax(k, wrap(j + 1) * m + wrap(i + 1), DD); relax(k, wrap(j + 1) * m + i, D)
    relax(k, wrap(j + 1) * m + wrap(i - 1), DD); relax(k, j * m + wrap(i + 1), D)
  }
  // dist counts whole cells to the first outside cell; the edge is half a cell nearer.
  const widthAt = (k: number) => 2 * Math.max(0, dist[k] - c / 2)

  // Keep patches big and wide enough for a herd; renumber.
  const keep = new Int32Array(cells.length).fill(-1)
  const kept: number[][] = []
  for (let id = 0; id < cells.length; id++) {
    const list = cells[id]
    if (list.length * c * c < T.minArea) continue
    let best = 0
    for (const k of list) best = Math.max(best, widthAt(k))
    if (best < T.minWidth) continue
    keep[id] = kept.length; kept.push(list)
  }
  for (let k = 0; k < N; k++) if (label[k] >= 0) label[k] = keep[label[k]]

  // Links: flood from every patch's cells at once over walkable ground outside patches; where two
  // fronts from different patches meet, the corridor joins them. Each cell remembers its patch, the patch
  // cell it left from, and the steepest gradient on the way.
  const from = new Int32Array(N).fill(-1), origin = new Int32Array(N).fill(-1)
  const worst = new Float32Array(N), run = new Float32Array(N)
  const q = new Int32Array(N)
  let a = 0, b = 0
  for (let id = 0; id < kept.length; id++) for (const k of kept[id]) { from[k] = id; origin[k] = k; q[b++] = k }
  const best = new Map<string, { worst: number; ka: number; kb: number }>()
  const yOf = (k: number) => h[Math.floor(k / m) * n + (k % m)]
  const meanY = kept.map(list => list.reduce((s, k) => s + yOf(k), 0) / list.length)
  while (a < b) {
    const k = q[a++], i = k % m, j = (k - i) / m
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue
      const ii = wrap(i + di), jj = wrap(j + dj), r = jj * m + ii
      // A front cannot link to itself. Only measure a step that can extend it or meet another patch.
      if (from[r] === from[k] || slope[r] > T.goatWalk || !open(r) || !dry(r)) continue
      const grade = Math.max(slope[r], stepGrade(at, i, j, di, dj, c))
      if (grade > T.goatWalk) continue
      const step = di && dj ? DD : D
      if (from[r] >= 0) {
        // Two fronts meet: a corridor from from[k] to from[r].
        const p = from[k], s = from[r]
        if (Math.abs(meanY[p] - meanY[s]) < T.minLinkRise || run[k] + run[r] + step > T.maxLink) continue
        const w = Math.max(worst[k], worst[r], grade)
        const lo = meanY[p] <= meanY[s] ? p : s
        const key = lo === p ? `${p},${s}` : `${s},${p}`
        const prev = best.get(key)
        if (!prev || w < prev.worst) best.set(key, { worst: w, ka: lo === p ? origin[k] : origin[r], kb: lo === p ? origin[r] : origin[k] })
        continue
      }
      if (run[k] + step > T.maxLink) continue
      from[r] = from[k]; origin[r] = origin[k]; worst[r] = Math.max(worst[k], grade); run[r] = run[k] + step
      q[b++] = r
    }
  }

  const world = (k: number) => ({ x: -half + (k % m) * c, z: -half + Math.floor(k / m) * c })
  const links: BenchLink[] = []
  for (const [key, v] of best) {
    const [lo, hi] = key.split(',').map(Number)
    const A = world(v.ka), B = world(v.kb)
    links.push({ a: lo, b: hi, ax: A.x, az: A.z, bx: B.x, bz: B.z, walk: true, bound: v.worst <= T.goatBound, drive: v.worst <= T.climb })
  }
  links.sort((p, s) => p.a - s.a || p.b - s.b)

  // Standing spots: the widest cell, or the widest cell within herdReach of a ramp's foot when it is
  // wide enough there.
  const feet: number[][] = kept.map(() => [])
  for (const l of links) { feet[l.a].push(l.ax, l.az); feet[l.b].push(l.bx, l.bz) }
  const patches: BenchPatch[] = kept.map((list, id) => {
    let wide = list[0]
    for (const k of list) if (widthAt(k) > widthAt(wide)) wide = k
    let spot = wide
    const f = feet[id]
    if (f.length) {
      let near = -1
      for (const k of list) {
        if (widthAt(k) < T.minWidth) continue
        const p = world(k)
        for (let e = 0; e < f.length; e += 2) {
          if (Math.hypot(wrapDelta(p.x, f[e], grid.size), wrapDelta(p.z, f[e + 1], grid.size)) > T.herdReach) continue
          if (near < 0 || widthAt(k) > widthAt(near)) near = k
          break
        }
      }
      if (near >= 0) spot = near
    }
    const p = world(spot)
    let isDriven = false
    for (const k of list) if (driven[k]) { isDriven = true; break }
    // The local valley floor: the lowest ground on rings out to valleyReach.
    let floor = Infinity
    const ci = (spot % m), cj = Math.floor(spot / m)
    for (let r = 60; r <= T.valleyReach; r += 60) for (let a = 0; a < 24; a++) {
      const ang = a / 24 * 2 * Math.PI
      const y = at(ci + Math.round(Math.cos(ang) * r / c), cj + Math.round(Math.sin(ang) * r / c))
      if (y < floor) floor = y
    }
    return {
      x: p.x, z: p.z, y: yOf(spot), area: list.length * c * c, minWidth: widthAt(spot),
      drivable: isDriven, band: Math.max(0, Math.floor((meanY[id] - meadow) / T.bandHeight)),
      alp: meanY[id] - Math.min(floor, meanY[id]) <= T.alpRise,
    }
  })
  return { patches, links }
}
