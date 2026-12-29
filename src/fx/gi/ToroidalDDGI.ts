/**
 * 2-Cascade Toroidal DDGI (Dynamic Diffuse Global Illumination) for Mira outdoor scenes (#1339).
 *
 * Architecture inspired by CascadedDdgiSystem (Gelatin):
 *  - Cascade 0 (Near): 12x6x12 = 864 probes @ 2.2 m spacing (~24 m x 11 m x 24 m), 24 probes/frame x 64 rays
 *  - Cascade 1 (Far):  12x6x12 = 864 probes @ 14.5 m spacing (~160 m x 73 m x 160 m), 16 probes/frame x 64 rays
 *  - Fixed 1.82 MiB VRAM in a single `StorageBufferAttribute` (0 extra textures, 0 extra samplers, 0 extra UBOs)
 *  - Toroidal integer cell scrolling with exact world-wrap seam compensation (zero pop while driving across
 *    multi-km worlds or crossing 2048 m wrap seams)
 *  - Prioritized dirty-plane FIFO + round-robin scheduler (newly scrolled boundary planes update first with
 *    hysteresis reset; steady-state probes blend smoothly with temporal hysteresis 0.90..0.95), on a clock of its own:
 *    the same turns a second at any frame rate, and a new trace only every few turns (#1579, `takeTurns`)
 *  - Shared per-frame Shoemake/Arvo SO(3) rotated golden-angle Fibonacci sphere directions + precomputed
 *    per-frame octahedral cosine/Chebyshev weight tables (so 40 probes x 64 rays runs in <0.7 ms CPU)
 *  - Outdoor scene proxy sources:
 *      1. Mira's real terrain heightfield + biome surface albedo (Fire terracotta, Alpine meadow/granite/snow,
 *         Desert sand, Glacial ice, Mire olive, Ares rust, Obsidian, Badlands, Moon, Archipelago)
 *      2. Molten lava sea, crater lake, pools, rivers & incandescent shoreline glow
 *      3. Space Base structural decks, ramps, overpasses, skybridges, rooms, domes & columns
 *      4. Active vehicle hulls (occlusion & body bounce) + live night/dusk headlights
 *      5. Live physical sky dome (zenith/horizon) + sun/moon key light + multi-bounce feedback
 *  - Backface probe relocation (Majercik 2021) + Chebyshev distance moments to prevent thin-wall light leaks
 */
import * as THREE from 'three/webgpu'
import type { ProbeTracer } from './ddgiCompute'
import type { System } from '../../core/Game'
import { wrapDelta } from '../../../shared/wrap'
import { paletteFor } from '../../world/terrain/palettes'
import {
  DDGI_CASCADE_COUNT,
  DDGI_DIST_OFFSET,
  DDGI_DIST_RES,
  DDGI_GRID_X,
  DDGI_GRID_Y,
  DDGI_GRID_Z,
  DDGI_IRR_OFFSET,
  DDGI_IRR_RES,
  DDGI_IRR_TEXELS,
  DDGI_FAR_SPACING_M,
  DDGI_NEAR_SPACING_M,
  DDGI_PROBE_STATE_ACTIVE,
  DDGI_PROBE_STATE_INSIDE_SOLID,
  DDGI_PROBE_STRIDE_VEC4,
  DDGI_PROBES_PER_CASCADE,
  ddgiGpuState,
  markDdgiProbeDirty,
  resetDdgiBufferToNeutral,
} from './ddgiNodes'
import { ddgiCompiledEnabled, ddgiIntensity, gfxDdgi } from './ddgiParams'

export const DDGI_NEAR_BUDGET_PROBES = 20
export const DDGI_FAR_BUDGET_PROBES = 12
export const DDGI_MAX_PROBES_PER_FRAME = DDGI_NEAR_BUDGET_PROBES + DDGI_FAR_BUDGET_PROBES // 32
export const DDGI_RAYS_PER_PROBE = 48
/**
 * The probes' clock (#1579). Every probe takes its turn at the pace a 60 Hz screen always gave it, whatever the frame rate,
 * and every turn blends it towards the last light traced for it. Only every third turn traces anew: tracing is four fifths of
 * the cost, and the blend, the part a player sees move, keeps its small steps.
 */
const TURN_HZ = 60
const TRACE_EVERY = 3
/** Once nothing that lights a probe has changed for a while, its traces are averaged, and after enough of them it is traced this rarely. */
const TRACE_EVERY_SETTLED = 8
const SETTLED_AFTER_S = 3
const SETTLED_TRACES = 12
/** A slower frame than this passes over some turns instead of doing them all at once. */
const LONGEST_FRAME_S = 1 / 20
/** The sun's light counts as changed after this share of it, and as suddenly changed at this many shares a second. */
const SUN_MOVED = 0.01
const SUN_SUDDEN_PER_S = 0.35
/** Below this the sun's bounce is nothing a player could see (noon is above 3). */
const SUN_FLOOR = 0.02
/** How far new ground may hold the ordinary round back, in turns: about two planes of probes. */
const NEW_GROUND_DEBT = 144
/** Floats of light a probe holds: everything after its header. */
const TRACED_FLOATS = (DDGI_PROBE_STRIDE_VEC4 - DDGI_IRR_OFFSET) * 4
/** How far a probe looks for what shuts out the sky, metres, near cascade and far. */
export const DDGI_OCCLUSION_REACH = [8.5, 36] as const

const INV_PI = 1 / Math.PI
const GOLDEN_ANGLE = Math.PI * (Math.sqrt(5) - 1)

/** Axis-aligned box in a Space Base's local frame (transformed by base `(x, y, z, yaw)`). */
export interface DdgiLocalBox {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly hx: number
  readonly hy: number
  readonly hz: number
  readonly r: number
  readonly g: number
  readonly b: number
  /** Optional night emissive tint (e.g. lantern decks, glowing windows, spire beacons). */
  readonly emR: number
  readonly emG: number
  readonly emB: number
}

/** Compact Space Base proxy volume for DDGI ray tracing. */
export interface DdgiSpaceBaseProxy {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  readonly cosYaw: number
  readonly sinYaw: number
  /** Bounding sphere radius around `(x, y + centerY, z)` for fast reject. */
  readonly centerY: number
  readonly boundR: number
  readonly boxes: readonly DdgiLocalBox[]
}

/** Active vehicle hull proxy (oriented box around chassis) for under-car occlusion and bounce. */
export interface DdgiVehicleProxy {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly cosYaw: number
  readonly sinYaw: number
  readonly hx: number
  readonly hy: number
  readonly hz: number
  readonly r: number
  readonly g: number
  readonly b: number
}

/** Active headlight spot cone for night/dusk secondary bounce illumination. */
export interface DdgiHeadlightProxy {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly dx: number
  readonly dy: number
  readonly dz: number
  readonly r: number
  readonly g: number
  readonly b: number
  readonly intensity: number
  readonly range: number
  readonly cosOuter: number
  readonly cosInner: number
}

/** Read-only world snapshot queried by `ToroidalDDGI` each frame. */
export interface DdgiWorldSource {
  readonly worldSize: number
  readonly look: number
  readonly hasLava: boolean
  readonly lavaSea: boolean
  readonly seaLevel: number
  readonly nightLevel: number
  readonly sunDir: readonly [number, number, number]
  readonly sunColor: readonly [number, number, number]
  readonly skyTop: readonly [number, number, number]
  readonly skyHorizon: readonly [number, number, number]
  readonly skyGround: readonly [number, number, number]
  heightAt(x: number, z: number): number
  liquidHeightAt?(x: number, z: number): number
  liquidKindAt?(x: number, z: number): 'lava' | 'water' | null
  readonly spaceBases?: readonly DdgiSpaceBaseProxy[]
  readonly vehicles?: readonly DdgiVehicleProxy[]
  readonly headlights?: readonly DdgiHeadlightProxy[]
}

export interface DdgiCascadeState {
  readonly index: 0 | 1
  readonly spacing: number
  readonly budget: number
  readonly counts: readonly [number, number, number]
  anchorCell: [number, number, number] | null
  /** Cumulative world-wrap seam offset (exact multiples of worldSize) so crossing wrap seams pops 0 probes. */
  seamShiftX: number
  seamShiftZ: number
  anchor: [number, number, number]
  scrollMod: [number, number, number]
  readonly dirtyQueue: number[]
  readonly dirtySet: Uint8Array
  rrCursor: number
  lastInvalidatedCount: number
  /** Turns the clock owes, whole rounds done, turns left that must all trace, and turns the ordinary round may take. */
  owed: number
  round: number
  eager: number
  room: number
}

// ---------------------------------------------------------------------------------------
// Pure CPU Math Helpers (Exported for Deterministic Unit Testing)
// ---------------------------------------------------------------------------------------

export function ddgiMod(v: number, n: number): number {
  const r = v % n
  return r < 0 ? r + n : r
}

/** A cascade's probes by how near the camera they stand, for work the player should see done first. */
function nearestFirst(c: DdgiCascadeState): { physIdx: number; gx: number; gz: number; d2: number }[] {
  const [nx, ny, nz] = c.counts, hx = nx >> 1, hy = ny >> 1, hz = nz >> 1
  const ordered: { physIdx: number; gx: number; gz: number; d2: number }[] = []
  for (let gz = 0; gz < nz; gz++) for (let gy = 0; gy < ny; gy++) for (let gx = 0; gx < nx; gx++) {
    const { physIdx } = logicalToPhysicalProbe(gx, gy, gz, c.scrollMod, c.counts)
    ordered.push({ physIdx, gx, gz, d2: (gx - hx) ** 2 + (gy - hy) ** 2 + (gz - hz) ** 2 })
  }
  return ordered.sort((a, b) => a.d2 - b.d2)
}

export function logicalToPhysicalProbe(
  gx: number,
  gy: number,
  gz: number,
  scrollMod: readonly [number, number, number],
  counts: readonly [number, number, number] = [DDGI_GRID_X, DDGI_GRID_Y, DDGI_GRID_Z],
): { px: number; py: number; pz: number; physIdx: number } {
  const px = ddgiMod(gx + scrollMod[0], counts[0])
  const py = ddgiMod(gy + scrollMod[1], counts[1])
  const pz = ddgiMod(gz + scrollMod[2], counts[2])
  return {
    px,
    py,
    pz,
    physIdx: (pz * counts[1] + py) * counts[0] + px,
  }
}

export function physicalToLogicalProbe(
  physIdx: number,
  scrollMod: readonly [number, number, number],
  counts: readonly [number, number, number] = [DDGI_GRID_X, DDGI_GRID_Y, DDGI_GRID_Z],
): { px: number; py: number; pz: number; gx: number; gy: number; gz: number } {
  const xy = counts[0] * counts[1]
  const pz = (physIdx / xy) | 0
  const rem = physIdx - pz * xy
  const py = (rem / counts[0]) | 0
  const px = rem - py * counts[0]
  return {
    px,
    py,
    pz,
    gx: ddgiMod(px - scrollMod[0], counts[0]),
    gy: ddgiMod(py - scrollMod[1], counts[1]),
    gz: ddgiMod(pz - scrollMod[2], counts[2]),
  }
}

export function ddgiOctEncode(nx: number, ny: number, nz: number, out: [number, number]): [number, number] {
  const l1 = Math.abs(nx) + Math.abs(ny) + Math.abs(nz)
  const inv = l1 > 1e-8 ? 1 / l1 : 0
  let x = nx * inv
  let y = ny * inv
  if (nz < 0) {
    const ox = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1)
    const oy = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1)
    x = ox
    y = oy
  }
  out[0] = x
  out[1] = y
  return out
}

export function ddgiOctDecode(ex: number, ey: number, out: [number, number, number]): [number, number, number] {
  let vx = ex
  let vy = ey
  const vz = 1 - Math.abs(ex) - Math.abs(ey)
  if (vz < 0) {
    const wx = (1 - Math.abs(vy)) * (vx >= 0 ? 1 : -1)
    const wy = (1 - Math.abs(vx)) * (vy >= 0 ? 1 : -1)
    vx = wx
    vy = wy
  }
  const len = Math.hypot(vx, vy, vz)
  if (len > 1e-8) {
    out[0] = vx / len
    out[1] = vy / len
    out[2] = vz / len
  } else {
    out[0] = 0
    out[1] = 1
    out[2] = 0
  }
  return out
}

/** Exact CPU mirror of TSL `octWrapIndex`. */
export function ddgiOctWrapCoord(ix: number, iy: number, res: number): [number, number] {
  const maxIdx = res - 1
  const outX = ix < 0 || ix > maxIdx
  const outY = iy < 0 || iy > maxIdx
  if (outX && outY) {
    return [ix < 0 ? maxIdx : 0, iy < 0 ? maxIdx : 0]
  }
  if (outX) {
    return [ix < 0 ? 0 : maxIdx, maxIdx - iy]
  }
  if (outY) {
    return [maxIdx - ix, iy < 0 ? 0 : maxIdx]
  }
  return [ix, iy]
}

export interface Rotation3x3 {
  readonly row0: readonly [number, number, number]
  readonly row1: readonly [number, number, number]
  readonly row2: readonly [number, number, number]
}

/** Deterministic uniform Haar-measure SO(3) rotation matrix (Shoemake/Arvo 1992). */
export function buildSphericalFibRotation3x3(frameIndex: number): Rotation3x3 {
  const n = (frameIndex >>> 0) + 1
  const u1 = (n * 0.7548776662466927) % 1
  const u2 = (n * 0.5698402909980532) % 1
  const u3 = (n * 0.4301597090019468) % 1

  const s1 = Math.sqrt(Math.max(0, 1 - u1))
  const s2 = Math.sqrt(Math.max(0, u1))
  const t1 = Math.PI * 2 * u2
  const t2 = Math.PI * 2 * u3
  const qx = s1 * Math.sin(t1)
  const qy = s1 * Math.cos(t1)
  const qz = s2 * Math.sin(t2)
  const qw = s2 * Math.cos(t2)

  const xx = qx * qx, yy = qy * qy, zz = qz * qz
  const xy = qx * qy, xz = qx * qz, yz = qy * qz
  const wx = qw * qx, wy = qw * qy, wz = qw * qz

  return {
    row0: [1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)],
    row1: [2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)],
    row2: [2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)],
  }
}

// Precompute static decoded octahedral unit directions for 6x6 irradiance & 8x8 distance grids once.
const IRR_TEXEL_DIRS = new Float32Array(DDGI_IRR_TEXELS * 3)
const DIST_TEXEL_DIRS = new Float32Array(DDGI_DIST_RES * DDGI_DIST_RES * 3)
{
  const tmp: [number, number, number] = [0, 1, 0]
  for (let ty = 0; ty < DDGI_IRR_RES; ty++) {
    for (let tx = 0; tx < DDGI_IRR_RES; tx++) {
      const u = ((tx + 0.5) / DDGI_IRR_RES) * 2 - 1
      const v = ((ty + 0.5) / DDGI_IRR_RES) * 2 - 1
      ddgiOctDecode(u, v, tmp)
      const k = (ty * DDGI_IRR_RES + tx) * 3
      IRR_TEXEL_DIRS[k] = tmp[0]
      IRR_TEXEL_DIRS[k + 1] = tmp[1]
      IRR_TEXEL_DIRS[k + 2] = tmp[2]
    }
  }
  for (let ty = 0; ty < DDGI_DIST_RES; ty++) {
    for (let tx = 0; tx < DDGI_DIST_RES; tx++) {
      const u = ((tx + 0.5) / DDGI_DIST_RES) * 2 - 1
      const v = ((ty + 0.5) / DDGI_DIST_RES) * 2 - 1
      ddgiOctDecode(u, v, tmp)
      const k = (ty * DDGI_DIST_RES + tx) * 3
      DIST_TEXEL_DIRS[k] = tmp[0]
      DIST_TEXEL_DIRS[k + 1] = tmp[1]
      DIST_TEXEL_DIRS[k + 2] = tmp[2]
    }
  }
}

// Precompute base unrotated golden-angle Fibonacci sphere directions once.
const BASE_FIB_DIRS = new Float32Array(DDGI_RAYS_PER_PROBE * 3)
{
  for (let r = 0; r < DDGI_RAYS_PER_PROBE; r++) {
    const y = 1 - ((r + 0.5) / DDGI_RAYS_PER_PROBE) * 2
    const rad = Math.sqrt(Math.max(0, 1 - y * y))
    const th = GOLDEN_ANGLE * r
    BASE_FIB_DIRS[r * 3] = Math.cos(th) * rad
    BASE_FIB_DIRS[r * 3 + 1] = y
    BASE_FIB_DIRS[r * 3 + 2] = Math.sin(th) * rad
  }
}

// Precomputed biome linear albedo cache (indexed by `terrain.look` 0..9).
interface BiomeAlbedo {
  readonly gR: number; readonly gG: number; readonly gB: number
  readonly rR: number; readonly rG: number; readonly rB: number
  readonly sR: number; readonly sG: number; readonly sB: number
}
const BIOME_ALBEDOS: BiomeAlbedo[] = []
{
  const c1 = new THREE.Color(), c2 = new THREE.Color(), r1 = new THREE.Color(), r2 = new THREE.Color(), sn = new THREE.Color()
  for (let look = 0; look < 10; look++) {
    const pal = paletteFor(look)
    c1.setHex(pal.groundLight, THREE.SRGBColorSpace)
    c2.setHex(pal.groundDark, THREE.SRGBColorSpace)
    c1.lerp(c2, 0.45)
    r1.setHex(pal.rockLight, THREE.SRGBColorSpace)
    r2.setHex(pal.rockDark, THREE.SRGBColorSpace)
    r1.lerp(r2, 0.5)
    sn.setHex(pal.snow, THREE.SRGBColorSpace)
    BIOME_ALBEDOS.push({
      gR: c1.r, gG: c1.g, gB: c1.b,
      rR: r1.r, rG: r1.g, rB: r1.b,
      sR: sn.r, sG: sn.g, sB: sn.b,
    })
  }
}

// Adaptive heightfield raymarch step radii (m) for Near and Far cascades (tuned for < 1 ms CPU).
const MARCH_STEPS_NEAR = new Float32Array([0.65, 1.5, 3.0, 5.5, 9.5, 16.0, 26.0])
const MARCH_STEPS_FAR = new Float32Array([2.2, 5.5, 11.5, 22.0, 38.0, 64.0, 105.0, 160.0])

/** Ray-AABB intersection in box-local space. Handles probes starting inside solid boxes. */
function intersectAabb(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
  maxT: number,
): { t: number; inside: boolean; nx: number; ny: number; nz: number } | null {
  const rx = ox - cx, ry = oy - cy, rz = oz - cz
  let tMin = -1e9
  let tMax = maxT
  let hitAxis = 0
  let hitSign = 1

  // X slab
  if (Math.abs(dx) < 1e-8) {
    if (rx < -hx || rx > hx) return null
  } else {
    const inv = 1 / dx
    let t1 = (-hx - rx) * inv
    let t2 = (hx - rx) * inv
    let s = -1
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = 1 }
    if (t1 > tMin) { tMin = t1; hitAxis = 0; hitSign = s }
    if (t2 < tMax) tMax = t2
    if (tMin > tMax) return null
  }
  // Y slab
  if (Math.abs(dy) < 1e-8) {
    if (ry < -hy || ry > hy) return null
  } else {
    const inv = 1 / dy
    let t1 = (-hy - ry) * inv
    let t2 = (hy - ry) * inv
    let s = -1
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = 1 }
    if (t1 > tMin) { tMin = t1; hitAxis = 1; hitSign = s }
    if (t2 < tMax) tMax = t2
    if (tMin > tMax) return null
  }
  // Z slab
  if (Math.abs(dz) < 1e-8) {
    if (rz < -hz || rz > hz) return null
  } else {
    const inv = 1 / dz
    let t1 = (-hz - rz) * inv
    let t2 = (hz - rz) * inv
    let s = -1
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = 1 }
    if (t1 > tMin) { tMin = t1; hitAxis = 2; hitSign = s }
    if (t2 < tMax) tMax = t2
    if (tMin > tMax) return null
  }

  if (tMax < 0.002) return null
  if (tMin < 0) {
    // Ray origin is inside the solid box -> backface hit for probe relocation!
    return { t: tMax, inside: true, nx: 0, ny: 1, nz: 0 }
  }
  if (tMin > maxT) return null
  return {
    t: tMin,
    inside: false,
    nx: hitAxis === 0 ? hitSign : 0,
    ny: hitAxis === 1 ? hitSign : 0,
    nz: hitAxis === 2 ? hitSign : 0,
  }
}

function raySphereHit(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, cy: number, cz: number,
  radius: number,
  maxT: number,
): boolean {
  const mx = ox - cx, my = oy - cy, mz = oz - cz
  const c = mx * mx + my * my + mz * mz - radius * radius
  if (c <= 0) return true // origin inside sphere
  const b = mx * dx + my * dy + mz * dz
  if (b > 0) return false // pointing away
  const disc = b * b - c
  if (disc < 0) return false
  const t = -b - Math.sqrt(disc)
  return t <= maxT
}

/** How much of the sun's light bounces: all of it by day, nothing by night. */
function sunBounce(src: DdgiWorldSource): number {
  return Math.max(0, Math.min(1, 1 - src.nightLevel * 1.4)) * Math.max(0, Math.min(1, (src.sunDir[1] - 0.02) / 0.16))
}

/** How far the sun's light has moved from `b` to `a`, as a share of the stronger of the two. */
function shareMoved(a: Float64Array, b: Float64Array): number {
  let d = 0, na = 0, nb = 0
  for (let i = 0; i < 9; i++) { d += (a[i] - b[i]) ** 2; na += a[i] ** 2; nb += b[i] ** 2 }
  return Math.sqrt(d) / Math.max(SUN_FLOOR, Math.sqrt(Math.max(na, nb)))
}

export interface ToroidalDdgiOptions {
  readonly nearSpacing?: number
  readonly farSpacing?: number
  readonly nearBudget?: number
  readonly farBudget?: number
  readonly hysteresis?: number
  readonly multiBounceGain?: number
  readonly normalBias?: number
  readonly viewBias?: number
}

export interface DdgiStepStats {
  readonly frameIndex: number
  readonly probesUpdated: number
  readonly raysTraced: number
  readonly nearInvalidated: number
  readonly farInvalidated: number
  readonly cpuMs: number
}

/**
 * Runtime 2-Cascade Toroidal DDGI controller.
 * Drives toroidal scroll, dirty-plane prioritization, proxy ray tracing, octahedral irradiance +
 * Chebyshev visibility integration, backface relocation, and incremental GPU buffer uploads.
 */
export class ToroidalDDGI implements System {
  readonly cascades: readonly [DdgiCascadeState, DdgiCascadeState]
  frameIndex = 0
  hysteresis: number
  multiBounceGain: number
  normalBias: number
  viewBias: number
  lastStats: DdgiStepStats = {
    frameIndex: 0,
    probesUpdated: 0,
    raysTraced: 0,
    nearInvalidated: 0,
    farInvalidated: 0,
    cpuMs: 0,
  }

  private prevCamX = NaN
  private prevCamZ = NaN
  private needsInitialWarmup = true
  private worldSourceProvider: (() => DdgiWorldSource | null) | null = null
  private cameraProvider: (() => THREE.Vector3 | null) | null = null
  private disposed = false
  private compute?: { renderer: THREE.WebGPURenderer; scene: THREE.Scene; allowed: () => boolean }
  private build?: AbortController
  private tracer?: ProbeTracer
  private batch?: {
    frame: number
    probes: { c: DdgiCascadeState; index: number; reset: boolean }[]
    hits?: Float32Array
  }
  private hitBuffer?: Float32Array
  private hitOffset = 0
  private remainingBases?: readonly DdgiSpaceBaseProxy[]

  get computeStats() { return this.tracer?.stats ?? null }

  enableCompute(renderer: THREE.WebGPURenderer, scene: THREE.Scene, allowed: () => boolean) {
    this.compute = { renderer, scene, allowed }
  }

  private releaseCompute() {
    this.build?.abort()
    this.build = undefined
    this.tracer?.dispose()
    this.tracer = undefined
    this.batch = undefined
    this.remainingBases = undefined
  }

  private fallback(error: unknown) {
    console.warn('DDGI returning to CPU tracing', error)
    this.compute = undefined
    this.invalidateAll()
  }

  private prepareCompute(x: number, z: number, src: DdgiWorldSource) {
    const config = this.compute
    if (!config) return
    if (!config.allowed()) {
      if (this.build || this.tracer) this.invalidateAll()
      return
    }
    if (this.tracer) {
      if (Math.max(Math.abs(x - this.tracer.x), Math.abs(z - this.tracer.z)) < 24) return
      this.releaseCompute()
    }
    if (this.build) return
    const controller = this.build = new AbortController()
    const { signal } = controller
    void import('./ddgiCompute').then(async ({ buildTracer }) => {
      if (signal.aborted) return
      const tracer = await buildTracer(config.renderer, config.scene, x, z, src.worldSize, src.heightAt, signal)
      if (signal.aborted) { tracer.dispose(); return }
      this.build = undefined
      this.tracer = tracer
      this.remainingBases = src.spaceBases?.filter(b => !tracer.local.bases.some(p =>
        Math.abs(wrapDelta(p.x, b.x, src.worldSize)) < 0.01 && Math.abs(wrapDelta(p.z, b.z, src.worldSize)) < 0.01))
    }).catch(error => { if (!signal.aborted) this.fallback(error) })
  }

  // Read one batch at a time. Replay with the original rotation and weights before
  // scrolling. A delayed readback must never shade a recycled toroidal slot.
  private integrateBatch(src: DdgiWorldSource) {
    const batch = this.batch
    if (!batch?.hits) return 0
    this.batch = undefined
    this.prepareFrameRayTables(batch.frame)
    this.hitBuffer = batch.hits
    let updated = 0
    for (let i = 0; i < batch.probes.length; i++) {
      const { c, index, reset } = batch.probes[i]
      if (c.dirtySet[index]) continue
      this.hitOffset = i * DDGI_RAYS_PER_PROBE * 8
      this.traceAndBlendProbe(c, index, reset, src)
      updated++
    }
    this.hitBuffer = undefined
    return updated
  }

  // Reusable per-frame scratch buffers (zero GC allocations per frame!)
  private readonly rotRayDirs = new Float32Array(DDGI_RAYS_PER_PROBE * 3)
  private readonly rayRadiances = new Float32Array(DDGI_RAYS_PER_PROBE * 4) // r, g, b, open
  private readonly rayDists = new Float32Array(DDGI_RAYS_PER_PROBE) // >0 frontface, <0 backface
  // Per-frame precomputed sparse weight tables shared by all 40 probes in the frame!
  private readonly irrWeightRayIdx = new Uint8Array(DDGI_IRR_TEXELS * DDGI_RAYS_PER_PROBE)
  private readonly irrWeightVal = new Float32Array(DDGI_IRR_TEXELS * DDGI_RAYS_PER_PROBE)
  private readonly irrWeightCount = new Uint8Array(DDGI_IRR_TEXELS)
  private readonly distWeightRayIdx = new Uint8Array(DDGI_DIST_RES * DDGI_DIST_RES * DDGI_RAYS_PER_PROBE)
  private readonly distWeightVal = new Float32Array(DDGI_DIST_RES * DDGI_DIST_RES * DDGI_RAYS_PER_PROBE)
  private readonly distWeightCount = new Uint8Array(DDGI_DIST_RES * DDGI_DIST_RES)
  private readonly octScratch: [number, number] = [0, 0]

  /** The light last traced for each probe, which its turns blend towards, and how many traces are averaged in it (0: none yet). */
  private traced?: Float32Array
  private readonly traces = new Uint8Array(DDGI_CASCADE_COUNT * DDGI_PROBES_PER_CASCADE)
  /** The frame the ray tables were made for: a frame without a trace makes none. */
  private tablesFor = -1
  /** Seconds since anything that lights the probes last changed, and what it was then. */
  private quietFor = 0
  private readonly sunThen = new Float64Array(9)
  private readonly sunBefore = new Float64Array(9)
  private readonly sunNow = new Float64Array(9)
  private seenThen: number[] = []
  private seenNow: number[] = []
  private worldThen: readonly unknown[] = []

  constructor(opts: ToroidalDdgiOptions = {}) {
    this.hysteresis = opts.hysteresis ?? 0.91
    this.multiBounceGain = Math.max(0, Math.min(0.75, opts.multiBounceGain ?? 0.55))
    this.normalBias = opts.normalBias ?? 0.26
    this.viewBias = opts.viewBias ?? 0.12

    const nearSp = opts.nearSpacing ?? DDGI_NEAR_SPACING_M
    const farSp = opts.farSpacing ?? DDGI_FAR_SPACING_M
    // Reserve a whole trace for each cascade, even with custom budgets.
    const budget = (n: number | undefined, fallback: number, max: number) =>
      Math.max(1, Math.min(max, Number.isFinite(n) ? Math.floor(n!) : fallback))
    const nearBud = budget(opts.nearBudget, DDGI_NEAR_BUDGET_PROBES, DDGI_MAX_PROBES_PER_FRAME - 1)
    const farBud = budget(opts.farBudget, DDGI_FAR_BUDGET_PROBES, DDGI_MAX_PROBES_PER_FRAME - nearBud)

    this.cascades = [
      this.createCascade(0, nearSp, nearBud),
      this.createCascade(1, farSp, farBud),
    ]
  }

  private createCascade(index: 0 | 1, spacing: number, budget: number): DdgiCascadeState {
    return {
      index,
      spacing,
      budget,
      counts: [DDGI_GRID_X, DDGI_GRID_Y, DDGI_GRID_Z],
      anchorCell: null,
      seamShiftX: 0,
      seamShiftZ: 0,
      anchor: [0, 0, 0],
      scrollMod: [0, 0, 0],
      dirtyQueue: [],
      dirtySet: new Uint8Array(DDGI_PROBES_PER_CASCADE),
      rrCursor: 0,
      lastInvalidatedCount: 0,
      owed: 0,
      round: 0,
      eager: 0,
      room: 0,
    }
  }

  /** Attach live world & camera providers (called once during Game startup in main.ts). */
  bind(camera: () => THREE.Vector3 | null, source: () => DdgiWorldSource | null): void {
    this.cameraProvider = camera
    this.worldSourceProvider = source
  }

  /** Reset all probe grids and re-trigger fast camera-nearest warmup (e.g. after switching planets). */
  invalidateAll(): void {
    this.releaseCompute()
    for (const c of this.cascades) {
      c.anchorCell = null
      c.seamShiftX = 0
      c.seamShiftZ = 0
      c.dirtyQueue.length = 0
      c.dirtySet.fill(0)
      c.rrCursor = 0
      c.lastInvalidatedCount = 0
      c.owed = c.round = c.eager = c.room = 0
    }
    this.traces.fill(0)
    this.quietFor = 0
    this.worldThen = []
    this.prevCamX = NaN
    this.prevCamZ = NaN
    this.needsInitialWarmup = true
    resetDdgiBufferToNeutral()
  }

  /**
   * Trace again, soon and from nothing, the probes that `changed` ground can shade, nearest the camera first. Every other
   * probe keeps its light: thrown away with the rest, all of it would flash at each stroke of a brush (#542).
   */
  refreshNear(changed: (x: number, z: number, reach: number) => boolean): void {
    for (const c of this.cascades) {
      // Nothing is lit yet: the first frame does all of it.
      if (!c.anchorCell) continue
      for (const { physIdx, gx, gz } of nearestFirst(c)) {
        if (c.dirtySet[physIdx] || !changed(c.anchor[0] + gx * c.spacing, c.anchor[2] + gz * c.spacing, DDGI_OCCLUSION_REACH[c.index])) continue
        c.dirtySet[physIdx] = 1
        c.dirtyQueue.push(physIdx)
      }
    }
  }

  /** System per-frame hook called by `Game`. */
  update(dt: number): void {
    if (this.disposed) return
    if (!ddgiCompiledEnabled() || gfxDdgi.value < 0.5) {
      if (this.tracer || this.build) this.invalidateAll()
      else if (!this.compute && this.cascades[0].anchorCell) {
        // The camera and lights can move while GI is off. Refill in nearest order
        // within the normal budget when the player turns it back on.
        this.invalidateAll()
        this.needsInitialWarmup = false
      }
      ddgiGpuState.global.x = 0
      return
    }
    const cam = this.cameraProvider?.()
    const src = this.worldSourceProvider?.()
    if (!cam || !src) {
      ddgiGpuState.global.x = 0
      return
    }
    this.step(cam.x, cam.y, cam.z, src, undefined, dt)
  }

  /**
   * Advance toroidal scroll, schedule probes, trace rays against `src`, blend octahedral irradiance
   * and Chebyshev distance moments, and update GPU uniforms. Exposed directly for deterministic tests.
   */
  step(camX: number, camY: number, camZ: number, src: DdgiWorldSource, budgetOverride?: number, dt = 1 / TURN_HZ): DdgiStepStats {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0
    this.frameIndex++

    if (!Number.isFinite(camX) || !Number.isFinite(camY) || !Number.isFinite(camZ)) {
      return this.lastStats
    }

    let probesUpdated = this.integrateBatch(src)
    this.prepareCompute(camX, camZ, src)

    // Detect world-wrap seam teleportation (|delta| > worldSize/2) and shift cascade seam offsets
    // by exact +/-worldSize so driving across the 2048 m seam invalidates ZERO probes and never pops!
    const worldSize = Math.max(64, Number.isFinite(src.worldSize) ? src.worldSize : 2048)
    if (Number.isFinite(this.prevCamX) && Number.isFinite(this.prevCamZ)) {
      const dx = camX - this.prevCamX
      const dz = camZ - this.prevCamZ
      const half = worldSize * 0.5
      if (Math.abs(dx) > half) {
        const shift = Math.round(dx / worldSize) * worldSize
        this.cascades[0].seamShiftX += shift
        this.cascades[1].seamShiftX += shift
      }
      if (Math.abs(dz) > half) {
        const shift = Math.round(dz / worldSize) * worldSize
        this.cascades[0].seamShiftZ += shift
        this.cascades[1].seamShiftZ += shift
      }
    }
    this.prevCamX = camX
    this.prevCamZ = camZ

    // Update toroidal anchors and queue ONLY newly scrolled boundary planes.
    for (let ci = 0; ci < DDGI_CASCADE_COUNT; ci++) {
      this.updateCascadeAnchor(this.cascades[ci], camX, camY, camZ)
    }

    // The opt-in triangle tracer (#1429) keeps its fixed number of probes a frame.
    const paced = budgetOverride === undefined && !this.compute && !this.tracer
    // An override can recycle a slot without writing a paced blend target.
    if (budgetOverride !== undefined) this.traces.fill(0)

    // Precompute per-frame rotated Fibonacci ray directions & octahedral integration weights ONCE!
    if (!paced) this.prepareFrameRayTables(this.frameIndex)

    // Sync GPU render-group uniforms in L_avg = E / PI units (matching HemisphereLight / PI).
    const c0 = this.cascades[0]
    const c1 = this.cascades[1]
    ddgiGpuState.c0Anchor.set(c0.anchor[0], c0.anchor[1], c0.anchor[2], c0.spacing)
    ddgiGpuState.c0Scroll.set(c0.scrollMod[0], c0.scrollMod[1], c0.scrollMod[2], c0.spacing * 16)
    ddgiGpuState.c1Anchor.set(c1.anchor[0], c1.anchor[1], c1.anchor[2], c1.spacing)
    ddgiGpuState.c1Scroll.set(c1.scrollMod[0], c1.scrollMod[1], c1.scrollMod[2], c1.spacing * 12)
    ddgiGpuState.global.set(
      gfxDdgi.value >= 0.5 ? 1 : 0,
      Math.max(0, Math.min(2, ddgiIntensity.value)),
      this.normalBias,
      this.viewBias,
    )
    ddgiGpuState.skyTop.set(src.skyTop[0] * INV_PI, src.skyTop[1] * INV_PI, src.skyTop[2] * INV_PI, 0.22)
    ddgiGpuState.skyGround.set(src.skyGround[0] * INV_PI, src.skyGround[1] * INV_PI, src.skyGround[2] * INV_PI, 0.65)

    // On the very first frame of a freshly loaded world, seed bounce = 0 / openness = 1
    // and trace a camera-nearest burst (168 probes) so spawn view converges immediately.
    const limit = budgetOverride === undefined ? undefined : Number.isFinite(budgetOverride)
      ? Math.max(0, Math.min(Math.floor(budgetOverride), DDGI_MAX_PROBES_PER_FRAME - probesUpdated)) : 0
    let nearBudget = limit !== undefined ? Math.ceil(limit * 0.6) : c0.budget
    let farBudget = limit !== undefined ? limit - nearBudget : c1.budget
    if (this.needsInitialWarmup) {
      this.needsInitialWarmup = false
      resetDdgiBufferToNeutral()
      if (budgetOverride === undefined) {
        nearBudget = 120
        farBudget = 48
      }
    }

    if (paced) {
      const warm = nearBudget > c0.budget
      dt = Number.isFinite(dt) ? Math.min(LONGEST_FRAME_S, Math.max(0, dt)) : 0
      // Compare the next live frame with the last live one, even after a paused time edit.
      if (dt > 0) this.watchLight(src, dt)
      probesUpdated += this.takeTurns(c0, src, dt, warm ? nearBudget : 0) + this.takeTurns(c1, src, dt, warm ? farBudget : 0)
      nearBudget = farBudget = 0
    }

    const gpu = budgetOverride === undefined && nearBudget + farBudget === DDGI_MAX_PROBES_PER_FRAME
      ? this.tracer : undefined
    const pending: NonNullable<typeof this.batch> = { frame: this.frameIndex, probes: [] }
    if (this.batch) nearBudget = farBudget = 0
    for (let ci = 0; ci < DDGI_CASCADE_COUNT; ci++) {
      const c = this.cascades[ci]
      const limit = ci === 0 ? nearBudget : farBudget
      for (let picked = 0; picked < limit; picked++) {
        let physIdx: number
        let resetHyst = false
        if (c.dirtyQueue.length > 0) {
          physIdx = c.dirtyQueue.shift()!
          c.dirtySet[physIdx] = 0
          resetHyst = true
        } else {
          physIdx = c.rrCursor
          c.rrCursor = (c.rrCursor + 1) % DDGI_PROBES_PER_CASCADE
        }
        if (gpu) {
          this.traceAndBlendProbe(c, physIdx, resetHyst, src, gpu.origins, pending.probes.length * 4)
          pending.probes.push({ c, index: physIdx, reset: resetHyst })
        } else {
          this.traceAndBlendProbe(c, physIdx, resetHyst, src)
          probesUpdated++
        }
      }
    }

    if (gpu && pending.probes.length) {
      this.batch = pending
      void gpu.trace(this.rotRayDirs, src.sunDir).then(hits => {
        if (this.batch === pending) pending.hits = hits
      }).catch(error => { if (this.batch === pending) this.fallback(error) })
    }
    const cpuMs = (typeof performance !== 'undefined' ? performance.now() : 0) - t0
    this.lastStats = {
      frameIndex: this.frameIndex,
      probesUpdated,
      raysTraced: probesUpdated * DDGI_RAYS_PER_PROBE,
      nearInvalidated: c0.lastInvalidatedCount,
      farInvalidated: c1.lastInvalidatedCount,
      cpuMs,
    }
    return this.lastStats
  }

  /**
   * One cascade's turns for this frame. New ground comes first and is traced at once; the rest take their turns in order. A frame
   * never traces more probes than the fixed budget always did (`burst`: the first frame of a world, which fills the view).
   */
  private takeTurns(c: DdgiCascadeState, src: DdgiWorldSource, dt: number, burst: number): number {
    c.owed += c.budget * TURN_HZ * dt
    const turns = burst || Math.floor(c.owed + 1e-6)
    c.owed = burst ? 0 : Math.max(0, c.owed - turns)
    const most = burst || c.budget
    const fresh = Math.min(c.dirtyQueue.length, turns, most)
    for (let i = 0; i < fresh; i++) {
      const physIdx = c.dirtyQueue.shift()!
      c.dirtySet[physIdx] = 0
      this.traceTurn(c, physIdx, true, src)
    }
    // New ground counts double against the round. At a speed that brings much of it, a near probe is out of range again before a
    // second trace could settle it, and the round would only add to the cost.
    c.room = Math.max(-NEW_GROUND_DEBT, Math.min(turns - fresh, c.room + turns - 2 * fresh))
    const settled = this.quietFor >= SETTLED_AFTER_S
    let done = fresh
    for (; c.room > 0; c.room--) {
      const physIdx = c.rrCursor, g = c.index * DDGI_PROBES_PER_CASCADE + physIdx, held = this.traces[g]
      const every = c.eager > 0 ? 1 : settled && held >= SETTLED_TRACES ? TRACE_EVERY_SETTLED : TRACE_EVERY
      const due = held === 0 || (physIdx + c.round) % every === 0
      if (due && done >= most) break
      if (due) { this.traceTurn(c, physIdx, false, src); done++ }
      this.blendTowardsTraced(g, due)
      if (c.eager > 0) c.eager--
      c.rrCursor = (physIdx + 1) % DDGI_PROBES_PER_CASCADE
      if (c.rrCursor === 0) c.round++
    }
    return done
  }

  private traceTurn(c: DdgiCascadeState, physIdx: number, reset: boolean, src: DdgiWorldSource): void {
    if (this.tablesFor !== this.frameIndex) { this.tablesFor = this.frameIndex; this.prepareFrameRayTables(this.frameIndex) }
    this.traced ??= new Float32Array(this.traces.length * TRACED_FLOATS)
    this.traceAndBlendProbe(c, physIdx, reset, src, undefined, 0, this.traced)
  }

  /** One turn's blend: as much of the way to the light last traced as a trace of its own would have moved it. */
  private blendTowardsTraced(g: number, upload: boolean): void {
    const data = ddgiGpuState.data, traced = this.traced!, hyst = this.hysteresis
    const out = (g * DDGI_PROBE_STRIDE_VEC4 + DDGI_IRR_OFFSET) * 4, from = g * TRACED_FLOATS
    let moved = 0
    for (let i = 0; i < DDGI_IRR_TEXELS * 4; i += 4) {
      const o = out + i, t = from + i
      const dr = traced[t] - data[o], dg = traced[t + 1] - data[o + 1], db = traced[t + 2] - data[o + 2], da = traced[t + 3] - data[o + 3]
      const most = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db))
      // Drop hysteresis briefly on large lighting jumps (e.g. headlights turning on or lava flare).
      const w = 1 - (most > 0.35 ? hyst * 0.65 : hyst)
      data[o] += dr * w
      data[o + 1] += dg * w
      data[o + 2] += db * w
      data[o + 3] += da * (1 - hyst)
      moved = Math.max(moved, most, Math.abs(da))
    }
    for (let i = DDGI_IRR_TEXELS * 4; i < TRACED_FLOATS; i++) {
      const d = traced[from + i] - data[out + i]
      data[out + i] += d * (1 - hyst)
      moved = Math.max(moved, Math.abs(d) / (1 + traced[from + i]))
    }
    // A settled probe has arrived: nothing to send.
    if (upload || moved > 1e-3) markDdgiProbeDirty(g)
  }

  /**
   * Has anything changed that a traced ray would see? The sun as the rays use it (its colour and strength, so weather, height and
   * dusk as well as its direction), the night level, the water or lava level, lamps, vehicles, and which world this is.
   */
  private watchLight(src: DdgiWorldSource, dt: number): void {
    this.quietFor += dt
    const { sunNow, sunThen, sunBefore } = this, day = sunBounce(src)
    for (let i = 0; i < 9; i++) sunNow[i] = src.sunColor[(i / 3) | 0] * src.sunDir[i % 3] * day
    let eager = shareMoved(sunNow, sunBefore) > SUN_SUDDEN_PER_S * dt
    let changed = eager || shareMoved(sunNow, sunThen) > SUN_MOVED
    sunBefore.set(sunNow)

    // Everything that moves, each in units of the smallest change that matters.
    const seen = this.seenNow
    seen.length = 0
    seen.push(src.nightLevel / 0.02, src.seaLevel / 0.05)
    for (const v of src.vehicles ?? []) seen.push(v.x / 0.05, v.y / 0.05, v.z / 0.05, v.cosYaw / 0.02, v.sinYaw / 0.02)
    let lamps = 0
    for (const l of src.headlights ?? []) {
      seen.push(l.x / 0.05, l.y / 0.05, l.z / 0.05, l.dx / 0.02, l.dy / 0.02, l.dz / 0.02, l.intensity)
      lamps += l.intensity
    }
    changed ||= seen.length !== this.seenThen.length || seen.some((v, i) => !(Math.abs(v - this.seenThen[i]) <= 1))

    const world = [src.look, src.hasLava, src.lavaSea, src.worldSize, src.spaceBases?.length ?? 0, lamps > 0]
    if (world.some((v, i) => v !== this.worldThen[i])) { this.worldThen = world; changed = eager = true }

    if (changed) {
      this.quietFor = 0
      sunThen.set(sunNow)
      this.seenNow = this.seenThen
      this.seenThen = seen
    }
    if (eager) for (const c of this.cascades) c.eager = DDGI_PROBES_PER_CASCADE
  }

  /** Run multiple full steady-state convergence steps (useful for tests or instant scene captures). */
  warmUp(camX: number, camY: number, camZ: number, src: DdgiWorldSource, steps = 8): void {
    for (let i = 0; i < steps; i++) {
      this.step(camX, camY, camZ, src)
    }
  }

  private updateCascadeAnchor(c: DdgiCascadeState, camX: number, camY: number, camZ: number): void {
    const [nx, ny, nz] = c.counts
    const sp = c.spacing
    // Subtract seamShift before floor so cell indices stay continuous across wrap seams.
    const ux = camX - c.seamShiftX
    const uz = camZ - c.seamShiftZ
    const newCell: [number, number, number] = [
      Math.floor(ux / sp),
      Math.floor(camY / sp),
      Math.floor(uz / sp),
    ]
    c.anchor = [
      (newCell[0] - (nx >> 1)) * sp + c.seamShiftX,
      (newCell[1] - (ny >> 1)) * sp,
      (newCell[2] - (nz >> 1)) * sp + c.seamShiftZ,
    ]

    let invalidated = 0
    const markDirtyPhys = (physIdx: number): void => {
      if (c.dirtySet[physIdx] === 0) {
        c.dirtySet[physIdx] = 1
        c.dirtyQueue.push(physIdx)
      }
      invalidated++
    }

    if (!c.anchorCell) {
      c.scrollMod = [
        ddgiMod(newCell[0], nx),
        ddgiMod(newCell[1], ny),
        ddgiMod(newCell[2], nz),
      ]
      // Prioritize camera-nearest probes first so local GI converges in the first frames.
      for (const { physIdx } of nearestFirst(c)) markDirtyPhys(physIdx)
    } else {
      const dx = newCell[0] - c.anchorCell[0]
      const dy = newCell[1] - c.anchorCell[1]
      const dz = newCell[2] - c.anchorCell[2]
      c.scrollMod = [
        ddgiMod(c.scrollMod[0] + dx, nx),
        ddgiMod(c.scrollMod[1] + dy, ny),
        ddgiMod(c.scrollMod[2] + dz, nz),
      ]

      if (Math.abs(dx) >= nx || Math.abs(dy) >= ny || Math.abs(dz) >= nz) {
        for (let p = 0; p < DDGI_PROBES_PER_CASCADE; p++) markDirtyPhys(p)
      } else if (dx !== 0 || dy !== 0 || dz !== 0) {
        const markLogical = (gx: number, gy: number, gz: number): void => {
          const { physIdx } = logicalToPhysicalProbe(gx, gy, gz, c.scrollMod, c.counts)
          if (c.dirtySet[physIdx] === 0) markDirtyPhys(physIdx)
        }
        if (dx > 0) {
          for (let i = 0; i < dx; i++) {
            const gx = nx - 1 - i
            for (let gy = 0; gy < ny; gy++) for (let gz = 0; gz < nz; gz++) markLogical(gx, gy, gz)
          }
        } else if (dx < 0) {
          for (let i = 0; i < -dx; i++) {
            for (let gy = 0; gy < ny; gy++) for (let gz = 0; gz < nz; gz++) markLogical(i, gy, gz)
          }
        }
        if (dy > 0) {
          for (let j = 0; j < dy; j++) {
            const gy = ny - 1 - j
            for (let gx = 0; gx < nx; gx++) for (let gz = 0; gz < nz; gz++) markLogical(gx, gy, gz)
          }
        } else if (dy < 0) {
          for (let j = 0; j < -dy; j++) {
            for (let gx = 0; gx < nx; gx++) for (let gz = 0; gz < nz; gz++) markLogical(gx, j, gz)
          }
        }
        if (dz > 0) {
          for (let k = 0; k < dz; k++) {
            const gz = nz - 1 - k
            for (let gx = 0; gx < nx; gx++) for (let gy = 0; gy < ny; gy++) markLogical(gx, gy, gz)
          }
        } else if (dz < 0) {
          for (let k = 0; k < -dz; k++) {
            for (let gx = 0; gx < nx; gx++) for (let gy = 0; gy < ny; gy++) markLogical(gx, gy, k)
          }
        }
      }
    }
    c.anchorCell = newCell
    c.lastInvalidatedCount = invalidated
  }

  private prepareFrameRayTables(frameIndex: number): void {
    const rot = buildSphericalFibRotation3x3(frameIndex)
    const r0 = rot.row0, r1 = rot.row1, r2 = rot.row2
    const dirs = this.rotRayDirs
    for (let r = 0; r < DDGI_RAYS_PER_PROBE; r++) {
      const k = r * 3
      const dx = BASE_FIB_DIRS[k], dy = BASE_FIB_DIRS[k + 1], dz = BASE_FIB_DIRS[k + 2]
      dirs[k] = r0[0] * dx + r0[1] * dy + r0[2] * dz
      dirs[k + 1] = r1[0] * dx + r1[1] * dy + r1[2] * dz
      dirs[k + 2] = r2[0] * dx + r2[1] * dy + r2[2] * dz
    }

    // Precompute sparse positive cosine weights for all 36 irradiance texels.
    for (let t = 0; t < DDGI_IRR_TEXELS; t++) {
      const tk = t * 3
      const tx = IRR_TEXEL_DIRS[tk], ty = IRR_TEXEL_DIRS[tk + 1], tz = IRR_TEXEL_DIRS[tk + 2]
      const base = t * DDGI_RAYS_PER_PROBE
      let cnt = 0
      for (let r = 0; r < DDGI_RAYS_PER_PROBE; r++) {
        const rk = r * 3
        const d = tx * dirs[rk] + ty * dirs[rk + 1] + tz * dirs[rk + 2]
        if (d > 1e-3) {
          this.irrWeightRayIdx[base + cnt] = r
          this.irrWeightVal[base + cnt] = d
          cnt++
        }
      }
      this.irrWeightCount[t] = cnt
    }

    // Precompute sparse sharp cosine^16 weights for all 64 Chebyshev distance texels (~9 active rays/texel!).
    const distTexels = DDGI_DIST_RES * DDGI_DIST_RES
    for (let t = 0; t < distTexels; t++) {
      const tk = t * 3
      const tx = DIST_TEXEL_DIRS[tk], ty = DIST_TEXEL_DIRS[tk + 1], tz = DIST_TEXEL_DIRS[tk + 2]
      const base = t * DDGI_RAYS_PER_PROBE
      let cnt = 0
      for (let r = 0; r < DDGI_RAYS_PER_PROBE; r++) {
        const rk = r * 3
        const d = tx * dirs[rk] + ty * dirs[rk + 1] + tz * dirs[rk + 2]
        if (d > 0.42) {
          const d2 = d * d
          const d4 = d2 * d2
          const d8 = d4 * d4
          const d16 = d8 * d8
          this.distWeightRayIdx[base + cnt] = r
          this.distWeightVal[base + cnt] = d16
          cnt++
        }
      }
      this.distWeightCount[t] = cnt
    }
  }

  private traceAndBlendProbe(c: DdgiCascadeState, physIdx: number, resetHyst: boolean, src: DdgiWorldSource,
    origins?: Float32Array, offset = 0, traced?: Float32Array): void {
    const data = ddgiGpuState.data
    const globalProbeIdx = c.index * DDGI_PROBES_PER_CASCADE + physIdx
    const baseFloat = globalProbeIdx * DDGI_PROBE_STRIDE_VEC4 * 4
    const sp = c.spacing
    const maxReloc = sp * 0.55
    const maxRayDist = c.index === 0 ? sp * 16 : sp * 12
    const maxDistMoment = sp * 1.6
    const occReach = DDGI_OCCLUSION_REACH[c.index]
    const occMin = c.index === 0 ? 0.55 : 2.0

    const { gx, gy, gz } = physicalToLogicalProbe(physIdx, c.scrollMod, c.counts)
    let relocX = resetHyst ? 0 : data[baseFloat]
    let relocY = resetHyst ? 0 : data[baseFloat + 1]
    let relocZ = resetHyst ? 0 : data[baseFloat + 2]

    // Keep probes safely lifted above local terrain if they would otherwise sit buried underground.
    const gridX = c.anchor[0] + gx * sp
    const gridY = c.anchor[1] + gy * sp
    const gridZ = c.anchor[2] + gz * sp
    const groundHere = src.heightAt(gridX, gridZ)
    if (Number.isFinite(groundHere)) {
      const below = groundHere + 0.35 - (gridY + relocY)
      if (below > 0 && below <= maxReloc) {
        relocY = Math.min(maxReloc, relocY + below)
      }
    }

    const ox = gridX + relocX
    const oy = gridY + relocY
    const oz = gridZ + relocZ
    if (origins) {
      origins[offset] = ox
      origins[offset + 1] = oy
      origins[offset + 2] = oz
      origins[offset + 3] = maxRayDist
      return
    }

    // Check if the probe is deeply buried below terrain (mark INSIDE_SOLID so ground never leaks dark probes).
    const buriedUnderTerrain = Number.isFinite(groundHere) && oy < groundHere - sp * 0.35

    const dirs = this.rotRayDirs
    const rads = this.rayRadiances
    const dists = this.rayDists
    const steps = c.index === 0 ? MARCH_STEPS_NEAR : MARCH_STEPS_FAR

    let bfCount = 0
    let closestBfDist = 1e9
    let closestBfX = 0, closestBfY = 0, closestBfZ = 0
    let closestFfDist = 1e9
    let farthestFfDist = 0
    let farthestFfX = 0, farthestFfY = 1, farthestFfZ = 0

    for (let r = 0; r < DDGI_RAYS_PER_PROBE; r++) {
      const rk = r * 3
      const dx = dirs[rk], dy = dirs[rk + 1], dz = dirs[rk + 2]
      const outOff = r * 4

      if (buriedUnderTerrain) {
        rads[outOff] = 0
        rads[outOff + 1] = 0
        rads[outOff + 2] = 0
        rads[outOff + 3] = 0
        dists[r] = -0.15
        bfCount++
        continue
      }

      this.traceSingleRay(ox, oy, oz, dx, dy, dz, maxRayDist, occMin, occReach, steps, src, outOff, r)
      const d = dists[r]
      if (d < 0) {
        bfCount++
        const bd = -d * 5.0
        if (bd < closestBfDist) {
          closestBfDist = bd
          closestBfX = dx; closestBfY = dy; closestBfZ = dz
        }
      } else {
        if (d < closestFfDist) closestFfDist = d
        if (d > farthestFfDist) {
          farthestFfDist = d
          farthestFfX = dx; farthestFfY = dy; farthestFfZ = dz
        }
      }
    }

    // Probe backface relocation & state classification (Majercik 2021).
    // Higher INSIDE_SOLID threshold (0.45) + 0.55*spacing maxReloc pushes probes cleanly out of
    // thin Space Base deck slabs instead of deactivating corners and creating ceiling blotches.
    const bfFrac = bfCount / DDGI_RAYS_PER_PROBE
    let stateFlag = DDGI_PROBE_STATE_ACTIVE
    if (buriedUnderTerrain) {
      stateFlag = DDGI_PROBE_STATE_INSIDE_SOLID
    } else if (bfFrac > 0.25) {
      const push = closestBfDist + sp * 0.14
      const cx = relocX + closestBfX * push
      const cy = relocY + closestBfY * push
      const cz = relocZ + closestBfZ * push
      const len = Math.hypot(cx, cy, cz)
      if (len <= maxReloc) {
        relocX = cx; relocY = cy; relocZ = cz
      } else {
        const inv = maxReloc / Math.max(len, 1e-6)
        relocX = cx * inv; relocY = cy * inv; relocZ = cz * inv
        if (bfFrac > 0.45) stateFlag = DDGI_PROBE_STATE_INSIDE_SOLID
      }
    } else if (closestFfDist < sp * 0.12) {
      const nudge = Math.min(sp * 0.12 - closestFfDist, sp * 0.15)
      const cx = relocX + farthestFfX * nudge
      const cy = relocY + farthestFfY * nudge
      const cz = relocZ + farthestFfZ * nudge
      const len = Math.hypot(cx, cy, cz)
      if (len <= maxReloc) {
        relocX = cx; relocY = cy; relocZ = cz
      } else {
        const inv = maxReloc / Math.max(len, 1e-6)
        relocX = cx * inv; relocY = cy * inv; relocZ = cz * inv
      }
    }

    data[baseFloat] = Number.isFinite(relocX) ? relocX : 0
    data[baseFloat + 1] = Number.isFinite(relocY) ? relocY : 0
    data[baseFloat + 2] = Number.isFinite(relocZ) ? relocZ : 0
    data[baseFloat + 3] = stateFlag

    // On the probes' clock the result is kept beside the light on show, which each turn blends towards it (`takeTurns`): the
    // newest trace while things change, and the average of the traces while nothing does.
    const averaged = resetHyst || this.quietFor < SETTLED_AFTER_S ? 0 : this.traces[globalProbeIdx]
    const hyst = traced ? averaged / (averaged + 1) : resetHyst ? 0 : this.hysteresis
    const invHyst = 1 - hyst
    if (traced) this.traces[globalProbeIdx] = Math.min(SETTLED_TRACES, averaged + 1)
    const into = traced ?? data

    // 1. Integrate 6x6 octahedral irradiance + directional sky openness.
    const irrBase = traced ? globalProbeIdx * TRACED_FLOATS : baseFloat + DDGI_IRR_OFFSET * 4
    for (let t = 0; t < DDGI_IRR_TEXELS; t++) {
      const cnt = this.irrWeightCount[t]
      const wBase = t * DDGI_RAYS_PER_PROBE
      let accR = 0, accG = 0, accB = 0, accOpen = 0, wSum = 0
      for (let i = 0; i < cnt; i++) {
        const rIdx = this.irrWeightRayIdx[wBase + i]
        if (dists[rIdx] < 0) continue // Skip backface hits
        const w = this.irrWeightVal[wBase + i]
        const ro = rIdx * 4
        accR += rads[ro] * w
        accG += rads[ro + 1] * w
        accB += rads[ro + 2] * w
        accOpen += rads[ro + 3] * w
        wSum += w
      }
      const invW = wSum > 1e-5 ? 1 / wSum : 0
      const linR = accR * invW
      const linG = accG * invW
      const linB = accB * invW
      const newOpen = wSum > 1e-5 ? accOpen * invW : 1.0
      const newEncR = Math.sqrt(linR > 0 ? linR : 0)
      const newEncG = Math.sqrt(linG > 0 ? linG : 0)
      const newEncB = Math.sqrt(linB > 0 ? linB : 0)

      const out = irrBase + t * 4
      if (hyst === 0) {
        into[out] = Number.isFinite(newEncR) ? newEncR : 0
        into[out + 1] = Number.isFinite(newEncG) ? newEncG : 0
        into[out + 2] = Number.isFinite(newEncB) ? newEncB : 0
        into[out + 3] = Number.isFinite(newOpen) ? newOpen : 1
      } else {
        const pr = into[out], pg = into[out + 1], pb = into[out + 2], po = into[out + 3]
        // Drop hysteresis briefly on large lighting jumps (e.g. headlights turning on or lava flare).
        const maxDiff = Math.max(Math.abs(newEncR - pr), Math.abs(newEncG - pg), Math.abs(newEncB - pb))
        const hEff = maxDiff > 0.35 ? (traced ? 0 : hyst * 0.65) : hyst
        const ih = 1 - hEff
        into[out] = pr * hEff + newEncR * ih
        into[out + 1] = pg * hEff + newEncG * ih
        into[out + 2] = pb * hEff + newEncB * ih
        into[out + 3] = po * hyst + newOpen * invHyst
      }
    }

    // 2. Integrate 8x8 octahedral Chebyshev visibility moments (packed 2-per-vec4).
    const distBase = irrBase + (DDGI_DIST_OFFSET - DDGI_IRR_OFFSET) * 4
    const distTexels = DDGI_DIST_RES * DDGI_DIST_RES
    for (let t = 0; t < distTexels; t++) {
      const cnt = this.distWeightCount[t]
      const wBase = t * DDGI_RAYS_PER_PROBE
      let sumD = 0, sumD2 = 0, wSum = 0
      for (let i = 0; i < cnt; i++) {
        const rIdx = this.distWeightRayIdx[wBase + i]
        const rawD = dists[rIdx]
        const d = Math.min(Math.abs(rawD), maxDistMoment)
        const w = this.distWeightVal[wBase + i]
        sumD += d * w
        sumD2 += d * d * w
        wSum += w
      }
      const newD = wSum > 1e-5 ? sumD / wSum : maxDistMoment
      const newD2 = wSum > 1e-5 ? sumD2 / wSum : maxDistMoment * maxDistMoment
      const out = distBase + ((t >> 1) * 4) + ((t & 1) * 2)
      if (hyst === 0) {
        into[out] = newD
        into[out + 1] = newD2
      } else {
        into[out] = into[out] * hyst + newD * invHyst
        into[out + 1] = into[out + 1] * hyst + newD2 * invHyst
      }
    }

    // New ground shows its first light at once.
    if (traced && resetHyst) data.set(traced.subarray(irrBase, irrBase + TRACED_FLOATS), baseFloat + DDGI_IRR_OFFSET * 4)
    if (!traced || resetHyst) markDdgiProbeDirty(globalProbeIdx)
  }

  /** Trace one probe ray against Space Bases, active vehicles, lava, terrain heightfield, and sky dome. */
  private traceSingleRay(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number,
    occMin: number,
    occReach: number,
    steps: Float32Array,
    src: DdgiWorldSource,
    outOff: number,
    rayIdx: number,
  ): void {
    let bestT = maxDist
    let hitKind = 0 // 0 = sky, 1 = terrain, 2 = lava, 3 = proxy box (space base / vehicle)
    let hitNx = 0, hitNy = 1, hitNz = 0
    let hitR = 0, hitG = 0, hitB = 0
    let hitEmR = 0, hitEmG = 0, hitEmB = 0

    // 1. Space Base structural OBB proxies (decks, ramps, overpasses, rooms, columns, domes).
    const hits = this.hitBuffer
    const bases = hits ? this.remainingBases : src.spaceBases
    const slot = this.hitOffset + rayIdx * 8
    if (hits && hits[slot + 3] > 0 && hits[slot + 3] < bestT) {
      bestT = hits[slot + 3]
      hitNx = hits[slot]; hitNy = hits[slot + 1]; hitNz = hits[slot + 2]
      const vertex = hits[slot + 4]
      const local = this.tracer!.local
      if (vertex >= local.groundEnd && vertex < local.baseEnd) {
        if (hits[slot + 5] < 0) {
          this.rayRadiances.fill(0, outOff, outOff + 4)
          this.rayDists[rayIdx] = -bestT * 0.2
          return
        }
        hitKind = 3
        hitR = 0.42; hitG = 0.44; hitB = 0.46
      } else if (vertex >= local.foliageStart) {
        hitKind = 3
        hitR = 0.08; hitG = 0.18; hitB = 0.05
      } else {
        hitKind = 1
      }
    }
    if (bases && bases.length > 0) {
      const worldSize = src.worldSize
      for (let bi = 0; bi < bases.length; bi++) {
        const base = bases[bi]
        const bx = ox + wrapDelta(ox, base.x, worldSize)
        const bz = oz + wrapDelta(oz, base.z, worldSize)
        if (!raySphereHit(ox, oy, oz, dx, dy, dz, bx, base.y + base.centerY, bz, base.boundR, bestT)) {
          continue
        }
        // Transform ray once into base-local space (inverse yaw rotation).
        const rx = ox - bx, ry = oy - base.y, rz = oz - bz
        const c = base.cosYaw, s = base.sinYaw
        const lox = rx * c - rz * s
        const loz = rx * s + rz * c
        const ldx = dx * c - dz * s
        const ldz = dx * s + dz * c

        const boxes = base.boxes
        for (let k = 0; k < boxes.length; k++) {
          const box = boxes[k]
          const res = intersectAabb(lox, ry, loz, ldx, dy, ldz, box.cx, box.cy, box.cz, box.hx, box.hy, box.hz, bestT)
          if (!res) continue
          if (res.inside) {
            // Backface hit inside solid base geometry -> signal probe relocation!
            this.rayRadiances[outOff] = 0
            this.rayRadiances[outOff + 1] = 0
            this.rayRadiances[outOff + 2] = 0
            this.rayRadiances[outOff + 3] = 0
            this.rayDists[rayIdx] = -res.t * 0.2
            return
          }
          if (res.t < bestT) {
            bestT = res.t
            hitKind = 3
            // Rotate local normal back to world space.
            hitNx = res.nx * c + res.nz * s
            hitNy = res.ny
            hitNz = -res.nx * s + res.nz * c
            hitR = box.r; hitG = box.g; hitB = box.b
            hitEmR = box.emR * src.nightLevel
            hitEmG = box.emG * src.nightLevel
            hitEmB = box.emB * src.nightLevel
          }
        }
      }
    }

    // 2. Active vehicle hull OBB proxies (for crisp under-chassis occlusion & subtle paint bounce).
    const vehicles = src.vehicles
    if (vehicles && vehicles.length > 0) {
      for (let vi = 0; vi < vehicles.length; vi++) {
        const v = vehicles[vi]
        const bound = Math.max(v.hx, v.hy, v.hz) * 1.8
        if (!raySphereHit(ox, oy, oz, dx, dy, dz, v.x, v.y, v.z, bound, bestT)) continue
        const rx = ox - v.x, ry = oy - v.y, rz = oz - v.z
        const c = v.cosYaw, s = v.sinYaw
        const lox = rx * c - rz * s
        const loz = rx * s + rz * c
        const ldx = dx * c - dz * s
        const ldz = dx * s + dz * c
        const res = intersectAabb(lox, ry, loz, ldx, dy, ldz, 0, 0, 0, v.hx, v.hy, v.hz, bestT)
        if (!res) continue
        if (res.inside) {
          this.rayRadiances[outOff] = 0
          this.rayRadiances[outOff + 1] = 0
          this.rayRadiances[outOff + 2] = 0
          this.rayRadiances[outOff + 3] = 0
          this.rayDists[rayIdx] = -res.t * 0.2
          return
        }
        if (res.t < bestT) {
          bestT = res.t
          hitKind = 3
          hitNx = res.nx * c + res.nz * s
          hitNy = res.ny
          hitNz = -res.nx * s + res.nz * c
          hitR = v.r; hitG = v.g; hitB = v.b
          hitEmR = 0; hitEmG = 0; hitEmB = 0
        }
      }
    }

    // 3. Fast exact intersection against molten lava sea plane when looking downward on a lava sea world.
    if (src.hasLava && src.lavaSea && dy < -0.01 && oy > src.seaLevel) {
      const tSea = (src.seaLevel - oy) / dy
      if (tSea > 0.05 && tSea < bestT) {
        const lx = ox + dx * tSea
        const lz = oz + dz * tSea
        const groundAtSea = src.heightAt(lx, lz)
        if (!Number.isFinite(groundAtSea) || groundAtSea < src.seaLevel + 0.08) {
          bestT = tSea
          hitKind = 2
          hitNx = 0; hitNy = 1; hitNz = 0
        }
      }
    }

    // 4. Adaptive terrain heightfield + local lava pool/river raymarch.
    const checkLocalLava = src.hasLava && typeof src.liquidHeightAt === 'function' && typeof src.liquidKindAt === 'function'
    let prevT = 0
    for (let si = 0; si < steps.length; si++) {
      const t = steps[si]
      if (t >= bestT) break
      const px = ox + dx * t
      const py = oy + dy * t
      const pz = oz + dz * t
      const localGround = hits && this.tracer &&
        Math.abs(px - this.tracer.x) < 46 && Math.abs(pz - this.tracer.z) < 46
      if (localGround && !checkLocalLava) { prevT = t; continue }
      const h = src.heightAt(px, pz)
      let liqH = -1e9
      let isLava = false
      if (checkLocalLava) {
        const lh = src.liquidHeightAt!(px, pz)
        if (Number.isFinite(lh) && lh > h - 0.05 && src.liquidKindAt!(px, pz) === 'lava') {
          liqH = lh
          isLava = true
        }
      }
      if (localGround && !isLava) { prevT = t; continue }
      const surfH = isLava ? liqH : h
      if (Number.isFinite(surfH) && py <= surfH) {
        // Single midpoint refinement for crisp hit height with minimal heightAt evaluations.
        const mid = 0.5 * (prevT + t)
        const mx = ox + dx * mid, my = oy + dy * mid, mz = oz + dz * mid
        const mh = src.heightAt(mx, mz)
        let mSurf = mh
        if (isLava && checkLocalLava) {
          const mlh = src.liquidHeightAt!(mx, mz)
          if (Number.isFinite(mlh) && mlh > mh - 0.05) mSurf = mlh
        }
        bestT = my <= mSurf ? mid : t
        if (isLava) {
          hitKind = 2
          hitNx = 0; hitNy = 1; hitNz = 0
        } else {
          hitKind = 1
          const hx = ox + dx * bestT, hz = oz + dz * bestT
          const eps = bestT < 12 ? 0.6 : 1.8
          const h0 = src.heightAt(hx, hz)
          const gx = (src.heightAt(hx + eps, hz) - h0) / eps
          const gz = (src.heightAt(hx, hz + eps) - h0) / eps
          const invL = 1 / Math.hypot(gx, 1, gz)
          hitNx = -gx * invL
          hitNy = invL
          hitNz = -gz * invL
        }
        break
      }
      prevT = t
    }

    // 5. Evaluate secondary bounce / local emissive radiance (L_avg = E / PI units).
    // Sky dome misses contribute ZERO bounce RGB (preventing double-counting against HemisphereLight
    // and IBL, and eliminating unphysical night sky self-glow) while reporting full openness = 1.0!
    if (hitKind === 0) {
      this.rayRadiances[outOff] = 0
      this.rayRadiances[outOff + 1] = 0
      this.rayRadiances[outOff + 2] = 0
      this.rayRadiances[outOff + 3] = 1.0
      this.rayDists[rayIdx] = maxDist
      return
    }

    const hx = ox + dx * bestT
    const hy = oy + dy * bestT
    const hz = oz + dz * bestT

    if (hitKind === 2) {
      // Molten lava emissive surface: vivid warm orange-amber magma bounce!
      const wave = 0.86 + 0.28 * Math.sin(hx * 0.37 + hz * 0.29) * Math.cos(hx * 0.21 - hz * 0.43)
      this.rayRadiances[outOff] = 3.2 * wave
      this.rayRadiances[outOff + 1] = 0.68 * wave
      this.rayRadiances[outOff + 2] = 0.08 * wave
      this.rayRadiances[outOff + 3] = 1.0 // Lava emits light rather than casting dark AO
      this.rayDists[rayIdx] = bestT
      return
    }

    // Terrain albedo from biome palette + slope rock/snow blend + glowing lava shoreline.
    if (hitKind === 1) {
      const bio = BIOME_ALBEDOS[Math.max(0, Math.min(9, Math.round(src.look)))]
      const slope = Math.max(0, Math.min(1, (1 - hitNy) * 3.2))
      hitR = bio.gR + (bio.rR - bio.gR) * slope
      hitG = bio.gG + (bio.rG - bio.gG) * slope
      hitB = bio.gB + (bio.rB - bio.gB) * slope
      if (src.look === 2 && hy > 42) {
        const snowW = Math.min(1, (hy - 42) / 28) * (1 - slope * 0.65)
        hitR += (bio.sR - hitR) * snowW
        hitG += (bio.sG - hitG) * snowW
        hitB += (bio.sB - hitB) * snowW
      }
      hitEmR = 0; hitEmG = 0; hitEmB = 0
      // Incandescent volcanic shore crust right beside molten lava!
      if (src.hasLava) {
        const shoreH = hy - src.seaLevel
        if (src.lavaSea && shoreH > -0.5 && shoreH < 2.8) {
          const glow = Math.max(0, 1 - shoreH / 2.8)
          const g2 = glow * glow
          hitEmR = 1.35 * g2
          hitEmG = 0.28 * g2
          hitEmB = 0.03 * g2
        }
      }
    }

    // Shade hit point with direct sunlight bounce (smoothly gated to 0 as sun sets / night rises),
    // localized headlights, and energy-conserving multi-bounce!
    const sdx = src.sunDir[0], sdy = src.sunDir[1], sdz = src.sunDir[2]
    const ndl = hitNx * sdx + hitNy * sdy + hitNz * sdz
    let radR = hitEmR
    let radG = hitEmG
    let radB = hitEmB

    // Fade direct sunlit bounce smoothly to exact 0.0 at twilight/night so moon/starlight
    // never injects artificial glowing bounce under overhangs under high night auto-exposure.
    const dayFade = sunBounce(src)
    if (dayFade > 0.001 && ndl > 0.005) {
      let sunVis = hits && bestT === hits[slot + 3] ? hits[slot + 6] : 1
      if (sunVis && bases && bases.length > 0) {
        sunVis = this.testSunShadowAgainstBases(hx + hitNx * 0.12, hy + hitNy * 0.12, hz + hitNz * 0.12, sdx, sdy, sdz, bases, src.worldSize)
      }
      if (sunVis > 0) {
        // Reflected Lambertian radiance L = (albedo / PI) * sunColor * ndl
        const f = ndl * sunVis * dayFade * INV_PI * 0.88
        radR += hitR * src.sunColor[0] * f
        radG += hitG * src.sunColor[1] * f
        radB += hitB * src.sunColor[2] * f
      }
    }

    // Active vehicle headlights illuminating hit surface (soft warm indirect bounce at night!).
    const lamps = src.headlights
    if (lamps && lamps.length > 0) {
      for (let li = 0; li < lamps.length; li++) {
        const lp = lamps[li]
        const tx = lp.x - hx, ty = lp.y - hy, tz = lp.z - hz
        const d2 = tx * tx + ty * ty + tz * tz
        const maxR2 = lp.range * lp.range
        if (d2 >= maxR2 || d2 < 1e-4) continue
        const dist = Math.sqrt(d2)
        const invD = 1 / dist
        const lx = tx * invD, ly = ty * invD, lz = tz * invD
        const nl = hitNx * lx + hitNy * ly + hitNz * lz
        if (nl <= 0.001) continue
        // Spot cone alignment: angle between ray from lamp to hit (`-L`) and lamp forward dir.
        const spotDot = -(lx * lp.dx + ly * lp.dy + lz * lp.dz)
        if (spotDot <= lp.cosOuter) continue
        const coneT = Math.min(1, (spotDot - lp.cosOuter) / Math.max(1e-4, lp.cosInner - lp.cosOuter))
        const cone = coneT * coneT * (3 - 2 * coneT)
        const rRatio = d2 / maxR2
        const win = Math.max(0, 1 - rRatio * rRatio)
        const atten = (lp.intensity * cone * win * win * nl) / (d2 + 1.2)
        radR += hitR * lp.r * atten * INV_PI
        radG += hitG * lp.g * atten * INV_PI
        radB += hitB * lp.b * atten * INV_PI
      }
    }

    // Multi-bounce feedback from previous frame's probe grid (energy-conserving, clamped <= 0.75).
    if (this.multiBounceGain > 0.001) {
      const prev = this.sampleCpuIrradiance(hx, hy, hz, hitNx, hitNy, hitNz)
      const g = this.multiBounceGain
      radR += hitR * prev[0] * g
      radG += hitG * prev[1] * g
      radB += hitB * prev[2] * g
    }

    // Distance-based sky openness: nearby overhangs/decks/chassis occlude ambient sky; distant hills do not.
    const openT = Math.max(0, Math.min(1, (bestT - occMin) / Math.max(0.5, occReach - occMin)))
    const openness = openT * openT * (3 - 2 * openT)

    this.rayRadiances[outOff] = Math.min(6.0, Math.max(0, radR))
    this.rayRadiances[outOff + 1] = Math.min(6.0, Math.max(0, radG))
    this.rayRadiances[outOff + 2] = Math.min(6.0, Math.max(0, radB))
    this.rayRadiances[outOff + 3] = openness
    this.rayDists[rayIdx] = bestT
  }

  /** Fast shadow ray against nearby Space Base OBBs so ground under overhangs casts real bounce contrast. */
  private testSunShadowAgainstBases(
    ox: number, oy: number, oz: number,
    sdx: number, sdy: number, sdz: number,
    bases: readonly DdgiSpaceBaseProxy[],
    worldSize: number,
  ): number {
    for (let bi = 0; bi < bases.length; bi++) {
      const base = bases[bi]
      const bx = ox + wrapDelta(ox, base.x, worldSize)
      const bz = oz + wrapDelta(oz, base.z, worldSize)
      if (!raySphereHit(ox, oy, oz, sdx, sdy, sdz, bx, base.y + base.centerY, bz, base.boundR, 90)) continue
      const rx = ox - bx, ry = oy - base.y, rz = oz - bz
      const c = base.cosYaw, s = base.sinYaw
      const lox = rx * c - rz * s
      const loz = rx * s + rz * c
      const ldx = sdx * c - sdz * s
      const ldz = sdx * s + sdz * c
      const boxes = base.boxes
      for (let k = 0; k < boxes.length; k++) {
        const box = boxes[k]
        const hit = intersectAabb(lox, ry, loz, ldx, sdy, ldz, box.cx, box.cy, box.cz, box.hx, box.hy, box.hz, 90)
        if (hit) return 0
      }
    }
    return 1
  }

  private readonly cpuSampleOut: [number, number, number] = [0, 0, 0]

  /** Fast nearest-probe CPU lookup for multi-bounce feedback during ray tracing. */
  private sampleCpuIrradiance(
    wx: number, wy: number, wz: number,
    nx: number, ny: number, nz: number,
  ): readonly [number, number, number] {
    const out = this.cpuSampleOut
    for (let ci = 0; ci < DDGI_CASCADE_COUNT; ci++) {
      const c = this.cascades[ci]
      const sp = c.spacing
      const gx = Math.round((wx - c.anchor[0]) / sp)
      const gy = Math.round((wy - c.anchor[1]) / sp)
      const gz = Math.round((wz - c.anchor[2]) / sp)
      if (gx < 0 || gx >= DDGI_GRID_X || gy < 0 || gy >= DDGI_GRID_Y || gz < 0 || gz >= DDGI_GRID_Z) {
        continue
      }
      const { physIdx } = logicalToPhysicalProbe(gx, gy, gz, c.scrollMod, c.counts)
      const baseFloat = (ci * DDGI_PROBES_PER_CASCADE + physIdx) * DDGI_PROBE_STRIDE_VEC4 * 4
      if (ddgiGpuState.data[baseFloat + 3] > 1.5) continue
      ddgiOctEncode(nx, ny, nz, this.octScratch)
      const tx = Math.max(0, Math.min(DDGI_IRR_RES - 1, Math.floor((this.octScratch[0] * 0.5 + 0.5) * DDGI_IRR_RES)))
      const ty = Math.max(0, Math.min(DDGI_IRR_RES - 1, Math.floor((this.octScratch[1] * 0.5 + 0.5) * DDGI_IRR_RES)))
      const off = baseFloat + (DDGI_IRR_OFFSET + ty * DDGI_IRR_RES + tx) * 4
      const er = ddgiGpuState.data[off]
      const eg = ddgiGpuState.data[off + 1]
      const eb = ddgiGpuState.data[off + 2]
      out[0] = er * er
      out[1] = eg * eg
      out[2] = eb * eb
      return out
    }
    // Multi-bounce fallback outside cascade is zero secondary bounce (no sky double-counting).
    out[0] = 0
    out[1] = 0
    out[2] = 0
    return out
  }

  dispose(): void {
    this.disposed = true
    this.releaseCompute()
    ddgiGpuState.global.x = 0
  }
}
