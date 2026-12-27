import { CREATURE_SOUND_CLATTER, CREATURE_SOUND_GIGGLE } from '../../../creatureSounds'
import { hash2 } from '../../../terrain/noise'
import { bowling } from './bowling'
import { boardAt, boardPlayer, gridSeconds, matchbook, turnSeconds } from './board'
import { outing, residents, sunning, type Activity } from './company'
import { shoulders, type Site } from './habitat'
import { angleDiff, clamp, ease, lap, sit, track, walk, type Move } from './motion'

export const chaseSeconds=11, tagRound=22, outings=4
const transfer=4
export const courtStart=outings*tagRound+transfer, tossStart=courtStart+10+transfer
export const gridStart=tossStart+12+transfer, restStart=gridStart+gridSeconds
export const period=restStart+transfer

export function toss(t:number,side:number,miss=0) {
  const f=clamp(t/1.05)
  const slide=ease((t-1.05)/.45)
  const drop=miss ? .139*ease((t-1.18)*5) : .18*ease((t-1.05)*7)
  return { f, u:side*(1.99-3.47*f+.27*slide*Math.abs(miss)), v:2+miss*(.21*f+.25*slide),
    height:.12+.14*f+4*1.3*f*(1-f)-drop }
}

export function schedule(seed:number,site?:Site) {
  const pack=residents(seed,site?.shore)
  const shelves=site?.shelves ?? shoulders
  const shore=site?.shore ?? true
  const activities:Activity[]=['run','run','run','run','bowling','toss','grid']
  function plan(slot:number) {
    const activity=activities[(slot%activities.length+activities.length)%activities.length]
    const cast=outing(pack,seed,slot,activity,shore)
    const reverse=!!(hash2(slot,46,seed)&1)
    // A solitary crossing is more likely for a water lover. Some
    // invitations go unanswered, leaving the runner the whole pool.
    if (activity==='run' && hash2(slot,38,seed)%5===0) cast.length=1
    const curious=outing(pack,seed,slot,'visit',shore)
    const seats=sunning(pack,seed,slot).map(({rock,offset,mate})=>{
      const {u,v}=shelves[rock]
      const heading=mate<0 ? Math.atan2(-v,-u) : Math.atan2(-.77*Math.sign(v),-offset)
      return sit(u+offset,v,heading)
    })
    return {cast,curious,seats,activity,reverse}
  }
  // One current choice and its neighbours suffice, even for a seek or
  // a late arrival. No draw depends on the number of frames played.
  const cache=new Map<number,ReturnType<typeof plan>>()
  function choice(slot:number) {
    let p=cache.get(slot)
    if (!p) {
      if (cache.size>=5) cache.delete(cache.keys().next().value!)
      cache.set(slot,p=plan(slot))
    }
    return p
  }
  return { seed,pack,choice,roll:bowling(seed),books:Array.from({length:8},(_,i)=>matchbook(seed+i*177)) }
}
type Schedule=ReturnType<typeof schedule>

// One wide run, with a softer far turn. Keep both ends clear of the
// board. Integrate the ramp so a foot leaves and lands at zero speed.
export function pace(elapsed:number) {
  const t=clamp(elapsed/chaseSeconds)*chaseSeconds
  const ramp=1.2, span=chaseSeconds-ramp
  const end=Math.min(t,chaseSeconds-t)
  const x=clamp(end/ramp)
  const along=end>=ramp ? end-ramp/2 : ramp*x*x*x*(1-x/2)
  const f=t<chaseSeconds/2 ? along/span : 1-along/span
  const a=2*Math.PI*f, length=lap-9
  return {distance:4.5+length*(f+.23*Math.sin(a)/(2*Math.PI)),
    speed:length*(1+.23*Math.cos(a))*ease(x)/span}
}

function race(time:number,rank:number,creativity:number,reverse:boolean) {
  const {distance:along,speed}=pace(time)
  const distance=reverse ? lap-along : along, sign=reverse ? -1 : 1
  const point=track(distance), ahead=track(distance+sign*.18), behind=track(distance-sign*.18)
  const heading=Math.atan2(ahead.v-behind.v,ahead.u-behind.u)
  const side=(rank===1 ? -.32 : rank===2 ? .44 : .06)+creativity*.12*Math.sin(.75*distance)
  const m=sit(point.u-Math.sin(heading)*side,point.v+Math.cos(heading)*side,heading)
  const next=track(distance+sign*.88)
  const turn=angleDiff(Math.atan2(next.v-point.v,next.u-point.u)-heading)
  m.lean=.29*Math.tanh(3*turn)*clamp(speed/3)
  m.speed=speed
  return m
}

/** Sunning from its first second to its last. Every walk starts and ends in the plain seat, so ease in and out of it. */
function bask(seat:Move,t:number,i:number,from=-Infinity,to=Infinity) {
  const k=within(t,from,to,.6)
  return {...seat,tilt:k*.12*Math.sin(t*1.4+i),look:k*.38*Math.sin(t*.9+i*2),nod:k*.27*Math.sin(t*2.3+i)}
}
/** 1 between two moments, 0 outside, with `soft` seconds to rise and to fall. */
export const within=(t:number,from:number,to:number,soft:number)=>ease(Math.min(t-from,to-t)/soft)

function run(s:Schedule,slot:number,leg:number,i:number) {
  const {cast,seats,reverse}=s.choice(slot)
  const rank=cast.indexOf(i),a=seats[i],b=s.choice(slot+1).seats[i],self=s.pack[i]
  if (rank<0) {
    const start=6+6*self.patience
    return leg<start ? bask(a,leg,i,0,start) : walk(a,b,leg-start,7)
  }
  const start=4.35+rank*.91, time=leg-start
  const m=race(time,rank,self.creativity,reverse)
  return time<0 ? walk(a,m,leg,start) : time>chaseSeconds
    ? walk(m,b,time-chaseSeconds,tagRound-start-chaseSeconds) : m
}

function bowlPlayer(time:number,player:number) {
  const line=sit(-1.93,-2,0),seat=sit(-.74,-1.04,-.77)
  const m=player ? walk(seat,line,time-3.45,2.22) : walk(line,seat,time-3.12,2.35)
  const pass=Math.sin(Math.PI*clamp((time-3.45)/2))
  m.v+=pass*(player ? -.54 : .54)
  if (player===Math.floor(time/5)) {
    const wind=Math.sin(Math.PI*clamp((time%5-.65)/.6))
    m.u-=wind*.16
    m.nod=wind
    m.tilt=-wind*.24
  } else m.look=.26*Math.sin(time*2)*within(time%5,0,5,.4)
  return m
}

function thrower(time:number,player:number) {
  const side=player ? 1 : -1
  const m=sit(2.37*side,2,player ? Math.PI : 0)
  const flight=time%3
  if (Math.floor(time/3)%2===player) {
    const wind=Math.sin(Math.PI*clamp(flight/.75))
    m.u+=side*.16*wind
    m.tilt=side*.16*wind
    m.nod=-wind
  } else m.nod=Math.sin(clamp((flight-.75)/1.05)*Math.PI)
  return m
}

export function play(s:Schedule,seconds:number) {
  const cycle=Math.floor(seconds/period),t=seconds-cycle*period
  const book=s.books[cycle&7],leg=t%tagRound
  const slot=cycle*7+(t<outings*tagRound ? Math.floor(t/tagRound) : t<courtStart+10 ? 4 : t<tossStart+12 ? 5 : 6)
  const {cast,curious,seats,activity}=s.choice(slot)
  const game=t<outings*tagRound ? leg>=4.35 && leg<4.35+chaseSeconds ? 'chase' : 'bask'
    : t>=courtStart && t<courtStart+10 ? 'bowling' : t>=tossStart && t<tossStart+12 ? 'toss'
    : t>=gridStart && t<restStart ? 'grid' : 'bask'
  const bowl=(t-courtStart)%5, flight=(t-tossStart)%3, side=Math.floor((t-tossStart)/3)%2 ? 1 : -1
  const tossIndex=Math.floor((t-tossStart)/3)
  const luck=hash2(cycle,s.seed,1389)
  const miss=tossIndex===(luck&3) ? (luck&4 ? 1 : -1) : 0
  const rollTime=clamp((bowl-1.22)/2)*2
  const pins=s.roll(cycle,t>=courtStart+5,game==='bowling' ? rollTime : -1)
  const board=boardAt(book,t-gridStart)
  const joy=game==='bowling' ? pins[0].hit>=0 && bowl>=1.96 && bowl<3.08
    : game==='toss' ? !miss && flight>1.81 && flight<2.6
    : game==='grid' ? board.done && !!book.result && board.active===book.turns.length
    : activity==='run' && leg>17.3 && leg<18.2
  // The cheer rises and dies down inside those moments. The sound needs only to know that there is one.
  const cheer=!joy ? 0 : game==='bowling' ? within(bowl,Math.max(1.96,1.22+pins[0].hit),3.08,.25)
    : game==='toss' ? within(flight,1.81,2.6,.25) : game==='grid' ? within(board.step,0,turnSeconds,.25)
    : within(leg,17.3,18.2,.25)
  const sound=game==='bowling' && pins[0].hit>=0 && rollTime-pins[0].hit<.18 ? CREATURE_SOUND_CLATTER
    : joy ? CREATURE_SOUND_GIGGLE : 0

  function playerAt(i:number,which:number,at:number) {
    const choice=s.choice(which),rank=choice.cast.indexOf(i)
    // Whoever sits out the board game is off on an outing of its own.
    if (rank<0) return choice.activity==='grid' ? choice.seats[i] : bask(choice.seats[i],at,i)
    if (choice.activity==='bowling') return bowlPlayer(at-courtStart,rank)
    if (choice.activity==='toss') return thrower(at-tossStart,rank)
    return boardPlayer(book,at-gridStart,rank,s.pack[i].coat.size)
  }
  const moves=s.pack.map(({id:i})=>{
    let m:Move
    if (activity==='run') m=run(s,slot,leg,i)
    else if (t>=restStart) m=walk(playerAt(i,slot,restStart),s.choice(slot+1).seats[i],t-restStart,transfer)
    else {
      const begin=activity==='bowling' ? courtStart : activity==='toss' ? tossStart : gridStart
      if (t<begin) {
        const a=begin===courtStart ? seats[i] : playerAt(i,slot-1,begin-transfer)
        m=walk(a,playerAt(i,slot,begin),t-begin+transfer,transfer)
      } else if (activity==='grid' && !cast.includes(i)) {
        // The rest have their own outing while the two play.
        const other=s.choice(slot+1).seats[i], clock=t-begin
        m=clock<8 ? walk(seats[i],other,clock,8) : clock<gridSeconds-8
          ? bask(other,clock,i,8,gridSeconds-8) : walk(other,seats[i],clock-gridSeconds+8,8)
      } else m=playerAt(i,slot,t)
    }
    // Seats are cached. Never let a visitor, a strike or a step aside
    // change the next sampling of this plan.
    const result={...m}
    if (cheer && cast.includes(i)) {
      result.joy=cheer
      result.nod+=(.4+.38*Math.cos(t*12+i)-result.nod)*cheer
    }
    return result
  })
  return { game,t,cycle,moves,cast,curious,runner:cast[0],leg,slot,miss,pins,bowl,flight,side,book,...board,joy,sound }
}
export type Match=ReturnType<typeof play>
