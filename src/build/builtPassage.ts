/**
 * Floors and walls of what stands in a world, for finding a way past it (wayOut.ts). Asked of the
 * colliders, so a hall's door is a way through and its wall is not, and a ramp leads up to its deck.
 */
import { RAPIER } from '../core/physics'

export interface Passage {
  /** The highest built floor at (x, z) no higher than `top`, or -Infinity. */
  floor(x: number, z: number, top: number): number
  /** Whether something built stands between two points on the floor, at a vehicle's height. */
  wall(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean
}

/** What must fit between built things for a vehicle to pass: a ball this wide, its middle this far over the floor, m. */
const RADIUS = 1
const HEIGHT = 1.7
/** How far down a built floor is looked for, m. */
const DROP = 120
const NO_TURN = { x: 0, y: 0, z: 0, w: 1 }

/** What stands at this moment, or null where nothing does. Take one per search. */
export function builtPassage(world: RAPIER.World, colliders: readonly RAPIER.Collider[]): Passage | null {
  if (!colliders.length) return null
  const built = new Set(colliders.map(c => c.handle))
  const only = (c: RAPIER.Collider) => built.has(c.handle)
  const ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
  const ball = new RAPIER.Ball(RADIUS), at = { x: 0, y: 0, z: 0 }, way = { x: 0, y: 0, z: 0 }
  return {
    floor(x, z, top) {
      ray.origin.x = x; ray.origin.y = top; ray.origin.z = z
      const hit = world.castRay(ray, DROP, false, undefined, undefined, undefined, undefined, only)
      return hit ? top - hit.timeOfImpact : -Infinity
    },
    wall(ax, ay, az, bx, by, bz) {
      at.x = ax; at.y = ay + HEIGHT; at.z = az
      way.x = bx - ax; way.y = by - ay; way.z = bz - az
      return !!world.castShape(at, NO_TURN, way, ball, 0, 1, false, undefined, undefined, undefined, undefined, only)
    },
  }
}
