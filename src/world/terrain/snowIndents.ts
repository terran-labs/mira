/**
 * Compact WebGPU snow-indentation normal field (extending #1286).
 *
 * Keeps the nearest snow footprints (Yeti camp trails, Rey boots) in one bounded 12 KiB read-only
 * StorageBufferAttribute (16x16 coarse spatial grid + up to 128 analytic capsule records). Evaluated inline inside the snowy terrain normalNode and camp hearth
 * snow pool strictly on WebGPU (`builder.isAvailable('storageBuffer')`):
 *
 *  - ZERO extra fragment texture samplers or sampled textures (safe on 16/16 Fire Ultra).
 *  - ZERO extra render passes or draw calls.
 *  - ZERO WGSL loops (8 unrolled calls to one shared slot helper, immediate empty-cell early-out).
 *  - ZERO cost on WebGL 2 (compile-time constant vec3(0) / float(1) fallback).
 *  - Analytic C1 bowl + pushed-up snow rim gradients so headlights, firelight and moonlight
 *    physically rake across footprint rims without dFdx/dFdy zebra streaks (#1278).
 *
 * Vehicles record nothing here (#2058): their ruts reached only the metres round the camera and
 * jumped with its grid, so a wheel's track on snow is its ribbon alone. The rut kind stays for the
 * rebuild on #1802.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, clamp, cos, dot, float, floor, max, min, mix, positionWorld, renderGroup,
  round, select, smoothstep, storage, uint, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { wrapDelta } from '../../../shared/wrap'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Coarse spatial binning grid side (20x20 cells covering 40 m x 40 m around the camera). */
export const SNOW_INDENT_GRID = 20
/** Width of one coarse spatial cell, metres. */
export const SNOW_INDENT_CELL = 2.0
/** Half-width of the active camera-centered snow-indent window, metres (20 m). */
export const SNOW_INDENT_HALF_SPAN = SNOW_INDENT_GRID * SNOW_INDENT_CELL * 0.5
/** Maximum indent indices stored per 2.0 m x 2.0 m spatial cell (2 vec4s). */
export const SNOW_INDENT_SLOTS_PER_CELL = 8
/** Leading vec4 count occupied by the 20x20x2 spatial grid table (800 vec4s = 12.5 KiB). */
export const SNOW_INDENT_HEADER_VEC4S = SNOW_INDENT_GRID * SNOW_INDENT_GRID * 2
/** Maximum nearest snow indentations packed into the GPU buffer at once (128 * 2 vec4s = 4 KiB). */
export const SNOW_INDENT_MAX = 128
/** Total vec4 elements in the single compact StorageBufferAttribute (1056 vec4s = 16.5 KiB). */
export const SNOW_INDENT_BUFFER_VEC4S = SNOW_INDENT_HEADER_VEC4S + SNOW_INDENT_MAX * 2
/** Normalized support radius (multiple of half-width) where the raised rim returns to zero. */
export const SNOW_INDENT_SUPPORT = 1.38
/** Peak slope scale (metres rise per metre run at depth = 1) for a natural pressed snow wall. */
export const SNOW_INDENT_SLOPE_AMP = 0.22
/** Pushed-up snow rim height relative to bowl depth. */
export const SNOW_INDENT_RIM_RATIO = 0.13
/** Indent kinds stored in record d1.w: 0 = continuous tire rut, 1 = discrete boot/Yeti footprint. */
export const SNOW_INDENT_KIND_RUT = 0
export const SNOW_INDENT_KIND_PRINT = 1
/** Normalized snow-track refill windows shared with RibbonBatch (#1473): raised rims slump before troughs fill. */
export const SNOW_REFILL_RIM_START = 0.12
export const SNOW_REFILL_RIM_END = 0.58
export const SNOW_REFILL_TROUGH_START = 0.30
export const SNOW_REFILL_TROUGH_END = 1.0

function smooth01(lo: number, hi: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

/** Share of a snow track's trough depth remaining at normalized refill age `age` (matches sprites.ts `markAlong`). */
export function snowTrackTroughKeep(age: number): number {
  if (!Number.isFinite(age)) return 0
  if (age <= SNOW_REFILL_TROUGH_START) return 1
  if (age >= SNOW_REFILL_TROUGH_END) return 0
  return 1 - smooth01(SNOW_REFILL_TROUGH_START, SNOW_REFILL_TROUGH_END, age)
}

/** Share of a snow track's raised rim remaining at normalized refill age `age`: slumps first when refill is on. */
export function snowTrackRimKeep(age: number, refillOn = true): number {
  if (!Number.isFinite(age)) return 0
  if (!refillOn) return snowTrackTroughKeep(age)
  if (age <= SNOW_REFILL_RIM_START) return 1
  if (age >= SNOW_REFILL_RIM_END) return 0
  return 1 - smooth01(SNOW_REFILL_RIM_START, SNOW_REFILL_RIM_END, age)
}

/**
 * Effective snow-track refill rate multiplier (>= 1): 1 in calm air or when disabled, rising up to
 * 6x in strong wind and storms so fresh tracks drift over naturally without altering terrain height or grip.
 */
export function snowTrackRefillRate(windStrength: number, storm: number, setting = 1): number {
  if (!(setting > 0.5)) return 1
  const w = Number.isFinite(windStrength) ? Math.max(0, Math.min(1, windStrength)) : 0
  const s = Number.isFinite(storm) ? Math.max(0, Math.min(1, storm)) : 0
  return 1 + Math.min(5, w * 2.4 + s * 2.6)
}

const MAX_DYNAMIC_RUTS = 256
const RECENTER_STEP = SNOW_INDENT_CELL * 0.5 // 1.75 m hysteresis avoids unnecessary CPU rebuilds
const FADE_TICK_S = 0.25

/** Static or dynamic snow indentation segment in world XZ coordinates. */
export interface SnowIndentInput {
  ax: number
  az: number
  bx: number
  bz: number
  /** Half-width of the pressed trough, metres. */
  halfWidth: number
  /** Depression strength in (0, 1]. */
  depth: number
  /** Raised rim multiplier (defaults to 1). */
  rim?: number
  /** 0 = tire rut (constant width, subtle transverse ribs), 1 = footprint (tapered heel-to-ball). */
  kind?: number
}

interface DynamicIndent {
  ax: number
  az: number
  bx: number
  bz: number
  halfWidth: number
  depth: number
  rim: number
  kind: number
  born: number
  life: number
  serial: number
}

interface Candidate {
  ax: number
  az: number
  bx: number
  bz: number
  halfWidth: number
  depth: number
  rim: number
  kind: number
  distSq: number
}

// Single shared 12 KiB read-only storage buffer for snowy terrain + camp fire snow pool.
// Never disposed per-material so sibling terrain materials or planet swaps stay valid.
const bufferData = new Float32Array(SNOW_INDENT_BUFFER_VEC4S * 4)
bufferData.fill(-1, 0, SNOW_INDENT_HEADER_VEC4S * 4)
const sharedBuffer = new THREE.StorageBufferAttribute(bufferData, 4)
const sharedStorage = storage(sharedBuffer, 'vec4').toReadOnly()

const staticGroups = new Map<object, readonly SnowIndentInput[]>()
const dynamicRing: DynamicIndent[] = Array.from({ length: MAX_DYNAMIC_RUTS }, () => ({
  ax: 0, az: 0, bx: 0, bz: 0, halfWidth: 0, depth: 0, rim: 1, kind: 0, born: -1e9, life: 0, serial: 0,
}))
let dynamicCursor = 0
let dynamicSerial = 0
let dynamicCount = 0
let currentClock = 0
let refillEnabled = true
let lastFadeClock = -1e9
let currentWorldSize = 2048
let originX = NaN
let originZ = NaN
let activeCount = 0
let dirty = true

// Reusable scratch buffers for zero-GC packing.
const candidates: Candidate[] = []
const cellCounts = new Uint8Array(SNOW_INDENT_GRID * SNOW_INDENT_GRID)

/** Uniform packed as (originX, originZ, activeCount, invWorldSize) in renderGroup. */
const uIndentOrigin = uniform(new THREE.Vector4(0, 0, 0, 0)).setGroup(renderGroup)
uIndentOrigin.onRenderUpdate((frame) => {
  const eye = frame.camera?.position
  if (eye && Number.isFinite(eye.x + eye.z)) {
    syncSnowIndents(eye.x, eye.z, currentWorldSize)
  }
  return uIndentOrigin.value
})

/** Update the active world wrap size so camera-relative wrapping matches the terrain. */
export function setSnowIndentWorldSize(size: number): void {
  if (!Number.isFinite(size) || size <= 0) return
  if (currentWorldSize !== size) {
    currentWorldSize = size
    dirty = true
  }
}

/** Register static snow footprints (such as Yeti camp foraging trails) owned by `owner`. */
export function registerSnowFootprints(owner: object, items: readonly SnowIndentInput[]): void {
  if (!items.length) {
    if (staticGroups.delete(owner)) dirty = true
    return
  }
  const clean: SnowIndentInput[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (
      !Number.isFinite(it.ax + it.az + it.bx + it.bz + it.halfWidth + it.depth)
      || it.halfWidth < 0.03 || it.depth <= 0.01
    ) continue
    clean.push({
      ax: it.ax,
      az: it.az,
      bx: it.bx,
      bz: it.bz,
      halfWidth: Math.min(2.0, it.halfWidth),
      depth: Math.min(1.25, it.depth),
      rim: it.rim !== undefined && Number.isFinite(it.rim) ? Math.max(0, Math.min(2, it.rim)) : 1,
      kind: it.kind ?? SNOW_INDENT_KIND_PRINT,
    })
  }
  if (clean.length) staticGroups.set(owner, clean)
  else staticGroups.delete(owner)
  dirty = true
}

/** Unregister all static footprints previously registered under `owner`. */
export function unregisterSnowFootprints(owner: object): void {
  if (staticGroups.delete(owner)) dirty = true
}

/** Advance the fade/refill clock for dynamic tire ruts and bootprints. */
export function setSnowIndentClock(clock: number, refillOn = true): void {
  if (!Number.isFinite(clock)) return
  currentClock = clock
  const nextRefill = Boolean(refillOn)
  if (nextRefill !== refillEnabled) {
    refillEnabled = nextRefill
    if (dynamicCount > 0) dirty = true
  }
  if (dynamicCount > 0 && Math.abs(clock - lastFadeClock) >= FADE_TICK_S) {
    lastFadeClock = clock
    dirty = true
  }
}

/**
 * Record or extend a dynamic snow indentation segment (tire rut or bootprint).
 * Pass `updateSerial` returned from a previous call to stretch the live leading segment in place
 * without consuming a new ring slot. Returns the assigned serial (or -1 if rejected).
 */
export function recordSnowIndent(
  ax: number, az: number, bx: number, bz: number,
  halfWidth: number, depth: number, life: number, clock: number,
  kind: number = SNOW_INDENT_KIND_RUT,
  updateSerial = -1,
  rim = 1,
): number {
  if (
    !Number.isFinite(ax + az + bx + bz + halfWidth + depth + life + clock + rim)
    || halfWidth < 0.03 || depth <= 0.01 || life <= 0.05
  ) return -1
  currentClock = clock
  const hw = Math.min(2.0, halfWidth)
  const d = Math.min(1.25, depth)
  const r = Math.max(0, Math.min(2, rim))

  if (updateSerial > 0) {
    // Check if the most recently written slot still holds this serial (typical live head stretch).
    const idx = (updateSerial - 1) % MAX_DYNAMIC_RUTS
    const slot = dynamicRing[idx]
    if (slot.serial === updateSerial) {
      slot.ax = ax
      slot.az = az
      slot.bx = bx
      slot.bz = bz
      slot.halfWidth = hw
      slot.depth = d
      slot.rim = r
      slot.kind = kind
      slot.born = clock
      slot.life = life
      dirty = true
      return updateSerial
    }
  }

  const serial = ++dynamicSerial
  const slot = dynamicRing[dynamicCursor]
  dynamicCursor = (dynamicCursor + 1) % MAX_DYNAMIC_RUTS
  slot.ax = ax
  slot.az = az
  slot.bx = bx
  slot.bz = bz
  slot.halfWidth = hw
  slot.depth = d
  slot.rim = r
  slot.kind = kind
  slot.born = clock
  slot.life = life
  slot.serial = serial
  if (dynamicCount < MAX_DYNAMIC_RUTS) dynamicCount++
  dirty = true
  return serial
}

/** Shift dynamic tire ruts across a world tile seam (matching RibbonBatch.shift). */
export function shiftDynamicSnowIndents(dx: number, dz: number): void {
  if (!Number.isFinite(dx + dz) || (dx === 0 && dz === 0) || dynamicCount === 0) return
  for (let i = 0; i < MAX_DYNAMIC_RUTS; i++) {
    const slot = dynamicRing[i]
    if (slot.life <= 0) continue
    slot.ax += dx
    slot.az += dz
    slot.bx += dx
    slot.bz += dz
  }
  dirty = true
}

/** Clear all dynamic tire ruts and bootprints (called on world reset or effects dispose), or those whose place is `gone`, as a brush stroke moved the ground there (#1508). */
export function clearDynamicSnowIndents(gone?: (x: number, z: number) => boolean): void {
  if (dynamicCount === 0 && dynamicSerial === 0) return
  if (gone) {
    for (const slot of dynamicRing) if (slot.life > 0 && gone(slot.ax, slot.az)) { slot.life = 0; slot.serial = 0; dirty = true }
    return
  }
  for (let i = 0; i < MAX_DYNAMIC_RUTS; i++) {
    dynamicRing[i].life = 0
    dynamicRing[i].serial = 0
  }
  dynamicCursor = 0
  dynamicCount = 0
  dirty = true
}

/** Reset both static footprints and dynamic ruts (primarily for isolated unit tests). */
export function resetSnowIndents(): void {
  staticGroups.clear()
  clearDynamicSnowIndents()
  currentClock = 0
  refillEnabled = true
  lastFadeClock = -1e9
  originX = NaN
  originZ = NaN
  activeCount = 0
  bufferData.fill(-1, 0, SNOW_INDENT_HEADER_VEC4S * 4)
  bufferData.fill(0, SNOW_INDENT_HEADER_VEC4S * 4)
  uIndentOrigin.value.set(0, 0, 0, 0)
  sharedBuffer.needsUpdate = true
  dirty = false
}

/** Read-only diagnostic view of the packed snow-indent buffer state (for tests). */
export function snowIndentDebugState(): {
  readonly activeCount: number
  readonly originX: number
  readonly originZ: number
  readonly buffer: THREE.StorageBufferAttribute
  readonly data: Float32Array
} {
  return { activeCount, originX, originZ, buffer: sharedBuffer, data: bufferData }
}

/** Fade factors over a dynamic snow rut's lifetime: rim slumps first, then trough fills in lockstep with RibbonBatch. */
function dynamicFade(born: number, life: number, clock: number): { depth: number; rim: number } {
  const age = (clock - born) / life
  if (age >= 1) return { depth: 0, rim: 0 }
  return {
    depth: snowTrackTroughKeep(age),
    rim: snowTrackRimKeep(age, refillEnabled),
  }
}

/**
 * Rebuild the 12 KiB spatial grid + nearest-indent storage buffer around `(camX, camZ)` when the
 * camera moves beyond hysteresis or indent data changed. Zero GPU upload when unchanged.
 */
export function syncSnowIndents(camX: number, camZ: number, worldSize = currentWorldSize): number {
  if (!Number.isFinite(camX + camZ)) return activeCount
  const size = Number.isFinite(worldSize) && worldSize > 0 ? worldSize : 0
  const hasAny = staticGroups.size > 0 || dynamicCount > 0
  if (!hasAny) {
    if (activeCount !== 0 || dirty) {
      activeCount = 0
      dirty = false
      uIndentOrigin.value.set(camX, camZ, 0, size > 0 ? 1 / size : 0)
    }
    return 0
  }

  const qx = Math.round(camX / RECENTER_STEP) * RECENTER_STEP
  const qz = Math.round(camZ / RECENTER_STEP) * RECENTER_STEP
  if (!dirty && Number.isFinite(originX) && Math.abs(qx - originX) < RECENTER_STEP * 0.5 && Math.abs(qz - originZ) < RECENTER_STEP * 0.5) {
    return activeCount
  }

  originX = qx
  originZ = qz
  dirty = false

  let count = 0
  const half = SNOW_INDENT_HALF_SPAN
  const pushCandidate = (
    ax: number, az: number, bx: number, bz: number,
    halfWidth: number, depth: number, rim: number, kind: number,
  ) => {
    const hdx = (size > 0 ? wrapDelta(ax, bx, size) : bx - ax) * 0.5
    const hdz = (size > 0 ? wrapDelta(az, bz, size) : bz - az) * 0.5
    const midX = ax + hdx
    const midZ = az + hdz
    const dx = size > 0 ? wrapDelta(qx, midX, size) : midX - qx
    const dz = size > 0 ? wrapDelta(qz, midZ, size) : midZ - qz
    const segHx = Math.abs(hdx)
    const segHz = Math.abs(hdz)
    const pad = halfWidth * SNOW_INDENT_SUPPORT * (kind > 0.5 ? 1.15 : 1.0)
    if (Math.abs(dx) - segHx - pad > half || Math.abs(dz) - segHz - pad > half) return
    let c = candidates[count]
    if (!c) {
      c = { ax: 0, az: 0, bx: 0, bz: 0, halfWidth: 0, depth: 0, rim: 1, kind: 0, distSq: 0 }
      candidates[count] = c
    }
    c.ax = dx - hdx
    c.az = dz - hdz
    c.bx = dx + hdx
    c.bz = dz + hdz
    c.halfWidth = halfWidth
    c.depth = depth
    c.rim = rim
    c.kind = kind
    c.distSq = dx * dx + dz * dz
    count++
  }

  for (const list of staticGroups.values()) {
    for (let i = 0; i < list.length; i++) {
      const it = list[i]
      pushCandidate(it.ax, it.az, it.bx, it.bz, it.halfWidth, it.depth, it.rim ?? 1, it.kind ?? SNOW_INDENT_KIND_PRINT)
    }
  }

  if (dynamicCount > 0) {
    let liveDynamic = 0
    for (let i = 0; i < MAX_DYNAMIC_RUTS; i++) {
      const slot = dynamicRing[i]
      if (slot.life <= 0) continue
      const fade = dynamicFade(slot.born, slot.life, currentClock)
      if (fade.depth <= 0.02) {
        slot.life = 0
        slot.serial = 0
        continue
      }
      liveDynamic++
      pushCandidate(slot.ax, slot.az, slot.bx, slot.bz, slot.halfWidth, slot.depth * fade.depth, slot.rim * fade.rim, slot.kind)
    }
    dynamicCount = liveDynamic
  }

  if (count === 0) {
    activeCount = 0
    uIndentOrigin.value.set(qx, qz, 0, size > 0 ? 1 / size : 0)
    return 0
  }

  // Keep nearest SNOW_INDENT_MAX indents so nearby footprints/ruts always win cell slots.
  candidates.length = count
  candidates.sort((a, b) => a.distSq - b.distSq)
  const packed = Math.min(count, SNOW_INDENT_MAX)

  // Clear spatial header to -1 sentinel and reset per-cell counters.
  bufferData.fill(-1, 0, SNOW_INDENT_HEADER_VEC4S * 4)
  cellCounts.fill(0)

  const invCell = 1 / SNOW_INDENT_CELL
  for (let i = 0; i < packed; i++) {
    const c = candidates[i]
    const recOff = (SNOW_INDENT_HEADER_VEC4S + i * 2) * 4
    bufferData[recOff] = c.ax
    bufferData[recOff + 1] = c.az
    bufferData[recOff + 2] = c.bx
    bufferData[recOff + 3] = c.bz
    bufferData[recOff + 4] = c.halfWidth
    bufferData[recOff + 5] = c.depth
    bufferData[recOff + 6] = c.rim
    bufferData[recOff + 7] = c.kind

    const pad = c.halfWidth * SNOW_INDENT_SUPPORT * (c.kind > 0.5 ? 1.15 : 1.0)
    const minX = Math.min(c.ax, c.bx) - pad + half
    const maxX = Math.max(c.ax, c.bx) + pad + half
    const minZ = Math.min(c.az, c.bz) - pad + half
    const maxZ = Math.max(c.az, c.bz) + pad + half
    const cx0 = Math.max(0, Math.min(SNOW_INDENT_GRID - 1, Math.floor(minX * invCell)))
    const cx1 = Math.max(0, Math.min(SNOW_INDENT_GRID - 1, Math.floor(maxX * invCell)))
    const cz0 = Math.max(0, Math.min(SNOW_INDENT_GRID - 1, Math.floor(minZ * invCell)))
    const cz1 = Math.max(0, Math.min(SNOW_INDENT_GRID - 1, Math.floor(maxZ * invCell)))

    for (let cz = cz0; cz <= cz1; cz++) {
      const row = cz * SNOW_INDENT_GRID
      for (let cx = cx0; cx <= cx1; cx++) {
        const cell = row + cx
        const slotIdx = cellCounts[cell]
        if (slotIdx >= SNOW_INDENT_SLOTS_PER_CELL) continue
        cellCounts[cell] = slotIdx + 1
        bufferData[cell * 8 + slotIdx] = i
      }
    }
  }

  activeCount = packed
  uIndentOrigin.value.set(qx, qz, packed, size > 0 ? 1 / size : 0)
  sharedBuffer.needsUpdate = true
  return packed
}

// ---------------------------------------------------------------------------
// Pure JS analytic twin (exact parity with the WGSL evaluation below)
// ---------------------------------------------------------------------------

/** Evaluate the C1 bowl + pushed-up snow rim height derivative dH/ds and bowl depression at normalized radius `s`. */
export function snowIndentProfile(s: number, rimMult = 1): { slope: number; bowl: number; height: number } {
  if (!Number.isFinite(s) || s < 0 || s >= SNOW_INDENT_SUPPORT) {
    return { slope: 0, bowl: 0, height: 0 }
  }
  // Concave bowl for s in [0, 1.0]: B(s) = -(1 - h(u)), h(u) = u^2*(3 - 2u), B'(s) = 6*u*(1 - u)
  let bowl = 0
  let bowlSlope = 0
  if (s < 1.0) {
    const u = s
    bowl = 1 - u * u * (3 - 2 * u)
    bowlSlope = 6 * u * (1 - u)
  }
  // Delicate pushed-up snow lip for s in [0.78, 1.38] (peak at s = 1.08, span 0.60):
  // R(s) = 16 * u^2 * (1 - u)^2, R'(s) = 32 * u * (1 - u) * (1 - 2u) / 0.60
  let rim = 0
  let rimSlope = 0
  if (s > 0.78 && s < 1.38) {
    const u = (s - 0.78) / 0.60
    const u1 = 1 - u
    rim = 16 * u * u * u1 * u1
    rimSlope = (32 * u * u1 * (1 - 2 * u)) / 0.60
  }
  const rk = SNOW_INDENT_RIM_RATIO * rimMult
  return {
    slope: bowlSlope + rk * rimSlope,
    bowl,
    height: rk * rim - bowl,
  }
}

/**
 * Pure JS reference evaluation of the packed snow-indent buffer at origin-local `(lx, lz)`.
 * Returns `{ dhdx, dhdz, bowl }` matching the WebGPU shader's analytic normal perturbation.
 */
export function sampleSnowIndentAt(
  lx: number, lz: number,
  data: Float32Array = bufferData,
  count: number = activeCount,
): { dhdx: number; dhdz: number; bowl: number } {
  if (!(count > 0) || !Number.isFinite(lx + lz)) return { dhdx: 0, dhdz: 0, bowl: 0 }
  const half = SNOW_INDENT_HALF_SPAN
  const gx = (lx + half) / SNOW_INDENT_CELL
  const gz = (lz + half) / SNOW_INDENT_CELL
  if (gx < 0 || gx >= SNOW_INDENT_GRID || gz < 0 || gz >= SNOW_INDENT_GRID) {
    return { dhdx: 0, dhdz: 0, bowl: 0 }
  }
  const cell = Math.floor(gz) * SNOW_INDENT_GRID + Math.floor(gx)
  const cellBase = cell * 8
  if (data[cellBase] < 0) return { dhdx: 0, dhdz: 0, bowl: 0 }

  let bestS = 10.0
  let bestCmp = 10.0
  let bestGx = 0
  let bestGz = 0
  let bestDepth = 0
  let bestRim = 1

  for (let slot = 0; slot < SNOW_INDENT_SLOTS_PER_CELL; slot++) {
    const idx = data[cellBase + slot]
    if (idx < 0) break
    const off = (SNOW_INDENT_HEADER_VEC4S + idx * 2) * 4
    const ax = data[off], az = data[off + 1], bx = data[off + 2], bz = data[off + 3]
    const hw = data[off + 4], depth = data[off + 5], rim = data[off + 6], kind = data[off + 7]
    const vx = bx - ax, vz = bz - az
    const ux = lx - ax, uz = lz - az
    const len2 = Math.max(vx * vx + vz * vz, 1e-6)
    const t = Math.max(0, Math.min(1, (ux * vx + uz * vz) / len2))
    const rx = ux - vx * t, rz = uz - vz * t
    const dist = Math.hypot(rx, rz)
    const wEff = hw * (kind > 0.5 ? 0.82 + 0.30 * t : 1.0)
    const s = dist / Math.max(wEff, 0.02)
    if (s >= SNOW_INDENT_SUPPORT) continue
    const invD = 1 / Math.max(dist, 1e-4)
    const nx = rx * invD, nz = rz * invD
    const cmp = s + (1 - Math.min(1, depth)) * 0.45
    if (bestS >= 9.0) {
      bestS = s
      bestCmp = cmp
      bestGx = nx
      bestGz = nz
      bestDepth = depth
      bestRim = rim
    } else {
      const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (bestCmp - cmp) / 0.14))
      bestS = bestS + (s - bestS) * h
      bestCmp = bestCmp + (cmp - bestCmp) * h - 0.07 * h * (1 - h)
      bestGx = bestGx + (nx - bestGx) * h
      bestGz = bestGz + (nz - bestGz) * h
      bestDepth = bestDepth + (depth - bestDepth) * h
      bestRim = bestRim + (rim - bestRim) * h
    }
  }

  if (bestS >= SNOW_INDENT_SUPPORT) return { dhdx: 0, dhdz: 0, bowl: 0 }
  const prof = snowIndentProfile(bestS, bestRim)
  const edge = Math.max(Math.abs(lx), Math.abs(lz))
  const winT = Math.max(0, Math.min(1, (edge - (half - 4.0)) / 3.5))
  const winFade = 1 - winT * winT * (3 - 2 * winT)
  const amp = bestDepth * SNOW_INDENT_SLOPE_AMP * winFade
  return {
    dhdx: bestGx * prof.slope * amp,
    dhdz: bestGz * prof.slope * amp,
    bowl: prof.bowl * bestDepth * winFade,
  }
}

// ---------------------------------------------------------------------------
// TSL WebGPU shader nodes (0 texture samplers, 0 WGSL loops, WebGL 2 no-op)
// ---------------------------------------------------------------------------

/**
 * Evaluate one capsule/footprint record against local XZ position `lp`.
 * Returns vec4(s, nx, nz, alongPhase) where s >= 2.0 signals outside support.
 * Emitted once as a shared WGSL function and called per non-empty cell slot.
 */
/**
 * Evaluate one capsule/footprint record (`d0`, `d1`) against origin-local XZ `lp`.
 * Returns vec4(s, nx, nz, depth) where s >= 2.0 signals outside support.
 * Pass `d0` and `d1` as explicit parameters rather than capturing `sharedStorage` inside
 * a typed top-level WGSL `Fn`, so WGSLNodeBuilder never emits an out-of-scope `nodeUniform0`
 * reference in `fragment_terrain` or `fragment_Hearth reflected in snow` (#1286).
 */
const evalSnowIndentSlotFn = Fn(([lp, d0, d1]: [N, N, N]) => {
  const out = vec4(10, 0, 0, 0).toVar()
  const v = d0.zw.sub(d0.xy).toVar()
  const u = lp.sub(d0.xy).toVar()
  const len2 = max(dot(v, v), float(1e-6))
  const t = clamp(dot(u, v).div(len2), float(0), float(1)).toVar()
  const r = u.sub(v.mul(t)).toVar()
  const dist = r.length().toVar()
  const isPrint = d1.w.greaterThan(0.5)
  const wEff = d1.x.mul(select(isPrint, float(0.82).add(t.mul(0.30)), float(1.0))).max(0.02).toVar()
  const s = dist.div(wEff).toVar()
  If(s.lessThan(SNOW_INDENT_SUPPORT), () => {
    const n = r.div(max(dist, float(1e-4)))
    out.assign(vec4(s, n.x, n.y, d1.y))
  })
  return out
}, {
  lp: 'vec2', d0: 'vec4', d1: 'vec4', return: 'vec4',
})

/**
 * Core WebGPU storage-buffer lookup at origin-local XZ `lp` and world XZ `wp`.
 * Returns vec3(dhdx, dhdz, bowlDepression). Call strictly inside a `builder.isAvailable('storageBuffer')` guard.
 */
function sampleStorageSlope(lp: N, wp: N, worldFoot: N): N {
  return Fn(() => {
    const out = vec3(0, 0, 0).toVar()
    const half = float(SNOW_INDENT_HALF_SPAN)
    const g = lp.add(half).mul(1 / SNOW_INDENT_CELL).toVar()
    If(
      g.x.greaterThanEqual(0).and(g.x.lessThan(SNOW_INDENT_GRID))
        .and(g.y.greaterThanEqual(0)).and(g.y.lessThan(SNOW_INDENT_GRID)),
      () => {
        const cell = uint(floor(g.y)).mul(SNOW_INDENT_GRID).add(uint(floor(g.x))).mul(2).toVar()
        const cellA = sharedStorage.element(cell).toVar()
        If(cellA.x.greaterThanEqual(0), () => {
          const bestS = float(10).toVar()
          const bestCmp = float(10).toVar()
          const bestGrad = vec2(0, 0).toVar()
          const bestDepth = float(0).toVar()
          const bestIdx = float(-1).toVar()

          const visitSlot = (idxNode: N) => {
            If(idxNode.greaterThanEqual(0), () => {
              const recBase = uint(idxNode).mul(2).add(SNOW_INDENT_HEADER_VEC4S).toVar()
              const ev = evalSnowIndentSlotFn(lp, sharedStorage.element(recBase), sharedStorage.element(recBase.add(1))).toVar()
              If(ev.x.lessThan(SNOW_INDENT_SUPPORT), () => {
                const cmp = ev.x.add(float(1).sub(min(ev.w, float(1))).mul(0.45)).toVar()
                const first = bestS.greaterThan(9)
                const h = select(first, float(1), clamp(float(0.5).add(bestCmp.sub(cmp).mul(0.5 / 0.14)), float(0), float(1))).toVar()
                bestS.assign(mix(bestS, ev.x, h))
                bestCmp.assign(select(first, cmp, mix(bestCmp, cmp, h).sub(h.mul(float(1).sub(h)).mul(0.07))))
                bestGrad.assign(mix(bestGrad, ev.yz, h))
                bestDepth.assign(mix(bestDepth, ev.w, h))
                bestIdx.assign(select(h.greaterThan(0.5), idxNode, bestIdx))
              })
            })
          }

          visitSlot(cellA.x)
          visitSlot(cellA.y)
          visitSlot(cellA.z)
          visitSlot(cellA.w)
          If(cellA.w.greaterThanEqual(0), () => {
            const cellB = sharedStorage.element(cell.add(1)).toVar()
            visitSlot(cellB.x)
            visitSlot(cellB.y)
            visitSlot(cellB.z)
            visitSlot(cellB.w)
          })

          If(bestS.lessThan(SNOW_INDENT_SUPPORT), () => {
            // Read winning record metadata once for rim multiplier and subtle close-up tire-rut tread ribs.
            const winBase = uint(bestIdx.max(0)).mul(2).add(SNOW_INDENT_HEADER_VEC4S).toVar()
            const wd0 = sharedStorage.element(winBase).toVar()
            const wd1 = sharedStorage.element(winBase.add(1)).toVar()

            // Concave bowl in [0, 1.0]
            const ub = clamp(bestS, float(0), float(1)).toVar()
            const bowl = float(1).sub(ub.mul(ub).mul(float(3).sub(ub.mul(2)))).toVar()
            const bowlSlope = ub.mul(float(1).sub(ub)).mul(6.0)

            // Delicate pushed-up snow lip in [0.78, 1.38] (peak at 1.08, span 0.60)
            const ur = clamp(bestS.sub(0.78).mul(1 / 0.60), float(0), float(1)).toVar()
            const ur1 = float(1).sub(ur)
            const rimSlope = ur.mul(ur1).mul(float(1).sub(ur.mul(2))).mul(32 / 0.60)
            const slope = bowlSlope.add(rimSlope.mul(wd1.z.mul(SNOW_INDENT_RIM_RATIO)))

            // Smooth window-edge fade so prints never clip at the 40 m grid boundary.
            const edge = max(lp.x.abs(), lp.y.abs())
            const winFade = float(1).sub(smoothstep(SNOW_INDENT_HALF_SPAN - 4.0, SNOW_INDENT_HALF_SPAN - 0.5, edge))
            const amp = bestDepth.mul(SNOW_INDENT_SLOPE_AMP).mul(winFade).toVar()

            // Close-up anti-aliased transverse tire-tread ribs inside pressed tire ruts (kind == 0).
            const vSeg = wd0.zw.sub(wd0.xy)
            const vDir = vSeg.div(max(vSeg.length(), float(1e-3))).toVar()
            const isRut = select(wd1.w.lessThan(0.5), float(1), float(0))
            const ribRes = float(1).sub(smoothstep(0.014, 0.048, worldFoot))
            const ribMask = bowl.mul(ribRes).mul(bestDepth).mul(winFade).mul(isRut)
            const ribSlope = vDir.mul(cos(dot(wp, vDir).mul(24.0)).mul(0.14).mul(ribMask))
            const finalSlope = bestGrad.mul(slope.mul(amp)).add(ribSlope)
            out.assign(vec3(finalSlope.x, finalSlope.y, bowl.mul(bestDepth).mul(winFade)))
          })
        })
      },
    )
    return out
  })()
}

/**
 * WebGPU-only snow-indentation terrain perturbation node: returns `vec3(dhdx, dhdz, bowlDepression)`.
 *
 * Strictly zero-cost constant `vec3(0)` on WebGL 2 (`!builder.isAvailable('storageBuffer')`).
 * Uses 0 fragment texture samplers and 0 WGSL loops.
 */
export function snowIndentSlopeNode(
  worldPos: N,
  cover: N,
  upNormalY: N,
  camDist: N,
  worldFoot: N,
  worldSize: N,
): N {
  return Fn((_: unknown[], builder: N) => {
    if (!builder.isAvailable('storageBuffer')) return vec3(0, 0, 0)
    const out = vec3(0, 0, 0).toVar()
    const orig = uIndentOrigin.toVar()
    If(orig.z.greaterThan(0.5).and(camDist.lessThan(SNOW_INDENT_HALF_SPAN + 2)), () => {
      const weight = cover
        .mul(smoothstep(0.72, 0.92, upNormalY))
        .mul(float(1).sub(smoothstep(14, SNOW_INDENT_HALF_SPAN - 1, camDist)))
        .mul(float(1).sub(smoothstep(0.055, 0.20, worldFoot)))
        .toVar()
      If(weight.greaterThan(0.002), () => {
        const lp = worldPos.xz.sub(orig.xy).toVar()
        If(orig.w.greaterThan(0), () => {
          lp.subAssign(round(lp.mul(orig.w)).mul(worldSize))
        })
        const res = sampleStorageSlope(lp, worldPos.xz, worldFoot)
        out.assign(res.mul(weight))
      })
    })
    return out
  })().toVar()
}

/**
 * WebGPU-only hearth firelight raking multiplier for the Glacial Yeti camp snow pool (`warmth.ts`).
 *
 * Returns 1.0 on WebGL 2 and on untouched snow; boosts firelight up to ~2.1x on footprint/rut rims
 * facing the low hearth flame and shadows facing-away depressions down to ~0.3x. Uses 0 samplers.
 */
export function snowIndentFireRake(fireSource: N, worldSize: number): N {
  return Fn((_: unknown[], builder: N) => {
    if (!builder.isAvailable('storageBuffer')) return float(1)
    const gain = float(1).toVar()
    const orig = uIndentOrigin.toVar()
    If(orig.z.greaterThan(0.5), () => {
      const lp = positionWorld.xz.sub(orig.xy).toVar()
      if (worldSize > 0) {
        lp.subAssign(round(lp.mul(1 / worldSize)).mul(worldSize))
      }
      const res = sampleStorageSlope(lp, positionWorld.xz, float(0.02)).toVar()
      const mag = res.x.abs().add(res.y.abs()).add(res.z)
      If(mag.greaterThan(0.002), () => {
        const delta = fireSource.sub(positionWorld).toVar()
        const nearXZ = worldSize > 0
          ? delta.xz.sub(round(delta.xz.mul(1 / worldSize)).mul(worldSize))
          : delta.xz
        const toFire = vec3(nearXZ.x, max(delta.y, float(0.18)), nearXZ.y).normalize().toVar()
        const indentedN = vec3(res.x.negate(), float(1), res.y.negate()).normalize()
        const baseDot = max(toFire.y, float(0.14))
        const indDot = max(dot(indentedN, toFire), float(0))
        // Keep a warm ambient snow-scatter floor in shadowed hollows while letting facing rims catch the blaze.
        const rake = clamp(indDot.div(baseDot), float(0.58), float(1.55))
        const hollowShade = float(1).sub(res.z.mul(0.12))
        gain.assign(rake.mul(hollowShade))
      })
    })
    return gain
  })()
}
