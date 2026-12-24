/**
 * Experiment (#880): the hoverboard grinds a base's guard rail.
 *
 * Off unless `rey.railGrind` is on. A rail is the top line of a guard the base builder already
 * makes (world/architecture/meshBuilder.ts, `GuardRail`). When the board comes down onto one while
 * travelling along it, the rail carries it: a spring holds the board over the line and another
 * holds it up, both as capped pushes on the rigid body. Nothing here sets a position or a
 * velocity (AGENTS.md: nothing but physics moves a player). The pushes are capped, so a hard
 * carve, a hop or simply running out of speed takes the rider off again, and the upward push
 * can only push up: a rail never pulls a rider down onto it or sideways from a distance.
 *
 * Plain numbers only, so the test can run the same step the game does.
 */

import type { RailLine } from '../../world/Terrain'
export type { RailLine }

/** How far to the side of the rail the board may be when it lands on it, metres. */
export const GRIND_CAPTURE = 0.7
/** How far to the side a rider can be carried before the rail lets go, metres. */
export const GRIND_HOLD = 1.15
/** The board rides this far above the top of the rail, metres. */
export const GRIND_RIDE = 0.3
/** A rider must be travelling this fast along the rail to catch it, and half this to stay, m/s. */
export const GRIND_MIN_SPEED = 3
/** The sideways push never exceeds this, m/s2. A harder carve than this leaves the rail. */
export const GRIND_SIDE_LIMIT = 26
/** After leaving a rail it cannot catch the rider again for this long, seconds. */
export const GRIND_COOLDOWN = 0.45

export interface GrindState {
  /** The rail being ridden, or null. */
  rail: RailLine | null
  cooldown: number
  /** Seconds the rider has held a hard carve away while on the rail. */
  carve: number
}

export const newGrindState = (): GrindState => ({ rail: null, cooldown: 0, carve: 0 })

export interface GrindStep {
  /** The push for this step, N s. All zero when not on a rail. */
  ix: number; iy: number; iz: number
  /** True while the rail carries the board. */
  active: boolean
  /** True on the step a hop leaves the rail: the caller adds its own ollie. */
  hopped: boolean
  /** Unit direction of travel along the rail, for the rider's stance and for effects. */
  tx: number; tz: number
}

const hit = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0, side: 0 }

/** The point of `rail` nearest (x, y, z) and the rail's direction there, into the shared `hit`. */
export function nearestOnRail(rail: RailLine, x: number, y: number, z: number): typeof hit {
  const p = rail.points, n = p.length / 3
  let best = Infinity
  const last = rail.closed ? n : n - 1
  for (let i = 0; i < last; i++) {
    const a = i * 3, b = ((i + 1) % n) * 3
    const ex = p[b] - p[a], ey = p[b + 1] - p[a + 1], ez = p[b + 2] - p[a + 2]
    const len2 = ex * ex + ey * ey + ez * ez
    if (len2 < 1e-8) continue
    const t = Math.min(1, Math.max(0, ((x - p[a]) * ex + (y - p[a + 1]) * ey + (z - p[a + 2]) * ez) / len2))
    const qx = p[a] + ex * t, qy = p[a + 1] + ey * t, qz = p[a + 2] + ez * t
    // Rank by the distance to the side first: a rider drops onto a rail from above.
    const side2 = (x - qx) ** 2 + (z - qz) ** 2
    const d2 = side2 + (y - qy) ** 2
    if (d2 >= best) continue
    best = d2
    const len = Math.sqrt(len2)
    hit.x = qx; hit.y = qy; hit.z = qz
    hit.tx = ex / len; hit.ty = ey / len; hit.tz = ez / len
    hit.side = Math.sqrt(side2)
  }
  if (best === Infinity) hit.side = Infinity
  return hit
}

export interface GrindInput {
  /** The underside of the board at its centre, world space. */
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  mass: number
  gravity: number
  dt: number
  /** True on the step the rider presses jump. */
  jump: boolean
  /** The rider's carve input, -1 to 1. */
  steer: number
}

const out: GrindStep = { ix: 0, iy: 0, iz: 0, active: false, hopped: false, tx: 0, tz: 0 }

/** One physics step of the grind. Shared scratch result. */
export function stepGrind(state: GrindState, rails: readonly RailLine[], q: GrindInput): GrindStep {
  out.ix = out.iy = out.iz = 0
  out.active = out.hopped = false
  out.tx = out.tz = 0
  if (!Number.isFinite(q.x + q.y + q.z + q.vx + q.vy + q.vz) || !(q.dt > 0)) { state.rail = null; return out }
  if (state.cooldown > 0) {
    state.cooldown = Math.max(0, state.cooldown - q.dt)
    state.rail = null
    return out
  }
  const riding = state.rail !== null && rails.includes(state.rail)
  let rail = riding ? state.rail : null
  if (!rail) {
    // Catch the nearest rail the board is coming down onto.
    let best = GRIND_CAPTURE
    for (const candidate of rails) {
      const h = nearestOnRail(candidate, q.x, q.y, q.z)
      const dy = q.y - h.y
      if (h.side >= best || dy < -0.15 || dy > 0.9) continue
      best = h.side
      rail = candidate
    }
  }
  if (!rail) { state.rail = null; state.carve = 0; return out }
  const h = nearestOnRail(rail, q.x, q.y, q.z)
  const dy = q.y - h.y
  const along = q.vx * h.tx + q.vy * h.ty + q.vz * h.tz
  const leave = (): GrindStep => { state.rail = null; state.carve = 0; state.cooldown = GRIND_COOLDOWN; return out }
  if (!riding) {
    // Only a board travelling along the rail and settling onto it catches. One rising past it does not.
    if (Math.abs(along) < GRIND_MIN_SPEED || q.vy > 1.5) { state.rail = null; return out }
    state.carve = 0
  } else {
    if (q.jump) { out.hopped = true; return leave() }
    if (h.side > GRIND_HOLD || dy < -0.5 || dy > 1.4 || Math.abs(along) < GRIND_MIN_SPEED / 2) return leave()
    // A held hard carve steps off the rail, as leaning off a real one does.
    state.carve = Math.abs(q.steer) > 0.7 ? state.carve + q.dt : 0
    if (state.carve > 0.3) return leave()
  }
  state.rail = rail
  // Sideways: a damped spring toward the line, capped.
  const ex = q.x - h.x, ez = q.z - h.z
  const dot = ex * h.tx + ez * h.tz
  const sx = ex - dot * h.tx, sz = ez - dot * h.tz
  const horizontal = Math.hypot(h.tx, h.tz) || 1
  // The rail's horizontal normal, for the sideways speed even when the board is dead centre.
  const nx = -h.tz / horizontal, nz = h.tx / horizontal
  const vSide = q.vx * nx + q.vz * nz
  const offset = sx * nx + sz * nz
  const side = Math.max(-GRIND_SIDE_LIMIT, Math.min(GRIND_SIDE_LIMIT, -60 * offset - 12 * vSide))
  // Up: the rail holds the board at its ride height. It pushes, never pulls.
  const lift = Math.max(0, Math.min(4 * q.gravity, q.gravity + (GRIND_RIDE - dy) * 42 - q.vy * 9))
  out.ix = q.mass * side * nx * q.dt
  out.iz = q.mass * side * nz * q.dt
  out.iy = q.mass * lift * q.dt
  out.active = true
  const sign = along < 0 ? -1 : 1
  out.tx = sign * h.tx / horizontal; out.tz = sign * h.tz / horizontal
  return out
}
