/**
 * Automatic planetary defensive force field for wildlife without a fast natural escape
 * (deer, cottontails, chipmunk, bank beaver, and any swimming animal caught on the surface
 * before its dive completes). Contrast beach space crabs (`SpaceCrabs.ts`), which burrow in
 * under a fifth of a second and therefore never need a field.
 *
 * Physics and state logic with zero per-frame allocations in the hot path
 * and strictly bounded finite outputs so nothing can ever produce a non-finite
 * vehicle velocity or fling a player violently across the map.
 *
 * Owner playtest tuning (19 December 2026):
 * - Invisible at rest and during approach: zero early pop-up, zero telegraphing, and zero
 *   deflection until a vehicle's physical bounds or a gear hit actually contact the tight
 *   Zorb shell wrapping just outside the animal's silhouette.
 * - Smooth, danger-proportional active repulsion: slow touches produce only a soft elastic
 *   cushion nudge; faster impacts and gear hits scale up smoothly into a firmer, bouncy
 *   deflection that keeps the animal safe without violent flinging.
 * - Rapid fade back to completely invisible immediately after the impact-localized pulse.
 */
import type { WorldPerson } from '../people'
import { FIXED_DT } from '../../core/physics'
import { BUGGY_REACH, extendsBeyondBuggy, vehicleReach } from '../../vehicles/buggyHull'
import { wrapDelta } from '../../../shared/wrap'

/** Horizontal speed (m/s) above which an impact is classified as an active bouncy repulsion. */
export const SHIELD_FAST_SPEED = 4.0
/** Fallback for a visitor without a vehicle footprint or radius. */
export const SHIELD_DEFAULT_VEHICLE_RADIUS = BUGGY_REACH
/** Minimum seconds between consecutive deflections of the same vehicle across adjacent animals. */
export const SHIELD_BOUNCE_COOLDOWN = 0.35
/** Brief peak pulse hold (s) before rapid fade back to completely invisible. */
export const SHIELD_HOLD_BOUNCE = 0.22
export const SHIELD_HOLD_LASER = 0.20

/** Moderated maximum rebound speeds (m/s) and playful spin (rad/s) for clean, non-violent bounce. */
export const SHIELD_MAX_OUT_SPEED = 12.5
export const SHIELD_MAX_UP_SPEED = 4.8
export const SHIELD_MAX_SPIN = 2.2

export interface ShieldActor {
  /** World centre of the tight protective shell (mid-torso of the animal). */
  x: number
  y: number
  z: number
  /** Tight horizontal contact radius (m), just beyond the animal's physical silhouette. */
  radius: number
  /** Also test the incoming vehicle's path to the next contact check, in seconds. */
  sweepSeconds?: number
  /** Keep collision response but omit the flash and sound during friendly contact. */
  suppressPulse?: boolean
  /**
   * True when the animal is currently protected by its own natural defensive state
   * (for example, a burrowed crab or a swimming beaver already safely underwater).
   * When true, the planetary force field stands down.
   */
  naturalEscape: boolean
}

export interface ShieldBounce {
  vehicleId: number
  vx: number
  vy: number
  vz: number
  wx: number
  wy: number
  wz: number
  /** Outward unit direction in world space where the physical impact landed. */
  hitX: number
  hitY: number
  hitZ: number
  /** Visual and audio pulse intensity, scaled smoothly with incoming speed / danger (0.35 to 1.25). */
  strength: number
  /** True for an active bouncy deflection at speed, false for a gentle low-speed cushion touch. */
  comical: boolean
}

export interface CreatureShieldState {
  /** Local simulation time of the previous vehicle check. */
  checkedAt?: number
  /** World seconds until which the brief impact pulse holds before rapid fade-out. */
  activeUntil: number
  /** World seconds of the most recent physical contact or laser hit. */
  impactTime: number
  /** World-space outward unit direction of the most recent physical contact or laser hit. */
  impactX: number
  impactY: number
  impactZ: number
  /** Intensity of the most recent impact pulse (0 to 1.3). */
  impactStrength: number
  /** Incremented on every new physical contact or laser hit so visuals fire one crisp pulse. */
  pulseSeq: number
  /** True when the most recent pulse should emit the elastic Zorb pulse sound. */
  pulseSound: boolean
  /** Last bounce timestamp per vehicle id, enforcing SHIELD_BOUNCE_COOLDOWN. */
  readonly cooldowns: Map<number, number>
}

export function createCreatureShieldState(): CreatureShieldState {
  return {
    activeUntil: -Infinity,
    impactTime: -Infinity,
    impactX: 0,
    impactY: 1,
    impactZ: 0,
    impactStrength: 0,
    pulseSeq: 0,
    pulseSound: false,
    cooldowns: new Map(),
  }
}

export function createShieldBounce(): ShieldBounce {
  return {
    vehicleId: 0,
    vx: 0, vy: 0, vz: 0,
    wx: 0, wy: 0, wz: 0,
    hitX: 0, hitY: 1, hitZ: 0,
    strength: 0,
    comical: false,
  }
}

const clamp = (v: number, lo: number, hi: number): number => v < lo ? lo : v > hi ? hi : v

// The vehicle faces -Z at zero heading. Project the direction to the animal
// onto its side and length, using the same axes at the swept point.
function reachAt(x: number, z: number, beam: number, nose: number, tail: number, fallback: number): number {
  const square = x * x + z * z
  if (!beam || !square) return fallback
  const inv = 1 / Math.sqrt(square)
  return vehicleReach(beam, nose, tail, Math.abs(x) * inv, z * inv)
}

/**
 * Check all nearby vehicles against one animal's tight physical Zorb shell.
 *
 * Slow vehicles in camp have already been checked against their hull.
 * When physical contact occurs, scales repulsion
 * smoothly with incoming closing speed (kinetic danger) and writes the bounded rebound into `out`.
 */
export function stepCreatureShield(
  state: CreatureShieldState,
  actor: ShieldActor,
  vehicles: readonly WorldPerson[],
  now: number,
  bounceScale: number,
  out: ShieldBounce,
  fallbackSpeed?: (id: number) => number,
  sharedCooldowns?: Map<number, number>,
  wrapSize = 0,
  // Only for a list already filtered by actual hull contact in a tight space.
  hullCooldown?: number,
): boolean {
  if (actor.naturalEscape || !Number.isFinite(now) || !Number.isFinite(actor.x + actor.y + actor.z + actor.radius) || !(actor.radius >= 0)) return false
  const scale = Number.isFinite(bounceScale) ? clamp(bounceScale, 0.4, 2.0) : 1.0
  const cooldowns = sharedCooldowns ?? state.cooldowns
  const hasWrap = wrapSize > 0 && Number.isFinite(wrapSize)
  // A 30 Hz picture can span two physics steps. Cover both, but never turn
  // a long pause into a bounce several metres from the animal.
  const elapsed = now - (state.checkedAt ?? now)
  state.checkedAt = now
  const slowFrame = elapsed > FIXED_DT + 1e-6

  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i]
    if (!Number.isFinite(v.x + v.y + v.z)) continue
    const dy = v.y - actor.y
    if (Math.abs(dy) > actor.radius + 1.8) continue

    const dx = hasWrap ? wrapDelta(actor.x, v.x, wrapSize) : v.x - actor.x
    const dz = hasWrap ? wrapDelta(actor.z, v.z, wrapSize) : v.z - actor.z
    const distSq = dx * dx + dz * dz
    const vRad = Number.isFinite(v.radius) && (v.radius as number) > 0.4
      ? (v.radius as number)
      : SHIELD_DEFAULT_VEHICLE_RADIUS
    const box = !!(v.beam && v.beam > 0 && v.long && v.long > 0 &&
      Number.isFinite(v.beam + v.long) && Number.isFinite(v.heading))
    const beam = box ? v.beam! : 0, long = box ? v.long! : 0
    const onHull = hullCooldown !== undefined && !!v.chassis
    const hasVel = Number.isFinite(v.vx) && Number.isFinite(v.vz)
    const vx = hasVel ? (v.vx as number) : 0
    const vy = Number.isFinite(v.vy) ? (v.vy as number) : 0
    const vz = hasVel ? (v.vz as number) : 0
    const nose = v.nose ?? long, tail = v.tail ?? long
    // At full frame rate only a wide bow or a walker needs advance notice.
    const sweep = box && slowFrame ? 2 * FIXED_DT
      : actor.sweepSeconds ?? (box && extendsBeyondBuggy(beam, nose, tail) ? FIXED_DT : 0)
    // Reject distant pairs before paying for the rotation.
    const limit = actor.radius + vRad + beam + long + sweep * (Math.abs(vx) + Math.abs(vz))
    if (!onHull && distSq > limit * limit) continue
    const c = box ? Math.cos(v.heading!) : 1, s = box ? Math.sin(v.heading!) : 0
    const x = dx * c - dz * s, z = dx * s + dz * c
    const reach = reachAt(x, z, beam, nose, tail, vRad)
    let contact = distSq <= (actor.radius + reach) ** 2
    if (!contact && sweep > 0) {
      const toward = -(dx * vx + dz * vz)
      if (toward > 0) {
        const t = Math.min(sweep, toward / (vx * vx + vz * vz))
        const sx = x + t * (vx * c - vz * s), sz = z + t * (vx * s + vz * c)
        contact = sx * sx + sz * sz <= (actor.radius + reachAt(sx, sz, beam, nose, tail, vRad)) ** 2
      }
    }
    if (!contact && !onHull) continue
    const velSpeed = Math.hypot(vx, vz)
    const speed = hasVel ? velSpeed : (fallbackSpeed?.(v.id) ?? 0)
    const cushion = onHull && speed < SHIELD_FAST_SPEED
    if (!contact && !cushion) continue

    const dist = Math.sqrt(distSq)
    // Outward unit horizontal normal from animal toward vehicle.
    let nx: number, nz: number
    if (dist > 1e-3) {
      nx = dx / dist
      nz = dz / dist
    } else if (velSpeed > 1e-3) {
      nx = -vx / velSpeed
      nz = -vz / velSpeed
    } else {
      nx = 1
      nz = 0
    }
    const closing = hasVel ? -(nx * vx + nz * vz) : speed

    // Only repel if moving into the shell or already physically overlapping inside the core.
    // A walker can close the gap to a braked vehicle even with no input.
    if (closing <= 0.08 && dist > actor.radius + reach * .72 && !(cushion && speed <= .08)) continue

    const last = cooldowns.get(v.id) ?? -Infinity
    if (now - last < (cushion ? hullCooldown : SHIELD_BOUNCE_COOLDOWN)) continue
    cooldowns.set(v.id, now)

    const posClosing = Math.max(0, closing)
    // Danger scales smoothly from 0 (gentle touch) to 1 (high-speed ram >= 14 m/s).
    const danger = clamp(posClosing / 14, 0, 1)
    const active = posClosing >= SHIELD_FAST_SPEED || speed >= SHIELD_FAST_SPEED

    // Preserve tangential glide so glancing brushes slide off the curved shell smoothly.
    const vn = vx * nx + vz * nz
    const tx = vx - vn * nx
    const tz = vz - vn * nz

    const outSpeed = clamp((2.4 + posClosing * 0.68) * scale, 2.0, SHIELD_MAX_OUT_SPEED)
    const upSpeed = clamp((0.45 + posClosing * 0.25) * Math.sqrt(scale), 0.35, SHIELD_MAX_UP_SPEED)
    let outVx = nx * outSpeed + tx * 0.78
    let outVz = nz * outSpeed + tz * 0.78
    const hMag = Math.hypot(outVx, outVz)
    if (hMag > SHIELD_MAX_OUT_SPEED) {
      const k = SHIELD_MAX_OUT_SPEED / hMag
      outVx *= k
      outVz *= k
    }
    const outVy = clamp(Math.max(vy, upSpeed), 0, SHIELD_MAX_UP_SPEED)

    // Subtle, moderated playful spin proportional to danger; zero spin on gentle slow touches.
    const cross = dx * vz - dz * vx
    const sideSign = cross >= 0 ? 1 : -1
    const wy = active ? sideSign * clamp(danger * 1.65 * scale, 0.25, SHIELD_MAX_SPIN) : 0
    const pitchKick = active ? clamp(danger * 0.8 * scale, 0, 1.1) : 0
    const wx = -nz * pitchKick
    const wz = nx * pitchKick

    const ny = clamp(dy / Math.max(0.6, actor.radius + 0.5), -0.35, 0.5)
    const inv = 1 / Math.hypot(nx, ny, nz)
    const hitX = nx * inv, hitY = ny * inv, hitZ = nz * inv
    const strength = clamp(0.42 + danger * 0.83, 0.42, 1.25)

    out.vehicleId = v.id
    out.vx = outVx; out.vy = outVy; out.vz = outVz
    out.wx = wx; out.wy = wy; out.wz = wz
    out.hitX = hitX; out.hitY = hitY; out.hitZ = hitZ
    out.strength = strength
    out.comical = active

    // Keep one flash and sound for a sustained contact even when the
    // chassis needs another physical correction before the pulse fades.
    if (actor.suppressPulse || (cushion && now - state.impactTime < SHIELD_BOUNCE_COOLDOWN)) return true
    state.activeUntil = Math.max(state.activeUntil, now + SHIELD_HOLD_BOUNCE)
    state.impactTime = now
    state.impactX = hitX; state.impactY = hitY; state.impactZ = hitZ
    state.impactStrength = strength
    state.pulseSeq++
    state.pulseSound = true
    return true
  }

  return false
}

/**
 * Absorb an intentional gear shot landing on a protected animal's tight shell.
 * Fires a crisp, localized Zorb energy pulse at the exact impact spot and fades rapidly.
 */
export function absorbCreatureShieldLaser(
  state: CreatureShieldState,
  actor: ShieldActor,
  shotX: number,
  shotY: number,
  shotZ: number,
  shotRadius: number,
  now: number,
  wrapSize = 0,
): boolean {
  if (actor.naturalEscape || !Number.isFinite(actor.x + actor.y + actor.z + actor.radius) || !(actor.radius >= 0) || !Number.isFinite(shotX + shotY + shotZ + shotRadius + now)) return false
  const hasWrap = wrapSize > 0 && Number.isFinite(wrapSize)
  const dx = hasWrap ? wrapDelta(actor.x, shotX, wrapSize) : shotX - actor.x
  const dy = shotY - actor.y
  const dz = hasWrap ? wrapDelta(actor.z, shotZ, wrapSize) : shotZ - actor.z
  const reach = actor.radius + Math.max(0, shotRadius) * 0.55 + 0.25
  if (dx * dx + dy * dy + dz * dz > reach * reach) return false
  if (actor.suppressPulse) return true

  const len = Math.hypot(dx, dy, dz)
  const hitX = len > 1e-3 ? dx / len : 0
  const hitY = len > 1e-3 ? dy / len : 1
  const hitZ = len > 1e-3 ? dz / len : 0

  state.activeUntil = Math.max(state.activeUntil, now + SHIELD_HOLD_LASER)
  state.impactTime = now
  state.impactX = hitX
  state.impactY = hitY
  state.impactZ = hitZ
  state.impactStrength = 1.05
  state.pulseSeq++
  state.pulseSound = true
  return true
}

/** Minimum seconds between consecutive in-flight laser bolt pulses on the same animal. */
const SHIELD_SHOT_COOLDOWN = 0.14
/** A bolt goes on by whole physics steps (core/physics.ts FIXED_DT), and is looked for over as many as can have passed since the last picture: over less, it would skip an animal. */
const SHOT_STEP = FIXED_DT

/**
 * Intercept a live in-flight gear bolt whose last-frame segment intersects the animal's tight
 * protective shell, lighting up the exact entry spot facing the shooter.
 */
export function absorbCreatureShieldShot(
  state: CreatureShieldState,
  actor: ShieldActor,
  x: number, y: number, z: number,
  vx: number, vy: number, vz: number,
  dt: number,
  now: number,
  wrapSize = 0,
): boolean {
  if (actor.naturalEscape || !Number.isFinite(actor.x + actor.y + actor.z + actor.radius) || !(actor.radius >= 0) || !Number.isFinite(x + y + z + vx + vy + vz + dt + now)) return false
  if (now - state.impactTime < SHIELD_SHOT_COOLDOWN) return false
  const hasWrap = wrapSize > 0 && Number.isFinite(wrapSize)
  const ux = hasWrap ? actor.x + wrapDelta(actor.x, x, wrapSize) : x
  const uz = hasWrap ? actor.z + wrapDelta(actor.z, z, wrapSize) : z
  const step = Math.max(1, Math.ceil(Math.min(dt, 0.05) / SHOT_STEP - 1e-6)) * SHOT_STEP
  const sx = vx * step, sy = vy * step, sz = vz * step
  const p0x = ux - sx, p0y = y - sy, p0z = uz - sz
  const lenSq = sx * sx + sy * sy + sz * sz
  let t = 1
  if (lenSq > 1e-6) {
    t = clamp(((actor.x - p0x) * sx + (actor.y - p0y) * sy + (actor.z - p0z) * sz) / lenSq, 0, 1)
  }
  const cx = p0x + sx * t - actor.x
  const cy = p0y + sy * t - actor.y
  const cz = p0z + sz * t - actor.z
  const reach = actor.radius + 0.35
  const dSq = cx * cx + cy * cy + cz * cz
  if (dSq > reach * reach) return false
  if (actor.suppressPulse) return true

  // Point the luminous impact spot at the entry point on the tight shell facing the shooter.
  let ex = cx, ey = cy, ez = cz
  const vLen = Math.hypot(vx, vy, vz)
  if (vLen > 1e-3) {
    const back = Math.sqrt(Math.max(0, reach * reach - dSq))
    ex -= (vx / vLen) * back
    ey -= (vy / vLen) * back
    ez -= (vz / vLen) * back
  }
  const eLen = Math.hypot(ex, ey, ez)
  const hitX = eLen > 1e-3 ? ex / eLen : 0
  const hitY = eLen > 1e-3 ? ey / eLen : 1
  const hitZ = eLen > 1e-3 ? ez / eLen : 0

  state.activeUntil = Math.max(state.activeUntil, now + SHIELD_HOLD_LASER)
  state.impactTime = now
  state.impactX = hitX
  state.impactY = hitY
  state.impactZ = hitZ
  state.impactStrength = 1.12
  state.pulseSeq++
  state.pulseSound = true
  return true
}
