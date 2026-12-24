/**
 * What becomes of a goat that is not out of the way in time (#820). It never hurries and never pushes a
 * vehicle, so one steered at it would drive right through it. Instead its protective field (shield.ts)
 * carries it: the bubble floats the goat, still grazing, off the vehicle's flank, and when the vehicle
 * has gone it floats back and sets the goat down where it was.
 *
 * It is a picture, not a plan: each client works it out from the vehicles it sees, as it does the field's
 * flash, and the goat's place in the world, its trips and the room's records do not change.
 */

/** Where a goat's bubble has carried it: metres off its place and off the ground, and whose vehicle it is making way for. */
export interface BubbleRide {
  x: number; z: number; lift: number
  id?: number
  /** The side of the vehicle it went to, and the way that vehicle was going. */
  side: number; hx: number; hz: number
}
export const newBubbleRide = (): BubbleRide => ({ x: 0, z: 0, lift: 0, side: 1, hx: 1, hz: 0 })

export interface Rider { x: number; y: number; z: number; radius: number }
export interface Rammer { id: number; x: number; y: number; z: number; vx: number; vz: number; hull: number }

/** Seconds before the vehicle arrives that the bubble begins to move. */
const AHEAD = .35
/** The fastest a bubble goes, out of the way and back again, metres a second. */
const OUT = 9, BACK = 1.1
/** How high it floats, and the deepest drop beside a ledge it does not sink into, metres. */
const LIFT = .22, HOVER = .5
/** A vehicle's half width, as a share of the radius of its hull. */
const FLANK = .75
/** Ground this much higher or lower, metres, is a side to avoid. */
const STEEP = 1.3
/** Slower than this a vehicle has stopped, metres a second. */
const STOPPED = .3

const ease = (v: number) => { const t = v < 0 ? 0 : v > 1 ? 1 : v; return t * t * (3 - 2 * t) }

/**
 * Move a goat's bubble on by `dt` seconds. `delta(from, to)` is the short way round the world, `rise` the
 * ground that far from the goat's place, above it. Returns whether the bubble holds it.
 */
export function stepBubbleRide(ride: BubbleRide, goat: Rider, vehicles: readonly Rammer[], dt: number,
  delta: (from: number, to: number) => number, rise: (dx: number, dz: number) => number): boolean {
  if (!(dt > 0) || !Number.isFinite(goat.x + goat.y + goat.z + goat.radius)) return ride.lift > .01 || ride.x !== 0 || ride.z !== 0
  let most = 0, tx = 0, tz = 0, moving = false
  for (const v of vehicles) {
    if (!Number.isFinite(v.x + v.y + v.z + v.vx + v.vz + v.hull) || Math.abs(v.y - goat.y) > 2.5) continue
    const dx = delta(v.x, goat.x), dz = delta(v.z, goat.z), speed = Math.hypot(v.vx, v.vz), mine = ride.id === v.id
    const long = v.hull + goat.radius, wide = FLANK * v.hull + goat.radius, lead = Math.max(.6, speed * AHEAD)
    if (Math.abs(dx) + Math.abs(dz) > 2 * (long + lead)) continue
    // One that has stopped beside it keeps the side it had. One parked before the goat came is not in its way.
    if (speed < STOPPED && !mine) continue
    const hx = speed < STOPPED ? ride.hx : v.vx / speed, hz = speed < STOPPED ? ride.hz : v.vz / speed
    const along = dx * hx + dz * hz, off = hx * dz - hz * dx
    const share = Math.abs(off) >= wide || along < -long ? 0 : ease((long + lead - along) / lead)
    if (!(share > most)) continue
    let side = ride.side
    if (!mine) {
      side = off < 0 ? -1 : 1
      const steep = (s: number) => Math.abs(rise(-hz * (s * wide - off), hx * (s * wide - off))) > STEEP
      if (steep(side) && !steep(-side)) side = -side
    }
    const push = (side * wide - off) * share
    most = share; tx = -hz * push; tz = hx * push; moving = speed >= STOPPED
    ride.id = v.id; ride.side = side; ride.hx = hx; ride.hz = hz
  }
  const gx = tx - ride.x, gz = tz - ride.z, gap = Math.hypot(gx, gz), step = (most > 0 ? OUT : BACK) * dt
  if (gap <= step) { ride.x = tx; ride.z = tz } else { ride.x += gx / gap * step; ride.z += gz / gap * step }
  const away = most > 0 ? moving : ride.x !== 0 || ride.z !== 0
  ride.lift += ((away ? LIFT : 0) - ride.lift) * Math.min(1, dt * 7)
  if (!(most > 0) && !away) { ride.id = undefined; if (ride.lift < .005) ride.lift = 0 }
  return away || ride.lift > .01 || most > 0
}

/** How far the bubble holds the goat above or below its own place, over ground that is `rise` higher. */
export const bubbleHeight = (ride: BubbleRide, rise: number) => Math.max(-HOVER, rise) + ride.lift
