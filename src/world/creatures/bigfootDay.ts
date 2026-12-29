import { wrapDelta } from '../../../shared/wrap'
import type { WorldPerson } from '../people'
import type { BigfootTrail } from './bigfootTrail'
import type { BigfootHomeSite } from './bigfootHomeSite'
import { shelfPosition } from './bigfootHomeWalk'
import { turnOnSpot, type CreatureLeg } from './plan'
import { knocks, echoDelay } from './redwoodKnocks'
import { walkPose, settlePose, type CreaturePose } from './pose'

type Pair = readonly [CreatureLeg,CreatureLeg]
type Bearing = {x:number; z:number; dx:number; dz:number}
const mod = (x:number,n:number) => ((x%n)+n)%n
const span = (l:CreatureLeg) => l.pre+l.move+l.post
const face = (l:CreatureLeg,i=0) => ({ x:l.path.x[i],z:l.path.z[i],dx:l.path.hx[i],dz:l.path.hz[i] })
const last = (l:CreatureLeg) => face(l,l.path.n-1)
const before = (l:CreatureLeg) => l.turn ? span(l.turn)+.1 : 0

/** One incoming find and three places. The hand exchanges with the oldest
 * place. Twelve exchanges bring every object and the hand back to the start. */
export function shelfAfter(number:number) {
  const places = [0,1,2,3]
  for(let i=0;i<mod(number,12);i++) {
    const n=i%3, was=places[n]
    places[n]=places[3]
    places[3]=was
  }
  return places
}

export function prepareHomeDay(trail:BigfootTrail, home:BigfootHomeSite, size:number) {
  if (!trail.redwoods) return
  const h=home.hollow, log=home.log, rest=trail.group.stops[0]
  const door = h && shelfPosition(h)
  // Commit only the two chosen walks, after all placement trials.
  function stop(p:Bearing, walk?:Pair):Pair|undefined {
    if (!walk) return
    const to = trail.group.stops.push({...p,activity:'rest'})-1
    return [{...walk[0],to},walk[1]]
  }
  const shelf = door && stop(door,home.shelfWalk)
  const bank = {...home.stand,dx:log.dx,dz:log.dz}
  const beside = Math.hypot(bank.x-rest.x,bank.z-rest.z)<.05
  const wood = stop(bank,home.logWalk)
  return new HomeDay(trail,home,size,door,shelf,bank,wood,beside)
}

type Window = { start:number; duration:number; shelf:number; log:number; steps:CreatureLeg[]; order:number }
const absent = Infinity

/** The long outings and the link keep the original timetable. Some of
 * the short fern patrols now go to the shelf and back instead. All walks
 * start and return on the feet and bearing the previous outing left. */
export class HomeDay {
  windows:Window[]=[]
  private first?:CreatureLeg
  readonly echo:number
  private lastContact=-Infinity
  // The audio bank is prepared in slices after entering the valley.
  onStrike?: (pattern:number,hit:number,delay:number)=>void
  waitingForKnocks = false
  private quietVisit = -Infinity
  private lastWindow = NaN
  private blocked = false
  private runs: {start:number;duration:number;steps:CreatureLeg[];home?:Window; pivot?:CreatureLeg}[]=[]
  private pivot?:CreatureLeg
  private into=0
  private missed?:number
  private retry=false
  private clock = NaN
  private horn = false
  private reply = -Infinity
  private cooldown = -Infinity
  private saved=0
  waiting=false
  private arrivals=0
  number=0
  places=shelfAfter(0)
  atShelf=-Infinity
  atLog=-Infinity
  atHome=false
  knock=-Infinity
  pattern=0
  constructor(private trail:BigfootTrail, readonly site:BigfootHomeSite,private size:number,
    private door:Bearing|undefined, private shelf:Pair|undefined,private bank:Bearing,
    private wood:Pair|undefined,private beside:boolean) {
    this.echo=echoDelay(site.log,trail.world.ground)
    this.sync()
  }

  private round(from:CreatureLeg,includeShelf:boolean,includeLog=true):Window {
    const {member}=this.trail
    let bearing=last(from), duration=0, shelf=absent, log=absent
    const steps:CreatureLeg[]=[]
    const step=(l:CreatureLeg)=>{
      steps.push({...l,start:duration})
      duration+=span(l)
      bearing=last(l)
    }
    const turn=(toward:Bearing)=>{
      const leg=turnOnSpot(member.spec,bearing.x,bearing.z,bearing.dx,bearing.dz,toward.dx,toward.dz,0)
      if(leg) step(leg)
    }
    const walk=(leg:CreatureLeg)=>{turn(face(leg));step(leg)}
    if (includeShelf && this.shelf && this.door) {
      walk(this.shelf[0])
      turn(this.door)
      shelf=duration
      duration+=15
      walk(this.shelf[1])
    }
    if (includeLog && (this.beside || this.wood)) {
      if (this.wood) walk(this.wood[0])
      turn(this.bank)
      log=duration
      duration+=17
      if (this.wood) walk(this.wood[1])
    }
    turn(last(from))
    return {start:0,duration,shelf,log,steps,order:0}
  }

  sync() {
    const {member:{legs},group}=this.trail
    if (this.first===legs[0]) return
    this.first=legs[0]
    this.lastWindow=NaN
    this.windows=[]
    this.runs=[]
    this.arrivals=0
    const original=legs.splice(0)
    // Keep at least one ordinary patrol between long visits. The rest
    // that precedes each departure gives him time to notice a parked car.
    let patrols=0
    for(let i=0;i<original.length;i+=2) {
      const out=original[i], returned=original[i+1]
      const prev=original[mod(i-1,original.length)]
      const next=original[(i+2)%original.length]
      const start=mod(out.start-before(out),group.cycle)
      const end=returned.start+span(returned)
      const patrol=group.stops[out.to].activity==='rest' && original.length>2
      const replace=patrol && i>0 && (patrols++%2===0)
      const from=replace ? prev : returned
      const base=from.start+span(from)
      const room=mod(next.start-base,group.cycle)-9
      const beforePatrol=group.stops[next.to].activity==='rest' && original.length>2
      let visit=room>16 && (replace || !beforePatrol && !patrol && room>72)
        ? this.round(from,true) : undefined
      // A long walk to the bank must not evict every trip to the shelf.
      if(visit && visit.duration>room && this.shelf) visit=this.round(from,true,false)
      if(visit && visit.duration>room) visit=this.round(from,false)
      const use=visit && visit.steps.length && visit.duration<=room
      if (!replace || !use) {
        legs.push(out,returned)
        // Even when he waits out an outing, he must finish it facing the
        // same way as a returning walker, ready for the next departure.
        const a=last(prev), b=last(returned)
        const pivot=turnOnSpot(this.trail.member.spec,a.x,a.z,a.dx,a.dz,b.dx,b.dz,0)
        this.runs.push({start,duration:mod(end-start,group.cycle),steps:[out,returned],pivot})
      }
      if(!use || !visit) continue
      visit.start=mod(base+Math.min(28,(room-visit.duration)*.48)+2,group.cycle)
      this.windows.push(visit)
      this.runs.push({...visit,home:visit})
      for(const step of visit.steps) legs.push({...step,start:mod(visit.start+step.start,group.cycle)})
      const a=last(from), b=face(next)
      next.turn=turnOnSpot(this.trail.member.spec,a.x,a.z,a.dx,a.dz,b.dx,b.dz,from.to)
      if(next.turn) next.turn.start=mod(next.start-before(next),group.cycle)
    }
    this.windows.sort((a,b)=>a.start-b.start)
    for(const w of this.windows) {
      w.order=this.arrivals
      if(Number.isFinite(w.shelf)) this.arrivals++
    }
  }

  hear(at:{x:number;y:number;z:number}) {
    const l=this.site.log
    if(this.atHome && Math.hypot(wrapDelta(l.x,at.x,this.size),at.y-l.y,wrapDelta(l.z,at.z,this.size))<=25)
      this.horn=true
  }

  private parked(legs:readonly CreatureLeg[],cars:readonly WorldPerson[]) {
    const { member,world }=this.trail
    for(const v of cars) {
      if(Math.hypot(v.vx??0,v.vz??0)>.5) continue
      const r=(v.hull??v.radius??2)+member.spec.species.radius+.15
      for(const {path,still} of legs) {
        if(still) continue
        const vx=path.x[0]+wrapDelta(path.x[0],v.x,this.size), vz=path.z[0]+wrapDelta(path.z[0],v.z,this.size)
        if(Math.abs(path.x[0]-vx)>path.length+r || Math.abs(path.z[0]-vz)>path.length+r) continue
        const stride=Math.max(1,Math.floor(.2/path.ds))
        for(let i=0;i<path.n;i+=stride) {
          const x=path.x[i], z=path.z[i]
          if((x-vx)**2+(z-vz)**2<r*r && Math.abs(world.ground(x,z)-v.y)<3.5) return true
        }
      }
    }
    return false
  }
  /** Check a whole round before leaving. If blocked, wait on the same
   * feet until its return. Do not make the decision afresh mid-stride. */
  travel(t:number,cars:readonly WorldPerson[]) {
    this.sync()
    const {phase,cycle}=this.trail.group
    const now=t+phase, clock=mod(now,cycle)
    if(t<this.clock) {
      this.missed=undefined
      this.lastWindow=NaN
      this.cooldown=this.reply=-Infinity
    }
    this.clock=t
    this.pivot=undefined
    this.waiting=false
    this.atHome=false
    for(const run of this.runs) {
      const elapsed=mod(clock-run.start,cycle)
      if(elapsed>=run.duration) continue
      const launch=now-elapsed
      if(!(Math.abs(this.lastWindow-launch)<.01)) {
        this.lastWindow=launch
        this.blocked=this.parked(run.steps,cars)
      }
      this.waiting=this.blocked
      this.atHome=!!run.home && !this.blocked
      if(this.blocked) {
        if(run.pivot) {
          this.into=elapsed-run.duration+span(run.pivot)
          if(this.into>=0) this.pivot=run.pivot
        }
        return launch-phase-.01
      }
      break
    }
    return t
  }

  /** Take the last visit before this instant, including a visit whose
   * hands cross midnight. No time is accumulated in animation frames. */
  sample(t:number,pose:CreaturePose,away:boolean) {
    if(this.pivot && !away) {
      const {member,world}=this.trail
      const { x,z,dx:hx,dz:hz }=face(this.pivot)
      walkPose(member,this.pivot,this.into,{x,z,hx,hz},world.ground,pose)
      settlePose(member,world.ground,pose)
    }
    const {phase,cycle}=this.trail.group
    const now=t+phase
    let since=Infinity, recent:Window|undefined
    this.atShelf=this.atLog=-Infinity
    for(const w of this.windows) {
      const delta=mod(now-w.start,cycle)
      if(delta<since){since=delta;recent=w}
    }
    if(!recent) return
    const w=recent, turn=Math.round((now-since-w.start)/cycle)
    const id=turn*this.arrivals+w.order
    const h=this.site.hollow
    const active=this.atHome && !away && since<w.duration
    const atDoor=active && h && this.door && Math.hypot(pose.x-this.door.x,pose.z-this.door.z)<.08
    const set=since-w.shelf
    if(atDoor && set>=0 && set<15) this.atShelf=set
    if(active && Math.hypot(pose.x-this.bank.x,pose.z-this.bank.z)<.08 &&
        since>=w.log && since<w.log+17) this.atLog=since-w.log
    // A missed exchange is done first next time. A guest who saw only
    // the timetable already has that one and watches the normal exchange.
    if(this.saved!==id) {
      this.retry=this.missed!==undefined && this.missed<id
      this.saved=id
    }
    if(set>=0 && set<8 && !atDoor) this.missed??=id
    if(this.retry && this.atShelf>=3) this.missed=undefined
    const number=this.missed ?? id+(set>=8 ? 1 : 0)
    if(number!==this.number) {
      this.number=number
      this.places=shelfAfter(number)
    }
    this.pattern=h ? this.places[mod(this.number-1,3)]%3 : mod(turn+w.order,3)
    if(this.horn && active && Number.isFinite(w.log) && since<w.log+13 && t>=this.cooldown) {
      this.reply=Math.max(t+.7, t+ w.log-since+1)
      this.cooldown=this.reply+20
    }
    this.horn=false
    const natural=now-since+w.log+2-phase
    // A horn during the first call earns a second reply after his pause.
    const answer=this.reply<natural+4 ? natural+5 : this.reply
    this.knock=Number.isFinite(this.atLog) && t>=answer && this.reply>=natural-w.log-2
      ? t-answer : this.atLog-2
    // Keep the clock and the walk running, but never swing at a silent log.
    if (this.waitingForKnocks && Number.isFinite(this.atLog)) this.quietVisit = t - this.atLog
    if (this.waitingForKnocks || Math.abs(t - this.atLog - this.quietVisit) < .01) this.knock = this.atLog = -Infinity
    if(this.onStrike && Number.isFinite(this.knock)) {
      for(const [i,hit] of knocks[this.pattern].entries()) {
        const age=this.knock-hit
        if(age>=0 && age<.095 && t-age>this.lastContact+.01) {
          this.lastContact=t-age
          this.onStrike(this.pattern,i,this.echo)
        }
      }
    }
  }

  get handTime() {
    return this.retry && this.atShelf<5 ? this.atShelf-3 : this.atShelf-8
  }
}
