import type { VehicleSurfaceResponse } from './wetBounce'
import { waterSinking } from './buoyancy'
import { ballast, jetSubMode } from '../../shared/jetSubParams'
import { jetLiquidAttitude, jetLiquidDepth, jetLiquidFloat, jetLiquidSpinDrag, jetLiquidTumble, jetLiquidTurnRate, jetLiquidWobble } from '../../shared/jetLiquidParams'
/** How firmly a held attitude input pulls the Jet's spin toward its asked rate under a liquid, per second. */
const TURN_GAIN=6
import { JET_WATERLINE, jetSubConfig, SubPhysics } from './hover/subPhysics'
import { jetHoverBrakeTurn } from '../../shared/previewParams'
import * as THREE from 'three/webgpu'
import type { Game } from '../core/Game'
import type { Terrain } from '../world/Terrain'
import { RAPIER } from '../core/physics'
import { defineParam, jetRepulsors, jetCatchDuration, vehicleOmniTireCollision, worldAtmosphere } from '../../shared/params'
import { defaultPreset, definePresets } from '../../shared/presets'
import { Vehicle } from './Vehicle'
import { GameJet } from './jetgen/GameJet'
import { jetScale } from './jetgen/size'
import { stepTailFold, tailFoldWanted, type TailFoldQuery } from './jetgen/tailFoldState'
import { BodyWriter } from './bodyWrite'
import { RayCaster } from './rayCast'
import { addWheelSurface, reactAt, supportingSurfaceVelocity, supportingVehicle, vehicleLoad } from './chassis/VehicleContact'
import { castWheelGround } from './chassis/WheelContact'
import { progressiveSuspensionLoad } from './chassis/WheelSuspension'
import { frictionCircle } from './chassis/BrushDrivetrain'
import { reliefArm } from './chassis/ChassisStability'
import { BrakeSpinState, type SpinTyreOut } from './chassis/BrakeSpin'
import { gripAt } from './surfaceGrip'
import {
  createOmniTireResult,
  createOmniTireWheels,
  createOmniWheelContacts,
  solveOmniTireContacts,
  type OmniTireContext,
  type OmniTireWheel,
  type OmniWheelContact,
} from './chassis/OmniTireContact'

export const jetHoverDrag = defineParam({id:'jet.hoverDrag',label:'Hover drag',group:'Jet',scope:'world',default:.01,min:.005,max:.015,step:.0001})
/**
 * Flight drag, the original's per-step coefficient (VhiclJet.cs 195: a velocity change of
 * -v * drag * density every physics step). It sets the top speed: at sea level full thrust
 * (2 x weight) balances it at about 19.4 / (drag * 1.225 * 50) m/s, half thrust at half that.
 * Original Syn3h shipped 0.0001 (about 3 km/s: no practical limit), Mars Explorer 0.001 (about 320 m/s).
 * The default puts full throttle near 110 m/s and hands-off half throttle near 55.
 */
export const jetDrag = defineParam({id:'jet.drag',label:'Flight drag',group:'Jet',scope:'world',default:.0029,min:.0001,max:.01,step:.0001})
export const jetSteer = defineParam({id:'jet.steer',label:'Steering',group:'Jet',scope:'world',default:28,min:5,max:45,step:1})
export const jetLift = defineParam({id:'jet.lift',label:'Lift',group:'Jet',scope:'world',default:.75,min:.1,max:.9,step:.01})
/**
 * Pitch and roll authority of the reaction thrusters in a vacuum, in the units of the control
 * surfaces' authority (which reach about 0.86 at the stall speed at sea level). Scaled by the
 * share of air missing, so they do nothing on an Earthlike world.
 */
const JET_THRUSTER_AUTHORITY=.85
/** Per second: how fast the moving parts follow the stick (the input smoothing's rate, Vhicl.cs 269). */
const CONTROL_GLIDE=10
/**
 * The angles of attack (radians) the weathervane leaves alone in pitch: positive lift AoA
 * (nose above the velocity vector, local.y < 0 and pitchError < 0, where the original's lift
 * coefficient saturates at 0.3) and negative AoA (flow above the nose, pitchError > 0).
 */
const JET_LIFT_BAND_ABOVE=.3
const JET_LIFT_BAND_BELOW=.05
/**
 * While thrust vectoring holds the pitch (Jet.vectorShare), the wing's stall angle of attack
 * (sine 0.65) moves out by up to this much: the nose can lead the flight path well past the
 * stall and the wing keeps its lift, so a vectored pull still flies a loop.
 */
const JET_VECTOR_STALL_EASE=.35
export const jetStall = defineParam({id:'jet.stall',label:'Stall speed',group:'Jet',scope:'world',default:20,min:1,max:39,step:1})
// Digital keys otherwise demand a near-loop from a half-second tap in the full-size port.
// 1 is the original's authority. 0.3 was chosen before the jet had any damping (a half-second
// tap pitched the nose about 100 degrees); with pitch and roll damping it is safe this high.
export const jetControlResponse = defineParam<number>({id:'jet.controlResponse',label:'Control response',group:'Jet',scope:'world',default:.75,min:.1,max:1,step:.05})
// Not in Mira: its Throttle axis was momentary (VhiclMe.cs 16), so keyboard hover was climb or fall.
// Hands-off hover thrust always balances weight. This damps vertical speed on top: 1 holds
// altitude when no throttle key is down, 0 keeps the momentum. 0 by default since issue 74
// (owner, v26.11.3004: "It's more fun if it continues moving up and down after I apply the
// thrusters"); it was on for the demo before that. The slider keeps it available.
export const jetHoverHold = defineParam<number>({id:'jet.hoverHold',label:'Hover altitude hold',group:'Jet',scope:'world',default:0,min:0,max:1,step:.05})
// terra.jet.prefab flightThrustFactor=2: full throttle pushes at twice the jet's weight, and
// Mira's drag barely opposes it, so speed keeps building. Lower this for a slower jet.
export const jetFlightThrust = defineParam<number>({id:'jet.flightThrust',label:'Flight thrust',group:'Jet',scope:'world',default:2,min:.25,max:3,step:.05})
export const jetNeutralThrottle = defineParam<number>({id:'jet.neutralThrottle',label:'Neutral flight throttle',group:'Jet',scope:'world',default:.5,min:0,max:1,step:.05})
/**
 * Stability (not in the original, whose sideslip block VhiclJet.cs 185-189 is commented out).
 * Each scales with airspeed and air density, like the control surfaces, and each can go to 0
 * for the original's raw behaviour. Units are torque per unit of error per kilogram at full
 * authority.
 *  - weathervane: turns the nose into the airflow (yaw and pitch toward the velocity), so the
 *    jet cannot settle flying tail-first and a stalled jet recovers.
 *  - pitch and roll damping: oppose pitch and roll rates, so a held stick makes a steady loop
 *    or roll rather than a run-away tumble.
 *  - roll level: brings the wings level when no roll is held.
 *  - turn yaw: the rudder A and D add to their roll, for a coordinated turn.
 */
export const jetWeathervane = defineParam<number>({id:'jet.weathervane',label:'Weathervane',group:'Jet',scope:'world',default:7,min:0,max:20,step:.5})
export const jetPitchDamping = defineParam<number>({id:'jet.pitchDamping',label:'Pitch damping',group:'Jet',scope:'world',default:1.5,min:0,max:10,step:.25})
export const jetRollDamping = defineParam<number>({id:'jet.rollDamping',label:'Roll damping',group:'Jet',scope:'world',default:2.75,min:0,max:10,step:.25})
export const jetRollLevel = defineParam<number>({id:'jet.rollLevel',label:'Roll levelling',group:'Jet',scope:'world',default:1.5,min:0,max:6,step:.25})
export const jetTurnYaw = defineParam<number>({id:'jet.turnYaw',label:'Coordinated turn yaw',group:'Jet',scope:'world',default:1.2,min:0,max:4,step:.1})
/**
 * Entering flight below flying speed: the hover lift fades out as airspeed rises to this share
 * of the stall speed, and vertical speed is damped meanwhile, so switching to flight while
 * climbing or hovering does not leave the jet stalled and tumbling. 0 is the original's sudden
 * handover.
 */
export const jetHandover = defineParam<number>({id:'jet.handover',label:'Flight handover lift',group:'Jet',scope:'world',default:1.3,min:0,max:2,step:.05})
/**
 * Q in hover: a controlled descent at up to this sink rate (m/s), never a driven dive. The
 * original's Q set hover lift to zero (VhiclMe.cs 18-21: throttle (axis + 1) / 2), a free fall;
 * this port had made it push down at twice the jet's weight.
 */
export const jetDescentRate = defineParam<number>({id:'jet.descentRate',label:'Hover descent rate',group:'Jet',scope:'world',default:8,min:1,max:30,step:.5})
// How far the main nozzle swivels, as a share of VhiclJet.cs 161-162 (20 degrees of pitch at a
// standstill, easing to 5 at speed). Below stall speed the wings have little authority, so this
// is what steers the jet there. It is separate from jet.controlResponse, which only scales the
// aerodynamic control torques.
export const jetVectorResponse = defineParam<number>({id:'jet.vectorResponse',label:'Thrust vectoring',group:'Jet',scope:'world',default:.3,min:.1,max:1,step:.05})
/**
 * Thrust-vectoring pitch (issue 74): torque per kilogram at full pitch input and full throttle,
 * added to the control surfaces in flight. It scales with the throttle and not with airspeed, so
 * at full throttle the nose can be pulled well past the flight path, to vertical from a crawl and
 * on round past 90 degrees from the direction of travel. The weathervane and damping stay, so a
 * held pull is a loop with the nose well ahead of the path, not a tumble; the rate fade
 * (jet.vectorMaxRate) keeps it there. 0 is the aerodynamic jet alone.
 */
export const jetVectorPitch = defineParam<number>({id:'jet.vectorPitch',label:'Vectoring pitch torque',group:'Jet',scope:'world',default:12,min:0,max:30,step:.5})
/** Degrees per second of pitch rate at which the vectoring pitch torque has faded to nothing. */
export const jetVectorMaxRate = defineParam<number>({id:'jet.vectorMaxRate',label:'Vectoring max pitch rate',group:'Jet',scope:'world',default:120,min:30,max:360,step:5})
/** Handling presets for the Jet's Handling dropdown. Default is the settings above. */
const JET_HANDLING = ['jet.steer', 'jet.controlResponse', 'jet.vectorResponse', 'jet.vectorPitch', 'jet.stall', 'jet.lift', 'jet.flightThrust', 'jet.pitchDamping', 'jet.rollDamping']
export const JET_PRESETS = definePresets('Jet', [
  defaultPreset(JET_HANDLING, 'Default', 'The standard jet.'),
  { name: 'Gentle', description: 'Softer controls and a lower stall speed: easier to fly slowly and to keep level, and slower in a straight line.', values: { 'jet.steer': 18, 'jet.controlResponse': 0.5, 'jet.vectorResponse': 0.2, 'jet.vectorPitch': 7, 'jet.stall': 14, 'jet.lift': 0.75, 'jet.flightThrust': 1.5, 'jet.pitchDamping': 2.5, 'jet.rollDamping': 2.25 } },
  { name: 'Sharp', description: 'Quick controls, strong thrust vectoring and more thrust: it snaps round and climbs hard, and stalls a little sooner.', values: { 'jet.steer': 34, 'jet.controlResponse': 1, 'jet.vectorResponse': 0.6, 'jet.vectorPitch': 18, 'jet.stall': 20, 'jet.lift': 0.88, 'jet.flightThrust': 2.5, 'jet.pitchDamping': 2.0, 'jet.rollDamping': 3.25 } },
])
/**
 * Q and E work the jet's lift and thrust axis: lift and lower in hover mode, more and less
 * forward thrust in flight mode, the same axis R and F drive. 1 is E up and Q down, matching the
 * roam camera; -1 swaps them. The owner asked for these keys on 15 November 2026.
 */
export const JET_LIFT_KEYS: 1 | -1 = 1
/** Seconds between two taps of E or Q that latch the flight throttle at full or idle. */
export { jetDoubleTap } from '../core/ThrottleLatch'
/** Hover mode yaw torque factor per kilogram (doubled from 4 so hover turning stays nimble). */
export const jetHoverYaw = defineParam<number>({ id: 'jet.hoverYaw', label: 'Hover yaw rate', group: 'Jet', scope: 'world', default: 8, min: 1, max: 20, step: .5 })
/** Height above ground at which jet landing gear deploys at low speed or in hover (metres). */
export const jetGearDeployHeight = defineParam<number>({ id: 'jet.gearDeployHeight', label: 'Gear deploy height (m)', group: 'Jet', scope: 'world', default: 8, min: 2, max: 30, step: .5 })
/** Forward trajectory lookahead (s) that deploys landing gear before intersecting terrain. */
export const jetGearLookahead = defineParam<number>({ id: 'jet.gearLookahead', label: 'Gear landing lookahead (s)', group: 'Jet', scope: 'world', default: 2.5, min: .5, max: 6, step: .1 })
const clamp = THREE.MathUtils.clamp
const lerp = (a:number,b:number,t:number)=>THREE.MathUtils.lerp(a,b,clamp(t,0,1))
/** Hover self-righting torque per degree of tilt per kg, with a small-angle floor. */
export const HOVER_RIGHTING_PER_MASS = 0.2
export const HOVER_RIGHTING_MIN_DEG = 15
const HOVER_RIGHTING_COS_SQ = Math.cos(HOVER_RIGHTING_MIN_DEG * (Math.PI / 180)) ** 2
const RIGHTING_SCRATCH = new THREE.Vector3()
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
    const rad = Math.acos(clamp(up.y / Math.sqrt(lenSq), -1, 1))
    const d = rad * (180 / Math.PI)
    if (d > deg) deg = d
  }
  // Hover and low speed handover share this assist. Never overpower the
  // fixed strength of the pilot's thrust controls, even in dense air.
  const scale = deg * HOVER_RIGHTING_PER_MASS * mass * Math.min(1, worldAtmosphere.value)
  // up x (0, 1, 0) = (-up.z, 0, up.x)
  return out.set(-up.z * scale, 0, up.x * scale)
}

export function nextJetCatch(remaining: number, wasFlying: boolean, carrying: boolean, dt: number): number {
  if (!carrying) return 0
  return wasFlying ? jetCatchDuration.value : Math.max(0, remaining - dt)
}

export interface JetGearQuery {
  hoverMode: boolean
  zorbed: boolean
  gearContact: boolean
  deployed: boolean
  size: number
  position: { x: number; y: number; z: number }
  velocity: { x: number; y: number; z: number }
  terrain: Pick<Terrain, 'heightAt'>
  groundY?: number
  deployHeight?: number
  lookahead?: number
}

/**
 * Intelligent landing gear rule across hover and flight modes: stay stowed well above ground,
 * stay down while in ground contact, deploy near terrain or when a shallow landing approach or
 * hover descent will intersect terrain within the lookahead horizon. Steep high-speed flight
 * dives (#661) suppress forward lookahead so aerobatic dives do not pop landing gear aloft.
 */
export function shouldDeployJetGear(q: JetGearQuery): boolean {
  if (q.zorbed) return false
  if (q.gearContact) return true
  const clearance = q.position.y - (q.groundY ?? q.terrain.heightAt(q.position.x, q.position.z))
  const deployH = Math.max(2.5 * q.size, q.deployHeight ?? jetGearDeployHeight.value)
  const retractH = deployH + 3
  const horizSq = q.velocity.x * q.velocity.x + q.velocity.z * q.velocity.z
  const speedSq = horizSq + q.velocity.y * q.velocity.y
  const sink = -q.velocity.y
  const maxLandingSink = q.deployed ? 26 : 22
  const maxGlideTanSq = q.deployed ? 0.38 : 0.30
  // In flight mode, a fast steep dive (excessive vertical sink rate or downward glide path
  // steeper than ~29 deg above 30 m/s) is aerobatic diving rather than a landing approach (#661).
  const steepFlightDive = !q.hoverMode && (
    sink > maxLandingSink ||
    (speedSq > 900 && sink > 6 && sink * sink > horizSq * maxGlideTanSq)
  )
  if (q.hoverMode || (horizSq <= 1225 && !steepFlightDive)) {
    if (clearance <= (q.deployed ? retractH : deployH)) return true
  } else if (!steepFlightDive) {
    if (clearance <= (q.deployed ? 4.5 * q.size : 3.5 * q.size) && q.velocity.y <= 1) return true
  }
  if (!steepFlightDive && (q.velocity.y < -0.5 || clearance <= 45)) {
    if (speedSq > 0.25) {
      const horizon = (q.lookahead ?? jetGearLookahead.value) * (q.deployed ? 1.15 : 1)
      const margin = (q.deployed ? 2.5 : 1.8) * q.size
      const stepT = horizon * (1 / 6)
      for (let i = 1; i <= 6; i++) {
        const t = i * stepT
        const px = q.position.x + q.velocity.x * t
        const py = q.position.y + q.velocity.y * t
        const pz = q.position.z + q.velocity.z * t
        if (py - q.terrain.heightAt(px, pz) <= margin) return true
      }
    }
  }
  return false
}
const hullVertices = new Float32Array([-1.086619, -0.316382, -1.978747, 0.0, 0.543169, -2.110775, 0.0, -0.324233, -3.398361, 0.0, 0.482615, 1.50864, -3.851598, 0.125607, 1.143191, 0.0, -0.589476, -2.522558, 0.0, -0.636839, 0.479384, 0.0, -0.166176, 2.98234, -2.551439, 0.855675, 3.431675, 1.086619, -0.316382, -1.978747, 3.851598, 0.125607, 1.143191, 2.551439, 0.855675, 3.431675])
const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
/** The main nozzle, where flight thrust acts, at the design size (scaled by the jet's size). */
const NOZZLE_AT_DESIGN = new THREE.Vector3(0,0,2.971839)
/**
 * Tricycle landing-gear strut origins in design body space (scaled by `jet.size`), matching the
 * deployed gear footprint (`-0.58 - 0.703 = -1.283`, identical to `REST_HEIGHT.jet` and `gearCollider`).
 */
const GEAR_STRUTS: readonly (readonly [number, number, number])[] = [
  [0, -0.58, -1.75],
  [-1.45, -0.58, 1.15],
  [1.45, -0.58, 1.15],
]
const GEAR_STRUT_REST = 0.703
const GEAR_STRUT_TRAVEL = 0.22
const GEAR_STRUT_EXTRA = 0.08
const GEAR_GRIP = 1.2
const GEAR_ROLL_RELIEF = 0.55
const SPIN_OUT: SpinTyreOut = { side: 0, along: 0, drive: 0 }
/** Turn damping (1/s) left to a Jet spinning on its wheels over ice or snow (#2059). */
const GEAR_SPIN_DAMPING = 0.2
/** How much harder the hover thrusters turn it in such a spin, near `vehicle.spinRate`. */
const HOVER_SPIN_YAW = 1.5
/** Design-scale tricycle landing-gear wheel dimensions and inset safety bump-stop clearances (#1365). */
const GEAR_WHEEL_RADIUS = 0.24
const GEAR_WHEEL_HALF_WIDTH = 0.14
const GEAR_COLLIDER_OMNI_INSET_X = 1.35
const GEAR_COLLIDER_OMNI_INSET_Z = 1.40
const GEAR_COLLIDER_OMNI_CLEARANCE = 0.045
const GEAR_OMNI_STIFFNESS = 0.78
const GEAR_OMNI_GROUND_MIN = 0.35
const GEAR_RAY_ORIGIN = { x: 0, y: 0, z: 0 }
const GEAR_RAY_DIR = { x: 0, y: -1, z: 0 }
const GEAR_ARM_SCRATCH = { x: 0, y: 0, z: 0 }
const JET_SURFACE_VEL = { x: 0, y: 0, z: 0 }
const JET_OMNI_CTX = {} as OmniTireContext
const JET_OMNI_OUT = createOmniTireResult()

interface GearStrutSample {
  target: RAPIER.RigidBody | null
  collider: RAPIER.Collider | null
  hit: boolean
  toi: number
  px: number; py: number; pz: number
  nx: number; ny: number; nz: number
}

/** Mira VhiclJet.cs 84-211, terra.jet.prefab and CoreSettings.cs 52-56. */
export class Jet extends Vehicle {
  /** The tip of the nose cone, which scales with the airframe: the bumper winch (issue 452). */
  override noseLocal(out: THREE.Vector3): THREE.Vector3 { const size = this.size ?? 1; return out.set(0, -0.02 * size, -3.5 * size) }
  /** Rear tow-hitch point behind the main nozzle, scaling with the airframe (issue 475). */
  override towHitchLocal(out: THREE.Vector3): THREE.Vector3 { const size = this.size ?? 1; return out.set(0, -0.05 * size, 3.1 * size) }
  readonly kind = 'jet' as const
  /** Liquid effects (issue 498): its downwash works the water under it. */
  override liquidAir(): 'cushion' | 'downwash' | null { return 'downwash' }
  /** Camera distance: the original's 5 at the design size, scaled with the jet. */
  readonly camOffset: number
  /**
   * Uniform scale from the design to jet.length (jetgen/size.ts): the model, collider, gear,
   * nozzle, eye, camera and effect points. Mass and inertia stay the original's.
   */
  readonly size: number
  private readonly cachedMass: number
  private readonly subPhysics = new SubPhysics(jetSubConfig)
  /** Under a liquid with its engines dead (issue 632, jet.liquidFloat), this step and the last. */
  private immersed = false
  /**
   * The wandering tumble's clock and phase: seconds since this dive began, and the heading the Jet
   * had as it went under. Both come from the Jet's own state, so the owner, every viewer's copy and
   * a replay of the same dive tumble alike (a vehicle's id is set only on remote copies).
   */
  private tumbleClock = 0
  private tumblePhase = 0
  /** Under a liquid its engines are dead: no thrust to hear (audio/index.ts reads this). */
  override get thrustMuted(): boolean { return this.immersed }
  private readonly cachedInertia = new THREE.Vector3()
  private readonly nozzlePosition: THREE.Vector3
  readonly ridePosition = new THREE.Object3D()
  private readonly model: GameJet
  private gearAmount = 0
  /** The gear amount and omni-mode the collider was last synchronized to. It starts disabled. */
  private colliderGear = 0
  private colliderOmni = false
  /** Active omni-angle landing-gear tire contacts and max penetration depth from the last fixed step (#1365). */
  omniTireContacts = 0
  omniTireDepth = 0
  private readonly omniWheels: OmniTireWheel[] = createOmniTireWheels(GEAR_STRUTS.length)
  private readonly omniWheelContacts: OmniWheelContact[] = createOmniWheelContacts(GEAR_STRUTS.length)
  protected override hasTireSolidContact(): boolean { return this.omniTireContacts > 0 }
  /** Keep altitude hold off after materialization until gear contact or positive lift input. */
  private holdReleased = false
  private freshHoldRelease = false
  releaseHoverHold():void {this.holdReleased=true;this.freshHoldRelease=true}
  private colliderHasGroundContact(collider: RAPIER.Collider): boolean {
    let touching = false
    this.game.world.contactPairsWith(collider, other => {
      if (touching) return
      this.game.world.contactPair(collider, other, manifold => {
        if (touching || Math.abs(manifold.normal().y) < 0.5) return
        for (let i = 0; i < manifold.numSolverContacts(); i++) {
          if (manifold.solverContactDist(i) <= 0.02) { touching = true; break }
        }
      })
    })
    return touching
  }
  /** What the jet comes down on: the ground, or an ice slab adrift over it (#1019) that it is above. */
  private readonly footing = { heightAt: (x: number, z: number): number => {
    const ground = this.terrain.heightAt(x, z), slab = this.terrain.floeTopAt?.(x, z) ?? -Infinity
    return slab > ground && slab < this.stepPos.y ? slab : ground
  } }
  /** Brake and steer spins on the wheels, on ice and snow (#2059). */
  private readonly brakeSpin = new BrakeSpinState()
  private gearHasContact():boolean { return this.colliderHasGroundContact(this.gearCollider) }
  private readonly rays = new RayCaster(GEAR_STRUTS.length + 1)
  private readonly gearStruts: readonly GearStrutSample[] = GEAR_STRUTS.map(() => ({
    target: null, collider: null, hit: false, toi: 0, px: 0, py: 0, pz: 0, nx: 0, ny: 1, nz: 0,
  }))
  private rayDeckY = -Infinity
  /** Cast one landing-gear ground ray through shared WheelContact filters (`EXCLUDE_SENSORS`). */
  private castGearRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, reach: number, slot: number): RAPIER.RayColliderIntersection | null {
    GEAR_RAY_ORIGIN.x = ox; GEAR_RAY_ORIGIN.y = oy; GEAR_RAY_ORIGIN.z = oz
    GEAR_RAY_DIR.x = dx; GEAR_RAY_DIR.y = dy; GEAR_RAY_DIR.z = dz
    return castWheelGround(this.rays, this.game.world, GEAR_RAY_ORIGIN, GEAR_RAY_DIR, reach, this.body, slot)
  }
  /** Sample all three tricycle landing-gear struts along body-down for true surface normals. */
  private probeGearGround(
    p: RAPIER.Vector,
    r00: number, r10: number, r20: number,
    r01: number, r11: number, r21: number,
    r02: number, r12: number, r22: number,
  ): boolean {
    const s = this.size
    const reach = (GEAR_STRUT_REST + GEAR_STRUT_EXTRA) * s
    const dx = -r01, dy = -r11, dz = -r21
    let any = false
    let deckY = -Infinity
    for (let k = 0; k < GEAR_STRUTS.length; k++) {
      const st = GEAR_STRUTS[k]
      const lx = st[0] * s, ly = st[1] * s, lz = st[2] * s
      const ox = p.x + r00 * lx + r01 * ly + r02 * lz
      const oy = p.y + r10 * lx + r11 * ly + r12 * lz
      const oz = p.z + r20 * lx + r21 * ly + r22 * lz
      const hit = this.castGearRay(ox, oy, oz, dx, dy, dz, reach, k)
      const out = this.gearStruts[k]
      out.collider = hit ? hit.collider : null
      out.target = hit ? supportingVehicle(hit.collider) : null
      if (hit && hit.normal.y > 0.35) {
        out.hit = true
        out.toi = hit.timeOfImpact
        out.px = ox + dx * hit.timeOfImpact
        out.py = oy + dy * hit.timeOfImpact
        out.pz = oz + dz * hit.timeOfImpact
        out.nx = hit.normal.x
        out.ny = hit.normal.y
        out.nz = hit.normal.z
        if (out.py > deckY) deckY = out.py
        any = true
      } else {
        out.hit = false
      }
    }
    this.rayDeckY = deckY
    return any
  }
  private omniGroundContact(k: number): OmniWheelContact | null {
    const wheel = this.omniWheelContacts[k]
    return this.omniTireContacts > 0 && wheel.hit && wheel.ny > GEAR_OMNI_GROUND_MIN ? wheel : null
  }
  /**
   * On-gear progressive oleo damping (`WheelSuspension.progressiveSuspensionLoad`) and true-surface-normal
   * taxi/landing rollout traction (`BrushDrivetrain.frictionCircle`) so sloped ramps and hillsides never
   * slide the Jet sideways while static rest height stays pinned to `REST_HEIGHT.jet`.
   */
  private applyGearRollout(
    dt: number,
    velNow: RAPIER.Vector, rawW: RAPIER.Vector,
    r00: number, r10: number, r20: number,
    r01: number, r11: number, r21: number,
    r02: number, r12: number, r22: number,
    mass: number, weight: number, liftUnload: number, isThrusting: boolean,
  ): void {
    const s = this.size
    const restLen = GEAR_STRUT_REST * s
    const travel = GEAR_STRUT_TRAVEL * s
    const share = mass / GEAR_STRUTS.length
    const g = weight / mass
    const com = this.body.worldCom()
    // During a standing drop one wheel can land well before the others.
    // Share the parking brake among the struts that can actually apply it.
    let brakeShare = share
    if (this.standHold && this.omniTireContacts > 0) {
      let supports = 0
      for (let k = 0; k < GEAR_STRUTS.length; k++) {
        if (this.gearStruts[k].hit || this.omniGroundContact(k)) supports++
      }
      if (supports) brakeShare = mass / supports
    }
    let gfx = 0, gfy = 0, gfz = 0, gtx = 0, gty = 0, gtz = 0
    for (let k = 0; k < GEAR_STRUTS.length; k++) {
      const st = this.gearStruts[k]
      const owc = this.omniGroundContact(k)
      const useOmni = owc !== null
      if (!useOmni && !st.hit) continue
      const px = useOmni ? owc.px : st.px
      const py = useOmni ? owc.py : st.py
      const pz = useOmni ? owc.pz : st.pz
      const nx = useOmni ? owc.nx : st.nx
      const ny = useOmni ? owc.ny : st.ny
      const nz = useOmni ? owc.nz : st.nz
      const rx = px - com.x, ry = py - com.y, rz = pz - com.z
      const target = useOmni ? owc.target : st.target
      const collider = useOmni ? owc.collider : st.collider
      const point = { x: px, y: py, z: pz }
      const hasSurface = supportingSurfaceVelocity(collider, point, JET_SURFACE_VEL, target)
      const vx = velNow.x - (hasSurface ? JET_SURFACE_VEL.x : 0), vy = velNow.y - (hasSurface ? JET_SURFACE_VEL.y : 0), vz = velNow.z - (hasSurface ? JET_SURFACE_VEL.z : 0)
      const pvx = vx + rawW.y * rz - rawW.z * ry
      const pvy = vy + rawW.z * rx - rawW.x * rz
      const pvz = vz + rawW.x * ry - rawW.y * rx
      const vN = pvx * nx + pvy * ny + pvz * nz
      const comp = st.hit ? restLen - st.toi : 0
      // Pure one-way progressive touchdown compression damper when omni-tire contact is inactive;
      // when omni-tire contact owns this wheel, solveOmniTireContacts already applies overdamped normal arrest.
      let oleo = 0
      if (!useOmni && vN < -0.25 && comp > -0.05 * s) {
        const damper = -vN * share * 3.8
        const bumpComp = Math.max(0, (comp - travel * 0.5) / (travel * 0.5))
        oleo = Math.min(share * g * 4, progressiveSuspensionLoad(0, damper, 0, bumpComp, 0, 1.5))
      }
      oleo = vehicleLoad(target, oleo, vN, mass, GEAR_STRUTS.length, dt, g)
      // Project hull forward (-Z) into the true surface tangent plane to separate rollout from sideways slip.
      const fDotN = -r02 * nx - r12 * ny - r22 * nz
      let tfx = -r02 - fDotN * nx, tfy = -r12 - fDotN * ny, tfz = -r22 - fDotN * nz
      const tfLen = Math.hypot(tfx, tfy, tfz)
      if (tfLen > 1e-4) { tfx /= tfLen; tfy /= tfLen; tfz /= tfLen } else { tfx = -r02; tfy = -r12; tfz = -r22 }
      let trx = tfy * nz - tfz * ny, try_ = tfz * nx - tfx * nz, trz = tfx * ny - tfy * nx
      const trLen = Math.hypot(trx, try_, trz)
      if (trLen > 1e-4) { trx /= trLen; try_ /= trLen; trz /= trLen } else { trx = r00; try_ = r10; trz = r20 }

      // Use translational velNow for tangent slip so on-pad hover yaw turning is never fought by strut yaw damping.
      const vFwd = vx * tfx + vy * tfy + vz * tfz
      const vSide = vx * trx + vy * try_ + vz * trz
      const normalSupport = useOmni ? owc.normalForce : oleo
      const strutLoad = Math.max(normalSupport, share * g * ny * liftUnload)
      let side = 0, along = 0
      if (strutLoad > 0 && liftUnload > 0) {
        // Resist lateral velocity and cross-slope gravity projection (+g * try_ opposes -g * try_ downhill).
        side = (-vSide * brakeShare * 9.0 + brakeShare * g * try_) * liftUnload
        if (this.standHold || this.input.brakes || (!isThrusting && Math.abs(vFwd) < 2.5)) {
          const brakeGain = this.standHold || this.input.brakes ? 6.0 : 3.0
          along = (-vFwd * brakeShare * brakeGain + brakeShare * g * tfy) * liftUnload
        } else {
          along = -vFwd * share * 0.15 * liftUnload
        }
        const keep = frictionCircle(side, along, GEAR_GRIP * strutLoad)
        side *= keep
        along *= keep
        const ground = gripAt(this.terrain, px, pz, py)
        this.brakeSpin.feel(ground)
        if (this.brakeSpin.weight > 0) {
          // The brakes work the left and right wheels apart, on each wheel's own speed over the ice.
          const strut = GEAR_STRUTS[k], c = this.body.localCom()
          SPIN_OUT.side = side; SPIN_OUT.along = along; SPIN_OUT.drive = 0
          this.brakeSpin.tyre(SPIN_OUT, strut[0] * s - c.x, strut[2] * s - c.z, 1, 0,
            pvx * trx + pvy * try_ + pvz * trz, pvx * tfx + pvy * tfy + pvz * tfz, share, dt, 0, GEAR_GRIP * ground * strutLoad * liftUnload, false)
          side = SPIN_OUT.side; along = SPIN_OUT.along
        }
      }
      const nFx = nx * oleo, nFy = ny * oleo, nFz = nz * oleo
      const tFx = trx * side + tfx * along
      const tFy = try_ * side + tfy * along
      const tFz = trz * side + tfz * along
      reactAt(target, point, nFx + tFx, nFy + tFy, nFz + tFz, dt)
      gfx += nFx + tFx; gfy += nFy + tFy; gfz += nFz + tFz
      gtx += ry * nFz - rz * nFy; gty += rz * nFx - rx * nFz; gtz += rx * nFy - ry * nFx
      const arm = reliefArm(rx, ry, rz, r01, r11, r21, GEAR_ROLL_RELIEF, GEAR_ARM_SCRATCH)
      gtx += arm.y * tFz - arm.z * tFy; gty += arm.z * tFx - arm.x * tFz; gtz += arm.x * tFy - arm.y * tFx
    }
    if (gfx !== 0 || gfy !== 0 || gfz !== 0) this.writer.addForce(this.vBuf5.set(gfx, gfy, gfz))
    if (gtx !== 0 || gty !== 0 || gtz !== 0) this.writer.addTorque(this.torqueScratch.set(gtx, gty, gtz))
  }
  private readonly gearCollider: RAPIER.Collider
  private readonly smoothed = new THREE.Vector4()
  private readonly invQ = new THREE.Quaternion()
  private wasFlying = false
  private catchRemaining = 0
  private readonly vBuf1 = new THREE.Vector3()
  private readonly vBuf2 = new THREE.Vector3()
  private readonly vBuf3 = new THREE.Vector3()
  private readonly vBuf4 = new THREE.Vector3()
  private readonly vBuf5 = new THREE.Vector3()
  private bodyWriter: BodyWriter | null = null
  /** Per-step writes to the body without per-call garbage (bodyWrite.ts), for the body it has now. */
  private get writer(): BodyWriter {
    const w = this.bodyWriter
    return w && w.body === this.body ? w : (this.bodyWriter = new BodyWriter(this.body, this.game.world, this.state))
  }
  private readonly vBuf6 = new THREE.Vector3()
  private readonly inputVecBuf = new THREE.Vector4()
  private readonly inputCopy = new THREE.Vector4()
  private readonly vectorBuf = new THREE.Vector4()
  private readonly torqueScratch = new THREE.Vector3()
  private readonly torqueOut = new THREE.Vector3()
  private lastAir = NaN
  private cachedInvSqrtAir = 1
  private readonly gearQuery: JetGearQuery = {
    hoverMode: true, zorbed: false, gearContact: false, deployed: false, size: 1,
    position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, terrain: null as unknown as Terrain,
  }
  /**
   * Stick deflection the moving parts show (ring surfaces, petals, boom collars): pitch, roll,
   * yaw. Smoothed per frame from the input, which remote and bot jets carry too.
   */
  private readonly controls = new THREE.Vector3()
  private readonly controlTarget = new THREE.Vector3()
  private readonly washScratch = { pitch: 0, rollYaw: 0, lift: 0, submerged: false }
  /**
   * How far the tail ring is folded away, 0 flight to 1 stowed (jet.tailFold, TailFold.ts). Not
   * a number until the first frame, which starts it at its goal. A look only: no force,
   * collider or input reads it.
   */
  private tailFold = NaN
  private readonly tailQuery: TailFoldQuery = { hover: true, zorbed: false, speed: 0, stall: 0, gearDown: false, submerged: false, stowed: true }
  /** The tail ring's fold as drawn, 0 flight to 1 stowed; 0 on a jet built without the fold. */
  setHeadlampLevel(level: number): void { this.model.setHeadlampLevel(level) }

  get tailFoldAmount(): number { return this.model.foldable && Number.isFinite(this.tailFold) ? this.tailFold : 0 }
  /**
   * Ease the tail ring toward where the mode, speed, gear and liquid put it (tailFoldState.ts).
   * From the input and the body, which every copy of a jet has, so remote and bot jets fold too.
   */
  private stepTail(dt: number, submerged: boolean): number {
    if (!this.model.foldable) return 0
    const t = this.tailQuery
    t.hover = this.hoverMode; t.zorbed = this.zorbed; t.stall = jetStall.value; t.gearDown = this.gearAmount > .5
    t.submerged = submerged
    if (t.gearDown && !submerged && !t.hover && !t.zorbed) {
      const v = this.body.linvel()
      t.speed = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
    } else t.speed = 0
    t.stowed = tailFoldWanted(t)
    return this.tailFold = stepTailFold(this.tailFold, t.stowed, dt)
  }
  /** The hover hold's throttle as last written into input.z, or NaN (see applyForces). */
  private heldThrottle = NaN
  readonly modelReady = Promise.resolve()
  /**
   * The thrust the HUD shows, -1 to 1: in flight the throttle actually applied (0 to 1, never
   * reverse; 0 with the brakes on); in hover the lift axis (Q below zero is the descent).
   */
  get thrustReadout(): number {
    if (this.immersed) return 0
    if (this.throttleLatchState !== null) return this.throttleLatchState
    return this.hoverMode?clamp(this.input.z,-1,1):this.input.brakes?0:clamp(this.input.z,0,1)
  }
  protected override sampleWetFootprint(response: VehicleSurfaceResponse) {
    const size = this.size
    for (let i = 0; i < hullVertices.length; i += 3) {
      response.sample(size * hullVertices[i], size * hullVertices[i + 1], size * hullVertices[i + 2])
    }
    if (this.gearAmount > 0) {
      const x = 1.75 * this.gearAmount * size, y = (-.083 - 1.2 * this.gearAmount) * size
      response.sample(-x, y, -2.05 * size)
      response.sample(x, y, -2.05 * size)
      response.sample(-x, y, 1.45 * size)
      response.sample(x, y, 1.45 * size)
    }
  }

  /** Input defaults false, so false means the original startup hover mode. */
  get hoverMode(): boolean {return !this.input.special}
  atmosDensity = 1.225
  stallFactor = 1

  constructor(game:Game,terrain:Terrain,position:THREE.Vector3,heading=0) {
    super(game,terrain,position,heading)
    this.object.add(this.ridePosition)
    const size=this.size=jetScale()
    this.camOffset=5*size
    this.nozzlePosition=NOZZLE_AT_DESIGN.clone().multiplyScalar(size)
    // Prefab MeshCollider uses the original convex Collider mesh at Y=-.1. Mass and inertia come
    // from the original hull at its design size, so the jet handles the same at any size; the
    // collider then takes the scaled hull and adds no mass of its own.
    const hull=RAPIER.ColliderDesc.convexHull(hullVertices)
    if(!hull) throw new Error('Invalid Mira jet collider')
    const collider=this.game.world.createCollider(hull.setMass(200).setCollisionGroups(Vehicle.chassisGroups()),this.body)
    this.body.recomputeMassPropertiesFromColliders()
    const inertia=new THREE.Vector3().copy(this.body.principalInertia()).multiplyScalar(.75)
    const inertiaFrame=this.body.principalInertiaLocalFrame()
    // The controller turns about the hull's pitch, yaw and roll axes. Rapier
    // supplies principal moments in a rotated frame; project them once at spawn.
    const axes = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().copy(inertiaFrame)).elements
    const moment = (row: number) => inertia.x * axes[row] ** 2 + inertia.y * axes[row + 4] ** 2 + inertia.z * axes[row + 8] ** 2
    this.cachedInertia.set(moment(0), moment(1), moment(2))
    collider.setDensity(0)
    const scaledHull=RAPIER.ColliderDesc.convexHull(hullVertices.map(v=>v*size))
    if(!scaledHull) throw new Error('Invalid scaled jet collider')
    collider.setShape(scaledHull.shape)
    this.body.setAdditionalMassProperties(200,{x:0,y:0,z:0},inertia,inertiaFrame,true)
    this.body.recomputeMassPropertiesFromColliders()
    this.cachedMass=this.body.mass()
    // The prefab's landing-gear cube is 3.5 x 1 x 3.5, under the animated gear transform.
    // Low isotropic box friction lets hover yaw swivel cleanly on pads while applyGearRollout's
    // shared frictionCircle provides directional tyre/skid traction and slope holding.
    this.gearCollider=this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(1.75*size,.5*size,1.75*size).setTranslation(0,-.783*size,-.3*size).setDensity(0).setFriction(0.05).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min).setCollisionGroups(Vehicle.chassisGroups()),this.body)
    this.gearCollider.setEnabled(false)
    // Mk2's raised cockpit, separate from the hull that slides under ice.
    // Rapier takes the minimum CCD thickness across attached colliders, sensors included.
    // Extend the probe into the hull so a thin canopy cannot change gear touchdown on slopes.
    addWheelSurface(game.world, this.body, new Float32Array([
      0, .25, -2.75, -.28, .42, -1.6, .28, .42, -1.6,
      -.16, .71, -1.6, .16, .71, -1.6, 0, .48, -.7,
      0, -.4, -1.6,
    ]).map(v => v * size))
    this.model = new GameJet(this)
    this.object.add(this.model.object)
    this.ridePosition.position.copy(this.model.eye)
    this.object.userData.cockpit = true
    // The Mk2 owns its fitted tail lights; the shared lamp positions float beside its cockpit.
    this.object.userData.ownLamps = true
    this.model.attach()
    this.applyColors()
  }

  private static readonly THROTTLE_KEYS = ['KeyQ', 'KeyE', 'KeyR', 'KeyF'] as const

  /** Resolve the human's neutral command before smoothing and replication. Pilots own theirs. */
  private neutralThrottle(p: RAPIER.Vector, kinematic: boolean, getGroundY: () => number):void {
    if(!this.hoverMode&&this.input.z>0&&!this.object.userData.materializing)this.holdReleased=false
    // A latched idle (Q twice) is a real zero, not hands off.
    if(!this.isLocal||this.hoverMode||this.zorbed||this.input.z!==0||this.input.brakes||this.standHold||this.throttleLatchState!==null||
      this.game.input.suspended||this.object.userData.autopilot||this.object.userData.materializing||
      kinematic||this.holdReleased)return
    // Opposing held throttle keys mean an intentional zero, not hands off.
    const input = this.game.input
    if (input.held) {
      for (let i = 0; i < Jet.THROTTLE_KEYS.length; i++) if (input.held(Jet.THROTTLE_KEYS[i])) return
    }
    // Keep a newly spawned or just-landed jet planted, including before contact data is ready.
    if(p.y-getGroundY()<=2.6*this.size)return
    let grounded=false
    for(let i=0;i<this.body.numColliders()&&!grounded;i++){
      if(this.colliderHasGroundContact(this.body.collider(i)))grounded=true
    }
    if(!grounded)this.input.z=jetNeutralThrottle.value
  }

  protected override bodyMass(): number { return this.cachedMass }

  protected applyForces(dt:number):void {
    // A hold written last step and not replaced since (a non-local/test jet nobody re-polled) is no command.
    if(!this.isLocal&&this.input.z===this.heldThrottle)this.input.z=0
    this.heldThrottle=NaN
    const kinematic=this.stepPreReady ? this.stepKinematic : this.body.isKinematic()
    const posNow=this.stepPreReady ? this.stepPos : this.body.translation()
    const surface=waterSinking.value && this.terrain.liquidKindAt?.(posNow.x,posNow.z)==='water'
      ? this.terrain.liquidHeightAt?.(posNow.x,posNow.z,posNow.y)??-Infinity : -Infinity
    const submerged=surface>posNow.y+JET_WATERLINE
    // The float rule (issue 632): under water or lava, deeper than jet.liquid.depth, nothing the
    // engines do moves the Jet. It floats up and the player turns it; at the surface they work.
    const floatRule=jetLiquidFloat.value>0
    let liquidTop=-Infinity
    if(floatRule){
      const kind=this.terrain.liquidKindAt?.(posNow.x,posNow.z)
      if(kind==='lava'||(kind==='water'&&waterSinking.value))liquidTop=this.terrain.liquidHeightAt?.(posNow.x,posNow.z,posNow.y)??-Infinity
    }
    const wasImmersed=this.immersed
    this.immersed=floatRule&&!this.zorbed&&liquidTop>posNow.y+jetLiquidDepth.value
    let cachedGroundY = NaN
    const getGroundY = () => (Number.isNaN(cachedGroundY) ? (cachedGroundY = this.footing.heightAt(posNow.x, posNow.z)) : cachedGroundY)
    if(!submerged&&!this.immersed)this.neutralThrottle(posNow, kinematic, getGroundY)
    this.catchRemaining = nextJetCatch(this.catchRemaining, this.wasFlying, this.hoverMode && !this.zorbed && !this.object.userData.materializing, dt)
    this.wingsOpen=!this.hoverMode&&!this.zorbed
    this.wasFlying = this.wingsOpen
    // Vhicl.cs 269 smooths all four axes at fixedDeltaTime * 10.
    this.smoothed.lerp(this.inputVecBuf.set(this.input.x,this.input.y,this.input.z,this.input.w),Math.min(1,dt*10))
    const input=this.inputCopy.copy(this.smoothed)
    const vector=this.vectorBuf.copy(this.smoothed).multiplyScalar(jetVectorResponse.value)
    // Keep source force equations; scale digital control authority for demo keyboard use.
    if(!this.hoverMode){input.x*=jetControlResponse.value;input.y*=jetControlResponse.value;input.w*=jetControlResponse.value}
    const velNow=this.stepPreReady ? this.liquidState.preV : this.body.linvel()
    const prevGearContact=this.gearAmount>0&&(this.gearHasContact()||this.omniTireContacts>0)
    const gq=this.gearQuery
    gq.hoverMode=this.hoverMode;gq.zorbed=this.zorbed;gq.gearContact=prevGearContact;gq.deployed=this.gearAmount>=0.5
    gq.size=this.size;gq.position=posNow;gq.velocity=velNow;gq.terrain=this.footing
    gq.groundY=!this.zorbed&&!prevGearContact?getGroundY():undefined
    const wantGear=shouldDeployJetGear(gq)
    this.gearAmount=this.standHold&&wantGear?1:clamp(this.gearAmount+(wantGear?dt:-dt),0,1)
    // The materializer holds the body kinematically; observe its flag before returning.
    if(this.object.userData.materializing)this.releaseHoverHold()
    // Reshape the gear collider only while the gear moves or omni-tire mode toggles. Replacing the
    // shape every step made Rapier rebuild a resting jet's ground contacts sixty times a second.
    const omniEnabled = vehicleOmniTireCollision.value >= 0.5
    let gearChanged=false
    if(this.gearAmount!==this.colliderGear||omniEnabled!==this.colliderOmni){
      gearChanged=true
      this.colliderGear=this.gearAmount
      this.colliderOmni=omniEnabled
      this.gearCollider.setEnabled(this.gearAmount>0)
      if(this.gearAmount>0){
        const s=this.size, g=this.gearAmount
        if (omniEnabled) {
          // Inset rounded safety bump-stop inside the three omni-angle landing-gear wheels so
          // angled dunes, ridges, and cross-slopes meet the compliant tires first (#1365).
          const hx = GEAR_COLLIDER_OMNI_INSET_X * g * s
          const hy = (0.5 - GEAR_COLLIDER_OMNI_CLEARANCE * 0.5) * g * s
          const hz = GEAR_COLLIDER_OMNI_INSET_Z * s
          const bevel = Math.min(0.20, 0.42 * g) * s
          this.gearCollider.setShape(new RAPIER.RoundCuboid(
            Math.max(0.02 * s, hx - bevel),
            Math.max(0.02 * s, hy - bevel),
            Math.max(0.02 * s, hz - bevel),
            bevel,
          ))
          this.gearCollider.setTranslationWrtParent({ x: 0, y: (-0.083 - (0.7 - GEAR_COLLIDER_OMNI_CLEARANCE * 0.5) * g) * s, z: -0.3 * s })
        } else {
          this.gearCollider.setShape(new RAPIER.Cuboid(1.75*g*s,.5*g*s,1.75*s))
          this.gearCollider.setTranslationWrtParent({x:0,y:(-.083-.7*g)*s,z:-.3*s})
        }
      }
    }
    const gearContact=this.gearAmount>0?(gearChanged?this.gearHasContact():prevGearContact):false
    this.wheelsGrounded=!this.zorbed&&this.gearAmount>.5&&gearContact?1:0
    if(kinematic||this.zorbed){
      this.omniTireContacts=0;this.omniTireDepth=0
      if(this.zorbed){this.stallFactor=0;this.smoothed.set(0,0,0,0)}
      return
    }
    const rawRot=this.stepPreReady ? this.stepRot : this.body.rotation(),qx=rawRot.x,qy=rawRot.y,qz=rawRot.z,qw=rawRot.w
    // Precompute the 3x3 body rotation matrix once to replace 6 applyQuaternion calls and setFromEuler.
    const x2=qx+qx,y2=qy+qy,z2=qz+qz
    const xx=qx*x2,xy=qx*y2,xz=qx*z2,yy=qy*y2,yz=qy*z2,zz=qz*z2,wx=qw*x2,wy=qw*y2,wz=qw*z2
    const r00=1-(yy+zz),r10=xy+wz,r20=xz-wy
    const r01=xy-wz,r11=1-(xx+zz),r21=yz+wx
    const r02=xz+wy,r12=yz-wx,r22=1-(xx+yy)
    const speed=Math.sqrt(velNow.x*velNow.x+velNow.y*velNow.y+velNow.z*velNow.z)
    const rawW=this.stepPreReady ? this.liquidState.preW : this.body.angvel()
    const local=this.vBuf2.set(
      r00*velNow.x+r10*velNow.y+r20*velNow.z,
      r01*velNow.x+r11*velNow.y+r21*velNow.z,
      r02*velNow.x+r12*velNow.y+r22*velNow.z,
    )
    const up=this.vBuf3.set(r01,r11,r21)
    const mass=this.cachedMass
    const weight=Math.max(0,-this.game.world.gravity.y)*mass
    if(this.immersed){
      this.omniTireContacts=0;this.omniTireDepth=0
      this.applyImmersed(dt,!wasImmersed,velNow,rawW,r00,r10,r20,r01,r11,r21,r02,r12,r22)
      return
    }
    this.rayDeckY = -Infinity
    this.omniTireContacts = 0
    this.omniTireDepth = 0
    const rayGearHit = this.gearAmount >= 0.9 && !submerged && this.probeGearGround(posNow, r00, r10, r20, r01, r11, r21, r02, r12, r22)
    // Omni-angle 3D tire contact on the deployed tricycle landing gear (#1365).
    if (omniEnabled && this.gearAmount >= 0.5 && !submerged && weight > 0) {
      const s = this.size, g = this.gearAmount
      const wheelR = GEAR_WHEEL_RADIUS * s
      const wheelHW = GEAR_WHEEL_HALF_WIDTH * s
      const footBottomY = (-0.083 - 1.2 * g) * s
      const hubY = footBottomY + wheelR
      for (let k = 0; k < GEAR_STRUTS.length; k++) {
        const st = GEAR_STRUTS[k], ow = this.omniWheels[k]
        ow.lx = st[0] * g * s
        ow.ly = hubY
        ow.lz = st[2] * s
        ow.side = k === 1 ? -1 : 1
        ow.steer = 0
        ow.radius = wheelR
        ow.halfWidth = wheelHW
        ow.groundedBySuspension = false
      }
      const com = this.body.worldCom()
      const inLiquid = submerged || liquidTop > posNow.y - 1.3 * s
      JET_OMNI_CTX.world = this.game.world
      JET_OMNI_CTX.body = this.body
      JET_OMNI_CTX.rays = this.rays
      JET_OMNI_CTX.terrain = this.terrain
      JET_OMNI_CTX.px = posNow.x; JET_OMNI_CTX.py = posNow.y; JET_OMNI_CTX.pz = posNow.z
      JET_OMNI_CTX.r00 = r00; JET_OMNI_CTX.r10 = r10; JET_OMNI_CTX.r20 = r20
      JET_OMNI_CTX.r01 = r01; JET_OMNI_CTX.r11 = r11; JET_OMNI_CTX.r21 = r21
      JET_OMNI_CTX.r02 = r02; JET_OMNI_CTX.r12 = r12; JET_OMNI_CTX.r22 = r22
      JET_OMNI_CTX.comX = com.x; JET_OMNI_CTX.comY = com.y; JET_OMNI_CTX.comZ = com.z
      JET_OMNI_CTX.vx = velNow.x; JET_OMNI_CTX.vy = velNow.y; JET_OMNI_CTX.vz = velNow.z
      JET_OMNI_CTX.avx = rawW.x; JET_OMNI_CTX.avy = rawW.y; JET_OMNI_CTX.avz = rawW.z
      JET_OMNI_CTX.mass = mass
      JET_OMNI_CTX.ix = this.cachedInertia.x; JET_OMNI_CTX.iy = this.cachedInertia.y; JET_OMNI_CTX.iz = this.cachedInertia.z
      JET_OMNI_CTX.gravity = Math.max(1, weight / mass)
      JET_OMNI_CTX.grip = GEAR_GRIP
      JET_OMNI_CTX.dt = dt
      JET_OMNI_CTX.throttle = 0
      JET_OMNI_CTX.brakes = this.input.brakes
      JET_OMNI_CTX.botDriven = !this.isLocal && this.object.userData.autopilot === true
      JET_OMNI_CTX.inLiquid = inLiquid
      JET_OMNI_CTX.groundMin = GEAR_OMNI_GROUND_MIN
      JET_OMNI_CTX.chassisSafeX = 0.55 * s
      JET_OMNI_CTX.chassisSafeY = -0.58 * s
      JET_OMNI_CTX.raySlot = GEAR_STRUTS.length
      JET_OMNI_CTX.wheelCount = GEAR_STRUTS.length
      JET_OMNI_CTX.wheels = this.omniWheels
      JET_OMNI_CTX.fullFanWhenUpright = true
      JET_OMNI_CTX.strutAnchorLiftY = Math.max(wheelR * 1.35, 0.34 * s)
      JET_OMNI_CTX.freeRolling = true
      JET_OMNI_CTX.stiffnessScale = GEAR_OMNI_STIFFNESS
      JET_OMNI_OUT.wheelContacts = this.omniWheelContacts
      const omni = solveOmniTireContacts(JET_OMNI_CTX, JET_OMNI_OUT)
      this.omniTireContacts = omni.contacts
      this.omniTireDepth = omni.maxDepth
      if (omni.contacts > 0) {
        this.writer.addForce(this.vBuf5.set(omni.fx, omni.fy, omni.fz))
        this.writer.addTorque(this.torqueScratch.set(omni.tx, omni.ty, omni.tz))
        for (let k = 0; k < GEAR_STRUTS.length; k++) {
          const owc = this.omniWheelContacts[k]
          if (owc.hit && owc.ny > GEAR_OMNI_GROUND_MIN && owc.py > this.rayDeckY) this.rayDeckY = owc.py
        }
      }
    }
    if (!rayGearHit && this.omniTireContacts === 0 && this.gearAmount > 0.5 && !submerged) {
      // Detect elevated bridges/ramps below the hull so near-ground hover hold releases cleanly on structures too.
      const deckHit = this.castGearRay(posNow.x, posNow.y, posNow.z, 0, -1, 0, 2.8 * this.size, 0)
      if (deckHit && deckHit.normal.y > 0.35) this.rayDeckY = posNow.y - deckHit.timeOfImpact
    }
    const effectiveGearContact = gearContact || rayGearHit || this.omniTireContacts > 0
    if (rayGearHit || this.omniTireContacts > 0) this.wheelsGrounded = 1
    let liftUnload = 1
    let isThrusting = false
    this.brakeSpin.step((rayGearHit || this.omniTireContacts > 0) && this.input.brakes && !this.botDriven && !this.object.userData.autopilot, clamp(this.input.x + this.input.w, -1, 1),
      Math.sqrt(velNow.x * velNow.x + velNow.z * velNow.z), rawW.x * r01 + rawW.y * r11 + rawW.z * r21, dt)
    let drag=0,angularDrag=3,spinKeep=0
    if(this.hoverMode && jetSubMode.value>0 && !floatRule && submerged){
      const forward=this.vBuf1.set(-r02,-r12,-r22), right=this.vBuf4.set(r00,r10,r20)
      this.subPhysics.apply(this.body,this.input,surface-posNow.y,-this.game.world.gravity.y,
        mass,this.cachedInertia,forward,right,up,velNow,rawW)
      angularDrag=0 // The sub controller already damps each rotation axis.
    }else if(this.hoverMode){
      // Not inside a zorb ball: the hold would thrust along the tumbling jet's up axis and carry
      // the ball off sideways or into the air. Manual throttle still works there.
      // Rapier contacts still describe the previous position on the first step after a teleport.
      if(this.holdReleased&&!this.object.userData.materializing&&(this.input.z>0||(!this.freshHoldRelease&&effectiveGearContact)))this.holdReleased=false
      this.freshHoldRelease=false
      if(!submerged&&this.input.z===0&&!this.zorbed&&!this.holdReleased&&!this.standHold){
        // Half throttle balances weight (hoverThrustFactor 2), corrected for tilt, so hands-off
        // the jet keeps the vertical speed the thrusters gave it (owner, 30 Nov 2026: "It's more
        // fun if it continues moving up and down after I apply the thrusters"). jet.hoverHold
        // adds damping of vertical speed on top: 1 is the old altitude hold, 0 pure momentum.
        // Inverted jets cut hands-off hover lift rather than firing thrust downward into terrain.
        const upright=clamp(up.y/.3,0,1)
        const hold=clamp(.5/Math.max(.3,up.y)-velNow.y*.15*jetHoverHold.value,0,1)*upright
        // Fade the hold out near the ground. A jet resting on its gear (hull about 1.3 m up)
        // must keep its weight, or it is frictionless and slides down any slope. Also treat
        // active landing-gear contact as on the ground so a tilted craft's elevated COM never
        // keeps hover hold pushing it across a slope.
        const surfaceY = Math.max(getGroundY(), this.rayDeckY)
        const nearGround=effectiveGearContact?0:clamp((posNow.y-surfaceY-1.6*this.size)/this.size,0,1)
        input.z=lerp(input.z,hold,nearGround);this.smoothed.z=input.z
        // Into the command as well, as neutralThrottle does in flight: it is what this jet flies,
        // so other players' copies draw its plume and the HUD shows its thrust.
        if(input.z>0){this.input.z=input.z;this.heldThrottle=input.z}
      }
      // Q (lift below zero): a controlled descent toward jet.descentRate, never a push down.
      // Lift only reduces, from what balances weight toward none; the original's Q was none.
      // It engages on the held key (the raw input), not the smoothed value, which lingers below
      // zero for a moment after Q is released. Hover lift is never negative.
      const diving=jetSubMode.value>0 && !floatRule && !submerged && surface>posNow.y-JET_WATERLINE && this.input.z<0
      if(diving){
        input.z=0
      }else if(!submerged&&this.input.z<0&&!this.zorbed){
        const sink=Math.max(-1,input.z)*jetDescentRate.value
        input.z=clamp(.5/Math.max(.3,up.y)-(velNow.y-sink)*.15,0,1)
      }
      if(!submerged)input.z=Math.max(0,input.z)
      // terra.jet.prefab: hoverThrustFactor=2, hoverSteerFactor=4, hoverAngDrag=2.
      const catchLift = jetRepulsors.value * this.catchRemaining / jetCatchDuration.value
      const hoverScale = input.z * 2 * weight
      liftUnload = weight > 0 ? clamp((weight - hoverScale * Math.max(0, up.y)) / (0.35 * weight), 0, 1) : 1
      isThrusting = input.z > 0.05
      let fx = up.x * hoverScale, fy = up.y * hoverScale, fz = up.z * hoverScale
      if (diving) {
        // The surface hull still displaces water. Ballast acts straight down
        // through that support until the submerged controller takes the load.
        fy += weight * ballast.value * Math.max(-1,this.input.z)
      } else if (catchLift > 0 && up.y > 0) {
        const cushion = clamp(.08 * weight - velNow.y * mass * 2, 0, weight)
        fy += cushion * catchLift * up.y
      }
      this.writer.addForce(this.vBuf5.set(fx, fy, fz))
      const righting = hoverRightingTorque(up, mass, RIGHTING_SCRATCH)
      const hoverAngularDrag = 2
      angularDrag = this.input.brakes ? 10 : hoverAngularDrag
      let yaw = clamp(input.x + input.w, -1, 1) * mass * jetHoverYaw.value
      if (this.input.brakes && yaw !== 0 && jetHoverBrakeTurn.value > 0) {
        const surface = this.terrain.liquidHeightAt?.(posNow.x, posNow.z, posNow.y) ?? -Infinity
        // Offset brake damping on the yaw command alone. An immersed hull keeps its liquid handling.
        if (posNow.y >= surface + 0.25) yaw *= angularDrag / hoverAngularDrag * jetHoverBrakeTurn.value * lerp(1, HOVER_SPIN_YAW, this.brakeSpin.weight)
      }
      // unityTorque(x, y, z) = (-x, -y, z) without per-step object allocation.
      const stx = -input.y * mass * 4, sty = -yaw, stz = -input.x * mass * 4
      const steerWorld = this.torqueScratch.set(
        r00 * stx + r01 * sty + r02 * stz + righting.x,
        r10 * stx + r11 * sty + r12 * stz + righting.y,
        r20 * stx + r21 * sty + r22 * stz + righting.z,
      )
      this.writer.addTorque(steerWorld)
      const hoverAir=worldAtmosphere.value
      // The braking thrusters ease off in a spin on ice, or it would stop before it came round (#2059).
      drag=jetHoverDrag.value*speed*(this.input.brakes?lerp(7,1,this.brakeSpin.weight):1)*(hoverAir>1?1+(hoverAir-1)*0.45:1)
    }else{
      // VhiclJet.cs 151-159 preserves the original clamped two-piece atmosphere and stall curves.
      // That curve is Earth's; the planet's own air (world.atmosphere, 0 vacuum to 1 Earthlike, >1 dense)
      // scales it, so lift, drag and control surfaces scale with air density across thin and dense worlds.
      const air=worldAtmosphere.value
      const stallVal=jetStall.value
      this.atmosDensity=(posNow.y<15240?lerp(1.225,.18756,posNow.y*(1/15240)):lerp(.18756,.017102,posNow.y*(1/30480)))*air
      if (air !== this.lastAir) { this.lastAir = air; this.cachedInvSqrtAir = air > 1 ? 1 / Math.sqrt(air) : 1 }
      const effStall=stallVal*this.cachedInvSqrtAir
      const aoa=speed>1e-8?local.y/speed:0
      this.stallFactor=speed<effStall?lerp(1,0,((speed-effStall*.8)/effStall)*10):clamp(Math.abs(aoa)-.65-this.vectorShare()*JET_VECTOR_STALL_EASE,0,.1)*10
      const throttle=this.input.brakes?0:clamp(input.z,0,1)
      isThrusting = throttle > 0.05
      let sumFx=0,sumFy=0,sumFz=0,sumTx=0,sumTy=0,sumTz=0
      if(throttle>0){
        const thrustPitch=-vector.y*lerp(20,5,speed/(stallVal*5))*DEG_TO_RAD
        const thrustYaw=(-vector.x+clamp(-local.x*(vector.w===0?1:.5),-10,10)-vector.w*15)*DEG_TO_RAD
        // Direct YXZ(-thrustPitch, -thrustYaw, 0) applied to (0, 0, -1) then body rotation R.
        const cp=thrustPitch===0?1:Math.cos(thrustPitch),sp=thrustPitch===0?0:Math.sin(thrustPitch)
        const cy=thrustYaw===0?1:Math.cos(thrustYaw),sy=thrustYaw===0?0:Math.sin(thrustYaw)
        const lx=cp*sy,ly=-sp,lz=-cp*cy
        const mag=throttle*jetFlightThrust.value*weight*.99
        sumFx=(r00*lx+r01*ly+r02*lz)*mag
        sumFy=(r10*lx+r11*ly+r12*lz)*mag
        sumFz=(r20*lx+r21*ly+r22*lz)*mag
        const np=this.nozzlePosition
        const com=this.body.worldCom()
        const nrx=posNow.x+r00*np.x+r01*np.y+r02*np.z-com.x
        const nry=posNow.y+r10*np.x+r11*np.y+r12*np.z-com.y
        const nrz=posNow.z+r20*np.x+r21*np.y+r22*np.z-com.z
        sumTx=nry*sumFz-nrz*sumFy;sumTy=nrz*sumFx-nrx*sumFz;sumTz=nrx*sumFy-nry*sumFx
      }
      // Control surfaces need air; reaction thrusters take over as it thins, so the jet still
      // pitches and rolls in a vacuum. They are off at full atmosphere: Earthlike flight is unchanged.
      // The original reversed the control surfaces when moving backwards (locvel.z > 0 ? 1 : -1);
      // with the jet flying tail-first that turned every input around. They act one way only.
      const airAuthority=lerp(0,1,(speed/effStall)*.7)*this.atmosDensity
      const authority=airAuthority+Math.max(0,1-air)*JET_THRUSTER_AUTHORITY
      const steerMass=mass*jetSteer.value
      // unityTorque(x, 0, z) = (-x, 0, z) without per-step object allocation.
      let localTx=-input.y*steerMass*.2*authority,localTy=0,localTz=-input.x*steerMass*.75*authority*this.brakeSpin.assist // In a spin on its wheels A and D steer, or it would bank onto one of them.
      const angVelLocal=this.vBuf6.set(
        r00*rawW.x+r10*rawW.y+r20*rawW.z,
        r01*rawW.x+r11*rawW.y+r21*rawW.z,
        r02*rawW.x+r12*rawW.y+r22*rawW.z,
      )
      const stick=this.smoothed.y
      if(stick!==0&&throttle>0&&jetVectorPitch.value>0){
        const rate=angVelLocal.x*-Math.sign(stick)
        const fade=clamp(1-rate/(jetVectorMaxRate.value*DEG_TO_RAD),0,1)
        localTx+=-stick*jetVectorPitch.value*mass*throttle*fade
      }
      const stab=this.computeStabilityTorque(local,speed,effStall,airAuthority,angVelLocal,r10,mass,this.torqueOut)
      // Coordinated turn: A and D also yaw the way they roll (rollInput > 0 rolls right).
      localTx+=stab.x
      // On its wheels over ice, brake and steer turn it right round: the vane would hold the nose forward.
      spinKeep=(angularDrag-GEAR_SPIN_DAMPING)*this.brakeSpin.weight
      localTy+=stab.y*this.brakeSpin.assist-input.x*steerMass*.2*jetTurnYaw.value*airAuthority
      localTz+=stab.z
      sumTx+=r00*localTx+r01*localTy+r02*localTz
      sumTy+=r10*localTx+r11*localTy+r12*localTz
      sumTz+=r20*localTx+r21*localTy+r22*localTz
      // Handover: below flying speed (forward airspeed against jet.handover x stall speed) hover
      // lift carries the weight, vertical speed is damped and the jet is held level, fading out as
      // the wings take over.
      const effThrottle=submerged?0:throttle
      if(jetHandover.value>0){
        const forward=Math.max(0,-local.z)
        const k=clamp(1-forward/(stallVal*jetHandover.value),0,1)*clamp(effThrottle*2,0,1)
        if(k>0){
          const hold=1-clamp(Math.abs(this.smoothed.y),0,1)
          sumFy+=k*(weight-velNow.y*mass*1.5*hold)
          if(hold>0){
            const hr=hoverRightingTorque(up,mass,RIGHTING_SCRATCH)
            const kh=k*hold
            sumTx+=hr.x*kh;sumTy+=hr.y*kh;sumTz+=hr.z*kh
          }
        }
      }
      if(this.stallFactor<1){
        // VhiclJet.cs 180 has an asymmetric negative-AoA clamp; preserve it for the port.
        const coefficient=aoa>0?-Math.min(.3,aoa):Math.max(-.3,-aoa)
        const lift=jetLift.value*this.atmosDensity*local.z*local.z*15*coefficient*(1-this.stallFactor)
        sumFx+=up.x*lift;sumFy+=up.y*lift;sumFz+=up.z*lift
      }
      if (weight > 0) liftUnload = clamp((weight - Math.max(0, sumFy)) / (0.35 * weight), 0, 1)
      this.writer.addForce(this.vBuf5.set(sumFx,sumFy,sumFz))
      this.writer.addTorque(this.torqueScratch.set(sumTx,sumTy,sumTz))
      if(this.stallFactor>=.5){
        // forward = (-r02, -r12, -r22) is unit length and dot(velNow, forward) === -local.z.
        const angle=speed>1e-8?Math.acos(clamp(-local.z/speed,-1,1))*RAD_TO_DEG:0
        drag=speed*lerp(jetDrag.value,jetDrag.value*5,angle*(1/90))*this.atmosDensity
      }else{
        // VhiclJet.cs 208 is VelocityChange, so it is deliberately not multiplied by dt.
        const k=jetDrag.value*this.atmosDensity*(this.input.brakes?lerp(5,1,this.brakeSpin.weight):1)
        const lat=Math.min(.85,k*3)
        const fwd=Math.min(.85,k)
        const dlx=-local.x*lat*mass,dly=-local.y*lat*mass,dlz=-local.z*fwd*mass
        this.writer.applyImpulse(this.vBuf5.set(
          r00*dlx+r01*dly+r02*dlz,
          r10*dlx+r11*dly+r12*dlz,
          r20*dlx+r21*dly+r22*dlz,
        ),true)
      }
    }
    if ((rayGearHit || this.omniTireContacts > 0) && weight > 0) {
      this.applyGearRollout(dt, velNow, rawW, r00, r10, r20, r01, r11, r21, r02, r12, r22, mass, weight, liftUnload, isThrusting)
    }
    if(drag>0){const s=Math.max(0,1-drag*dt);this.writer.setLinvel(this.vBuf5.set(velNow.x*s,velNow.y*s,velNow.z*s))}
    if(angularDrag>0){
      // Only the flat turn of a spin keeps its rate: over stall speed the wings lift, and roll and pitch need their damping.
      const s=Math.max(0,1-angularDrag*dt),keep=spinKeep>0?(rawW.x*r01+rawW.y*r11+rawW.z*r21)*spinKeep*dt:0
      this.writer.setAngvel(this.vBuf5.set(rawW.x*s+r01*keep,rawW.y*s+r11*keep,rawW.z*s+r21*keep))
    }
  }
  /**
   * The Jet under a liquid (issue 632): no thrust, no lift, no self-righting. The liquid's own
   * pass floats it up (water buoyancy, the lava float line) and slows it, so a harder crash goes
   * deeper. Throttle and stick only turn it, as pure torques that move it nowhere, so the player
   * can fight the tumble and come up nose first. Entry adds a spin from the impact, and a slow
   * wandering torque keeps it tumbling as it rises.
   */
  private applyImmersed(dt:number,entering:boolean,velNow:RAPIER.Vector,rawW:RAPIER.Vector,
    r00:number,r10:number,r20:number,r01:number,r11:number,r21:number,r02:number,r12:number,r22:number):void {
    this.stallFactor=1
    const inertia=this.cachedInertia
    // Spin: the liquid damps it; the entry adds a tumble about the axis the impact pitches it over.
    const s=Math.max(0,1-jetLiquidSpinDrag.value*dt)
    let wx=rawW.x*s,wy=rawW.y*s,wz=rawW.z*s
    if(entering){
      this.tumbleClock=0
      this.tumblePhase=Math.atan2(-r02,-r22)
      const speed=Math.sqrt(velNow.x*velNow.x+velNow.y*velNow.y+velNow.z*velNow.z)
      const spin=Math.min(8,jetLiquidTumble.value*speed)
      if(spin>0){
        // Over the leading edge: about horizontal velocity x world up, or the jet's own right
        // axis for a straight drop; with a quarter of it rolling about the nose.
        let ax=-velNow.z,az=velNow.x
        const len=Math.sqrt(ax*ax+az*az)
        if(len>.5){ax/=len;az/=len}else{ax=r00;az=r20}
        wx+=ax*spin-r02*spin*.25;wy+=-r12*spin*.25;wz+=az*spin-r22*spin*.25
      }
    }
    this.writer.setAngvel(this.vBuf5.set(wx,wy,wz))
    // The player's attitude, in the jet's own axes (x right, y up, z back), as in flight: pitch
    // on the stick (W noses down, S up), with throttle (E) lifting the nose toward vertical, so
    // the player can surface nose first; roll on A and D (and yaw in hover); yaw on the twist.
    const a=jetLiquidAttitude.value
    const pitch=clamp(this.smoothed.y-this.smoothed.z,-1,1)
    const roll=clamp(this.smoothed.x,-1,1)
    const yaw=clamp(this.smoothed.w+(this.hoverMode?this.smoothed.x:0),-1,1)
    // Each held axis asks for a turn rate (jet.liquid.turnRate at full input) and gets torque toward
    // it, up to the attitude authority; a released axis is left to the tumble. So a held key turns
    // the Jet steadily and letting go stops the push: the player can set the nose where they want
    // it against the wander, and nothing rights it for them.
    const rate=jetLiquidTurnRate.value
    const wbx=r00*wx+r10*wy+r20*wz,wby=r01*wx+r11*wy+r21*wz,wbz=r02*wx+r12*wy+r22*wz
    const toward=(cmd:number,spin:number,inertiaAxis:number)=>cmd===0?0:clamp((cmd*rate-spin)*TURN_GAIN,-a,a)*inertiaAxis
    const lx=toward(-pitch,wbx,inertia.x),ly=toward(-yaw,wby,inertia.y),lz=toward(-roll,wbz,inertia.z)
    // The wandering tumble: a slow torque about a horizontal axis that turns with time.
    this.tumbleClock+=dt
    const t=this.tumbleClock*.6+this.tumblePhase
    const wob=jetLiquidWobble.value*(inertia.x+inertia.z)*.5
    this.writer.addTorque(this.torqueScratch.set(
      r00*lx+r01*ly+r02*lz+Math.sin(t)*wob,
      r10*lx+r11*ly+r12*lz,
      r20*lx+r21*ly+r22*lz+Math.cos(t*.77)*wob,
    ))
  }
  /**
   * The share of pitch the thrust vectoring holds, 0 to 1: pitch stick deflection times the
   * throttle applied (0 with the brakes on, or in hover). The stall angle moves out by this share
   * (JET_VECTOR_STALL_EASE), so a vectored pull past the stall keeps the wing's lift.
   */
  private vectorShare():number {
    if(this.hoverMode||this.input.brakes||jetVectorPitch.value<=0)return 0
    return clamp(Math.abs(this.smoothed.y)*clamp(this.smoothed.z,0,1),0,1)
  }
  /**
   * Thrust-vectoring pitch torque per unit of pitch input at the current throttle, before the
   * rate fade (jet.vectorPitch). For the bot pilot, which sizes its pitch input by authority.
   */
  vectorPitchTorque():number {
    if(this.hoverMode||this.input.brakes)return 0
    return jetVectorPitch.value*this.cachedMass*clamp(this.smoothed.z,0,1)
  }
  /**
   * Flight stability (see jetWeathervane and the params beside it): torques in the jet's own
   * frame, three.js axes (x right, y up, z back), and the low-speed handover support.
   */
  /**
   * The flight stability torque (see jetWeathervane and the params beside it) for the jet's
   * current state, in its own frame (three.js axes: x right, y up, z back), without the turn
   * yaw that follows a roll input. Public for the bot pilot, which subtracts it from the torque
   * it wants, as it already does for the hover mode's self-righting.
   */
  stabilityTorque(out=this.torqueOut):THREE.Vector3 {
    const r=this.body.rotation()
    const rx=r.x,ry=r.y,rz=r.z,rw=r.w
    const xx=rx*rx,yy=ry*ry,zz=rz*rz,xy=rx*ry,xz=rx*rz,yz=ry*rz,wx=rw*rx,wy=rw*ry,wz=rw*rz
    const r00=1-2*(yy+zz),r01=2*(xy-wz),r02=2*(xz+wy)
    const r10=2*(xy+wz),r11=1-2*(xx+zz),r12=2*(yz-wx)
    const r20=2*(xz-wy),r21=2*(yz+wx),r22=1-2*(xx+yy)
    const lv=this.body.linvel()
    const local=this.vBuf5.set(
      r00*lv.x+r10*lv.y+r20*lv.z,
      r01*lv.x+r11*lv.y+r21*lv.z,
      r02*lv.x+r12*lv.y+r22*lv.z,
    )
    const speed=local.length()
    const air=worldAtmosphere.value
    if (air !== this.lastAir) { this.lastAir = air; this.cachedInvSqrtAir = air > 1 ? 1 / Math.sqrt(air) : 1 }
    const effStall=jetStall.value*this.cachedInvSqrtAir
    const airAuthority=lerp(0,1,(speed/effStall)*.7)*this.atmosDensity
    const av=this.body.angvel()
    const w=this.vBuf6.set(
      r00*av.x+r10*av.y+r20*av.z,
      r01*av.x+r11*av.y+r21*av.z,
      r02*av.x+r12*av.y+r22*av.z,
    )
    return this.computeStabilityTorque(local,speed,effStall,airAuthority,w,r10,this.cachedMass,out)
  }

  private computeStabilityTorque(
    local:THREE.Vector3,speed:number,effStall:number,airAuthority:number,
    w:THREE.Vector3,rightY:number,mass:number,out:THREE.Vector3,
  ):THREE.Vector3 {
    out.set(0,0,0)
    const density=this.atmosDensity*(1/1.225)
    const dampAuth=Math.min(airAuthority,3.2)
    // Weathervane: nose toward the airflow. Pitch error is the flow's angle above the nose
    // (negative when nose is pitched up for positive lift), yaw error its angle to the right;
    // both read the whole circle, so a tail-first jet turns round. Stronger with airspeed
    // (squared up to the stall speed). In pitch it leaves alone the wing's lift band
    // ([-0.3, +0.05] rad, VhiclJet.cs 178: lift grows to 0.3), so positive-AoA turns keep
    // their lift and only a stall or worse is pulled back.
    if(speed>1){
      const ratio=speed/effStall
      const vane=jetWeathervane.value*mass*Math.min(1,ratio*ratio)*density
      if(vane>0){
        const pitchError=Math.atan2(local.y,-local.z)
        out.x+=vane*(pitchError-clamp(pitchError,-JET_LIFT_BAND_ABOVE,JET_LIFT_BAND_BELOW))
        out.y-=vane*Math.atan2(local.x,-local.z)
      }
    }
    // Rate damping, scaled like the control surfaces (capped so Euler step stays stable in dense air).
    out.x-=jetPitchDamping.value*mass*w.x*dampAuth
    out.z-=jetRollDamping.value*mass*w.z*dampAuth
    // Wings level when no roll is held: right wing up (right.y > 0) rolls back down.
    if(Math.abs(this.smoothed.x*jetControlResponse.value)<.05){
      out.z-=jetRollLevel.value*mass*rightY*airAuthority
    }
    return out
  }
  private lastCtrlDt = -1
  private lastCtrlAlpha = 0
  override update(dt:number,alpha:number):void {
    if(!Number.isFinite(dt)||dt<0)dt=0
    super.update(dt,alpha)
    // Visual only: the moving parts follow the stick in both modes. Pulling back (y below 0) is
    // nose up; x is roll right, and in hover also a turn (the hover torque yaws on x + w); w is
    // yaw right. From the input, not the physics: remote copies and parked bodies step no
    // forces but carry the input. Smoothed per frame so they glide at any frame rate. Inside a
    // zorb ball the stick drives the ball and the parts rest.
    const i=this.input,still=this.zorbed||this.object.userData.materializing===true
    this.controlTarget.set(still?0:clamp(-i.y,-1,1),still?0:clamp(i.x,-1,1),still?0:clamp(this.hoverMode?i.x+i.w:i.w,-1,1))
    if(!this.controls.equals(this.controlTarget)){
      if(dt!==this.lastCtrlDt){this.lastCtrlDt=dt;this.lastCtrlAlpha=1-Math.exp(-dt*CONTROL_GLIDE)}
      this.controls.lerp(this.controlTarget,this.lastCtrlAlpha)
    }
    const hoverOpen=this.hoverMode&&!this.zorbed
    const renderVisual=this.object.visible||this.isLocal
    const posNow=hoverOpen || (renderVisual && this.model.foldable) ? this.body.translation() : null
    const groundY=hoverOpen && posNow ? this.footing.heightAt(posNow.x,posNow.z) : 0
    const grounded=this.wheelsGrounded>0||(hoverOpen&&!!posNow&&this.gearAmount>.5&&this.smoothed.z<=.01&&posNow.y-groundY<=1.65*this.size)
    const wash=this.washScratch
    if(still){wash.pitch=0;wash.rollYaw=0;wash.lift=0}
    else{wash.pitch=clamp(this.smoothed.y,-1,1);wash.rollYaw=clamp(this.smoothed.x+.5*this.smoothed.w,-1,1);wash.lift=clamp(this.smoothed.z,0,1)}
    const burst = this.catchRemaining / jetCatchDuration.value
    let load = 0
    wash.submerged = false
    let underLiquid = false
    if (posNow) {
      const kind = this.terrain.liquidKindAt?.(posNow.x, posNow.z)
      const surface = kind || !this.terrain.liquidKindAt ? this.terrain.liquidHeightAt?.(posNow.x, posNow.z, posNow.y) ?? -Infinity : -Infinity
      underLiquid = !!kind && posNow.y < surface
      wash.submerged = underLiquid && kind === 'water'
      if (hoverOpen && !still && wash.submerged) {
        // In body axes, q^-1 * (0, 1, 0) is row 1 of the rotation matrix.
        const oq = this.object.quaternion
        let lux = 2 * (oq.x * oq.y + oq.w * oq.z)
        const luy = 1 - 2 * (oq.x * oq.x + oq.z * oq.z)
        let luz = 2 * (oq.y * oq.z - oq.w * oq.x)
        // A nearly level simulated body can jitter by a fraction of a degree at rest.
        if (luy > 1 - 1e-6) { lux = 0; luz = 0 }
        if (this.immersed) {
          // The float rule (issue 632): no lift and no self-righting under water, so the pads
          // puff only for the player's own attitude input (decision 2 on the issue).
          wash.pitch = clamp(i.y - i.z, -1, 1)
          wash.rollYaw = clamp(i.x + .5 * i.w, -1, 1)
          wash.lift = 0
        } else if (jetSubMode.value > 0 && !jetLiquidFloat.value && waterSinking.value && surface > posNow.y + JET_WATERLINE) {
          // Match the sub controller's angular demand in hull axes, including
          // damping. Forward thrust and ballast do not vent through the belly pads.
          const { controls, attitudeP, attitudeD, yawP } = jetSubConfig
          const steer = clamp(i.x, -1, 1), trim = clamp(i.z, -1, 1)
          const rad = THREE.MathUtils.DEG2RAD
          const pitch = Math.sin(trim * controls.pitch.value * rad)
          const bank = Math.sin(clamp(-steer * .65 + i.w, -1, 1) * controls.bank.value * rad)
          const spin = this.vBuf6.copy(this.body.angvel()).applyQuaternion(this.invQ.copy(oq).invert())
          const damping = attitudeD / attitudeP
          const yaw = (steer * controls.yaw.value * rad + spin.y) * yawP / attitudeP
          // A nose-up correction uses the front pad; positive roll uses the left.
          wash.pitch = clamp(-pitch - luz + spin.x * damping, -1, 1)
          wash.rollYaw = clamp(lux - bank + spin.z * damping + yaw, -1, 1)
          wash.lift = 0
        } else {
          wash.pitch = clamp(i.y - luz, -1, 1)
          wash.rollYaw = clamp(i.x + .5 * i.w + lux, -1, 1)
          wash.lift = Math.min(1, Math.abs(i.z))
        }
        load = jetRepulsors.value * Math.max(Math.abs(wash.pitch), Math.abs(wash.rollYaw), wash.lift)
      } else if (hoverOpen && !still && (!grounded || wash.lift > .01 || burst > 0)) {
        const clearance = posNow.y - Math.max(groundY, surface)
        load = jetRepulsors.value * (.35 + wash.lift + .4 * clamp(1 - clearance * (1 / 6), 0, 1) + 1.5 * burst)
      }
    }
    this.object.userData.repulsorLoad = load
    this.object.userData.repulsorBurst = burst * jetRepulsors.value
    // Hidden non-local bots skip purely-visual model/plume/water-outlet updates while keeping audio repulsorLoad current.
    if (!renderVisual) return
    // Dead engines under a liquid (issue 632) show no main plume.
    this.model.update(this.gearAmount,still||this.immersed?0:Math.max(0,this.smoothed.z),this.controls,this.hoverMode,dt,grounded,wash,load,this.stepTail(dt, underLiquid))
    // A ball carries its vehicle; even idle thrust must stay dark inside it before sampling water outlets.
    this.model.plume.mesh.visible = !this.zorbed
    // Under water each thruster turns to a propulsor as it goes under (issue 81).
    this.model.plume.setWater(this.terrain, dt)
  }
  /** The existing gear batch and plume can be submitted even when gameplay hides them. */
  drawCoveredLandingGear(deploy: boolean, draw: () => void): void {
    const near = this.model.near
    const gear = near.gear, plume = this.model.plume.mesh
    const bodyVisible = near.object.visible, gearVisible = gear.visible, plumeVisible = plume.visible
    try {
      if (deploy) near.setGear(1)
      near.object.visible = gear.visible = plume.visible = true
      draw()
    } finally {
      try {
        if (deploy) near.setGear(this.gearAmount)
      } finally {
        near.object.visible = bodyVisible
        gear.visible = gearVisible
        plume.visible = plumeVisible
      }
    }
  }

  protected override applyColors():void {
    this.model?.setColors(this.colors.body, this.colors.accent, this.colors.trim)
  }
  private resetTransientLiquidAndFlight(): void {
    this.immersed = false
    this.tumbleClock = 0
    this.tumblePhase = 0
    this.wasFlying = false
    this.catchRemaining = 0
    this.omniTireContacts = 0
    this.omniTireDepth = 0
    this.object.userData.repulsorBurst = 0
    this.object.userData.repulsorLoad = 0
  }
  override setParked(parked: boolean): void {
    super.setParked(parked)
    if (parked) this.resetTransientLiquidAndFlight()
  }
  override teleport(position:THREE.Vector3,heading=0):void {
    this.resetTransientLiquidAndFlight()
    super.teleport(position,heading)
    this.smoothed.set(0,0,0,0)
  }
  /** A fresh jet: gear as built and any altitude-hold release from an earlier arrival forgotten. */
  override resetForWorld():void {
    super.resetForWorld()
    this.resetTransientLiquidAndFlight()
    this.gearAmount = 0
    this.brakeSpin.reset()
    this.gearCollider.setEnabled(false)
    this.colliderGear = 0
    this.colliderOmni = false
    this.holdReleased = this.freshHoldRelease = false
    this.smoothed.set(0, 0, 0, 0)
    this.controls.set(0, 0, 0)
    this.heldThrottle = NaN
    this.wingsOpen = false
    this.atmosDensity = 1.225
    this.stallFactor = 1
    this.tailFold = NaN
    this.tailQuery.stowed = true
    this.model.resetPose()
  }
  override dispose():void {
    this.rays.dispose()
    this.model.dispose()
    super.dispose()
  }
}
