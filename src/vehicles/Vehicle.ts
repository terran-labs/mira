import { ThrottleLatch } from '../core/ThrottleLatch'
import { retire } from '../core/retire'
import { pickEnergyTint } from './effects/energyTint'
import { markWatchedCurveTree } from '../world/curve'
import { BodyState } from './bodyState'
import { CYBER_REST_HEIGHT } from './cyber/params'
import { REY_REST_HEIGHT } from './rey/params'
import { BUGGY_REST } from '../core/chaseStand'
import { VehicleMatrixWalk } from './matrixWalk'
import { fxLuminousEnergy, monumentPhenomena, phenomenaDelay, phenomenaSelector } from '../../shared/previewParams'
import { landmarkResonance } from '../world/terrain/landmarkResonance'
import { clearMushroomTrip, sanctuaryVisit, stepMushroomTrip } from '../world/terrain/sanctuaryVisit'
import { COCKPIT_BELOW_EYE, clearCockpit, muzzleLocal, setCockpit } from '../gear/cockpit'
import {applyVehicleLiquid,createLiquidState,registerLiquidTerrain} from './lava'
/**
 * Vehicle base class.
 *
 * A vehicle is one Rapier rigid body plus a Three.js object. Subclasses implement
 * `applyForces`, which is the port of the original script's FixedUpdate: read `this.input`
 * and the shared parameters, cast rays, add forces. Nothing else moves the body.
 *
 * Local and remote vehicles are the same class. A local vehicle copies the player's input
 * each step. A remote one has its `input` and target state written by the network layer,
 * which is why all control state lives in `input` and `getState`/`setState` here.
 */
import { gearWaits } from '../core/lateGear'
import { reportRescue } from '../core/rescueLog'
import { LiftOut } from './liftOut'
import { worldGravity } from '../../shared/params'
import { DEFAULT_SKIN, DEFAULT_TRIM } from '../../shared/protocol'
import * as THREE from 'three/webgpu'
import { VehicleSurfaceResponse, vehicleWetBounce } from './wetBounce'
import { vehicleReach } from './buggyHull'
import { localBox } from '../world/water/vehicleWaterFx'
import { setPadAir } from '../world/terrain/padMovers'
import type { Game, System } from '../core/Game'
import { type InputState, emptyInput } from '../core/Input'
import { FIXED_DT, TIMBER_GROUPS, GROUP_ALL, GROUP_TERRAIN, GROUP_VEHICLE, RAMP_DECK_GROUPS, RAMP_PROBE_GROUPS, RAPIER, groups } from '../core/physics'
import type { Terrain } from '../world/Terrain'
import type { AirGyroState } from './chassis/BrushDrivetrain'
import { graphicsLevel, levelNumber } from '../core/quality'
import { detailDistances, shadowFar, vehicleShadowFar, type VehicleDetail } from './skins/mergeStatic'
import { VehicleShadowFade } from './shadowFade'
import type { VehicleKind } from './index'
import type { LaunchState } from './chassis/LaunchControl'
import { ZORB_CHEAP_DISTANCE, ZORB_DEFAULT_CAM_OFFSET, ZorbBall, type ZorbShield, acquireZorbShield, releaseZorbShield, zorbSpeed } from './zorb'

/** Everything needed to reproduce a vehicle on another client. Plain numbers for the wire. */
/**
 * Dispatched on `vehicle.object` after `shiftBy` has moved the vehicle, so things drawn in
 * world space that belong with it (tyre marks, dust, trails) can move too. Listeners must not
 * move the vehicle.
 */
/** One foot coming down: where, which way it pointed (level, unit length) and which foot (#887). */
export interface Footfall { readonly point: THREE.Vector3; readonly facing: THREE.Vector3; readonly side: -1 | 1 }
export interface TileShiftEvent { type: 'tileshift'; dx: number; dz: number }
export type VehicleObjectEvents = THREE.Object3DEventMap & { tileshift: TileShiftEvent }

export interface VehicleState {
  p: [number, number, number]
  q: [number, number, number, number]
  /** Linear velocity. */
  v: [number, number, number]
  /** Angular velocity. */
  w: [number, number, number]
  input: InputState
}

/** Per wheel contact state for skidmarks and dust. See `Vehicle.getWheelEffects`. */
export interface WheelEffect {
  /** The wheel's suspension ray hit something this step. */
  grounded: boolean
  /** World space contact point (last hit; stale while not grounded). */
  readonly point: THREE.Vector3
  /** World space surface normal at the contact (last hit; stale while not grounded). */
  readonly normal: THREE.Vector3
  /** Sideways speed of the wheel over the ground in m/s, absolute. 0 while not grounded. */
  slip: number
  /** Tyre width as a multiple of the standard tyre's, for the tyre marks. Absent means 1. */
  width?: number
}

/**
 * One wheel (or track pod) as the liquid effects see it (issue 498): where its hub is in the body's
 * frame, how big it is and how fast its rim runs. Water and lava effects (WaterEffects.ts, spray,
 * ripples, wet sheen, liquid audio) read every vehicle's wheels through this alone, never by the
 * vehicle's kind, so a new vehicle splashes and sprays by its own real wheels.
 */
export interface WaterWheel {
  /** Hub, metres, in the body's frame (x right, y up, z back; forward is -z). */
  x: number
  y: number
  z: number
  /** Radius to the tread, metres (for a track pod, hub to the bottom of the belt). */
  radius: number
  /** Tread width, metres. */
  width: number
  /**
   * For a track pod: how long its belt lies on the ground, metres, along the body (issue 708).
   * Omitted for a tyre, whose contact is short.
   */
  length?: number
  /** The rim's speed, m/s, positive turning the way that drives the vehicle forward. */
  rimSpeed: number
}
export function createWaterWheels(count: number): WaterWheel[] {
  return Array.from({ length: count }, () => ({ x: 0, y: 0, z: 0, radius: 0.5, width: 0.5, rimSpeed: 0 }))
}
const NO_WATER_WHEELS: readonly WaterWheel[] = []

/**
 * Generic surface-entry transition surge reported by a vehicle venting air or plunging into
 * liquid (e.g. a cushion bleeding into a dive). Drives concentric wave rings and multi-stage
 * surface splashes in WaterEffects / Spray without vehicle-kind branching (#498, #701).
 */
export interface LiquidTransitionFx {
  /** 0..1 intensity of pressurized air/cushion venting onto the liquid surface. */
  vent: number
  /** 0..1 intensity of heavy hull plunge displacement while slicing beneath the surface. */
  plunge: number
  /** Monotonic counter incremented when a new surface transition starts. */
  seq: number
}

export function createWheelEffects(count = 4): WheelEffect[] {
  return Array.from({ length: count }, () => ({
    grounded: false, point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0), slip: 0,
  }))
}

/** Longest slice of a step's motion tested against the ground, in metres. */
const GUARD_SLICE = 0.5
/** How far under the surface a vehicle's centre may be before the guard acts. Hulls bottom out a few centimetres above it. */
const GUARD_DEPTH = 0.25
/** Height above the surface the centre is put back at. */
const GUARD_LIFT = 0.35
/** A move longer than this in one step is a teleport: the speed clamp allows 10 m. */
const GUARD_MAX_STEP = 25
/** Ground the collider still covers past the tile edge, a little inside its 128 m margin. */
const GUARD_EDGE = 120
const UP_AXIS = new THREE.Vector3(0, 1, 0)
const ZERO_VEC = { x: 0, y: 0, z: 0 }
const SHIFT_SCRATCH = { x: 0, y: 0, z: 0 }
const tmpQuat = new THREE.Quaternion()
const carryQuat = new THREE.Quaternion()
const carryVec = new THREE.Vector3()
const CARRY_QUAT = new THREE.Quaternion()
const tmpForward = new THREE.Vector3()
const tmpUp = new THREE.Vector3()

/**
 * How high each vehicle's origin sits above level ground when it rests on what carries it:
 * the buggy on its tyres, the tank on its tracks, the jet on its landing gear, the hovercraft
 * on its cushion. Used by `heightAboveSurface`, so a parked vehicle reads 0 m and not the
 * height of its own body. Measured, not designed: tests/vehicles2/height-above-surface.test.ts
 * settles each vehicle and fails if its stance has moved more than a few centimetres from
 * these, which is the cue to update the number.
 *
 * The jet's figure is the bottom of its lowered landing gear (Jet.ts: a 0.5 m half height box
 * centred 0.783 m under the origin). The hovercraft's is where its four repulsor pads balance
 * its weight with the default pad settings (Hovercraft.ts); it has no height setting of its own.
 */
export const REST_HEIGHT: Readonly<Record<string, number>> = { buggy: BUGGY_REST, 'buggy-syn3h': BUGGY_REST, jet: 1.283, hovercraft: .87, tank: .69, cyber: CYBER_REST_HEIGHT, omega: 1.01, rey: REY_REST_HEIGHT }

/** Live vehicles currently in physics worlds, for velocity-scaled Dune personal shield proximity checks (#459). */
export const activeVehicles = new Set<Vehicle>()

/**
 * While true, every vehicle keeps its close look whatever the camera's distance. Leaving a world
 * climbs the camera away from every vehicle at once; switching them all to distant models
 * never drawn before compiled their GPU pipelines together, 0.5 to 0.7 s frames at High.
 */
export const vehicleDetail = { holdNear: false }

const LIFT_AT = new THREE.Vector3()

/**
 * Reasons a vehicle is not drawn (Vehicle.setHidden). Bits, so reasons combine: a vehicle shows
 * only when none applies.
 */
export const VehicleHidden = {
  /** A staged arrival holds the vehicle out of sight until it is released (Materialize). */
  conceal: 1,
  /** Behind the camera or over the horizon of a round world (RoundCull). */
  cull: 2,
  /** The local driver's ride visibility is set to zero. */
  ride: 4,
  /** Bot visual meshes stay hidden until the real shell/skin is mounted (#2085). */
  unmounted: 8,
} as const
export type VehicleHidden = typeof VehicleHidden[keyof typeof VehicleHidden]

export abstract class Vehicle implements System {
  private readonly surfaceResponse: VehicleSurfaceResponse
  /**
   * Where the vehicle meets water, for its wet sheen (wetBounce.ts): the bottom of every wheel it
   * reports (getWaterWheels) and the bottom of its body where it rests. Generic, so every vehicle
   * reads wet after water whatever its wheels; one that touches water elsewhere adds samples.
   */
  protected sampleWetFootprint(response: VehicleSurfaceResponse): void {
    const wheels = this.getWaterWheels()
    for (let i = 0; i < wheels.length; i++) { const w = wheels[i]; response.sample(w.x, w.y, w.z, w.radius) }
    // Where it rests on what carries it, with a hand's reach: a cushion's skirt rides in its own spray.
    response.sample(0, -this.restHeight(), 0, 0.25)
  }
  /**
   * Every wheel or track pod the vehicle stands on (issue 498, `WaterWheel`), in a persistent array
   * updated in place: no allocation. A vehicle with no wheels (a jet, a hovercraft) returns none.
   * Never a fixed count: a six-wheeled build reports six.
   */
  getWaterWheels(): readonly WaterWheel[] { return NO_WATER_WHEELS }
  /**
   * True when this build seats its drawn tyres or track pods on the drawn ground before each draw
   * (issues 592, 639, prepareWorldDraw), once its drawing is ready.
   */
  seatsDrawnTyres(): boolean { return false }
  /**
   * Air the vehicle presses on a liquid without touching it, for the liquid effects: a cushion
   * (a hovercraft's) or a downwash (a jet's). Null for a vehicle that only touches it.
   */
  liquidAir(): 'cushion' | 'downwash' | null { return null }
  /**
   * Generic surface-entry transition surge (pressurized air vent and heavy hull plunge), written
   * into `out` with zero allocations so liquid effects drive transition waves and splashes without
   * branching on vehicle kind (#498, #701). Returns true while a transition is active.
   */
  liquidTransitionFx(_out: LiquidTransitionFx): boolean { return false }
  private planRadius = 0
  /** The solid hull's horizontal extents from the body centre in metres. */
  private readonly planReach = { top: 0, beam: 0, nose: 0, tail: 0 }
  private planColliders = -1
  /**
   * The radius of a circle as big as the hull seen from above, metres: from the extents of its
   * solid colliders in the body's frame, measured again only when the colliders change (issue 708).
   * 0 for a body with no bounded collider.
   */
  hullPlanRadius(): number {
    const body = this.body
    if (!body) return 0
    const n = body.numColliders()
    if (n === this.planColliders) return this.planRadius
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, top = 0
    for (let i = 0; i < n; i++) {
      const col = body.collider(i)
      if (col.isSensor()) continue
      const box = localBox(col)
      if (!box) continue
      const t = col.translationWrtParent() ?? { x: 0, y: 0, z: 0 }
      top = Math.max(top, t.y + box.c.y + box.h.y)
      const cx = t.x + box.c.x, cz = t.z + box.c.z
      x0 = Math.min(x0, cx - box.h.x); x1 = Math.max(x1, cx + box.h.x)
      z0 = Math.min(z0, cz - box.h.z); z1 = Math.max(z1, cz + box.h.z)
    }
    const halfBeam = (x1 - x0) / 2, halfLength = (z1 - z0) / 2
    this.planReach.top = top
    this.planReach.beam = halfBeam > 0 ? Math.max(-x0, x1) : 0
    this.planReach.nose = Math.max(0, -z0)
    this.planReach.tail = Math.max(0, z1)
    this.planRadius = halfBeam > 0 && halfLength > 0 ? Math.sqrt(4 * halfBeam * halfLength / Math.PI) : 0
    this.planColliders = n
    this.standKey = NaN
    return this.planRadius
  }
  private readonly stand = { top: 0, beam: 0, nose: 0, tail: 0, long: 0, radius: 0 }
  private standKey = NaN
  /** Only a change to the wheel footprint invalidates the plan. Suspension travel leaves it alone. */
  protected get wheelPlanKey(): number { return 0 }
  /**
   * Extents from the body centre in metres, including the hull, tyres and track pods.
   * Measure once per build and again if the solid parts or tyre size change.
   */
  standingPlan(): Readonly<typeof this.stand> {
    this.hullPlanRadius()
    const { stand, wheelPlanKey } = this
    if (this.standKey === wheelPlanKey) return stand
    this.standKey = wheelPlanKey
    stand.top = this.planReach.top
    stand.beam = this.planReach.beam
    stand.nose = this.planReach.nose
    stand.tail = this.planReach.tail
    for (const wheel of this.getWaterWheels()) {
      const end = wheel.length ? wheel.length / 2 : wheel.radius
      stand.beam = Math.max(stand.beam, Math.abs(wheel.x) + wheel.width / 2)
      stand.nose = Math.max(stand.nose, end - wheel.z)
      stand.tail = Math.max(stand.tail, end + wheel.z)
    }
    stand.long = Math.max(stand.nose, stand.tail)
    stand.radius = vehicleReach(stand.beam, stand.nose, stand.tail)
    return stand
  }
  /** The drawn vehicle. Water sorts its transparent parts each frame (WaterEffects, acrossSurface.ts), so it is marked as sorted (#736). */
  readonly object = Object.assign(new THREE.Group(), { userData: { acrossWaterVehicle: true } })
  /**
   * Why the vehicle is hidden (VehicleHidden bits); it is drawn only while none applies. Each
   * owner sets and clears only its own reason, so an arrival's concealment and the round-world
   * cull cannot undo each other. Written through setHidden; read through hiddenBy.
   */
  private hiddenReasons = 0
  private readonly visualDetails=new Set<VehicleDetail>()
  private readonly visualDetailList: VehicleDetail[] = []
  private readonly shadowFade = new VehicleShadowFade()
  /** Past its shadow's reach: the shadow is dissolving or gone. */
  private shadowGone = false
  private remoteShadowOff = false
  private readonly authoredShadow = new WeakMap<THREE.Mesh, boolean>()
  readonly liquidState=createLiquidState()
  get lavaDepth():number {return this.liquidState.lavaDepth}
  get stuck():boolean {return this.liquidState.stuck}
  /** HUD hint: a wet buggy with closed wings and the shared escape lift enabled. */
  get canLiftOut():boolean {return !this.wingsOpen&&this.liquidState.wingLiftAvailable}
  readonly body: RAPIER.RigidBody
  /**
   * The body's position, rotation and velocities, read from Rapier once per change (bodyState.ts).
   * For readers that use the numbers at once: the objects are reused, so never keep or change them.
   */
  readonly state: BodyState
  /** This vehicle's own matrix walk (matrixWalk.ts): parts recomposed only when moved, none while culled. */
  private readonly matrixWalk: VehicleMatrixWalk
  /** Control state for this step. Written by the player or by the network layer. */
  readonly input: InputState = emptyInput()
  /**
   * The driver's eye, for the ride camera: an Object3D parented to `object`, inside the
   * canopy and at least 0.25 m from any surface (PATTERN.md rule 3). A vehicle without one
   * is viewed from 0.95 m above its origin, the Unity prefab's RideCam. A vehicle modelled to
   * be sat in also sets `this.object.userData.cockpit = true`, and the ride camera then hides
   * none of it; without that flag the camera hides the vehicle from its own seat.
   */
  readonly ridePosition?: THREE.Object3D
  /** A single moving lamp. Its lens supplies the origin while the vehicle supplies the heading. */
  readonly headlightAnchor?: THREE.Object3D
  /** True when this client simulates and owns the vehicle. */
  isLocal = true
  private _botDriven = false
  /**
   * Driven by a bot's brain (BotBrain), not a person. Assists meant to step aside for a person's
   * own input stay on for bots. Setting this to true hides unmounted bot shells until ready (#2085).
   */
  get botDriven(): boolean { return this._botDriven }
  set botDriven(value: boolean) {
    this._botDriven = value
    this.setHidden(VehicleHidden.unmounted, value && this.mountsUnseen && !this.bodyReady)
  }
  /**
   * Wind acceleration in m/s^2, applied at the centre of mass at the end of each fixed step.
   * Zero by default. The weather system (src/world/weather) sets it on the vehicles this
   * client simulates; remote copies keep zero because their owner already applied it.
   */
  /** Vertical airspeed through a vent, used by wing flight in the air mass frame. */
  thermalAirspeed = 0
  readonly wind = new THREE.Vector3()
  /** True while the vehicle's engines can give no thrust (the Jet under a liquid): its thrust is not heard. */
  get thrustMuted(): boolean { return false }
  /** Display name and stable id, set by whoever spawns it. */
  id = ''
  name = ''
  /** Which vehicle this is, so networking can create the same kind on other clients. */
  abstract readonly kind: VehicleKind
  /** Which build of its kind this is (configs.ts); 0 is the standard one. Set by createVehicle. */
  config = 0
  /** Wheels (or tracks) touching the ground this step. For audio and effects. */
  wheelsGrounded = 0
  /** A vehicle under a wheel or track last step. A bot can drive off even a sensor-only canopy. */
  wheelSupportBody: RAPIER.RigidBody | null = null
  /**
   * The shared wheel gyro state (BrushDrivetrain) for a vehicle whose wheels turn it in the air
   * by throttle, with its arming latch (#712); null for a vehicle without one. Bots read it to
   * release and press again the way a driver must, and tests read its pitch output.
   */
  get airAttitude(): AirGyroState | null { return null }
  /** Unloaded motor or wheel rim speed (m/s) for the airborne engine voice. */
  get unloadedWheelSpeed(): number { return 0 }
  /** True while wings (or a flight mode) are deployed. For audio and effects. */
  wingsOpen = false
  /**
   * True while a rider with arms is waving (#889). Set by the local rider's own step and, on
   * every other screen, from the state it sends (net/RemotePlayer.ts). Only ever a pose.
   */
  waving = false
  /** Launch mode (#922, chassis/LaunchControl.ts): only the trucks, Omega and Cyber, have one. */
  readonly launch?: LaunchState
  /** Current visible wing tip in vehicle-local coordinates; writes into caller-owned storage.
   * False means no anchor is available, so effects must discard the previous trail point. */
  getWingTip(_side: -1 | 1, _out: THREE.Vector3): boolean { return false }
  /**
   * How many feet this vehicle has put down so far, for one that walks (#883). It only counts
   * up; a listener plays a step when it changes. Zero for anything on wheels, tracks or air.
   */
  get footfalls(): number { return 0 }
  /** Where the newest of those feet came down, in world space; undefined for anything that does not walk (#887). */
  get lastFootfall(): Footfall | undefined { return undefined }
  /** World contact for the local rail sparks and sliding sound. */
  get railContact(): THREE.Vector3 | undefined { return undefined }
  /** True on the fixed step the wheels touched down after being fully airborne. For effects. */
  landedThisStep = false
  /** Downward speed in m/s at the last touchdown (valid when `landedThisStep`). For effects. */
  landingImpact = 0
  /**
   * Zorb mode ball (see zorb.ts). Its collider exists while `input.zorb` is on and the world's
   * zorb.speed is above zero, on local and remote copies alike.
   */
  readonly zorb: ZorbBall
  /**
   * Camera rotation the zorb drive is relative to (VehicleMe.js 80-87). The owner copies the
   * game camera here each step; remote copies leave it null and are never driven; headless
   * tests set it directly.
   */
  zorbView: THREE.Quaternion | null = null
  private zorbShield: ZorbShield | null = null
  /** True while the zorb ball collider exists. Controllers skip self righting while it does. */
  get zorbed(): boolean { return this.zorb.active }

  /**
   * Optional: per wheel contact state from the last fixed step, for skidmarks and dust. Returns
   * the same persistent objects every call (no allocation); wheel vehicles list front left,
   * front right, rear left, rear right.
   */
  getWheelEffects?(): readonly WheelEffect[]
  /** Non-black luminous tint for this vehicle's Zorb shield and energy fields (#541). */
  energyTint(): string {
    return pickEnergyTint(this.colors.accent, [this.colors.body, this.colors.trim])
  }
  /** Body, accent and trim colours, kept here so networking can replicate them. */
  readonly colors = { body: '#1768b4', accent: '#49e6ff', trim: DEFAULT_TRIM, skin: DEFAULT_SKIN }

  private lastLuminousEnergy = fxLuminousEnergy.value
  /**
   * Tint the vehicle. Subclasses apply it to their visuals in `applyColors`. `trim` is the third
   * colour (issue 529): trim, intakes and cockpit shells; left out, the vehicle keeps its own.
   */
  setColors(body: THREE.ColorRepresentation, accent: THREE.ColorRepresentation, trim?: THREE.ColorRepresentation, skin?: string): void {
    this.lastLuminousEnergy = fxLuminousEnergy.value
    if (skin !== undefined) this.colors.skin = skin
    this.liveColors.body.set(body); this.liveColors.accent.set(accent)
    if (trim !== undefined) this.liveColors.trim.set(trim)
    this.colors.body = `#${this.liveColors.body.getHexString()}`
    this.colors.accent = `#${this.liveColors.accent.getHexString()}`
    this.colors.trim = `#${this.liveColors.trim.getHexString()}`
    // Keep the published live energy accent luminous so shared force-field canopies never render black (#541).
    this.liveColors.accent.set(this.energyTint())
    this.applyColors()
  }

  /**
   * The same colours as live Color objects, published on `object.userData.vehicleColors` so
   * shared shading (the force field canopy) can follow them without knowing the vehicle class.
   */
  private readonly liveColors = { body: new THREE.Color(this.colors.body), accent: new THREE.Color(this.colors.accent), trim: new THREE.Color(this.colors.trim) }

  protected applyColors(): void {}
  private sanctuaryPainted = false
  private readonly sanctuaryColor = new THREE.Color()

  private stepSanctuary(dt: number, knownPos?: { x: number; y: number; z: number } | null) {
    const monument = landmarkResonance
    let inside = false
    let pos: { x: number; y: number; z: number } | null = knownPos ?? null
    if (monument.active) {
      if (!pos) pos = this.body.translation()
      const dx = pos.x - monument.x, dz = pos.z - monument.z, reach = monument.radius * 0.75
      inside = dx * dx + dz * dz < reach * reach && Math.abs(pos.y - monument.y) < monument.radius
    }
    let velocity: { x: number; y: number; z: number } | null = null
    let slow = false
    if (inside) {
      velocity = this.body.linvel()
      slow = velocity.x * velocity.x + velocity.z * velocity.z < 9
    }
    sanctuaryVisit.step(dt, inside, slow, phenomenaDelay.value, phenomenaSelector.value)
    const { effect, strength } = sanctuaryVisit
    if (effect === 0 || effect === 4) {
      if (!pos) pos = this.body.translation()
      if (!velocity) velocity = this.body.linvel()
      const gravity = -this.game.world.gravity.y * this.body.gravityScale()
      const acceleration = effect === 4 ? gravity * 0.75
        : gravity + Math.max(-gravity, Math.min(12, 2 * (monument.y + 4 - pos.y) - 3 * velocity.y))
      const mass = this.body.mass()
      const fv = this.forceScratch
      fv.x = 0; fv.y = acceleration * mass * strength; fv.z = 0
      this.body.addForce(fv, true)
      if (effect === 0) {
        fv.x = 0; fv.y = mass * strength * (0.2 - this.body.angvel().y); fv.z = 0
        this.body.addTorque(fv, true)
      }
    }
  }

  private stepTripEffects(dt: number, knownPos?: { x: number; y: number; z: number } | null) {
    let paintStrength = 0
    let paintHue = 0
    if (this.isLocal && monumentPhenomena.value) {
      this.stepSanctuary(dt, knownPos)
      if (sanctuaryVisit.effect === 1 && sanctuaryVisit.strength > 0) {
        paintStrength = sanctuaryVisit.strength
        paintHue = (sanctuaryVisit.elapsed * 0.12) % 1
      }
    }
    const trip = stepMushroomTrip(this.body.handle, dt, this.isLocal)
    if (trip && trip.strength > paintStrength) {
      paintStrength = trip.strength
      paintHue = (trip.elapsed * 0.35) % 1
    }
    if (paintStrength > 0) {
      const { body, accent } = this.colors
      const bodyTint = this.sanctuaryColor.setHSL(paintHue, 0.84, 0.5).lerp(this.liveColors.body.set(body), 1 - paintStrength).getHex()
      const accentTint = this.sanctuaryColor.setHSL((paintHue + 0.3) % 1, 0.95, 0.65).lerp(this.liveColors.accent.set(accent), 1 - paintStrength).getHex()
      this.setColors(bodyTint, accentTint)
      this.colors.body = body
      this.colors.accent = accent
      this.sanctuaryPainted = true
    } else if (this.sanctuaryPainted) {
      this.setColors(this.colors.body, this.colors.accent)
      this.sanctuaryPainted = false
    }
  }

  private readonly prevPos = new THREE.Vector3()
  private readonly prevQuat = new THREE.Quaternion()
  private readonly currPos = new THREE.Vector3()
  private readonly currQuat = new THREE.Quaternion()
  private readonly swapStillPos = new THREE.Vector3()
  private readonly swapStillQuat = new THREE.Quaternion()
  private swapStillSteps = 0

  /** Current world Y gravity acceleration (m/s^2, negative downward). */
  get worldGravityY(): number { return this.game.world.gravity.y }

  constructor(
    protected readonly game: Game,
    protected readonly terrain: Terrain,
    position: THREE.Vector3,
    heading = 0,
  ) {
    const q = tmpQuat.setFromAxisAngle(UP_AXIS, heading)
    this.body = game.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(position.x, position.y, position.z)
        .setRotation(q)
        .setCanSleep(false)
        .setCcdEnabled(true),
    )
    this.state = new BodyState(this.body, game.world)
    this.matrixWalk = new VehicleMatrixWalk(this.object, part => this.meetPart(part))
    registerLiquidTerrain(this.body,terrain,this.liquidState)
    // Lily pads part for its cushion or downwash too (issue 1011), by this measure and not its kind.
    setPadAir(this.body, () => (this.zorbed ? null : this.liquidAir()))
    // Gear leaves from the middle of the cockpit (gear/cockpit.ts): just below the driver's
    // eye, read when fired so a seat set later in a subclass counts. No seat: the prefab's 0.95 m.
    setCockpit(this.body.handle,out=>this.ridePosition?out.copy(this.ridePosition.position).setY(this.ridePosition.position.y-COCKPIT_BELOW_EYE):out.set(0,.95-COCKPIT_BELOW_EYE,0))
    this.object.userData.vehicleHeat=this.liquidState
    this.surfaceResponse = new VehicleSurfaceResponse(terrain, this.object)
    // Object3D.copy serializes userData. A visual clone must not copy the owner or its terrain.
    Object.defineProperty(this.object.userData, 'vehicleWetBounce', { value: this.surfaceResponse })
    this.object.userData.rigidCurveRoot = true
    // Walked for the curve only when a part or material under it changes (curve.ts markWatchedCurveTree).
    markWatchedCurveTree(this.object)
    this.object.userData.vehicleColors=this.liveColors
    // How the grass reads this vehicle (src/world/terrain/groundcover.ts): what it is and
    // how it touches the ground. A function, so a userData copy (JSON) leaves it out.
    // `wheels` is every wheel or pod the vehicle reports (getWaterWheels), so each presses its own patch (issue 533).
    // `hullRadius` sizes the wash of a vehicle with no wheels (a hovercraft's cushion, a jet's downwash) from its own hull (issue 708).
    const touch:{kind:string,zorbRadius:number,grounded:number,wheels:readonly WaterWheel[],hullRadius:number}={kind:'',zorbRadius:0,grounded:0,wheels:[],hullRadius:0}
    this.object.userData.vehicleTouch=()=>{touch.kind=this.kind;touch.zorbRadius=this.zorb.active?this.zorb.radius:0;touch.grounded=this.wheelsGrounded;touch.wheels=this.getWaterWheels();touch.hullRadius=this.hullPlanRadius();return touch}
    this.currPos.copy(position)
    this.prevPos.copy(position)
    this.currQuat.copy(q)
    this.prevQuat.copy(q)
    this.object.position.copy(position)
    this.object.quaternion.copy(q)
    this.zorb = new ZorbBall(game.world, this.body, () => (this as { camOffset?: number }).camOffset ?? ZORB_DEFAULT_CAM_OFFSET)
    this.object.userData.registerVehicleDetail=(fn:VehicleDetail)=>{
      if(!this.visualDetails.has(fn)){this.visualDetails.add(fn);this.visualDetailList.push(fn)}
      return()=>{
        if(this.visualDetails.delete(fn)){
          const idx=this.visualDetailList.indexOf(fn)
          if(idx>=0)this.visualDetailList.splice(idx,1)
        }
      }
    }
    game.scene.add(this.object)
    activeVehicles.add(this)
  }

  /** The reasons this vehicle is hidden, as VehicleHidden bits; 0 when it is drawn. */
  get hiddenBy(): number { return this.hiddenReasons }
  /** Hide or show the vehicle for one reason; it shows only when no reason remains. */
  setHidden(reason: VehicleHidden, hidden: boolean): void {
    const next = hidden ? this.hiddenReasons | reason : this.hiddenReasons & ~reason
    if (next === this.hiddenReasons) return
    this.hiddenReasons = next
    this.object.visible = next === 0
    // Only cull and unmounted skip the parts' matrices: a concealed arrival's ghost copies them (arrivalLook.ts).
    this.matrixWalk.setCulled((next & (VehicleHidden.cull | VehicleHidden.unmounted)) !== 0)
    this.flushUnseen()
  }

  /** Reveal a hidden bot once its real shell/skin has finished mounting cleanly off-screen (#2085). */
  protected notifyBodyReady(): void {
    if ((this.hiddenReasons & VehicleHidden.unmounted) !== 0) {
      this.setHidden(VehicleHidden.unmounted, false)
    }
  }

  /**
   * True when this vehicle's body arrives after it is built and must mount out of sight. Whoever
   * reveals such a vehicle (a remote arrival, the player's own switch, a covered warm-up) waits for
   * `waitForCoveredBody` first, so the stand-in is never shown and then replaced (#1025).
   */
  get mountsUnseen(): boolean { return false }
  /** True once the body the player should see is mounted. Vehicles built whole are always ready. */
  get bodyReady(): boolean { return true }
  /** Settles when the body has mounted, or will not: false when the stand-in stays. Never rejects. */
  waitForCoveredBody(): Promise<boolean> { return Promise.resolve(true) }

  /**
   * True while a change to this vehicle's meshes would be seen: it is in the scene, the world is
   * in view, and neither the round-world cull nor the unmounted-bot hide gate is hiding it. A
   * concealed arrival and a hidden ride body still count as seen: their stand-ins copy these meshes.
   */
  get seen(): boolean {
    return this.object.parent !== null
      && (this.hiddenReasons & (VehicleHidden.cull | VehicleHidden.unmounted)) === 0
      && (this.game as { worldInView?: boolean }).worldInView === true
  }
  private readonly unseenWork: { work: () => void; done: (ran: boolean) => void }[] = []
  /**
   * Run `work` (a body mount) only while it cannot be seen: now, or the first moment the vehicle is
   * parked, culled or covered. Resolves true once it has run, false if the vehicle was disposed
   * first or the work threw. The bug this prevents: a hitch and a pop when a truck's sculpted body
   * replaces its stand-in in front of the player.
   */
  protected whenUnseen(work: () => void): Promise<boolean> {
    if (!this.seen) { work(); return Promise.resolve(true) }
    return new Promise(done => { this.unseenWork.push({ work, done }) })
  }
  private flushUnseen(): void {
    if (this.unseenWork.length === 0 || this.seen) return
    for (const { work, done } of this.unseenWork.splice(0)) {
      try { work(); done(true) } catch (error) {
        console.warn('A held body mount failed; keeping the stand-in', error)
        done(false)
      }
    }
  }
  /** Drop every reason and show the vehicle: a parked model given out again or reset for reuse. */
  clearHidden(): void {
    this.hiddenReasons = 0
    this.object.visible = true
    this.matrixWalk.setCulled(false)
  }

  /** Collision groups for chassis colliders. */
  protected static chassisGroups(): number {
    return groups(GROUP_VEHICLE, GROUP_ALL)
  }

  /**
   * Standing arrival hold (#1345): keeps a vehicle parked on banks up to 25 degrees after a
   * standing switch or a vehicle call from Rey, across the arrival drop and any boarding climb,
   * until the driver touches a control. Never engaged during normal driving or coasting.
   */
  standHold = false
  /** Subclasses whose driver is still climbing in keep `standHold` locked until seated. */
  protected get holdLocked(): boolean { return false }

  /** Controllers with altitude hold can release it so materialization ends in a drop. */
  releaseHoverHold?(): void

  /** The port of the original FixedUpdate. Called once per fixed step for every vehicle. */
  protected abstract applyForces(dt: number): void

  /**
   * The motion of the ground this vehicle rests on, m/s and rad/s, taken at its centre of mass: set
   * every step by whatever moves that ground (an ice slab, #1019: Floes.ts), `on` false everywhere else.
   *
   * A controller measures slip, drag, braking and the damping of its springs against a world that
   * stands still. So on moving ground it runs in the ground's own frame: that motion is taken out of
   * the body's before `applyForces` and put back after it, and what a controller calls standing still is
   * standing still on the ice. Without this a braked vehicle holds its spot in the world while the slab
   * drifts out from under it. On ground that does not move nothing is read, written or added.
   */
  readonly movingGround = { on: false, v: { x: 0, y: 0, z: 0 }, w: { x: 0, y: 0, z: 0 } }
  private readonly shiftedV = { x: 0, y: 0, z: 0 }
  private readonly shiftedW = { x: 0, y: 0, z: 0 }
  /** Take the ground's motion out of the body's (-1), or put it back (1). */
  private shiftMotion(sign: 1 | -1): void {
    const g = this.movingGround, v = this.shiftedV, w = this.shiftedW, lin = this.state.linvel()
    v.x = lin.x + g.v.x * sign; v.y = lin.y + g.v.y * sign; v.z = lin.z + g.v.z * sign
    const ang = this.state.angvel()
    w.x = ang.x + g.w.x * sign; w.y = ang.y + g.w.y * sign; w.z = ang.z + g.w.z * sign
    this.body.setLinvel(v, true)
    this.body.setAngvel(w, true)
  }

  /** Cached chassis mass (kg) when available; subclasses override to avoid per-step Rapier FFI calls. */
  protected bodyMass(): number { return this.body.mass() }
  /** Public cached mass accessor for external systems (such as WeatherSystem). */
  get mass(): number { return this.bodyMass() }

  private readonly throttleGesture = new ThrottleLatch()
  get throttleLatchState(): 0 | 1 | null { return this.throttleGesture.value }
  /** True on vehicles that reserve Q/E exclusively (Cyber cold-gas thrusters, Omega crab-walk). */
  protected get ownsQE(): boolean { return false }
  /** True while inside fixedUpdate after preV/preW, pose, and kinematic flag are populated for this step. */
  protected stepPreReady = false
  protected stepKinematic = false
  protected readonly stepPos = { x: 0, y: 0, z: 0 }
  protected readonly stepRot = { x: 0, y: 0, z: 0, w: 1 }

  fixedUpdate(dt: number): void {
    this.wheelSupportBody = null
    if (!Number.isFinite(dt) || !(dt > 0)) return
    // Ignore all new input while held, including rescue and mechanism toggles. The current
    // wing and zorb state stays intact; only the materialization system moves the body.
    if (this.object.userData.materializing === true) {
      if (this.isLocal) this.game.input.takeThrottlePresses?.()
      this.throttleGesture.reset()
      this.input.x = this.input.y = this.input.z = this.input.w = 0
      this.input.fire = false
      this.body.resetForces(false)
      this.body.resetTorques(false)
      this.releaseHoverHold?.()
      return
    }
    let entryPos: { x: number; y: number; z: number } | null = null
    let entryRot: { x: number; y: number; z: number; w: number } | null = null
    let entryVelocity: { x: number; y: number; z: number } | null = null
    const kinematic = this.body.isKinematic()
    if (this.isLocal) {
      const controls = this.game.input
      const st = controls.state
      const inp = this.input
      inp.x = st.x; inp.y = st.y; inp.z = st.z; inp.w = st.w
      inp.brakes = st.brakes; inp.special = st.special; inp.fire = st.fire; inp.zorb = st.zorb
      if (controls.suspended || controls.typing || inp.zorb || this.object.userData.autopilot || kinematic) {
        controls.takeThrottlePresses?.()
        this.throttleGesture.reset()
      }
      else this.throttleGesture.apply(controls, this.input, this.kind === 'jet', dt, this.ownsQE)
      this.zorbView = this.game.camera?.quaternion ?? null
      // Lifting out: the driving controls rest until it is down (liftOut.ts).
      if (this.flightOut) { inp.x = inp.y = inp.z = inp.w = 0; inp.brakes = inp.fire = false }
      const safety = this.localSafety()
      // One key, whichever is offered: Flip upright first, for a vehicle on its roof in a pocket.
      const asked = this.game.input.takeFlip?.() ?? false
      const flipped = asked && !this.flightOut ? this.flipUpright() : false
      if (asked && !flipped) this.liftOut()
      this.liftReadyFor = this.liftPossible() ? this.liftReadyFor + dt : 0
      if (flipped || !safety) {
        this.flipReadyFor = this.flipPossible() ? this.flipReadyFor + dt : 0
      } else {
        entryPos = safety.t
        entryRot = safety.r
        entryVelocity = safety.v
        const canFlipNow = !this.zorbed
          && this.game.time - this.lastFlipTime >= Vehicle.FLIP_COOLDOWN
          && safety.upY < Vehicle.FLIP_TILT
          && safety.speedSq < Vehicle.FLIP_MAX_SPEED * Vehicle.FLIP_MAX_SPEED
        this.flipReadyFor = canFlipNow ? this.flipReadyFor + dt : 0
      }
    }
    // Take hook (issue 619, core/captureTake.ts): a capture records these controls, or a replay sets them.
    this.game.captureTake?.input(this)
    // Legacy replays and remote riders can still carry the old marble bit.
    if (this.kind === 'rey') this.input.zorb = false
    // Sanitize numeric axes so a non-finite remote/bot/gamepad input can never poison vehicle forces.
    const inp = this.input
    if (!Number.isFinite(inp.x)) inp.x = 0
    if (!Number.isFinite(inp.y)) inp.y = 0
    if (!Number.isFinite(inp.z)) inp.z = 0
    if (!Number.isFinite(inp.w)) inp.w = 0
    if (this.standHold && !this.holdLocked && (
      Math.abs(inp.x) >= 0.05 || Math.abs(inp.y) >= 0.05 || Math.abs(inp.z) >= 0.05 || Math.abs(inp.w) >= 0.05
      || inp.brakes || inp.special || inp.zorb
    )) {
      this.standHold = false
    }
    this.body.resetForces(true)
    this.body.resetTorques(true)
    // Before the controller, so its guards see this step's ball. Messaging.js 67: no zorbing
    // while zorbSpeed is 0.
    // The player's own ball opens once its shield can be seen; the press stands in input.zorb meanwhile (#1477).
    const shieldWaits = this.isLocal && !this.zorb.active && gearWaits('zorb', this.input.zorb)
    this.zorb.sync(this.input.zorb && !shieldWaits && zorbSpeed.value > 0, dt, this.terrain)
    const riding = this.movingGround.on && !kinematic && !this.zorbed
    if (riding) this.shiftMotion(-1)
    // Through the snapshot (bodyState.ts): copied below, before applyForces can change the body.
    if (!entryVelocity || this.zorbed || riding) entryVelocity = this.state.linvel()
    const evHorizSq = entryVelocity.x * entryVelocity.x + entryVelocity.z * entryVelocity.z
    this.liquidState.entrySpeed = evHorizSq > 0 ? Math.sqrt(evHorizSq) : 0
    // The buggy's liquid hull softens what the controller did this step, measured from here.
    this.liquidState.preV.set(entryVelocity.x,entryVelocity.y,entryVelocity.z)
    if(!this.zorbed){const w=this.state.angvel();this.liquidState.preW.set(w.x,w.y,w.z)}
    if (!entryPos) entryPos = this.state.translation()
    if (!kinematic && evHorizSq > 10 * 10) this.prepareRampStep(entryPos, entryVelocity, dt)
    if (!entryRot) entryRot = this.state.rotation()
    this.stepPos.x = entryPos.x; this.stepPos.y = entryPos.y; this.stepPos.z = entryPos.z
    this.stepRot.x = entryRot.x; this.stepRot.y = entryRot.y; this.stepRot.z = entryRot.z; this.stepRot.w = entryRot.w
    // Forward means launch thrust while the escape field owns motion. Feeding it
    // into the flight pitch filter would leave a nose-down command at handover.
    const escapeThrottle=this.input.y
    if(Number.isFinite(this.liquidState.wingLiftSurface))this.input.y=0
    // Zorb mode: the controller sees its mechanisms at rest (zorb.ts hold); Space leaves the ball (Input.pressSpecial).
    this.zorb.hold(this.input, this.isLocal ? this.game.input.state : null, dt)
    this.stepPreReady = true
    this.stepKinematic = kinematic
    try {this.applyForces(dt)} finally {this.stepPreReady = false; this.zorb.release(this.input);this.input.y=escapeThrottle}
    if (riding) {
      this.shiftMotion(1)
      // The liquid pass below measures what the controller did from these: back in the world too.
      const g = this.movingGround, v = this.liquidState.preV, w = this.liquidState.preW
      v.x += g.v.x; v.y += g.v.y; v.z += g.v.z; w.x += g.w.x; w.y += g.w.y; w.z += g.w.z
    }
    if (this.zorbView && this.zorbed) this.zorb.drive(this.input, this.zorbView, dt, kinematic)
    // A zorb ball floats on liquid as a whole; the vehicle inside is shielded (zorb.ts float).
    if(this.zorbed){this.zorb.float(this.terrain,this.liquidState,dt,this.stepPos,this.stepRot,kinematic)}
    else applyVehicleLiquid(this.body,this.game.world,this.terrain,this.input,this.kind,this.liquidState,dt,this.wingsOpen,this.stepPos,kinematic,this.stepRot,this.bodyMass())
    this.stepTripEffects(dt, this.stepPos)
    if(this.lavaDepth>0 && 'inLiquid' in this)(this as unknown as {inLiquid:boolean}).inLiquid=true
    // Last, so the controllers and the liquid pass are untouched and the force still reaches
    // the integrator. A force, never a velocity write: buggies integrate their own accelerations.
    const w=this.wind
    const hasWind=(w.x!==0||w.y!==0||w.z!==0)&&Number.isFinite(w.x+w.y+w.z)
    const hasWorldForce=!!this.terrain.worldForceAt
    if((hasWind||hasWorldForce)&&!kinematic){
      let mass=-1
      const fv=this.forceScratch
      if(hasWind){
        mass=this.bodyMass()
        if(Number.isFinite(mass)&&mass>0){
          fv.x=w.x*mass;fv.y=w.y*mass;fv.z=w.z*mass
          this.body.addForce(fv,true)
        }
      }
      if(hasWorldForce){
        const p=this.stepPos;const v=this.body.linvel()
        this.terrain.worldForceAt!(p.x,p.y,p.z,this.worldForce,v.x,v.z)
        const f=this.worldForce
        if((f.x!==0||f.y!==0||f.z!==0)&&Number.isFinite(f.x+f.y+f.z)){
          if(mass<0)mass=this.bodyMass()
          if(Number.isFinite(mass)&&mass>0){
            fv.x=f.x*mass;fv.y=f.y*mass;fv.z=f.z*mass
            this.body.addForce(fv,true)
          }
        }
      }
    }
    if (this.zorbed) this.zorb.dampMotion(dt, kinematic)
    if (this.flightOut) this.stepLift(dt, kinematic)
  }

  private readonly worldForce = { x: 0, y: 0, z: 0 }
  private readonly forceScratch = { x: 0, y: 0, z: 0 }

  /**
   * Spawn slot used by `localSafety` when the vehicle falls off the world: it respawns at
   * `terrain.spawnPoint(spawnSlot)`. Networking: set this whenever the server assigns the
   * player a slot (the same index you pass to `terrain.spawnPoint` when teleporting the player
   * there), so a fall-off respawn lands on the player's own pad. Defaults to 0.
   */
  spawnSlot = 0
  private readonly safetyRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })

  private readonly rampRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
  private previousCcdSteps: number | undefined

  // A fast skid plate grazing a curved deck can lose the rest of the tick at first contact.
  // Rapier sets the CCD budget per world. Only the first vehicle to raise it restores it
  // after the shared step, so ordinary landings and collisions keep their usual response.
  private prepareRampStep(p: RAPIER.Vector, v: RAPIER.Vector, dt: number): void {
    const world = this.game.world
    const origin = this.rampRay.origin
    // Sample the next position from 1 m above the body to 3 m below it. A bridge
    // overhead must not change how a vehicle driving through the underpass collides.
    origin.x = p.x + v.x * dt
    origin.y = p.y + 1
    origin.z = p.z + v.z * dt
    const hit = world.castRay(this.rampRay, 4, false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, RAMP_PROBE_GROUPS)
    if (hit?.collider.collisionGroups() !== RAMP_DECK_GROUPS) return
    const params = world.integrationParameters
    const previous = params.maxCcdSubsteps
    if (previous >= 3) return
    this.previousCcdSteps = previous
    params.maxCcdSubsteps = 3
  }

  private restoreRampStep(): void {
    if (this.previousCcdSteps === undefined) return
    this.game.world.integrationParameters.maxCcdSubsteps = this.previousCcdSteps
    this.previousCcdSteps = undefined
  }

  /**
   * Owner-side safety nets, run only for the vehicle this client simulates:
   *  - Fell off the world (Mira VhiclMe.cs 41-47, Mars Explorer VehicleMe.js 70-76): below
   *    y -300, keep only the direction of travel and return to a spawn point. The originals
   *    used a fixed point; a spawn point works on any seed.
   *  - Underground rescue (Mira VhiclLocal.cs, MapMagic block): under the ground surface with
   *    no terrain beneath, put it back on the surface 3 m up (the prefab CamOffset).
   *  - Speed clamp (Mars Explorer VehicleMe.js 77): above 500 m/s, halve the velocity.
   */
  private readonly safetyOut = { t: { x: 0, y: 0, z: 0 }, r: { x: 0, y: 0, z: 0, w: 1 }, v: { x: 0, y: 0, z: 0 }, speedSq: 0, upY: 1 }

  protected localSafety(): { t: { x: number; y: number; z: number }; r: { x: number; y: number; z: number; w: number }; v: { x: number; y: number; z: number }; speedSq: number; upY: number } | null {
    const b = this.body
    let t = b.translation()
    if (!Number.isFinite(t.x + t.y + t.z)) {
      const s = this.terrain.spawnPoint(this.spawnSlot)
      this.teleport(s.position, s.heading)
      this.teleportSeq++
      reportRescue('nonfinite')
      return null
    }
    if (t.y < -300) {
      const v = b.linvel()
      const vx = Number.isFinite(v.x) ? v.x : 0
      const vy = Number.isFinite(v.y) ? v.y : 0
      const vz = Number.isFinite(v.z) ? v.z : 0
      const lenSq = vx * vx + vy * vy + vz * vz
      const len = Number.isFinite(lenSq) && lenSq > 1e-12 ? Math.sqrt(lenSq) : 1
      const s = this.terrain.spawnPoint(this.spawnSlot)
      this.teleport(s.position, s.heading)
      this.teleportSeq++
      const fv = this.forceScratch
      fv.x = vx / len; fv.y = vy / len; fv.z = vz / len
      b.setLinvel(fv, true)
      reportRescue('fell')
      return null
    }
    const half = this.terrain.size * 0.5
    let ground = NaN
    if (Math.abs(t.x) < half && Math.abs(t.z) < half) {
      ground = this.groundUnder(t.x, t.y, t.z)
      if (t.y < ground - 0.5) {
        this.safetyRay.origin = t
        const below = this.game.world.castRay(
          this.safetyRay, 1e4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          groups(GROUP_ALL, GROUP_TERRAIN), undefined, b,
        )
        if (!below) {
          const fv = this.forceScratch
          fv.x = t.x; fv.y = ground + 3; fv.z = t.z
          b.setTranslation(fv, true)
          t = fv
          reportRescue('underground')
        }
      }
    }
    let v = b.linvel()
    let speedSq = v.x * v.x + v.y * v.y + v.z * v.z
    if (!Number.isFinite(speedSq)) {
      const sv = this.safetyOut.v
      sv.x = 0; sv.y = 0; sv.z = 0
      b.setLinvel(sv, true)
      v = sv
      speedSq = 0
    } else if (speedSq > 250000) {
      const sv = this.safetyOut.v
      sv.x = v.x * 0.5; sv.y = v.y * 0.5; sv.z = v.z * 0.5
      b.setLinvel(sv, true)
      v = sv
      speedSq *= 0.25
    }
    const r = b.rotation()
    const upY = 1 - 2 * (r.x * r.x + r.z * r.z)
    // A zorbed vehicle tumbles with its ball by design; do not set it upright. One that is held (the world arch, #993) lies
    // still because it is held: the seconds count from when it is let go.
    if (this.zorbed || b.isKinematic()) this.stuckSteps = 0
    else if (this.uprightRescue(t, upY, speedSq, ground)) return null
    const out = this.safetyOut
    out.t.x = t.x; out.t.y = t.y; out.t.z = t.z
    out.r.x = r.x; out.r.y = r.y; out.r.z = r.z; out.r.w = r.w
    if (v !== out.v) { out.v.x = v.x; out.v.y = v.y; out.v.z = v.z }
    out.speedSq = speedSq; out.upY = upY
    return out
  }

  /** Fixed steps spent stuck on the roof or side; see `uprightRescue`. */
  stuckSteps = 0
  /** Seconds a vehicle may lie on its roof or side before it is set upright. */
  static readonly STUCK_SECONDS = 3

  /**
   * Timed fallback for a vehicle that cannot right itself (not in either original). Lying flat
   * on its roof the original self righting torque, cross(up, Y) * angle, is near zero and
   * gravity holds the flat roof down, so the player is stuck. Tilted past about 72 degrees,
   * slower than 3 m/s and within 3 m of the ground for 3 s: set it upright in place, keeping
   * its heading, lifted clear of the ground.
   */
  protected uprightRescue(
    knownT?: { x: number; y: number; z: number },
    knownUpY?: number,
    knownSpeedSq?: number,
    knownGround?: number,
  ): boolean {
    const b = this.body
    let upY: number
    if (knownUpY !== undefined) upY = knownUpY
    else {
      const r = b.rotation()
      upY = 1 - 2 * (r.x * r.x + r.z * r.z)
    }
    if (upY >= 0.3) { this.stuckSteps = 0; return false }
    let speedSq: number
    if (knownSpeedSq !== undefined) speedSq = knownSpeedSq
    else {
      const v = b.linvel()
      speedSq = v.x * v.x + v.y * v.y + v.z * v.z
    }
    if (speedSq >= 9) { this.stuckSteps = 0; return false }
    const t = knownT ?? b.translation()
    const ground = knownGround !== undefined && Number.isFinite(knownGround) ? knownGround : this.groundUnder(t.x, t.y, t.z)
    const stuck = t.y - ground < 3 && !this.inOrOverLiquid(t)
    this.stuckSteps = stuck ? this.stuckSteps + 1 : 0
    if (this.stuckSteps * FIXED_DT < Vehicle.STUCK_SECONDS) return false
    this.setUpright()
    return true
  }

  /** How far above a liquid's surface a vehicle still counts as in it, for `inOrOverLiquid`, in metres. */
  static readonly LIQUID_UPRIGHT_MARGIN = 1.5
  /** How far round the vehicle `inOrOverLiquid` also looks, so the edge of a pool counts, in metres. */
  static readonly LIQUID_UPRIGHT_REACH = 2.5

  /**
   * True when lava or water is under the vehicle or right beside it and the vehicle is at or
   * below its surface (with a margin). Automatic uprighting never fires then: set upright in a
   * pool reads as the game moving the player (the owner's rule of 18 November 2026, AGENTS.md).
   * The player's own Flip upright still works there.
   */
  protected inOrOverLiquid(t: { x: number; y: number; z: number }): boolean {
    const r = Vehicle.LIQUID_UPRIGHT_REACH
    for (let i = 0; i < 5; i++) {
      const x = t.x + (i === 1 ? r : i === 2 ? -r : 0)
      const z = t.z + (i === 3 ? r : i === 4 ? -r : 0)
      // A terrain that cannot name its liquid has one wherever its surface is above the ground.
      if (this.terrain.liquidKindAt && !this.terrain.liquidKindAt(x, z)) continue
      const surface = this.terrain.liquidHeightAt?.(x, z, t.y) ?? -Infinity
      if (!Number.isFinite(surface) || surface <= this.groundUnder(x, t.y, z)) continue
      if (t.y <= surface + Vehicle.LIQUID_UPRIGHT_MARGIN) return true
    }
    return false
  }

  /** Minimum seconds between manual flip impulses so holding or spamming U cannot launch into orbit (#514). */
  static readonly FLIP_COOLDOWN = 0.65
  /** Game time of the last physics flip impulse; -Infinity before any flip. */
  private lastFlipTime = -Infinity
  /** True while a manual/rescue physics flip pop impulse is completing its airborne roll arc. */
  protected get isFlipping(): boolean { return this.game.time - this.lastFlipTime < Vehicle.FLIP_COOLDOWN }

  /**
   * Gentle explosion-style bouncy physics flip (#514): pops the vehicle off the ground with an
   * upward impulse (using Rapier's `applyImpulseAtPoint`, never teleporting) and spins it cleanly
   * onto its wheels around the shortest righting axis, rolling when a pitch would hit the ground.
   */
  protected setUpright(): void {
    this.stuckSteps = 0
    this.lastFlipTime = this.game.time
    this.releaseHoverHold?.()
    const b = this.body
    const r = b.rotation()
    const t = b.translation()
    const v = b.linvel()
    const w = b.angvel()
    tmpQuat.set(r.x, r.y, r.z, r.w)
    // Current world-space up vector of the vehicle.
    tmpUp.set(0, 1, 0).applyQuaternion(tmpQuat)
    const upY = Math.max(-1, Math.min(1, tmpUp.y))
    const tilt = Math.acos(upY)
    // Scale the upward hop with local gravity so high-G worlds clear the ground and low-G worlds
    // (Moon) stay playful instead of launching into orbit.
    const rawG = Math.abs(this.game.world.gravity.y * b.gravityScale()) || Math.abs(worldGravity.value || 9.81)
    const g = Math.max(2.5, Math.min(25, rawG))
    const gScale = Math.sqrt(g / 9.81)
    const tiltShare = Math.max(0.25, Math.min(1, (1 - upY) * 0.5))
    const safeVy = Number.isFinite(v.y) ? v.y : 0
    const safeWy = Number.isFinite(w.y) ? w.y : 0
    const targetUpSpeed = (4.2 + 1.5 * tiltShare) * gScale
    const deltaUp = Math.max(1.2, targetUpSpeed - Math.max(0, safeVy))
    const mass = b.mass()
    if (mass > 0 && Number.isFinite(mass) && Number.isFinite(t.x + t.y + t.z)) {
      // Only the horizontal offset from the centre of mass gives a vertical impulse torque.
      b.applyImpulseAtPoint(tmpForward.set(0, mass * deltaUp, 0), t, true)
    }
    // Calibrate righting spin to complete ~95% of `tilt` by touchdown (~85% of airtime), accounting
    // for the body's angular damping so every vehicle (from 12 kg hovercraft to 118 kg Omega) lands
    // cleanly on its wheels without over-rotating back onto its roof.
    const hangTime = Math.max(0.65, (2 * targetUpSpeed) / g)
    const spinWindow = hangTime * 1.05
    const damp = Math.max(0, b.angularDamping())
    const effTime = damp > 1e-3 ? (1 - Math.exp(-damp * spinWindow)) / damp : spinWindow
    const omega = Math.max(1.3, Math.min(4.2, (tilt * 0.88) / Math.max(0.25, effTime)))
    // A raked roof can aim the shortest turn end over end. Estimate clearance at
    // the apex from the roof or flank plus the hop height. If even the shorter
    // end would dip below ground in a quarter turn, roll over the nearer side (#1541).
    const axis = tmpUp.cross(UP_AXIS)
    const { nose, tail, beam, top } = this.standingPlan()
    const clearance = Math.max(beam, top) + targetUpSpeed ** 2 / (2 * g)
    const flat = axis.lengthSq() <= 1e-4
    if (flat || -upY * Math.min(nose, tail) > clearance) {
      tmpForward.set(0, 0, -1).applyQuaternion(tmpQuat)
      if (!flat && axis.dot(tmpForward) < 0) tmpForward.negate()
      axis.set(tmpForward.x, 0, tmpForward.z)
    }
    axis.normalize().multiplyScalar(omega)
    axis.y = safeWy * 0.35
    if (Number.isFinite(axis.x + axis.y + axis.z)) b.setAngvel(axis, true)
  }

  /** Slower than this, in metres per second, a vehicle may be flipped upright on request. */
  static readonly FLIP_MAX_SPEED = 3
  /** Tilted past this (the height of its up axis: 0.5 is 60 degrees), it may be flipped upright. */
  static readonly FLIP_TILT = 0.5
  /** How long it must have been flippable before the controls offer it, in seconds, so a slow tumble does not flash them. */
  static readonly FLIP_OFFER_AFTER = 0.5
  /** Seconds the local vehicle has been flippable without a break; 0 when it is not. */
  flipReadyFor = 0

  /** Whether Flip upright would act now: tilted past FLIP_TILT, nearly at rest, not in a Zorb. */
  flipPossible(): boolean {
    if (this.zorbed) return false
    if (this.game.time - this.lastFlipTime < Vehicle.FLIP_COOLDOWN) return false
    const r = this.body.rotation()
    if (1 - 2 * (r.x * r.x + r.z * r.z) >= Vehicle.FLIP_TILT) return false
    const v = this.body.linvel()
    return v.x * v.x + v.y * v.y + v.z * v.z < Vehicle.FLIP_MAX_SPEED ** 2
  }

  /** Whether the controls offer Flip upright: possible, and for FLIP_OFFER_AFTER already. */
  get canFlip(): boolean { return this.flipReadyFor >= Vehicle.FLIP_OFFER_AFTER }

  /**
   * The player's Flip upright control (the U key, or FLIP on touch): set a vehicle that is on
   * its side or roof and nearly at rest (`flipPossible`) upright where it is, keeping its
   * heading, as `uprightRescue` does. The player asks for
   * it, so it is not the game moving them. Ignored while moving, when already upright, and
   * in a Zorb (the ball tumbles by design). Returns whether it flipped.
   */
  flipUpright(): boolean {
    if (!this.flipPossible()) return false
    this.flipReadyFor = 0
    this.setUpright()
    return true
  }

  /**
   * Where Lift me out would set this vehicle down, while there is no way to drive out of where it
   * is: kept by build/wayOut.ts for the local vehicle, null the rest of the time (#542).
   */
  liftTo: { readonly x: number; readonly z: number } | null = null
  /** Seconds Lift me out has been possible without a break. */
  private liftReadyFor = 0
  private flightOut: LiftOut | null = null

  private liftPossible(): boolean {
    if (!this.liftTo || this.flightOut || this.zorbed || !this.isLocal || this.body.isKinematic()) return false
    const v = this.body.linvel()
    return v.x * v.x + v.y * v.y + v.z * v.z < Vehicle.FLIP_MAX_SPEED ** 2
  }
  /** Whether the controls offer Lift me out: shut in, standing, and on its wheels (Flip upright comes first). */
  get canLift(): boolean { return this.liftReadyFor >= Vehicle.FLIP_OFFER_AFTER && !this.canFlip }
  /** True while it is being lifted out. */
  get lifting(): boolean { return this.flightOut !== null }

  /**
   * The player's Lift me out control (the U key, or LIFT on touch): fly this vehicle over the bank
   * that shuts it in and set it down on open ground (liftOut.ts). The player asks for it, so it is
   * not the game moving them. Returns whether it began.
   */
  liftOut(): boolean {
    if (!this.liftPossible() || !this.liftTo) return false
    this.liftReadyFor = 0
    this.releaseHoverHold?.()
    this.flightOut = new LiftOut(this.body.translation(), { x: this.liftTo.x, z: this.liftTo.z }, this.liftGround, this.restHeight())
    return true
  }
  /** What a vehicle rests on at a point, for the lift: the ground, or the liquid over it. */
  private readonly liftGround = (x: number, z: number): number =>
    Math.max(this.terrain.heightAt(x, z), this.terrain.liquidHeightAt?.(x, z) ?? -Infinity)

  private stepLift(dt: number, kinematic: boolean): void {
    if (!this.flightOut || kinematic) return
    if (this.zorbed) { this.flightOut = null; return }
    const gravity = Math.abs(this.game.world.gravity.y * this.body.gravityScale())
    const step = this.flightOut.step(this.body, this.bodyMass(), gravity, dt)
    if (step === 'lifting') return
    const { x, z } = this.flightOut.to
    this.flightOut = null
    if (step === 'blocked') {
      const r = this.body.rotation()
      this.teleport(LIFT_AT.set(x, this.liftGround(x, z) + this.restHeight() + 0.1, z), Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.x * r.x + r.y * r.y)))
    }
  }

  /** Subclass hook called inside `shiftBy` before `tileshift` fires to shift cached world positions. */
  protected onShiftBy(_dx: number, _dz: number): void {}
  /** Subclass hook called inside `teleportPose` to clear stale world-space contacts and velocity deltas. */
  protected onTeleportPose(_linvel: THREE.Vector3): void {}

  /**
   * Move by a whole world tile across the seam of a wrapping world. Velocity and rotation
   * are kept and the drawn position moves with the body, so nothing is seen to jump.
   * Announces the move afterwards as a `tileshift` event on `object` (see TileShiftEvent).
   */
  shiftBy(dx: number, dz: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dz)) return
    const t = this.body.translation()
    const fv = this.forceScratch ?? SHIFT_SCRATCH
    fv.x = t.x + dx; fv.y = t.y; fv.z = t.z + dz
    this.body.setTranslation(fv, true)
    this.prevPos.x += dx; this.prevPos.z += dz
    this.currPos.x += dx; this.currPos.z += dz
    if (this.swapStillPos) { this.swapStillPos.x += dx; this.swapStillPos.z += dz }
    this.object.position.x += dx; this.object.position.z += dz
    this.flightOut?.shift(dx, dz)
    this.liftTo = null
    this.onShiftBy?.(dx, dz)
    ;(this.object as THREE.Object3D<VehicleObjectEvents>).dispatchEvent({ type: 'tileshift', dx, dz })
  }

  /**
   * Raise the body by `dy` metres where it is, for ground that was rebuilt higher than the
   * vehicle stands (core/worldEntry.ts seatAfterRebuild, #945). Rotation, velocity, modes and
   * every controller's state are kept, and the drawn position moves with the body, so nothing
   * but the height changes. A teleport is the opposite: a fresh start, level and at rest.
   */
  liftBy(dy: number): void {
    if (!Number.isFinite(dy) || dy === 0) return
    const t = this.body.translation()
    const fv = this.forceScratch ?? SHIFT_SCRATCH
    fv.x = t.x; fv.y = t.y + dy; fv.z = t.z
    this.body.setTranslation(fv, true)
    this.prevPos.y += dy
    this.currPos.y += dy
    if (this.swapStillPos) this.swapStillPos.y += dy
    this.object.position.y += dy
  }

  /**
   * Move with the ground this vehicle rests on, which went on without it while its game stood still
   * (an ice slab, #1019: Floes.ts `carry`). The drawn pose, the effects and cached world positions go
   * along, so to the driver nothing has moved against the ice.
   */
  carryPose(p: readonly [number, number, number], q: readonly [number, number, number, number], v: readonly [number, number, number], w: readonly [number, number, number]): void {
    if (![...p, ...q, ...v, ...w].every(Number.isFinite)) return
    const from = this.body.translation(), was = this.body.rotation()
    this.shiftBy(p[0] - from.x, p[2] - from.z)
    const dy = p[1] - from.y
    this.body.setTranslation({ x: p[0], y: p[1], z: p[2] }, true)
    this.prevPos.y += dy; this.currPos.y += dy; this.object.position.y += dy
    this.swapStillSteps = 0
    const turn = tmpQuat.set(was.x, was.y, was.z, was.w).invert().premultiply(CARRY_QUAT.set(q[0], q[1], q[2], q[3]))
    this.prevQuat.premultiply(turn); this.currQuat.premultiply(turn); this.object.quaternion.premultiply(turn)
    this.body.setRotation(CARRY_QUAT, true)
    this.body.setLinvel({ x: v[0], y: v[1], z: v[2] }, true)
    this.body.setAngvel({ x: w[0], y: w[1], z: w[2] }, true)
    this.zorb.syncVelocity(this.zorbVelocity.set(v[0], v[1], v[2]))
  }

  /** Off only in tests, to show what happens without the guard. */
  static groundGuard = true
  /** Times the ground guard had to put this vehicle back on the surface. For tests and telemetry. */
  groundGuardHits = 0
  private guarding = false
  private readonly guardNormal = new THREE.Vector3()

  /**
   * Swept ground check, after every physics step, for every vehicle simulated here (the
   * player, bots, and remote players near enough to be dynamic).
   *
   * Rapier already sweeps the chassis against the terrain collider (CCD), and in trials that
   * holds to 300 m/s. This is the backstop for what that sweep cannot see. The terrain is a
   * height surface with no inside: a body whose centre gets under it, by any route, is never
   * pushed back out and falls through the world. Routes include a collider that is rebuilt
   * while a vehicle is on it, a remote copy that turns dynamic at an interpolated position,
   * a direct velocity or position write, or a fast spin, which CCD does not sweep.
   *
   * The step's motion is cut into slices of at most GUARD_SLICE metres and each is tested
   * against the terrain's height function, which does not depend on the collider. So a
   * vehicle that crossed a ridge and came out the far side within one step is caught as well
   * as one that ended the step underground. On a hit the vehicle is put back where its
   * centre met the surface, lifted just clear, and loses only the part of its velocity
   * that points into the ground, so it carries on along the surface.
   */
  /**
   * The ground a body at height `y` stands on at (x, z): the terrain's `supportBelow` where it has
   * one (a tunnel's floor under a roof, #705 trial), else `heightAt` exactly as before.
   */
  groundUnder(x: number, y: number, z: number): number {
    const terrain = this.terrain
    return terrain.supportBelow ? terrain.supportBelow(x, y, z) : terrain.heightAt(x, z)
  }

  private guardGround(to: { x: number; y: number; z: number }, kinematic: boolean): boolean {
    const b = this.body
    if (!Vehicle.groundGuard || kinematic) return false
    if (!Number.isFinite(to.x + to.y + to.z)) return false
    const from = this.currPos, terrain = this.terrain
    // The ground is the one under where the step began (#705): in a tunnel, its floor; on a hill,
    // the hill. A step that sinks into the hill is caught whatever lies under it.
    const ref = from.y + 0.25
    let support = 'exterior'
    const groundAt = (x: number, z: number) => {
      if (!terrain.guardSupport) return this.groundUnder(x, ref, z)
      const hit = terrain.guardSupport(x, ref, z)
      support = hit.kind
      return hit.kind === 'none' ? -Infinity : hit.y
    }
    // Past the tile and its collider margin there is no ground to stand on: leave falling
    // off an unwrapped world to the respawn in `localSafety`.
    const reach = terrain.size * 0.5 + GUARD_EDGE
    if (Math.abs(to.x) > reach || Math.abs(to.z) > reach) return false
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z
    const distSq = dx * dx + dy * dy + dz * dz
    // A teleport, respawn or whole tile shift is not motion to sweep.
    if (distSq > GUARD_MAX_STEP * GUARD_MAX_STEP) return false
    let slices = 1
    let hit = 0
    if (distSq <= GUARD_SLICE * GUARD_SLICE) {
      if (to.y - groundAt(to.x, to.z) >= -GUARD_DEPTH) return false
      hit = 1
    } else {
      slices = Math.ceil(Math.sqrt(distSq) / GUARD_SLICE)
      const invSlices = 1 / slices
      for (let i = 1; i <= slices; i++) {
        const k = i * invSlices
        if (from.y + dy * k - groundAt(from.x + dx * k, from.z + dz * k) < -GUARD_DEPTH) { hit = i; break }
      }
      if (!hit) return false
    }
    // Bisect the slice for where the centre met the surface.
    let lo = (hit - 1) / slices, hi = hit / slices
    for (let i = 0; i < 6; i++) {
      const mid = (lo + hi) * 0.5
      if (from.y + dy * mid - groundAt(from.x + dx * mid, from.z + dz * mid) < 0) hi = mid
      else lo = mid
    }
    const x = from.x + dx * lo, z = from.z + dz * lo
    const fv = this.forceScratch
    const after = groundAt(x, z) + GUARD_LIFT
    if (!Number.isFinite(after)) return false
    const before = to.y
    fv.x = x; fv.y = after; fv.z = z
    b.setTranslation(fv, true)
    const n = terrain.normalAt(x, z, this.guardNormal), v = b.linvel()
    const into = v.x * n.x + v.y * n.y + v.z * n.z
    if (into < 0) {
      fv.x = v.x - into * n.x; fv.y = v.y - into * n.y; fv.z = v.z - into * n.z
      b.setLinvel(fv, true)
    }
    this.groundGuardHits++
    if (!this.guarding) reportRescue('underground', { x, z, before, after, support, local: this.isLocal })
    return true
  }

  postPhysics(dt: number): void {
    this.restoreRampStep()
    // The first reads after the step, through the snapshot (bodyState.ts), so the frame's later
    // readers (bots, audio, effects, net) are answered from it. A ground guard that moves the
    // body marks it stale, and the second read below goes back to Rapier.
    const rawT = this.state.translation()
    const kinematic = this.body.isKinematic()
    const moved = this.guardGround(rawT, kinematic)
    this.guarding = moved
    this.prevPos.copy(this.currPos)
    this.prevQuat.copy(this.currQuat)
    const t = moved ? this.state.translation() : rawT
    const r = this.state.rotation()
    this.currPos.set(t.x, t.y, t.z)
    this.currQuat.set(r.x, r.y, r.z, r.w)
    if (this.isLocal) this.sampleSwapRest(kinematic)
    if (this.zorb.active) {
      const validDt = Number.isFinite(dt) && dt > 0
      const safeDt = validDt ? dt : FIXED_DT
      const v = kinematic
        ? (validDt ? this.zorbVelocity.subVectors(this.currPos, this.prevPos).divideScalar(dt) : this.zorbVelocity.set(0, 0, 0))
        : this.zorbVelocity.copy(this.state.linvel())
      this.zorb.observe(v, this.zorb.centre(this.zorbCentre, this.currPos, this.currQuat), this.game.world.gravity, safeDt, this.terrain)
      this.zorb.capSpin(kinematic)
    }
  }
  /** An awake suspension can report a tiny velocity even while its pose is stable. */
  private sampleSwapRest(kinematic: boolean): void {
    const { x, y, z, w } = this.input
    if (kinematic || this.wheelsGrounded === 0 || this.zorbed || x !== 0 || y !== 0 || z !== 0 || w !== 0) {
      this.swapStillSteps = 0
      return
    }
    if (this.swapStillSteps === 0 || !this.nearSwapRestPose(this.currPos, this.currQuat)) {
      this.swapStillPos.copy(this.currPos)
      this.swapStillQuat.copy(this.currQuat)
      this.swapStillSteps = 1
    } else if (this.swapStillSteps < 8) {
      this.swapStillSteps++
    }
  }

  private nearSwapRestPose(position: { x: number; y: number; z: number }, rotation: { x: number; y: number; z: number; w: number }): boolean {
    const p = this.swapStillPos, q = this.swapStillQuat
    return Math.abs(p.x - position.x) <= 2e-6 && Math.abs(p.y - position.y) <= 5e-6 && Math.abs(p.z - position.z) <= 2e-6
      && Math.abs(q.x - rotation.x) <= 2e-6 && Math.abs(q.y - rotation.y) <= 2e-6
      && Math.abs(q.z - rotation.z) <= 2e-6 && Math.abs(q.w - rotation.w) <= 2e-6
  }

  hasSettledSwapPose(position: { x: number; y: number; z: number }, rotation: { x: number; y: number; z: number; w: number }): boolean {
    return this.swapStillSteps >= 8 && this.wheelsGrounded > 0 && this.nearSwapRestPose(position, rotation)
  }

  /** Override on wheeled vehicles whose omni-angle tire contacts can arrest impacts before the hull touches. */
  protected hasTireSolidContact(): boolean { return false }

  /**
   * Whether any part of it was against something solid in the last physics step: the ground, a wall,
   * another hull. Rapier lists contacts from 2 cm off, and still lists the one a hull has just
   * bounced from. It walks every contact, so ask when something has happened, not on every step.
   */
  touchingSolid(timberOnly = false): boolean {
    if (!timberOnly && this.hasTireSolidContact()) return true
    const world = this.game.world, body = this.body
    let touching = false
    for (let i = 0; i < body.numColliders() && !touching; i++) {
      const collider = body.collider(i)
      world.contactPairsWith(collider, other => {
        if (touching || other.parent()?.handle === body.handle) return
        if (timberOnly && (collider.isSensor() || other.collisionGroups() !== TIMBER_GROUPS)) return
        world.contactPair(collider, other, manifold => {
          if (timberOnly ? manifold.numSolverContacts() > 0 : manifold.numContacts() > 0) touching = true
        })
      })
    }
    return touching
  }

  private readonly zorbVelocity = new THREE.Vector3()
  private readonly zorbCentre = new THREE.Vector3()

  private resetLiquidState(coolHeat: boolean): void {
    const l = this.liquidState
    l.lavaDepth = 0
    l.skipping = 0
    l.entrySpeed = 0
    l.wasImmersed = false
    l.wingWasOpen = this.wingsOpen
    l.fastWingContact = false
    l.wingLaunchSpeed = 0
    l.wingLiftAvailable = false
    l.wingLiftSpeed = 0
    l.wingLiftSurface = -Infinity
    l.stuck = false
    l.hullWet = 0
    l.hull.wet.fill(0)
    l.hull.mean = 0
    l.hull.axle = 0
    l.hull.liquid = ''
    l.skimT = 0
    l.wheelSpeed = 0
    if (coolHeat) {
      l.heat = 0
      l.heatHeight = -100
    }
  }

  /** Park a cached player body without releasing its shaders or stepping its controller. */
  setParked(parked: boolean): void {
    if (parked) {
      this.standHold = false
      this.surfaceResponse.reset()
      this.resetLiquidState(true)
      this.landedThisStep = false
      this.landingImpact = 0
      this.flipReadyFor = 0
      this.stuckSteps = 0
      this.lastFlipTime = -Infinity
    }
    this.throttleGesture.reset()
    this.body.setEnabled(!parked)
    if (parked) { this.object.removeFromParent(); this.flushUnseen() }
    else this.game.scene.add(this.object)
    if (parked && this.zorbShield) { releaseZorbShield(this.zorbShield); this.zorbShield = null }
  }

  /**
   * The vehicle's centre as `update` draws it at blend `alpha`, written into `out`. For things
   * drawn from the vehicle (the tag beam) by systems that may update before it does.
   */
  drawnCentre(alpha: number, out: THREE.Vector3): THREE.Vector3 {
    const p = this.prevPos, c = this.currPos
    if (alpha === 1 || (p.x === c.x && p.y === c.y && p.z === c.z)) return out.copy(c)
    return out.lerpVectors(p, c, alpha)
  }

  /**
   * The vehicle's orientation as `update` draws it at blend `alpha`, written into `out`: between its
   * last two physics steps, as drawnCentre is for its position (CameraPath, issue 535 / 619).
   */
  drawnQuaternion(alpha: number, out: THREE.Quaternion): THREE.Quaternion {
    const pq = this.prevQuat, cq = this.currQuat
    if (alpha === 1 || (pq.x === cq.x && pq.y === cq.y && pq.z === cq.z && pq.w === cq.w)) return out.copy(cq)
    return out.slerpQuaternions(pq, cq, alpha)
  }

  /** The cockpit's middle as `update` draws it at blend `alpha`: where the tag beam's tail sits. */
  drawnCockpit(alpha: number, out: THREE.Vector3): THREE.Vector3 {
    const local = muzzleLocal(this.body.handle, this.cockpitScratch)
    const pq = this.prevQuat, cq = this.currQuat
    const q = (alpha === 1 || (pq.x === cq.x && pq.y === cq.y && pq.z === cq.z && pq.w === cq.w))
      ? cq
      : this.cockpitQuat.slerpQuaternions(pq, cq, alpha)
    return this.drawnCentre(alpha, out).add(local.applyQuaternion(q))
  }
  /**
   * The foremost point of the body in its own frame (-Z forward, +Y up): where the bumper winch is
   * (issue 452, gear/nose.ts). Each vehicle gives its own; this is the fallback for a small body.
   */
  noseLocal(out: THREE.Vector3): THREE.Vector3 { return out.set(0, 0.30, -1.90) }
  /** The nose tip as `update` draws it at blend `alpha`: where the Energy Grapple's cord is tied for static anchors. */
  drawnNose(alpha: number, out: THREE.Vector3): THREE.Vector3 {
    const local = this.noseLocal(this.noseScratch)
    const pq = this.prevQuat, cq = this.currQuat
    const q = (alpha === 1 || (pq.x === cq.x && pq.y === cq.y && pq.z === cq.z && pq.w === cq.w))
      ? cq
      : this.cockpitQuat.slerpQuaternions(pq, cq, alpha)
    return this.drawnCentre(alpha, out).add(local.applyQuaternion(q))
  }
  /**
   * The rear tow-hitch receiver in the body's own frame (+Z rear, +Y up): where the Energy Grapple
   * auto-attaches when towing another vehicle (issue 475). Each vehicle gives its own.
   */
  towHitchLocal(out: THREE.Vector3): THREE.Vector3 { return out.set(0, 0.25, 1.90) }
  /** The rear tow-hitch receiver as `update` draws it at blend `alpha`. */
  drawnTowHitch(alpha: number, out: THREE.Vector3): THREE.Vector3 {
    const local = this.towHitchLocal(this.noseScratch)
    const pq = this.prevQuat, cq = this.currQuat
    const q = (alpha === 1 || (pq.x === cq.x && pq.y === cq.y && pq.z === cq.z && pq.w === cq.w))
      ? cq
      : this.cockpitQuat.slerpQuaternions(pq, cq, alpha)
    return this.drawnCentre(alpha, out).add(local.applyQuaternion(q))
  }
  private readonly noseScratch = new THREE.Vector3()
  /** The vehicle's centre of mass as `update` draws it at blend `alpha`, written into `out`. */
  drawnCom(alpha: number, out: THREE.Vector3): THREE.Vector3 {
    const com = this.body.localCom()
    const pq = this.prevQuat, cq = this.currQuat
    const q = (alpha === 1 || (pq.x === cq.x && pq.y === cq.y && pq.z === cq.z && pq.w === cq.w))
      ? cq
      : this.cockpitQuat.slerpQuaternions(pq, cq, alpha)
    return this.drawnCentre(alpha, out).add(this.comScratch.set(com.x, com.y, com.z).applyQuaternion(q))
  }
  private readonly cockpitScratch = new THREE.Vector3()
  private readonly comScratch = new THREE.Vector3()
  private readonly cockpitQuat = new THREE.Quaternion()

  /**
   * Compile every look this vehicle can show before it is first drawn: the close-up and the
   * distant detail levels, and the close-up parts that are hidden until used (folded wings,
   * stowed gear, lamps and LOD meshes). The renderer skips invisible objects when it compiles,
   * so each pass shows them all for the duration of `compile` and then puts every visibility
   * back. Ends at the vehicle's own detail for where it is. For compile-ahead (core/compileAhead.ts):
   *
   *   await vehicle.prepareLooks(object => compileAhead(object) ?? Promise.resolve())
   */
  async prepareLooks(compile: (object: THREE.Object3D) => Promise<void>, level: number = graphicsLevel.value): Promise<void> {
    const hidden: THREE.Object3D[] = []
    // Each look at the current level's distances: near, the middle level (beyond paint distance so
    // plain paint compiles there too), then far.
    const d = detailDistances()
    this.applyRemoteShadow(false)
    for (const distance of [0, (d.near + d.far) / 2, 1e4]) {
      for (const detail of this.visualDetails) detail(distance, !this.isLocal, level)
      this.object.traverse(o => { if (!o.visible && o !== this.object) { hidden.push(o); o.visible = true } })
      try { await compile(this.object) } finally { for (const o of hidden) o.visible = false; hidden.length = 0 }
    }
    this.update(0, 1)
  }

  update(dt: number, alpha: number): void {
    if (this.unseenWork.length > 0) this.flushUnseen()
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
    const p = this.prevPos, c = this.currPos
    if (safeAlpha === 1 || (p.x === c.x && p.y === c.y && p.z === c.z)) this.object.position.copy(c)
    else this.object.position.lerpVectors(p, c, safeAlpha)
    const pq = this.prevQuat, cq = this.currQuat
    if (safeAlpha === 1 || (pq.x === cq.x && pq.y === cq.y && pq.z === cq.z && pq.w === cq.w)) this.object.quaternion.copy(cq)
    else this.object.quaternion.slerpQuaternions(pq, cq, safeAlpha)
    if (vehicleWetBounce.value > 0 && safeDt > 0) {
      if (!this.zorbed) this.sampleWetFootprint(this.surfaceResponse)
      this.surfaceResponse.finish(safeDt)
    } else if (vehicleWetBounce.value === 0 && (this.surfaceResponse.wetness || this.surfaceResponse.groundGain)) {
      this.surfaceResponse.reset()
    }
    const details = this.visualDetailList
    const needDistance = !vehicleDetail.holdNear && (details.length > 0 || !this.isLocal || this.zorbShield !== null)
    const distance = needDistance ? (this.game.camera?.position.distanceTo(this.object.position) ?? 0) : 0
    if (details.length > 0) {
      const remote = !this.isLocal
      const level = graphicsLevel.value
      for (let i = 0; i < details.length; i++) details[i]!(distance, remote, level)
    }
    this.shadowGone = !this.isLocal && !vehicleDetail.holdNear && shadowFar(distance, true, this.shadowGone, this.shadowReach())
    this.applyRemoteShadow(!this.shadowFade.step(safeDt, this.shadowGone))
    const luminous = fxLuminousEnergy.value
    if (luminous !== this.lastLuminousEnergy) {
      this.lastLuminousEnergy = luminous
      this.liveColors.accent.set(this.energyTint())
      this.applyColors()
    }
    this.updateZorbShield(safeDt,distance)
  }

  /** Metres within which another player's vehicle of this kind casts a shadow. */
  protected shadowReach(): number { return vehicleShadowFar.value }

  /**
   * A part of the vehicle, met by the matrix walk before it is first drawn. It has to wear the
   * shadow fade by then: the renderer keeps the shader of a part's first shadow draw. A Buggy's
   * body, built after its first frames, used to get the fade a draw late and so never dissolved.
   * A model built after the shadow went casts none either.
   */
  private meetPart(part: THREE.Object3D): void {
    if (!(part instanceof THREE.Mesh)) return
    this.shadowFade.wear(part)
    if (this.remoteShadowOff) this.castPart(part, false)
  }

  /**
   * Stop a remote or bot vehicle casting once its shadow has dissolved, without touching authored
   * non-casters. Which parts of the player's own vehicle cast is the ride view's to change.
   */
  private applyRemoteShadow(off: boolean): void {
    if (off === this.remoteShadowOff) return
    this.remoteShadowOff = off
    this.object.traverse(o => { if (o instanceof THREE.Mesh) this.castPart(o, !off) })
  }

  private castPart(part: THREE.Mesh, cast: boolean): void {
    let authored = this.authoredShadow.get(part)
    if (authored === undefined) { authored = part.castShadow; this.authoredShadow.set(part, authored) }
    if (authored) part.castShadow = cast
  }

  /** One shield mesh per zorbed vehicle; level 0 and far remote copies get the fresnel-only one. */
  private updateZorbShield(dt:number,distance:number):void {
    if(!this.zorbShield){
      if(!this.zorb.active)return
      this.zorbShield=acquireZorbShield(this.game.scene)
    }
    const cheap=levelNumber(graphicsLevel.value)===0||(!this.isLocal&&distance>ZORB_CHEAP_DISTANCE)
    if(!this.zorbShield.update(dt,this.zorb,this.object,this.energyTint(),cheap)){
      releaseZorbShield(this.zorbShield);this.zorbShield=null
    }
  }

  /**
   * Metres between this vehicle's lowest contact surface (tyres, tracks, landing gear, hover
   * cushion, or the ball in zorb mode) and what is beneath it: the ground, or the liquid for
   * a vehicle that rides on it. 0 while resting on it, never negative. For the HUD.
   *
   * Cheap enough for every frame and allocates nothing: it reads the position from the last
   * physics step. It works from the origin and the vehicle's measured resting height, so on a
   * steep slope, or for a jet with its gear up, it is a few tenths of a metre generous.
   */
  /** Height the origin rests at above the surface; a vehicle whose stance changes overrides it. */
  restHeight(): number {
    return REST_HEIGHT[this.kind] ?? 0
  }

  heightAboveSurface(): number {
    const p = this.currPos
    let surface = this.groundUnder(p.x, p.y, p.z)
    // The hovercraft's cushion and a zorb ball ride on liquid; everything else sinks to the bed.
    if ((this.kind === 'hovercraft' || this.zorb.active) && (!this.terrain.liquidKindAt || this.terrain.liquidKindAt(p.x, p.z))) {
      surface = Math.max(surface, this.terrain.liquidHeightAt?.(p.x, p.z, p.y) ?? -Infinity)
    }
    return Math.max(0, this.contactHeight() - surface)
  }

  /**
   * World height of the vehicle's lowest contact surface (tyres, tracks, gear, cushion, or the
   * zorb ball's underside), from the last physics step. Resting on level ground it equals the
   * ground's height. The ALT readout measures this against sea level. Allocates nothing.
   */
  contactHeight(): number {
    if (this.zorb.active) return this.zorb.centre(this.zorbCentre, this.currPos, this.currQuat).y - this.zorb.radius
    return this.currPos.y - this.restHeight()
  }

  /**
   * Back to how the vehicle is built: the player has entered a different world. Clears its
   * input, including the toggles (wings or flight mode on `special`, Zorb on `zorb`), removes
   * the Zorb ball outright rather than shrinking it, and cools it from lava. Identity and
   * tuning (kind, colours, name, parameters) are untouched. Follow with `teleport`, which
   * clears motion and each controller's own mechanism state (wings, motor, suspension).
   */
  resetForWorld(): void {
    this.surfaceResponse.reset()
    this.throttleGesture.reset()
    Object.assign(this.input, emptyInput())
    this.zorb.remove()
    if (this.zorbShield) { releaseZorbShield(this.zorbShield); this.zorbShield = null }
    this.resetLiquidState(true)
    this.landedThisStep = false
    this.landingImpact = 0
    this.flipReadyFor = 0
    this.flightOut = null
    this.liftTo = null
    this.stuckSteps = 0
    this.lastFlipTime = -Infinity
  }

  /** Local reseats also break render history, even when the network sees no jump. */
  reseatSeq = 0

  /** Teleport, clearing motion and interpolation history. */
  teleport(position: THREE.Vector3, heading = 0): void {
    if (!Number.isFinite(position.x + position.y + position.z)) return
    this.reseatSeq++
    this.throttleGesture.reset()
    this.lastFlipTime = -Infinity
    this.landedThisStep = false
    this.landingImpact = 0
    this.flipReadyFor = 0
    this.flightOut = null
    this.liftTo = null
    this.stuckSteps = 0
    this.resetLiquidState(false)
    tmpQuat.setFromAxisAngle(UP_AXIS, Number.isFinite(heading) ? heading : 0)
    this.snapPose(position, tmpQuat)
    this.body.setLinvel(ZERO_VEC, true)
    this.body.setAngvel(ZERO_VEC, true)
    this.zorb.syncVelocity(this.zorbVelocity.set(0, 0, 0))
  }

  /** Minimum height of the vehicle centre above ground on flat surfaces (m). */
  get bottomOffset(): number {
    return this.zorb.active ? Math.max(0.9, this.zorb.radius + 0.1) : 0.9
  }

  /** Set the exact body and interpolation pose without changing its motion. */
  snapPose(position: THREE.Vector3, rotation: THREE.Quaternion): void {
    this.swapStillSteps = 0
    this.body.setTranslation(position, true)
    this.body.setRotation(rotation, true)
    this.currPos.copy(position)
    this.prevPos.copy(position)
    this.currQuat.copy(rotation)
    this.prevQuat.copy(rotation)
  }

  /**
   * Counts the jumps every screen must show as one: each portal transit (`teleportPose`), and each time a safety net
   * puts a car back at its pad or a stuck bot hops to one (#1201). The network marks the next state with it; otherwise the car would slide there
   * on other screens, through whoever stands between. Cords, tows, tracks and the camera let go on it too. Not raised
   * by `teleport` itself, which also reseats a car where it stands.
   */
  teleportSeq = 0

  /**
   * Momentum-preserving portal transit (#37): moves the body, resets the previous-step ground
   * sweep anchor (`currPos`/`prevPos`) so short portals never trigger false underground rescue,
   * clamps cleanly above local terrain height + `bottomOffset`, and applies transformed velocity.
   */
  teleportPose(
    position: THREE.Vector3,
    rotation: THREE.Quaternion,
    linvel: THREE.Vector3,
    angvel: THREE.Vector3,
  ): void {
    if (!Number.isFinite(position.x + position.y + position.z)) return
    const qLenSq = rotation.x * rotation.x + rotation.y * rotation.y + rotation.z * rotation.z + rotation.w * rotation.w
    const safeRot = Number.isFinite(qLenSq) && qLenSq > 1e-8 ? tmpQuat.copy(rotation).normalize() : tmpQuat.copy(this.currQuat)
    const safePos = position.clone()
    const half = this.terrain.size * 0.5
    const wraps = (this.terrain.wrapSize ?? 0) > 0
    if (wraps || (Math.abs(safePos.x) < half && Math.abs(safePos.z) < half)) {
      // Honour #705 real-cut cavern floors & stacked crossings via groundUnder (supportBelow)
      // so transiting into an underground cavern never snaps the vehicle onto the hill roof.
      const ground = this.groundUnder(safePos.x, safePos.y + 1.5, safePos.z)
      if (Number.isFinite(ground)) safePos.y = Math.max(safePos.y, ground + this.bottomOffset)
    }
    const safeLin = this.zorbVelocity.set(
      Number.isFinite(linvel.x) ? linvel.x : 0,
      Number.isFinite(linvel.y) ? linvel.y : 0,
      Number.isFinite(linvel.z) ? linvel.z : 0,
    )
    const safeAngX = Number.isFinite(angvel.x) ? angvel.x : 0
    const safeAngY = Number.isFinite(angvel.y) ? angvel.y : 0
    const safeAngZ = Number.isFinite(angvel.z) ? angvel.z : 0
    this.landedThisStep = false
    this.landingImpact = 0
    this.snapPose(safePos, safeRot)
    this.object.position.copy(safePos)
    this.object.quaternion.copy(safeRot)
    this.body.setLinvel({ x: safeLin.x, y: safeLin.y, z: safeLin.z }, true)
    this.body.setAngvel({ x: safeAngX, y: safeAngY, z: safeAngZ }, true)
    this.zorb.syncVelocity(safeLin)
    this.onTeleportPose?.(safeLin)
    this.teleportSeq++
  }

  /**
   * Carry the vehicle through a rigid move, a rotation and a translation (a portal crossing,
   * #1075). The body, its velocity and spin, and both interpolation poses go through `turn`
   * together, so on the far side the vehicle is stepped and drawn exactly as it would have been
   * here: same speed, same angle to the opening, same place between two physics steps. Unlike
   * `teleportPose` nothing is clamped or zeroed, because any correction would be a jump the driver
   * sees. The caller's turn must already leave the hull clear of the ground.
   */
  carryThrough(turn: THREE.Matrix4): void {
    const e = turn.elements
    for (let i = 0; i < 16; i++) if (!Number.isFinite(e[i])) return
    const t = this.body.translation(), r = this.body.rotation(), lv = this.body.linvel(), av = this.body.angvel()
    if (!Number.isFinite(t.x + t.y + t.z + r.x + r.y + r.z + r.w + lv.x + lv.y + lv.z + av.x + av.y + av.z)) return
    const rot = carryQuat.setFromRotationMatrix(turn)
    const lin = this.zorbVelocity.set(lv.x, lv.y, lv.z).applyQuaternion(rot)
    const ang = carryVec.set(av.x, av.y, av.z).applyQuaternion(rot)
    this.body.setAngvel({ x: ang.x, y: ang.y, z: ang.z }, true)
    this.body.setLinvel({ x: lin.x, y: lin.y, z: lin.z }, true)
    carryVec.set(t.x, t.y, t.z).applyMatrix4(turn)
    this.body.setTranslation({ x: carryVec.x, y: carryVec.y, z: carryVec.z }, true)
    tmpQuat.set(r.x, r.y, r.z, r.w).premultiply(rot).normalize()
    this.body.setRotation({ x: tmpQuat.x, y: tmpQuat.y, z: tmpQuat.z, w: tmpQuat.w }, true)
    this.currPos.applyMatrix4(turn); this.prevPos.applyMatrix4(turn)
    this.currQuat.premultiply(rot).normalize(); this.prevQuat.premultiply(rot).normalize()
    this.object.position.applyMatrix4(turn)
    this.object.quaternion.premultiply(rot).normalize()
    this.swapStillSteps = 0
    this.zorb.syncVelocity(lin)
    this.onTeleportPose?.(lin)
    this.teleportSeq++
  }

  getState(): VehicleState {
    const p = this.body.translation()
    const q = this.body.rotation()
    const v = this.body.linvel()
    const w = this.body.angvel()
    return {
      p: [p.x, p.y, p.z],
      q: [q.x, q.y, q.z, q.w],
      v: [v.x, v.y, v.z],
      w: [w.x, w.y, w.z],
      input: { ...this.input },
    }
  }

  /** True once `detach` took the vehicle out of the physics world: what is left is a picture. */
  detached = false

  /**
   * Take the vehicle out of the physics world now (body, colliders, zorb ball and shield) and
   * leave its object in the scene as a picture, for an effect to play on (a departure). Remove
   * it from the game first; `dispose` it when the effect is over.
   */
  detach(): void {
    if (this.detached) return
    this.restoreRampStep()
    clearMushroomTrip(this.body.handle)
    this.sanctuaryPainted = false
    clearCockpit(this.body.handle)
    if (this.zorbShield) { releaseZorbShield(this.zorbShield); this.zorbShield = null }
    this.zorb.remove()
    this.game.world.removeRigidBody(this.body)
    activeVehicles.delete(this)
    this.detached = true
  }

  dispose(): void {
    this.restoreRampStep()
    for (const { done } of this.unseenWork.splice(0)) done(false)
    activeVehicles.delete(this)
    clearMushroomTrip(this.body.handle)
    this.sanctuaryPainted = false
    clearCockpit(this.body.handle)
    if (this.zorbShield) { releaseZorbShield(this.zorbShield); this.zorbShield = null }
    this.zorb.remove()
    this.visualDetails.clear()
    this.visualDetailList.length = 0
    this.game.scene.remove(this.object)
    retire(this.object)
    if (!this.detached) this.game.world.removeRigidBody(this.body)
    this.detached = true
  }
}

/**
 * A box that drives. Exists only so the foundation runs before the real buggy lands.
 * Not a model for vehicle code: the buggy is a port of the original raycast suspension.
 */
export class PlaceholderVehicle extends Vehicle {
  readonly kind = 'buggy' as const
  constructor(game: Game, terrain: Terrain, position: THREE.Vector3, heading = 0) {
    super(game, terrain, position, heading)
    this.game.world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.9, 0.4, 1.6)
        .setMass(30)
        .setFriction(0.2)
        .setCollisionGroups(Vehicle.chassisGroups()),
      this.body,
    )
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.8, 0.8, 3.2),
      new THREE.MeshStandardMaterial({ color: 0x35c2ff, roughness: 0.4 }),
    )
    mesh.castShadow = true
    this.object.add(mesh)
    const nose = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.3, 0.6), new THREE.MeshStandardMaterial({ color: 0xffd23f }))
    nose.position.set(0, 0.3, -1.6)
    this.object.add(nose)
  }

  protected applyForces(_dt: number): void {
    const q = this.body.rotation()
    tmpQuat.set(q.x, q.y, q.z, q.w)
    const forward = tmpForward.set(0, 0, -1).applyQuaternion(tmpQuat)
    this.body.addForce({ x: forward.x * this.input.y * 600, y: 0, z: forward.z * this.input.y * 600 }, true)
    this.body.addTorque({ x: 0, y: -this.input.x * 250, z: 0 }, true)
    this.body.setAngularDamping(3)
    this.body.setLinearDamping(this.input.brakes ? 3 : 0.3)
  }
}
