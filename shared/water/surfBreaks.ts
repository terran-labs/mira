/**
 * Deterministic localized surf-break zones and shared wave kinematics for Archipelago (#wave-surf).
 *
 * Pure TypeScript with zero Three.js, Rapier, or DOM imports so terrain generation, terrain worker,
 * room validation, physics, HUD minimap, and WebGPU/WebGL 2 water shaders evaluate the exact same
 * wave surface.
 *
 * Wave profile (mirrors surface.ts / sideOfSurface.ts TSL verbatim):
 *   theta = k * along + phase
 *   wave(theta) = sin(theta) - SURF_HARMONIC_R * sin(2 * theta + SURF_HARMONIC_ALPHA)
 *   uEnv = 0.5 + 0.5 * sin(0.25 * k * along + gPhase)
 *   setEnv = 0.40 + 0.60 * uEnv * uEnv
 *   mask(r2) = (1 - r2)^2 * (1 + 2 * r2)   for r2 = (along/rx)^2 + (across/rz)^2 < 1
 *   h = amp * surfShoal(depth) * mask * setEnv * wave(theta)
 */
import { waterSurfBreaks, waterSurfHeight } from './surfParams'

export const MAX_SURF_BREAKS = 3
export const ARCHIPELAGO_LOOK = 3
export const SURF_WAVELENGTH = 50
export const SURF_HARMONIC_R = 0.272
export const SURF_HARMONIC_ALPHA = 0.942
/** Exact min (-0.895424) to max (+1.246371) dimensionless span of `sin(th) - R * sin(2*th + alpha)`. */
export const SURF_NORM_SPAN = 2.141795
export const SURF_MAX_CREST_FACTOR = 1.246371
export const SURF_GROUP_K_RATIO = 0.25
export const SURF_GROUP_OMEGA_RATIO = 1 / 6
export const SURF_SHOAL_MIN = 3.0
export const SURF_SHOAL_MAX = 7.5
export const SURF_SHOAL_INV_SPAN = 1 / (SURF_SHOAL_MAX - SURF_SHOAL_MIN)
/**
 * Clipmap cell-step fade for 50 m wavelength surf breaks (#599).
 * At cellStep <= 8 m, a 50 m primary wave spans >= 6.25 vertices (>= 3.125 for the 25 m 2nd
 * harmonic), keeping outer-bay breakers cleanly sculpted out to 256 m on Desktop Medium..Ultra
 * and 128 m on Mobile High before smoothly fading out ahead of the 16 m outer ring Nyquist limit.
 */
export const SURF_CELL_FADE_MIN = 8.5
export const SURF_CELL_FADE_MAX = 13.5
/** Fragment-level surf normal, wall-tint, and crest-foam fade distance (metres from camera). */
export const SURF_VIS_FADE_MIN = 220
export const SURF_VIS_FADE_MAX = 380
/** Minimum settled sea-level shift (metres) that triggers surf-break re-placement (matches world.lavaAltitude step 0.5). */
export const SURF_SEA_RESYNC_STEP = 0.5

/** True when a settled sea-level change warrants re-placing surf breaks against updated bathymetry. */
export function shouldResyncSurfBreaks(settled: boolean, sea: number, prevSea: number): boolean {
  return settled && Number.isFinite(sea) && Math.abs(sea - prevSea) >= SURF_SEA_RESYNC_STEP
}

const TAU = Math.PI * 2
const TWO_ALPHA = SURF_HARMONIC_ALPHA

export interface SurfBreak {
  cx: number
  cz: number
  /** Unit swell propagation vector (dx, dz). Front wave faces point toward +u. */
  ux: number
  uz: number
  /** Half-extent along swell travel direction, metres. */
  rx: number
  /** Half-extent along wave crest, metres. */
  rz: number
  /** Primary wavelength, metres. */
  wavelength: number
  /** Base primary phase at t = 0, radians in [0, 2 pi). */
  phase0: number
  /** Base set-envelope group phase at t = 0, radians in [0, 2 pi). */
  groupPhase0: number
  /** Multiplier on configured surf height around 1.0. */
  heightScale: number
}

export interface SurfSample {
  height: number
  dhdx: number
  dhdz: number
  dhdt: number
  /** Normalized positive crest elevation weighted by mask * setEnv * shoal, ~0..1.25. */
  crest: number
  /** Peeling upper-front-lip foam factor in [0, 1]. */
  foam: number
  /** Spatial mask * shoal blend weight in [0, 1]. */
  weight: number
}

export interface SurfTerrainInput {
  seed: number
  size: number
  resolution: number
  cell: number
  heights: Float32Array
  settings: { look?: number; dry?: number }
  layout?: { spawns?: readonly { x: number; z: number }[] }
}

export interface Vec4Like {
  x: number
  y: number
  z: number
  w: number
  set?(x: number, y: number, z: number, w: number): unknown
}

let activeBreaks: readonly SurfBreak[] = []
let activeTileSize = 2048

export function setActiveSurfBreaks(breaks: readonly SurfBreak[], tileSize: number): void {
  activeBreaks = breaks
  activeTileSize = Number.isFinite(tileSize) && tileSize > 0 ? tileSize : 2048
}

export function getActiveSurfBreaks(): { breaks: readonly SurfBreak[]; tileSize: number } {
  return { breaks: activeBreaks, tileSize: activeTileSize }
}

export function surfBreaksActive(seaFrozen = false, seaIsLava = false): boolean {
  return !seaFrozen
    && !seaIsLava
    && activeBreaks.length > 0
    && waterSurfBreaks.value > 0.5
    && waterSurfHeight.value > 0.05
}

function isValidBreak(b: SurfBreak | null | undefined): b is SurfBreak {
  return Boolean(
    b
    && b.rx > 0 && b.rz > 0 && b.wavelength > 0
    && Number.isFinite(
      b.cx + b.cz + b.ux + b.uz + b.rx + b.rz + b.wavelength + b.phase0 + b.groupPhase0 + b.heightScale,
    ),
  )
}

export function surfMaxAmplitude(seaFrozen = false, seaIsLava = false): number {
  if (!surfBreaksActive(seaFrozen, seaIsLava)) return 0
  let maxScale = 0
  for (let i = 0; i < activeBreaks.length; i++) {
    const b = activeBreaks[i]
    if (isValidBreak(b) && b.heightScale > maxScale) maxScale = b.heightScale
  }
  return (waterSurfHeight.value / SURF_NORM_SPAN) * maxScale * SURF_MAX_CREST_FACTOR
}

export function surfShoal(depth: number): number {
  if (!(depth > SURF_SHOAL_MIN)) return 0
  if (depth >= SURF_SHOAL_MAX) return 1
  const u = (depth - SURF_SHOAL_MIN) * SURF_SHOAL_INV_SPAN
  return u * u * (3 - 2 * u)
}

function hash01(seed: number, salt: number): number {
  let h = (seed ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000
}

function wrapDeltaExact(delta: number, tileSize: number, invTile: number): number {
  return delta - tileSize * Math.floor(delta * invTile + 0.5)
}

function sampleTerrainHeight(data: SurfTerrainInput, x: number, z: number): number {
  const size = data.size
  const half = size * 0.5
  const invCell = 1 / data.cell
  const n = data.resolution
  const maxIdx = n - 2
  const wx = x >= -half && x < half ? x : x - size * Math.floor(x / size + 0.5)
  const wz = z >= -half && z < half ? z : z - size * Math.floor(z / size + 0.5)
  const gx = (wx + half) * invCell
  const gz = (wz + half) * invCell
  const ix = gx <= 0 ? 0 : (gx > maxIdx ? maxIdx : gx | 0)
  const iz = gz <= 0 ? 0 : (gz > maxIdx ? maxIdx : gz | 0)
  const fx = gx <= 0 ? 0 : (gx >= maxIdx + 1 ? 1 : gx - ix)
  const fz = gz <= 0 ? 0 : (gz >= maxIdx + 1 ? 1 : gz - iz)
  const i = iz * n + ix
  const h = data.heights
  const h10 = h[i + 1]
  const h01 = h[i + n]
  if (fx + fz <= 1) {
    const h00 = h[i]
    return h00 + (h10 - h00) * fx + (h01 - h00) * fz
  }
  const h11 = h[i + n + 1]
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
}

const CLEARANCE_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.55, 0], [-0.55, 0], [0, 0.55], [0, -0.55],
  [0.39, 0.39], [-0.39, 0.39], [0.39, -0.39], [-0.39, -0.39],
  [1.04, 0], [-1.04, 0], [0, 1.04], [0, -1.04],
  [0.74, 0.74], [-0.74, 0.74], [0.74, -0.74], [-0.74, -0.74],
]

interface CandidateBreak {
  cx: number
  cz: number
  minDepth: number
  spawnDist: number
  shoreDist: number
  ux: number
  uz: number
  score: number
}

function measureCandidate(
  data: SurfTerrainInput,
  sea: number,
  cx: number,
  cz: number,
  probeRadius: number,
  spawns: readonly { x: number; z: number }[],
): CandidateBreak | null {
  const size = data.size
  const invTile = 1 / size
  let spawnDist = Infinity
  for (let s = 0; s < spawns.length; s++) {
    const sp = spawns[s]
    const dx = wrapDeltaExact(cx - sp.x, size, invTile)
    const dz = wrapDeltaExact(cz - sp.z, size, invTile)
    const d = Math.hypot(dx, dz)
    if (d < 160) return null
    if (d < spawnDist) spawnDist = d
  }

  let minDepth = Infinity
  for (let k = 0; k < CLEARANCE_OFFSETS.length; k++) {
    const ox = CLEARANCE_OFFSETS[k][0] * probeRadius
    const oz = CLEARANCE_OFFSETS[k][1] * probeRadius
    const depth = sea - sampleTerrainHeight(data, cx + ox, cz + oz)
    if (depth < minDepth) minDepth = depth
    if (minDepth < 6.0) return null
  }

  let landDx = 0
  let landDz = -1
  let shoreDist = 9999
  for (let ri = 0; ri < 5; ri++) {
    const r = 150 + ri * 70
    for (let ai = 0; ai < 16; ai++) {
      const a = (ai / 16) * TAU
      const ax = Math.cos(a)
      const az = Math.sin(a)
      const h = sampleTerrainHeight(data, cx + ax * r, cz + az * r)
      if (h > sea - 2.0) {
        if (r < shoreDist) {
          shoreDist = r
          landDx = ax
          landDz = az
        }
      }
    }
    if (shoreDist < 9999) break
  }

  const deepBonus = minDepth >= 7.5 ? 2.5 : 0
  const shoreIdeal = shoreDist < 9999
    ? Math.max(0, 1 - Math.abs(shoreDist - 280) / 260)
    : 0.15
  const score = deepBonus + shoreIdeal + Math.min(minDepth, 28) * 0.04
  return { cx, cz, minDepth, spawnDist, shoreDist, ux: landDx, uz: landDz, score }
}

function finalizeBreak(seed: number, index: number, c: CandidateBreak): SurfBreak {
  const jitterAngle = (hash01(seed, 41 + index * 17) - 0.5) * 0.44
  const cosJ = Math.cos(jitterAngle)
  const sinJ = Math.sin(jitterAngle)
  const ux = c.ux * cosJ - c.uz * sinJ
  const uz = c.ux * sinJ + c.uz * cosJ
  const uLen = Math.hypot(ux, uz) || 1
  const rx = 135 + hash01(seed, 101 + index * 19) * 20
  const rz = 105 + hash01(seed, 151 + index * 23) * 15
  const wavelength = index === 0 ? SURF_WAVELENGTH : 48 + hash01(seed, 211 + index * 29) * 6
  const heightScale = index === 0 ? 1.0 : 0.94 + hash01(seed, 251 + index * 31) * 0.11
  const phase0 = hash01(seed, 307 + index * 37) * TAU
  const groupPhase0 = index === 0
    ? 0.95 + hash01(seed, 353) * 0.6
    : (0.8 + index * 2.15 + hash01(seed, 353 + index * 11) * 1.4) % TAU
  return {
    cx: c.cx,
    cz: c.cz,
    ux: ux / uLen,
    uz: uz / uLen,
    rx,
    rz,
    wavelength,
    phase0,
    groupPhase0,
    heightScale,
  }
}

/**
 * Place up to MAX_SURF_BREAKS deterministic deep-water surf break zones on Archipelago.
 * Non-Archipelago and dry worlds receive an empty array.
 */
export function placeSurfBreaks(data: SurfTerrainInput, sea = 0): SurfBreak[] {
  if (!data || data.settings?.look !== ARCHIPELAGO_LOOK || data.settings?.dry || !Number.isFinite(sea)) return []
  const size = data.size
  if (
    !Number.isFinite(size) || !(size >= 256)
    || !Number.isInteger(data.resolution) || data.resolution < 17
    || !Number.isFinite(data.cell) || !(data.cell > 0)
    || !data.heights || data.heights.length < data.resolution * data.resolution
  ) return []
  const seed = data.seed | 0
  const spawns = data.layout?.spawns ?? [{ x: 0, z: 0 }]
  const half = size * 0.5
  const step = Math.max(28, Math.min(48, Math.round(size / 48)))
  const probeRadius = 152

  const candidates: CandidateBreak[] = []
  for (let z = -half + step * 0.5; z < half; z += step) {
    for (let x = -half + step * 0.5; x < half; x += step) {
      const c = measureCandidate(data, sea, x, z, probeRadius, spawns)
      if (c) candidates.push(c)
    }
  }
  if (candidates.length === 0) return []

  const deep = candidates.filter((c) => c.minDepth >= 7.5)
  const pool = deep.length >= 2 ? deep : candidates

  // Pick Break 0 as the highest-quality deep break closest to Pad 0 (within convenient reach).
  let first = pool[0]
  let firstCost = Infinity
  for (let i = 0; i < pool.length; i++) {
    const c = pool[i]
    const reachPenalty = c.spawnDist < 210 ? (210 - c.spawnDist) * 2.5 : 0
    const distTerm = Number.isFinite(c.spawnDist) ? c.spawnDist : 0
    const cost = distTerm + reachPenalty - c.score * 65
    if (cost < firstCost) {
      firstCost = cost
      first = c
    }
  }

  const chosen: CandidateBreak[] = [first]
  const invTile = 1 / size
  const minSeparation = Math.min(420, size * 0.28)
  for (let slot = 1; slot < MAX_SURF_BREAKS; slot++) {
    let best: CandidateBreak | null = null
    let bestScore = -Infinity
    for (let i = 0; i < pool.length; i++) {
      const c = pool[i]
      let farEnough = true
      for (let j = 0; j < chosen.length; j++) {
        const dx = wrapDeltaExact(c.cx - chosen[j].cx, size, invTile)
        const dz = wrapDeltaExact(c.cz - chosen[j].cz, size, invTile)
        if (dx * dx + dz * dz < minSeparation * minSeparation) {
          farEnough = false
          break
        }
      }
      if (!farEnough) continue
      const candidateScore = c.score + hash01(seed, Math.round(c.cx) * 13 + Math.round(c.cz) * 31) * 0.05
      if (candidateScore > bestScore) {
        bestScore = candidateScore
        best = c
      }
    }
    if (!best) break
    chosen.push(best)
  }

  const out: SurfBreak[] = new Array(chosen.length)
  for (let i = 0; i < chosen.length; i++) out[i] = finalizeBreak(seed, i, chosen[i])
  return out
}

const DEFAULT_SAMPLE: SurfSample = {
  height: 0,
  dhdx: 0,
  dhdz: 0,
  dhdt: 0,
  crest: 0,
  foam: 0,
  weight: 0,
}

function smoothstepJS(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/**
 * Evaluate the localized surf-break height, exact spatial/temporal derivatives, crest elevation,
 * and peeling upper-lip foam at (x, z, depth, t) with zero heap allocations.
 */
export function evalSurfField(
  breaks: readonly SurfBreak[],
  tileSize: number,
  x: number,
  z: number,
  depth: number,
  t: number,
  gravity: number,
  heightMeters: number,
  out: SurfSample = DEFAULT_SAMPLE,
): SurfSample {
  out.height = 0
  out.dhdx = 0
  out.dhdz = 0
  out.dhdt = 0
  out.crest = 0
  out.foam = 0
  out.weight = 0

  const len = breaks.length
  if (
    len === 0
    || !Number.isFinite(heightMeters) || !(heightMeters > 0.05)
    || !Number.isFinite(tileSize) || !(tileSize > 0)
    || !Number.isFinite(x) || !Number.isFinite(z)
    || !Number.isFinite(t)
  ) return out
  const shoal = surfShoal(depth)
  if (!(shoal > 0)) return out

  const g = Number.isFinite(gravity) && gravity > 0.05 ? gravity : 9.81
  const invTile = 1 / tileSize
  const baseAmp = heightMeters / SURF_NORM_SPAN

  for (let i = 0; i < len && i < MAX_SURF_BREAKS; i++) {
    const b = breaks[i]
    if (!isValidBreak(b)) continue
    const dx = wrapDeltaExact(x - b.cx, tileSize, invTile)
    const dz = wrapDeltaExact(z - b.cz, tileSize, invTile)
    const along = dx * b.ux + dz * b.uz
    const across = -dx * b.uz + dz * b.ux
    const invRx2 = 1 / (b.rx * b.rx)
    const invRz2 = 1 / (b.rz * b.rz)
    const r2 = along * along * invRx2 + across * across * invRz2
    if (r2 >= 1) continue

    const tMask = 1 - r2
    const mask = tMask * tMask * (1 + 2 * r2)
    // d(mask)/dr2 = -6 * r2 * (1 - r2)
    const dMaskDr2 = -6 * r2 * tMask
    const dMaskDAlong = dMaskDr2 * 2 * along * invRx2
    const dMaskDAcross = dMaskDr2 * 2 * across * invRz2

    const k = TAU / b.wavelength
    const omega = Math.sqrt(g * k)
    const kGroup = k * SURF_GROUP_K_RATIO
    const omegaGroup = omega * SURF_GROUP_OMEGA_RATIO

    const phaseRaw = (b.phase0 - omega * t) % TAU
    const phase = phaseRaw < 0 ? phaseRaw + TAU : phaseRaw
    const gPhaseRaw = (b.groupPhase0 - omegaGroup * t) % TAU
    const gPhase = gPhaseRaw < 0 ? gPhaseRaw + TAU : gPhaseRaw

    const theta = k * along + phase
    const gArg = kGroup * along + gPhase
    const uEnv = 0.5 + 0.5 * Math.sin(gArg)
    const setEnv = 0.4 + 0.6 * uEnv * uEnv
    const dEnvDGArg = 0.6 * uEnv * Math.cos(gArg)
    const dEnvDAlong = dEnvDGArg * kGroup
    const dEnvDt = dEnvDGArg * (-omegaGroup)

    const wave = Math.sin(theta) - SURF_HARMONIC_R * Math.sin(2 * theta + TWO_ALPHA)
    const dWaveDTheta = Math.cos(theta) - 2 * SURF_HARMONIC_R * Math.cos(2 * theta + TWO_ALPHA)

    const amp = baseAmp * b.heightScale * shoal
    const maskEnv = mask * setEnv

    out.height += amp * maskEnv * wave
    const dH_dAlong = amp * (dMaskDAlong * setEnv * wave + mask * (dEnvDAlong * wave + setEnv * dWaveDTheta * k))
    const dH_dAcross = amp * dMaskDAcross * setEnv * wave
    out.dhdx += dH_dAlong * b.ux - dH_dAcross * b.uz
    out.dhdz += dH_dAlong * b.uz + dH_dAcross * b.ux
    out.dhdt += amp * mask * (dEnvDt * wave + setEnv * dWaveDTheta * (-omega))

    const wHere = mask * shoal
    if (wHere > out.weight) out.weight = wHere
    const crestHere = smoothstepJS(0.05, 1.15, wave) * mask * setEnv * shoal
    if (crestHere > out.crest) out.crest = crestHere
    const foamHere = smoothstepJS(0.90, 1.22, wave)
      * (1 - smoothstepJS(-0.65, -0.05, dWaveDTheta))
      * smoothstepJS(0.50, 0.92, setEnv)
      * mask
      * shoal
    if (foamHere > out.foam) out.foam = foamHere
  }

  return out
}

/**
 * Vertex-stage surf height twin for drawnSurface.ts `syncPatch`: applies the clipmap vertex
 * wavelength filter `hermite(wavelength, 3 * cell, 0.5 / cell)` so near-plane waterline matches
 * the GPU sea mesh exactly on every clipmap level.
 */
export function evalSurfVertexHeight(
  breaks: readonly SurfBreak[],
  tileSize: number,
  x: number,
  z: number,
  depth: number,
  t: number,
  gravity: number,
  heightMeters: number,
  cellStep: number,
): number {
  const len = breaks.length
  if (
    len === 0
    || !Number.isFinite(heightMeters) || !(heightMeters > 0.05)
    || !Number.isFinite(tileSize) || !(tileSize > 0)
    || !Number.isFinite(x) || !Number.isFinite(z)
    || !Number.isFinite(t)
  ) return 0
  const shoal = surfShoal(depth)
  if (!(shoal > 0)) return 0

  const g = Number.isFinite(gravity) && gravity > 0.05 ? gravity : 9.81
  const invTile = 1 / tileSize
  const baseAmp = (heightMeters / SURF_NORM_SPAN) * shoal
  const safeCell = Number.isFinite(cellStep) ? Math.max(1e-5, cellStep) : 1e-5
  const c3 = safeCell * 3
  const invCell2 = 0.5 / safeCell

  let sum = 0
  for (let i = 0; i < len && i < MAX_SURF_BREAKS; i++) {
    const b = breaks[i]
    if (!isValidBreak(b)) continue
    const dx = wrapDeltaExact(x - b.cx, tileSize, invTile)
    const dz = wrapDeltaExact(z - b.cz, tileSize, invTile)
    const along = dx * b.ux + dz * b.uz
    const across = -dx * b.uz + dz * b.ux
    const r2 = (along * along) / (b.rx * b.rx) + (across * across) / (b.rz * b.rz)
    if (r2 >= 1) continue

    const lenU = Math.min(1, Math.max(0, (b.wavelength - c3) * invCell2))
    const cellKeep = lenU * lenU * (3 - 2 * lenU) * (1 - smoothstepJS(SURF_CELL_FADE_MIN, SURF_CELL_FADE_MAX, safeCell))
    if (!(cellKeep > 0)) continue

    const tMask = 1 - r2
    const mask = tMask * tMask * (1 + 2 * r2)
    const k = TAU / b.wavelength
    const omega = Math.sqrt(g * k)
    const kGroup = k * SURF_GROUP_K_RATIO
    const omegaGroup = omega * SURF_GROUP_OMEGA_RATIO

    const phaseRaw = (b.phase0 - omega * t) % TAU
    const phase = phaseRaw < 0 ? phaseRaw + TAU : phaseRaw
    const gPhaseRaw = (b.groupPhase0 - omegaGroup * t) % TAU
    const gPhase = gPhaseRaw < 0 ? gPhaseRaw + TAU : gPhaseRaw

    const theta = k * along + phase
    const uEnv = 0.5 + 0.5 * Math.sin(kGroup * along + gPhase)
    const setEnv = 0.4 + 0.6 * uEnv * uEnv
    const wave = Math.sin(theta) - SURF_HARMONIC_R * Math.sin(2 * theta + TWO_ALPHA)
    sum += baseAmp * b.heightScale * cellKeep * mask * setEnv * wave
  }
  return sum
}

function setVec4(v: Vec4Like, x: number, y: number, z: number, w: number): void {
  if (v.set) v.set(x, y, z, w)
  else { v.x = x; v.y = y; v.z = z; v.w = w }
}

/**
 * Pack active surf breaks into pre-allocated uniform Vec4 slots for GPU shaders (`surface.ts`
 * and `sideOfSurface.ts`), returning the active slot count (0..MAX_SURF_BREAKS).
 */
export function packSurfUniformFrame(
  t: number,
  gravity: number,
  seaFrozen: boolean,
  seaIsLava: boolean,
  geomOut: readonly Vec4Like[],
  dirOut: readonly Vec4Like[],
  phaseOut: readonly Vec4Like[],
  worldOut: Vec4Like,
  scale = 1,
): number {
  const tile = Number.isFinite(activeTileSize) && activeTileSize > 0 ? activeTileSize : 2048
  setVec4(worldOut, tile, 1 / tile, SURF_SHOAL_MIN, SURF_SHOAL_INV_SPAN)
  if (!surfBreaksActive(seaFrozen, seaIsLava) || !Number.isFinite(scale) || !(scale > 1e-4)) {
    for (let i = 0; i < MAX_SURF_BREAKS; i++) {
      setVec4(geomOut[i], 0, 0, 0, 0)
      setVec4(dirOut[i], 1, 0, 0, 1)
      setVec4(phaseOut[i], 0, 0, 0, 0)
    }
    return 0
  }

  const safeT = Number.isFinite(t) ? t : 0
  const g = Number.isFinite(gravity) && gravity > 0.05 ? gravity : 9.81
  const baseAmp = (waterSurfHeight.value * scale) / SURF_NORM_SPAN
  let packed = 0
  for (let i = 0; i < activeBreaks.length && packed < MAX_SURF_BREAKS; i++) {
    const b = activeBreaks[i]
    if (!isValidBreak(b)) continue
    const k = TAU / b.wavelength
    const omega = Math.sqrt(g * k)
    const omegaGroup = omega * SURF_GROUP_OMEGA_RATIO
    const phaseRaw = (b.phase0 - omega * safeT) % TAU
    const phase = phaseRaw < 0 ? phaseRaw + TAU : phaseRaw
    const gPhaseRaw = (b.groupPhase0 - omegaGroup * safeT) % TAU
    const gPhase = gPhaseRaw < 0 ? gPhaseRaw + TAU : gPhaseRaw
    setVec4(geomOut[packed], b.cx, b.cz, 1 / (b.rx * b.rx), 1 / (b.rz * b.rz))
    setVec4(dirOut[packed], b.ux, b.uz, k, b.wavelength)
    setVec4(phaseOut[packed], phase, gPhase, baseAmp * b.heightScale, 0)
    packed++
  }
  for (let i = packed; i < MAX_SURF_BREAKS; i++) {
    setVec4(geomOut[i], 0, 0, 0, 0)
    setVec4(dirOut[i], 1, 0, 0, 1)
    setVec4(phaseOut[i], 0, 0, 0, 0)
  }
  return packed
}
