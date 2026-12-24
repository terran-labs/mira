/**
 * The driver's own lamps as seen from the Ride camera (#858).
 *
 * A lamp aimed 7 m down the road is brightest on the ground about 3 m ahead of it: the ground
 * there is closer and faces the lamp more squarely than the ground at the aim point. From Orbit
 * that hot patch is under the nose and reads as a lamp. From the seat it is the first thing in
 * view: Rey's chest light has no bonnet over it, and the see-through hull shows the Buggy's and
 * the Omega's through the bodywork. The eye adapts to it and the road beyond reads as black.
 *
 * Only the local player's own light changes, and only in Ride: the real spot lights
 * (headlightSpot.ts) and, on levels without them, the local ground pool (pools.ts). What every
 * other player sees, and what Orbit shows, are untouched.
 *
 * Three corrections, each with its own setting, and the looks that use them (light.rideLamp):
 *   1 fade   the light eases in over the first metres from the lamp, so the pool starts ahead;
 *   2 throw  the beam is aimed further out and narrowed, so less of it falls at the feet;
 *   3 dim    the whole lamp is turned down for the driver's view;
 *   4 all three together, the default. The first frames (23 December 2026, phone and desktop)
 *     showed that no single one is enough: the pool's core is several times brighter than white,
 *     so fading or dimming it alone left the lower half of a phone screen blank.
 * Plain numbers and the registry only, so the shader, the pool and the tests share one definition.
 */
import { defineParam } from '../../../shared/params'
import type { LampPose } from './lamps'

/** Which look the Ride camera gives the driver's own lamps: 0 as Orbit, 1 fade, 2 throw, 3 dim, 4 all three. */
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
/** Look 3: the lamps' strength for the driver's view, times their usual strength. */
export const rideLampDim = defineParam({
  id: 'light.rideLampDim', label: 'Ride camera, dim: lamp strength (x usual)', group: 'Light', scope: 'client',
  default: 0.35, min: 0.05, max: 1, step: 0.05,
})

/** The fade starts this fraction of the way to full strength: no light at the lamp itself. */
export const RIDE_NEAR_START = 0.15
/** Look 2 narrows the beam to this fraction of its spread, so its lower edge lifts off the feet. */
export const RIDE_THROW_SPREAD = 0.65

export interface RideLampView {
  /** Metres from the lamp where its light starts and where it is full. Both negative: no fade. */
  near0: number; near1: number
  /** Multipliers on the pose's landing and spread, and on the lamp's strength. */
  landing: number; spread: number; gain: number
}

/** No change: what Orbit and every other camera use. The edges are apart so a smoothstep is defined. */
export const RIDE_LAMP_OFF: Readonly<RideLampView> = { near0: -2, near1: -1, landing: 1, spread: 1, gain: 1 }
const view: RideLampView = { ...RIDE_LAMP_OFF }

/** The driver's lamp look this frame. `ride` is true only in the Ride camera. Shared scratch result. */
export function rideLampView(ride: boolean, out: RideLampView = view): RideLampView {
  out.near0 = RIDE_LAMP_OFF.near0; out.near1 = RIDE_LAMP_OFF.near1; out.landing = 1; out.spread = 1; out.gain = 1
  if (!ride) return out
  const look = Math.round(Number(rideLamp.value))
  if (look === 1 || look === 4) {
    const full = Math.max(0.5, Number(rideLampNear.value))
    out.near0 = full * RIDE_NEAR_START; out.near1 = full
  }
  if (look === 2 || look === 4) {
    out.landing = Math.max(1, Number(rideLampThrow.value)); out.spread = out.landing > 1 ? RIDE_THROW_SPREAD : 1
  }
  if (look === 3 || look === 4) {
    out.gain = Math.min(1, Math.max(0, Number(rideLampDim.value)))
  }
  return out
}

/** How much of the lamp's light reaches a point `distance` metres from it: 0 to 1, smooth. */
export function rideNearFade(distance: number, near0: number, near1: number): number {
  if (!(near1 > 0)) return 1
  const t = Math.min(1, Math.max(0, (distance - near0) / (near1 - near0)))
  return t * t * (3 - 2 * t)
}

const posed = { x: 0, y: 0, z: 0, restHeight: 0, landing: 0, spread: 0, reach: 0 }
/** `pose` as the driver's view aims it. Returns `pose` itself when nothing changes; otherwise shared scratch. */
export function rideLampPose(pose: LampPose, v: RideLampView): LampPose {
  if (v.landing === 1 && v.spread === 1) return pose
  posed.x = pose.x; posed.y = pose.y; posed.z = pose.z; posed.restHeight = pose.restHeight; posed.reach = pose.reach
  posed.landing = pose.landing * v.landing; posed.spread = pose.spread * v.spread
  return posed
}
