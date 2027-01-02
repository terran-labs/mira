/**
 * Lightweight Jet handling parameters and hover righting helper shared with bot pilots
 * so bot code never statically imports Jet's 3D body/physics module into startup.
 */
import * as THREE from 'three/webgpu'
import { defineParam, worldAtmosphere } from '../../shared/params'

/** Wingtip trail origins of the shipped Hexring Mk2 jet (kept here so VehicleEffects never imports jetgen/shipped). */
export const MK2_WING_TIPS = [
  { x: -3.55, y: -.05, z: -.14 + .74 },
  { x: 3.55, y: -.05, z: -.14 + .74 },
] as const

export const jetDrag = defineParam({ id: 'jet.drag', label: 'Flight drag', group: 'Jet', scope: 'world', default: .0029, min: .0001, max: .01, step: .0001 })
export const jetSteer = defineParam({ id: 'jet.steer', label: 'Steering', group: 'Jet', scope: 'world', default: 28, min: 5, max: 45, step: 1 })
export const jetLift = defineParam({ id: 'jet.lift', label: 'Lift', group: 'Jet', scope: 'world', default: .75, min: .1, max: .9, step: .01 })
export const jetStall = defineParam({ id: 'jet.stall', label: 'Stall speed', group: 'Jet', scope: 'world', default: 20, min: 1, max: 39, step: 1 })
export const jetControlResponse = defineParam<number>({ id: 'jet.controlResponse', label: 'Control response', group: 'Jet', scope: 'world', default: .75, min: .1, max: 1, step: .05 })
export const jetFlightThrust = defineParam<number>({ id: 'jet.flightThrust', label: 'Flight thrust', group: 'Jet', scope: 'world', default: 2, min: .25, max: 3, step: .05 })
/** Hover mode yaw torque factor per kilogram (doubled from 4 so hover turning stays nimble). */
export const jetHoverYaw = defineParam<number>({ id: 'jet.hoverYaw', label: 'Hover yaw rate', group: 'Jet', scope: 'world', default: 8, min: 1, max: 20, step: .5 })

/** Hover self-righting torque per degree of tilt per kg, with a small-angle floor. */
export const HOVER_RIGHTING_PER_MASS = 0.2
export const HOVER_RIGHTING_MIN_DEG = 15
const HOVER_RIGHTING_COS_SQ = Math.cos(HOVER_RIGHTING_MIN_DEG * (Math.PI / 180)) ** 2

/**
 * Hover self-righting torque toward world up. Clamping the degree factor at
 * HOVER_RIGHTING_MIN_DEG keeps small wave tilts linear rather than quadratic
 * (|cross| * deg) without changing large-angle manoeuvring above that threshold.
 */
export function hoverRightingTorque(up: THREE.Vector3, mass: number, out = new THREE.Vector3()): THREE.Vector3 {
  const lenSq = up.x * up.x + up.y * up.y + up.z * up.z
  let deg = HOVER_RIGHTING_MIN_DEG
  if (!(lenSq > 0)) {
    deg = 90
  } else if (!(up.y > 0 && up.y * up.y >= lenSq * HOVER_RIGHTING_COS_SQ)) {
    const rad = Math.acos(THREE.MathUtils.clamp(up.y / Math.sqrt(lenSq), -1, 1))
    const d = rad * (180 / Math.PI)
    if (d > deg) deg = d
  }
  const scale = deg * HOVER_RIGHTING_PER_MASS * mass * Math.min(1, worldAtmosphere.value)
  return out.set(-up.z * scale, 0, up.x * scale)
}
