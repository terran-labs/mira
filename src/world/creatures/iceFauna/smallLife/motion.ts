import {
  CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_REVISIT_COOLDOWN, CREATURE_VISIT, toQuarters, type CreatureEvent,
} from '../../../../../shared/creatureEvents'
import { isBotId } from '../../../../../shared/protocol'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import type { FloeView } from '../../../terrain/floes/Floes'
import { floeWaterDepth } from '../../../terrain/floes/plan'
import { rng, smoothstep, subSeed } from '../../../terrain/noise'
import { creatureRoom, takeCreatureEvent } from '../../events'
import { ANGELS, CLUSTERS, COD, MARGIN, ROOM, type Nursery } from './nursery'

const { sin, cos, min, max, hypot, atan2 } = Math
const tau = Math.PI*2
const INVITATION = CREATURE_PLANS.seaAngels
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
  private event?: CreatureEvent

  step(home: Nursery, group: number, t: number, vehicles: readonly WorldPerson[]) {
    const room = creatureRoom()
    const e = room && takeCreatureEvent(INVITATION,group,0,t)
    if (e?.kind === CREATURE_VISIT && !isBotId(e.who) && Math.abs(e.end-e.start-VISIT) < .01 &&
      wrapDistance(home.x,home.z,e.x/4,e.z/4,home.size) <= home.radius + .2) {
      this.event = e
      this.next = e.end + CREATURE_REVISIT_COOLDOWN
    }
    if (this.event && t < this.event.end) return this.event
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
      this.event = request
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
  // Six ranks follow one ellipse. A short delay carries the turn from
  // the leading fish to the last, without a hinge at the tail.
  const rank = Math.floor(i/5), lane = i%5-2, k = h.radius/ROOM
  const u = t*.22 + (h.seed%97)*.071 - .255*rank + .042*lane
  const r = 3.9 + .48*lane + .13*sin(t*.31 + a.offset)
  const dx = -r*sin(u), dz = (r-1.55)*cos(u)
  a.x = k*r*cos(u)
  a.z = k*(r-1.55)*sin(u)
  a.y = 2.25 + .42*sin(t*.37+a.offset) + .17*sin(2*u)
  a.yaw = atan2(-dz,dx)
  a.pitch = -.09*cos(t*.37+a.offset)
  a.turn = -.44 + .25*sin(u)**2
  a.roll = .28*a.turn + .07*sin(u)
  a.phase = t*(4.7+.06*lane)+a.offset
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

function part(a: Swimmer, h: Nursery, i: number, boats: readonly WorldPerson[], slabs: FloeView | null) {
  for (const p of boats) {
    const px = wrapDelta(h.x,p.x,h.size), pz = wrapDelta(h.z,p.z,h.size)
    const dx = a.x-px, dz = a.z-pz, dy = h.sea-p.y-a.y
    const r = keep(p), d = hypot(dx,dy,dz)
    if (d > r+PART) continue
    const vx = p.vx ?? 0, vz = p.vz ?? 0, speed = hypot(vx,vz)
    if (speed > .05) {
      const sx = -vz/speed, sz = vx/speed
      const along = (vx*dx+vz*dz)/speed, across = sx*dx+sz*dz
      const open = smoothstep(.05,.8,speed)*(1-smoothstep(r+1,r+PART,d))*smoothstep(-r-PART,-r,along)*
        (1-smoothstep(r,r+min(PART,speed*1.6+2),along))*(1-smoothstep(r,r+1,Math.abs(dy)))
      // Split the ranks by the track through the nursery. Using the sign of
      // the swimming fish's offset here lets it switch sides in one frame.
      const track = px*sx+pz*sz
      const room = max(0,h.radius-r-.45)
      const lane = ((i*7)%11-5)*.18*room
      const side = lane > track || (lane === track && i%2) ? 1 : -1
      const gap = min(h.radius-side*track,r+.12+.6*Math.abs(lane))
      const shift = side*max(0,gap-side*across)*open
      const cross = track+across+shift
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
    this.home = home
    const random = rng(subSeed(home.seed,1298))
    function make(length: number): Swimmer {
      return { x:0,y:0,z:0, yaw:0,pitch:0,roll:0,turn:0,phase:0,offset:random()*tau,length,visible:true }
    }
    this.angels = Array.from({length:CLUSTERS*ANGELS}, () => make(.30+.15*Math.sqrt(random())))
    this.school = Array.from({length:COD}, () => make(.41+.08*random()))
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
