/**
 * Where a world's rock bricks go (#762, stage S3a).
 *
 * A rock brick is a 32 m square column of the world, meshed from a signed field (brickField.ts)
 * so a cliff can carry what a height grid cannot: proud slabs, recessed joints and lips that
 * overhang. Bricks touch only cliffs. A grid cell takes part when it is steeper than the
 * terrain's cliff threshold, clear of every road and clear of water; every other cell keeps the
 * height grid exactly, so drivable ground, roads and shores are the ground they always were.
 *
 * The rock's share at a grid node (`nodeWeight`) is 1 on cliff at least TAPER metres from any
 * cell that does not take part, and falls smoothly to 0 at such a cell's edge. A node that
 * touches a non-cliff cell weighs exactly 0, so the field inside a non-cliff cell is exactly the
 * height grid's half-space.
 *
 * Not every steep cell gets one. A brick qualifies only where the cliff is sheer (SHEER_NY) over
 * a real share of it and rises at least MIN_WALL_HEIGHT within it, and a world keeps at most
 * `brickCap(size)` of them, ranked by prominence near where players go: tall sheer walls close to
 * the launch pad and the valley floor first. Rock tapers to nothing at the edge of a brick that was
 * not chosen, so a wall's bricks end cleanly where the cap ends them.
 *
 * Enabled only on Sierra worlds stamped with Alpine revision 1 or later: bricks change collision,
 * so a saved world keeps the ground its players stand on.
 *
 * Pure TypeScript: no three.js, no Rapier, no DOM. Deterministic (see ../noise.ts).
 */
import type { TerrainData } from '../generate'
import { SEA_LEVEL } from '../generate'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../roadConstants'
import { isSierra } from '../sierraBasin'
import { alpineRevision } from '../settings'

/** Side of a brick in metres. Divides every tile size (1, 2 and 4 km) and every voxel size. */
export const BRICK_SIZE = 32
/** Steeper than this (a face normal's y below it, about 42 degrees) is cliff. As mesh.ts CLIFF_FLIP_NY. */
export const CLIFF_NY = 0.74
/** Road clearance from a centreline, as mesh.ts CLIFF_ROAD_CLEAR: flat half, shoulder and 2 m. */
export const ROAD_CLEAR = ROAD_FLAT_HALF + ROAD_SHOULDER + 2
/** A cell whose lowest corner is less than this above the sea takes no part. */
export const WATER_CLEAR = 3
/** Metres over which the rock's share rises from 0 at a non-cliff cell's edge to 1. */
export const TAPER = 10
/** Grid cells of context a brick patch carries round its brick (weight search, gradient, lattice pad). */
export const PATCH_APRON = 6
/** Sheer: a face normal's y below this, about 60 degrees. A brick needs SHEER_SHARE of its cells sheer. */
export const SHEER_NY = 0.5
export const SHEER_SHARE = 0.25
/** A brick's sheer cells must rise at least this far within it, metres: a wall, not a bank. */
export const MIN_WALL_HEIGHT = 40
/** Prominence halves at this distance, metres, from where players go (the pads and the valley floor). */
export const PROMINENCE_REACH = 300
/** Valley floor: a cell at least this flat (a face normal's y) and below this height over the sea. */
export const FLOOR_NY = 0.9
export const FLOOR_HEIGHT = 80

/** Most bricks a world keeps: 96 on a 2 km tile, by area, at most 192. */
export function brickCap(size: number): number {
  return Math.min(192, Math.round(96 * (size / 2048) ** 2))
}

/** True on worlds that build rock bricks: Sierra, stamped at creation with Alpine revision 1 or later. */
export function rockBricksEnabled(data: Pick<TerrainData, 'settings'>): boolean {
  return isSierra(data) && alpineRevision(data.settings) >= 1
}

/**
 * One brick: its index on the world's brick lattice, its world origin (the corner at minimum x
 * and z, inside the tile) and the vertical span of the ground it covers.
 */
export interface BrickPlacement {
  bx: number
  bz: number
  x0: number
  z0: number
  /** Grid cells of cliff inside the brick. */
  cliffCells: number
  /** Lowest and highest grid height over the brick and one cell round it, metres. */
  yMin: number
  yMax: number
  /** Rise of its sheer cells, metres. */
  wall: number
  /** Ranking score: wall height times sheer share, fading with distance from where players go. */
  prominence: number
}

export interface BrickLayout {
  /** Chosen bricks, in a fixed order (z rows, then x). */
  bricks: BrickPlacement[]
  /** Bricks that qualified before the cap. */
  candidates: number
  /** Milliseconds spent laying them out. */
  ms: number
}

/**
 * The world's grid seen from a window around a brick: heights and road distance at
 * `n` x `n` nodes from (x0, z0), `cell` apart, read through the tile's wrap.
 * This is all a worker needs to build the brick, a few kilobytes.
 */
export interface BrickPatch {
  seed: number
  /** Tile side in metres (the world wraps every `size`). */
  size: number
  cell: number
  n: number
  /** World position of node 0, 0. */
  x0: number
  z0: number
  heights: Float32Array
  roadDist: Float32Array
  /** The brick this patch serves: its world origin. */
  brickX0: number
  brickZ0: number
  /**
   * Which of the 3 x 3 bricks round it (row major in z, the brick itself at 4) were chosen. Cells
   * in a brick that was not chosen take no part, so rock tapers out at its edge.
   */
  chosen: Uint8Array
}

/** Read a periodic grid at node (ix, iz) of any image of the tile. */
function wrapIndex(i: number, period: number): number {
  return ((i % period) + period) % period
}

/**
 * Whether each cell of an `n` x `n` node window is cliff that bricks may move: steep, clear of
 * roads and dry. Cells are (n - 1) x (n - 1), row major in z.
 */
export function cliffCells(heights: Float32Array, roadDist: Float32Array, n: number, cell: number, patchChosen?: Uint8Array): Uint8Array {
  const m = n - 1
  const out = new Uint8Array(m * m)
  const per = Math.round(BRICK_SIZE / cell)
  // Steeper than CLIFF_NY: 1 / (1 + |grad|^2) < CLIFF_NY^2.
  const limit = 1 / (CLIFF_NY * CLIFF_NY) - 1
  for (let iz = 0; iz < m; iz++) {
    for (let ix = 0; ix < m; ix++) {
      if (patchChosen) {
        // Patch cell (ix, iz) lies in brick (bx, bz) of the 3 x 3 round the patch's own brick.
        const bx = Math.floor((ix - PATCH_APRON) / per) + 1, bz = Math.floor((iz - PATCH_APRON) / per) + 1
        if (bx < 0 || bx > 2 || bz < 0 || bz > 2 || !patchChosen[bz * 3 + bx]) continue
      }
      const a = iz * n + ix, b = a + 1, c = a + n, d = c + 1
      const h00 = heights[a], h10 = heights[b], h01 = heights[c], h11 = heights[d]
      const low = Math.min(h00, h10, h01, h11)
      if (low < SEA_LEVEL + WATER_CLEAR) continue
      if (Math.min(roadDist[a], roadDist[b], roadDist[c], roadDist[d]) < ROAD_CLEAR) continue
      // The steeper of the cell's two collider triangles (Rapier's anti-diagonal split).
      const gx1 = (h10 - h00) / cell, gz1 = (h01 - h00) / cell
      const gx2 = (h11 - h01) / cell, gz2 = (h11 - h10) / cell
      const g1 = gx1 * gx1 + gz1 * gz1, g2 = gx2 * gx2 + gz2 * gz2
      // Both triangles must be cliff: a cell half on a ledge is a ledge a wheel can stand on.
      if (g1 > limit && g2 > limit) out[iz * m + ix] = 1
    }
  }
  return out
}

/**
 * The rock's share at every node of a window, from its cliff cells: 0 at any node touching a
 * cell that is not cliff, rising smoothly to 1 at TAPER metres from the nearest such cell. Nodes
 * within `reach` cells of the window's edge cannot see far enough and are left at 0.
 */
export function nodeWeights(cliff: Uint8Array, n: number, cell: number): Float32Array {
  const m = n - 1
  const out = new Float32Array(n * n)
  const reach = Math.ceil(TAPER / cell)
  for (let iz = reach; iz < n - reach; iz++) {
    for (let ix = reach; ix < n - reach; ix++) {
      let best = TAPER * TAPER
      for (let cz = iz - reach - 1; cz <= iz + reach; cz++) {
        if (cz < 0 || cz >= m) continue
        const dz = Math.max(0, cz - iz, iz - cz - 1) * cell
        if (dz * dz >= best) continue
        for (let cx = ix - reach - 1; cx <= ix + reach; cx++) {
          if (cx < 0 || cx >= m || cliff[cz * m + cx]) continue
          const dx = Math.max(0, cx - ix, ix - cx - 1) * cell
          const d2 = dx * dx + dz * dz
          if (d2 < best) best = d2
        }
      }
      const t = Math.sqrt(best) / TAPER
      out[iz * n + ix] = t * t * (3 - 2 * t)
    }
  }
  return out
}

/**
 * Copy the grid round one brick into a patch: brick plus PATCH_APRON cells each side, wrapped.
 * `chosen` says which bricks were chosen (layout's `isChosen`); every brick when absent.
 */
export function brickPatch(data: TerrainData, brick: Pick<BrickPlacement, 'x0' | 'z0'>,
  chosen: (bx: number, bz: number) => boolean = () => true): BrickPatch {
  const cell = data.cell, half = data.size / 2, period = data.resolution - 1
  const perBrick = Math.round(BRICK_SIZE / cell)
  const n = perBrick + 1 + 2 * PATCH_APRON
  const ix0 = Math.round((brick.x0 + half) / cell) - PATCH_APRON
  const iz0 = Math.round((brick.z0 + half) / cell) - PATCH_APRON
  const heights = new Float32Array(n * n), roadDist = new Float32Array(n * n)
  const row = data.resolution
  for (let j = 0; j < n; j++) {
    const gz = wrapIndex(iz0 + j, period)
    for (let i = 0; i < n; i++) {
      const gx = wrapIndex(ix0 + i, period)
      heights[j * n + i] = data.heights[gz * row + gx]
      roadDist[j * n + i] = data.roadDist[gz * row + gx]
    }
  }
  const count = Math.round(data.size / BRICK_SIZE)
  const bx = Math.round((brick.x0 + half) / BRICK_SIZE), bz = Math.round((brick.z0 + half) / BRICK_SIZE)
  const mask = new Uint8Array(9)
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) mask[(j + 1) * 3 + i + 1] = chosen(wrapIndex(bx + i, count), wrapIndex(bz + j, count)) ? 1 : 0
  }
  return {
    seed: data.seed, size: data.size, cell, n,
    x0: brick.x0 - PATCH_APRON * cell, z0: brick.z0 - PATCH_APRON * cell,
    heights, roadDist, brickX0: brick.x0, brickZ0: brick.z0, chosen: mask,
  }
}

/**
 * The world's bricks: those that qualify (sheer share and wall height), ranked by prominence and
 * cut to `brickCap`, then any whose rock tapers away to nothing next to unchosen neighbours
 * dropped. Empty where rock bricks are not enabled.
 */
export function layoutBricks(data: TerrainData): BrickLayout & { isChosen(bx: number, bz: number): boolean } {
  const start = performance.now()
  const none = { bricks: [], candidates: 0, ms: 0, isChosen: () => false }
  if (!rockBricksEnabled(data)) return { ...none, ms: performance.now() - start }
  const cell = data.cell, half = data.size / 2, row = data.resolution
  const period = row - 1
  const m = row - 1
  const cliff = cliffCells(data.heights, data.roadDist, row, cell)
  const per = Math.round(BRICK_SIZE / cell)
  const count = Math.round(data.size / BRICK_SIZE)
  const sheerLimit = 1 / (SHEER_NY * SHEER_NY) - 1, floorLimit = 1 / (FLOOR_NY * FLOOR_NY) - 1
  const h = data.heights
  // Per brick: sheer cells and their rise, and whether it holds valley floor players drive on.
  const floorBrick = new Uint8Array(count * count)
  const found: BrickPlacement[] = []
  for (let bz = 0; bz < count; bz++) {
    for (let bx = 0; bx < count; bx++) {
      let sheer = 0, cliffCount = 0, lo = Infinity, hi = -Infinity, floorCells = 0
      for (let j = 0; j < per; j++) {
        for (let i = 0; i < per; i++) {
          const cz = bz * per + j, cx = bx * per + i
          const a = cz * row + cx, b = a + 1, c = a + row, d = c + 1
          const g1 = ((h[b] - h[a]) ** 2 + (h[c] - h[a]) ** 2) / (cell * cell)
          const g2 = ((h[d] - h[c]) ** 2 + (h[d] - h[b]) ** 2) / (cell * cell)
          if (g1 < floorLimit && g2 < floorLimit && h[a] > SEA_LEVEL && h[a] < SEA_LEVEL + FLOOR_HEIGHT) floorCells++
          if (!cliff[cz * m + cx]) continue
          cliffCount++
          if (g1 > sheerLimit && g2 > sheerLimit) {
            sheer++
            lo = Math.min(lo, h[a], h[b], h[c], h[d])
            hi = Math.max(hi, h[a], h[b], h[c], h[d])
          }
        }
      }
      if (floorCells >= per) floorBrick[bz * count + bx] = 1
      if (sheer < SHEER_SHARE * per * per || hi - lo < MIN_WALL_HEIGHT) continue
      found.push({ bx, bz, x0: -half + bx * BRICK_SIZE, z0: -half + bz * BRICK_SIZE, cliffCells: cliffCount, yMin: 0, yMax: 0, wall: hi - lo, prominence: (hi - lo) * sheer / (per * per) })
    }
  }
  // Distance, in metres over the brick lattice, from where players go: the pads and the floor.
  const dist = new Float32Array(count * count).fill(Infinity)
  const queue: number[] = []
  const seed = (k: number) => { if (dist[k] !== 0) { dist[k] = 0; queue.push(k) } }
  for (let k = 0; k < floorBrick.length; k++) if (floorBrick[k]) seed(k)
  for (const pad of data.layout.spawns ?? []) {
    seed(wrapIndex(Math.floor((pad.z + half) / BRICK_SIZE), count) * count + wrapIndex(Math.floor((pad.x + half) / BRICK_SIZE), count))
  }
  for (let q = 0; q < queue.length; q++) {
    const k = queue[q], bx = k % count, bz = (k - bx) / count
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nk = wrapIndex(bz + dz, count) * count + wrapIndex(bx + dx, count)
      if (dist[nk] > dist[k] + BRICK_SIZE) { dist[nk] = dist[k] + BRICK_SIZE; queue.push(nk) }
    }
  }
  for (const b of found) {
    const d = dist[b.bz * count + b.bx]
    b.prominence /= 1 + (Number.isFinite(d) ? d / PROMINENCE_REACH : 1e3) ** 2
  }
  // The cap, by prominence; ties go to the lower index so the choice is the same everywhere.
  const ranked = [...found].sort((a, b) => b.prominence - a.prominence || (a.bz * count + a.bx) - (b.bz * count + b.bx))
  const chosen = new Uint8Array(count * count)
  for (const b of ranked.slice(0, brickCap(data.size))) chosen[b.bz * count + b.bx] = 1
  const isChosen = (bx: number, bz: number) => chosen[wrapIndex(bz, count) * count + wrapIndex(bx, count)] === 1
  const bricks: BrickPlacement[] = []
  for (const b of found) {
    if (!chosen[b.bz * count + b.bx]) continue
    const patch = brickPatch(data, b, isChosen)
    const weights = nodeWeights(cliffCells(patch.heights, patch.roadDist, patch.n, cell, patch.chosen), patch.n, cell)
    let any = false
    for (let j = PATCH_APRON; j <= PATCH_APRON + per && !any; j++) {
      for (let i = PATCH_APRON; i <= PATCH_APRON + per; i++) if (weights[j * patch.n + i] > 0) { any = true; break }
    }
    if (!any) continue
    let yMin = Infinity, yMax = -Infinity
    for (let j = -1; j <= per + 1; j++) {
      const gz = wrapIndex(b.bz * per + j, period)
      for (let i = -1; i <= per + 1; i++) {
        const v = h[gz * row + wrapIndex(b.bx * per + i, period)]
        if (v < yMin) yMin = v
        if (v > yMax) yMax = v
      }
    }
    bricks.push({ ...b, yMin, yMax })
  }
  return { bricks, candidates: found.length, ms: performance.now() - start, isChosen }
}
