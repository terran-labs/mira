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
import { CYBER_DRAWING_GROUND, LEVIATHAN_DRAWING_GROUND, OFFROAD_PROJECTOR, offroadNoseAt, TRACK_LAMP_RISE } from '../cyber/shape'
import { CYBER_CONFIG } from '../cyber/params'
import { LEVIATHAN_CARRY } from '../cyber/leviathanCarry'
import { NACELLE } from '../buggygen/nacelle'
import { JET_RIBBON } from '../jetgen/headlightBay'

export interface LampPose {
  /** The right-hand lamp in the vehicle's frame at design size, metres (the left mirrors x). */
  readonly x: number; readonly y: number; readonly z: number
  /** The lamp's height above flat ground with the vehicle at rest, metres: aims the axis. */
  readonly restHeight: number
  /** Where the axis meets flat ground with the vehicle at rest, metres ahead of the lamp. */
  readonly landing: number
  /** Half angle of the usable light, radians: the spot's, and the pool's skirt. */
  readonly spread: number
  /** How deep in a cave the lamp stands, 0 in the open to 1 far in (lampInCave). Left out: in the open. */
  readonly inCave?: number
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
export const LAMP_POSES: Readonly<Record<'buggy' | 'hovercraft' | 'jet' | 'tank' | 'cyber' | 'omega' | 'rey', LampPose>> = {
  // Lower projector row, just ahead of the lens in blender/standard.py.
  cyber: { x: .785, y: .642 - CYBER_DRAWING_GROUND, z: -2.699, restHeight: .642, landing: 7, spread: SPREAD, reach: 55 },
  buggy: { x: NACELLE.x, y: NACELLE.y, z: NACELLE.z, restHeight: 1.05, landing: 6, spread: SPREAD, reach: 50 },
  hovercraft: { x: .6, y: .216, z: -1.84, restHeight: 1.09, landing: 14, spread: SPREAD, reach: 50 },
  jet: { x: 1, y: -.423, z: -3.2756, restHeight: .92, landing: 9, spread: SPREAD, reach: 60 },
  tank: { x: .575, y: .735, z: -3.84, restHeight: 1.43, landing: 8, spread: SPREAD, reach: 50 },
  omega: { x: .84, y: .14, z: -2.42, restHeight: 1.15, landing: 9, spread: SPREAD, reach: 55 },
  rey: { x: .08, y: .40, z: -.20, restHeight: 1.32, landing: 7, spread: SPREAD, reach: 40 },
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

const projector = new T.Vector3(OFFROAD_PROJECTOR.x, OFFROAD_PROJECTOR.h,
  OFFROAD_PROJECTOR.inset - offroadNoseAt(OFFROAD_PROJECTOR.x) - 0.006)
const cyberBaja = { ...LAMP_POSES.cyber, x: projector.x, y: projector.y - CYBER_DRAWING_GROUND,
  z: projector.z, restHeight: projector.y + 0.2165 }
const cyberTracks = { ...cyberBaja, y: cyberBaja.y + TRACK_LAMP_RISE, restHeight: projector.y + TRACK_LAMP_RISE + 0.275 }
const carried = projector.clone().applyMatrix4(LEVIATHAN_CARRY)
const cyberSix = { ...LAMP_POSES.cyber, x: carried.x, y: carried.y - LEVIATHAN_DRAWING_GROUND,
  z: carried.z, restHeight: carried.y }

/** The pose for a vehicle kind (the buggy's landing from the registry; the Jet's ribbon with physical optics on). */
export function lampPoseFor(kind: string, config = 0): LampPose {
  if (kind === 'cyber' && config !== 0) {
    return config === CYBER_CONFIG.leviathan ? cyberSix : config === CYBER_CONFIG.tracks ? cyberTracks : cyberBaja
  }
  if (kind === 'buggy' || kind.startsWith('buggy')) {
    cachedBuggyPose.landing = Number(buggyBeamLanding.value)
    return cachedBuggyPose
  }
  if (kind === 'jet' && Number(headlampOptics.value) > 0) return JET_RIBBON_POSE
  return kind === 'hovercraft' || kind === 'jet' || kind === 'tank' || kind === 'cyber' || kind === 'omega' || kind === 'rey' ? LAMP_POSES[kind] : LAMP_POSES.buggy
}

/** `pose` for a lamp this deep in a cave (cavernDepthCue), written into `out`. In the open, `pose` itself. */
export function lampInCave(pose: LampPose, inCave: number, out: { -readonly [K in keyof LampPose]: LampPose[K] }): LampPose {
  if (!(inCave > 0)) return pose
  Object.assign(out, pose)
  out.inCave = Math.min(1, inCave)
  return out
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
 * What a cave and the water do to it (lampHere) goes into the spot's angle, distance and colour,
 * so its intensity stays the effects' own.
 */
export function poseSpot(spot: T.SpotLight, pose: LampPose, x: number, size = 1, waterDepth?: number): number {
  const py = pose.y * size, pz = pose.z * size
  spot.position.set(x, py, pz)
  // The lamp's depth from where its rig was last drawn: a frame behind, which is invisible.
  const e = spot.parent?.matrixWorld.elements
  const depth = waterDepth ?? (e ? lampDepth(e[1] * x + e[5] * py + e[9] * pz + e[13]) : -Infinity)
  const { spread, reach, gain, aim } = lampHere(pose, depth)
  spot.angle = spread; spot.penumbra = SPOT_PENUMBRA; spot.decay = SPOT_DECAY
  spot.distance = reach
  spot.color.copy(BEAM_COLOUR).multiplyScalar(gain)
  const a = lampAxis(pose, spotAxis, aim)
  spot.target.position.set(x + a.x * 20, py + a.y * 20, pz + a.z * 20)
  return gain
}

/**
 * One lamp for open air, caves and water (#1549). In the open it is the vehicle's own (LAMP_POSES).
 * Where it is the only light there is, deep in a cave or under water, it opens to one width: both
 * walls of a cave can be read 20 to 25 m ahead (the owner, 29 December 2026, "3. Widest"). Its known
 * limit: the lamps cast no shadow, so a little light falls behind a pillar.
 *
 * Under water it also throws farther and is several times brighter (the owner, 2 December 2026:
 * exploring the night sea floor should feel dramatic). Each eases in, over the way into a cave and
 * over the first metres of depth, so a vehicle dipping through a wave does not flicker.
 * World settings: how vehicles look to everyone.
 */
export const lampWideAngle = defineParam({ id: 'light.lampWideAngle', label: 'Headlight width in caves and under water (degrees to each side)', group: 'Vehicle looks', scope: 'world', default: 65, min: 30, max: 80, step: 1 })
export const underwaterBeamReach = defineParam({ id: 'light.underwaterBeamReach', label: 'Underwater beam throw (x the dry reach)', group: 'Vehicle looks', scope: 'world', default: 2, min: 1, max: 4, step: .1 })
export const underwaterBeamGain = defineParam({ id: 'light.underwaterBeamGain', label: 'Underwater beam brightness (x the dry beam)', group: 'Vehicle looks', scope: 'world', default: 3, min: 1, max: 8, step: .1 })
export const underwaterBeamDepth = defineParam({ id: 'light.underwaterBeamDepth', label: 'Underwater beam full by (m deep)', group: 'Vehicle looks', scope: 'world', default: 3, min: .5, max: 20, step: .5 })
/** Widest half angle a beam may open to, radians (a spot light stops at 90 degrees): the setting's most. */
export const MAX_SPREAD = 80 * Math.PI / 180

/** What a lamp does where it is. */
export interface LampHere {
  /** Half angle of the light, radians. */
  spread: number
  /** How far it reaches, metres. */
  reach: number
  /** Its brightness against the dry lamp's. */
  gain: number
  /** How much farther ahead it is aimed than in air (lampAxis's scale). The ground patch and cave rock reach this much farther too. */
  aim: number
}
const here: LampHere = { spread: 0, reach: 0, gain: 1, aim: 1 }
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
/**
 * The one answer every view of a lamp reads: the real spot lights, the visible beam, the ground patch, cave rock and what
 * glows in the water. `depth` is metres under water (negative or -Infinity in air); how deep in a cave comes with the pose.
 * In a flooded cave the wider of the two holds: diving narrows nothing, and nothing is widened twice. Reuses one object unless
 * `out` is given.
 */
export function lampHere(pose: LampPose, depth: number, out: LampHere = here): LampHere {
  const water = underwaterAmount(depth), dark = Math.max(pose.inCave ?? 0, water)
  out.spread = dark > 0 ? pose.spread + Math.max(0, Number(lampWideAngle.value) * Math.PI / 180 - pose.spread) * dark : pose.spread
  out.aim = lampRangeScale(depth)
  out.reach = pose.reach * (1 + (Number(underwaterBeamReach.value) - 1) * water) * out.aim
  out.gain = 1 + Math.log1p((Number(underwaterBeamGain.value) - 1) * water)
  return out
}

let cachedSeaKindParam: ReturnType<typeof params.get> | undefined
let cachedSeaFrozenParam: ReturnType<typeof params.get> | undefined
let cachedDryParam: ReturnType<typeof params.get> | undefined

/**
 * Metres of water above a lamp at world height `y`, or -Infinity where it is not in water.
 * The sea alone: a fallback for where no terrain is given. With one, every lamp asks it, and lakes and rivers count too.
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
