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
 * Enabled only on Sierra worlds stamped with Alpine revision 1 or later: bricks change collision,
 * so a saved world keeps the ground its players stand on.
 *
 * Pure TypeScript: no three.js, no Rapier, no DOM. Deterministic (see ../noise.ts).
 */
import type { TerrainData } from '../generate'
import { SEA_LEVEL } from '../generate'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../roadConstants'
import { isSierra } from '../sierraBasin'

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

/**
 * True on worlds that build rock bricks: Sierra, stamped at creation with Alpine revision 1 or
 * later. TODO(#762): use `alpineRevision(settings)` from settings.ts once feature/762-elevation
 * lands; this reads the same world setting.
 */
export function rockBricksEnabled(data: Pick<TerrainData, 'settings'>): boolean {
  const revision = Number((data.settings as { alpineRevision?: number }).alpineRevision ?? 0)
  return isSierra(data) && revision >= 1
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
}

export interface BrickLayout {
  bricks: BrickPlacement[]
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
}

/** Read a periodic grid at node (ix, iz) of any image of the tile. */
function wrapIndex(i: number, period: number): number {
  return ((i % period) + period) % period
}

/**
 * Whether each cell of an `n` x `n` node window is cliff that bricks may move: steep, clear of
 * roads and dry. Cells are (n - 1) x (n - 1), row major in z.
 */
export function cliffCells(heights: Float32Array, roadDist: Float32Array, n: number, cell: number): Uint8Array {
  const m = n - 1
  const out = new Uint8Array(m * m)
  // Steeper than CLIFF_NY: 1 / (1 + |grad|^2) < CLIFF_NY^2.
  const limit = 1 / (CLIFF_NY * CLIFF_NY) - 1
  for (let iz = 0; iz < m; iz++) {
    for (let ix = 0; ix < m; ix++) {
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

/** Copy the grid round one brick into a patch: brick plus PATCH_APRON cells each side, wrapped. */
export function brickPatch(data: TerrainData, brick: Pick<BrickPlacement, 'x0' | 'z0'>): BrickPatch {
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
  return {
    seed: data.seed, size: data.size, cell, n,
    x0: brick.x0 - PATCH_APRON * cell, z0: brick.z0 - PATCH_APRON * cell,
    heights, roadDist, brickX0: brick.x0, brickZ0: brick.z0,
  }
}

/**
 * Every brick on the world that holds cliff the bricks may move, in a fixed order (z rows, then
 * x). Empty where rock bricks are not enabled.
 */
export function layoutBricks(data: TerrainData): BrickLayout {
  const start = performance.now()
  if (!rockBricksEnabled(data)) return { bricks: [], ms: performance.now() - start }
  const cell = data.cell, half = data.size / 2, row = data.resolution
  const period = row - 1
  const cliff = cliffCells(data.heights, data.roadDist, row, cell)
  const m = row - 1
  const perBrick = Math.round(BRICK_SIZE / cell)
  const count = Math.round(data.size / BRICK_SIZE)
  const bricks: BrickPlacement[] = []
  for (let bz = 0; bz < count; bz++) {
    for (let bx = 0; bx < count; bx++) {
      let cliffCount = 0
      for (let j = 0; j < perBrick; j++) {
        for (let i = 0; i < perBrick; i++) cliffCount += cliff[(bz * perBrick + j) * m + bx * perBrick + i]
      }
      if (cliffCount === 0) continue
      // A brick whose cliff cells are all within the taper of ordinary ground has no rock of its
      // own: every node would weigh 0. Test it on the patch the builder will use.
      const x0 = -half + bx * BRICK_SIZE, z0 = -half + bz * BRICK_SIZE
      const patch = brickPatch(data, { x0, z0 })
      const weights = nodeWeights(cliffCells(patch.heights, patch.roadDist, patch.n, cell), patch.n, cell)
      let any = false
      for (let j = PATCH_APRON; j <= PATCH_APRON + perBrick && !any; j++) {
        for (let i = PATCH_APRON; i <= PATCH_APRON + perBrick; i++) if (weights[j * patch.n + i] > 0) { any = true; break }
      }
      if (!any) continue
      let yMin = Infinity, yMax = -Infinity
      for (let j = -1; j <= perBrick + 1; j++) {
        const gz = wrapIndex(bz * perBrick + j, period)
        for (let i = -1; i <= perBrick + 1; i++) {
          const h = data.heights[gz * row + wrapIndex(bx * perBrick + i, period)]
          if (h < yMin) yMin = h
          if (h > yMax) yMax = h
        }
      }
      bricks.push({ bx, bz, x0, z0, cliffCells: cliffCount, yMin, yMax })
    }
  }
  return { bricks, ms: performance.now() - start }
}
