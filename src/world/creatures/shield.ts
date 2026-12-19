/**
 * Automatic planetary defensive force field for wildlife without a fast natural escape
 * (deer, cottontails, chipmunk, bank beaver, and any swimming animal caught on the surface
 * before its dive completes). Contrast beach space crabs (`SpaceCrabs.ts`), which burrow in
 * under a fifth of a second and therefore never need a field.
 *
 * Pure physics and state logic: no renderer or Rapier imports, zero per-frame allocations in
 * the hot path, and strictly bounded finite outputs so nothing can ever produce a non-finite
 * vehicle velocity or fling a player out of the world.
 *
 * Design principles:
 * - Fast, reckless approaches (`speed >= SHIELD_FAST_SPEED`) trigger a predictive early bloom
 *   of the Zorb-style force field right before arrival and deflect the vehicle away in a
 *   comically bouncy elastic rebound (outward reflection + playful upward hop + gentle spin).
 * - Slow, gentle approaches (`speed < SHIELD_FAST_SPEED`) never trigger the early shield or
 *   big bounce, rewarding calm exploration and curious wildlife visits (`VISIT_KEEPS = 3.2 m`).
 *   Only if a slow vehicle keeps creeping directly onto an animal does a soft safety cushion
 *   gently nudge it back so no creature can ever be squashed.
 * - Intentional weapon shots (`DISTURBANCE_LASER`) near a shielded animal briefly shimmer the
 *   planetary force field and absorb the shot while the animal inside stays completely calm.
 */
import type { WorldPerson } from '../people'

/** Horizontal speed (m/s) above which an approaching vehicle triggers predictive shields and comical bounces. */
export const SHIELD_FAST_SPEED = 4.0
/** Seconds of trajectory lookahead so a fast vehicle sees the planetary bubble snap open just before impact. */
export const SHIELD_LOOKAHEAD_S = 0.65
/** Fallback horizontal clearance radius (m) when a vehicle record does not declare one. */
export const SHIELD_DEFAULT_VEHICLE_RADIUS = 2.1
/** Extra radial pad (m) on fast-contact deflection so the vehicle bounces cleanly off the outer shell. */
export const SHIELD_CONTACT_PAD = 0.35
/** Fraction of vehicle radius for the inner slow-creep safety cushion (stays well inside VISIT_KEEPS = 3.2 m). */
export const SHIELD_GENTLE_CUSHION_SHARE = 0.68
/** Minimum seconds between consecutive deflections of the same vehicle by the same animal. */
export const SHIELD_BOUNCE_COOLDOWN = 0.4
/** Seconds the Zorb bubble holds after a vehicle bounce, a laser absorb, or a fast near-miss warning. */
export const SHIELD_HOLD_BOUNCE = 1.85
export const SHIELD_HOLD_LASER = 1.35
export const SHIELD_HOLD_WARN = 0.45

/** Maximum horizontal and vertical rebound speeds (m/s) and angular spin (rad/s) for invariant safety. */
export const SHIELD_MAX_OUT_SPEED = 28
export const SHIELD_MAX_UP_SPEED = 12.5
export const SHIELD_MAX_SPIN = 4.5

export interface ShieldActor {
  /** World centre of the protective sphere (typically mid-torso above the animal's feet). */
  x: number
  y: number
  z: number
  /** Radius of the protective Zorb sphere around the animal (m). */
  radius: number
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
  /** Outward unit direction on the shield sphere where the impact landed. */
  hitX: number
  hitY: number
  hitZ: number
  /** Visual and audio impact intensity (about 0.4 for a soft cushion nudge, 0.8 to 1.4 for a comical boing). */
  strength: number
  /** True for a fast-vehicle comical boing, false for a soft slow-creep cushion nudge. */
  comical: boolean
}

export interface CreatureShieldState {
  /** World seconds until which the planetary force field remains visible. */
  activeUntil: number
  /** Last time this shield took a physical bounce or laser absorption, for visual flares. */
  impactTime: number
  /** Outward unit direction of the most recent impact or warning. */
  impactX: number
  impactY: number
  impactZ: number
  /** Intensity of the most recent impact flare (0 to 1.5). */
  impactStrength: number
  /** Incremented on every new physical bounce or laser hit so visuals can trigger a crisp pulse once. */
  pulseSeq: number
  /** True when the most recent pulse should emit the elastic Zorb boing sound. */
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

/**
 * Check all nearby vehicles against one animal's protective envelope.
 *
 * Updates `state` in place (predictive pre-pop on fast oncoming courses, and bounce flare on
 * contact). When a vehicle should be deflected right now, writes the bounded elastic rebound
 * into `out` and returns `true`; otherwise returns `false`.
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
): boolean {
  if (actor.naturalEscape || !Number.isFinite(now)) return false
  const scale = Number.isFinite(bounceScale) ? clamp(bounceScale, 0.4, 2.0) : 1.0
  const cooldowns = sharedCooldowns ?? state.cooldowns
  let bounced = false

  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i]
    if (!Number.isFinite(v.x + v.y + v.z)) continue
    const dy = v.y - actor.y
    if (Math.abs(dy) > actor.radius + 2.8) continue

    const dx = v.x - actor.x
    const dz = v.z - actor.z
    const distSq = dx * dx + dz * dz
    const vRad = Number.isFinite(v.radius) && (v.radius as number) > 0.4
      ? (v.radius as number)
      : SHIELD_DEFAULT_VEHICLE_RADIUS
    const reach = actor.radius + vRad

    const hasVel = Number.isFinite(v.vx) && Number.isFinite(v.vz)
    const vx = hasVel ? (v.vx as number) : 0
    const vy = Number.isFinite(v.vy) ? (v.vy as number) : 0
    const vz = hasVel ? (v.vz as number) : 0
    const velSpeed = Math.hypot(vx, vz)
    const speed = hasVel ? velSpeed : (fallbackSpeed?.(v.id) ?? 0)

    // Quick rejection well beyond lookahead reach.
    const maxCheck = reach + SHIELD_CONTACT_PAD + 1.0 + speed * SHIELD_LOOKAHEAD_S
    if (distSq > maxCheck * maxCheck) continue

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

    // 1. Fast vehicle: predictive pre-pop so the planetary shield blooms right before impact.
    if (speed >= SHIELD_FAST_SPEED) {
      let imminent = dist <= reach + SHIELD_CONTACT_PAD + 0.9
      if (!imminent && velSpeed >= SHIELD_FAST_SPEED) {
        const tStar = clamp(-(dx * vx + dz * vz) / (velSpeed * velSpeed), 0, SHIELD_LOOKAHEAD_S)
        if (tStar > 0) {
          const px = dx + vx * tStar
          const pz = dz + vz * tStar
          const warnReach = reach + 0.95
          if (px * px + pz * pz <= warnReach * warnReach) imminent = true
        }
      }
      if (imminent) {
        state.activeUntil = Math.max(state.activeUntil, now + SHIELD_HOLD_WARN)
        if (now - state.impactTime > 0.25) {
          const inv = 1 / Math.hypot(nx, 0.2, nz)
          state.impactX = nx * inv
          state.impactY = 0.2 * inv
          state.impactZ = nz * inv
        }
      }

      // Fast contact: comically bouncy elastic deflection!
      const fastContact = reach + SHIELD_CONTACT_PAD
      if (!bounced && dist <= fastContact && (closing > 1.0 || dist <= reach * 0.9)) {
        const last = cooldowns.get(v.id) ?? -Infinity
        if (now - last >= SHIELD_BOUNCE_COOLDOWN) {
          cooldowns.set(v.id, now)
          // Preserve damped tangential glide so glancing hits ricochet playfully sideways.
          const vn = vx * nx + vz * nz
          const tx = vx - vn * nx
          const tz = vz - vn * nz
          const posClosing = Math.max(0, closing)
          const outSpeed = clamp(Math.max(11.5, posClosing * 1.45 + 5.5) * scale, 7.5, SHIELD_MAX_OUT_SPEED)
          const upSpeed = clamp((6.2 + 0.22 * posClosing) * Math.sqrt(scale), 4.0, SHIELD_MAX_UP_SPEED)
          let outVx = nx * outSpeed + tx * 0.65
          let outVz = nz * outSpeed + tz * 0.65
          const hMag = Math.hypot(outVx, outVz)
          if (hMag > SHIELD_MAX_OUT_SPEED) {
            const k = SHIELD_MAX_OUT_SPEED / hMag
            outVx *= k
            outVz *= k
          }
          const outVy = clamp(Math.max(vy, upSpeed), 0, SHIELD_MAX_UP_SPEED)

          // Playful comic spin: yaw away from the glancing side plus a nose-popping tumble kick.
          const cross = dx * vz - dz * vx
          const sideSign = cross >= 0 ? 1 : -1
          const wy = sideSign * clamp((2.3 + 0.1 * posClosing) * scale, 1.4, SHIELD_MAX_SPIN)
          const pitchKick = clamp(1.5 * scale, 0.8, 2.6)
          // Axis perpendicular to outward normal so the nose tips up and back comically.
          const wx = -nz * pitchKick
          const wz = nx * pitchKick

          const ny = clamp(dy / Math.max(1, actor.radius + 1), -0.35, 0.55)
          const inv = 1 / Math.hypot(nx, ny, nz)
          const hitX = nx * inv, hitY = ny * inv, hitZ = nz * inv
          const strength = clamp(0.8 + posClosing * 0.04, 0.8, 1.45)

          out.vehicleId = v.id
          out.vx = outVx; out.vy = outVy; out.vz = outVz
          out.wx = wx; out.wy = wy; out.wz = wz
          out.hitX = hitX; out.hitY = hitY; out.hitZ = hitZ
          out.strength = strength
          out.comical = true

          state.activeUntil = Math.max(state.activeUntil, now + SHIELD_HOLD_BOUNCE)
          state.impactTime = now
          state.impactX = hitX; state.impactY = hitY; state.impactZ = hitZ
          state.impactStrength = strength
          state.pulseSeq++
          state.pulseSound = true
          bounced = true
        }
      }
      continue
    }

    // 2. Slow, gentle vehicle: NEVER pop a shield at visit/watching distance.
    // Only engage a soft safety cushion if the vehicle physically creeps right onto the animal.
    const cushionReach = actor.radius + vRad * SHIELD_GENTLE_CUSHION_SHARE
    if (!bounced && dist <= cushionReach && (closing > 0.15 || dist <= actor.radius + vRad * 0.52)) {
      const last = cooldowns.get(v.id) ?? -Infinity
      if (now - last >= SHIELD_BOUNCE_COOLDOWN) {
        cooldowns.set(v.id, now)
        const outSpeed = clamp(4.4 * Math.sqrt(scale), 3.0, 7.0)
        const upSpeed = clamp(1.6 * Math.sqrt(scale), 1.0, 3.0)
        const cross = dx * vz - dz * vx
        const sideSign = cross >= 0 ? 1 : -1
        const ny = clamp(dy / Math.max(1, actor.radius + 1), -0.25, 0.45)
        const inv = 1 / Math.hypot(nx, ny, nz)
        const hitX = nx * inv, hitY = ny * inv, hitZ = nz * inv

        out.vehicleId = v.id
        out.vx = nx * outSpeed
        out.vy = clamp(Math.max(vy, upSpeed), 0, 4.0)
        out.vz = nz * outSpeed
        out.wx = 0
        out.wy = sideSign * 0.4
        out.wz = 0
        out.hitX = hitX; out.hitY = hitY; out.hitZ = hitZ
        out.strength = 0.45
        out.comical = false

        state.activeUntil = Math.max(state.activeUntil, now + 0.95)
        state.impactTime = now
        state.impactX = hitX; state.impactY = hitY; state.impactZ = hitZ
        state.impactStrength = 0.45
        state.pulseSeq++
        state.pulseSound = true
        bounced = true
      }
    }
  }

  return bounced
}

/**
 * Quietly absorb an intentional weapon shot landing on or beside a protected animal.
 * Triggers a temporary planetary Zorb shimmer aimed at the shot without disturbing the animal.
 */
export function absorbCreatureShieldLaser(
  state: CreatureShieldState,
  actor: ShieldActor,
  shotX: number,
  shotY: number,
  shotZ: number,
  shotRadius: number,
  now: number,
): boolean {
  if (actor.naturalEscape || !Number.isFinite(shotX + shotY + shotZ + shotRadius + now)) return false
  const dx = shotX - actor.x
  const dy = shotY - actor.y
  const dz = shotZ - actor.z
  const reach = actor.radius + Math.max(0, shotRadius) + 0.65
  if (dx * dx + dy * dy + dz * dz > reach * reach) return false

  const len = Math.hypot(dx, dy, dz)
  const hitX = len > 1e-3 ? dx / len : 0
  const hitY = len > 1e-3 ? dy / len : 1
  const hitZ = len > 1e-3 ? dz / len : 0

  state.activeUntil = Math.max(state.activeUntil, now + SHIELD_HOLD_LASER)
  state.impactTime = now
  state.impactX = hitX
  state.impactY = hitY
  state.impactZ = hitZ
  state.impactStrength = 0.95
  state.pulseSeq++
  state.pulseSound = true
  return true
}
