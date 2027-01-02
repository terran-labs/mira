/** The flight path is a velocity vector in moving air. As in the Buggy's
 * Glide model, rotate it before applying gravity along the new path. The
 * stick can turn energy into height or speed but cannot supply energy. */
export const FLIGHT = {
  gravityShare: .6,
  lift: .32, // radians per second per m/s
  maxLoad: 5, // g
  stallPitch: -Math.PI / 4,
  climbPitch: .86,
  divePitch: -1.24,
  groundEffect: 3, // m
  flareHeight: 1.6,
  touchdownSink: 1.2, // m/s
  footHandoff: .25,
  boardHandoff: 1.5,
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const smooth = (v: number) => { const x = clamp(v, 0, 1); return x * x * (3 - 2 * x) }
const mix = (a: number, b: number, t: number) => a + t * (b - a)

export interface GliderAeroInput {
  vx: number; vy: number; vz: number
  fx: number; fz: number // horizontal unit heading
  pitch: number // positive dives
  bank: number; maxBank: number // radians, positive right
  gravity: number; clearance: number; updraft: number
  ratio: number; cruise: number; diveSink: number
  landSpeed: number // Infinity for a running board landing
  blend: number
  dt: number
  towing: boolean
}

export const newGliderAeroOut = () => ({
  ax: 0, ay: 0, az: 0, yawRate: 0, pitchRad: 0, flare: 0, stall: 0, skim: 0,
})
export type GliderAeroOut = ReturnType<typeof newGliderAeroOut>

/** Accelerations for one fixed step. Rapier applies gravity afterwards. */
export function gliderAero(q: GliderAeroInput, out: GliderAeroOut): GliderAeroOut {
  out.ax = out.ay = out.az = out.yawRate = out.pitchRad = out.flare = out.stall = out.skim = 0
  const { dt, gravity: g, vx, vz } = q
  const sum = vx + q.vy + vz + q.fx + q.fz + q.pitch + q.bank + q.maxBank + g + q.clearance
    + q.updraft + q.ratio + q.cruise + q.diveSink + q.blend + dt
  if (!Number.isFinite(sum) || !(dt > 0 && dt <= .1 && g > 0 && q.ratio > 0 && q.cruise > 0 && q.blend > 0)) return out
  const scale = Math.sqrt(g / 9.81)
  const vy = q.vy - q.updraft
  const speed = Math.hypot(vx, vy, vz)
  const horizontal = Math.hypot(vx, vz)
  const cruise = q.cruise * scale
  const trim = -Math.atan(1 / q.ratio)
  const pitch = clamp(q.pitch, -1, 1)
  const bank = clamp(q.bank / Math.max(.05, q.maxBank), -1, 1)
  const blend = Math.min(1, q.blend)
  const path = Math.atan2(vy, horizontal)
  // Use airspeed along the path, so a steep dive restores authority even
  // before the horizontal component has recovered. Stall blends out gently.
  const stall = 1 - smooth((speed / cruise - .55) / .65)
  const dive = Math.max(FLIGHT.divePitch, -Math.atan2(q.diveSink, .45 * q.cruise))
  const command = mix(trim, pitch > 0 ? Math.min(trim, dive) : FLIGHT.climbPitch, Math.abs(pitch))
  const nose = q.towing ? Math.max(.55, command) : mix(command, Math.min(command, FLIGHT.stallPitch), stall)
  const skim = 1 - smooth(q.clearance / FLIGHT.groundEffect)
  const board = !Number.isFinite(q.landSpeed)
  const gap = Math.max(0, q.clearance - (board ? FLIGHT.boardHandoff : FLIGHT.footHandoff))
  const touchdown = FLIGHT.touchdownSink * scale
  // Round out along a braking curve. Ignore the landing envelope on launch.
  const safeSink = Math.sqrt(touchdown ** 2 + 2 * g * gap)
  const flare = q.towing ? 0 : 1 - smooth(gap / (FLIGHT.flareHeight + (Math.min(0, q.vy) ** 2) / g))
  const slope = Math.max(nose, q.towing ? -Math.PI / 2 : -Math.asin(Math.min(1, (safeSink + q.updraft) / Math.max(.01, speed))))
  const turnRate = Math.min(FLIGHT.lift * speed, FLIGHT.maxLoad * g / Math.max(1, speed))
  const arc = turnRate * dt
  const elevation = path + clamp(slope - path, -arc, arc)
  // Spend the remaining lift on yaw. The rider rolls into the turn and
  // the velocity follows the nose without a lateral velocity assignment.
  const side = Math.sqrt(Math.max(0, arc ** 2 - (elevation - path) ** 2))
  const heading = Math.atan2(q.fx, -q.fz)
  const bearing = horizontal > .001 ? Math.atan2(vx, -vz) : heading
  const error = heading - bearing
  const yawRate = bank * turnRate
  const next = bearing + clamp(Math.atan2(Math.sin(error), Math.cos(error)) + yawRate * dt, -side, side)

  // Match the hands-off descent at trim. Streamlining the wing cuts drag
  // in dives and climbs. Ground effect reduces it further, never below zero.
  const ratioSq = (speed * Math.cos(trim) / cruise) ** 2
  // Quadratic up to the load limit. Saturating below cruise would brake
  // the initial drop too early and let excess speed linger on low-g worlds.
  const resistance = Math.min(2, ratioSq)
  const clean = mix(1, .16, Math.abs(pitch))
  const drag = -Math.sin(trim) * resistance * clean * (1 - .72 * skim) * (1 + .16 * bank ** 2)
  let airspeed = Math.max(0, speed - FLIGHT.gravityShare * g * (Math.sin(elevation) + drag) * dt)
  if (!board && !q.towing && q.vy < 0) airspeed -= Math.min(Math.max(0, airspeed - q.landSpeed), flare * 2 * g * dt)
  const planar = Math.cos(elevation) * airspeed
  const dy = Math.sin(elevation) * airspeed - vy
  const control = blend * smooth(speed / scale)
  out.ax = (Math.sin(next) * planar - vx) * control / dt
  out.az = (-Math.cos(next) * planar - vz) * control / dt
  out.ay = (g + dy / dt) * control
  out.yawRate = -yawRate * blend
  out.pitchRad = .58 * slope + .23 * flare
  out.flare = flare
  out.skim = skim
  out.stall = stall
  return out
}
