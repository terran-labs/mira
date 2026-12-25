/**
 * World arch (#993): a vehicle on the arch when the ground under it is rebuilt.
 *
 * A rebuild of the same world (a change of quality, a host's terrain setting, the arch itself
 * turned on) puts each vehicle back on the ground where it was, by the terrain's height. The
 * arch's deck is not terrain: it stands up to 6 m over it, on a solid footing. A vehicle parked
 * on it would be put down inside the stone. This finds its place on the stone instead.
 *
 * It asks the colliders themselves, so it holds for the deck, its ramps, its terraces and a
 * causeway alike, and for whatever shape the stone is given next.
 */

interface Point { x: number; y: number; z: number }

/** What is asked of a collider. Rapier's own is one. */
export interface StoneCollider {
  containsPoint(point: Point): boolean
  castRay(ray: { origin: Point; dir: Point }, maxToi: number, solid: boolean): number
}

/** How far over the deck the look down begins, metres: over any vehicle, inside the ring. */
const LOOK_FROM = 5
/** Stone standing further than this over the deck is the ring or its foot, metres: nothing is put down on it. */
const STEP = 0.1
/** Where to look, metres along the way through: straight down, then clear of the ring on either side of it. */
const LOOK_ALONG: readonly number[] = [0, 4, -4, 8, -8]

/**
 * Where a vehicle that is in or under the stone belongs, on top of it, or null for one that is in
 * no such trouble. `at` is its body, `rest` the body's height over what it stands on, `deck` the
 * height of the deck and `through` the direction through the opening. `open`: there is water under
 * the causeway, so only a vehicle inside the stone itself is out of place. On dry land a ramp is
 * filled to the ground and only its top is a collider: nothing belongs under it.
 */
export function seatOnStone(colliders: readonly StoneCollider[], at: Point, rest: number, deck: number, through: { x: number; z: number }, open: boolean): Point | null {
  if (!Number.isFinite(at.x + at.y + at.z + rest + deck)) return null
  const feet = at.y - rest
  const inside = (p: Point): boolean => colliders.some(c => c.containsPoint(p))
  for (const along of LOOK_ALONG) {
    const origin = { x: at.x + through.x * along, y: Math.max(deck, at.y) + LOOK_FROM, z: at.z + through.z * along }
    // In the ring: there is no floor to stand on in this column.
    if (inside(origin)) continue
    const ray = { origin, dir: { x: 0, y: -1, z: 0 } }
    let nearest = Infinity
    for (const c of colliders) {
      const hit = c.castRay(ray, origin.y - feet, true)
      if (hit >= 0 && hit < nearest) nearest = hit
    }
    const top = origin.y - nearest
    if (along === 0) {
      // A few centimetres is only how it sits on its suspension.
      if (!(top > feet + 0.05)) return null
      if (open && !inside(at) && !inside({ x: at.x, y: at.y - rest * 0.8, z: at.z })) return null
    }
    // The ring's inner face slopes like the side of a bowl, and its foot is a block: the deck is beside it.
    if (!Number.isFinite(top) || top > deck + STEP) continue
    return { x: origin.x, y: top + rest, z: origin.z }
  }
  return null
}
