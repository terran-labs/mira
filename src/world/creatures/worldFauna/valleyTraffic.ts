import type { WorldPerson } from '../../people'
import { legOn, sideTrip, type CreatureGroup, type CreatureLeg } from '../plan'
import { pathSeat, roundRests, settlePose, standPose, walkPose, type CreatureGround, type CreaturePose, type CreatureSeat } from '../pose'
import { arriveFacing } from '../visit'

interface Point { x: number; z: number }
export interface Parked extends Point { y: number; c: number; s: number; half: number; beam: number; high: number }

/** Use the same heading and nose, tail and wheel extents as the driver.
 * A camera without a vehicle can watch from anywhere. Moving cars meet the shield. */
export function parkedHulls(out: Parked[], vehicles: readonly WorldPerson[], speed: (id:number)=>number) {
  out.length = 0
  for (const v of vehicles) {
    const radius = v.hull || v.radius || v.beam
    if (!radius || v.driving || !Number.isFinite(v.x+v.y+v.z) ||
      (v.vx == null ? speed(v.id) : Math.hypot(v.vx,v.vz ?? 0)) > .14) continue
    const c = Math.cos(v.heading ?? 0), s = Math.sin(v.heading ?? 0)
    const front = v.nose || v.long || radius, rear = v.tail || v.long || radius
    const shift = (rear-front)/2
    out.push({ x:v.x+s*shift, z:v.z+c*shift, y:v.y, c,s, half:(front+rear)/2, beam:v.beam || radius,
      high:v.beam ? Math.max(1.1,v.beam) : radius })
  }
  return out
}

/** Separating axes of a segment and the expanded footprint in vehicle space.
 * Checking just the two ends misses an oblique crossing of a corner. */
export function crosses(h: Parked, a: Point, b: Point, room: number, delta: (a:number,b:number)=>number) {
  const x = delta(h.x,a.x), z = delta(h.z,a.z)
  const dx = delta(a.x,b.x)*.5, dz = delta(a.z,b.z)*.5
  const u = dx*h.c-dz*h.s, v = dx*h.s+dz*h.c
  const m = x*h.c-z*h.s+u, n = x*h.s+z*h.c+v
  const w = h.beam+room, l = h.half+room
  return Math.abs(m) < w+Math.abs(u) && Math.abs(n) < l+Math.abs(v) &&
    Math.abs(m*v-n*u) <= w*Math.abs(v)+l*Math.abs(u)
}

type Patch = (x:number,z:number)=>boolean
const span = (l: CreatureLeg) => l.pre+l.move+l.post
interface ReturnWalk {
  start: number
  leg: CreatureLeg
  from: CreatureSeat
  arrived: CreatureSeat
  face?: CreatureLeg
}

/** A walker waits on the last clear prints, then walks to a scheduled stop
 * on the very grid its round and visits use. The room's plan never changes. */
export class ValleyPassage {
  private last = NaN
  private readonly at = {x:0,z:0,hx:1,hz:0}
  private held = false
  private yaw = 0
  private next = 0
  private back?: ReturnWalk
  private obstacles: readonly Parked[] = []
  private room = 0
  private height = 0

  constructor(private readonly delta: (a:number,b:number)=>number) {}

  get waiting() { return this.held }

  private blocked(a: Point, b: Point) {
    return this.obstacles.length > 0 && this.obstacles.some(h=>Math.abs(this.height-h.y)<h.high+this.room && crosses(h,a,b,this.room,this.delta))
  }

  private begin(t:number, cars:readonly Parked[], room:number, height:number) {
    const dt = t-this.last
    if (!(dt >= 0 && dt < .6)) {
      this.held = false
      this.back = undefined
      this.last = NaN
    }
    this.room = room
    this.height = height
    this.obstacles = cars
    return dt
  }

  // At first sight the car may already be standing over the scheduled
  // place. Find clear ground or water on this side of the map seam.
  private outside(p: Point, usable: Patch) {
    const to = {x:0,z:0}
    let reach = 0
    for (const h of this.obstacles) reach = Math.max(reach,2*(h.half+h.beam+this.room))
    const step = Math.max(.15,reach/48)
    for (let r=step;r<=reach;r+=step) for (let i=0;i<24;i++) {
      to.x = p.x+r*Math.cos(i*Math.PI/12)
      to.z = p.z+r*Math.sin(i*Math.PI/12)
      if (!this.blocked(to,to) && usable(to.x,to.z)) return to
    }
    return p
  }

  private returnTo(group:CreatureGroup, index:number, t:number) {
    const { spec } = group.members[index], gait = spec.species.walk
    const from = {...this.at}
    for (const {seat,arrive,leave} of roundRests(group,index,t,4)) {
      if (this.blocked(seat,seat) || leave < 1) continue
      const path = sideTrip(group,index,from.x,from.z,from.hx,from.hz,seat.x,seat.z,leave*gait.speed)
      if (!path) continue
      let blocked = false
      for (let i=1;i<path.n;i++) {
        if (this.blocked({x:path.x[i-1],z:path.z[i-1]},{x:path.x[i],z:path.z[i]})) { blocked = true; break }
      }
      if (blocked) continue
      const leg = legOn(path,gait,spec.scale,gait.speed*Math.sqrt(spec.scale),0)
      const arrived = pathSeat(path,true,{...from})
      const face = arriveFacing(path,spec,seat,arrived)
      const duration = span(leg)+(face ? span(face) : 0)
      const wait = Math.max(0,arrive-duration)
      if (duration+wait < leave) return {start:t+wait,leg,from,arrived,face}
    }
  }

  walk(t:number, cars:readonly Parked[], room:number, p:CreaturePose, group:CreatureGroup, index:number,
    ground:CreatureGround, usable:Patch) {
    const dt = this.begin(t,cars,room,p.y), member = group.members[index]
    if (this.held && !this.back && t>=this.next) {
      this.next = t+2
      this.back = this.returnTo(group,index,t)
    }
    if (this.back) {
      const { start, leg, from, face, arrived } = this.back, elapsed = t-start
      if (elapsed >= 0) {
        if (elapsed < span(leg)) walkPose(member,leg,elapsed,from,ground,p)
        else if (face && elapsed < span(leg)+span(face)) walkPose(member,face,elapsed-span(leg),arrived,ground,p)
        else { this.held = false; this.back = undefined }
        if (this.held) { p.graze=p.rest=p.drink=0; settlePose(member,ground,p) }
      }
    }
    const fresh = !Number.isFinite(this.last)
    if (this.blocked(fresh ? p : this.at,p)) {
      if (fresh || this.blocked(this.at,this.at)) {
        const q = this.outside(p,usable)
        Object.assign(this.at,{x:q.x,z:q.z,hx:p.hx,hz:p.hz})
      }
      if (!this.held || (this.back && this.back.start<=t)) {
        this.held = true
        this.back = undefined
        this.next = t+.5
      }
    }
    if (this.held && (!this.back || t<this.back.start)) {
      standPose(member,this.at,ground,p)
      p.graze=p.rest=p.drink=0
      settlePose(member,ground,p)
    }
    if (dt!==0) { this.at.x=p.x; this.at.z=p.z; this.at.hx=p.hx; this.at.hz=p.hz }
    this.last = t
  }

  /** Swimmers can glide along either edge, then return at stroke speed.
   * Keep the whole segment clear, including the first stroke after a turn. */
  swim(t:number, cars:readonly Parked[], room:number, p:Point, level:number, usable:Patch,
    heading?: {y:number}) {
    const dt = this.begin(t,cars,room,level), a = this.at
    const fresh = !Number.isFinite(this.last)
    if (fresh || this.blocked(a,a)) {
      if (this.blocked(p,p)) {
        const q = this.outside(p,usable)
        p.x = q.x; p.z = q.z
        this.held = true
      }
    } else if (this.held || this.blocked(a,p)) {
      const dx = p.x-a.x, dz = p.z-a.z
      const distance = Math.hypot(dx,dz), run = Math.min(distance,2*dt)
      const bearing = Math.atan2(dz,dx)
      let x = a.x, z = a.z
      // A blocked stroke shortens as it swings towards the tangent.
      for (const turn of [0,.4,-.4,.8,-.8,1.2,-1.2,1.5,-1.5]) {
        const step = run*Math.cos(turn)
        const q = {x:a.x+Math.cos(bearing+turn)*step,z:a.z+Math.sin(bearing+turn)*step}
        if (!this.blocked(a,q) && usable(q.x,q.z)) { x=q.x; z=q.z; break }
      }
      // Tread water to turn before swimming away. In particular a diver
      // leaving the lake can put the ordinary round behind an otter.
      if (heading) {
        const bearing = Math.atan2(a.z-z,x-a.x)
        const angle = (a:number)=>Math.atan2(Math.sin(a),Math.cos(a))
        const recover = Math.hypot(x-p.x,z-p.z)<1e-6 && Math.abs(angle(heading.y-bearing)) < 1.45
        const target = recover || (x===a.x && z===a.z) ? heading.y : bearing
        const steer = Math.max(-1.4*dt,Math.min(1.4*dt,angle(target-this.yaw)))
        const next = this.yaw+steer
        const thrust = Math.max(0,Math.min(1,1.25*Math.cos(next-bearing)))
        x = a.x+(x-a.x)*thrust
        z = a.z+(z-a.z)*thrust
        this.held = Math.abs(angle(next-heading.y))>1e-6
        heading.y = next
      } else this.held = false
      this.held ||= Math.hypot(x-p.x,z-p.z) > 1e-6
      p.x = x; p.z = z
    }
    this.last = t
    this.yaw = heading?.y ?? 0
    a.x = p.x; a.z = p.z
  }
}
