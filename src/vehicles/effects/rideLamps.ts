/**
 * Your own lamps as you see them from the driver's seat (#858).
 *
 * A round lamp lights the ground nearest it brightest (lamps.ts). From Orbit that reads as a pool
 * at the bumper. From the seat it is a white patch in the driver's lap: Rey has no body in front
 * of the eyes, and Ride draws every other vehicle's body partly see-through, so the patch shines
 * up through the bonnet. These settings shape only the local player's own lamps, and only while
 * the camera is in the seat. Orbit, and every other player's view, is untouched.
 */
import { defineParam } from '../../../shared/params'
import type { LampPose } from './lamps'

/** Metres from the lamp at which the light on the ground reaches full strength, as a dipped beam evens out the road. 0 is off. */
export const rideLampClear = defineParam<number>({
  id: 'light.rideLampClear', label: 'Ride view: your lamps reach full strength at (m)', group: 'Light', scope: 'client',
  default: 0, min: 0, max: 20, step: .5,
})
/** How many times further ahead the beam lands. 1 is where it lands from Orbit. */
export const rideLampThrow = defineParam<number>({
  id: 'light.rideLampThrow', label: 'Ride view: your lamps land further ahead (x)', group: 'Light', scope: 'client',
  default: 1, min: 1, max: 4, step: .1,
})
/** The strength of the light. 1 is its strength from Orbit. */
export const rideLampLevel = defineParam<number>({
  id: 'light.rideLampLevel', label: 'Ride view: your lamps\' strength (x)', group: 'Light', scope: 'client',
  default: 1, min: 0, max: 1, step: .05,
})

/** A near gain that changes nothing: full strength from a millimetre out. */
export const NEAR_OPEN = 1e6
/** The light at distance d is multiplied by min(1, d * d * nearGain). */
export function rideNearGain(riding: boolean, metres = rideLampClear.value): number {
  return riding && metres > 0 ? 1 / (metres * metres) : NEAR_OPEN
}

const thrown = { x: 0, y: 0, z: 0, restHeight: 0, landing: 0, spread: 0, reach: 0 }
/** The lamp pose the driver sees: the vehicle's own, thrown further ahead from the seat. Reused between calls. */
export function rideLampPose(pose: LampPose, riding: boolean): LampPose {
  const far = rideLampThrow.value
  if (!riding || far === 1) return pose
  Object.assign(thrown, pose)
  thrown.landing = pose.landing * far
  return thrown
}
