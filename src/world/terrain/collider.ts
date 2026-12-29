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
import { markGround } from '../../core/restoredOverlap'
import { drain, type SliceStep } from '../../core/sliced'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, markTerrainFloor } from '../../core/physics'
import { realHoleState } from './caves/realHoles'
import type { TerrainData } from './generate'
import { sameValue } from './groundTiles'

/** Cells of wrapped ground past each edge of the tile: 32 cells, 128 m at 4 m cells. */
export const COLLIDER_MARGIN = 32

/** Wrapped collider margin in cells keeping a constant 128 m physical band across 4 m and 2 m grids. */
export function colliderMarginFor(cell: number): number {
  return Math.max(COLLIDER_MARGIN, Math.round((COLLIDER_MARGIN * 4) / (cell > 0 ? cell : 4)))
}

/** Real-hole collider chunk side in cells keeping a constant 128 m physical chunk across 4 m and 2 m grids. */
function holeChunkFor(cell: number): number {
  return Math.max(HOLE_CHUNK, Math.round((HOLE_CHUNK * 4) / (cell > 0 ? cell : 4)))
}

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
  src: Float32Array = data.heights,
): RAPIER.ColliderDesc {
  const n = data.resolution
  const period = n - 1 // the last sample is the image of the first
  const m = Math.min(margin, period)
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
export function heightfieldDesc(data: TerrainData, margin = colliderMarginFor(data.cell), shiftX = 0, shiftZ = 0): RAPIER.ColliderDesc {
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
    const cx = Number.isFinite(centreX) ? centreX : 0
    const cz = Number.isFinite(centreZ) ? centreZ : 0
    const sx = Math.round(cx / data.cell)
    const sz = Math.round(cz / data.cell)
    // `world.createCollider` synchronously copies `scratchCols` into Rapier WASM memory, but caches
    // `desc.shape` (which references `scratchCols`) on the JS Collider wrapper. Clear that cache so
    // `collider.shape` reconstructs cleanly from WASM and never aliases a later recenter's buffer.
    const collider = world.createCollider(
      buildHeightfieldDesc(data, colliderMarginFor(data.cell), sx, sz, true).setTranslation(sx * data.cell, 0, sz * data.cell),
    )
    collider.clearShapeCache()
    return markTerrainFloor(collider)
  } finally {
    longFrames.end('terrain.collider.create', spanStart)
  }
}

/**
 * A second heightfield on the terrain's own grid and window, over other heights: the frozen sea's
 * ice top with its open leads (seaLeads.ts, #892). Same layout, margin and triangles as the
 * terrain's, so a query interpolating `heights` the way `HeightSampler.heightAt` does matches it.
 */
export function createGridCollider(
  world: RAPIER.World, data: TerrainData, heights: Float32Array, centreX: number, centreZ: number, friction: number,
): RAPIER.Collider {
  const cx = Number.isFinite(centreX) ? centreX : 0
  const cz = Number.isFinite(centreZ) ? centreZ : 0
  const sx = Math.round(cx / data.cell)
  const sz = Math.round(cz / data.cell)
  const collider = world.createCollider(
    buildHeightfieldDesc(data, colliderMarginFor(data.cell), sx, sz, false, heights).setTranslation(sx * data.cell, 0, sz * data.cell).setFriction(friction),
  )
  collider.clearShapeCache()
  return markTerrainFloor(collider)
}

/** Cells per side of one canonical collider chunk when real terrain openings are active (caves/realHoles.ts). */
const HOLE_CHUNK = 32
type SkinTri = [number, number, number, number, number, number, number, number, number]
interface ChunkSpec {
  bx: number
  bz: number
  cx: number
  cz: number
  baseX: number
  baseZ: number
  halfX: number
  halfZ: number
  trimesh: { verts: Float32Array; idx: Uint32Array } | null
}
interface ChunkGridMeta {
  data: TerrainData
  specs: ChunkSpec[]
  active: Map<number, RAPIER.Collider>[]
}
const skinCellCache = new WeakMap<object, Map<number, SkinTri[]>>()
const chunkSpecsCache = new WeakMap<object, ChunkSpec[]>()
const chunkMetaCache = new WeakMap<RAPIER.Collider[], ChunkGridMeta>()
/** By a coming ground's chunks: which of them stand the same in the ground of `meta`, found before the two change places. */
const keptChunks = new WeakMap<ChunkSpec[], { meta: ChunkGridMeta; same: boolean[] }>()
let scratchChunkCols = new Float32Array(0)

function* skinByCellSteps(data: TerrainData, state: NonNullable<ReturnType<typeof realHoleState>>): Generator<SliceStep, Map<number, SkinTri[]>> {
  const cached = skinCellCache.get(state)
  if (cached) return cached
  const period = data.resolution - 1, cell = data.cell, half = data.size / 2
  const wrap = (g: number) => ((g % period) + period) % period
  const skinByCell = new Map<number, SkinTri[]>()
  for (const skin of state.skins.values()) {
    const P = skin.positions, I = skin.indices
    for (let k = 0; k < I.length; k += 3) {
      if (k % 6144 === 6141) yield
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

/** The chunks of a ground, a few at a time: those beside a cave are triangles, worked out here. */
function* chunkSpecSteps(data: TerrainData, state: NonNullable<ReturnType<typeof realHoleState>>): Generator<SliceStep, ChunkSpec[]> {
  const cached = chunkSpecsCache.get(state)
  if (cached) return cached
  const n = data.resolution, period = n - 1, cell = data.cell, half = data.size / 2
  const holeChunk = holeChunkFor(cell)
  const skinByCell = yield* skinByCellSteps(data, state)
  const specs: ChunkSpec[] = []
  for (let bz = 0; bz < period; bz += holeChunk) {
    for (let bx = 0; bx < period; bx += holeChunk) {
      const cx = Math.min(holeChunk, period - bx), cz = Math.min(holeChunk, period - bz)
      const halfX = (cx * cell) / 2, halfZ = (cz * cell) / 2
      const baseX = -half + bx * cell + halfX
      const baseZ = -half + bz * cell + halfZ
      let anyOwned = false
      for (let j = 0; j < cz && !anyOwned; j++) {
        const row = (bz + j) * period
        for (let i = 0; i < cx; i++) {
          if (state.owned[row + bx + i]) { anyOwned = true; break }
        }
      }
      if (!anyOwned) {
        specs.push({ bx, bz, cx, cz, baseX, baseZ, halfX, halfZ, trimesh: null })
        if (specs.length % 16 === 0) yield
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
      specs.push({
        bx, bz, cx, cz, baseX, baseZ, halfX, halfZ,
        trimesh: { verts: new Float32Array(verts), idx: new Uint32Array(idx) },
      })
      yield
    }
  }
  chunkSpecsCache.set(state, specs)
  return specs
}

function createChunkCollider(
  world: RAPIER.World,
  data: TerrainData,
  spec: ChunkSpec,
  tx: number,
  tz: number,
): RAPIER.Collider {
  if (!spec.trimesh) {
    const n = data.resolution, cell = data.cell
    const { bx, bz, cx, cz } = spec
    const needed = (cx + 1) * (cz + 1)
    if (scratchChunkCols.length < needed) scratchChunkCols = new Float32Array(needed)
    const cols = scratchChunkCols.length === needed ? scratchChunkCols : scratchChunkCols.subarray(0, needed)
    for (let i = 0; i <= cx; i++) {
      const gx = bx + i
      for (let j = 0; j <= cz; j++) cols[i * (cz + 1) + j] = data.heights[(bz + j) * n + gx]
    }
    const desc = RAPIER.ColliderDesc.heightfield(
      cz, cx, cols, { x: cx * cell, y: 1, z: cz * cell }, RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES,
    )
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(1)
      .setTranslation(tx, 0, tz)
    const collider = world.createCollider(desc)
    collider.clearShapeCache()
    return markTerrainFloor(collider)
  }
  const desc = RAPIER.ColliderDesc.trimesh(
    spec.trimesh.verts, spec.trimesh.idx, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
  )
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    .setFriction(1)
    .setTranslation(tx, 0, tz)
  return markGround(markTerrainFloor(world.createCollider(desc)))
}

function tileKey(tileX: number, tileZ: number): number {
  return (tileX + 1024) * 2048 + (tileZ + 1024)
}

const recenterPos = { x: 0, y: 0, z: 0 }

function syncChunkWindow(
  world: RAPIER.World,
  colliders: RAPIER.Collider[],
  meta: ChunkGridMeta,
  centreX: number,
  centreZ: number,
): void {
  drain(chunkWindowSteps(world, colliders, meta, centreX, centreZ))
}

function* chunkWindowSteps(
  world: RAPIER.World,
  colliders: RAPIER.Collider[],
  meta: ChunkGridMeta,
  centreX: number,
  centreZ: number,
  parked = false,
): Generator<SliceStep, void> {
  if (!Number.isFinite(centreX) || !Number.isFinite(centreZ)) return
  const { data, specs, active } = meta
  const period = data.resolution - 1
  const size = data.size
  const m = Math.min(colliderMarginFor(data.cell), period)
  const reqHalf = size / 2 + m * data.cell + 1e-4
  const minX = centreX - reqHalf, maxX = centreX + reqHalf
  const minZ = centreZ - reqHalf, maxZ = centreZ + reqHalf
  let listChanged = false
  const evicted: RAPIER.Collider[] = []
  const neededKeys: number[] = []
  const neededTx: number[] = []
  const neededTz: number[] = []

  for (let s = 0; s < specs.length; s++) {
    if ((s & 15) === 15) yield
    const spec = specs[s]
    const map = active[s]
    const kMinX = Math.floor((minX - spec.halfX - spec.baseX) / size) + 1
    const kMaxX = Math.ceil((maxX + spec.halfX - spec.baseX) / size) - 1
    const kMinZ = Math.floor((minZ - spec.halfZ - spec.baseZ) / size) + 1
    const kMaxZ = Math.ceil((maxZ + spec.halfZ - spec.baseZ) / size) - 1

    neededKeys.length = 0
    neededTx.length = 0
    neededTz.length = 0
    for (let kz = kMinZ; kz <= kMaxZ; kz++) {
      const tz = spec.baseZ + kz * size
      for (let kx = kMinX; kx <= kMaxX; kx++) {
        neededKeys.push(tileKey(kx, kz))
        neededTx.push(spec.baseX + kx * size)
        neededTz.push(tz)
      }
    }

    evicted.length = 0
    for (const [k, col] of map) {
      if (!neededKeys.includes(k)) {
        map.delete(k)
        evicted.push(col)
      }
    }

    for (let i = 0; i < neededKeys.length; i++) {
      const k = neededKeys[i]
      if (map.has(k)) continue
      const tx = neededTx[i], tz = neededTz[i]
      let col: RAPIER.Collider | undefined
      while (evicted.length > 0 && !col) {
        const candidate = evicted.pop()!
        if (candidate.isValid()) {
          recenterPos.x = tx; recenterPos.z = tz
          candidate.setTranslation(recenterPos)
          col = candidate
        }
      }
      if (!col) {
        col = createChunkCollider(world, data, spec, tx, tz)
        if (parked) col.setEnabled(false)
        listChanged = true
      }
      map.set(k, col)
    }

    for (let i = 0; i < evicted.length; i++) {
      const col = evicted[i]
      if (col.isValid()) world.removeCollider(col, true)
      listChanged = true
    }
  }

  if (listChanged) {
    colliders.length = 0
    for (let s = 0; s < active.length; s++) {
      for (const col of active[s].values()) colliders.push(col)
    }
  }
}

/**
 * The terrain's colliders. On a world with no real holes this is the single heightfield
 * (`createTerrainCollider`), unchanged. With real holes active, the canonical tile is cut into
 * 32-cell periodic chunks: heightfields, except chunks holding cells a real-hole cave owns, which
 * are one chunk-local triangle mesh of the terrain's triangles for its other cells and the cave's
 * skin for its owned cells, sharing the canonical loop's vertices so contacts smooth cleanly across
 * the perimeter (#705). Periodic border chunks cover the full `COLLIDER_MARGIN` around
 * `(centreX, centreZ)` so bots and wrapped vehicles never hit a missing-ground band near `±size/2`,
 * and `recenterTerrainColliders` reuses canonical chunks via `setTranslation` across seam wraps.
 */
export function createTerrainColliders(world: RAPIER.World, data: TerrainData, centreX = 0, centreZ = 0): RAPIER.Collider[] {
  const cx = Number.isFinite(centreX) ? centreX : 0
  const cz = Number.isFinite(centreZ) ? centreZ : 0
  if (!realHoleState(data)) return [createTerrainCollider(world, data, cx, cz)]
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.create')
    return drain(terrainColliderSteps(world, data, cx, cz))
  } finally {
    longFrames.end('terrain.collider.create', spanStart)
  }
}

/** True when a chunk of two makings of one world stands the same: its samples, or its triangles over a cave. */
function sameChunk(a: ChunkSpec, b: ChunkSpec, old: TerrainData, next: TerrainData): boolean {
  if (!a.trimesh !== !b.trimesh || a.bx !== b.bx || a.bz !== b.bz || a.cx !== b.cx || a.cz !== b.cz) return false
  if (a.trimesh && b.trimesh) return sameValue(a.trimesh, b.trimesh)
  for (let j = b.bz; j <= b.bz + b.cz; j++) {
    for (let k = j * next.resolution + b.bx, end = k + b.cx; k <= end; k++) if (old.heights[k] !== next.heights[k]) return false
  }
  return true
}

/** The chunks of `specs` that stand the same in `meta`'s ground, or null where the two are not cut alike. */
function* keptChunkSteps(meta: ChunkGridMeta, specs: ChunkSpec[], data: TerrainData): Generator<SliceStep, boolean[] | null> {
  if (meta.specs.length !== specs.length || meta.data.resolution !== data.resolution || meta.data.size !== data.size) return null
  const known = keptChunks.get(specs)
  if (known?.meta === meta) return known.same
  const same: boolean[] = []
  for (const [s, spec] of specs.entries()) {
    same.push(sameChunk(meta.specs[s], spec, meta.data, data))
    if (s % 8 === 7) yield
  }
  return same
}

/**
 * What `reshapeTerrainColliders` has to know of a coming ground, a few chunks at a time while the old one
 * still stands: working it out in the step that swaps them took a slowed phone 25 to 100 ms a stroke (#1582).
 * Nothing is put in the world, so a job left half way leaves nothing behind.
 */
export function* reshapeAheadSteps(colliders: RAPIER.Collider[], data: TerrainData): Generator<SliceStep, void> {
  const meta = chunkMetaCache.get(colliders), state = realHoleState(data)
  if (!meta || !state) return
  const specs = yield* chunkSpecSteps(data, state)
  const same = yield* keptChunkSteps(meta, specs, data)
  if (same) keptChunks.set(specs, { meta, same })
}

/**
 * The ground's colliders after a brush moved some of it, around the same centre (#542). Where the world
 * is held in chunks, those whose ground did not move keep the body they have, with whatever rests on it;
 * a world held as one heightfield has it made again.
 */
export function reshapeTerrainColliders(
  world: RAPIER.World, colliders: RAPIER.Collider[], data: TerrainData, centreX: number, centreZ: number,
): RAPIER.Collider[] {
  const meta = chunkMetaCache.get(colliders), state = realHoleState(data)
  const specs = state && drain(chunkSpecSteps(data, state))
  const same = meta && specs && drain(keptChunkSteps(meta, specs, data))
  if (!meta || !specs || !same) {
    for (const c of colliders) world.removeCollider(c, true)
    return createTerrainColliders(world, data, centreX, centreZ)
  }
  // It names the ground now going, which would be held for as long as this one stands.
  keptChunks.delete(specs)
  const active = specs.map((_, s) => {
    if (same[s]) return meta.active[s]
    for (const c of meta.active[s].values()) if (c.isValid()) world.removeCollider(c, true)
    return new Map<number, RAPIER.Collider>()
  })
  const next: ChunkGridMeta = { data, specs, active }
  syncChunkWindow(world, colliders, next, centreX, centreZ)
  const out = active.flatMap(map => [...map.values()])
  chunkMetaCache.set(out, next)
  return out
}

/** `createTerrainColliders`, a piece at a time. Closed early, it takes back the colliders it had made. */
export function* terrainColliderSteps(world: RAPIER.World, data: TerrainData, cx = 0, cz = 0, parked = false): Generator<SliceStep, RAPIER.Collider[]> {
  const state = realHoleState(data)
  if (!state) return [createTerrainCollider(world, data, cx, cz)]
  const specs = yield* chunkSpecSteps(data, state)
  yield
  const active = specs.map(() => new Map<number, RAPIER.Collider>())
  const out: RAPIER.Collider[] = []
  const meta: ChunkGridMeta = { data, specs, active }
  let whole = false
  try {
    yield* chunkWindowSteps(world, out, meta, cx, cz, parked)
    whole = true
  } finally {
    if (!whole) for (const map of active) for (const collider of map.values()) world.removeCollider(collider, false)
  }
  chunkMetaCache.set(out, meta)
  return out
}

/**
 * Recenter terrain colliders around `(centreX, centreZ)`. For real-hole chunked colliders this
 * maintains full `COLLIDER_MARGIN` coverage while keeping interior chunks untouched and reusing
 * evicted canonical chunks via `setTranslation`; for a single heightfield it rebuilds the shifted
 * window as before.
 */
export function recenterTerrainColliders(
  world: RAPIER.World,
  colliders: RAPIER.Collider[],
  data: TerrainData,
  centreX: number,
  centreZ: number,
): RAPIER.Collider[] {
  if (!Number.isFinite(centreX) || !Number.isFinite(centreZ)) return colliders
  const meta = chunkMetaCache.get(colliders)
  if (meta && meta.data === data) {
    syncChunkWindow(world, colliders, meta, centreX, centreZ)
    return colliders
  }
  for (const c of colliders) world.removeCollider(c, true)
  return createTerrainColliders(world, data, centreX, centreZ)
}
