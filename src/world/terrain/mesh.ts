/**
 * Terrain render geometry: the grid split into square chunks, each with three levels of
 * detail (every sample, every 2nd, every 4th) chosen by distance from the camera weighted
 * by each chunk's geometric error.
 *
 *  - Chunks let the camera and the shadow pass frustum cull most of the world.
 *  - Levels share one vertex buffer per chunk and differ only in their index buffer, so
 *    switching costs nothing and regeneration rewrites each vertex once.
 *  - Neighbouring chunks at different levels leave cracks along their shared edge. Each
 *    chunk hangs a skirt (a strip of vertical triangles, both windings) from its border
 *    to hide them, which is simpler than stitching edges and costs a few hundred triangles.
 *  - At the full level (`stride = 1`), drivable ground and roads use Rapier's fixed
 *    anti-diagonal split so visible surface and collision agree. Strictly non-drivable
 *    steep cliff cells (> ~42 deg, clear of roads) flip to the contour-aligned diagonal
 *    when it reduces sawtooth error. Coarser levels use error-scaled distances beyond
 *    `LOD_NEAR` so cliffs stay crisp while flat plains coarsen earlier.
 *  - The world wraps. Each chunk is drawn once, at whichever image of it (the tile repeats
 *    every `size` metres) is nearest the camera, so the 8 x 8 chunks always surround the
 *    camera and there is ground in every direction. The shift is a whole tile, so it is
 *    invisible: the heights are periodic and the seam row is shared (see `sealSeam`).
 */
import * as THREE from 'three/webgpu'
import { longFrames } from '../../core/longFrames'
import { defineParam } from '../../../shared/params'
import { horizonState, markStaticCurveTree } from '../curve'
import type { TerrainData } from './generate'
import { fireSoilGrid, packFireRock } from './fireSoil'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { INSET_SURFACE_ROAD_CLEAR } from './terrainInsets'
import { refineCliffs, type CliffDetail } from './cliffSubdivision'

export const cliffSubdiv = defineParam<number>({
  id: 'terrain.cliffSubdiv', label: 'Subdivide steep cliffs', group: 'Terrain',
  scope: 'client', default: 1, min: 0, max: 1, step: 1,
})

/** Cells per chunk side. 512 cells / 64 = 8 x 8 chunks. */
export const CHUNK_CELLS = 64
/** Index strides of the levels of detail. */
const STRIDES = [1, 2, 4] as const
/** Camera distance (m) to a chunk's bounding box beyond which the next level is used. */
export const LOD_NEAR = 250
/** Quarter detail only this far out: 16 m sampling breaks up mesa cliffs and road paint. */
export const LOD_FAR = 900
/** How far skirts hang below the border, enough to cover the worst crack on a steep flank. */
const SKIRT_DEPTH = 15

/** Cell normal-Y threshold below which a cliff (> ~42 deg) may adapt its diagonal split. */
const CLIFF_FLIP_NY = 0.74
/** Squared horizontal gradient equivalent of `1 / sqrt(gx^2 + 1 + gz^2) < CLIFF_FLIP_NY`. */
const CLIFF_FLIP_GRAD_SQ = 1 / (CLIFF_FLIP_NY * CLIFF_FLIP_NY) - 1
/** Minimum metre advantage needed to flip a cliff diagonal, keeping planar cells Rapier-exact. */
const CLIFF_FLIP_HYST = 0.15
/** Minimum distance from any road centreline before diagonal adaptation is permitted. */
const CLIFF_ROAD_CLEAR = INSET_SURFACE_ROAD_CLEAR
/** Minimum floor references for RMS+peak chunk error calibration across worlds. */
const MIN_REF_ERR1 = 0.8
const MIN_REF_ERR2 = 2.0

export const terrainLodError = defineParam({
  id: 'terrain.lodError',
  label: 'Terrain: error-metric cliff detail',
  group: 'Terrain',
  scope: 'client',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export interface TriangleStats {
  /** Triangles in the visible chunks at their current levels. */
  drawn: number
  /** Triangles the same chunks would cost at full detail. */
  full: number
  /** Chunks at each level. */
  levels: number[]
}

export interface TerrainMeshes {
  group: THREE.Group
  /** Rewrite heights, normals and masks in place after regeneration (same resolution). */
  update(data: TerrainData): void
  /** The same as `update`, one chunk per step, for a rebuild spread across frames. */
  updateSteps(data: TerrainData): Generator<void>
  /** Pick each chunk's level of detail for a camera position. */
  updateLod(camera: THREE.Vector3, groundHeight?: number): void
  /** Height of the currently drawn triangle, in the unbent periodic tile. */
  heightAt(x: number, z: number): number
  /** Distances at which chunks drop to half and quarter detail. Defaults LOD_NEAR, LOD_FAR. */
  setLodDistances(near: number, far: number): void
  stats(camera?: THREE.Camera): TriangleStats
  dispose(): void
}

/** Grid triangles at `stride` plus skirt quads (both windings) along the four edges. */
function chunkIndices(cells: number, stride: number): Uint32Array {
  const v = cells + 1
  const skirtBase = v * v
  const steps = Math.ceil(cells / stride)
  const out = new Uint32Array(steps * steps * 6 + 4 * steps * 12)
  let o = 0
  const strideV = stride * v
  for (let z = 0; z < cells; z += stride) {
    const row = z * v
    for (let x = 0; x < cells; x += stride) {
      const a = row + x // (x, z)
      const b = a + stride // (x + s, z)
      const c = a + strideV // (x, z + s)
      const e = c + stride // (x + s, z + s)
      // Anti-diagonal b to c, as Rapier splits cells. Counter-clockwise seen from above.
      out[o++] = a; out[o++] = c; out[o++] = b
      out[o++] = b; out[o++] = c; out[o++] = e
    }
  }
  const cellsV = cells * v
  for (let edge = 0; edge < 4; edge++) {
    const skirtRow = skirtBase + edge * v
    for (let k = 0; k < cells; k += stride) {
      const k1 = k + stride
      const t0 = edge === 0 ? k : edge === 1 ? cellsV + k : edge === 2 ? k * v : k * v + cells
      const t1 = edge === 0 ? k1 : edge === 1 ? cellsV + k1 : edge === 2 ? k1 * v : k1 * v + cells
      const s0 = skirtRow + k
      const s1 = skirtRow + k1
      out[o++] = t0; out[o++] = s0; out[o++] = t1
      out[o++] = t1; out[o++] = s0; out[o++] = s1
      out[o++] = t0; out[o++] = t1; out[o++] = s0
      out[o++] = t1; out[o++] = s1; out[o++] = s0
    }
  }
  return out
}

/** RMS + 5% peak vertical deviation (m) of the coarser `stride` mesh vs the full grid. */
function chunkErrorMetric(P: Float32Array, cells: number, stride: number): number {
  if (cells < stride || stride <= 1) return 0
  const v = cells + 1
  const strideV = stride * v
  let worst = 0
  let sumSq = 0
  let count = 0
  if (stride === 2) {
    // Fast unrolled path for 2x2 cells: exact midpoint weights for the 5 inner vertices.
    const v3 = v * 3
    for (let mz = 0; mz + 2 <= cells; mz += 2) {
      const mzV = mz * v
      for (let mx = 0; mx + 2 <= cells; mx += 2) {
        const b0 = (mzV + mx) * 3 + 1
        const b1 = b0 + v3
        const b2 = b1 + v3
        const h00 = P[b0], h10 = P[b0 + 6], h01 = P[b2], h11 = P[b2 + 6]
        const d0 = Math.abs(P[b0 + 3] - 0.5 * (h00 + h10))
        const d1 = Math.abs(P[b1] - 0.5 * (h00 + h01))
        const d2 = Math.abs(P[b1 + 3] - 0.5 * (h10 + h01))
        const d3 = Math.abs(P[b1 + 6] - 0.5 * (h10 + h11))
        const d4 = Math.abs(P[b2 + 3] - 0.5 * (h01 + h11))
        if (d0 > worst) worst = d0
        if (d1 > worst) worst = d1
        if (d2 > worst) worst = d2
        if (d3 > worst) worst = d3
        if (d4 > worst) worst = d4
        sumSq += d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3 + d4 * d4
        count += 5
      }
    }
    return count > 0 ? Math.sqrt(sumSq / count) + 0.05 * worst : 0
  }
  const invStride = 1 / stride
  for (let mz = 0; mz + stride <= cells; mz += stride) {
    const mzV = mz * v
    for (let mx = 0; mx + stride <= cells; mx += stride) {
      const i00 = mzV + mx
      const h00 = P[i00 * 3 + 1]
      const h10 = P[(i00 + stride) * 3 + 1]
      const h01 = P[(i00 + strideV) * 3 + 1]
      const h11 = P[(i00 + strideV + stride) * 3 + 1]
      const d10 = h10 - h00, d01 = h01 - h00
      const d01_11 = h01 - h11, d10_11 = h10 - h11
      for (let dz = 0; dz <= stride; dz++) {
        const fz = dz * invStride
        const row = (mz + dz) * v + mx
        for (let dx = 0; dx <= stride; dx++) {
          if ((dx === 0 || dx === stride) && (dz === 0 || dz === stride)) continue
          const fx = dx * invStride
          const approx = fx + fz <= 1
            ? h00 + d10 * fx + d01 * fz
            : h11 + d01_11 * (1 - fx) + d10_11 * (1 - fz)
          const diff = Math.abs(P[(row + dx) * 3 + 1] - approx)
          if (diff > worst) worst = diff
          sumSq += diff * diff
          count++
        }
      }
    }
  }
  return count > 0 ? Math.sqrt(sumSq / count) + 0.05 * worst : 0
}

interface ChunkMetrics {
  err1: number
  err2: number
  hasRoad: boolean
}

function fillChunk(
  geometry: THREE.BufferGeometry,
  data: TerrainData,
  x0: number,
  z0: number,
  cells: number,
  level0Index: THREE.BufferAttribute,
  flipped: Uint8Array,
  holes: Uint8Array | null = null,
): ChunkMetrics {
  const n = data.resolution
  const h = data.heights
  const c = data.cell
  const half = data.size / 2
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute
  const nor = geometry.getAttribute('normal') as THREE.BufferAttribute
  const vol = geometry.getAttribute('volcanic') as THREE.BufferAttribute
  const road = geometry.getAttribute('road') as THREE.BufferAttribute
  const P = pos.array as Float32Array
  const N = nor.array as Float32Array
  const V = vol.array as Float32Array
  const RD = road.array as Float32Array
  const soil = data.settings?.look === 0 ? fireSoilGrid(data) : null
  const volcanicData = data.volcanic
  const roadDistData = data.roadDist
  const inv2c = 0.5 / c
  const roadEdge = ROAD_FLAT_HALF + ROAD_SHOULDER
  let hasRoad = false
  const copy = (to: number, from: number, dy: number) => {
    const to3 = to * 3, from3 = from * 3
    P[to3] = P[from3]
    P[to3 + 1] = P[from3 + 1] - dy
    P[to3 + 2] = P[from3 + 2]
    N[to3] = N[from3]
    N[to3 + 1] = N[from3 + 1]
    N[to3 + 2] = N[from3 + 2]
    V[to] = V[from]
    RD[to] = RD[from]
  }
  const nM1 = n - 1
  const nM2 = n - 2
  const wrapZ = nM2 * n
  let k = 0
  let pOff = 0
  let minY = Infinity
  let maxY = -Infinity
  for (let z = 0; z <= cells; z++) {
    const iz = z0 + z
    const pz = -half + iz * c
    const rowBase = iz * n
    const downOff = iz > 0 ? -n : wrapZ
    const upOff = iz < nM1 ? n : -wrapZ
    for (let x = 0; x <= cells; x++, k++, pOff += 3) {
      const ix = x0 + x
      const i = rowBase + ix
      const hi = h[i]
      if (hi < minY) minY = hi
      if (hi > maxY) maxY = hi
      P[pOff] = -half + ix * c
      P[pOff + 1] = hi
      P[pOff + 2] = pz
      // Smooth vertex normals from central differences; the shading looks better than the
      // faceted physics normals and differs from them by a few degrees at most. Neighbours
      // wrap across the seam (sample n - 1 is sample 0), so both sides shade alike.
      const l = h[ix > 0 ? i - 1 : i + nM2]
      const r = h[ix < nM1 ? i + 1 : i - nM2]
      const d = h[i + downOff]
      const u = h[i + upOff]
      const dx = (r - l) * inv2c
      const dz = (u - d) * inv2c
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz)
      N[pOff] = -dx * inv
      N[pOff + 1] = inv
      N[pOff + 2] = -dz * inv
      V[k] = soil ? packFireRock(volcanicData[i], soil.corner(ix, iz)) : volcanicData[i]
      const rd = roadDistData[i]
      RD[k] = rd
      if (rd < roadEdge) hasRoad = true
    }
  }
  const v = cells + 1
  const skirtBase = v * v
  for (let j = 0; j <= cells; j++) {
    copy(skirtBase + j, j, SKIRT_DEPTH)
    copy(skirtBase + v + j, cells * v + j, SKIRT_DEPTH)
    copy(skirtBase + 2 * v + j, j * v, SKIRT_DEPTH)
    copy(skirtBase + 3 * v + j, j * v + cells, SKIRT_DEPTH)
  }

  // Steep-only adaptive diagonal split on non-drivable cliff cells (stride 1).
  const idxArr = level0Index.array as Uint32Array
  let pIdx = 0
  let cellIdx = 0
  for (let z = 0; z < cells; z++) {
    const rowBase = z * v
    for (let x = 0; x < cells; x++, cellIdx++) {
      const a = rowBase + x
      const b = a + 1
      const cIdx = a + v
      const e = cIdx + 1
      const clearOfRoad = RD[a] > CLIFF_ROAD_CLEAR
        && RD[b] > CLIFF_ROAD_CLEAR
        && RD[cIdx] > CLIFF_ROAD_CLEAR
        && RD[e] > CLIFF_ROAD_CLEAR
      let flip = false
      if (clearOfRoad && !data.fireShelves) {
        const h00 = P[a * 3 + 1]
        const h10 = P[b * 3 + 1]
        const h01 = P[cIdx * 3 + 1]
        const h11 = P[e * 3 + 1]
        const gx = (h10 - h00 + (h11 - h01)) * inv2c
        const gz = (h01 - h00 + (h11 - h10)) * inv2c
        flip = gx * gx + gz * gz > CLIFF_FLIP_GRAD_SQ
          && Math.abs(h00 - h11) + CLIFF_FLIP_HYST < Math.abs(h10 - h01)
      }
      if (flip) {
        flipped[cellIdx] = 1
        idxArr[pIdx++] = a
        idxArr[pIdx++] = cIdx
        idxArr[pIdx++] = e
        idxArr[pIdx++] = a
        idxArr[pIdx++] = e
        idxArr[pIdx++] = b
      } else {
        flipped[cellIdx] = 0
        idxArr[pIdx++] = a
        idxArr[pIdx++] = cIdx
        idxArr[pIdx++] = b
        idxArr[pIdx++] = b
        idxArr[pIdx++] = cIdx
        idxArr[pIdx++] = e
      }
    }
  }
  // Terrain insets (#762): cells an inset draws itself are left out of the full level (collapsed to
  // one point), so the hidden pit neither doubles its surface nor casts shadows. Coarser levels are
  // drawn only far out and keep every cell.
  if (holes) {
    const whole = n - 1
    for (let z = 0; z < cells; z++) {
      const row = (z0 + z) * whole + x0
      for (let x = 0; x < cells; x++) {
        if (!holes[row + x]) continue
        const k = (z * cells + x) * 6
        idxArr[k + 1] = idxArr[k + 2] = idxArr[k + 3] = idxArr[k + 4] = idxArr[k + 5] = idxArr[k]
      }
    }
  }
  level0Index.needsUpdate = true

  pos.needsUpdate = true
  nor.needsUpdate = true
  vol.needsUpdate = true
  road.needsUpdate = true
  const minX = -half + x0 * c, maxX = minX + cells * c
  const minZ = -half + z0 * c, maxZ = minZ + cells * c
  const boxMinY = minY - SKIRT_DEPTH
  if (!geometry.boundingBox) geometry.boundingBox = new THREE.Box3()
  geometry.boundingBox.min.set(minX, boxMinY, minZ)
  geometry.boundingBox.max.set(maxX, maxY, maxZ)
  if (!geometry.boundingSphere) geometry.boundingSphere = new THREE.Sphere()
  const hx = (maxX - minX) * 0.5, hy = (maxY - boxMinY) * 0.5, hz = (maxZ - minZ) * 0.5
  geometry.boundingSphere.center.set(minX + hx, boxMinY + hy, minZ + hz)
  geometry.boundingSphere.radius = Math.sqrt(hx * hx + hy * hy + hz * hz)

  return {
    err1: chunkErrorMetric(P, cells, Math.min(2, cells)),
    err2: chunkErrorMetric(P, cells, Math.min(4, cells)),
    hasRoad,
  }
}

interface Chunk {
  detail?: CliffDetail
  detailPosArr?: Float32Array
  detailIdxArr?: THREE.TypedArray
  source: TerrainData
  x0: number
  z0: number
  cells: number
  levels: THREE.Mesh[]
  /** The geometry whose attributes all levels share. */
  base: THREE.BufferGeometry
  /** Direct reference to `base`'s position Float32Array for zero-lookup height queries. */
  posArr: Float32Array
  /** Per-chunk level-0 index buffer carrying steep-only adaptive cliff diagonals. */
  level0Index: THREE.BufferAttribute
  /** Compact cell bitmask (`1` = main diagonal `a-e`, `0` = Rapier anti-diagonal `b-c`). */
  flipped: Uint8Array
  /** Geometric error (m) vs stride 2 and stride 4, plus road presence for LOD selection. */
  err1: number
  err2: number
  hasRoad: boolean
  /** Bounding box at the drawn image, used for culling stats and level of detail. */
  box: THREE.Box3
  level: number
  /** World offset of the drawn image from the canonical tile: whole multiples of size. */
  ox: number
  oz: number
  /** Centre of the chunk in the canonical tile, and its horizontal bounding radius. */
  cx: number
  cz: number
  radius: number
  effNearSq: number
  effFarSq: number
  topAngleR: number
  topAngle: number
}

/**
 * `holes`: the inset hole cells of `data` (terrainInsets.ts insetHoleCells), left out of the full
 * level; pass them only where the insets' own surfaces are drawn. Recomputed for a new world by
 * `holesFor` on update.
 */
export function createTerrainMeshes(data: TerrainData, material: THREE.Material, holesFor?: (data: TerrainData) => Uint8Array | null): TerrainMeshes {
  const spanStart = longFrames.start()
  try {
    return buildTerrainMeshes(data, material, holesFor)
  } finally {
    longFrames.end('terrain.mesh.create', spanStart)
  }
}

function buildTerrainMeshes(data: TerrainData, material: THREE.Material, holesFor?: (data: TerrainData) => Uint8Array | null): TerrainMeshes {
  let holes = holesFor ? holesFor(data) : null
  const group = new THREE.Group()
  group.name = 'terrain'
  group.matrixAutoUpdate = false
  group.matrixWorldAutoUpdate = false
  const cellsPerSide = data.resolution - 1
  const cells = Math.min(CHUNK_CELLS, cellsPerSide)
  if (cellsPerSide % cells !== 0) throw new Error(`terrain cells ${cellsPerSide} not a multiple of ${cells}`)
  const perSide = cellsPerSide / cells
  const baseLevel0Template = chunkIndices(cells, 1)
  const sharedCoarse = [
    null,
    new THREE.BufferAttribute(chunkIndices(cells, Math.min(STRIDES[1], cells)), 1),
    new THREE.BufferAttribute(chunkIndices(cells, Math.min(STRIDES[2], cells)), 1),
  ] as const
  const chunks: Chunk[] = []
  let subdivide = cliffSubdiv.value >= 0.5
  const applyDetail = (ch: Chunk) => {
    ch.detail?.geometry.dispose()
    ch.detail = subdivide && !ch.source.fireShelves ? refineCliffs(ch.base, ch.source, ch.x0, ch.z0, cells, CLIFF_ROAD_CLEAR, CLIFF_FLIP_NY) : undefined
    ch.detailPosArr = ch.detail ? (ch.detail.geometry.getAttribute('position').array as Float32Array) : undefined
    ch.detailIdxArr = ch.detail ? ch.detail.geometry.index!.array : undefined
    ch.levels[0].geometry = ch.detail?.geometry ?? ch.base
  }

  for (let cz = 0; cz < perSide; cz++) {
    for (let cx = 0; cx < perSide; cx++) {
      const v = cells + 1
      const verts = v * v + 4 * v
      const base = new THREE.BufferGeometry()
      const posArr = new Float32Array(verts * 3)
      base.setAttribute('position', new THREE.BufferAttribute(posArr, 3))
      base.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(verts * 3), 3))
      base.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(verts), 1))
      base.setAttribute('road', new THREE.BufferAttribute(new Float32Array(verts), 1))
      const level0Index = new THREE.BufferAttribute(new Uint32Array(baseLevel0Template), 1)
      const flipped = new Uint8Array(cells * cells)
      const x0 = cx * cells
      const z0 = cz * cells
      const metrics = fillChunk(base, data, x0, z0, cells, level0Index, flipped, holes)
      const chunk: Chunk = {
        source: data,
        x0,
        z0,
        cells,
        levels: [],
        base,
        posArr,
        level0Index,
        flipped,
        err1: metrics.err1,
        err2: metrics.err2,
        hasRoad: metrics.hasRoad,
        box: new THREE.Box3(),
        level: 0,
        ox: 0,
        oz: 0,
        cx: -data.size / 2 + (cx + 0.5) * cells * data.cell,
        cz: -data.size / 2 + (cz + 0.5) * cells * data.cell,
        radius: Math.SQRT1_2 * cells * data.cell,
        effNearSq: LOD_NEAR * LOD_NEAR,
        effFarSq: LOD_FAR * LOD_FAR,
        topAngleR: 0,
        topAngle: 0,
      }
      chunk.levels = STRIDES.map((_, level) => {
        const g = level === 0 ? base : new THREE.BufferGeometry()
        if (level > 0) for (const name in base.attributes) g.setAttribute(name, base.attributes[name])
        g.setIndex(level === 0 ? level0Index : sharedCoarse[level]!)
        g.boundingBox = base.boundingBox
        g.boundingSphere = base.boundingSphere
        const mesh = new THREE.Mesh(g, material)
        mesh.receiveShadow = true
        // The placeholder sun has one small shadow box that follows the camera, so a
        // terrain-cast shadow would only add self-shadowing acne. Revisit with cascades.
        mesh.castShadow = false
        mesh.matrixAutoUpdate = false
        mesh.matrixWorldAutoUpdate = false
        mesh.updateMatrix()
        mesh.matrixWorld.copy(mesh.matrix)
        mesh.visible = level === 0
        group.add(mesh)
        return mesh
      })
      chunk.box.copy(base.boundingBox!)
      applyDetail(chunk)
      chunks.push(chunk)
    }
  }

  let refErr1 = MIN_REF_ERR1
  let refErr2 = MIN_REF_ERR2
  let lodNear = LOD_NEAR
  let lodFar = LOD_FAR
  let lastLodW = NaN
  let lastLodNear = NaN
  let lastLodFar = NaN
  let thresholdsDirty = true
  const syncLodThresholds = (w: number) => {
    if (!thresholdsDirty && w === lastLodW && lodNear === lastLodNear && lodFar === lastLodFar) return
    thresholdsDirty = false
    lastLodW = w; lastLodNear = lodNear; lastLodFar = lodFar
    const nearFloor = Math.min(lodNear, 48)
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i]
      let effNear = lodNear
      let effFar = lodFar
      if (w > 0) {
        const rawNearMul = Math.min(1.75, Math.max(ch.hasRoad ? 0.9 : 0.45, ch.err1 / refErr1))
        const rawFarMul = Math.min(1.45, Math.max(ch.hasRoad ? 0.85 : 0.48, ch.err2 / refErr2))
        const targetNear = Math.max(nearFloor, lodNear * rawNearMul)
        const targetFar = Math.max(targetNear, lodFar * rawFarMul)
        if (w <= 1) {
          effNear = lodNear + (targetNear - lodNear) * w
          effFar = Math.max(effNear, lodFar + (targetFar - lodFar) * w)
        } else {
          const extra = w - 1
          effNear = Math.min(lodNear * 2.4, targetNear * (1 + extra * 0.4))
          effFar = Math.max(effNear, Math.min(lodFar * 2.0, targetFar * (1 + extra * 0.35)))
        }
      }
      ch.effNearSq = effNear * effNear
      ch.effFarSq = effFar * effFar
    }
  }
  const updateErrorRefs = () => {
    const e1 = chunks.map((ch) => ch.err1).sort((a, b) => a - b)
    const e2 = chunks.map((ch) => ch.err2).sort((a, b) => a - b)
    const p = Math.min(chunks.length - 1, Math.floor(chunks.length * 0.6))
    refErr1 = Math.max(MIN_REF_ERR1, e1[p] ?? 0)
    refErr2 = Math.max(MIN_REF_ERR2, e2[p] ?? 0)
    thresholdsDirty = true
  }
  updateErrorRefs()
  markStaticCurveTree(group)

  const size = data.size
  const halfSize = size * 0.5
  const invSize = 1 / size
  const invCell = 1 / data.cell
  const invCells = 1 / cells
  const wrapShift = new THREE.Vector3()
  /** Move a chunk to the image nearest (x, z). */
  const place = (ch: Chunk, x: number, z: number) => {
    const relX = x - ch.cx, relZ = z - ch.cz
    const ox = relX > -halfSize && relX < halfSize ? 0 : size * Math.round(relX * invSize)
    const oz = relZ > -halfSize && relZ < halfSize ? 0 : size * Math.round(relZ * invSize)
    if (ox === ch.ox && oz === ch.oz) return
    ch.ox = ox
    ch.oz = oz
    const levels = ch.levels
    for (let k = 0; k < levels.length; k++) {
      const m = levels[k]
      m.position.set(ox, 0, oz)
      m.updateMatrix()
      m.matrixWorld.copy(m.matrix)
    }
    ch.box.copy(ch.base.boundingBox!).translate(wrapShift.set(ox, 0, oz))
  }

  let lastCamX = NaN, lastCamY = NaN, lastCamZ = NaN
  let lastCurved = false, lastHx = NaN, lastHz = NaN, lastHR = NaN, lastEyeMargin = NaN
  const invalidateLodCache = () => { lastCamX = NaN }

  return {
    group,
    heightAt(x, z) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return 0
      const wx = x >= -halfSize && x < halfSize ? x : x - size * Math.floor(x * invSize + 0.5)
      const wz = z >= -halfSize && z < halfSize ? z : z - size * Math.floor(z * invSize + 0.5)
      const gx = (wx + halfSize) * invCell
      const gz = (wz + halfSize) * invCell
      const cx = Math.max(0, Math.min(perSide - 1, Math.floor(gx * invCells)))
      const cz = Math.max(0, Math.min(perSide - 1, Math.floor(gz * invCells)))
      const ch = chunks[cz * perSide + cx]
      const stride = Math.min(STRIDES[ch.level], cells)
      const invStride = stride === 1 ? 1 : stride === 2 ? 0.5 : stride === 4 ? 0.25 : 1 / stride
      const lx = gx - ch.x0, lz = gz - ch.z0
      const ix = Math.max(0, Math.min(cells - stride, Math.floor(lx * invStride) * stride))
      const iz = Math.max(0, Math.min(cells - stride, Math.floor(lz * invStride) * stride))
      const fx = (lx - ix) * invStride, fz = (lz - iz) * invStride
      if (stride === 1 && ch.detail) {
        const start = ch.detail.offsets[iz * cells + ix]
        if (start >= 0) {
          const sx = Math.min(1, Math.floor(fx * 2)), sz = Math.min(1, Math.floor(fz * 2))
          const u = fx * 2 - sx, v = fz * 2 - sz
          const posArr = ch.detailPosArr!
          const idxArr = ch.detailIdxArr!
          const first = start + (2 * sz + sx) * 6
          if (u + v <= 1) {
            return posArr[idxArr[first] * 3 + 1] * (1 - u - v)
              + posArr[idxArr[first + 1] * 3 + 1] * v
              + posArr[idxArr[first + 2] * 3 + 1] * u
          }
          return posArr[idxArr[first + 5] * 3 + 1] * (u + v - 1)
            + posArr[idxArr[first + 4] * 3 + 1] * (1 - u)
            + posArr[idxArr[first + 3] * 3 + 1] * (1 - v)
        }
      }
      const posArr = ch.posArr
      const row = cells + 1, i = iz * row + ix
      const h00 = posArr[i * 3 + 1], h10 = posArr[(i + stride) * 3 + 1]
      const h01 = posArr[(i + stride * row) * 3 + 1], h11 = posArr[(i + stride * (row + 1)) * 3 + 1]
      if (stride === 1 && !ch.detail && ch.flipped[iz * cells + ix] === 1) {
        return fz >= fx
          ? h00 + (h11 - h01) * fx + (h01 - h00) * fz
          : h00 + (h10 - h00) * fx + (h11 - h10) * fz
      }
      return fx + fz <= 1 ? h00 + (h10 - h00) * fx + (h01 - h00) * fz
        : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
    },
    update(next) {
      for (const _ of this.updateSteps(next)) { /* One chunk per step. */ }
    },
    *updateSteps(next) {
      holes = holesFor ? holesFor(next) : null
      for (const ch of chunks) {
        const spanStart = longFrames.start()
        try {
          const metrics = fillChunk(ch.base, next, ch.x0, ch.z0, ch.cells, ch.level0Index, ch.flipped, holes)
          ch.err1 = metrics.err1
          ch.source = next
          applyDetail(ch)
          ch.err2 = metrics.err2
          ch.hasRoad = metrics.hasRoad
          ch.box.copy(ch.base.boundingBox!).translate(wrapShift.set(ch.ox, 0, ch.oz))
          ch.topAngleR = 0
          for (const m of ch.levels) {
            m.geometry.boundingBox = ch.base.boundingBox
            m.geometry.boundingSphere = ch.base.boundingSphere
          }
        } finally {
          longFrames.end('terrain.mesh.chunk', spanStart)
        }
        yield
      }
      updateErrorRefs()
      invalidateLodCache()
    },
    updateLod(camera) {
      let changed = false
      if (subdivide !== (cliffSubdiv.value >= 0.5)) {
        subdivide = cliffSubdiv.value >= 0.5
        for (const ch of chunks) applyDetail(ch)
        changed = true
      }
      const w = Math.max(0, Math.min(2, Number(terrainLodError.value)))
      if (thresholdsDirty || w !== lastLodW || lodNear !== lastLodNear || lodFar !== lastLodFar) {
        syncLodThresholds(w)
        changed = true
      }
      const camX = camera.x, camY = camera.y, camZ = camera.z
      if (!Number.isFinite(camX) || !Number.isFinite(camY) || !Number.isFinite(camZ)) return
      const hs = horizonState()
      const curved = hs.invR > 0
      const hx = hs.x, hz = hs.z, hR = hs.R, eyeMargin = hs.eyeAngleMargin
      if (
        !changed
        && camX === lastCamX && camY === lastCamY && camZ === lastCamZ
        && curved === lastCurved
        && (!curved || (hx === lastHx && hz === lastHz && hR === lastHR && eyeMargin === lastEyeMargin))
      ) return
      lastCamX = camX; lastCamY = camY; lastCamZ = camZ
      lastCurved = curved; lastHx = hx; lastHz = hz; lastHR = hR; lastEyeMargin = eyeMargin
      const eyeDist = curved ? eyeMargin * hR : 0
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i]
        place(ch, camX, camZ)
        const b = ch.box
        // On a round world, most chunks are behind the planet: hide them without LOD-switching.
        if (curved) {
          if (ch.topAngleR !== hR) {
            ch.topAngleR = hR
            const top = b.max.y > 0 ? b.max.y : 0
            ch.topAngle = Math.acos(hR / (hR + top + 2)) * hR + ch.radius
          }
          const hdx = ch.cx + ch.ox - hx
          const hdz = ch.cz + ch.oz - hz
          const hDist = eyeDist + ch.topAngle
          if (hdx * hdx + hdz * hdz > hDist * hDist) {
            ch.levels[ch.level].visible = false
            continue
          }
        }
        const dx = camX < b.min.x ? b.min.x - camX : camX > b.max.x ? camX - b.max.x : 0
        const dy = camY < b.min.y ? b.min.y - camY : camY > b.max.y ? camY - b.max.y : 0
        const dz = camZ < b.min.z ? b.min.z - camZ : camZ > b.max.z ? camZ - b.max.z : 0
        const d2 = dx * dx + dy * dy + dz * dz
        const nextLevel = d2 < ch.effNearSq ? 0 : d2 < ch.effFarSq ? 1 : 2
        if (ch.level !== nextLevel) {
          ch.levels[ch.level].visible = false
          ch.level = nextLevel
        }
        ch.levels[ch.level].visible = true
      }
    },
    setLodDistances(near, far) {
      if (!Number.isFinite(near) || !Number.isFinite(far)) return
      lodNear = Math.max(0, near)
      lodFar = Math.max(lodNear, far)
      invalidateLodCache()
    },
    stats(camera) {
      let frustum: THREE.Frustum | null = null
      if (camera) {
        camera.updateMatrixWorld()
        frustum = new THREE.Frustum().setFromProjectionMatrix(
          new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
        )
      }
      const out: TriangleStats = { drawn: 0, full: 0, levels: STRIDES.map(() => 0) }
      for (const ch of chunks) {
        if (frustum && !frustum.intersectsBox(ch.box)) continue
        out.drawn += ch.levels[ch.level].geometry.index!.count / 3
        out.full += ch.levels[0].geometry.index!.count / 3
        out.levels[ch.level]++
      }
      return out
    },
    dispose() {
      for (const ch of chunks) {
        if (ch.detail) ch.base.dispose()
        for (const m of ch.levels) m.geometry.dispose()
      }
    },
  }
}
