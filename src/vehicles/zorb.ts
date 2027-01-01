/**
 * Zorb mode: the vehicle rides inside a giant force-field ball that rolls, bounces and is pushed
 * around relative to the camera.
 *
 * Port of Mars Explorer (unity3d-marsxplr, Assets/Martian Assets):
 *  - Vehicles/Scripts/Vehicle.js 174-179 (the ball's scale lerps toward its target by
 *    fixedDeltaTime each fixed step), 209-241 (the ORB is a child sphere collider; scale is
 *    ramoSpheres * 15 + camOffset; it is solid only while zorbBall is on; on a toggle the scale
 *    restarts from zero; the vehicle's mass properties are saved and restored around it) and
 *    411-415 (RPC sZ sets zorbBall).
 *  - Vehicles/Scripts/VehicleMe.js 80-87: the camera-relative drive force and roll torque.
 *  - Vehicles/Scripts/RamoSphere.js: shield alpha easing, impact flare, scrolling offset, and the
 *    shield keeping world rotation identity so its pattern does not spin with the ball.
 *  - Vehicles/Materials/ForceField.shader: additive, no depth write, double sided,
 *    surface(uv + offset) * ramp(|dot(view, normal)|) * tint.rgb * tint.a.
 *  - Game/Settings.js 80-83, 733-780 and 1691: the four zorb settings and the ball's physic
 *    material bounciness. Vehicles/Materials/XorbBall.physicmaterial: friction .1 and .1,
 *    bounciness .5 (read with a float scan of the binary asset).
 *
 * Values recovered from the binary ORB.prefab with a float scan: the sphere collider radius is
 * .5 (a Unity unit sphere), so the ball radius is half the scale. RamoSphere.tagColor is
 * (.035, .565, 1, .278) and ramColor (0, 1, 0, .2275). The zorb ball uses ramColor's alpha as
 * its resting brightness; the tint follows the vehicle accent colour instead of fixed green.
 *
 * Deliberate changes:
 *  - The original waited one second (`yield WaitForSeconds(1)`) before building the ball. Here
 *    it starts growing on the fixed step the flag changes.
 *  - Switching off does not drop the vehicle from the middle of the ball (the original turned
 *    the collider into a trigger at once, for its separate tag mode, which this port does not
 *    have). The ball shrinks, ramping up to ZORB_SHRINK_SPEED slower than gravity so the car
 *    keeps resting on it, lowering the car onto its wheels; the
 *    collider goes once it is ZORB_RELEASE_RADIUS across; the visual fades out meanwhile.
 *  - The surface texture (Plasma.png) and ramp (Ramp.png) are generated in the shader.
 *  - The ball is centred ZORB_KEEL above the vehicle's centre of mass, not on its pivot. On the
 *    pivot the buggy's mass, .2 m ahead of it, swung the car about 70 degrees nose down at rest.
 *    A little keel keeps the car hanging upright and swinging like a weighted hamster ball.
 *
 *  - `zorb.morph` 1 to 3 (#226) replace the one-second grow and the 1.4 s shrink with a fast
 *    eased morph over `zorb.morphTime`, the car carried on the ball's base (`carry`), drawn by
 *    the morph shell (the `zorbMorph` mode of `shieldMaterial`). 0 selects the original transition.
 *
 * Frames: Unity is left handed with +Z forward, ours is right handed with -Z forward and a
 * three.js camera looks down its -Z. A Unity camera-local direction (x, y, z) is (x, y, -z) in
 * the three.js camera frame; an axial vector (torque) picks up the extra reflection sign and
 * becomes (-x, -y, z), the same rule as `unityTorque` in core/physics.
 */
import {
  zorbAnchor, zorbCollapseTime, zorbConstantOpening, zorbDeployBounce, zorbGroundExposure, zorbLively, zorbMorph, zorbMorphTime, zorbOpenEase,
  zorbSailTime, zorbWaterPop } from '../../shared/previewParams'
import * as THREE from 'three/webgpu'
import { applyCurve, setCurveOwner, worldCurve } from '../world/curve'
import {
  Fn, If, abs, atan, cos, dot, exp, float, fwidth, inverseSqrt, length, max, mix, mx_noise_vec3, normalView,
  positionLocal, positionViewDirection, positionWorld, round, sin, sqrt, time, uniform, vec2, vec3, clamp } from 'three/tsl'
import { fastFractal3 } from './effects/fastFractal'
import { defineParam } from '../../shared/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, GROUP_VEHICLE, RAPIER, groups } from '../core/physics'
import { RayCaster } from './rayCast'
import type { Game, System } from '../core/Game'
import { coverPose } from '../core/coveredFleet'
import { retire } from '../core/retire'
import { type InputState, KEEP_SPECIAL_ON_EXIT, emptyInput } from '../core/Input'
import type { Terrain } from '../world/Terrain'
import { applyWaterForces, planingFactor, skipFactors, waterSinking } from './buoyancy'
import { type SkipContact, type SkipForce, planingSpeed, skipForce, skipShare, surfaceNormal } from './skip'
import { type LiquidState, lavaCoolingTime, lavaViscosity, liquidKind } from './lava'
import { hotExposureNode } from './skins/hotExposure'
import { luminousEnergyNode } from './effects/energyTint'
import { hexCell } from './skins/showroom'
import { attachWaterHalf, holdWaterHalves, mayHaveWaterSplit, waterHalfWeight } from '../world/water/sideOfSurface'
import { fadeGlowWithWater } from '../world/water/glowSight'
// Half-precision simplex where the GPU has shader-f16, MaterialX noise elsewhere (core/shaderF16.ts).
import { fastNoise3 } from '../core/shaderF16'

// Game/Settings.js 80-83 and 733-780. ramoSpheres defaults to 0 there (shields off) and the
// "RORBs Enabled" toggle sets it to .5; zorb mode is per player here, so .5 is the default.
export const zorbSize = defineParam({ id: 'zorb.size', label: 'Ball size', group: 'Zorb', scope: 'world', default: 0.5, min: 0.001, max: 1, step: 0.001 })
/** 0 disables zorbing, as the "XORBs Available" toggle did (Messaging.js 67). */
export const zorbSpeed = defineParam({ id: 'zorb.speed', label: 'Roll speed (m/s²)', group: 'Zorb', scope: 'world', default: 7, min: 0, max: 14, step: 0.1 })
export const zorbAgility = defineParam({ id: 'zorb.agility', label: 'Sideways agility (m/s²)', group: 'Zorb', scope: 'world', default: 0, min: -7, max: 7, step: 0.1 })
/**
 * Bounciness, 0 to 2: half of it is the ball's restitution, combined with what it hits by the
 * larger of the two (Max). Against the ground (restitution 0) that is exactly what the old 0 to 1
 * slider gave by averaging (b + 0) / 2, so a value saved in a world link behaves as before, and
 * 2 is a perfect bounce. Rebound height goes as the square: the default 1.1 (restitution .55)
 * rebounds to about 30 percent of the drop, the owner's choice after reading 75 percent at 1.75;
 * the old default .5 rebounded to 6 percent.
 * The owner, 16 November 2026: "The zorb should also be substantially bouncier by default."
 */
export const zorbBounce = defineParam({ id: 'zorb.bounce', label: 'Bounciness (2 is a perfect bounce)', group: 'Zorb', scope: 'world', default: 1.1, min: 0, max: 2, step: 0.01 })
/** The ball's restitution for a bounciness slider value (see zorbBounce). */
export const zorbRestitution = (bounce: number): number => Math.min(1, Math.max(0, bounce / 2))
// Not in the original. Space inside the ball: a hop and a pulse of the shield (see `hold`).
/**
 * Height a hop lifts the ball, under any gravity: a velocity change of sqrt(2 g h), so every
 * vehicle mass hops the same and a low-gravity world changes the hang time, not the height.
 * The owner, 16 November 2026: "it needs to actually lift the vehicle more, pop it around."
 */
export const zorbHopHeight = defineParam({ id: 'zorb.hopHeight', label: 'Hop height (m)', group: 'Zorb', scope: 'world', default: 4.5, min: 0, max: 12, step: 0.1 })
export const zorbHopCooldown = defineParam({ id: 'zorb.hopCooldown', label: 'Time between hops (s)', group: 'Zorb', scope: 'world', default: 0.5, min: 0, max: 3, step: 0.05 })
export const zorbAirHops = defineParam({ id: 'zorb.airHops', label: 'Hop in mid-air', group: 'Zorb', scope: 'world', default: false })
/**
 * Skipping on water and lava (not in the original). A fast ball meets a liquid like a skipping
 * stone: the water it shoves aside pushes back, so lift grows with the square of its speed
 * along the surface and with the wetted patch under it (see `skim`). At `zorb.skipSpeed` that
 * lift alone carries the ball's weight with the floating patch wetted; faster, it rides higher
 * on a smaller patch and bounces off; slower, buoyancy takes over and it settles and ploughs.
 * The owner, 17 November 2026: "They slow down a lot in water, even when they should be moving
 * fast enough to skip across the surface with almost no friction."
 * Before these existed there was no skipping: a ball of any speed floated at once, losing
 * about 9 m/s of 20 in its first second to the bulk water drag.
 */
// The zorb's skip is the shared planing contact (skip.ts): its old zorb.skipSpeed, skipAngle,
// skipFriction and skipKeep are the water.skip.* settings now, its planing speed derived from
// the vehicle's weight over the ball's floating patch. Old names still arriving are ignored.
/** Extra shield brightness at the peak of a hop's pulse; it eases back like an impact flare. */
export const zorbPulseBrightness = defineParam({ id: 'zorb.pulseBrightness', label: 'Hop pulse brightness', group: 'Zorb', scope: 'world', default: 0.8, min: 0, max: 3, step: 0.05 })
/** Angular damping while riding inside the ball so every vehicle spins smoothly regardless of hull inertia. */
export const zorbSpinDrag = defineParam({ id: 'zorb.spinDrag', label: 'Spin damping (1/s)', group: 'Zorb', scope: 'world', default: 1.5, min: 0, max: 10, step: 0.1 })
/** Maximum Zorb angular speed (rad/s), matching the UnityBody angular velocity cap. */
export const zorbMaxSpin = defineParam({ id: 'zorb.maxSpin', label: 'Max spin rate (rad/s)', group: 'Zorb', scope: 'world', default: 7, min: 1, max: 30, step: 0.5 })
/**
 * How the ball opens and closes (#226; the owner, 3 December 2026: wings to Zorb and back
 * "should be significantly faster", with an upgraded morph). 0 is the transition as it was:
 * the ball grows on the original one-second lerp and closes over about 1.4 s. 1 to 3 run the
 * fast morph (`zorb.morphTime`) with one of three looks drawn by the morph shell (see
 * `morphMaterial`): 1 meridian fold, 2 lattice bloom, 3 petal unfurl. World scope, because the
 * timing is physics that every client's copy of a ball must agree on.
 */
export { zorbMorph, zorbMorphTime }
/** Names of the `zorb.morph` styles, by value. */
export const ZORB_MORPH_NAMES = ['classic', 'meridian-fold', 'lattice-bloom', 'petal-unfurl'] as const
/** Brightness of the morph shell's light. */
export const zorbMorphGlow = defineParam({ id: 'zorb.morphGlow', label: 'Morph brightness', group: 'Zorb', scope: 'world', default: 1, min: 0, max: 3, step: 0.05 })
/** How fine the morph's pattern is: more ribs, smaller cells, more petals. */
export const zorbMorphDetail = defineParam({ id: 'zorb.morphDetail', label: 'Morph pattern density', group: 'Zorb', scope: 'world', default: 1, min: 0.5, max: 2, step: 0.05 })

/**
 * The springy Zorb's look (`zorb.lively`, #483). Client scope: they change only how this
 * player sees an opening lock, never the ball. Extra morph brightness at the moment the field
 * locks; the seconds that light and the shield's flare take to melt into the resting look; and
 * how far the drawn shell springs past its size, as a fraction of the radius.
 */
export const zorbLockFlash = defineParam({ id: 'zorb.lockFlash', label: 'Springy Zorb lock flash', group: 'Zorb', scope: 'client', default: 0.8, min: 0, max: 3, step: 0.05 })
export const zorbMeltTime = defineParam({ id: 'zorb.meltTime', label: 'Springy Zorb glow fade (s)', group: 'Zorb', scope: 'client', default: 0.3, min: 0.05, max: 1.5, step: 0.01 })
/** Brightness of a closing Zorb's lattice from the driver's seat, as a share of what everyone outside sees (#825). */
export const zorbCloseRide = defineParam({ id: 'zorb.closeRide', label: 'Zorb closing light from the cockpit', group: 'Zorb', scope: 'client', default: 0.35, min: 0, max: 1, step: 0.05 })
export const zorbLockWobble = defineParam({ id: 'zorb.lockWobble', label: 'Springy Zorb lock wobble', group: 'Zorb', scope: 'client', default: 0.035, min: 0, max: 0.12, step: 0.005 })
export { zorbLively, zorbOpenEase, zorbDeployBounce, zorbWaterPop, zorbCollapseTime }

/** XorbBall.physicmaterial dynamic and static friction. */
export const ZORB_FRICTION = 0.1
/** RamoSphere.ramColor alpha from ORB.prefab: the shield's resting brightness. */
export const ZORB_REST_ALPHA = 0.2275
/** Vehicle clearance used when a vehicle declares no `camOffset` (Mira buggy prefab CamOffset 3). */
export const ZORB_DEFAULT_CAM_OFFSET = 3
/** How deep the base of a floating ball sits in water or lava, in metres. */
export const ZORB_FLOAT_DEPTH = 0.4
/** The ball's centre sits this far above the vehicle's centre of mass, in the vehicle frame. */
export const ZORB_KEEL = 0.35
/** Metres per second a switched-off ball shrinks, so the car is set down rather than dropped. */
export const ZORB_SHRINK_SPEED = 4
/** How fast the shrink speeds up. Below g, so the car stays on the ball instead of falling. */
export const ZORB_SHRINK_RAMP = 6
/** Radius below which a shrinking ball is removed: the wheels reach the ground about here. */
export const ZORB_RELEASE_RADIUS = 1
/** Smallest collider radius while growing; Rapier needs a non-degenerate ball. */
const MIN_RADIUS = 0.05
/** Skipping: the dynamic lift stops growing once the patch is this wide (the floating patch). */
const SKIM_DEPTH = ZORB_FLOAT_DEPTH
/** Metres either side of the ball's centre where the liquid's slope is sampled. */
const SKIM_SLOPE_SAMPLE = 0.5
/** A hop counts the ball as on a liquid while its base is within this many metres of the surface. */
const HOP_LIQUID_REACH = 0.5
/** Spin (rad/s) a full hop gives the ball, so the vehicle tumbles inside it. */
const HOP_TUMBLE = 3
/** Seconds a press in the air is remembered: it hops on touching down within this. */
const HOP_BUFFER = 0.25
/** Impact speeds (m/s) between which the ball's bounce eases from none to full (see `sync`). */
const BOUNCE_DEAD = 1
const BOUNCE_FULL = 4
/**
 * Holding brake in the ball damps its bounce to a dull thud: restitution eases to this within
 * about BRAKE_EASE seconds, and back on release. The owner, 16 November 2026: "holding brake,
 * making the Zorb less bouncy is a wonderful idea." Ground anchoring uses the same replicated brake input.
 */
const BRAKE_RESTITUTION = 0.1
const BRAKE_EASE = 0.15
/** A fast morph (zorb.morph 1 to 3) eases out: quick away, slowing into its end, so a car carried on the ball arrives gently. */
export const morphEase = (s: number): number => 1 - (1 - s) * (1 - s)
/**
 * The springy opening (`zorb.lively`): 1 - (1 - s)^k, a burst that slows into its end. k 2 is
 * `morphEase`, k 1 a steady speed. Its inverse is `openEaseInverse`.
 */
export const openEase = (s: number, k: number): number => s > 0 ? s < 1 ? 1 - Math.pow(1 - s, k) : 1 : 0
export const openEaseInverse = (f: number, k: number): number => f > 0 ? f < 1 ? 1 - Math.pow(1 - f, 1 / k) : 1 : 0
/** The springy opening's power, finite and within its slider. */
const easePowerOf = (k: number): number => Number.isFinite(k) ? THREE.MathUtils.clamp(k, 1, 5) : 3
/** A part-way fast morph takes its share of `zorb.morphTime`, never under this fraction of it. */
const MORPH_MIN_SHARE = 0.3
/** A closing ball counts as resting on what is under it within this many metres. */
const CARRY_REST = 0.3
/** Steepest support (its normal's vertical part) the fast morph's carry divides by. */
const CARRY_MIN_UP = 0.5
/** A guarded ball's centre stands at least this far off a rock face in front of it, metres: far more than the engine's rounding, 0.06 mm at 600 m. */
const FACE_MARGIN = 0.02
/** Faces one step's movement may meet, sliding along each in turn, before the ball stays where it is. */
const FACE_ROUNDS = 4
/** Longest movement of one step the face guard sweeps, metres. Anything longer is a teleport or a tile shift. */
const FACE_MAX_STEP = 10
/** Overlap, metres, under which a ball that has opened counts as clear of the rock: the solver's ordinary contact give. */
const FACE_CLEAR = 0.02
/** Seconds an open ball must overlap rock without a break before it eases, or be clear of it before the face guard stands down. */
const FIT_WAIT = 0.5
/** How fast a ball wedged at full size eases to the room there is, and grows back once there is more, m/s of radius. */
const FIT_SPEED = 0.6
/** Room an eased ball must have beyond its size before it grows, metres, so that it never shrinks and grows in turn. */
const FIT_ROOM = 0.1
/** Rock faces count as opposite sides of a ball when they push it more than about 105 degrees apart: the cosine. A wall and the ground are 90. */
const FIT_OPPOSITE = -0.25
/** Steps, metres, in which a gap round a wedged ball is measured. */
const FIT_LOOK = 0.25
/** How far the shield swells at the peak of a hop's pulse, as a fraction of the radius. */
const PULSE_SWELL = 0.12
/** Rate per second the swell eases back. */
const PULSE_EASE = 7

type PulseListener = (ball: ZorbBall | null, centre: THREE.Vector3) => void
const pulseListeners = new Set<PulseListener>()
const pulseCentreScratch = new THREE.Vector3()
/**
 * Called on every hop's pulse, on every client that sees it (the owner, remote copies and
 * bots alike), with the ball (or null for a standalone planetary wildlife shield) and its
 * world centre. Returns the unsubscribe function.
 */
export function onZorbPulse(listener: PulseListener): () => void {
  pulseListeners.add(listener)
  return () => pulseListeners.delete(listener)
}

/**
 * Emit a standalone Zorb elastic pulse sound at `centre` (used by planetary wildlife shields
 * so they share the exact same synthesized audio cue without owning a `ZorbBall`).
 */
export function emitZorbPulse(centre: THREE.Vector3): void {
  pulseCentreScratch.copy(centre)
  for (const listener of pulseListeners) listener(null, pulseCentreScratch)
}

/**
 * Ball radius for a size setting and a vehicle clearance. Vehicle.js 225: the ORB's scale is
 * ramoSpheres * 15 + camOffset, and its sphere collider has radius .5. At the default size a
 * buggy (clearance 3) gets 5.25 m, matching the roughly 10 m ball in the legacy screenshots.
 */
export function zorbRadius(size: number, camOffset: number): number {
  return 0.5 * (size * 15 + camOffset)
}

/** What a fast morph's ball rests on: the ground and what is built on it, not other vehicles. */
const CARRY_GROUPS = groups(GROUP_ALL, GROUP_TERRAIN)
const BALL_GROUPS = groups(GROUP_VEHICLE, GROUP_ALL)
const ZERO_ROTATION = { x: 0, y: 0, z: 0, w: 1 }
type ZorbSupport = { gap: number; up: number; nx: number; nz: number; liquid: boolean }
const tmpV = new THREE.Vector3()
const tmpHullQ = new THREE.Quaternion()
const scratchVec = { x: 0, y: 0, z: 0 }
const supportOut: ZorbSupport = { gap: 0, up: 1, nx: 0, nz: 0, liquid: false }
const skimFlow = { x: 0, z: 0 }
const skimOut: ZorbSkim = { x: 0, y: 0, z: 0, share: 0, depth: 0 }

function sampleLiquidKindHeight(terrain: ZorbLiquidTerrain, kind: string, x: number, z: number): number {
  if (terrain.liquidKindAt && terrain.liquidKindAt(x, z) !== kind) return NaN
  return terrain.liquidHeightAt?.(x, z) ?? NaN
}

function slopeAt(lo: number, hi: number, surface: number, d: number): number {
  return Number.isFinite(lo) && Number.isFinite(hi) ? (hi - lo) / (2 * d)
    : Number.isFinite(hi) ? (hi - surface) / d : Number.isFinite(lo) ? (surface - lo) / d : 0
}
const tmpN = new THREE.Vector3()
const tmpQ = new THREE.Quaternion()
// The hop's own scratch, apart from tmpV / tmpN / tmpC, which its prediction uses.
const hopKick = new THREE.Vector3(), hopTravel = new THREE.Vector3(), hopTumble = new THREE.Vector3(), hopUp = new THREE.Vector3(0, 1, 0)
const tmpC = new THREE.Vector3()

/** Terrain functions the ball reads for its ground-contact glow. */
interface ZorbTerrain {
  heightAt(x: number, z: number): number
  normalAt(x: number, z: number, out: THREE.Vector3): THREE.Vector3
}

/** Liquid functions the ball floats on. */
type ZorbLiquidTerrain = Pick<Terrain, 'liquidHeightAt' | 'liquidKindAt' | 'liquidFlowAt' | 'liquidVerticalSpeedAt'>

/**
 * The ball's planing contact (skip.ts `skipForce`) for a ball centred at `p` over the liquid of
 * `kind` whose surface under it is at `surface`, moving at `v`, carrying `mass`. The patch is
 * the ball's wetted cap, pi (2 r h - h^2) at wetted depth h along the surface normal, wholly wet
 * at the floating depth; its planing speed is the shared one for the vehicle's weight over that
 * floating patch. The surface's slope, current and rise come from the terrain at the ball's
 * position on the shared wave clock, so every client that built the same world computes the
 * same force. Writes into and returns `out` (force per unit mass, its share of the support).
 */
export function zorbSkimAt(terrain: ZorbLiquidTerrain, kind: string, p: { x: number; y: number; z: number }, r: number, surface: number,
  v: { x: number; y: number; z: number }, g: number, mass: number, out: ZorbSkim): ZorbSkim {
  out.x = out.y = out.z = out.share = out.depth = 0
  if (!(r > 0) || !(g > 0) || p.y - surface > r * 3) return out
  // Central differences, or one-sided at a shore.
  const d = SKIM_SLOPE_SAMPLE
  surfaceNormal(
    slopeAt(sampleLiquidKindHeight(terrain, kind, p.x - d, p.z), sampleLiquidKindHeight(terrain, kind, p.x + d, p.z), surface, d),
    slopeAt(sampleLiquidKindHeight(terrain, kind, p.x, p.z - d), sampleLiquidKindHeight(terrain, kind, p.x, p.z + d), surface, d),
    skimN,
  )
  const h = r - (p.y - surface) * skimN.y
  if (!(h > 0)) return out
  out.depth = h
  skimFlow.x = skimFlow.z = 0
  terrain.liquidFlowAt?.(p.x, p.z, skimFlow)
  const rise = terrain.liquidVerticalSpeedAt?.(p.x, p.z) ?? 0
  const wet = Math.min(h, r), ref = Math.min(SKIM_DEPTH, r)
  const capRef = 2 * r * ref - ref * ref
  skimContact.wet = Math.min(1, (2 * r * wet - wet * wet) / capRef)
  skimContact.full = ref; skimContact.share = 1; skimContact.g = g
  skimContact.planing = zorbPlaningSpeed(mass, r, g)
  const k = skipFactors('zorb'); skimContact.friction = k.friction; skimContact.keep = k.keep
  skimContact.nx = skimN.x; skimContact.ny = skimN.y; skimContact.nz = skimN.z
  skimContact.vx = v.x - (Number.isFinite(skimFlow.x) ? skimFlow.x : 0)
  skimContact.vy = v.y - (Number.isFinite(rise) ? rise : 0)
  skimContact.vz = v.z - (Number.isFinite(skimFlow.z) ? skimFlow.z : 0)
  skipForce(skimContact, skimF)
  out.x = skimF.x; out.y = skimF.y; out.z = skimF.z
  out.share = skipShare(skimF.q)
  return out
}

/** A ball's planing speed (skip.ts): the vehicle's weight over the ball's floating patch. */
export function zorbPlaningSpeed(mass: number, r: number, g: number): number {
  const ref = Math.min(SKIM_DEPTH, r)
  return planingSpeed(mass, Math.PI * (2 * r * ref - ref * ref), g, planingFactor('zorb'))
}

/** The ball's skim: force per unit mass, its share of the ball's support (0 floating, near 1 skimming), and the wetted depth. */
export interface ZorbSkim { x: number; y: number; z: number; share: number; depth: number }
const skimN = { x: 0, y: 1, z: 0 }
const skimContact: SkipContact = { wet: 0, full: SKIM_DEPTH, share: 1, nx: 0, ny: 1, nz: 0, vx: 0, vy: 0, vz: 0, planing: Infinity, g: 9.81 }
const skimF: SkipForce = { x: 0, y: 0, z: 0, q: 0 }

/**
 * The physical ball: one zero-density sphere collider on the vehicle's own rigid body, so mass,
 * centre of mass and inertia stay exactly as the vehicle class set them (Vehicle.js 214-215 and
 * 238-239 save and restore them for the same reason).
 */
export class ZorbBall {
  collider: RAPIER.Collider | null = null
  /** Network playback already supplies the owner's carried pose and velocity. */
  followsRemotePose = false
  /** Current collider radius in metres, 0 when off. */
  radius = 0
  /** Radius the ball is growing toward. */
  target = 0
  /** Strongest impact (normal speed in m/s, RamoSphere.js OnCollisionEnter) since last read. */
  impact = 0
  /** Number of impacts above the flare threshold, for tests and debugging. */
  impacts = 0
  /** Fraction of full sail reached since losing ground contact. */
  private sail = 0
  get windExposure(): number { return zorbGroundExposure.value + (1 - zorbGroundExposure.value) * this.sail }
  /** 0..1: how firmly the ball sits on the ground, for the contact glow. */
  contact = 0
  /** World direction from the ball centre to the ground contact. */
  readonly contactDir = new THREE.Vector3(0, -1, 0)
  /** 0..1: intensity of an active Energy Grapple tether contact on the outer Zorb shell (#515). */
  tetherContact = 0
  /** Outward world unit normal from the ball centre to the tether shell contact (#515). */
  readonly tetherDir = new THREE.Vector3(0, 1, 0)
  /** Remaining seconds before tether contact fades out once no tether refreshes it (#515). */
  tetherHold = 0

  /** Refresh the glowing energy contact field where a Grapple tether meets the outer Zorb shell (#515). */
  setTetherContact(dir: { x: number; y: number; z: number }, strength: number): void {
    const lenSq = dir.x * dir.x + dir.y * dir.y + dir.z * dir.z
    if (lenSq > 1e-8) {
      const inv = 1 / Math.sqrt(lenSq)
      this.tetherDir.set(dir.x * inv, dir.y * inv, dir.z * inv)
    }
    this.tetherContact = THREE.MathUtils.clamp(strength, 0, 1.5)
    this.tetherHold = 0.12
  }
  private readonly lastVelocity = new THREE.Vector3()
  private hasVelocity = false
  private restitution = -1
  /** Restitution last set on the collider (see `sync`). */
  private applied = -1
  /** Friction last set on the collider (avoids per-step Rapier FFI friction() read). */
  private appliedFriction = ZORB_FRICTION
  /** 0 to 1: how far holding brake has damped the bounce (see BRAKE_RESTITUTION). */
  damp = 0
  /** Ball centre in the vehicle's local frame, fixed when the ball is built. */
  readonly offset = new THREE.Vector3()
  /** The input as given, kept by `hold` while the controller sees the masked one. */
  readonly raw: InputState = emptyInput()
  /** True between `hold` and `release`: the vehicle's `input` is masked. */
  masked = false
  /** Hops made, for tests and debugging. */
  hops = 0
  /** Strength (0..1) of a pulse not yet shown by the shield. */
  pulse = 0
  /** The ball's base is on or just over a liquid surface (set by `float`). */
  onLiquid = false
  /** 0 to 1: how much of the ball's support is skipping lift rather than buoyancy (set by `float`). */
  skimming = 0
  private lastSpecial = false
  private armed = false
  private hopCooldown = 0
  private hopPending = false
  /** Spin to add on the step after a hop (see applyHop). */
  private readonly tumble = new THREE.Vector3()
  /** Seconds left on a press made in the air (see HOP_BUFFER). */
  private buffered = 0

  constructor(
    private readonly world: RAPIER.World,
    private readonly body: RAPIER.RigidBody,
    private readonly camOffset: () => number,
  ) {}

  /** The collider exists, growing, full size or shrinking away. */
  get active(): boolean { return this.collider !== null }
  /** Zorb mode is switched on (the ball may still be growing). */
  on = false
  private shrinkSpeed = 0
  /** Fast morph in hand (zorb.morph 1 to 3): 1 opening, -1 closing, 0 none. */
  morphDir: -1 | 0 | 1 = 0
  /** 0 to 1 through the fast morph in hand, in time (the radius follows `morphEase` of it). */
  morphS = 0
  /** Radius the fast morph in hand started from, and the seconds it takes. */
  morphFrom = 0
  morphSeconds = 0
  private morphGoal = 0
  private linearOpening = false
  /** The fast morph moved the body with the ball's base on the last step (see `carry`). */
  carried = false
  /** Upward speed the body had of its own before an opening ball began to lift it. */
  private carryBase = 0
  /** Downward speed lent by the shrinking ball, separate from the body's own fall. */
  private carriedDescent = 0
  /** A carried morph ended on the last step: 1 an open, -1 a close, 0 none (see `settle`). */
  private settling: -1 | 0 | 1 = 0
  private readonly carryRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
  private readonly carryRays = new RayCaster()
  private readonly openingProbe = new RAPIER.Ball(MIN_RADIUS)
  private readonly openingCentre = new THREE.Vector3()
  /** Velocity lent for just one growing step. Keep the vehicle's own motion when returning it. */
  private readonly openingPush = new THREE.Vector3()
  private openingBaseSpeed = 0
  /** From the start of an opening until the ball has stood open and clear of rock for `FIT_WAIT`: `keepOutside` watches every step. */
  guarding = false
  /** The open ball stands under full size, because the rock leaves no room for more (see `fitRock`). */
  eased = false
  /** As small as its hull allows, and still held between rock on opposite sides: the next press of Space opens it again. */
  pinned = false
  /** Seconds the open ball has overlapped rock, and has been clear of it, without a break. */
  private wedgedFor = 0
  private clearFor = 0
  /** Radius that still holds the whole hull, measured when a ball first eases. */
  private hullRadius = 0
  /** Steps in which `keepOutside` put the centre back. Zero in ordinary play. */
  faceGuardHits = 0
  private readonly guardTo = new THREE.Vector3()
  private readonly guardAt = new THREE.Vector3()
  private readonly guardLeft = new THREE.Vector3()
  private readonly guardNext = new THREE.Vector3()
  private readonly guardStep = new THREE.Vector3()
  private readonly guardOff = new THREE.Vector3()
  private readonly guardLoan = new THREE.Vector3()
  private readonly guardRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
  /**
   * The springy Zorb (`zorb.lively`) holds for the morph in hand, latched when it begins so a
   * live settings change never reshapes a ball part way: opening on `openEase` with this power,
   * closing on an accelerating collapse in `zorb.collapseTime` with nothing carried.
   */
  lively = false
  easePower = 3
  /** Share of a full opening the morph in hand makes, 0 for a live resize: it scales the pop. */
  private popShare = 0
  /** The opening ball last stood on a liquid rather than the ground or a structure. */
  private supportLiquid = false

  /** Seconds the transition in hand is paced on: the collapse for a springy close, else `zorb.morphTime`. */
  get transitionTime(): number { return this.lively && this.morphDir === -1 ? zorbCollapseTime.value : zorbMorphTime.value }

  /** Radius of the fast morph in hand at time fraction `s`, toward `goal`. */
  morphRadius(s: number): number {
    const phase = THREE.MathUtils.clamp(s, 0, 1)
    const growing = this.morphGoal > this.morphFrom
    const law = this.lively ? (growing ? openEase(phase, this.easePower) : phase * phase)
      : this.linearOpening && growing ? phase : morphEase(phase)
    return this.morphFrom + (this.morphGoal - this.morphFrom) * law
  }

  /**
   * The slowest an opening ball gives back the upward speed it lent the vehicle. Shipped, that
   * is the vehicle's own upward speed before the lift, so it settles flat on the ball. Springy,
   * it is the speed that rises `zorb.deployBounce` (plus `zorb.waterPop` on a liquid) under
   * this world's gravity: as the burst slows below it the vehicle leaves its support at that
   * speed and flies up and falls back by itself, bouncing on the ball's own restitution or
   * bobbing on the liquid. `growth` is what the ball has still to grow: its base drops that
   * much under a rising vehicle, so the speed covers it and the base clears its support by the
   * setting. A speed, so every mass pops the same height; straight up through the centre of
   * mass, so it turns nothing.
   */
  private carryFloor(growth = 0): number {
    if (!this.lively || !(this.popShare > 0)) return this.carryBase
    return Math.max(this.carryBase, this.popSpeed(this.supportLiquid, growth))
  }

  /** Upward speed that lifts the ball's base the springy pop's height (see `carryFloor`). */
  private popSpeed(liquid: boolean, growth = 0): number {
    const g = Math.max(0.1, -this.world.gravity.y)
    const ground = Number.isFinite(zorbDeployBounce.value) ? Math.max(0, zorbDeployBounce.value) : 0
    const extra = liquid && Number.isFinite(zorbWaterPop.value) ? Math.max(0, zorbWaterPop.value) : 0
    const h = (ground + extra) * this.popShare
    return h > 0 ? Math.sqrt(2 * g * (h + (growth > 0 ? growth : 0))) : 0
  }

  /**
   * A springy opening that locks on water or lava. Buoyancy lifts a growing ball off a liquid
   * before the carry does, so there is no lift to let go of as on the ground: the pop is given
   * as the field locks instead, the ball's upward speed raised to the pop's (never lowered,
   * never above it), and it falls back to bob on the surface by buoyancy alone.
   */
  private liquidPop(): void {
    if (!this.lively || !(this.popShare > 0) || !this.onLiquid || this.followsRemotePose || this.body.isKinematic()) return
    const v = this.body.linvel()
    const vy = Math.max(v.y, this.popSpeed(true))
    if (!(vy > v.y) || !Number.isFinite(vy)) return
    scratchVec.x = v.x; scratchVec.y = vy; scratchVec.z = v.z
    this.body.setLinvel(scratchVec, true)
    // Not a collision: keep it out of the impact flare (`observe`), as a hop's lift is.
    this.lastVelocity.y += vy - v.y
  }

  /** Begin a fast morph from the present radius toward `goal`, over its share of `zorb.morphTime`. */
  private beginMorph(dir: -1 | 1, goal: number): void {
    const resizing = dir === 1 && this.radius > 0 && this.morphS === 1 && this.on
    this.morphDir = dir
    if (dir === 1) this.guarding = true
    this.morphS = 0
    this.morphFrom = this.radius
    this.morphGoal = goal
    const full = Math.max(1e-3, this.target - (dir < 0 ? ZORB_RELEASE_RADIUS : 0))
    this.lively = zorbLively.value && zorbMorph.value > 0
    this.easePower = easePowerOf(zorbOpenEase.value)
    this.popShare = this.lively && dir === 1 && !resizing ? THREE.MathUtils.clamp((goal - this.radius) / full, 0, 1) : 0
    const duration = zorbMorph.value > 0 ? (this.lively && dir < 0 ? zorbCollapseTime.value : zorbMorphTime.value) : 1
    const linear = this.linearOpening && goal > this.radius && !this.lively
    const share = THREE.MathUtils.clamp(Math.abs(goal - this.radius) / full, linear ? 0 : MORPH_MIN_SHARE, 1)
    this.morphSeconds = Math.max(FIXED_DT, duration * share)
    // A live size adjustment keeps a rolling vehicle supported as its radius changes.
    if (resizing && !linear) this.morphSeconds = Math.max(this.morphSeconds, 2 * Math.abs(goal - this.radius) / ZORB_SHRINK_SPEED)
  }

  private support(next: number, terrain?: ZorbLiquidTerrain): ZorbSupport | undefined {
    const c = this.centre(tmpC)
    const reach = Math.max(this.radius, next) + CARRY_REST
    let gap = Infinity, up = 1, nx = 0, nz = 0
    // Without per-ray garbage (rayCast.ts); the hit is read before the next cast.
    const hit = this.carryRays.cast(this.world, c, this.carryRay.dir, reach / CARRY_MIN_UP, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRY_GROUPS, this.body)
    if (hit) {
      up = Math.max(CARRY_MIN_UP, hit.normal.y); gap = hit.timeOfImpact * up
      nx = hit.normal.x; nz = hit.normal.z
    }
    let liquidSupport = false
    // A sinking hull still below this level rises by buoyancy, not by morph carry.
    const liquid = terrain?.liquidHeightAt?.(c.x, c.z) ?? -Infinity
    if (Number.isFinite(liquid)) {
      const float = c.y - (liquid - ZORB_FLOAT_DEPTH)
      if (float >= 0 && float < gap) { gap = float; up = 1; nx = 0; nz = 0; liquidSupport = true }
    }
    if (gap <= reach) {
      supportOut.gap = gap; supportOut.up = up; supportOut.nx = nx; supportOut.nz = nz; supportOut.liquid = liquidSupport
      return supportOut
    }
    return undefined
  }

  private openingVelocity(next: number, dt: number, vy: number, support?: ZorbSupport): number {
    if (!support || support.gap > next + CARRY_REST || this.body.isKinematic()) return vy
    const want = Math.min(next - support.gap, next - this.radius) / support.up / dt
    return want > vy ? want : this.carried ? Math.max(want, Math.min(vy, this.carryFloor(this.morphGoal - next))) : vy
  }

  /** Rapier sees a resized ball as penetration, not as a moving surface. Advance the
   * body along actual terrain normals to make room in this step. A wedge can push in
   * more than one direction. Limit the total displacement even for incompatible contacts. */
  private separateOpening(next: number, dt: number): void {
    if (this.followsRemotePose || this.body.isKinematic()) return
    const velocity = this.body.linvel()
    const end = this.centre(this.openingCentre).addScaledVector(velocity, dt)
    this.openingProbe.radius = next
    const push = this.openingPush
    this.world.intersectionsWithShape(end, ZERO_ROTATION, this.openingProbe, collider => {
      const contact = collider.contactShape(this.openingProbe, end, ZERO_ROTATION, 0)
      if (contact) {
        const needed = -contact.distance - push.dot(contact.normal1)
        if (needed > 0) push.addScaledVector(contact.normal1, needed)
      }
      return true
    }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRY_GROUPS, undefined, this.body)
    const length = push.length()
    if (!(length > 1e-6) || !Number.isFinite(length)) { push.set(0, 0, 0); return }
    push.multiplyScalar(1 / length)
    this.openingBaseSpeed = push.dot(velocity)
    const speed = Math.min(length, (next - this.radius) / CARRY_MIN_UP) / dt
    push.multiplyScalar(speed)
    this.body.setLinvel(tmpV.copy(velocity).add(push), true)
    this.lastVelocity.add(push)
  }

  /** How much of the lent opening speed `push` a body moving at `velocity` still has, m/s. */
  private loanLeft(push: THREE.Vector3, speed: number, velocity: RAPIER.Vector): number {
    return Math.min(speed, Math.max(0, push.dot(velocity) / speed - this.openingBaseSpeed))
  }

  private releaseOpeningPush(): void {
    const push = this.openingPush, speed = push.length()
    if (!speed) return
    if (!this.followsRemotePose && !this.body.isKinematic()) {
      const velocity = this.body.linvel()
      push.multiplyScalar(this.loanLeft(push, speed, velocity) / speed)
      this.body.setLinvel(tmpV.copy(velocity).sub(push), true)
      this.lastVelocity.sub(push)
    }
    push.set(0, 0, 0)
  }

  /**
   * Run after each physics step, with the ball's centre before it. An opening ball's centre never passes
   * through a rock face (#1176). The ball outgrows the room around it on purpose: that is the push that
   * frees a jammed vehicle, and nothing here limits its size, its rate or its force. But a rock mesh pushes
   * a ball away from whichever side its centre is on, so a centre squeezed past a face is thrown on through
   * the rock. The centre goes back to its own side and loses only its speed into the face, so the same push
   * then slides it along the rock and out. Only a face met from the front counts: a ball that opens inside
   * a hollow cliff can still leave it. Returns whether it moved the body.
   */
  keepOutside(from: THREE.Vector3): boolean {
    if (!this.guarding || !this.collider || this.followsRemotePose || this.body.isKinematic()) return false
    const to = this.centre(this.guardTo), at = this.guardAt.copy(from), left = this.guardLeft.subVectors(to, from)
    let met = false
    if (left.lengthSq() < FACE_MAX_STEP * FACE_MAX_STEP) {
      const velocity = tmpV.copy(this.body.linvel())
      // Speed lent to a growing ball turns along the rock with the rest, and must still be known when it is taken back.
      const loan = this.guardLoan.copy(this.openingPush), lent = loan.length()
      if (lent > 0) loan.multiplyScalar(this.loanLeft(loan, lent, velocity) / lent)
      for (let round = 0; round < FACE_ROUNDS; round++) {
        const hit = this.faceAhead(at, left)
        if (!hit) { at.add(left); break }
        met = true
        const n = hit.normal, share = hit.timeOfImpact / left.length()
        const next = this.guardNext.copy(at).addScaledVector(left, share).addScaledVector(n, FACE_MARGIN)
        const into = velocity.dot(n)
        if (into < 0) { velocity.addScaledVector(n, -into); loan.addScaledVector(n, -loan.dot(n)) }
        // Another face stands closer than the margin: stay, but no longer push at this one.
        if (this.faceAhead(at, this.guardStep.subVectors(next, at))) break
        at.copy(next)
        left.multiplyScalar(1 - share)
        left.addScaledVector(n, -left.dot(n))
      }
      // No face was passed, but a step that ends a hair in front of one is next asked from a point the engine rounds onto the face, and the ray misses it.
      for (let round = 0; round < FACE_ROUNDS; round++) {
        const off = this.tooNear(at, from)
        if (!off || this.faceAhead(at, off)) break
        met = true
        at.add(off); off.normalize()
        const into = velocity.dot(off)
        if (into < 0) { velocity.addScaledVector(off, -into); loan.addScaledVector(off, -loan.dot(off)) }
      }
      if (met) {
        const p = this.body.translation(), v = this.body.linvel()
        // Not a collision: keep it out of the impact flare (`observe`), as a hop's lift is.
        this.lastVelocity.x += velocity.x - v.x; this.lastVelocity.y += velocity.y - v.y; this.lastVelocity.z += velocity.z - v.z
        this.body.setTranslation({ x: p.x + at.x - to.x, y: p.y + at.y - to.y, z: p.z + at.z - to.z }, true)
        this.body.setLinvel(velocity, true)
        if (lent > 0) {
          const left = loan.length()
          this.openingPush.copy(loan)
          this.openingBaseSpeed = left > 0 ? loan.dot(velocity) / left - left : 0
        }
        this.faceGuardHits++
      }
    }
    return met
  }

  /**
   * Once per step while the guard watches an open ball. A ball left at full size in a gap too small for it
   * is pushed for ever: it shakes, or creeps on into the rock (#1176). The opening keeps its size, its rate
   * and its push, which free a jammed vehicle. A ball still overlapping `FIT_WAIT` later, with rock on opposite
   * sides nearer each other than the ball is wide, eases down to the room there is, never smaller than its
   * hull, and grows back when there is more. The size follows from the pose and the rock alone, so another
   * player's copy of the ball comes to the same one by itself.
   */
  private fitRock(dt: number, terrain?: ZorbLiquidTerrain): void {
    // The classic opening has no morph: its size says when it is over.
    this.pinned = false
    if (!this.guarding || this.morphDir !== 0 || (!this.eased && this.radius !== this.target)) { this.wedgedFor = this.clearFor = 0; return }
    const centre = this.centre(this.guardTo)
    if (!this.isClear(centre, this.radius)) {
      this.clearFor = 0
      if (this.eased || (this.wedgedFor >= FIT_WAIT && this.gapAcross(centre) < 2 * this.target)) this.ease(centre, dt)
      this.wedgedFor += dt
      return
    }
    this.wedgedFor = 0
    if (this.eased) { this.regrow(centre, dt, terrain); return }
    this.clearFor += dt
    if (this.clearFor >= FIT_WAIT) this.guarding = false
  }

  private ease(centre: THREE.Vector3, dt: number): void {
    if (!this.eased) { this.eased = true; this.hullRadius = this.hullReach(centre) }
    const least = Math.max(MIN_RADIUS, this.hullRadius)
    this.pinned = this.radius <= least && this.wedgedFor >= FIT_WAIT
    this.radius = Math.min(this.radius, Math.max(least, this.radius - FIT_SPEED * dt))
    this.collider!.setRadius(this.radius)
  }

  /**
   * How far apart the rock on opposite sides of an overlapping ball stands, or Infinity when no gap pinches it:
   * a wall, or a wall and the ground, which the solver frees it from. A test ball grows from the ball's centre
   * and is moved out of any rock it meets, so little at a time that it never passes a face. The size at which
   * it is pushed back from the other side is the width of the gap.
   */
  private gapAcross(centre: THREE.Vector3): number {
    const at = this.guardAt.copy(centre), out = this.guardNext, probe = this.openingProbe, sides: THREE.Vector3[] = []
    probe.radius = this.radius
    let size = Math.max(0.05, this.radius + this.deepest(at, out))
    while (size < this.target) {
      probe.radius = size = Math.min(this.target, size + FIT_LOOK)
      sides.length = 0
      for (let round = 0; round < FACE_ROUNDS; round++) {
        const over = this.deepest(at, out)
        if (over > -FACE_CLEAR) break
        for (const side of sides) if (side.dot(out) < FIT_OPPOSITE) return 2 * size + over
        sides.push(out.clone())
        at.addScaledVector(out, -over)
      }
    }
    return Infinity
  }

  /** The deepest overlap of `openingProbe` at `at`, a distance under zero, and the way `out` of it; 0 when it touches nothing. */
  private deepest(at: THREE.Vector3, out: THREE.Vector3): number {
    let distance = 0
    this.world.intersectionsWithShape(at, ZERO_ROTATION, this.openingProbe, collider => {
      const contact = collider.contactShape(this.openingProbe, at, ZERO_ROTATION, 0)
      if (contact && contact.distance < distance) { distance = contact.distance; out.copy(contact.normal1 as THREE.Vector3) }
      return true
    }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRY_GROUPS, undefined, this.body)
    return distance
  }

  /**
   * Space in a pinned ball: it opens once more to full size, with the full push that frees a jammed vehicle, and
   * eases again if it stays wedged. A hop could not move it. Only a press asks for this, never the ball itself.
   */
  private reopen(): void {
    this.eased = this.pinned = false
    this.wedgedFor = this.clearFor = 0
    // A new opening from the size it has, not a live change of the size setting (see `beginMorph`).
    this.morphS = 0
    this.hopCooldown = zorbHopCooldown.value
  }

  /** Grow only into room for `FIT_ROOM` more. What the ball rests on is no obstacle: the test ball stands on it, as a growing ball does. */
  private regrow(centre: THREE.Vector3, dt: number, terrain?: ZorbLiquidTerrain): void {
    const tried = Math.min(this.target, this.radius + FIT_ROOM), support = this.support(tried, terrain)
    if (support && support.gap < tried) centre.y += (tried - support.gap) / support.up
    if (!this.isClear(centre, tried)) return
    this.radius = Math.min(this.target, this.radius + FIT_SPEED * dt)
    this.collider!.setRadius(this.radius)
    if (this.radius === this.target) this.eased = false
  }

  /** Distance from the ball's centre to the farthest point of the vehicle's own solid shapes. */
  private hullReach(centre: THREE.Vector3): number {
    let reach = 0
    for (let i = 0; i < this.body.numColliders(); i++) {
      const c = this.body.collider(i)
      if (c.isSensor() || c.handle === this.collider!.handle) continue
      const at = c.translation(), turn = c.rotation(), shape = c.shape as { halfExtents?: RAPIER.Vector; vertices?: Float32Array; radius?: number; halfHeight?: number }
      const far = (x: number, y: number, z: number, round = 0) => {
        reach = Math.max(reach, this.guardStep.set(x, y, z).applyQuaternion(tmpHullQ.set(turn.x, turn.y, turn.z, turn.w)).add(at as THREE.Vector3).distanceTo(centre) + round)
      }
      const { halfExtents: h, vertices: v } = shape
      if (h) for (let k = 0; k < 8; k++) far(k & 1 ? h.x : -h.x, k & 2 ? h.y : -h.y, k & 4 ? h.z : -h.z)
      else if (v) for (let k = 0; k + 2 < v.length; k += 3) far(v[k], v[k + 1], v[k + 2])
      else for (const end of [-1, 1]) far(0, end * (shape.halfHeight ?? 0), 0, shape.radius ?? 0)
    }
    return reach
  }

  /** The move that takes the centre at `at` off the nearest rock face it stands in front of, to `FACE_MARGIN`; null when none is nearer. `from` is where its step began. */
  private tooNear(at: THREE.Vector3, from: THREE.Vector3): THREE.Vector3 | null {
    const off = this.guardOff, probe = this.openingProbe
    let least = FACE_MARGIN - 1e-3
    probe.radius = FACE_MARGIN
    this.world.intersectionsWithShape(at, ZERO_ROTATION, probe, collider => {
      const face = collider.shapeType() === RAPIER.ShapeType.HeightField ? null : collider.projectPoint(at, false)
      if (!face || (face.isInside && collider.shapeType() !== RAPIER.ShapeType.TriMesh)) return true
      const distance = Math.hypot(at.x - face.point.x, at.y - face.point.y, at.z - face.point.z)
      if (distance < least) { least = distance; off.copy(at).sub(face.point as THREE.Vector3) }
      return true
    }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRY_GROUPS, undefined, this.body)
    if (least >= FACE_MARGIN - 1e-3) return null
    // Too close for the difference to have a direction: back the way it came.
    if (least < 1e-3) off.copy(from).sub(at)
    if (!(off.lengthSq() > 1e-12)) return null
    off.normalize()
    // Asked from clear of the face: a centre behind it, in the rock or leaving a hollow cliff, is left alone.
    const clear = this.guardNext.copy(at).addScaledVector(off, FACE_MARGIN)
    if (!this.faceAhead(clear, this.guardStep.copy(off).multiplyScalar(-2 * FACE_MARGIN))) return null
    return off.multiplyScalar(FACE_MARGIN - least)
  }

  /** The first rock face met from the front on the way from `at` along `move`, with its distance; none is null. */
  private faceAhead(at: THREE.Vector3, move: THREE.Vector3): RAPIER.RayColliderIntersection | null {
    const length = move.length()
    if (!(length > 1e-6)) return null
    const { origin, dir } = this.guardRay
    dir.x = move.x / length; dir.y = move.y / length; dir.z = move.z / length
    for (let gone = 0, i = 0; gone < length && i < 16; i++) {
      origin.x = at.x + dir.x * gone; origin.y = at.y + dir.y * gone; origin.z = at.z + dir.z * gone
      const hit = this.world.castRayAndGetNormal(this.guardRay, length - gone, false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRY_GROUPS, undefined, this.body)
      if (!hit) return null
      gone += hit.timeOfImpact
      const type = hit.collider.shapeType()
      // Rapier turns the normal of a face met from behind toward the ray. Only the face's id tells them apart: 0 in front, 1 behind.
      // The ground itself is the ground guard's (`Vehicle.guardGround`).
      const front = type === RAPIER.ShapeType.TriMesh ? hit.featureId === 0 : type !== RAPIER.ShapeType.HeightField && !hit.collider.containsPoint(at)
      if (front) { hit.timeOfImpact = gone; return hit }
      gone += 1e-3
    }
    return null
  }

  /** Whether a ball of `radius` at `centre` overlaps no rock beyond the solver's ordinary give. */
  private isClear(centre: THREE.Vector3, radius: number): boolean {
    let clear = true
    this.openingProbe.radius = Math.max(MIN_RADIUS, radius)
    this.world.intersectionsWithShape(centre, ZERO_ROTATION, this.openingProbe, collider => {
      const contact = collider.contactShape(this.openingProbe, centre, ZERO_ROTATION, 0)
      if (contact && contact.distance < -FACE_CLEAR) clear = false
      return clear
    }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRY_GROUPS, undefined, this.body)
    return clear
  }

  /** A departing ball lends no motion to the driver's next chassis or world. */
  releaseOpeningCarry(): void {
    if (!this.linearOpening || (!this.carried && this.openingPush.lengthSq() === 0)) return
    if (this.body.isValid()) {
      this.releaseOpeningPush()
      if (this.carried) { this.settling = 1; this.settle() }
    }
    this.openingPush.set(0, 0, 0)
    this.carried = false
  }

  /** Grow only as far as the next physical sphere fits, including while moving under a roof. */
  private openingRoom(wanted: number, dt: number, support?: ZorbSupport): number {
    if (wanted <= this.radius) return this.radius
    const center = this.centre(this.openingCentre), y = center.y
    const v = this.body.linvel()
    const dx = v.x * dt, dz = v.z * dt
    center.x += dx; center.z += dz
    const integration = this.world.integrationParameters
    const slop = integration.normalizedAllowedLinearError * this.world.lengthUnit
    const padding = integration.normalizedPredictionDistance * this.world.lengthUnit
    const fits = (r: number) => {
      center.y = y + this.openingVelocity(r, dt, v.y, support) * dt
      this.openingProbe.radius = Math.max(MIN_RADIUS, r + padding)
      // Test from the support plane when the sphere rests on it. Previous solver
      // contact slop must not prevent growth, and the padded probe leaves room to roll.
      if (support && support.gap <= r + CARRY_REST && !this.body.isKinematic()) {
        const nextGap = support.gap + dx * support.nx + dz * support.nz
        center.y = Math.max(center.y, y + (this.openingProbe.radius + slop - nextGap) / support.up)
      }
      return !this.world.intersectionWithShape(center, ZERO_ROTATION, this.openingProbe,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRY_GROUPS, undefined, this.body)
    }
    if (fits(wanted)) return wanted
    let low = this.radius, high = wanted
    const smallest = low + slop
    if (smallest >= high || !fits(smallest)) return low
    low = smallest
    for (let i = 0; i < 6; i++) {
      const mid = (low + high) * 0.5
      if (fits(mid)) low = mid
      else high = mid
    }
    return low
  }

  /**
   * The fast morph's lift and set-down. A ball that reaches full size in a quarter of a second
   * grows faster than a contact can push the car up, and shrinks faster than gravity can lower
   * it: left to the solver, opening on the ground buries the ball and pops the car out, and
   * closing drops it from the middle of the ball. So while the radius changes to `next` this
   * step, the body's vertical speed is set to keep the ball's base on what is under it: the
   * ground or a structure (a ray straight down, read with the surface's slope) or the level a
   * ball floats at on water or lava. Opening never lifts faster than the ball grows, and gives
   * back the speed it lent as the growth slows, so the car is not thrown; closing only lowers a
   * ball that is resting on something. In the air nothing is touched. The Zorb is the player's
   * own control (AGENTS.md: nothing but physics moves a player for where they drove), and this
   * is that control opening and closing, as the slower shrink's descent cap was. Bodies
   * simulated here only; copies follow their owner's pose.
   */
  private carry(next: number, dt: number, support?: ZorbSupport): void {
    const riding = this.carried
    if (!support || this.followsRemotePose || this.body.isKinematic() || !(dt > 0)) {
      this.releaseDescent()
      this.carried = false
      return
    }
    const { gap, up } = support
    const v = this.body.linvel()
    const rate = (next - this.radius) / dt
    // The vertical speed that leaves the base on the support after this step.
    const need = (next - gap) / up / dt
    let vy = v.y
    if (rate > 0) {
      vy = this.openingVelocity(next, dt, v.y, support)
      this.carried = gap <= next + CARRY_REST && (riding || vy > v.y)
      if (this.carried && !riding) this.carryBase = Math.max(0, v.y)
    } else if (riding || (gap - this.radius < CARRY_REST && v.y < 1)) {
      // Overlap can remain after a collision. Shrinking must never add upward speed.
      vy = Math.min(Math.max(0, v.y), Math.max(need, rate / up))
      this.carriedDescent = Math.max(0, Math.min(Math.max(0, v.y), v.y + this.carriedDescent) - vy)
      this.carried = true
    } else this.carried = false
    if (vy === v.y) return
    scratchVec.x = v.x; scratchVec.y = vy; scratchVec.z = v.z
    this.body.setLinvel(scratchVec, true)
    // Not a collision: keep it out of the impact flare (`observe`), as a hop's lift is.
    this.lastVelocity.y += vy - v.y
  }

  /** Return only the speed lent by shrinking. Never add lift or cancel a rising body. */
  private releaseDescent(): void {
    const lent = this.carriedDescent
    this.carriedDescent = 0
    if (!lent || this.followsRemotePose || this.body.isKinematic()) return
    const v = this.body.linvel()
    if (v.y >= 0) return
    const vy = Math.min(0, v.y + lent)
    scratchVec.x = v.x; scratchVec.y = vy; scratchVec.z = v.z
    this.body.setLinvel(scratchVec, true)
    this.lastVelocity.y += vy - v.y
  }

  /**
   * The step after a carried morph ends, remove any velocity supplied by the morph.
   */
  private settle(): void {
    const dir = this.settling
    this.settling = 0
    if (dir < 0) { this.releaseDescent(); return }
    if (dir === 0 || this.followsRemotePose || this.body.isKinematic()) return
    const v = this.body.linvel()
    const vy = Math.min(v.y, this.carryFloor())
    if (vy === v.y) return
    scratchVec.x = v.x; scratchVec.y = vy; scratchVec.z = v.z
    this.body.setLinvel(scratchVec, true)
    this.lastVelocity.y += vy - v.y
  }

  /**
   * Run once per fixed step before the vehicle's controller. Builds, grows, shrinks or removes
   * the collider to match `on`. `terrain` gives the fast morph the liquid a ball floats on.
   */
  sync(on: boolean, dt: number, terrain?: ZorbLiquidTerrain): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return
    // Fast idle exit for non-zorbed vehicles (99% of steps): skips param read, settle, and releaseDescent.
    if (!on && !this.collider && this.settling === 0 && this.carriedDescent === 0) {
      this.on = false
      this.morphDir = 0
      this.carried = false
      return
    }
    if (!on) { this.releaseOpeningCarry(); this.eased = this.pinned = false }
    this.on = on
    const fast = zorbMorph.value > 0
    // Keep an opening's law and duration through a live settings change. Sampling a
    // quadratic phase with a new linear law would visibly shrink an inflating ball.
    this.linearOpening = on && (this.morphDir === 1 ? this.linearOpening : zorbConstantOpening.value)
    this.releaseOpeningPush()
    this.settle()
    if (!fast && !this.linearOpening) { this.releaseDescent(); this.morphDir = 0; this.carried = false }
    if (!on) {
      if (!this.collider) return
      if (fast) {
        // Fast close: the radius eases down to the release radius in the morph's time, the car
        // riding the ball's base to the ground (see `carry`), then the collider goes.
        if (this.morphDir !== -1) this.beginMorph(-1, ZORB_RELEASE_RADIUS)
        this.morphS = Math.min(1, this.morphS + dt / this.morphSeconds)
        const wanted = Math.min(this.radius, this.morphRadius(this.morphS))
        if (this.lively) {
          // Springy close: the field collapses on an accelerating curve and carries nothing.
          // Its base retreats faster than anything falls (tens of metres a second against a
          // few), so it leaves what it stood on at once and gravity alone brings the vehicle
          // down onto its suspension or into the liquid. Nothing can end inside the ground for
          // it: the vehicle hangs inside the ball, which rests on the surface, and a shrinking
          // sphere only moves away from everything it touches. An opening cut short first
          // gives back what its lift lent (`settle`), so closing never throws the vehicle.
          if (this.carried) { this.settling = 1; this.settle() }
          this.releaseDescent()
          this.carried = false
          this.radius = this.morphS >= 1 ? ZORB_RELEASE_RADIUS : wanted
          if (this.radius <= ZORB_RELEASE_RADIUS) this.remove()
          else this.collider.setRadius(this.radius)
          return
        }
        const support = this.support(wanted, terrain)
        // The visual scan finishes on time. The supporting collider lowers the chassis
        // continuously until its wheels can take the load, including on a slope.
        const speed = Math.min(ZORB_SHRINK_SPEED, Math.sqrt(2 * ZORB_SHRINK_RAMP * Math.max(0, this.radius - ZORB_RELEASE_RADIUS)))
        const next = support ? Math.max(wanted, this.radius - speed * support.up * dt) : wanted
        this.carry(next, dt, support)
        this.radius = next
        if (this.radius <= ZORB_RELEASE_RADIUS) {
          const lent = this.carriedDescent
          this.remove()
          this.carriedDescent = lent
          if (lent > 0) this.settling = -1
        }
        else this.collider.setRadius(this.radius)
        return
      }
      this.shrinkSpeed = Math.min(ZORB_SHRINK_SPEED, this.shrinkSpeed + ZORB_SHRINK_RAMP * dt)
      this.radius -= this.shrinkSpeed * dt
      // A collider shrinking under the car is not a moving contact to Rapier: gravity builds a
      // fall speed the contact never removes, and the car would hit the ground with it. On the
      // ground, cap the descent at the shrink speed.
      const v = this.body.linvel()
      if (this.contact > 0.5 && !this.body.isKinematic() && v.y < -this.shrinkSpeed) {
        scratchVec.x = v.x; scratchVec.y = -this.shrinkSpeed; scratchVec.z = v.z
        this.body.setLinvel(scratchVec, true)
      }
      if (this.radius <= ZORB_RELEASE_RADIUS) this.remove()
      else this.collider.setRadius(this.radius)
      return
    }
    const offset = this.camOffset()
    const size = zorbRadius(zorbSize.value, Number.isFinite(offset) ? offset : ZORB_DEFAULT_CAM_OFFSET)
    // A new size asked for is a new opening, with its full push.
    if (size !== this.target) this.eased = false
    this.target = size
    this.shrinkSpeed = 0
    if (!this.collider) {
      // Vehicle.js 228-231: a fresh toggle restarts the scale from zero.
      this.radius = 0
      this.guarding = true
      this.hasVelocity = false
      const com = this.body.localCom()
      this.offset.set(com.x, com.y + ZORB_KEEL, com.z)
      this.collider = this.world.createCollider(
        RAPIER.ColliderDesc.ball(MIN_RADIUS)
          .setTranslation(this.offset.x, this.offset.y, this.offset.z)
          .setDensity(0)
          .setFriction(ZORB_FRICTION)
          .setRestitution(0)
          .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max)
          .setCollisionGroups(BALL_GROUPS),
        this.body,
      )
      this.restitution = zorbBounce.value
      this.applied = 0
      this.appliedFriction = ZORB_FRICTION
    }
    // Vehicle.js 175-176: Lerp(scale, target, fixedDeltaTime), then stop within .01 of scale
    // (.005 of radius).
    if (fast || this.linearOpening) {
      if (this.morphDir !== 1 || this.morphGoal !== this.target) {
        if (this.radius !== this.target && !this.eased) this.beginMorph(1, this.target)
        else if (this.morphDir !== 0) {
          this.morphDir = 0
          if (this.carried) { this.settling = this.morphGoal < this.morphFrom ? -1 : 1; this.settle() }
        }
      }
      if (this.morphDir === 1) {
        const phase = this.morphS + dt / this.morphSeconds
        const progress = phase >= 1 - 4 * Number.EPSILON ? 1 : phase
        const wanted = progress >= 1 ? this.target : this.morphRadius(progress)
        const support = this.support(wanted, terrain)
        if (support) this.supportLiquid = support.liquid
        const growing = this.morphGoal > this.morphFrom
        if (growing) this.releaseDescent()
        const next = growing && !this.linearOpening ? this.openingRoom(wanted, dt, support) : wanted
        if (next !== this.radius) this.carry(next, dt, support)
        else if (this.carried) { this.settling = 1; this.settle(); this.carried = false }
        if (growing && this.linearOpening) this.separateOpening(next, dt)
        this.radius = next
        // Only the original clearance-limited morph maps its remaining radius back to time.
        this.morphS = next === wanted ? progress
          : openEaseInverse((next - this.morphFrom) / (this.target - this.morphFrom), this.lively ? this.easePower : 2)
        if (this.morphS >= 1) {
          this.morphDir = 0
          if (this.carried) this.settling = growing ? 1 : -1
          // On a liquid the pop comes as the field locks; `settle` keeps it (its floor is the pop).
          if (growing) this.liquidPop()
        }
        this.collider.setRadius(Math.max(MIN_RADIUS, this.radius))
      } else this.carried = false
    } else if (this.radius !== this.target && !this.eased) {
      this.radius += (this.target - this.radius) * Math.min(1, dt)
      if (Math.abs(this.radius - this.target) < 0.005) this.radius = this.target
      this.collider.setRadius(Math.max(MIN_RADIUS, this.radius))
    }
    this.fitRock(dt, terrain)
    // Settings.js 1691: zorbPhysics.bounciness = zorbBounce, live. Below BOUNCE_FULL m/s the
    // restitution eases away, to none at BOUNCE_DEAD: the big bounces are untouched and the tail
    // of ever smaller ones ends after a handful instead of running on for half a minute.
    this.restitution = zorbBounce.value
    const v = this.body.linvel()
    const speedSq = v.x * v.x + v.y * v.y + v.z * v.z
    const ease = speedSq <= BOUNCE_DEAD * BOUNCE_DEAD ? 0
      : speedSq >= BOUNCE_FULL * BOUNCE_FULL ? 1
      : THREE.MathUtils.smoothstep(Math.sqrt(speedSq), BOUNCE_DEAD, BOUNCE_FULL)
    // `raw` holds the last step's input as given, before `hold` masks brake from the controller.
    this.damp += ((this.raw.brakes ? 1 : 0) - this.damp) * Math.min(1, dt / BRAKE_EASE)
    const full = zorbRestitution(this.restitution)
    const e = THREE.MathUtils.lerp(full, Math.min(full, BRAKE_RESTITUTION), this.damp) * ease
    if (Math.abs(e - this.applied) > 0.005) { this.applied = e; this.collider.setRestitution(e) }
  }

  /**
   * Called by the vehicle just before its controller, with `release` just after. Not in the
   * original. While the ball exists the controller sees its mechanisms at rest: `input` is
   * masked (axes zero, brakes off, `special` off), so the buggy's wings, the jet's flight
   * mode and thrust, motors and tracks stay put. (The jet lowers its gear in hover mode, which
   * a masked `special` means; Jet.ts checks `zorbed` for that.) `release` puts the raw input back, so the ball's drive, the
   * network state and anything reading `input` between steps see what was pressed; readers
   * that should go quiet too (audio, effects) check `vehicle.zorbed`. Plasma Tag's `fire`
   * and the `zorb` flag pass through.
   *
   * `special` is a toggle (Space). While zorb mode is on, every change of it is one press, and
   * one press is one hop: an edge test, so remote copies see the owner's hops from the
   * replicated bit with no protocol change. Anything Space deploys is stowed for the whole
   * zorb ride and stays stowed after it (the owner's decision of 15 November 2026): on
   * switching off, `owner` (the local player's input state, null for remote copies and bots)
   * has its `special` cleared, which reaches other clients in the same state message that
   * clears `zorb`.
   */
  hold(input: InputState, owner: InputState | null, dt: number): void {
    if (this.hopCooldown > 0) this.hopCooldown = Math.max(0, this.hopCooldown - dt)
    if (!this.collider) { this.armed = false; this.hopPending = false; return }
    if (!this.on && this.armed && owner) {
      // A close that asked to keep the vehicle's Space mode on keeps it (nothing asks today: Space in the ball hops, issue 527).
      if (KEEP_SPECIAL_ON_EXIT.has(owner)) KEEP_SPECIAL_ON_EXIT.delete(owner)
      else { owner.special = false; input.special = false }
    }
    // An edge only counts once a step has already run with zorb on, so the step that switches
    // it on is never read as a press.
    if (this.on && this.armed && input.special !== this.lastSpecial && !this.tryHop() && this.airborne()) this.buffered = HOP_BUFFER
    // A press just before touching down hops on contact, so it never feels dropped.
    if (this.buffered > 0) { this.buffered -= dt; if (this.on && !this.airborne() && this.tryHop()) this.buffered = 0 }
    this.lastSpecial = input.special
    this.armed = this.on
    const raw = this.raw
    raw.x = input.x; raw.y = input.y; raw.z = input.z; raw.w = input.w
    raw.brakes = input.brakes; raw.special = input.special; raw.fire = input.fire; raw.zorb = input.zorb
    input.x = 0; input.y = 0; input.z = 0; input.w = 0
    input.brakes = false; input.special = false
    this.masked = true
  }

  /** Undo `hold`'s mask once the controller has run. */
  release(input: InputState): void {
    if (!this.masked) return
    this.masked = false
    const raw = this.raw
    input.x = raw.x; input.y = raw.y; input.z = raw.z; input.w = raw.w
    input.brakes = raw.brakes; input.special = raw.special; input.fire = raw.fire; input.zorb = raw.zorb
  }

  /** A press inside the ball: hop if on (or near) the ground or a liquid and off cooldown. */
  /** Off the ground and off any liquid: where a hop needs `zorb.airHops`. */
  private airborne(): boolean { return this.contact <= 0 && !this.onLiquid }

  /** Returns whether it hopped. */
  private tryHop(): boolean {
    if (this.hopCooldown > 0 || (this.radius < this.target * 0.5 && !this.eased)) return false
    if (this.pinned) { this.reopen(); return true }
    if (!zorbAirHops.value && this.airborne()) return false
    this.hopCooldown = zorbHopCooldown.value
    this.hopPending = true
    this.hops++
    this.pulse = 1
    if (pulseListeners.size) { const c = this.centre(pulseCentreScratch); for (const fn of pulseListeners) fn(this, c) }
    return true
  }

  /**
   * The hop's lift, after the controller (so a controller that integrates its own velocity
   * does not overwrite it). Only bodies simulated here.
   *
   * A pop: a velocity change along the surface normal blended with world up (on a slope it
   * kicks the ball off the slope, not straight up), sized so the ball rises `zorb.hopHeight` at
   * any gravity and mass. It brings the upward speed to sqrt(2 g h) and never adds to upward
   * motion beyond that, so a hop timed on a bounce cannot climb higher and higher. Rolling
   * momentum carries on, and a tumble set spinning about the travel direction's side axis makes
   * the vehicle visibly turn over inside the shield through the hop.
   */
  private applyHop(): void {
    // The tumble goes on a step after the lift, once the ball is off the ground: spun while
    // still pressed into it, friction turned some of the lift into rolling.
    if (this.tumble.lengthSq() > 0) {
      if (this.collider && !this.body.isKinematic()) {
        const w = this.body.angvel()
        scratchVec.x = w.x + this.tumble.x; scratchVec.y = w.y; scratchVec.z = w.z + this.tumble.z
        this.body.setAngvel(scratchVec, true)
      }
      this.tumble.set(0, 0, 0)
    }
    if (!this.hopPending) return
    this.hopPending = false
    if (!this.collider || this.body.isKinematic()) return
    const g = Math.max(0.1, -this.world.gravity.y)
    const v = this.body.linvel()
    const launch = Math.sqrt(2 * g * zorbHopHeight.value)
    // contactDir points from the centre to the ground: its reverse is the surface normal.
    const kick = hopKick.set(0, 1, 0)
    if (this.contact > 0) kick.addScaledVector(this.contactDir, -1)
    kick.normalize()
    if (kick.y < 0.5) kick.set(0, 1, 0)
    // The vehicle rises the slider's height: sqrt(2 g h), plus the one step of gravity the
    // integrator takes off before it leaves the ground. The ball around it swings by up to the
    // keel offset (0.35 m) with the tumble.
    const s = Math.max(0, launch + g * FIXED_DT - v.y) / kick.y
    if (s > 0) {
      const m = this.body.mass() * s
      scratchVec.x = kick.x * m; scratchVec.y = kick.y * m; scratchVec.z = kick.z * m
      this.body.applyImpulse(scratchVec, true)
      // Not a collision: keep the hop out of the impact flare (`observe`).
      this.lastVelocity.addScaledVector(kick, s)
      this.tumble.copy(this.tumbleFor(v, Math.min(1, s / launch)))
    }
  }

  /** Tumble: a forward roll about the side axis of travel (of the body's own side at rest). */
  private tumbleFor(v: { x: number; z: number }, share: number): THREE.Vector3 {
    const travel = hopTravel.set(v.x, 0, v.z)
    if (travel.lengthSq() < 1) { const r = this.body.rotation(); travel.set(0, 0, -1).applyQuaternion(tmpQ.set(r.x, r.y, r.z, r.w)).setY(0) }
    if (travel.lengthSq() < 1e-6) return hopTumble.set(0, 0, 0)
    return hopTumble.copy(travel.normalize()).cross(hopUp).multiplyScalar(-HOP_TUMBLE * share)
  }

  /**
   * VehicleMe.js 80-87, owner only: while any steering input is held, push the ball along the
   * camera's horizontal axes and spin it the way it should roll.
   *
   *   AddForce(Scale((1,0,1), cam.TransformDirection((x * max(0, speed + agility), 0, y * speed))), Acceleration)
   *   AddTorque(cam.TransformDirection((y, 0, -x)) * speed, Acceleration)
   *
   * `view` is the camera's world rotation (three.js convention, looking down its -Z).
   */
  private clampAngvel(w: { x: number; y: number; z: number }, alwaysWrite = true): void {
    const cap = Math.max(0.1, zorbMaxSpin.value)
    const magSq = w.x * w.x + w.y * w.y + w.z * w.z
    if (magSq > cap * cap) {
      const scale = cap / Math.sqrt(magSq)
      scratchVec.x = w.x * scale; scratchVec.y = w.y * scale; scratchVec.z = w.z * scale
      this.body.setAngvel(scratchVec, true)
    } else if (alwaysWrite) {
      this.body.setAngvel(w, true)
    }
  }

  /** Cap angular speed after a physics step so steep slopes and impacts cannot spin past zorb.maxSpin. */
  capSpin(kinematic?: boolean): void {
    if (!this.on || !this.collider || (kinematic ?? this.body.isKinematic())) return
    this.clampAngvel(this.body.angvel(), false)
  }

  /** Apply pure-marble angular damping and spin ceiling while zorbed so all vehicles roll consistently. */
  dampMotion(dt: number, kinematic?: boolean): void {
    if (!this.collider) return
    const grip = this.on && this.raw.brakes && this.contact > 0 && !this.onLiquid && !this.hopPending
      ? zorbAnchor.value * 0.1 * this.damp : 0
    const friction = Math.max(ZORB_FRICTION, grip)
    const f32 = Math.fround(friction)
    if (this.appliedFriction !== f32) { this.appliedFriction = f32; this.collider.setFriction(friction) }
    if (!this.on || (kinematic ?? this.body.isKinematic())) return
    let brakeAcceleration = 0
    if (grip > 0 && dt > 0) {
      const normal = tmpN.copy(this.contactDir).negate().normalize()
      if (!normal.lengthSq()) normal.set(0, 1, 0)
      const gravity = this.world.gravity
      const mass = this.body.mass()
      const velocity = this.body.linvel()
      const force = this.body.userForce()
      brakeAcceleration = grip * Math.max(0, -gravity.y * normal.y)
      // Cancel at most one step of tangent momentum, including gravity and wind.
      tmpV.set(velocity.x, velocity.y, velocity.z).multiplyScalar(1 / dt)
      tmpV.addScaledVector(force, 1 / mass).add(gravity).projectOnPlane(normal)
      tmpV.clampLength(0, brakeAcceleration).multiplyScalar(-mass)
      this.body.addForce(tmpV, true)
    }
    const cap = Math.max(0.1, zorbMaxSpin.value)
    const w = this.body.angvel()
    const wSq = w.x * w.x + w.y * w.y + w.z * w.z
    if (wSq === 0) return
    let brakeDrag = 0
    if (brakeAcceleration > 0) {
      const rimSpeed = this.radius * Math.sqrt(wSq)
      if (rimSpeed > 0) brakeDrag = brakeAcceleration * dt / rimSpeed
    }
    const drag = Math.max(0, 1 - zorbSpinDrag.value * dt - brakeDrag)
    const x = w.x * drag, y = w.y * drag, z = w.z * drag
    const magSq = x * x + y * y + z * z
    if (magSq > cap * cap) {
      const scale = cap / Math.sqrt(magSq)
      scratchVec.x = x * scale; scratchVec.y = y * scale; scratchVec.z = z * scale
      this.body.setAngvel(scratchVec, true)
    } else if (drag < 1) {
      scratchVec.x = x; scratchVec.y = y; scratchVec.z = z
      this.body.setAngvel(scratchVec, true)
    }
  }

  drive(input: { x: number; y: number }, view: THREE.Quaternion, dt: number, kinematic?: boolean): void {
    if (!this.on || !this.collider || (!input.x && !input.y) || (kinematic ?? this.body.isKinematic())) return
    const speed = zorbSpeed.value
    const side = input.x * Math.max(0, speed + zorbAgility.value)
    tmpV.set(side, 0, -input.y * speed).applyQuaternion(view)
    tmpV.y = 0
    const mass = this.body.mass()
    scratchVec.x = tmpV.x * mass; scratchVec.y = 0; scratchVec.z = tmpV.z * mass
    this.body.addForce(scratchVec, true)
    // Unity camera-local torque (y, 0, -x) mirrored to our frame is (-y, 0, -x). ForceMode
    // Acceleration ignores inertia, so it is an angular velocity change, as in UnityBody.
    tmpV.set(-input.y, 0, -input.x).applyQuaternion(view).multiplyScalar(speed * dt)
    const w = this.body.angvel()
    scratchVec.x = w.x + tmpV.x; scratchVec.y = w.y + tmpV.y; scratchVec.z = w.z + tmpV.z
    this.clampAngvel(scratchVec)
  }

  /**
   * Liquids while zorbed, in place of `applyVehicleLiquid` (not in the original, whose zorb ball
   * simply sank with the vehicle's own float code). The shared liquid pass measures immersion at
   * the body origin, which is the ball centre: in liquid deeper than the radius it cancelled the
   * drive and held the ball under the surface for good. A metres-wide force field full of air
   * floats instead: a damped support keeps its base about ZORB_FLOAT_DEPTH under the surface,
   * and a drag (thicker in lava) still lets the drive push it across and out. The vehicle inside
   * is shielded, so it neither heats nor counts as stuck. Kinematic copies only reset state.
   * Runs after the controller on every zorbed step, so it also gives a pending hop its lift.
   */
  float(
    terrain: ZorbLiquidTerrain,
    state: LiquidState,
    dt: number,
    knownPos?: { x: number; y: number; z: number },
    knownRot?: { x: number; y: number; z: number; w: number },
    kinematic?: boolean,
  ): void {
    this.applyHop()
    state.lavaDepth = 0
    state.stuck = false
    if (state.heat > 0) state.heat = Math.max(0, state.heat - dt / lavaCoolingTime.value)
    state.wingLiftAvailable = false
    state.wingLiftSurface = -Infinity
    state.wingLiftSpeed = 0
    state.wingLaunchSpeed = 0
    state.fastWingContact = false
    state.wasImmersed = false
    this.skimming = 0
    if (!this.collider) { this.onLiquid = false; return }
    const p = this.centre(tmpC, knownPos, knownRot)
    const surface = terrain.liquidHeightAt?.(p.x, p.z) ?? -Infinity
    const r = Math.max(MIN_RADIUS, this.radius)
    this.onLiquid = surface - (p.y - r) > -HOP_LIQUID_REACH
    if (kinematic ?? this.body.isKinematic()) return
    const kind = Number.isFinite(surface) ? liquidKind(terrain as Terrain, p.x, p.z) : null
    if (!kind) return
    // Skipping lift first; the bulk drag and heave damping below give way to it by its share.
    const bulk = 1 - this.skim(terrain, kind, p, r, surface)
    if(kind === 'water' && waterSinking.value){
      applyWaterForces(this.body,this.world,terrain as Terrain,'zorb',dt,r,p,bulk)
      return
    }
    const depth = surface - (p.y - r)
    if (depth <= 0) return
    const g = -this.world.gravity.y
    const v = this.body.linvel()
    const mass = this.body.mass()
    // Weight is carried at the float depth; deeper pushes up harder, capped at 3 g.
    const lift = Math.min(3, depth / ZORB_FLOAT_DEPTH) * g - v.y * 2.5 * bulk
    const wet = Math.min(1, depth / ZORB_FLOAT_DEPTH)
    const drag = (kind === 'lava' ? lavaViscosity.value : 1.2) * 0.15 * wet * bulk
    scratchVec.x = -v.x * drag * mass; scratchVec.y = Math.max(0, lift) * mass; scratchVec.z = -v.z * drag * mass
    this.body.addForce(scratchVec, true)
  }

  /**
   * Apply `zorbSkimAt` for the liquid under the ball and return its share of the support.
   * Pushes at the centre of mass: the
   * vehicle inside hangs from the ball, and a push at the ball's base would only spin it.
   */
  private skim(terrain: ZorbLiquidTerrain, kind: string, p: THREE.Vector3, r: number, surface: number): number {
    // Reject well-airborne balls before crossing Rapier WASM FFI for mass/linvel/gravity.
    if (!(r > 0) || p.y - surface > r * 3) return 0
    const mass = this.body.mass()
    const f = zorbSkimAt(terrain, kind, p, r, surface, this.body.linvel(), -this.world.gravity.y, mass, skimOut)
    if (!Number.isFinite(f.x + f.y + f.z + f.share)) return 0
    if (f.depth > 0) {
      scratchVec.x = f.x * mass; scratchVec.y = f.y * mass; scratchVec.z = f.z * mass
      this.body.addForce(scratchVec, true)
    }
    this.skimming = f.share
    return f.share
  }

  /** Sync tracked velocity across a portal transit or teleport so rotated exit velocity never triggers a fake collision impact. */
  syncVelocity(velocity: THREE.Vector3): void {
    if (!this.collider) { this.hasVelocity = false; this.impact = 0; return }
    if (Number.isFinite(velocity.x + velocity.y + velocity.z)) {
      this.lastVelocity.copy(velocity)
      this.hasVelocity = true
    } else {
      this.hasVelocity = false
    }
    this.impact = 0
  }

  /**
   * After the physics step: measure impacts and ground contact for the shield. Works from the
   * body's motion, so remote copies (often kinematic, which Rapier gives no terrain contacts)
   * flare too. RamoSphere.js OnCollisionEnter uses the contact's normal approach speed; the
   * velocity change outside gravity stands in for it, divided by (1 + e) for the rebound.
   */
  observe(velocity: THREE.Vector3, centre: THREE.Vector3, gravity: { x: number; y: number; z: number }, dt: number, terrain: ZorbTerrain): void {
    if (!this.collider) { this.hasVelocity = false; this.contact = 0; this.sail = 0; return }
    if (!Number.isFinite(velocity.x + velocity.y + velocity.z + centre.x + centre.y + centre.z) || !Number.isFinite(dt) || !(dt > 0)) return
    // Closing: the shrinking ball lowering the car, and the car settling onto its wheels or a
    // slope, are not blows. Flaring for them lit the fading shield up again (the owner's
    // "flash where it turns green and gets larger and then smaller" when closing).
    if (this.hasVelocity && this.on) {
      tmpN.copy(velocity).sub(this.lastVelocity)
      tmpN.x -= gravity.x * dt; tmpN.y -= gravity.y * dt; tmpN.z -= gravity.z * dt
      const denom = 1 + this.restitution * 0.5
      const thresh = 3 * denom
      const lenSq = tmpN.lengthSq()
      // RamoSphere.js: `if(i > 3)` flares the shield; squared-threshold skips sqrt on ~99% of steps.
      if (lenSq > thresh * thresh) {
        const i = Math.sqrt(lenSq) / denom
        this.impact = Math.max(this.impact, i); this.impacts++
      }
    }
    this.lastVelocity.copy(velocity)
    this.hasVelocity = true
    const groundY = terrain.heightAt(centre.x, centre.z)
    const minRad = Math.max(MIN_RADIUS, this.radius)
    if (centre.y < groundY - minRad - 1.5) {
      // Beneath the exterior heightfield (inside a #705 cavern or under a stacked crossing):
      // probe the real 3D Rapier floor below instead of pinning contact=1 to the mountain roof above.
      const hit = this.carryRays.cast(
        this.world, centre, this.carryRay.dir, minRad + 0.65, true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, CARRY_GROUPS, this.body,
      )
      if (hit) {
        const up = Math.max(CARRY_MIN_UP, hit.normal.y)
        const gap = hit.timeOfImpact * up - minRad
        this.contact = THREE.MathUtils.clamp(1 - gap / 0.6, 0, 1)
        tmpN.set(hit.normal.x, hit.normal.y, hit.normal.z)
      } else {
        this.contact = 0
      }
    } else if (centre.y - groundY > (minRad + 0.6) * 3) {
      // Skip 3-4 terrain normal height samples when the ball is well airborne (even above steep cliffs).
      this.contact = 0
    } else {
      terrain.normalAt(centre.x, centre.z, tmpN)
      const gap = (centre.y - groundY) * tmpN.y - minRad
      this.contact = THREE.MathUtils.clamp(1 - gap / 0.6, 0, 1)
    }
    const step = dt / zorbSailTime.value
    this.sail = this.contact > 0 ? Math.max(0, this.sail - step) : Math.min(1, this.sail + step)
    if (this.contact > 0) this.contactDir.copy(tmpN).negate()
  }

  /** World position of the ball centre from the body's pose. */
  centre(
    out: THREE.Vector3,
    knownPos?: { x: number; y: number; z: number },
    knownRot?: { x: number; y: number; z: number; w: number },
  ): THREE.Vector3 {
    const r = knownRot ?? this.body.rotation()
    const t = knownPos ?? this.body.translation()
    const ox = this.offset.x, oy = this.offset.y, oz = this.offset.z
    const qx = r.x, qy = r.y, qz = r.z, qw = r.w
    const tx = 2 * (qy * oz - qz * oy)
    const ty = 2 * (qz * ox - qx * oz)
    const tz = 2 * (qx * oy - qy * ox)
    return out.set(
      t.x + ox + qw * tx + (qy * tz - qz * ty),
      t.y + oy + qw * ty + (qz * tx - qx * tz),
      t.z + oz + qw * tz + (qx * ty - qy * tx),
    )
  }

  /** Read and clear the strength of a hop's pulse not yet shown. */
  takePulse(): number {
    const p = this.pulse
    this.pulse = 0
    return p
  }

  /** Read and clear the strongest impact since the last call. */
  takeImpact(): number {
    const i = this.impact
    this.impact = 0
    return i
  }

  /** Remove the collider; safe to call repeatedly. */
  remove(): void {
    this.releaseOpeningCarry()
    this.linearOpening = false
    if (this.collider) {
      // The body may already be gone when its vehicle is disposed.
      if (this.world.getCollider(this.collider.handle)) this.world.removeCollider(this.collider, true)
      this.collider = null
    }
    this.radius = 0
    this.guarding = false
    this.eased = this.pinned = false
    this.wedgedFor = this.clearFor = 0
    this.on = false
    this.hasVelocity = false
    this.masked = false
    this.armed = false
    this.hopPending = false
    this.tumble.set(0, 0, 0)
    this.buffered = 0
    this.damp = 0
    this.onLiquid = false
    // Nothing of this ball carries to the next one (a fresh world, see Vehicle.resetForWorld).
    this.hopCooldown = 0
    this.pulse = 0
    this.lastSpecial = false
    this.shrinkSpeed = 0
    this.sail = 0
    this.contact = 0
    this.tetherContact = 0
    this.tetherHold = 0
    this.impact = 0
    this.morphDir = 0
    this.carriedDescent = 0
    this.morphS = 0
    this.carried = false
    this.settling = 0
    this.lively = false
    this.popShare = 0
    this.supportLiquid = false
  }
}

// ---------------------------------------------------------------------------------------------
// Visual: one additive sphere per zorbed vehicle, sharing one unified material and one geometry.
// ---------------------------------------------------------------------------------------------

/** Brightness calibration for our tone mapped pipeline; Unity 2 drew it untonemapped. */
const SHIELD_GAIN = 3.6
/** How much of the scene behind the shield its brightest parts hold back, so the tint reads in daylight. */
const SHIELD_COVER = 2.4
/** ForceField _Offset advances .1 per second over a 4x tiled texture's v; on the unit sphere that
 * is about .1 * pi radians of latitude per second. */
const SCROLL_RATE = 0.1 * Math.PI
/** Noise frequency on the unit direction, about the feature size of the 4x tiled Plasma.png. */
const PATTERN_SCALE = 3.2

export interface ShieldData {
  tint: THREE.Color; alpha: number; contact: number; contactDir: THREE.Vector3
  /** Active Energy Grapple outer-shell contact intensity and outward unit direction (#515). */
  tether?: number
  tetherDir?: THREE.Vector3
  /**
   * When 1, only the localized energy patch around `tetherDir` is visible and the rest of the
   * shell is completely invisible (used by tight planetary wildlife shields). Default 0 (full Zorb).
   */
  impactOnly?: number
  /** Cosine radius of the expanding impact shock ring when `impactOnly` is 1 (sweeps 0.98 -> 0.58). */
  impactRing?: number
  /** The morph shell (`zorbMorph` mode of `shieldMaterial`): how much of the shell has unfolded, 0 to 1. */
  fold?: number
  /** Its brightness now: the morph's own envelope times `zorb.morphGlow`. */
  morphLight?: number
  /** Closing now: from inside, its light is held to `zorb.closeRide`. */
  closing?: boolean
  /** Share of its light that has come up for the driver so far: a close rises more slowly from the seat. */
  seatRise?: number
  /** The vehicle it is round, to tell the driver's own eye from anyone else's. */
  owner?: THREE.Object3D | null
  /** Its look, a `zorb.morph` value 1 to 3, and `zorb.morphDetail`. */
  morphStyle?: number
  morphDetail?: number
  /** 1 for Minimal or distant (>120 m) shields that skip plasma noise; 0 for full plasma marble. */
  cheap?: number
}
const shieldData = (object: THREE.Object3D | null | undefined): ShieldData | undefined =>
  object?.userData.zorbShield as ShieldData | undefined

/** The Ramp.png facing-ratio curve: white below .08, falling to .14 by .78 (sampled from the asset). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const zorbHermite = (x: any, e0: number | any, invSpan: number): THREE.Node<'float'> => {
  const t = clamp(e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan), 0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const zorbInvHermite = (x: any, e1: number | any, invSpan: number): THREE.Node<'float'> =>
  float(1).sub(zorbHermite(x, e1, invSpan))

const facingRamp = Fn(() => {
  const out = float(0.14).toVar()
  const facing = abs(dot(normalView, positionViewDirection)).toVar()
  If(facing.lessThan(0.78), () => {
    If(facing.greaterThan(0.08), () => {
      out.assign(mix(float(0.14), float(1), zorbInvHermite(facing, 0.08, 1 / 0.7)))
    }).Else(() => {
      out.assign(1)
    })
  })
  return out
})

/** Half width of a morph front's soft edge, as a fraction of its sweep. */
const MORPH_EDGE = 0.07
/** Meridian ribs in a quarter turn, lattice cells across the ball, and petals, at `zorb.morphDetail` 1. */
const MORPH_RIBS = 4
const MORPH_CELLS = 6.5
const MORPH_PETALS = 6
/** How far (of the ball's height) the gaps between petals trail the petals' tips. */
const PETAL_LAG = 0.3
/** Seconds the morph's light takes to fade to about a third once the shell is whole. */
const MORPH_AFTERGLOW = 0.16
/** Closing, the morph's light climbs at this rate from inside, per second; from outside at 40, as it opens. */
const MORPH_CLOSE_RISE = 12
/** The plasma shield stays dark until the morph has unfolded this much, then comes up at MORPH_SHIELD_RISE per second. */
const MORPH_SHIELD_HOLD = 0.6
const MORPH_SHIELD_RISE = 8
/** Closing, the plasma shield fades this many times in the morph's time. */
const MORPH_SHIELD_FADE = 5
/** Springy opening: the morph's light starts at this share and climbs to the lock flash as the field closes over. */
const LOCK_LIGHT_START = 0.75
/** The lock wobble's spring: angular frequency (rad/s) and damping ratio, a couple of soft rings over about a third of a second. */
const WOBBLE_OMEGA = 17
const WOBBLE_DAMPING = 0.3
/** Longest step the wobble's spring integrates at once; a long frame is cut into steps of this. */
const WOBBLE_STEP = 1 / 120
/** Share of `zorb.lockFlash` the plasma shield flares by at the lock. */
const LOCK_SHIELD_FLARE = 0.5

const _eye = new THREE.Vector3(), _centre = new THREE.Vector3()
/**
 * The unfolding shell sweeps past the driver's own eye as the ball opens and closes. Share of its
 * light to draw, 0 to 1: none as it passes the camera, all of it from 1.6 m off. A closing shell
 * lights every cell round the driver at once, so from inside it is held to `inside` of that (#825).
 * A camera well outside the ball gets 1, or `outside` when it is the driver's own, passed by the shell.
 */
export function clearOfEye(object: THREE.Object3D | null | undefined, camera: THREE.Camera | null | undefined, inside = 1, outside = 1): number {
  if (!object || !camera) return 1
  const radius = Math.hypot(object.matrixWorld.elements[0], object.matrixWorld.elements[1], object.matrixWorld.elements[2])
  const gap = _eye.setFromMatrixPosition(camera.matrixWorld).distanceTo(_centre.setFromMatrixPosition(object.matrixWorld)) - radius
  return Number.isFinite(gap) ? THREE.MathUtils.smoothstep(Math.abs(gap), 0.1, 1.6) * (gap < 0 ? inside : outside) : 1
}
/** How much of the morph's light this camera is shown: all of it, but for the driver as the ball closes. */
export function morphLightSeen(object: THREE.Object3D | null | undefined, camera: THREE.Camera | null | undefined): number {
  const d = shieldData(object), rise = d?.seatRise ?? 1
  return clearOfEye(object, camera, d?.closing ? zorbCloseRide.value * rise : 1, d?.owner && camera?.userData.seat === d.owner ? rise : 1)
}

/**
 * Unified Zorb force-field and morph-shell material (#151, #226, #445): one shared pipeline covers
 * the plasma shield (full and cheap/distant modes), all three morph looks (`zorb.morph` 1 to 3),
 * and both water halves (`waterHalfWeight 'auto'`), switched per draw via per-object uniforms.
 *
 * The morph shell (`object.userData.zorbMorph = true`) turns in the vehicle's own frame so it
 * starts from and returns to the wings; all three looks are a soft front crossing the ball
 * (`fold` 0 to 1) with light behind it that fades as it ages:
 *  1. Meridian fold: sweeps from the wing plane around the nose-to-tail axis, leaving longitude ribs.
 *  2. Lattice bloom: sweeps from the wing belt to both poles, lighting a hexagonal lattice cell by cell.
 *  3. Petal unfurl: petals rise from under the floor with a quarter twist and close over the roof.
 *
 * Soft throughout (docs/ART-STYLE.md section 7): every front is a wide falloff wobbled by a
 * slow noise, lines are faded before they pinch at a pole or thin to a pixel, and nothing has
 * a hard silhouette.
 */
function shieldMaterial(half: 'near' | 'far' | 'auto'): THREE.MeshBasicNodeMaterial {
  const isMorph = uniform(0).onObjectUpdate(({ object }) => object?.userData.zorbMorph ? 1 : 0)
  const tint = uniform(new THREE.Color()).onObjectUpdate(({ object }) => shieldData(object)?.tint)
  const alpha = uniform(0).onObjectUpdate(({ object }) => shieldData(object)?.alpha ?? 0)
  const contact = uniform(0).onObjectUpdate(({ object }) => shieldData(object)?.contact ?? 0)
  const contactDir = uniform(new THREE.Vector3(0, -1, 0)).onObjectUpdate(({ object }) => shieldData(object)?.contactDir)
  const tether = uniform(0).onObjectUpdate(({ object }) => {
    const d = shieldData(object)
    return d?.impactOnly ? -(d.impactRing ?? 0.95) : (d?.tether ?? 0)
  })
  const tetherDir = uniform(new THREE.Vector3(0, 1, 0)).onObjectUpdate(({ object }) => shieldData(object)?.tetherDir)
  const isCheap = uniform(0).onObjectUpdate(({ object }) => shieldData(object)?.cheap ?? 0)
  const fold = uniform(0).onObjectUpdate(({ object }) => shieldData(object)?.fold ?? 0)
  const light = uniform(0).onObjectUpdate(({ object, camera }) => (shieldData(object)?.morphLight ?? 0) * morphLightSeen(object, camera))
  const style = uniform(1).onObjectUpdate(({ object }) => shieldData(object)?.morphStyle ?? 1)
  const detail = uniform(1).onObjectUpdate(({ object }) => shieldData(object)?.morphDetail ?? 1)
  // Shared per-vertex noise varying on the 64x32 unit sphere:
  //  - morph (`isMorph = 1`): `.x` holds slow drifting wisp noise (freq 2.3), skipping domain warp.
  //  - full shield (`isMorph = 0, isCheap = 0`): `.xyz` holds domain warp (freq 1.92), halving
  //    fragment 3D Perlin noise cost (3 vs 6) and skipping morph wisp noise.
  //  - cheap/distant (>120 m) shield (`isMorph = 0, isCheap = 1`): skips both vertex noises.
  const vZorbAux = Fn(() => {
    const out = vec3(0).toVar()
    If(isMorph.greaterThan(0.5), () => {
      out.x.assign(fastNoise3(positionLocal.mul(2.3).add(vec3(0, time.mul(0.6), time.mul(-0.4)))))
    }).ElseIf(isCheap.lessThan(0.5), () => {
      const vP = positionLocal.mul(PATTERN_SCALE).add(vec3(0, time.mul(SCROLL_RATE * PATTERN_SCALE), 0))
      out.assign(mx_noise_vec3(vP.mul(0.6).add(vec3(time.mul(0.07), 0, time.mul(-0.05)))))
    })
    return out
  })().toVarying('vZorbAux')
  const w = MORPH_EDGE
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type N = any
  // Guard shared waterHalfWeight, plasma fBM, and morph styles behind the active uniform envelope
  // so transparent draws skip the 10-sine wave split check and inactive modes skip the other branch.
  const zorbEval: N = Fn(() => {
    const out = vec3(0, 0, 0).toVar() // (hot, strength, waterWeight)
    // isMorph, alpha, light, and style are per-object uniforms (never copied into a var<function>),
    // so dir normalization and style-2 fwidth stay in strict WGSL uniform control flow.
    const active = mix(alpha, light, isMorph)
    If(active.greaterThan(0.001), () => {
      // Shield keeps world rotation identity (local pos = world dir, no UVs / pole pinching);
      // morph turns with the vehicle (x across wings, y up through roof, z nose to tail).
      const dir = positionLocal.mul(inverseSqrt(positionLocal.dot(positionLocal).max(1e-8))).toVar()
      const dirFootprint: N = float(0).toVar()
      If(isMorph.greaterThan(0.5).and(abs(style.sub(2)).lessThan(0.5)), () => {
        dirFootprint.assign(length(fwidth(dir)))
      })
      const wHalf = waterHalfWeight(positionWorld, half).toVar()
      If(wHalf.greaterThan(0.001), () => {
        If(isMorph.greaterThan(0.5), () => {
          const wisp: N = vZorbAux.x
          /** For a sweep coordinate `u` (0 where the front starts, `span` where it ends): covered, the front's glow, and light that fades behind it. */
          const sweep = (u: N, span: number) => {
            const at: N = u.add(wisp.mul(0.035)).toVar()
            const front: N = fold.mul(span + 4 * w).sub(2 * w).toVar()
            const covered: N = float(0).toVar()
            // Outside the thin [front - w, front + w] band (~85% of sphere), covered is 0 or 1 without Hermite.
            const frontLo: N = front.sub(w).toVar()
            If(at.lessThan(front.add(w)), () => {
              If(at.greaterThan(frontLo), () => {
                covered.assign(zorbInvHermite(at, frontLo, 1 / (2 * w)))
              }).Else(() => {
                covered.assign(1)
              })
            })
            const d: N = at.sub(front).mul(1 / w).toVar()
            const d2: N = d.mul(d).toVar()
            const edge: N = float(0).toVar()
            // exp(-12.25) < 5e-6: skip exp() on ~85% of sphere away from the thin morph edge.
            If(d2.lessThan(12.25), () => { edge.assign(exp(d2.negate())) })
            const behind: N = max(front.sub(at), 0).toVar()
            const trail: N = float(0).toVar()
            // exp(-12.25) < 5e-6: skip exp() once well behind the morph front.
            If(covered.greaterThan(0.001).and(behind.lessThan(3.5)), () => { trail.assign(exp(behind.mul(-3.5))) })
            const fresh = () => {
              const fVal: N = float(0).toVar()
              If(covered.greaterThan(0.001).and(behind.lessThan(1.4)), () => { fVal.assign(exp(behind.mul(-9))) })
              return fVal
            }
            return { covered, edge, trail, fresh }
          }
          const pat = vec2(0, 0).toVar()
          If(abs(style.sub(1)).lessThan(0.5), () => {
            // 1. Meridian fold: angle around the nose to tail axis, 0 on the wing plane, 1 at the roof.
            const turn: N = atan(abs(dir.y), abs(dir.x).add(1e-4)).toVar()
            const a = sweep(turn.mul(2 / Math.PI), 1)
            const meridian: N = float(0).toVar()
            If(a.edge.greaterThan(0.001).or(a.covered.greaterThan(0.001)), () => {
              // Ribs of longitude, faded where they run together at the nose and tail.
              // Away from the poles (dir.z^2 <= 0.84, ~84% of sphere), axial >= 0.4 so hub == 1 (skip sqrt + Hermite).
              const dz2: N = dir.z.mul(dir.z).toVar()
              const hub: N = float(1).toVar()
              If(dz2.greaterThan(0.84), () => {
                hub.assign(zorbHermite(sqrt(max(float(1).sub(dz2), 0)), 0.04, 1 / 0.36))
              })
              const body: N = float(0).toVar()
              If(a.covered.greaterThan(0.001), () => {
                const ribBase: N = cos(turn.mul(round(detail.mul(MORPH_RIBS)).mul(2))).mul(0.5).add(0.5).toVar()
                const r2: N = ribBase.mul(ribBase).toVar()
                const ribs: N = r2.mul(r2).mul(r2).mul(ribBase)
                const run: N = sin(dir.z.mul(8).sub(time.mul(13))).mul(0.25).add(0.75)
                body.assign(a.covered.mul(ribs.mul(run).mul(hub).mul(a.trail.mul(0.95).add(0.22)).add(0.05)))
              })
              meridian.assign(a.edge.mul(1.5).mul(hub).add(body))
            })
            pat.assign(vec2(a.edge, meridian))
          }).ElseIf(abs(style.sub(2)).lessThan(0.5), () => {
            // 2. Lattice bloom: height from the belt, either way.
            const b = sweep(abs(dir.y), 1)
            const bloom: N = float(0).toVar()
            // Skip triplanar hexCell evaluations on uncovered sphere regions ahead of the morph front,
            // and when both sub-pixel lattice fade and panel flash have vanished.
            If(b.edge.greaterThan(0.001).or(b.covered.greaterThan(0.001)), () => {
              const footprint: N = dirFootprint.mul(detail).mul(MORPH_CELLS).toVar()
              const footFade: N = float(0).toVar()
              If(footprint.lessThan(0.7), () => {
                If(footprint.greaterThan(0.3), () => { footFade.assign(zorbInvHermite(footprint, 0.3, 2.5)) })
                  .Else(() => { footFade.assign(1) })
              })
              const freshVal: N = b.fresh().toVar()
              const lattice: N = float(0).toVar()
              const panel: N = float(0).toVar()
              If(footFade.greaterThan(0.001).or(freshVal.greaterThan(0.001)), () => {
                const aDir: N = abs(dir).toVar()
                const n2: N = aDir.mul(aDir).toVar()
                const n4: N = n2.mul(n2).toVar(), tri: N = n4.mul(float(1).div(n4.x.add(n4.y).add(n4.z))).toVar()
                const cell: N = dir.mul(detail.mul(MORPH_CELLS)).toVar()
                const wall = float(0).toVar()
                If(tri.x.greaterThan(0.001), () => { wall.addAssign(hexCell(cell.zy).x.mul(tri.x)) })
                If(tri.y.greaterThan(0.001), () => { wall.addAssign(hexCell(cell.xz).x.mul(tri.y)) })
                If(tri.z.greaterThan(0.001), () => { wall.addAssign(hexCell(cell.xy).x.mul(tri.z)) })
                If(footFade.greaterThan(0.001).and(wall.lessThan(0.085)), () => {
                  lattice.assign(zorbInvHermite(wall, 0, 1 / 0.085).mul(footFade))
                })
                // A cell flashes whole as the front reaches it, then only its walls stay lit.
                If(freshVal.greaterThan(0.001).and(wall.greaterThan(0.02)), () => {
                  const ph: N = float(1).toVar()
                  If(wall.lessThan(0.3), () => { ph.assign(zorbHermite(wall, 0.02, 1 / 0.28)) })
                  panel.assign(ph.mul(freshVal).mul(0.5))
                })
              })
              bloom.assign(b.edge.mul(lattice.mul(1.2).add(0.45)).add(b.covered.mul(lattice.mul(b.trail.mul(1.3).add(0.28)).add(panel).add(0.04))))
            })
            pat.assign(vec2(b.edge, bloom))
          }).Else(() => {
            // 3. Petal unfurl: height from the floor, the petals' centres leading the gaps between them.
            const rise: N = dir.y.mul(0.5).add(0.5).toVar()
            // The petals run together into a plain ring where they meet at the floor and the roof.
            // Away from poles (dir.y^2 <= 0.75, ~75% of sphere), crown == 1 (skip sqrt + Hermite).
            const dy2: N = dir.y.mul(dir.y).toVar()
            const crown: N = float(1).toVar()
            If(dy2.greaterThan(0.75), () => {
              crown.assign(zorbHermite(sqrt(max(float(1).sub(dy2), 0)), 0.08, 1 / 0.42))
            })
            const petal: N = float(0.5).toVar()
            If(crown.greaterThan(0.001), () => {
              const around: N = atan(dir.x, dir.z).add(rise.mul(Math.PI / 2))
              petal.assign(mix(float(0.5), cos(around.mul(round(detail.mul(MORPH_PETALS)))).mul(0.5).add(0.5), crown))
            })
            const c = sweep(rise.add(float(1).sub(petal).mul(PETAL_LAG)), 1 + PETAL_LAG)
            const unfurl: N = c.edge.mul(1.45).toVar()
            If(c.covered.greaterThan(0.001), () => {
              // Each petal's midrib.
              const p2: N = petal.mul(petal).toVar()
              const p4: N = p2.mul(p2).toVar()
              const midrib: N = p4.mul(p4).mul(petal).mul(crown)
              unfurl.addAssign(c.covered.mul(midrib.mul(c.trail.mul(0.8).add(0.2)).add(petal.mul(c.fresh()).mul(0.3)).add(0.05)))
            })
            pat.assign(vec2(c.edge, unfurl))
          })
          // Seen edge on the shell thickens, as the shield does, but its face keeps more of its light.
          const strengthVal: N = float(0).toVar()
          If(pat.y.greaterThan(0.0001), () => {
            strengthVal.assign(pat.y.mul(facingRamp().mul(0.6).add(0.4)).mul(wisp.mul(0.22).add(0.86)).mul(light))
          })
          out.assign(vec3(pat.x, strengthVal, wHalf))
        }).Else(() => {
          const mask = float(1).toVar()
          const patch = float(0).toVar()
          const tetherPatch = float(0).toVar()
          // Skip ground-contact dot/smoothstep on airborne/hopping zorbs and the 96.5% of the sphere away from contactDir.
          If(contact.greaterThan(0.001), () => {
            const cd = dot(dir, contactDir).toVar()
            If(cd.greaterThan(0.93), () => {
              patch.assign(zorbHermite(cd, 0.93, 1 / 0.07).mul(contact))
            })
          })
          // Grapple tether anchor (tether > 0, #515) OR invisible planetary wildlife impact pulse
          // (tether < 0, where -tether encodes the expanding shock-ring cosine from 0.98 down to 0.58).
          If(tether.lessThan(-0.001), () => {
            const td = dot(dir, tetherDir).toVar()
            const m = clamp(td.sub(0.22).mul(1.5), 0, 1).toVar()
            mask.assign(m.mul(m))
            const rd = td.add(tether).mul(18).toVar()
            tetherPatch.assign(m.mul(1.45).add(exp(rd.mul(rd).negate()).mul(2.3)))
          }).ElseIf(tether.greaterThan(0.001), () => {
            const td = dot(dir, tetherDir).toVar()
            If(td.greaterThan(0.91), () => {
              const core = zorbHermite(td, 0.91, 1 / 0.09).toVar()
              const ringDist = td.sub(0.965).mul(1 / 0.014).toVar()
              const ringSq = ringDist.mul(ringDist).toVar()
              const ringGlow = float(0).toVar()
              If(ringSq.lessThan(9), () => { ringGlow.assign(exp(ringSq.negate())) })
              tetherPatch.assign(core.mul(0.55).add(ringGlow.mul(0.95)).mul(tether))
            })
          })
          const ramp = facingRamp().toVar()
          const luminous = luminousEnergyNode()
          const rimGlow = ramp.mul(ramp).mul(0.28).mul(luminous)
          If(isCheap.greaterThan(0.5), () => {
            // Fresnel only: the ramp at the Plasma texture's mean grey, plus a plain contact glow.
            out.assign(vec3(tetherPatch.mul(0.35), ramp.mul(0.45).add(rimGlow.mul(0.85)).add(patch.mul(0.35)).add(tetherPatch.mul(0.75)).mul(mask).mul(alpha), wHalf))
          }).Else(() => {
            // Plasma.png: grey marble with thin bright ridges. A domain-warped noise field, banded by a
            // sine, gives the same ridged swirl. It scrolls downward at the original rate and the warp
            // drifts slowly, so the pattern swirls rather than just sliding.
            const p = dir.mul(PATTERN_SCALE).add(vec3(0, time.mul(SCROLL_RATE * PATTERN_SCALE), 0)).toVar()
            const n = fastFractal3(p.add(vZorbAux.mul(1.3)), 3, 2, 0.5).toVar()
            const base = float(1).sub(abs(sin(n.mul(10)))).toVar()
            const ridge = base.pow(5).toVar()
            // Inside each ridge, a hair of hotter light (#825).
            const marble = ridge.mul(0.62).add(ridge.pow(4).mul(0.7)).add(n.mul(0.13).add(0.14))
            // Where the ball meets the ground, a grapple tether, or a wildlife shield impact, the ridges brighten into an energy field.
            const totalPatch = patch.mul(ridge.mul(1.3).add(0.1)).add(tetherPatch.mul(ridge.mul(1.0).add(0.65)))
            out.assign(vec3(tetherPatch.mul(0.35), marble.mul(ramp).add(rimGlow).add(totalPatch).mul(mask).mul(alpha), wHalf))
          })
        })
      })
    })
    return out
  })().toVar()
  const hot: N = zorbEval.x
  const strength: N = zorbEval.y
  const weight: N = zorbEval.z
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  })
  material.fog = false
  // Transparent double sided materials otherwise draw back faces then front faces. Additive
  // light without depth writes does not depend on that order, so one draw is enough.
  material.forceSinglePass = true
  // The original was pure additive in an untonemapped frame. Over a sunlit scene here that
  // washes toward white, so the shield also holds back a little of what is behind it
  // (premultiplied: source + destination * (1 - coverage)). The tint then survives at noon,
  // and at night, where there is little behind it, the result is the additive look as before.
  material.blending = THREE.CustomBlending
  material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor
  material.blendSrcAlpha = THREE.OneFactor; material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  // SHIELD_GAIN * luminous HDR bloom lift * hotExposure is constant across the whole sphere: evaluate once per vertex.
  const vZorbGain = hotExposureNode()
    .mul(SHIELD_GAIN)
    .mul(float(1).add(luminousEnergyNode().mul(mix(float(0.85), float(0.35), isMorph))))
    .toVarying('vZorbGain')
  // For the shield (hot = 0) this resolves to tint; for the morph front it runs toward white.
  material.colorNode = mix(tint, vec3(1), clamp(hot.mul(0.4), 0, 0.4)).mul(strength).mul(vZorbGain).mul(weight)
  material.opacityNode = clamp(strength.mul(SHIELD_COVER), 0, 0.7).mul(weight)
  material.userData.cloudedTransparency = true
  material.name = 'zorb-shield' + (half === 'far' ? '-beyond-water' : '')
  // Unfogged (premultiplied): dims with the water as the ball inside does (issue 501).
  return fadeGlowWithWater(material, 'premultiplied')
}

let shared: {
  shield: THREE.MeshBasicNodeMaterial
  geometry: THREE.SphereGeometry
  users: number
} | null = null

function acquireShared() {
  shared ??= {
    // One unified material for shield (full/cheap), morph (all 3 styles), and both water halves:
    // which half a draw is comes from its mesh (waterHalfWeight 'auto'), and morph vs shield and
    // cheap vs full are per-object uniforms, so every mode shares one shader and one pipeline.
    shield: shieldMaterial('auto'),
    geometry: new THREE.SphereGeometry(1, 64, 32),
    users: 0,
  }
  shared.users++
  return shared
}

function releaseShared(): void {
  if (!shared || --shared.users > 0) return
  shared.shield.dispose(); shared.geometry.dispose()
  shared = null
}

/** Shared warmed Zorb shield material and unit sphere geometry, for planetary wildlife shields. */
export function acquireZorbShieldShared(): { shield: THREE.MeshBasicNodeMaterial; geometry: THREE.SphereGeometry } {
  return acquireShared()
}

/** Release a lease obtained from `acquireZorbShieldShared`. */
export function releaseZorbShieldShared(): void {
  releaseShared()
}

const MAX_POOLED_SHIELDS = 2
const pooledShields = new WeakMap<THREE.Object3D, ZorbShield[]>()

/** Acquire a prewarmed ZorbShield for `scene` when available, avoiding live NodeBuilder builds (#408). */
export function acquireZorbShield(scene: THREE.Object3D): ZorbShield {
  const pool = pooledShields.get(scene)
  while (pool && pool.length > 0) {
    const shield = pool.pop()!
    if (!shield.isDisposed) {
      shield.activateFromPool(scene)
      return shield
    }
  }
  return new ZorbShield(scene)
}

/** Return a faded ZorbShield to its scene pool, or dispose it if no pool is active or full. */
export function releaseZorbShield(shield: ZorbShield): void {
  if (shield.isDisposed) return
  const pool = pooledShields.get(shield.targetScene)
  if (pool && pool.length < MAX_POOLED_SHIELDS) {
    shield.resetForPool()
    pool.push(shield)
    return
  }
  shield.dispose()
}

/** Real shield layout for local and remote Zorbs (shield + morph unified in one pipeline). Keep one
 * material lease for the session so the last fading shield cannot evict the warm state. */
export function warmZorbShields(game: Game): System {
  let materials: ReturnType<typeof acquireShared> | undefined = acquireShared()
  const pool: ZorbShield[] = []
  pooledShields.set(game.scene, pool)
  const initialShield = new ZorbShield(game.scene)
  initialShield.resetForPool()
  pool.push(initialShield)
  // Dedicated hidden warm anchors keep both the full and shed/quality post-target RenderObjects
  // alive in Three's WebGPU nodeBuilderCache/Pipelines across target switches and final entry
  // redraws so first local or remote Zorb activation never rebuilds on shed post targets (#408).
  const fullAnchor = new ZorbShield(game.scene)
  fullAnchor.mesh.name = 'zorb-shield-warm-full'
  fullAnchor.resetForPool()
  const qualityAnchor = new ZorbShield(game.scene)
  qualityAnchor.mesh.name = 'zorb-shield-warm-quality'
  qualityAnchor.resetForPool()
  const fallbackMeshes: THREE.Mesh[] = []
  const stageAnchor = (anchor: ZorbShield): THREE.Mesh[] => {
    if (!materials || anchor.isDisposed) return []
    const forward = game.camera.getWorldDirection(tmpV)
    if (worldCurve.value > 0) applyCurve(materials.shield)
    anchor.prepareForWarm(game.scene, game.camera, forward)
    return [anchor.mesh]
  }
  const prepare = (index?: number): THREE.Mesh[] => {
    if (!materials) return []
    const { geometry, shield } = materials
    // One unified pipeline covers shield (full/cheap), morph (all 3 styles), and both water halves.
    if (index !== undefined && index !== 0) return []
    const forward = game.camera.getWorldDirection(tmpV)
    if (worldCurve.value > 0) applyCurve(shield)
    const idle = pool.find(s => !s.isDisposed)
    if (idle) {
      idle.prepareForWarm(game.scene, game.camera, forward)
      return [idle.mesh]
    }
    const mesh = fallbackMeshes[0] ??= new THREE.Mesh(geometry, shield)
    mesh.material = shield
    mesh.renderOrder = 2
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.userData.zorbShield ??= { tint: new THREE.Color(1, 1, 1), alpha: ZORB_REST_ALPHA, contact: 0, contactDir: new THREE.Vector3(0, -1, 0), tether: 0, tetherDir: new THREE.Vector3(0, 1, 0), fold: 0.5, morphLight: 1, morphStyle: 1, morphDetail: 1, cheap: 0 }
    game.camera.getWorldPosition(mesh.position).addScaledVector(forward, 8)
    if (!mesh.parent) game.scene.add(mesh)
    return [mesh]
  }
  return {
    // The first Zorb can open on either the full or the reduced post target.
    warmInLobby: true,
    precompileFirstMeshes: () => stageAnchor(fullAnchor),
    precompileQualityMeshes: () => stageAnchor(qualityAnchor),
    precompileMeshes: prepare,
    async warmCovered(warm) {
      const variants = 1
      for (let i = 0; i < variants; i++) {
        const key = `zorb:${variants}:${i}`
        if (warm.prepared?.(key)) continue
        await warm.yieldFrame('Preparing Zorb shields')
        coverPose(warm, key, key, draw => {
          const mesh = prepare(i)[0]
          if (!mesh) return
          const pooled = mesh.userData.zorbShield instanceof ZorbShield ? mesh.userData.zorbShield : null
          holdWaterHalves(true)
          try {
            mesh.visible = true
            draw(undefined, mesh, key)
          } finally {
            holdWaterHalves(false)
            if (pooled) pooled.resetForPool()
            else { mesh.visible = false; mesh.removeFromParent() }
          }
        })
      }
    },
    dispose() {
      if (pooledShields.get(game.scene) === pool) pooledShields.delete(game.scene)
      for (const s of pool) s.dispose()
      pool.length = 0
      fullAnchor.dispose()
      qualityAnchor.dispose()
      for (const mesh of fallbackMeshes) mesh.removeFromParent()
      if (fallbackMeshes.length) retire(...fallbackMeshes)
      fallbackMeshes.length = 0
      if (materials) { releaseShared(); materials = undefined }
    },
  }
}

/** Distance beyond which a remote vehicle's shield uses the cheap material. */
export const ZORB_CHEAP_DISTANCE = 120

/** The rendered shield. Lives in the scene, not under the vehicle, so it never rotates. */
export class ZorbShield implements ShieldData {
  readonly mesh: THREE.Mesh
  readonly beyond: THREE.Mesh
  /** The morph shell (`zorbMorph` mode of `shieldMaterial`): a child of `mesh`, turned with the vehicle, shown only while a fast morph's light lasts. */
  readonly morph: THREE.Mesh
  readonly morphBeyond: THREE.Mesh
  fold = 0
  morphLight = 0
  morphStyle = 1
  morphDetail = 1
  /** The morph's own brightness envelope, before `zorb.morphGlow`. */
  private light = 0
  /** The fast morph being drawn, its time fraction at this frame, and the fold it started from. */
  private morphDir: -1 | 0 | 1 = 0
  get closing(): boolean { return this.morphDir < 0 }
  /** The same envelope as the driver sees it: slower to come up on a close. */
  private seatLight = 0
  get seatRise(): number { return this.light > 1e-6 ? Math.min(1, this.seatLight / this.light) : 1 }
  get owner(): THREE.Object3D | null { return this.lastCurveOwner }
  private morphStartRadius = 0
  private morphS = 0
  private foldFrom = 0
  readonly tint = new THREE.Color()
  private lastAccent: THREE.ColorRepresentation | null = null
  /** RamoSphere.js colorSet: a fresh shield starts transparent and eases in. */
  alpha = 0
  contact = 0
  readonly contactDir = new THREE.Vector3(0, -1, 0)
  tether = 0
  readonly tetherDir = new THREE.Vector3(0, 1, 0)
  /** Current cheap-mode flag (1 for Minimal or distant remote shields, 0 for full plasma marble). */
  cheap = 0
  /** A hop's swell, as a fraction of the radius, easing back to 0. */
  swell = 0
  /** The springy lock's wobble, as a fraction of the radius, and its rate: a damped spring set ringing at the lock. */
  wobble = 0
  private wobbleRate = 0
  /** The morph last drawn was springy (`ZorbBall.lively`), kept after the ball is gone for its fade. */
  private springy = false
  private readonly materials = acquireShared()
  private readonly detachHalf: () => void
  private readonly detachMorphHalf: () => void
  private lastCurveOwner: THREE.Object3D | null = null
  private disposed = false

  constructor(private readonly scene: THREE.Object3D) {
    this.mesh = new THREE.Mesh(this.materials.geometry, this.materials.shield)
    this.mesh.name = 'zorb-shield'
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    this.mesh.renderOrder = 2
    this.mesh.userData.zorbShield = this
    this.beyond = new THREE.Mesh(this.materials.geometry, this.materials.shield)
    this.beyond.userData.zorbShield = this
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 2, 8)
    this.morph = new THREE.Mesh(this.materials.geometry, this.materials.shield)
    this.morph.name = 'zorb-morph'
    this.morph.castShadow = false
    this.morph.receiveShadow = false
    this.morph.renderOrder = 2
    this.morph.visible = false
    this.morph.userData.zorbShield = this
    this.morph.userData.zorbMorph = true
    this.morphBeyond = new THREE.Mesh(this.materials.geometry, this.materials.shield)
    this.morphBeyond.userData.zorbShield = this
    this.morphBeyond.userData.zorbMorph = true
    this.detachMorphHalf = attachWaterHalf(this.morph, this.morphBeyond, 2, 8)
    this.mesh.add(this.morph)
    scene.add(this.mesh)
  }

  /**
   * Per rendered frame. Returns false once a switched-off shield has faded and can be disposed.
   * RamoSphere.js Update: alpha eases toward its resting value at rate 3 per second; an impact
   * with normal speed i > 3 sets it to rest + i * .1.
   */
  update(dt: number, ball: ZorbBall, vehicle: THREE.Object3D, accent: THREE.ColorRepresentation, cheap: boolean): boolean {
    if (!Number.isFinite(dt) || dt < 0) dt = 0
    const on = ball.on
    // Read both either way, so nothing left over flares a later shield. Once switched off the
    // shield only fades and shrinks: no flare, no swell.
    const impact = ball.takeImpact()
    const pulse = ball.takePulse()
    if (!on) { this.swell = 0; this.wobble = 0; this.wobbleRate = 0 }
    if (on && impact > 3) this.alpha = Math.max(this.alpha, ZORB_REST_ALPHA + impact * 0.1)
    // A hop's pulse: the same flare as an impact, set by `zorb.pulseBrightness`, and a swell.
    // Both ease back on the shield's own rates, so it needs no new uniform or material.
    if (on && pulse > 0) { this.alpha = Math.max(this.alpha, ZORB_REST_ALPHA + zorbPulseBrightness.value * pulse); this.swell = PULSE_SWELL * pulse }
    if (this.swell > 1e-6) {
      this.swell *= Math.exp(-PULSE_EASE * dt)
      if (this.swell < 1e-6) this.swell = 0
    } else {
      this.swell = 0
    }
    // The fast morph (zorb.morph 1 to 3). The ball's radius moves once a physics step; the
    // drawn one follows the same curve on the frame's own clock, held within a step of it, so
    // the shell's base stays on the ground under a car whose pose is interpolated.
    const style = zorbMorph.value, fast = style > 0, moving = fast && ball.active && ball.morphDir !== 0
    let radius = ball.radius
    if (moving) {
      const step = FIXED_DT / ball.morphSeconds
      if (ball.morphDir !== this.morphDir || ball.morphFrom !== this.morphStartRadius) {
        this.morphDir = ball.morphDir; this.morphStartRadius = ball.morphFrom
        this.foldFrom = this.fold; this.morphS = ball.morphS - step
      }
      this.morphS = THREE.MathUtils.clamp(this.morphS + dt / ball.morphSeconds, Math.max(0, ball.morphS - step), ball.morphS)
      this.springy = ball.lively
      // Springy, the front keeps to the radius's own curve: it bursts out of the hull and slows
      // into the poles, and a close falls in on itself faster and faster.
      const sweep = this.springy ? (ball.morphDir > 0 ? openEase(this.morphS, ball.easePower) : this.morphS * this.morphS)
        : style === 2 ? THREE.MathUtils.smoothstep(this.morphS, 0, 1) : this.morphS
      this.fold = THREE.MathUtils.lerp(this.foldFrom, ball.morphDir > 0 ? 1 : 0, sweep)
      // Springy opening: the light gathers as the shell closes over and peaks as it locks.
      const s4 = this.morphS * this.morphS * this.morphS * this.morphS
      const flash = Math.max(0, zorbLockFlash.value)
      const target = this.springy && ball.morphDir > 0 ? LOCK_LIGHT_START + (1 - LOCK_LIGHT_START + flash) * s4 : 1
      this.light += (target - this.light) * Math.min(1, dt * 40)
      // Closing starts from a dark lattice all round the driver, so from the seat it comes up over several frames, not in one (#825).
      this.seatLight += (target - this.seatLight) * Math.min(1, dt * (ball.morphDir > 0 ? 40 : MORPH_CLOSE_RISE))
      radius = ball.morphRadius(this.morphS)
    } else {
      // The springy field locks: the shield flares and the shell springs a little past its size
      // and rings back, all on the existing uniforms and scale.
      if (this.morphDir > 0 && this.springy && on && ball.active) {
        this.alpha = Math.max(this.alpha, ZORB_REST_ALPHA + LOCK_SHIELD_FLARE * Math.max(0, zorbLockFlash.value))
        this.wobbleRate += Math.max(0, zorbLockWobble.value) * WOBBLE_OMEGA
      }
      // Whole or gone: the light the morph left fades, and the plasma shield carries on alone.
      this.morphDir = 0
      this.fold = on && ball.active ? 1 : 0
      if (fast && ball.active) {
        if (this.light > 1e-6) {
          this.light *= Math.exp(-dt / (this.springy ? Math.max(0.05, zorbMeltTime.value) : MORPH_AFTERGLOW))
          if (this.light < 1e-6) this.light = 0
        }
      } else {
        this.light = 0
      }
      this.seatLight = this.light
    }
    // Opening fast, the plasma waits for the morph to cover most of the ball, then comes up
    // under its afterglow; closing fast, it clears in a fraction of the morph's time.
    let rate = 3
    if (fast && !on) rate = MORPH_SHIELD_FADE / Math.max(FIXED_DT, this.springy ? zorbCollapseTime.value : zorbMorphTime.value)
    else if (moving && this.fold < MORPH_SHIELD_HOLD) rate = 0
    // The springy lock's flare melts back on the glow's own time.
    else if (this.springy && on && this.alpha > ZORB_REST_ALPHA) rate = 1 / Math.max(0.05, zorbMeltTime.value)
    else if (fast && this.light > 0.05) rate = MORPH_SHIELD_RISE
    this.alpha = THREE.MathUtils.lerp(this.alpha, on ? ZORB_REST_ALPHA : 0, Math.min(1, dt * rate))
    if (this.wobble !== 0 || this.wobbleRate !== 0) this.ringWobble(dt)
    const size = Math.max(MIN_RADIUS, radius) * (1 + this.swell + this.wobble)
    const nextScale = on ? size : Math.max(MIN_RADIUS, Math.min(this.mesh.scale.x, ball.active ? size : this.mesh.scale.x - ZORB_SHRINK_SPEED * dt))
    if (this.mesh.scale.x !== nextScale) this.mesh.scale.setScalar(nextScale)
    if (this.lastCurveOwner !== vehicle) {
      this.lastCurveOwner = vehicle
      setCurveOwner(this.mesh, vehicle)
    }
    this.mesh.position.copy(ball.offset).applyQuaternion(vehicle.quaternion).add(vehicle.position)
    const mq = this.mesh.quaternion
    if (mq.x !== 0 || mq.y !== 0 || mq.z !== 0 || mq.w !== 1) mq.set(0, 0, 0, 1)
    const contactTarget = ball.active ? ball.contact : 0
    if (this.contact !== contactTarget) {
      this.contact = THREE.MathUtils.lerp(this.contact, contactTarget, Math.min(1, dt * 8))
      if (contactTarget === 0 && this.contact < 1e-5) this.contact = 0
    }
    if ((this.contact > 0 || contactTarget > 0) &&
      (this.contactDir.x !== ball.contactDir.x || this.contactDir.y !== ball.contactDir.y || this.contactDir.z !== ball.contactDir.z)) {
      this.contactDir.lerp(ball.contactDir, Math.min(1, dt * 8)).normalize()
    }
    if (ball.tetherHold > 0) ball.tetherHold = Math.max(0, ball.tetherHold - dt)
    const tetherTarget = ball.active && ball.tetherHold > 0 ? ball.tetherContact : 0
    if (this.tether !== tetherTarget) {
      this.tether = THREE.MathUtils.lerp(this.tether, tetherTarget, Math.min(1, dt * 12))
      if (tetherTarget === 0 && this.tether < 1e-4) this.tether = 0
    }
    if ((this.tether > 0 || tetherTarget > 0) &&
      (this.tetherDir.x !== ball.tetherDir.x || this.tetherDir.y !== ball.tetherDir.y || this.tetherDir.z !== ball.tetherDir.z)) {
      this.tetherDir.lerp(ball.tetherDir, Math.min(1, dt * 16)).normalize()
    }
    if (accent !== this.lastAccent) {
      this.lastAccent = accent
      this.tint.set(accent)
    }
    this.cheap = cheap ? 1 : 0
    // The shield mesh keeps world rotation identity, so its child takes the vehicle's whole.
    const morphVisible = fast && this.light > 0.01
    this.morph.visible = morphVisible
    if (morphVisible && !this.morph.quaternion.equals(vehicle.quaternion)) this.morph.quaternion.copy(vehicle.quaternion)
    this.morphStyle = style
    this.morphDetail = zorbMorphDetail.value
    this.morphLight = this.light * zorbMorphGlow.value
    return ball.active || this.alpha > 0.004 || morphVisible
  }

  /** Step the lock wobble's damped spring, cutting a long frame into short steps so it stays stable. */
  private ringWobble(dt: number): void {
    let left = Math.min(Number.isFinite(dt) ? Math.max(0, dt) : 0, 0.25)
    let x = this.wobble, v = this.wobbleRate
    while (left > 0) {
      const h = Math.min(left, WOBBLE_STEP)
      v += (-WOBBLE_OMEGA * WOBBLE_OMEGA * x - 2 * WOBBLE_DAMPING * WOBBLE_OMEGA * v) * h
      x += v * h
      left -= h
    }
    if (Math.abs(x) < 1e-5 && Math.abs(v) < 1e-4 || !Number.isFinite(x + v)) { x = 0; v = 0 }
    this.wobble = x; this.wobbleRate = v
  }

  get targetScene(): THREE.Object3D { return this.scene }
  get isDisposed(): boolean { return this.disposed }

  /** Reset simulation state and park off-scene so pooled shields incur zero idle draws. */
  resetForPool(): void {
    this.fold = 0
    this.morphLight = 0
    this.morphStyle = 1
    this.morphDetail = 1
    this.light = 0
    this.seatLight = 0
    this.morphDir = 0
    this.morphStartRadius = 0
    this.morphS = 0
    this.foldFrom = 0
    this.lastAccent = null
    this.alpha = 0
    this.contact = 0
    this.contactDir.set(0, -1, 0)
    this.tether = 0
    this.tetherDir.set(0, 1, 0)
    this.cheap = 0
    this.swell = 0
    this.wobble = 0
    this.wobbleRate = 0
    this.springy = false
    this.lastCurveOwner = null
    this.mesh.visible = false
    this.morph.visible = false
    this.beyond.visible = false
    this.morphBeyond.visible = false
    this.mesh.frustumCulled = true
    this.mesh.scale.setScalar(1)
    this.mesh.position.set(0, 0, 0)
    this.mesh.quaternion.set(0, 0, 0, 1)
    this.mesh.removeFromParent()
  }

  /** Stage this pooled shield in front of the camera for covered precompile (main + morph + water halves). */
  prepareForWarm(scene: THREE.Object3D, camera: THREE.Camera, forward: THREE.Vector3): void {
    this.tint.setRGB(1, 1, 1)
    this.lastAccent = null
    this.alpha = ZORB_REST_ALPHA
    this.contact = 0
    this.contactDir.set(0, -1, 0)
    this.tether = 0
    this.tetherDir.set(0, 1, 0)
    this.fold = 0.5
    this.morphLight = 1
    this.morphStyle = 1
    this.morphDetail = 1
    this.cheap = 0
    const water = mayHaveWaterSplit()
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.beyond.visible = water
    this.morph.visible = true
    this.morphBeyond.visible = water
    this.mesh.scale.setScalar(1)
    this.mesh.quaternion.set(0, 0, 0, 1)
    camera.getWorldPosition(this.mesh.position).addScaledVector(forward, 8)
    if (this.mesh.parent !== scene) scene.add(this.mesh)
  }

  /** Re-attach a pooled shield to the live scene cleanly for vehicle Zorb activation. */
  activateFromPool(scene: THREE.Object3D): void {
    this.resetForPool()
    this.mesh.visible = true
    this.mesh.frustumCulled = true
    this.beyond.visible = mayHaveWaterSplit()
    this.morph.visible = false
    this.morphBeyond.visible = false
    if (this.mesh.parent !== scene) scene.add(this.mesh)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.detachHalf()
    this.detachMorphHalf()
    this.scene.remove(this.mesh)
    retire(this.mesh, this.beyond, this.morph, this.morphBeyond)
    releaseShared()
  }
}
