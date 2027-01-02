/**
 * The Cyber truck's own settings and the few numbers other modules need from it without
 * importing its class (issue 450). No renderer or physics imports, so anything may read it.
 */
import { defineParam } from '../../../shared/params'

/** Live configurations offered by the Cyber truck (vehicles/configs.ts). */
export const CYBER_CONFIG = {
  standard: 0,
  knobby: 1,
  tracks: 2,
  leviathan: 3,
} as const
export type CyberConfigId = typeof CYBER_CONFIG[keyof typeof CYBER_CONFIG]

/**
 * Height the 4x4 truck's origin rests at above the ground on its standard 35" (0.43925 m) tyres: its
 * drawing's own ground (shape.ts CYBER_DRAWING_GROUND), so the tyres fill the arches as drawn
 * (issue 450, 9 December 2026: it rode 16 cm above it, tall and top heavy). Held in sync with
 * physics and the drawing by tests/vehicles2/cyber.test.ts.
 */
export const CYBER_REST_HEIGHT = 0.645

/**
 * Height the 6x6 Leviathan's origin rests at above level ground on its standard 0.54 m tyres
 * with its lifted suspension stance. Held in sync with physics by tests/vehicles2/cyber.test.ts.
 */
export const LEVIATHAN_REST_HEIGHT = 0.76

/**
 * Tyre size, as a multiple of the truck's standard tyre (0.43925 m radius 35" Cyberbeast tyre on the
 * 4x4, 0.54 m on the 6x6 Leviathan). Applies live, as buggy.tyreSize does: the body rises with the
 * tyres and the hubs move out so they clear the body. Ground speed does not change.
 */
export const cyberTireScale = defineParam({
  id: 'cyber.tireScale', label: 'Tyre size', group: 'Cyber', scope: 'world',
  default: 1, min: 0.7, max: 2, step: 0.05,
})

/** Shared by the real gas pack and the pilot that estimates braking time. */
export const THRUST_PITCH_ACCEL = 7.0
export const THRUST_ROLL_ACCEL = 9.5
export const THRUST_RATE_DAMP = 2.2

/** Landing jets share the manual nozzles. Their separate accumulator fills on the ground. */
export const cyberLandingWindow = defineParam({
  id: 'cyber.landingWindow', label: 'Maximum landing lead (s)', group: 'Cyber', scope: 'world',
  default: 1.4, min: 0, max: 2, step: 0.05,
})
export const cyberLandingReserve = defineParam({
  id: 'cyber.landingReserve', label: 'Landing reserve (share of tank)', group: 'Cyber', scope: 'world',
  default: 0.2, min: 0, max: 0.5, step: 0.01,
})
export const cyberLandingSpeed = defineParam({
  id: 'cyber.landingSpeed', label: 'Start cushioning above (m/s)', group: 'Cyber', scope: 'world',
  default: 14, min: 5, max: 40, step: 1,
})
export const LANDING_RESPONSE = 8 // Natural frequency (rad/s) of the critically damped attitude loop.
export const LANDING_MAX_SLOPE = 40 * Math.PI / 180

/**
 * Suspension lift in metres: extra spring travel, so the truck stands this much taller and its
 * wheels reach this much further into a dip. Applies live.
 */
export const cyberSuspensionLift = defineParam({
  id: 'cyber.suspensionLift', label: 'Suspension lift (m)', group: 'Cyber', scope: 'world',
  default: 0, min: -0.1, max: 0.6, step: 0.01,
})

/**
 * Top speed on the Standard 4x4 configuration, in m/s (Leviathan 6x6 and off-road configs scale
 * from this). Live-tunable so Cyber stays fast and controllable across Mira's hills.
 */
export const cyberTopSpeed = defineParam({
  id: 'cyber.topSpeed', label: 'Top speed (m/s)', group: 'Cyber', scope: 'world',
  default: 64, min: 25, max: 120, step: 1,
})

/**
 * AWD electric motor punch (~1,200 hp / ~895 kW at 1.0). Controls low-end acceleration and hill
 * pull without raising the governed top speed.
 */
export const cyberPower = defineParam({
  id: 'cyber.power', label: 'Power', group: 'Cyber', scope: 'world',
  default: 1, min: 0.4, max: 2, step: 0.05,
})

/** Road steering for the wheeled builds. Tracks retain their pod limits. */
export const cyberTurnShare = defineParam({
  id: 'cyber.turnShare', label: 'Steering at speed (× grip)', group: 'Cyber', scope: 'world',
  default: 2.1, min: 0.8, max: 3, step: 0.05,
})
export const cyberSteerFloor = defineParam({
  id: 'cyber.steerFloor', label: 'Least front steering at speed (degrees)', group: 'Cyber', scope: 'world',
  default: 6, min: 0, max: 10, step: 0.25,
})
export const cyberRearSteerFade = defineParam({
  id: 'cyber.rearSteerFade', label: 'Rear steering gone by (m/s)', group: 'Cyber', scope: 'world',
  default: 42, min: 16, max: 60, step: 1,
})
export const cyberSteerRate = defineParam({
  id: 'cyber.steerRate', label: 'Steering input response (per second)', group: 'Cyber', scope: 'world',
  default: 14, min: 5, max: 25, step: 1,
})
export const cyberCornerGrip = defineParam({
  id: 'cyber.cornerGrip', label: '4×4 lateral grip at speed', group: 'Cyber', scope: 'world',
  default: 2.65, min: 1, max: 4, step: 0.05,
})
export const cyberLeviathanCornerGrip = defineParam({
  id: 'cyber.leviathanCornerGrip', label: 'Leviathan lateral grip at speed', group: 'Cyber', scope: 'world',
  default: 2.3, min: 1, max: 4, step: 0.05,
})

/** Cooperative held midair air-roll authority under steer + throttle on non-thruster Cyber configs (#555): rad/s^2. */
export const cyberAirRoll = defineParam({
  id: 'cyber.airRoll', label: 'Midair held roll control', group: 'Cyber', scope: 'world',
  default: 3.0, min: 0, max: 8, step: 0.2,
})

/**
 * Rear-first service braking with front ABS steering control (#550): when braking without throttle,
 * the rear axle carries full braking load first while the front axle prioritizes lateral steering
 * and uses at most this share of its remaining friction circle for longitudinal braking.
 */
export const cyberFrontBrakeBias = defineParam({
  id: 'cyber.frontBrakeBias', label: 'Front ABS brake share', group: 'Cyber', scope: 'world',
  default: 0.7, min: 0, max: 1, step: 0.05,
})

/**
 * Belly lift on Cyber Standard.
 */
export const cyberThrusterAccel = defineParam({
  id: 'cyber.thrusterAccel', label: 'Cold-gas thruster lift (m/s²)', group: 'Cyber', scope: 'world',
  default: 24, min: 10, max: 60, step: 1,
})

/** Full-thrust cold-gas burn duration (seconds) from a full tank. */
export const cyberThrusterBurn = defineParam({
  id: 'cyber.thrusterBurn', label: 'Cold-gas burn time (s)', group: 'Cyber', scope: 'world',
  default: 6, min: 0.5, max: 8, step: 0.1,
})

/** Seconds to recharge the cold-gas tank on the ground (airborne recharges at 45% rate). */
export const cyberThrusterRecharge = defineParam({
  id: 'cyber.thrusterRecharge', label: 'Cold-gas recharge time (s)', group: 'Cyber', scope: 'world',
  default: 4.5, min: 0.5, max: 15, step: 0.25,
})

/** Attitude-thruster authority in the air: W/S pitch, A/D roll, Q/E yaw (1 = a crisp barrel roll in about 1.4 s). */
export const cyberThrusterSteer = defineParam({
  id: 'cyber.thrusterSteer', label: 'Cold-gas attitude authority', group: 'Cyber', scope: 'world',
  default: 1, min: 0, max: 2.5, step: 0.05,
})

/** Rear diffuser thrusters' forward push and the matching retro brake (m/s^2). */
export const cyberThrusterBoost = defineParam({
  id: 'cyber.thrusterBoost', label: 'Cold-gas rear boost (m/s²)', group: 'Cyber', scope: 'world',
  default: 14, min: 2, max: 40, step: 1,
})

/**
 * Hardest the suspension hands back a heavy landing, as a share of the downward speed it landed
 * with (Cyber.limitLandingRebound). 0.2 turns a 30 m/s impact into at most 6 m/s of rebound.
 */
export const cyberLandingRebound = defineParam({
  id: 'cyber.landingRebound', label: 'Landing rebound share', group: 'Cyber', scope: 'world',
  default: 0.2, min: 0, max: 1, step: 0.05,
})

/** Sealed stainless hull buoyancy over weight on water (> 1 floats cleanly at rest as a boat). */
export const cyberWaterBuoyancy = defineParam({
  id: 'cyber.waterBuoyancy', label: 'Boat buoyancy / weight', group: 'Cyber', scope: 'world',
  default: 1.85, min: 0.5, max: 3.5, step: 0.05,
})

/** Wheel-paddle boat propulsion on water (m/s^2 at full throttle). */
export const cyberWaterPaddle = defineParam({
  id: 'cyber.waterPaddle', label: 'Boat water propulsion (m/s²)', group: 'Cyber', scope: 'world',
  default: 7.5, min: 1, max: 20, step: 0.5,
})

/** Boat steering authority on water (steered wheel paddles + hull rudder). */
export const cyberWaterSteer = defineParam({
  id: 'cyber.waterSteer', label: 'Boat water steering', group: 'Cyber', scope: 'world',
  default: 1.15, min: 0.2, max: 2.5, step: 0.05,
})

/**
 * Satin/anodized metallic wrap tint over Cyber's raw brushed 30X stainless steel exoskeleton
 * (0 = raw brushed stainless silver, 0.32 = subtle anodized wrap tint from player Body Color).
 */
export const cyberWrapTint = defineParam({
  id: 'cyber.wrapTint', label: 'Stainless wrap tint', group: 'Cyber', scope: 'client',
  default: 0.32, min: 0, max: 1, step: 0.05,
})

export const cyberVapor = defineParam<number>({
  id: 'cyber.vapor', label: 'Cold gas wisp budget', group: 'Cyber', scope: 'client',
  default: 32, min: 0, max: 64, step: 1,
})
