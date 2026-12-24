/**
 * The hillside worn into a cave mouth (#817).
 *
 * The owner, 24 December 2026: "All your caves are such hard cuts from the normal outer face of the
 * terrain. Can't you sculpt the terrain into the opening of the cave more?" A cave cut out of an
 * untouched slope reads as a punched hole however clean its edge. Here the slope itself gives way
 * toward the door: a hollow whose bed is the cave's floor, whose sides rise from the door's width
 * out to the natural ground, and whose back climbs steeply into the hill for a couple of metres
 * before the roof begins, so there is a brow over a recess and the ground leads the eye in.
 *
 * It is a lowering of the hill's height inside the cells the cave draws itself (realHoles.ts), in
 * the cave's mesh and collider only: `data.heights` is untouched, so world links and everything
 * placed by the heightfield keep their ground. It is exactly zero from plan distance WEAR_REACH
 * outward, which is inside the reach the cells are opened for.
 *
 * Not yet called by the mesher: wired in once the plain join has been seen in frames.
 */
import { type CavernPlacement, centreline, floorAt, planDistance } from './cavernShape'
import { noise3 } from './field'
import { smoothstep } from '../noise'

/** Beyond this plan distance from the cave the hill is exactly its own. Under the mesher's own reach (12 m). */
export const WEAR_REACH = 11
/** The deepest the hill is ever lowered, metres. */
export const WEAR_DEEPEST = 7

/** One mouth: `out` metres outside its first covered section (negative inside), `dt` metres off the centreline. */
function hollowFloor(c: CavernPlacement, floor: number, out: number, dt: number): number {
  // Sides: level for most of the door's width, then a bank that steepens as it climbs.
  const side = Math.max(0, Math.abs(dt) - c.tunnelHalf * 0.8)
  const bank = 0.5 * side + 0.07 * side * side
  // Back: past the door the hollow's bed climbs steeply into the hill, so the roof starts a little way in.
  const back = out < 0 ? -out * 2.4 : 0
  return floor + bank + back
}

/**
 * How far the hill is lowered at local (s, t) with the untouched ground at height `ground`, metres.
 * Zero wherever the ground is already at or below the hollow, and from WEAR_REACH outward.
 */
export function mouthWear(c: CavernPlacement, s: number, t: number, ground: number): number {
  const pd = planDistance(c, s, t)
  if (pd >= WEAR_REACH) return 0
  const reach = 1 - smoothstep(WEAR_REACH - 6, WEAR_REACH, pd)
  let target = hollowFloor(c, floorAt(c, c.portal), c.portal - s, t - centreline(c, c.portal))
  if (c.through && c.exitPortal !== undefined) {
    const far = hollowFloor(c, floorAt(c, c.exitPortal), s - c.exitPortal, t - centreline(c, c.exitPortal))
    if (far < target) target = far
  }
  const over = ground - target
  if (over <= -1.5) return 0
  // A soft knee where the hollow's bank meets the natural slope, so the two meet in a curve, not a crease.
  const soft = over <= 0 ? 0.5 * (over + Math.sqrt(over * over + 0.6)) * smoothstep(-1.5, 0, over) : 0.5 * (over + Math.sqrt(over * over + 0.6))
  // Rock does not wear evenly: beds a few metres thick stand proud or fall back.
  const beds = 0.78 + 0.22 * noise3(s * 0.19, ground * 0.33, t * 0.19, 8170)
  const wear = reach * soft * beds
  return wear > WEAR_DEEPEST ? WEAR_DEEPEST : wear < 1e-4 ? 0 : wear
}
