/**
 * Pure CPU math for magma-pool bounce illumination inside Fire caves (#2109, #1028).
 *
 * Supports both single round volcano-chamber pools (`c.magmaPool`) and lists of oriented
 * oval pools in deep caves (`c.deep.pools` filtered to `liquid === 'lava'`), with zero
 * Three.js imports so it runs identically in the terrain worker, page stepper, and unit tests.
 */
import { smoothstep } from '../noise'
import { toLocal, toWorld, type CavernPlacement } from './cavernShape'
import { sampleField } from './surfaceNets'

/** Peak bounce strength written into the signed cave rock glow channel (negative = light on rock). */
export const MAGMA_LIGHT = 0.65
/** Primary area-light falloff envelope in multiples of equivalent pool radius `sqrt(long * wide)`. */
export const MAGMA_LIGHT_REACH = [3.0, 6.8] as const
/** Height falloff envelope (multiples of pool radius above surface) for far-wall warm fill. */
export const MAGMA_LIGHT_HEIGHT = [1.4, 3.8] as const

/** Spherical visibility map resolution per magma pool: sliced row-by-row during cave build. */
export const POOL_TURNS = 72
export const POOL_RISES = 24
export const POOL_LOWEST = -0.26
/** Minimum and maximum raymarch sight distance (metres) for a pool's chamber visibility map. */
export const POOL_SIGHT_MIN = 48
export const POOL_SIGHT_MAX = 96

/** Inset ratio inside the ellipse rim used to find the representative emitting point on a pool. */
const ELLIPSE_EMIT_INSET = 0.78

/** Structural match for #1999 deep-cave pool entries without coupling to the deep module. */
export interface DeepPoolLike {
  liquid: 'water' | 'lava'
  s: number
  t: number
  dirS: number
  dirT: number
  long: number
  wide: number
  surface: number
}

/** Normalized magma pool emitter in both cavern-local `(s, t)` and canonical world `(x, z)` frames. */
export interface MagmaLightPool {
  /** Pool centre along the cavern axis (metres). */
  s: number
  /** Pool centre across the cavern axis (metres). */
  t: number
  /** Pool centre in canonical world X (metres). */
  x: number
  /** Pool centre in canonical world Z (metres). */
  z: number
  /** World Y height of the molten pool surface (metres). */
  surface: number
  /** Unit major-axis S component in cavern-local coordinates. */
  dirS: number
  /** Unit major-axis T component in cavern-local coordinates. */
  dirT: number
  /** Semi-major axis along `(dirS, dirT)` (metres). */
  long: number
  /** Semi-minor axis perpendicular to `(dirS, dirT)` (metres). */
  wide: number
  /** Equivalent circular radius `sqrt(long * wide)` (metres). */
  radius: number
  /** Maximum reach distance of this pool's visibility map and bounding box (metres). */
  sight: number
}

/** Cavern placement extended with optional deep-cave pool list (#1999). */
export type CavernWithOptionalDeepPools = CavernPlacement & {
  deep?: { pools?: readonly DeepPoolLike[] }
}

/** Representative point on a magma pool's emitting surface plus elliptical shoreline metrics. */
export interface EllipseEmissionSample {
  /** Emitting point along cavern axis (metres). */
  s: number
  /** Emitting point across cavern axis (metres). */
  t: number
  /** Normalized elliptical radius (0 at centre, 1 on rim, > 1 outside). */
  q: number
  /** Approximate horizontal distance outside the pool shoreline (0 inside pool, metres). */
  shoreDist: number
}

/** Compute the visibility and lighting reach radius (metres) for a magma pool of given dimensions. */
export function computeMagmaPoolSight(long: number, wide: number): number {
  const maxAxis = Math.max(long, wide)
  if (!Number.isFinite(maxAxis) || maxAxis <= 0) return POOL_SIGHT_MIN
  return Math.min(POOL_SIGHT_MAX, Math.max(POOL_SIGHT_MIN, maxAxis * 7.2))
}

/**
 * Collect all lava/magma pool light sources attached to a cavern placement: both the classic
 * single round `c.magmaPool` and any `liquid === 'lava'` oriented oval pools in `c.deep.pools`.
 */
export function collectMagmaLightPools(c: CavernWithOptionalDeepPools): MagmaLightPool[] {
  const pools: MagmaLightPool[] = []
  const mp = c.magmaPool
  if (mp && Number.isFinite(mp.x + mp.z + mp.radius + mp.surface) && mp.radius > 0.05) {
    const loc = toLocal(c, mp.x, mp.z, { s: 0, t: 0 })
    pools.push({
      s: loc.s,
      t: loc.t,
      x: mp.x,
      z: mp.z,
      surface: mp.surface,
      dirS: 1,
      dirT: 0,
      long: mp.radius,
      wide: mp.radius,
      radius: mp.radius,
      sight: computeMagmaPoolSight(mp.radius, mp.radius),
    })
  }
  const deepPools = c.deep?.pools
  if (deepPools && deepPools.length > 0) {
    const world = { x: 0, z: 0 }
    for (let i = 0; i < deepPools.length; i++) {
      const p = deepPools[i]
      if (p.liquid !== 'lava') continue
      if (!Number.isFinite(p.s + p.t + p.dirS + p.dirT + p.long + p.wide + p.surface)) continue
      if (p.long <= 0.05 || p.wide <= 0.05) continue
      const dirLen = Math.hypot(p.dirS, p.dirT)
      const dirS = dirLen > 1e-6 ? p.dirS / dirLen : 1
      const dirT = dirLen > 1e-6 ? p.dirT / dirLen : 0
      toWorld(c, p.s, p.t, world)
      const radius = Math.sqrt(p.long * p.wide)
      pools.push({
        s: p.s,
        t: p.t,
        x: world.x,
        z: world.z,
        surface: p.surface,
        dirS,
        dirT,
        long: p.long,
        wide: p.wide,
        radius,
        sight: computeMagmaPoolSight(p.long, p.wide),
      })
    }
  }
  return pools
}

/**
 * Find the closest emitting point inside an oriented oval magma pool for a rock sample at `(s, t)`.
 * Ceilings directly above the pool (`q <= ELLIPSE_EMIT_INSET`) receive bounce from straight below,
 * while walls along an elongated pool's sides catch bounce from the nearest stretch of molten rim.
 */
export function ellipseEmissionPoint(
  pool: MagmaLightPool,
  s: number,
  t: number,
  out: EllipseEmissionSample = { s: 0, t: 0, q: 0, shoreDist: 0 },
): EllipseEmissionSample {
  const ds = s - pool.s
  const dt = t - pool.t
  const u = ds * pool.dirS + dt * pool.dirT
  const v = -ds * pool.dirT + dt * pool.dirS
  const q = Math.hypot(u / pool.long, v / pool.wide)
  const clampScale = q > ELLIPSE_EMIT_INSET ? ELLIPSE_EMIT_INSET / q : 1
  const eu = u * clampScale
  const ev = v * clampScale
  out.s = pool.s + eu * pool.dirS - ev * pool.dirT
  out.t = pool.t + eu * pool.dirT + ev * pool.dirS
  out.q = q
  out.shoreDist = q > 1 ? (q - 1) * Math.min(pool.long, pool.wide) : 0
  return out
}

const emitScratch: EllipseEmissionSample = { s: 0, t: 0, q: 0, shoreDist: 0 }

/**
 * Evaluate unoccluded magma bounce irradiance on an interior rock surface point `(s, y, t)`
 * with inward-facing cavern-local unit normal `(nS, nY, nT)` from one magma pool.
 *
 * Returns a finite value >= 0:
 * - Zero when outside the pool's bounding reach or facing away from the molten surface.
 * - Strongest on downward-facing ceilings and overhang ledges directly over the pool and
 *   inner chamber walls facing the molten sheet.
 * - Attenuated smoothly with area-light inverse-square falloff and height/sight envelopes.
 */
export function evaluateMagmaPoolBounce(
  pool: MagmaLightPool,
  s: number,
  y: number,
  t: number,
  nS: number,
  nY: number,
  nT: number,
): number {
  if (!Number.isFinite(s + y + t + nS + nY + nT)) return 0
  const maxHoriz = pool.sight + Math.max(pool.long, pool.wide)
  const ds = s - pool.s
  if (ds > maxHoriz || ds < -maxHoriz) return 0
  const dt = t - pool.t
  if (dt > maxHoriz || dt < -maxHoriz) return 0
  const dy = y - pool.surface
  if (dy < -3 || dy > pool.sight) return 0

  const emit = ellipseEmissionPoint(pool, s, t, emitScratch)
  const ls = s - emit.s
  const lt = t - emit.t
  const d = Math.hypot(ls, dy, lt)
  const dSafe = Math.max(0.5, d)
  const facing = -(ls * nS + dy * nY + lt * nT) / dSafe
  if (facing <= 0) return 0

  // Horizontal molten sheet radiates most strongly upward into vaulted ceilings and overhangs,
  // and gently at grazing angles toward low walls beside the shoreline.
  const sinElev = Math.max(0, dy) / dSafe
  const emitLobe = 0.42 + 0.58 * sinElev

  // Weight downward-facing ceilings and overhang undersides higher while attenuating upward-facing ledges.
  const downFacing = Math.max(0, -nY)
  const upFacing = Math.max(0, nY)
  const orientWeight = (1 + 0.35 * downFacing) * (1 - 0.35 * upFacing)

  const R = pool.radius
  const r2 = R * R
  const invSq = r2 / (r2 + d * d)
  const nearBounce = invSq * smoothstep(R * MAGMA_LIGHT_REACH[1], R * MAGMA_LIGHT_REACH[0], d)
  const farBounce = Math.max(invSq, Math.sqrt(invSq * 0.085))
    * smoothstep(R * MAGMA_LIGHT_HEIGHT[1], R * MAGMA_LIGHT_HEIGHT[0], Math.max(0, dy))
    * smoothstep(pool.sight, pool.sight * 0.65, d)

  const env = Math.max(nearBounce, farBounce)
  if (env <= 0) return 0
  const irradiance = facing * emitLobe * orientWeight * env
  return Number.isFinite(irradiance) && irradiance > 0 ? irradiance : 0
}

/**
 * Evaluate floor shore glow & fissure boost across a list of magma pools using exact oval
 * shoreline distance. Returns `{ poolLight, hearth }` in `[0, 1]`.
 */
export function magmaPoolShoreMetrics(
  pools: readonly MagmaLightPool[],
  s: number,
  t: number,
): { poolLight: number; hearth: number } {
  let poolLight = 0
  let hearth = 0
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]
    const maxSpan = Math.max(p.long, p.wide) + 9
    if (Math.abs(s - p.s) > maxSpan || Math.abs(t - p.t) > maxSpan) continue
    const emit = ellipseEmissionPoint(p, s, t, emitScratch)
    const minAxis = Math.min(p.long, p.wide)
    // Equivalent radial distance measured from the pool rim (negative inside, 0 at shore, +m outside).
    const rimDist = (emit.q - 1) * minAxis
    const pl = 1 - smoothstep(-minAxis * 0.3, 7.0, rimDist)
    if (pl > poolLight) poolLight = pl
    const h = 0.72 * (1 - smoothstep(-minAxis * 0.3, 4.5, rimDist))
    if (h > hearth) hearth = h
  }
  return { poolLight, hearth }
}

/**
 * Raymarch one elevation row of a magma pool's spherical chamber visibility map inside the
 * cave's signed distance field. Slicing row-by-row keeps build pauses well under frame budgets
 * even in huge deep caves.
 */
export function buildMagmaPoolVisibilityRow(
  view: Float32Array,
  row: number,
  field: Float32Array,
  nx: number,
  ny: number,
  nz: number,
  voxel: number,
  poolGX: number,
  poolGY: number,
  poolGZ: number,
  sight: number,
): void {
  const maxX = nx - 1.001, maxY = ny - 1.001, maxZ = nz - 1.001
  const sy = nx, sz = nx * ny
  const rise = POOL_LOWEST + (Math.PI / 2 - POOL_LOWEST) * row / POOL_RISES
  const up = Math.sin(rise) / voxel
  const out = Math.cos(rise) / voxel
  for (let a = 0, i = row * POOL_TURNS; a < POOL_TURNS; a++, i++) {
    const turn = (2 * Math.PI * a) / POOL_TURNS
    const dx = out * Math.cos(turn)
    const dz = out * Math.sin(turn)
    let d = 1, step = 1, before = -1
    view[i] = sight
    while (d < sight) {
      const rock = sampleField(field, nx, ny, maxX, maxY, maxZ, sy, sz, poolGX + dx * d, poolGY + up * d, poolGZ + dz * d)
      if (rock >= 0) {
        view[i] = d - (step * rock) / (rock - before)
        break
      }
      before = rock
      step = Math.max(0.85, -0.9 * rock)
      d += step
    }
  }
}

/**
 * Sample how much of a magma pool a rock vertex at grid coordinates `(gx, gy, gz)` sees (`0..1`),
 * offsetting 1 metre off the rock along `-grad` so grazing surfaces stay clean while pillars and
 * corners cast crisp, soft-edged shadows.
 */
export function sampleMagmaPoolVisibility(
  view: Float32Array,
  poolGX: number,
  poolGY: number,
  poolGZ: number,
  gx: number,
  gy: number,
  gz: number,
  voxel: number,
  gradX: number,
  gradY: number,
  gradZ: number,
): number {
  const dx = (gx - poolGX) * voxel - gradX
  const dy = (gy - poolGY) * voxel - gradY
  const dz = (gz - poolGZ) * voxel - gradZ
  const flat = Math.sqrt(dx * dx + dz * dz)
  const turn = (Math.atan2(dz, dx) / (2 * Math.PI) + 1) * POOL_TURNS
  const rise = Math.min(
    POOL_RISES - 1e-3,
    Math.max(0, ((Math.atan2(dy, flat) - POOL_LOWEST) / (Math.PI / 2 - POOL_LOWEST)) * POOL_RISES),
  )
  const a = turn | 0
  const r = rise | 0
  const u = turn - a
  const v = rise - r
  const a0 = a % POOL_TURNS
  const a1 = (a + 1) % POOL_TURNS
  const low = r * POOL_TURNS
  const high = low + POOL_TURNS
  const clear = (view[low + a0] * (1 - u) + view[low + a1] * u) * (1 - v)
    + (view[high + a0] * (1 - u) + view[high + a1] * u) * v
  return smoothstep(3.5, 1.0, Math.sqrt(flat * flat + dy * dy) - clear)
}
