/** The forest walk and any short trips agreed by the room. */
import { GreetingReply } from './greeting'
import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT,
  GOAT_AHEAD_MAX, GOAT_ASIDE_MAX, GOAT_ASIDE_WALK, creatureTripFits, toQuarters, type CreatureEvent,
} from '../../../shared/creatureEvents'
import { wrapDelta } from '../../../shared/wrap'
import type { WorldPerson } from '../people'
import type { HomeDay } from './bigfootDay'
import type { BigfootTrail } from './bigfootTrail'
import { hidingDepth } from './bigfootGrove'
import { peekAt } from './bigfootGreeting'
import { newYetiCue } from './glacialFauna/yetiLife'
import { creatureKept, creatureRoom, followCreatureTrip, planHold, sendChosenTrip, type CreatureTripState } from './events'
import { followGaze } from './gaze'
import { yetiLookAtRest } from './glacialFauna/yeti'
import { creatureOrigin, heedVehicle, planAside, type Parked } from './makeWay'
import { creaturePose, creatureStanding, newCreaturePose } from './pose'
import { planVisit, visitPlay, visitPose } from './visit'
import { smooth } from './worldFauna/sculpt'

const key = CREATURE_PLANS.alpineBigfoot
// A driver 45 m back is a little farther away once the walker has passed.
const gazeFull = 48
export const bigfootNotice = 55

/** One introduction per quiet stop. The first time he comes only a couple
 * of metres closer. Later visits still leave room for the vehicle. */
export function approach(distance: number, visits: number) {
  return Math.max(0, Math.min(distance - 7.4, 2 + Math.min(visits, 3)*.8 + Math.max(0, distance-13)))
}

interface Guest { x: number; z: number; since: number; last: number; visits: number; met: boolean }

export function bigfootWalker(trail: BigfootTrail, size: number, day?: HomeDay) {
  const { plan, group, member, world } = trail
  const pose = newCreaturePose(member.spec.species.legs.length)
  const look = yetiLookAtRest(), state: CreatureTripState = {}
  const seat = { x: 0, z: 0, hx: 1, hz: 0 }
  const cue = look.cue = newYetiCue()
  const reply = new GreetingReply('bigfoot')
  let activity = 'In the redwoods'
  let hiding: ReturnType<typeof peekAt>, lastTrip: CreatureTripState['trip']
  let nextHide = -Infinity
  const guests = new Map<number, Guest>()
  const parked: Parked[] = []
  let nextCheck = -Infinity, awaiting = -Infinity, last = NaN
  /** What he does at a stop, as shown. */
  let idle = 0, forage = 0, stars = 0

  function detour(origin: ReturnType<typeof creatureOrigin>, start: number, until: number, who: number, tx: number, tz: number, minimumHold = 0) {
    const { seat } = origin
    const x = toQuarters(tx), z = toQuarters(tz)
    const trip = planAside(group, 0, origin, start, x/4, z/4, { until })
    if (!trip || trip.hold < minimumHold) return
    const record: CreatureEvent = {
      plan: key, group: 0, member: 0, kind: CREATURE_ASIDE, who, start, end: trip.end, x, z,
      from: [toQuarters(seat.x), toQuarters(seat.z)], after: origin.prior?.start ?? 0,
    }
    // Rebuild for the room's exact end using the same quarter-metre
    // target. The origin already holds both ways for this departure.
    const agreed = planAside(group, 0, origin, start, x/4, z/4, { end: record.end })
    if (!agreed || !creatureTripFits(record)) return
    creatureRoom()?.send(record)
    return agreed
  }

  // A passing car and a walker already on the same line. Project the
  // closest approach before deciding to leave the path. Start the turn
  // from a planted foot and take the room's ordinary walking detour.
  function passingCar(v: WorldPerson, dx: number, dz: number, t: number, start: number) {
    const vx = v.vx ?? 0, vz = v.vz ?? 0, speed = Math.hypot(vx, vz)
    if (speed < .5 || state.trip) return
    // Drivers aim for the last visible trunk. The resting place is several
    // metres behind it, too far for a collision prediction to notice.
    if (!trail.redwoods && trail.beyond && !pose.moving && Math.hypot(pose.x - trail.to.x, pose.z - trail.to.z) < .1) {
      const trunk = trail.cover[1]
      const x = trunk.x - pose.x - dx, z = trunk.z - pose.z - dz
      const ahead = (x*vx + z*vz) / speed
      if (ahead > 0 && ahead < GOAT_ASIDE_MAX + speed*GOAT_AHEAD_MAX &&
          Math.abs(x*vz - z*vx) / speed < trunk.radius + (v.hull ?? v.radius ?? 2)) {
        const origin = creatureOrigin(group, 0, undefined, start)
        const trip = detour(origin, start, t + ahead/speed + 18, v.id, trail.beyond.x, trail.beyond.z)
        if (trip) return trip
      }
    }
    const ux = vx - pose.speed*pose.hx, uz = vz - pose.speed*pose.hz
    const when = -(dx*ux + dz*uz) / (ux*ux + uz*uz)
    const room = (v.hull ?? v.radius ?? 2) + member.spec.species.radius + .75
    if (!(when > 0 && when < 8 && Math.hypot(dx + when*ux, dz + when*uz) < room)) return
    const origin = creatureOrigin(group, 0, undefined, start), { seat } = origin
    const side = ((pose.x + dx - seat.x)*vz - (pose.z + dz - seat.z)*vx) / speed
    const until = t + when + 2 + room/speed
    if (Math.abs(side) > room) return planHold(plan, key, 0, 0, start, until, v.id,
      undefined, e => creatureRoom()?.send(e))
    for (const sign of [1, -1]) {
      const step = (side < 0 ? -1 : 1) * sign * (room + .4) - side
      const trip = detour(origin, start, until, v.id, seat.x - step*vz/speed, seat.z + step*vx/speed)
      if (trip) return trip
    }
  }

  const curious = (t: number) => Math.sin(t/48 + member.seed%67) > 0

  function hide(v: WorldPerson, dx: number, dz: number, distance: number, t: number, start: number) {
    if (!trail.redwoods || distance > 26 || distance < 1 || t < nextHide) return
    const closing = -(dx*(v.vx ?? 0) + dz*(v.vz ?? 0))/distance
    const beam = v.headlights && dx*Math.sin(v.heading ?? 0)+dz*Math.cos(v.heading ?? 0) > distance*.88
    const rush = closing > 5
    if (state.trip && (!rush || !hiding || pose.moving || distance > 10)) return
    if (!rush && (distance > 15 || v.honked || curious(t) || (!beam && closing < .7))) return
    nextHide = t + 1.5
    const origin = creatureOrigin(group,0,state.trip,start), p = origin.seat
    const near = trail.redwoods.filter(tree => Math.hypot(tree.x-p.x,tree.z-p.z) < 13)
      .sort((a,b) => Math.hypot(a.x-p.x,a.z-p.z)-Math.hypot(b.x-p.x,b.z-p.z))
    for (const tree of near) {
      if (hiding?.tree === tree) continue
      const x = tree.x-pose.x-dx, z = tree.z-pose.z-dz, d = Math.hypot(x,z)
      if (d < tree.radius || (state.trip && d < distance+1)) continue
      const side = x*(p.z-tree.z)-z*(p.x-tree.x) > 0 ? 1 : -1
      for (const sign of [side,-side]) {
        const depth = hidingDepth(tree), offset = tree.bark*sign
        const tx = tree.x + (depth*x-offset*z)/d, tz = tree.z + (depth*z+offset*x)/d
        if (Math.hypot(tx-p.x,tz-p.z) < 1 || Math.hypot(tx-p.x,tz-p.z) > GOAT_ASIDE_WALK) continue
        const trip = detour(origin,start,start+38,v.id,tx,tz,11)
        if (trip) return trip
      }
    }
  }

  function makeRoom(t: number, vehicles: readonly WorldPerson[], people: readonly WorldPerson[]) {
    const room = creatureRoom()
    parked.length = 0
    for (const v of vehicles) {
      if (Math.hypot(v.vx ?? 0, v.vz ?? 0) >= .5 || Math.abs(v.y - pose.y) > 3) continue
      const dx = wrapDelta(pose.x, v.x, size), dz = wrapDelta(pose.z, v.z, size)
      if (dx*dx + dz*dz < 30*30)
        parked.push({ x: pose.x + dx, z: pose.z + dz, hull: v.hull ?? v.radius ?? 2 })
    }
    for (const v of vehicles) {
      if (room && !room.speaksFor(v.id)) continue
      const dx = wrapDelta(pose.x, v.x, size), dz = wrapDelta(pose.z, v.z, size)
      const distance = Math.hypot(dx, dz)
      if (!(distance < 60 && Math.abs(v.y-pose.y) < 2.5 + .4*distance)) continue
      const start = Math.ceil(t*2)/2 + (room ? CREATURE_EVENT_LEAD : 0)
      const since = room ? creatureKept(key, 0, 0, v.id, t, start) : start
      if (since === undefined) continue
      const driver = people.find(p => p.id === v.id)
      let trip = driver && hide({ ...driver, vx:v.vx, vz:v.vz },dx,dz,distance,t,start)
      trip ??= passingCar(v, dx, dz, t, start)
      if (!trip) {
        const passing = { x: pose.x + dx, z: pose.z + dz, vx: v.vx ?? 0, vz: v.vz ?? 0 }
        const until = heedVehicle(group, 0, state.trip, t, passing, .5, parked)
        if (until === undefined) continue
        trip = planHold(plan, key, 0, 0, start, until, v.id, state.trip, room && (e => room.send(e)), since)
      }
      // The room can still refuse a competing request. Both screens keep
      // following the last agreed walk until the new record arrives.
      if (!room) state.pending = trip
      else if (trip) awaiting = start + .25
      return
    }
  }

  function visit(t: number, person: WorldPerson, guest: Guest, distance: number) {
    const wait = person.honked ? 0 : curious(t) ? 2.5 : 6
    if (state.trip || state.pending || t < awaiting || guest.met || t - guest.since < wait || pose.moving ||
        distance < Math.max(9, (person.hull ?? 2)+4) || distance > 17) return
    const room = creatureRoom()
    if (room && !room.speaksFor(person.id)) return
    const start = Math.ceil(t*2)/2 + (room ? CREATURE_EVENT_LEAD : 0)
    const spare = creatureStanding(plan, 0, 0, start, seat) - 3
    if (spare < 10) return
    const x = seat.x + wrapDelta(seat.x, person.x, size)
    const z = seat.z + wrapDelta(seat.z, person.z, size)
    const trip = planVisit(group,0,seat,start,x,z,spare,{
      far:17, keeps: Math.max(7.4,(person.hull ?? 2)+3), maxWalk:approach(distance,guest.visits),
    })
    if (trip && [trip.out,trip.back].every(({path}) => !path.x.some((px,i) =>
      parked.some(p => Math.hypot(px-p.x,path.z[i]-p.z) < p.hull+2)))) {
      if (room) sendChosenTrip(room,key,0,CREATURE_VISIT,person.id,trip)
      else {
        state.trip = trip
        state.visitor = person.id
      }
    }
    // A blocked path is no reason to search the grid every frame.
    guest.met = true
  }

  function advance(t: number, people: readonly WorldPerson[], vehicles: readonly WorldPerson[]) {
    const dt = t - last
    // A room clock correction must not cancel a detour with the walker
    // still beside the car. Hold the pose until the clock catches up.
    if (!Number.isFinite(t) || (dt <= 0 && dt > -CREATURE_EVENT_LEAD)) return
    if (dt < 0) {
      guests.clear()
      state.pending = state.trip = state.visitor = state.tripEnd = undefined
      nextCheck = awaiting = nextHide = -Infinity
    }
    last = t
    trail.sync()
    const time = day?.travel(t,vehicles) ?? t
    if (state.trip && t >= state.trip.end) {
      const guest = state.visitor !== undefined && guests.get(state.visitor)
      if (guest && state.trip.gaze && t - guest.last < 1) guest.visits++
      state.tripEnd = state.trip.end
      state.trip = state.visitor = undefined
    }
    followCreatureTrip(plan, key, 0, 0, t, state)
    const visiting = state.trip ? visitPose(group, state.trip, t, world.ground, pose) : -1
    const purpose = visiting < 0 ? creaturePose(plan, 0, 0, time, world.ground, pose) : undefined
    day?.sample(t,pose,visiting>=0)
    if (state.trip !== lastTrip) {
      lastTrip = state.trip
      hiding = lastTrip && trail.redwoods ? peekAt(lastTrip,trail.redwoods,member) : undefined
    }
    const lean = hiding?.poseAt(t,world.ground,pose) ?? 0
    const check = t >= nextCheck && !day?.waiting && !day?.atHome
    if (check) {
      nextCheck = t + .2
      if (t >= awaiting && !state.pending && !(state.trip && t < state.trip.start)) makeRoom(t, vehicles, people)
      for (const [id, g] of guests) if (t - g.last > 600) guests.delete(id)
    }
    let angle = 0, best = bigfootNotice, nearest = Infinity, passed = 0
    for (const v of people) {
      const dx = wrapDelta(pose.x, v.x, size), dz = wrapDelta(pose.z, v.z, size)
      const distance = Math.hypot(dx, dz)
      const rise = Math.abs(v.y - pose.y)
      if (!(distance < bigfootNotice && rise < 5 + distance*.25)) continue
      if (distance < best || (distance === best && v.id < nearest)) {
        nearest = v.id
        best = distance
        passed = -(pose.hx*dx + pose.hz*dz)
        angle = Math.atan2(pose.hz*dx - pose.hx*dz, -passed)
      }
      // Seeing a parked car across the meadow does not start a visit.
      if (!check || distance >= 28 || rise >= 5) continue
      let guest = guests.get(v.id)
      if (!guest) {
        guest = { x: v.x, z: v.z, since: t, last: t, visits: 0, met: false }
        guests.set(v.id, guest)
      }
      const car = vehicles.find(p => p.id === v.id) ?? v
      const speed = Math.hypot(car.vx ?? 0, car.vz ?? 0)
      if (t - guest.last > 1 || speed > .5 ||
          Math.hypot(wrapDelta(guest.x, v.x, size), wrapDelta(guest.z, v.z, size)) > 1) {
        guest.since = t
        guest.x = v.x
        guest.z = v.z
        guest.met = false
      }
      guest.last = t
      if (speed <= .5) visit(t, v, guest, distance)
    }
    // At first the walker looks along the edge. Let the vehicle fall
    // behind before the eyes lead the head and shoulders round.
    const past = smooth(passed, -1, 4) * (1 - smooth(passed, 7, 12))
    const glance = hiding ? 1 : pose.moving ? past * (1 - smooth(Math.abs(angle), 2.2, 2.68)) : .72
    const noticed = 1 - smooth(best, gazeFull, bigfootNotice)
    const watch = Math.max(visiting, glance) * noticed
    look.gaze = followGaze(look.gaze, angle*watch, 1.85, dt > 0 ? dt : Infinity)
    // A detour can begin and end deep into a stop, from one frame to the
    // next. Whatever he does there comes and goes within a second.
    const within = dt > 0 ? 1.1*dt : Infinity
    const calmly = (was: number, to: number) => Math.max(was - within, Math.min(was + within, to))
    idle = calmly(idle, pose.rest + pose.look)
    forage = calmly(forage, visiting < 0 && trail.redwoods ? pose.drink + pose.graze : 0)
    stars = calmly(stars, trail.redwoods ? pose.look : 0)
    // Watch the upper branches between crossings. The planted turn and
    // any visit take precedence over the idle glance.
    // He still glances into the trees, but a visitor draws his attention
    // back. Every screen uses the same room clock and nearest person.
    const attention = noticed * (.8 - .4 * smooth(Math.cos(.93 * t), 0, 1))
    const quiet = idle * smooth(best, 13, 25) * (1 - attention)
    look.glance = quiet * (1 - Math.min(1, forage + stars)) * (.36 + .32 * Math.sin(.33 * t + .6 * Math.sin(.17 * t)))
    // Draw back into cover if the car closes in, even if there isn't
    // another reachable tree beyond this one.
    const duck = hiding ? smooth(best,5,10) : 1
    const peek = lean*duck
    const hello = reply.sample(t, pose, size, !!state.trip || !!hiding ||
      !!day && (day.atLog >= 0 || day.atShelf >= 0))
    const nod = pose.moving || !!(day && day.number%2 && day.site.hollow)
    const wave = state.trip ? visitPlay(state.trip,t) : nod ? 0 : hello
    look.wave = wave
    look.tilt = .84*peek + wave*(.48+.17*Math.sin(2.6*t-.9))
    look.rock = .43*peek + .07*wave*Math.sin(2.6*t-.6)
    look.sit = .36*forage + .15*(1-duck)*Math.abs(lean)
    cue.lean = .44*forage
    cue.nod = forage*(.48+.16*Math.sin(t*1.8)) + .13*wave*Math.sin(2.6*t) - .55*stars
    if (nod) cue.nod += .24 * hello
    look.alert = 1 - .74 * quiet
    const headingHome = purpose === 'rest' && pose.moving
    activity = wave ? 'Waving hello' : state.trip?.gaze ? 'Curious about a visitor'
      : hiding ? peek ? 'Peeking past the bark' : 'Slipping behind a redwood'
      : !trail.redwoods ? 'At the forest edge'
      : purpose === 'drink' ? pose.moving ? 'Walking to the lake' : 'Drinking at the lake'
      : purpose === 'look' ? pose.moving ? 'Climbing the ridge' : 'Watching the stars'
      : purpose === 'graze' ? pose.moving ? 'Heading to the glade' : 'Foraging in the glade'
      : headingHome ? 'Wandering the redwoods' : 'Resting in the ferns'
    cue.turn = 0
    if (day) {
      const at=day.atShelf, tap=day.atLog
      const taking=smooth(day.handTime,-3.6,-2)*(1-smooth(day.handTime,.63,1.85))
      const admire=smooth(at,.5,2)*(1-smooth(at,13.5,14.9))
      const away=smooth(at,10.1,11.35)*(1-smooth(at,11.9,12.98))
      const listen=smooth(tap,.05,1.35)*(1-smooth(tap,15.2,16.94))
      const rap=smooth(day.knock,-.75,-.18)*(1-smooth(day.knock,1.42,2.3))*listen
      cue.lean+=.37*taking+.57*rap
      cue.nod+=admire*(.59-.51*away)-.24*taking+.14*listen
      cue.turn=admire*(.46-1.02*away)+.34*(listen-rap)
      const returned=day.knock-1.23-day.echo
      const echo=smooth(returned,-.12,.36)*(1-smooth(returned,1.3,2.1))
      look.tilt+=.12*admire+.19*(listen-rap)+.18*echo*listen
      look.sit+=.13*taking+.21*rap
      look.glance*=1-Math.max(admire,listen)
      if(day.waiting) activity='Waiting for the path to clear'
      else if(at>=0) activity=at<9?'Putting away a find':at<12?'Admiring the shelf':'Taking one more look'
      else if(tap>=0) activity=rap?'Knocking on the hollow log':'Listening for the echo'
      else if(day.atHome) activity='At home in the redwoods'
      if(day.number%2 && day.site.hollow) look.wave=0
    }
    look.turn = look.gaze.head
    look.stride = pose.stride
    look.pace = pose.speed / member.spec.species.walk.speed
  }
  return { advance, pose, look, state, day, get activity() { return activity } }
}
