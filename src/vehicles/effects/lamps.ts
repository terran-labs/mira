/**
 * One headlight pose per vehicle kind: the single source every view of the beam reads (the
 * owner, 26 November 2026: "None of the vehicle's visible light cones align with where their
 * headlight beams actually throw").
 *
 * Before this the beam was authored three times over: the visible cone in mist (cones.ts) at
 * 12 degrees and 2 degrees down, a fixed 18 m long; the player's own spot lights
 * (effects/index.ts) at 30 degrees from a different point, whose lower edge lit the ground at the
 * bumper; and other vehicles' ground pool (pools.ts), a hand-drawn patch brightest 3 m ahead. Now:
 *
 *   - the player's spot lights take the pose's origin, axis, spread and reach;
 *   - the visible cone is the same axis and outer angle as the spot, including its soft rim,
 *     running to where the axis meets the ground, or fading out at the reach when it misses;
 *   - other vehicles' ground pool evaluates the same spot equation per pixel from the same pose
 *     (pools.ts), so it lights the ground as the player's own lamps would.
 *
 * A round spot this wide lights the ground nearest the bumper brightest whatever its aim: that
 * ground is closer and lit more steeply. So the axis is aimed where the eye expects the beam to
 * end, inside the lit ground (LAMP_POSES landing).
 */
import * as T from 'three/webgpu'
import { defineParam, params } from '../../../shared/params'
import { seaLevel } from '../../world/seaLevel'
import { headlampOptics, underwaterReachScale } from '../../../shared/previewParams'
import { LEVIATHAN_CARRY } from '../cyber/leviathanCarry'
import { CYBER_DRAWING_GROUND, LEVIATHAN_DRAWING_GROUND } from '../cyber/shape'
import { NACELLE } from '../buggygen/nacelle'
import { JET_RIBBON } from '../jetgen/headlightBay'

export interface LampPose {
  /** The right-hand lamp in the vehicle's frame at design size, metres (the left mirrors x). */
  readonly x: number; readonly y: number; readonly z: number
  /** Half the emitting strip in metres. A strip has one beam centred at x = 0. */
  readonly barHalfWidth?: number
  /** The lamp's height above flat ground with the vehicle at rest, metres: aims the axis. */
  readonly restHeight: number
  /** Where the axis meets flat ground with the vehicle at rest, metres ahead of the lamp. */
  readonly landing: number
  /** Half angle of the usable light, radians: the spot's, and the pool's skirt. */
  readonly spread: number
  /** The same in the open, where a cave has widened it (caveLampPose). */
  readonly openSpread?: number
  /** How far the light reaches, metres. */
  readonly reach: number
}


/**
 * Where the buggy's beam lands ahead, metres: tunable, as the owner judges the look. Nearer
 * reads as the cone ending inside the lit road; farther lights the road further out.
 */
export const buggyBeamLanding = defineParam({ id: 'light.buggyBeamLanding', label: 'Buggy beam lands (m ahead)', group: 'Vehicle looks', scope: 'world', default: 6, min: 3, max: 25, step: .5 })

const SPREAD = Math.PI / 6
/**
 * Each lamp point is the centre of the lens on the body as built, so the beam leaves the lamp
 * a player sees (the owner, 2 December 2026: the buggy's beam came out below its headlights).
 * Rest heights are the lamp's height over flat ground: the vehicle's resting origin
 * (Vehicle.ts REST_HEIGHT, kept current by a test) plus the lamp's y.
 *   - buggy: the centre of the physical lens recessed into the body cage.
 *   - hovercraft: the Lowwing's own beam origins on its visor band (hover/lowwing.ts beams).
 *     The old z of -2.03 was in the air ahead of the tapering nose.
 *   - jet: the legacy beam point when physical optics are disabled.
 *   - tank: the middle pair of the Sherpa's six nose lamps (tank/kit.ts panelHull headlamps),
 *     raised by the model's offset (Tank.ts GROUND). It had borrowed the buggy's point,
 *     2 m inside the hull.
 *   - omega: the squared lamp each side of the lit bar on its nose (omega/omegaBody.ts
 *     headlamps), on the standard build's 0.95 m stance. A lifted build's lamps sit higher by
 *     its lift, and its beam lands that much further out.
 *   - rey: the glowing hexagonal chest core on Rey's breastplate (rey/ReyRig.ts core at
 *     y 0.40, front z -0.171, snout tip -0.201, shoulders ±0.315), with ownLamps = true and
 *     hasCone('rey') === false so local night spots and remote ground pools originate on
 *     Rey's torso rather than inheriting Buggy's z -1.74 (#663).
 */
const LENS_POSES: Readonly<Record<'buggy' | 'hovercraft' | 'jet' | 'tank' | 'cyber' | 'omega' | 'rey', LampPose>> = {
  // Lower projector row, just ahead of the lens in blender/standard.py.
  cyber: { x: .785, y: .642 - CYBER_DRAWING_GROUND, z: -2.699, restHeight: .642, landing: 7, spread: SPREAD, reach: 55 },
  buggy: { x: NACELLE.x, y: NACELLE.y, z: NACELLE.z, restHeight: 1.05, landing: 6, spread: SPREAD, reach: 50 },
  hovercraft: { x: .6, y: .216, z: -1.84, restHeight: 1.09, landing: 14, spread: SPREAD, reach: 50 },
  jet: { x: 1, y: -.423, z: -3.2756, restHeight: .92, landing: 9, spread: SPREAD, reach: 60 },
  tank: { x: .575, y: .735, z: -3.84, restHeight: 1.43, landing: 8, spread: SPREAD, reach: 50 },
  omega: { x: .84, y: .14, z: -2.42, restHeight: 1.15, landing: 9, spread: SPREAD, reach: 55 },
  rey: { x: .08, y: .40, z: -.20, restHeight: 1.32, landing: 7, spread: SPREAD, reach: 40 },
}

/** The trucks throw light from their upper strips. Keep the individual lens
 * mounts separate from the beam origins and preserve the existing aim and range. */
export const LAMP_POSES: typeof LENS_POSES = {
  ...LENS_POSES,
  // Centre of the upper ribbon in cyber/blender/standard.py, just clear of the nose.
  cyber: { ...LENS_POSES.cyber, x: 0, barHalfWidth: .994, y: .985 - CYBER_DRAWING_GROUND, z: -2.842, restHeight: .985 },
  // Omega's strip wraps around the front corners at the height of the side lenses.
  omega: { ...LENS_POSES.omega, x: 0, barHalfWidth: .90, y: .143, restHeight: 1.153 },
}

/** Former nose mounts retained for the Forge comparison. */
export const JET_POD_POSE: LampPose = { x: .345, y: -.03, z: -2.75, restHeight: 1.26, landing: 9, spread: SPREAD, reach: 60 }

/** The approved ribbon opens on the plane of the inner wing's swept leading edge. */
export const JET_RIBBON_POSE: LampPose = {
  ...JET_POD_POSE,
  x: JET_RIBBON.x,
  y: JET_RIBBON.y,
  z: JET_RIBBON.backSweep * JET_RIBBON.x - .5,
  restHeight: 1.27,
}

const cachedBuggyPose = { ...LAMP_POSES.buggy }

// The generated strip (stockHull.lightBarClip) and the same affine carry as CyberSkin.
const cyberOffroad = { ...LAMP_POSES.cyber, barHalfWidth: .97, y: .98 - CYBER_DRAWING_GROUND, z: -2.806, restHeight: .98 }
const carried = new T.Vector3(cyberOffroad.barHalfWidth, cyberOffroad.restHeight, cyberOffroad.z).applyMatrix4(LEVIATHAN_CARRY)
const cyberSix = { ...cyberOffroad, barHalfWidth: carried.x, y: carried.y - LEVIATHAN_DRAWING_GROUND, z: carried.z, restHeight: carried.y }

/** The pose for a vehicle kind (the buggy's landing from the registry; the Jet's ribbon with physical optics on). */
export function lampPoseFor(kind: string, config = 0): LampPose {
  if (kind === 'cyber' && config !== 0) return config === 3 ? cyberSix : cyberOffroad
  if (kind === 'buggy' || kind.startsWith('buggy')) {
    cachedBuggyPose.landing = Number(buggyBeamLanding.value)
    return cachedBuggyPose
  }
  if (kind === 'jet' && Number(headlampOptics.value) > 0) return JET_RIBBON_POSE
  return kind === 'hovercraft' || kind === 'jet' || kind === 'tank' || kind === 'cyber' || kind === 'omega' || kind === 'rey' ? LAMP_POSES[kind] : LAMP_POSES.buggy
}

/**
 * In a cave the lamps are the only light there is, so there they open wider at the same strength (#1028): both walls can be
 * read 20 to 25 m ahead. The width is the owner's choice ("3. Widest", 29 December 2026). Its known limit: the lamps cast no
 * shadow, so a little light falls behind a pillar.
 */
export const CAVE_LAMP_SPREAD = 65 * Math.PI / 180
const cavePosed: { -readonly [K in keyof LampPose]: LampPose[K] } = { ...LAMP_POSES.buggy }
/**
 * The player's lamp in a cave. `inCave` is 0 in the open, where nothing changes, and near 1 deep in (cavernDepthCue).
 * One shape for the rock, a mouth, the ground patch and the real spot lights, so none ends beside another. Reuses one object.
 */
export function caveLampPose(pose: LampPose, inCave: number): LampPose {
  if (!(inCave > 0) || pose.spread >= CAVE_LAMP_SPREAD) return pose
  Object.assign(cavePosed, pose)
  cavePosed.barHalfWidth = pose.barHalfWidth
  cavePosed.spread = pose.spread + (CAVE_LAMP_SPREAD - pose.spread) * Math.min(1, inCave)
  cavePosed.openSpread = pose.spread
  return cavePosed
}

/** The axis's angle below the vehicle's forward direction, radians. */
export function lampPitch(pose: LampPose, scale = 1): number { return Math.atan2(pose.restHeight, Math.max(.5, pose.landing * scale)) }

let lastAxisH = NaN, lastAxisL = NaN, lastAxisY = 0, lastAxisZ = -1
/** The axis in the vehicle's frame (forward is -z). */
export function lampAxis(pose: LampPose, out: T.Vector3, scale = 1): T.Vector3 {
  const h = pose.restHeight, l = Math.max(.5, pose.landing * scale)
  if (h !== lastAxisH || l !== lastAxisL) {
    lastAxisH = h; lastAxisL = l
    const inv = 1 / Math.sqrt(h * h + l * l)
    lastAxisY = -h * inv; lastAxisZ = -l * inv
  }
  return out.set(0, lastAxisY, lastAxisZ)
}

/**
 * Metres along the ray from `origin` in unit direction `dir` to the ground (`heightAt`), within
 * `reach`, or null if it stays above it. Marches then bisects to about 2 mm: 34 height samples at most.
 */
export function groundHit(origin: T.Vector3, dir: T.Vector3, reach: number, heightAt: (x: number, z: number) => number): number | null {
  const ox = origin.x, oy = origin.y, oz = origin.z
  const dx = dir.x, dy = dir.y, dz = dir.z
  if (oy - heightAt(ox, oz) <= 0) return 0
  const steps = 24, step = reach * (1 / 24)
  let prev = 0
  for (let i = 1; i <= steps; i++) {
    const t = i * step
    if (oy + dy * t - heightAt(ox + dx * t, oz + dz * t) <= 0) {
      let lo = prev, hi = t
      for (let k = 0; k < 10; k++) {
        const m = (lo + hi) * 0.5
        if (oy + dy * m - heightAt(ox + dx * m, oz + dz * m) <= 0) hi = m; else lo = m
      }
      return hi
    }
    prev = t
  }
  return null
}

/**
 * A beam ends at the water it is shone at from the air (the owner, 4 December 2026: a headlight
 * above the water "should not be visible from below the water"), and runs on to the bed from a
 * lamp under it. WATERLINE_BAND is the metres of lamp depth over which the end eases from the
 * one to the other, so a lamp dipping through a swell does not snap its beam's length.
 */
export const WATERLINE_BAND = 0.5
const INV_WATERLINE_BAND = 1 / WATERLINE_BAND
/** 0 for a lamp in the air, easing to 1 once it is WATERLINE_BAND metres under water. */
export function lampWetness(depth: number): number {
  if (!(depth > 0)) return 0
  const t = Math.min(1, depth * INV_WATERLINE_BAND)
  return t * t * (3 - 2 * t)
}

/**
 * The player's spot lights' settings from the pose: same angle, an even fall from the axis
 * (penumbra 1), a linear fall with distance (decay 1) that three.js eases to nothing at the
 * reach: a hot zone near the car that eases away, not a slab to the reach. SPOT_MATCH scales
 * the old candela figures for decay 1, and a little under, so the lit soil keeps its colour.
 */
export const SPOT_PENUMBRA = 1, SPOT_DECAY = 1
/** Old intensities were for decay 2: at 4 m they gave I / 16; decay 1 gives I / 4 there, so a quarter, then half again. */
export const SPOT_MATCH = 1 / 8
/** The beam's colour (the spot lights' and the cones'): warm gold against the blue night, near white until #1844. */
export const BEAM_COLOUR = new T.Color(1, .88, .62)
const spotAxis = new T.Vector3()
/**
 * Pose a spot light at lamp `x` (vehicle frame, already scaled) on a vehicle drawn at `size`.
 * Under water the beam widens, throws farther and brightens (underwaterBeam): the spot's
 * angle, distance and colour carry it, so its intensity stays the effects' own.
 */
export function poseSpot(spot: T.SpotLight, pose: LampPose, x: number, size = 1, waterDepth?: number): number {
  const py = pose.y * size, pz = pose.z * size
  spot.position.set(x, py, pz)
  // The lamp's depth from where its rig was last drawn: a frame behind, which is invisible.
  const e = spot.parent?.matrixWorld.elements
  const depth = waterDepth ?? (e ? lampDepth(e[1] * x + e[5] * py + e[9] * pz + e[13]) : -Infinity)
  const boost = underwaterBeam(depth)
  // In a flooded cave the wider of the two holds: diving narrows nothing, and the widths do not multiply.
  spot.angle = Math.min(MAX_SPREAD, Math.max(pose.spread, (pose.openSpread ?? pose.spread) * boost.spread)); spot.penumbra = SPOT_PENUMBRA; spot.decay = SPOT_DECAY
  spot.distance = pose.reach * boost.reach
  spot.color.copy(BEAM_COLOUR).multiplyScalar(boost.gain)
  const a = lampAxis(pose, spotAxis, lampRangeScale(depth))
  spot.target.position.set(x + a.x * 20, py + a.y * 20, pz + a.z * 20)
  return boost.gain
}

/**
 * Underwater high beams (the owner, 2 December 2026: exploring the night sea floor should feel
 * dramatic). Below the surface every headlight widens, throws farther and is several times
 * brighter: the player's spot lights (poseSpot) and every vehicle's beam in the water
 * (cones.ts writeVehicleCones). It eases in over the first metres of depth, so a vehicle
 * dipping through a wave does not flicker. World settings: how vehicles look to everyone.
 */
export const underwaterBeamWidth = defineParam({ id: 'light.underwaterBeamWidth', label: 'Underwater beam width (x the dry spread)', group: 'Vehicle looks', scope: 'world', default: 1.5, min: 1, max: 2.5, step: .05 })
export const underwaterBeamReach = defineParam({ id: 'light.underwaterBeamReach', label: 'Underwater beam throw (x the dry reach)', group: 'Vehicle looks', scope: 'world', default: 2, min: 1, max: 4, step: .1 })
export const underwaterBeamGain = defineParam({ id: 'light.underwaterBeamGain', label: 'Underwater beam brightness (x the dry beam)', group: 'Vehicle looks', scope: 'world', default: 3, min: 1, max: 8, step: .1 })
export const underwaterBeamDepth = defineParam({ id: 'light.underwaterBeamDepth', label: 'Underwater beam full by (m deep)', group: 'Vehicle looks', scope: 'world', default: 3, min: .5, max: 20, step: .5 })
/** Widest half angle a beam may open to, radians (a spot light stops at 90 degrees). */
export const MAX_SPREAD = 80 * Math.PI / 180

/** Multipliers on a dry beam's spread, reach and brightness: all 1 in air. */
export interface BeamBoost { spread: number; reach: number; gain: number }
const boostScratch: BeamBoost = { spread: 1, reach: 1, gain: 1 }
/** 0 at or above the surface, easing to 1 at the full depth setting. */
export function underwaterAmount(depth: number): number {
  if (!(depth > 0)) return 0
  const t = Math.min(1, depth / Math.max(.01, Number(underwaterBeamDepth.value)))
  return t * t * (3 - 2 * t)
}
/** Extend the landing and the optical profile together, easing through the waterline. */
export function lampRangeScale(depth: number): number {
  return 1 + (underwaterReachScale.value - 1) * underwaterAmount(depth)
}
/** The beam's multipliers for a lamp `depth` metres under water (negative or -Infinity in air). Reuses one object unless `out` is given. */
export function underwaterBeam(depth: number, out: BeamBoost = boostScratch): BeamBoost {
  if (!(depth > 0)) {
    out.spread = 1
    out.reach = 1
    out.gain = 1
    return out
  }
  const k = underwaterAmount(depth)
  out.spread = 1 + (Number(underwaterBeamWidth.value) - 1) * k
  out.reach = (1 + (Number(underwaterBeamReach.value) - 1) * k) * (1 + (underwaterReachScale.value - 1) * k)
  const excess = (Number(underwaterBeamGain.value) - 1) * k
  out.gain = 1 + Math.log1p(excess)
  return out
}

let cachedSeaKindParam: ReturnType<typeof params.get> | undefined
let cachedSeaFrozenParam: ReturnType<typeof params.get> | undefined
let cachedDryParam: ReturnType<typeof params.get> | undefined

/**
 * Metres of water above a lamp at world height `y`, or -Infinity where it is not in water.
 * The sea only: lakes and rivers keep the dry beam until a terrain query reaches this module.
 * A lava or frozen sea is not water, and a dry world has none (#1225).
 */
export const beamWater = {
  depthAt(y: number): number {
    const seaKindParam = cachedSeaKindParam ?? (cachedSeaKindParam = params.get('world.seaKind'))
    const seaFrozenParam = cachedSeaFrozenParam ?? (cachedSeaFrozenParam = params.get('world.seaFrozen'))
    const dryParam = cachedDryParam ?? (cachedDryParam = params.get('terrain.dry'))
    const kind = seaKindParam?.value, frozen = seaFrozenParam?.value
    if (kind !== 1 || frozen === true || Number(dryParam?.value ?? 0) > 0) return -Infinity
    return seaLevel() - y
  },
}
export function lampDepth(y: number): number { return beamWater.depthAt(y) }
