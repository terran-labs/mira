import type { VehicleSurfaceResponse } from './wetBounce'
import { sampleBodyHeadlight } from './effects/headlights'
import { headlightLevel } from '../world/headlightDaylight'
import * as THREE from 'three/webgpu'
import type { Game } from '../core/Game'
import { retire } from '../core/retire'
import type { Terrain } from '../world/Terrain'
import { GROUP_ALL, GROUP_VEHICLE, GROUP_WHEEL, RAPIER, groups } from '../core/physics'
import { hoverJumpFeedback, hoverLandingDrop, hoverStunts, hoverSubMode, hoverSubMorphTime, hoverBrakeTurnBank, hoverTurnBank, hoverStrafeThrust } from '../../shared/previewParams'
import { defineParam, worldAtmosphere } from '../../shared/params'
import { skirtHoldDegrees } from '../../shared/seaFloeParams'
import { hoverLowGravityDrive, hoverSkidFriction, autoDepth as hoverSubAutoDepth, autoHold as hoverSubAutoHold, autoReset as hoverSubAutoReset,
  planeGearing as hoverSubPlaneGearing, planeLimit as hoverSubPlaneLimit, planeRate as hoverSubPlaneRate,
  planePull as hoverSubPlanePull, climbAngle as hoverSubClimbAngle,
  returnBuoyancy, returnTilt } from '../../shared/hoverSubParams'
import { attackAngle, planeCommand } from './hover/hullFluid'
import { defaultPreset, definePresets } from '../../shared/presets'
import { Vehicle, type LiquidTransitionFx } from './Vehicle'
import { GameHover } from './hover/GameHover'
import { LOWWING, LOWWING_SPEC } from './hover/lowwing'
import { hoverHull } from './hover/kit'
import { headsIntoWater, HoverSubPhysics, waterSurface } from './hover/subPhysics'
import { RayCaster } from './rayCast'
import { BodyWriter } from './bodyWrite'
import { registerDiver, waterSinking } from './buoyancy'
import {
  DEFAULT_HOVER_TRANSITION, DEFAULT_MAGLEV_ATTITUDE, DEFAULT_YAW_COMMAND,
  hoverAirTarget, hoverTransitionEnvelope, maglevPadBias, maglevRollTorque,
  maglevSpeedPitchTrim, stepHoverAirBlend, stepYawCommand,
  type HoverTransitionInput, type HoverTransitionOut,
  type MaglevPadBiasInput, type MaglevPadBiasOut, type MaglevRollTorqueInput,
} from './chassis/ChassisStability'
import {
  armedAirInput, createAirGyroState, resetAirGyroState, stepAirArming,
  type AirArmInput,
} from './chassis/BrushDrivetrain'
import { addWheelSurface, reactAt, supportingSurfaceVelocity, supportingVehicle, vehicleLoad } from './chassis/VehicleContact'
import { castWheelGround } from './chassis/WheelContact'
import { BrakeSpinState } from './chassis/BrakeSpin'
import { gripAt } from './surfaceGrip'
import { MAX_ATMOSPHERE } from '../world/weather/params'

const HOVER_SURFACE_VEL = { x: 0, y: 0, z: 0 }

// Submarine mode takes the hovercraft down under water on its own controls (seabed domes, #542).
registerDiver('hovercraft', () => hoverSubMode.value > 0)

/**
 * The hovercraft rides on four magnetic repulsor pads (the owner on v26.11.3007, issue 98: "It
 * should function by actually magnetically repulsing off each corner from the terrain under it
 * at the location of its visible pads"). Each pad looks down the hull's own down axis for the
 * ground or a liquid's surface and pushes off it along that surface's normal, at that pad,
 * harder the closer it is:
 *
 *   F = strength * (1 / gap^exponent - 1 / range^exponent) - damping * gap rate, 0 to max force
 *
 * Nothing holds a height or levels the hull. How high it floats, how it pitches under thrust and
 * brakes, how it rocks over bumps, which hills it climbs and how it falls off a cliff all follow
 * from the four pads, the thrust at the rear duct, air drag and gravity.
 *
 * Retired with the glide this replaces (they have nothing left to act on): hover.assist and the
 * original Unity controller it selected (hover.height, hover.force, hover.repel), the glide's
 * clearance, stability, drag, bank and brake time, and #76's hill and lean terms
 * (hover.slopeGravity, hover.slopeSlide, hover.climbLimit, hover.throttlePitch,
 * hover.throttlePitchTime). Hills now cost what gravity takes: the pads push square to the
 * surface, so on a slope nothing holds the craft up it but thrust. Lean is the duct pushing
 * above the centre of mass.
 */
/** Hovercraft chassis mass in kilograms. Kept below Buggy (30 kg) so high-speed buggy rams push hovercraft cleanly. */
export const hoverMass = defineParam({ id: 'hover.mass', label: 'Craft mass (kg)', group: 'Hovercraft', scope: 'world', default: 12, min: 5, max: 100, step: 1 })
/** Pad strength: force, in newtons, one pad makes 1 m from the ground. Tuned so a 12 kg craft floats at bumper-car height with buggies (~0.87 m). */
export const hoverPadStrength = defineParam({id:'hover.padStrength',label:'Pad strength (N at 1 m)',group:'Hovercraft',scope:'world',default:25,min:0,max:1500,step:1})
/** How steeply the push rises as the gap closes: it goes as 1 / gap^exponent. Higher is stiffer near the ground and softer far from it. */
export const hoverPadExponent = defineParam({id:'hover.padExponent',label:'Pad curve exponent',group:'Hovercraft',scope:'world',default:2.2,min:.5,max:4,step:.1})
/** Beyond this gap, in metres along the hull's down axis, a pad pushes nothing. */
export const hoverPadRange = defineParam({id:'hover.padRange',label:'Pad range (m)',group:'Hovercraft',scope:'world',default:4,min:1,max:10,step:.1})
/** Damping on each pad's gap rate, newtons per metre per second. */
export const hoverPadDamping = defineParam({id:'hover.padDamping',label:'Pad damping (N s/m)',group:'Hovercraft',scope:'world',default:12,min:0,max:300,step:1})
/** The most one pad can push, newtons (at 12 kg the craft weighs 118 N). */
export const hoverPadMaxForce = defineParam({id:'hover.padMaxForce',label:'Pad max force (N)',group:'Hovercraft',scope:'world',default:220,min:50,max:3000,step:10})
/**
 * Lava and water give way under a pad: the most a pad pushes off a liquid, as a multiple of its
 * share of the craft's weight. Above 1 it climbs out of a pool it has sunk into, slowly; at the
 * full pad force it shot out of 12 m of water 35 m into the air.
 */
export const hoverLiquidPush = defineParam({id:'hover.liquidPush',label:'Pad push off a liquid (x its share of the weight)',group:'Hovercraft',scope:'world',default:2,min:1,max:6,step:.05})
/**
 * A weak gyro damper: it damps pitch and roll rates, per second, on the ground and in the air. It
 * never turns the hull toward level: off a cliff the hull keeps whatever attitude the edge and the
 * fins give it, and an impact can still roll it over. Without it (0) the craft shook itself over
 * at 100 m/s on rough ground and somersaulted off a 30 m cliff.
 */
export const hoverStabiliser = defineParam({id:'hover.stabiliser',label:'Pitch and roll damper (per s)',group:'Hovercraft',scope:'world',default:1,min:0,max:5,step:.05})
/** Centre of mass height in the craft's frame, metres (the pads sit at 0.04, the rear duct at 0.40). Lower pitches more under thrust and brakes. */
export const hoverComHeight = defineParam({id:'hover.comHeight',label:'Centre of mass height (m)',group:'Hovercraft',scope:'world',default:0,min:-.3,max:.6,step:.01})
/**
 * How far behind the centre of mass the air drag acts, metres (the hull's tail fins and spoiler).
 * Further back turns the nose into the airflow harder: off a cliff it follows its path down
 * rather than flipping over backward. 0 puts the drag at the centre, with no fin effect.
 */
export const hoverFinArm = defineParam({id:'hover.finArm',label:'Fin arm: drag behind the centre (m)',group:'Hovercraft',scope:'world',default:.6,min:0,max:2,step:.05})
/** Rear duct thrust at full throttle, newtons, along the hull at the duct. Sets acceleration and the steepest hill: about asin(thrust / weight). */
export const hoverThrust = defineParam({id:'hover.thrust',label:'Thrust (N)',group:'Hovercraft',scope:'world',default:48,min:10,max:600,step:1})
/** Top speed on the flat, m/s: air drag is set so full thrust balances it there. 112 m/s (400 km/h) is about a tenth above the buggy's (the owner, issue 98: slower to accelerate, a somewhat higher top speed). */
export const hoverTopSpeedParam = defineParam({id:'hover.topSpeed',label:'Top speed (m/s)',group:'Hovercraft',scope:'world',default:112,min:10,max:200,step:1})
/** Coasting drag when throttle is off (g), scaled with gravity: stops multi-kilometre coasting without altering full-throttle top speed. */
export const hoverCoastDrag = defineParam({id:'hover.coastDrag',label:'Coast drag (g)',group:'Hovercraft',scope:'world',default:.15,min:0,max:1.5,step:.05})
/** Reverse thrust on brakes, newtons, at the duct; it fades out below 2 m/s, so Shift braking never drives backward. */
export const hoverBrakeForce = defineParam({id:'hover.brakeForce',label:'Brake reverse thrust (N)',group:'Hovercraft',scope:'world',default:72,min:10,max:800,step:2})
/**
 * Precision creep speed (m/s) when both brake and throttle are held at slow speed or standstill
 * (issue 463), keeping tightened yaw turn authority for docks and ramps. 0 disables creep.
 */
export const hoverCreepSpeed = defineParam<number>({ id: 'hover.creepSpeed', label: 'Creep speed with brake + throttle (m/s)', group: 'Hovercraft', scope: 'world', default: 3, min: 0, max: 10, step: 0.25 })
const HOVER_CREEP_THRESHOLD = 4
/** Top speed in slow-speed precision reverse (holding S without brakes), m/s. */
export const hoverReverseSpeed = defineParam({ id: 'hover.reverseSpeed', label: 'Reverse top speed (m/s)', group: 'Hovercraft', scope: 'world', default: 12, min: 2, max: 40, step: 1 })
/** Precision reverse thrust (newtons) applied along the local surface tangent while reversing. */
export const hoverReverseThrust = defineParam({ id: 'hover.reverseThrust', label: 'Reverse thrust (N)', group: 'Hovercraft', scope: 'world', default: 32, min: 5, max: 150, step: 1 })
/** How strongly precision reverse shifts repulsor lift onto the front pads so the nose rises. */
export const hoverReverseTilt = defineParam({ id: 'hover.reverseTilt', label: 'Reverse repulsor tilt', group: 'Hovercraft', scope: 'world', default: 0.55, min: 0, max: 0.85, step: 0.05 })
/** Guard against nose-down cartwheeling on low-altitude bump hops; fades out above 9 to 15 m so tall cliffs tumble. */
export const hoverAirPitchGuard = defineParam({ id: 'hover.airPitchGuard', label: 'Airborne pitch guard', group: 'Hovercraft', scope: 'world', default: 1, min: 0, max: 3, step: 0.1 })
/** Strength of the descent landing leveler aligning the hull to the predicted impact surface normal. */
export const hoverLandingAssist = defineParam({ id: 'hover.landingAssist', label: 'Descent landing leveler', group: 'Hovercraft', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })
/** Seconds before predicted impact when the descent landing leveler ramps in. */
export const hoverLandingLead = defineParam({ id: 'hover.landingLead', label: 'Descent leveling lead time (s)', group: 'Hovercraft', scope: 'world', default: 1.2, min: 0.3, max: 2.5, step: 0.05 })
const hoverAirPitch = defineParam({ id: 'hover.airPitch', label: 'Air pitch rate (deg/s)', group: 'Hovercraft', scope: 'world', default: 240, min: 0, max: 480, step: 5 })
const hoverAirRoll = defineParam({ id: 'hover.airRoll', label: 'Air roll rate (deg/s)', group: 'Hovercraft', scope: 'world', default: 280, min: 0, max: 540, step: 5 })
/** Collision bounce (restitution) against other hovercraft, combined via Min so terrain stays non-bouncy. */
export const hoverBounce = defineParam({id:'hover.bounce',label:'Collision bounce',group:'Hovercraft',scope:'world',default:.85,min:0,max:1,step:.05})
/** Upward velocity pulse (m/s) when triggering the Space maglev jump over ground or liquid. */
export const hoverJumpSpeed = defineParam({id:'hover.jumpSpeed',label:'Maglev jump impulse (m/s)',group:'Hovercraft',scope:'world',default:7.5,min:0,max:20,step:.5})
/** Minimum seconds between Space maglev jumps. */
export const hoverJumpCooldown = defineParam({id:'hover.jumpCooldown',label:'Maglev jump cooldown (s)',group:'Hovercraft',scope:'world',default:.8,min:.1,max:3,step:.05})
/** Yaw rate the rudders settle at with full steering, in degrees per second. */
export const hoverTurnRate = defineParam({id:'hover.turnRate',label:'Turn rate (deg/s)',group:'Hovercraft',scope:'world',default:100,min:20,max:180,step:1})
/** Tracking gain and acceleration cap bringing hull yaw smoothly onto the ramped yaw command (#676). */
const YAW_TRACK = 11
const YAW_ACCEL_MAX = 34
/**
 * The lean into a turn (issue 409; hover.turnBank, hover.brakeTurnBank). The most bank ever asked
 * for, whatever the settings (degrees); the spring that takes the hull there and its damping
 * (per s squared and per s); and the most roll acceleration it may apply (rad per s squared).
 * A spring to a bounded angle measured from the ground under the pads: it cannot wind the craft
 * over, and it lets go as the hull leaves level ground or the pads lose their cushion.
 */
export const HOVER_BANK_MOST = 32
const BANK_STIFFNESS = 70, BANK_DAMPING = 15, BANK_ACCEL_MOST = 50
/** Past this bank (rad, 30 degrees) the spring may only bring the hull back: a reversal's momentum cannot be added to. */
const BANK_STOP = Math.PI/6
/** The spring reaches full strength once this much bank is asked for (rad, 4 degrees). */
const BANK_ASKED = 4*Math.PI/180
/**
 * The bank asked for, degrees, positive leaning to the right (into a right turn). `steer` is the
 * stick (-1 to 1, right positive), `spin` the yaw rate as a share of the plain turn rate (right
 * positive; a brake turn reaches `boost`), `brakes` whether they are held. The stick leads, so a
 * reversal rocks the hull over at once, and the spin carries it: the faster it spins, the deeper
 * the lean, and a brake turn at full spin adds the whole of `brakeBank`.
 */
export function hoverBankTarget(steer:number,spin:number,brakes:boolean,turnBank:number,brakeBank:number,boost:number):number {
  if(!(turnBank>0)&&!(brakeBank>0))return 0
  const clamp=THREE.MathUtils.clamp
  const x=clamp(Number.isFinite(steer)?steer:0,-1,1),s=Number.isFinite(spin)?spin:0
  const plain=clamp(.5*x+.5*clamp(s,-1,1),-1,1)
  const hard=brakes?clamp(.4*x+.6*s/Math.max(1,boost),-1,1):0
  return clamp(Math.max(0,turnBank)*plain+Math.max(0,brakeBank)*hard,-HOVER_BANK_MOST,HOVER_BANK_MOST)
}
/**
 * Expressive maglev thruster body roll and pitch (#570 Stage 3): drives differential repulsor
 * pad force, off-CoM lateral carving/strafe moments, and relaxed cushion damping so throttle,
 * braking, steering and Q/E strafe visibly tilt the hull rather than sliding flat. 0 restores
 * the flatter scripted-bank baseline.
 */
export const hoverMaglevFeel = defineParam({
  id: 'hover.maglevFeel', label: 'Maglev thruster body roll and pitch', group: 'Hovercraft',
  scope: 'world', default: 1, min: 0, max: 2, step: .05,
})
const HOVER_PAD_BIAS_IN: MaglevPadBiasInput = {
  throttle: 0, braking: 0, speedShare: 0, turnRoll: 0, strafeRight: 0, strafeFwd: 0, feel: 0,
}
const HOVER_PAD_BIAS_OUT: MaglevPadBiasOut = { pitchBias: 0, rollBias: 0, frontGlow: 0, leftGlow: 0 }
const HOVER_ROLL_IN: MaglevRollTorqueInput = {
  turnRoll: 0, turnEnabled: 0, strafeRight: 0, lateralGripForce: 0, strafeForce: 0,
  bankRad: 0, rollRate: 0, rollInertia: 1, authority: 0, gravityScale: 1, driveScale: 1, feel: 0,
}
const HOVER_TRANSITION_IN: HoverTransitionInput = {
  clearance: 0, cushion: 1, airBlend: 0, airTime: 0, vy: 0, tImpact: Infinity,
  leadTime: 1.5, rootScale: 1, landingAssist: 1, stunts: 1, controlDemand: 0, maglevFeel: 0, inLiquid: false,
}
const HOVER_TRANSITION_OUT: HoverTransitionOut = {
  groundAuthority: 1, airControl: 0, airRateScale: DEFAULT_HOVER_TRANSITION.airRateFloor, airControlGain: 0,
  damperScale: 1, finArmScale: 1, lowAirGuard: 0,
  descentLevel: 0, passiveLevel: 0, levelStrength: 0,
  levelStiffness: 0, levelDamping: 0, levelLimit: 0,
}
const HOVER_ARM_IN: AirArmInput = { throttle: 0, brakes: false }
const HOVER_ARM_OUT: AirArmInput = { throttle: 0, brakes: false }
/** Steep-dune / shoreline bow cushion lookahead and closing impact damper headroom (#1366). */
export const hoverDuneCushion = defineParam({
  id: 'hover.duneCushion', label: 'Dune & landing cushion', group: 'Hovercraft',
  scope: 'world', default: 1, min: 0, max: 2, step: 0.05,
})
export const hoverBrakeTurnBoost = defineParam({ id: 'hover.brakeTurnBoost', label: 'Brake steering multiplier', group: 'Hovercraft', scope: 'world', default: 1.75, min: 1, max: 4, step: .05 })
const hoverBrakeGripScale = defineParam({ id: 'hover.brakeGripScale', label: 'Sideways grip at full brake steer', group: 'Hovercraft', scope: 'world', default: .48, min: 0, max: 1, step: .05 })
// Start just behind the pad so a slope that crossed it this step still has a front face.
const PAD_RAY_BIAS = .45
/**
 * At rest on ice that moves (#1019): slower than this along it (m/s) with nothing pressed for this long (s), the
 * craft sits down this far (m) in this time (s) and holds its spot. Any input, or ice that leans too far, lifts it
 * again in that time (s).
 */
const SKIRT_STILL = .5, SKIRT_WAIT = 1, SKIRT_SIT = .9
export const SKIRT_DROP = .35, SKIRT_LIFT = .4
/** The hold's spring to its spot and its damping, 1/s^2 and 1/s: critically damped. */
export const SKIRT_SPRING = 30
const SKIRT_DAMPING = 11
const SURFACE_TOLERANCE = .03
const HULL_ROOF_FRICTION = .1
// Engage roof grip once the hull tips more than 30 degrees past sideways.
const ROOF_GRIP_UP_Y = -.5
const VERTICAL_DOWN = new THREE.Vector3(0,-1,0)
const hoverRampLead = defineParam({ id:'hover.rampLead', label:'Ramp approach lead (s)', group:'Hovercraft', scope:'world', default:.3, min:0, max:.4, step:.01 })
/** Sideways grip of the field on what is under it: sideways velocity damping per second. Higher carves, lower slides. */
export const hoverGrip = defineParam({id:'hover.grip',label:'Sideways grip (per s)',group:'Hovercraft',scope:'world',default:3,min:0,max:10,step:.1})
/** The most sideways force the field holds, as a share of what the pads push (1 is about 1 g on the flat). */
export const hoverGripLimit = defineParam({id:'hover.gripLimit',label:'Sideways grip limit (of pad force)',group:'Hovercraft',scope:'world',default:.9,min:0,max:2,step:.05})
/** Handling presets for the Hovercraft's Handling dropdown. Default is the settings above. */
const HOVER_HANDLING = ['hover.turnRate', 'hover.grip', 'hover.gripLimit', 'hover.thrust', 'hover.topSpeed', 'hover.brakeForce']
export const HOVER_PRESETS = definePresets('Hovercraft', [
  defaultPreset(HOVER_HANDLING, 'Default', 'Carves through corners, about 400 km/h on the flat (a little above the buggy), and climbs what its thrust can.'),
  { name: 'Gentle', description: 'Slower turns, more slide, gentler thrust and brakes.', values: { 'hover.turnRate': 64, 'hover.grip': 1.5, 'hover.gripLimit': .6, 'hover.thrust': 38, 'hover.topSpeed': 80, 'hover.brakeForce': 48 } },
])

/**
 * The craft is built for the world it is on: its pads, duct, brakes and drag all scale with the
 * world's gravity against Earth's, so it floats at the same height, pitches and climbs the same
 * grades and keeps its top speed on the Moon. Unscaled, its Earth pads floated it at the edge of
 * their range there and the duct's thrust somersaulted it (tests/bots/island-drive, moon).
 */
export function gravityScale(gravityY: number): number {
  return Math.max(.01, -gravityY) / 9.81
}

/**
 * On a light world (issue 523: on the Moon the jet flies nicely and the hovercraft was comically
 * slow, its duct scaled down with gravity to a sixth), how much of the drive keeps its Earth
 * strength: the duct's thrust, its brakes, the air drag that sets the top speed against it, the
 * coast drag and the sideways grip. 0 scales them all with gravity, as the first craft did; 1
 * keeps them as on Earth. Only the gravity-scaled share pushes at the duct, so the craft pitches
 * as it always has; the rest acts at the centre of mass (no somersault: see gravityScale).
 */
export { hoverLowGravityDrive }

/** The drive's scale on a world whose gravity is `scale` times Earth's: between `scale` and 1 by hover.lowGravityDrive; heavier worlds keep `scale`. */
export function hoverDriveScale(scale: number, keep = hoverLowGravityDrive.value): number {
  if (!(scale < 1)) return scale
  return scale + (1 - scale) * Math.max(0, Math.min(1, keep))
}

/** Air drag coefficient, newtons per (m/s)^2: full thrust balances it at the top speed. */
export function hoverDragCoefficient(): number {
  return hoverThrust.value / Math.max(1, hoverTopSpeedParam.value) ** 2
}

/** Dense-atmosphere aero slope above Earthlike air (`world.atmosphere > 1`), matching Jet and Winged Buggy (#37). */
const HOVER_DENSE_AIR_SLOPE = 0.45
/** Residual airborne drag share in vacuum (`world.atmosphere = 0`), keeping grounded Moon top speed intact while letting jumps glide freely. */
const HOVER_VACUUM_AIR_DRAG_FLOOR = 0.15

/**
 * Aerodynamic scaling for the tail-fin weathervane torque (`hover.finArm`, #37):
 * 0 in vacuum (Moon), linear to 1 on Earthlike worlds, and gently damped up to `MAX_ATMOSPHERE` (3.0).
 */
export function hoverFinTorqueScale(air: number): number {
  const a = Number.isFinite(air) ? THREE.MathUtils.clamp(air, 0, MAX_ATMOSPHERE) : 1
  return a <= 1 ? a : 1 + (a - 1) * HOVER_DENSE_AIR_SLOPE
}

/**
 * Effective quadratic drag scale blending grounded maglev/eddy drag (`1.0` at `airBlend = 0`)
 * into airborne aerodynamic drag (`HOVER_VACUUM_AIR_DRAG_FLOOR..1` in thin air,
 * `1 + (air - 1) * HOVER_DENSE_AIR_SLOPE` in dense air up to `MAX_ATMOSPHERE`).
 */
export function hoverAirDragScale(air: number, airBlend: number): number {
  const a = Number.isFinite(air) ? THREE.MathUtils.clamp(air, 0, MAX_ATMOSPHERE) : 1
  const blend = Number.isFinite(airBlend) ? THREE.MathUtils.clamp(airBlend, 0, 1) : 0
  const aero = a <= 1
    ? HOVER_VACUUM_AIR_DRAG_FLOOR + (1 - HOVER_VACUUM_AIR_DRAG_FLOOR) * a
    : 1 + (a - 1) * HOVER_DENSE_AIR_SLOPE
  return 1 + (aero - 1) * blend
}

/** Smooth off-throttle deceleration (m/s^2) before `(1 - throttle)`: linear at low speed, capped at `hover.coastDrag * g`. */
export function hoverCoastDecel(speed: number, scale = 1): number {
  return hoverCoastDrag.value * Math.min(9.81 * scale, Math.max(0, speed))
}

/**
 * One pad's push, newtons, at `gap` metres opening at `rate` m/s (negative closing), from the
 * registry, for a world whose gravity is `scale` times Earth's (see `gravityScale`).
 */
let cachedPadRange = NaN, cachedPadExp = NaN, cachedRangePow = 0, cachedInvDampSpan = 0
export function padForce(gap: number, rate = 0, scale = 1, closingHeadroom = 0): number {
  const range = hoverPadRange.value
  if (!(gap < range)) return 0
  const n = hoverPadExponent.value, g = Math.max(gap, .05)
  if (range !== cachedPadRange || n !== cachedPadExp) {
    cachedPadRange = range
    cachedPadExp = n
    cachedRangePow = range ** -n
    cachedInvDampSpan = 1 / (.3 * range)
  }
  const max = hoverPadMaxForce.value
  // The spring is capped before damping, so a pad pressed to its limit still damps a rebound.
  const spring = Math.min(max, hoverPadStrength.value * (g ** -n - cachedRangePow))
  // Damping fades out over the last 30% of the range, so the push is continuous at its edge.
  const damping = rate === 0 ? 0 : hoverPadDamping.value * rate * THREE.MathUtils.clamp((range - gap) * cachedInvDampSpan, 0, 1)
  // On dry hard/angled landings (`rate < 0`), preserve purely dissipative closing damping above
  // the static spring cap so the cushion catches impacts before the cuboid hull slaps (#1366).
  const cap = rate < 0 && closingHeadroom > 0 ? max * (1 + closingHeadroom) : max
  return THREE.MathUtils.clamp(spring - damping, 0, cap) * scale
}

/**
 * The hovercraft's body: one generated design (src/vehicles/hover/lowwing.ts), with its
 * cockpit and three detail levels. Nothing is loaded; the body is built from parameters when
 * the first hovercraft is created and its geometry is shared by the rest. The game ships
 * exactly one design: Lowwing, which the owner approved on 15 Nov 2026 as "good enough to
 * ship" for now.
 */
export const HOVER_DESIGN = LOWWING_SPEC

const TARGET_NORMAL_Y_RATIO = 0.55 / Math.sqrt(1 - 0.55 * 0.55)

export class Hovercraft extends Vehicle {
  /** The front-most tip of the bow: the bumper winch (issue 452). */
  override noseLocal(out: THREE.Vector3): THREE.Vector3 { return out.set(0, 0.10, -2.04) }
  override towHitchLocal(out: THREE.Vector3): THREE.Vector3 { return out.set(0, 0.25, 2.05) }
  readonly kind = 'hovercraft' as const
  /** Liquid effects (issue 498): its cushion works the water under it. */
  override liquidAir(): 'cushion' | 'downwash' | null { return 'cushion' }
  /** Active hover-to-sub surface plunge surge for generic transition waves and splashes (#498, #701). */
  override liquidTransitionFx(out: LiquidTransitionFx): boolean {
    if (this.zorbed || !this.wingsOpen || (this.subDiveVent <= 0.005 && this.subDivePlunge <= 0.005)) return false
    out.vent = this.subDiveVent
    out.plunge = this.subDivePlunge
    out.seq = this.subDiveSeq
    return true
  }
  /** Normalized progress (0..1) of an active hover-to-sub surface plunge transition (#701). */
  get subTransitionProgress(): number {
    return this.subDiveElapsed >= 0 && this.subDiveDuration > 0
      ? THREE.MathUtils.clamp(this.subDiveElapsed / this.subDiveDuration, 0, 1)
      : 0
  }
  get subTransitionActive(): boolean {
    return this.subDiveElapsed >= 0 && this.subDiveElapsed < this.subDiveDuration
  }
  readonly camOffset = 2
  readonly ridePosition = new THREE.Object3D()
  private readonly study: GameHover
  readonly modelReady = Promise.resolve()
  private readonly chassis: RAPIER.Collider
  /** The four pads in the craft's frame, from the generated model (where their fields are drawn). */
  private readonly pads: readonly THREE.Vector3[]
  /** The rear duct, where thrust and reverse thrust act, in the craft's frame. */
  private readonly duct: THREE.Vector3
  private readonly inertia = new THREE.Vector3()
  private comHeight = NaN
  private lastMass = NaN
  private cachedMass = 12
  private lastGravity = NaN
  private cachedRootScale = 1
  private lastBounce = NaN
  private roofGrip = false
  private skidFriction = hoverSkidFriction.value
  private readonly subPhysics = new HoverSubPhysics()
  /** Seconds the hull's top has been held deep under water in hover mode (#716). */
  private deepTime = 0
  private returningToHover = false
  private planeViewSet = false
  private planeViewDeflection = 0
  private readonly planeViewAt = new THREE.Vector3()
  private readonly planeViewVel = new THREE.Vector3()
  private readonly planeViewFwd = new THREE.Vector3()
  private readonly planeViewUp = new THREE.Vector3()
  private readonly planeViewScratch = new THREE.Vector3()
  private subDiveElapsed = -1
  private subDiveDuration = 0
  private subDiveSeq = 0
  private subDiveVent = 0
  private subDivePlunge = 0
  private remoteWasSub = false
  private lastRenderedSub = false
  private specialSynced = false
  private lastSpecial = false
  private wasZorbed = false
  private jumpCooldown = 0
  private jumpFlare = 0
  private jumpSeq = 0
  private remoteJumpWait = 0
  private airBlend = 0
  /** Current temporally smoothed ground-to-air transition factor (0 ground effect, 1 high air). */
  get airTransitionBlend(): number { return this.airBlend }
  private airTime = 0
  /** Shared air-arming latch (#712, #1312, #1366): throttle held continuously off a dune crest does not front-flip the craft. */
  private readonly airArm = createAirGyroState()
  private wasHoverAirborne = false
  private cliffDropLaunch = false
  private readonly duneNormal = new THREE.Vector3(0, 1, 0)
  private yawCmd = 0
  private yawBrakeRelease = false
  /** Brake and steer spins on ice and snow (#2059): the field has no tyres, so only the weight is used. */
  private readonly brakeSpin = new BrakeSpinState()
  private lastRevEngage = 0
  private lastFrontGlow = 0
  private lastLeftGlow = 0
  private creep = false
  get creeping(): boolean { return this.creep }
  private landingFlare = 0
  /** Seconds the pads have carried next to nothing, and the speed the craft was closing on the ground at when they last did (#1159). */
  private offCushion = 0
  private closing = 0
  private lastRemoteSpecial = false
  private hitStructure = false
  private padTarget: RAPIER.RigidBody | null = null
  private padCollider: RAPIER.Collider | null = null
  private readonly padContact = new THREE.Vector3()
  private remoteSpecialSynced = false
  /** Each pad's push this step, newtons: what the pad's glow, pulse and rings show. */
  readonly padForces = [0, 0, 0, 0]
  /** The pads' extra effort, each, as drawn (GameHover.update). */
  private readonly padPush = [0, 0, 0, 0]

  constructor(game: Game, terrain: Terrain, position: THREE.Vector3, heading = 0) {
    super(game,terrain,position,heading)
    this.object.add(this.ridePosition)
    const study=this.study=new GameHover(HOVER_DESIGN)
    this.object.add(study.object);study.attach()
    this.ridePosition.position.copy(study.eye)
    // The driver sits in a real cockpit, so the ride camera hides nothing (PATTERN.md rule 3).
    this.object.userData.cockpit=true
    this.object.userData.hoverJumpSeq = 0
    this.object.userData.hoverJumpWash = 0
    // The body carries its own lit headlamp bar and tail bars, so the shared effects must not
    // add their white lamp spheres: those sit at points for a generic nose and hung in the air
    // ahead of this one (the owner, 15 Nov 2026: "two balls floating in front of it").
    this.object.userData.ownLamps=true
    this.pads=study.liftPorts.map(p=>new THREE.Vector3(p.x,p.y,p.z))
    const t=study.levels[0].thruster.position
    this.duct=new THREE.Vector3(0,t.y,t.z)
    // Keep the flat skid under the pads, but a tyre at the bow should climb
    // the deck before it reaches the raised cockpit and the rear wing.
    const b = study.bounds, points: number[] = []
    for (const [z, width, top, , y] of hoverHull(LOWWING)) {
      for (const side of [-1, 1]) {
        points.push(side * width, Math.max(0, b.min.y), z, side * width, y, z,
          side * width * .7, y + top, z)
      }
    }
    const cabin = LOWWING.canopy
    const mid = (cabin.z0 + cabin.z1) / 2
    // The Lowwing spoiler sits well below the crown. Sample the arch on
    // both sides of its peak so a tyre leaves the glass before the spoiler.
    for (const side of [-1, 1]) {
      const x = side * cabin.width * .5
      points.push(x, b.max.y, mid,
        x, b.max.y - .1, (mid + cabin.z0) / 2,
        x, b.max.y - .1, (mid + cabin.z1) / 2,
        side * .6, .8, 1.38, side * .45, .55, b.max.z)
    }
    // The full skid and bumper box is also the craft's rollover contact. Keep
    // it for body collisions. Only suspension probes use the tapered upper hull.
    const bounce=hoverBounce.value
    this.lastBounce=bounce
    const y0 = Math.max(0, b.min.y)
    this.chassis=this.game.world.createCollider(RAPIER.ColliderDesc.cuboid((b.max.x-b.min.x)/2,(b.max.y-y0)/2,(b.max.z-b.min.z)/2)
      .setTranslation((b.min.x+b.max.x)/2,(y0+b.max.y)/2,(b.min.z+b.max.z)/2).setDensity(0)
      .setFriction(this.skidFriction).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setRestitution(bounce).setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL & ~GROUP_WHEEL)),this.body)
    addWheelSurface(this.game.world, this.body, new Float32Array(points))
    this.configureMass()
    this.applyColors()
  }

  protected override sampleWetFootprint(response: VehicleSurfaceResponse) {
    // Each pad's skirt rides in the spray its cushion throws up: wet within a metre of the water (issue 498).
    for (const pad of this.pads) response.sample(pad.x, pad.y, pad.z, 1)
    const bounds = this.study.bounds
    response.sample(0, bounds.min.y, 0)
    response.sample(0, bounds.max.y, 0)
  }

  /** Mass, centre and inertia; the mass and centre height are on the registry, so follow both. */
  private configureMass():void {
    const y=hoverComHeight.value,m=hoverMass.value
    if(y===this.comHeight&&m===this.lastMass)return
    this.comHeight=y;this.lastMass=m
    // A solid box the size of the original hull (2.54 x 1.03 x 3.18 m) scaled by current craft mass.
    this.inertia.set(m*(1.03**2+3.18**2)/12,m*(2.54**2+3.18**2)/12,m*(2.54**2+1.03**2)/12)
    this.body.setAdditionalMassProperties(m,{x:0,y,z:0},this.inertia,{x:0,y:0,z:0,w:1},true)
    this.body.recomputeMassPropertiesFromColliders()
    this.cachedMass=this.body.mass()
  }

  private syncBounce():void {
    const bounce=hoverBounce.value
    if(bounce===this.lastBounce)return
    this.lastBounce=bounce
    this.chassis.setRestitution(bounce)
  }

  private syncHullFriction(upY: number): void {
    // The chassis is a single box. Use its roll/pitch to retain the old grip when roof-down.
    // Min lets the sides and skid pan slide on high-friction terrain and structure colliders.
    const roofGrip = upY < ROOF_GRIP_UP_Y
    const skidFriction = hoverSkidFriction.value
    if (roofGrip === this.roofGrip && skidFriction === this.skidFriction) return
    this.chassis.setFriction(roofGrip ? HULL_ROOF_FRICTION : skidFriction)
    if (roofGrip !== this.roofGrip) {
      this.chassis.setFrictionCombineRule(roofGrip ? RAPIER.CoefficientCombineRule.Average : RAPIER.CoefficientCombineRule.Min)
    }
    this.roofGrip = roofGrip
    this.skidFriction = skidFriction
  }

  // Scratch: the pads run for every hovercraft on every physics step, so they allocate nothing.
  private readonly up=new THREE.Vector3()
  private readonly down=new THREE.Vector3()
  private readonly forward=new THREE.Vector3()
  private readonly right=new THREE.Vector3()
  private readonly viewRight=new THREE.Vector3()
  private readonly point=new THREE.Vector3()
  private readonly v=new THREE.Vector3()
  private readonly w=new THREE.Vector3()
  private readonly f=new THREE.Vector3()
  private readonly avgNormal=new THREE.Vector3()
  private readonly backDir=new THREE.Vector3()
  private readonly targetNormal=new THREE.Vector3()
  private readonly groundNormal=new THREE.Vector3(0,1,0)
  private readonly passiveNormal=new THREE.Vector3(0,1,0)
  private readonly alignAxis=new THREE.Vector3()
  private readonly wPerp=new THREE.Vector3()
  private readonly padPoints=[new THREE.Vector3(),new THREE.Vector3(),new THREE.Vector3(),new THREE.Vector3()]

  /** The surface normal under the last `gapAlong` hit: up over a liquid, the ground's slope over ground. */
  readonly hitNormal=new THREE.Vector3(0,1,0)
  /** Whether the last `gapAlong` hit a liquid's surface rather than the ground. */
  hitLiquid=false
  private hitSubmergedDepth = 0
  private hitLiquidKind: 'water' | 'lava' | null = null
  private hitX = 0
  private hitZ = 0

  private readonly surfaceRay = new RAPIER.Ray({x:0,y:0,z:0}, {x:0,y:-1,z:0})
  private bodyWriter: BodyWriter | null = null
  /** Per-step writes to the body without per-call garbage (bodyWrite.ts), for the body it has now. */
  private get writer(): BodyWriter {
    const w = this.bodyWriter
    return w && w.body === this.body ? w : (this.bodyWriter = new BodyWriter(this.body, this.game.world, this.state))
  }
  /** The pad and ramp rays, without per-ray garbage (rayCast.ts). Each hit is read before the next cast. */
  private readonly rays = new RayCaster()

  /** A pad's field also meets rising decks ahead of it. Brake the velocity into the
   * face over the remaining distance, at the pad, before the chassis reaches it. */
  private approachForce(at:THREE.Vector3,vx:number,vy:number,vz:number,dt:number,mass:number,surfaceForce:number,rampLead:number):number {
    const world=this.game.world
    if(rampLead<=0 || vx*vx+vz*vz<100 || typeof world?.castRayAndGetNormal!=='function')return 0
    const speed=Math.sqrt(vx*vx+vy*vy+vz*vz)
    const invSpeed=1/speed
    const dx=vx*invSpeed, dy=vy*invSpeed, dz=vz*invSpeed
    const ray=this.surfaceRay
    ray.origin.x=at.x; ray.origin.y=at.y-.35; ray.origin.z=at.z
    ray.dir.x=dx; ray.dir.y=dy; ray.dir.z=dz
    const hit=castWheelGround(this.rays,world,ray.origin,ray.dir,speed*rampLead,this.body)
    // Only a stationary ramp warrants anticipatory lift. Vehicles push back at the actual pads.
    if(!hit || supportingVehicle(hit.collider) || hit.collider.shapeType()===RAPIER.ShapeType.HeightField || hit.normal.y<.55)return 0
    const distance=hit.timeOfImpact
    const terrainY=this.groundUnder(ray.origin.x+dx*distance,ray.origin.y+dy*distance,ray.origin.z+dz*distance)
    if(ray.origin.y+dy*distance<=terrainY+SURFACE_TOLERANCE)return 0
    const closing=-(vx*hit.normal.x+vy*hit.normal.y+vz*hit.normal.z)
    if(closing<=0 || vx*hit.normal.x+vz*hit.normal.z>=-1)return 0
    const t=Math.max(dt,distance*invSpeed)
    const force=mass*.25*closing/t
    if(force>surfaceForce)this.hitNormal.copy(hit.normal)
    return force
  }

  /**
   * Analytical dry-terrain / shoreline lookahead cushion (#1366): senses sustained steep rising
   * dunes and water-to-shore beaches just ahead of the pads so the cushion pre-lifts smoothly along
   * the bank without bow over-pitch or rigid hull nose/tail snags. Zero effect on flat ground,
   * gentle rolling bumps (< 15 deg), or open water.
   */
  private terrainApproachForce(
    at: THREE.Vector3, vx: number, vy: number, vz: number, dt: number, mass: number,
    maxForce: number, surfaceForce: number, leadSec: number, cushionStrength: number, isFront: boolean,
  ): number {
    const hSpeedSq = vx * vx + vz * vz
    if (!(cushionStrength > 0) || !(leadSec > 0) || hSpeedSq < 100) return 0
    const hSpeed = Math.sqrt(hSpeedSq)
    const invH = 1 / hSpeed
    const hx = vx * invH, hz = vz * invH
    // Front pads look slightly further ahead; rear pads follow closely so the hull aligns to the
    // slope instead of wheelie-ing past it and tail-slapping at the foot of a steep dune.
    const distScale = isFront ? 1.0 : 0.65
    const nearDist = THREE.MathUtils.clamp(hSpeed * leadSec * 0.34 * distScale, 1.1, 3.0)
    const farDist = THREE.MathUtils.clamp(hSpeed * leadSec * 0.66 * distScale, 2.2, 5.6)
    const t = this.terrain
    const hNow = this.groundUnder(at.x, at.y, at.z)
    const liqNow = t.liquidKindAt && !t.liquidKindAt(at.x, at.z) ? undefined : t.liquidHeightAt?.(at.x, at.z)
    const surfNow = Math.max(Number.isFinite(hNow) ? hNow : -Infinity, liqNow !== undefined && Number.isFinite(liqNow) ? liqNow : -Infinity)
    const hNear = this.groundUnder(at.x + hx * nearDist, at.y, at.z + hz * nearDist)
    const hFar = this.groundUnder(at.x + hx * farDist, at.y, at.z + hz * farDist)
    // Require a sustained monotonic climb (filters out short-wavelength low rolling bumps).
    if (!Number.isFinite(hNear) || !Number.isFinite(hFar) || !(hFar > hNear + 0.16) || !(hFar > surfNow + 0.35)) return 0
    let bestForce = 0
    let bestNx = 0, bestNy = 1, bestNz = 0
    for (let k = 0; k < 2; k++) {
      const dist = k === 0 ? nearDist : farDist
      const ax = at.x + hx * dist, az = at.z + hz * dist
      const th = k === 0 ? hNear : hFar
      // Only dry rising ground (steep dunes, banks, sandy beaches) triggers approach cushion.
      const liq = t.liquidKindAt && !t.liquidKindAt(ax, az) ? undefined : t.liquidHeightAt?.(ax, az)
      if (liq !== undefined && Number.isFinite(liq) && liq > th + 0.02) continue
      this.supportNormal(ax, at.y, az, th, this.duneNormal)
      const nx = this.duneNormal.x, ny = this.duneNormal.y, nz = this.duneNormal.z
      // Require genuinely steep slope (>= ~15 deg, ny < 0.966) so ordinary rolling bumps never launch.
      if (!(ny > 0.55) || ny > 0.966) continue
      const closing = -(vx * nx + vy * ny + vz * nz)
      if (!(closing > 3.2)) continue
      const tHit = dist * invH
      const projY = at.y + vy * tHit
      const clearAhead = projY - th
      if (clearAhead > 1.1) continue
      const prox = 1 - THREE.MathUtils.smoothstep(clearAhead, 0.15, 1.1)
      const gain = isFront ? 0.78 : 0.92
      const f = Math.min(maxForce, (mass * 0.25 * closing * gain) / Math.max(dt * 2.2, tHit)) * prox * cushionStrength
      if (f > bestForce) { bestForce = f; bestNx = nx; bestNy = ny; bestNz = nz }
    }
    if (bestForce > surfaceForce) {
      const blend = THREE.MathUtils.clamp((bestForce - surfaceForce) / Math.max(1, bestForce), 0.35, 0.85)
      this.hitNormal.set(
        THREE.MathUtils.lerp(this.hitNormal.x, bestNx, blend),
        THREE.MathUtils.lerp(this.hitNormal.y, bestNy, blend),
        THREE.MathUtils.lerp(this.hitNormal.z, bestNz, blend),
      ).normalize()
    }
    return bestForce
  }

  private structureHit(x:number,y:number,z:number,d:THREE.Vector3,range:number) {
    const world=this.game.world
    if(typeof world?.castRayAndGetNormal !== 'function') return null
    const ray=this.surfaceRay
    ray.origin.x=x-PAD_RAY_BIAS*d.x
    ray.origin.y=y-PAD_RAY_BIAS*d.y
    ray.origin.z=z-PAD_RAY_BIAS*d.z
    ray.dir.x=d.x; ray.dir.y=d.y; ray.dir.z=d.z
    const hit=castWheelGround(this.rays,world,ray.origin,ray.dir,range+PAD_RAY_BIAS,this.body)
    if(!hit || hit.collider.shapeType()===RAPIER.ShapeType.HeightField || !(d.dot(hit.normal)<-.05)) return null
    // The raised origin rescues pads under terrain. A vehicle above the pad
    // is a bumper collision, not a surface the air cushion can push against.
    if (hit.timeOfImpact < PAD_RAY_BIAS && supportingVehicle(hit.collider)) return null
    return hit
  }

  private verticalGap(x:number,y:number,z:number,normal?:THREE.Vector3):number {
    const terrain=this.groundUnder(x,y,z)
    const liquid = this.terrain.liquidKindAt && !this.terrain.liquidKindAt(x, z) ? undefined : this.terrain.liquidHeightAt?.(x, z, y)
    const surface=Math.max(terrain,liquid!==undefined && Number.isFinite(liquid)?liquid:-Infinity)
    const gap=Math.max(0,y-surface)
    const belowTerrain=y+PAD_RAY_BIAS<terrain
    const hit=this.structureHit(x,y,z,VERTICAL_DOWN,belowTerrain?hoverPadRange.value+terrain-y:gap)
    if(hit && (hit.timeOfImpact-PAD_RAY_BIAS<gap-SURFACE_TOLERANCE || belowTerrain)){
      if(belowTerrain && liquid!==undefined && Number.isFinite(liquid) && y-liquid<hit.timeOfImpact-PAD_RAY_BIAS){
        if (normal) { if (this.terrain.liquidNormalAt) this.terrain.liquidNormalAt(x, z, normal); else normal.set(0, 1, 0) }
        return Math.max(0,y-liquid)
      }
      normal?.copy(hit.normal)
      return Math.max(0,hit.timeOfImpact-PAD_RAY_BIAS)
    }
    if(normal){
      if(surface>terrain){ if (this.terrain.liquidNormalAt) this.terrain.liquidNormalAt(x, z, normal); else normal.set(0, 1, 0) }
      else this.supportNormal(x,y,z,terrain,normal)
    }
    return gap
  }

  // Keep every sample on the pad's level of a tunnel, including the slope probes.
  // The hill above it can otherwise look like a steep bank or a zero gap (#1474).
  private groundGap(p: THREE.Vector3, d: THREE.Vector3, s: number): number {
    return p.y + d.y * s - this.groundUnder(p.x + d.x * s, p.y, p.z + d.z * s)
  }

  private supportNormal(x: number, y: number, z: number, h: number, out: THREE.Vector3): void {
    if (h === this.terrain.heightAt(x, z)) this.terrain.normalAt(x, z, out)
    else this.padNormal(x, y, z, h, out)
  }

  private padNormal(x: number, y: number, z: number, h: number, out: THREE.Vector3): void {
    const e = .25
    out.set(h - this.groundUnder(x + e, y, z), e, h - this.groundUnder(x, y, z + e)).normalize()
  }

  private padLiquidCap(gap: number, padWeight: number, scale: number): number {
    const yielding = hoverLiquidPush.value * padWeight
    let cap = THREE.MathUtils.lerp(yielding, hoverPadMaxForce.value * scale, Math.min(1, gap))
    if (this.hitLiquidKind === 'water' && this.hitSubmergedDepth > 0) {
      // Hull buoyancy (water.hovercraft.buoyancy) already lifts a submerged hovercraft cleanly.
      cap *= THREE.MathUtils.clamp(1 - this.hitSubmergedDepth * 1.25, 0, 1)
    }
    return cap
  }

  /**
   * Distance along a pad's down axis to the first supporting surface. Bare ground takes its
   * normal from the smooth terrain sampler. Decks and other solid structures use their face
   * normals. A liquid above either surface supplies a vertical normal.
   */
  gapAlong(p:THREE.Vector3,d:THREE.Vector3):number {
    const range=hoverPadRange.value,t=this.terrain,n=this.hitNormal.set(0,1,0)
    this.padTarget=null
    this.padCollider=null
    this.hitLiquid=false;this.hitStructure=false;this.hitSubmergedDepth=0;this.hitLiquidKind=null;this.hitX=p.x;this.hitZ=p.z
    if(d.y>-.05)return Infinity
    const invNegDy = -1 / d.y
    const f0=this.groundGap(p,d,0)
    let gap:number
    let gapResidual=f0
    const horizSq=d.x*d.x+d.z*d.z
    if(f0<=0)gap=0
    else if(d.y<-.5&&f0>3*range)gap=Infinity
    else if(horizSq<1e-10){gap=f0*invNegDy;gapResidual=0}
    else{
      let s0=0,g0=f0,s1=f0*invNegDy,f1=this.groundGap(p,d,s1)
      for(let i=0;i<3&&Math.abs(f1)>1e-3&&f1!==g0;i++){
        const s2=Math.min(4*range,Math.max(0,s1-f1*(s1-s0)/(f1-g0)))
        s0=s1;g0=f1;s1=s2;f1=this.groundGap(p,d,s1)
      }
      gap=s1
      gapResidual=f1
    }
    if(gap<range){
      // The ground's normal where the pad looks, from its slope over a quarter metre.
      const x=p.x+d.x*gap,z=p.z+d.z*gap,h=p.y+d.y*gap-gapResidual
      this.padNormal(x,p.y,z,h,n)
    }
    // Above ground, a structure hit only overrides terrain when closer than `gap`; tighten the BVH ray length.
    const rayLimit=f0>=-PAD_RAY_BIAS&&gap<range?gap:range
    const hit=this.structureHit(p.x,p.y,p.z,d,rayLimit)
    if(hit && (hit.timeOfImpact-PAD_RAY_BIAS<gap-SURFACE_TOLERANCE || f0 < -PAD_RAY_BIAS)){
      gap=Math.max(0,hit.timeOfImpact-PAD_RAY_BIAS)
      n.copy(hit.normal)
      this.hitStructure=true
      this.padCollider = hit.collider
      this.padTarget = supportingVehicle(hit.collider)
      this.padContact.copy(p).addScaledVector(d, gap)
    }
    const k0 = t.liquidKindAt ? t.liquidKindAt(p.x, p.z) : null
    const l0 = t.liquidKindAt && !k0 ? undefined : t.liquidHeightAt?.(p.x, p.z, p.y)
    if(l0!==undefined&&Number.isFinite(l0)){
      const over0=p.y<=l0?0:(p.y-l0)*invNegDy
      // Skip the second angled liquid wave sample whenever the pad is well above liquid relative to
      // both ground gap and pad range (normal overland driving), or when the ray hits at (p.x, p.z).
      if(over0<gap+4&&over0<range*2+4){
        let liquid=l0,lvx=p.x,lvz=p.z,lk=k0
        if(over0>1e-4&&horizSq>1e-10){
          const lx=p.x+d.x*over0,lz=p.z+d.z*over0
          const k1 = t.liquidKindAt ? t.liquidKindAt(lx, lz) : null
          const l1 = t.liquidKindAt && !k1 ? undefined : t.liquidHeightAt?.(lx, lz, p.y)
          if(l1!==undefined&&Number.isFinite(l1)){liquid=l1;lvx=lx;lvz=lz;lk=k1}
        }
        const over=p.y<=liquid?0:(p.y-liquid)*invNegDy
        if(over<gap){
          gap=over
          if (t.liquidNormalAt) t.liquidNormalAt(lvx, lvz, n); else n.set(0, 1, 0)
          this.hitLiquid=true;this.hitStructure=false;this.padTarget=null;this.padCollider=null
          this.hitSubmergedDepth=Math.max(0,liquid-p.y)
          this.hitLiquidKind=lk
          this.hitX=lvx;this.hitZ=lvz
        }
      }
    }
    return gap
  }

  get canEnterSub(): boolean {
    if (!hoverSubMode.value || this.zorbed) return false
    const pos = this.body.translation()
    if (this.terrain.liquidKindAt?.(pos.x, pos.z) === 'lava') return false
    return Number.isFinite(waterSurface(this.terrain, pos.x, pos.z))
      || (!this.wheelsGrounded && headsIntoWater(this.terrain, pos, this.body.linvel(), this.game.world.gravity.y))
  }

  drawCoveredSub(draw: () => void, subOnly = false): void {
    this.study.drawCoveredSub(draw, subOnly)
  }

  protected override bodyMass(): number { return this.cachedMass }

  /** Seconds at rest on moving ice, how far down on the skirt it is (0 afloat, 1 sat), and how far it is off its spot, m. */
  private skirtRest = 0
  private skirtSat = 0
  private readonly skirtOff = { x: 0, z: 0 }

  protected applyForces(dt: number): void {
    if (this.stepPreReady ? this.stepKinematic : this.body.isKinematic()) return
    this.configureMass()
    this.syncBounce()
    const forces=this.padForces
    if (this.jumpCooldown > 0) this.jumpCooldown = Math.max(0, this.jumpCooldown - dt)
    // Inside a zorb ball the craft rides passively: the ball carries it.
    if(this.zorbed){this.clearSubDiveTransition();this.returningToHover=false;this.airBlend=0;resetAirGyroState(this.airArm);this.wasHoverAirborne=false;this.cliffDropLaunch=false;this.wasZorbed=true;this.wheelsGrounded=0;this.airTime=0;this.yawCmd=0;this.yawBrakeRelease=false;this.lastRevEngage=0;this.lastFrontGlow=0;this.lastLeftGlow=0;this.landingFlare=0;this.offCushion=0;forces.fill(0);return}
    if (!this.specialSynced || this.wasZorbed) {
      this.lastSpecial = this.input.special
      this.specialSynced = true
      this.wasZorbed = false
    }
    const b=this.body,rawRot=this.stepPreReady ? this.stepRot : b.rotation(),pos=this.stepPreReady ? this.stepPos : b.translation(),mass=this.cachedMass
    const qx=rawRot.x,qy=rawRot.y,qz=rawRot.z,qw=rawRot.w
    const x2=qx+qx,y2=qy+qy,z2=qz+qz
    const xx=qx*x2,xy=qx*y2,xz=qx*z2,yy=qy*y2,yz=qy*z2,zz=qz*z2,wx=qw*x2,wy=qw*y2,wz=qw*z2
    const up=this.up.set(xy-wz,1-(xx+zz),yz+wx)
    this.syncHullFriction(up.y)
    const down=this.down.set(-up.x,-up.y,-up.z)
    const forward=this.forward.set(-(xz+wy),-(yz-wx),-(1-(xx+yy)))
    const right=this.right.set(1-(yy+zz),xy+wz,xz-wy)
    const v=this.v.copy(this.stepPreReady ? this.liquidState.preV : b.linvel())
    const w=this.w.copy(this.stepPreReady ? this.liquidState.preW : b.angvel())
    const g=Math.max(.01,-this.game.world.gravity.y),scale=g*(1/9.81)
    // The drive's scale (hover.lowGravityDrive): at or above `scale`; what it adds over `scale` acts at the centre of mass.
    const driveScale=hoverDriveScale(scale),driveExtra=driveScale/scale-1
    if (g !== this.lastGravity) { this.lastGravity = g; this.cachedRootScale = Math.sqrt(scale) }
    const rootScale = this.cachedRootScale
    let pressedSpecial = this.input.special !== this.lastSpecial
    this.lastSpecial = this.input.special
    let returnBlend = 0
    if (hoverSubMode.value) {
      const remote = this.zorb.followsRemotePose
      const wasSub = this.wingsOpen
      const surface = wasSub || this.returningToHover ? waterSurface(this.terrain, pos.x, pos.z, pos.y) : -Infinity
      // Blend reserve displacement out as the cushion takes over. Keep the crash timer
      // suspended until the return clears the surface, including while held under a roof.
      if (this.returningToHover && pos.y >= surface + .25) this.returningToHover = false
      if (remote) {
        this.returningToHover = false
        if (wasSub || this.remoteWasSub || (pressedSpecial && this.canEnterSub)) pressedSpecial = false
        this.remoteWasSub = wasSub
      } else if (pressedSpecial && (wasSub || this.canEnterSub)) {
        this.wingsOpen = !wasSub
        this.returningToHover = wasSub && pos.y < surface
        this.deepTime = 0
        pressedSpecial = false
      } else if (!wasSub && !this.returningToHover && this.heldDeep(pos, up, dt)) {
        // A hard landing that leaves the craft deep under water turns it into the sub (#716).
        this.wingsOpen = true
      } else if (wasSub && !Number.isFinite(surface)) {
        const lava = this.terrain.liquidKindAt?.(pos.x, pos.z) === 'lava'
        const groundGap = this.verticalGap(pos.x, pos.y, pos.z)
        const lavaSurface = lava ? this.terrain.liquidHeightAt?.(pos.x, pos.z) ?? -Infinity : -Infinity
        // Keep the morph through a shore crossing until the dry cushion can carry it.
        // At body contact the hover controller also resumes on an inverted landing.
        const reachesDryCushion = !lava && (groundGap <= SURFACE_TOLERANCE ||
          padForce(groundGap, 0, scale) >= mass * g * .35 / 4)
        if (reachesDryCushion || pos.y <= lavaSurface + .25) this.wingsOpen = false
      }
      if (this.wingsOpen) {
        this.creep = false
        const water = wasSub ? surface : waterSurface(this.terrain, pos.x, pos.z, pos.y)
        if (!wasSub) {
          this.subPhysics.reset()
          this.deepTime = 0
          // Trigger the slow, staged hover-to-sub plunge only when entering from hover at or above
          // the water surface (never when already submerged, preserving immediate underwater starts).
          if (Number.isFinite(water) && pos.y >= water - 0.35) {
            this.subDiveDuration = Math.max(0.25, Math.min(4, hoverSubMorphTime.value))
            this.subDiveElapsed = 0
            this.subDiveSeq++
            this.subDiveVent = 0
            this.subDivePlunge = 0
          } else {
            this.clearSubDiveTransition()
          }
        }
        // The hull in water and air: in flight over land too, where it is all air (#716).
        this.subPhysics.apply(b, this.input, this.terrain, pos, g, mass, this.inertia, forward, right, up, v, w, this.duct, dt)
        if (Number.isFinite(water)) {
          this.stepSubDiveTransition(b, pos, water, g, scale, mass, forward, right, up, down, v, w, dt)
        } else {
          this.clearSubDiveTransition()
          forces.fill(0)
        }
        this.wheelsGrounded = 0
        this.airBlend = 0
        this.airTime = 0
        this.offCushion = 0
        resetAirGyroState(this.airArm)
        this.wasHoverAirborne = false
        this.cliffDropLaunch = false
        this.yawCmd = 0
        this.yawBrakeRelease = false
        this.lastRevEngage = 0
        this.lastFrontGlow = 0
        this.lastLeftGlow = 0
        this.landingFlare = 0
        this.jumpFlare = 0
        return
      }
      this.clearSubDiveTransition()
      if (this.returningToHover) {
        returnBlend = THREE.MathUtils.smoothstep(surface - pos.y, -.25, .8)
        // Generic water already supplies the hover hull's ordinary displacement when enabled.
        const buoyancy = returnBuoyancy.value + (waterSinking.value ? 0 : 1)
        this.writer.addForce(this.f.set(0, mass * g * buoyancy * returnBlend, 0))
      }
    } else {
      this.returningToHover = false
      if (this.wingsOpen) {
        this.wingsOpen = false
        this.clearSubDiveTransition()
      }
    }
    const tiltScale=THREE.MathUtils.clamp((-down.y-.05)*5,0,1)
    const padWeight=mass*g*0.25
    const along=v.dot(forward)
    const speedSq=v.x*v.x+v.y*v.y+v.z*v.z
    const speed=speedSq>0?Math.sqrt(speedSq):0
    const creepGate = this.creep ? Math.max(HOVER_CREEP_THRESHOLD, hoverCreepSpeed.value + 1) : HOVER_CREEP_THRESHOLD
    const creeping = this.input.brakes && hoverCreepSpeed.value > 0 && !this.botDriven && !this.object.userData.autopilot && Math.abs(this.input.y) > 0.05 && speedSq <= creepGate * creepGate
    this.creep = creeping
    const throttle=THREE.MathUtils.clamp(this.input.y,0,1)
    const reversing=!this.input.brakes&&this.input.y<0
    const rev=reversing?THREE.MathUtils.clamp(-this.input.y,0,1):0
    const revEngage=rev>0?rev*THREE.MathUtils.clamp((1.5-along)*(2/3),0,1):0
    const slip=v.dot(right)
    // Side thrust acts alongside the duct and steering; power fades toward reverse speed sideways.
    const strafe = this.isLocal && !this.object.userData.autopilot ? this.game.input.hoverStrafeAxis : 0
    const camera = this.game.camera
    let strafeRight = right
    if (strafe && camera?.userData.mouseLookActive === true) {
      const q = camera.quaternion
      const x = 1 - 2 * (q.x * q.x + q.y * q.y)
      const z = -2 * (q.x * q.z + q.w * q.y)
      const lengthSq = x * x + z * z
      // Horizontal right is undefined when the view points straight up or down.
      if (Number.isFinite(lengthSq) && lengthSq > .0025) strafeRight = this.viewRight.set(x, 0, z).multiplyScalar(1 / Math.sqrt(lengthSq))
    }
    const localStrafeRight = strafe && hoverStrafeThrust.value > 0 ? strafe * (strafeRight === right ? 1 : strafeRight.dot(right)) : 0
    const localStrafeFwd = strafe && hoverStrafeThrust.value > 0 ? strafe * (strafeRight === right ? 0 : strafeRight.dot(forward)) : 0
    const maglevFeel = hoverMaglevFeel.value
    const turnBankOn = hoverTurnBank.value > 0 || hoverBrakeTurnBank.value > 0 ? 1 : 0
    let turnRoll = 0
    if (turnBankOn > 0 && up.y > .6) {
      const turning = this.input.brakes ? 1 : Math.min(1, Math.abs(this.input.x) * (1 / .15))
      if (turning > 0) {
        const rate = Math.max(1e-3, hoverTurnRate.value * Math.PI / 180)
        const wantDeg = hoverBankTarget(this.input.x, -w.dot(up) / rate, this.input.brakes, hoverTurnBank.value, hoverBrakeTurnBank.value, hoverBrakeTurnBoost.value)
        turnRoll = (wantDeg / 13) * turning
      }
    }
    let padUpH = 0
    if (up.y > .6) {
      if (up.y >= .85) padUpH = 1
      else { const u = (up.y - .6) * 4; padUpH = u * u * (3 - 2 * u) }
    }
    HOVER_PAD_BIAS_IN.throttle = creeping || this.input.brakes ? 0 : throttle
    HOVER_PAD_BIAS_IN.braking = !creeping && this.input.brakes && along > .5 ? THREE.MathUtils.clamp((along - .5) / 3.5, 0, 1) : 0
    HOVER_PAD_BIAS_IN.speedShare = along > 0 ? THREE.MathUtils.clamp(along / Math.max(1, hoverTopSpeedParam.value), 0, 1) : 0
    HOVER_PAD_BIAS_IN.turnRoll = turnRoll
    HOVER_PAD_BIAS_IN.strafeRight = localStrafeRight
    HOVER_PAD_BIAS_IN.strafeFwd = localStrafeFwd
    HOVER_PAD_BIAS_IN.feel = maglevFeel * padUpH
    const padBias = maglevPadBias(HOVER_PAD_BIAS_IN, DEFAULT_MAGLEV_ATTITUDE, HOVER_PAD_BIAS_OUT)
    // Even when hover.maglevFeel is 0 (production baseline), keep a gentle speed-forward cruise trim (#676).
    const baseForwardPitch = maglevFeel === 0 && !creeping && !this.input.brakes
      ? -maglevSpeedPitchTrim(HOVER_PAD_BIAS_IN.speedShare, throttle) * 0.2 * padUpH
      : 0
    // Left alone on an ice slab adrift, it sits down on its skirt; any input lifts it. The brake alone asks
    // for the same thing, to stay here. The ice leaning further than it can hold lifts it too, and it slides off.
    // On ground that stands still nothing of this runs.
    const adrift=this.movingGround.on
    let sit=0
    if(adrift||this.skirtSat>0){
      // The ice's normal as the pads found it last step. Speed along the ice alone: sitting down is motion too.
      const ice=this.avgNormal,holds=ice.y>ice.length()*Math.cos(skirtHoldDegrees()*Math.PI/180)
      const idle=adrift&&holds&&this.wheelsGrounded>0&&Math.abs(this.input.x)<.05&&Math.abs(this.input.y)<.05&&!strafe&&!pressedSpecial&&v.x*v.x+v.z*v.z<SKIRT_STILL*SKIRT_STILL
      this.skirtRest=idle?this.skirtRest+dt:0
      this.skirtSat=this.skirtRest>=SKIRT_WAIT?Math.min(1,this.skirtSat+dt/SKIRT_SIT):Math.max(0,this.skirtSat-dt/SKIRT_LIFT)
      sit=this.skirtSat*this.skirtSat*(3-2*this.skirtSat)
    }else this.skirtRest=0
    // The pads: each pushes off the surface under it, at its own position.
    let total=0,grounded=0,minPadGap=Infinity,anyPadLiquid=false
    let sumFx=0,sumFy=0,sumFz=0,sumTx=0,sumTy=0,sumTz=0
    const avgNormal=this.avgNormal.set(0,0,0)
    const com=b.worldCom()
    const revTilt=hoverReverseTilt.value
    const hasRevTilt=revEngage>0&&revTilt>0
    const maxPadForce=hoverPadMaxForce.value*scale
    const padCount=this.pads.length<4?this.pads.length:4
    const rampLead=hoverRampLead.value
    const duneCushion=Math.max(0,hoverDuneCushion.value)
    const closingHeadroom=0.75*duneCushion
    const canApproach=tiltScale>0&&rampLead>0
    for(let i=0;i<padCount;i++){
      const pad=this.pads[i]
      const at=this.padPoints[i].set(
        pos.x+right.x*pad.x+up.x*pad.y-forward.x*pad.z,
        pos.y+right.y*pad.x+up.y*pad.y-forward.y*pad.z,
        pos.z+right.z*pad.x+up.z*pad.y-forward.z*pad.z,
      )
      const gap=this.gapAlong(at,down),n=this.hitNormal
      if(gap<minPadGap)minPadGap=gap
      const rx=at.x-com.x,ry=at.y-com.y,rz=at.z-com.z
      const hasSurface = supportingSurfaceVelocity(this.padCollider, this.padContact, HOVER_SURFACE_VEL, this.padTarget)
      const vpx = v.x + (w.y * rz - w.z * ry) - (hasSurface ? HOVER_SURFACE_VEL.x : 0)
      const vpy = v.y + (w.z * rx - w.x * rz) - (hasSurface ? HOVER_SURFACE_VEL.y : 0)
      const vpz = v.z + (w.x * ry - w.y * rx) - (hasSurface ? HOVER_SURFACE_VEL.z : 0)
      const liquidRise=this.hitLiquid?(this.terrain.liquidVerticalSpeedAt?.(this.hitX,this.hitZ)??0):0
      // Real normal pad velocity without finite-difference dt aliasing; widen closing slope damping
      // on genuinely steep dry dunes (> 14 deg) while keeping shallow rolling bumps calm (#1366).
      const steepSlope = this.hitLiquid ? 0 : THREE.MathUtils.smoothstep(0.97 - n.y, 0, 0.04)
      const slopeOpenCap=this.hitLiquid?10:6
      const slopeCloseCap=this.hitLiquid?10:6+10*duneCushion*steepSlope
      const rate=THREE.MathUtils.clamp((vpy-liquidRise)*n.y+THREE.MathUtils.clamp(vpx*n.x+vpz*n.z,-slopeCloseCap,slopeOpenCap),-40,40)
      // Sitting, each pad pushes as if it stood that much higher, so the hull comes down.
      const dryCloseHeadroom = this.hitLiquid ? 0 : closingHeadroom * Math.max(steepSlope, THREE.MathUtils.smoothstep(-vpy, 3, 8))
      let rawForce=padForce(gap+SKIRT_DROP*sit,rate,scale,dryCloseHeadroom)
      if(this.hitStructure && !this.padTarget && n.y>.55 && vpx*n.x+vpz*n.z < -1){
        // Deck seams change slope within a step. Arrest inward pad motion over the
        // remaining normal clearance, allowing for the nose beyond the front pads.
        const closing=-(vpx*n.x+vpy*n.y+vpz*n.z)
        if(closing>0){
          const clearance=Math.max(0,-gap*n.dot(down)-PAD_RAY_BIAS)
          rawForce=Math.max(rawForce,mass*.25*closing/Math.max(dt,2*clearance/closing))
        }
      } else if (!this.hitLiquid && !this.hitStructure && duneCushion > 0 && n.y > 0.55 && gap < 1.9) {
        // Purely dissipative dry-terrain closing arrest (#1366): cushions hard angled touchdowns
        // (vertical closing) and steep dune-foot kinks (slope closing on > 14 deg banks) before
        // the outer skirt/hull edge can slap the slope. Bounded by realClosing so an already-climbing
        // craft is never catapulted, and gated by steepSlope so shallow rolling bumps stay calm.
        const realClosing = -(vpx * n.x + vpy * n.y + vpz * n.z)
        if (realClosing > 3.0) {
          const vertClosing = Math.max(0, -vpy * n.y)
          const slopeClosing = steepSlope > 0 ? Math.max(0, -(vpx * n.x + vpz * n.z)) * steepSlope : 0
          const closing = Math.min(realClosing, vertClosing + slopeClosing)
          if (closing > 3.0) {
            const clearance = Math.max(0.06, -gap * n.dot(down) - 0.24)
            const blend = THREE.MathUtils.smoothstep(closing, 3.0, 7.0) * (1 - THREE.MathUtils.smoothstep(gap, 0.85, 1.9))
            const arrest = (mass * 0.25 * closing) / Math.max(dt * 1.4, (2 * clearance) / closing)
            const arrestCap = maxPadForce * (1 + 1.45 * duneCushion)
            rawForce = Math.max(rawForce, Math.min(arrestCap, arrest * blend * Math.min(1.5, duneCushion)))
          }
        }
      }
      if(hasRevTilt&&rawForce>0){
        if(i<2)rawForce=Math.min(maxPadForce,rawForce*(1+revTilt*revEngage))
        else rawForce*=Math.max(.15,1-revTilt*revEngage)
      }
      const pBias = hasRevTilt ? 0 : (maglevFeel > 0 ? padBias.pitchBias : baseForwardPitch)
      if (rawForce > 0 && (pBias !== 0 || padBias.rollBias !== 0)) {
        const frontSign = pad.z < 0 ? 1 : -1
        const leftSign = pad.x < 0 ? 1 : -1
        const mul = THREE.MathUtils.clamp(1 + frontSign * pBias + leftSign * padBias.rollBias, .25, 1.85)
        const biasCap = rate < 0 && !this.hitLiquid && closingHeadroom > 0 ? maxPadForce * (1 + closingHeadroom) : maxPadForce
        rawForce = Math.min(biasCap, rawForce * mul)
      }
      const surfaceForce=this.hitLiquid?Math.min(rawForce,this.padLiquidCap(gap,padWeight,scale)):rawForce
      const structApproach=canApproach?this.approachForce(at,vpx,vpy,vpz,dt,mass,surfaceForce,rampLead):0
      const duneApproach=canApproach&&duneCushion>0
        ? this.terrainApproachForce(at,vpx,vpy,vpz,dt,mass,maxPadForce*(1+0.25*duneCushion),Math.max(surfaceForce,structApproach),rampLead,duneCushion,pad.z<0)
        : 0
      const approach=Math.max(structApproach,duneApproach)
      const force=vehicleLoad(this.padTarget, Math.max(surfaceForce,approach)*tiltScale, rate, mass, 4, dt, g)
      forces[i]=force;total+=force
      // Repulsion acts between the pad and the surface under it: along that surface's normal.
      if(force>0){
        grounded++
        if(this.hitLiquid)anyPadLiquid=true
        avgNormal.addScaledVector(n,force)
        const pfx=n.x*force,pfy=n.y*force,pfz=n.z*force
        reactAt(this.padTarget, this.padContact, pfx, pfy, pfz, dt)
        sumFx+=pfx;sumFy+=pfy;sumFz+=pfz
        sumTx+=ry*pfz-rz*pfy;sumTy+=rz*pfx-rx*pfz;sumTz+=rx*pfy-ry*pfx
      }
    }
    this.wheelsGrounded=grounded
    if(total>0)avgNormal.normalize()
    else avgNormal.set(0,1,0)
    if (pressedSpecial && grounded > 0 && up.y > .3 && this.jumpCooldown <= 0 && hoverJumpSpeed.value > 0) {
      b.applyImpulse(this.f.copy(up).multiplyScalar(mass * hoverJumpSpeed.value * rootScale), true)
      this.jumpCooldown = hoverJumpCooldown.value
      this.jumpFlare = 1
      this.startJumpFeedback()
    }
    // Slow-speed precision reverse along the local surface tangent while repulsors lift the nose.
    const cushion=THREE.MathUtils.clamp(total/Math.max(1,mass*g*.35),0,1)
    this.lastFrontGlow = padBias.frontGlow * cushion
    this.lastLeftGlow = padBias.leftGlow * cushion
    if(revEngage>0&&cushion>0&&hoverReverseSpeed.value>0){
      const backDir=this.backDir.copy(forward).negate().addScaledVector(avgNormal,forward.dot(avgNormal))
      let bl2=backDir.lengthSq()
      if(bl2<1e-4){backDir.set(-forward.x,0,-forward.z);bl2=backDir.lengthSq()}
      if(bl2>1e-6)backDir.multiplyScalar(1/Math.sqrt(bl2))
      else backDir.set(0,0,1)
      const targetBack=hoverReverseSpeed.value*rev
      const backSpeed=v.dot(backDir)
      const err=targetBack-backSpeed
      const maxRev=hoverReverseThrust.value*scale
      const revForce=THREE.MathUtils.clamp(err*mass*2.5,-maxRev*.5,maxRev)*revEngage*cushion
      sumFx+=backDir.x*revForce;sumFy+=backDir.y*revForce;sumFz+=backDir.z*revForce
      this.lastRevEngage=revEngage*cushion
    }else{
      this.lastRevEngage=0
    }
    // Continuous ground-effect to airborne transition (#664): smooth clearance + temporal blend
    // across gyro damping, auto-leveling, and throttle/steering rotation authority.
    const inLiquid = this.liquidState.wasImmersed || this.liquidState.lavaDepth > 0 || this.liquidState.hullWet > 0 || this.liquidState.hull.mean > 0
    if (inLiquid) this.airTime = 0
    else if (cushion < .15) this.airTime += dt
    else this.airTime = Math.max(0, this.airTime - dt * (1 + 4 * cushion))
    let alt: number
    if (grounded >= 3 && cushion >= .98 && this.airBlend === 0) {
      alt = Number.isFinite(minPadGap) ? minPadGap : 0
      this.groundNormal.copy(avgNormal)
    } else {
      alt = this.verticalGap(pos.x, pos.y, pos.z, this.groundNormal)
    }
    this.watchLanding(dt, cushion, inLiquid || this.hitLiquid, v, rootScale)
    const airTarget = hoverAirTarget(alt, cushion, inLiquid, DEFAULT_HOVER_TRANSITION)
    this.airBlend = inLiquid ? 0 : stepHoverAirBlend(this.airBlend, airTarget, dt, DEFAULT_HOVER_TRANSITION)
    // Shared air-arming latch (#712, #1312, #1366): throttle held continuously across a dune crest
    // counts as coasting rather than nose-down stunt pitch until released or changed in the air.
    // Only driving straight off a sheer cliff edge (alt > 12 m immediately on takeoff with vy < 2)
    // retains held-throttle cliff stunt flips.
    const hoverAirborne = !inLiquid && cushion < 0.15 && alt > DEFAULT_HOVER_TRANSITION.roofClearLo
    if (!hoverAirborne) {
      this.cliffDropLaunch = false
    } else if (!this.wasHoverAirborne) {
      this.cliffDropLaunch = alt > 12 && v.y < 2
    }
    this.wasHoverAirborne = hoverAirborne
    HOVER_ARM_IN.throttle = Math.abs(this.input.y) > 0.05 ? this.input.y : 0
    HOVER_ARM_IN.brakes = this.input.brakes
    stepAirArming(this.airArm, hoverAirborne, dt, HOVER_ARM_IN)
    if (this.cliffDropLaunch && hoverAirborne && this.airBlend > 0.65 && Math.abs(HOVER_ARM_IN.throttle) > 0) {
      if (HOVER_ARM_IN.throttle > 0) this.airArm.forwardArmed = true
      else this.airArm.reverseArmed = true
    }
    const armedAir = armedAirInput(this.airArm, HOVER_ARM_IN, HOVER_ARM_OUT)
    const armedAirPitch = armedAir.throttle
    const lead = (hoverLandingLead.value * DEFAULT_HOVER_TRANSITION.leadScale) / rootScale
    let tImpact = Infinity, lx = pos.x, lz = pos.z
    if (!inLiquid && hoverLandingAssist.value > 0 && cushion < .85 && v.y < -.4 * rootScale && alt > DEFAULT_HOVER_TRANSITION.roofClearLo) {
      const maxLook = lead * 1.4
      tImpact = Math.min(maxLook, (v.y + Math.sqrt(v.y * v.y + 2 * g * alt)) / g)
      for (let k = 0; k < 2; k++) {
        lx = pos.x + v.x * tImpact; lz = pos.z + v.z * tImpact
        const altL = this.verticalGap(lx, pos.y, lz)
        tImpact = Math.min(maxLook, (v.y + Math.sqrt(v.y * v.y + 2 * g * altL)) / g)
      }
      lx = pos.x + v.x * tImpact; lz = pos.z + v.z * tImpact
    }
    HOVER_TRANSITION_IN.clearance = alt
    HOVER_TRANSITION_IN.cushion = cushion
    HOVER_TRANSITION_IN.airBlend = this.airBlend
    HOVER_TRANSITION_IN.airTime = this.airTime
    HOVER_TRANSITION_IN.vy = v.y
    HOVER_TRANSITION_IN.tImpact = tImpact
    HOVER_TRANSITION_IN.leadTime = lead
    HOVER_TRANSITION_IN.rootScale = rootScale
    HOVER_TRANSITION_IN.landingAssist = hoverLandingAssist.value
    HOVER_TRANSITION_IN.stunts = hoverStunts.value
    HOVER_TRANSITION_IN.controlDemand = Math.max(Math.abs(armedAirPitch), Math.abs(this.input.x))
    HOVER_TRANSITION_IN.maglevFeel = maglevFeel
    HOVER_TRANSITION_IN.inLiquid = inLiquid
    const env = hoverTransitionEnvelope(HOVER_TRANSITION_IN, DEFAULT_HOVER_TRANSITION, HOVER_TRANSITION_OUT)
    let alignAngle = 0
    if (env.levelStrength > 0) {
      if (this.groundNormal.lengthSq() > 1e-6) this.groundNormal.normalize()
      else this.groundNormal.set(0, 1, 0)
      if (this.groundNormal.y < .55) {
        const horiz = Math.sqrt(this.groundNormal.x * this.groundNormal.x + this.groundNormal.z * this.groundNormal.z)
        if (horiz < 1e-4) this.groundNormal.set(0, 1, 0)
        else { this.groundNormal.y = horiz * TARGET_NORMAL_Y_RATIO; this.groundNormal.normalize() }
      }
      this.passiveNormal.set(
        this.groundNormal.x * (1 - this.airBlend),
        this.groundNormal.y * (1 - this.airBlend) + this.airBlend,
        this.groundNormal.z * (1 - this.airBlend),
      )
      if (this.passiveNormal.lengthSq() > 1e-6) this.passiveNormal.normalize()
      else this.passiveNormal.set(0, 1, 0)
      if (env.descentLevel > 0) {
        this.verticalGap(lx, pos.y, lz, this.targetNormal)
        if (this.targetNormal.lengthSq() > 1e-6) this.targetNormal.normalize()
        else this.targetNormal.set(0, 1, 0)
        if (this.targetNormal.y < .55) {
          const horiz = Math.sqrt(this.targetNormal.x * this.targetNormal.x + this.targetNormal.z * this.targetNormal.z)
          if (horiz < 1e-4) this.targetNormal.set(0, 1, 0)
          else { this.targetNormal.y = horiz * TARGET_NORMAL_Y_RATIO; this.targetNormal.normalize() }
        }
        this.targetNormal.lerp(this.passiveNormal, 1 - env.descentLevel)
        if (this.targetNormal.lengthSq() > 1e-6) this.targetNormal.normalize()
        else this.targetNormal.set(0, 1, 0)
      } else {
        this.targetNormal.copy(this.passiveNormal)
      }
      const dot = THREE.MathUtils.clamp(up.dot(this.targetNormal), -1, 1)
      alignAngle = Math.acos(dot)
      this.alignAxis.crossVectors(up, this.targetNormal)
      if (this.alignAxis.lengthSq() > 1e-6) this.alignAxis.normalize()
      else if (dot < 0) {
        this.wPerp.copy(w).addScaledVector(up, -w.dot(up))
        if (this.wPerp.lengthSq() > 1e-4) this.alignAxis.copy(this.wPerp).normalize()
        else this.alignAxis.copy(forward)
      } else alignAngle = 0
    }
    // Sideways grip: the field holds the hull against sliding sideways, up to a share of what the
    // pads push; maglevRollTorque converts a bounded share into off-CoM roll into the pull.
    const strafeSlip = strafeRight === right ? slip : v.dot(strafeRight)
    const rightAlign = strafeRight === right ? 1 : strafeRight.dot(right)
    // Brake and steer over ice or snow: nothing to carve on, so it slides on and turns right round (#2059).
    const spinAsked = this.input.brakes && !creeping && this.input.x !== 0 && !this.botDriven && !this.object.userData.autopilot
    if (total > 0 && (spinAsked || this.brakeSpin.weight > 0)) this.brakeSpin.feel(gripAt(this.terrain, pos.x, pos.z, pos.y - this.verticalGap(pos.x, pos.y, pos.z)))
    this.brakeSpin.step(spinAsked, this.input.x, speed, w.dot(up), dt)
    let strafeForceRight = 0
    if (strafe) {
      const authority = THREE.MathUtils.clamp(1 - strafeSlip * strafe / hoverReverseSpeed.value, 0, 1)
      const force = strafe * hoverStrafeThrust.value * driveScale * authority
      sumFx += strafeRight.x * force; sumFy += strafeRight.y * force; sumFz += strafeRight.z * force
      strafeForceRight = force * rightAlign
    }
    let gripForceRight = 0
    if(total>0&&hoverGrip.value>0){
      const gripCap=hoverGripLimit.value*total*(1+driveExtra)
      // While mouse strafing, use the same grip along the selected thrust axis.
      const grip=THREE.MathUtils.clamp(-strafeSlip*mass*hoverGrip.value,-gripCap,gripCap)
      let brakeSteer=0
      if(this.input.brakes && !creeping){
        const ax=Math.abs(this.input.x)
        if(ax>=1)brakeSteer=1
        else if(ax>.05){const u=(ax-.05)*(1/.95);brakeSteer=u*u*(3-2*u)}
      }
      const gScale=grip*THREE.MathUtils.lerp(1,hoverBrakeGripScale.value,brakeSteer)*this.brakeSpin.slide
      sumFx+=strafeRight.x*gScale;sumFy+=strafeRight.y*gScale;sumFz+=strafeRight.z*gScale
      gripForceRight = gScale * rightAlign
      if (strafeRight !== right && this.input.y === 0 && !this.input.brakes) {
        // Use the unused pad grip to settle fore/aft drift while strafing off throttle.
        const drift = v.x * strafeRight.z - v.z * strafeRight.x
        const remainingGrip = Math.sqrt(Math.max(0, gripCap * gripCap - grip * grip))
        const correction = THREE.MathUtils.clamp(-drift * mass * hoverGrip.value, -remainingGrip, remainingGrip)
        sumFx += strafeRight.z * correction
        sumFz -= strafeRight.x * correction
      }
    }
    // Air drag, quadratic, at the centre of pressure: on the hull's axis through the centre of
    // mass and behind it by the fin arm, so it turns the nose into the airflow like a dart's fins
    // (higher, it trims the nose well above its path and flips it backward off a cliff).
    // Grounded cushion drive stays at 1.0 (preserving Moon top speed); airborne aerodynamic drag
    // and tail-fin weathervane torque scale smoothly with world.atmosphere (#37).
    const finArm = hoverFinArm.value * env.finArmScale
    if(speed>0){
      const air=worldAtmosphere.value
      const dkBase=-hoverDragCoefficient()*scale*speed
      const dk=dkBase*hoverAirDragScale(air,this.airBlend)
      const dfx=v.x*dk,dfy=v.y*dk,dfz=v.z*dk
      sumFx+=dfx;sumFy+=dfy;sumFz+=dfz
      const finScale=hoverFinTorqueScale(air)
      if(finScale>0){
        const dkFin=dkBase*finScale
        const ffx=v.x*dkFin,ffy=v.y*dkFin,ffz=v.z*dkFin
        const ch=hoverComHeight.value
        const dpx=pos.x+up.x*ch-forward.x*finArm,dpy=pos.y+up.y*ch-forward.y*finArm,dpz=pos.z+up.z*ch-forward.z*finArm
        const drx=dpx-com.x,dry=dpy-com.y,drz=dpz-com.z
        sumTx+=dry*ffz-drz*ffy;sumTy+=drz*ffx-drx*ffz;sumTz+=drx*ffy-dry*ffx
      }
      // The light world's extra drag (matching its extra thrust, so the top speed holds) at the centre of mass.
      if(driveExtra>0){sumFx+=dfx*driveExtra;sumFy+=dfy*driveExtra;sumFz+=dfz*driveExtra}
    }
    // Gentle horizontal eddy/skirt drag when coasting off-throttle with active pad cushion.
    const drive=creeping?1:Math.max(throttle,revEngage)
    if(total>0&&drive<1){
      const hsSq=v.x*v.x+v.z*v.z
      if(hsSq>1e-8){
        const hs=Math.sqrt(hsSq)
        const decel=hoverCoastDecel(hs,driveScale)*(1-drive)
        if(decel>0){const k=-mass*decel/hs;sumFx+=v.x*k;sumFz+=v.z*k}
      }
    }
    // Sat on its skirt: held to its spot on the ice, with twice the pull the steepest lean it holds on asks for,
    // so that it also stops what was still moving when it sat down.
    const off=this.skirtOff
    if(sit>0&&adrift&&total>0){
      off.x+=v.x*dt;off.z+=v.z*dt
      let ax=-(SKIRT_SPRING*off.x+SKIRT_DAMPING*v.x),az=-(SKIRT_SPRING*off.z+SKIRT_DAMPING*v.z)
      const most=2*g*Math.tan(skirtHoldDegrees()*Math.PI/180)*sit,pull=Math.hypot(ax,az)
      if(pull>most){
        ax*=most/pull;az*=most/pull
        // Dragged, its spot comes along: the spring never holds more than it can pull.
        off.x=-(ax+SKIRT_DAMPING*v.x)/SKIRT_SPRING;off.z=-(az+SKIRT_DAMPING*v.z)/SKIRT_SPRING
      }
      sumFx+=mass*ax;sumFz+=mass*az
    }else off.x=off.z=0
    if(this.standHold&&total>0&&!anyPadLiquid){
      // Cancel downhill gravity along the bank tangent and arrest landing drift until the driver
      // touches a control (#1345), without interfering with vertical cushion settling.
      const nx=avgNormal.x,ny=avgNormal.y,nz=avgNormal.z
      const vn=v.x*nx+v.y*ny+v.z*nz
      const vtx=v.x-vn*nx,vty=v.y-vn*ny,vtz=v.z-vn*nz
      let ax=-g*nx*ny-10*vtx,ay=g*(1-ny*ny)-10*vty,az=-g*nz*ny-10*vtz
      const cap=1.5*g,mag=Math.hypot(ax,ay,az)
      if(mag>cap){const s=cap/mag;ax*=s;ay*=s;az*=s}
      sumFx+=mass*ax;sumFy+=mass*ay;sumFz+=mass*az
    }
    // The rear duct: thrust along the hull, or braking at the duct (trimmed down to CoM when airborne).
    const padDenom=Math.max(1,2*padWeight*.45)
    const frontSupport=THREE.MathUtils.clamp((forces[0]+forces[1])/padDenom,0,1)
    const rearSupport=THREE.MathUtils.clamp((forces[2]+forces[3])/padDenom,0,1)
    let ductForce=0,ductSupport=0
    if(creeping){
      const targetCreep = Math.sign(this.input.y) * hoverCreepSpeed.value * Math.min(1, Math.abs(this.input.y))
      const maxBrake = hoverBrakeForce.value * scale
      const maxFwd = hoverThrust.value * scale
      ductForce = THREE.MathUtils.clamp((targetCreep - along) * mass * 3, -maxBrake, maxFwd)
      ductSupport = ductForce >= 0 ? frontSupport : rearSupport
    }else if(this.input.brakes){
      ductSupport=rearSupport
      ductForce=-hoverBrakeForce.value*scale*THREE.MathUtils.clamp(along*0.5,-1,1)
    }else if(this.input.y<0&&along>.2){
      ductSupport=rearSupport
      ductForce=-hoverBrakeForce.value*scale*rev*THREE.MathUtils.clamp(along*0.5,0,1)
    }else if(this.input.y>0){
      // Keep the forward nose-down duct moment active across wave crests while the cushion still carries the hull (#676).
      ductSupport=Math.max(frontSupport,cushion*0.75)
      ductForce=hoverThrust.value*scale*Math.min(1,this.input.y)
    }
    ductForce *= 1 - returnBlend
    if(ductForce!==0){
      const dy=THREE.MathUtils.lerp(hoverComHeight.value,this.duct.y,ductSupport),dz=this.duct.z
      const ductX=pos.x+up.x*dy-forward.x*dz,ductY=pos.y+up.y*dy-forward.y*dz,ductZ=pos.z+up.z*dy-forward.z*dz
      const tfx=forward.x*ductForce,tfy=forward.y*ductForce,tfz=forward.z*ductForce
      const trx=ductX-com.x,try_=ductY-com.y,trz=ductZ-com.z
      sumFx+=tfx;sumFy+=tfy;sumFz+=tfz
      sumTx+=try_*tfz-trz*tfy;sumTy+=trz*tfx-trx*tfz;sumTz+=trx*tfy-try_*tfx
      // The light world's extra thrust or braking (hover.lowGravityDrive) at the centre of mass: it pitches nothing.
      if(driveExtra>0){sumFx+=tfx*driveExtra;sumFy+=tfy*driveExtra;sumFz+=tfz*driveExtra}
    }
    if(sumFx!==0||sumFy!==0||sumFz!==0)this.writer.addForce(this.f.set(sumFx,sumFy,sumFz))
    // Rudders in the duct's stream turn the hull about its own up axis toward the asked yaw rate.
    // At high speed (> 18 m/s), ease brake-turn boost smoothly as sideways slip grows so holding
    // brake + throttle + full turn carves a fast sweeping drift without whipping 180-230 degrees.
    const I=this.inertia
    let boost=this.input.brakes && this.input.x!==0?hoverBrakeTurnBoost.value:1
    if (boost > 1 && speed > 18) {
      const slipRatio = Math.min(1, Math.abs(slip) / Math.max(speed, 1))
      const ease = THREE.MathUtils.clamp((slipRatio - 0.35) / 0.45, 0, 1)
      const speedMix = THREE.MathUtils.clamp((speed - 18) / 10, 0, 1)
      boost = THREE.MathUtils.lerp(boost, 1.0, ease * speedMix * 0.85 * this.brakeSpin.assist)
    }
    const yawRateNow=w.dot(up)
    const normalRate=Math.max(0,hoverTurnRate.value*Math.PI/180)
    const yawInput = returnBlend > 0
      ? THREE.MathUtils.clamp(this.input.x + this.input.w * returnBlend, -1, 1)
      : this.input.x
    const targetYaw=-yawInput*normalRate*boost
    // Carry brake-decel arrest through the release tail of a brake-turn so high-speed drift taps
    // stop cleanly without overshooting (#473), while plain steering keeps its silky release glide (#676).
    const steeringActive = Math.abs(this.input.x) > 0.05
    if (this.input.brakes && steeringActive) this.yawBrakeRelease = true
    else if (!this.input.brakes && steeringActive) this.yawBrakeRelease = false
    const brakeRamp = this.input.brakes || this.yawBrakeRelease
    this.yawCmd=stepYawCommand(this.yawCmd,targetYaw,brakeRamp,dt,DEFAULT_YAW_COMMAND)
    if (Math.abs(this.yawCmd) < 0.05 && !this.input.brakes) this.yawBrakeRelease = false
    const yaw=THREE.MathUtils.clamp((this.yawCmd-yawRateNow)*YAW_TRACK,-YAW_ACCEL_MAX,YAW_ACCEL_MAX)*I.y
    // Continuous gyro damper: smoothly blended across cushion, mid-air flight, and landing alignment.
    const damper = hoverStabiliser.value * env.damperScale
    const pitchRate = w.dot(right), rollRate = w.dot(forward)
    let pitchT = -pitchRate * damper * I.x
    let rollT = -rollRate * damper * I.z
    if (returnBlend > 0) {
      // Like the Jet in hover, stick input acts directly on attitude, even with no forward flow.
      const tilt = Math.sin(returnTilt.value * THREE.MathUtils.DEG2RAD)
      pitchT += ((-this.input.y * tilt - forward.y) * 9 - pitchRate * 4.5) * I.x * returnBlend
      rollT += ((this.input.x * tilt + right.y) * 9 - rollRate * 4.5) * I.z * returnBlend
    }
    if (maglevFeel > 0 && total > 0 && up.y > .6 && env.groundAuthority > 0) {
      let upH = 1
      if (up.y < .85) { const u = (up.y - .6) * 4; upH = u * u * (3 - 2 * u) }
      const hold = env.groundAuthority * upH
      if (hold > 0) {
        const rn = right.dot(avgNormal)
        const has = -Math.asin(rn < -1 ? -1 : rn > 1 ? 1 : rn)
        HOVER_ROLL_IN.turnRoll = turnRoll
        HOVER_ROLL_IN.turnEnabled = turnBankOn
        HOVER_ROLL_IN.strafeRight = localStrafeRight
        HOVER_ROLL_IN.lateralGripForce = gripForceRight
        HOVER_ROLL_IN.strafeForce = strafeForceRight
        HOVER_ROLL_IN.bankRad = has
        HOVER_ROLL_IN.rollRate = rollRate
        HOVER_ROLL_IN.rollInertia = I.z
        HOVER_ROLL_IN.authority = hold
        HOVER_ROLL_IN.gravityScale = scale
        HOVER_ROLL_IN.driveScale = driveScale
        HOVER_ROLL_IN.feel = maglevFeel
        rollT += maglevRollTorque(HOVER_ROLL_IN, DEFAULT_MAGLEV_ATTITUDE)
      }
    } else if ((hoverTurnBank.value > 0 || hoverBrakeTurnBank.value > 0) && total > 0 && up.y > .6 && env.groundAuthority > 0) {
      // Legacy scripted bank spring when hover.maglevFeel is 0.
      const turning = this.input.brakes ? 1 : Math.min(1, Math.abs(this.input.x) * (1 / .15))
      if (turning > 0) {
        const rate = Math.max(1e-3, hoverTurnRate.value * Math.PI / 180)
        const want = hoverBankTarget(this.input.x, -w.dot(up) / rate, this.input.brakes, hoverTurnBank.value, hoverBrakeTurnBank.value, hoverBrakeTurnBoost.value) * THREE.MathUtils.DEG2RAD
        const asked = Math.min(1, Math.abs(want) / BANK_ASKED) * turning
        if (asked > 0) {
          let upH = 1
          if (up.y < .85) { const u = (up.y - .6) * 4; upH = u * u * (3 - 2 * u) }
          const hold = env.groundAuthority * upH
          if (hold > 0) {
            // The bank it has, from the ground under the pads: right side down is positive.
            const rn = right.dot(avgNormal)
            const has = -Math.asin(rn < -1 ? -1 : rn > 1 ? 1 : rn)
            let accel = THREE.MathUtils.clamp(BANK_STIFFNESS * (want - has) - BANK_DAMPING * rollRate, -BANK_ACCEL_MOST, BANK_ACCEL_MOST)
            if (Math.abs(has) > BANK_STOP && accel * has > 0) accel = 0
            rollT += accel * hold * asked * I.z
          }
        }
      }
    }
    if (env.airControlGain > 0) {
      const pitch = -armedAirPitch * hoverAirPitch.value * THREE.MathUtils.DEG2RAD * env.airRateScale
      const roll = this.input.x * hoverAirRoll.value * THREE.MathUtils.DEG2RAD * env.airRateScale
      pitchT += (pitch - pitchRate) * Math.abs(armedAirPitch) * env.airControlGain * I.x
      rollT += (roll - rollRate) * Math.abs(this.input.x) * env.airControlGain * I.z
    }
    if (hoverAirPitchGuard.value > 0 && up.y > .15 && env.lowAirGuard > 0) {
      let upGuard = 1
      if (up.y < .4) { const u = (up.y - .15) * 4; upGuard = u * u * (3 - 2 * u) }
      const guardScale = hoverAirPitchGuard.value * env.lowAirGuard * upGuard * I.x
      if (pitchRate < 0) pitchT += -pitchRate * 3.8 * guardScale
      if (forward.y < -.17) pitchT += (-.17 - forward.y) * 7 * guardScale
      // Symmetric high-speed nose-up pitch-back damper over wave crests and rough bumps (#676).
      if (speed > 25) {
        if (pitchRate > 0) pitchT += -pitchRate * 3.0 * guardScale
        if (forward.y > .14) pitchT -= (forward.y - .14) * 6.0 * guardScale
      }
    }
    // Physical water-keel roll-righting torque when capsized or steeply rolled in water (#676):
    // strictly hydrodynamic torque (zero teleports, never fires on dry land or in lava).
    if (!this.wingsOpen && this.liquidState.lavaDepth === 0 && up.y < 0.6) {
      const waterY = waterSurface(this.terrain, pos.x, pos.z, pos.y)
      if (Number.isFinite(waterY)) {
        const subDepth = waterY - pos.y
        const waterImmerse = THREE.MathUtils.clamp((subDepth + 0.35) / 0.85, 0, 1)
        if (waterImmerse > 0) {
          let keelErr = Math.atan2(right.y, up.y)
          if (up.y < -0.98 && Math.abs(right.y) < 0.05) keelErr = (rollRate < 0 ? -1 : 1) * Math.PI
          const keelAccel = THREE.MathUtils.clamp(keelErr * 16 - rollRate * 4.5, -28, 28)
          rollT += keelAccel * waterImmerse * I.z
        }
      }
    }
    if (env.levelStrength > 0) {
      const errPitch = this.alignAxis.dot(right) * alignAngle
      const errRoll = this.alignAxis.dot(forward) * alignAngle
      const alphaPitch = THREE.MathUtils.clamp(env.levelStiffness * errPitch - env.levelDamping * pitchRate, -env.levelLimit, env.levelLimit)
      const alphaRoll = THREE.MathUtils.clamp(env.levelStiffness * errRoll - env.levelDamping * rollRate, -env.levelLimit, env.levelLimit)
      pitchT += alphaPitch * I.x
      rollT += alphaRoll * I.z
      const flareDrive = (env.descentLevel + .25 * env.passiveLevel) * Math.min(2, Math.max(0, hoverLandingAssist.value))
      this.landingFlare = THREE.MathUtils.clamp(flareDrive * Math.min(1.5, alignAngle * 1.2 + Math.sqrt(pitchRate * pitchRate + rollRate * rollRate) * .2), 0, 1.5)
    } else {
      this.landingFlare = Math.max(0, this.landingFlare - dt * 4)
    }
    this.writer.addTorque(this.f.set(
      up.x*yaw+right.x*pitchT+forward.x*rollT+sumTx,
      up.y*yaw+right.y*pitchT+forward.y*rollT+sumTy,
      up.z*yaw+right.z*pitchT+forward.z*rollT+sumTz,
    ))
  }

  override update(dt:number,alpha:number):void {
    super.update(dt,alpha)
    const rest=this.zorbed
    const activeSub = !!hoverSubMode.value && this.wingsOpen
    const simulated=this.stepPreReady ? !this.stepKinematic : !this.body.isKinematic()
    this.remoteJumpWait = Math.max(0, this.remoteJumpWait - dt)
    if (!rest) {
      if (!this.remoteSpecialSynced) {
        this.lastRemoteSpecial = this.input.special
        this.remoteSpecialSynced = true
      } else if (!simulated && this.input.special !== this.lastRemoteSpecial) {
        this.lastRemoteSpecial = this.input.special
        if (!activeSub && !this.lastRenderedSub) {
          this.jumpFlare = 1
          // The streamed jump toggle can arrive after liftoff. The interpolated hull
          // centre cannot reconstruct the four contact points at the instant it fired.
          if (this.zorb.followsRemotePose && !this.object.userData.materializing && hoverJumpSpeed.value > 0) this.startJumpFeedback()
        }
      }
      if (simulated) this.lastRemoteSpecial = this.input.special
    } else {
      this.remoteSpecialSynced = false
    }
    // Remote proxies mirror the same timed transition FX envelope when entering sub over water (#701).
    if (!simulated) {
      const atNow = this.object.position
      if (activeSub && !rest) {
        if (!this.lastRenderedSub) {
          const water = waterSurface(this.terrain, atNow.x, atNow.z)
          if (Number.isFinite(water) && atNow.y >= water - 0.35) {
            this.subDiveDuration = Math.max(0.25, Math.min(4, hoverSubMorphTime.value))
            this.subDiveElapsed = 0
            this.subDiveSeq++
            this.subDiveVent = 0
            this.subDivePlunge = 0
          } else {
            this.clearSubDiveTransition()
          }
        }
        if (this.subDiveElapsed >= 0 && this.subDiveDuration > 0) {
          this.subDiveElapsed += Math.max(0, dt)
          const water = waterSurface(this.terrain, atNow.x, atNow.z)
          if (this.subDiveElapsed >= this.subDiveDuration || !Number.isFinite(water)) {
            this.clearSubDiveTransition()
          } else {
            this.updateSubDiveFxEnvelope(this.subDiveElapsed / this.subDiveDuration, water - atNow.y)
          }
        }
      } else {
        this.clearSubDiveTransition()
      }
    }
    this.lastRenderedSub = activeSub
    const data = this.object.userData
    data.hoverJumpWash = !hoverJumpFeedback.value || rest || activeSub ? 0 : Math.max(0, data.hoverJumpWash - dt / 0.75)
    this.jumpFlare = activeSub ? 0 : Math.max(0, this.jumpFlare - dt * 2.5)
    // Hidden non-local bots skip purely-visual study/pad/plume/water-outlet updates.
    if (!this.object.visible && !this.isLocal) return
    this.study.setSubMode(activeSub && !rest, rest ? 0 : this.subPlaneView(activeSub && simulated, dt), dt)
    const at=this.object.position
    const ventingSubPads = !rest && activeSub && simulated && this.subDiveVent > 0.01
    if(rest||(activeSub&&!ventingSubPads)){
      this.padPush[0]=this.padPush[1]=this.padPush[2]=this.padPush[3]=0
    }else if(ventingSubPads){
      const gravY=this.game.world.gravity.y
      const padWeight=this.cachedMass*Math.max(.01,-gravY)*0.25
      const invWeight=1/Math.max(1,padWeight)
      for(let i=0;i<4;i++){
        this.padPush[i]=THREE.MathUtils.clamp(this.padForces[i]*invWeight-1+0.35*this.subDiveVent,-.7,2.4)
      }
    }else{
      // Each pad's effort against holding its share of the weight: 0 holding it, 1 pushing twice
      // as hard, -0.7 (dim) carrying nothing. A craft this machine simulates shows the force its
      // pads pushed on the last step; a remote copy works it out from its drawn pose.
      const gravY=this.game.world.gravity.y
      const scale=gravityScale(gravY)
      const padWeight=this.cachedMass*Math.max(.01,-gravY)*0.25
      const invWeight=1/Math.max(1,padWeight)
      const q=this.object.quaternion
      let down=this.down,tiltScale=0
      if(!simulated){
        down=this.down.set(0,-1,0).applyQuaternion(q)
        tiltScale=THREE.MathUtils.clamp((-down.y-.05)*5,0,1)
      }
      for(let i=0;i<4;i++){
        const pad=this.pads[i]
        if(!pad){this.padPush[i]=0;continue}
        let force:number
        if(simulated)force=this.padForces[i]
        else{
          const gap=this.gapAlong(this.point.copy(pad).applyQuaternion(q).add(at),down)
          const raw=padForce(gap,0,scale)
          force=(this.hitLiquid?Math.min(raw,this.padLiquidCap(gap,padWeight,scale)):raw)*tiltScale
        }
        const frontSign = pad.z < 0 ? 1 : -1
        const leftSign = pad.x < 0 ? 1 : -1
        const glowBias = simulated ? frontSign * this.lastFrontGlow + leftSign * this.lastLeftGlow : 0
        this.padPush[i]=THREE.MathUtils.clamp(force*invWeight-1+(i<2?.45*this.lastRevEngage:0)+glowBias+this.landingFlare,-.7,3)
      }
    }
    const ground=rest?0:this.verticalGap(at.x,at.y,at.z)
    const braking=this.input.brakes||this.input.y<0
    this.study.update(rest?0:this.input.x,rest?0:Math.max(0,this.input.y),!rest&&braking,!rest,dt,ground,this.padPush,this.jumpFlare,headlightLevel(this.game.scene),sampleBodyHeadlight(this.object,dt))
    // Under water its rear thrust and pad fields turn to propulsors, each as it goes under.
    this.study.plume.mesh.visible=!rest
    if(!rest)this.study.plume.setWater(this.terrain,dt)
  }

  protected override applyColors():void {
    // The base constructor tints before the body exists.
    this.study?.setColors(this.colors.body,this.colors.accent,this.colors.trim)
  }
  /**
   * Counts a touchdown on the cushion (#1159). The pads catch the craft over about ten steps, too softly for the
   * crash rule, so it is found here: they take the weight again after real time off it, over ground, not liquid.
   */
  private watchLanding(dt: number, cushion: number, liquid: boolean, v: THREE.Vector3, rootScale: number): void {
    if (liquid) { this.offCushion = 0; return }
    if (cushion < .15) {
      this.offCushion += dt
      this.closing = -v.dot(this.groundNormal)
      return
    }
    // Still being caught. A brush in passing, over a crest or a kerb, does not end the drop as a landing.
    if (cushion < .98) return
    const least = hoverLandingDrop.value * Math.max(4, hoverJumpSpeed.value) * rootScale
    if (this.offCushion > .35 && least > 0 && this.closing > least) {
      this.object.userData.hoverLandSpeed = this.closing
      this.object.userData.hoverLandSeq = (this.object.userData.hoverLandSeq ?? 0) + 1
    }
    this.offCushion = 0
  }

  private startJumpFeedback(): void {
    if (this.zorb.followsRemotePose) {
      if (this.remoteJumpWait > 0) return
      this.remoteJumpWait = hoverJumpCooldown.value
    }
    this.object.userData.hoverJumpSeq = ++this.jumpSeq
    this.object.userData.hoverJumpWash = hoverJumpFeedback.value ? 1 : 0
  }

  /**
   * True once the top of the hull has stayed `hover.sub.autoDepth` under the water for
   * `hover.sub.autoHold` seconds (#716). Rising above `hover.sub.autoReset` starts the count
   * again, so waves, wakes and splashes at the surface never switch modes.
   */
  private heldDeep(pos: RAPIER.Vector, up: THREE.Vector3, dt: number): boolean {
    // Whichever way up it lies after a crash, the hull's highest point is what must be under.
    const b = this.study.bounds
    const top = up.y >= 0 ? b.max.y : b.min.y
    const depth = waterSurface(this.terrain, pos.x + up.x * top, pos.z + up.z * top) - (pos.y + up.y * top)
    if (!(depth > hoverSubAutoReset.value)) { this.deepTime = 0; return false }
    if (depth >= hoverSubAutoDepth.value) this.deepTime += Math.max(0, dt)
    if (this.deepTime < hoverSubAutoHold.value) return false
    this.deepTime = 0
    return true
  }

  /**
   * Stern plane deflection to draw, radians (#716). The craft this machine flies shows its
   * flight computer's command; a remote craft shows the same law worked from its drawn motion,
   * without the lead term, so other players see its planes move with its path.
   */
  private subPlaneView(simulated: boolean, dt: number): number {
    if (simulated) return this.subPhysics.planeDeflection
    const at = this.object.position
    if (!this.planeViewSet || !(dt > 0)) {
      this.planeViewSet = true
      this.planeViewAt.copy(at)
      this.planeViewVel.set(0, 0, 0)
      this.planeViewFwd.set(0, 0, -1).applyQuaternion(this.object.quaternion)
      this.planeViewUp.set(0, 1, 0).applyQuaternion(this.object.quaternion)
      return this.planeViewDeflection
    }
    // A remote craft's drawn pose is interpolated and jittery frame to frame, so its velocity is
    // smoothed over about 0.3 s before the planes' law reads it.
    const step = Math.min(dt, .5)
    const k = 1 - Math.exp(-step / .3)
    const vx = (at.x - this.planeViewAt.x) / dt, vy = (at.y - this.planeViewAt.y) / dt, vz = (at.z - this.planeViewAt.z) / dt
    this.planeViewAt.copy(at)
    const vel = this.planeViewVel
    vel.x += (vx - vel.x) * k; vel.y += (vy - vel.y) * k; vel.z += (vz - vel.z) * k
    // The hull's axes get the same smoothing, so the lag cancels in the angle between them.
    const q = this.object.quaternion
    const fwdNow = this.planeViewScratch.set(0, 0, -1).applyQuaternion(q)
    const fwd = this.planeViewFwd.lerp(fwdNow, k).normalize()
    const upNow = this.planeViewScratch.set(0, 1, 0).applyQuaternion(q)
    const upAxis = this.planeViewUp.lerp(upNow, k).normalize()
    const along = vel.dot(fwd)
    let alpha = along >= 0 ? attackAngle(along, vel.dot(upAxis)) : Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1))
    // The same climb or dive its pilot's E/Q asks for under water (HoverSubPhysics).
    const trim = THREE.MathUtils.clamp(this.input.z, -1, 1)
    if (along >= 0 && trim !== 0 && waterSurface(this.terrain, at.x, at.z) - at.y > .3) {
      const path = Math.atan2(vel.y, Math.hypot(vel.x, vel.z)), maxPull = hoverSubPlanePull.value * THREE.MathUtils.DEG2RAD
      alpha -= THREE.MathUtils.clamp(trim * hoverSubClimbAngle.value * THREE.MathUtils.DEG2RAD - path, -maxPull, maxPull)
    }
    this.planeViewDeflection = planeCommand(this.planeViewDeflection, alpha, 0, along, hoverSubPlaneGearing.value, 0,
      hoverSubPlaneLimit.value * THREE.MathUtils.DEG2RAD, hoverSubPlaneRate.value * THREE.MathUtils.DEG2RAD, step)
    return this.planeViewDeflection
  }

  protected override onShiftBy(dx: number, dz: number): void {
    if (this.planeViewSet) {
      this.planeViewAt.x += dx
      this.planeViewAt.z += dz
    }
  }

  protected override onTeleportPose(_linvel: THREE.Vector3): void {
    this.planeViewSet = false
  }

  private clearSubDiveTransition(): void {
    this.subDiveElapsed = -1
    this.subDiveDuration = 0
    this.subDiveVent = 0
    this.subDivePlunge = 0
  }

  private updateSubDiveFxEnvelope(u: number, depth: number): void {
    const nearWater = 1 - THREE.MathUtils.smoothstep(-depth, 2.2, 5.5)
    const ventEnv = Math.sin(Math.PI * THREE.MathUtils.clamp(u / 0.50, 0, 1))
    const ventAbove = 1 - THREE.MathUtils.smoothstep(depth, 0.25, 1.35)
    this.subDiveVent = THREE.MathUtils.clamp(ventEnv * nearWater * ventAbove, 0, 1)
    const plungeEnv = Math.sin(Math.PI * THREE.MathUtils.smoothstep(u, 0.24, 0.96))
    const plungeBand = THREE.MathUtils.smoothstep(depth, -1.1, 0.05) * (1 - THREE.MathUtils.smoothstep(depth, 1.8, 3.6))
    this.subDivePlunge = THREE.MathUtils.clamp(plungeEnv * plungeBand, 0, 1)
  }

  /**
   * Staged hover-to-sub surface dive (#701): progressively vents the four repulsor cushions
   * (bow ahead of stern so the nose dips dramatically into the waves), then blends into a
   * weighted bow-first submersion surge that yields immediately to player E surface input.
   */
  private stepSubDiveTransition(
    b: RAPIER.RigidBody, pos: RAPIER.Vector, water: number, g: number, scale: number, mass: number,
    forward: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3, down: THREE.Vector3,
    v: THREE.Vector3, w: THREE.Vector3, dt: number,
  ): void {
    const forces = this.padForces
    if (this.subDiveElapsed < 0 || this.subDiveDuration <= 0) {
      forces.fill(0)
      this.subDiveVent = 0
      this.subDivePlunge = 0
      return
    }
    this.subDiveElapsed += Math.max(0, dt)
    if (this.subDiveElapsed >= this.subDiveDuration) {
      this.clearSubDiveTransition()
      forces.fill(0)
      return
    }
    const u = this.subDiveElapsed / this.subDiveDuration
    const depth = water - pos.y
    this.updateSubDiveFxEnvelope(u, depth)

    // Stage 1 (u = 0..0.48): bleed cushion pressure progressively, front pads ahead of rear pads.
    const frontVent = 1 - THREE.MathUtils.smoothstep(u, 0.0, 0.34)
    const rearVent = 1 - THREE.MathUtils.smoothstep(u, 0.04, 0.48)
    const frontScale = frontVent * Math.sqrt(frontVent)
    const rearScale = rearVent * Math.sqrt(rearVent)
    const tiltScale = THREE.MathUtils.clamp((-down.y - 0.05) * 5, 0, 1)
    if (rearScale > 0.005 && tiltScale > 0) {
      const com = b.worldCom()
      const padWeight = mass * g * 0.25
      const maxPadForce = hoverPadMaxForce.value * scale
      const padCount = this.pads.length < 4 ? this.pads.length : 4
      let sumFx = 0, sumFy = 0, sumFz = 0, sumTx = 0, sumTy = 0, sumTz = 0
      for (let i = 0; i < padCount; i++) {
        const pad = this.pads[i]
        const padScale = pad.z < 0 ? frontScale : rearScale
        if (padScale <= 0.005) { forces[i] = 0; continue }
        const at = this.padPoints[i].set(
          pos.x + right.x * pad.x + up.x * pad.y - forward.x * pad.z,
          pos.y + right.y * pad.x + up.y * pad.y - forward.y * pad.z,
          pos.z + right.z * pad.x + up.z * pad.y - forward.z * pad.z,
        )
        const gap = this.gapAlong(at, down), n = this.hitNormal
        const rx = at.x - com.x, ry = at.y - com.y, rz = at.z - com.z
        const hasSurface = supportingSurfaceVelocity(this.padCollider, this.padContact, HOVER_SURFACE_VEL, this.padTarget)
        const vpx = v.x + (w.y * rz - w.z * ry) - (hasSurface ? HOVER_SURFACE_VEL.x : 0)
        const vpy = v.y + (w.z * rx - w.x * rz) - (hasSurface ? HOVER_SURFACE_VEL.y : 0)
        const vpz = v.z + (w.x * ry - w.y * rx) - (hasSurface ? HOVER_SURFACE_VEL.z : 0)
        const liquidRise = this.hitLiquid ? (this.terrain.liquidVerticalSpeedAt?.(this.hitX, this.hitZ) ?? 0) : 0
        const rate = THREE.MathUtils.clamp((vpy - liquidRise) * n.y + THREE.MathUtils.clamp(vpx * n.x + vpz * n.z, -10, 10), -40, 40)
        const raw = padForce(gap, rate, scale)
        const capped = this.hitLiquid ? Math.min(raw, this.padLiquidCap(gap, padWeight, scale)) : raw
        const force = vehicleLoad(this.padTarget, Math.min(maxPadForce, capped * padScale * tiltScale), rate, mass, padCount, dt, g)
        forces[i] = force
        if (force > 0) {
          const fx = n.x * force, fy = n.y * force, fz = n.z * force
          reactAt(this.padTarget, this.padContact, fx, fy, fz, dt)
          sumFx += fx; sumFy += fy; sumFz += fz
          sumTx += ry * fz - rz * fy
          sumTy += rz * fx - rx * fz
          sumTz += rx * fy - ry * fx
        }
      }
      if (sumFx !== 0 || sumFy !== 0 || sumFz !== 0) {
        this.writer.addForce(this.f.set(sumFx, sumFy, sumFz))
        this.writer.addTorque(this.f.set(sumTx, sumTy, sumTz))
      }
    } else {
      forces.fill(0)
    }

    // Stage 2 (u = 0.24..0.96): heavy bow-first submersion surge as the hull slices beneath the waves.
    const plungeEnv = Math.sin(Math.PI * THREE.MathUtils.smoothstep(u, 0.24, 0.96))
    const allowDive = 1 - THREE.MathUtils.smoothstep(this.input.z, 0.05, 0.35)
    const waterTouch = THREE.MathUtils.smoothstep(depth, -1.0, 0.15)
    const depthFade = 1 - THREE.MathUtils.smoothstep(depth, 2.2, 4.4)
    const surge = plungeEnv * allowDive * waterTouch * depthFade
    if (surge > 0.005) {
      const diveForce = -0.62 * g * mass * surge
      const diveDamp = -1.1 * v.y * mass * plungeEnv * waterTouch * depthFade
      this.writer.addForce(this.f.set(0, diveForce + diveDamp, 0))
      const pitchFade = 1 - THREE.MathUtils.smoothstep(depth, 0.6, 2.4)
      const noseGap = THREE.MathUtils.clamp(forward.y + 0.24, 0, 0.55)
      const plungePitchT = -3.2 * this.inertia.x * surge * pitchFade * noseGap
      if (plungePitchT !== 0) {
        this.writer.addTorque(this.f.copy(right).multiplyScalar(plungePitchT))
      }
    }
  }

  override setParked(parked: boolean): void {
    super.setParked(parked)
    if (parked) {
      this.padForces.fill(0)
      this.resetTransientState()
    }
  }

  private resetTransientState(): void {
    this.clearSubDiveTransition()
    this.subPhysics.reset()
    this.deepTime = 0
    this.returningToHover = false
    this.planeViewSet = false
    this.planeViewDeflection = 0
    this.remoteJumpWait = 0
    this.object.userData.hoverJumpWash = 0
    this.offCushion = 0
    this.wingsOpen = false
    this.remoteWasSub = false
    this.lastRenderedSub = false
    this.specialSynced = false
    this.wasZorbed = false
    this.remoteSpecialSynced = false
    this.jumpCooldown = 0
    this.jumpFlare = 0
    this.airBlend = 0
    this.airTime = 0
    resetAirGyroState(this.airArm)
    this.wasHoverAirborne = false
    this.cliffDropLaunch = false
    this.brakeSpin.reset()
    this.yawCmd = 0
    this.yawBrakeRelease = false
    this.lastRevEngage = 0
    this.lastFrontGlow = 0
    this.lastLeftGlow = 0
    this.landingFlare = 0
  }
  override resetForWorld(): void {
    super.resetForWorld()
    this.padForces.fill(0)
    this.resetTransientState()
    this.study.resetMotion()
  }
  override teleport(position: THREE.Vector3, heading = 0): void {
    this.resetTransientState()
    super.teleport(position,heading)
  }
  override dispose(): void {
    this.study.dispose()
    retire(this.study.object)
    super.dispose()
  }
}
