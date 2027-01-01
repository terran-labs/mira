/**
 * Whether a vehicle is in the solid parts of what a player built (#542), asked of the colliders
 * themselves. A hangar, a dome, a gate and the ground under a terrace are places to be: only a
 * vehicle overlapping geometry, or shut inside something with no way in, is "in" a piece.
 *
 * Used for one thing: a guest arriving in a room where the host has built on the spot the guest
 * was saved at (BuildMode.arriveClear, vehicleGuard.clearArrival). The colliders are asked
 * directly, so the answer is right the moment they are made, before the world has stepped.
 */
import { RAPIER } from '../core/physics'

/**
 * The probe: an upright drum inside every vehicle's body. Wider than the thickest wall (a hangar's,
 * 2.2 m), so a body in a wall always crosses one of its faces. Its underside is far enough above
 * the wheels that the floor of the steepest ramp (20 degrees: 0.42 m of rise across the drum) is
 * not touched by a vehicle parked on it.
 */
const PROBE_RADIUS = 1.15
const WHEEL_CLEARANCE = 0.55
const ABOVE_CENTRE = 0.8
/** How far a floor may be under the body's centre and still be what the vehicle stands on, m. */
const FLOOR_REACH = 1.5
/** The widest thing a vehicle can be shut inside: a foundation skirt at its deepest, m across. */
const SHUT_IN_REACH = 140
/** On a built floor, walls this close all round are a tower's shaft, not a hall, m. */
const SHUT_IN_ON_FLOOR = 9
const SHUT_IN_UP = 80

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 }
const AROUND = Array.from({ length: 8 }, (_, i) => ({ x: Math.cos((i / 8) * Math.PI * 2), y: 0, z: Math.sin((i / 8) * Math.PI * 2) }))

/**
 * True when a vehicle whose body centre is at (x, y, z), `rest` metres above what its wheels stand
 * on, is in something solid:
 *  - its body overlaps a surface (a wall, a column, a floor it is sunk in); or
 *  - it is shut in: built surfaces overhead and on every side. Under the floor of a foundation, or
 *    inside a tower's shaft. A vehicle standing on a built floor is shut in only when the walls
 *    are close all round, so a hall with a roof and four walls is not.
 */
export function builtSolidAt(colliders: readonly RAPIER.Collider[], x: number, y: number, z: number, rest: number): boolean {
  if (!colliders.length || !Number.isFinite(x + y + z)) return false
  const top = y + ABOVE_CENTRE
  const bottom = rest >= WHEEL_CLEARANCE + 0.1 ? y - rest + WHEEL_CLEARANCE : y - 0.1
  const halfHeight = (top - bottom) / 2
  const drum = new RAPIER.Cylinder(halfHeight, PROBE_RADIUS)
  const centre = { x, y: top - halfHeight, z }
  if (colliders.some(c => c.intersectsShape(drum, centre, IDENTITY))) return true

  const origin = { x, y, z }
  const hit = (dir: { x: number; y: number; z: number }, reach: number) => {
    const ray = new RAPIER.Ray(origin, dir)
    return colliders.some(c => { const t = c.castRay(ray, reach, false); return t >= 0 && t <= reach })
  }
  if (!hit({ x: 0, y: 1, z: 0 }, SHUT_IN_UP)) return false
  const onFloor = hit({ x: 0, y: -1, z: 0 }, Math.max(rest, 0) + FLOOR_REACH)
  const reach = onFloor ? SHUT_IN_ON_FLOOR : SHUT_IN_REACH
  return AROUND.every(dir => hit(dir, reach))
}
