/**
 * Tractor beam study (lab only): two ways a beam could lift a vehicle, side by side, so the
 * owner can choose from something seen. It runs on a stand-in rigid body here; nothing in
 * src/vehicles or the game's physics is touched.
 *
 * The owner's idea (11 December 2026): "occasionally using tractor beams to freeze the player
 * and slightly lift them off the ground for a few seconds". The standing principle of
 * 18 November 2026 says nothing but physics moves a player for where they drove; the player's
 * own controls and in-fiction help by physics (a bot's tow cord, the grapple) are allowed.
 *
 *  (a) 'force': a real force. The beam pushes up with a pull of `strength` times the body's
 *      weight at its axis, falling to nothing at its edge, damped towards `lift` metres above
 *      the ground, with a weak pull towards its axis. The body keeps its momentum and its air
 *      control: steer hard and it slides out of the beam's edge and drops; leave it and it
 *      floats until the beam lets go. A body too heavy for the beam never leaves the ground.
 *      This reads as physics, like the tow cord.
 *  (b) 'hold': a full hold. Inside the beam the body is frozen in place, eased up to `lift`
 *      and the controls do nothing for `seconds`; then it is released and falls. This takes
 *      the controls away: new ground under the principle, and the owner's decision.
 */
import { wrapDelta } from '../../../../shared/wrap'

export type BeamVariant = 'force' | 'hold'

export interface Beam {
  /** Beam axis on the ground, flat metres. */
  x: number; z: number
  /** Radius at the ground. */
  radius: number
  /** Metres above the ground the beam holds a body at. */
  lift: number
  /** Upward pull at the axis, in multiples of the body's weight (force variant). */
  strength: number
  /** World time the beam switches on, and how long it holds. */
  start: number
  seconds: number
}

export interface Body {
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  /** Kilograms, and the ride height its centre sits at when resting on the ground. */
  mass: number
  ride: number
  /** Yaw, radians, and a little pitch and roll the beam's lift sets swinging. */
  yaw: number; pitch: number; roll: number
  /** Whether the controls act this step (false while a hold has the body). */
  controlled: boolean
}

export interface DriveInput {
  /** -1..1 forward along the body's heading. */
  throttle: number
  /** -1..1 left to right. */
  steer: number
}

export const GRAVITY = 9.81
/** Drive force per kilogram on the ground (m/s^2 at full throttle), and in the air (air control). */
const GROUND_ACCEL = 6
const AIR_ACCEL = 3.2
const GROUND_DRAG = 1.6
const AIR_DRAG = 0.25
const SUBSTEP = 1 / 120

export function makeBody(x = 0, z = 0, mass = 1200, ride = 0.6): Body {
  return { x, y: ride, z, vx: 0, vy: 0, vz: 0, mass, ride, yaw: 0, pitch: 0, roll: 0, controlled: true }
}

/** 0..1 how much the beam is on at time t: eases in and out over half a second. */
export function beamLevel(b: Beam, t: number): number {
  const s = t - b.start
  if (!(s > 0) || s >= b.seconds) return 0
  const ramp = Math.min(0.5, b.seconds / 2)
  return Math.min(1, s / ramp, (b.seconds - s) / ramp)
}

/** 0..1 how far inside the beam a point is: 1 on the axis, 0 at the edge and beyond. */
export function beamCover(b: Beam, x: number, z: number, wrapSize = 0): number {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(b.x) || !Number.isFinite(b.z) || !Number.isFinite(b.radius)) return 0
  const dx = wrapSize > 0 ? wrapDelta(b.x, x, wrapSize) : x - b.x
  const dz = wrapSize > 0 ? wrapDelta(b.z, z, wrapSize) : z - b.z
  const radius = Math.max(1e-6, b.radius)
  const r = Math.hypot(dx, dz) / radius
  if (!Number.isFinite(r) || r >= 1) return 0
  const k = 1 - r * r
  return k * k
}

/**
 * Advance a body by dt seconds under gravity, ground contact, its drive and the beam.
 * `ground(x, z)` is the ground height. Pure apart from mutating `body`. Never produces a
 * non-finite value from finite input.
 */
export function stepBody(body: Body, beam: Beam | null, variant: BeamVariant, input: DriveInput, t: number, dt: number, ground: (x: number, z: number) => number = () => 0, wrapSize = 0): Body {
  let left = Math.max(0, Math.min(0.5, Number.isFinite(dt) ? dt : 0))
  let now = t
  while (left > 1e-9) {
    const h = Math.min(SUBSTEP, left)
    substep(body, beam, variant, input, now, h, ground, wrapSize)
    left -= h
    now += h
  }
  return body
}

function substep(body: Body, beam: Beam | null, variant: BeamVariant, input: DriveInput, t: number, h: number, ground: (x: number, z: number) => number, wrapSize = 0): void {
  const g = ground(body.x, body.z)
  const rest = g + body.ride
  const onGround = body.y <= rest + 0.02
  const level = beam ? beamLevel(beam, t) : 0
  const cover = beam && level > 0 ? beamCover(beam, body.x, body.z, wrapSize) : 0
  const held = variant === 'hold' && beam !== null && level > 0 && cover > 0.02
  body.controlled = !held
  if (held) {
    // The hold: no momentum, no control. Eased to the lift height on the beam's axis.
    const k = 1 - Math.exp(-h * 2.5)
    const ty = rest + beam!.lift * level
    body.vx = 0; body.vz = 0
    const ny = body.y + (ty - body.y) * k
    body.vy = (ny - body.y) / h
    body.y = ny
    body.pitch *= 1 - k; body.roll *= 1 - k
    return
  }
  let ax = 0, ay = -GRAVITY, az = 0
  const thr = clampUnit(input.throttle), steer = clampUnit(input.steer)
  // Drive: along the heading on the ground; air control in the air (most Mira vehicles have some).
  const accel = onGround ? GROUND_ACCEL : AIR_ACCEL
  const fx = -Math.sin(body.yaw), fz = -Math.cos(body.yaw)
  const rx = Math.cos(body.yaw), rz = -Math.sin(body.yaw)
  ax += fx * thr * accel + (onGround ? 0 : rx * steer * accel * 0.7)
  az += fz * thr * accel + (onGround ? 0 : rz * steer * accel * 0.7)
  if (onGround) body.yaw -= steer * Math.min(1, Math.hypot(body.vx, body.vz) / 4) * 1.4 * h
  if (beam && variant === 'force' && level > 0 && cover > 0) {
    // Up: weight times strength, faded by cover and level, damped towards the lift height.
    const ty = rest + beam.lift
    const want = GRAVITY + 6 * (ty - body.y) - 2.8 * body.vy
    const most = beam.strength * GRAVITY * cover * level
    ay += Math.max(0, Math.min(most, want))
    // A weak pull towards the axis: a body that does nothing drifts in; steering beats it.
    const pullX = wrapSize > 0 ? wrapDelta(body.x, beam.x, wrapSize) : beam.x - body.x
    const pullZ = wrapSize > 0 ? wrapDelta(body.z, beam.z, wrapSize) : beam.z - body.z
    ax += pullX * 0.35 * cover * level
    az += pullZ * 0.35 * cover * level
    // The lift sets a slow gentle swing.
    body.roll += Math.sin(t * 1.3) * 0.02 * h * cover
    body.pitch += Math.cos(t * 1.1) * 0.015 * h * cover
  }
  const drag = onGround ? GROUND_DRAG : AIR_DRAG
  body.vx += (ax - body.vx * drag) * h
  body.vz += (az - body.vz * drag) * h
  body.vy += ay * h
  body.x += body.vx * h
  body.z += body.vz * h
  body.y += body.vy * h
  const g2 = ground(body.x, body.z) + body.ride
  if (body.y < g2) { body.y = g2; if (body.vy < 0) body.vy = 0 }
  if (onGround) { body.pitch *= 1 - Math.min(1, h * 4); body.roll *= 1 - Math.min(1, h * 4) }
  for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'pitch', 'roll'] as const) if (!Number.isFinite(body[k])) body[k] = k === 'y' ? g2 : 0
}

const clampUnit = (v: number) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0)
