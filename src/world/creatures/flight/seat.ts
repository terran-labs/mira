/**
 * Where a visit to a bird starts (`?meet=`, #1065): beside the seat it is sitting on, or comes
 * down to while the visitor watches.
 *
 * A bird in the air is a speck forty metres up, and under it there is nothing to see. But every
 * circuit begins and ends on a seat, a top of open ground, and a bird that sits there is as near
 * and as still as a goat. So the plan is read for the next moment the bird is down, as a pod's is
 * read for its next leap (`swim/show.ts`). Nothing is moved: the place and the moment are the
 * circuit's own, at the room's clock.
 */
import { MEET_LATER, MEET_SHOW_BY, MEET_SMALL, type Whereabouts } from '../meet'
import type { FlightPath } from './plan'
import { flightPose, newFlightPose } from './pose'

export interface BirdSeat {
  /** Room time it is down by, seconds; `from` itself when it is already sitting then. */
  t: number
  x: number; y: number; z: number
  /** Heading about +Y, as `FlightPose.yaw`. */
  yaw: number
}

/** The first moment from room time `from` that the bird sits, looked for one whole circuit on. */
export function nextSeat(path: FlightPath, from: number): BirdSeat | undefined {
  const pose = newFlightPose()
  // A second at a time: the shortest sit in any circuit is many seconds.
  for (let t = from; t <= from + path.period + 1; t += 1) {
    if (flightPose(path, t, pose).perched > .98) return { t, x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw }
  }
  return undefined
}

/**
 * The bird of this circuit at room time `t`, as a place to start a visit beside. On its seat, or
 * coming down to it within the half minute (`MEET_SHOW_BY`): beside that seat, near to, as a small
 * animal is met. Otherwise under where it flies when it is first seen, and the console says when
 * and where it next sits. `settle` gives the place it rests at for a seat, where that differs.
 */
export function birdWhereabouts(path: FlightPath | undefined, t: number,
  settle?: (seat: BirdSeat) => { x: number; y: number; z: number }): Whereabouts | undefined {
  if (!path) return undefined
  const seat = nextSeat(path, t + MEET_LATER), wait = seat ? seat.t - t : Infinity
  if (seat && wait <= MEET_SHOW_BY) {
    // Where it rests, when that is not the seat itself: a Glasswing hangs from the glass a little way off.
    const rest = settle?.(seat) ?? seat, here = { x: rest.x, y: rest.y, z: rest.z }
    const note = wait <= MEET_LATER ? 'it sits here' : `it comes down to sit here in ${Math.round(wait)} s`
    // Model +X is forward: a heading `yaw` about +Y faces (cos yaw, -sin yaw) over the ground.
    return { ...here, hx: Math.cos(seat.yaw), hz: -Math.sin(seat.yaw), keep: MEET_SMALL, later: here, note }
  }
  const pose = flightPose(path, t + MEET_LATER, newFlightPose())
  if (!Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z)) return undefined
  const here = { x: pose.x, y: pose.y, z: pose.z }
  const next = seat ? `; it next sits in ${Math.max(1, Math.round(wait / 60))} min at ${seat.x.toFixed(0)}, ${seat.z.toFixed(0)}` : ''
  return { ...here, hx: Math.cos(pose.yaw), hz: -Math.sin(pose.yaw), later: here, note: `it is in the air over this place${next}` }
}
