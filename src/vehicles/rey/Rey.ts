/**
 * Rey: the playable Space Gecko on foot and on his glowing energy hoverboard (#459, admin-only).
 *
 * Modes & Capabilities:
 *   1. On Foot (`!boardActive`): Camera-relative walk and run, turn toward travel, jump
 *      (`Space` or `R`), slopes, realistic articulated gait with swishing 5-segment tail & flowing
 *      tunic, and swimming and wading in water. The board catches him over exposed lava.
 *   2. Energy Hoverboard (`Z` toggle): Snowboard-style glowing energy force field with a
 *      single unbroken travelling maglev wave underneath. Pure glide physics on land (no engine),
 *      carving edge grip & turn banking, ollie pops (`Space`/`R`), mid-air spins & flips, and
 *      energy grapple acceleration!
 *   3. Hovercraft Wakeboarding: Attaching the Energy Grapple/Winch to a moving Hovercraft (or any
 *      vehicle/bot) engages smooth carving edge control, board bank-into-turn physics, physical
 *      stern-wake crest riding & flip launch boosts, and generic water wakes/spray via
 *      `getWaterWheels()` + `liquidAir()`.
 *   4. Velocity-Scaled Dune Personal Shield + Personal Inertial Mass Stabilizer: Invisible at slow
 *      speeds; intercepts speeding vehicles, plasma/laser bolts, and high-speed cliff walls at a
 *      distance proportional to closing velocity with a localized glowing contact rim.
 *   5. Overhead Board Glider + Automatic Maglev Landing Cushion (#1753): falling from height with
 *      Jump held, Rey swings the hoverboard over his head and flies it as a small wing: bank to
 *      turn, dive for speed, flare to brake, and a round-out above the ground. A fast fall
 *      without the glider still gets the maglev landing cushion.
 *   6. Ride feel (#1753): carving that keeps its speed, a power slide, a rhythmic flat-ground
 *      push, pumping through dips, a crouch-charged ollie with spin wind-up, air grabs, judged
 *      landings and balanced rail grinds. See `boardPhysics.ts`, `railGrind.ts`, `boardGlider.ts`.
 */
import * as THREE from 'three/webgpu'
import type { MovingOmegaTransfer } from './movingOmegaTransfer'
import { parkourFor } from './parkour'
import { ReySwim, WATERLINE } from './swim'
import { registerDiver } from '../buoyancy'
import { worldGravity } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import type { Game } from '../../core/Game'
import { GROUP_ALL, GROUP_VEHICLE, GROUP_WALKER, RAPIER, WALKER_WALL_GROUPS, groups } from '../../core/physics'
import type { Terrain } from '../../world/Terrain'
import { Vehicle, activeVehicles, createWaterWheels, vehicleDetail, type Footfall, type WaterWheel } from '../Vehicle'
import { BodyWriter } from '../bodyWrite'
import { RayCaster } from '../rayCast'
import { airThrottleArmed, createAirGyroState, resetAirGyroState, stepAirArming } from '../chassis/BrushDrivetrain'
import { castWheelGround } from '../chassis/WheelContact'
import {
  maglevPadBias,
  maglevRollTorque,
  type MaglevAttitudeTune,
  type MaglevPadBiasInput,
  type MaglevPadBiasOut,
  type MaglevRollTorqueInput,
} from '../chassis/ChassisStability'
import { setRole } from '../skins/showroom'
import { applySharedPlainShowroom } from '../skins/sharedPlain'
import { detailLevel, registerVehicleDetail } from '../skins/mergeStatic'
import { REY_BOARD_Y, REY_BOARD_SUPPORTS, REY_BOARD_PAD_Z, REY_BOARD_PAD_X } from './boardContact'
import type { ReyGroundContact } from './motion'
import { LedgeCatch } from './ledge'
import { Traversal } from './traversal'
import { ReyAttention } from './attention'
import { ReySocial, type ReyGreetingCue, type ReyHearthSpec, type ReySocialSnapshot } from './social'
import { reyDetailLevel } from './detail'
import { EnergyHoverboard } from './hoverboard'
import { newGrindState, stepGrind, type GrindInput, type GrindStance } from './railGrind'
import {
  AIR_SPIN_RESPONSE, BOARD_FLOW_CAP, CORKSCREW_SHARE, GRAB_SPIN_BOOST, LEVEL_RATE, TrickGrab, airTuck, carveAccel,
  gradeLanding, landingError, landingSpeedChange, levelAssist, lipBoost, newOllieState, newPumpState, newPushState, olliePop, resetOllie, resetPump,
  spendOllie, stepOllie, stepPump, stepPush, timeToImpact, type CarveOut, type LandingGrade, type OllieOut,
} from './boardPhysics'
import {
  GLIDER_FLARE_HEIGHT, GLIDER_MIN_CLEARANCE, GLIDER_SWING, GliderPose, gliderAero, newGliderAeroOut, newGliderDeployState,
  ridgeLift, stepGliderDeploy, type GliderAeroInput, type GliderDeployInput,
} from './boardGlider'
import {
  REY_REST_HEIGHT,
  reyCarveKeep,
  reyGlideLift,
  reyGlideSink,
  reyGliderBank,
  reyGliderRatio,
  reyGliderSpeed,
  reyLandingBurst,
  reyLandingScrub,
  reyOllieCharge,
  reyPumpGain,
  reyPushAccel,
  reyPushSpeed,
  reyRailBalance,
  reyHoverAirSpin,
  reyHoverCarve,
  reyHoverDrag,
  reyHoverHeight,
  reyHoverOllie,
  reyHoverSideGrip,
  reyJumpSpeed,
  reyMaglevCushion,
  reyMaglevFeel,
  reyRailGrind,
  reyRunSpeed,
  reyShieldBaseRange,
  reyShieldDeflect,
  reyShieldThreshold,
  reyShieldVelGain,
  reyStrafeSpeed,
  reyTurnRate,
  reyWakeCarve,
  reyWakeDamping,
  reyWakeRampBoost,
  reyWalkSpeed,
} from './params'
import { ReyRig, type ReyPoseInput } from './ReyRig'
import {
  PersonalShieldVisual,
  deflectProjectileVelocity,
  evaluateShieldIntercept,
  shieldReachForSpeed,
  type ShieldParams,
} from './shield'
import {
  computeMaglevLandingCushion,
  computeWakeboardCarve,
  sampleCraftWake,
  WakeGrab,
  WakeEdge,
} from './wakeboarding'

/** How long one wave lasts, seconds (#889). */
const REY_WAVE_SECONDS = 1.7
const REY_MASS = 14
const REY_INERTIA_X = 6.5
const REY_INERTIA_Y = 4.0
const REY_INERTIA_Z = 6.5
const CAPSULE_HALF_HEIGHT = 0.56
const CAPSULE_RADIUS = 0.36
const MASS_CENTRE_Y = -0.05

/** Nimble speeder-bike tuning for Rey's energy hoverboard on Stage 3's shared ChassisStability primitives (#570 Stage 4). */
export const REY_SPEEDER_MAGLEV: Readonly<MaglevAttitudeTune> = {
  throttlePitchBias: 0.38,
  brakePitchBias: 0.44,
  rollPadBias: 0.44,
  strafePadBias: 0.42,
  lateralArm: 0.16,
  turnRollAccel: 6.2,
  strafeRollAccel: 4.2,
  softStopRad: 26 * (Math.PI / 180),
  maxBankRad: 34 * (Math.PI / 180),
  stopStiffness: 75,
  stopDamping: 16,
  maxRollAccel: 56,
}

const REY_PAD_BIAS_IN: MaglevPadBiasInput = {
  throttle: 0, braking: 0, speedShare: 0, turnRoll: 0, strafeRight: 0, strafeFwd: 0, feel: 0,
}
const REY_PAD_BIAS_OUT: MaglevPadBiasOut = { pitchBias: 0, rollBias: 0, frontGlow: 0, leftGlow: 0 }
const REY_ROLL_IN: MaglevRollTorqueInput = {
  turnRoll: 0, turnEnabled: 1, strafeRight: 0, lateralGripForce: 0, strafeForce: 0,
  bankRad: 0, rollRate: 0, rollInertia: REY_INERTIA_Z, authority: 1, gravityScale: 1, driveScale: 1, feel: 0,
}
registerDiver('rey', () => true)

const REY_RIGHTING_K = 34
const REY_RIGHTING_D = 9.5
const REY_YAW_GAIN = 10
const REY_PITCH_ACCEL = 14
const REY_PAD_ROLL_ACCEL = 8.5

/** An angle folded into -pi to pi. */
function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2))
}

export class Rey extends Vehicle {
  readonly kind = 'rey' as const
  readonly rig: ReyRig
  override readonly headlightAnchor: THREE.Object3D
  readonly hoverboard: EnergyHoverboard
  readonly shieldVisual: PersonalShieldVisual
  override readonly ridePosition = new THREE.Object3D()

  private readonly collider: RAPIER.Collider
  private readonly ray = new RayCaster(2)
  private readonly ledge: LedgeCatch
  readonly traversal: Traversal
  get climbing(): boolean { return this.ledge.active }
  parkedSupport?: readonly RAPIER.Collider[]
  onBoardingReset?: () => void
  movingExit?: MovingOmegaTransfer

  beginMovingExit(exit: MovingOmegaTransfer): void {
    this.movingExit = exit
    this.resetRideFeel()
    this.gliderPose.reset()
    this.autoBoardTimer = this.maglevFlare = this.glideBlend = this.towTimer = 0
    this.boardActive = this.groundedNow = false
    this.resetMotion = true
  }
  onParkedShift?: (dx: number, dz: number) => void
  private bodyWriter: BodyWriter | null = null
  private get writer(): BodyWriter {
    const w = this.bodyWriter
    return w && w.body === this.body ? w : (this.bodyWriter = new BodyWriter(this.body, this.game.world, this.state))
  }
  private readonly swim = new ReySwim()
  get swimming(): boolean { return this.swim.active }
  get diving(): boolean { return this.swim.diving }
  private swimAxis = 0
  private readonly waterWheels: WaterWheel[] = createWaterWheels(2)
  private readonly detachDetail: () => void
  private liveDetail = false
  private resetMotion = true
  private readonly remoteContact = { point: new THREE.Vector3(), normal: new THREE.Vector3() }
  private readonly supportOffset = new THREE.Vector3()
  private readonly supportTorque = new THREE.Vector3()
  private readonly footProbe = (x: number, z: number, referenceY: number, out: ReyGroundContact): boolean => {
    const sample = this.sampleGround(x, referenceY, z, 2, false)
    if (Math.abs(sample.surfaceY - (referenceY - REY_REST_HEIGHT)) > 0.55) return false
    out.point.set(x, sample.surfaceY, z)
    out.normal.set(sample.nx, sample.ny, sample.nz)
    return true
  }
  private detachShowroom?: () => void
  private readonly surfNormal = new THREE.Vector3(0, 1, 0)
  private readonly groundSample = { surfaceY: 0, liquidY: -Infinity, isLiquid: false, nx: 0, ny: 1, nz: 0, surfaceVy: 0 }

  // Live state for animation, wakeboarding, gliding, shield & tests
  private boardActive = false
  /** Seconds of the local rider's wave still to run (#889). */
  private waveTimer = 0
  readonly reyAttention = new ReyAttention()
  private readonly social = new ReySocial()
  /** Monotonic counters so a cue survives multiple physics steps in one frame. */
  greetings = 0
  jumps = 0
  // Belongs to the rider, not the current mode. Stowing a board never refills it.
  airJumpReady = false
  get sprinting() { return this.isLocal ? !!this.game.input.state.sprint : Math.abs(this.input.y) > .65 }
  private readonly bootLight = setRole(new THREE.MeshStandardMaterial({
    color: 0x62efff, emissive: 0x29dfff, emissiveIntensity: 2,
  }), 'glow')
  private readonly jets: THREE.Mesh[] = []
  landings = 0
  private autoBoardTimer = 0
  private jumpCooldown = 0
  private readonly grind = newGrindState()
  private readonly grindInput: GrindInput = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 1, gravity: 9.81, dt: 0, jump: false, steer: 0,
    stance: 0, brake: false, difficulty: 1,
  }
  /** True while a base rail carries the hoverboard (#880). For effects, traces and tests. */
  get railGrinding(): boolean { return this.grind.rail !== null }
  private readonly grindPoint = new THREE.Vector3()
  private grindBlend = 0
  private grindTurn = 0
  /** Direction of travel along the rail on the last step it carried the board. */
  private grindTx = 0
  private grindTz = 0
  private railLean = 0
  private railSlide = 0
  /** Lean across the rail under the board, -1 (off the left) to 1 (off the right). 0 off a rail. For a balance meter, effects and tests. */
  get railBalance(): number { return this.railGrinding ? this.railLean : 0 }
  /** `fifty` with the board along the rail, `slide` with it across. */
  get railStance(): GrindStance { return this.grind.stance }
  override get railContact(): THREE.Vector3 | undefined {
    return this.railGrinding ? this.grindPoint : undefined
  }
  private prevJumpHeld = false
  private groundedNow = false
  private lastClearance = 0
  private bankRad = 0
  private pitchRad = 0
  private readonly boardArming = createAirGyroState()
  private readonly boardPedal = { throttle: 0, brakes: false }
  private glideBlend = 0
  private wasGlidingTimer = 0

  // Ride feel (#1753). Counters are monotonic so a cue survives several physics steps in a frame.
  private readonly ollie = newOllieState()
  private readonly push = newPushState()
  private readonly pump = newPumpState()
  private readonly carve: CarveOut = { forward: 0, lateral: 0, slip: 0 }
  private readonly trick = new TrickGrab()
  private slide = 0
  private wobble = 0
  private wobbleClock = 0
  private airTime = 0
  /** Jump has been held without a break since the glider was open. */
  private gliderJumpHeld = false
  /** The held jump began with his boots on the ground: it is a jump, and opens no glider. */
  private footJumpHeld = false
  cleanLandings = 0
  sketchyLandings = 0
  /** How the last board landing from real air was judged. */
  lastLanding: LandingGrade | null = null
  /** Ollie charge while crouched, 0 to 1. For the knees, the glow and tests. */
  get ollieCharge(): number { return this.ollie.charging ? this.ollie.charge : 0 }
  /** Power slide amount, 0 to 1, and the sideways share of the board's speed. For spray and sound. */
  get boardSlide(): number { return this.slide }
  get boardSlip(): number { return this.boardActive && this.groundedNow ? this.carve.slip : 0 }
  /** Strength of the current flat-ground push stroke, 0 to 1. */
  get pushPulse(): number { return this.push.pulse }
  /** Weight of a held air grab, 0 to 1. */
  get trickGrab(): number { return this.trick.weight }

  // Overhead board glider (#1753).
  private readonly gliderDeploy = newGliderDeployState()
  private readonly gliderQuery: GliderDeployInput = { eligible: false, altitude: 0, vy: 0, jumpHeld: false, special: false, forward: 0 }
  private readonly gliderIn: GliderAeroInput = {
    vx: 0, vy: 0, vz: 0, fx: 0, fz: -1, pitch: 0, bank: 0, maxBank: 0.5, gravity: 9.81, clearance: 0,
    updraft: 0, ratio: 5, cruise: 15, diveSink: 6, landSpeed: Infinity, blend: 0,
  }
  private readonly gliderOut = newGliderAeroOut()
  private readonly gliderPose = new GliderPose()
  private gliderOpen = false
  private gliderBank = 0
  private gliderPitch = 0
  private gliderRecent = 0
  /** True while the board is held overhead as a wing. */
  get gliderDeployed(): boolean { return this.gliderOpen }
  /** The wing's bank (right side down positive) and pitch (nose up positive), radians. */
  get gliderBankRad(): number { return this.gliderBank }
  get gliderPitchRad(): number { return this.gliderPitch }
  /** Round-out above the ground, 0 to 1. */
  get gliderFlare(): number { return this.gliderOpen ? this.gliderOut.flare : 0 }
  /** How far the board has swung overhead on screen, 0 to 1. */
  get gliderSwing(): number { return this.gliderPose.blend }
  /**
   * Laid over the finished pose inside the rig's update, before the suit and the cape see it:
   * the board swings up and both hands take its rails, and a parkour move leans the body.
   */
  private readonly poseOverlay = (): void => {
    this.gliderPose.apply(this.rig, this.gliderPitch)
    if (this.traversal.active) this.traversal.pose(this)
    else parkourFor.get(this)?.layer(this)
  }
  /** The wing as the cape sees it. One object, rewritten each frame. */
  private readonly gliderCloth = { deployed: false, swing: 0, bankRad: 0, pitchRad: 0 }
  private crouchPulse = 0
  /** What the ray under him last met: a place on it and its normal. For the glow on a bridge or ramp. */
  private readonly glowDeck = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, solid: false }
  private glowOnDeck = false
  /** The land or the liquid over it at a place. */
  private glowLand(x: number, z: number): number {
    const land = this.terrain.heightAt?.(x, z) ?? -Infinity
    const liquid = this.terrain.liquidHeightAt?.(x, z) ?? -Infinity
    return liquid > land ? liquid : land
  }
  /**
   * The surface the board's glow is cast on at a place: the land, the liquid over it, or the
   * face of a bridge or ramp he is riding, which the land's heights do not know.
   */
  private readonly glowGround = (x: number, z: number): number => {
    const land = this.glowLand(x, z)
    if (!this.glowOnDeck) return land
    const d = this.glowDeck
    const face = d.y - (d.nx * (x - d.x) + d.nz * (z - d.z)) / d.ny
    return face > land ? face : land
  }
  /** Knees to the chest while the board turns fast in the air, 0 to 1 (#1753). */
  private airTuckWeight = 0
  get airTucked(): number { return this.airTuckWeight }
  private maglevFlare = 0
  private shieldReachVisual = 1
  private energyHex = '#49e6ff'

  // Active wakeboarding tow signal (updated via `onWakeboardTow` from Bungee)
  private readonly grab = new WakeGrab()
  private readonly wakeEdge = new WakeEdge()
  get wakeGrab(): number { return this.grab.weight }
  private towTimer = 0
  private readonly towCraftPos = new THREE.Vector3()
  private readonly towCraftVel = new THREE.Vector3()
  private readonly towDir = new THREE.Vector3()
  private towPull = 0
  private towIsVehicle = false

  // Scratch vectors (zero per-step allocations)
  private readonly tmpQuat = new THREE.Quaternion()
  private readonly viewForward = new THREE.Vector3()
  private readonly tmpFwd = new THREE.Vector3()
  private readonly tmpRight = new THREE.Vector3()
  private readonly tmpUp = new THREE.Vector3()
  private readonly tmpImpulse = { x: 0, y: 0, z: 0 }
  private readonly tmpTorque = { x: 0, y: 0, z: 0 }
  private readonly tmpVel = { x: 0, y: 0, z: 0 }
  private readonly tmpAng = { x: 0, y: 0, z: 0 }
  private readonly rayOrigin = { x: 0, y: 0, z: 0 }
  private readonly rayDir = { x: 0, y: -1, z: 0 }
  private readonly flashlightForward = new THREE.Vector3()
  private flashlightBlocked = false

  /** One walker ray along the chest heading. A rope swing alone is not face contact. */
  flashlightClearance(origin: THREE.Vector3): number {
    // The cliff traversal module supplies crawl, sprint and rappel alongside the ledge catch.
    const { traversal } = this as Rey & { traversal?: { cliff: { mode?: string } } }
    if (this.climbing || this.ledge.parkour.state === 'wallrun' || traversal?.cliff.mode) {
      this.flashlightBlocked = true
      return 0
    }
    const forward = this.flashlightForward.set(0, 0, -1).applyQuaternion(this.object.quaternion)
    // Start slightly behind the lens so a bob through a thin face still hits its front.
    const inset = .25, clear = 2
    this.rayOrigin.x = origin.x - inset * forward.x
    this.rayOrigin.y = origin.y - inset * forward.y
    this.rayOrigin.z = origin.z - inset * forward.z
    const hit = this.ray.cast(this.game.world, this.rayOrigin, forward, clear + inset, true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, WALKER_WALL_GROUPS, this.body)
    const distance = hit ? hit.timeOfImpact - inset : Infinity
    // Stay dark through the first 20 cm of sway after touching the wall.
    this.flashlightBlocked = distance <= (this.flashlightBlocked ? 1.4 : 1.2)
    return this.flashlightBlocked ? 0 : THREE.MathUtils.smoothstep(distance, 1.2, clear)
  }

  protected override bodyMass(): number {
    return REY_MASS
  }

  /** Live physical hoverboard bank angle relative to the supporting surface normal (rad, right side down positive). */
  get currentBankRad(): number {
    return this.bankRad
  }

  /** Live physical hoverboard pitch angle relative to the supporting surface normal (rad, nose up positive). */
  get currentPitchRad(): number {
    return this.pitchRad
  }

  override restHeight(): number {
    return REY_REST_HEIGHT
  }

  override noseLocal(out: THREE.Vector3): THREE.Vector3 {
    return out.set(0, 0.34, -0.42)
  }

  override towHitchLocal(out: THREE.Vector3): THREE.Vector3 {
    return out.set(0, 0.25, 0.42)
  }

  override liquidAir(): 'cushion' | 'downwash' | null {
    return this.boardActive ? 'cushion' : null
  }

  protected override get wheelPlanKey(): number { return this.boardActive ? 1 : this.swimming ? 2 : 0 }
  override getWaterWheels(): readonly WaterWheel[] {
    return this.waterWheels
  }

  /** Whether Rey's glowing energy hoverboard is currently deployed (manual toggle or auto-landing). */
  override get footfalls(): number { return this.rig.footfalls }
  override get lastFootfall(): Footfall { return this.rig.footfall }

  get isHoverboarding(): boolean {
    return this.boardActive
  }

  /** Whether Rey is flying the hoverboard overhead as a glider. */
  get isGliding(): boolean {
    return this.glideBlend > 0.15
  }

  /** Current maglev landing cushion flare intensity (0..1). */
  get landingCushionFlare(): number {
    return this.maglevFlare
  }

  /** Current Dune personal shield visual intensity (0..1; 0 when idle/invisible). */
  get shieldIntensity(): number {
    return this.shieldVisual.intensity
  }

  /** True while actively wakeboarding behind a towed vehicle. */
  get isWakeboarding(): boolean {
    return this.boardActive && this.towTimer > 0 && this.towIsVehicle
  }

  /** Read-only snapshot of Rey's Yeti greeting & campfire circle state (#1672, #1673). */
  get socialState(): ReySocialSnapshot {
    return this.social.snapshot
  }

  /** Read by the camp each frame without allocating a social snapshot. */
  get inYetiReunion(): boolean {
    return this.social.mode !== 'none'
  }

  /** Walk to the greeter. Set skipHighFive for a direct embrace on contact. */
  greetYeti(cue?: ReyGreetingCue): void {
    this.social.startGreeting(cue)
  }

  /** Walk smoothly into an open spot inside the Yeti campfire circle and warm hands (#1673). */
  joinHearth(hearthOverride?: ReyHearthSpec): void {
    this.social.startHearth(hearthOverride)
  }

  /** Leave greeting or campfire circle mode smoothly back to normal idle/walking. */
  leaveSocial(): void {
    this.social.leave()
  }

  /** Called by OmegaTransfer when Rey finishes stepping out of Omega. */
  noteExitTransfer(): void {
    this.social.noteExitTransfer()
  }

  constructor(game: Game, terrain: Terrain, position: THREE.Vector3, heading = 0) {
    super(game, terrain, position, heading)
    this.ledge = new LedgeCatch(game.world, terrain, this.ray)
    this.traversal = new Traversal(game.world, this.ray)

    // Smooth capsule collider: radius 0.36 m, halfHeight 0.56 m -> bottom sits at -0.92 m (matches REY_REST_HEIGHT).
    this.collider = game.world.createCollider(
      RAPIER.ColliderDesc.capsule(CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS)
        .setDensity(0)
        .setFriction(0.15)
        .setRestitution(0.05)
        .setCollisionGroups(groups(GROUP_VEHICLE | GROUP_WALKER, GROUP_ALL)),
      this.body,
    )
    this.body.setAdditionalMassProperties(
      REY_MASS,
      { x: 0, y: MASS_CENTRE_Y, z: 0 },
      { x: REY_INERTIA_X, y: REY_INERTIA_Y, z: REY_INERTIA_Z },
      { x: 0, y: 0, z: 0, w: 1 },
      true,
    )
    this.body.recomputeMassPropertiesFromColliders()
    this.body.setLinearDamping(0.08)
    this.body.setAngularDamping(2.0)

    this.rig = new ReyRig()
    this.headlightAnchor = this.rig.chestLight
    this.object.add(this.rig.object)
    const jet = new THREE.CylinderGeometry(.068, .008, 1, 8)
    jet.translate(0, -.5, 0)
    for (const { ankle } of [this.rig.leftLeg, this.rig.rightLeg]) {
      const plume = new THREE.Mesh(jet, this.bootLight)
      plume.name = 'rey-boot-pulse'
      plume.position.set(0, -.11, .015)
      plume.visible = false
      ankle.add(plume)
      this.jets.push(plume)
    }
    this.hoverboard = new EnergyHoverboard(this.energyHex)
    this.shieldVisual = new PersonalShieldVisual(this.energyHex, () => this.inYetiReunion)
    this.detachDetail = registerVehicleDetail(this.object, (distance, remote) => {
      // Compile-ahead calls this callback with synthetic distances to warm each tier.
      const next = this.liveDetail
        ? this.liveDetailLevel(distance, remote)
        : detailLevel(distance, remote, this.rig.detail)
      this.rig.setDetail(next)
      this.hoverboard.setDetail(next)
    })
    // Attach the rider to shared showroom before adding the separate board and shield.
    this.rig.pelvis.add(this.hoverboard.emitter.baton.dock)
    if (typeof window !== 'undefined') this.detachShowroom = applySharedPlainShowroom(this.object)
    this.rig.boardAnchor.add(this.hoverboard.object)
    this.object.add(this.shieldVisual.mesh)

    this.ridePosition.position.set(0, 0.835, -0.14)
    this.object.add(this.ridePosition)
    this.rig.head.userData.hideInRide = true
    // Rey is a humanoid Space Gecko with his own glowing chest core, collar, and boot lights:
    // skip generic car headlight/taillight discs in VehicleEffects.writeLamps().
    this.object.userData.ownLamps = true

    // Apply current shared vehicle colours immediately.
    this.applyColors()
    this.updateWaterWheelContract(0)
  }

  private liveDetailLevel(distance: number, remote: boolean) {
    if (!remote || vehicleDetail.holdNear) return 0
    return reyDetailLevel(distance, remote, this.rig.detail, this.object.position,
      this.game.camera, this.game.renderer?.domElement?.height ?? 0)
  }

  protected override applyColors(): void {
    this.rig.setColors(this.colors.body, this.colors.accent, this.colors.trim, this.colors.skin)
    this.energyHex = this.energyTint()
    this.hoverboard.setTint(this.energyHex)
    this.hoverboard.emitter.baton.shell.color.set(this.colors.body)
    this.hoverboard.emitter.baton.trim.color.set(this.colors.trim)
    this.shieldVisual.setTint(this.energyHex)
  }

  /** Reveal hidden hoverboard and Dune shield meshes during covered boot warm-up (zero mid-play GPU builds). */
  drawCoveredParts(draw: () => void): void {
    const prevPulse = this.jets[0].visible
    for (const plume of this.jets) plume.visible = true
    const prevBoard = this.hoverboard.object.visible
    const prevDetail = this.hoverboard.detail
    const arc = this.hoverboard.emitter.arc.mesh
    const prevArc = arc.visible
    this.hoverboard.setDetail(0)
    const prevShield = this.shieldVisual.mesh.visible
    arc.visible = true
    this.hoverboard.object.visible = true
    this.shieldVisual.mesh.visible = true
    try {
      this.rig.drawCoveredParts(draw)
    } finally {
      for (const plume of this.jets) plume.visible = prevPulse
      this.hoverboard.setDetail(prevDetail)
      this.hoverboard.object.visible = prevBoard
      arc.visible = prevArc
      this.shieldVisual.mesh.visible = prevShield
    }
  }

  /** Latch the same control as a manual mount, leaving the next press free to dismount. */
  onVehicleGrapple(anchor: THREE.Vector3, velocity: THREE.Vector3): void {
    const controls = this.game.input
    if (!this.isLocal || this.zorbed || controls.state.zorb) return
    if (!controls.state.special) controls.pressSpecial()
    // The first pull comes a step later. Keep a midair mount from opening the
    // glider in that gap and let the normal pose blend swing it down to his boots.
    this.gliderOpen = false
    this.onWakeboardTow(anchor.x, anchor.y, anchor.z, velocity.x, velocity.y, velocity.z, 0, true)
  }

  /**
   * Called by `Bungee.ts` while Rey is tethered to another vehicle or anchor so his hoverboard
   * engages responsive wakeboarding carving, stern-wake ramp detection, and tow damping.
   */
  onWakeboardTow(
    anchorX: number, anchorY: number, anchorZ: number,
    towVx: number, towVy: number, towVz: number,
    pullForce: number,
    isVehicle: boolean,
  ): void {
    this.towTimer = 0.16
    this.towCraftPos.set(anchorX, anchorY, anchorZ)
    this.towCraftVel.set(towVx, towVy, towVz)
    this.towPull = Math.max(0, pullForce)
    this.towIsVehicle = isVehicle
    const p = this.body.translation()
    this.towDir.set(anchorX - p.x, anchorY - p.y, anchorZ - p.z)
    if (this.towDir.lengthSq() > 1e-6) this.towDir.normalize()
  }

  /**
   * Velocity-scaled Dune shield projectile interception hook (called by `Lasers.ts` before registering
   * a hit on Rey). Reflects fast incoming laser/Plasma Thunder bolts cleanly away and flashes the
   * localized contact shield hemisphere toward the incoming bolt normal!
   */
  interceptProjectile(
    boltPos: THREE.Vector3,
    boltVel: THREE.Vector3,
    _red: boolean,
  ): { deflected: boolean; newVel: [number, number, number]; normal: [number, number, number] } {
    const p = this.body.translation()
    const v = this.body.linvel()
    const rx = boltPos.x - p.x, ry = boltPos.y - (p.y + 0.1), rz = boltPos.z - p.z
    const rvx = boltVel.x - v.x, rvy = boltVel.y - v.y, rvz = boltVel.z - v.z
    const resp = evaluateShieldIntercept(rx, ry, rz, rvx, rvy, rvz, 0.35, this.shieldParams())
    // Even if a bolt arrives point-blank, any closing speed above shield threshold is deflected!
    const closing = resp.closingSpeed
    if (!resp.active && closing <= reyShieldThreshold.value) {
      return { deflected: false, newVel: [boltVel.x, boltVel.y, boltVel.z], normal: [resp.nx, resp.ny, resp.nz] }
    }
    const newVel = deflectProjectileVelocity(boltVel.x, boltVel.y, boltVel.z, resp.nx, resp.ny, resp.nz)
    const r = this.body.rotation()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.shieldVisual.pulse(resp.nx, resp.ny, resp.nz, Math.max(0.75, resp.penetration), this.tmpQuat, false)
    this.shieldReachVisual = Math.max(this.shieldReachVisual, Math.min(3.5, resp.reach))
    return { deflected: true, newVel, normal: [resp.nx, resp.ny, resp.nz] }
  }

  private shieldParams(): ShieldParams {
    return {
      threshold: reyShieldThreshold.value,
      baseRange: reyShieldBaseRange.value,
      velGain: reyShieldVelGain.value,
      deflect: reyShieldDeflect.value,
    }
  }

  /** Read terrain & liquid height, surface normal, and vertical wave speed cleanly underneath Rey. */
  private sampleGround(x: number, y: number, z: number, rayLength = 28, includeLiquid = this.boardActive): {
    surfaceY: number
    liquidY: number
    isLiquid: boolean
    nx: number
    ny: number
    nz: number
    surfaceVy: number
  } {
    const t = this.terrain
    const out = this.groundSample
    const liquidY = t.liquidHeightAt?.(x, z, y) ?? -Infinity
    // Cast a ray downward through shared WheelContact filters (catches bridges, arches, ramps, terrain; excludes sensors).
    this.rayOrigin.x = x; this.rayOrigin.y = y + 0.15; this.rayOrigin.z = z
    this.rayDir.x = 0; this.rayDir.y = -1; this.rayDir.z = 0
    let hit = castWheelGround(this.ray, this.game.world, this.rayOrigin, this.rayDir, rayLength, this.body, 0)
    // The parked shell is solid only to walkers. A separate ray slot keeps
    // the wheel hit intact if the closer face is a wall or an unrelated prop.
    if (this.parkedSupport) {
      const roof = this.ray.cast(this.game.world, this.rayOrigin, this.rayDir, hit?.timeOfImpact ?? rayLength,
        false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, WALKER_WALL_GROUPS, this.body, 1)
      if (roof && roof.normal.y > .2 && this.parkedSupport.includes(roof.collider)) hit = roof
    }
    let terrainY = hit ? (y + 0.15 - hit.timeOfImpact) : (t.heightAt?.(x, z) ?? 0)
    if (!Number.isFinite(terrainY)) terrainY = 0
    // On hoverboard, Rey rides over water/lava surfaces just as smoothly as over ground, aligned to wave faces!
    if (includeLiquid && Number.isFinite(liquidY) && liquidY > terrainY) {
      let nx = 0, ny = 1, nz = 0
      if (t.liquidNormalAt) {
        t.liquidNormalAt(x, z, this.surfNormal)
        if (this.surfNormal.y > 0.2) {
          nx = this.surfNormal.x; ny = this.surfNormal.y; nz = this.surfNormal.z
        }
      }
      const surfaceVy = t.liquidVerticalSpeedAt?.(x, z) ?? 0
      out.surfaceY = liquidY
      out.liquidY = liquidY
      out.isLiquid = true
      out.nx = nx
      out.ny = ny
      out.nz = nz
      out.surfaceVy = Number.isFinite(surfaceVy) ? surfaceVy : 0
      return out
    }
    let nx = 0, ny = 1, nz = 0
    if (hit && hit.normal.y > 0.2) {
      nx = hit.normal.x; ny = hit.normal.y; nz = hit.normal.z
    } else if (t.normalAt) {
      t.normalAt(x, z, this.surfNormal)
      if (this.surfNormal.y > 0.2) {
        nx = this.surfNormal.x; ny = this.surfNormal.y; nz = this.surfNormal.z
      }
    }
    out.surfaceY = terrainY
    out.liquidY = liquidY
    out.isLiquid = Number.isFinite(liquidY) && liquidY > terrainY
    out.nx = nx
    out.ny = ny
    out.nz = nz
    out.surfaceVy = 0
    return out
  }

  /** Allow the wing time to swing down before the pads reach the surface.
   * The ground ray excludes bridges and roofs above a pool. */
  private lavaBelow(p: RAPIER.Vector, v: RAPIER.Vector, dt: number): number {
    const reach = REY_REST_HEIGHT + GLIDER_MIN_CLEARANCE + Math.max(0, -v.y) * GLIDER_SWING
    // Look one step ahead at a bank so the first step across it is protected.
    for (let i = 0; i < 2; i++) {
      const x = p.x + i * dt * v.x, z = p.z + i * dt * v.z
      const kind = this.terrain.liquidKindAt?.(x, z)
      if (kind === 'water') break
      if (kind === 'lava') {
        const surface = this.terrain.liquidHeightAt?.(x, z, p.y) ?? -Infinity
        if (p.y - surface <= reach && this.sampleGround(x, p.y, z, reach + 1, false).isLiquid) return surface
      }
      if (!v.x && !v.z) break
    }
    return -Infinity
  }

  protected override canEnterZorb(dt: number): boolean {
    return !Number.isFinite(this.lavaBelow(this.state.translation(), this.state.linvel(), dt))
  }

  /** Limit closing speed in proportion to the gap left under the boots.
   * Count the pad impulses already applied. A saved pose below the surface
   * rises under bounded thrust, regardless of how deep the pool is. */
  private catchLava(dt: number, gravity: number, clearance: number, surfaceVy: number): void {
    const reserve = reyHoverHeight.value * 0.5
    const minVy = surfaceVy + Math.min(3, (reserve - clearance) / GLIDER_SWING)
    const dv = minVy + gravity * dt - this.state.linvel().y
    if (dv > 0) {
      this.tmpImpulse.x = this.tmpImpulse.z = 0
      this.tmpImpulse.y = REY_MASS * dv
      this.writer.applyImpulse(this.tmpImpulse)
    }
  }

  protected override applyForces(dt: number): void {
    const kinematic = this.stepPreReady ? this.stepKinematic : this.body.isKinematic()
    // Consume even a blocked press. Neither the gesture nor the wire bit
    // should spring back when the rope goes slack or the Zorb opens.
    if (this.isLocal) {
      const asked = this.game.input.takeWave?.()
      if (kinematic || this.zorbed || this.game.input.state.zorb || this.towTimer > 0 || this.rig.object.parent !== this.object) this.waveTimer = 0
      else if (asked) this.waveTimer = REY_WAVE_SECONDS
      else this.waveTimer = Math.max(0, this.waveTimer - dt)
      this.waving = this.waveTimer > 0
    }
    // Distant remote riders are kinematic, but their tow still expires on release.
    if (this.towTimer > 0) this.towTimer = Math.max(0, this.towTimer - dt)
    if (kinematic || this.zorbed) {
      this.traversal.reset()
      this.ledge.reset()
      this.grab.reset()
      this.resetGrind()
      resetAirGyroState(this.boardArming)
      this.swim.reset()
      this.liquidState.ownsWaterForces = false
      this.resetRideFeel()
      if (this.zorbed) {
        this.boardActive = false
        this.wingsOpen = false
        this.groundedNow = false
        this.wheelsGrounded = 0
        this.maglevFlare = 0
        this.glideBlend = 0
        this.bankRad = 0
        this.pitchRad = 0
        this.updateWaterWheelContract(0)
      }
      return
    }
    const p = this.stepPreReady ? this.stepPos : this.body.translation()
    const v = this.stepPreReady ? this.liquidState.preV : this.body.linvel()
    const r = this.stepPreReady ? this.stepRot : this.body.rotation()
    const w = this.stepPreReady ? this.liquidState.preW : this.body.angvel()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpQuat)
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat)
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat)

    // Flatten horizontal basis vectors for crisp third-person movement & carving.
    let fx = this.tmpFwd.x, fz = this.tmpFwd.z
    const fLen = Math.hypot(fx, fz)
    if (fLen > 1e-4) { fx /= fLen; fz /= fLen } else { fx = 0; fz = -1 }
    const rx = -fz, rz = fx

    const rawG = -this.game.world.gravity.y
    const g = Math.max(0.5, Number.isFinite(rawG) && rawG > 0 ? rawG : worldGravity.value)
    const m = REY_MASS

    const exit = this.movingExit
    const diving = exit?.step(dt, g, this.groundedNow, v, this.game.input.state)
    if (exit && this.movingExit) {
      this.writer.applyImpulse(exit.impulse.multiplyScalar(m), true)
      // Deploying underfoot is not a fresh request for the overhead wing.
      this.gliderDeploy.special = this.input.special
    }

    if (this.jumpCooldown > 0) this.jumpCooldown = Math.max(0, this.jumpCooldown - dt)
    if (this.autoBoardTimer > 0) this.autoBoardTimer = Math.max(0, this.autoBoardTimer - dt)
    if (this.wasGlidingTimer > 0) this.wasGlidingTimer = Math.max(0, this.wasGlidingTimer - dt)
    if (this.crouchPulse > 0) this.crouchPulse = Math.max(0, this.crouchPulse - dt * 3.5)
    if (this.gliderRecent > 0) this.gliderRecent = Math.max(0, this.gliderRecent - dt)
    if (this.wobble > 0) this.wobble = Math.max(0, this.wobble - dt / 0.7)

    const lavaY = this.lavaBelow(p, v, dt)
    const lava = Number.isFinite(lavaY)
    // Manual toggle (`Z` -> input.special) OR temporary auto-deploy for maglev cliff landings.
    // A board held overhead carries nothing: its pads and the rail guide wait until it comes down.
    const switched = this.gliderDeploy.special !== null && this.input.special !== this.gliderDeploy.special
    if (switched) {
      this.autoBoardTimer = 0
      this.gliderOpen = false
    }
    if (lava) {
      // Keep the actual toggle in sync for the HUD, peers and the first press ashore.
      this.input.special = true
      if (this.isLocal) this.game.input.state.special = true
      this.gliderOpen = false
    }
    const wantBoard = this.input.special || this.autoBoardTimer > 0
    this.boardActive = wantBoard && !this.gliderOpen
    // The open wing reads as `wingsOpen`: wind pushes it, thermals lift it and the audio cues it.
    this.wingsOpen = this.gliderOpen && this.glideBlend > 0.2
    const gnd = this.sampleGround(p.x, p.y, p.z)
    let surfaceY = gnd.surfaceY
    const deck = this.glowDeck
    deck.x = p.x; deck.y = gnd.surfaceY; deck.z = p.z
    deck.nx = gnd.nx; deck.ny = gnd.ny; deck.nz = gnd.nz
    deck.solid = !gnd.isLiquid && gnd.ny > 0.2

    // Physical Hovercraft stern-wake crest sampling when riding over water near a moving towing craft!
    let wakeRamp = 0
    let wake
    const tow = this.towCraftPos
    if (this.isWakeboarding && gnd.isLiquid && this.terrain.liquidKindAt?.(p.x, p.z) !== 'lava'
      && Math.abs(tow.y - (this.terrain.liquidHeightAt?.(tow.x, tow.z, tow.y) ?? -Infinity)) < 3
      && (!this.terrain.liquidKindAt || this.terrain.liquidKindAt(tow.x, tow.z) === 'water')) {
      wake = sampleCraftWake(
        p.x, p.z, v.x, v.z,
        this.towCraftPos.x, this.towCraftPos.z,
        this.towCraftVel.x, this.towCraftVel.z,
      )
      if (wake.inWake) {
        surfaceY += wake.height
        wakeRamp = wake.rampBoost
      }
    }

    // Copy the centre sample before the four suspension probes reuse the sampler.
    const { liquidY, isLiquid, nx, ny, nz, surfaceVy } = gnd
    const jumpHeld = this.input.brakes || this.input.z > 0.25
    const jumpPressed = jumpHeld && !this.prevJumpHeld
    this.prevJumpHeld = jumpHeld
    if (this.input.special && !this.gliderOpen && !this.isWakeboarding && this.tmpUp.y > 0.7 && reyRailGrind.value >= 1) {
      this.stepRailGrind(dt, m, g, p, v, w, fx, fz, jumpPressed)
    } else this.resetGrind()

    // A rail replaces the four pads. Stacking their lift would throw Rey off the lip.
    const supportCount = this.railGrinding ? 1 : this.boardActive ? this.applyBoardSupport(dt, m, g, p, v, w, surfaceY - gnd.surfaceY) : 0
    const footY = p.y - REY_REST_HEIGHT
    const clearance = footY - surfaceY
    this.lastClearance = Math.max(0, clearance)

    const wasGrounded = this.groundedNow
    const parkour = this.ledge.parkour
    const soleGap = clearance + parkour.coilLift
    this.groundedNow = this.boardActive ? supportCount > 0 : soleGap <= .24 && v.y < 6.5
    if (this.groundedNow) this.airJumpReady = true
    this.wheelsGrounded = this.boardActive ? Math.min(2, supportCount) : this.groundedNow ? 2 : 0
    this.wakeEdge.step(wake, this.groundedNow && wasGrounded, reyWakeRampBoost.value, reyHoverOllie.value)
    this.grab.step(dt, this.isWakeboarding && !this.groundedNow && this.tmpUp.y > .45,
      clearance - reyHoverHeight.value - .55, v.y - surfaceVy, g)
    // Keep live contact probes, but do not apply walking brakes in flight.
    if (diving && !isLiquid) {
      this.ledge.reset()
      this.stabilizeUpright(dt, 0, 14)
      this.updateWaterWheelContract(Math.hypot(v.x, v.z))
      return
    }
    if (diving) exit?.cancel()
    // A press on foot is the jump (and the vault, the wall run). Held on through the air it
    // stays that jump: the glider wants a press made in the air. Otherwise holding the key at
    // rest, the way every vehicle holds its brake, would hop him up and fly him away (#1019).
    if (!jumpHeld) this.footJumpHeld = false
    else if (this.groundedNow && !this.boardActive) this.footJumpHeld = true
    const move = this.traversal
    const eligible = this.isLocal && !this.object.userData.autopilot && !this.boardActive && !this.gliderOpen &&
      !this.ledge.active && this.ledge.parkour.state !== 'vault' &&
      this.rig.object.parent === this.object && this.tmpUp.y > .78 && this.towTimer <= 0 &&
      !(isLiquid && liquidY > footY - .12)
    // A steep face may lie directly below the capsule on an incline.
    // Only walkable ground under the feet ends a descent.
    const floorGap = ny > .706 ? soleGap : Infinity
    if (move.step(this, p, v, dt, g, fx, fz, floorGap, jumpPressed, eligible)) {
      this.ledge.reset()
      this.airJumpReady = true
      if (move.kicked) parkour.kick(move.kickNormal)
      if (move.jumped) {
        this.jumps++
        this.jumpCooldown = .28
        this.footJumpHeld = false
      }
      if (move.attached) this.towDir.subVectors(move.swing.anchor, p).normalize()
      const f = move.forward
      this.stabilizeUpright(dt, (fz * f.x - fx * f.z) * 9, 14)
      // Support Rey throughout Rapier's substeps. Cancelling gravity with
      // one impulse at the start of a tick inches him up a stationary hold.
      if (move.cliff.mode) this.writer.addForce(this.supportOffset.set(0, m * g, 0))
      this.writer.applyImpulse(move.delta.multiplyScalar(m), true)
      // Support the rope throughout Rapier's substeps. A gravity impulse
      // at the start of each tick would creep upward even at zero speed.
      if (move.cliff.mode === 'rappel') this.writer.addForce(this.supportOffset.set(0, m * g, 0))
      this.groundedNow = false
      this.wheelsGrounded = 0
      this.updateWaterWheelContract(Math.hypot(v.x, v.z))
      return
    }
    // Jump again or pull back to let go. Preserve the on-foot camera
    // heading and turn the body to the wall underneath it.
    const cancel = this.boardActive || this.gliderOpen || this.towTimer > 0 || this.rig.object.parent !== this.object ||
      this.tmpUp.y < .8 || isLiquid
    if (this.ledge.step(dt, this.body, p, v, fx, fz, g, m, cancel, this.groundedNow, jumpPressed)) {
      const f = this.ledge.forward
      this.stabilizeUpright(dt, (fz * f.x - fx * f.z) * 9, 14)
      this.writer.applyImpulse(this.ledge.impulse, true)
      this.glideBlend = this.wasGlidingTimer = 0
      this.gliderOpen = this.gliderDeploy.open = this.gliderDeploy.auto = this.gliderDeploy.dropped = false
      this.wingsOpen = false
      this.groundedNow = false
      this.wheelsGrounded = 0
      this.updateWaterWheelContract(Math.hypot(v.x, v.z))
      return
    }
    if (this.groundedNow && !wasGrounded) {
      this.landedThisStep = true
      this.landingImpact = Math.max(0, -v.y)
      if (this.landingImpact > 2 && !isLiquid) this.landings++
      // A long flight is taken deep in the knees: the landing tuck.
      this.crouchPulse = Math.min(1, 0.35 + this.landingImpact * 0.08 + Math.min(0.35, this.airTime * 0.3))
      if (this.boardActive && !this.railGrinding && !this.isWakeboarding) this.judgeLanding(m, v, fx, fz, nx, ny, nz)
    }
    this.airTime = this.groundedNow ? 0 : this.airTime + dt

    // --- 1. Automatic Hoverboard Maglev Landing Cushion on tall drops / precipice glides (over solid terrain) ---
    const fromGlide = this.glideBlend > 0.08 || this.wasGlidingTimer > 0
    // The glider rounds out its own landing. Straight after its handoff the cushion would lift
    // him off the ground he has just reached, unless he let go high up (`wasGlidingTimer`).
    const gliderLanded = this.gliderRecent > 0 && this.wasGlidingTimer <= 0
    const cushion = !parkour.coilLift && !isLiquid && !this.railGrinding && !this.gliderOpen && !gliderLanded
      ? computeMaglevLandingCushion(clearance, v.y, g, reyMaglevCushion.value, fromGlide)
      : { active: false, upwardAccel: 0, flare: 0 }
    if (cushion.active) {
      // Auto-deploy Rey's hoverboard for a silky, zero-damage maglev catch!
      this.autoBoardTimer = Math.max(this.autoBoardTimer, 0.55)
      this.boardActive = true
      this.maglevFlare = Math.max(this.maglevFlare, cushion.flare)
      this.tmpImpulse.x = 0
      this.tmpImpulse.y = m * cushion.upwardAccel * dt
      this.tmpImpulse.z = 0
      this.writer.applyImpulse(this.tmpImpulse, true)
    } else {
      this.maglevFlare = Math.max(0, this.maglevFlare - dt * 2.8)
    }

    const forwardVel = v.x * fx + v.z * fz
    const lateralVel = v.x * rx + v.z * rz
    const inDeepLiquid = Number.isFinite(liquidY) && liquidY > p.y - 0.55
    const water = !this.boardActive && isLiquid && this.terrain.liquidKindAt?.(p.x, p.z) !== 'lava'
    this.swimAxis = this.input.brakes && !this.game.input.brakesLocked ? 1 : this.input.z
    this.swim.sample(water ? liquidY - p.y : -Infinity, liquidY - surfaceY, this.swimAxis)
    this.liquidState.ownsWaterForces = water

    // --- 2. The hoverboard held overhead as a glider (#1753) ---
    const airAltitude = Math.max(0, footY - Math.max(surfaceY, Number.isFinite(liquidY) ? liquidY : -Infinity))
    const ask = this.gliderQuery
    ask.eligible = !lava && !parkour.coilLift && !this.groundedNow && !this.railGrinding && this.towTimer <= 0 && !inDeepLiquid
      && this.tmpUp.y > 0.35 && reyGlideLift.value > 0 && this.rig.object.parent === this.object
    ask.altitude = airAltitude
    ask.vy = v.y
    // A jump still charging on the ground or its lip belongs to the ollie.
    ask.jumpHeld = jumpHeld && !this.ollie.charging && !this.footJumpHeld
    ask.special = this.input.special
    ask.forward = this.input.y
    const wasOpen = this.gliderOpen
    this.gliderOpen = stepGliderDeploy(this.gliderDeploy, ask)
    // Overhead from this step on, the board carries nothing.
    if (this.gliderOpen) this.boardActive = false
    // The jump key that held the board overhead is still down at touchdown. It must not charge
    // an ollie he never asked for: the next ollie needs a fresh press.
    if (this.gliderOpen && jumpHeld) this.gliderJumpHeld = true
    else if (!jumpHeld) this.gliderJumpHeld = false
    // Let go high up and the fall is caught by the maglev cushion, as after any glide.
    if (wasOpen && !this.gliderOpen && airAltitude > GLIDER_FLARE_HEIGHT * 2) this.wasGlidingTimer = 1.2
    this.glideBlend += (Number(this.gliderOpen) - this.glideBlend) * (1 - Math.exp(-3 * dt / GLIDER_SWING))
    if (!this.gliderOpen && this.glideBlend < 0.004) this.glideBlend = 0
    if (this.gliderOpen) {
      this.gliderRecent = 0.4
      this.stepGlider(dt, m, g, fx, fz, v, airAltitude, nx, nz)
    } else {
      this.gliderBank *= Math.exp(-6 * dt)
      this.gliderPitch *= Math.exp(-6 * dt)
    }

    // Carrying a paddle stroke over a lip must not start a flip (#1361).
    this.boardPedal.throttle = this.input.y
    stepAirArming(this.boardArming, this.boardActive && !this.groundedNow, dt, this.boardPedal)

    const playerBusy = this.input.brakes || this.input.fire || this.input.special || this.input.zorb ||
      Math.max(Math.abs(this.input.x), Math.abs(this.input.y), Math.abs(this.input.z), Math.abs(this.input.w)) > .05
    const socialEligible = this.isLocal && !this.boardActive && !this.zorbed && !this.climbing &&
      this.groundedNow && !inDeepLiquid && this.towTimer <= 0 && this.rig.object.parent === this.object
    this.social.step(
      dt, socialEligible, playerBusy,
      p.x, p.y, p.z, fx, fz, this.tmpQuat,
      this.object.parent, this.terrain.wrapSize ?? 0,
      this.terrain.heightAt ? (x, z) => this.terrain.heightAt(x, z) : undefined,
      this.terrain.liquidHeightAt ? (x, z) => this.terrain.liquidHeightAt!(x, z, p.y) : undefined,
    )

    // --- 4. Locomotion: On-Foot vs Energy Hoverboard ---
    if (this.gliderOpen) {
      // The wing flies him. Neither the legs nor the deck have anything to push on.
      resetOllie(this.ollie)
      resetPump(this.pump)
      this.trick.step(dt, false, 0)
      this.slide = 0
    } else if (!this.boardActive) {
      resetOllie(this.ollie)
      resetPump(this.pump)
      this.trick.step(dt, false, 0)
      this.slide = 0
      this.stepOnFoot(dt, m, g, fx, fz, rx, rz, nx, ny, nz, v, forwardVel, lateralVel, liquidY, inDeepLiquid, jumpPressed)
    } else if (!this.railGrinding) {
      this.stepHoverboard(dt, m, g, fx, fz, rx, rz, v, w, forwardVel, lateralVel, clearance, isLiquid, nx, ny, nz, surfaceVy, wakeRamp, jumpPressed, jumpHeld && !this.gliderJumpHeld)
    } else {
      resetOllie(this.ollie)
      resetPump(this.pump)
      this.trick.step(dt, false, 0)
      this.slide = 0
    }

    // --- 5. Velocity-Scaled Dune Personal Energy Shield (Walls & Speeding Vehicles) ---
    this.stepDuneShield(dt, m, p, this.body.linvel())
    if (lava) this.catchLava(dt, g, footY - lavaY, surfaceVy)

    // --- 6. Update generic water-wheel contract (`getWaterWheels`) for wakes/spray/audio ---
    const horizSpeed = Math.hypot(v.x, v.z)
    this.updateWaterWheelContract(horizSpeed)
  }

  private stepOnFoot(
    dt: number, m: number, g: number,
    fx: number, fz: number, rx: number, rz: number,
    nx: number, ny: number, nz: number,
    v: { x: number; y: number; z: number },
    forwardVel: number, lateralVel: number,
    liquidY: number, inDeepLiquid: boolean, jumpPressed: boolean,
  ): void {
    const sc = this.social.control
    if (sc.active) {
      this.stabilizeUpright(dt, sc.yawRate, 14, 0, 1, 0, 0, 24)
      this.bankRad *= Math.exp(-10 * dt)
      this.pitchRad *= Math.exp(-10 * dt)
      if (!sc.moving && this.standHold && this.groundedNow) {
        const weight = m * g
        const normal = this.surfNormal.set(nx, ny, nz)
        const reaction = weight * ny
        const force = this.supportOffset.set(v.x, v.y, v.z).projectOnPlane(normal)
          .multiplyScalar(-m * 9.5).addScaledVector(normal, -reaction)
        force.y += weight
        this.writer.addForce(force)
        this.writer.addTorque(this.supportTorque.crossVectors(this.tmpUp, normal)
          .multiplyScalar((CAPSULE_HALF_HEIGHT + MASS_CENTRE_Y) * reaction))
        return
      }
      const gain = Math.min(1, 9.5 * dt)
      this.tmpImpulse.x = m * (sc.velX - v.x) * gain
      this.tmpImpulse.y = 0
      this.tmpImpulse.z = m * (sc.velZ - v.z) * gain
      this.writer.applyImpulse(this.tmpImpulse, true)
      return
    }

    // All three input devices feed the same axes. Only the local player owns
    // the view. A bot or replay without a camera keeps its chassis controls.
    const camera = this.isLocal && !this.object.userData.autopilot ? this.game.camera : undefined
    const turnLimit = reyTurnRate.value * Math.PI / 180
    let yawRate = -this.input.x * turnLimit
    let moveFwd = this.input.y, strafe = this.input.w
    if (camera) {
      const view = camera.getWorldDirection(this.viewForward).setY(0)
      if (view.lengthSq() < 1e-6) {
        // Looking straight down, screen right still defines compass east.
        view.set(1, 0, 0).applyQuaternion(camera.quaternion)
        view.set(view.z, 0, -view.x)
      }
      view.normalize()
      const across = THREE.MathUtils.clamp(this.input.x + strafe, -1, 1)
      const scale = Math.max(1, Math.hypot(across, moveFwd))
      moveFwd /= scale
      strafe = across / scale
      const dx = view.x * moveFwd - view.z * strafe
      const dz = view.z * moveFwd + view.x * strafe
      const error = Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz)
      const limit = turnLimit * 4
      yawRate = Math.hypot(dx, dz) < .05 ? 0 : -THREE.MathUtils.clamp(error * 12, -limit, limit)
      fx = view.x; fz = view.z; rx = -fz; rz = fx
      forwardVel = v.x * fx + v.z * fz
      lateralVel = v.x * rx + v.z * rz
    }
    // A straight 180 has zero cross product. Use the signed angle so the
    // turn completes even with the camera still aimed at the launch wall.
    const crossing = this.traversal.chaining && this.input.y >= 0 && Math.abs(this.input.x + this.input.w) < .25
    if (crossing) {
      const n = this.traversal.kickNormal
      const error = Math.atan2(this.tmpFwd.z * n.x - this.tmpFwd.x * n.z, this.tmpFwd.x * n.x + this.tmpFwd.z * n.z)
      yawRate = THREE.MathUtils.clamp(error * 13, -12, 12)
    }
    this.stabilizeUpright(dt, yawRate, 14, 0, 1, 0, 0, camera || crossing ? 34 : 10)
    this.bankRad *= Math.exp(-10 * dt)
    this.pitchRad *= Math.exp(-10 * dt)

    if (this.swim.active) {
      const p = this.stepPos
      this.writer.addForce(this.swim.stroke(m, g, v, liquidY - p.y,
        fx * moveFwd + rx * strafe, fz * moveFwd + rz * strafe, this.swimAxis,
        this.terrain.liquidVerticalSpeedAt?.(p.x, p.z) ?? 0))
      return
    }

    if (inDeepLiquid && !this.liquidState.ownsWaterForces) {
      // Natural buoyancy & swimming/wading out of deep water or thick lava (strictly physics forces, no-reset compliant!).
      const p = this.body.translation()
      // Equilibrium sits slightly below the liquid surface (chest-deep) so Rey floats naturally without launching out.
      const subDepth = Math.max(0, Math.min(2.5, (liquidY - 0.35) - (p.y - 0.55)))
      const buoyAccel = g * Math.min(2.2, 0.45 + subDepth * 1.15) - v.y * 2.6
      const swimSpeed = Math.max(8.5, reyWalkSpeed.value * 1.15)
      const wantVx = fx * moveFwd * swimSpeed + rx * strafe * swimSpeed
      const wantVz = fz * moveFwd * swimSpeed + rz * strafe * swimSpeed
      const swimGain = 11.5
      this.tmpImpulse.x = m * (wantVx - v.x) * swimGain * dt
      this.tmpImpulse.y = m * buoyAccel * dt
      this.tmpImpulse.z = m * (wantVz - v.z) * swimGain * dt
      this.writer.applyImpulse(this.tmpImpulse, true)
      return
    }

    if (this.liquidState.ownsWaterForces) {
      const wade = 1 - .4 * THREE.MathUtils.smoothstep(liquidY - this.stepPos.y + REY_REST_HEIGHT, 0, 1)
      moveFwd *= wade
      strafe *= wade
    }
    const walkGain = 9.5
    if (this.standHold && this.groundedNow) {
      // Balance gravity throughout Rapier's substeps. A single uphill impulse
      // at the start of each tick walks the capsule up the bank (#1345).
      const weight = m * g
      const normal = this.surfNormal.set(nx, ny, nz)
      const reaction = weight * ny
      // Slow motion along the slope at the usual walking rate. An impact can
      // still move him, and a rising support can lift him without resistance.
      const force = this.supportOffset.set(v.x, v.y, v.z).projectOnPlane(normal)
        .multiplyScalar(-m * walkGain).addScaledVector(normal, -reaction)
      force.y += weight
      this.writer.addForce(force)
      // The normal reaction passes through the lower cap's centre, below the
      // centre of mass. Balance its turning moment as well as the slope force.
      this.writer.addTorque(this.supportTorque.crossVectors(this.tmpUp, normal)
        .multiplyScalar((CAPSULE_HALF_HEIGHT + MASS_CENTRE_Y) * reaction))
      return
    }

    if (crossing) return
    const baseSpeed = this.ledge.parkour.crouching ? reyWalkSpeed.value * .5 :
      this.sprinting ? reyRunSpeed.value : reyWalkSpeed.value
    const wantFwd = moveFwd * baseSpeed
    const wantLat = strafe * (camera ? baseSpeed : reyStrafeSpeed.value)
    // Preserve ballistic horizontal momentum in mid-air when hands are off; brake smoothly on touchdown.
    const coastingFast = !camera && Math.abs(moveFwd) < 0.05 && Math.abs(strafe) < 0.05 && Math.abs(forwardVel) > 4.5
    // At walking pace ground friction eats a large fraction of each stride.
    // Track that lower target more closely without sharpening the sprint.
    const walking = !this.sprinting && Math.hypot(moveFwd, strafe) > .05
    const accelGain = coastingFast ? 1.8 : walking ? 24 : walkGain
    const dvFwd = this.groundedNow
      ? (wantFwd - forwardVel) * Math.min(1, accelGain * dt)
      : Math.abs(moveFwd) > 0.05 ? (wantFwd - forwardVel) * Math.min(1, 2.2 * dt) : 0
    const dvLat = this.groundedNow
      ? (wantLat - lateralVel) * Math.min(1, accelGain * dt)
      : Math.abs(strafe) > 0.05 ? (wantLat - lateralVel) * Math.min(1, 2.2 * dt) : 0
    this.tmpImpulse.x = m * (fx * dvFwd + rx * dvLat)
    this.tmpImpulse.y = 0
    this.tmpImpulse.z = m * (fz * dvFwd + rz * dvLat)

    if (jumpPressed && this.groundedNow && this.jumpCooldown <= 0) {
      this.tmpImpulse.y = m * Math.max(0, reyJumpSpeed.value - Math.max(0, v.y))
      if (this.tmpImpulse.y > 0) {
        this.jumps++
        if (moveFwd >= 0 && this.towTimer <= 0) this.ledge.jump(this.body.translation())
      }
      this.jumpCooldown = 0.28
      this.crouchPulse = 0.75
    }
    this.writer.applyImpulse(this.tmpImpulse, true)
  }

  private resetGrind(): void {
    this.grind.rail = this.grind.released = null
    this.grind.cooldown = this.grindTurn = 0
    this.grind.balance = this.grind.balanceVel = this.grind.time = this.grind.slide = 0
    this.grind.stance = 'fifty'
    this.grind.stanceHeld = false
    this.railLean = this.railSlide = 0
  }

  /** Clear the ollie, push, pump, slide, grab and glider state. The body is left alone. */
  private resetRideFeel(): void {
    resetOllie(this.ollie)
    resetPump(this.pump)
    this.push.phase = this.push.pulse = 0
    this.trick.reset()
    this.slide = this.wobble = this.wobbleClock = this.airTime = this.airTuckWeight = 0
    this.carve.forward = this.carve.lateral = this.carve.slip = 0
    this.lastLanding = null
    this.gliderOpen = this.gliderDeploy.open = this.gliderDeploy.auto = this.gliderDeploy.dropped = false
    this.gliderDeploy.special = this.input.special
    this.gliderBank = this.gliderPitch = this.gliderRecent = 0
    this.gliderOut.flare = 0
  }

  /**
   * Judge a board landing from real air (#1753). A deck that meets the ground square earns a
   * burst along the travel and a bright pulse under the board. A crooked one scrubs speed and
   * sets the board wobbling. Both are impulses along the velocity: the rider is never placed.
   */
  private judgeLanding(
    m: number, v: { x: number; y: number; z: number },
    fx: number, fz: number, nx: number, ny: number, nz: number,
  ): void {
    this.lastLanding = null
    if (this.airTime < 0.25 || this.landingImpact < 1.5) return
    const up = this.tmpUp
    const grade = gradeLanding(landingError(up.x, up.y, up.z, nx, ny, nz, fx, fz, v.x, v.z))
    const speed = Math.hypot(v.x, v.z)
    let dv = speed * landingSpeedChange(grade, this.airTime, reyLandingBurst.value, reyLandingScrub.value)
    if (dv > 0) dv = Math.min(dv, Math.max(0, BOARD_FLOW_CAP - speed))
    if (speed > 1e-3 && dv !== 0 && Number.isFinite(dv)) {
      this.tmpImpulse.x = m * dv * v.x / speed
      this.tmpImpulse.y = 0
      this.tmpImpulse.z = m * dv * v.z / speed
      this.writer.applyImpulse(this.tmpImpulse, true)
    }
    if (grade === 'clean') {
      this.cleanLandings++
      this.maglevFlare = Math.max(this.maglevFlare, 0.7)
    } else {
      this.sketchyLandings++
      this.wobble = grade === 'slam' ? 1 : 0.7
      this.wobbleClock = 0
    }
    this.lastLanding = grade
  }

  /** Fly the overhead board one step: lift, glide, bank-to-turn and the round-out (#1753). */
  private stepGlider(
    dt: number, m: number, g: number, fx: number, fz: number,
    v: { x: number; y: number; z: number }, altitude: number, nx: number, nz: number,
  ): void {
    const maxBank = reyGliderBank.value * Math.PI / 180
    const lean = Math.max(-1, Math.min(1, this.input.x + this.input.w * 0.5))
    this.gliderBank += (lean * maxBank - this.gliderBank) * (1 - Math.exp(-4.5 * dt))
    const q = this.gliderIn
    q.vx = v.x; q.vy = v.y; q.vz = v.z
    q.fx = fx; q.fz = fz
    q.pitch = this.input.y
    q.bank = this.gliderBank
    q.maxBank = maxBank
    q.gravity = g
    q.clearance = altitude
    // `wind` is the push of the air on him. Its vertical part is a thermal, and its horizontal
    // part meeting a slope gives ridge lift.
    const wind = this.wind
    const thermal = Number.isFinite(wind.y) ? Math.max(0, Math.min(8, wind.y * 0.6)) : 0
    q.updraft = thermal + ridgeLift(wind.x, wind.z, nx, nz, altitude, g)
    q.ratio = reyGliderRatio.value
    q.cruise = reyGliderSpeed.value
    q.diveSink = reyGlideSink.value * 1.5
    // Onto a live board he keeps his speed. Onto his feet he slows to a run first.
    q.landSpeed = this.input.special ? Infinity : reyRunSpeed.value
    q.blend = this.glideBlend
    const a = gliderAero(q, this.gliderOut)
    this.tmpImpulse.x = m * a.ax * dt
    this.tmpImpulse.y = m * a.ay * dt
    this.tmpImpulse.z = m * a.az * dt
    if (Number.isFinite(this.tmpImpulse.x + this.tmpImpulse.y + this.tmpImpulse.z)) this.writer.applyImpulse(this.tmpImpulse, true)
    this.gliderPitch += (a.pitchRad - this.gliderPitch) * (1 - Math.exp(-6 * dt))
    // The underside brightens through the round-out.
    this.maglevFlare = Math.max(this.maglevFlare, a.flare * 0.8)
    this.stabilizeUpright(dt, a.yawRate, 10, 0, 1, 0, this.gliderBank)
    this.bankRad = this.gliderBank
    this.pitchRad = this.gliderPitch
  }

  private stepRailGrind(
    dt: number, mass: number, gravity: number,
    p: { x: number; y: number; z: number }, v: { x: number; y: number; z: number },
    w: { x: number; y: number; z: number }, fx: number, fz: number, jump: boolean,
  ): void {
    const rails = this.terrain.railsNear?.(p.x, p.z, 4)
    if (!rails?.length) { this.resetGrind(); return }
    const q = this.grindInput
    q.x = p.x; q.y = p.y + REY_BOARD_Y; q.z = p.z
    q.vx = v.x; q.vy = v.y; q.vz = v.z
    q.mass = mass; q.gravity = gravity; q.dt = dt
    q.jump = jump
    // Steering leans him across the rail. The edge key turns the board across it.
    q.steer = this.input.x
    q.stance = this.input.w
    q.brake = this.input.y < -0.25
    q.difficulty = reyRailBalance.value
    const step = stepGrind(this.grind, rails, q)
    if (!step.active) {
      // An ollie leaves on the first tick, with a sideways kick if he is steering. Tipping
      // past the end of the balance steps him off that side with a small hop of the board.
      if (step.hopped || step.carve) {
        // Sideways means across the travel, whichever way the board itself is turned.
        const known = this.grindTx !== 0 || this.grindTz !== 0
        const tx = known ? this.grindTx : fx, tz = known ? this.grindTz : fz
        const kick = step.carve * mass * 2.6
        this.tmpImpulse.x = -tz * kick
        this.tmpImpulse.z = tx * kick
        this.tmpImpulse.y = step.hopped ? mass * Math.max(0, reyHoverOllie.value - Math.max(0, v.y))
          : step.fell ? mass * Math.max(0, 2.2 - Math.max(0, v.y)) : 0
        this.writer.applyImpulse(this.tmpImpulse, true)
        if (step.hopped) {
          this.jumps++
          this.jumpCooldown = 0.34
          this.crouchPulse = 0.85
          this.ollie.cooldown = 0.34
        }
      }
      this.grindTx = this.grindTz = 0
      this.railLean = this.railSlide = 0
      return
    }
    this.grindPoint.set(step.x, step.y, step.z)
    this.grindTx = step.tx
    this.grindTz = step.tz
    this.railLean = step.balance
    this.railSlide = step.slide
    this.tmpImpulse.x = step.ix
    this.tmpImpulse.y = step.iy
    this.tmpImpulse.z = step.iz
    this.writer.applyImpulse(this.tmpImpulse, true)

    // Follow the bend through the board's normal yaw torque. A rider entering backwards keeps
    // riding switch without being spun through half a turn. In a boardslide the board sits
    // across the rail instead, on whichever side it is already turned toward.
    const phi = Math.atan2(fz * step.tx - fx * step.tz, fx * step.tx + fz * step.tz)
    const across = step.slide * Math.PI * 0.5
    let error = wrapAngle(phi - across)
    let d = wrapAngle(phi + across)
    if (Math.abs(d) < Math.abs(error)) error = d
    d = wrapAngle(phi - Math.PI + across)
    if (Math.abs(d) < Math.abs(error)) error = d
    d = wrapAngle(phi + Math.PI - across)
    if (Math.abs(d) < Math.abs(error)) error = d
    const limit = 2.4 * (1 + 1.5 * step.slide)
    const yaw = Math.max(-limit, Math.min(limit, error * 9))
    this.grindTurn = -yaw * 0.4
    // The lean shows in the body: the board rolls toward the side he is tipping to.
    this.applyHoverboardMaglevAttitude(gravity, yaw, 0, 0, 0, this.grindTurn + step.balance * 0.9, 0, 0, 0, 1, 0, w)
  }

  /** Four independent deck contacts distribute lift across crests, shorelines and rails. */
  private applyBoardSupport(
    dt: number, mass: number, gravity: number,
    p: { x: number; y: number; z: number }, v: { x: number; y: number; z: number },
    w: { x: number; y: number; z: number }, wakeHeight: number,
  ): number {
    if (this.tmpUp.y < 0.25) return 0
    let supportCount = 0, ix = 0, iy = 0, iz = 0
    const torque = this.supportTorque.set(0, 0, 0)
    const rideHeight = reyHoverHeight.value
    const padMass = mass / REY_BOARD_SUPPORTS.length
    for (const [x, z] of REY_BOARD_SUPPORTS) {
      const offset = this.supportOffset.set(x, REY_BOARD_Y, z).applyQuaternion(this.tmpQuat)
      const surface = this.sampleGround(p.x + offset.x, p.y, p.z + offset.z, 4)
      const clearance = p.y + offset.y - surface.surfaceY - (surface.isLiquid ? wakeHeight : 0)
      const gap = clearance * surface.ny
      if (gap > rideHeight + 0.85) continue
      const vx = v.x + w.y * offset.z - w.z * offset.y
      const vy = v.y + w.z * offset.x - w.x * offset.z - surface.surfaceVy
      const vz = v.z + w.x * offset.y - w.y * offset.x
      const vn = vx * surface.nx + vy * surface.ny + vz * surface.nz
      if (gap <= rideHeight + 0.55 && vy < 6.5) supportCount++
      const accel = gravity * surface.ny + (rideHeight - gap) * 28 - vn * 7.2
      const force = padMass * Math.max(0, Math.min(gravity * (surface.isLiquid ? 2.8 : 3.8), accel))
      const fx = surface.nx * force, fy = surface.ny * force, fz = surface.nz * force
      ix += fx; iy += fy; iz += fz
      // Use the horizontal arm for load transfer. Attitude control handles the chassis lever.
      torque.x -= offset.z * fy
      torque.z += offset.x * fy
    }
    this.tmpImpulse.x = ix * dt
    this.tmpImpulse.y = iy * dt
    this.tmpImpulse.z = iz * dt
    if (iy > 0) {
      this.writer.applyImpulse(this.tmpImpulse, true)
      this.writer.addTorque(torque.multiplyScalar(0.45), true)
    }
    return supportCount
  }

  private stepHoverboard(
    dt: number, m: number, g: number,
    fx: number, fz: number, rx: number, rz: number,
    v: { x: number; y: number; z: number },
    w: { x: number; y: number; z: number },
    forwardVel: number, lateralVel: number,
    clearance: number, isLiquid: boolean,
    surfNx: number, surfNy: number, surfNz: number, surfVy: number,
    wakeRamp: number, jumpPressed: boolean, jumpHeld: boolean,
  ): void {
    const steer = this.input.x
    const pitchIn = this.input.y
    const edgeCut = this.input.w
    const horizSpeed = Math.hypot(v.x, v.z)

    // Wakeboarding mode when towed by a moving vehicle (e.g. Hovercraft!):
    if (this.isWakeboarding && !this.groundedNow) {
      // Let the ordinary board air controls below handle spins and flips.
      // A held tow ollie must not queue a second jump on touchdown.
      resetOllie(this.ollie)
      jumpHeld = false
      if (isLiquid && this.tmpUp.y > .4 && v.y < surfVy - 2) {
        const sink = surfVy - v.y
        const gap = Math.max(.2, clearance - reyHoverHeight.value)
        const brake = (sink * sink - 4) / (2 * gap)
        if (gap < 4 && brake > g) {
          this.tmpImpulse.x = this.tmpImpulse.z = 0
          this.tmpImpulse.y = m * Math.min(6 * g, brake + g) * dt
          this.writer.applyImpulse(this.tmpImpulse, true)
        }
      }
    }
    if (this.isWakeboarding && this.groundedNow) {
      // The tow line has its own instant ollie. Keep the charged one from firing on release.
      resetOllie(this.ollie)
      resetPump(this.pump)
      this.trick.step(dt, false, 0)
      this.slide = 0
      const carve = computeWakeboardCarve(
        steer + edgeCut * 0.5,
        horizSpeed,
        lateralVel,
        reyWakeCarve.value,
        reyWakeDamping.value,
      )
      if (reyMaglevFeel.value > 0) {
        const wakeTurn = Math.max(-1.6, Math.min(1.6, (steer + edgeCut * 0.5) * Math.min(1.25, 0.45 + horizSpeed * 0.05)))
        const towSurge = Math.max(0, Math.min(1, this.towPull / (m * g * 1.5)))
        this.applyHoverboardMaglevAttitude(
          g, carve.yawRate, towSurge, this.input.brakes ? 1 : 0, Math.min(1, horizSpeed / 24),
          wakeTurn, edgeCut, m * carve.lateralAccel, surfNx, surfNy, surfNz, w,
        )
      } else {
        this.bankRad += (carve.bankRad - this.bankRad) * (1 - Math.exp(-10 * dt))
        this.pitchRad *= Math.exp(-10 * dt)
        this.stabilizeUpright(dt, carve.yawRate, 13, surfNx, surfNy, surfNz, this.bankRad)
      }

      this.tmpImpulse.x = m * (rx * carve.lateralAccel + this.wakeEdge.dragX) * dt
      this.tmpImpulse.y = 0
      this.tmpImpulse.z = m * (rz * carve.lateralAccel + this.wakeEdge.dragZ) * dt
      this.writer.applyImpulse(this.tmpImpulse, true)

      if ((jumpPressed || this.wakeEdge.pop > 0) && this.jumpCooldown <= 0) {
        const manual = jumpPressed ? reyHoverOllie.value * (1 + wakeRamp * .35 * reyWakeRampBoost.value) : 0
        const pop = Math.max(manual, this.wakeEdge.pop)
        this.tmpImpulse.x = 0
        this.tmpImpulse.y = m * Math.max(0, pop - Math.max(0, v.y))
        this.tmpImpulse.z = 0
        this.writer.applyImpulse(this.tmpImpulse, true)
        if (this.tmpImpulse.y > 0) this.jumps++
        this.jumpCooldown = 0.34
        this.crouchPulse = 0.85
      }
      return
    }

    // Hold jump to crouch and charge, release to pop (#1753). A jump tapped just before a
    // touchdown waits for it, except straight after the glider, whose key it shares.
    if (this.gliderRecent > 0) this.ollie.buffer = 0
    // Braking through a slide with the crouch held is a slide, not a jump being charged: the
    // press is spent on it and letting go keeps the board on the ground. A crouch through a
    // hard turn without the brake still winds a spin and pops.
    if (this.ollie.charging && this.groundedNow && this.slide > 0.5 && pitchIn < -0.25) spendOllie(this.ollie)
    const pop = stepOllie(this.ollie, jumpHeld, this.groundedNow, steer, pitchIn, reyOllieCharge.value, dt)
    // A spent press still holds him low on the board.
    const crouching = this.ollie.charging || (this.ollie.spent && jumpHeld)
    let lip = 0

    // Free riding: slopes, the push, pumping, carving, the ollie and air stunts.
    if (this.groundedNow) {
      this.trick.step(dt, false, 0)
      this.airTuckWeight *= Math.exp(-14 * dt)
      // Legacy mode uses steering alone. Q/E is a physical edge load in maglev mode.
      const edge = Math.max(-1, Math.min(1, steer + (reyMaglevFeel.value > 0 ? edgeCut * 0.45 : 0)))
      // Braking or crouching through a hard turn breaks the edge loose into a power slide.
      const wantSlide = horizSpeed > 4 && Math.abs(edge) > 0.35 && (pitchIn < -0.25 || crouching)
      this.slide += (Number(wantSlide) - this.slide) * (1 - Math.exp(-(wantSlide ? 9 : 6) * dt))
      if (this.slide < 0.003) this.slide = 0
      const loose = Math.max(this.slide, this.wobble * 0.6)
      // The tail steps out, so a sliding board turns faster than a carving one.
      const yawGain = 1 + 0.6 * this.slide
      const yawLimit = Math.min(2.4, 1.65 * g / Math.max(1, horizSpeed)) * yawGain
      const carveRate = -edge * Math.min(yawLimit, reyHoverCarve.value * (1.25 + horizSpeed * 0.04) * yawGain)
      // Blend toward wave-face normal on liquid so Rey tilts naturally into steep wave walls while carving.
      let baseNx = 0, baseNy = 1, baseNz = 0
      if (isLiquid && surfNy < 0.999) {
        const blend = 0.85
        baseNx = surfNx * blend
        baseNy = 1 - blend + surfNy * blend
        baseNz = surfNz * blend
        const bl = Math.hypot(baseNx, baseNy, baseNz) || 1
        baseNx /= bl; baseNy /= bl; baseNz /= bl
      } else if (surfNy < 0.999) {
        baseNx = surfNx; baseNy = surfNy; baseNz = surfNz
      }

      // The edge turns the velocity toward the board and hands most of the energy back, so a
      // carve keeps its speed. Pulling back brakes. A crouch tucks under the air.
      const carve = carveAccel(forwardVel, lateralVel, edge, loose, reyHoverSideGrip.value, reyCarveKeep.value, g, dt, this.carve)
      const brakeDrag = pitchIn < -0.1 ? -pitchIn * 1.8 : 0
      const drag = reyHoverDrag.value * (crouching ? 0.8 : 1) + brakeDrag
      // On water: paddle-in stroke accelerates up to ~10.8 m/s to catch moving waves solo.
      let drive = 0
      if (isLiquid && Math.abs(pitchIn) > 0.1) {
        if (pitchIn > 0.1) {
          const maxPaddle = 10.8
          const share = Math.max(0, 1 - Math.max(0, forwardVel) / maxPaddle)
          drive = pitchIn * 11.5 * share
        } else if (horizSpeed < 3.6) {
          drive = pitchIn * 5.2
        }
      }
      // On dry ground: a rhythmic push up to cruising speed. Standing only: a crouch is a tuck.
      const pushing = !isLiquid && !crouching && pitchIn > 0.1
      drive += stepPush(this.push, pushing ? pitchIn : 0, forwardVel, reyPushSpeed.value, reyPushAccel.value, dt)
      // Rise per metre along the travel, and the pump a crouch draws from a dip.
      let slopeAlong = 0, pumpAccel = 0
      if (!isLiquid && horizSpeed > 1 && surfNy > 0.2) {
        slopeAlong = -(surfNx * v.x + surfNz * v.z) / (horizSpeed * surfNy)
        pumpAccel = stepPump(this.pump, slopeAlong, horizSpeed, crouching ? 1 : 0, reyPumpGain.value, dt) / horizSpeed
        lip = lipBoost(slopeAlong, this.pump.rate, horizSpeed)
      } else resetPump(this.pump)

      if (reyMaglevFeel.value > 0) {
        // A crooked landing rocks the deck for a moment.
        if (this.wobble > 0) this.wobbleClock += dt
        const rock = this.wobble * 0.8 * Math.sin(this.wobbleClock * 14)
        const turnRoll = edge * Math.min(1.25, 0.35 + horizSpeed * 0.06) + rock
        const throttleDemand = crouching ? 0 : Math.max(0, pitchIn)
        const brakingDemand = pitchIn < -0.1 ? -pitchIn * 0.6 : 0
        this.applyHoverboardMaglevAttitude(
          g, carveRate, throttleDemand, brakingDemand, Math.min(1, horizSpeed / 22),
          turnRoll, edgeCut, m * carve.lateral, baseNx, baseNy, baseNz, w,
        )
      } else {
        const wantBank = Math.max(-0.52, Math.min(0.52, edge * 0.42 * Math.min(1, 0.25 + horizSpeed * 0.06)))
        this.bankRad += (wantBank - this.bankRad) * (1 - Math.exp(-9 * dt))
        this.pitchRad *= Math.exp(-9 * dt)
        this.stabilizeUpright(dt, carveRate, 12, baseNx, baseNy, baseNz, this.bankRad)
      }

      const along = drive - forwardVel * drag + carve.forward
      this.tmpImpulse.x = m * (fx * along + rx * carve.lateral + v.x * pumpAccel) * dt
      this.tmpImpulse.y = 0
      this.tmpImpulse.z = m * (fz * along + rz * carve.lateral + v.z * pumpAccel) * dt
      this.writer.applyImpulse(this.tmpImpulse, true)
    } else {
      resetPump(this.pump)
      this.push.pulse *= Math.exp(-10 * dt)
      this.slide *= Math.exp(-8 * dt)
      // Air stunts: A/D spins, W/S flips, and Q/E reaches down for a grab that tucks the spin.
      const spinRad = (reyHoverAirSpin.value * Math.PI) / 180
      this.trick.step(dt, Math.abs(edgeCut) > 0.3 && this.airTime > 0.12, edgeCut)
      const tuck = 1 + (GRAB_SPIN_BOOST - 1) * this.trick.weight
      const flipArmed = airThrottleArmed(this.boardArming, pitchIn)
      const spinInput = Math.max(Math.abs(steer), flipArmed ? Math.abs(pitchIn) : 0)
      // Square the deck to the ground over the last moments, for a rider who has let go of the
      // spin. One who holds it lands as he is and the landing is judged.
      const sinking = v.y - surfVy
      // The surface he will meet, and how far the deck is from lying on it. From any attitude,
      // upside down included, the levelling starts early enough to turn that far (the owner,
      // 31 December 2026: "some kind of leveling system so he automatically levels ... before he
      // intersects the terrain"). A rider who holds the spin still comes down as he is.
      const slope = isLiquid || surfNy > 0.5
      const wantX = slope ? surfNx : 0, wantY = slope ? surfNy : 1, wantZ = slope ? surfNz : 0
      const up = this.tmpUp
      const tilt = Math.acos(Math.max(-1, Math.min(1, up.x * wantX + up.y * wantY + up.z * wantZ)))
      const impact = timeToImpact(clearance - reyHoverHeight.value, sinking, g)
      const assist = sinking < -0.5 ? levelAssist(impact, spinInput, tilt) : 0
      this.airTuckWeight += (airTuck(Math.hypot(w.x, w.y, w.z), spinRad, this.trick.weight, sinking < 0 ? impact : Infinity) - this.airTuckWeight) * (1 - Math.exp(-12 * dt))
      if (assist > 0.02) {
        this.levelToward(dt, assist, wantX, wantY, wantZ, -steer * 1.8, w)
      } else {
        // Pitch about the board's right axis, whichever way the rider is facing.
        const pitch = flipArmed ? -pitchIn * spinRad * 0.8 * tuck : 0
        const right = this.tmpRight, fwd = this.tmpFwd
        const ty = -steer * spinRad * 0.9 * tuck
        // The grab tweaks the deck a little toward the reaching hand. Held with the steer it
        // rolls the board about its own length as well: a corkscrew.
        const roll = -edgeCut * spinRad * (0.12 + CORKSCREW_SHARE * Math.abs(steer) * this.trick.weight)
        const mix = 1 - Math.exp(-AIR_SPIN_RESPONSE * dt)
        this.tmpAng.x = w.x + (right.x * pitch + fwd.x * roll - w.x) * mix
        this.tmpAng.y = w.y + (right.y * pitch + fwd.y * roll + ty - w.y) * mix
        this.tmpAng.z = w.z + (right.z * pitch + fwd.z * roll - w.z) * mix
        this.writer.setAngvel(this.tmpAng, true)
      }
      this.bankRad *= Math.exp(-4 * dt)
      this.pitchRad *= Math.exp(-4 * dt)
    }

    if (pop.fire) this.popOllie(m, v, w, pop, lip, isLiquid, surfNx, surfNy, surfNz, surfVy)
  }

  /**
   * Fire the ollie (#1753): a pop scaled by the charge, a boost from the lip it leaves, and the
   * spin or flip wound up during the crouch, handed over at once so the trick starts with the jump.
   */
  private popOllie(
    m: number, v: { x: number; y: number; z: number }, w: { x: number; y: number; z: number },
    pop: OllieOut, lip: number, isLiquid: boolean,
    surfNx: number, surfNy: number, surfNz: number, surfVy: number,
  ): void {
    const grounded = this.groundedNow
    const wave = grounded && isLiquid ? Math.min(4.5, Math.max(0, surfVy) * 1.1 + Math.max(0, 1 - surfNy) * 14) : 0
    const rise = Math.max(0, surfVy)
    // Off a lip he may already be falling. Make up a little of that so the pop still reads.
    const carried = Math.max(-3, v.y - rise)
    const kick = Math.max(0, olliePop(reyHoverOllie.value, pop.power) + (grounded ? Math.max(lip, wave) : 0) - carried)
    this.tmpImpulse.x = grounded ? m * surfNx * kick * 0.4 : 0
    this.tmpImpulse.y = m * kick
    this.tmpImpulse.z = grounded ? m * surfNz * kick * 0.4 : 0
    this.writer.applyImpulse(this.tmpImpulse, true)
    if (kick > 0) this.jumps++
    this.jumpCooldown = 0.34
    this.crouchPulse = 0.85
    this.push.phase = 0
    if (Math.abs(pop.yaw) > 0.1 || Math.abs(pop.flip) > 0.1) {
      const spinRad = (reyHoverAirSpin.value * Math.PI) / 180
      const yaw = -pop.yaw * spinRad * 0.85
      const flip = -pop.flip * spinRad * 0.65
      const up = this.tmpUp, right = this.tmpRight
      this.tmpAng.x = w.x + up.x * yaw + right.x * flip
      this.tmpAng.y = w.y + up.y * yaw + right.y * flip
      this.tmpAng.z = w.z + up.z * yaw + right.z * flip
      this.writer.setAngvel(this.tmpAng, true)
      // A flip wound up on purpose is armed for this flight (#1361 guards only a carried stroke).
      if (Math.abs(pop.flip) > 0.1) this.boardArming.forwardArmed = this.boardArming.reverseArmed = true
    }
  }

  /**
   * Expressive speeder-bike hoverboard attitude driven by Stage 3's shared ChassisStability primitives
   * (`maglevPadBias` + `maglevRollTorque`): physical surface-normal restoring torque plus differential
   * pad pitch/roll bias and off-CoM carving/edge-cut roll torque with a progressive bank soft-stop.
   */
  private applyHoverboardMaglevAttitude(
    g: number, targetYawRate: number,
    throttle: number, braking: number, speedShare: number,
    turnRoll: number, edgeCut: number, lateralGripForce: number,
    baseNx: number, baseNy: number, baseNz: number,
    w: { x: number; y: number; z: number },
  ): void {
    const up = this.tmpUp, right = this.tmpRight, fwd = this.tmpFwd
    const gScale = Math.max(0.12, g / 9.81)
    let upH = 1
    if (up.y <= 0.6) upH = 0
    else if (up.y < 0.85) { const u = (up.y - 0.6) * 4; upH = u * u * (3 - 2 * u) }
    const feel = Math.max(0, reyMaglevFeel.value) * upH

    const rn = right.x * baseNx + right.y * baseNy + right.z * baseNz
    const fn = fwd.x * baseNx + fwd.y * baseNy + fwd.z * baseNz
    const bankRad = -Math.asin(rn < -1 ? -1 : rn > 1 ? 1 : rn)
    const pitchRad = Math.asin(fn < -1 ? -1 : fn > 1 ? 1 : fn)
    this.bankRad = bankRad
    this.pitchRad = pitchRad

    const pitchRate = w.x * right.x + w.y * right.y + w.z * right.z
    const rollRate = w.x * fwd.x + w.y * fwd.y + w.z * fwd.z
    const yawRateNow = w.x * up.x + w.y * up.y + w.z * up.z

    REY_PAD_BIAS_IN.throttle = throttle
    REY_PAD_BIAS_IN.braking = braking
    REY_PAD_BIAS_IN.speedShare = speedShare
    REY_PAD_BIAS_IN.turnRoll = turnRoll
    REY_PAD_BIAS_IN.strafeRight = edgeCut
    REY_PAD_BIAS_IN.strafeFwd = 0
    REY_PAD_BIAS_IN.feel = feel
    const padBias = maglevPadBias(REY_PAD_BIAS_IN, REY_SPEEDER_MAGLEV, REY_PAD_BIAS_OUT)

    REY_ROLL_IN.turnRoll = turnRoll
    REY_ROLL_IN.turnEnabled = 1
    REY_ROLL_IN.strafeRight = edgeCut
    REY_ROLL_IN.lateralGripForce = lateralGripForce
    REY_ROLL_IN.strafeForce = 0
    REY_ROLL_IN.bankRad = bankRad
    REY_ROLL_IN.rollRate = rollRate
    REY_ROLL_IN.rollInertia = REY_INERTIA_Z
    REY_ROLL_IN.authority = upH
    REY_ROLL_IN.gravityScale = gScale
    REY_ROLL_IN.driveScale = 1
    REY_ROLL_IN.feel = feel
    const rollDriveT = maglevRollTorque(REY_ROLL_IN, REY_SPEEDER_MAGLEV)

    // Surface-normal restoring spring + critical angular damping in body axes.
    const cx = up.y * baseNz - up.z * baseNy
    const cy = up.z * baseNx - up.x * baseNz
    const cz = up.x * baseNy - up.y * baseNx
    const rightPitchErr = cx * right.x + cy * right.y + cz * right.z
    const rightRollErr = cx * fwd.x + cy * fwd.y + cz * fwd.z

    const dampScale = feel > 0 ? Math.max(0.75, 1 - 0.15 * Math.min(1, feel)) : 1
    const pitchT = (rightPitchErr * REY_RIGHTING_K * gScale - pitchRate * REY_RIGHTING_D * dampScale + padBias.pitchBias * REY_PITCH_ACCEL * gScale) * REY_INERTIA_X
    const rollT = (rightRollErr * REY_RIGHTING_K * gScale - rollRate * REY_RIGHTING_D * dampScale + padBias.rollBias * REY_PAD_ROLL_ACCEL * gScale) * REY_INERTIA_Z + rollDriveT
    const yawT = (targetYawRate - yawRateNow) * REY_YAW_GAIN * REY_INERTIA_Y

    this.tmpTorque.x = right.x * pitchT + fwd.x * rollT + up.x * yawT
    this.tmpTorque.y = right.y * pitchT + fwd.y * rollT + up.y * yawT
    this.tmpTorque.z = right.z * pitchT + fwd.z * rollT + up.z * yawT
    this.writer.addTorque(this.tmpTorque, true)
  }

  /** Keep Rey upright on foot, squared up before landing, or at legacy scripted bank when rey.maglevFeel is 0. */
  /**
   * Turn the deck onto the surface `(nx, ny, nz)` by the shortest way, at up to `LEVEL_RATE`,
   * from any attitude. An angular velocity only: the body is never placed (root rule 3).
   */
  private levelToward(
    dt: number, assist: number, nx: number, ny: number, nz: number, yawRate: number,
    w: { x: number; y: number; z: number },
  ): void {
    const up = this.tmpUp
    let ax = up.y * nz - up.z * ny, ay = up.z * nx - up.x * nz, az = up.x * ny - up.y * nx
    let s = Math.hypot(ax, ay, az)
    const c = up.x * nx + up.y * ny + up.z * nz
    // Exactly upside down there is no shortest way: come round nose first.
    if (s < 1e-3) { ax = this.tmpRight.x; ay = this.tmpRight.y; az = this.tmpRight.z; s = Math.hypot(ax, ay, az) || 1 }
    const rate = Math.min(LEVEL_RATE, Math.atan2(s, c) * 10) / s
    const k = 1 - Math.exp(-14 * Math.max(0, Math.min(1, assist)) * dt)
    this.tmpAng.x = w.x + (ax * rate + nx * yawRate - w.x) * k
    this.tmpAng.y = w.y + (ay * rate + ny * yawRate - w.y) * k
    this.tmpAng.z = w.z + (az * rate + nz * yawRate - w.z) * k
    if (Number.isFinite(this.tmpAng.x + this.tmpAng.y + this.tmpAng.z)) this.writer.setAngvel(this.tmpAng, true)
  }

  private stabilizeUpright(
    dt: number, targetYawRate: number, stiffness: number,
    baseNx = 0, baseNy = 1, baseNz = 0, targetBank = 0, yawGain = 10,
  ): void {
    const w = this.body.angvel()
    const up = this.tmpUp
    let wantUpX = baseNx, wantUpY = baseNy, wantUpZ = baseNz
    if (targetBank !== 0) {
      const cb = Math.cos(targetBank), sb = Math.sin(targetBank)
      wantUpX = baseNx * cb + sb * this.tmpRight.x
      wantUpY = baseNy * cb
      wantUpZ = baseNz * cb + sb * this.tmpRight.z
      const len = Math.hypot(wantUpX, wantUpY, wantUpZ)
      if (len > 1e-4) { wantUpX /= len; wantUpY /= len; wantUpZ /= len }
    }
    // Cross(currentUp, wantUp) gives axis-angle correction toward desired upright normal.
    const cx = up.y * wantUpZ - up.z * wantUpY
    const cy = up.z * wantUpX - up.x * wantUpZ
    const cz = up.x * wantUpY - up.y * wantUpX

    const blend = Math.min(1, stiffness * dt)
    this.tmpAng.x = w.x * (1 - blend * 0.7) + cx * stiffness * 0.85
    this.tmpAng.y = w.y + (targetYawRate - w.y) * Math.min(1, yawGain * dt) + cy * stiffness * 0.25
    this.tmpAng.z = w.z * (1 - blend * 0.7) + cz * stiffness * 0.85
    this.writer.setAngvel(this.tmpAng, true)
  }

  /**
   * Run Rey's velocity-scaled Dune Personal Energy Shield against:
   *   (a) High-speed cliff/wall approaches (3D Rapier raycast along velocity -> bright glowing shield edge!)
   *   (b) Speeding nearby vehicles (smooth separation & deflection before anything hits Rey!)
   */
  private stepDuneShield(
    dt: number, m: number,
    p: { x: number; y: number; z: number },
    v: { x: number; y: number; z: number },
  ): void {
    const sp = this.shieldParams()
    const r = this.body.rotation()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.shieldReachVisual = Math.max(1, this.shieldReachVisual - dt * 2.5)

    // (a) High-speed cliff/wall collision check along horizontal velocity vector.
    const hSpeed = Math.hypot(v.x, v.z)
    const wallReach = shieldReachForSpeed(hSpeed, sp.baseRange, sp.velGain, sp.threshold)
    if (wallReach > 0 && hSpeed > 1e-3) {
      const dx = v.x / hSpeed, dz = v.z / hSpeed
      this.rayOrigin.x = p.x; this.rayOrigin.y = p.y + 0.12; this.rayOrigin.z = p.z
      this.rayDir.x = dx; this.rayDir.y = 0; this.rayDir.z = dz
      const hit = this.ray.cast(this.game.world, this.rayOrigin, this.rayDir, wallReach + CAPSULE_RADIUS, true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, WALKER_WALL_GROUPS, this.body, 0)
      // Only treat steep walls/cliffs (normal.y < 0.55) as wall-shield contacts so normal hills ride freely.
      if (hit && hit.normal.y < 0.55) {
        const dist = hit.timeOfImpact
        const hx = p.x + dx * dist, hy = p.y + 0.12, hz = p.z + dz * dist
        // Wall has zero velocity; relative velocity of wall w.r.t. Rey is (-v.x, -v.y, -v.z).
        const resp = evaluateShieldIntercept(
          hx - p.x, hy - p.y, hz - p.z,
          -v.x, -v.y, -v.z,
          CAPSULE_RADIUS,
          sp,
        )
        if (resp.active) {
          // Cushion & slide smoothly along the wall normal: glowing energy edge pressed against rock!
          const push = Math.min(hSpeed * 1.15, resp.deflectSpeed) * Math.min(1, dt * 14)
          this.tmpVel.x = v.x + hit.normal.x * push
          this.tmpVel.y = v.y
          this.tmpVel.z = v.z + hit.normal.z * push
          this.writer.setLinvel(this.tmpVel, true)
          this.shieldVisual.pulse(-hit.normal.x, -hit.normal.y, -hit.normal.z, Math.max(0.45, resp.penetration), this.tmpQuat, true)
          this.shieldReachVisual = Math.max(this.shieldReachVisual, resp.reach)
        }
      }
    }

    // (b) Speeding nearby vehicles in this same physics world (deflects both away gently before contact; zero violence!).
    const wrapSize = this.terrain.wrapSize ?? 0
    for (const other of activeVehicles) {
      if (other === this || other.object.parent !== this.object.parent || !other.body.isValid() || !other.body.isEnabled()) continue
      const op = other.body.translation()
      const ov = other.body.linvel()
      const rx = wrapSize > 0 ? wrapDelta(p.x, op.x, wrapSize) : op.x - p.x
      const ry = op.y - p.y
      const rz = wrapSize > 0 ? wrapDelta(p.z, op.z, wrapSize) : op.z - p.z
      if (!Number.isFinite(rx + ry + rz) || !Number.isFinite(ov.x + ov.y + ov.z)) continue
      if (rx * rx + ry * ry + rz * rz > 160) continue
      const resp = evaluateShieldIntercept(rx, ry, rz, ov.x - v.x, ov.y - v.y, ov.z - v.z, 1.85, sp)
      if (!resp.active) continue

      const sep = resp.deflectSpeed * Math.min(1, dt * 10)
      if (!Number.isFinite(sep)) continue
      // Push Rey softly away along -n (inertial mass stabilizer cancels local G-spike).
      this.tmpImpulse.x = -resp.nx * m * sep * 0.45
      this.tmpImpulse.y = Math.max(0, m * sep * 0.18)
      this.tmpImpulse.z = -resp.nz * m * sep * 0.45
      this.writer.applyImpulse(this.tmpImpulse, true)

      // Deflect the approaching vehicle cleanly outward if simulated locally.
      if (!other.body.isKinematic()) {
        const rawMass = other.body.mass()
        const om = Number.isFinite(rawMass) && rawMass > 0 ? rawMass : 30
        this.tmpImpulse.x = resp.nx * om * sep * 0.65
        this.tmpImpulse.y = Math.max(0, om * sep * 0.14)
        this.tmpImpulse.z = resp.nz * om * sep * 0.65
        if (Number.isFinite(this.tmpImpulse.x + this.tmpImpulse.y + this.tmpImpulse.z)) {
          other.body.applyImpulse(this.tmpImpulse, true)
        }
      }

      this.shieldVisual.pulse(resp.nx, resp.ny, resp.nz, Math.max(0.6, resp.penetration), this.tmpQuat, false)
      this.shieldReachVisual = Math.max(this.shieldReachVisual, resp.reach)
    }
  }

  /** A remote copy is gliding when its rider holds jump while sinking well clear of the surface. */
  private remoteGliding(x: number, y: number, z: number, vy: number): boolean {
    if (this.towTimer > 0 && this.towIsVehicle) return false
    if (!(this.input.brakes || this.input.z > 0.25) || !(vy < -0.4)) return false
    const ground = this.terrain.heightAt?.(x, z) ?? 0
    const liquid = this.terrain.liquidHeightAt?.(x, z, y) ?? -Infinity
    const surface = Math.max(Number.isFinite(ground) ? ground : 0, Number.isFinite(liquid) ? liquid : -Infinity)
    return y - REY_REST_HEIGHT - surface > 1.6
  }

  /**
   * Populate `getWaterWheels()` generically per AGENTS.md (#498):
   *   - On hoverboard: nose & tail carving contact pads ride the waterline -> crisp rooster-tail spray & wakes!
   *   - On foot: left & right boots splash naturally when wading or running across shallows!
   */
  private updateWaterWheelContract(horizSpeed: number): void {
    if (this.boardActive) {
      // Seat the hoverboard's maglev waterline contact at the surface underneath the deck
      // so carving across water throws crisp generic V-wakes and rooster-tail spray (#498, #459).
      const contactY = REY_BOARD_Y - reyHoverHeight.value + 0.16
      this.waterWheels[0].x = -REY_BOARD_PAD_X; this.waterWheels[0].y = contactY; this.waterWheels[0].z = -REY_BOARD_PAD_Z
      this.waterWheels[0].radius = 0.28; this.waterWheels[0].width = 0.52; this.waterWheels[0].rimSpeed = horizSpeed * 1.35
      this.waterWheels[1].x = REY_BOARD_PAD_X; this.waterWheels[1].y = contactY; this.waterWheels[1].z = REY_BOARD_PAD_Z
      this.waterWheels[1].radius = 0.30; this.waterWheels[1].width = 0.56; this.waterWheels[1].rimSpeed = horizSpeed * 1.55
    } else if (this.swimming) {
      // Replace boot contacts with the two paddles. At depth they leave the wave band.
      for (let i = 0; i < 2; i++) {
        const hand = this.waterWheels[i]
        hand.x = i ? .38 : -.38
        hand.y = WATERLINE
        hand.z = -.28
        hand.radius = .14
        hand.width = .12
        hand.rimSpeed = horizSpeed * 1.35
      }
    } else {
      this.waterWheels[0].x = -0.14; this.waterWheels[0].y = -0.74; this.waterWheels[0].z = 0
      this.waterWheels[0].radius = 0.18; this.waterWheels[0].width = 0.18; this.waterWheels[0].rimSpeed = horizSpeed
      this.waterWheels[1].x = 0.14; this.waterWheels[1].y = -0.74; this.waterWheels[1].z = 0
      this.waterWheels[1].radius = 0.18; this.waterWheels[1].width = 0.18; this.waterWheels[1].rimSpeed = horizSpeed
    }
  }

  override update(dt: number, alpha: number): void {
    this.liveDetail = true
    try {
      super.update(dt, alpha)
    } finally {
      this.liveDetail = false
    }
    const v = this.body.linvel()
    const r = this.body.rotation()
    this.tmpQuat.set(r.x, r.y, r.z, r.w)
    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpQuat)
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat)

    const fwdSpd = v.x * this.tmpFwd.x + v.z * this.tmpFwd.z
    const latSpd = v.x * this.tmpRight.x + v.z * this.tmpRight.z
    const horizSpd = Math.hypot(v.x, v.z)

    // The board overhead. A remote copy has only the replicated keys and its own motion to go by.
    const { x, y, z } = this.object.position
    const gliding = !this.zorbed && this.rig.object.parent === this.object
      && (this.isLocal ? this.gliderOpen : this.remoteGliding(x, y, z, v.y))
    const swing = this.gliderPose.step(dt, gliding)
    const overhead = swing * swing * (3 - 2 * swing)
    // Remote Rey copies derive hoverboard state cleanly from replicated `input.special`.
    const pulse = this.isLocal && !gliding && !this.boardActive ? this.ledge.parkour.bootPulse : 0
    for (const plume of this.jets) {
      plume.visible = pulse > .01
      plume.scale.set(pulse, .31 * pulse, pulse)
    }
    const showBoard = !this.zorbed && ((this.isLocal ? this.boardActive : this.input.special || this.maglevFlare > 0.05) || swing > 0.02)
    // Load the knees and counterbalance with the arms via the existing board pose.
    const grinding = showBoard && this.isLocal && this.railGrinding
    this.grindBlend += (Number(grinding) - this.grindBlend) * (1 - Math.exp(-14 * dt))
    const renderedBank = -Math.asin(Math.max(-1, Math.min(1, this.tmpRight.set(1, 0, 0).applyQuaternion(this.object.quaternion).y)))
    // The underside also brightens as the ollie charges.
    const flare = Math.max(this.maglevFlare, this.grindBlend * 0.5, this.ollieCharge * 0.6)
    this.hoverboard.update(dt, showBoard, horizSpd, Math.max(-1, Math.min(1, this.input.x + this.input.w * 0.45)), flare)
    this.shieldVisual.update(dt, this.shieldReachVisual)
    // The Omega transfer advances this same skeleton through its exit steps.
    // Feeding it the stationary physics pose as well would restart each stride.
    if (this.rig.object.parent !== this.object) {
      this.resetMotion = true
      return
    }
    const near = this.hoverboard.detail === 0
    const depth = !showBoard && !this.zorbed && this.terrain.liquidKindAt?.(x, z) !== 'lava'
      ? (this.terrain.liquidHeightAt?.(x, z, y) ?? -Infinity) - y : -Infinity
    const swimming = !showBoard && !this.zorbed && (this.isLocal ? this.swimming : depth > .1)
    const curious = !swimming && (this.isLocal || (near && this.waving && !this.zorbed))
    const attentionLook = curious ? this.reyAttention.update(dt, this, activeVehicles, this.terrain.wrapSize ?? 0, this.resetMotion) : undefined
    if (attentionLook?.greet && this.isLocal && horizSpd < 2) this.greetings++
    const sc = this.social.control
    const look = sc.useLook ? sc.look : attentionLook
    const wing = this.gliderCloth
    wing.deployed = gliding
    wing.swing = overhead
    wing.bankRad = this.isLocal ? this.gliderBank : renderedBank
    wing.pitchRad = this.gliderPitch
    const pose = {
      look,
      camera: this.isLocal ? this.game.camera : undefined,
      wind: this.wind,
      hearth: sc.hearthBlend,
      cushion: this.social.cushion,
      greeting: this.social.mode === 'greet-walk' || this.social.mode === 'greet-face',
      greet: sc.greetWeight,
      socialClock: sc.socialClock,
      climb: this.climbing ? this.ledge : undefined,
      nearWall: this.ledge.nearWall,
      grab: Math.max(this.grab.weight, this.trick.weight),
      tuck: this.boardActive && !this.gliderOpen ? this.airTuckWeight : 0,
      sweep: this.grab.sweep,
      busy: this.zorbed || this.input.brakes || this.input.fire ||
        Math.max(Math.abs(this.input.x), Math.abs(this.input.y), Math.abs(this.input.z), Math.abs(this.input.w)) > .01,
      shield: this.shieldIntensity,
      dt,
      speed: horizSpd,
      forwardSpeed: fwdSpd,
      lateralSpeed: latSpd,
      // Close to a wall the cape is sheltered from the updraft. Keep
      // the hem below the shoulder during a controlled descent.
      verticalSpeed: this.traversal.cliff.mode === 'rappel' ? Math.max(-1.2, v.y) : v.y,
      steer: showBoard ? this.input.x : THREE.MathUtils.clamp(-this.body.angvel().y / 6, -1, 1),
      grounded: this.isLocal
        ? this.groundedNow
        : Math.abs(v.y) < 1.8 && (showBoard || !near || this.footProbe(x, z, y, this.remoteContact)),
      // Overhead, the board leaves the boots and he hangs under it, legs trailing with the speed.
      boardBlend: this.hoverboard.deployed * (1 - overhead),
      bankRad: this.isLocal ? this.bankRad : renderedBank,
      glideBlend: swing * (0.2 + 0.25 * Math.min(1, horizSpd / 20)),
      towed: this.towTimer > 0 || this.traversal.attached,
      towDirection: this.towDir,
      waving: this.waving && !this.zorbed,
      crouch: showBoard
        ? Math.max(this.crouchPulse, this.grindBlend * 0.75, this.ollieCharge * 0.8, this.slide * 0.6, this.push.pulse * 0.3)
        : this.crouchPulse,
      boardActive: showBoard && swing < 0.5,
      // The cape stays on the rider's side of the deck wherever the board is: under the boots
      // on the ride, and overhead as a roof while he hangs from it.
      clothBoard: swing > 0.02 ? this.rig.boardAnchor : undefined,
      glider: swing > 0 ? wing : undefined,
      physicalBank: true,
      // Remote silhouettes do not need collision queries for each boot.
      terrain: near ? this.footProbe : undefined,
      swimming,
      waterDepth: depth,
      diving: this.isLocal ? this.diving : depth > .5,
      reset: this.resetMotion,
      overlay: this.movingExit?.layer ?? this.poseOverlay,
    } satisfies ReyPoseInput
    // Balance into the bend and show the lean across the rail, independently of the steering input.
    if (grinding) pose.steer = Math.max(-1, Math.min(1, this.grindTurn + this.railLean * 0.8))
    // The fingers close as the palms arrive on the rails.
    this.rig.setGrip(this.gliderPose.grip, this.gliderPose.grip)
    this.rig.update(pose)
    // The glow is cast on the surface under the board. Only the near board draws it, and overhead
    // as a wing its underside lights nothing. A rail is too thin to take it: the land below does.
    const glow = near && showBoard && swing < 0.5
    if (glow) {
      const d = this.glowDeck
      // A face well above the land under him, sampled where he still is, is a bridge or a ramp.
      this.glowOnDeck = d.solid && !this.railGrinding && Math.hypot(x - d.x, z - d.z) < 1.5
        && d.y < y && d.y > this.glowLand(d.x, d.z) + 0.3
    }
    this.hoverboard.conformGlow(glow ? this.glowGround : undefined)
    this.ridePosition.position.copy(this.rig.rideEye)
    this.hoverboard.emitter.align(this.hoverboard.object)
    this.resetMotion = false
  }

  protected override onShiftBy(dx: number, dz: number): void {
    if (this.traversal.attached) {
      this.traversal.swing.anchor.x += dx
      this.traversal.swing.anchor.z += dz
    }
    if (this.climbing) { this.ledge.lip.x += dx; this.ledge.lip.z += dz }
    if (this.railGrinding) { this.grindPoint.x += dx; this.grindPoint.z += dz }
    if (this.towTimer > 0) {
      this.towCraftPos.x += dx
      this.towCraftPos.z += dz
    }
    this.social.shiftBy(dx, dz)
    this.onParkedShift?.(dx, dz)
  }

  protected override onTeleportPose(_linvel: THREE.Vector3): void {
    this.traversal.reset()
    this.ledge.reset()
    this.grab.reset()
    this.social.reset()
    this.resetGrind()
    this.grindBlend = 0
    resetAirGyroState(this.boardArming)
    this.resetRideFeel()
    this.gliderPose.reset()
    this.swim.reset()
    this.resetMotion = true
    this.towTimer = 0
  }

  override resetForWorld(): void {
    this.airJumpReady = false
    this.onBoardingReset?.()
    super.resetForWorld()
    this.traversal.reset()
    this.ledge.reset()
    this.grab.reset()
    this.social.reset()
    this.resetGrind()
    this.grindBlend = 0
    resetAirGyroState(this.boardArming)
    this.resetRideFeel()
    this.gliderPose.reset()
    this.swim.reset()
    this.cleanLandings = this.sketchyLandings = 0
    this.resetMotion = true
    this.boardActive = false
    this.autoBoardTimer = 0
    this.waveTimer = 0
    this.waving = false
    this.jumpCooldown = 0
    this.prevJumpHeld = false
    this.groundedNow = false
    this.lastClearance = 0
    this.bankRad = 0
    this.pitchRad = 0
    this.glideBlend = 0
    this.wasGlidingTimer = 0
    this.crouchPulse = 0
    this.maglevFlare = 0
    this.shieldReachVisual = 1
    this.towTimer = 0
    this.towPull = 0
    this.towIsVehicle = false
    this.wingsOpen = false
    this.wheelsGrounded = 0
    this.updateWaterWheelContract(0)
  }

  override dispose(): void {
    this.onBoardingReset?.()
    this.parkedSupport = undefined
    this.onBoardingReset = undefined
    this.onParkedShift = undefined
    this.detachShowroom?.()
    this.detachShowroom = undefined
    this.traversal.reset()
    this.ledge.reset()
    this.grab.reset()
    this.social.reset()
    this.ray.dispose()
    this.detachDetail()
    this.jets[0].geometry.dispose()
    this.bootLight.dispose()
    this.hoverboard.dispose()
    this.shieldVisual.dispose()
    this.rig.dispose()
    super.dispose()
  }
}
