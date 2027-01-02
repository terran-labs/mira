/**
 * Lightweight Hovercraft handling parameters and drag helpers shared with bot pilots
 * so bot code never statically imports Hovercraft's 3D body/physics module into startup.
 */
import { defineParam } from '../../shared/params'

/** Beyond this gap, in metres along the hull's down axis, a pad pushes nothing. */
export const hoverPadRange = defineParam({ id: 'hover.padRange', label: 'Pad range (m)', group: 'Hovercraft', scope: 'world', default: 4, min: 1, max: 10, step: .1 })
/** Rear duct thrust at full throttle, newtons, along the hull at the duct. Sets acceleration and the steepest hill: about asin(thrust / weight). */
export const hoverThrust = defineParam({ id: 'hover.thrust', label: 'Thrust (N)', group: 'Hovercraft', scope: 'world', default: 48, min: 10, max: 600, step: 1 })
/** Top speed on the flat, m/s: air drag is set so full thrust balances it there. */
export const hoverTopSpeedParam = defineParam({ id: 'hover.topSpeed', label: 'Top speed (m/s)', group: 'Hovercraft', scope: 'world', default: 112, min: 10, max: 200, step: 1 })
/** Coasting drag when throttle is off (g), scaled with gravity: stops multi-kilometre coasting without altering full-throttle top speed. */
export const hoverCoastDrag = defineParam({ id: 'hover.coastDrag', label: 'Coast drag (g)', group: 'Hovercraft', scope: 'world', default: .15, min: 0, max: 1.5, step: .05 })
/** Reverse thrust on brakes, newtons, at the duct; it fades out below 2 m/s, so Shift braking never drives backward. */
export const hoverBrakeForce = defineParam({ id: 'hover.brakeForce', label: 'Brake reverse thrust (N)', group: 'Hovercraft', scope: 'world', default: 72, min: 10, max: 800, step: 2 })
/** Yaw rate the rudders settle at with full steering, in degrees per second. */
export const hoverTurnRate = defineParam({ id: 'hover.turnRate', label: 'Turn rate (deg/s)', group: 'Hovercraft', scope: 'world', default: 100, min: 20, max: 180, step: 1 })

/** Gravity scale against Earth's 9.81 m/s^2. */
export function gravityScale(gravityY: number): number {
  return Math.max(.01, -gravityY) / 9.81
}

/** Air drag coefficient, newtons per (m/s)^2: full thrust balances it at the top speed. */
export function hoverDragCoefficient(): number {
  return hoverThrust.value / Math.max(1, hoverTopSpeedParam.value) ** 2
}

/** Smooth off-throttle deceleration (m/s^2) before `(1 - throttle)`: linear at low speed, capped at `hover.coastDrag * g`. */
export function hoverCoastDecel(speed: number, scale = 1): number {
  return hoverCoastDrag.value * Math.min(9.81 * scale, Math.max(0, speed))
}
