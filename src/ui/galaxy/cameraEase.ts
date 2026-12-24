/**
 * Smooth, framerate-independent C2 camera interpolation (#779).
 *
 * A 3-pole critically damped spring (s + omega)^3 = 0 has an exact closed-form step for any dt:
 *   - C2 continuous: position, velocity, and acceleration start from rest with zero jerk.
 *   - Strictly monotonic from rest (zero overshoot).
 *   - Velocity- and acceleration-preserving on mid-flight retargeting (switching planets,
 *     closing a card mid-glide, or refining a heading glides without braking to zero).
 *   - Unconditionally stable at any frame rate (7 fps to 240 fps or long frames).
 */
export interface C2State {
  value: number
  velocity: number
  acceleration: number
}

export function c2Rest(value: number): C2State {
  return { value: Number.isFinite(value) ? value : 0, velocity: 0, acceleration: 0 }
}

/**
 * Redirect a live C2 state toward a new target while keeping motion continuous and
 * preventing overshoot past `target`.
 */
export function c2Redirect(state: C2State, target: number, omega: number): C2State {
  if (!Number.isFinite(state.value) || !Number.isFinite(target) || !Number.isFinite(omega)) {
    return c2Rest(Number.isFinite(target) ? target : state.value)
  }
  const w = Math.max(1e-4, omega)
  const dx = target - state.value
  if (Math.abs(dx) < 1e-9) return { value: state.value, velocity: 0, acceleration: 0 }
  const dir = Math.sign(dx)
  const dist = Math.abs(dx)
  let v = Number.isFinite(state.velocity) ? state.velocity : 0
  let a = Number.isFinite(state.acceleration) ? state.acceleration : 0
  // For f(t) = (c0 + c1*t + c2*t^2) * exp(-w*t) with c0 = value - target = -dir * dist,
  // keeping dir*c1 <= 0 and dir*c2 <= 0 guarantees f(t) never crosses zero for any t >= 0.
  if (v * dir > 0) {
    const maxV = 0.5 * w * dist
    if (Math.abs(v) > maxV) v = dir * maxV
  }
  const maxA = w * w * dist - 2 * w * (v * dir)
  if (a * dir > maxA) a = dir * maxA
  return { value: state.value, velocity: v, acceleration: a }
}

/**
 * Exact analytical step of a 3-pole critically damped spring toward `target`.
 * Solves f''' + 3*w*f'' + 3*w^2*f' + w^3*f = 0 where f = value - target.
 */
export function c2SpringStep(state: C2State, target: number, omega: number, dt: number): C2State {
  if (!Number.isFinite(target) || !Number.isFinite(omega)) return c2Rest(Number.isFinite(state.value) ? state.value : 0)
  if (!Number.isFinite(state.value) || !Number.isFinite(state.velocity) || !Number.isFinite(state.acceleration)) return c2Rest(target)
  if (!(dt > 0) || !Number.isFinite(dt)) return state
  const w = Math.max(1e-4, omega)
  const dx = state.value - target
  const v = state.velocity
  const a = state.acceleration
  const w2 = w * w
  const c0 = dx
  const c1 = v + w * dx
  const c2 = 0.5 * (a + 2 * w * v + w2 * dx)
  const fade = Math.exp(-w * dt)
  const dt2 = dt * dt
  const value = target + (c0 + c1 * dt + c2 * dt2) * fade
  const velocity = (c1 - w * c0 + (2 * c2 - w * c1) * dt - w * c2 * dt2) * fade
  const acceleration = (2 * c2 - 2 * w * c1 + w2 * c0 + (-4 * w * c2 + w2 * c1) * dt + w2 * c2 * dt2) * fade
  return { value, velocity, acceleration }
}

export function c2Settled(state: C2State, target: number, posTol: number, velTol = posTol * 2): boolean {
  return Math.abs(state.value - target) <= posTol
    && Math.abs(state.velocity) <= velTol
    && Math.abs(state.acceleration) <= velTol * 8
}

/** Natural frequency omega for a 3-pole C2 spring settling within 1% in `seconds` (8.41 / seconds). */
export const c2Omega = (seconds: number) => 8.406 / Math.max(0.15, Number.isFinite(seconds) ? seconds : 0.15)
