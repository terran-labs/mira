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

// Give the shoal time to clear the channel even if the vehicle is much
// faster than a cod. The horizontal lead grows in seconds of travel.
// The vertical fade starts before a descending vehicle touches the water.
const APPROACH = 14
const DESCENT = 17
const CRUISE_DEPTH = 2

function bend(gap: number) {
  return .5*(gap+Math.sqrt(gap*gap+1.44))*smoothstep(-1.5,0,gap)
}

// The room clock and the current hull determine the whole route. Integrating
// from a previous frame gives a newcomer a different side of the vehicle.
// Work out the four bearings once per nearby hull, shared by both groups.
class Passage {
  private readonly banks = new Float64Array(8)
  private x = 0
  private z = 0
  private depth = 0
  private radius = 0
  private open = 0
  private moored = 0
  private moving = 0

  plan(h: Nursery, p: WorldPerson) {
    const px = this.x = wrapDelta(h.x,p.x,h.size)
    const pz = this.z = wrapDelta(h.z,p.z,h.size)
    this.depth = h.sea-p.y
    const r = this.radius = keep(p)
    const vx = p.vx ?? 0, vz = p.vz ?? 0, speed = hypot(vx,vz)
    const distance = hypot(px,pz), reach = PART + APPROACH*speed
    const level = 1-smoothstep(r,r+DESCENT,Math.abs(this.depth-CRUISE_DEPTH))
    this.open = level*(1-smoothstep(h.radius+r,h.radius+r+reach,distance))

    // Give a stationary visitor at the edge the original lamp visit. Ignore
    // the direction of a very slow drift, which is noisy even at a standstill.
    const cruise = smoothstep(.05,.4,speed)
    // Give the longer move away from the lamps more time than the turn.
    this.moored = (1-smoothstep(.05,.5,speed))*smoothstep(3,6.75,distance)
    const moving = this.moving = 1-max(0,1-max(0,speed-.05)/4.6)**2
    const tx = speed ? vx/speed : 0, tz = speed ? vz/speed : 0
    const track = pz*tx-px*tz
    const shore = h.radius*Math.SQRT1_2
    const aim = min(h.radius,max(h.radius*smoothstep(2,4.5,speed),distance-1.65))

    for (let i = 0; i < 4; i++) {
      // Aim a little way round each bank. A course straight at a bank
      // then leads round it instead of reversing at its centre.
      const bx = i&1 ? shore : -shore, bz = i&2 ? shore : -shore
      let nx = bx-.18*bz-px, nz = bz+.18*bx-pz
      const along = (nx*tx+nz*tz)*moving - (px*tx+pz*tz)*moving*(1-moving)
      const cross = bz*tx-bx*tz
      const tilt = (bx*tx+bz*tz)/h.radius
      const bias = tilt*max(0,1-Math.abs(cross)/shore)*aim*cruise
      nx -= along*tx+bias*tz
      nz += bias*tx-along*tz
      const len = hypot(nx,nz)
      if (len > .001) { nx /= len; nz /= len }
      else { nx = -sin(p.heading ?? 0); nz = -cos(p.heading ?? 0) }

      // Where the outer bank narrows, turn round towards open water.
      // Rotate the bearing instead of reversing it at the last half metre.
      const room = h.radius-r-Math.abs(track)
      const turn = smoothstep(2,4.5,speed)*(1-smoothstep(.45,1.5,room))
      if (turn && track) {
        const side = Math.sign(track)
        const angle = Math.acos(max(-1,min(1,side*(nx*tz-nz*tx))))*(1-turn)
        const forward = (nx*tx+nz*tz < -1e-6 ? -1 : 1)*sin(angle)
        nx = side*tz*cos(angle)+tx*forward
        nz = -side*tx*cos(angle)+tz*forward
      }
      this.banks[2*i] = nx
      this.banks[2*i+1] = nz
    }
  }

  guide(a: Swimmer, h: Nursery, i: number) {
    const nx = this.banks[2*(i&3)], nz = this.banks[2*(i&3)+1]
    const px = this.x, pz = this.z, r = this.radius
    const dx = a.x-px, dz = a.z-pz, dy = this.depth-a.y
    const offset = px*nx+pz*nz
    const gap = r + .25 - (dx*nx+dz*nz) + .8*max(0,1.7-offset)*(1-this.moving)
    const spread = this.open*(1-this.moored)
    const shift = bend(gap)*spread
    a.x += nx*shift
    a.z += nz*shift
    // Shorten the chord as it nears the rim. Radial clipping alone would
    // put the outer file back under the hull.
    const cross = a.x*nx+a.z*nz
    const limit = Math.sqrt(max(0,h.radius*h.radius-cross*cross))
    const forward = nz*a.x-nx*a.z
    const trim = max(-limit,min(limit,forward*(1-.56*spread)))-forward
    a.x += nz*trim
    a.z -= nx*trim
    if (this.moored) {
      const sx = h.radius*lanes[i].x*.45-px, sz = h.radius*lanes[i].z*.45-pz
      const len = hypot(sx,sz)
      const across = (dx*sz-dz*sx)/len
      const dist = r - across*across/(2*r) - (dx*sx+dz*sz)/len
      const amount = bend(dist)*this.moored*this.open/len
      a.x += sx*amount
      a.z += sz*amount
    }
    const x = a.x-px, z = a.z-pz, distance = hypot(x,z)
    const radius = Math.sqrt(max(0,r*r-dy*dy))
    if (distance < radius+.9 && radius > 0) {
      const step = max(radius+.02-distance, .24*smoothstep(0,.9,radius+.9-distance))
      a.x += distance > .001 ? x*step/distance : step
      a.z += distance > .001 ? z*step/distance : 0
    }
  }
}

function fit(a: Swimmer, h: Nursery, i: number, boats: readonly WorldPerson[], slabs: FloeView | null) {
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
  private readonly passages: Passage[] = []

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
      if (Math.abs(v.y-h.sea+CRUISE_DEPTH) < keep(v) + DESCENT &&
        wrapDistance(h.x,h.z,v.x,v.z,h.size) < h.radius + keep(v) + PART + APPROACH*hypot(v.vx ?? 0,v.vz ?? 0)) boats.push(v)
    }
    // Host and guest enumerate the vehicles in different orders.
    if (boats.length > 1) boats.sort((a,b) => a.id-b.id)
    for (let j=0; j<boats.length; j++) {
      const passage = this.passages[j] ??= new Passage()
      passage.plan(h,boats[j])
    }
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
        for (let j=0; j<boats.length; j++) this.passages[j].guide(a,h,i)
        a.visible = fit(a,h,i,boats,slabs)
        a.x += h.x
        a.z += h.z
        a.y = h.sea-a.y
      }
    }
  }
}
