import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { railX, railZ } from '../../yetiCamp/layout'
import { standPose, type CreatureSeat } from '../pose'
import { smooth } from '../worldFauna/sculpt'
import type { Resident } from './residents'
import { coatRadius } from './yetiCrowd'
import { atFire, type YetiCue, type YetiGathering } from './yetiLife'

const { hypot, sin, cos, atan2, min, max, abs, PI } = Math
const clamp = (v: number, limit: number) => max(-limit, min(limit, v))
const angle = (v: number) => atan2(sin(v), cos(v))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
type Point = { x: number; z: number }
type Mark = Point & { yaw: number }
const gap = (a: Point, b: Point) => hypot(a.x - b.x, a.z - b.z)
const rise = 1.55
export const GIFT_LIFT_SECONDS = 1.96

/** A vehicle may be parked across a lane. Check its oriented footprint:
 * the round traffic envelope is wider than both the truck and the aisle. */
function clearOfCars(q: Point, radius: number, cars: readonly WorldPerson[], size: number, height: number) {
  for (const car of cars) {
    if (!Number.isFinite(car.x + car.y + car.z) || abs(car.y - height) > 5) continue
    const dx = size ? wrapDelta(car.x, q.x, size) : q.x - car.x
    const dz = size ? wrapDelta(car.z, q.z, size) : q.z - car.z
    const yaw = car.heading ?? 0
    const x = abs(dx*cos(yaw) - dz*sin(yaw)), z = abs(dx*sin(yaw) + dz*cos(yaw))
    const r = car.radius ?? 0
    if (hypot(max(0, x - (car.beam || r)), max(0, z - (car.long || r))) < radius + .2) return false
  }
  return true
}

// Turn both places together when the nose of the truck occupies one.
// Reserve the reach of the larger coat even for the smaller walker.
function places(site: YetiGathering, guest: Point, cars: readonly WorldPerson[], size: number) {
  const { hearth: h, approach: a } = site
  const dx = guest.x - h.x, dz = guest.z - h.z
  const u = dx*a.z - dz*a.x, v = dx*a.x + dz*a.z
  // Try a shallower arc in front of the bumper before rotating. That
  // keeps the lane between the lantern and the nearer friend open.
  for (let k = 0; k < 16; k++) {
    const turn = (k % 2 ? -1 : 1) * Math.floor(k / 2) * .21 * (u < 0 ? -1 : 1)
    const mark = (side: number) => {
      const yaw = turn + side * (k === 0 ? .68 : .525)
      const d = k ? 3.95 : side < 0 ? 3.05 : 3.44
      const x = u + d*sin(yaw), z = v - d*cos(yaw)
      if (z < 4.15 || (z < 7.7 && abs(x) > 3.25)) return
      const q = { x: h.x + a.z*x + a.x*z, z: h.z - a.x*x + a.z*z }
      if (clearOfCars(q, 1.5, cars, size, h.y)) return q
    }
    const left = mark(-1), right = left && mark(1)
    if (left && right) return { left, right, origin: { ...guest } }
  }
}

// A new decision only at double support. The next foot can follow a moving
// guest, but a change of mind can never drag the other foot through the snow.
export class Greeting {
  stage: 'rise' | 'approach' | 'welcome' | 'return' | 'sit' = 'rise'
  since: number
  private from: Mark
  private to: Mark
  private readonly feet: CreatureSeat[]
  private landing: CreatureSeat
  private step = 0
  private time = 0
  private duration = 0
  private pace = 0
  private lastPace = 0
  private still = 0
  private gate = false
  private readonly home: Mark
  readonly guest = { x: 0, z: 0 }
  mark: Point
  leaving = Infinity
  lead = false
  delivering = false
  presenting = false
  private giftSeat?: Point
  private depart = -Infinity
  private readonly landingMark = { x: 0, z: 0 }

  deliver(x: number, z: number, side: number, t: number, presenting = false, waitForAisle = false) {
    this.delivering = true
    this.presenting = presenting
    this.lead = false
    this.leaving = Infinity
    this.guest.x = x
    this.guest.z = z
    const { approach: a, hearth: h } = this.site
    if (presenting) {
      // A greeter may already be rising when the parcel is requested.
      // Finish lifting the box before the first stride toward the guest.
      if (!waitForAisle) this.depart = t + GIFT_LIFT_SECONDS
      // Sit beside the guest, outside the fire stones. Keep the box
      // clear of the lowering hands and the visitor's walk to the seat.
      const u = (x - h.x)*a.z - (z - h.z)*a.x
      const across = side * min(3.35, max(.95, side * u + 2.45))
      const along = max(2.95, Math.sqrt(3.62**2 - across**2))
      this.mark = { x: h.x + a.x*along + a.z*across, z: h.z + a.z*along - a.x*across }
      if (waitForAisle) {
        // A crossing carrier swings the full cushion through the aisle.
        // Pause outside that arc until both hands start lowering it.
        this.giftSeat = this.mark
        this.mark = { x: h.x + a.x*3.75 + side*a.z*3.76, z: h.z + a.z*3.75 - side*a.x*3.76 }
      }
    } else {
      // The smaller right aisle helper reaches outward from the far
      // quarter of the cushion. Larger coats need the outside arc.
      const inside = this.one.index === 6
      const along = inside ? -.55 : .99, across = side * (inside ? 1.03 : .48)
      this.mark = { x: x + a.x*along + a.z*across, z: z + a.z*along - a.x*across }
    }
    this.gate = true
    if (this.stage === 'welcome') this.change('approach', t)
  }

  joinGuest(t: number) {
    if (!this.giftSeat) return
    this.mark = this.giftSeat
    this.giftSeat = undefined
    if (this.stage === 'welcome') this.change('approach', t)
  }

  constructor(readonly one: Resident, readonly side: number, readonly start: number, readonly site: YetiGathering) {
    const seat = site.seats[one.index]
    this.since = start
    this.home = { x: seat.x, z: seat.z, yaw: atan2(seat.hz, seat.hx) }
    this.mark = this.from = this.to = this.home
    // The preceding drawn pose may already have its heels forward for
    // sitting. The skeleton adds that offset once, after the crowd solve.
    standPose(one.member, seat, one.ground, one.pose)
    this.feet = one.pose.feet.map(({ x, z, hx, hz }) => ({ x, z, hx, hz }))
    this.landing = this.feet[0]
  }

  private change(stage: Greeting['stage'], at: number) {
    this.stage = stage
    this.since = at
    this.still = 0
  }

  private next(at: number, family: Resident[], obstacles: readonly WorldPerson[], size: number) {
    const { one, to: p, mark, guest, home, site: { hearth: h, approach: a } } = this
    const { scale, species } = one.member.spec
    const back = this.stage === 'return'
    const radius = coatRadius(one.index)
    const along = (q: Point) => (q.x - h.x)*a.x + (q.z - h.z)*a.z
    const across = (q: Point) => (q.x - h.x)*a.z - (q.z - h.z)*a.x
    const point = (x: number, z: number) => ({ x: h.x + a.z*x + a.x*z, z: h.z - a.x*x + a.z*z })
    // The two front seats have an open aisle. From the next row, pass
    // inside the sign and lanterns, through the place the first one left.
    const lane = Math.sign(across(home))
    const door = point(lane * 2.55, 4.18)
    if (!back && along(p) >= 3.9 || back && gap(p, door) < .42) this.gate = true
    const goal = !this.gate && along(home) < 3 ? door : back ? home : mark
    const face = back ? home.yaw : atan2(guest.z - p.z, guest.x - p.x)
    const period = .54 * Math.sqrt(scale)
    const stride = min(.52 * scale, period * .97)
    const free = (q: Point) => {
      if (gap(q, h) < 2 + radius) return false
      const u = across(q), v = along(q)
      if ((v < 6.9 && (u < -4.75 || u > 4.5)) ||
        hypot(u - railX(-.84), v - railZ(-.84)) < radius + .14 ||
        hypot(abs(u) - 4.98, v - 5.94) < radius + .26) return false
      for (const other of family) {
        if (other !== one && gap(q, other.pose) < radius + coatRadius(other.index)) return false
      }
      return clearOfCars(q, radius, obstacles, size, h.y)
    }
    if (this.presenting && !back && !free(goal) && gap(p, goal) < .65 && free(p)) {
      // A neighbouring coat can occupy the precise mark. Accept the
      // last clear double support instead of circling it indefinitely.
      goal.x = p.x
      goal.z = p.z
    }
    if (this.delivering && !this.presenting && !back) {
      // The two greeters can leave different gaps in the aisle. Pick a
      // reachable stance on the near arc of the seat at double support.
      // Once in reach, finish turning in place instead of circling a coat.
      const separation = gap(guest, p)
      if (separation >= .92 && separation <= 1.2 && free(p)) {
        goal.x = p.x
        goal.z = p.z
      } else if (!free(goal)) {
        const q = this.landingMark
        let best = Infinity
        for (let k = -5; k <= 5; k++) {
          const fwd = 1.07 * cos(k * .21), side = 1.07 * sin(k * .21)
          q.x = guest.x + fwd * a.x + side * a.z
          q.z = guest.z + fwd * a.z - side * a.x
          const score = gap(q, p)
          if (score < best && free(q)) {
            best = score
            goal.x = q.x
            goal.z = q.z
          }
        }
      }
    }
    const d = gap(p, goal)
    const reach = min(d, stride)
    const dir = atan2(goal.z - p.z, goal.x - p.x)
    let dx = 0, dz = 0, yaw = dir
    if (d > .001) {
      for (let k = 0; k <= 10; k++) {
        const test = dir + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * .31
        const x = p.x + reach*cos(test), z = p.z + reach*sin(test)
        if (!free({ x, z }) || abs(one.ground(x,z) - one.ground(p.x,p.z)) > .38 * reach) continue
        yaw = test
        dx = x - p.x; dz = z - p.z
        break
      }
    }
    // Lead the turn with the eyes. Step round on the spot for the large
    // angles, then roll onto the final heading over the last metre.
    if (goal !== door) yaw += angle(face - yaw) * (1 - smooth(d, .04, 1.18))
    if (this.presenting && !this.giftSeat && !back) {
      // Turn the parcel toward the guest as the last foot comes down.
      const toward = Math.sign(across(guest) - across(mark))
      const offer = atan2(a.z - a.x*toward, a.x + a.z*toward)
      yaw += angle(offer - yaw) * (1 - smooth(d, 0, 1))
    } else if (this.delivering && !this.presenting && one.index === 6) {
      // Retrace the short side-step without turning away from the guest.
      yaw = atan2(guest.z - mark.z, guest.x - mark.x)
      if (back) yaw += angle(home.yaw - yaw) * (1 - smooth(d, 0, .95))
    }
    const turn = angle(yaw - p.yaw)
    if (abs(turn) > .96) dx = dz = 0
    this.lastPace = this.pace
    this.pace = hypot(dx,dz) / period
    this.from = p
    this.to = { x: p.x + dx, z: p.z + dz, yaw: p.yaw + clamp(turn, .69) }
    this.time = at
    this.duration = abs(turn) > .96 ? .36 : period
    const foot = this.step % 2, leg = species.legs[foot]
    const hx = cos(this.to.yaw), hz = sin(this.to.yaw)
    const lead = min(.42, max(0, (d - reach) / stride)) * (1 - smooth(abs(turn), .28, .9))
    this.landing = {
      x: this.to.x + dx * lead + scale * (leg.footX*hx - leg.footZ*hz),
      z: this.to.z + dz * lead + scale * (leg.footX*hz + leg.footZ*hx), hx, hz,
    }
    if (goal !== door && d < .001 && abs(turn) < .035) {
      if (++this.still === 2) this.change(back ? 'sit' : 'welcome', at + period)
    } else this.still = 0
  }

  pose(t: number, family: Resident[], obstacles: readonly WorldPerson[], size: number) {
    const { one, start } = this
    const { pose, ground, member } = one
    const ready = max(start + rise, this.depart)
    if (this.stage === 'rise' && t >= ready) this.change('approach', ready)
    if (this.stage !== 'return' && this.stage !== 'sit' && t >= this.leaving && t >= start + rise) {
      this.change('return', t)
      this.gate = (this.delivering && !this.presenting && one.index === 6) || gap(this.to, this.home) < .05
    }
    if (this.stage === 'approach' || this.stage === 'return') {
      if (!this.duration) this.next(t, family, obstacles, size)
      else if (t >= this.time + this.duration) {
        this.feet[this.step++ % 2] = this.landing
        this.next(max(this.since, t - .15, this.time + this.duration), family, obstacles, size)
      }
    }
    const f = this.duration ? min(1, max(0, (t - this.time) / this.duration)) : 0
    const yaw = mix(this.from.yaw, this.to.yaw, smooth(f, 0, 1))
    pose.x = mix(this.from.x, this.to.x, f); pose.z = mix(this.from.z, this.to.z, f)
    pose.hx = cos(yaw); pose.hz = sin(yaw)
    pose.speed = mix(this.lastPace, this.pace, smooth(f, 0, .74))
    pose.stride = (this.step + f) / 2 - .36
    pose.moving = this.stage === 'approach' || this.stage === 'return'
    pose.gait = pose.moving ? member.spec.species.walk : undefined
    const atGuest = this.presenting && !this.giftSeat && this.stage === 'welcome'
    pose.rest = this.stage === 'rise' ? 1 - smooth(t - start, .14, rise) :
      this.stage === 'sit' ? smooth(t - this.since, 0, rise) :
      atGuest ? smooth(t - this.since, 0, 1.18) : 0
    pose.graze = pose.drink = pose.look = 0
    pose.sway.led = undefined
    for (let i = 0; i < 2; i++) {
      const foot = pose.feet[i], a = this.feet[i], b = i === this.step % 2 ? this.landing : a
      const length = gap(a, b)
      const swing = length > 1e-8 ? min(1, max(0, (f - .1) / .8)) : 0
      const u = smooth(swing, 0, 1)
      foot.stance = swing > 0 && swing < 1 ? 0 : 1
      foot.swing = foot.stance ? 0 : swing
      foot.x = mix(a.x,b.x,u); foot.z = mix(a.z,b.z,u)
      const turn = atan2(mix(a.hz,b.hz,u), mix(a.hx,b.hx,u))
      foot.hx = cos(turn); foot.hz = sin(turn)
      foot.lift = min(.16 * member.spec.scale, length * .52) * sin(PI * foot.swing)
      foot.y = ground(foot.x, foot.z) + foot.lift
    }
    pose.sway.bob = .026 * sin(2*PI*f) * pose.speed
  }
}

// Seats 9 and 8 flank the aisle. On the harp side, let a companion
// through the vacant seat or bring two friends through the other aisle.
export function hearthWelcome(site: YetiGathering, family: Resident[], size: number, harp?: number) {
  const { hearth: h, approach: a } = site
  let frame = NaN, visitor: number | undefined, lastSeen = 0
  let pair: ReturnType<typeof places>
  const here = { x: 0, z: 0 }
  const delta = (x: number, y: number) => size ? wrapDelta(x, y, size) : y - x
  const ready = (one?: Resident) => one && one.index !== harp && one.free && !one.trip && !one.pending && !one.yielding &&
    !one.pose.moving && one.pose.rest > .98 && one.pose.until > 34 && atFire(site, one.index, one.pose.x, one.pose.z)
  return (t: number, people: readonly WorldPerson[], vehicles: readonly WorldPerson[], frozen: boolean) => {
    if (frame === t || frozen) return
    if (!(t > frame && t - frame < 2)) {
      for (const one of family) one.greeting = undefined
      visitor = undefined
      frame = t
      return
    }
    frame = t
    let guest: WorldPerson | undefined, best = Infinity
    for (const car of vehicles) {
      // Only worldVehicles carries the vehicle kind. Match a human id
      // and the short footprint of boots (board pads extend the hull, a Zorb has no box).
      if (car.vehicle !== 'rey' || car.long === 0 || (car.long ?? 0) > .6 ||
        !people.some(p => p.id === car.id) || visitor !== undefined && car.id !== visitor) continue
      const x = delta(h.x, car.x), z = delta(h.z, car.z), d = hypot(x,z)
      if (!(d <= (visitor === undefined ? 15 : 18)) || !Number.isFinite(car.y) ||
        abs(car.y - family[0].ground(h.x + x, h.z + z)) > 1.7) continue
      if (x*a.x + z*a.z < 4 || abs(x*a.z - z*a.x) > 7) continue
      if (d < best || d === best && car.id < guest!.id) { best = d; guest = car }
    }
    if (guest) {
      here.x = h.x + delta(h.x, guest.x)
      here.z = h.z + delta(h.z, guest.z)
      lastSeen = t
    }
    // A direct invitation to the fire may have no visitor in the aisle.
    // Let its carrier finish returning even after Rey has walked away.
    for (const one of family) {
      const g = one.greeting
      if (g?.delivering && g.stage === 'sit' && t > g.since + rise) one.greeting = undefined
    }
    if (visitor === undefined) {
      if (!guest || family.some(one => one.greeting?.delivering)) return
      const left = ready(family[9])
      const first = family[left ? 9 : 8]
      if (!ready(first)) return
      const other = left ? 8 : 9
      const opposite = ready(family[other]) ? family[other] :
        gap(family[other].pose, site.seats[other]) > 9 ? family[left ? 6 : 7] : undefined
      const second = ready(opposite) ? opposite! : family[left ? 7 : 6]
      if (!ready(second)) return
      pair = places(site, here, vehicles, size)
      if (!pair) return
      visitor = guest.id
      const side = left === (second === opposite) ? -1 : 1
      first.greeting = new Greeting(first, side, t + .38, site)
      first.greeting.lead = true
      second.greeting = new Greeting(second, -side, t + (second === opposite ? .74 : 1.35), site)
    }
    if (guest && pair && gap(pair.origin, here) > .36) pair = places(site, here, vehicles, size) ?? pair
    for (const one of family) {
      const g = one.greeting
      if (!g) continue
      if (g.stage === 'sit' && t > g.since + rise) { one.greeting = undefined; continue }
      if (g.delivering) continue
      if (guest && pair && g.leaving === Infinity) {
        g.mark = g.side < 0 ? pair.left : pair.right
        g.guest.x = here.x; g.guest.z = here.z
        if (g.stage === 'welcome' && gap(g.guest, one.pose) > 5) g.leaving = t + .8
      }
      if (t - lastSeen > .45 || one.pose.until < 18 || t - g.start > 35) g.leaving = min(g.leaving, t + .65)
    }
    // One welcome per arrival. A guest who lingers can listen to the music.
    if (!guest && !family.some(one => one.greeting)) visitor = undefined
  }
}

// The elder touches the heart, then unfolds both palms. A smaller
// companion answers a beat later, glancing across before looking back.
export function welcomeCue(g: Greeting, cue: YetiCue, t: number) {
  const age = t - g.start, time = t - g.since
  const eye = smooth(age, -.35, .24) * (1 - smooth(t - g.leaving, -.6, .85))
  const open = g.stage === 'welcome' ? smooth(time, -.4, 1) * (1 - smooth(time, 5, 7)) * eye * (1 - smooth(t - g.leaving, -.6, 0)) : 0
  const pulse = (u: number) => smooth(u, 0, .5) * (1 - smooth(u, .5, 1.26))
  const nod = pulse(age + .32) + (g.stage === 'welcome' ? pulse(time - .23) + .58*pulse(time - 3.9) : 0)
  const young = g.one.index < 8
  const beat = sin(1.66 * age)
  cue.nod += eye * (.19*nod + (young ? .02 : .15) * smooth(age, 1, 5))
  cue.tilt += eye * g.side * (.09 + .065*beat)
  cue.sway += eye * (.054*beat + .076*g.side*open)
  cue.lean += .12 * nod * eye + .065 * open
  if (open) for (const s of [-1,1]) {
    const palm = s > 0 ? cue.right : cue.left
    const spread = smooth(time, .75 + s*.26, 2.18 + s*.26)
    palm.weight = open * (young && s < 0 ? .69 : 1)
    palm.x = .57 + .21 * spread
    palm.y = -.12 - .22 * (1 - spread) + .085 * beat + .1 * s
    palm.z = s * (.26 + spread * (young ? .78 : 1.02))
    palm.palm.x = mix(-1, .48, spread)
    palm.palm.y = .52 + .31 * spread
    palm.palm.z = -.32 * s
  }
  return eye
}
