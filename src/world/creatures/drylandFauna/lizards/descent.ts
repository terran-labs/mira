import type { Ground } from '../../worldFauna/sculpt'
import type { Resident } from './company'
import type { Point, Slide } from './grove'
import { world, type Site } from './habitat'
import { clamp } from './motion'

const pi=Math.PI

export function along(p:Point, a:number, distance:number, side=0):Point {
  return { u:p.u+distance*Math.cos(a)-side*Math.sin(a), v:p.v+distance*Math.sin(a)+side*Math.cos(a) }
}

// Neighbours travel in the same order as their leaves on the way out.
export function lane(id:number,reverse:boolean) {
  return (id%2 ? 1 : -1)*(id<2 ? .86 : 2.59)*(reverse ? -1 : 1)
}

export function bend(a:Resident,slide:Slide,neighbour:boolean) {
  const outside=lane(a.id,slide.reverse)
  const room=neighbour ? (a.id<2 ? .45 : .53) : (a.id<2 ? 1.18 : .83)
  return -Math.sign(outside)*Math.min(.042*slide.length,room)*(.76+.18*a.creativity+.16*a.boldness)
}

function curve(slide:Slide,foot:Point,width:number) {
  const {uphill,length}=slide
  const sign=Math.sign(width)
  return function trace(f:number) {
    const a=pi*f
    const side=width*Math.sin(3*a)*Math.sin(a)
    const slope=width*pi*(2*Math.sin(4*a)-Math.sin(2*a))/length
    const turn=sign*(Math.cos(4*a)-.25*Math.cos(2*a))
    const point=along(foot,uphill,length*(1-f),side)
    return {point,heading:uphill+pi-Math.atan(slope),turn}
  }
}

// A straight survey misses hollows between its probes. Test the two
// turns each resident uses, building the timetable only on an outing.
export function canRide(site:Site,slide:Slide,a:Resident,h:Ground) {
  const foot=along(slide.foot,slide.uphill,0,lane(a.id,slide.reverse))
  const wide=bend(a,slide,false), narrow=bend(a,slide,true)
  return traverse(site,slide,foot,h,wide) && (wide===narrow || traverse(site,slide,foot,h,narrow))
}

type Knot=Point & {y:number;time:number;speed:number;distance:number}

function traverse(site:Site,slide:Slide,foot:Point,h:Ground,width:number,sweep?:Knot[]) {
  const trace=curve(slide,foot,width), {length}=slide
  const n=Math.ceil(length*4)
  const start=trace(0).point
  let prev=world(site,start.u,start.v)
  let height=h(prev.x,prev.z), v=0, time=0
  sweep?.push({...start,y:height,time,speed:0,distance:0})
  for(let i=1;i<=n;i++) {
    const {point}=trace(i/n), p=world(site,point.u,point.v)
    const y=h(p.x,p.z), drop=height-y
    const ds=Math.hypot(p.x-prev.x,p.z-prev.z,drop)
    // A small push to launch, then gravity less the sand dragged along
    // the edge. Let the heel dig in over the last few metres.
    const energy=v*v+19.62*(drop-.033*ds)-.48*v*v*ds+(i===1 ? 1 : 0)
    if (!(energy>0)) return false
    const next=Math.min(3.25,Math.sqrt(energy),Math.sqrt(3.2*length*(1-i/n)))
    time+=2*ds/(v+next)
    sweep?.push({...point,y,time,speed:next,distance:ds})
    v=next
    prev=p
    height=y
  }
  return true
}

/** Integrate the fall of the sand along the actual S, once. Between
 * samples the board has constant acceleration, so seeking to a room
 * time takes one lookup and never depends on previous frames. */
export function descent(site:Site,slide:Slide,foot:Point,h:Ground,carve?:number) {
  const {length,uphill}=slide
  // The largest sweep is toward the middle of the clear strip.
  const lateral=(foot.v-slide.foot.v)*Math.cos(uphill)-(foot.u-slide.foot.u)*Math.sin(uphill)
  const width=carve??(lateral<0 ? -1 : 1)*Math.min(1.45,.062*length)
  // A companion may be following a parallel track on the opposite
  // side. Lean into the actual turn, regardless of the starting lane.
  const sweep:Knot[]=[]
  if (!traverse(site,slide,foot,h,width,sweep)) return
  const n=sweep.length-1, trace=curve(slide,foot,width)
  function at(t:number) {
    let a=0,b=n
    while(b>a+1) {
      const i=(a+b)>>1
      if(sweep[i].time<t) a=i
      else b=i
    }
    const dt=sweep[b].time-sweep[a].time, f=clamp((t-sweep[a].time)/dt)
    const speed=sweep[a].speed+f*(sweep[b].speed-sweep[a].speed)
    const s=.5*f*dt*(sweep[a].speed+speed)/sweep[b].distance
    const {point,heading,turn}=trace((a+s)/n)
    return {point,heading,speed,turn:turn*clamp(speed/2)}
  }
  return {at,duration:sweep[n].time,sweep}
}
