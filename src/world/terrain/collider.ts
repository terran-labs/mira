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
import { realHoleState } from './caves/realHoles'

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

/** Cells per side of one collider chunk in the real-hole trial (caves/realHoles.ts). */
export const HOLE_CHUNK = 32

/**
 * The terrain's colliders. Without the real-hole trial: the one heightfield, exactly as
 * `createTerrainCollider` builds it. With it: the same span cut into HOLE_CHUNK-cell chunks, each a
 * heightfield unless it holds a cell a trial cave owns; such a chunk is one triangle mesh of the
 * terrain's triangles for its other cells and the cave's skin for its owned cells, sharing the loop's
 * vertices, so contacts are smoothed across the loop as across any other edge (#705).
 */
export function createTerrainColliders(world: RAPIER.World, data: TerrainData, centreX = 0, centreZ = 0): RAPIER.Collider[] {
  const state = realHoleState(data)
  if (!state) return [createTerrainCollider(world, data, centreX, centreZ)]
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.create')
    const n = data.resolution, period = n - 1, cell = data.cell, half = data.size / 2
    const m = Math.min(COLLIDER_MARGIN, period)
    const sx = Math.round(centreX / cell), sz = Math.round(centreZ / cell)
    const span = period + 2 * m
    const wrap = (g: number) => ((g % period) + period) % period
    const heightAt = (gx: number, gz: number) => data.heights[(gz >= 0 && gz <= period ? gz : wrap(gz)) * n + (gx >= 0 && gx <= period ? gx : wrap(gx))]
    // Skin triangles by the canonical cell holding their centroid.
    const skinByCell = new Map<number, Array<[number, number, number, number, number, number, number, number, number]>>()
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
    const out: RAPIER.Collider[] = []
    for (let bz = 0; bz < span; bz += HOLE_CHUNK) {
      for (let bx = 0; bx < span; bx += HOLE_CHUNK) {
        const cx = Math.min(HOLE_CHUNK, span - bx), cz = Math.min(HOLE_CHUNK, span - bz)
        // Grid index of the chunk's first sample, and the world x of grid index 0 in this image.
        const gx0 = bx - m + sx, gz0 = bz - m + sz
        let anyOwned = false
        for (let j = 0; j < cz && !anyOwned; j++) for (let i = 0; i < cx; i++) {
          if (state.owned[wrap(gz0 + j) * period + wrap(gx0 + i)]) { anyOwned = true; break }
        }
        if (!anyOwned) {
          const cols = new Float32Array((cx + 1) * (cz + 1))
          for (let i = 0; i <= cx; i++) for (let j = 0; j <= cz; j++) cols[i * (cz + 1) + j] = heightAt(gx0 + i, gz0 + j)
          const desc = RAPIER.ColliderDesc.heightfield(cz, cx, cols, { x: cx * cell, y: 1, z: cz * cell }, RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(1)
            .setTranslation(-half + (gx0 + cx / 2) * cell, 0, -half + (gz0 + cz / 2) * cell)
          out.push(world.createCollider(desc))
          continue
        }
        const verts: number[] = [], idx: number[] = []
        const keyed = new Map<string, number>()
        const vertex = (x: number, y: number, z: number) => {
          const key = `${Math.round(x * 256)},${Math.round(z * 256)}`
          const known = keyed.get(key)
          if (known !== undefined) return known
          keyed.set(key, verts.length / 3)
          verts.push(x, y, z)
          return verts.length / 3 - 1
        }
        for (let j = 0; j < cz; j++) for (let i = 0; i < cx; i++) {
          const gx = gx0 + i, gz = gz0 + j
          const x0 = -half + gx * cell, z0 = -half + gz * cell
          const ownedKey = wrap(gz) * period + wrap(gx)
          if (state.owned[ownedKey]) {
            // The cave's skin for this cell, moved to this image of the tile.
            const list = skinByCell.get(ownedKey)
            if (!list) continue
            const ox = x0 - (-half + wrap(gx) * cell), oz = z0 - (-half + wrap(gz) * cell)
            for (const t of list) idx.push(vertex(t[0] + ox, t[1], t[2] + oz), vertex(t[3] + ox, t[4], t[5] + oz), vertex(t[6] + ox, t[7], t[8] + oz))
            continue
          }
          const a = vertex(x0, heightAt(gx, gz), z0), b = vertex(x0 + cell, heightAt(gx + 1, gz), z0)
          const d = vertex(x0, heightAt(gx, gz + 1), z0 + cell), e = vertex(x0 + cell, heightAt(gx + 1, gz + 1), z0 + cell)
          idx.push(a, d, b, b, d, e)
        }
        const desc = RAPIER.ColliderDesc.trimesh(new Float32Array(verts), new Uint32Array(idx), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(1)
        out.push(world.createCollider(desc))
      }
    }
    return out
  } finally {
    longFrames.end('terrain.collider.create', spanStart)
  }
}
