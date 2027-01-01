/**
 * The driver's own lamps as seen from the Ride camera (#858, #912).
 *
 * A lamp aimed 7 m down the road is brightest on the ground about 3 m ahead of it: the ground
 * there is closer and faces the lamp more squarely than the ground at the aim point. From Orbit
 * that hot patch is under the nose and reads as a lamp. From the seat it is the first thing in
 * view: Rey's chest light has no bonnet over it, and the see-through hull shows the Buggy's and
 * the Omega's through the bodywork. The eye adapts to it and the road beyond reads as black.
 *
 * Turning the whole lamp down stops the white-out (#858) but leaves the road beyond ~10 m dark
 * (#912): flat ground drops as h / d^2 (one power from distance and one from grazing incidence)
 * while the dim factor holds the far beam at 35%. From the seat the driver looks right along the
 * beam (near zero phase angle), so rough road, grass and rock retroreflect much more light at
 * shallow grazing angles than a smooth Lambertian plane.
 *
 * Only the local player's own light changes, and only in Ride: the real spot lights
 * (headlightSpot.ts) and, on levels without them, the local ground pool (pools.ts) and shared
 * fallback pool light (poolLight.ts). What every other player sees, and what Orbit shows, are
 * untouched.
 *
 * Corrections, each with its own setting, and the looks that use them (light.rideLamp):
 *   1 fade   the light eases in over the first metres from the lamp, so the pool starts ahead;
 *   2 throw  the beam lands and reaches further out, narrows off the feet, and lifts rough
 *            grazing road incidence past the near foreground (zero on backfaces);
 *   3 dim    the near foreground stays turned down so close ground never whites out;
 *   4 all together, the default: dims near ground, recovers full driving power beyond the near
 *     fade, extends reach, and lifts grazing road response so the road ahead reads clearly.
 * Plain numbers and the registry only, so the shader, the pool and the tests share one definition.
 */
import { defineParam } from '../../../shared/params'
import type { LampPose } from './lamps'

/** Which look the Ride camera gives the driver's own lamps: 0 as Orbit, 1 fade near, 2 throw farther, 3 dim, 4 all together. */
export const rideLamp = defineParam({
  id: 'light.rideLamp', label: 'Ride camera, own lamps: 0 as Orbit, 1 fade near, 2 throw farther, 3 dim, 4 all three', group: 'Light', scope: 'client',
  default: 4, min: 0, max: 4, step: 1,
})
/** Look 1: the lamps reach full strength this far from the lamp, metres. */
export const rideLampNear = defineParam({
  id: 'light.rideLampNear', label: 'Ride camera, fade: lamps full by (m from the lamp)', group: 'Light', scope: 'client',
  default: 6, min: 1, max: 15, step: 0.5,
})
/** Look 2: how much further out the beam lands, times the lamp's own landing. */
export const rideLampThrow = defineParam({
  id: 'light.rideLampThrow', label: 'Ride camera, throw: beam lands (x its usual distance)', group: 'Light', scope: 'client',
  default: 2.5, min: 1, max: 5, step: 0.1,
})
/** Look 2 & 4: how much further out the beam reaches in Ride, times the lamp's own reach (#912). */
export const rideLampReach = defineParam({
  id: 'light.rideLampReach', label: 'Ride camera, reach: beam reaches (x its usual reach)', group: 'Light', scope: 'client',
  default: 1.8, min: 1, max: 3, step: 0.1,
})
/** Look 3 & 4: the lamps' near strength for the driver's view, times their usual strength. */
export const rideLampDim = defineParam({
  id: 'light.rideLampDim', label: 'Ride camera, dim: near lamp strength (x usual)', group: 'Light', scope: 'client',
  default: 0.35, min: 0.05, max: 1, step: 0.05,
})
/** Look 4: far-road beam strength recovered beyond the near fade, times usual Orbit strength (#912). */
export const rideLampFar = defineParam({
  id: 'light.rideLampFar', label: 'Ride camera, far beam strength past near fade (x usual)', group: 'Light', scope: 'client',
  default: 1.25, min: 0.1, max: 3, step: 0.05,
})
/** Look 2 & 4: rough-ground grazing response along the road ahead (0 Lambertian, 1 rough retroreflective, #912). */
export const rideLampGraze = defineParam({
  id: 'light.rideLampGraze', label: 'Ride camera, rough-ground grazing lift (0..1)', group: 'Light', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})

/** The fade starts this fraction of the way to full strength: no light at the lamp itself. */
export const RIDE_NEAR_START = 0.15
/** Look 2 narrows the beam to this fraction of its spread, so its lower edge lifts off the feet. */
export const RIDE_THROW_SPREAD = 0.65
/** Distance span beyond `near1` over which far-beam strength recovers: `max(near1 * mult, min)` metres (#912). */
export const RIDE_FAR_SPAN_MULT = 2.5
export const RIDE_FAR_SPAN_MIN = 6
/** Reference near distance (m) used by grazing lift when look 2 runs without look 1's near fade. */
export const RIDE_GRAZE_REF_NEAR = 6
/** Distance ramp for rough-ground grazing lift: starts at `ref * 0.75`, full after `max(ref * 1.75, 4)` m (#912). */
export const RIDE_GRAZE_START_MULT = 0.75
export const RIDE_GRAZE_SPAN_MULT = 1.75
export const RIDE_GRAZE_SPAN_MIN = 4
/** Maximum grazing-incidence multiplier applied per vertex on `GroundPools` so crest edges stay smooth (#912). */
export const RIDE_GRAZE_GAIN_MAX = 8

export interface RideLampView {
  /** Metres from the lamp where its light starts and where it is full. Both negative: no fade. */
  near0: number; near1: number
  /** Multipliers on the pose's landing, spread and reach, and on the lamp's near strength. */
  landing: number; spread: number; reach: number; gain: number
  /** Far-beam multiplier relative to `gain` reached beyond `near1` (1 when off). */
  farRatio: number
  /** Rough-ground retroreflective grazing lift on front-facing terrain past near foreground (0..1; 0 when off). */
  graze: number
}

/** No change: what Orbit and every other camera use. The edges are apart so a smoothstep is defined. */
export const RIDE_LAMP_OFF: Readonly<RideLampView> = {
  near0: -2, near1: -1, landing: 1, spread: 1, reach: 1, gain: 1, farRatio: 1, graze: 0,
}
const view: RideLampView = { ...RIDE_LAMP_OFF }

/**
 * The driver's lamp look this frame. `ride` is true only in the Ride camera.
 * `wetness` (0 in dry air, 1 submerged via `lampWetness(depth)`) smoothly tapers the #912
 * dry-road boost (`reach`, `farRatio`, `graze`) off under water, where `underwaterBeam` and
 * `underwaterReachScale` already supply extended range and grazing gain (preventing daylight
 * seabed washout, horizon glow, and coarse pool step-doubling on phones). Shared scratch result.
 */
export function rideLampView(ride: boolean, out: RideLampView = view, wetness = 0): RideLampView {
  out.near0 = RIDE_LAMP_OFF.near0; out.near1 = RIDE_LAMP_OFF.near1
  out.landing = 1; out.spread = 1; out.reach = 1; out.gain = 1
  out.farRatio = 1; out.graze = 0
  if (!ride) return out
  const dry = 1 - Math.min(1, Math.max(0, Number.isFinite(wetness) ? wetness : 0))
  const look = Math.round(Number(rideLamp.value))
  if (look === 1 || look === 4) {
    const full = Math.max(0.5, Number(rideLampNear.value))
    out.near0 = full * RIDE_NEAR_START; out.near1 = full
  }
  if (look === 2 || look === 4) {
    out.landing = Math.max(1, Number(rideLampThrow.value))
    out.spread = out.landing > 1 ? RIDE_THROW_SPREAD : 1
    out.reach = 1 + (Math.max(1, Number(rideLampReach.value)) - 1) * dry
    out.graze = Math.min(1, Math.max(0, Number(rideLampGraze.value))) * dry
  }
  if (look === 3 || look === 4) {
    out.gain = Math.min(1, Math.max(0, Number(rideLampDim.value)))
    if (look === 4 && out.gain > 0) {
      out.farRatio = 1 + (Math.max(1, Number(rideLampFar.value) / out.gain) - 1) * dry
    }
  }
  return out
}

/** How much of the lamp's near light reaches a point `distance` metres from it: 0 to 1, smooth. */
export function rideNearFade(distance: number, near0: number, near1: number): number {
  if (!(near1 > 0)) return 1
  const t = Math.min(1, Math.max(0, (distance - near0) / (near1 - near0)))
  return t * t * (3 - 2 * t)
}

/**
 * Combined Ride-camera distance envelope (#858, #912): fades in from `near0` to `near1` so
 * foreground ground never whites out, then smoothly recovers up to `farRatio` beyond `near1`
 * so the road ahead gets full driving power. Always 1 when `near1 <= 0` (Orbit / remote).
 */
export function rideDistanceEnvelope(distance: number, near0: number, near1: number, farRatio = 1): number {
  if (!(near1 > 0)) return 1
  const near = rideNearFade(distance, near0, near1)
  if (!(farRatio > 1)) return near
  const span = Math.max(near1 * RIDE_FAR_SPAN_MULT, RIDE_FAR_SPAN_MIN)
  const t = Math.min(1, Math.max(0, (distance - near1) / span))
  const farRamp = t * t * (3 - 2 * t)
  return near * (1 + (farRatio - 1) * farRamp)
}

/**
 * Rough-ground retroreflective grazing incidence for the Ride camera (#912).
 * Smoothly lifts shallow front-facing road angles (`0 < geomNL < 1`) toward `sqrt(geomNL)`
 * beyond the near foreground so distant flat ground reads clearly without lighting backfaces
 * (`geomNL <= 0` always returns `0`) or blowing out steep slopes (`geomNL -> 1` stays `<= 1`).
 */
export function rideGrazingIncidence(geomNL: number, distance: number, near1: number, graze: number): number {
  if (!Number.isFinite(geomNL) || !(geomNL > 0)) return 0
  if (!(graze > 0)) return geomNL
  const ref = near1 > 0 ? near1 : RIDE_GRAZE_REF_NEAR
  const start = ref * RIDE_GRAZE_START_MULT
  const span = Math.max(ref * RIDE_GRAZE_SPAN_MULT, RIDE_GRAZE_SPAN_MIN)
  const t = Math.min(1, Math.max(0, (distance - start) / span))
  const w = Math.min(1, graze) * t * t * (3 - 2 * t)
  const lifted = Math.sqrt(Math.min(1, geomNL))
  return geomNL + (lifted - geomNL) * w
}

const posed = { barHalfWidth: 0, x: 0, y: 0, z: 0, restHeight: 0, landing: 0, spread: 0, reach: 0 }
/** `pose` as the driver's view aims it. Returns `pose` itself when nothing changes; otherwise shared scratch. */
export function rideLampPose(pose: LampPose, v: RideLampView): LampPose {
  if (v.landing === 1 && v.spread === 1 && v.reach === 1) return pose
  posed.barHalfWidth = pose.barHalfWidth ?? 0
  posed.x = pose.x; posed.y = pose.y; posed.z = pose.z; posed.restHeight = pose.restHeight
  posed.landing = pose.landing * v.landing; posed.spread = pose.spread * v.spread; posed.reach = pose.reach * v.reach
  return posed
}
