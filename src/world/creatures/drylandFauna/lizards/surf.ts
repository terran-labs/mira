import type { Ground } from '../../worldFauna/sculpt'
import { outings, period, tagRound, within, type schedule } from './games'
import { along, lane, type Point, type Slide } from './grove'
import { world, type Site } from './habitat'
import { angleDiff, clamp, ease, sit, type Move } from './motion'
import { blendBlade, grounded, seatBlade, type Blade, type Harvest } from './paddles'

const pi=Math.PI
const span=(a:Point,b:Point)=>Math.hypot(b.u-a.u,b.v-a.v)
const seat=(p:Point,a:number)=>sit(p.u,p.v,a)

/** Walk with a short push off and run down. A long crossing shouldn't
 * spend half its time shuffling, then cover the middle at a sprint. */
function cross(a:Move,b:Move,t:number,duration:number) {
  const d=span(a,b), ramp=Math.min(1,duration*.35)
  const time=clamp(t/duration)*duration
  const k=Math.min(time,duration-time)/ramp
  const f=(k>=1 ? time-ramp*.5 : time<duration*.5 ? .5*ramp*k*k : duration-ramp-.5*ramp*k*k)/(duration-ramp)
  const angle=Math.atan2(b.v-a.v,b.u-a.u)
  const heading=a.heading+angleDiff(angle-a.heading)*ease(time/ramp)
    +angleDiff(b.heading-angle)*ease((time-duration+ramp)/ramp)
  const move=sit(a.u+f*(b.u-a.u),a.v+f*(b.v-a.v),heading)
  move.speed=d*clamp(k)/(duration-ramp)
  return move
}

/** Integrate the fall of the sand along the actual S, once. Between
 * samples the board has constant acceleration, so seeking to a room
 * time takes one lookup and never depends on previous frames. */
export function descent(site:Site,slide:Slide,foot:Point,h:Ground) {
  const {length,uphill}=slide
  // The largest sweep is toward the middle of the clear strip.
  const lateral=(foot.v-slide.foot.v)*Math.cos(uphill)-(foot.u-slide.foot.u)*Math.sin(uphill)
  const sign=lateral<0 ? -1 : 1
  const width=sign*Math.min(1.45,.062*length)
  function trace(f:number) {
    const a=pi*f
    const side=width*Math.sin(3*a)*Math.sin(a)
    const slope=width*pi*(2*Math.sin(4*a)-Math.sin(2*a))/length
    const turn=sign*(Math.cos(4*a)-.25*Math.cos(2*a))
    const point=along(foot,uphill,length*(1-f),side)
    return {point,heading:uphill+pi-Math.atan(slope),turn}
  }
  const n=Math.ceil(length*4)
  const times=[0], speeds=[0], distances=[0]
  const start=trace(0).point
  let prev=world(site,start.u,start.v)
  let height=h(prev.x,prev.z)
  // The preflight check sweeps the actual bends, including both ends.
  const sweep=[{...start,y:height,time:0}]
  for(let i=1;i<=n;i++) {
    const {point}=trace(i/n), p=world(site,point.u,point.v)
    const y=h(p.x,p.z), drop=height-y
    const ds=Math.hypot(p.x-prev.x,p.z-prev.z,drop)
    const v=speeds[i-1]
    // A small push to launch, then gravity less the sand dragged along
    // the edge. Let the heel dig in over the last few metres.
    const energy=v*v+19.62*(drop-.033*ds)-.48*v*v*ds+(i===1 ? 1 : 0)
    if (!(energy>0)) return
    const next=Math.min(3.25,Math.sqrt(energy),Math.sqrt(3.2*length*(1-i/n)))
    distances.push(ds)
    speeds.push(next)
    times.push(times[i-1]+2*ds/(v+next))
    sweep.push({...point,y,time:times[i]})
    prev=p
    height=y
  }
  function at(t:number) {
    let a=0,b=n
    while(b>a+1) {
      const i=(a+b)>>1
      if(times[i]<t) a=i
      else b=i
    }
    const dt=times[b]-times[a], f=clamp((t-times[a])/dt)
    const speed=speeds[a]+f*(speeds[b]-speeds[a])
    const s=.5*f*dt*(speeds[a]+speed)/distances[b]
    const {point,heading,turn}=trace((a+s)/n)
    return {point,heading,speed,turn:turn*clamp(speed/2)}
  }
  return {at,duration:times[n],sweep}
}

export type Handling={hold:number; ride:number; turn:number; grip:number; length:number; board?:Blade}

/** Rust slips away during the chases. The court has all its players
 * back before bowling. The plant owns the board even in the air. */
export function leafOuting(site:Site,slide:Slide,games:ReturnType<typeof schedule>,h:Ground) {
  const id=2, size=games.pack[id].coat.size
  const fan=slide.plants[id], yaw=Math.atan2(site.dz,site.dx)
  const {uphill,length}=slide, down=uphill+pi
  const foot=along(slide.foot,uphill,0,lane(id,slide.reverse))
  const path=descent(site,slide,foot,h)
  if (!path) return
  const glideAt=path.at
  const land=7, pick=11, leave=13, lay=42, launch=46
  const stop=launch+path.duration, back=stop+4, end=outings*tagRound
  if (!(back<end-10)) return
  const harvest:Harvest={period,elapsed:0}
  // The board goes onto the sand beside the toes. Only then does the
  // animal step across onto it. Reverse those steps at the bottom.
  const beside=.174*fan.length+.086*size
  const onSide=(p:Point,a:number)=>seat(along(p,a,-.15*size,-beside),a)
  const plant=onSide(slide.harvest[id],fan.direction-yaw)
  const lip=onSide(along(foot,uphill,length),down)
  const base=seat(along(foot,uphill,0,beside),uphill)
  const finish=onSide(foot,down)
  const climb=leave+(lay-leave)*span(plant,base)/(span(plant,base)+length)
  const release=back+(end-back-2)*span(finish,plant)/(span(finish,plant)+Math.hypot(plant.u,plant.v))
  function ripen(t:number) {
    harvest.elapsed=t-land
    if (harvest.elapsed< -4) harvest.elapsed+=period
    harvest.board=undefined
    harvest.hidden=t>=pick && t<=release+2
  }
  // The decision is a time in this outing. Replaying it needs no history
  // of the leaf, the vehicle or how far the last frame happened to get.
  function sample(t:number,cycle:number,interrupt=Infinity) {
    ripen(t)
    if (t>=end) return
    // Everyone starts home from the foot. A late arrival no longer
    // has the brake record, so the walk must not inherit its turn.
    if (t>=back) interrupt=Infinity
    const blocked=interrupt<launch
    const braking=interrupt>=launch && interrupt<stop
    const brake=braking ? Math.min(.78,(stop-interrupt)*.44) : 0
    const halt=braking ? interrupt+brake : stop
    const walk=blocked ? Math.max(launch+1.4,2*interrupt-lay+.5) : halt+4
    // Reverse a partly completed set down. On a moving leaf, dig one
    // edge in and integrate a linear fall in speed along the very same S.
    const dt=Math.max(0,t-interrupt)
    const clock=interrupt===lay ? lay : blocked ? Math.max(lay,t-(dt<.5 ? 2*dt*dt : 2*dt-.5)) : t
    const q=brake ? clamp(dt/brake) : 0
    const glide=glideAt((q ? interrupt+brake*q*(1-.5*q) : clock)-launch)
    glide.speed*=1-q
    glide.turn=(1-q)*glide.turn+(glide.turn<0 ? -1 : 1)*.82*Math.sin(pi*q)
    const ride=within(clock,launch-1.8,halt+1.8,1.24)
    const hold=blocked && t>=lay ? 1-ease((clock-lay)/2)-ease((t-release)/2)
      : within(t,pick,lay+2,2)+within(t,walk-2,release+2,2)
    const grip=blocked && t>=lay ? 1-ease((clock-lay-2)/.6)-ease((t-release-2.2)/.6)
      : within(t,pick-.8,lay+2.6,.6)+within(t,walk-2.6,release+2.8,.6)
    let move:Move
    if (t<leave) move=cross(games.choice(cycle*7).seats[id],plant,t,pick)
    else if(t<climb) move=cross(plant,base,t-leave,climb-leave)
    else if(t<lay) move=cross(base,lip,t-climb,lay-climb)
    else if(t>=walk && t<back) {
      move=cross(blocked ? lip : onSide(glide.point,glide.heading),finish,t-walk,back-walk)
    } else if(t<back) {
      const p=along(glide.point,glide.heading,-.15*size*(1-ride),-beside*(1-ride))
      move=seat(p,glide.heading+ride*(1.42-.19*glide.turn))
      move.speed=glide.speed
      move.hop=.086*Math.sin(pi*ride)
    } else if(t<release+2) move=cross(finish,plant,t-back,release-back)
    else move=cross(plant,games.choice(cycle*7+outings).seats[id],t-release-2,end-release-2)
    const handling:Handling={hold,ride,turn:glide.turn,grip,length:fan.length}
    return {move,handling,bearing:yaw+glide.heading,carried:harvest.hidden,onSlope:t>=lay && t<=walk}
  }

  function place(trip:NonNullable<ReturnType<typeof sample>>,drawn:Ground) {
    const {hold,ride,turn}=trip.handling
    if (!trip.carried && !trip.handling.grip) return
    const {u,v,heading}=trip.move
    const {x,z}=world(site,u,v)
    const a=yaw+heading, angle=ride ? trip.bearing : a
    const reach=1-ride, c=Math.cos(angle),s=Math.sin(angle)
    const board=grounded(x+reach*(c*.15*size-s*beside),z+reach*(s*.15*size+c*beside),angle,fan.length,drawn)
    if (!trip.carried) {
      trip.handling.board=board
      return
    }
    harvest.hidden=false
    board.roll+=turn*.066
    if (trip.onSlope && hold<.54) seatBlade(board,fan.length,drawn)
    if (hold) {
      const step=grounded(x,z,a,.6,drawn)
      // The rig seats this on the crown once the shoulders are posed.
      // Keep the same path when the rig is out of sight.
      const side=beside*(1-ease((hold-.42)/.46))
      const raised={x:x+.08*size*c-side*s,z:z+.08*size*s+side*c,y:step.y+.42*size,
        bearing:a,pitch:step.pitch,roll:step.roll}
      harvest.board=blendBlade(board,raised,ease(hold/.54))
    } else harvest.board=board
    trip.handling.board=harvest.board
    return harvest.board
  }
  return {id,fan,harvest,ripen,sample,place,climb,lay,launch,stop,back,release,plant,base,lip,foot,uphill,sweep:path.sweep}
}
