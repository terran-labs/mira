import type { otterLoop } from './lakeHabitat'
import type { WorldPerson } from '../../people'
import { legOn, sideTrip, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreatureMember, type CreaturePath } from '../plan'
import { pathSeat, roundRests, settlePose, standPose, walkPose, type CreatureGround, type CreaturePose, type CreatureSeat } from '../pose'
import { arriveFacing } from '../visit'
import { CHANGE, leftAt } from '../fade'

interface Point { x: number; z: number }
export interface Parked extends Point { id:number; drifting:boolean; y: number; c: number; s: number; half: number; beam: number; high: number }

/** Use the same heading and nose, tail and wheel extents as the driver.
 * Keep passing vehicles out of the parked survey of the whole route. */
export function parkedHulls(out: Parked[], vehicles: readonly WorldPerson[], speed: (id:number)=>number, passing?: Parked[]) {
  out.length = 0
  if (passing) passing.length = 0
  for (const v of vehicles) {
    const radius = v.hull || v.radius || v.beam
    if (!radius || !Number.isFinite(v.x+v.y+v.z)) continue
    const drift = v.vx == null ? speed(v.id) : Math.hypot(v.vx,v.vz ?? 0)
    const hulls = v.driving || drift > .14 ? passing : out
    if (!hulls) continue
    const c = Math.cos(v.heading ?? 0), s = Math.sin(v.heading ?? 0)
    const front = v.nose || v.long || radius, rear = v.tail || v.long || radius
    const shift = (rear-front)/2
    hulls.push({ id:v.id,drifting:drift>.08,x:v.x+s*shift, z:v.z+c*shift, y:v.y, c,s, half:(front+rear)/2, beam:v.beam || radius,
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

type Patch = (x:number,z:number,y:number)=>boolean
const span = (l: CreatureLeg) => l.pre+l.move+l.post
const angle = (a:number) => Math.atan2(Math.sin(a), Math.cos(a))
/** How fast a swimmer turns at most for a visitor (radians a second), and how fast that grows and fades (a second in a second). */
export const VEER = 1.4, SWAY = 3

/**
 * The turn of the next frame, radians a second, after one of `spin`: eased into, and out of in time to stop `off` radians
 * further round. A swimmer whose goal jumps to its other side leans over to it, where it used to swing round in a frame
 * (#2182). `lead` is how fast the heading it wants turns itself.
 */
export function easeTurn(spin:number, off:number, dt:number, lead=0, sway=SWAY) {
  if (!(dt>0)) return spin
  const rest=off-lead*dt
  const rate=lead+Math.sign(rest)*Math.min(VEER,Math.sqrt(sway*Math.abs(rest)),Math.abs(rest)/dt)
  return spin+Math.max(-sway*dt,Math.min(sway*dt,rate-spin))
}
/** At that heading, and turning as it does: it can go on with it from this frame, and nobody sees a change of turn. */
export const turned = (off:number, spin:number, dt:number, lead=0) =>
  Math.abs(off-spin*dt) <= SWAY*dt*dt && Math.abs(spin-lead) <= 2*SWAY*dt

interface ReturnWalk {
  start: number
  leg: CreatureLeg
  seat: CreatureSeat
  from: CreatureSeat
  arrived: CreatureSeat
  pivot?: CreatureLeg
  face?: CreatureLeg
}

/** A short straight walk for the last few prints outside a planning grid.
 * The caller checks the swept path, including the shore, before using it. */
function straight(from:Point, dx:number, dz:number): CreaturePath | undefined {
  const length = Math.hypot(dx,dz)
  if (length < 1e-5) return
  const n = Math.ceil(length/.05)+1
  const x = new Float64Array(n), z = new Float64Array(n)
  for (let i=0;i<n;i++) {
    x[i] = from.x+dx*i/(n-1)
    z[i] = from.z+dz*i/(n-1)
  }
  return { n, length, ds:length/(n-1), x, z, u:new Float64Array(n),
    hx:new Float64Array(n).fill(dx/length), hz:new Float64Array(n).fill(dz/length) }
}

export class ValleyPassage {
  private last = NaN
  private readonly at = {x:0,y:0,z:0,hx:1,hz:0}
  private held = false
  private yaw = 0
  private spin = 0
  private asked = 0
  private pace = 0
  private next = 0
  private back?: ReturnWalk
  private obstacles: readonly Parked[] = []
  private room = 0
  private known?: Parked[]
  private refuge?: CreatureSeat
  private cut = false
  private exit?: Point
  private short = false
  private changed = false
  private was: unknown
  private turned = -Infinity
  private above = 0

  constructor(private readonly delta: (a:number,b:number)=>number, private readonly swimSpeed=2) {}

  /** The roll, lift and drop of the trunk all spend the same travel as the
   * forward stride. Keep the foot targets in world space for the leg solver. */
  limitStep(from:Point & {y:number}, to:Point & {y?:number}, distance:number, level=from.y) {
    const dx=this.delta(from.x,to.x), dy=(to.y ?? level)-from.y, dz=this.delta(from.z,to.z)
    const step=Math.hypot(dx,dy,dz)
    if (step<=distance) return
    const share=distance/step
    to.x=from.x+share*dx
    if (to.y!==undefined) to.y=from.y+share*dy
    to.z=from.z+share*dz
  }

  get waiting() { return this.held }

  /**
   * Which walk it is on, by identity: none of ours while it goes its own round, one of our ways back, or waiting. A car
   * stops it anywhere in its stride, and its next walk often begins in that same frame, so to ask whether it stands
   * still is not enough to see the change.
   */
  get course(): unknown { return !this.held ? undefined : this.back && this.last>=this.back.start ? this.back : 'waiting' }

  private blocked(a: Point, b: Point, from:number, to=from, exiting=false) {
    // A dive can come up against the underside of a parked vehicle.
    for (const h of this.obstacles) {
      const clearance = h.high+this.room
      if (Math.min(from,to) >= h.y+clearance || Math.max(from,to) <= h.y-clearance) continue
      if (exiting && Math.abs(from-h.y)<clearance && crosses(h,a,a,this.room,this.delta)) continue
      if (crosses(h,a,b,this.room,this.delta)) return true
    }
    return false
  }

  // Compare both ends of the beaver's step against the same car pose.
  // The shield handles the car's motion. Leave a way out if it covers the beaver.
  private walksInto(p: CreaturePose, passing: readonly Parked[]) {
    const a=this.at, dx=this.delta(a.x,p.x), dz=this.delta(a.z,p.z)
    if (!dx && !dz) return false
    for (const h of passing) {
      const clearance=h.high+this.room
      if (Math.min(a.y,p.y)>=h.y+clearance || Math.max(a.y,p.y)<=h.y-clearance) continue
      if (!crosses(h,a,p,this.room,this.delta)) continue
      // From the nearest point on the hull to the beaver, in vehicle axes.
      const x=this.delta(h.x,a.x), z=this.delta(h.z,a.z)
      const u=x*h.c-z*h.s, v=x*h.s+z*h.c
      const side=u-Math.max(-h.beam,Math.min(h.beam,u))
      const end=v-Math.max(-h.half,Math.min(h.half,v))
      if (side*(dx*h.c-dz*h.s)+end*(dx*h.s+dz*h.c)<0) return true
    }
    return false
  }

  private begin(t:number, cars:readonly Parked[], room:number) {
    const dt = t-this.last
    this.room = room
    this.obstacles = cars
    if (!cars.length) this.exit=undefined
    // No elapsed-time expiry on a wait. The camera can leave the valley
    // for a whole round without giving the animal a way through a buggy.
    if (dt < 0 || dt >= .6) {
      this.back = undefined
      this.next = t
      if (!this.held || !cars.length || dt < 0) this.last = NaN
    }
    if (!Number.isFinite(this.last)) { this.held=false; this.next=0; this.exit=undefined }
    return Math.max(0,dt)
  }

  private clearLine(a:Point, b:Point, y:number, end:number, usable:Patch) {
    const dx=this.delta(a.x,b.x), dz=this.delta(a.z,b.z)
    const steps=Math.max(1,Math.ceil(Math.hypot(dx,dz,end-y)/.05))
    for (let i=1;i<=steps;i++) {
      const f=i/steps
      if (!usable(a.x+dx*f,a.z+dz*f,y+(end-y)*f)) return false
    }
    return true
  }

  // If the whole round is covered, use only a place from which there is
  // a clear way back. Never hand the caller the obstructed input on failure.
  private outside(p: Point, height:number, usable:Patch) {
    const to = {x:0,z:0}
    let reach = 0
    for (const h of this.obstacles) reach += 2*(h.half+h.beam+this.room)
    reach=Math.min(48,reach)
    const step = Math.max(.12,Math.min(.35,reach/64))
    for (let r=step;r<=reach;r+=step) for (let i=0;i<32;i++) {
      to.x = p.x+r*Math.cos(i*Math.PI/16)
      to.z = p.z+r*Math.sin(i*Math.PI/16)
      if (!this.blocked(to,to,height) && !this.blocked(p,to,height,height,true) &&
          usable(to.x,to.z,height) && this.clearLine(p,to,height,height,usable)) return to
    }
  }

  private escape(usable:Patch) {
    if (!this.exit || this.blocked(this.exit,this.exit,this.at.y) ||
        this.blocked(this.at,this.exit,this.at.y,this.at.y,true)) {
      this.exit=this.outside(this.at,this.at.y,usable)
    }
    return this.exit
  }

  /** A closed walk or patrol has a fixed order, shared even by a client
   * joining halfway round. Pick the last clear prints before the first
   * blocked stretch in that order, never the last frame of a camera. */
  private survey(member:CreatureMember, ground:CreatureGround, usable:Patch) {
    const cars=this.obstacles
    if (!cars.some(h=>Math.abs(this.delta(h.x,member.x))<h.half+h.beam+this.room+24 &&
        Math.abs(this.delta(h.z,member.z))<h.half+h.beam+this.room+24)) {
      if (this.known) { this.back=undefined; this.next=0 }
      this.known=undefined
      this.cut=false
      this.refuge=undefined
      return
    }
    // Rocking on the suspension does not start a new walk. The live
    // hulls still guard every step, including the margin below.
    const previous=this.known
    if (previous?.length===cars.length && cars.every((h,i)=>{
      const k=previous[i]
      return Math.abs(h.x-k.x)<.02 && Math.abs(h.z-k.z)<.02 && Math.abs(h.c-k.c)<.002 &&
        Math.abs(h.s-k.s)<.002 && h.half===k.half && h.beam===k.beam && Math.abs(h.y-k.y)<.04 && h.high===k.high
    })) return
    if (this.known?.length!==cars.length || this.known.some((k,i)=>k.id!==cars[i].id ||
        Math.hypot(this.delta(k.x,cars[i].x),this.delta(k.z,cars[i].z))>this.room)) {
      this.back=undefined
      this.exit=undefined
    }
    this.known=cars.slice()
    this.next=0
    this.cut=false
    this.refuge=undefined
    let last:CreatureSeat | undefined
    let before:Point|undefined, previousY=0
    for (const {path} of member.legs) {
      for (let i=0;i<path.n;i++) {
        const x=path.x[i],z=path.z[i],q={x,z},y=ground(x,z)
        const hit=this.blocked(before ?? q,q,before ? previousY : y,y)
        before=q
        previousY=y
        if (hit) {
          this.cut=true
          if (last) { this.refuge=last; return }
        } else if (usable(x,z,y)) last={x,z,hx:path.hx[i],hz:path.hz[i]}
      }
    }
    const height=ground(member.x,member.z)
    if (!this.cut && (member.legs.length || !this.blocked(member,member,height))) return
    this.cut=true
    if (last) { this.refuge=last; return }
    const clear=this.outside(member,height,usable)
    if (clear) this.refuge={...clear,hx:member.hx,hz:member.hz}
  }

  private returnTo(group:CreatureGroup,index:number,t:number,ground:CreatureGround,usable:Patch) {
    const member=group.members[index], {spec}=member, gait=spec.species.walk
    const from={...this.at}
    const covered=this.blocked(from,from,from.y)
    const exit=covered ? this.escape(usable) : undefined
    if (covered && !exit) return
    const target=exit ? {...exit,hx:from.hx,hz:from.hz} : this.refuge
    const rests=target || !member.legs.length
      ? [{seat:target ?? member,arrive:0,leave:Infinity}]
      : roundRests(group,index,t,member.legs.length)
    for (const {seat,arrive,leave} of rests) {
      if (this.blocked(seat,seat,ground(seat.x,seat.z)) || leave < 1) continue
      const dx=this.delta(from.x,seat.x), dz=this.delta(from.z,seat.z)
      if (Math.hypot(dx,dz)<1e-5) {
        // It is there already. If its round has it face another way there, it steps round to that.
        const turn=target ? undefined : turnOnSpot(spec,from.x,from.z,from.hx,from.hz,seat.hx,seat.hz,0)
        if (!turn) continue
        const duration=span(turn), wait=Math.max(0,arrive-duration)
        if (duration+wait < leave) return {start:t+wait,leg:turn,from,arrived:pathSeat(turn.path,true,{...from}),seat}
        continue
      }
      const planned=exit ? undefined : sideTrip(group,index,from.x,from.z,from.hx,from.hz,seat.x,seat.z,leave*gait.speed)
      const path=planned ?? straight(from,dx,dz)
      if (!path) continue
      let blocked=false
      for (let i=1;i<path.n;i++) {
        const a={x:path.x[i-1],z:path.z[i-1]}, b={x:path.x[i],z:path.z[i]}
        const y=ground(a.x,a.z), end=ground(b.x,b.z)
        if (this.blocked(a,b,y,end,covered) || !this.clearLine(a,b,y,end,usable)) { blocked=true; break }
      }
      if (blocked) continue
      const leg=legOn(path,gait,spec.scale,gait.speed*Math.sqrt(spec.scale),0)
      const arrived=pathSeat(path,true,{...from})
      const pivot=planned ? undefined : turnOnSpot(spec,from.x,from.z,from.hx,from.hz,path.hx[0],path.hz[0],0)
      const face=exit ? undefined : arriveFacing(path,spec,seat,arrived)
      const duration=span(leg)+(face ? span(face) : 0)+(pivot ? span(pivot) : 0)
      const wait=Math.max(0,arrive-duration)
      if (duration+wait < leave) return {start:t+wait,leg,from,arrived,pivot,face,seat:exit ? arrived : seat}
    }
  }

  walk(t:number,cars:readonly Parked[],room:number,p:CreaturePose,group:CreatureGroup,index:number,
    ground:CreatureGround,usable:Patch,passing?:readonly Parked[]) {
    this.begin(t,cars,room)
    const member=group.members[index], a=this.at
    const fresh=!Number.isFinite(this.last)
    this.survey(member,ground,usable)
    if (fresh) {
      if (this.cut && !this.refuge) return false
      const start=this.refuge ?? p
      Object.assign(a,{x:start.x,z:start.z,hx:start.hx,hz:start.hz,y:ground(start.x,start.z)})
      this.held=this.cut
    }
    if (this.held && !this.back && !this.cut && Math.hypot(this.delta(a.x,p.x),this.delta(a.z,p.z))<1e-5 &&
        a.hx*p.hx+a.hz*p.hz>.99999) this.held=false
    if (this.cut && !this.held) { this.held=true; this.next=t }
    const covered=this.blocked(a,a,a.y)
    if (covered && !this.held) { this.held=true; this.next=t }
    if (this.held && !this.back && t>=this.next && (covered || !this.refuge ||
        Math.hypot(this.delta(a.x,this.refuge.x),this.delta(a.z,this.refuge.z))>1e-5)) {
      this.next=t+2
      this.back=this.returnTo(group,index,t,ground,usable)
    }
    if (this.back) {
      const {start,leg,from,pivot,face,arrived,seat}=this.back
      if (t>=start) {
        const elapsed=t-start-(pivot ? span(pivot) : 0)
        if (pivot && elapsed<0) walkPose(member,pivot,t-start,from,ground,p)
        else if (elapsed<span(leg)) walkPose(member,leg,elapsed,pivot ? pathSeat(leg.path,false,{...from}) : from,ground,p)
        else if (face && elapsed < span(leg)+span(face)) walkPose(member,face,elapsed-span(leg),arrived,ground,p)
        else {
          this.back=undefined
          this.held=this.cut || Math.hypot(this.delta(seat.x,p.x),this.delta(seat.z,p.z))>1e-5
          if (this.held) { standPose(member,seat,ground,p); this.next=t }
        }
        if (this.held) { p.graze=p.rest=p.drink=0; settlePose(member,ground,p) }
      }
    }
    // When a second car appears on top of an animal, it can walk out of
    // the existing overlap but must not cross any of the other vehicles.
    if ((!this.held || this.back && t>=this.back.start) &&
        (this.blocked(a,p,a.y,p.y,covered) || passing && this.walksInto(p,passing))) {
      this.held=true
      this.back=undefined
    }
    if (this.held && (!this.back || t<this.back.start)) {
      standPose(member,a,ground,p)
      p.graze=p.rest=p.drink=0
      settlePose(member,ground,p)
    }
    this.last=t
    // Stopped at the top of a bound it was on the ground in the next picture. It comes down as its feet do.
    if (fresh || this.course!==this.was) { this.was=this.course; this.turned=t; this.above=fresh ? 0 : a.y-p.y }
    p.y+=this.above*leftAt((t-this.turned)/CHANGE)
    a.x=p.x; a.y=p.y; a.z=p.z; a.hx=p.hx; a.hz=p.hz
    return true
  }


  /** The otters have no stops. Keep their figure eight at the clear end of
   * the same log. Its transverse half-width is less than half its length,
   * so the whole loop fits in the disc of radius rx about its centre. */
  otterCourse(loop:ReturnType<typeof otterLoop>, cars:readonly Parked[], level:number, room:number, wet:Patch) {
    const {cx,cz,ax,az,rx}=loop
    const space=(x:number,z:number)=>{
      let free=Infinity
      for (const h of cars) {
        // Include the whole dive, from back float to the deepest stroke.
        if (h.y-level>h.high+room || level-h.y>h.high+room+1.7) continue
        const u=this.delta(h.x,x),v=this.delta(h.z,z)
        const side=Math.max(0,Math.abs(u*h.c-v*h.s)-h.beam-room)
        const along=Math.max(0,Math.abs(u*h.s+v*h.c)-h.half-room)
        free=Math.min(free,Math.hypot(side,along))
      }
      return free
    }
    const short=cars.length>0 && space(cx,cz)<rx
    this.changed=short!==this.short
    this.short=short
    if (!short) return loop
    let best=0,x=cx,z=cz
    for (const end of [-1,1,0]) {
      const ex=cx+end*ax*rx, ez=cz+end*az*rx
      const free=space(ex,ez)
      if (free>best && wet(ex,ez,level)) { best=free; x=ex; z=ez }
    }
    if (!best) return loop
    const fraction=Math.min(1,best/(2*rx))
    return {...loop,cx:x+(cx-x)*fraction,cz:z+(cz-z)*fraction,fraction}
  }

  /** Steer in the animal's copy of the lake. Test the whole stroke at the
   * depth actually shown, including a rise into the bottom of a hull. */
  swim(t:number,cars:readonly Parked[],room:number,p:Point & {y?:number},level:number,usable:Patch,
    heading?:{y:number},patrol?:CreatureMember,elapsed=Infinity,tunnelStep=0) {
    const dt=Math.min(elapsed,this.begin(t,cars,room)), a=this.at, y=p.y ?? level
    const travel=this.swimSpeed*dt
    const fresh=!Number.isFinite(this.last)
    let goal:Point=p, yaw=heading?.y ?? 0
    if (patrol) {
      this.survey(patrol,()=>level,usable)
      if (this.refuge) { goal=this.refuge; yaw=Math.atan2(-this.refuge.hz,this.refuge.hx) }
      else if (fresh && this.cut) return false
    }
    if (fresh) {
      if (this.blocked(goal,goal,y)) {
        const q=this.outside(goal,y,usable)
        if (!q) return false
        goal=q
        this.held=true
      }
      p.x=goal.x; p.z=goal.z
      if (heading) heading.y=yaw
      this.spin=0
    } else if (this.held || this.cut || this.changed || this.blocked(a,p,a.y,y) ||
        (this.short && (Math.hypot(this.delta(a.x,p.x),this.delta(a.z,p.z))>travel ||
          !this.clearLine(a,p,a.y,y,usable)))) {
      const covered=this.blocked(a,a,a.y)
      if (covered) goal=this.escape(usable) ?? a
      else this.exit=undefined
      const dx=this.delta(a.x,goal.x), dz=this.delta(a.z,goal.z)
      const distance=Math.hypot(dx,dz)
      const share=Math.min(1,travel/Math.max(1e-9,Math.hypot(distance,y-a.y)))
      const run=distance*share, depth=a.y+(y-a.y)*share
      const bearing=Math.atan2(dz,dx)
      let x=a.x, z=a.z, end=a.y
      // Over a shoal the bed can be in the way of every step down to its goal: then it goes on at the depth it is at.
      search: for (const to of depth<a.y ? [depth,a.y] : [depth]) for (const turn of [0,.4,-.4,.8,-.8,1.2,-1.2,1.5,-1.5]) {
        const step=run*Math.cos(turn)
        const q={x:a.x+Math.cos(bearing+turn)*step,z:a.z+Math.sin(bearing+turn)*step}
        if (!this.clearLine(a,q,a.y,to,usable)) continue
        if (!this.blocked(a,q,a.y,to,covered)) { x=q.x; z=q.z; end=to; break search }
      }
      // Turn before swimming back to the round, including across a seam.
      this.held=false
      if (heading) {
        const course=Math.atan2(a.z-z,x-a.x)
        const recover=distance<=run && Math.abs(angle(yaw-course))<1.45
        const target=recover || (x===a.x && z===a.z) ? yaw : course
        const off=angle(target-this.yaw)
        const lead=dt && target===yaw ? Math.max(-VEER,Math.min(VEER,angle(yaw-this.asked)/dt)) : 0
        // With no way on it must come round on the spot first, and takes that turn up faster than one in its stroke.
        const sway=SWAY*(1+2*Math.max(0,1-this.pace/.3))
        this.spin=easeTurn(this.spin,off,dt,lead,sway)
        const next=this.yaw+(target===yaw && turned(off,this.spin,dt,lead) ? off : this.spin*dt)
        const thrust=Math.max(0,Math.min(1,1.25*Math.cos(next-course)))
        x=a.x+(x-a.x)*thrust
        z=a.z+(z-a.z)*thrust
        if (thrust<1 && (!this.clearLine(a,{x,z},a.y,end,usable) ||
            this.blocked(a,{x,z},a.y,end,covered))) { x=a.x; z=a.z; end=a.y }
        this.held=Math.abs(angle(next-yaw))>1e-6
        heading.y=next
      }
      this.held ||= Math.hypot(this.delta(x,p.x),this.delta(z,p.z),end-y)>1e-6
      p.x=x; p.z=z
      if (p.y!==undefined) p.y=end
    } else {
      // Keep the scheduled heading while catching up. Only the unobstructed
      // route gets the extra motion of the lodge dive, never a detour.
      this.limitStep(a,p,travel+tunnelStep,level)
      if (dt && heading) this.spin=Math.max(-VEER,Math.min(VEER,angle(yaw-this.yaw)/dt))
    }
    this.asked=yaw
    this.held ||= this.cut
    this.last=t
    this.yaw=heading?.y ?? 0
    if (dt) this.pace=Math.hypot(this.delta(a.x,p.x),this.delta(a.z,p.z))/dt
    a.x=p.x; a.y=p.y ?? level; a.z=p.z
    return true
  }
}
