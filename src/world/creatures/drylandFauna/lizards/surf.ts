import type { Ground } from '../../worldFauna/sculpt'
import { outing } from './company'
import { outings, period, tagRound, within, type schedule } from './games'
import { along, lane, type Point, type Slide } from './grove'
import { world, type Site } from './habitat'
import { angleDiff, clamp, ease, sit, type Move } from './motion'
import { blendBlade, grounded, seatBlade, type Blade, type Harvest } from './paddles'

const pi=Math.PI
const span=(a:Point,b:Point)=>Math.hypot(b.u-a.u,b.v-a.v)
const seat=(p:Point,a:number)=>sit(p.u,p.v,a)
export const brakeSeconds=(stop:number,at:number)=>Math.min(.78,Math.max(0,stop-at)*.44)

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
export function descent(site:Site,slide:Slide,foot:Point,h:Ground,carve?:number) {
  const {length,uphill}=slide
  // The largest sweep is toward the middle of the clear strip.
  const lateral=(foot.v-slide.foot.v)*Math.cos(uphill)-(foot.u-slide.foot.u)*Math.sin(uphill)
  const width=carve??(lateral<0 ? -1 : 1)*Math.min(1.45,.062*length)
  // A companion may be following a parallel track on the opposite
  // side. Lean into the actual turn, regardless of the starting lane.
  const sign=Math.sign(width)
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

export type Handling={hold:number; ride:number; turn:number; grip:number; length:number; seated:number; board?:Blade}

export type Invitation={id:number;delay:number;carve:number;again:boolean}

const fallsAt=(id:number)=>4+id*1.35
export function ripenAt(id:number,t:number) {
  const elapsed=t-fallsAt(id)
  return elapsed< -4 ? elapsed+period : elapsed
}

/** Neighbours carve in parallel. With fewer boards the leader can
 * take wider turns. The slowest to join sometimes watches from the lip. */
export function surfParty(games:ReturnType<typeof schedule>,cycle:number,slide:Slide):Invitation[] {
  const {pack,seed}=games
  const party=outing(pack,seed,cycle,'surf',false)
  const wait=(seed+cycle)%2===0
  let start=0
  return party.map((id,i)=>{
    const a=pack[id], outside=lane(id,slide.reverse)
    if (i) start+=.19+.24*i+.28*a.patience
    const delay=wait && i===party.length-1 ? 4.85+1.25*a.patience : start
    // The two halves of the slope bow outwards. At the two smaller
    // turns a board comes only 9/16 of that distance towards its neighbour.
    const neighbour=party.some(j=>j!==id && Math.abs(lane(j,slide.reverse)-outside)<2)
    const room=neighbour ? (id<2 ? .45 : .53) : (id<2 ? 1.18 : .83)
    const carve=-Math.sign(outside)*Math.min(.042*slide.length,room)*(.76+.18*a.creativity+.16*a.boldness)
    // On a full slope they wait for each other at the foot. A smaller
    // party can fit another climb in before the games resume.
    return {id,delay,carve,again:party.length<4}
  })
}

/** The chases leave room for a second run on a good slope. Everyone
 * returns before bowling. Only the leaf's original fan ever draws it. */
export function leafOuting(site:Site,slide:Slide,games:ReturnType<typeof schedule>,h:Ground,
    invite:Invitation) {
  const {id,delay,carve}=invite
  const self=games.pack[id],size=self.coat.size
  const fan=slide.plants[id],yaw=Math.atan2(site.dz,site.dx)
  const {uphill,length}=slide,down=uphill+pi
  const foot=along(slide.foot,uphill,0,lane(id,slide.reverse))
  const path=descent(site,slide,foot,h,carve)
  if (!path) return
  const glideAt=path.at
  const pick=fallsAt(id)+4,leave=pick+2,end=outings*tagRound
  const harvest:Harvest={period,elapsed:0}
  // The board goes onto the sand beside the toes. Only then does the
  // animal step across onto it. Reverse those steps at the bottom.
  const beside=.174*fan.length+.086*size
  const onSide=(p:Point,a:number)=>seat(along(p,a,-.15*size,-beside),a)
  const plant=onSide(slide.harvest[id],fan.direction-yaw)
  const lip=onSide(along(foot,uphill,length),down)
  const base=seat(along(foot,uphill,0,beside),uphill)
  const finish=onSide(foot,down)
  const approach=span(plant,base)
  // The agreement covers the return to the foot as well, within the
  // room's forty second limit. Shorten the handling between runs, never
  // the downhill motion. Skip the repeat if the walk would be a sprint.
  const ascent=length/3.24+.82
  const twice=invite.again && delay+2*(path.duration+5)+ascent<39.6
    && (approach+length)/(30-leave-2)<2.9
    && (approach+Math.hypot(plant.u,plant.v))/(end-30-delay-39.6-4)<2.95
  const handle=twice ? 2.5 : 4
  const arrive=twice ? 30 : 42
  const lay=arrive+delay,launch=lay+handle
  const stop=launch+path.duration,back=stop+handle
  const repeat=twice ? back+ascent-lay : 0
  const home=back+repeat
  if (!(home<end-10) || home-lay>=39.75) return
  const climb=leave+(arrive-leave)*approach/(approach+length)
  const release=home+(end-home-2)*span(finish,plant)/(span(finish,plant)+Math.hypot(plant.u,plant.v))
  const upright=grounded(fan.landing.x,fan.landing.z,fan.direction,fan.length,h)
  upright.pitch=1.27+.12*self.patience
  upright.roll=0
  upright.y+=fan.length*.44*Math.sin(upright.pitch)
  function ripen(t:number) {
    harvest.elapsed=ripenAt(id,t)
    harvest.board=t>release+2 ? upright : undefined
    harvest.hidden=t>=pick && t<=release+2
  }
  // The decision is a time in this outing. Replaying it needs no history
  // of the leaf, the vehicle or how far the last frame happened to get.
  function sample(time:number,cycle:number,decision=Infinity,preview=false) {
    if (!preview) ripen(time)
    if (time>=end) return
    // Everyone starts home from the foot. A late arrival no longer
    // has the brake record, so the walk must not inherit its turn.
    if (time>=home) decision=Infinity
    // An interrupted first descent ends this rider's turn. Wait beside
    // the foot with the board until the others are ready to go home.
    const again=repeat>0 && time>=back && decision>=stop
    const t=time-(again ? repeat : 0)
    const interrupt=again ? Math.max(lay,decision-repeat) : decision
    const blocked=interrupt<launch
    const braking=interrupt>=launch && interrupt<stop
    const brake=braking ? brakeSeconds(stop,interrupt) : 0
    const halt=braking ? interrupt+brake : stop
    const walk=blocked ? Math.max(launch+1.4,2*interrupt-lay+.5) : halt+handle
    // Reverse a partly completed set down. On a moving leaf, dig one
    // edge in and integrate a linear fall in speed along the very same S.
    const dt=Math.max(0,t-interrupt)
    const clock=interrupt===lay ? lay : blocked ? Math.max(lay,t-(dt<.5 ? 2*dt*dt : 2*dt-.5)) : t
    const q=brake ? clamp(dt/brake) : 0
    const glide=glideAt((q ? interrupt+brake*q*(1-.5*q) : clock)-launch)
    glide.speed*=1-q
    // Keep the same edge down if braking spans an inflection in the S.
    if (q) {
      const side=glideAt(interrupt-launch).turn<0 ? -1 : 1
      glide.turn=(1-q)*glide.turn+side*.82*Math.sin(pi*q)
    }
    const scale=handle/4
    const ride=within(clock,launch-1.8*scale,halt+1.8*scale,1.24*scale)
    const lowering=1-ease((clock-lay)/(2*scale)),touch=1-ease((clock-lay-2*scale)/(.6*scale))
    const stay=blocked || t<launch
    const hold=(stay ? lowering : ease((t-walk+2*scale)/(2*scale)))*within(time,pick,release+2,2)
    const grip=(stay ? touch : ease((t-walk+2.6*scale)/(.6*scale)))*within(time,pick-.8,release+2.8,.6)
    let move:Move
    if (time>=home) {
      move=time<release+2 ? cross(finish,plant,time-home,release-home)
        : cross(plant,games.choice(cycle*7+outings).seats[id],time-release-2,end-release-2)
    } else if (again && t<lay) move=cross(finish,lip,time-back,ascent)
    else if (t<leave) move=cross(games.choice(cycle*7).seats[id],plant,t,pick)
    else if(t<climb) move=cross(plant,base,t-leave,climb-leave)
    else if(t<lay) {
      move=cross(base,lip,t-climb,arrive-climb)
      const watching=within(t,arrive,lay,.5)
      move.look=watching*Math.sign(-lane(id,slide.reverse))*.57
      move.tilt=.22*watching
    } else if(t>=walk && t<back) {
      move=cross(blocked ? lip : onSide(glide.point,glide.heading),finish,t-walk,back-walk)
    } else if(t<back) {
      const p=along(glide.point,glide.heading,-.15*size*(1-ride),-beside*(1-ride))
      move=seat(p,glide.heading+ride*(1.42-.19*glide.turn))
      move.speed=glide.speed
      move.hop=.086*Math.sin(pi*ride)
    } else move=seat(finish,down)
    move.look+=ride*self.curiosity*.3*Math.sin(1.54*t)
    move.tilt+=ride*self.creativity*.17*glide.turn
    // Honey settles onto the leaf for the last few feet, then gets up
    // to lift it with both hands. A stop for a driver has its own pose.
    const seated=id===0 && !blocked && !braking ? ride*within(t,stop-1.35,stop+1.25*scale,.68) : 0
    const turn=glide.turn*(.52+.36*self.boldness+.39*self.creativity)*(1-.74*seated)
    move.heading-=seated*.96
    const handling:Handling={hold,ride,turn,grip,length:fan.length,seated}
    return {move,handling,bearing:yaw+glide.heading,carried:time>=pick && time<=release+2,
      onSlope:t>=lay && t<=walk,planting:ease((time-release-.48)/1.52)}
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
      trip.handling.board=trip.planting ? upright : board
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
    if (trip.planting) harvest.board=blendBlade(harvest.board,upright,trip.planting)
    trip.handling.board=harvest.board
    return harvest.board
  }
  return {id,fan,harvest,ripen,sample,place,pick,climb,lay,launch,stop,back,repeat,home,release,plant,base,lip,foot,uphill,sweep:path.sweep}
}
