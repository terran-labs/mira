/**
 * Opt-in WebGPU Desktop High/Ultra hierarchical 32x32 compute tile culling and
 * 4-byte u32 drawIndirect ID compaction for the primary shading grass layer (#1659).
 *
 * Gated strictly behind `?gpuGrass=1` on desktop WebGPU (`gpuGrassSupported`).
 * When off, on WebGL 2, or on mobile, zero buffers, compute pipelines, or meshes
 * are created.
 *
 * Pipeline per drawn frame (outside any render pass):
 *   1. `resetPass` (1 thread): clears indirect dispatch count and near/far drawIndirect instanceCounts.
 *   2. `tileCullPass` (36 threads = 6x6 grid of 32x32-candidate tiles): frustum + reach culls each
 *      tile's world AABB against the camera view cone and appends surviving tile indices via atomicAdd
 *      into `dispatchIndirect[0]`.
 *   3. `candidateCullPass` (256 threads/workgroup x 4 candidates/thread = 1024 candidates per 32x32 tile,
 *      dispatched indirectly via `dispatchWorkgroupsIndirect(dispatchIndirect)`): reconstructs deterministic
 *      tuft roots from integer cell hashes, evaluates world height/normal, bilinear roadDist, analytic
 *      landing pads, water/shore/slope/treeline, and world allow mask, and compacts surviving tufts as
 *      4-byte u32 IDs into `visibleNearIds` / `visibleFarIds` via atomicAdd on `drawIndirectNear[1]` /
 *      `drawIndirectFar[1]`.
 *   4. Render pass: Near and Far meshes draw via `geometry.setIndirect(drawIndirect)` and reconstruct
 *      origin, normal, yaw, scale, lean, and tint in the vertex shader from the 4-byte u32 ID + shared
 *      worldField storage buffer, feeding directly into `coverMaterialFrom` so SwishField tire bend,
 *      wind, vegBlend, shared distance fog, and 0 extra fragment samplers are preserved identically.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, atomicAdd, atomicStore, attribute, bitAnd, bitOr, bitXor, bitcast,
  computeKernel, float, fract, instanceIndex, int, localId, max, min,
  mix, normalize, renderGroup, select, shiftLeft, shiftRight, storage, uint, uniform,
  uniformArray, vec2, vec3, vec4, workgroupId,
} from 'three/tsl'
import { flashSwitches } from '../../core/flashSwitches'
import { resolvedQualityProfile } from '../../core/quality'
import { wrapCoord } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import type { HeightSampler } from './sampler'
import type { LayerSpec } from './flora'
import type { TerrainMaterial } from './material'
import { PAD_VEGETATION_CLEAR, PAD_VEGETATION_FEATHER } from './roadConstants'
import { RUT_HALF_TRACK } from './ruts'

/** Tile side in candidate cells (32x32 = 1024 candidates per tile). */
export const GPU_GRASS_TILE_SIZE = 32
/** Tiles per side around the camera (6x6 = 36 tiles -> 192x192 = 36,864 candidates at 0.8 m = 153.6 m square). */
export const GPU_GRASS_TILES_SIDE = 6
export const GPU_GRASS_TILE_COUNT = GPU_GRASS_TILES_SIDE * GPU_GRASS_TILES_SIDE
export const GPU_GRASS_GRID_N = GPU_GRASS_TILE_SIZE * GPU_GRASS_TILES_SIDE
export const GPU_GRASS_WORKGROUP_SIZE = 256
export const GPU_GRASS_CANDIDATES_PER_THREAD = (GPU_GRASS_TILE_SIZE * GPU_GRASS_TILE_SIZE) / GPU_GRASS_WORKGROUP_SIZE

/** Tight visible-instance caps matching Mira's Desktop High/Ultra grass density budget (full grid = zero overflow). */
export const GPU_GRASS_MAX_NEAR = GPU_GRASS_GRID_N * GPU_GRASS_GRID_N
export const GPU_GRASS_MAX_FAR = GPU_GRASS_GRID_N * GPU_GRASS_GRID_N
export const GPU_GRASS_MAX_PADS = 8
/** Minimum `cover.density` required to run the Desktop High/Ultra probe (`COVER_LEVELS[3].density = 0.8`). */
export const GPU_GRASS_MIN_DENSITY = 0.79

const ROAD_CLEAR = 7.5
const TRACK_CROWN = 0.6
const TRACK_RUTS = RUT_HALF_TRACK + 0.75
const TRACK_CLEAR = 4.5
const PAD_CLEAR_2 = PAD_VEGETATION_CLEAR * PAD_VEGETATION_CLEAR
const PAD_FEATHER_2 = PAD_VEGETATION_FEATHER * PAD_VEGETATION_FEATHER
const ROAD_SCALE_MULT = 1000
const MAX_ROAD_ENCODE = 64

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
type ComputeNodeLike = { dispose: () => void }
type ComputeBackendLike = { isWebGPUBackend?: boolean; device?: { limits?: Record<string, number> } }
export type ComputeRendererLike = {
  backend?: unknown
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  compute?: (node: any, dispatchSize?: any) => unknown
}

/**
 * Inputs shape expected by `groundcover.ts`'s `coverMaterialFrom`.
 * Kept structurally identical so `gpuGrassCompute.ts` stays decoupled while reusing 100% of
 * `coverMaterialFrom`'s SwishField, wind, vegBlend, fog, and lighting graph.
 */
export interface GpuGrassMaterialInputs {
  origin: THREE.Node<'vec3'>
  param: THREE.Node<'vec4'>
  plantTint: THREE.Node<'vec3'>
  groundAttr: THREE.Node<'vec4'>
  local: THREE.Node<'vec3'>
  baseColor: THREE.Node<'vec3'>
  trackFoot: THREE.Node<'float'>
  shape: THREE.Node<'vec4'>
  drawnReach: THREE.Node<'float'>
  invBandReach: THREE.Node<'float'>
  invFarReach: THREE.Node<'float'>
  stands?: THREE.Node<'float'>
}

export interface GpuGrassWorldMaskSampler {
  /** Returns 0..1 grass allowance at terrain vertex (wx, wz) with exact height y (0 = suppressed). */
  allowAt(wx: number, wz: number, y: number, roadDist: number): number
}

export interface GpuGrassConfig {
  spec: LayerSpec
  seed: number
  sampler: HeightSampler
  nearShape: THREE.BufferGeometry
  farShape: THREE.BufferGeometry | null
  look: TerrainMaterial | null
  coverMap: THREE.Texture | null
  tracks: boolean
  dryMargin: number
  slopeMin: number
  maxHeight: number
  sea: number
  heightCapScale: number
  tintLo: readonly [number, number, number]
  tintHi: readonly [number, number, number]
  scaleBase: number
  scaleSpan: number
  standsValue: number
  hasStands: boolean
  reachScaleNode: THREE.Node<'float'>
  invReachScaleNode: THREE.Node<'float'>
  thinStartNode: THREE.Node<'float'>
  thinSpanNode: THREE.Node<'float'>
  maskSampler: GpuGrassWorldMaskSampler
  createMaterial: (
    inputs: GpuGrassMaterialInputs,
    look: TerrainMaterial | null,
    coverMap: THREE.Texture | null,
    ownName: string,
  ) => THREE.MeshStandardNodeMaterial
}

export interface GpuGrassStats {
  active: boolean
  gridN: number
  tileSize: number
  tileCount: number
  maxNear: number
  maxFar: number
  worldFieldRes: number
  worldFieldBytes: number
  dynamicBufferBytes: number
  totalVramBytes: number
  bakeMs: number
  dispatches: number
  disposed: boolean
}

/**
 * True only when `?gpuGrass=1` is enabled, device profile is desktop (never mobile/phone),
 * and the renderer is WebGPU with compute + sufficient storage buffers.
 */
export function gpuGrassSupported(
  renderer: ComputeRendererLike | null | undefined,
  switches = flashSwitches,
  profile: string = resolvedQualityProfile(),
): boolean {
  if (!switches.gpuGrass1) return false
  if (profile === 'mobile') return false
  const backend = renderer?.backend as ComputeBackendLike | undefined
  if (!backend?.isWebGPUBackend) return false
  if (typeof renderer?.compute !== 'function') return false
  const limits = backend.device?.limits
  if (!limits) return true
  const perStage = limits.maxStorageBuffersPerShaderStage ?? 8
  const vertexStage = limits.maxStorageBuffersInVertexStage
  return perStage >= 6 && (vertexStage === undefined || vertexStage >= 2)
}

/** Deterministic 32-bit cell hash (matches `phash2` periodic wrap semantics cleanly in WGSL & JS). */
export function hashGrassCellCpu(cx: number, cz: number, seed: number, cells: number): number {
  const rx = ((cx % cells) + cells) % cells
  const rz = ((cz % cells) + cells) % cells
  let h = (Math.imul(rx, 374761393) + Math.imul(rz, 668265263) + Math.imul(seed | 0, 1442695041)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return (h ^ (h >>> 16)) >>> 0
}

/**
 * Pack world terrain heights, road distances, world allow mask, and volcanic channel into
 * a compact 8-byte/vertex `Uint32Array` storage buffer (`word0 = f32 height bits`,
 * `word1 = roadDist_u16 | (allow_u8 << 16) | (volcanic_u8 << 24)`).
 */
export function bakeGpuGrassWorldField(
  data: TerrainData,
  maskSampler: GpuGrassWorldMaskSampler,
): { packed: Uint32Array; allowBytes: Uint8Array; res: number; bakeMs: number } {
  const t0 = performance.now()
  const srcRes = data.resolution
  // Cap at 513x513 (~2.01 MiB) even when ?gridStep=2 produces a 1025x1025 heightfield.
  const stride = srcRes > 513 ? 2 : 1
  const res = stride === 1 ? srcRes : ((srcRes - 1) >> 1) + 1
  const packed = new Uint32Array(res * res * 2)
  const allowBytes = new Uint8Array(res * res)
  const f32View = new Float32Array(1)
  const u32View = new Uint32Array(f32View.buffer)
  const half = data.size * 0.5
  const cell = data.cell * stride
  const heights = data.heights
  const roadDist = data.roadDist
  const volcanic = data.volcanic

  // Evaluate expensive world exclusion masks on a 2x stride when res > 257 (~66k vs ~263k samples,
  // 4x faster world build) while keeping exact 513x513 terrain heights, roadDist, and volcanic channels.
  const allowStep = res > 257 ? 2 : 1
  for (let iz = 0; iz < res; iz += allowStep) {
    const sz = Math.min(srcRes - 1, iz * stride)
    const wz = iz * cell - half
    const srcRow = sz * srcRes
    const dstRow = iz * res
    for (let ix = 0; ix < res; ix += allowStep) {
      const sx = Math.min(srcRes - 1, ix * stride)
      const si = srcRow + sx
      const di = dstRow + ix
      const wx = ix * cell - half
      const y = heights[si]
      const rd = roadDist[si]
      const allow = Math.max(0, Math.min(1, maskSampler.allowAt(wx, wz, y, rd)))
      allowBytes[di] = Math.round(allow * 255) & 0xff
    }
  }
  if (allowStep === 2) {
    // Fill odd columns on even rows, then odd rows; conservative zero if any neighbor is hard-excluded (0).
    for (let iz = 0; iz < res; iz += 2) {
      const row = iz * res
      for (let ix = 1; ix < res - 1; ix += 2) {
        const a = allowBytes[row + ix - 1], b = allowBytes[row + ix + 1]
        allowBytes[row + ix] = a === 0 || b === 0 ? 0 : (a + b) >> 1
      }
    }
    for (let iz = 1; iz < res - 1; iz += 2) {
      const r0 = (iz - 1) * res, r1 = iz * res, r2 = (iz + 1) * res
      for (let ix = 0; ix < res; ix++) {
        const a = allowBytes[r0 + ix], b = allowBytes[r2 + ix]
        allowBytes[r1 + ix] = a === 0 || b === 0 ? 0 : (a + b) >> 1
      }
    }
  }

  for (let iz = 0; iz < res; iz++) {
    const sz = Math.min(srcRes - 1, iz * stride)
    const srcRow = sz * srcRes
    const dstRow = iz * res
    for (let ix = 0; ix < res; ix++) {
      const sx = Math.min(srcRes - 1, ix * stride)
      const si = srcRow + sx
      const di = dstRow + ix
      const y = heights[si]
      const rd = roadDist[si]
      const allowU8 = allowBytes[di]
      const roadU16 = Math.round(Math.max(0, Math.min(MAX_ROAD_ENCODE, rd)) * ROAD_SCALE_MULT) & 0xffff
      const volcU8 = Math.round(Math.max(0, Math.min(1, volcanic[si] ?? 0)) * 255) & 0xff
      f32View[0] = y
      packed[di * 2] = u32View[0]
      packed[di * 2 + 1] = (roadU16 | (allowU8 << 16) | (volcU8 << 24)) >>> 0
    }
  }
  return { packed, allowBytes, res, bakeMs: performance.now() - t0 }
}

/** Pack up to `GPU_GRASS_MAX_PADS` landing pad positions for exact analytic WGSL pad culling. */
function collectPadUniforms(data: TerrainData): { pads: THREE.Vector4[]; count: number } {
  const pads = Array.from({ length: GPU_GRASS_MAX_PADS }, () => new THREE.Vector4(0, 0, -1, 0))
  const spawns = data.layout.spawns
  const count = Math.min(GPU_GRASS_MAX_PADS, spawns.length)
  for (let i = 0; i < count; i++) {
    pads[i].set(spawns[i].x, spawns[i].z, PAD_CLEAR_2, PAD_FEATHER_2)
  }
  return { pads, count }
}

/** Clone a plant shape's vertex buffers into a standalone BufferGeometry safe for `setIndirect`. */
function cloneIndirectGeometry(shape: THREE.BufferGeometry, name: string): {
  geometry: THREE.BufferGeometry
  indexCount: number
  indexed: boolean
} {
  const g = new THREE.BufferGeometry()
  g.name = name
  if (shape.index) g.setIndex(shape.index)
  for (const [key, attr] of Object.entries(shape.attributes)) g.setAttribute(key, attr)
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity)
  g.boundingBox = new THREE.Box3(
    new THREE.Vector3(-Infinity, -Infinity, -Infinity),
    new THREE.Vector3(Infinity, Infinity, Infinity),
  )
  const indexed = shape.index !== null
  const indexCount = indexed ? shape.index!.count : shape.getAttribute('position').count
  return { geometry: g, indexCount, indexed }
}

/** Helper: deterministic hash in WGSL matching `hashGrassCellCpu`. */
function hashCellTsl(cx: N, cz: N, seedU: N, cellsU: N): N {
  const ci = int(cellsU)
  const rx = uint(cx.mod(ci).add(ci).mod(ci))
  const rz = uint(cz.mod(ci).add(ci).mod(ci))
  const h0 = rx.mul(uint(374761393)).add(rz.mul(uint(668265263))).add(seedU.mul(uint(1442695041)))
  const h1 = bitXor(h0, shiftRight(h0, uint(13))).mul(uint(1274126177))
  return bitXor(h1, shiftRight(h1, uint(16)))
}

/** Helper: extract 10-bit normalized float [0, 1) from a u32 hash at bit shift `bit`. */
function unitHashTsl(h: N, bit: number): N {
  return float(bitAnd(shiftRight(h, uint(bit)), uint(1023))).mul(1 / 1024)
}

/**
 * Self-contained hierarchical 32x32 compute culling + 4-byte u32 compaction + drawIndirect
 * engine for the primary shading grass layer.
 */
export class GpuGrassCompute {
  private static made = 0
  readonly meshes: THREE.Mesh[] = []
  private readonly nearMesh: THREE.Mesh
  private readonly farMesh: THREE.Mesh | null = null
  private readonly nearGeo: THREE.BufferGeometry
  private readonly farGeo: THREE.BufferGeometry | null = null
  private readonly nearMat: THREE.MeshStandardNodeMaterial
  private readonly farMat: THREE.MeshStandardNodeMaterial | null = null

  private readonly worldFieldAttr: THREE.StorageBufferAttribute
  private readonly activeTilesAttr: THREE.StorageBufferAttribute
  private readonly dispatchIndirectAttr: THREE.IndirectStorageBufferAttribute
  private readonly visibleNearAttr: THREE.StorageBufferAttribute
  private readonly visibleFarAttr: THREE.StorageBufferAttribute
  private readonly drawIndirectNearAttr: THREE.IndirectStorageBufferAttribute
  private readonly drawIndirectFarAttr: THREE.IndirectStorageBufferAttribute

  private readonly resetPass: ComputeNodeLike
  private readonly tileCullPass: ComputeNodeLike
  private readonly candidateCullPass: ComputeNodeLike

  // Dynamic frame uniforms updated once per frame (zero allocations).
  private readonly uGridOrigin = uniform(new THREE.Vector2(0, 0)).setGroup(renderGroup)
  private readonly uCamPos = uniform(new THREE.Vector3(0, 0, 0)).setGroup(renderGroup)
  private readonly uViewMat = uniform(new THREE.Matrix4()).setGroup(renderGroup)
  private readonly uAmount = uniform(1).setGroup(renderGroup)
  private readonly uLodSplit2 = uniform(24 * 24).setGroup(renderGroup)
  private readonly uReach = uniform(70.4).setGroup(renderGroup)
  private readonly uThinStart = uniform(0.5).setGroup(renderGroup)
  private readonly uThinSpan = uniform(0.45).setGroup(renderGroup)
  private readonly uSeaDry = uniform(0).setGroup(renderGroup)

  readonly worldFieldRes: number
  readonly worldFieldBytes: number
  readonly dynamicBufferBytes: number
  readonly bakeMs: number
  private readonly allowBytes: Uint8Array
  private readonly worldSize: number
  private readonly spacing: number
  private readonly reach: number
  private readonly dryMargin: number
  private readonly hasFar: boolean
  private dispatches = 0
  private disposed = false
  private lastCoverLowX = Number.NaN
  private lastCoverLowZ = Number.NaN

  constructor(cfg: GpuGrassConfig) {
    const idTag = ++GpuGrassCompute.made
    const data = cfg.sampler.data
    this.worldSize = data.size
    this.spacing = cfg.spec.spacing
    this.reach = cfg.spec.n * cfg.spec.spacing * 0.5
    this.dryMargin = cfg.dryMargin
    this.hasFar = cfg.farShape !== null

    // 1. Bake compact world height + roadDist + allowMask + volcanic buffer once on world build.
    const baked = bakeGpuGrassWorldField(data, cfg.maskSampler)
    this.worldFieldRes = baked.res
    this.allowBytes = baked.allowBytes
    this.bakeMs = baked.bakeMs
    this.worldFieldBytes = baked.packed.byteLength
    this.worldFieldAttr = new THREE.StorageBufferAttribute(baked.packed, 1)

    // 2. Allocate compact 4-byte u32 ID buffers and indirect dispatch/draw argument buffers.
    const nearBuilt = cloneIndirectGeometry(cfg.nearShape, `gpu-grass-near-${idTag}`)
    this.nearGeo = nearBuilt.geometry
    const farBuilt = cfg.farShape ? cloneIndirectGeometry(cfg.farShape, `gpu-grass-far-${idTag}`) : null
    this.farGeo = farBuilt?.geometry ?? null

    this.activeTilesAttr = new THREE.StorageBufferAttribute(new Uint32Array(GPU_GRASS_TILE_COUNT), 1)
    this.dispatchIndirectAttr = new THREE.IndirectStorageBufferAttribute(new Uint32Array([0, 1, 1]), 1)
    this.visibleNearAttr = new THREE.StorageBufferAttribute(new Uint32Array(GPU_GRASS_MAX_NEAR), 1)
    this.visibleFarAttr = new THREE.StorageBufferAttribute(new Uint32Array(GPU_GRASS_MAX_FAR), 1)

    // Initialize indirect draw buffers with instanceCount=1 so covered precompile builds the pipeline.
    const nearArgs = nearBuilt.indexed
      ? new Uint32Array([nearBuilt.indexCount, 1, 0, 0, 0])
      : new Uint32Array([nearBuilt.indexCount, 1, 0, 0])
    const farArgs = farBuilt
      ? (farBuilt.indexed ? new Uint32Array([farBuilt.indexCount, 1, 0, 0, 0]) : new Uint32Array([farBuilt.indexCount, 1, 0, 0]))
      : new Uint32Array([0, 0, 0, 0, 0])
    this.drawIndirectNearAttr = new THREE.IndirectStorageBufferAttribute(nearArgs, 1)
    this.drawIndirectFarAttr = new THREE.IndirectStorageBufferAttribute(farArgs, 1)

    this.dynamicBufferBytes =
      this.activeTilesAttr.array.byteLength
      + this.dispatchIndirectAttr.array.byteLength
      + this.visibleNearAttr.array.byteLength
      + this.visibleFarAttr.array.byteLength
      + this.drawIndirectNearAttr.array.byteLength
      + this.drawIndirectFarAttr.array.byteLength

    // Storage nodes: atomic for indirect counters, read-write for compaction, read-only for vertex/reads.
    const worldRO = storage(this.worldFieldAttr, 'uint').toReadOnly()
    const activeTilesRW = storage(this.activeTilesAttr, 'uint')
    const activeTilesRO = storage(this.activeTilesAttr, 'uint').toReadOnly()
    const dispatchAtomic = storage(this.dispatchIndirectAttr, 'uint').toAtomic()
    const drawNearAtomic = storage(this.drawIndirectNearAttr, 'uint').toAtomic()
    const drawFarAtomic = storage(this.drawIndirectFarAttr, 'uint').toAtomic()
    const visibleNearRW = storage(this.visibleNearAttr, 'uint')
    const visibleFarRW = storage(this.visibleFarAttr, 'uint')
    const visibleNearRO = storage(this.visibleNearAttr, 'uint').toReadOnly()
    const visibleFarRO = storage(this.visibleFarAttr, 'uint').toReadOnly()

    const res = baked.res
    const maxIdx = res - 1
    const worldSize = data.size
    const halfWorld = worldSize * 0.5
    const invWorldCell = (res - 1) / worldSize
    const worldCellMeters = worldSize / (res - 1)
    const cellsPerTile = Math.max(1, Math.round(worldSize / cfg.spec.spacing))
    const seedU = uint(cfg.seed >>> 0)
    const seed3U = uint((cfg.seed + 3) >>> 0)
    const seed5U = uint((cfg.seed + 5) >>> 0)
    const seed7U = uint((cfg.seed + 7) >>> 0)
    const cellsU = uint(cellsPerTile)
    const spacingF = float(cfg.spec.spacing)
    const { pads, count: padCount } = collectPadUniforms(data)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const padsNode: any = uniformArray(pads, 'vec4')

    /** Wrap world coordinate into [-halfWorld, halfWorld) in TSL. */
    const wrapWorldTsl = (v: N): N => {
      const shifted = v.add(halfWorld).div(worldSize)
      return fract(shifted).mul(worldSize).sub(halfWorld)
    }

    /** Sample packed worldField at grid vertex (ix, iz) -> vec4(height, roadDist, allow, volcanic). */
    const sampleVertex = (ix: N, iz: N): N => {
      const cx = ix.clamp(int(0), int(maxIdx))
      const cz = iz.clamp(int(0), int(maxIdx))
      const base = uint(cz.mul(int(res)).add(cx)).mul(uint(2))
      const w0 = worldRO.element(base)
      const w1 = worldRO.element(base.add(uint(1)))
      const h = bitcast(w0, 'float') as N
      const road = float(bitAnd(w1, uint(0xffff))).mul(1 / ROAD_SCALE_MULT)
      const allow = float(bitAnd(shiftRight(w1, uint(16)), uint(0xff))).mul(1 / 255)
      const volc = float(bitAnd(shiftRight(w1, uint(24)), uint(0xff))).mul(1 / 255)
      return vec4(h, road, allow, volc) as N
    }

    /** Bilinear sample of worldField at world (x, z) -> vec4(height, roadDist, allow, volcanic). */
    const sampleWorld = Fn(([xIn, zIn]: [N, N]) => {
      const wx = wrapWorldTsl(xIn)
      const wz = wrapWorldTsl(zIn)
      const fx = wx.add(halfWorld).mul(invWorldCell).clamp(0, maxIdx - 0.001)
      const fz = wz.add(halfWorld).mul(invWorldCell).clamp(0, maxIdx - 0.001)
      const ix = int(fx).toVar()
      const iz = int(fz).toVar()
      const tx = fx.sub(float(ix)).toVar()
      const tz = fz.sub(float(iz)).toVar()
      const s00 = sampleVertex(ix, iz).toVar()
      const s10 = sampleVertex(ix.add(int(1)), iz).toVar()
      const s01 = sampleVertex(ix, iz.add(int(1))).toVar()
      const s11 = sampleVertex(ix.add(int(1)), iz.add(int(1))).toVar()
      const a = mix(s00, s10, tx)
      const b = mix(s01, s11, tx)
      const res: N = mix(a, b, tz).toVar()
      // Hard-excluded grid corners (allow === 0: rivers, raised lakes, lava banks, boulders, caves,
      // monuments, space base, tree trunks) never bleed grass across a cell boundary.
      const hardBlock = min(min(s00.z, s10.z), min(s01.z, s11.z))
      return vec4(res.x, res.y, select(hardBlock.lessThanEqual(0.0001), float(0), res.z), res.w)
    })

    /** Finite-difference terrain normal at world (x, z) from worldField heights. */
    const sampleNormal = Fn(([xIn, zIn]: [N, N]) => {
      const step = float(Math.max(1.5, worldCellMeters * 0.5))
      const hL = sampleWorld(xIn.sub(step), zIn).x
      const hR = sampleWorld(xIn.add(step), zIn).x
      const hD = sampleWorld(xIn, zIn.sub(step)).x
      const hU = sampleWorld(xIn, zIn.add(step)).x
      return normalize(vec3(hL.sub(hR), step.mul(2), hD.sub(hU)))
    })

    // ------------------------------------------------------------------
    // Pass 0: Reset indirect dispatch and draw counts on GPU (1 thread)
    // ------------------------------------------------------------------
    const resetFn = Fn(() => {
      atomicStore(dispatchAtomic.element(uint(0)), uint(0))
      atomicStore(dispatchAtomic.element(uint(1)), uint(1))
      atomicStore(dispatchAtomic.element(uint(2)), uint(1))
      atomicStore(drawNearAtomic.element(uint(0)), uint(nearBuilt.indexCount))
      atomicStore(drawNearAtomic.element(uint(1)), uint(0))
      atomicStore(drawNearAtomic.element(uint(2)), uint(0))
      atomicStore(drawNearAtomic.element(uint(3)), uint(0))
      if (nearArgs.length > 4) atomicStore(drawNearAtomic.element(uint(4)), uint(0))
      if (farBuilt) {
        atomicStore(drawFarAtomic.element(uint(0)), uint(farBuilt.indexCount))
        atomicStore(drawFarAtomic.element(uint(1)), uint(0))
        atomicStore(drawFarAtomic.element(uint(2)), uint(0))
        atomicStore(drawFarAtomic.element(uint(3)), uint(0))
        if (farArgs.length > 4) atomicStore(drawFarAtomic.element(uint(4)), uint(0))
      }
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.resetPass = (resetFn as any)().compute(1, [1]) as ComputeNodeLike

    // ------------------------------------------------------------------
    // Pass 1: Hierarchical 32x32 tile frustum + reach culling (36 threads)
    // ------------------------------------------------------------------
    const tileCullFn = Fn(() => {
      const tileIdx = instanceIndex
      If(tileIdx.lessThan(uint(GPU_GRASS_TILE_COUNT)), () => {
        const tz = tileIdx.div(uint(GPU_GRASS_TILES_SIDE))
        const tx = tileIdx.sub(tz.mul(uint(GPU_GRASS_TILES_SIDE)))
        const tileSpan = float(GPU_GRASS_TILE_SIZE * cfg.spec.spacing)
        const x0 = this.uGridOrigin.x.add(float(tx.mul(uint(GPU_GRASS_TILE_SIZE)))).mul(spacingF).toVar()
        const z0 = this.uGridOrigin.y.add(float(tz.mul(uint(GPU_GRASS_TILE_SIZE)))).mul(spacingF).toVar()
        const x1 = x0.add(tileSpan).toVar()
        const z1 = z0.add(tileSpan).toVar()
        const xm = x0.add(x1).mul(0.5).toVar()
        const zm = z0.add(z1).mul(0.5).toVar()

        // Reach test: closest point on tile XZ AABB to camera must be within drawnReach + slack.
        const nearX = this.uCamPos.x.clamp(x0, x1)
        const nearZ = this.uCamPos.z.clamp(z0, z1)
        const rdx = nearX.sub(this.uCamPos.x)
        const rdz = nearZ.sub(this.uCamPos.z)
        const maxR = this.uReach.mul(0.95).add(4.0).toVar()
        If(rdx.mul(rdx).add(rdz.mul(rdz)).lessThanEqual(maxR.mul(maxR)), () => {
          // Sample tile terrain heights (4 corners + center) with generous vertical padding.
          const h00 = sampleWorld(x0, z0).x
          const h10 = sampleWorld(x1, z0).x
          const h01 = sampleWorld(x0, z1).x
          const h11 = sampleWorld(x1, z1).x
          const hcc = sampleWorld(xm, zm).x
          const yLo = min(min(min(h00, h10), min(h01, h11)), hcc).sub(18.0).toVar()
          const yHi = max(max(max(h00, h10), max(h01, h11)), hcc).add(18.0).toVar()

          // Near disc (within 12 m of camera) always passes tile cull so close tufts never clip.
          const keep = uint(0).toVar()
          If(rdx.mul(rdx).add(rdz.mul(rdz)).lessThan(144.0), () => {
            keep.assign(uint(1))
          }).Else(() => {
            // Test all 8 tile AABB corners against the shader's wide horizontal view cone (+3 m slack).
            const allBehind = uint(1).toVar()
            const allRight = uint(1).toVar()
            const allLeft = uint(1).toVar()
            const slack = float(3.5)
            Loop(8, ({ i }: { i: N }) => {
              const iu = uint(i)
              const cx = select(bitAnd(iu, uint(1)).notEqual(uint(0)), x1, x0)
              const cz = select(bitAnd(iu, uint(2)).notEqual(uint(0)), z1, z0)
              const cy = select(bitAnd(iu, uint(4)).notEqual(uint(0)), yHi, yLo)
              const vp = this.uViewMat.mul(vec4(cx, cy, cz, 1.0)).toVar()
              If(vp.z.lessThanEqual(float(2.5).add(slack)), () => { allBehind.assign(uint(0)) })
              const edge = max(float(5.0), float(5.0).sub(vp.z.mul(1.85))).add(slack).toVar()
              If(vp.x.lessThanEqual(edge), () => { allRight.assign(uint(0)) })
              If(vp.x.negate().lessThanEqual(edge), () => { allLeft.assign(uint(0)) })
            })
            If(allBehind.equal(uint(0)).and(allRight.equal(uint(0))).and(allLeft.equal(uint(0))), () => {
              keep.assign(uint(1))
            })
          })

          If(keep.equal(uint(1)), () => {
            const slot = atomicAdd(dispatchAtomic.element(uint(0)), uint(1))
            If(slot.lessThan(uint(GPU_GRASS_TILE_COUNT)), () => {
              activeTilesRW.element(slot).assign(tileIdx)
            })
          })
        })
      })
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.tileCullPass = (tileCullFn as any)().compute(GPU_GRASS_TILE_COUNT, [GPU_GRASS_TILE_COUNT]) as ComputeNodeLike

    // ------------------------------------------------------------------
    // Pass 2: Per-candidate mask + frustum + LOD culling & 4-byte u32 ID compaction
    // Dispatched indirectly via `dispatchWorkgroupsIndirect(dispatchIndirect)` (1 WG per active 32x32 tile).
    // ------------------------------------------------------------------
    const tracksFlag = cfg.tracks
    const slopeMinF = float(cfg.slopeMin)
    const maxHeightF = float(cfg.maxHeight)
    const hasFarFlag = this.hasFar

    const candidateCullFn = Fn(() => {
      const activeIdx = workgroupId.x
      const tileIdx = activeTilesRO.element(activeIdx).toVar()
      const tileZ = tileIdx.div(uint(GPU_GRASS_TILES_SIDE))
      const tileX = tileIdx.sub(tileZ.mul(uint(GPU_GRASS_TILES_SIDE)))
      const tileBaseX = tileX.mul(uint(GPU_GRASS_TILE_SIZE))
      const tileBaseZ = tileZ.mul(uint(GPU_GRASS_TILE_SIZE))
      const tid = localId.x

      Loop(GPU_GRASS_CANDIDATES_PER_THREAD, ({ i }: { i: N }) => {
        const localIdx = tid.add(uint(i).mul(uint(GPU_GRASS_WORKGROUP_SIZE)))
        const inZ = localIdx.div(uint(GPU_GRASS_TILE_SIZE))
        const inX = localIdx.sub(inZ.mul(uint(GPU_GRASS_TILE_SIZE)))
        const lx = tileBaseX.add(inX).toVar()
        const lz = tileBaseZ.add(inZ).toVar()

        const cx = int(this.uGridOrigin.x).add(int(lx)).toVar()
        const cz = int(this.uGridOrigin.y).add(int(lz)).toVar()

        // 1. Density early reject (matches Layer.tryPlantCell amount roll).
        const hAmt = hashCellTsl(cx, cz, seed3U, cellsU)
        If(this.uAmount.greaterThan(0.001).and(unitHashTsl(hAmt, 3).lessThanEqual(this.uAmount)), () => {
          const h = hashCellTsl(cx, cz, seedU, cellsU).toVar()
          const wx = float(cx).add(0.1).add(unitHashTsl(h, 0).mul(0.8)).mul(spacingF).toVar()
          const wz = float(cz).add(0.1).add(unitHashTsl(h, 10).mul(0.8)).mul(spacingF).toVar()

          // 2. Reach + stochastic distance thinning early reject (before sampling terrain).
          const yaw = unitHashTsl(h, 14).mul(Math.PI * 2)
          const pick = fract(yaw.mul(1.37))
          const goneAt = pick.mul(this.uThinSpan).add(this.uThinStart).mul(this.uReach).toVar()
          const dxCam = wx.sub(this.uCamPos.x)
          const dzCam = wz.sub(this.uCamPos.z)
          const d2XZ = dxCam.mul(dxCam).add(dzCam.mul(dzCam)).toVar()

          If(d2XZ.lessThan(goneAt.mul(goneAt)), () => {
            // 3. Analytic landing-pad suppression + feathering (sub-centimetre exact).
            const padKeep = uint(1).toVar()
            const roadScale = float(1.0).toVar()
            if (padCount > 0) {
              const wwx = wrapWorldTsl(wx).toVar()
              const wwz = wrapWorldTsl(wz).toVar()
              const minPadD2 = float(1e9).toVar()
              Loop({ start: 0, end: int(padCount), type: 'int', condition: '<', name: 'pi' } as never, ({ pi }: N) => {
                const pad = padsNode.element(pi)
                const pdx = wrapWorldTsl(wwx.sub(pad.x))
                const pdz = wrapWorldTsl(wwz.sub(pad.y))
                const pd2 = pdx.mul(pdx).add(pdz.mul(pdz)).toVar()
                If(pd2.lessThan(pad.z), () => { padKeep.assign(uint(0)) })
                If(pd2.lessThan(minPadD2), () => { minPadD2.assign(pd2) })
              })
              If(padKeep.equal(uint(1)).and(minPadD2.lessThan(float(PAD_FEATHER_2))), () => {
                const t = minPadD2.sqrt().sub(PAD_VEGETATION_CLEAR).mul(1 / (PAD_VEGETATION_FEATHER - PAD_VEGETATION_CLEAR)).clamp(0, 1).toVar()
                const hPad = hashCellTsl(cx, cz, seed7U, cellsU)
                If(unitHashTsl(hPad, 9).greaterThan(t.mul(t).mul(float(3).sub(t.mul(2)))), () => {
                  padKeep.assign(uint(0))
                }).Else(() => {
                  roadScale.assign(min(roadScale, float(0.55).add(t.mul(0.45))))
                })
              })
            }

            If(padKeep.equal(uint(1)), () => {
              // 4. Sample packed worldField (height, roadDist, allowMask, volcanic).
              const wf = sampleWorld(wx, wz).toVar()
              const wy = wf.x.toVar()
              const road = wf.y.toVar()
              const allow = wf.z.toVar()

              // Exact shoreline, treeline, and world mask gate.
              const alive = uint(1).toVar()
              If(wy.lessThan(this.uSeaDry).or(wy.greaterThan(maxHeightF)).or(allow.lessThan(0.18)), () => {
                alive.assign(uint(0))
              })

              // Stochastic thinning against baked allow mask (meadow/valley/rock/snow/shelter).
              If(alive.equal(uint(1)).and(unitHashTsl(h, 11).greaterThan(allow)), () => {
                alive.assign(uint(0))
              })

              // Exact road / worn-track mask matching groundcover.ts roadDistAt rules.
              If(alive.equal(uint(1)), () => {
                if (!tracksFlag) {
                  If(road.lessThan(float(ROAD_CLEAR)), () => { alive.assign(uint(0)) })
                } else {
                  If(road.lessThan(float(TRACK_CROWN)), () => {
                    roadScale.assign(min(roadScale, float(0.45)))
                  }).ElseIf(road.lessThan(float(TRACK_CLEAR)), () => {
                    If(road.lessThan(float(TRACK_RUTS)), () => {
                      alive.assign(uint(0))
                    }).Else(() => {
                      const rt = road.sub(TRACK_RUTS).mul(1 / (TRACK_CLEAR - TRACK_RUTS)).clamp(0, 1).toVar()
                      const hRd = hashCellTsl(cx, cz, seed5U, cellsU)
                      If(unitHashTsl(hRd, 7).greaterThan(rt.mul(rt).mul(float(3).sub(rt.mul(2)))), () => {
                        alive.assign(uint(0))
                      }).Else(() => {
                        roadScale.assign(min(roadScale, float(0.55).add(rt.mul(0.45))))
                      })
                    })
                  })
                }
              })

              // View-space frustum cone + slope normal gate.
              If(alive.equal(uint(1)), () => {
                const vp = this.uViewMat.mul(vec4(wx, wy, wz, 1.0)).toVar()
                const inView = vp.z.lessThanEqual(float(2.5))
                  .and(vp.x.abs().lessThanEqual(max(float(0.0), vp.z.negate()).mul(1.85).add(5.0)))
                If(inView, () => {
                  const n = sampleNormal(wx, wz)
                  If(n.y.greaterThanEqual(slopeMinF), () => {
                    // Encode 4-byte u32 visible candidate ID: bits 0..7 = lx, 8..15 = lz, 16..23 = roadScale_u8.
                    const rsU8 = uint(roadScale.clamp(0, 1).mul(255).add(0.5))
                    const candId = bitOr(bitOr(lx, shiftLeft(lz, uint(8))), shiftLeft(rsU8, uint(16)))
                    const d2 = vp.xyz.dot(vp.xyz)
                    if (hasFarFlag) {
                      const lodMul = float(0.8).add(unitHashTsl(h, 18).mul(0.4))
                      const split2 = this.uLodSplit2.mul(lodMul.mul(lodMul))
                      If(d2.lessThanEqual(split2), () => {
                        const outIdx = atomicAdd(drawNearAtomic.element(uint(1)), uint(1))
                        If(outIdx.lessThan(uint(GPU_GRASS_MAX_NEAR)), () => {
                          visibleNearRW.element(outIdx).assign(candId)
                        })
                      }).Else(() => {
                        const outIdx = atomicAdd(drawFarAtomic.element(uint(1)), uint(1))
                        If(outIdx.lessThan(uint(GPU_GRASS_MAX_FAR)), () => {
                          visibleFarRW.element(outIdx).assign(candId)
                        })
                      })
                    } else {
                      const outIdx = atomicAdd(drawNearAtomic.element(uint(1)), uint(1))
                      If(outIdx.lessThan(uint(GPU_GRASS_MAX_NEAR)), () => {
                        visibleNearRW.element(outIdx).assign(candId)
                      })
                    }
                  })
                })
              })
            })
          })
        })
      })
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.candidateCullPass = computeKernel((candidateCullFn as any)(), [GPU_GRASS_WORKGROUP_SIZE]) as unknown as ComputeNodeLike

    // ------------------------------------------------------------------
    // Render Pass: Reconstruct tuft origin, normal, yaw, scale, lean, and tint
    // directly from the 4-byte u32 ID in `visibleNearIds` / `visibleFarIds`!
    // ------------------------------------------------------------------
    const tintLoV = vec3(cfg.tintLo[0], cfg.tintLo[1], cfg.tintLo[2])
    const tintHiV = vec3(cfg.tintHi[0], cfg.tintHi[1], cfg.tintHi[2])
    const scaleBaseF = float(cfg.scaleBase)
    const scaleSpanF = float(cfg.scaleSpan)
    const heightCapF = float(cfg.heightCapScale)

    const buildInputs = (visibleIdsRO: typeof visibleNearRO): GpuGrassMaterialInputs => {
      const candId = visibleIdsRO.element(instanceIndex).toVar()
      const lx = bitAnd(candId, uint(0xff))
      const lz = bitAnd(shiftRight(candId, uint(8)), uint(0xff))
      const roadScale = float(bitAnd(shiftRight(candId, uint(16)), uint(0xff))).mul(1 / 255).toVar()

      const cx = int(this.uGridOrigin.x).add(int(lx))
      const cz = int(this.uGridOrigin.y).add(int(lz))
      const h = hashCellTsl(cx, cz, seedU, cellsU).toVar()

      const wx = float(cx).add(0.1).add(unitHashTsl(h, 0).mul(0.8)).mul(spacingF).toVar()
      const wz = float(cz).add(0.1).add(unitHashTsl(h, 10).mul(0.8)).mul(spacingF).toVar()
      const wf = sampleWorld(wx, wz).toVar()
      const wy = wf.x
      const allow = wf.z
      const volc = wf.w
      const n = sampleNormal(wx, wz).toVar()

      const yaw = unitHashTsl(h, 14).mul(Math.PI * 2)
      const rawScale = scaleBaseF.add(unitHashTsl(h, 2).mul(scaleSpanF)).mul(float(0.75).add(allow.mul(0.25))).mul(roadScale)
      const sc = min(rawScale, heightCapF)
      const leanX = unitHashTsl(h, 6).sub(0.5).mul(0.18)
      const leanZ = unitHashTsl(h, 20).sub(0.5).mul(0.18)
      const tintMixW = unitHashTsl(h, 4)
      const shadeVar = float(0.91).add(unitHashTsl(h, 12).mul(0.18))
      const tint = mix(tintLoV, tintHiV, tintMixW).mul(shadeVar)

      return {
        origin: vec3(wx, wy, wz) as unknown as THREE.Node<'vec3'>,
        param: vec4(yaw, sc, leanX, leanZ) as unknown as THREE.Node<'vec4'>,
        plantTint: tint as unknown as THREE.Node<'vec3'>,
        groundAttr: vec4(n.x, n.y, n.z, volc) as unknown as THREE.Node<'vec4'>,
        local: attribute<'vec3'>('position', 'vec3'),
        baseColor: attribute<'vec4'>('color', 'vec4').xyz as unknown as THREE.Node<'vec3'>,
        trackFoot: attribute<'vec4'>('color', 'vec4').w as unknown as THREE.Node<'float'>,
        shape: attribute<'vec4'>('aShape', 'vec4'),
        drawnReach: cfg.reachScaleNode.mul(this.reach) as unknown as THREE.Node<'float'>,
        invBandReach: cfg.invReachScaleNode.mul(5 / this.reach) as unknown as THREE.Node<'float'>,
        invFarReach: cfg.invReachScaleNode.mul(1 / (0.47 * this.reach)) as unknown as THREE.Node<'float'>,
        ...(cfg.hasStands ? { stands: uniform(cfg.standsValue) as unknown as THREE.Node<'float'> } : {}),
      }
    }

    this.nearMat = cfg.createMaterial(buildInputs(visibleNearRO), cfg.look, cfg.coverMap, `:gpuGrassNear${idTag}`)
    this.nearGeo.setIndirect(this.drawIndirectNearAttr, 0)
    this.nearMesh = new THREE.Mesh(this.nearGeo, this.nearMat)
    this.nearMesh.name = 'groundcover-gpu-near'
    this.nearMesh.userData.ownGraph = true
    this.nearMesh.frustumCulled = false
    this.nearMesh.matrixAutoUpdate = false
    this.nearMesh.matrixWorldAutoUpdate = false
    this.nearMesh.updateMatrix()
    this.nearMesh.matrixWorld.copy(this.nearMesh.matrix)
    this.meshes.push(this.nearMesh)

    if (this.farGeo) {
      this.farMat = cfg.createMaterial(buildInputs(visibleFarRO), cfg.look, cfg.coverMap, `:gpuGrassFar${idTag}`)
      this.farGeo.setIndirect(this.drawIndirectFarAttr, 0)
      this.farMesh = new THREE.Mesh(this.farGeo, this.farMat)
      this.farMesh.name = 'groundcover-gpu-far'
      this.farMesh.userData.ownGraph = true
      this.farMesh.frustumCulled = false
      this.farMesh.matrixAutoUpdate = false
      this.farMesh.matrixWorldAutoUpdate = false
      this.farMesh.updateMatrix()
      this.farMesh.matrixWorld.copy(this.farMesh.matrix)
      this.meshes.push(this.farMesh)
    }

    this.uSeaDry.value = cfg.sea + cfg.dryMargin
  }

  /** Set visibility of both GPU indirect grass meshes. */
  setVisible(on: boolean): void {
    this.nearMesh.visible = on
    if (this.farMesh) this.farMesh.visible = on
  }

  /**
   * Dispatch the 3-pass hierarchical 32x32 compute culling pipeline for the current frame.
   * Must be called outside any render pass (e.g. from `GroundCover.renderUpdate` / `prepareWorldCapture`).
   */
  dispatch(
    renderer: ComputeRendererLike | null | undefined,
    camera: THREE.Camera,
    amount: number,
    reachScaleVal: number,
    thinStartVal: number,
    thinSpanVal: number,
    lodNearVal: number,
    seaVal: number,
  ): boolean {
    const backend = renderer?.backend as ComputeBackendLike | undefined
    if (this.disposed || !renderer?.compute || !backend?.isWebGPUBackend) return false
    const cam = camera.position
    if (!Number.isFinite(cam.x + cam.y + cam.z)) return false
    const active = amount > 0.001 && reachScaleVal > 0.001
    this.setVisible(active)
    if (!active) return false

    camera.updateMatrixWorld()
    const snap = 8
    const invSnap = 1 / (snap * this.spacing)
    const halfN = GPU_GRASS_GRID_N >> 1
    const originX = Math.floor(cam.x * invSnap) * snap - halfN
    const originZ = Math.floor(cam.z * invSnap) * snap - halfN

    this.uGridOrigin.value.set(originX, originZ)
    this.uCamPos.value.copy(cam)
    this.uViewMat.value.copy(camera.matrixWorldInverse)
    this.uAmount.value = amount
    this.uReach.value = this.reach * reachScaleVal
    this.uThinStart.value = thinStartVal
    this.uThinSpan.value = thinSpanVal
    this.uLodSplit2.value = lodNearVal * lodNearVal
    this.uSeaDry.value = seaVal + this.dryMargin

    renderer.compute(this.resetPass)
    renderer.compute(this.tileCullPass)
    renderer.compute(this.candidateCullPass, this.dispatchIndirectAttr)
    this.dispatches++
    return true
  }

  /**
   * Lightweight table-lookup sync of GroundCover's 176x176 `cover` terrain-darkening map
   * from the baked `allowBytes` array (zero CPU `plantCell` / height / forest / river math).
   * Returns true if any cell changed.
   */
  syncCoverMap(
    camX: number,
    camZ: number,
    amount: number,
    shadeN: number,
    cover: Uint8Array,
    coverOff: { x: number; z: number },
    dirtyTiles: Uint8Array,
  ): boolean {
    const snap = 8
    const halfN = shadeN >> 1
    const lowX = Math.floor(camX / (snap * this.spacing)) * snap - halfN
    const lowZ = Math.floor(camZ / (snap * this.spacing)) * snap - halfN
    if (lowX === this.lastCoverLowX && lowZ === this.lastCoverLowZ) return false
    const full = !Number.isFinite(this.lastCoverLowX)
      || Math.abs(lowX - this.lastCoverLowX) >= shadeN
      || Math.abs(lowZ - this.lastCoverLowZ) >= shadeN
    const prevLowX = this.lastCoverLowX
    const prevLowZ = this.lastCoverLowZ
    this.lastCoverLowX = lowX
    this.lastCoverLowZ = lowZ

    const res = this.worldFieldRes
    const maxIdx = res - 1
    const halfWorld = this.worldSize * 0.5
    const invCell = maxIdx / this.worldSize
    const allow = this.allowBytes
    const scale = Math.max(0, Math.min(1, amount)) * 0.65
    const tilesPerRow = shadeN >> 4
    let changed = false

    const fillCell = (gx: number, gz: number) => {
      const wx = wrapCoord((gx + 0.5) * this.spacing, this.worldSize)
      const wz = wrapCoord((gz + 0.5) * this.spacing, this.worldSize)
      const ix = Math.min(maxIdx, Math.max(0, Math.round((wx + halfWorld) * invCell)))
      const iz = Math.min(maxIdx, Math.max(0, Math.round((wz + halfWorld) * invCell)))
      const v = Math.round(allow[iz * res + ix] * scale)
      let cx = (gx + coverOff.x) % shadeN; if (cx < 0) cx += shadeN
      let cz = (gz + coverOff.z) % shadeN; if (cz < 0) cz += shadeN
      const idx = cz * shadeN + cx
      if (cover[idx] !== v) {
        cover[idx] = v
        dirtyTiles[(cz >> 4) * tilesPerRow + (cx >> 4)] = 1
        changed = true
      }
    }

    if (full) {
      for (let gz = lowZ; gz < lowZ + shadeN; gz++) {
        for (let gx = lowX; gx < lowX + shadeN; gx++) fillCell(gx, gz)
      }
    } else {
      const dx = lowX - prevLowX
      const dz = lowZ - prevLowZ
      if (dx !== 0) {
        const x0 = dx > 0 ? prevLowX + shadeN : lowX
        const x1 = dx > 0 ? lowX + shadeN : prevLowX
        for (let gz = lowZ; gz < lowZ + shadeN; gz++) {
          for (let gx = x0; gx < x1; gx++) fillCell(gx, gz)
        }
      }
      if (dz !== 0) {
        const z0 = dz > 0 ? prevLowZ + shadeN : lowZ
        const z1 = dz > 0 ? lowZ + shadeN : prevLowZ
        for (let gz = z0; gz < z1; gz++) {
          for (let gx = lowX; gx < lowX + shadeN; gx++) fillCell(gx, gz)
        }
      }
    }
    return changed
  }

  /** Shift cached cover-map window cleanly across Mira's world-wrap seam. */
  shiftTile(dx: number, dz: number): void {
    const cx = Math.round(dx / this.spacing)
    const cz = Math.round(dz / this.spacing)
    if (Number.isFinite(this.lastCoverLowX)) this.lastCoverLowX += cx
    if (Number.isFinite(this.lastCoverLowZ)) this.lastCoverLowZ += cz
  }

  /** Diagnostic-only async GPU readback of live indirect tile & instance counts (never called during play). */
  async readbackIndirectCounts(
    renderer: ComputeRendererLike & { getArrayBufferAsync?: (attr: THREE.BufferAttribute) => Promise<ArrayBuffer> } | null | undefined,
  ): Promise<{ activeTiles: number; nearInstances: number; farInstances: number } | null> {
    if (this.disposed || !renderer?.getArrayBufferAsync) return null
    const [dBuf, nBuf, fBuf] = await Promise.all([
      renderer.getArrayBufferAsync(this.dispatchIndirectAttr),
      renderer.getArrayBufferAsync(this.drawIndirectNearAttr),
      renderer.getArrayBufferAsync(this.drawIndirectFarAttr),
    ])
    return {
      activeTiles: new Uint32Array(dBuf)[0] ?? 0,
      nearInstances: new Uint32Array(nBuf)[1] ?? 0,
      farInstances: this.hasFar ? (new Uint32Array(fBuf)[1] ?? 0) : 0,
    }
  }

  get stats(): GpuGrassStats {
    return {
      active: !this.disposed,
      gridN: GPU_GRASS_GRID_N,
      tileSize: GPU_GRASS_TILE_SIZE,
      tileCount: GPU_GRASS_TILE_COUNT,
      maxNear: GPU_GRASS_MAX_NEAR,
      maxFar: this.hasFar ? GPU_GRASS_MAX_FAR : 0,
      worldFieldRes: this.worldFieldRes,
      worldFieldBytes: this.worldFieldBytes,
      dynamicBufferBytes: this.dynamicBufferBytes,
      totalVramBytes: this.worldFieldBytes + this.dynamicBufferBytes,
      bakeMs: this.bakeMs,
      dispatches: this.dispatches,
      disposed: this.disposed,
    }
  }

  /** Release compute pipelines/bindings (`computeNode.dispose()`), storage/indirect buffers, geometries, and materials. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.resetPass.dispose()
    this.tileCullPass.dispose()
    this.candidateCullPass.dispose()
    const dropAttr = (a: THREE.BufferAttribute) => {
      ;(a as THREE.BufferAttribute & { dispose?: () => void }).dispose?.()
    }
    dropAttr(this.worldFieldAttr)
    dropAttr(this.activeTilesAttr)
    dropAttr(this.dispatchIndirectAttr)
    dropAttr(this.visibleNearAttr)
    dropAttr(this.visibleFarAttr)
    dropAttr(this.drawIndirectNearAttr)
    dropAttr(this.drawIndirectFarAttr)
    this.nearGeo.setIndirect(null)
    this.nearGeo.dispose()
    this.nearMat.dispose()
    if (this.farGeo) {
      this.farGeo.setIndirect(null)
      this.farGeo.dispose()
    }
    this.farMat?.dispose()
    this.meshes.length = 0
  }
}
