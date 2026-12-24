/**
 * Granite fissures (#820): walk-in clefts behind the shelves and joint gullies down the hillside.
 * The owner chose both on 23 December 2026 ("A: Joint slots (look only), B: Walk-in clefts (new
 * worlds), C: Joint gullies (new worlds)"); the joint slots are drawn only (goatTrails/JointSlots.ts),
 * these two change the ground.
 *
 * A cleft runs on from the end of a shelf's floor, turned into the hill: a floor 14 m wide that climbs
 * gently into the rock while the hill rises on both sides, steep granite walls about 5 to 24 m high (no deeper than a shelf's own cut),
 * and a round bowl at its end wide enough to turn in. A vehicle that drives in drives out the way it
 * came.
 *
 * A gully is a shallow trough worn down the fall line of an ordinary granite hillside where a joint
 * weathered out: 24 m across, under 2 m deep, sides no steeper than 13 degrees, so it can be crossed
 * anywhere and driven along.
 *
 * The safety rule for both (#820): nothing between 0.35 m and 10 m wide anywhere a wheel can reach.
 * A cleft's floor is 14 m wide (at least 10 m of it level on the 4 m grid) and a gully's trough is about 13 m wide at half its depth; both are cut
 * into the 4 m heightfield, so the collider is exactly the rock that is drawn.
 *
 * They keep clear of what the shelves keep clear of: roads and their shoulders, pads, rivers and
 * their banks, lakes and pools, structures and caves, other shelves' floors and approaches. So no
 * stream or lake ever runs into one; a gully ends on the hillside above them. They are carved on the
 * ground the shelves left, after them and before the forest, and may not leave a step higher than
 * the shelves allow (SHELVES.maxStep) against ground they did not touch.
 *
 * Deterministic across engines: arithmetic, square roots and floor only; no trig. Periodic on the
 * tile. No renderer imports.
 */
import { hash2, subSeed } from '../noise'
import { SHELVES, type GraniteShelf } from './shelves'

/** One fissure's line, every 2 m: x, z, floor height after the carve, half width (m). */
export interface GraniteFissure {
  readonly path: Float32Array
}

export interface FissureResult {
  clefts: GraniteFissure[]
  gullies: GraniteFissure[]
  /** Per grid cell, 1 on a cleft's floor: trees and rocks keep off it. */
  clear: Uint8Array
  /**
   * Per grid cell, what a fissure laid bare, for the dressing (terrain shading, plants, fallen
   * blocks): FISSURE_BED values, 0 where no fissure touched the ground.
   */
  bed: Uint8Array
}

/** Codes in FissureResult.bed. */
export const FISSURE_BED = { none: 0, cleftFloor: 1, cleftWallFoot: 2, gullyBed: 3 } as const
/** A cleft wall's foot, for fallen blocks and scree: up to this far outside the floor, metres. */
const WALL_FOOT = 4

export const FISSURES = {
  /** Share of shelves that get a cleft. */
  cleftShare: 1,
  /** Floor half width (m): 14 m of level floor, so at least 10 m of it lies flat on the 4 m grid. */
  cleftHalf: 7,
  /** Radius of the turning bowl at the cleft's end (m). */
  cleftBowl: 9,
  /** Floor climb into the hill, rise over run: well under the Buggy's tested 0.249. */
  cleftGrade: 0.08,
  /** The steeper floor tried where the hill rises too fast for the gentle one: still under the Buggy's climb. */
  cleftSteepGrade: 0.15,
  /** Wall gradient (about 60 degrees). */
  cleftWall: 1.7,
  /** Length from the mouth (m). */
  cleftMinLength: 24,
  cleftMaxLength: 56,
  /** Least depth at the centre 60 percent of the way in (m): shallower is a trench, not a cleft. */
  cleftMinDepth: 4,
  /** The cleft ends where its floor's centre lies this deep (m); its walls beside may stand higher. */
  cleftMaxCut: 10,
  /** Gully: candidate spacing, share of candidates tried, half width, depth. */
  gullySpacing: 84,
  gullyShare: 0.55,
  gullyHalf: 12,
  /** About 3 m with steep sides and a flat bed reads as a gully; 1.8 m on a smooth bump read as a swale. */
  gullyDepth: 3,
  /** Gullies start on ordinary hillside (these gradients) and end where it flattens below this. */
  gullyMinSlope: 0.35,
  gullyMaxSlope: 0.95,
  gullyEndSlope: 0.22,
  gullyMinLength: 44,
  gullyMaxLength: 130,
  /** Trace step (m). */
  step: 2,
  /** A road's flat, shoulder and margin, from the road's centreline (m): nothing carved inside. */
  roadClear: 16,
} as const

export interface FissureGrid {
  resolution: number
  cell: number
  size: number
  heights: Float32Array
}

export interface FissureOptions {
  seed: number
  shelves: readonly GraniteShelf[]
  /** 1 where a shelf floor or approach (or goat ledge) lies: never lowered. */
  shelfClear?: Uint8Array
  /** True distance to the nearest road centreline, per cell, valid out to at least roadClear + gullyHalf. */
  roadClear?: Float32Array
  /** 1 where nothing may be cut (pads, rivers and banks, lakes, structures, caves). */
  protect?: Uint8Array
  /** 1 on open water. */
  water?: Uint8Array
  keep: readonly { x: number; z: number; radius: number }[]
  timings?: Record<string, number>
}

/** How far behind its mouth a cleft's cut begins (m). */
const MOUTH_BACK = 8
/** Share of a gully's full depth where its treeless floor and bank end (floor about 0.6, plus 1 m of bank). */
const GULLY_FLOOR = 0.45
const wrap = (d: number, size: number) => d - size * Math.round(d / size)
const unit = (h: number) => h / 4294967296
const smooth = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)

/**
 * The shelves' step rule as one pure check: for each changed cell and each 4-neighbour that this carve
 * did not change and that `untouched` says no earlier carve changed, the step there may not exceed
 * `maxStep` unless the ground already had one as high. The same rule as shelves.ts `leavesCliff`.
 */
export function newStepAgainstUntouched(heights: Float32Array, n: number, cells: Int32Array, before: Float32Array,
  untouched: (k: number) => boolean, maxStep: number): boolean {
  const span = n - 1
  const mine = new Set<number>()
  for (let q = 0; q < cells.length; q++) mine.add(cells[q])
  for (let q = 0; q < cells.length; q++) {
    const k = cells[q], i = k % n, j = (k - i) / n
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ii = (((i + di) % span) + span) % span, jj = (((j + dj) % span) + span) % span, kk = jj * n + ii
      if (mine.has(kk) || !untouched(kk)) continue
      const now = Math.abs(heights[k] - heights[kk]), was = Math.abs(before[q] - heights[kk])
      if (now > was + 0.01 && now > maxStep) return true
    }
  }
  return false
}

/** Carve clefts and gullies into `grid` in place. */
export function carveGraniteFissures(grid: FissureGrid, options: FissureOptions): FissureResult {
  const F = FISSURES
  const { resolution: n, cell, size, heights } = grid
  const span = n - 1, half = size / 2
  const start = performance.now()
  const clear = new Uint8Array(n * n)
  const bed = new Uint8Array(n * n)
  const touched = new Uint8Array(n * n)
  const clefts: GraniteFissure[] = [], gullies: GraniteFissure[] = []
  const why: Record<string, number> = {}
  const tally = (k: string) => { why[k] = (why[k] ?? 0) + 1 }

  const index = (i: number, j: number) => (((j % span) + span) % span) * n + ((i % span) + span) % span
  const cellOf = (x: number, z: number) => index(Math.round((x + half) / cell), Math.round((z + half) / cell))
  /** Bilinear height on the grid as it stands. */
  const ground = (x: number, z: number) => {
    const fx = (x + half) / cell, fz = (z + half) / cell
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
    const a = heights[index(i, j)], b = heights[index(i + 1, j)], c = heights[index(i, j + 1)], d = heights[index(i + 1, j + 1)]
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
  }
  const gradient = (x: number, z: number) => {
    const e = cell
    return { x: (ground(x + e, z) - ground(x - e, z)) / (2 * e), z: (ground(x, z + e) - ground(x, z - e)) / (2 * e) }
  }
  const kept = (x: number, z: number, r: number) => {
    for (const k of options.keep) {
      const dx = wrap(x - k.x, size), dz = wrap(z - k.z, size)
      if (dx * dx + dz * dz < (k.radius + r) * (k.radius + r)) return true
    }
    return false
  }
  /** Why the last carve could not change a cell, for the timings' tally. */
  let blockedBy = ''
  /** May a carve change this cell? */
  const free = (k: number, roadGap: number, shelfOk = false) => {
    blockedBy = touched[k] ? 'fissure' : !shelfOk && options.shelfClear?.[k] ? 'shelf' : options.protect?.[k] ? 'protect'
      : options.water?.[k] ? 'water' : options.roadClear && options.roadClear[k] < roadGap ? 'road' : ''
    return !blockedBy
  }

  /**
   * Lower the cells around a line to `target(x, z)` (NaN leaves a cell alone), within `reach` of the
   * box from (x0, z0) to (x1, z1). Returns the change, or undefined (and nothing changed) when a cell
   * it would lower may not be changed.
   */
  const carve = (x0: number, z0: number, x1: number, z1: number, reach: number, roadGap: number, maxCut: number,
    target: (x: number, z: number) => number, shelfOk?: (x: number, z: number) => boolean): { cells: Int32Array; before: Float32Array } | undefined => {
    const i0 = Math.floor((Math.min(x0, x1) - reach + half) / cell), i1 = Math.ceil((Math.max(x0, x1) + reach + half) / cell)
    const j0 = Math.floor((Math.min(z0, z1) - reach + half) / cell), j1 = Math.ceil((Math.max(z0, z1) + reach + half) / cell)
    const cells: number[] = [], before: number[] = [], after: number[] = []
    const seen = new Set<number>()
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = index(i, j)
      if (seen.has(k)) continue
      seen.add(k)
      const t = target(i * cell - half, j * cell - half)
      if (!(t < heights[k] - 0.01)) continue
      if (!free(k, roadGap, shelfOk?.(i * cell - half, j * cell - half))) return undefined
      if (kept(i * cell - half, j * cell - half, 0)) { blockedBy = 'kept'; return undefined }
      if (heights[k] - t > maxCut) { blockedBy = 'deep'; return undefined }
      cells.push(k); before.push(heights[k]); after.push(t)
    }
    for (let q = 0; q < cells.length; q++) heights[cells[q]] = after[q]
    return { cells: Int32Array.from(cells), before: Float32Array.from(before) }
  }
  const undo = (c: { cells: Int32Array; before: Float32Array }) => {
    for (let q = c.cells.length - 1; q >= 0; q--) heights[c.cells[q]] = c.before[q]
  }
  const accept = (c: { cells: Int32Array; before: Float32Array }) => {
    if (newStepAgainstUntouched(heights, n, c.cells, c.before, k => !touched[k], SHELVES.maxStep)) { undo(c); blockedBy = 'step'; return false }
    for (const k of c.cells) touched[k] = 1
    return true
  }

  // 1. Clefts, one at most per shelf. Each runs on from one end of its shelf's floor at the floor's
  // level, turned 20 to 45 degrees into the hill, so the hill rises on both sides as it goes; it
  // ends in its turning bowl where it reaches cleftMaxCut deep. A shelf whose ends give no cleft
  // tries one straight back into the hill from the middle of its floor.
  const cs = subSeed(options.seed, 8205)
  /** Headings into the hill as (along, into) pairs: 30, 45 and 20 degrees, with no trig. */
  const TURNS: readonly [number, number][] = [[0.866, 0.5], [0.7071, 0.7071], [0.9397, 0.342]]
  options.shelves.forEach((shelf, si) => {
    if (unit(hash2(si, 1, cs)) > F.cleftShare) { tally('cleft.share'); return }
    const p = shelf.path, floorEnd = shelf.approachStart
    if (floorEnd < 5) { tally('cleft.short'); return }
    /** Within this shelf's own floor band (its keep-out runs 3 m up its back wall)? */
    const ownShelf = (x: number, z: number) => {
      for (let k = 0; k < floorEnd; k++) {
        const dx = wrap(x - p[4 * k], size), dz = wrap(z - p[4 * k + 1], size), r = p[4 * k + 3] + 4
        if (dx * dx + dz * dz < r * r) return true
      }
      return false
    }
    /** Within another shelf's floor or approach (its keep-out band)? A cleft never lowers those. */
    const otherShelf = (x: number, z: number) => {
      for (let o = 0; o < options.shelves.length; o++) {
        if (o === si) continue
        const q = options.shelves[o].path
        for (let k = 0; k < q.length / 4; k++) {
          const dx = wrap(x - q[4 * k], size), dz = wrap(z - q[4 * k + 1], size), r = q[4 * k + 3] + 4
          if (dx * dx + dz * dz < r * r) return true
        }
      }
      return false
    }
    const higherSide = (x: number, z: number, nx: number, nz: number, d: number) =>
      ground(x + nx * d, z + nz * d) >= ground(x - nx * d, z - nz * d) ? 1 : -1
    const tries: { ox: number; oz: number; ux: number; uz: number; floor: number }[] = []
    // The far end of the floor (index 0), then the end where the approach leaves.
    for (const [e, i] of [[0, 1], [floorEnd - 1, floorEnd - 2]]) {
      let tx = wrap(p[4 * e] - p[4 * i], size), tz = wrap(p[4 * e + 1] - p[4 * i + 1], size)
      const tl = Math.sqrt(tx * tx + tz * tz) || 1
      tx /= tl; tz /= tl
      const side = higherSide(p[4 * e], p[4 * e + 1], -tz, tx, p[4 * e + 3] + 8)
      const nx = -tz * side, nz = tx * side
      const start = (unit(hash2(si, 3 + e, cs)) * TURNS.length) | 0
      for (let q = 0; q < TURNS.length; q++) {
        const [al, into] = TURNS[(start + q) % TURNS.length]
        tries.push({ ox: p[4 * e], oz: p[4 * e + 1], ux: tx * al + nx * into, uz: tz * al + nz * into, floor: p[4 * e + 2] })
      }
    }
    {
      const m = Math.max(1, Math.min(floorEnd - 2, Math.round((floorEnd - 1) / 2)))
      const tx = wrap(p[4 * m + 4] - p[4 * m - 4], size), tz = wrap(p[4 * m + 5] - p[4 * m - 3], size), tl = Math.sqrt(tx * tx + tz * tz) || 1
      const side = higherSide(p[4 * m], p[4 * m + 1], -tz / tl, tx / tl, p[4 * m + 3] + 10)
      const ux = -tz / tl * side, uz = tx / tl * side, hs = p[4 * m + 3]
      tries.push({ ox: p[4 * m] + ux * hs, oz: p[4 * m + 1] + uz * hs, ux, uz, floor: p[4 * m + 2] })
    }
    // Each heading at the gentle grade, then the steeper one where the hill rises fast.
    for (const { ox: cx, oz: cz, ux, uz, floor, grade } of tries.flatMap(t => [{ ...t, grade: F.cleftGrade }, { ...t, grade: F.cleftSteepGrade }])) {
      const floorAt = (a: number) => floor + Math.max(0, a) * grade
      const cutAt = (a: number) => ground(cx + ux * a, cz + uz * a) - floorAt(a)
      // Length: as far as the seed asks, ending where the cut reaches cleftMaxCut.
      let length = F.cleftMinLength + unit(hash2(si, 2, cs)) * (F.cleftMaxLength - F.cleftMinLength)
      for (let a = 0; a <= length; a += F.step) if (cutAt(a) > F.cleftMaxCut) { length = a; break }
      if (length < F.cleftMinLength) { tally('cleft.tooDeep'); continue }
      if (cutAt(length * 0.6) < F.cleftMinDepth) { tally('cleft.shallow'); continue }
      const bowl = F.cleftBowl, bowlAt = length - bowl
      const ex = cx + ux * bowlAt, ez = cz + uz * bowlAt
      /** Floor half width along the axis: the cleft's width, flaring into the bowl. */
      const halfAt = (a: number) => F.cleftHalf + (bowl - F.cleftHalf) * smooth((a - (bowlAt - 2 * bowl)) / bowl)
      /** Along the axis, and how far outside the floor (m); NaN behind the mouth. */
      const shape = (x: number, z: number): [number, number] => {
        const dx = wrap(x - cx, size), dz = wrap(z - cz, size)
        const a = dx * ux + dz * uz
        // From 8 m behind the mouth, so the corner of the shelf's back wall does not pinch the way in.
        if (a < -MOUTH_BACK) return [NaN, NaN]
        if (a <= bowlAt) return [a, Math.max(0, Math.abs(-dx * uz + dz * ux) - halfAt(a))]
        const bx = wrap(x - ex, size), bz = wrap(z - ez, size)
        return [a, Math.max(0, Math.sqrt(bx * bx + bz * bz) - bowl)]
      }
      const target = (x: number, z: number) => {
        const [a, over] = shape(x, z)
        return floorAt(Math.min(a, bowlAt)) + over * F.cleftWall
      }
      // The mouth meets its own shelf at the floor's level, so the shelf's keep-out does not stop
      // it there; it may never lower any shelf below this floor, nor touch another shelf.
      const mouth = (x: number, z: number) => target(x, z) >= floor - 0.01 && (ownShelf(x, z) ||
        (wrap(x - cx, size) * ux + wrap(z - cz, size) * uz < 4 && !otherShelf(x, z)))
      // Reach wide enough that a wall always meets the hill inside the box: a cell the wall would
      // still need cut deeper than the lateral cap means the hill beside is too high, and it is refused.
      const lateralCap = SHELVES.maxCut
      const reach = bowl + lateralCap / F.cleftWall + 2 * cell
      const c = carve(cx - ux * MOUTH_BACK, cz - uz * MOUTH_BACK, cx + ux * length, cz + uz * length, reach, F.roadClear, lateralCap, target, mouth)
      if (!c) { tally(`cleft.blocked.${blockedBy}`); continue }
      if (!accept(c)) { tally('cleft.step'); continue }
      // The line, every 2 m, and its floor kept clear of trees and rocks.
      const count = Math.floor(length / F.step) + 1
      const path = new Float32Array(count * 4)
      for (let q = 0; q < count; q++) {
        const a = q * F.step
        path[4 * q] = cx + ux * a; path[4 * q + 1] = cz + uz * a; path[4 * q + 2] = floorAt(Math.min(a, bowlAt))
        path[4 * q + 3] = a <= bowlAt ? halfAt(a) : bowl
      }
      for (const k of c.cells) {
        const i = k % n, j = (k - i) / n
        const over = shape(i * cell - half, j * cell - half)[1]
        if (over <= 2) clear[k] = 1
        if (over <= 0.5) bed[k] = FISSURE_BED.cleftFloor
        else if (over <= WALL_FOOT && !bed[k]) bed[k] = FISSURE_BED.cleftWallFoot
      }
      clefts.push({ path })
      tally('cleft.made')
      return
    }
  })

  // 2. Gullies, from jittered sites on ordinary hillside, down the fall line until it flattens.
  const gs = subSeed(options.seed, 8206)
  const sites = Math.max(1, Math.floor(size / F.gullySpacing))
  const roadGap = F.roadClear + F.gullyHalf
  for (let sj = 0; sj < sites; sj++) for (let sk = 0; sk < sites; sk++) {
    if (unit(hash2(sj, sk, gs)) > F.gullyShare) continue
    const x0 = -half + (sj + 0.15 + 0.7 * unit(hash2(sj, sk, gs + 1))) * F.gullySpacing
    const z0 = -half + (sk + 0.15 + 0.7 * unit(hash2(sj, sk, gs + 2))) * F.gullySpacing
    let g = gradient(x0, z0), slope = Math.sqrt(g.x * g.x + g.z * g.z)
    if (slope < F.gullyMinSlope || slope > F.gullyMaxSlope) { tally('gully.slope'); continue }
    // Trace down the fall line, turning smoothly; stop where it flattens, or before anything kept.
    const maxLength = F.gullyMinLength + unit(hash2(sj, sk, gs + 3)) * (F.gullyMaxLength - F.gullyMinLength)
    const pts: number[] = []
    let x = x0, z = z0, hx = -g.x / slope, hz = -g.z / slope, blocked = false
    for (let s = 0; s * F.step <= maxLength; s++) {
      if (!clearDisc(x, z)) { blocked = true; break }
      pts.push(x, z)
      g = gradient(x, z); slope = Math.sqrt(g.x * g.x + g.z * g.z)
      if (slope < F.gullyEndSlope) break
      const nx = hx * 0.6 - g.x / slope * 0.4, nz = hz * 0.6 - g.z / slope * 0.4, nl = Math.sqrt(nx * nx + nz * nz) || 1
      hx = nx / nl; hz = nz / nl
      x += hx * F.step; z += hz * F.step
    }
    // A blocked trace keeps what it had, short of the obstacle by a trough's width.
    const back = Math.ceil(F.gullyHalf / F.step)
    if (blocked) pts.length = Math.max(0, pts.length - 2 * back)
    const count = pts.length / 2, length = (count - 1) * F.step
    if (length < F.gullyMinLength) { tally('gully.short'); continue }
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity
    for (let s = 0; s < count; s++) {
      const px = x0 + wrap(pts[2 * s] - x0, size), pz = z0 + wrap(pts[2 * s + 1] - z0, size)
      pts[2 * s] = px; pts[2 * s + 1] = pz
      bx0 = Math.min(bx0, px); bx1 = Math.max(bx1, px); bz0 = Math.min(bz0, pz); bz1 = Math.max(bz1, pz)
    }
    const depthAt = (x: number, z: number) => {
      let best = 0
      for (let s = 1; s < count; s++) {
        const ax = pts[2 * s - 2], az = pts[2 * s - 1], ex = pts[2 * s] - ax, ez = pts[2 * s + 1] - az
        const dx = wrap(x - ax, size), dz = wrap(z - az, size)
        const t = Math.max(0, Math.min(1, (dx * ex + dz * ez) / (ex * ex + ez * ez)))
        const ox = dx - ex * t, oz = dz - ez * t, d2 = (ox * ox + oz * oz) / (F.gullyHalf * F.gullyHalf)
        if (d2 >= 1) continue
        const along = (s - 1 + t) * F.step
        const taper = smooth(along / 14) * smooth((length - along) / 18)
        // A flat bed out to 0.4 of the half width, then steep sides easing into the hillside.
        const bump = 1 - smooth((Math.sqrt(d2) - 0.4) / 0.6)
        if (bump * taper > best) best = bump * taper
      }
      return best * F.gullyDepth
    }
    const target = (x: number, z: number) => {
      const d = depthAt(x, z)
      return d > 0.01 ? heights[cellOf(x, z)] - d : NaN
    }
    const c = carve(bx0, bz0, bx1, bz1, F.gullyHalf + cell, roadGap, F.gullyDepth + 0.1, target)
    if (!c) { tally(`gully.blocked.${blockedBy}`); continue }
    if (!accept(c)) { tally('gully.step'); continue }
    const path = new Float32Array(count * 4)
    for (let s = 0; s < count; s++) {
      path[4 * s] = pts[2 * s]; path[4 * s + 1] = pts[2 * s + 1]
      path[4 * s + 2] = ground(pts[2 * s], pts[2 * s + 1]); path[4 * s + 3] = F.gullyHalf
    }
    // The floor and a metre of bank keep no trees or rocks: a gully floor is scoured rock and gravel,
    // and a gully under canopy is invisible to a player (coordinator, 23 December 2026). The floor is
    // where the trough is at least GULLY_FLOOR of its depth; 1 m of bank beyond takes it to about 0.45.
    for (const k of c.cells) {
      const i = k % n, j = (k - i) / n
      const d = depthAt(i * cell - half, j * cell - half)
      if (d >= GULLY_FLOOR * F.gullyDepth) clear[k] = 1
      if (d >= 0.7 * F.gullyDepth && !bed[k]) bed[k] = FISSURE_BED.gullyBed
    }
    gullies.push({ path })
    tally('gully.made')
  }

  /** Is the disc a gully's trough would cover free to carve? */
  function clearDisc(x: number, z: number): boolean {
    if (kept(x, z, F.gullyHalf)) return false
    const r = F.gullyHalf + cell
    for (let dz = -r; dz <= r; dz += cell) for (let dx = -r; dx <= r; dx += cell) {
      if (dx * dx + dz * dz > r * r) continue
      if (!free(cellOf(x + dx, z + dz), roadGap)) return false
    }
    return true
  }

  for (let j = 0; j < n; j++) { heights[j * n + span] = heights[j * n]; clear[j * n + span] = clear[j * n]; bed[j * n + span] = bed[j * n] }
  for (let i = 0; i < n; i++) { heights[span * n + i] = heights[i]; clear[span * n + i] = clear[i]; bed[span * n + i] = bed[i] }
  if (options.timings) {
    options.timings['alpineFissures.carve'] = performance.now() - start
    for (const [k, v] of Object.entries(why)) options.timings[`alpineFissures.why.${k}`] = v
  }
  return { clefts, gullies, clear, bed }
}
