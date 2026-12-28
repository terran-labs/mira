/**
 * What becomes of a goat with a vehicle about to drive where it stands (#820). It does not make way, and it never slows a vehicle or
 * pushes one: its protective field takes it straight up, holds it over the roof while the vehicle passes under it, and sets it down
 * where it stood. In the air it hangs at its ease and looks at whoever goes by.
 *
 * Its place comes from the room's plan. Only if a parked vehicle leaves nowhere to put all four hooves and would swallow its trunk
 * does the field ease it to one side. Measure that step from the planned stand so a late arrival sees the same landing.
 */
import { Quaternion, Vector3 } from 'three/webgpu'
import { RAPIER } from '../../core/physics'
import { drain } from '../../core/sliced'
import { buggyTemplateSteps } from '../../vehicles/skins/MiraBuggySkin'
import { Surface } from '../../vehicles/buggygen/parts/surface'
import type { WorldPerson } from '../people'
import type { CreatureMember } from './plan'
import { settlePose, type CreatureGround, type CreaturePose } from './pose'
import { MOUNTAIN_GOAT } from './worldFauna/goatHabitat'

/** A goat's height in its field, and what it is there for. */
export interface FieldLift {
  /** Metres over its place, how fast that grows, metres a second, and how high it is to be. */
  lift: number; rises: number; to: number
  /** The vehicle it is lifted for, or last was, and the seconds since any was in its way. */
  id?: number; rest: number
  /** How far the feet have unfolded onto a parked roof, and each sole's height relative to the highest. */
  planted: number; soles: number[]
  roof?: RoofContact
  /** How far off its place it still is, metres and radians, when word of a stand came after that had begun; and how fast it goes home. */
  x: number; z: number; turn: number; pace: number
  stepping?: boolean
  /** Where its pose had it last. */
  px: number; pz: number
}
export const newFieldLift = (): FieldLift => ({ lift: 0, rises: 0, to: 0, rest: 0, planted: 0, soles: [], x: 0, z: 0, turn: 0, pace: 0, px: NaN, pz: NaN })

/** A vehicle as a goat's field reckons with it. */
export interface Comer {
  chassis?: WorldPerson['chassis']; vehicle?: WorldPerson['vehicle']
  id: number; x: number; y: number; z: number; vx: number; vy: number; vz: number
  /** The way it points, how fast its way turns, radians a second from +X toward +Z, and how fast it is being pulled down, metres a second squared. */
  hx: number; hz: number; turn: number; falls: number
  /** Half its width and its length, and how far it reaches under and over its own middle, metres. */
  beam: number; long: number; under: number; top: number
  /** Seconds since its speed was another. */
  since: number
}
/** A size for whoever has none to tell, metres. */
const SIZE = 1.5, UNDER = .6, TOP = 1.2
/** A driver's hands and a car's springs are never quite still: how it turns and falls is evened out over this long, seconds. */
const EVENS = .3
/** Its speed changes with each step of the physics, and pictures come in between. When it has been the same for longer than this, seconds, it goes straight on. */
const SAME = .1
/** A vehicle now, given what it was a moment before. */
export function comerOf(v: WorldPerson, was: Comer | undefined, dt: number): Comer {
  const vx = v.vx ?? 0, vy = v.vy ?? 0, vz = v.vz ?? 0, speed = Math.hypot(vx, vz), goes = speed > .3
  let turn = was?.turn ?? 0, falls = was?.falls ?? 0, since = (was?.since ?? 0) + dt
  if (was && dt > 0 && (vx !== was.vx || vy !== was.vy || vz !== was.vz || since > SAME)) {
    const k = Math.min(1, since / EVENS), before = Math.hypot(was.vx, was.vz)
    const now = goes && before > .3 ? Math.atan2(was.vx * vz - was.vz * vx, was.vx * vx + was.vz * vz) / since : 0
    turn = was.turn + (Math.max(-1.5, Math.min(1.5, now)) - was.turn) * k
    // A step seen in one short picture looks like more than it is, and evens out with the next.
    falls = Math.max(-12, was.falls + (Math.max(-30, Math.min(0, (vy - was.vy) / since)) - was.falls) * k)
    since = 0
  }
  const hx = v.heading !== undefined ? -Math.sin(v.heading) : goes ? vx / speed : was?.hx ?? 1, hz = v.heading !== undefined ? -Math.cos(v.heading) : goes ? vz / speed : was?.hz ?? 0
  const size = v.radius ?? SIZE
  return { id: v.id, x: v.x, y: v.y, z: v.z, vx, vy, vz, hx, hz, turn, falls, since, beam: v.beam || size, long: v.long || size, under: v.under ?? UNDER, top: v.top ?? TOP,
    chassis: v.chassis, vehicle: v.vehicle }
}

/** How far a goat's body reaches from its middle at unit scale, coat and horns: ahead, behind, to a side and up, metres. */
export const BODY = { ahead: .84, behind: .65, side: .28, high: 1.2 } as const
/** The room it keeps from a vehicle's sides, metres, and how much more for every metre that still has to come, for it may steer, up to so much. */
const ROOM = .25, DOUBT = .03, DOUBTS = .5
/** How far over the roof its hooves are held, metres: a vehicle may ride over ground some of that higher than the goat's own. */
const OVER = .45
/** Further than this over the ground a vehicle is in the air, metres. Nearer, it may only be on its way over a dip or an edge. */
const FLIES = .9
/** What no vehicle drives up: a step of so much, metres, and more than this far up for every metre on. */
const STEP = .5, STEEP = 1.2
/** How closely it looks ahead, seconds. */
const GLANCE = .1
/** Seconds it is held once nothing is under it, and that it looks after a vehicle once that is gone. */
const HOLD = .35, WATCHES = 3.5
/** How soon before a vehicle is there it is to be up, seconds. */
const EARLY = .25
/** How gently at the least it is lifted, how hard for one that turned up late, metres a second squared, and the fastest it goes up. */
const LIFTS = 3, HARD = 45, FAST = 9
/** The fastest it comes down, metres a second, and how softly it starts and ends that, metres a second squared. */
const SINKS = 1.7, SOFT = 2.2
/** How fast it goes to a place it should have been at already, metres a second, and how high at the most it is held over the ground as it goes there. */
const HOMEWARD = 2.5, SKIP = .3
/** What is no distance at all, metres. */
const NIL = .002
/** How often it asks its day's plan where it will be in the time it looks ahead. In between it goes straight from one place to the next. */
const ASKS = 4
/** What the plan said: how far from its place now, metres, and how far round, as a cosine and a sine. */
const way = Array.from({ length: ASKS + 1 }, () => ({ x: 0, z: 0, c: 1, s: 0 }))

/** The speed from which it can stop in `left`, slowing by `by` a second, in frames of `dt`. */
const brakes = (left: number, by: number, dt: number) => Math.sqrt((by * dt / 2) ** 2 + 2 * by * left) - by * dt / 2
const ease = (v: number) => { const t = v < 0 ? 0 : v > 1 ? 1 : v; return t * t * (3 - 2 * t) }

/** How far a goat at that height has let its legs go, 0 to 1. */
export const hangs = (lift: number) => ease((lift - .04) / .7)

// At rest the steering margin no longer counts. Project the whole hull onto the
// ground, including the part of a tilted roof hanging out beyond the wheels.
function overlaps(v: Comer, at: CreaturePose, scale: number, x: number, z: number): boolean {
  const half = (BODY.ahead + BODY.behind) * scale / 2, side = BODY.side * scale
  const centre = (BODY.ahead - BODY.behind) * scale / 2
  const q = v.chassis ? new Quaternion().copy(v.chassis.rotation()) : undefined
  const f = q ? new Vector3(0, 0, -1).applyQuaternion(q) : { x: v.hx, z: v.hz }
  const r = q ? new Vector3(1, 0, 0).applyQuaternion(q) : { x: -v.hz, z: v.hx }
  const u = q ? new Vector3(0, 1, 0).applyQuaternion(q) : { x: 0, z: 0 }
  const mid = (v.top - v.under) / 2, height = (v.top + v.under) / 2
  x += centre * at.hx - mid * u.x; z += centre * at.hz - mid * u.z
  // A projected box can have six sides. Test both goat axes and the normal of
  // each projected vehicle edge. The vertical edge vanishes on level ground.
  const clear = (a: number, b: number) => {
    const goat = half * Math.abs(a * at.hx + b * at.hz) + side * Math.abs(b * at.hx - a * at.hz)
    const car = v.long * Math.abs(a * f.x + b * f.z) + v.beam * Math.abs(a * r.x + b * r.z) + height * Math.abs(a * u.x + b * u.z)
    return a * a + b * b > 1e-12 && Math.abs(a * x + b * z) >= goat + car
  }
  return !clear(at.hx, at.hz) && !clear(-at.hz, at.hx) && !clear(-f.z, f.x) && !clear(-r.z, r.x) && !clear(-u.z, u.x)
}

let deck: Surface | undefined
/** The collision hull extends past the bonnet. Use the same shell and fitted glass
 * as the visible Buggy. The shared template owns these meshes. */
export function* buggyDeckSteps() {
  if (!deck) {
    const shape = yield* buggyTemplateSteps()
    deck = Surface.from([...shape.staticBodyMeshes, ...shape.canopyMeshes].map(part => part.geometry))
  }
  return deck
}

interface RoofContact {
  car: Comer; rotation: Quaternion
  x: number; y: number; z: number; hx: number; hz: number; pitch: number; scale: number
  feet: { x: number; z: number }[]
  top?: number; soles: number[]
  aside?: { x: number; z: number }
}

type Neighbours = () => { x: number; z: number; radius: number }[]

// The barrel between rump and shoulders, without the coat, horns or head.
// A brush at the edge is harmless. Only a deeper overlap needs a step.
function landingStep(body: NonNullable<Comer['chassis']>, at: CreaturePose, scale: number, land: CreatureGround, x: number, z: number, neighbours?: Neighbours) {
  const trunk = new RAPIER.Capsule(.29 * scale, .2 * scale)
  const axis = new Vector3(at.hx, Math.tan(at.pitch), at.hz).normalize()
  const angle = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis)
  const origin = body.translation()
  const centre = new Vector3(origin.x + x, at.y + .735 * scale, origin.z + z).addScaledVector(axis, -.045 * scale)
  const point = new Vector3(), ground = land(at.x, at.z)
  const blocked = (dx: number, dz: number, brush: number) => {
    point.set(centre.x + dx, centre.y + land(at.x + dx, at.z + dz) - ground, centre.z + dz)
    for (let i = 0; i < body.numColliders(); i++) {
      const part = body.collider(i)
      if (!part.isSensor() && (part.contactShape(trunk, point, angle, 0)?.distance ?? 0) < -brush) return true
    }
    return false
  }
  if (!blocked(0, 0, .25)) return
  // Search outwards on the near side. Check the entire step against each
  // neighbour, including its chosen landing if it too is making room.
  const others = neighbours?.() ?? []
  const away = Math.atan2(z, x)
  for (let i = 1; i <= 40; i++) for (let j = 0; j <= 8; j++) {
    const a = away + (j % 2 ? 1 : -1) * Math.ceil(j / 2) * Math.PI / 8
    const distance = .05 * i, ux = Math.cos(a), uz = Math.sin(a)
    if (others.some(p => {
      const along = Math.max(0, Math.min(distance, p.x * ux + p.z * uz))
      return Math.hypot(p.x - along * ux, p.z - along * uz) < p.radius + MOUNTAIN_GOAT.radius * scale
    })) continue
    const dx = distance * ux, dz = distance * uz
    if (!blocked(dx, dz, .20)) return { x: dx, z: dz }
  }
}

function roofUnder(last: RoofContact | undefined, v: Comer, body: NonNullable<Comer['chassis']>, at: CreaturePose, scale: number, delta: (from: number, to: number) => number, land: CreatureGround, neighbours?: Neighbours): RoofContact {
  const rotation = new Quaternion().copy(body.rotation()).normalize()
  // Measure from the last sample so slow drift adds up. A small turn can
  // move the end of the roof even when the chassis centre stays still.
  if (last && last.car.chassis === body && last.car.vehicle === v.vehicle && last.scale === scale &&
    last.car.top === v.top && last.car.beam === v.beam && last.car.long === v.long && last.car.under === v.under) {
    const car = last.car, radius = Math.hypot(v.long, v.beam, Math.max(v.top, v.under))
    const travel = Math.hypot(v.x - car.x, v.y - car.y, v.z - car.z) + radius * rotation.angleTo(last.rotation)
    const step = Math.hypot(at.x - last.x, at.y - last.y, at.z - last.z) + scale * BODY.ahead * Math.hypot(at.hx - last.hx, at.hz - last.hz, at.pitch - last.pitch)
    const mm = .001
    if (travel < mm && step < mm && at.feet.every((p, i) => Math.hypot(p.x - last.feet[i].x, p.z - last.feet[i].z) < mm)) return last
  }
  const soles: number[] = []
  const height = v.long + v.beam + v.top + v.under, down = new RAPIER.Ray({ x: 0, y: v.y + height, z: 0 }, { x: 0, y: -1, z: 0 })
  const inverse = rotation.clone().invert(), dir = new Vector3(0, -1, 0).applyQuaternion(inverse)
  const surface = (x: number, z: number) => {
    if (v.vehicle === 'buggy') {
      const origin = new Vector3(x, height, z).applyQuaternion(inverse)
      const hit = (deck ?? drain(buggyDeckSteps())).ray([origin.x, origin.y, origin.z], [dir.x, dir.y, dir.z], height * 2)
      return hit ? down.origin.y - origin.distanceTo(new Vector3(...hit.point)) : -Infinity
    }
    down.origin.x = v.x + x; down.origin.z = v.z + z
    let y = -Infinity
    for (let j = 0; j < body.numColliders(); j++) {
      const part = body.collider(j)
      if (part.isSensor()) continue
      const hit = part.castRay(down, height * 2, false)
      if (hit >= 0) y = Math.max(y, down.origin.y - hit)
    }
    return y
  }
  let highest = -Infinity
  for (const [i, foot] of at.feet.entries()) {
    soles[i] = surface(delta(v.x, foot.x), delta(v.z, foot.z))
    highest = Math.max(highest, soles[i])
  }
  const sample: RoofContact = { car: { ...v }, rotation, x: at.x, y: at.y, z: at.z, hx: at.hx, hz: at.hz, pitch: at.pitch, scale,
    feet: at.feet.map(({ x, z }) => ({ x, z })), soles }
  // Decide before filling in missing soles. A bonnet far below the glass
  // cannot support an outstretched leg. Cache a miss just like a hit.
  const reach = .5 * scale
  if (v.vehicle !== undefined && !soles.every(y => Number.isFinite(y) && y > at.y && highest - y <= reach)) {
    sample.aside = landingStep(body, at, scale, land, delta(v.x, at.x), delta(v.z, at.z), neighbours)
    return sample
  }
  // Keep the conservative height for a stand-in hull without a vehicle type.
  if (!Number.isFinite(highest)) {
    const x = delta(v.x, at.x), z = delta(v.z, at.z)
    for (const on of [BODY.ahead, 0, -BODY.behind]) for (const out of [-BODY.side, 0, BODY.side])
      highest = Math.max(highest, surface(x + scale * (on * at.hx - out * at.hz), z + scale * (on * at.hz + out * at.hx)))
  }
  // A hoof beyond the roof cannot reach down to a bumper or the road.
  for (let i = 0; i < soles.length; i++) soles[i] = highest - soles[i] <= reach ? soles[i] - highest : 0
  sample.top = Number.isFinite(highest) ? highest : v.y + v.top
  return sample
}

/**
 * When a vehicle will be where the goat is, seconds from now, and how high over the ground there its roof will then be. Nothing if it goes by,
 * and nothing if it goes by below, along the foot of the goat's ledge, or above: how high each of them is says only whether they can meet
 * anywhere on its way, never when the goat is to be up.
 */
function comes(v: Comer, at: CreaturePose, scale: number, ahead: number, mine: boolean, delta: (from: number, to: number) => number, land: CreatureGround): { soon: number; roof: number; parked?: boolean } | undefined {
  const x = delta(v.x, at.x), z = delta(v.z, at.z), speed = Math.hypot(v.vx, v.vz), both = speed + at.speed
  const low = v.y - v.under, gap = low - land(v.x, v.z), flies = gap > FLIES, ground = land(at.x, at.z), step = Math.min(GLANCE, v.long / Math.max(1, both))
  const stopped = !flies && speed < .05 && Math.abs(v.vy) < .05
  const parked = stopped && !at.moving && way.every(p => Math.abs(p.x) + Math.abs(p.z) < NIL)
  if (parked && !overlaps(v, at, scale, x, z)) return
  let soon = Infinity, roof = 0, last = land(v.x, v.z), meets = false
  for (let t = 0; t <= ahead; t += step) {
    // In the air it goes on as it does, falling if it is: one that hovers stays up there.
    let foot = flies ? Math.max(0, low + v.vy * t + v.falls * t * t / 2 - ground) : Math.max(0, gap)
    if (foot > BODY.high * scale + ROOM) continue
    // Its way turns as it does now.
    const a = v.turn * t, c = Math.cos(a / 2), s = Math.sin(a / 2), hx = v.hx * Math.cos(a) - v.hz * Math.sin(a), hz = v.hx * Math.sin(a) + v.hz * Math.cos(a)
    const cx = (v.vx * c - v.vz * s) * t, cz = (v.vx * s + v.vz * c) * t
    // And so does the goat's: it may be about to stand, short of whatever is parked there.
    const asked = t / ahead * ASKS, i = Math.min(ASKS - 1, Math.floor(asked)), k = asked - i, p = way[i], q = way[i + 1]
    const gx = x + p.x + (q.x - p.x) * k - cx, gz = z + p.z + (q.z - p.z) * k - cz, gc = p.c + (q.c - p.c) * k, gs = p.s + (q.s - p.s) * k
    // A wall is as far as it goes, unless it is in the air and over that.
    const there = land(v.x + cx, v.z + cz), falls = flies ? low + v.vy * t + v.falls * t * t / 2 : -Infinity
    if (there - last > STEP + STEEP * speed * step && falls < there) break
    last = there
    // How high it stands beside her, over her own ground: it leans as the land under it does, on the side away from her.
    const off = Math.hypot(gx, gz), part = Math.min(1, 1 / Math.max(1e-6, Math.abs(gx * hx + gz * hz) / v.long, Math.abs(gz * hx - gx * hz) / v.beam))
    const lean = flies ? 0 : Math.max(-off, Math.min(off, (there - land(v.x + cx - gx * part, v.z + cz - gz * part)) / part))
    const beside = Math.max(there + (flies ? 0 : gap), falls) + lean - ground
    // Out of its reach only if it is so level as well as leaning: on the lip of a slope it is on its way from one to the other.
    const reaches = beside - Math.min(0, lean) + v.under + v.top + ROOM >= 0 && beside - Math.max(0, lean) <= BODY.high * scale + ROOM
    if (parked) return reaches ? { soon: 0, roof: v.y + v.top - at.y, parked: true } : undefined
    const room = BODY.side * scale + ROOM + Math.min(DOUBTS, DOUBT * speed * t)
    const hold = mine && !stopped ? ROOM : 0
    let clearance = Infinity
    for (const end of [BODY.ahead * scale, 0, -BODY.behind * scale]) {
      const ex = gx + (at.hx * gc - at.hz * gs) * end, ez = gz + (at.hx * gs + at.hz * gc) * end
      clearance = Math.min(clearance, Math.max(Math.abs(ex * hx + ez * hz) - v.long, Math.abs(ez * hx - ex * hz) - v.beam))
      if (clearance <= room) break
    }
    if (clearance > room + hold) continue
    // The wider margin keeps a goat up as the driver passes. Counting it as
    // an earlier impact made a glancing pass demand a sudden emergency lift.
    if (clearance <= room) soon = Math.min(soon, t)
    // On the ground it follows that, and as its middle goes over the goat it may stand higher there than the goat does, in a dip.
    if (!flies && off < Math.max(.4 * v.long, both * step / 2)) foot += Math.max(0, there - ground)
    if (reaches) { roof = Math.max(roof, foot + v.under + v.top); meets = true }
  }
  return meets ? { soon, roof } : undefined
}

/**
 * A goat's place is all at once another than `was`, where it had it until now: word of a stand came after that had begun. A goat does not
 * leap there. It stays where it is seen, and its field takes it over, close to the ground.
 */
export function stayPut(ride: FieldLift, was: CreaturePose, at: CreaturePose, delta: (from: number, to: number) => number): void {
  const x = delta(at.x, was.x), z = delta(at.z, was.z), turn = ride.turn + Math.atan2(at.hx * was.hz - at.hz * was.hx, at.hx * was.hx + at.hz * was.hz)
  ride.x += x; ride.z += z; ride.px -= x; ride.pz -= z
  ride.stepping = false
  ride.turn = Math.atan2(Math.sin(turn), Math.cos(turn))
}

/**
 * Move a goat's field on by `dt` seconds. `ahead` is how many seconds before a vehicle is there it begins to lift it, `delta(from, to)` the
 * short way round the world, and `later(t)` where the goat's own day has it `t` seconds from now, asked only with a vehicle near. Returns
 * whether the goat is anywhere but on the ground of its own place.
 */
export function stepFieldLift(ride: FieldLift, at: CreaturePose, scale: number, ahead: number, vehicles: readonly Comer[], dt: number,
  delta: (from: number, to: number) => number, land: CreatureGround, later: (t: number) => Pick<CreaturePose, 'x' | 'z' | 'hx' | 'hz'>, neighbours?: Neighbours): boolean {
  // The clock has jumped and it is somewhere else altogether: whatever held it up is not here.
  if (Math.abs(delta(ride.px, at.x)) + Math.abs(delta(ride.pz, at.z)) > 1.5 + 4 * dt) Object.assign(ride, newFieldLift(), { id: undefined, roof: undefined, stepping: false })
  ride.px = at.x; ride.pz = at.z
  if (!(dt > 0) || !Number.isFinite(at.x + at.y + at.z)) return ride.lift > 0 || ride.x !== 0 || ride.z !== 0 || ride.turn !== 0
  let soon = Infinity, to = 0, asked = false, parked = false
  let contact: RoofContact | undefined, edge: RoofContact | undefined
  // On its way home it is seen somewhere else than its place, and a vehicle must go through neither.
  const c = Math.cos(ride.turn), s = Math.sin(ride.turn)
  const seen = ride.x !== 0 || ride.z !== 0 ? { ...at, x: at.x + ride.x, z: at.z + ride.z, hx: at.hx * c - at.hz * s, hz: at.hx * s + at.hz * c } : undefined
  for (const v of vehicles) {
    if (!Number.isFinite(v.x + v.y + v.z + v.vx + v.vy + v.vz + v.beam + v.long)) continue
    if (Math.hypot(delta(v.x, at.x), delta(v.z, at.z)) > (Math.hypot(v.vx, v.vz) + at.speed) * ahead + v.long + v.beam + 2 * scale + Math.hypot(ride.x, ride.z)) continue
    if (!asked) for (let i = 1; i <= ASKS; i++) {
      const then = at.until > ahead ? at : later(i / ASKS * ahead)
      way[i].x = delta(at.x, then.x); way[i].z = delta(at.z, then.z); way[i].c = at.hx * then.hx + at.hz * then.hz; way[i].s = at.hx * then.hz - at.hz * then.hx
    }
    asked = true
    const mine = ride.id === v.id && ride.lift > 0
    const here = comes(v, at, scale, ahead, mine, delta, land)
    for (const it of [here, seen && comes(v, seen, scale, ahead, mine, delta, land)]) {
      if (!it) continue
      // Look out for traffic in both places. Decide where to stand only
      // from the original prints, or each step would undo the last.
      if (ride.stepping && it.parked && it !== here) continue
      const rest = !!it.parked && (!seen || !!ride.stepping)
      const roof = rest && v.chassis ? roofUnder(ride.roof, v, v.chassis, at, scale, delta, land, neighbours) : undefined
      if (roof && roof.top === undefined) {
        if (!edge || roof.aside) edge = roof
        continue
      }
      if (it.soon < soon) { soon = it.soon; ride.id = v.id }
      const need = roof?.top !== undefined ? roof.top - at.y : it.roof + (rest ? 0 : OVER)
      if (need <= to) continue
      to = need; parked = rest; contact = roof
    }
  }
  ride.roof = contact ?? edge
  if (contact) ride.soles = contact.soles
  else if (parked) ride.soles.length = 0
  if (to > 0) { ride.rest = 0; ride.to = to } else { ride.rest += dt; if (ride.rest > HOLD) ride.to = 0 }
  // Off its place it goes there just over the ground: never dragging its hooves.
  const aside = to > 0 ? undefined : edge?.aside
  if (aside) ride.stepping = true
  const x = aside?.x ?? 0, z = aside?.z ?? 0
  const off = Math.hypot(ride.x - x, ride.z - z)
  if (off > 0 || ride.turn !== 0) {
    const left = off + .3 * Math.abs(ride.turn)
    const speed = ride.stepping ? MOUNTAIN_GOAT.walk.speed * scale : HOMEWARD
    ride.pace = Math.min(speed, brakes(left, 6, dt), ride.pace + 6 * dt)
    const part = ride.pace * dt >= left || (left < NIL && left <= speed * dt) ? 0 : 1 - ride.pace * dt / left
    ride.x = x + (ride.x - x) * part; ride.z = z + (ride.z - z) * part; ride.turn *= part
    if (!part && !aside) ride.stepping = false
    // If the vehicle stopped under a raised goat, clear the hull before
    // descending. A late joiner already at ground level takes the short step.
    const over = aside && ride.lift > SKIP ? ride.lift : Math.min(SKIP, .04 + .6 * left)
    ride.to = Math.max(ride.to, part ? over : 0)
  } else ride.pace = 0
  const left = ride.to - ride.lift
  if (left > 0) {
    // As softly as the time there is allows.
    let by = Math.max(LIFTS, 4.4 * ride.to / Math.max(.3, ahead - EARLY) ** 2)
    const takes = () => (2 * Math.sqrt(by * left + ride.rises ** 2 / 2) - ride.rises) / by
    // Over the roof already, it has all the time it wants for the rest.
    while (left > OVER && by < HARD && takes() > soon - EARLY / 2) by *= 1.25
    // It brakes no harder than it takes to stop there.
    ride.rises += Math.max(-Math.max(by, ride.rises ** 2 / (2 * left)) * dt, Math.min(by * dt, Math.min(FAST, brakes(left, by, dt)) - ride.rises))
  // Too high already, for a roof that comes out lower than it looked: it stops within a hand or two.
  } else ride.rises += Math.max(-dt * (ride.rises > 0 ? Math.max(4 * SOFT, ride.rises ** 2) : SOFT), Math.min(HARD * dt, -Math.min(SINKS, brakes(-left, SOFT, dt)) - ride.rises))
  ride.lift = Math.max(0, ride.lift + ride.rises * dt)
  const landing = parked && Math.abs(ride.lift - to) < .25
  ride.planted = Math.max(0, Math.min(1, ride.planted + (landing ? 1 : -1) * dt / HOLD))
  if (ride.to === 0 && ride.lift < NIL) ride.lift = ride.rises = 0
  if (ride.lift === 0 && ride.rest > WATCHES) ride.id = undefined
  return ride.lift > 0 || ride.x !== 0 || ride.z !== 0 || ride.turn !== 0
}

/** Put a pose where the field has the goat: level, its hooves folded loosely under it, each swaying a little in its own time. */
export function applyFieldLift(ride: FieldLift, member: CreatureMember, land: CreatureGround, pose: CreaturePose, seconds = 0): void {
  const { scale, species: { legs } } = member.spec
  if (ride.x !== 0 || ride.z !== 0 || ride.turn !== 0) {
    const { x, z, hx, hz } = pose, c = Math.cos(ride.turn), s = Math.sin(ride.turn)
    const spun = (p: { x: number; z: number }) => { const px = p.x - x, pz = p.z - z; p.x = x + ride.x + px * c - pz * s; p.z = z + ride.z + px * s + pz * c }
    pose.x += ride.x; pose.z += ride.z; pose.hx = hx * c - hz * s; pose.hz = hx * s + hz * c
    for (const foot of pose.feet) {
      const { hx, hz } = foot
      spun(foot); foot.hx = hx * c - hz * s; foot.hz = hx * s + hz * c; foot.y = land(foot.x, foot.z) + foot.lift
    }
    const { led } = pose.sway
    if (led) for (const print of [led.from, led.to]) { spun(print); print.y = land(print.x, print.z) }
    settlePose(member, land, pose)
  }
  if (!ride.lift) return
  const plant = ease(ride.planted), hang = hangs(ride.lift) * (1 - plant)
  // A short landing after braking. Keep the field's descent limit. Reach
  // with the forelegs before the hind pair, as in the end of a bound.
  const landing = ride.roof && ride.roof.top === undefined && ride.rises < 0 && !pose.moving
    ? Math.sin(Math.PI * ease(ride.lift / (.72 * scale))) * (1 - plant) : 0
  const gait = member.spec.species.fast
  pose.y += ride.lift; pose.pitch *= 1 - .85 * hang - plant; pose.roll *= 1 - .85 * hang - plant
  pose.pitch -= gait.rock * landing
  for (const [i, foot] of pose.feet.entries()) {
    const { fore, footX, footZ } = legs[i], sway = Math.sin(1.7 * seconds + 2.1 * i)
    const on = (footX - (fore ? .1 : .05) + .02 * sway) * scale, out = .85 * footZ * scale, up = ((fore ? .17 : .1) + .012 * sway) * scale
    foot.x += (pose.x + on * pose.hx - out * pose.hz - foot.x) * hang
    foot.z += (pose.z + on * pose.hz + out * pose.hx - foot.z) * hang
    foot.y += ride.lift
    foot.y += (pose.y + up - foot.y) * hang + (pose.y + (ride.soles[i] ?? 0) - foot.y) * plant
    if (landing) {
      const reach = gait.lift * scale * landing
      foot.x += pose.hx * reach * (fore ? 1 : -.5)
      foot.z += pose.hz * reach * (fore ? 1 : -.5)
      foot.y += (fore ? -.5 : .5) * reach
    }
    foot.swing += (.22 - foot.swing) * hang
    if (ride.lift > .02) foot.stance = ride.planted === 1 ? 1 : 0
  }
  // Lean with a tilted roof as the feet unfold. The fore and hind pairs
  // give the pitch, the two sides the roll. Leave a level stand unchanged.
  if (plant && ride.soles.length === 4) {
    const [a, b, c, d] = ride.soles
    const span = (legs[0].footX - legs[2].footX) * scale, width = (legs[0].footZ - legs[1].footZ) * scale
    pose.y += plant * (a + b + c + d) / 4
    const { pitch, roll } = member.spec.species.tilt ?? { pitch: .42, roll: .2 }
    pose.pitch += plant * Math.max(-pitch, Math.min(pitch, Math.atan2(a + b - c - d, 2 * span)))
    pose.roll += plant * Math.max(-roll, Math.min(roll, Math.atan2(b + d - a - c, 2 * width)))
  }
}
