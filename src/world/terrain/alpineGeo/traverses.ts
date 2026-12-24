/**
 * Climbing traverses (#820 on #1009's glaciated range): ledges that climb from ground a vehicle already
 * reaches up across the rock to somewhere worth arriving at.
 *
 * The owner, 24 December 2026: "I need more drivable, not designated roads, but little shelves that are
 * super fun for the goats and the buggy to explore." On the glaciated range the alps and low treads are
 * drivable, but above about 70 m the rock has almost no treads, so nothing reaches it (2 to 4 percent at
 * the Buggy's climb, seeds 349433 and 894493). A traverse is the fix, read as geology rather than a road:
 *
 *  - It follows the face. Each step runs along the contour and turns uphill just enough to climb at its
 *    grade (11 to 13 degrees), so it wanders in plan as the face does.
 *  - Its width breathes (BENCH_TRAVERSES.minWidth to maxWidth by a slow noise): the outer edge is the
 *    rock breaking away, never filled out to a ribbon; the inner side is cut back as a low rock step.
 *  - It ends on a hard bed (the landform's bedPhase) with a landing at least 14 m across, or where it
 *    joins a tread at its own level. Never a dead end a Buggy must reverse out of.
 *  - It never lowers ground a vehicle already reaches, never touches reserved ground or the keep discs
 *    (pads, the horn), and any traverse whose landing the pad flood does not reach afterwards is undone.
 *
 * Its own module, called from the shelves pass with a thin hook, so the landform beneath can change.
 */
import { pperlin, subSeed } from '../noise'

export const BENCH_TRAVERSES = {
  /** Climb grade range (rise over run): about 11 to 13.5 degrees, under the Buggy's tested 14. */
  minGrade: 0.19,
  maxGrade: 0.24,
  /**
   * Width range (m). The pad's flood (and #1009's measure) reads a cell's slope across its neighbours 4 m either
   * side, so a floor holds a drivable strip about 8 m narrower than itself: 10 to 14 m left one cell or none, and
   * one rough cell broke it (#820, Nexus cross-sections on 349433 look B). 14 to 18 m leaves two to three.
   */
  minWidth: 14,
  maxWidth: 18,
  /** The cut step on the inner side (rise over run) and the deepest cut at the inner edge (m). */
  wall: 3,
  maxCut: 26,
  /** Deepest dip in the floor filled level (m); beyond it the traverse stops (rock breaks away). */
  maxFill: 2,
  /**
   * How far the tread's outer edge stands out past the contour the trace follows (m). The rest of the width
   * is cut into the hill: filling the outer half on a steep face (more than maxFill below the floor) left a
   * tread of about 8 m that the pad's flood could not cross, and no traverse was ever kept.
   */
  lip: 1.5,
  /** Landing radius (m): at least 14 m across, room to turn a Buggy and a view out. */
  landing: 7,
  /** Shortest climb before a landing may end it (m of rise), and longest traverse (m along). */
  minRise: 24,
  maxLength: 700,
  /** Where a traverse may start: reachable ground at least this high above the pad. */
  startRise: 10,
  /** Starts are sought on this lattice (m) and kept at least this far apart (m). */
  lattice: 16,
  spacing: 140,
  maxTraverses: 8,
  /**
   * What climbs aim at (#1009, 24 December 2026: "aim climbs at the unreached standable pieces, and that is the
   * whole job now"): unreached ground a Buggy can stand on, at least targetRise over the pad, in pieces of at
   * least targetArea (m2). Each piece gets its targetStarts nearest starts; one climb per piece, the biggest first.
   */
  targetRise: 40,
  targetArea: 2000,
  targetStarts: 16,
  /**
   * The route search onto a piece (after the roads branch's settle, roadArrivals.ts): how far round the piece
   * it looks (m); the ground a move is graded on, averaged over routeBlur cells either side; the steepest grade
   * on it; the steepest face it crosses (a 16 m tread's cut on a steeper face passes maxCut); the farthest the
   * ground may stand from its average (a crag no tread cuts); and what steep ground costs. Its floor is laid
   * within routeFloor on the tightest edge through each bend. At most routeTargets pieces are tried a round.
   */
  routeReach: 360,
  routeBlur: 2,
  routeGrade: 0.2,
  routeFace: 1.8,
  routeDepth: 14,
  /**
   * A hollow this far under its averaged ground (m) bars a tread: the search reads the averaged ground and a
   * gully narrower than the blur looked level to it, then the floor could not cross it inside maxFill.
   */
  routeDip: 3,
  routeSteep: 2,
  /**
   * A turn's cost, per metre of the move and per unit of (1 - cos) of its angle to the move before. On an even
   * face every path at the grade limit is the same length, and without it the search broke the tie into a
   * sawtooth of opposed moves that smoothing then shortened past the grade (the test massif's 480 m climb came
   * out 366 m long, its floor 25 m over the ground at the start).
   */
  routeTurn: 1,
  routeFloor: 0.22,
  routeTargets: 24,
  /**
   * How far under the piece's lip a route may arrive (m): it then runs on into the piece as a ramp cut through
   * the lip at routeFloor until it meets the alp. Arriving level with the lip needed more fill below it than the
   * rock holds on most routes (route.fill on every row).
   */
  routeNotch: 8,
  /** Pieces this far (m) from every landing are routed first, so climbs open separate places. */
  placeSpacing: 300,
  /**
   * #1009's places: ground this high over the pad (m) a Buggy reaches, in pieces of at least placeArea (m2).
   * The first pass keeps a climb only if it opens a new one: it starts below the line and the ground it opens
   * above the line joins none reached before. Eight climbs on 349433 had opened two places, most of them
   * starting from a high alp already reached and adding to it.
   */
  placeLine: 85,
  placeArea: 2000,
  /**
   * Longest move of the search, in cells. Eight neighbours could not climb at all: on a 0.8 face every step but
   * one along the contour rises at 0.57 or more. Moves to every cell up to routeMove away turn in steps of about
   * 11 degrees, enough to climb at routeGrade across a face up to about 1.
   */
  routeMove: 5,
  /** Smoothing passes over the searched line, and where through a bend its grade is read: 1 on the tread's
   *  edges and middle (the roads branch's wheel line fault), 0 on the middle only. */
  routeSmooth: 2,
  routeWheel: 1,
  /** Trace step (m) and the sharpest turn per step (cosine). */
  step: 2,
  turnCos: 0.9,
  /** The face a traverse climbs: gradient at least this (steeper than the alp) and at most this. */
  minFace: 0.45,
  maxFace: 3.5,
  /** bedPhase of a hard bed's top band where a landing sits: phase in [landTop - landBand, landTop]. */
  landTop: 0.97,
  landBand: 0.25,
  /** The Buggy's tested climb, for the pad flood. */
  climb: 0.249,
  /** Rounds of starts: each round starts from ground the rounds before it opened. */
  rounds: 5,
  /** Ledge landings on a hard bed's top: off, a climb now ends only on a target piece (#1009: one landing on a broad alp is worth ten on ledges). */
  landings: 0,
  /** Roads this high over the pad (m) may be crossed but not followed, for at most roadCross cells in a row. */
  roadLift: 15,
  roadCross: 7,
  /**
   * The outer edge breaks away in bites (#1009's review: "bites of 3 to 8 m at irregular spacing"): runs
   * of biteRun to biteRun * 2.3 m, a share biteShare of them bitten 3 to 8 m deep. The inner side cuts in
   * by biteShift of each bite, so the ledge kinks into the hill where the rock fell and stays wide enough
   * for wheels (at least about 8.4 m at the deepest bite on the narrowest ledge).
   */
  biteRun: 6,
  biteShare: 0.45,
  biteMin: 3,
  biteMax: 8,
  biteShift: 0.4,
  /**
   * The tread may tilt across its width with the bed (rise over run, either way). Off: with the steepest grade
   * 0.24 along, any tilt across eats the last of the margin under the Buggy's 0.249, and the level floor reached
   * more ground above 85 m on 349433 (Nexus sweep, 24 December 2026).
   */
  crossDip: 0,
} as const

export interface TraverseGrid {
  resolution: number
  cell: number
  size: number
  heights: Float32Array
}

export interface Traverse {
  /** Centreline: x, z, floor height, half width per point; the last point is the landing's centre. */
  path: Float32Array
  /** Start (on reachable ground) and landing centre, world metres, and the landing's height. */
  x0: number
  z0: number
  x: number
  z: number
  y: number
  /** How it ends: a cut landing on a hard bed, or joining a tread at its level. */
  end: 'landing' | 'join'
}

export interface TraverseOptions {
  seed: number
  pads: readonly { x: number; z: number }[]
  /** Discs left untouched (pads, the horn). */
  keep: readonly { x: number; z: number; radius: number }[]
  /** Per grid vertex, 1 where nothing may be cut (reserved ground, roads) and 1 on open water. */
  protect?: Uint8Array
  water?: Uint8Array
  /** The landform's bed phase at a point (0 to 1 up through one bed): landings sit on hard tops. */
  bedPhase?: (x: number, z: number, y: number) => number
  /** Per grid vertex, 1 on ground a road pass graded: the reach flood crosses but never follows it (#1009). */
  roads?: Uint8Array
  timings?: Record<string, number>
  /** Pieces no climb reached, with why: for #1009, whose landform owns a wall too tall and ours a lip. */
  misses?: TraverseMiss[]
}

/** A target piece no climb got onto, and why. */
export interface TraverseMiss {
  /** A point of the piece, its lowest and highest ground (m), and its area (m2). */
  x: number
  z: number
  y: number
  top: number
  area: number
  /**
   * 'wall': the search stopped more than 40 m short (ground too steep or too tall to cut on the way); 'lip': it
   * came within 40 m but could not step onto the piece; 'floor': a route was found but its floor would not lie
   * within the grade, cut or fill; 'unreached': carved, but the flood did not get onto it.
   */
  reason: 'wall' | 'lip' | 'floor' | 'unreached'
  /** From the nearest ground the search reached: horizontal distance (m) and the rise still to climb (m). */
  gap: number
  rise: number
  fromX: number
  fromZ: number
}

/** Cut climbing traverses into `grid` in place. Returns what it kept and a per-vertex clear mask (no trees). */
export function carveTraverses(grid: TraverseGrid, options: TraverseOptions, tuning: Partial<typeof BENCH_TRAVERSES> = {}): { traverses: Traverse[]; clear: Uint8Array } {
  const T = { ...BENCH_TRAVERSES, ...tuning }
  const t0 = performance.now()
  const { resolution: n, cell, size, heights } = grid
  const span = n - 1, half = size / 2
  const clear = new Uint8Array(n * n)
  const traverses: Traverse[] = []
  const wrapI = (i: number) => ((i % span) + span) % span
  const idx = (i: number, j: number) => wrapI(j) * n + wrapI(i)
  const at = (i: number, j: number) => heights[idx(i, j)]
  const height = (x: number, z: number) => {
    const fx = (x + half) / cell, fz = (z + half) / cell
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
  }
  const g = { x: 0, z: 0, s: 0 }
  const gradient = (x: number, z: number) => {
    const e = 6
    g.x = (height(x + e, z) - height(x - e, z)) / (2 * e)
    g.z = (height(x, z + e) - height(x, z - e)) / (2 * e)
    g.s = Math.hypot(g.x, g.z)
    return g
  }
  const cellOf = (x: number, z: number) => idx(Math.round((x + half) / cell), Math.round((z + half) / cell))
  const wrapD = (d: number) => d - size * Math.round(d / size)
  const kept = (x: number, z: number, margin: number) => options.keep.some(k => Math.hypot(wrapD(x - k.x), wrapD(z - k.z)) < k.radius + margin)
  const noiseSeed = subSeed(options.seed, 8203)
  // Why traces end or are undone, counted into timings (benchTraverses.why.*) for the coverage probe.
  const why: Record<string, number> = {}
  // Starts at least highRise over the pad are counted again on their own: they are the ones that can open the
  // ground the owner misses (#1009: above 85 m), and a world-wide count hides what kills them.
  let high = false
  const fail = (r: string): null => { why[r] = (why[r] ?? 0) + 1; if (high) why['high.' + r] = (why['high.' + r] ?? 0) + 1; return null }

  // Ground joined to a pad within the climb, over cells that themselves hold a vehicle; water impassable.
  // With `roads`, a road at or above roadLift over the pad may be crossed but not followed: at most
  // roadCross road cells in a row (#1009's measure, tools/alpine-landform-stats.ts flood(noRoad)), so a way
  // up never hangs on a road. Valley-floor roads stay open: the pads sit on them.
  const roadAbove = (options.pads.length ? height(options.pads[0].x, options.pads[0].z) : 0) + T.roadLift
  const run = new Uint8Array(n * n), queue = new Int32Array(n * n)
  // Ring box in grid indices on the wrapping lattice: i within [i0, i0 + w], j within [j0, j0 + h].
  type Box = { i0: number; j0: number; w: number; h: number }
  const inBox = (b: Box, i: number, j: number) => wrapI(i - b.i0) <= b.w && wrapI(j - b.j0) <= b.h
  /** Spread `out` from `seeds` (vertices already set in it) over ground a vehicle holds, inside `box` if given. */
  /** Flood from `seeds` within the Buggy's climb; the seeds and every cell it reaches are queue[0, return). */
  const spread = (out: Uint8Array, seeds: ArrayLike<number>, box?: Box): number => {
    let a = 0, b = 0
    for (let s = 0; s < seeds.length; s++) queue[b++] = seeds[s]
    while (a < b) {
      const from = queue[a++], i = from % n, j = (from - i) / n, y = heights[from]
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const ii = wrapI(i + di), jj = wrapI(j + dj), r = jj * n + ii
        if (out[r] || options.water?.[r] || (box && !inBox(box, ii, jj))) continue
        const onRoad = options.roads?.[r] && heights[r] >= roadAbove
        if (onRoad && run[from] >= T.roadCross) continue
        if (Math.abs(heights[r] - y) > T.climb * cell * (di && dj ? Math.SQRT2 : 1)) continue
        const sx = (at(ii + 1, jj) - at(ii - 1, jj)) / (2 * cell), sz = (at(ii, jj + 1) - at(ii, jj - 1)) / (2 * cell)
        if (sx * sx + sz * sz > T.climb * T.climb) continue
        out[r] = 1; run[r] = onRoad ? run[from] + 1 : 0; queue[b++] = r
      }
    }
    return b
  }
  const flood = (): Uint8Array => {
    const out = new Uint8Array(n * n), seeds: number[] = []
    for (const p of options.pads) { const k = cellOf(p.x, p.z); if (!out[k]) { out[k] = 1; run[k] = 0; seeds.push(k) } }
    spread(out, seeds)
    return out
  }
  const reach = flood()
  const padY = options.pads.length ? height(options.pads[0].x, options.pads[0].z) : 0

  // Starts: reachable ground high enough up, with a face rising behind it.
  type Start = { x: number; z: number; y: number; ux: number; uz: number }
  let startCount = 0
  const findStarts = (): Start[] => {
  const starts: Start[] = []
  const steps = Math.max(1, Math.round(size / T.lattice))
  for (let b = 0; b < steps; b++) for (let a = 0; a < steps; a++) {
    const x = -half + (a + 0.5) * size / steps, z = -half + (b + 0.5) * size / steps
    if (!reach[cellOf(x, z)]) continue
    const y = height(x, z)
    if (y < padY + T.startRise || kept(x, z, 20)) continue
    // The face: within 8 to 40 m uphill (the massif's fall over 80 m) the ground must already be steep. A single
    // point at 16 m missed every face whose foot fell between lattice points (no start on the test's massif).
    const fx = (height(x + 40, z) - height(x - 40, z)) / 80, fz = (height(x, z + 40) - height(x, z - 40)) / 80
    const fs = Math.hypot(fx, fz)
    if (fs < 0.05) continue
    const ux = fx / fs, uz = fz / fs
    let face = false
    for (let t = 8; t <= 40 && !face; t += 8) face = gradient(x + ux * t, z + uz * t).s >= T.minFace
    if (!face) continue
    starts.push({ x, z, y, ux, uz })
  }
  // Highest first: the higher a start, the more of the rock its traverse opens.
  starts.sort((p, q) => q.y - p.y)
  startCount += starts.length
  return starts
  }

  // Targets: unreached ground a Buggy can stand on (the flood's own slope test), in pieces, 8-connected.
  type Target = { id: number; k: number; area: number; y: number; top: number; xs: number[]; zs: number[] }
  const piece = new Int32Array(n * n)
  let goalTop = Infinity
  const standable = (k: number) => {
    const i = k % n, j = (k - i) / n
    if (i === span || j === span || reach[k] || options.water?.[k] || options.protect?.[k]) return false
    if (heights[k] < padY + T.targetRise) return false
    const sx = (at(i + 1, j) - at(i - 1, j)) / (2 * cell), sz = (at(i, j + 1) - at(i, j - 1)) / (2 * cell)
    return sx * sx + sz * sz <= T.climb * T.climb && !kept(i * cell - half, j * cell - half, 0)
  }
  const findTargets = (): Target[] => {
    piece.fill(-1)
    const out: Target[] = [], cells: number[] = []
    for (let k0 = 0; k0 < n * n; k0++) {
      if (piece[k0] !== -1 || !standable(k0)) continue
      cells.length = 0; piece[k0] = -2; cells.push(k0)
      for (let a = 0; a < cells.length; a++) {
        const k = cells[a], i = k % n, j = (k - i) / n
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const r = wrapI(j + dj) * n + wrapI(i + di)
          if (piece[r] === -1 && standable(r)) { piece[r] = -2; cells.push(r) }
        }
      }
      if (cells.length * cell * cell < T.targetArea) continue
      const id = out.length, xs: number[] = [], zs: number[] = []
      let y = Infinity, top = -Infinity
      const every = Math.max(1, Math.floor(cells.length / 48))
      for (let a = 0; a < cells.length; a++) {
        const k = cells[a]; piece[k] = id
        y = Math.min(y, heights[k]); top = Math.max(top, heights[k])
        if (a % every === 0) { xs.push((k % n) * cell - half); zs.push(Math.floor(k / n) * cell - half) }
      }
      out.push({ id, k: cells[0], area: cells.length * cell * cell, y, top, xs, zs })
    }
    // Biggest first, ground above 85 m over the pad counted double (#1009's measure).
    const score = (t: Target) => t.area * (t.top > padY + 85 ? 2 : 1)
    return out.sort((a, b) => score(b) - score(a))
  }

  const carvedFloor = new Float32Array(n * n).fill(NaN)
  const taken: number[] = []
  const near = (x: number, z: number, r: number) => {
    for (let k = 0; k < taken.length; k += 2) if (Math.hypot(wrapD(x - taken[k]), wrapD(z - taken[k + 1])) < r) return true
    return false
  }

  /** The traverse's cells and its cut, as a box on the lattice with room for the flood to come round. */
  const boxAround = (pts: number[]): Box => {
    const pad = 32 + T.maxCut / T.wall
    const x0 = pts[0], z0 = pts[1]
    let minX = 0, maxX = 0, minZ = 0, maxZ = 0
    for (let p = 0; p < pts.length; p += 4) {
      const dx = wrapD(pts[p] - x0), dz = wrapD(pts[p + 1] - z0)
      minX = Math.min(minX, dx); maxX = Math.max(maxX, dx); minZ = Math.min(minZ, dz); maxZ = Math.max(maxZ, dz)
    }
    const i0 = Math.floor((x0 + minX - pad + half) / cell), j0 = Math.floor((z0 + minZ - pad + half) / cell)
    const w = Math.min(span - 1, Math.ceil((maxX - minX + 2 * pad) / cell)), h = Math.min(span - 1, Math.ceil((maxZ - minZ + 2 * pad) / cell))
    return { i0: wrapI(i0), j0: wrapI(j0), w, h }
  }
  // In rounds: ground a traverse opens holds the next round's starts, so climbs chain up the massif instead of
  // all starting from what the pad reached before any was cut (none then got above about 75 m).
  const local = new Uint8Array(n * n), fresh = new Uint8Array(n * n), placeY = padY + T.placeLine
  for (let round = 0; round < T.rounds && traverses.length < T.maxTraverses; round++) {
  const placedBefore = traverses.length
  // Each target, biggest first (double above 85 m), routed from the edge of the ground already reached. One
  // climb per piece; a piece another climb's ground has since reached is skipped.
  // Pieces at least placeSpacing from every landing first, then the rest: #1009 counts separate places.
  const goals = findTargets().slice(0, T.routeTargets), routed = new Set<number>()
  const spaced = (g: Target) => !traverses.some(t => g.xs.some((x, q) => Math.hypot(wrapD(x - t.x), wrapD(g.zs[q] - t.z)) < T.placeSpacing))
  for (const { goal, apart } of [...goals.map(goal => ({ goal, apart: true })), ...goals.map(goal => ({ goal, apart: false }))]) {
    if (traverses.length >= T.maxTraverses) break
    if (routed.has(goal.id) || reach[goal.k] || (apart && !spaced(goal))) continue
    routed.add(goal.id)
    goalTop = goal.top
    const best = route(goal, apart)
    if (!best) continue
    const s = { x: best.pts[0], z: best.pts[1], y: best.pts[2] }
    high = s.y >= padY + 60
    const kept0 = carve(best.pts, best.shape)
    if (!kept0) { fail('carveUndone'); continue }
    // The landing must be reached on the carved ground, or the whole traverse is undone. Checked by a flood
    // round the traverse from the ground already reached there (reached locally is reached), then the new
    // ground is spread into the world's reach: a whole-world flood per candidate cost about a second a world.
    const lx = best.pts[best.pts.length - 4], lz = best.pts[best.pts.length - 3]
    const box = boxAround(best.pts)
    const seeds: number[] = []
    for (let dj = 0; dj <= box.h; dj++) for (let di = 0; di <= box.w; di++) {
      const k = wrapI(box.j0 + dj) * n + wrapI(box.i0 + di)
      if (reach[k]) { local[k] = 1; run[k] = 0; seeds.push(k) }
    }
    spread(local, seeds, box)
    // Landed when the floor's middle at the end is reached. The trace runs on the contour, only the lip inside
    // the tread's outer edge, and every cell there takes the drop beyond the edge into its slope: read at the
    // trace, nearly every traverse on the high faces was undone though its tread was cut through (#820, look B).
    const q = best.pts.length / 4 - 1
    const qu = best.shape[5 * q], qv = best.shape[5 * q + 1], qin = best.shape[5 * q + 2], qout = best.shape[5 * q + 3]
    const qShift = Math.max(0, best.pts[4 * q + 3] - T.lip) + (qin - qout) / 2
    const mx = lx + qu * qShift, mz = lz + qv * qShift, cr = Math.max(cell, (qin + qout) / 2 - cell)
    // The landing kept is the reached cell nearest the middle (the record's point is driven to, #820 goats).
    let landed = false, cx = mx, cz = mz, best2 = Infinity
    for (let dz = -cr; dz <= cr; dz += cell) for (let dx = -cr; dx <= cr; dx += cell) {
      const d2 = dx * dx + dz * dz
      if (d2 <= cr * cr && d2 < best2 && local[cellOf(mx + dx, mz + dz)]) { landed = true; best2 = d2; cx = mx + dx; cz = mz + dz }
    }
    const opened: number[] = []
    for (let dj = 0; dj <= box.h; dj++) for (let di = 0; di <= box.w; di++) {
      const k = wrapI(box.j0 + dj) * n + wrapI(box.i0 + di)
      if (landed && local[k] && !reach[k]) { reach[k] = 1; opened.push(k) }
      local[k] = 0
    }
    if (!landed) {
      undo(kept0); fail('unreached')
      options.misses?.push({ x: goal.xs[0], z: goal.zs[0], y: goal.y, top: goal.top, area: goal.area, reason: 'unreached', gap: 0, rise: 0, fromX: Math.round(s.x), fromZ: Math.round(s.z) })
      continue
    }
    const got = spread(reach, opened)
    if (apart) {
      // A new place, or the climb waits for the second pass: the ground it opened above the line must be its
      // own (no neighbour reached before above the line) and at least placeArea.
      let hi = 0, joined = false
      for (let q = 0; q < got; q++) fresh[queue[q]] = 1
      for (let q = 0; q < got && !joined; q++) {
        const k = queue[q]
        if (heights[k] <= placeY) continue
        hi++
        const i = k % n, j = (k - i) / n
        for (let dj = -1; dj <= 1 && !joined; dj++) for (let di = -1; di <= 1; di++) {
          const r = wrapI(j + dj) * n + wrapI(i + di)
          if (reach[r] && !fresh[r] && heights[r] > placeY) { joined = true; break }
        }
      }
      for (let q = 0; q < got; q++) fresh[queue[q]] = 0
      if (joined || hi * cell * cell < T.placeArea) {
        for (let q = 0; q < got; q++) reach[queue[q]] = 0
        undo(kept0); fail('samePlace'); routed.delete(goal.id)
        continue
      }
    }
    for (const k of kept0.cells) clear[k] = 1
    for (let k = 0; k < best.pts.length; k += 4) taken.push(best.pts[k], best.pts[k + 1])
    // The path as the bench ground reads it: each point's floor as a disc, centred between its bitten
    // outer edge and its inner edge, so the tread paints where the floor really is.
    const path = Float32Array.from(best.pts)
    for (let p = 0, q = 0; p < path.length; p += 4, q += 5) {
      const ux = best.shape[q], uz = best.shape[q + 1], hin = best.shape[q + 2], hout = best.shape[q + 3]
      const shift = Math.max(0, best.pts[p + 3] - T.lip) + (hin - hout) / 2
      path[p] += ux * shift; path[p + 1] += uz * shift; path[p + 3] = (hin + hout) / 2
    }
    // The route's box may start off the world's edge: move the whole line by whole worlds so it starts inside
    // it and stays continuous (wrapping each point would draw a seam across the world).
    const ox0 = wrapD(path[0]) - path[0], oz0 = wrapD(path[1]) - path[1]
    for (let p = 0; p < path.length; p += 4) { path[p] += ox0; path[p + 1] += oz0 }
    traverses.push({ path, x0: wrapD(s.x), z0: wrapD(s.z), x: wrapD(cx), z: wrapD(cz), y: best.pts[best.pts.length - 2], end: best.end })
  }
  if (traverses.length === placedBefore) break
  }
  for (let j = 0; j < n; j++) { heights[j * n + span] = heights[j * n]; clear[j * n + span] = clear[j * n] }
  for (let i = 0; i < n; i++) { heights[span * n + i] = heights[i]; clear[span * n + i] = clear[i] }
  if (options.timings) {
    const label = 'benchTraverses'
    options.timings[label] = performance.now() - t0
    options.timings[label + '.count'] = traverses.length
    options.timings[label + '.starts'] = startCount
    for (const r in why) options.timings[label + '.why.' + r] = why[r]
  }
  return { traverses, clear }

  /**
   * Route a climb onto `goal` (#1009, 24 December 2026: the contour tracer could not steer to a piece; method after
   * the roads branch's settle, roadArrivals.ts). A least-cost search over the 4 m grid in a box round the piece,
   * from the edge of the ground already reached. Each move is graded on the ground averaged over routeBlur cells
   * either side, the shape the floor will take, within routeGrade; ground steeper across than routeFace is barred
   * (a tread's cut there would pass maxCut), as is ground standing more than routeDepth off its average, reserved
   * ground, water and the keep discs. Steep ground costs more, so the cheapest way up follows the easy rock and
   * bends with the wall. The line is smoothed and resampled every step, and its floor laid on the ground within
   * routeFloor, so it rests where the ground eases. The grade is read on the floor's tightest edge through each
   * bend: the roads branch found a 17 degree step on the inside of a curve its centre line held to grade.
   */
  /** The route to `goal`; `low`: it may not touch ground reached above the place line (a climb to a new place). */
  function route(goal: Target, low = false): { pts: number[]; shape: number[]; end: 'landing' | 'join' } | null {
    const ox = goal.xs[0], oz = goal.zs[0]
    let minX = 0, maxX = 0, minZ = 0, maxZ = 0
    for (let q = 0; q < goal.xs.length; q++) {
      const dx = wrapD(goal.xs[q] - ox), dz = wrapD(goal.zs[q] - oz)
      minX = Math.min(minX, dx); maxX = Math.max(maxX, dx); minZ = Math.min(minZ, dz); maxZ = Math.max(maxZ, dz)
    }
    const R = T.routeReach, B = T.routeBlur
    const i0 = Math.floor((ox + minX - R + half) / cell), j0 = Math.floor((oz + minZ - R + half) / cell)
    const W = Math.min(span, Math.ceil((maxX - minX + 2 * R) / cell) + 1), H = Math.min(span, Math.ceil((maxZ - minZ + 2 * R) / cell) + 1)
    const N = W * H
    const gk = new Int32Array(N), hs = new Float32Array(N), bar = new Uint8Array(N)
    // The averaged ground, a box blur in two passes over rows padded by B on each side.
    const rows = new Float32Array((H + 2 * B) * W)
    for (let r = 0; r < H + 2 * B; r++) for (let di = 0; di < W; di++) {
      let sum = 0
      for (let d = -B; d <= B; d++) sum += at(i0 + di + d, j0 + r - B)
      rows[r * W + di] = sum / (2 * B + 1)
    }
    for (let dj = 0; dj < H; dj++) for (let di = 0; di < W; di++) {
      let sum = 0
      for (let d = 0; d <= 2 * B; d++) sum += rows[(dj + d) * W + di]
      const l = dj * W + di, k = wrapI(j0 + dj) * n + wrapI(i0 + di)
      gk[l] = k; hs[l] = sum / (2 * B + 1)
      const x = (i0 + di) * cell - half, z = (j0 + dj) * cell - half
      if (options.protect?.[k] || options.water?.[k] || kept(x, z, T.minWidth)) bar[l] = 1
      if (low && reach[k] && heights[k] > placeY) bar[l] = 1
    }
    // Per cell: barred for a tread (reserved, water, kept, a face too steep or a crag off its average).
    const face = new Float32Array(N)
    for (let dj = 0; dj < H; dj++) for (let di = 0; di < W; di++) {
      const l = dj * W + di
      face[l] = di < 1 || dj < 1 || di >= W - 1 || dj >= H - 1 ? Infinity : Math.hypot(hs[l + 1] - hs[l - 1], hs[l + W] - hs[l - W]) / (2 * cell)
      if (!reach[gk[l]] && (face[l] > T.routeFace || Math.abs(heights[gk[l]] - hs[l]) > T.routeDepth || hs[l] - heights[gk[l]] > T.routeDip)) bar[l] = 1
    }
    // Least cost from every reached cell that borders unreached ground.
    // Doubles: with float32 costs a popped key rounded above its stored cost read as stale, and about half the
    // cells were never expanded (the test massif's search never got past the face's first cell).
    const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), via = new Int16Array(N).fill(-1)
    const hk: number[] = [], hv: number[] = []
    const push = (c: number, l: number) => {
      let a = hk.length
      hk.push(c); hv.push(l)
      while (a > 0) { const p = (a - 1) >> 1; if (hk[p] <= c) break; hk[a] = hk[p]; hv[a] = hv[p]; a = p }
      hk[a] = c; hv[a] = l
    }
    const pop = () => {
      const top = hv[0], lastK = hk.pop()!, lastV = hv.pop()!
      if (hk.length) {
        let a = 0
        for (;;) {
          const l = 2 * a + 1, r = l + 1
          let m = a, mk = lastK
          if (l < hk.length && hk[l] < mk) { m = l; mk = hk[l] }
          if (r < hk.length && hk[r] < mk) { m = r; mk = hk[r] }
          if (m === a) break
          hk[a] = hk[m]; hv[a] = hv[m]; a = m
        }
        hk[a] = lastK; hv[a] = lastV
      }
      return top
    }
    const DI = [1, -1, 0, 0, 1, 1, -1, -1], DJ = [0, 0, 1, -1, 1, -1, 1, -1]
    // Moves: every cell up to routeMove away whose step is not a multiple of a shorter one.
    const MI: number[] = [], MJ: number[] = [], ML: number[] = []
    const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a
    for (let mj = -T.routeMove; mj <= T.routeMove; mj++) for (let mi = -T.routeMove; mi <= T.routeMove; mi++) {
      if ((mi || mj) && gcd(Math.abs(mi), Math.abs(mj)) === 1) { MI.push(mi); MJ.push(mj); ML.push(cell * Math.hypot(mi, mj)) }
    }
    for (let dj = 1; dj < H - 1; dj++) for (let di = 1; di < W - 1; di++) {
      const l = dj * W + di
      if (!reach[gk[l]] || bar[l]) continue
      let edge = false
      for (let d = 0; d < 8 && !edge; d++) edge = !reach[gk[l + DJ[d] * W + DI[d]]]
      if (edge) { dist[l] = 0; push(0, l) }
    }
    let end = -1, nearL = -1, nearD = Infinity
    // The search's own length, not its cost, bounds it: on a 0.8 face a 480 m climb costs past any cost cap.
    const gone = new Float64Array(N), longest = T.maxLength * 1.3
    while (hk.length) {
      const c = hk[0], l = pop()
      if (c > dist[l]) continue
      const k = gk[l]
      if (piece[k] === goal.id) { end = l; break }
      // The nearest settled ground to the piece, for a miss's reason.
      let d = Infinity
      const x = (i0 + l % W) * cell - half, z = (j0 + Math.floor(l / W)) * cell - half
      for (let q = 0; q < goal.xs.length; q += 4) d = Math.min(d, Math.hypot(wrapD(goal.xs[q] - x), wrapD(goal.zs[q] - z)))
      if (d < nearD) { nearD = d; nearL = l }
      const di = l % W, dj = (l - di) / W
      for (let e = 0; e < MI.length; e++) {
        const ii = di + MI[e], jj = dj + MJ[e]
        if (ii < 1 || jj < 1 || ii >= W - 1 || jj >= H - 1) continue
        const q = jj * W + ii
        if (bar[q]) continue
        const len = ML[e]
        let cost = len
        if (!reach[gk[q]]) {
          if (Math.abs(hs[q] - hs[l]) > T.routeGrade * len) continue
          // The cells a long move passes over must hold a tread too.
          const steps = Math.max(Math.abs(MI[e]), Math.abs(MJ[e]))
          let ok = true, f = face[q]
          for (let t = 1; t < steps && ok; t++) {
            const r = (dj + Math.round(MJ[e] * t / steps)) * W + di + Math.round(MI[e] * t / steps)
            ok = !bar[r]; f = Math.max(f, face[r])
          }
          if (!ok) continue
          cost = len * (1 + T.routeSteep * f * f)
          const v = via[l]
          if (v >= 0) cost += len * T.routeTurn * (1 - (MI[v] * MI[e] + MJ[v] * MJ[e]) * cell * cell / (ML[v] * len))
        }
        if (gone[l] + len > longest) continue
        if (c + cost < dist[q]) { dist[q] = c + cost; prev[q] = l; via[q] = e; gone[q] = gone[l] + len; push(c + cost, q) }
      }
    }
    const missAt = (reason: TraverseMiss['reason']) => {
      if (!options.misses) return
      const l = nearL < 0 ? 0 : nearL
      // Wrapped into the world: the box's own origin may sit off its edge.
      const fx = wrapD((i0 + l % W) * cell - half), fz = wrapD((j0 + Math.floor(l / W)) * cell - half)
      options.misses.push({ x: ox, z: oz, y: goal.y, top: goal.top, area: goal.area, reason, gap: Math.round(nearD), rise: Math.round(goal.y - heights[gk[l]]), fromX: Math.round(fx), fromZ: Math.round(fz) })
    }
    if (end < 0) { const r = nearD > 40 ? 'wall' : 'lip'; fail('route.' + r); missAt(r); return null }
    // The line, start first, smoothed (two passes of a 1-2-1 average, ends held: five straightened the search's
    // zigzags so far that the line came out shorter than its climb needed) and resampled every step.
    const line: number[] = []
    for (let l = end; l >= 0; l = prev[l]) line.push((i0 + l % W) * cell - half, (j0 + Math.floor(l / W)) * cell - half)
    const cnt = line.length / 2
    const lx = new Float64Array(cnt), lz = new Float64Array(cnt)
    for (let a = 0; a < cnt; a++) { lx[a] = line[2 * (cnt - 1 - a)]; lz[a] = line[2 * (cnt - 1 - a) + 1] }
    for (let pass = 0; pass < T.routeSmooth; pass++) for (let a = 1; a < cnt - 1; a++) {
      lx[a] = (lx[a - 1] + 2 * lx[a] + lx[a + 1]) / 4; lz[a] = (lz[a - 1] + 2 * lz[a] + lz[a + 1]) / 4
    }
    const px: number[] = [lx[0]], pz: number[] = [lz[0]]
    for (let a = 1, carry = 0; a < cnt; a++) {
      const sx = lx[a] - lx[a - 1], sz = lz[a] - lz[a - 1], sl = Math.hypot(sx, sz)
      let t = T.step - carry
      while (t <= sl) { px.push(lx[a - 1] + sx * t / sl); pz.push(lz[a - 1] + sz * t / sl); t += T.step }
      carry = sl - (t - T.step)
    }
    const m = px.length
    if (m < 4) { fail('route.short'); return null }
    // Each point: the tread's normal (square to the line, uphill side), its width and bites.
    const nx = new Float64Array(m), nz = new Float64Array(m), w = new Float64Array(m)
    for (let a = 0; a < m; a++) {
      const tx = px[Math.min(m - 1, a + 1)] - px[Math.max(0, a - 1)], tz = pz[Math.min(m - 1, a + 1)] - pz[Math.max(0, a - 1)]
      const tl = Math.hypot(tx, tz) || 1
      let ax = -tz / tl, az = tx / tl
      const gr = gradient(px[a], pz[a])
      const flip = gr.s > 0.05 ? ax * gr.x + az * gr.z < 0 : a > 0 && ax * nx[a - 1] + az * nz[a - 1] < 0
      if (flip) { ax = -ax; az = -az }
      nx[a] = ax; nz[a] = az
      const wob = pperlin((px[a] + half) / size * 24, (pz[a] + half) / size * 24, noiseSeed, 24, 24)
      w[a] = T.minWidth + (T.maxWidth - T.minWidth) * (0.5 + 0.5 * wob)
    }
    // The floor: from the start's ground, each step within routeFloor of the last over the tightest of the
    // tread's outer edge, middle and inner edge through the bend, as near the ground as that allows.
    const fl = new Float64Array(m), ground = new Float64Array(m)
    for (let a = 0; a < m; a++) ground[a] = height(px[a], pz[a])
    fl[0] = ground[0]
    for (let a = 1; a < m; a++) {
      let d: number = T.step
      for (const o of T.routeWheel ? [-T.lip, w[a] / 2 - T.lip, w[a] - T.lip] : [w[a] / 2 - T.lip]) {
        d = Math.min(d, Math.hypot(px[a] + nx[a] * o - px[a - 1] - nx[a - 1] * o, pz[a] + nz[a] * o - pz[a - 1] - nz[a - 1] * o))
      }
      // Up to the ground where it rises, within the grade; over a dip the floor holds its height while the fill
      // stays in bounds (following every dip down lost height the climb then had to win back), and descends
      // only to keep the fill within them.
      const rise = T.routeFloor * d, hold = T.maxFill * 0.75
      fl[a] = ground[a] > fl[a - 1] ? Math.min(fl[a - 1] + rise, ground[a]) : Math.max(fl[a - 1] - rise, Math.min(fl[a - 1], ground[a] + hold))
    }
    // Back from the piece: the floor must stand high enough to reach the piece's edge at the grade, so it starts
    // climbing in time (laid forward alone it hugged low ground and ended metres under the lip). Where that would
    // need more fill than the rock holds, the fill check below refuses the route.
    const stepD = new Float64Array(m)
    for (let a = 1; a < m; a++) {
      let d: number = T.step
      for (const o of T.routeWheel ? [-T.lip, w[a] / 2 - T.lip, w[a] - T.lip] : [w[a] / 2 - T.lip]) {
        d = Math.min(d, Math.hypot(px[a] + nx[a] * o - px[a - 1] - nx[a - 1] * o, pz[a] + nz[a] * o - pz[a - 1] - nz[a - 1] * o))
      }
      stepD[a] = d
    }
    let need = ground[m - 1] - T.routeNotch
    for (let a = m - 1; a >= 0; a--) {
      fl[a] = Math.max(fl[a], need)
      if (a > 0) need -= T.routeFloor * stepD[a]
    }
    if (ground[m - 1] - fl[m - 1] > T.routeNotch + 0.5) { fail('route.grade'); missAt('floor'); return null }
    // Under the lip: on into the piece, toward its middle, as a ramp cut through the lip until it meets the alp.
    if (fl[m - 1] < ground[m - 1] - 0.3) {
      let cxp = 0, czp = 0
      for (let q = 0; q < goal.xs.length; q++) { cxp += wrapD(goal.xs[q] - px[m - 1]); czp += wrapD(goal.zs[q] - pz[m - 1]) }
      let tx = px[m - 1] - px[m - 2], tz = pz[m - 1] - pz[m - 2]
      const tl = Math.hypot(tx, tz) || 1, cl = Math.hypot(cxp, czp) || 1
      tx = tx / tl + cxp / cl; tz = tz / tl + czp / cl
      const dl = Math.hypot(tx, tz) || 1
      tx /= dl; tz /= dl
      let ax = -tz, az = tx
      if (ax * nx[m - 1] + az * nz[m - 1] < 0) { ax = -ax; az = -az }
      const ext: number[] = []
      let f = fl[m - 1], x = px[m - 1], z = pz[m - 1]
      for (let k = 0; f < height(x, z) - 0.3; k++) {
        if (k * T.step > 80) { fail('route.notch'); missAt('floor'); return null }
        x += tx * T.step; z += tz * T.step; f += T.routeFloor * T.step
        const kk = cellOf(x, z)
        if (options.protect?.[kk] || options.water?.[kk] || kept(x, z, 0)) { fail('route.notch'); missAt('floor'); return null }
        ext.push(x, z, Math.min(f, height(x, z)))
      }
      const wl = w[m - 1]
      const nx2 = new Float64Array(m + ext.length / 3), nz2 = new Float64Array(nx2.length), w2 = new Float64Array(nx2.length)
      const fl2 = new Float64Array(nx2.length), gr2 = new Float64Array(nx2.length)
      nx2.set(nx); nz2.set(nz); w2.set(w); fl2.set(fl); gr2.set(ground)
      for (let e = 0; e < ext.length / 3; e++) {
        px.push(ext[3 * e]); pz.push(ext[3 * e + 1])
        nx2[m + e] = ax; nz2[m + e] = az; w2[m + e] = wl; fl2[m + e] = ext[3 * e + 2]; gr2[m + e] = height(ext[3 * e], ext[3 * e + 1])
      }
      const laid = lay(px, pz, nx2, nz2, w2, fl2, gr2)
      if (!laid) missAt('floor')
      return laid
    }
    const laid = lay(px, pz, nx, nz, w, fl, ground)
    if (!laid) missAt('floor')
    return laid
  }

  /** A routed line's points and tread shape, after the fill and cut checks; its bites seeded by its start. */
  function lay(px: number[], pz: number[], nx: Float64Array, nz: Float64Array, w: Float64Array, fl: Float64Array, ground: Float64Array): { pts: number[]; shape: number[]; end: 'landing' | 'join' } | null {
    const m = px.length
    let rng = (Math.imul(Math.round(px[0] * 7) ^ Math.imul(Math.round(pz[0] * 13), 0x9e3779b1), 0x85ebca6b) ^ options.seed) >>> 0
    const rand = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng / 4294967296 }
    const pts: number[] = [], shape: number[] = []
    let runEnd = 0, bite = 0
    for (let a = 0; a < m; a++) {
      if (fl[a] - ground[a] > T.maxFill) { fail('route.fill'); return null }
      if (height(px[a] + nx[a] * (w[a] - T.lip), pz[a] + nz[a] * (w[a] - T.lip)) - fl[a] > T.maxCut) { fail('route.cut'); return null }
      const along = a * T.step
      if (along >= runEnd) {
        runEnd = along + T.biteRun * (1 + 1.3 * rand())
        bite = rand() < T.biteShare ? T.biteMin + (T.biteMax - T.biteMin) * rand() : 0
      }
      pts.push(px[a], pz[a], fl[a], w[a] / 2)
      shape.push(nx[a], nz[a], w[a] / 2 + bite * T.biteShift, Math.max(0.5, w[a] / 2 - bite * (1 - T.biteShift)), 0)
    }
    return { pts, shape, end: 'join' }
  }

  /** Trace a climb from `s` along the face on `side`; points as x, z, floor, half width. */
  function climb(s: Start, side: number): { pts: number[]; shape: number[]; end: 'landing' | 'join' } | null {
    const pts: number[] = []
    // Per point: uphill unit (x, z), inner and outer half widths, cross tilt.
    const shape: number[] = []
    // The bites' runs, from a generator seeded by the start so the same ground gives the same edge.
    let rng = (Math.imul(Math.round(s.x * 7) ^ Math.imul(Math.round(s.z * 13), 0x9e3779b1), 0x85ebca6b) ^ options.seed ^ (side > 0 ? 0x27d4eb2f : 0x165667b1)) >>> 0
    const rand = () => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng / 4294967296 }
    let runEnd = 0, bite = 0
    let x = s.x, z = s.z, floor = s.y, px = 0, pz = 0, along = 0
    // Walk uphill from the start to the foot of the face, on reachable ground.
    // Walk along the local fall, or the massif's 80 m fall where the ground is level (a flat alp: dividing by
    // its zero gradient turned every later step into NaN and the trace ran its full length without ending).
    for (let k = 0; k < 20; k++) {
      const gr = gradient(x, z)
      if (gr.s >= T.minFace * 0.7) break
      const local = gr.s > 0.05
      // Stop on the last reached point: stepping first and checking after began traces on ground the pad never
      // reaches, and their landings were undone as unreached however well the tread was cut.
      const nx = x + (local ? gr.x / gr.s : s.ux) * T.step, nz = z + (local ? gr.z / gr.s : s.uz) * T.step
      if (!reach[cellOf(nx, nz)]) break
      x = nx; z = nz
      floor = height(x, z)
    }
    const y0 = floor
    for (; along <= T.maxLength; along += T.step) {
      const wob = pperlin((x + half) / size * 24, (z + half) / size * 24, noiseSeed, 24, 24)
      const w = T.minWidth + (T.maxWidth - T.minWidth) * (0.5 + 0.5 * wob)
      const grade = T.minGrade + (T.maxGrade - T.minGrade) * (0.5 + 0.5 * pperlin((x + half) / size * 12, (z + half) / size * 12, noiseSeed + 1, 12, 12))
      const gr = gradient(x, z)
      const ground = height(x, z)
      // Joined a tread at our level (gentle ground at the floor, not where we started, not yet reached).
      // (Gentle means under the same slope that otherwise ends a trace as flat: a tread's lip between the two
      // used to end every climb that topped out onto it.)
      if (along > 24 && gr.s < T.minFace * 0.5 && Math.abs(ground - floor) < 1.5 && floor - y0 >= 3 && !reach[cellOf(x, z)] && piece[cellOf(x, z)] >= 0) {
        const u = shape.length ? [shape[shape.length - 5], shape[shape.length - 4]] : [1, 0]
        pts.push(x, z, floor, w / 2); shape.push(u[0], u[1], w / 2, w / 2, 0)
        return { pts, shape, end: 'join' }
      }
      // Level ground in the first 24 m is the start's own tread or landing (a round's start on the disc a climb
      // below it left): cross it on the massif's fall. Ending there as flat killed every second-round start.
      const level = gr.s < 0.05 && along <= 24
      if (gr.s < 0.05 ? !level : gr.s < T.minFace * 0.5 && along > 8) return fail('flat')
      // Across level ground the floor is the ground: it is drivable as it lies, and a floor rising at the grade
      // over it stood 2 m in the air by 10 m and ended the climb.
      if (level) floor = ground
      if (gr.s > T.maxFace) return fail('sheer')
      if (kept(x, z, w)) return fail('kept')
      const k = cellOf(x, z)
      if (options.protect?.[k] || options.water?.[k]) return fail('protect')
      const c = carvedFloor[k]
      if (c === c && Math.abs(c - floor) > 1) return fail('crossed')
      const ux = level ? s.ux : gr.x / gr.s, uz = level ? s.uz : gr.z / gr.s
      // Joined a piece beside the tread: the ground at its inner edge is the piece, level with the floor, so the
      // tread opens sideways onto it. Met head on instead, the floor overshot the alp's lip and the cut square to
      // the heading left a trench and a kerb between them (the test massif's alp, every climb undone).
      if (along > 24 && floor - y0 >= 3) {
        const ix = x + ux * (w - T.lip), iz = z + uz * (w - T.lip), ki = cellOf(ix, iz)
        if (piece[ki] >= 0 && !reach[ki] && Math.abs(height(ix, iz) - floor) < 1 && gradient(ix, iz).s < T.minFace * 0.5) {
          let nx = -pz, nz = px
          if (nx * ux + nz * uz < 0) { nx = -nx; nz = -nz }
          pts.push(x, z, floor, w / 2); shape.push(nx, nz, w / 2, w / 2, 0)
          return { pts, shape, end: 'join' }
        }
        gradient(x, z) // gr is the shared result: restore it for the checks below
      }
      // Inner edge cut depth: the tread lies inward of the contour but for its lip.
      if (height(x + ux * (w - T.lip), z + uz * (w - T.lip)) - floor > T.maxCut) return fail('deepCut')
      // The floor in the air: more than maxFill over the ground at the line (the trace lost its contour). Ground
      // falling away past the lip is the riser below on a stepped face, and the carve fills at most maxFill there.
      if (floor - ground > T.maxFill) return fail('dip')
      if (along >= runEnd) {
        runEnd = along + T.biteRun * (1 + 1.3 * rand())
        bite = rand() < T.biteShare ? T.biteMin + (T.biteMax - T.biteMin) * rand() : 0
      }
      const cross = T.crossDip * pperlin((x + half) / size * 10, (z + half) / size * 10, noiseSeed + 2, 10, 10)
      pts.push(x, z, floor, w / 2)
      shape.push(ux, uz, w / 2 + bite * T.biteShift, Math.max(0.5, w / 2 - bite * (1 - T.biteShift)), cross)
      // A landing on a hard bed's top, once it has climbed enough.
      // Past the piece's top: it has missed it.
      if (floor > goalTop + 6) return fail('over')
      if (T.landings && floor - y0 >= T.minRise && options.bedPhase) {
        const ph = options.bedPhase(x, z, floor)
        if (ph <= T.landTop && ph >= T.landTop - T.landBand && landingFits(x, z, floor)) {
          pts.push(x + ux * T.landing * 0.5, z + uz * T.landing * 0.5, floor, T.landing)
          shape.push(ux, uz, T.landing, T.landing, 0)
          return { pts, shape, end: 'landing' }
        }
      }
      // Along the contour on our side, turned uphill to climb at `grade`.
      let tx = -uz * side, tz = ux * side
      if (along > 0 && tx * px + tz * pz < 0) { tx = -tx; tz = -tz }
      const sin = level ? 0.95 : Math.min(0.95, grade / gr.s), cos = Math.sqrt(1 - sin * sin)
      let dx = tx * cos + ux * sin, dz = tz * cos + uz * sin
      const dl = Math.hypot(dx, dz) || 1
      dx /= dl; dz /= dl
      // Steer at most the sharpest turn per step, rather than ending the climb: on a gentle face (slope 0.25 to
      // 0.4) the heading is mostly uphill and swings with every wrinkle of the gradient, and those ended 86 of
      // 159 high climbs on 349433 look B as 'turn'. The cut and fill checks still judge where the line goes.
      if (along > 0 && dx * px + dz * pz < T.turnCos) {
        const turn = Math.acos(T.turnCos) * (px * dz - pz * dx < 0 ? -1 : 1)
        const c = Math.cos(turn), sn = Math.sin(turn)
        dx = px * c - pz * sn; dz = px * sn + pz * c
        why.steered = (why.steered ?? 0) + 1
      }
      // The tread's cross-profile lies square to where it heads, on the uphill side: profiled along the fall
      // line instead, a climb turning up a face's easing top stood its own inner wall across its way (the test
      // massif's climbs all reached the alp and none could be driven onto it).
      let nx = -dz, nz = dx
      if (nx * ux + nz * uz < 0) { nx = -nx; nz = -nz }
      shape[shape.length - 5] = nx; shape[shape.length - 4] = nz
      px = dx; pz = dz
      const ox = x, oz = z, oFloor = floor
      x += dx * T.step; z += dz * T.step
      floor += grade * T.step
      // Pull back onto the floor's contour (one bounded Newton step).
      const g2 = gradient(x, z)
      if (g2.s > 0.05) {
        let pull = (height(x, z) - floor) / g2.s
        pull = pull > 1.5 ? 1.5 : pull < -1.5 ? -1.5 : pull
        x -= g2.x / g2.s * pull; z -= g2.z / g2.s * pull
      }
      // The floor rises by the grade over the ground the step really covered: the pull shortens a step by up to
      // 1.5 m, and a floor raised by the full step then climbed at up to 0.32, past the Buggy's 0.249, so the
      // flood stopped a few points up the tread and the landing was undone as unreached.
      // ...and over the step of the floor's middle: it lies about half the width inside the contour, and round a
      // horn (a cone, contours 30 m across) that inner line is a fifth shorter, so a floor graded on the trace
      // climbed at 0.29 in the middle and the flood never got along it.
      const off = Math.max(0, w / 2 - T.lip)
      const g3 = gradient(x, z)
      const nux = g3.s > 0.05 ? g3.x / g3.s : ux, nuz = g3.s > 0.05 ? g3.z / g3.s : uz
      const mid = Math.hypot(x + nux * off - ox - ux * off, z + nuz * off - oz - uz * off)
      floor = oFloor + grade * Math.min(T.step, Math.hypot(x - ox, z - oz), mid)
    }
    return fail('long')
  }

  /** Room for a landing at (x, z): its disc clear of reserved ground and not cut deeper than maxCut. */
  function landingFits(x: number, z: number, floor: number): boolean {
    for (let a = 0; a < 12; a++) {
      const ang = a / 12 * Math.PI * 2
      const qx = x + Math.cos(ang) * T.landing, qz = z + Math.sin(ang) * T.landing
      const k = cellOf(qx, qz)
      if (options.protect?.[k] || options.water?.[k] || kept(qx, qz, 0)) return false
      if (height(qx, qz) - floor > T.maxCut) return false
    }
    return true
  }

  type Done = { cells: number[]; before: number[] }
  /**
   * Cut the line. Each vertex takes the profile of its nearest centreline point: that point's floor inside
   * its half width, its cut step beyond. (The lowest of every point in reach would turn the climb into
   * steps, since a vertex sits within reach of points whose floors differ along the grade.) Ground below
   * the floor is filled only inside the floor and only up to maxFill: the outer rock is left to break away.
   */
  /**
   * Cut the tread as a swept profile: each point's cross-section covers a strip square to the line, out to a
   * little past halfway to its neighbours, and every cell takes the lowest cut any strip asks of it (the union
   * of what is dug out), or, where none cuts, the lowest floor any strip would fill it to. Each cell used to take
   * the shape of its nearest point on the trace, the tread's outer edge: through a bend and wherever the line
   * passed near itself, cells in the middle of the tread fell to a point whose cross-section put them on the
   * wall or past the lip, and the flood found steps of 3 to 6 m in a level tread (#820, look B 349433).
   */
  function carve(pts: number[], shape: number[]): Done | null {
    const count = pts.length / 4
    let r = 0
    for (let k = 0; k < count; k++) r = Math.max(r, shape[5 * k + 2] + shape[5 * k + 3])
    r += T.maxCut / T.wall + cell
    const cut = new Map<number, number>(), cutFloor = new Set<number>(), fillTo = new Map<number, number>()
    for (let p = 0; p < count; p++) {
      const x = pts[4 * p], z = pts[4 * p + 1], floor = pts[4 * p + 2]
      const ux = shape[5 * p], uz = shape[5 * p + 1], hin = shape[5 * p + 2], hout = shape[5 * p + 3], cross = shape[5 * p + 4]
      const a = Math.max(0, p - 1), b = Math.min(count - 1, p + 1)
      let tx = wrapD(pts[4 * b] - pts[4 * a]), tz = wrapD(pts[4 * b + 1] - pts[4 * a + 1])
      const tl = Math.hypot(tx, tz) || 1
      tx /= tl; tz /= tl
      // Half the spacing to the neighbours, with room for the spread on the outside of a bend.
      const reachAlong = 0.75 * Math.max(T.step, tl / Math.max(1, b - a)) + cell * 0.5
      const shift = Math.max(0, pts[4 * p + 3] - T.lip)
      const i0 = Math.floor((x - r + half) / cell), i1 = Math.ceil((x + r + half) / cell)
      const j0 = Math.floor((z - r + half) / cell), j1 = Math.ceil((z + r + half) / cell)
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const dx = wrapD(i * cell - half - x), dz = wrapD(j * cell - half - z)
        const along = dx * tx + dz * tz
        if (Math.abs(along) > reachAlong) continue
        // Offset across the line, positive into the hill, from the tread's centre.
        const lat = dx * ux + dz * uz - shift
        if (lat > r || -lat > r) continue
        const k = idx(i, j)
        let y: number, onFloor = false
        if (lat >= 0 ? lat <= hin : -lat <= hout) { y = floor + lat * cross; onFloor = true }
        else if (lat > 0) y = floor + hin * cross + (lat - hin) * T.wall // the inner step
        else y = floor - hout * cross // beyond the broken outer edge: only trimmed to the floor's level
        const c = cut.get(k)
        if (c === undefined || y < c || (y === c && onFloor)) {
          cut.set(k, y)
          if (onFloor) cutFloor.add(k); else cutFloor.delete(k)
        }
        if (onFloor) { const f = fillTo.get(k); if (f === undefined || y < f) fillTo.set(k, y) }
      }
    }
    const done: Done = { cells: [], before: [] }
    for (const [k, c] of cut) {
      const h = heights[k]
      let next = h, inFloor = false
      if (c < h) { next = c; inFloor = cutFloor.has(k) }
      else {
        const f = fillTo.get(k)
        if (f !== undefined && f > h && f - h <= T.maxFill) { next = f; inFloor = true }
      }
      // Never lower ground a vehicle already reaches (it is gentle already: leave it as it is), nor cut
      // reserved ground. The floor's cross tilt used to undo whole traverses for a few centimetres on the alp.
      if (reach[k] && next < h) continue
      if (next === h) continue
      if (options.protect?.[k]) { undo(done); return null }
      done.cells.push(k); done.before.push(h)
      heights[k] = next
      if (inFloor) carvedFloor[k] = next
    }
    return done
  }

  function undo(done: Done): void {
    for (let q = done.cells.length - 1; q >= 0; q--) { heights[done.cells[q]] = done.before[q]; carvedFloor[done.cells[q]] = NaN }
  }
}
