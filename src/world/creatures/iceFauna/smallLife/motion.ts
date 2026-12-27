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
    if (e?.kind === CREATURE_VISIT && !isBotId(e.who) && Math.abs(e.end-e.start-VISIT) < .01) {
      this.event = e
      this.next = e.end + CREATURE_REVISIT_COOLDOWN
    }
    // A whale lane can move our home after the room record was consumed.
    // Keep the record, but only follow the lamp from a home that can reach it.
    if (this.event && t < this.event.end) {
      const {x,z} = this.event
      return wrapDistance(home.x,home.z,x/4,z/4,home.size) <= home.radius + .2 ? this.event : undefined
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

// At the stern either side can be the shorter way to the new target. If
// they swap in one frame, take the arc round the hull, never its chord.
// Only limit a continuous approach. A seek or a first view uses the room
// target directly, and the correction ends as soon as the path is caught.
function roundHull(a: Swimmer, px: number, pz: number, x0: number, z0: number, radius: number, stride: number) {
  const u = x0-px, v = z0-pz, x = a.x-px, z = a.z-pz
  const before = hypot(u,v), after = hypot(x,z)
  if (!before || !after) return
  const turn = atan2(u*z-v*x,u*x+v*z)
  const arc = max(before,after)*Math.abs(turn)
  const mix = min(1,stride/hypot(arc,after-before))
  const scale = max(radius+.02,before+(after-before)*mix)/before
  const c = cos(turn*mix), s = sin(turn*mix)
  a.x = px + (c*u-s*v)*scale
  a.z = pz + (s*u+c*v)*scale
}

function part(a: Swimmer, h: Nursery, i: number, boats: readonly WorldPerson[], slabs: FloeView | null,
  x0: number, z0: number, dt: number) {
  for (const p of boats) {
    const px = wrapDelta(h.x,p.x,h.size), pz = wrapDelta(h.z,p.z,h.size)
    const dx = a.x-px, dz = a.z-pz, dy = h.sea-p.y-a.y
    const r = keep(p), d = hypot(dx,dy,dz)
    if (d > r+PART) continue
    const vx = p.vx ?? 0, vz = p.vz ?? 0, speed = hypot(vx,vz)
    const moving = smoothstep(.05,1.4,speed)
    const level = 1-smoothstep(r,r+1,Math.abs(dy))
    if (moving < 1 && level > 0) {
      // At the centre there is no inward bearing. Turn from the bow to
      // open water over a hull radius. Blend the angle so even opposing
      // bearings give a unit direction all the way through a stop.
      const yaw = p.heading ?? 0, s = sin(yaw), c = cos(yaw)
      const turn = atan2(px*c-pz*s,px*s+pz*c)
      const bearing = yaw + turn*smoothstep(0,r,hypot(px,pz))
      const nx = -sin(bearing), nz = -cos(bearing)
      // At lateral offset s the parabola R - s²/(2R) stays outside the
      // circle of radius R, with a smooth approach and no choice of side.
      const across = dx*nz-dz*nx
      const gap = r - across*across/(2*r) - (dx*nx+dz*nz)
      const bend = .5*(gap+Math.sqrt(gap*gap+1.44))*smoothstep(-1.5,0,gap)
      const shift = bend*(1-moving)*level
      a.x += nx*shift
      a.z += nz*shift
    }
    if (moving > 0) {
      const sx = -vz/speed, sz = vx/speed
      const along = (vx*dx+vz*dz)/speed, across = sx*dx+sz*dz
      const open = moving*level*(1-smoothstep(r+1,r+PART,d))*smoothstep(-r-PART,-r,along)*
        (1-smoothstep(r,r+min(PART,speed*1.6+2),along))
      // Split the ranks by the track through the nursery. Using the sign of
      // the swimming fish's offset here lets it switch sides in one frame.
      const track = px*sx+pz*sz
      const room = max(0,h.radius-r-.45)
      const lane = ((i*7)%11-5)*.18*room
      const side = lane > track || (lane === track && i%2) ? 1 : -1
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
    const stride = (4+3*speed)*dt
    if (dt > 0 && dt < .25 && (a.x-x0)**2+(a.z-z0)**2 > stride*stride) {
      roundHull(a,px,pz,x0,z0,radius,stride)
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
  private last = -Infinity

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
    if (home.x !== this.home.x || home.z !== this.home.z ||
      home.radius !== this.home.radius || home.depth !== this.home.depth) this.last = -Infinity
    Object.assign(this.home,home)
  }

  place(t: number, vehicles: readonly WorldPerson[], slabs: FloeView | null) {
    const h = this.home, boats = this.nearby
    const dt = t-this.last
    if (dt === 0) return
    this.last = t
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
        const x0 = a.x-h.x, z0 = a.z-h.z
        if (swimmers === this.angels) {
          if (i%ANGELS === 0) {
            const group = Math.floor(i/ANGELS)
            visit = this.visits[group].step(h,group,t,boats)
          }
          angel(a,i,t,h,visit)
        } else cod(a,i,t,h)
        a.visible = part(a,h,i,boats,slabs,x0,z0,a.visible ? dt : 0)
        a.x += h.x
        a.z += h.z
        a.y = h.sea-a.y
      }
    }
  }
}
