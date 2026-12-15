/**
 * One Rapier heightfield collider for the whole grid, plus a wrapped margin.
 *
 * Rapier's layout is the classic trap. Verified against rays in tests/world:
 *  - `nrows` and `ncols` are cell counts (samples minus one), not sample counts.
 *  - The heights array is column major with rows along local Z: index = iz + ix * (nrows + 1).
 *    Our grid is row major along X (iz * n + ix), so it is transposed on the way in.
 *  - `scale` is the full extent, and the field is centred on the collider origin.
 *
 * The world wraps, so the field covers the tile plus COLLIDER_MARGIN cells on every side
 * filled from the opposite edge. A vehicle crossing the seam has ground under it until the
 * game moves it back into the tile; the margin is the same surface `heightAt` reports there.
 */
import { longFrames } from '../../core/longFrames'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import type { TerrainData } from './generate'

/** Cells of wrapped ground past each edge of the tile: 32 cells, 128 m at 4 m cells. */
export const COLLIDER_MARGIN = 32

const TRANSPOSE_TILE = 32
let scratchZRows = new Int32Array(0)
let scratchXCols = new Int32Array(0)
let scratchCols = new Float32Array(0)

function buildHeightfieldDesc(
  data: TerrainData,
  margin: number,
  shiftX: number,
  shiftZ: number,
  reuseBuffer: boolean,
): RAPIER.ColliderDesc {
  const n = data.resolution
  const period = n - 1 // the last sample is the image of the first
  const m = Math.min(margin, period)
  const src = data.heights
  const N = period + 2 * m + 1
  const total = N * N
  let cols: Float32Array
  if (reuseBuffer) {
    if (scratchCols.length < total) scratchCols = new Float32Array(total)
    cols = scratchCols.length === total ? scratchCols : scratchCols.subarray(0, total)
  } else {
    cols = new Float32Array(total)
  }
  // Inside the tile read the grid directly (so an unsealed grid still matches `heightAt`
  // there); in the margin read the wrapped sample. Precompute row/column index tables once
  // and run a 32x32 cache-blocked transpose so both src rows and dst columns stay in L1D.
  if (scratchZRows.length < N) {
    scratchZRows = new Int32Array(N)
    scratchXCols = new Int32Array(N)
  }
  const zRows = scratchZRows
  const xCols = scratchXCols
  for (let j = 0; j < N; j++) {
    const gz = j - m + shiftZ
    const wz = gz >= 0 && gz <= period ? gz : ((gz % period) + period) % period
    zRows[j] = wz * n
    const gx = j - m + shiftX
    xCols[j] = gx >= 0 && gx <= period ? gx : ((gx % period) + period) % period
  }
  for (let bz = 0; bz < N; bz += TRANSPOSE_TILE) {
    const bzEnd = bz + TRANSPOSE_TILE < N ? bz + TRANSPOSE_TILE : N
    for (let bx = 0; bx < N; bx += TRANSPOSE_TILE) {
      const bxEnd = bx + TRANSPOSE_TILE < N ? bx + TRANSPOSE_TILE : N
      for (let jx = bx; jx < bxEnd; jx++) {
        const colBase = jx * N, xIdx = xCols[jx]
        for (let jz = bz; jz < bzEnd; jz++) cols[colBase + jz] = src[zRows[jz] + xIdx]
      }
    }
  }
  const extent = (N - 1) * data.cell
  return RAPIER.ColliderDesc.heightfield(
    N - 1,
    N - 1,
    cols,
    { x: extent, y: 1, z: extent },
    // Smooths contacts across triangle edges so wheels do not catch on flat ground.
    RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES,
  )
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    .setFriction(1)
}

/**
 * `shiftX` and `shiftZ` are whole cells: the field then covers the same extent centred that
 * many cells from the origin, read from the periodic grid, so the collider can follow a
 * vehicle anywhere on a wrapping world.
 */
export function heightfieldDesc(data: TerrainData, margin = COLLIDER_MARGIN, shiftX = 0, shiftZ = 0): RAPIER.ColliderDesc {
  // Rapier's JS ColliderDesc holds a reference to `cols` until `world.createCollider(desc)` copies
  // it into WASM memory, so callers holding multiple descriptors get a dedicated Float32Array.
  return buildHeightfieldDesc(data, margin, shiftX, shiftZ, false)
}

/**
 * The collider, centred as near (centreX, centreZ) as whole cells allow. Returns it with
 * the centre actually used.
 */
export function createTerrainCollider(
  world: RAPIER.World, data: TerrainData, centreX = 0, centreZ = 0,
): RAPIER.Collider {
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.create')
    const sx = Math.round(centreX / data.cell)
    const sz = Math.round(centreZ / data.cell)
    // `world.createCollider` synchronously copies `scratchCols` into Rapier WASM memory, but caches
    // `desc.shape` (which references `scratchCols`) on the JS Collider wrapper. Clear that cache so
    // `collider.shape` reconstructs cleanly from WASM and never aliases a later recenter's buffer.
    const collider = world.createCollider(
      buildHeightfieldDesc(data, COLLIDER_MARGIN, sx, sz, true).setTranslation(sx * data.cell, 0, sz * data.cell),
    )
    collider.clearShapeCache()
    return collider
  } finally {
    longFrames.end('terrain.collider.create', spanStart)
  }
}
