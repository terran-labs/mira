/** Rail contact and balance for Rey's hoverboard (#880, #1753). All outputs are bounded impulses or steering targets. */
import type { RailLine } from '../../world/Terrain'
import { REY_BOARD_WIDTH } from './boardContact'
export type { RailLine }

export const GRIND_CAPTURE = REY_BOARD_WIDTH * 0.85
export const GRIND_HOLD = REY_BOARD_WIDTH * 1.5
export const GRIND_RIDE = 0.13
export const GRIND_MIN_SPEED = 3
export const GRIND_SIDE_LIMIT = 26
export const GRIND_COOLDOWN = 0.45
/** The rail keeps a rider moving at least this fast along it (m/s), unless the rider brakes. */
export const GRIND_SUSTAIN_SPEED = 9
/** Steering inside this band is a hand at rest, not a lean. */
const STEER_DEAD_ZONE = 0.16
/** Balance: how fast a lean runs away, how fast it settles, and what a full steer adds. */
const BALANCE_TIP = 1.4
const BALANCE_DAMP = 1.6
const BALANCE_STEER = 5.5
/** Seconds for the board to turn between a 50-50 and a boardslide. */
const STANCE_TIME = 0.22

/** `fifty`: board along the rail. `slide`: board across it, harder to hold. */
export type GrindStance = 'fifty' | 'slide'

export interface GrindState {
  rail: RailLine | null
  cooldown: number
  /** A vertical ollie must not drop the rider straight back into the same guide. */
  released: RailLine | null
  /** Lean across the rail, -1 (off the left) to 1 (off the right). Past either end the rider hops off. */
  balance: number
  balanceVel: number
  /** Seconds on this rail. The wobble grows with it. */
  time: number
  /** Where the wobble starts, from where the board met the rail. */
  phase: number
  stance: GrindStance
  /** 0 in a 50-50, 1 in a boardslide, eased. */
  slide: number
  /** Edge key state last step, so one press turns the board once. */
  stanceHeld: boolean
}

export const newGrindState = (): GrindState => ({
  rail: null, cooldown: 0, released: null,
  balance: 0, balanceVel: 0, time: 0, phase: 0, stance: 'fifty', slide: 0, stanceHeld: false,
})

export interface GrindInput {
  /** Board centre in world space. */
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  mass: number; gravity: number; dt: number
  jump: boolean; steer: number
  /** Edge key, -1 to 1. A press swaps between 50-50 and boardslide. */
  stance?: number
  /** True while the rider brakes: the rail stops topping up the speed. */
  brake?: boolean
  /** 0 never tips, 1 is the standard balance, more is harder. */
  difficulty?: number
}

const hit = { x: 0, y: 0, z: 0, tx: 0, tz: 0, slope: 0, side: 0, end: 0 }

/** Project vertically onto the plan first so a sloping rail cannot pull a rider uphill. Scratch result. */
export function nearestOnRail(rail: RailLine, x: number, y: number, z: number): typeof hit {
  const p = rail.points, n = p.length
  let best = Infinity, a = -1, b = 0, t = 0
  hit.side = Infinity
  for (let i = 0; i < (rail.closed ? n : n - 3); i += 3) {
    const j = (i + 3) % n
    const dx = p[j] - p[i], dz = p[j + 2] - p[i + 2]
    const len2 = dx * dx + dz * dz
    if (!(len2 > 1e-8)) continue
    const u = ((x - p[i]) * dx + (z - p[i + 2]) * dz) / len2
    const f = Math.min(1, Math.max(0, u))
    const qx = p[i] + dx * f, qy = p[i + 1] + (p[j + 1] - p[i + 1]) * f, qz = p[i + 2] + dz * f
    const side2 = (x - qx) ** 2 + (z - qz) ** 2
    const d2 = side2 + (y - qy) ** 2
    if (!(d2 < best)) continue
    best = d2
    hit.x = qx; hit.y = qy; hit.z = qz
    hit.side = Math.sqrt(side2)
    hit.end = rail.closed ? 0 : i === 0 && u < 0 ? -1 : j === n - 3 && u > 1 ? 1 : 0
    a = i; b = j; t = f
  }
  if (a < 0) return hit

  const dx = p[b] - p[a], dz = p[b + 2] - p[a + 2]
  const len = Math.hypot(dx, dz)
  hit.tx = dx / len; hit.tz = dz / len
  hit.slope = (p[b + 1] - p[a + 1]) / len
  // Ease towards the bisector on both sides of a ring joint. Keep the contact on the
  // actual polygon. Never round across an opening or turn the board round a hairpin.
  const before = t < 0.5
  const distance = (before ? t : 1 - t) * len
  const span = Math.min(2, len * 0.5)
  if (distance < span && (rail.closed || (before ? a > 0 : b < n - 3))) {
    const i = before ? (a + n - 3) % n : b, j = before ? a : (b + 3) % n
    const ex = p[j] - p[i], ez = p[j + 2] - p[i + 2], l = Math.hypot(ex, ez)
    if (l > 1e-4 && ex * hit.tx + ez * hit.tz > 0.5 * l) {
      const share = 0.5 * (1 - distance / span)
      const tx = hit.tx * (1 - share) + ex / l * share
      const tz = hit.tz * (1 - share) + ez / l * share
      const scale = Math.hypot(tx, tz)
      hit.tx = tx / scale; hit.tz = tz / scale
    }
  }
  return hit
}

const out = {
  ix: 0, iy: 0, iz: 0, active: false, hopped: false, carve: 0, tx: 0, tz: 0, x: 0, y: 0, z: 0,
  /** Lean across the rail this step, -1 to 1. */
  balance: 0,
  /** 0 in a 50-50, 1 in a boardslide. */
  slide: 0,
  /** True on the step the rider tipped off, to the side `carve` names. */
  fell: false,
}

function leave(state: GrindState) {
  state.released = state.rail
  state.rail = null
  state.cooldown = GRIND_COOLDOWN
  state.balance = state.balanceVel = state.time = state.slide = 0
  state.stance = 'fifty'
  state.stanceHeld = false
  return out
}

/**
 * One fixed step. Consume the scratch result before stepping another board.
 *
 * Steering leans the rider across the rail and no longer drops the board off it. The lean is an
 * upside-down pendulum with a slow wobble that grows the longer the grind lasts: left alone it
 * tips after several seconds, and a nudge against it holds it. The rider leaves by an ollie
 * (with a sideways kick if steering), by the end of the rail, by slowing right down, or by
 * tipping past either end of the balance.
 */
export function stepGrind(state: GrindState, rails: readonly RailLine[], q: GrindInput): typeof out {
  out.ix = out.iy = out.iz = out.carve = out.balance = out.slide = 0
  out.active = out.hopped = out.fell = false
  out.tx = out.tz = 0
  if (!Number.isFinite(q.x + q.y + q.z + q.vx + q.vy + q.vz + q.mass + q.gravity + q.dt + q.steer)
    || q.dt <= 0 || q.mass <= 0 || q.gravity <= 0) return leave(state)

  const steer = Math.abs(q.steer) > STEER_DEAD_ZONE ? Math.max(-1, Math.min(1, q.steer)) : 0
  if (state.rail && !rails.includes(state.rail)) return leave(state)
  if (q.jump) {
    if (!state.rail) return out
    out.hopped = true
    out.carve = Math.sign(steer)
    return leave(state)
  }
  if (state.released && (!rails.includes(state.released)
    || nearestOnRail(state.released, q.x, q.y, q.z).side > GRIND_HOLD)) state.released = null
  state.cooldown = Math.max(0, state.cooldown - q.dt)
  if (state.cooldown > 0) return out

  let rail = state.rail
  const caught = !rail
  if (!rail) {
    let best = Infinity
    for (const candidate of rails) {
      if (candidate === state.released) continue
      const h = nearestOnRail(candidate, q.x, q.y, q.z)
      const dy = q.y - h.y
      if (h.side > GRIND_CAPTURE || h.end || dy < 0 || dy > 0.72) continue
      const along = q.vx * h.tx + q.vz * h.tz
      const across = q.vz * h.tx - q.vx * h.tz
      if (Math.abs(along) < GRIND_MIN_SPEED || Math.abs(across) > Math.abs(along) * 0.45
        || q.vy - along * h.slope > 0.3) continue
      const d2 = h.side ** 2 + (dy - GRIND_RIDE) ** 2
      if (d2 < best) { best = d2; rail = candidate }
    }
    if (!rail) return out
  }
  const h = nearestOnRail(rail, q.x, q.y, q.z)
  const dy = q.y - h.y
  const along = q.vx * h.tx + q.vz * h.tz
  if (h.end || h.side > GRIND_HOLD || dy < -0.1 || dy > 0.95 || Math.abs(along) < GRIND_MIN_SPEED / 2) return leave(state)
  state.rail = rail
  const nx = -h.tz, nz = h.tx
  const offset = (q.x - h.x) * nx + (q.z - h.z) * nz
  const vSide = q.vx * nx + q.vz * nz
  const dir = Math.sign(along) || 1

  // The rider's right is the rail's normal turned by the direction of travel.
  if (caught) {
    state.time = 0
    state.stance = 'fifty'
    state.slide = 0
    state.stanceHeld = Math.abs(q.stance ?? 0) > 0.5
    // An off-centre or drifting catch starts off balance, toward the side it came from.
    state.balance = Math.max(-0.6, Math.min(0.6, dir * (offset / GRIND_CAPTURE * 0.5 + vSide * 0.05)))
    state.balanceVel = 0
    const seed = Math.sin(h.x * 12.9898 + h.z * 78.233) * 43758.5453
    state.phase = (seed - Math.floor(seed)) * Math.PI * 2
  }
  const stanceDown = Math.abs(q.stance ?? 0) > 0.5
  if (stanceDown && !state.stanceHeld) state.stance = state.stance === 'fifty' ? 'slide' : 'fifty'
  state.stanceHeld = stanceDown
  const slideTarget = state.stance === 'slide' ? 1 : 0
  state.slide += Math.max(-q.dt / STANCE_TIME, Math.min(q.dt / STANCE_TIME, slideTarget - state.slide))

  const difficulty = Math.max(0, Number.isFinite(q.difficulty) ? q.difficulty! : 1)
  state.time += q.dt
  if (difficulty > 0) {
    const hard = difficulty * (1 + 0.35 * state.slide)
    const wobble = (0.22 + 0.10 * Math.min(6, state.time)) * Math.sin(1.9 * state.time + state.phase)
    const accel = hard * (BALANCE_TIP * state.balance + wobble) + BALANCE_STEER * steer - BALANCE_DAMP * state.balanceVel
    state.balanceVel += accel * q.dt
    state.balance += state.balanceVel * q.dt
  } else {
    state.balanceVel = 0
    state.balance += (steer * 0.6 - state.balance) * Math.min(1, 6 * q.dt)
  }
  if (Math.abs(state.balance) > 1) {
    // Tipped. Step off to that side with the board's own small hop.
    out.fell = true
    out.carve = Math.sign(state.balance)
    return leave(state)
  }

  const side = Math.max(-GRIND_SIDE_LIMIT, Math.min(GRIND_SIDE_LIMIT, -100 * offset - 18 * vSide))
  // The guard supports a landing but cannot pull a rising board down.
  const lift = q.gravity + (GRIND_RIDE - dy) * 95 - (q.vy - along * h.slope) * 16
  // Top the speed up toward the sustain speed, gently, and never against a braking rider.
  const speed = Math.abs(along)
  const sustain = q.brake || speed >= GRIND_SUSTAIN_SPEED ? 0 : Math.min(6, (GRIND_SUSTAIN_SPEED - speed) * 2.5)
  out.ix = q.mass * (side * nx + sustain * dir * h.tx) * q.dt
  out.iz = q.mass * (side * nz + sustain * dir * h.tz) * q.dt
  out.iy = q.mass * Math.max(0, Math.min(Math.max(60, 4 * q.gravity), lift)) * q.dt
  out.active = true
  out.tx = dir * h.tx; out.tz = dir * h.tz
  out.x = h.x; out.y = h.y; out.z = h.z
  out.balance = state.balance
  out.slide = state.slide
  return out
}
