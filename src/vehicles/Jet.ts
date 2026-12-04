import { waterSinking } from './buoyancy'
import * as THREE from 'three/webgpu'
import type { Game } from '../core/Game'
import type { Terrain } from '../world/Terrain'
import { RAPIER, unityTorque } from '../core/physics'
import { defineParam, jetRepulsors, jetCatchDuration } from '../../shared/params'
import { defaultPreset, definePresets } from '../../shared/presets'
import { atmosphereValue } from '../world/weather/params'
import { Vehicle } from './Vehicle'
import { GameJet } from './jetgen/GameJet'
import { jetScale } from './jetgen/size'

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
export const jetDoubleTap = defineParam<number>({ id: 'jet.doubleTap', label: 'Throttle latch double-tap window (s)', group: 'Jet', scope: 'client', default: .3, min: .15, max: .6, step: .01 })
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
const WORLD_UP = new THREE.Vector3(0, 1, 0)
const RIGHTING_SCRATCH = new THREE.Vector3()
/**
 * Hover self-righting torque toward world up. Clamping the degree factor at
 * HOVER_RIGHTING_MIN_DEG keeps small wave tilts linear rather than quadratic
 * (|cross| * deg) without changing large-angle manoeuvring above that threshold.
 */
export function hoverRightingTorque(up: THREE.Vector3, mass: number, out = new THREE.Vector3()): THREE.Vector3 {
  const deg = Math.max(HOVER_RIGHTING_MIN_DEG, up.angleTo(WORLD_UP) * 180 / Math.PI)
  return out.crossVectors(up, WORLD_UP).multiplyScalar(deg * HOVER_RIGHTING_PER_MASS * mass)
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
  deployHeight?: number
  lookahead?: number
}

/**
 * Intelligent landing gear rule across hover and flight modes: stay stowed well above ground,
 * stay down while in ground contact, deploy near terrain or when a descending/forward trajectory
 * will intersect terrain within the lookahead horizon.
 */
export function shouldDeployJetGear(q: JetGearQuery): boolean {
  if (q.zorbed) return false
  if (q.gearContact) return true
  const clearance = q.position.y - q.terrain.heightAt(q.position.x, q.position.z)
  const deployH = Math.max(2.5 * q.size, q.deployHeight ?? jetGearDeployHeight.value)
  const retractH = deployH + 3
  const horizSpeed = Math.hypot(q.velocity.x, q.velocity.z)
  if (q.hoverMode || horizSpeed <= 35) {
    if (clearance <= (q.deployed ? retractH : deployH)) return true
  } else {
    if (clearance <= (q.deployed ? 4.5 * q.size : 3.5 * q.size) && q.velocity.y <= 1) return true
  }
  const speed = Math.hypot(q.velocity.x, q.velocity.y, q.velocity.z)
  if (speed > 0.5 && (q.velocity.y < -0.5 || clearance <= 45)) {
    const horizon = (q.lookahead ?? jetGearLookahead.value) * (q.deployed ? 1.15 : 1)
    const margin = (q.deployed ? 2.5 : 1.8) * q.size
    for (let i = 1; i <= 6; i++) {
      const t = (i / 6) * horizon
      const px = q.position.x + q.velocity.x * t
      const py = q.position.y + q.velocity.y * t
      const pz = q.position.z + q.velocity.z * t
      if (py - q.terrain.heightAt(px, pz) <= margin) return true
    }
  }
  return false
}
const hullVertices = new Float32Array([-1.086619, -0.316382, -1.978747, 0.0, 0.543169, -2.110775, 0.0, -0.324233, -3.398361, 0.0, 0.482615, 1.50864, -3.851598, 0.125607, 1.143191, 0.0, -0.589476, -2.522558, 0.0, -0.636839, 0.479384, 0.0, -0.166176, 2.98234, -2.551439, 0.855675, 3.431675, 1.086619, -0.316382, -1.978747, 3.851598, 0.125607, 1.143191, 2.551439, 0.855675, 3.431675])
/** The main nozzle, where flight thrust acts, at the design size (scaled by the jet's size). */
const NOZZLE_AT_DESIGN = new THREE.Vector3(0,0,2.971839)

/** Mira VhiclJet.cs 84-211, terra.jet.prefab and CoreSettings.cs 52-56. */
export class Jet extends Vehicle {
  readonly kind = 'jet' as const
  /** Camera distance: the original's 5 at the design size, scaled with the jet. */
  readonly camOffset: number
  /**
   * Uniform scale from the design to jet.length (jetgen/size.ts): the model, collider, gear,
   * nozzle, eye, camera and effect points. Mass and inertia stay the original's.
   */
  readonly size: number
  private readonly nozzlePosition: THREE.Vector3
  readonly ridePosition = new THREE.Object3D()
  private readonly model: GameJet
  private gearAmount = 0
  /** The gear amount the collider was last synchronized to. It starts disabled. */
  private colliderGear = 0
  /** Keep altitude hold off after materialization until gear contact or positive lift input. */
  private holdReleased = false
  private freshHoldRelease = false
  releaseHoverHold():void {this.holdReleased=true;this.freshHoldRelease=true}
  private gearHasContact():boolean {
    let touching=false
    this.game.world.contactPairsWith(this.gearCollider,other=>{
      this.game.world.contactPair(this.gearCollider,other,manifold=>{
        if(Math.abs(manifold.normal().y)<.5)return
        for(let i=0;i<manifold.numSolverContacts();i++){
          if(manifold.solverContactDist(i)<=.02)touching=true
        }
      })
    })
    return touching
  }
  private readonly gearCollider: RAPIER.Collider
  private readonly smoothed = new THREE.Vector4()
  private readonly invQ = new THREE.Quaternion()
  private wasFlying = false
  private catchRemaining = 0
  private readonly qBuf = new THREE.Quaternion()
  private readonly thrustQ = new THREE.Quaternion()
  private readonly vBuf1 = new THREE.Vector3()
  private readonly vBuf2 = new THREE.Vector3()
  private readonly vBuf3 = new THREE.Vector3()
  private readonly vBuf4 = new THREE.Vector3()
  private readonly vBuf5 = new THREE.Vector3()
  private readonly vBuf6 = new THREE.Vector3()
  private readonly eulerBuf = new THREE.Euler()
  private readonly inputVecBuf = new THREE.Vector4()
  private readonly inputCopy = new THREE.Vector4()
  private readonly vectorBuf = new THREE.Vector4()
  private readonly torqueScratch = new THREE.Vector3()
  private readonly torqueOut = new THREE.Vector3()
  /**
   * Stick deflection the moving parts show (ring surfaces, petals, boom collars): pitch, roll,
   * yaw. Smoothed per frame from the input, which remote and bot jets carry too.
   */
  private readonly controls = new THREE.Vector3()
  private readonly controlTarget = new THREE.Vector3()
  /** The hover hold's throttle as last written into input.z, or NaN (see applyForces). */
  private heldThrottle = NaN
  readonly modelReady = Promise.resolve()
  /**
   * The thrust the HUD shows, -1 to 1: in flight the throttle actually applied (0 to 1, never
   * reverse; 0 with the brakes on); in hover the lift axis (Q below zero is the descent).
   */
  get thrustReadout(): number {
    return this.hoverMode?clamp(this.input.z,-1,1):this.input.brakes?0:clamp(this.input.z,0,1)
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
    collider.setDensity(0)
    const scaledHull=RAPIER.ColliderDesc.convexHull(hullVertices.map(v=>v*size))
    if(!scaledHull) throw new Error('Invalid scaled jet collider')
    collider.setShape(scaledHull.shape)
    this.body.setAdditionalMassProperties(200,{x:0,y:0,z:0},inertia,inertiaFrame,true)
    this.body.recomputeMassPropertiesFromColliders()
    // The prefab's landing-gear cube is 3.5 x 1 x 3.5, under the animated gear transform.
    this.gearCollider=this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(1.75*size,.5*size,1.75*size).setTranslation(0,-.783*size,-.3*size).setDensity(0).setCollisionGroups(Vehicle.chassisGroups()),this.body)
    this.gearCollider.setEnabled(false)
    this.model = new GameJet()
    this.object.add(this.model.object)
    this.ridePosition.position.copy(this.model.eye)
    this.object.userData.cockpit = true
    // The Mk2 owns its fitted tail lights; the shared lamp positions float beside its cockpit.
    this.object.userData.ownLamps = true
    this.model.attach()
    this.applyColors()
  }

  /**
   * For the player's own jet, Q and E are lift and thrust, not yaw. The shared input puts those
   * keys on the yaw axis (w), which a gamepad's right stick and the bot pilot also use, so the
   * keys are read directly and their yaw is taken back out. The input is rewritten in place:
   * what is sent to other players is then what this jet flew.
   */
  /**
   * Flight throttle latched by a double tap (owner, 30 November 2026): E twice holds full
   * throttle, Q twice holds idle, and a single tap of either lets go, so releasing the key
   * returns to the neutral half throttle as before. null when nothing is latched.
   */
  private throttleLatch:1|0|null=null
  /** Latched flight throttle state (1 = full, 0 = idle, null = neutral/momentary). */
  get throttleLatchState(): 1 | 0 | null { return this.throttleLatch }
  private readonly tapAt={KeyE:-Infinity,KeyQ:-Infinity}
  /** Seconds of this jet's own steps, for telling a double tap from two slow ones. */
  private tapClock=0
  private readonly tapHeld={KeyE:false,KeyQ:false}
  private resetThrottleLatch(): void {
    this.throttleLatch = null
    this.tapAt.KeyE = -Infinity
    this.tapAt.KeyQ = -Infinity
    this.tapHeld.KeyE = false
    this.tapHeld.KeyQ = false
  }
  private liftKeys(dt=0):void {
    const gameInput=this.game.input
    if(gameInput.suspended||gameInput.typing||this.object.userData.autopilot||this.object.userData.materializing||this.body.isKinematic()){
      this.resetThrottleLatch()
      return
    }
    const held=(this.game.input as {held?:(code:string)=>boolean}).held
    if(!held) return
    const up=held.call(this.game.input,'KeyE'),down=held.call(this.game.input,'KeyQ')
    if(this.zorbed){
      // Clear flight latch & tap history inside the Zorb sphere; thrusters stay inactive.
      this.resetThrottleLatch()
      return
    }
    if(this.hoverMode){
      this.resetThrottleLatch()
    }else{
      const now=(this.tapClock+=dt)
      // Unrolled 2-key check to avoid per-step array allocations; never arm a tap while the opposite key is held.
      if(up&&!this.tapHeld.KeyE){
        if(down)this.resetThrottleLatch()
        else{
          this.throttleLatch=now-this.tapAt.KeyE<=jetDoubleTap.value?(JET_LIFT_KEYS>0?1:0):null
          this.tapAt.KeyE=this.throttleLatch===null?now:-Infinity
        }
      }
      this.tapHeld.KeyE=up
      if(down&&!this.tapHeld.KeyQ){
        if(up)this.resetThrottleLatch()
        else{
          this.throttleLatch=now-this.tapAt.KeyQ<=jetDoubleTap.value?(JET_LIFT_KEYS>0?0:1):null
          this.tapAt.KeyQ=this.throttleLatch===null?now:-Infinity
        }
      }
      this.tapHeld.KeyQ=down
      // Shift airbrake or an external throttle source (gamepad, touch, R/F) releases the latch.
      if(this.input.brakes||this.input.z!==0)this.throttleLatch=null
    }
    if(!up&&!down){
      if(this.throttleLatch!==null)this.input.z=this.throttleLatch
      return
    }
    // With either key down the shared yaw axis holds only their value, never the gamepad's.
    this.input.w=0
    this.input.z=clamp(this.input.z+JET_LIFT_KEYS*((up?1:0)-(down?1:0)),-1,1)
  }

  /** Resolve the human's neutral command before smoothing and replication. Pilots own theirs. */
  private neutralThrottle():void {
    if(!this.hoverMode&&this.input.z>0&&!this.object.userData.materializing)this.holdReleased=false
    // A latched idle (Q twice) is a real zero, not hands off.
    if(!this.isLocal||this.hoverMode||this.zorbed||this.input.z!==0||this.input.brakes||this.throttleLatch!==null||
      this.game.input.suspended||this.object.userData.autopilot||this.object.userData.materializing||
      this.body.isKinematic()||this.holdReleased)return
    // Opposing held throttle keys mean an intentional zero, not hands off.
    if(['KeyQ','KeyE','KeyR','KeyF'].some(code=>this.game.input.held?.(code)))return
    const p=this.body.translation()
    // Keep a newly spawned or just-landed jet planted, including before contact data is ready.
    if(p.y-this.terrain.heightAt(p.x,p.z)<=2.6*this.size)return
    let grounded=false
    for(let i=0;i<this.body.numColliders();i++){
      const collider=this.body.collider(i)
      this.game.world.contactPairsWith(collider,other=>{
        this.game.world.contactPair(collider,other,manifold=>{
          if(Math.abs(manifold.normal().y)<.5)return
          for(let j=0;j<manifold.numSolverContacts();j++){
            if(manifold.solverContactDist(j)<=.02)grounded=true
          }
        })
      })
    }
    if(!grounded)this.input.z=jetNeutralThrottle.value
  }

  protected applyForces(dt:number):void {
    // A hold written last step and not replaced since (a non-local/test jet nobody re-polled) is no command.
    if(!this.isLocal&&this.input.z===this.heldThrottle)this.input.z=0
    this.heldThrottle=NaN
    if(this.isLocal) this.liftKeys(dt)
    const p=this.body.translation()
    const submerged=waterSinking.value && this.terrain.liquidKindAt?.(p.x,p.z)==='water' && (this.terrain.liquidHeightAt?.(p.x,p.z)??-Infinity)>p.y+.5
    if(!submerged)this.neutralThrottle()
    this.catchRemaining = nextJetCatch(this.catchRemaining, this.wasFlying, this.hoverMode && !this.zorbed && !this.object.userData.materializing, dt)
    this.wingsOpen=!this.hoverMode&&!this.zorbed
    this.wasFlying = this.wingsOpen
    // Vhicl.cs 269 smooths all four axes at fixedDeltaTime * 10.
    this.smoothed.lerp(this.inputVecBuf.set(this.input.x,this.input.y,this.input.z,this.input.w),Math.min(1,dt*10))
    const input=this.inputCopy.copy(this.smoothed)
    const vector=this.vectorBuf.copy(this.smoothed).multiplyScalar(jetVectorResponse.value)
    // Keep source force equations; scale digital control authority for demo keyboard use.
    if(!this.hoverMode){input.x*=jetControlResponse.value;input.y*=jetControlResponse.value;input.w*=jetControlResponse.value}
    const posNow=this.body.translation(),velNow=this.body.linvel(),prevGearContact=this.gearAmount>0&&this.gearHasContact()
    const wantGear=shouldDeployJetGear({hoverMode:this.hoverMode,zorbed:this.zorbed,gearContact:prevGearContact,deployed:this.gearAmount>=0.5,size:this.size,position:posNow,velocity:velNow,terrain:this.terrain})
    this.gearAmount=clamp(this.gearAmount+(wantGear?dt:-dt),0,1)
    // The materializer holds the body kinematically; observe its flag before returning.
    if(this.object.userData.materializing)this.releaseHoverHold()
    // Reshape the gear collider only while the gear moves. Replacing the shape every step made
    // Rapier rebuild a resting jet's ground contacts sixty times a second.
    if(this.gearAmount!==this.colliderGear){
      this.colliderGear=this.gearAmount
      this.gearCollider.setEnabled(this.gearAmount>0)
      if(this.gearAmount>0){
        const s=this.size
        this.gearCollider.setShape(new RAPIER.Cuboid(1.75*this.gearAmount*s,.5*this.gearAmount*s,1.75*s))
        this.gearCollider.setTranslationWrtParent({x:0,y:(-.083-.7*this.gearAmount)*s,z:-.3*s})
      }
    }
    const gearContact=this.gearAmount>0&&this.gearHasContact()
    this.wheelsGrounded=!this.zorbed&&this.gearAmount>.5&&gearContact?1:0
    if(this.body.isKinematic()||this.zorbed){
      if(this.zorbed){this.stallFactor=0;this.smoothed.set(0,0,0,0)}
      return
    }
    const q=this.qBuf.copy(this.body.rotation()), inv=this.invQ.copy(q).invert()
    const velocity=this.vBuf1.copy(this.body.linvel()), speed=velocity.length()
    const local=this.vBuf2.copy(velocity).applyQuaternion(inv), up=this.vBuf3.set(0,1,0).applyQuaternion(q)
    const position=this.vBuf4.copy(this.body.translation()), mass=this.body.mass()
    const weight=Math.max(0,-this.game.world.gravity.y)*mass
    const torque=(x:number,y:number,z:number)=>this.body.addTorque(this.torqueScratch.copy(unityTorque(x,y,z)).applyQuaternion(q),true)
    let drag=0,angularDrag=3
    if(this.hoverMode){
      // Not inside a zorb ball: the hold would thrust along the tumbling jet's up axis and carry
      // the ball off sideways or into the air. Manual throttle still works there.
      // Rapier contacts still describe the previous position on the first step after a teleport.
      if(this.holdReleased&&!this.object.userData.materializing&&(this.input.z>0||(!this.freshHoldRelease&&gearContact)))this.holdReleased=false
      this.freshHoldRelease=false
      if(!submerged&&this.input.z===0&&!this.zorbed&&!this.holdReleased){
        // Half throttle balances weight (hoverThrustFactor 2), corrected for tilt, so hands-off
        // the jet keeps the vertical speed the thrusters gave it (owner, 30 Nov 2026: "It's more
        // fun if it continues moving up and down after I apply the thrusters"). jet.hoverHold
        // adds damping of vertical speed on top: 1 is the old altitude hold, 0 pure momentum.
        // Inverted jets cut hands-off hover lift rather than firing thrust downward into terrain.
        const upright=clamp(up.y/.3,0,1)
        const hold=clamp(.5/Math.max(.3,up.y)-velocity.y*.15*jetHoverHold.value,0,1)*upright
        // Fade the hold out near the ground. A jet resting on its gear (hull about 1.3 m up)
        // must keep its weight, or it is frictionless and slides down any slope. Also treat
        // active landing-gear contact as on the ground so a tilted craft's elevated COM never
        // keeps hover hold pushing it across a slope.
        const nearGround=gearContact?0:clamp((position.y-this.terrain.heightAt(position.x,position.z)-1.6*this.size)/this.size,0,1)
        input.z=lerp(input.z,hold,nearGround);this.smoothed.z=input.z
        // Into the command as well, as neutralThrottle does in flight: it is what this jet flies,
        // so other players' copies draw its plume and the HUD shows its thrust.
        if(input.z>0){this.input.z=input.z;this.heldThrottle=input.z}
      }
      // Q (lift below zero): a controlled descent toward jet.descentRate, never a push down.
      // Lift only reduces, from what balances weight toward none; the original's Q was none.
      // It engages on the held key (the raw input), not the smoothed value, which lingers below
      // zero for a moment after Q is released. Hover lift is never negative.
      if(!submerged&&this.input.z<0&&!this.zorbed){
        const sink=Math.max(-1,input.z)*jetDescentRate.value
        input.z=clamp(.5/Math.max(.3,up.y)-(velocity.y-sink)*.15,0,1)
      }
      if(!submerged)input.z=Math.max(0,input.z)
      // terra.jet.prefab: hoverThrustFactor=2, hoverSteerFactor=4, hoverAngDrag=2.
      const catchLift = jetRepulsors.value * this.catchRemaining / jetCatchDuration.value
      this.body.addForce(this.vBuf5.copy(up).multiplyScalar(input.z*2*weight),true)
      if (catchLift > 0 && up.y > 0) {
        const cushion = clamp(.08 * weight - velocity.y * mass * 2, 0, weight)
        this.body.addForce(this.vBuf5.set(0, cushion * catchLift * up.y, 0), true)
      }
      this.body.addTorque(hoverRightingTorque(up,mass,RIGHTING_SCRATCH),true)
      torque(input.y*mass*4,clamp(input.x+input.w,-1,1)*mass*jetHoverYaw.value,-input.x*mass*4)
      const hoverAir=Math.max(0,atmosphereValue())
      drag=jetHoverDrag.value*speed*(this.input.brakes?7:1)*(hoverAir>1?1+(hoverAir-1)*0.45:1)
      angularDrag=this.input.brakes?10:2
    }else{
      // VhiclJet.cs 151-159 preserves the original clamped two-piece atmosphere and stall curves.
      // That curve is Earth's; the planet's own air (world.atmosphere, 0 vacuum to 1 Earthlike, >1 dense)
      // scales it, so lift, drag and control surfaces scale with air density across thin and dense worlds.
      const air=Math.max(0,atmosphereValue())
      this.atmosDensity=(position.y<15240?lerp(1.225,.18756,position.y/15240):lerp(.18756,.017102,position.y/30480))*air
      const effStall=air>1?jetStall.value/Math.sqrt(air):jetStall.value
      const aoa=speed>1e-8?local.y/speed:0
      this.stallFactor=speed<effStall?lerp(1,0,((speed-effStall*.8)/effStall)*10):clamp(Math.abs(aoa)-.65-this.vectorShare()*JET_VECTOR_STALL_EASE,0,.1)*10
      const thrustPitch=-vector.y*lerp(20,5,speed/(jetStall.value*5))*Math.PI/180
      const thrustYaw=(-vector.x+clamp(-local.x*(vector.w===0?1:.5),-10,10)-vector.w*15)*Math.PI/180
      // Mirror Unity's local quaternion: axial X and Y signs reverse in our frame.
      const thrustRotation=this.thrustQ.setFromEuler(this.eulerBuf.set(-thrustPitch,-thrustYaw,0,'YXZ'))
      // Flight throttle is 0 to 1, as in the original (VhiclMe.cs 18-21, InputThrottle on the jet
      // prefab: (axis + 1) / 2). Q is idle, never reverse thrust: reversed, the jet slewed round
      // and flew on tail-first.
      const throttle=this.input.brakes?0:clamp(input.z,0,1)
      const thrust=this.vBuf5.set(0,0,-1).applyQuaternion(thrustRotation).applyQuaternion(q).multiplyScalar(throttle*jetFlightThrust.value*weight*.99)
      const nozzle=this.vBuf6.copy(this.nozzlePosition).applyQuaternion(q).add(position)
      this.body.addForceAtPoint(thrust,nozzle,true)
      // Control surfaces need air; reaction thrusters take over as it thins, so the jet still
      // pitches and rolls in a vacuum. They are off at full atmosphere: Earthlike flight is unchanged.
      // The original reversed the control surfaces when moving backwards (locvel.z > 0 ? 1 : -1);
      // with the jet flying tail-first that turned every input around. They act one way only.
      const airAuthority=lerp(0,1,(speed/effStall)*.7)*this.atmosDensity
      const authority=airAuthority+Math.max(0,1-air)*JET_THRUSTER_AUTHORITY
      torque(input.y*mass*jetSteer.value*.2*authority,0,-input.x*mass*jetSteer.value*.75*authority)
      this.vectorPitch(q,inv,throttle,mass)
      this.stabilise(local,speed,airAuthority,input.x,mass,weight,velocity,up,q,inv,submerged?0:throttle)
      if(this.stallFactor<1){
        // VhiclJet.cs 180 has an asymmetric negative-AoA clamp; preserve it for the port.
        const coefficient=aoa>0?-Math.min(.3,aoa):Math.max(-.3,-aoa)
        this.body.addForce(this.vBuf5.copy(up).multiplyScalar(jetLift.value*this.atmosDensity*local.z*local.z*15*coefficient*(1-this.stallFactor)),true)
      }
      if(this.stallFactor>=.5){
        const forward=this.vBuf5.set(0,0,-1).applyQuaternion(q)
        const angle=speed>1e-8?velocity.angleTo(forward)*180/Math.PI:0
        drag=speed*lerp(jetDrag.value,jetDrag.value*5,angle/90)*this.atmosDensity
      }else{
        // VhiclJet.cs 208 is VelocityChange, so it is deliberately not multiplied by dt.
        const k=jetDrag.value*this.atmosDensity*(this.input.brakes?5:1)
        const lat=Math.min(.85,k*3)
        const fwd=Math.min(.85,k)
        const dv=this.vBuf5.set(-local.x*lat,-local.y*lat,-local.z*fwd).applyQuaternion(q)
        this.body.applyImpulse(dv.multiplyScalar(mass),true)
      }
    }
    this.body.setLinvel(this.vBuf5.copy(this.body.linvel()).multiplyScalar(Math.max(0,1-drag*dt)),true)
    this.body.setAngvel(this.vBuf5.copy(this.body.angvel()).multiplyScalar(Math.max(0,1-angularDrag*dt)),true)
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
    return jetVectorPitch.value*this.body.mass()*clamp(this.smoothed.z,0,1)
  }
  /** Flight: the thrust-vectoring pitch torque (jet.vectorPitch), fading out toward jet.vectorMaxRate. */
  private vectorPitch(q:THREE.Quaternion,inv:THREE.Quaternion,throttle:number,mass:number):void {
    const stick=this.smoothed.y
    if(stick===0||throttle<=0||jetVectorPitch.value<=0)return
    // Nose up is +x in the jet's frame; pulling back (stick below 0) asks for nose up.
    const rate=this.vBuf5.copy(this.body.angvel()).applyQuaternion(inv).x*-Math.sign(stick)
    const fade=clamp(1-rate/(jetVectorMaxRate.value*Math.PI/180),0,1)
    const x=-stick*jetVectorPitch.value*mass*throttle*fade
    this.body.addTorque(this.vBuf5.set(x,0,0).applyQuaternion(q),true)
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
    out.set(0,0,0)
    const q=this.qBuf.copy(this.body.rotation()),inv=this.invQ.copy(q).invert()
    const local=this.vBuf5.copy(this.body.linvel()).applyQuaternion(inv),speed=local.length()
    const mass=this.body.mass(),density=this.atmosDensity/1.225
    const air=Math.max(0,atmosphereValue())
    const effStall=air>1?jetStall.value/Math.sqrt(air):jetStall.value
    const airAuthority=lerp(0,1,(speed/effStall)*.7)*this.atmosDensity
    const dampAuth=Math.min(airAuthority,3.2)
    const w=this.vBuf6.copy(this.body.angvel()).applyQuaternion(inv)
    // Weathervane: nose toward the airflow. Pitch error is the flow's angle above the nose
    // (negative when nose is pitched up for positive lift), yaw error its angle to the right;
    // both read the whole circle, so a tail-first jet turns round. Stronger with airspeed
    // (squared up to the stall speed). In pitch it leaves alone the wing's lift band
    // ([-0.3, +0.05] rad, VhiclJet.cs 178: lift grows to 0.3), so positive-AoA turns keep
    // their lift and only a stall or worse is pulled back.
    if(speed>1){
      const vane=jetWeathervane.value*mass*Math.min(1,(speed/effStall)**2)*density
      const pitchError=Math.atan2(local.y,-local.z)
      out.x+=vane*(pitchError-clamp(pitchError,-JET_LIFT_BAND_ABOVE,JET_LIFT_BAND_BELOW))
      out.y-=vane*Math.atan2(local.x,-local.z)
    }
    // Rate damping, scaled like the control surfaces (capped so Euler step stays stable in dense air).
    out.x-=jetPitchDamping.value*mass*w.x*dampAuth
    out.z-=jetRollDamping.value*mass*w.z*dampAuth
    // Wings level when no roll is held: right wing up (right.y > 0) rolls back down.
    if(Math.abs(this.smoothed.x*jetControlResponse.value)<.05){
      const right=this.vBuf5.set(1,0,0).applyQuaternion(q)
      out.z-=jetRollLevel.value*mass*right.y*airAuthority
    }
    return out
  }

  private stabilise(local:THREE.Vector3,speed:number,airAuthority:number,rollInput:number,mass:number,weight:number,
    velocity:THREE.Vector3,up:THREE.Vector3,q:THREE.Quaternion,_inv:THREE.Quaternion,throttle:number):void {
    const t=this.stabilityTorque(this.torqueOut)
    // Coordinated turn: A and D also yaw the way they roll (rollInput > 0 rolls right).
    t.y-=rollInput*mass*jetSteer.value*.2*jetTurnYaw.value*airAuthority
    this.body.addTorque(this.torqueScratch.copy(t).applyQuaternion(q),true)
    // Handover: below flying speed (forward airspeed against jet.handover x stall speed) hover
    // lift carries the weight, vertical speed is damped and the jet is held level, fading out as
    // the wings take over. Only under power: with the throttle closed (a jet parked in flight
    // mode, or one gliding down) there is no lift to hand over, so it settles or sinks.
    if(jetHandover.value>0){
      const forward=Math.max(0,-local.z)
      const k=clamp(1-forward/(jetStall.value*jetHandover.value),0,1)*clamp(throttle/.5,0,1)
      if(k>0){
        // A held pitch stick is a manoeuvre, not a handover: the levelling and the vertical
        // damping let go in proportion (issue 74: at the top of a slow loop they rolled the nose
        // back from past vertical to 35 degrees against full pull-back). The weight support stays.
        const hold=1-clamp(Math.abs(this.smoothed.y),0,1)
        this.body.addForce(this.vBuf5.set(0,k*(weight-velocity.y*mass*1.5*hold),0),true)
        this.body.addTorque(hoverRightingTorque(up,mass,RIGHTING_SCRATCH).multiplyScalar(k*hold),true)
      }
    }
  }
  override update(dt:number,alpha:number):void {
    super.update(dt,alpha)
    // Visual only: the moving parts follow the stick in both modes. Pulling back (y below 0) is
    // nose up; x is roll right, and in hover also a turn (the hover torque yaws on x + w); w is
    // yaw right. From the input, not the physics: remote copies and parked bodies step no
    // forces but carry the input. Smoothed per frame so they glide at any frame rate. Inside a
    // zorb ball the stick drives the ball and the parts rest.
    const i=this.input,still=this.zorbed||this.object.userData.materializing===true
    this.controlTarget.set(still?0:clamp(-i.y,-1,1),still?0:clamp(i.x,-1,1),still?0:clamp(this.hoverMode?i.x+i.w:i.w,-1,1))
    this.controls.lerp(this.controlTarget,1-Math.exp(-dt*CONTROL_GLIDE))
    const posNow=this.body.translation()
    const grounded=this.wheelsGrounded>0||(this.hoverMode&&!this.zorbed&&this.gearAmount>.5&&this.smoothed.z<=.01&&posNow.y-this.terrain.heightAt(posNow.x,posNow.z)<=1.65*this.size)
    const wash=still?{pitch:0,rollYaw:0,lift:0}:{pitch:clamp(this.smoothed.y,-1,1),rollYaw:clamp(this.smoothed.x+.5*this.smoothed.w,-1,1),lift:clamp(this.smoothed.z,0,1)}
    const clearance = posNow.y - Math.max(this.terrain.heightAt(posNow.x,posNow.z), this.terrain.liquidHeightAt?.(posNow.x,posNow.z) ?? -Infinity)
    const burst = this.catchRemaining / jetCatchDuration.value
    const load = this.hoverMode && !still && (!grounded || wash.lift > .01 || burst > 0)
      ? jetRepulsors.value * (.35 + wash.lift + .4 * clamp(1 - clearance / 6, 0, 1) + 1.5 * burst) : 0
    this.object.userData.repulsorLoad = load
    this.object.userData.repulsorBurst = burst * jetRepulsors.value
    this.model.update(this.gearAmount,still?0:Math.max(0,this.smoothed.z),this.controls,this.hoverMode,dt,grounded,wash,load)
    // A ball carries its vehicle; even idle thrust must stay dark inside it before sampling water outlets.
    this.model.plume.mesh.visible = !this.zorbed
    // Under water each thruster turns to a propulsor as it goes under (issue 81).
    this.model.plume.setWater(this.terrain, dt)
  }
  /** The existing gear batch and plume can be submitted even when gameplay hides them. */
  drawCoveredGear(deploy: boolean, draw: () => void): void {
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
    this.model?.setColors(this.colors.body, this.colors.accent)
  }
  override setParked(parked: boolean): void {
    super.setParked(parked)
    if (parked) this.resetThrottleLatch()
  }
  override teleport(position:THREE.Vector3,heading=0):void {super.teleport(position,heading);this.smoothed.set(0,0,0,0);this.resetThrottleLatch()}
  /** A fresh jet: gear as built and any altitude-hold release from an earlier arrival forgotten. */
  override resetForWorld():void {
    super.resetForWorld()
    this.resetThrottleLatch()
    this.gearAmount = 0
    this.gearCollider.setEnabled(false)
    this.colliderGear = 0
    this.holdReleased = this.freshHoldRelease = false
    this.smoothed.set(0, 0, 0, 0)
    this.controls.set(0, 0, 0)
    this.heldThrottle = NaN
    this.wingsOpen = false
    this.atmosDensity = 1.225
    this.stallFactor = 1
    this.model.resetPose()
  }
  override dispose():void {
    this.model.dispose()
    super.dispose()
  }
}
