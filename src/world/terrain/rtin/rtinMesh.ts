/**
 * Far terrain as static, error-bounded meshes (#762): RTIN chunks of the height grid.
 *
 * The clipmap's rings sample the 4 m grid every 8 to 64 m far out and shift as the camera moves,
 * so on sheer walls a far silhouette was off by tens of metres and changed as a player drove
 * (measured on Sierra 373048 and 1: worst 58 m at 8 m spacing, 171 m at 64 m). An RTIN (right
 * triangulated irregular network, after Evans, Kirkpatrick and Townsend, as in Mapbox's Martini)
 * keeps every point of the grid within a chosen vertical error and puts its triangles where the
 * ground needs them: a sheer wall keeps 4 m triangles, a lake shore takes 256 m ones. The mesh
 * does not depend on the camera, so a silhouette cannot change as the player moves; a chunk only
 * switches between levels, each within its bound, at a distance where that bound is a pixel or two.
 *
 * The tile is cut into CHUNK_CELLS-cell squares (256 m at 4 m cells); each is meshed on its own at
 * every level in RTIN_LEVELS. Neighbouring chunks can refine their shared edge differently, so each
 * hangs a skirt below its border. Vertices carry the grid's own normal (as the atlas packs it) in
 * `insetFrame` with the atlas's full share, so drawn through the clipmap's material as an inset
 * (clipmapField.ts) a chunk is lit and coloured exactly as the clipmap would light the same ground.
 *
 * Pure TypeScript: no three.js. Runs in a test or a worker.
 */
import type { TerrainData } from '../generate'
import { bicubicElevation } from '../bicubic'

/** Cells a chunk side: a power of two. 64 cells is 256 m at 4 m cells. */
export const CHUNK_CELLS = 64
/** Vertical error bounds of the levels, metres, coarse to fine. */
export const RTIN_LEVELS: readonly number[] = [8, 4, 2, 1]
/** Maximum triangle leg length (in grid cells) on the finest level: 4 cells (16 m at 4 m grid). */
export const MAX_FINEST_CELLS = 4

/** RTIN chunk side in cells preserving a 256 m physical chunk across 4 m (64 cells) and 2 m (128 cells) grids. */
export function chunkCellsFor(cell: number): number {
  return Math.max(CHUNK_CELLS, Math.round((CHUNK_CELLS * 4) / (cell > 0 ? cell : 4)))
}

/** Finest-level max triangle leg in cells preserving a 16 m collar across 4 m (4 cells) and 2 m (8 cells) grids. */
export function maxFinestCellsFor(cell: number): number {
  return Math.max(MAX_FINEST_CELLS, Math.round((MAX_FINEST_CELLS * 4) / (cell > 0 ? cell : 4)))
}
/** `insetFrame.w` for every vertex: the atlas's full share (clipmapField.ts packs share + 2 * ao code). */
const FULL_SHARE = 1 + 2 * 255

/** The levels from the coarsest down to `finest` metres (terrain.rtinFinest): at least the coarsest. */
export function levelsDownTo(finest: number): number[] {
  const kept = RTIN_LEVELS.filter(b => b >= finest)
  return kept.length ? kept : [RTIN_LEVELS[0]]
}

export interface RtinLevel {
  bound: number
  /** Metres from the chunk's corner (x0, 0, z0), xyz. */
  positions: Float32Array
  /** Normal xyz and the atlas share (clipmapField.ts `insetFrame`). */
  frame: Float32Array
  indices: Uint16Array
  triangles: number
}

export interface RtinChunk {
  ci: number
  cj: number
  /** World position of the chunk's corner at minimum x and z, inside the tile. */
  x0: number
  z0: number
  yMin: number
  yMax: number
  /** Chunk steep-wall score in [0, 1] from slope gradients (0 flat valley, 1 steep cliff/wall, #1840). */
  slopeScore: number
  /** Chunk silhouette curvature score in [0, 1] from convex ridge/peak crests (0 flat, 1 sharp skyline, #1840). */
  silhouetteScore: number
  levels: RtinLevel[]
}

export interface RtinBuild {
  chunks: RtinChunk[]
  ms: number
  /** Bytes of vertex and index data over every level of every chunk. */
  bytes: number
}

/**
 * Mesh every chunk of the tile at every level. `levels` lets a profile keep only the bounds it can
 * use (a phone has no use for the finest).
 */
export function buildRtinChunks(data: Pick<TerrainData, 'heights' | 'resolution' | 'cell' | 'size'>, levels: readonly number[] = RTIN_LEVELS,
  /** Cells an inset draws itself ((resolution - 1)^2, terrainInsets.ts insetHoleCells), or null. */
  holes: Uint8Array | null = null): RtinBuild {
  const t0 = performance.now()
  const row = data.resolution, period = row - 1, cell = data.cell, half = data.size / 2
  const h = data.heights
  const at = (i: number, j: number) => h[(((j % period) + period) % period) * row + (((i % period) + period) % period)]
  const targetChunkCells = chunkCellsFor(cell)
  const per = Math.max(1, Math.round(period / targetChunkCells))
  const cells = period / per
  const finestMaxLeg = maxFinestCellsFor(cell)
  const size = cells + 1
  // The triangle hierarchy of one chunk (shared by all: it depends on size alone).
  const numSmallest = (size - 1) * (size - 1) * 2
  const numTri = numSmallest * 2 - 2
  const coords = new Uint16Array(numTri * 4)
  for (let i = 0; i < numTri; i++) {
    let id = i + 2, ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0
    if (id & 1) { bx = by = cx = size - 1 } else { ax = ay = cy = size - 1 }
    while ((id >>= 1) > 1) {
      const mx = (ax + bx) >> 1, my = (ay + by) >> 1
      if (id & 1) { bx = ax; by = ay; ax = cx; ay = cy } else { ax = bx; ay = by; bx = cx; by = cy }
      cx = mx; cy = my
    }
    coords[i * 4] = ax; coords[i * 4 + 1] = ay; coords[i * 4 + 2] = bx; coords[i * 4 + 3] = by
  }
  // Holes (#762): cells a terrain inset (a cave mouth, the shelter) draws itself. A chunk is meshed
  // at the grid's own cells round them and leaves exactly those cells out, so the inset's surface is
  // the only one there: nothing doubles it or shows through it, at any level.
  const holeSum = new Int32Array(size * size)
  let chunkHoles = false
  const holesIn = (x0: number, y0: number, x1: number, y1: number) =>
    holeSum[y1 * size + x1] - holeSum[y0 * size + x1] - holeSum[y1 * size + x0] + holeSum[y0 * size + x0] > 0
  const local = new Float32Array(size * size)
  const weights = new Float32Array(size * size)
  const errors = new Float32Array(size * size)
  const index = new Int32Array(size * size)
  const invCell = 1 / cell
  const inv2Cell = 0.5 * invCell
  const gridScale = (cells / CHUNK_CELLS) * (cells / CHUNK_CELLS)
  const smooth01 = (t: number) => {
    const c = t <= 0 ? 0 : t >= 1 ? 1 : t
    return c * c * (3 - 2 * c)
  }
  const chunks: RtinChunk[] = []
  let bytes = 0
  for (let cj = 0; cj < per; cj++) {
    for (let ci = 0; ci < per; ci++) {
      const gi0 = ci * cells, gj0 = cj * cells
      let yMin = Infinity, yMax = -Infinity
      let maxSlopeW = 0, sumSlopeW = 0
      let maxCrestW = 0, sumCrestW = 0
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const gi = gi0 + x, gj = gj0 + y
        const v = at(gi, gj)
        const k = y * size + x
        local[k] = v
        if (v < yMin) yMin = v
        if (v > yMax) yMax = v
        // Silhouette curvature and slope-gradient weighting (#1352, #1840): scale-invariant across
        // 2 m and 4 m grids, combining 1-cell and 2-cell positive ridge curvature so distant peak
        // skylines and steep walls refine tightly (~2.0x to 3.35x) while flat valleys stay at 1.0x.
        const hL = at(gi - 1, gj), hR = at(gi + 1, gj), hD = at(gi, gj - 1), hU = at(gi, gj + 1)
        const grad = Math.hypot((hR - hL) * inv2Cell, (hU - hD) * inv2Cell)
        const convex1 = Math.max(0, v - 0.25 * (hL + hR + hD + hU)) * invCell
        const convex2 = Math.max(0, v - 0.25 * (at(gi - 2, gj) + at(gi + 2, gj) + at(gi, gj - 2) + at(gi, gj + 2))) * inv2Cell
        const convex = convex1 > convex2 ? convex1 : convex2
        const slopeW = smooth01((grad - 0.35) / (1.05 - 0.35))
        const crestW = smooth01((convex - 0.025) / (0.20 - 0.025))
        const silhouetteW = crestW * (0.35 + 0.65 * slopeW)
        weights[k] = 1 + 1.05 * slopeW + 0.95 * crestW + 0.35 * silhouetteW
        if (slopeW > maxSlopeW) maxSlopeW = slopeW
        sumSlopeW += slopeW
        if (crestW > maxCrestW) maxCrestW = crestW
        sumCrestW += crestW
      }
      // Area-gated chunk scores reject single-cell spikes in flat valleys while preserving real
      // cliffs and skyline ridges across both 4 m (64-cell) and 2 m (128-cell) chunk grids.
      const slopeScore = maxSlopeW * smooth01(sumSlopeW / (16 * gridScale))
      const silhouetteScore = maxCrestW * smooth01(sumCrestW / (10 * gridScale))
      // Summed hole cells over the chunk: holeSum at node (x, y) counts the cells left of and above it.
      chunkHoles = false
      if (holes) {
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
          let v = 0
          if (x > 0 && y > 0) {
            const gi = (gi0 + x - 1) % period, gj = (gj0 + y - 1) % period
            v = holes[gj * period + gi] + holeSum[y * size + x - 1] + holeSum[(y - 1) * size + x] - holeSum[(y - 1) * size + x - 1]
          }
          holeSum[y * size + x] = v
        }
        chunkHoles = holeSum[size * size - 1] > 0
      }
      // The error pass: Martini's hierarchy, with each triangle's exact error (the largest vertical
      // distance of any grid node inside it from its plane) put on its hypotenuse's midpoint, which
      // the two triangles of a diamond share, so they split together and the mesh stays conforming;
      // then raised to the children's. Martini's own midpoint error is not a bound on sheer walls
      // (measured 8.5 to 12 m at an 8 m level on Sierra), this is.
      const numParentTri = numTri - numSmallest
      const numPropagateTri = numParentTri - (numSmallest >> 1)
      errors.fill(0)
      for (let i = numParentTri - 1; i >= 0; i--) {
        const ax = coords[i * 4], ay = coords[i * 4 + 1], bx = coords[i * 4 + 2], by = coords[i * 4 + 3]
        const mx = (ax + bx) >> 1, my = (ay + by) >> 1
        const cx = mx + my - ay, cy = my + ax - mx
        const mid = my * size + mx
        const leg = Math.abs(ax - cx) + Math.abs(ay - cy)
        // A triangle over a hole cell is refined to the grid's own cells, whatever the bound.
        let e = chunkHoles && holesIn(Math.min(ax, bx, cx), Math.min(ay, by, cy), Math.max(ax, bx, cx), Math.max(ay, by, cy))
          ? Infinity : triangleError(data, gi0, gj0, local, weights, size, ax, ay, bx, by, cx, cy)
        // Steep faces (>= ~36 deg) split below 16 m spans at the 1 m finest bound so the near-clipmap
        // to far-RTIN transition holds <= 8 m triangles across steep walls (#1840) without inflating
        // coarser 2 m / 4 m / 8 m levels or breaking Martini's conforming hierarchy (0 T-junctions).
        if (leg >= finestMaxLeg && e < 1.01) {
          if (weights[mid] >= 1.55 || weights[ay * size + ax] >= 1.75 || weights[by * size + bx] >= 1.75) e = 1.01
        }
        if (e > errors[mid]) errors[mid] = e
        // Only triangles with i < numPropagateTri have splittable children whose midpoints land on
        // integer grid nodes; propagating from them keeps Martini's hierarchy monotonic (0 T-junctions).
        if (i >= numPropagateTri) continue
        const lc = ((ay + cy) >> 1) * size + ((ax + cx) >> 1), rc = ((by + cy) >> 1) * size + ((bx + cx) >> 1)
        errors[mid] = Math.max(errors[mid], errors[lc], errors[rc])
      }
      const chunk: RtinChunk = { ci, cj, x0: -half + gi0 * cell, z0: -half + gj0 * cell, yMin, yMax, slopeScore, silhouetteScore, levels: [] }
      for (let li = 0; li < levels.length; li++) {
        const bound = levels[li]
        const maxLeg = li === levels.length - 1 ? finestMaxLeg : 0
        const level = meshChunk(local, errors, index, size, bound, cell, (x, y) => normalAt(at, gi0 + x, gj0 + y, cell),
          chunkHoles ? (x, y) => holesIn(x, y, x + 1, y + 1) : null, maxLeg)
        bytes += level.positions.byteLength + level.frame.byteLength + level.indices.byteLength
        chunk.levels.push(level)
      }
      chunks.push(chunk)
    }
  }
  return { chunks, ms: performance.now() - t0, bytes }
}

/**
 * The largest silhouette-weighted vertical distance of any grid node (plus sub-cell bicubic leg
 * midpoints on steep leg-2 ridge triangles, #1352) inside triangle (a, b, c) from its plane.
 * Since `weights[k] >= 1`, any mesh satisfying `errors <= bound` strictly holds the raw vertical
 * bound everywhere and refines steep mountain skylines ~2x-2.5x finer than flat valleys.
 */
function triangleError(
  data: Pick<TerrainData, 'heights' | 'resolution'>,
  gi0: number,
  gj0: number,
  local: Float32Array,
  weights: Float32Array,
  size: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
): number {
  const ha = local[ay * size + ax], hb = local[by * size + bx], hc = local[cy * size + cx]
  const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
  if (det === 0) return 0
  const inv = 1 / det
  let worst = 0
  const x0 = Math.min(ax, bx, cx), x1 = Math.max(ax, bx, cx), y0 = Math.min(ay, by, cy), y1 = Math.max(ay, by, cy)
  for (let y = y0; y <= y1; y++) {
    const row = y * size
    for (let x = x0; x <= x1; x++) {
      const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) * inv
      const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) * inv
      const l3 = 1 - l1 - l2
      if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue
      const e = Math.abs(local[row + x] - (l1 * ha + l2 * hb + l3 * hc)) * weights[row + x]
      if (e > worst) worst = e
    }
  }
  // On finest splittable triangles (leg === 2) over steep/ridge terrain, also test the C1 bicubic
  // surface at the two half-cell leg midpoints so curved ridge crests refine cleanly to 4 m cells.
  const leg = Math.abs(ax - cx) + Math.abs(ay - cy)
  if (leg === 2) {
    const wa = weights[ay * size + ax], wb = weights[by * size + bx], wc = weights[cy * size + cx]
    const maxW = wa > wb ? (wa > wc ? wa : wc) : (wb > wc ? wb : wc)
    if (maxW > 1.35) {
      const eAC = Math.abs(bicubicElevation(data, gi0 + 0.5 * (ax + cx), gj0 + 0.5 * (ay + cy)) - 0.5 * (ha + hc)) * maxW
      const eBC = Math.abs(bicubicElevation(data, gi0 + 0.5 * (bx + cx), gj0 + 0.5 * (by + cy)) - 0.5 * (hb + hc)) * maxW
      if (eAC > worst) worst = eAC
      if (eBC > worst) worst = eBC
    }
  }
  return worst
}

/** The grid's normal at a node, as the atlas packs it (central differences over the wrapped grid). */
function normalAt(at: (i: number, j: number) => number, i: number, j: number, cell: number): [number, number, number] {
  const nx = at(i - 1, j) - at(i + 1, j), nz = at(i, j - 1) - at(i, j + 1), ny = 2 * cell
  const l = Math.hypot(nx, ny, nz)
  return [nx / l, ny / l, nz / l]
}

/** How far a skirt hangs: below the worst vertical step across an adjacent 2x-coarser chunk (bound + 2*bound). */
export const skirtDepth = (bound: number): number => bound * 4 + 4

/** One chunk at one bound: Martini's refinement, then a skirt under every border edge. */
function meshChunk(local: Float32Array, errors: Float32Array, index: Int32Array, size: number, bound: number, cell: number,
  normal: (x: number, y: number) => [number, number, number],
  /** Whether the cell at (x, y) (its least corner) is a hole, or null when the chunk has none. */
  hole: ((x: number, y: number) => boolean) | null,
  /** Maximum triangle leg length in cells (0 = uncapped). Power of two keeps the hierarchy conforming. */
  maxLeg = 0): RtinLevel {
  index.fill(-1)
  const verts: number[] = []
  const tris: number[] = []
  const vertex = (x: number, y: number) => {
    const k = y * size + x
    if (index[k] < 0) { index[k] = verts.length / 2; verts.push(x, y) }
    return index[k]
  }
  const refine = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
    const mx = (ax + bx) >> 1, my = (ay + by) >> 1
    const leg = Math.abs(ax - cx) + Math.abs(ay - cy)
    if (leg > 1 && (errors[my * size + mx] > bound || (maxLeg > 0 && leg > maxLeg))) {
      refine(cx, cy, ax, ay, mx, my)
      refine(bx, by, cx, cy, mx, my)
    } else if (!(hole && leg === 1 && hole(Math.min(ax, bx, cx), Math.min(ay, by, cy)))) {
      // A smallest triangle (half a cell) in a hole cell is the inset's: left out.
      tris.push(vertex(ax, ay), vertex(bx, by), vertex(cx, cy))
    }
  }
  const m = size - 1
  refine(0, 0, m, m, m, 0)
  refine(m, m, 0, 0, 0, m)
  // Border edges: on the chunk's edge (both ends on the same border line).
  const border: [number, number][] = []
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e], b = tris[t + (e + 1) % 3]
      const ax = verts[a * 2], ay = verts[a * 2 + 1], bx = verts[b * 2], by = verts[b * 2 + 1]
      if ((ax === bx && (ax === 0 || ax === m)) || (ay === by && (ay === 0 || ay === m))) border.push([a, b])
    }
  }
  const baseCount = verts.length / 2
  const total = baseCount + border.length * 2
  const positions = new Float32Array(total * 3), frame = new Float32Array(total * 4)
  for (let v = 0; v < baseCount; v++) {
    const x = verts[v * 2], y = verts[v * 2 + 1], n = normal(x, y)
    positions[v * 3] = x * cell; positions[v * 3 + 1] = local[y * size + x]; positions[v * 3 + 2] = y * cell
    frame[v * 4] = n[0]; frame[v * 4 + 1] = n[1]; frame[v * 4 + 2] = n[2]; frame[v * 4 + 3] = FULL_SHARE
  }
  const depth = skirtDepth(bound)
  const out = tris.slice()
  let s = baseCount
  for (const [a, b] of border) {
    // Two new vertices under the edge's ends; the skirt faces both ways (two triangles each side).
    for (const [src, dst] of [[a, s], [b, s + 1]]) {
      positions[dst * 3] = positions[src * 3]; positions[dst * 3 + 1] = positions[src * 3 + 1] - depth; positions[dst * 3 + 2] = positions[src * 3 + 2]
      for (let k = 0; k < 4; k++) frame[dst * 4 + k] = frame[src * 4 + k]
    }
    out.push(a, b, s + 1, a, s + 1, s, a, s + 1, b, a, s, s + 1)
    s += 2
  }
  return { bound, positions, frame, indices: new Uint16Array(out), triangles: out.length / 3 }
}
