import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT, creatureCooldown,
  creatureKey, toQuarters, type CreatureEvent,
} from '../../../../../shared/creatureEvents'
import { isBotId } from '../../../../../shared/protocol'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import { creatureKept, creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../../events'
import { SCHOOL, type Pool } from './pool'
import { mix, ramp } from './skin'

const { PI, sin, cos, atan2, abs, hypot, max, min } = Math
export const PERIOD = 24
export const SHRIMP = 24
const beat = 2*PI/PERIOD
// The same curves carry the moss and the feet that pick at it.
export const moss = (x: number, row: number) =>
  -.625+.081*cos(2.6*x+2*row)+.027*sin(5*x-row)+.036*x*cos(row*3)
export const lane = (x: number, row: number) => (row-1.5)*(.386+.032*x)+.114*sin(3*x+.5*row)
const plan = CREATURE_PLANS.mireWater

/** The moving wheel and a parked bonnet are separate invitations. A welcome,
 * even on the same connection, replaces both. Nobody acts on a proposal. */
function invitation(group: number, member: number) {
  const key = creatureKey({ plan, group, member })
  const kind = member ? CREATURE_VISIT : CREATURE_ASIDE
  let epoch = creatureRoomEpoch, next = -Infinity, previous = -1
  let local: CreatureEvent | undefined
  return (p: Pool, now: number, cars: readonly WorldPerson[]) => {
    if (epoch !== creatureRoomEpoch) {
      epoch = creatureRoomEpoch
      next = -Infinity
      previous = -1
      local = undefined
    }
    const room = creatureRoom()
    const event = room ? currentCreatureEvent(key,now) : local
    if (event && now < event.end) {
      previous = event.who
      return event
    }
    if (now < next) return
    let guest: WorldPerson | undefined
    for (const v of cars) {
      if (isBotId(v.id) || abs(v.y-p.water) > (member ? 2.3 : 1.1)) continue
      const speed = hypot(v.vx ?? 0,v.vz ?? 0)
      if (member ? v.driving || speed > .26 : speed < .4) continue
      const d = wrapDistance(p.x+member*SCHOOL*p.dx,p.z+member*SCHOOL*p.dz,v.x,v.z,p.size)
      if (member ? d < 4 || d > 10 : d > 6) continue
      if (!guest || guest.id > v.id) guest = v
    }
    if (!guest) { previous = -1; return }
    const who = guest.id
    if (previous === who || (room && !room.speaksFor(who))) return
    const start = now + CREATURE_EVENT_LEAD
    if (room && creatureKept(plan,group,member,who,now,start) === undefined) return
    // Save the bonnet point itself. A departing driver never pulls the arc along.
    const nose = member ? .64*(guest.nose ?? 1.8) : 0, yaw = guest.heading ?? 0
    const x = toQuarters(wrapCoord(guest.x-nose*sin(yaw),p.size))
    const z = toQuarters(wrapCoord(guest.z-nose*cos(yaw),p.size))
    const record = {plan,group,member,kind,start,end:start+6,x,z,who}
    if (room) {
      room.send(record)
      next = start+1
      return
    }
    next = record.end+creatureCooldown(record)
    previous = who
    return local = record
  }
}

function animal() {
  return {x:0,y:0,z:0, yaw:0,pitch:0,roll:0, turn:0,act:0,length:0, phase:0,visible:true}
}
function archer() {
  return {...animal(), time:0, blossom:false, bonnet:false, toX:0,toZ:0}
}
export type Archer = ReturnType<typeof archer>
type Animal = ReturnType<typeof animal>

/** In a pool all lanes keep their horizontal separation. A hull overhead
 * lowers the whole lane gently, before its nearest edge arrives. A parked
 * hull doesn't choose a different side of the school as a fish turns. */
function depthBelow(p: Pool, a: Animal, y: number, cars: readonly WorldPerson[]) {
  let high = y
  for (const v of cars) {
    const hull = max(v.hull ?? 0,v.radius ?? 0,v.long ?? 0,1.8)
    const dx = wrapDelta(a.x,v.x,p.size), dz = wrapDelta(a.z,v.z,p.size)
    const radius = hull+.24
    const below = v.y - (v.beam ? max(.96,v.beam) : hull) - .23
    if (below > y || v.y+hull+.23 < y) continue
    const approach = 1-ramp(hypot(dx,dz),radius,radius+max(2.6,hypot(v.vx ?? 0,v.vz ?? 0)*.44))
    high = min(high,mix(y,below,approach))
  }
  // A large submerged vehicle can occupy the entire depth of a shallow
  // pool. Keep the fish behind the hull until its lane opens again.
  a.visible = high >= p.floor+.16
  a.y = max(high,p.floor+.16)
}

function place(p: Pool, a: Animal, x: number, z: number) {
  a.x = p.x+x*p.dx-z*p.dz
  a.z = p.z+x*p.dz+z*p.dx
}

// The two outer fish water opposite sides of the stem together on
// the third pass. The middle one can always turn to greet a visitor.
export function lilySwim(group: number, surface?: (x: number, z: number) => number) {
  function waterAt(p: Pool, x: number, z: number) {
    const y = surface?.(x,z) ?? p.water
    return Number.isFinite(y) ? y : p.water
  }
  const shrimp = Array.from({length:SHRIMP},animal), fish = Array.from({length:3},archer)
  const wheel = invitation(group,0), visit = invitation(group,1)
  function sample(p: Pool, now: number, cars: readonly WorldPerson[], respond = true) {
    const ripple = respond ? wheel(p,now,cars) : undefined
    const guest = respond ? visit(p,now,cars) : undefined
    const t = (now+p.phase)%PERIOD, u = t*beat
    const bearing = atan2(-p.dz,p.dx)
    for (let i=0; i<SHRIMP; i++) {
      const a = shrimp[i], offset = i*2.39996, row = Math.floor(i/4)
      const flutter = u*3 + offset
      const graze = ramp(cos(flutter),.2,.86)
      const x = (row-2.5)*.319+.033*sin(u*2+offset)+.046*cos(u*2)+.059*cos(i%4*3)
      const z = lane(x,i%4)+.052*sin(flutter)*(1-graze)
      place(p,a,x,z)
      const rest = bearing + .21*sin(u*2+.32*i) + .09*cos(flutter)
      let wave = 0, delta = 0
      if (ripple) {
        const dx = wrapDelta(p.x,ripple.x/4,p.size), dz = wrapDelta(p.z,ripple.z/4,p.size)
        const age = now-ripple.start-.37*hypot(dx-x*p.dx+z*p.dz,dz-x*p.dz-z*p.dx)
        wave = ramp(age,0,1.12)*(1-ramp(age,1.68,2.95))
        // The signed turn is fixed at the start, including for a ripple behind.
        const turn = atan2(-dz,dx)-bearing
        delta = atan2(sin(turn),cos(turn))
      }
      a.yaw = mix(rest,bearing+delta,wave)
      a.turn = .29*sin(flutter)+.54*wave*sin(delta)
      a.phase = 18*u+offset
      a.roll = .064*sin(6*u+offset)
      a.pitch = .073*sin(flutter)
      a.length = .15+.029*sin(offset)
      a.act = graze*(1-wave)
      depthBelow(p,a,p.water+moss(x,i%4)+.044+(.21+.079*cos(offset))*(1-a.act),cars)
    }
    for (let i=0; i<3; i++) {
      const a = fish[i], side = i-1, pulse = u*3+2.3*i
      const x = SCHOOL-.16*side*side+.098*cos(pulse), z = side*.52+.042*sin(pulse)
      place(p,a,x,z)
      a.bonnet = !!guest && i === 1 && now >= guest.start
      const duet = t >= 12 && i !== 1
      const due = duet ? 16 : i === 0 ? 2 : 8
      a.time = a.bonnet ? now-guest!.start-1.85 : side ? t-due : -10
      a.blossom = i === 1 || (duet ? i === 2 : i === 0)
      a.toX = p.x+1.83*p.dx-(a.blossom ? -.58 : .58)*p.dz
      a.toZ = p.z+1.83*p.dz+(a.blossom ? -.58 : .58)*p.dx
      if (a.bonnet) {
        a.toX = a.x + wrapDelta(a.x,guest!.x/4,p.size)
        a.toZ = a.z + wrapDelta(a.z,guest!.z/4,p.size)
      }
      const home = bearing+PI
      const aim = atan2(a.z-a.toZ,a.toX-a.x)
      // Take the turning side from the fixed lane, not the little sway
      // across it. Otherwise a bonnet directly behind can reverse the turn.
      const centre = atan2(p.z+SCHOOL*p.dz-a.toZ,a.toX-p.x-SCHOOL*p.dx)
      const turn = a.bonnet ? atan2(sin(centre-home),cos(centre-home)) + atan2(sin(aim-centre),cos(aim-centre))
        : atan2(sin(aim-home),cos(aim-home))
      const steer = ramp(a.time,-1.75,-.2)*(1-ramp(a.time,1.3,2.4))
      a.yaw = home + .18*sin(pulse)*(1-steer) + turn*steer
      a.phase = 13*u+i
      a.turn = .14*cos(pulse)*(1-steer)
      a.roll = .094*sin(pulse)
      a.act = ramp(a.time,-1,-.09)*(1-ramp(a.time,.86,1.55))
      a.length = .30-.012*side
      // The wave at each shoulder sets the swimming depth.
      // At full lift the head puts the lip 13 cm forward and 7.55 cm up
      // on a 30 cm fish. Meet the water there, even on a sloping wave.
      const scale = a.length/.30
      let y = waterAt(p,a.x,a.z) - (.083+.004*cos(pulse))*scale
      if (a.act > 0) {
        const reach = .13*scale
        const lip = waterAt(p,a.x+reach*cos(a.yaw),a.z-reach*sin(a.yaw))
        y = mix(y,lip-.0755*scale,a.act)
      }
      depthBelow(p,a,y,cars)
      if (y-a.y > .012 || !a.visible) a.time = -10
    }
  }
  return { shrimp,fish,sample }
}
export type LilySwim = ReturnType<typeof lilySwim>
