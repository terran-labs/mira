/**
 * The Omega's live settings (issue 451). World scoped: they change how the truck drives, so
 * everyone in a room shares them. The truck's own figures (power in kilowatts, weight in
 * kilograms) are the real ones; Omega.ts scales them to the game's mass units.
 */
import { defineParam } from './params'

const omega = (id: string, label: string, initial: number, min: number, max: number, step: number) =>
  defineParam({ id: `omega.${id}`, label, group: 'Omega', scope: 'world', default: initial, min, max, step })

/** Motor power, all wheels together, in kilowatts (620 kW is about 830 hp). */
export const omegaPower = omega('power', 'Power, kW', 620, 150, 1200, 10)
/** Top speed on the standard build's road tyres, m/s. A configuration takes a share of it. */
export const omegaSpeed = omega('speed', 'Top speed, m/s', 42, 15, 70, 1)
/** Tyre grip at rest, as a multiple of the load on the tyre. */
export const omegaGrip = omega('grip', 'Tyre grip', 1.5, 0.4, 2.5, 0.05)
/** Tyre size, as a multiple of the size the configuration is built on. */
export const omegaTireScale = omega('tireScale', 'Tyre size', 1, 0.8, 1.6, 0.01)
/**
 * Monster stance (issue 925): how a tyre too big for its wheel wells gets its room. 0: the wheels
 * step outboard and the truck rides no higher than the tyre makes it. 1: the truck is lifted until
 * the tyre clears and the wheels stay where they were. Between, a share of each (omegaStance.ts).
 */
export const omegaStanceLift = omega('stanceLift', 'Big tyres: lift against width', 0.5, 0, 1, 0.05)
/** Extra ride height on top of the configuration's own, in metres. */
export const omegaSuspensionLift = omega('suspensionLift', 'Suspension lift, m', 0, -0.05, 0.4, 0.01)
/** Furthest the front wheels turn, in degrees, at walking pace. */
export const omegaSteerAngle = omega('steerAngle', 'Front steering, degrees', 32, 15, 45, 1)
/** Furthest the rear wheels turn against the fronts at walking pace, in degrees; it fades out with speed. */
export const omegaRearSteer = omega('rearSteer', 'Rear steering, degrees', 9, 0, 20, 0.5)
/** Furthest every wheel turns the same way under crab steer (Q and E), in degrees. */
export const omegaCrabAngle = omega('crabAngle', 'Crab steer, degrees', 22, 0, 45, 1)
/**
 * How hard lava drags on the truck as it wades, 1/s. The Omega has no hull to float on lava: it
 * sinks to the bed and drives there, and this sets how fast (its pull over this is its pace).
 */
export const omegaLavaDrag = omega('lavaDrag', 'Lava drag while wading, 1/s', 3, 0.5, 12, 0.1)
/** Rear axle grip multiplier while high-speed Shift + throttle brake-drift is held (0 disables drift). */
export const omegaHandbrakeGrip = omega('handbrakeGrip', 'Handbrake rear grip', 0.68, 0, 1.2, 0.05)
/** Share of remaining front tyre grip used for ABS braking after steering claims lateral traction (rear brakes first; #550). */
export const omegaFrontBrakeBias = omega('frontBrakeBias', 'Front ABS brake share', 0.7, 0, 1, 0.05)
/** Share of the slide-catching assists (counter-steer, drift stability) the handbrake eases while held. */
export const omegaHandbrakeEase = omega('handbrakeEase', 'Handbrake eases assists', 0.5, 0, 1, 0.05)
/** Counter-steer assist that points the front wheels into a slide once slip builds (0 off, 1 full). */
export const omegaSteerFollow = omega('steerFollow', 'Counter-steer assist', 0.9, 0, 1, 0.05)
/** Tail-fin and yaw-rate stability damping that catches high-speed drifts without spinning out. */
export const omegaDriftStability = omega('driftStability', 'Drift stability damping', 1.0, 0, 2, 0.05)
/** Speed (m/s) above which Shift + throttle triggers rear handbrake drift and below which it creeps. */
export const omegaHandbrakeStop = omega('handbrakeStop', 'Handbrake below this, creep or brake (m/s)', 4, 0, 15, 0.5)
/** Precision creep speed (m/s) when both brake and throttle are held below omega.handbrakeStop (0 disables). */
export const omegaCreepSpeed = omega('creepSpeed', 'Creep speed with brake + throttle (m/s)', 3, 0, 10, 0.25)
/** Steering multiplier during brake + throttle precision creep to tighten low-speed turn radius. */
export const omegaCreepSteerScale = omega('creepSteerScale', 'Creep turn-radius tighten', 1.45, 1, 2, 0.05)

// Wave 3A chassis (issue 451, issue 513). Unified defaults across beta and production (#680).

/**
 * Share of the tyres' grip a full steering input asks for at speed (src/vehicles/chassis/SteeringRig.ts).
 * 1.15 was the first truck's: 3.4 degrees of lock at 30 m/s. Higher turns harder at speed.
 */
export const omegaTurnShare = omega('turnShare', 'High-speed steering authority', 2.4, 0.8, 3, 0.05)
/** The least the front wheels turn at any speed, degrees (0: the grip curve alone). */
export const omegaSteerFloor = omega('steerFloor', 'Least front steering at speed, degrees', 5.5, 0, 10, 0.25)
/** Speed (m/s) by which the rear wheels have stopped steering against the fronts. */
export const omegaRearSteerFade = omega('rearSteerFade', 'Rear steering gone by, m/s', 50, 16, 60, 1)
/** Tail-fin stability coefficient (1/m): how hard the truck resists a turn at speed. The buggy's is 0.005. */
export const omegaFinCoeff = omega('finCoeff', 'High-speed fin damping', 0.016, 0, 0.08, 0.002)
/** Airborne wheel gyro (#513): the pitch full throttle gives in the air, rad/s^2 (0 off). Brake pitches down. */
export const omegaAirGyro = omega('airGyro', 'Airborne wheel gyro, rad/s^2', 1.6, 0, 4, 0.1)
/** Cooperative held midair air-roll authority (#555): continuous roll with held steer and throttle, rad/s^2 (0 off). */
export const omegaAirRoll = omega('airRoll', 'Airborne held roll, rad/s^2', 2.8, 0, 8, 0.2)
/** Airborne steering reach (#513): 1 lets every wheel reach its slow-speed lock while in the air, 0 keeps the speed limits. */
export const omegaAirSteerReach = omega('airSteerReach', 'Airborne full steering', 1, 0, 1, 0.05)
/** Spring rated for the world's gravity (1) or for Earth's (0): 1 keeps the stance on a light world. */
export const omegaGravityPreload = omega('gravityPreload', 'Suspension follows gravity', 1, 0, 1, 0.05)
/** Seconds ahead the truck looks along its path for water or lava, to roll the windows up and close the roof in time (0 off). */
export const omegaSealLookahead = omega('sealLookahead', 'Close windows before water, seconds ahead', 1.8, 0, 4, 0.1)
/**
 * On its side, steering into the ground and revving while a tyre's shoulder bites rocks the truck back onto its
 * wheels (chassis rollAssist): the push toward upright at full charge, rad/s^2 (0 off). The owner's choice,
 * 9 December 2026: tyre contact alone cannot right a truck lying on flat ground.
 */
export const omegaRollAssist = omega('rollAssist', 'Side roll assist, rad/s^2', 18, 0, 30, 0.5)
/** Seconds of revving and digging in on its side before the roll assist is at full strength. */
export const omegaRollAssistCharge = omega('rollAssistCharge', 'Side roll assist build-up, seconds', 1.2, 0.2, 4, 0.1)
/**
 * Propped steeply on its tail or nose past the departure angle with that axle off the ground (#642),
 * revving throttle rocks the truck back onto its wheels (chassis pitchRockAssist), rad/s^2 (0 off).
 */
export const omegaPitchAssist = omega('pitchAssist', 'Steep pitch rock-back assist, rad/s^2', 16, 0, 30, 0.5)
/** Seconds of revving while propped steeply on tail or nose before the pitch rock-back reaches full strength. */
export const omegaPitchAssistCharge = omega('pitchAssistCharge', 'Steep pitch rock-back build-up, seconds', 0.75, 0.2, 3, 0.05)
