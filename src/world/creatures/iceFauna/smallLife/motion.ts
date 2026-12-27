import {
  CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_REVISIT_COOLDOWN, CREATURE_VISIT, creatureKey, toQuarters, type CreatureEvent,
} from '../../../../../shared/creatureEvents'
import { isBotId } from '../../../../../shared/protocol'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import type { FloeView } from '../../../terrain/floes/Floes'
import { floeWaterDepth } from '../../../terrain/floes/plan'
import { rng, smoothstep, subSeed } from '../../../terrain/noise'
import { creatureRoom, creatureRoomEpoch, currentCreatureEvent } from '../../events'
import { ANGELS, CLUSTERS, COD, MARGIN, ROOM, type Nursery } from './nursery'

const { sin, cos, min, max, hypot, atan2 } = Math
const tau = Math.PI*2
const INVITATION = CREATURE_PLANS.seaAngels
const lampKeys = Array.from({length:CLUSTERS}, (_,group)=>creatureKey({plan:INVITATION,group,member:0}))
// Scatter the lanes round the centre, with room on either side for a hull.
const lanes = Array.from({length:max(COD,CLUSTERS*ANGELS)}, (_,i)=>{
  const angle = (i+.5)*Math.PI*(3-Math.sqrt(5))
  return {x:.45*cos(angle),z:.45*sin(angle)}
})
const VISIT = 32
export const NOTICE = 12
export const PART = 8
export interface Swimmer {
  x: number; y: number; z: number
  yaw: number; pitch: number; roll: number
  phase: number; turn: number; length: number; offset: number
  visible: boolean
}

// A lamp's position is part of the room record, in quarter metres. All the
// members use one trip, including a guest who joins halfway through it.
class Visit {
  private guest = -1
  private since = 0
  private x = 0
  private z = 0
  private next = 0
  private local?: CreatureEvent
  private epoch = creatureRoomEpoch

  step(home: Nursery, group: number, t: number, vehicles: readonly WorldPerson[]) {
    const room = creatureRoom()
    if (this.epoch !== creatureRoomEpoch) {
      this.epoch = creatureRoomEpoch
      this.local = undefined
      this.guest = -1
      this.next = 0
    }
    // A welcome is authoritative even when empty. A beluga replan may
    // change which lamps we can reach, but cannot consume a room visit.
    const e = room ? currentCreatureEvent(lampKeys[group],t) : this.local
    if (e?.kind === CREATURE_VISIT && t < e.end && !isBotId(e.who) && Math.abs(e.end-e.start-VISIT) < .01) {
      this.next = e.end + CREATURE_REVISIT_COOLDOWN
      return wrapDistance(home.x,home.z,e.x/4,e.z/4,home.size) <= home.radius + .2 ? e : undefined
    }
    if (t < this.next) return
    let best = NOTICE, v: WorldPerson | undefined
    for (const p of vehicles) {
      if (isBotId(p.id) || (room && !room.speaksFor(p.id)) || p.y > home.sea+.5 ||
        hypot(p.vx ?? 0,p.vy ?? 0,p.vz ?? 0) > .4) continue
      const d = hypot(wrapDistance(home.x,home.z,p.x,p.z,home.size),p.y-home.sea+2)
      if (d < best || (d === best && v && p.id < v.id)) { best = d; v = p }
    }
    if (!v) { this.guest = -1; return }
    if (v.id !== this.guest || wrapDistance(v.x,v.z,this.x,this.z,home.size) > .5 || t < this.since) {
      this.since = t
      this.guest = v.id
      this.x = v.x
      this.z = v.z
      return
    }
    if (t-this.since < 1.5) return
    const d = (v.nose ?? v.radius ?? 2) + 2.3
    const x = wrapCoord(v.x-d*sin(v.heading ?? 0),home.size)
    const z = wrapCoord(v.z-d*cos(v.heading ?? 0),home.size)
    if (wrapDistance(home.x,home.z,x,z,home.size) > home.radius) return
    const start = t + (room ? CREATURE_EVENT_LEAD : 0)
    const request = { plan:INVITATION, group, member:0, kind:CREATURE_VISIT, who:v.id,
      start, end:start+VISIT, x:toQuarters(x), z:toQuarters(z) }
    this.next = t+5
    if (room) room.send(request)
    else {
      this.local = request
      this.next = request.end + CREATURE_REVISIT_COOLDOWN
      return request
    }
  }
}

function angel(a: Swimmer, i: number, t: number, h: Nursery, visit?: CreatureEvent) {
  const side = i < ANGELS ? -1 : 1, phase = i*2.4, k = h.radius/ROOM
  const u = (t*.17 + a.offset) % 1
  // One long stroke, then a glide with the wings held open.
  a.phase = tau*smoothstep(0,.61,u)
  const orbit = t*.083 + phase, row = t*.36 + a.offset
  const r = .65 + .145*(i%ANGELS)
  let x = k*(side*2.65 + r*cos(orbit) + .44*sin(row))
  let z = k*(side*.68 + r*sin(orbit) + .36*cos(row))
  const approach = visit ? smoothstep(0,8,t-visit.start-.19*(i%ANGELS))*smoothstep(0,8,visit.end-t) : 0
  if (visit && approach) {
    const dx = wrapDelta(h.x,visit.x/4,h.size), dz = wrapDelta(h.z,visit.z/4,h.size)
    x += (dx + r*cos(orbit) - x)*approach
    z += (dz + r*sin(orbit) - z)*approach
  }
  a.x = x
  a.z = z
  a.y = 1.65 + .55*sin(row) + .16*cos(a.phase) + .28*sin(phase)
  a.yaw = phase + .45*sin(orbit)
  a.pitch = .14*cos(row) + .08*sin(a.phase)
  a.roll = .24*sin(orbit+.84) + .07*cos(a.phase)
  a.turn = 0
}

function cod(a: Swimmer, i: number, t: number, h: Nursery) {
  // Five ranks of three pairs. Carry the school round the ellipse in
  // tangent space so it keeps its spacing even at the tight end of a turn.
  const rank = 2-Math.floor(i/6), file = i%3-1, layer = Math.floor(i/3)%2-.5
  const u = t*.22 + (h.seed%97)*.071 - .54
  const x = cos(u), z = sin(u), k = h.radius/ROOM
  const heading = atan2(-2.42*x,-3.65*z)
  const fx = cos(heading), fz = -sin(heading)
  const beat = t*.39 + a.offset
  const along = .74*rank + .24*layer + .065*sin(beat) + .09*file
  const across = .72*file + .23*layer + .055*cos(beat) + .036*rank*rank
  a.x = k*(3.65*x + along*fx - across*fz)
  a.z = k*(2.42*z + along*fz + across*fx)
  a.y = 2.02 + .62*layer + .075*sin(beat) + .11*sin(2*u+rank*.16) + .048*file
  // Each rank starts turning a little before the one behind it.
  const next = u + .062*rank + .018*file
  a.yaw = atan2(-2.42*cos(next),-3.65*sin(next)) + .055*sin(beat)
  a.pitch = -.055*cos(beat)
  a.turn = -.34 + .22*sin(next)**2
  a.roll = .32*a.turn + .12*sin(2*next+.68*rank+.23*file) + .06*sin(beat)
  a.phase = t*(4.7+.06*file)+a.offset
}

const keep = (p: WorldPerson) => max(p.radius ?? 0, p.hull ?? 0, p.long ?? 0, p.nose ?? 0, p.tail ?? 0, 1) + 1 + MARGIN

// All limits here use local x,z and depth below the surface. The same
// limits hold through a turn, a visit, and the return from a visit.
function constrain(a: Swimmer, h: Nursery, slabs: FloeView | null) {
  const d = hypot(a.x,a.z)
  if (d > h.radius) { a.x *= h.radius/d; a.z *= h.radius/d }
  let top = .62
  if (slabs) for (let i = 0; i < slabs.count; i++) {
    const gap = wrapDistance(h.x+a.x,h.z+a.z,slabs.x[i],slabs.z[i],h.size)-slabs.radius[i]
    if (gap < 4) top = max(top,(floeWaterDepth(slabs.radius[i])+MARGIN+.34)*smoothstep(0,3,4-gap))
  }
  a.y = max(top,min(a.y,h.depth-MARGIN))
  return a.y <= h.depth-MARGIN
}

function clear(a: Swimmer, h: Nursery, boats: readonly WorldPerson[]) {
  for (const p of boats) {
    const dx = a.x-wrapDelta(h.x,p.x,h.size), dz = a.z-wrapDelta(h.z,p.z,h.size)
    if (dx*dx+dz*dz+(h.sea-a.y-p.y)**2 < keep(p)**2) return false
  }
  return true
}

// The room clock and the current hull determine the whole route. Integrating
// from a previous frame gives a newcomer a different side of the vehicle.
function part(a: Swimmer, h: Nursery, i: number, boats: readonly WorldPerson[], slabs: FloeView | null) {
  for (const p of boats) {
    const px = wrapDelta(h.x,p.x,h.size), pz = wrapDelta(h.z,p.z,h.size)
    const dx = a.x-px, dz = a.z-pz, dy = h.sea-p.y-a.y
    const r = keep(p), d = hypot(dx,dy,dz)
    if (d > r+PART) continue
    const vx = p.vx ?? 0, vz = p.vz ?? 0, speed = hypot(vx,vz)
    const level = 1-smoothstep(r,r+1,Math.abs(dy))
    const moving = smoothstep(.95,1.65,speed)
    // Each member has a fixed lane in the nursery. Split around the
    // vehicle's track through these lanes, never its changing bow angle.
    const sx = speed ? -vz/speed : 0, sz = speed ? vx/speed : 0
    const track = px*sx+pz*sz
    const room = max(0,h.radius-r-.45)
    const ax = room*lanes[i].x, az = room*lanes[i].z
    const lane = ax*sx+az*sz
    const side = lane > track || (lane === track && i%2) ? 1 : -1
    if (moving < 1 && level > 0) {
      // As the visitor stops, bend towards the lane itself. Give the
      // path a lateral lead in proportion to speed so a slow drift
      // across the lane still has time to come round the stern.
      let nx = ax-px, nz = az-pz
      if (speed > 0) {
        const along = (nx*sz-nz*sx)*(1-smoothstep(0,.95,speed))
        // At a crawl, only steer ahead when the hull will actually reach
        // the lane in the next few seconds. Braking then settles in place.
        const lead = 2*speed*max(smoothstep(.05,.35,speed),1-smoothstep(2*speed,6*speed,hypot(nx,nz)))
        const lateral = side*hypot(lane-track,lead)
        nx = sz*along+sx*lateral
        nz = -sx*along+sz*lateral
      }
      const length = hypot(nx,nz)
      if (length > 0) { nx /= length; nz /= length }
      else { nx = -sin(p.heading ?? 0); nz = -cos(p.heading ?? 0) }
      // At lateral offset s the parabola R - s²/(2R) stays outside the circle.
      const across = dx*nz-dz*nx
      const gap = r - across*across/(2*r) - (dx*nx+dz*nz)
      const bend = .5*(gap+Math.sqrt(gap*gap+1.44))*smoothstep(-1.5,0,gap)
      const shift = bend*(1-moving)*level
      a.x += nx*shift
      a.z += nz*shift
    }
    if (moving > 0) {
      const along = (vx*dx+vz*dz)/speed, across = sx*dx+sz*dz
      const open = moving*level*(1-smoothstep(r+1,r+PART,d))*smoothstep(-r-PART,-r,along)*
        (1-smoothstep(r,r+min(PART,speed*1.6+2),along))
      const gap = min(h.radius-side*track,r+.12+.6*Math.abs(lane))
      const shift = side*max(0,gap-side*across)*open
      const cross = a.x*sx+a.z*sz+shift
      // Shorten the arc at the outer edge instead of clipping it back into the hull.
      const limit = Math.sqrt(max(0,h.radius*h.radius-cross*cross))
      const forward = sz*a.x-sx*a.z
      const trim = max(-limit,min(limit,forward))-forward
      a.x += sx*shift+sz*trim
      a.z += sz*shift-sx*trim
    }
    const x = a.x-px, z = a.z-pz, distance = hypot(x,z)
    const radius = Math.sqrt(max(0,r*r-dy*dy))
    if (distance < radius+.9 && radius > 0) {
      const step = max(radius+.02-distance, .24*smoothstep(0,.9,radius+.9-distance))
      a.x += distance > .001 ? x*step/distance : step
      a.z += distance > .001 ? z*step/distance : 0
    }
  }
  if (constrain(a,h,slabs) && clear(a,h,boats)) return true
  // A second hull or a keel can close one side. Try the other side,
  // and never draw an animal in solid matter if the opening is blocked.
  for (let n = 0; n < 16; n++) {
    const theta = i*2.4 + n*2.4
    a.x = h.radius*.94*cos(theta)
    a.z = h.radius*.94*sin(theta)
    a.y = h.depth*.55
    if (constrain(a,h,slabs) && clear(a,h,boats)) return true
  }
  return false
}

export class SmallSwim {
  readonly angels: Swimmer[]
  readonly school: Swimmer[]
  private readonly visits = Array.from({length:CLUSTERS}, () => new Visit())
  private readonly nearby: WorldPerson[] = []

  readonly home: Nursery

  constructor(home: Nursery) {
    this.home = {...home}
    const random = rng(subSeed(home.seed,1298))
    function make(length: number): Swimmer {
      return { x:0,y:0,z:0, yaw:0,pitch:0,roll:0,turn:0,phase:0,offset:random()*tau,length,visible:true }
    }
    this.angels = Array.from({length:CLUSTERS*ANGELS}, () => make(.30+.15*Math.sqrt(random())))
    this.school = Array.from({length:COD}, () => make(.41+.08*random()))
  }

  replan(home: Nursery) {
    Object.assign(this.home,home)
  }

  place(t: number, vehicles: readonly WorldPerson[], slabs: FloeView | null) {
    const h = this.home, boats = this.nearby
    boats.length = 0
    for (const v of vehicles) {
      if (Math.abs(v.y-h.sea) < h.depth + keep(v) + 2 &&
        wrapDistance(h.x,h.z,v.x,v.z,h.size) < h.radius + keep(v) + PART) boats.push(v)
    }
    // Host and guest enumerate the vehicles in different orders.
    if (boats.length > 1) boats.sort((a,b) => a.id-b.id)
    for (const swimmers of [this.angels,this.school]) {
      let visit: CreatureEvent | undefined
      for (let i = 0; i < swimmers.length; i++) {
        const a = swimmers[i]
        if (swimmers === this.angels) {
          if (i%ANGELS === 0) {
            const group = Math.floor(i/ANGELS)
            visit = this.visits[group].step(h,group,t,boats)
          }
          angel(a,i,t,h,visit)
        } else cod(a,i,t,h)
        a.visible = part(a,h,i,boats,slabs)
        a.x += h.x
        a.z += h.z
        a.y = h.sea-a.y
      }
    }
  }
}
