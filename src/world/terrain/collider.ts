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
import { nearestImage } from '../../../shared/wrap'
import { longFrames } from '../../core/longFrames'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { realHoleState } from './caves/realHoles'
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

/** Cells per side of one canonical collider chunk when real terrain openings are active (caves/realHoles.ts). */
const HOLE_CHUNK = 32
type SkinTri = [number, number, number, number, number, number, number, number, number]
interface ChunkMeta { baseX: number; baseZ: number; tx: number; tz: number }
const skinCellCache = new WeakMap<object, Map<number, SkinTri[]>>()
const chunkMetaCache = new WeakMap<RAPIER.Collider[], { data: TerrainData; chunks: ChunkMeta[] }>()
let scratchChunkCols = new Float32Array(0)

function getSkinByCell(data: TerrainData, state: NonNullable<ReturnType<typeof realHoleState>>): Map<number, SkinTri[]> {
  const cached = skinCellCache.get(state)
  if (cached) return cached
  const period = data.resolution - 1, cell = data.cell, half = data.size / 2
  const wrap = (g: number) => ((g % period) + period) % period
  const skinByCell = new Map<number, SkinTri[]>()
  for (const skin of state.skins.values()) {
    const P = skin.positions, I = skin.indices
    for (let k = 0; k < I.length; k += 3) {
      const a = I[k] * 3, b = I[k + 1] * 3, d = I[k + 2] * 3
      const cxw = (P[a] + P[b] + P[d]) / 3, czw = (P[a + 2] + P[b + 2] + P[d + 2]) / 3
      const key = wrap(Math.floor((czw + half) / cell)) * period + wrap(Math.floor((cxw + half) / cell))
      let list = skinByCell.get(key)
      if (!list) skinByCell.set(key, list = [])
      list.push([P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[d], P[d + 1], P[d + 2]])
    }
  }
  skinCellCache.set(state, skinByCell)
  return skinByCell
}

/**
 * The terrain's colliders. On a world with no real holes this is the single heightfield
 * (`createTerrainCollider`), unchanged. With real holes active, the canonical tile is cut into
 * 32-cell periodic chunks: heightfields, except chunks holding cells a real-hole cave owns, which
 * are one chunk-local triangle mesh of the terrain's triangles for its other cells and the cave's
 * skin for its owned cells, sharing the canonical loop's vertices so contacts smooth cleanly across
 * the perimeter (#705). Each chunk translates cleanly across the torus seam in `recenterTerrainColliders`
 * without rebuilding any Rapier BVH.
 */
export function createTerrainColliders(world: RAPIER.World, data: TerrainData, centreX = 0, centreZ = 0): RAPIER.Collider[] {
  const state = realHoleState(data)
  if (!state) return [createTerrainCollider(world, data, centreX, centreZ)]
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.create')
    const n = data.resolution, period = n - 1, cell = data.cell, size = data.size, half = size / 2
    const skinByCell = getSkinByCell(data, state)
    const out: RAPIER.Collider[] = []
    const chunks: ChunkMeta[] = []
    for (let bz = 0; bz < period; bz += HOLE_CHUNK) {
      for (let bx = 0; bx < period; bx += HOLE_CHUNK) {
        const cx = Math.min(HOLE_CHUNK, period - bx), cz = Math.min(HOLE_CHUNK, period - bz)
        const baseX = -half + (bx + cx / 2) * cell
        const baseZ = -half + (bz + cz / 2) * cell
        const tx = nearestImage(baseX, centreX, size)
        const tz = nearestImage(baseZ, centreZ, size)
        let anyOwned = false
        for (let j = 0; j < cz && !anyOwned; j++) {
          const row = (bz + j) * period
          for (let i = 0; i < cx; i++) {
            if (state.owned[row + bx + i]) { anyOwned = true; break }
          }
        }
        if (!anyOwned) {
          const needed = (cx + 1) * (cz + 1)
          if (scratchChunkCols.length < needed) scratchChunkCols = new Float32Array(needed)
          const cols = scratchChunkCols.length === needed ? scratchChunkCols : scratchChunkCols.subarray(0, needed)
          for (let i = 0; i <= cx; i++) {
            const gx = bx + i
            for (let j = 0; j <= cz; j++) cols[i * (cz + 1) + j] = data.heights[(bz + j) * n + gx]
          }
          const desc = RAPIER.ColliderDesc.heightfield(cz, cx, cols, { x: cx * cell, y: 1, z: cz * cell }, RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(1)
            .setTranslation(tx, 0, tz)
          const collider = world.createCollider(desc)
          collider.clearShapeCache()
          out.push(collider)
          chunks.push({ baseX, baseZ, tx, tz })
          continue
        }
        const verts: number[] = [], idx: number[] = []
        const keyed = new Map<number, number>()
        const vertex = (wx: number, y: number, wz: number) => {
          const lx = wx - baseX, lz = wz - baseZ
          const key = (Math.round(lx * 256) + 1048576) * 2097152 + (Math.round(lz * 256) + 1048576)
          const known = keyed.get(key)
          if (known !== undefined) return known
          const v = verts.length / 3
          keyed.set(key, v)
          verts.push(lx, y, lz)
          return v
        }
        for (let j = 0; j < cz; j++) for (let i = 0; i < cx; i++) {
          const gx = bx + i, gz = bz + j
          const ownedKey = gz * period + gx
          if (state.owned[ownedKey]) {
            const list = skinByCell.get(ownedKey)
            if (!list) continue
            for (const t of list) idx.push(vertex(t[0], t[1], t[2]), vertex(t[3], t[4], t[5]), vertex(t[6], t[7], t[8]))
            continue
          }
          const x0 = -half + gx * cell, z0 = -half + gz * cell
          const a = vertex(x0, data.heights[gz * n + gx], z0)
          const b = vertex(x0 + cell, data.heights[gz * n + gx + 1], z0)
          const d = vertex(x0, data.heights[(gz + 1) * n + gx], z0 + cell)
          const e = vertex(x0 + cell, data.heights[(gz + 1) * n + gx + 1], z0 + cell)
          idx.push(a, d, b, b, d, e)
        }
        const desc = RAPIER.ColliderDesc.trimesh(new Float32Array(verts), new Uint32Array(idx), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(1)
          .setTranslation(tx, 0, tz)
        out.push(world.createCollider(desc))
        chunks.push({ baseX, baseZ, tx, tz })
      }
    }
    chunkMetaCache.set(out, { data, chunks })
    return out
  } finally {
    longFrames.end('terrain.collider.create', spanStart)
  }
}

const recenterPos = { x: 0, y: 0, z: 0 }

/**
 * Recenter terrain colliders around `(centreX, centreZ)`. For real-hole chunked colliders this
 * only translates the periodic chunks that crossed a wrap boundary (zero BVH/collider rebuilds);
 * for a single heightfield it rebuilds the shifted window as before.
 */
export function recenterTerrainColliders(
  world: RAPIER.World,
  colliders: RAPIER.Collider[],
  data: TerrainData,
  centreX: number,
  centreZ: number,
): RAPIER.Collider[] {
  const meta = chunkMetaCache.get(colliders)
  if (meta && meta.data === data && meta.chunks.length === colliders.length) {
    const size = data.size
    for (let i = 0; i < colliders.length; i++) {
      const m = meta.chunks[i]
      const tx = nearestImage(m.baseX, centreX, size)
      const tz = nearestImage(m.baseZ, centreZ, size)
      if (tx === m.tx && tz === m.tz) continue
      m.tx = tx
      m.tz = tz
      const col = colliders[i]
      if (col.isValid()) {
        recenterPos.x = tx; recenterPos.z = tz
        col.setTranslation(recenterPos)
      }
    }
    return colliders
  }
  for (const c of colliders) world.removeCollider(c, true)
  return createTerrainColliders(world, data, centreX, centreZ)
}
