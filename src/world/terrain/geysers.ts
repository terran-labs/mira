/**
 * Deterministic crater magma geysers synced across all clients via the shared room clock.
 * Pure simulation helpers and parameter definitions: zero Three.js or DOM imports so
 * tests, the server, and terrain workers can evaluate geysers identically.
 */
import { defineParam } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import { hash2, smoothstep } from './noise'
import { KIND_VOLCANIC } from './settings'

export const worldGeyserInterval = defineParam({
  id: 'world.geyserInterval',
  label: 'Magma geyser cadence (s)',
  group: 'World',
  scope: 'world',
  default: 18,
  min: 0,
  max: 60,
  step: 1,
})

export const worldGeyserStrength = defineParam({
  id: 'world.geyserStrength',
  label: 'Magma geyser launch power',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export interface MagmaGeyserState {
  /** Canonical tile coordinates of the active eruption epicenter inside the caldera lake. */
  x: number
  y: number
  z: number
  /** Plume horizontal radius in metres. */
  radius: number
  /** Peak visual plume reach above the caldera surface in metres. */
  height: number
  /** Lake floor and surface bounds for caldera pool containment. */
  lakeRadius: number
  lakeSurface: number
  lakeFloor: number
  /** 0..1 active eruption strength (attack, hold, decay). */
  intensity: number
  /** 0..1 pre-eruption caldera boil rumble right before blastoff. */
  telegraph: number
  /** Seconds elapsed inside the active burst. */
  elapsed: number
  /** Total active burst duration in seconds. */
  duration: number
}

const INV_U32 = 1 / 4294967296
const unit = (bits: number): number => (bits >>> 0) * INV_U32
const TELEGRAPH_SEC = 1.15
const MAX_GEYSER_ACCEL = 115

let geyserCacheData: TerrainData | null = null
let geyserCacheClock = Number.NaN
let geyserCacheInterval = Number.NaN
let geyserCacheStrength = Number.NaN
let geyserCacheResult: MagmaGeyserState | null = null
let bucketCacheData: TerrainData | null = null
let bucketCacheIdx = Number.NaN
let bucketCacheInterval = Number.NaN
let bucketCacheStrength = Number.NaN
let bucketDuration = 0
let bucketEruptStart = 0
let bucketX = 0
let bucketY = 0
let bucketZ = 0
let bucketRadius = 0
let bucketHeight = 0
let bucketLakeRadius = 0
let bucketLakeSurface = 0
let bucketLakeFloor = 0
const geyserCacheObj: MagmaGeyserState = {
  x: 0, y: 0, z: 0, radius: 0, height: 0, lakeRadius: 0, lakeSurface: 0, lakeFloor: 0,
  intensity: 0, telegraph: 0, elapsed: 0, duration: 0,
}

/**
 * Deterministic sample of the caldera's magma geyser at `clockSec` seconds on the room clock.
 * Returns null on non-volcanic, dry, or lakeless worlds, or when cadence/strength is disabled.
 */
export function sampleMagmaGeyser(
  data: TerrainData,
  clockSec: number,
  intervalSec: number = worldGeyserInterval.value,
  strength: number = worldGeyserStrength.value,
): MagmaGeyserState | null {
  if (
    data === geyserCacheData && clockSec === geyserCacheClock
    && intervalSec === geyserCacheInterval && strength === geyserCacheStrength
  ) return geyserCacheResult
  const lake = data.lava.lake
  if (
    data.settings.kind !== KIND_VOLCANIC ||
    data.settings.dry > 0 ||
    !lake || lake.liquid === 'water' ||
    !Number.isFinite(intervalSec) ||
    !(intervalSec > 0) ||
    !Number.isFinite(strength) ||
    !(strength > 0) ||
    !Number.isFinite(clockSec)
  ) {
    geyserCacheData = data; geyserCacheClock = clockSec
    geyserCacheInterval = intervalSec; geyserCacheStrength = strength
    geyserCacheResult = null
    return null
  }
  const bucket = Math.floor(clockSec / intervalSec)
  const localT = clockSec - bucket * intervalSec
  if (
    data !== bucketCacheData || bucket !== bucketCacheIdx
    || intervalSec !== bucketCacheInterval || strength !== bucketCacheStrength
  ) {
    const h0 = hash2(data.seed, bucket, 701)
    const h1 = hash2(data.seed, bucket, 703)
    const h2 = hash2(data.seed, bucket, 707)

    bucketDuration = Math.min(intervalSec * 0.55, 3.2 + unit(h0) * 2.2)
    const slack = Math.max(0.2, intervalSec - bucketDuration - TELEGRAPH_SEC)
    bucketEruptStart = TELEGRAPH_SEC + unit(h0 >>> 16) * Math.min(slack, intervalSec * 0.45)

    // Deterministic angle without Math.sin/Math.cos via normalized 2D hash pair.
    let dx = unit(h1) * 2 - 1
    let dz = unit(h1 >>> 12) * 2 - 1
    const len = Math.sqrt(dx * dx + dz * dz)
    if (len > 1e-4) { dx /= len; dz /= len } else { dx = 1; dz = 0 }

    const offset = lake.radius * (0.05 + 0.42 * unit(h2))
    bucketX = lake.x + dx * offset
    bucketY = lake.surface
    bucketZ = lake.z + dz * offset
    bucketRadius = 12 + 12 * unit(h2 >>> 10)
    bucketHeight = (45 + 35 * unit(h2 >>> 20)) * strength
    bucketLakeRadius = lake.radius
    bucketLakeSurface = lake.surface
    bucketLakeFloor = lake.floor
    bucketCacheData = data
    bucketCacheIdx = bucket
    bucketCacheInterval = intervalSec
    bucketCacheStrength = strength
  }

  const duration = bucketDuration
  const eruptStart = bucketEruptStart

  // Also check next bucket's telegraph window if eruptStart wraps close to the boundary.
  let telegraph = 0
  if (localT >= eruptStart - TELEGRAPH_SEC && localT < eruptStart) {
    telegraph = smoothstep(eruptStart - TELEGRAPH_SEC, eruptStart, localT)
  }

  let intensity = 0
  let elapsed = 0
  if (localT >= eruptStart && localT <= eruptStart + duration) {
    elapsed = localT - eruptStart
    const attack = smoothstep(0, 0.32, elapsed)
    const decay = smoothstep(duration, duration - 1.15, elapsed)
    intensity = attack * decay
  }

  geyserCacheData = data; geyserCacheClock = clockSec
  geyserCacheInterval = intervalSec; geyserCacheStrength = strength
  geyserCacheObj.x = bucketX
  geyserCacheObj.y = bucketY
  geyserCacheObj.z = bucketZ
  geyserCacheObj.radius = bucketRadius
  geyserCacheObj.height = bucketHeight
  geyserCacheObj.lakeRadius = bucketLakeRadius
  geyserCacheObj.lakeSurface = bucketLakeSurface
  geyserCacheObj.lakeFloor = bucketLakeFloor
  geyserCacheObj.intensity = intensity
  geyserCacheObj.telegraph = telegraph
  geyserCacheObj.elapsed = elapsed
  geyserCacheObj.duration = duration
  geyserCacheResult = geyserCacheObj
  return geyserCacheResult
}

/**
 * Compute world-space buoyant eruption acceleration (m/s^2) on a vehicle at (x, y, z).
 * Applies pure upward + mild radial scatter force while a geyser erupts; never teleports.
 */
export function magmaGeyserForce(
  data: TerrainData,
  clockSec: number,
  x: number,
  y: number,
  z: number,
  out: { x: number; y: number; z: number },
  intervalSec: number = worldGeyserInterval.value,
  strength: number = worldGeyserStrength.value,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false
  const geyser = sampleMagmaGeyser(data, clockSec, intervalSec, strength)
  if (!geyser || geyser.intensity <= 0.001) return false

  const lakeSurface = geyser.lakeSurface
  const ceiling = lakeSurface + Math.max(14, geyser.height * 0.65)
  if (y < geyser.lakeFloor - 4 || y > ceiling) return false

  const size = data.size
  const halfSize = size * 0.5
  const dgx = x - geyser.x, dgz = z - geyser.z
  const wx = dgx <= halfSize && dgx >= -halfSize ? x : nearestImage(x, geyser.x, size)
  const wz = dgz <= halfSize && dgz >= -halfSize ? z : nearestImage(z, geyser.z, size)
  const dx = wx - geyser.x
  const dz = wz - geyser.z
  const plumeRadius = geyser.radius * 1.45
  const aboveCaldera = y > lakeSurface + 1.5
  if (aboveCaldera && (dx > plumeRadius || dx < -plumeRadius || dz > plumeRadius || dz < -plumeRadius)) return false
  const distFromVentSq = dx * dx + dz * dz

  const inPlumeColumn = distFromVentSq <= plumeRadius * plumeRadius
  let distFromLakeSq = 0
  if (!inPlumeColumn) {
    if (aboveCaldera) return false
    const lake = data.lava.lake!
    const dlox = x - lake.x, dloz = z - lake.z
    const wLx = dlox <= halfSize && dlox >= -halfSize ? x : nearestImage(x, lake.x, size)
    const wLz = dloz <= halfSize && dloz >= -halfSize ? z : nearestImage(z, lake.z, size)
    const dlx = wLx - lake.x
    const dlz = wLz - lake.z
    distFromLakeSq = dlx * dlx + dlz * dlz
    const lakeR92 = geyser.lakeRadius * 0.92
    if (distFromLakeSq > lakeR92 * lakeR92) return false
  }

  const distFromVent = inPlumeColumn || distFromVentSq > 0.0625 ? Math.sqrt(distFromVentSq) : 0
  const radial = inPlumeColumn
    ? smoothstep(plumeRadius, plumeRadius * 0.25, distFromVent)
    : smoothstep(geyser.lakeRadius * 0.95, geyser.lakeRadius * 0.35, Math.sqrt(distFromLakeSq)) * 0.85
  const altitudeFade = aboveCaldera
    ? smoothstep(ceiling, lakeSurface + 2.5, y)
    : 1

  // Stronger boost beneath/at the viscous lava surface so heavy buggies, jets, hovercrafts,
  // and tanks overcome lava viscosity drag cleanly, then sustain an airborne arc.
  const intensityStrength = geyser.intensity * strength
  const baseAccel = (y <= lakeSurface + 1.2 ? 95 : 58) * intensityStrength
  const up = Math.min(MAX_GEYSER_ACCEL, baseAccel * (radial > 0.35 ? radial : 0.35) * altitudeFade)
  if (!(up > 0)) return false

  const scatter = 6 * intensityStrength * altitudeFade * radial
  if (distFromVent > 0.25) {
    const invDist = 1 / distFromVent
    out.x += dx * invDist * scatter
    out.z += dz * invDist * scatter
  } else {
    out.x += scatter * 0.7
    out.z += scatter * 0.5
  }
  out.y += up
  return true
}
