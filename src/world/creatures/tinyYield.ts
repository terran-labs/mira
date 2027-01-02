/**
 * Smooth, zero-allocation active evasion for tiny creatures (cinder moths, glasswings,
 * tiny birds, tree frogs, chipmunks, cottontails, jerboas, prairie dogs, fennec foxes).
 *
 * Tiny creatures never bounce or push a multi-ton vehicle with a planetary Zorb shield.
 * Instead, when a vehicle approaches within a few metres or projects a velocity corridor
 * through their spot, tiny flyers smoothly lift upward and flutter laterally aside, and
 * tiny ground critters dart aside or duck cleanly, then settle back once clear.
 *
 * Pure deterministic math: no renderer or Rapier imports, zero per-frame allocations,
 * strictly bounded finite outputs, and complete wrap-seam awareness.
 */
import { wrapDelta } from '../../../shared/wrap'
import type { WorldPerson } from '../people'
import { SHIELD_DEFAULT_VEHICLE_RADIUS } from './shield'

export interface TinyEvadeState {
  /** Smooth world-space evasion offset (metres). */
  ox: number
  oy: number
  oz: number
  /** Smooth evasion activity in [0, 1] for wing spread, flutter burst, or duck crouch. */
  flare: number
  /** Deterministic lateral tiebreaker (+1 or -1) when a vehicle approaches dead-centre. */
  side: number
}

export function createTinyEvadeState(seedIndex = 0): TinyEvadeState {
  return {
    ox: 0,
    oy: 0,
    oz: 0,
    flare: 0,
    side: (seedIndex & 1) === 0 ? 1 : -1,
  }
}

export function resetTinyEvadeState(state: TinyEvadeState): void {
  state.ox = 0
  state.oy = 0
  state.oz = 0
  state.flare = 0
}

export interface TinyFlyerEvadeConfig {
  /** Extra horizontal detection margin beyond vehicle radius (m). Default 4.8 m. */
  margin?: number
  /** Maximum corridor lookahead time for moving vehicles (s). Default 1.1 s. */
  lookAhead?: number
  /** Maximum horizontal corridor reach (m). Default 13 m. */
  maxLookDist?: number
  /** Desired vertical clearance above vehicle centre/roof (m). Default 2.8 m. */
  liftAboveVehicle?: number
  /** Minimum upward lift when darting out of a vehicle's path (m). Default 1.8 m. */
  minLift?: number
  /** Maximum upward offset (m). Default 4.2 m. */
  maxLift?: number
  /** Lateral dart distance out of the velocity corridor (m). Default 3.2 m. */
  lateralClear?: number
  /** Exponential response rate while evading (1/s). Default 7.0. */
  evadeRate?: number
  /** Exponential settle-back rate once clear (1/s). Default 1.8. */
  returnRate?: number
}

export interface TinyGroundEvadeConfig {
  /** Extra horizontal detection margin beyond vehicle radius (m). Default 3.8 m. */
  margin?: number
  /** Maximum corridor lookahead time for moving vehicles (s). Default 0.9 s. */
  lookAhead?: number
  /** Maximum horizontal corridor reach (m). Default 11 m. */
  maxLookDist?: number
  /** Lateral dart distance out of the vehicle's path (m). Default 2.8 m. */
  lateralClear?: number
  /** Maximum duck depth for burrow-ducking critters (m). Default 0.28 m. */
  duckDepth?: number
  /** Exponential response rate while evading (1/s). Default 8.5. */
  evadeRate?: number
  /** Exponential settle-back rate once clear (1/s). Default 2.0. */
  returnRate?: number
}

const clamp = (v: number, lo: number, hi: number): number => v < lo ? lo : v > hi ? hi : v
const smoothstep01 = (x: number): number => {
  const u = clamp(x, 0, 1)
  return u * u * (3 - 2 * u)
}

function vehicleRadius(v: WorldPerson): number {
  const box = v.beam && v.long && Number.isFinite(v.beam + v.long)
    ? Math.hypot(v.beam, Math.max(v.long, v.nose ?? 0, v.tail ?? 0))
    : 0
  const rad = Number.isFinite(v.radius) && (v.radius as number) > 0.4 ? (v.radius as number) : 0
  const hull = Number.isFinite(v.hull) && (v.hull as number) > 0.4 ? (v.hull as number) : 0
  return Math.max(box, hull, rad, SHIELD_DEFAULT_VEHICLE_RADIUS)
}

/**
 * Step smooth upward + lateral evasion for a tiny flyer (cinder moth, burrowing owl,
 * white tern, etc.) away from approaching vehicles.
 *
 * Strictly zero allocations; frozen when `dt <= 0` or non-finite.
 */
export function stepTinyFlyerEvade(
  state: TinyEvadeState,
  baseX: number,
  baseY: number,
  baseZ: number,
  vehicles: readonly WorldPerson[],
  dt: number,
  wrapSize = 0,
  cfg?: TinyFlyerEvadeConfig,
): void {
  if (!(dt > 0) || !Number.isFinite(dt + baseX + baseY + baseZ)) return
  const stepDt = Math.min(dt, 0.25)
  const margin = cfg?.margin ?? 4.8
  const lookAhead = cfg?.lookAhead ?? 1.1
  const maxLookDist = cfg?.maxLookDist ?? 13
  const liftAboveVehicle = cfg?.liftAboveVehicle ?? 2.8
  const minLift = cfg?.minLift ?? 1.8
  const maxLift = cfg?.maxLift ?? 4.2
  const lateralClear = cfg?.lateralClear ?? 3.2
  const evadeRate = cfg?.evadeRate ?? 7.0
  const returnRate = cfg?.returnRate ?? 1.8
  const hasWrap = wrapSize > 0 && Number.isFinite(wrapSize)

  let targetX = 0
  let targetY = 0
  let targetZ = 0
  let targetFlare = 0

  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i]
    if (!Number.isFinite(v.x + v.y + v.z)) continue
    const vRad = vehicleRadius(v)
    const reach = vRad + margin
    const dx = hasWrap ? wrapDelta(v.x, baseX, wrapSize) : baseX - v.x
    const dz = hasWrap ? wrapDelta(v.z, baseZ, wrapSize) : baseZ - v.z
    const dy = baseY - v.y
    // Ignore vehicles far below or far above the flyer's airspace.
    if (dy > vRad + liftAboveVehicle + 2.2 || dy < -(vRad + 2.4)) continue

    const vx = Number.isFinite(v.vx) ? (v.vx as number) : 0
    const vz = Number.isFinite(v.vz) ? (v.vz as number) : 0
    const speedSq = vx * vx + vz * vz
    const speed = Math.sqrt(speedSq)
    const maxRange = reach + Math.min(maxLookDist, speed * lookAhead)
    const distSq = dx * dx + dz * dz
    if (distSq > maxRange * maxRange) continue

    // Find closest horizontal point along the vehicle's projected forward path.
    let closestX = dx
    let closestZ = dz
    let dirX = 0
    let dirZ = 0
    let movingToward = false
    if (speed > 0.6) {
      const invSpeed = 1 / speed
      dirX = vx * invSpeed
      dirZ = vz * invSpeed
      const proj = dx * dirX + dz * dirZ
      const maxAhead = Math.min(maxLookDist, speed * lookAhead)
      if (proj > 0 && proj <= maxAhead + reach) {
        const clamped = Math.min(proj, maxAhead)
        closestX = dx - dirX * clamped
        closestZ = dz - dirZ * clamped
        movingToward = true
      }
    }

    const closestDist = Math.hypot(closestX, closestZ)
    if (closestDist >= reach) continue

    const urgency = smoothstep01(1 - closestDist / reach)
    if (urgency <= 0) continue

    // Choose a smooth, deterministic escape vector perpendicular to the velocity corridor
    // (or radially outward when the vehicle is slow or parked).
    let ex: number
    let ez: number
    if (movingToward) {
      // Perpendicular to vehicle forward (dirX, dirZ): (-dirZ, dirX).
      const cross = dirX * dz - dirZ * dx
      const sign = Math.abs(cross) > 0.15 ? (cross > 0 ? 1 : -1) : state.side
      const perpX = -dirZ * sign
      const perpZ = dirX * sign
      // Blend slightly away from the vehicle's current nose so the flyer arcs outward cleanly.
      const dist = Math.sqrt(distSq)
      const radX = dist > 1e-3 ? dx / dist : perpX
      const radZ = dist > 1e-3 ? dz / dist : perpZ
      const bx = perpX * 0.8 + radX * 0.2
      const bz = perpZ * 0.8 + radZ * 0.2
      const bLen = Math.hypot(bx, bz)
      ex = bLen > 1e-3 ? bx / bLen : perpX
      ez = bLen > 1e-3 ? bz / bLen : perpZ
    } else {
      const dist = Math.sqrt(distSq)
      if (dist > 1e-3) {
        ex = dx / dist
        ez = dz / dist
      } else {
        ex = state.side
        ez = 0
      }
    }

    const speedBoost = clamp(speed / 10, 0, 1)
    const lat = (lateralClear * (0.75 + 0.35 * speedBoost)) * urgency
    targetX += ex * lat
    targetZ += ez * lat

    const roofNeed = (v.y + vRad * 0.75 + liftAboveVehicle) - baseY
    const lift = clamp(Math.max(minLift, roofNeed), minLift * 0.5, maxLift) * urgency
    if (lift > targetY) targetY = lift
    if (urgency > targetFlare) targetFlare = urgency
  }

  // Clamp combined horizontal offset so overlapping vehicles never launch a creature far away.
  const hMag = Math.hypot(targetX, targetZ)
  const maxLat = lateralClear * 1.35
  if (hMag > maxLat) {
    const k = maxLat / hMag
    targetX *= k
    targetZ *= k
  }
  targetY = clamp(targetY, 0, maxLift)
  targetFlare = clamp(targetFlare, 0, 1)

  const kOut = 1 - Math.exp(-evadeRate * stepDt)
  const kBack = 1 - Math.exp(-returnRate * stepDt)
  const kPos = targetFlare > 0.01 ? kOut : kBack
  state.ox += (targetX - state.ox) * kPos
  state.oy += (targetY - state.oy) * kPos
  state.oz += (targetZ - state.oz) * kPos
  state.flare += (targetFlare - state.flare) * (targetFlare > state.flare ? kOut : kBack)
  if (targetFlare === 0 && Math.abs(state.ox) + Math.abs(state.oy) + Math.abs(state.oz) < 1e-4 && state.flare < 1e-4) {
    state.ox = state.oy = state.oz = state.flare = 0
  }
}

/**
 * Step smooth dart-aside or burrow-duck evasion for tiny ground critters (chipmunks,
 * cottontails, jerboas, fennec foxes, prairie dogs) away from approaching vehicles.
 *
 * Strictly zero allocations; frozen when `dt <= 0` or non-finite.
 */
export function stepTinyGroundEvade(
  state: TinyEvadeState,
  baseX: number,
  baseY: number,
  baseZ: number,
  vehicles: readonly WorldPerson[],
  dt: number,
  wrapSize = 0,
  mode: 'dart' | 'duck' = 'dart',
  cfg?: TinyGroundEvadeConfig,
): void {
  if (!(dt > 0) || !Number.isFinite(dt + baseX + baseY + baseZ)) return
  const stepDt = Math.min(dt, 0.25)
  const margin = cfg?.margin ?? 3.8
  const lookAhead = cfg?.lookAhead ?? 0.9
  const maxLookDist = cfg?.maxLookDist ?? 11
  const lateralClear = cfg?.lateralClear ?? 2.8
  const duckDepth = cfg?.duckDepth ?? 0.28
  const evadeRate = cfg?.evadeRate ?? 8.5
  const returnRate = cfg?.returnRate ?? 2.0
  const hasWrap = wrapSize > 0 && Number.isFinite(wrapSize)

  let targetX = 0
  let targetY = 0
  let targetZ = 0
  let targetFlare = 0

  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i]
    if (!Number.isFinite(v.x + v.y + v.z)) continue
    const vRad = vehicleRadius(v)
    if (Math.abs(v.y - baseY) > vRad + 2.5) continue

    const dx = hasWrap ? wrapDelta(v.x, baseX, wrapSize) : baseX - v.x
    const dz = hasWrap ? wrapDelta(v.z, baseZ, wrapSize) : baseZ - v.z
    const vx = Number.isFinite(v.vx) ? (v.vx as number) : 0
    const vz = Number.isFinite(v.vz) ? (v.vz as number) : 0
    const speedSq = vx * vx + vz * vz
    const speed = Math.sqrt(speedSq)
    const reach = vRad + margin
    const maxRange = reach + Math.min(maxLookDist, speed * lookAhead)
    const distSq = dx * dx + dz * dz
    if (distSq > maxRange * maxRange) continue

    let closestX = dx
    let closestZ = dz
    let dirX = 0
    let dirZ = 0
    let movingToward = false
    if (speed > 0.5) {
      const invSpeed = 1 / speed
      dirX = vx * invSpeed
      dirZ = vz * invSpeed
      const proj = dx * dirX + dz * dirZ
      const maxAhead = Math.min(maxLookDist, speed * lookAhead)
      if (proj > 0 && proj <= maxAhead + reach) {
        const clamped = Math.min(proj, maxAhead)
        closestX = dx - dirX * clamped
        closestZ = dz - dirZ * clamped
        movingToward = true
      }
    }

    const closestDist = Math.hypot(closestX, closestZ)
    if (closestDist >= reach) continue

    const urgency = smoothstep01(1 - closestDist / reach)
    if (urgency <= 0) continue
    if (urgency > targetFlare) targetFlare = urgency

    if (mode === 'duck') {
      const depth = -duckDepth * urgency
      if (depth < targetY) targetY = depth
      continue
    }

    let ex: number
    let ez: number
    if (movingToward) {
      const cross = dirX * dz - dirZ * dx
      const sign = Math.abs(cross) > 0.15 ? (cross > 0 ? 1 : -1) : state.side
      ex = -dirZ * sign
      ez = dirX * sign
    } else {
      const dist = Math.sqrt(distSq)
      if (dist > 1e-3) {
        ex = dx / dist
        ez = dz / dist
      } else {
        ex = state.side
        ez = 0
      }
    }
    const push = Math.max(lateralClear, vRad + 1.4 - closestDist) * urgency
    targetX += ex * push
    targetZ += ez * push
  }

  const hMag = Math.hypot(targetX, targetZ)
  const maxLat = lateralClear * 1.35
  if (hMag > maxLat) {
    const k = maxLat / hMag
    targetX *= k
    targetZ *= k
  }
  targetY = clamp(targetY, -duckDepth, 0)
  targetFlare = clamp(targetFlare, 0, 1)

  const kOut = 1 - Math.exp(-evadeRate * stepDt)
  const kBack = 1 - Math.exp(-returnRate * stepDt)
  const kPos = targetFlare > 0.01 ? kOut : kBack
  state.ox += (targetX - state.ox) * kPos
  state.oy += (targetY - state.oy) * kPos
  state.oz += (targetZ - state.oz) * kPos
  state.flare += (targetFlare - state.flare) * (targetFlare > state.flare ? kOut : kBack)
  if (targetFlare === 0 && Math.abs(state.ox) + Math.abs(state.oy) + Math.abs(state.oz) < 1e-4 && state.flare < 1e-4) {
    state.ox = state.oy = state.oz = state.flare = 0
  }
}

export interface CorridorAvoidOut {
  dx: number
  dz: number
  lift: number
  flare: number
}

/**
 * Pure stateless velocity-corridor avoidance for deterministic flyers (Obsidian glasswings)
 * whose motion must match across live stepping and late-arrival sampling.
 *
 * Only activates lateral darting when a vehicle is moving quickly (`speed > 1.3 m/s`) toward
 * the flyer's airspace, preserving calm parked-vehicle geometry while proactively lifting and
 * sidestepping fast approaching traffic. Zero allocations.
 */
export function glasswingCorridorAvoid(
  x: number,
  homeY: number,
  z: number,
  size: number,
  cars: readonly WorldPerson[],
  sideSeed: number,
  out: CorridorAvoidOut,
): void {
  out.dx = 0
  out.dz = 0
  out.lift = 0
  out.flare = 0
  if (!cars.length) return
  const hasWrap = size > 0 && Number.isFinite(size)
  const sideFallback = (sideSeed & 1) === 0 ? 1 : -1

  for (let i = 0; i < cars.length; i++) {
    const v = cars[i]
    if (!Number.isFinite(v.x + v.y + v.z)) continue
    const vx = Number.isFinite(v.vx) ? (v.vx as number) : 0
    const vz = Number.isFinite(v.vz) ? (v.vz as number) : 0
    const speed = Math.hypot(vx, vz)
    // Slow/parked vehicles (< 1.3 m/s) are handled by roofHeight alone to keep
    // calm bank parking geometry untouched.
    const fastWeight = smoothstep01((speed - 1.3) / 1.5)
    if (fastWeight <= 0) continue

    const vRad = vehicleRadius(v)
    const dx = hasWrap ? wrapDelta(v.x, x, size) : x - v.x
    const dz = hasWrap ? wrapDelta(v.z, z, size) : z - v.z
    if (Math.abs(v.y - homeY) > vRad + 6) continue

    const dirX = vx / speed
    const dirZ = vz / speed
    const proj = dx * dirX + dz * dirZ
    const maxAhead = Math.min(14, speed * 1.2)
    const reach = vRad + 4.8
    if (proj < -reach || proj > maxAhead + reach) continue

    const clamped = clamp(proj, 0, maxAhead)
    const cx = dx - dirX * clamped
    const cz = dz - dirZ * clamped
    const lateralDist = Math.hypot(cx, cz)
    if (lateralDist >= reach) continue

    const u = smoothstep01(1 - lateralDist / reach) * fastWeight
    if (u <= 0) continue

    const cross = dirX * dz - dirZ * dx
    const sign = Math.abs(cross) > 0.15 ? (cross > 0 ? 1 : -1) : sideFallback
    const perpX = -dirZ * sign
    const perpZ = dirX * sign
    const dart = 3.4 * u
    out.dx += perpX * dart
    out.dz += perpZ * dart
    const lift = Math.max(4.4, Math.min(v.y - homeY, 2) + vRad + 2.4) * u
    if (lift > out.lift) out.lift = lift
    if (u > out.flare) out.flare = u
  }

  const hMag = Math.hypot(out.dx, out.dz)
  if (hMag > 4.5) {
    const k = 4.5 / hMag
    out.dx *= k
    out.dz *= k
  }
}
