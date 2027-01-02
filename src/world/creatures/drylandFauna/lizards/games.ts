import { cairnPiece } from './stones'
import { sunSpatialScale } from '../../../../../shared/params'
import { CREATURE_SOUND_CLATTER, CREATURE_SOUND_GIGGLE } from '../../../creatureSounds'
import { currentDeclination, effectiveDayLength } from '../../../sky/dayCycle'
import { hourWhere } from '../../../sky/hourWhere'
import { daylightWindow, solarCoordinates, sunDirection } from '../../../sky/skyMath'
import { sunAzimuth, sunTilt } from '../../../sky/skyParams'
import { hash2 } from '../../../terrain/noise'
import { bowling, rack } from './bowling'
import { boardAt, boardPlayer, gridSeconds, matchbook, pickupAt, turnSeconds } from './board'
import { outing, residents } from './company'
import type { Site } from './habitat'
import { angleDiff, clamp, ease, lap, sit, track, walk, type Move } from './motion'
import { slabPlan } from './slabPlan'

// Alternate a leaf outing and a pond round. The first steps towards
// the leaves belong to the previous round, after the last game ends.
export const chaseSeconds=11, tagRound=22, outings=4, roundSeconds=144, period=2*roundSeconds
export const runStart=roundSeconds+26, courtStart=roundSeconds+52, gridStart=courtStart, restStart=gridStart+gridSeconds
export const rideEnd=outings*tagRound, leaveEarly=36, backHome=rideEnd+26
export const circuitStart=82
// The circuit starts with a quarter turn across the ramp. Give the
// first runner time to swing its tail clear before the next one turns.
const circuitGap=2.4
const waking=22, alertSeconds=2
export const within=(t:number,from:number,to:number,soft:number)=>ease(Math.min(t-from,to-t)/soft)
type Find='leaf'|'stone'|'stick'
type Restore={target:number;progress:number;carrier:number}

/** Room seconds either side of the local horizon. Fixed sunlight still
 * lets the animals play. A frozen night keeps them breathing in bed. */
export function lightAt(site:Site,size:number,t:number) {
  const hour=hourWhere(site.x,size,t)
  const place={longitude:0,latitude:0}
  solarCoordinates(0,site.z,size,sunSpatialScale.value,sunTilt.value,place)
  const latitude=place.latitude*180/Math.PI, declination=currentDeclination(t)
  const [x,y,z]=sunDirection(hour,latitude,sunAzimuth.value,[0,0,0],declination)
  const day=effectiveDayLength()
  const {sunrise,sunset,dayShare}=daylightWindow(latitude,declination)
  const fixed=day===0 || dayShare===0 || dayShare===1
  const eternal=y>0 ? Infinity : -Infinity
  return {x,y,z,hour,up:fixed ? eternal : (hour-sunrise)*day/24,
    left:fixed ? eternal : (sunset-hour)*day/24}
}

// A fresh visit sets local light once. Late afternoon can leave no
// time to collect a leaf and return before dusk. Allow a few seconds
// for the visit to open. A time requested in the link takes priority.
export function surfHour(site:Site,size:number,t:number) {
  const day=effectiveDayLength()
  if (!day) return 16.5
  const sun=lightAt(site,size,t)
  if (!Number.isFinite(sun.left)) return 16.5
  const local=t-Math.floor(t/period)*period
  const until=(local<46 ? 0 : period)-local
  const seconds=Math.max(waking+5-sun.up,sun.left-until-backHome-waking-5)
  return Math.min(16.5,sun.hour+seconds*24/day)
}

export function schedule(seed:number,site?:Site,size?:number,harvest?:readonly {u:number;v:number}[],
    sharedSlopeSeed?:number,clock?:{offset:number}) {
  const home=site??{x:0,y:0,z:0,dx:1,dz:0,seed,shore:true}
  const slot=site?.slot??0
  const pack=residents(seed,slot===0), rock=slabPlan(home)
  const sun=(t:number)=>size ? lightAt(home,size,t-(clock?.offset??0)) : {x:1,y:.7,z:0,hour:9,up:Infinity,left:Infinity}
  const fits=(from:number,to:number)=>{
    const mid=(to+from)*.5, light=sun(mid)
    // The last cooling pose has the head fully alert. Keep the two
    // seconds of raising it at dawn or lowering it at dusk free.
    return Math.min(light.up,light.left)>(to-from)*.5+waking+alertSeconds
  }
  function canSurf(round:number) {
    return fits(round*period-leaveEarly,round*period+backHome)
  }
  // The open places and the four recesses form pairs. Reserve one
  // preference per resident, then fill the remaining sunlit places
  // before assigning anyone a spot in shadow. No two share a place.
  const seats=rock.spots.map(p=>sit(p.u,p.v,p.heading))
  const sunny=new Map<number,Move[]>()
  function places(t:number) {
    const at=sun(t)
    const hot=at.hour>=11.5 && at.hour<12.5
    let key=hot ? 256 : 0
    for (const [i,p] of rock.spots.entries()) if (rock.lit(p,at)!==hot) key|=1<<i
    let result=sunny.get(key)
    if (result) return result
    const order=seats.map((_,i)=>i).sort((a,b)=>
      ((key>>b)&1)-((key>>a)&1) || (hot ? b-a : a-b))
    // Leave both shoulders of the ramp occupied at noon. Only the
    // residents farther back move under the lip, one to either side.
    const chosen=hot ? [0,1,4,7] : order.slice(0,4)
    result=pack.map(a=>seats[hot ? chosen[a.rock] : chosen.find(j=>j%4===a.rock)??-1])
    const spare=chosen.filter(j=>!result!.includes(seats[j]))
    for (const a of pack) if (!result[a.id]) result[a.id]=seats[spare.pop()!]
    sunny.set(key,result)
    return result
  }
  // Sample in room time. Walk to the new place rather than exchanging
  // two animals in a single frame when the shadow passes their feet.
  function rest(t:number,i:number) {
    const start=Math.floor(t/36)*36, elapsed=t-start-1.55*i
    const b=places(start)[i]
    if (elapsed>=6) return b
    const a=places(start-36)[i]
    return a===b ? a : walk(a,b,elapsed,6)
  }
  // The old surf timetable starts and ends on sand. Everyone uses the
  // narrow ramp in single file before splitting up to collect leaves.
  // The two plants on each side are nearly in line. Send the
  // larger lizards a little wider, on the outside of their partners.
  const waiting=pack.map((_,i)=>{
    const p=harvest?.[i]
    const bearing=p ? Math.atan2(p.v,p.u) : (i-1.5)*.22
    const a=angleDiff(bearing+(i<2 ? 0 : i===2 ? -.105 : .105))
    return sit(4.35*Math.cos(a),4.35*Math.sin(a),a)
  })
  const order=pack.map(a=>a.id).sort((a,b)=>Math.abs(waiting[b].heading)-Math.abs(waiting[a].heading))
  const queue=pack.map(a=>order.indexOf(a.id))
  // Both families agree on the rare party of four. The other slab
  // stays occupied for that entire excursion, even after a clock seek.
  const allOut=(cycle:number)=>sharedSlopeSeed!==undefined && ((sharedSlopeSeed+cycle)&15)===0
  const books=Array.from({length:8},(_,i)=>matchbook(seed+i*177))
  const cache=new Map<number,ReturnType<typeof company>>()
  function company(cycle:number) {
    const game=(cycle+slot)%2===0 ? 'bowling' : 'grid'
    const luck=hash2(seed,cycle,1462)
    const gather=luck%3===1
    const curious=outing(pack,seed,cycle,'visit',true)
    // Keep the pond run even after a long trip on the leaves.
    // Its family plays fewer games so there is time to bask.
    const phase=seed+cycle
    const players=!harvest || phase%7===2 ? outing(pack,seed,cycle,game,true) : []
    const free=pack.map(a=>a.id).filter(i=>!players.includes(i))
    const runners=outing(pack,seed,cycle,'run',true).filter(id=>free.includes(id))
    for (const i of free) if (!runners.includes(i)) runners.push(i)
    if (harvest) {
      // Take turns on the water as well as on the dune. A fetching
      // trip always sends a second runner to bring the find back.
      const lead=[0,1,3,2][phase&3]
      if (free.includes(lead)) runners.unshift(...runners.splice(runners.indexOf(lead),1))
      runners.length=gather || luck%5===0 ? 2 : 1
    }
    // At the other home the players run a circuit during the leaf
    // round. The other pair has the pond in the second round.
    const lapTeam=!harvest && !allOut(cycle) ? players : []
    const find:Find=(luck>>>4)%3===0 ? 'stick' : (luck&2) ? 'stone' : 'leaf'
    const book=books[Math.floor(cycle/2)&7]
    const pickups=game==='grid' && players.length ? book.turns.map((_,turn)=>
      pickupAt(book,turn,pack[players[turn%2]].coat.size)) : undefined
    return {game,players,runners,lapTeam,curious,gather,find,reverse:!!(luck&1),pickups}
  }
  function round(cycle:number) {
    let party=cache.get(cycle)
    if (!party) {
      if(cache.size>=4) cache.delete(cache.keys().next().value!)
      cache.set(cycle,party=company(cycle))
    }
    return party
  }
  return { seed,pack,slot,rock,waiting,queue,allOut,round,sun,rest,fits,canSurf,roll:bowling(seed),books }
}
type Schedule=ReturnType<typeof schedule>

/** The opening stretch unfolds over the forelegs. The head then scans
 * both ways before the chest rises in a slow series of press ups. */
export function warmUp(seat:Move,t:number,i:number):Move {
  const m={...seat}
  m.rest=1-ease(t/2)
  m.stretch=within(t,0,4,1.65)
  m.scan=within(t,4,9,1)
  m.look=m.scan*Math.sin((t-4)*1.26)*.99
  m.tilt=within(t,4,9,1)*.21*Math.cos((t-4)*1.26)
  m.press=within(t,9,14,.55)*(.5-.5*Math.cos((t-9)*Math.PI*1.2))
  m.nod=m.press*.6
  m.stage=t<0 ? 'lie' : t<4 ? 'stretch' : t<9 ? 'look' : t<14 ? 'push' : 'walk'
  if (t<0) m.look=.15*Math.sin(t*.64+i)*ease(-t)
  return m
}

function bask(seat:Move,t:number,i:number,alert=1):Move {
  if (seat.speed) return seat
  const still=t*.41+i*2.1
  const scan=within((t+5.75*i)%23,1,5,1.45)*.78*alert
  return {...seat,rest:1-scan,scan,welcome:alert,stage:'lie',tilt:.048*Math.sin(still)*alert,
    look:(.16*alert+.53*scan)*Math.sin(still*.6),nod:.06*Math.sin(still*.77)*alert}
}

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
  // The old hairpin started on the edge of the new rock. Join its
  // dry ends on the sand in front of the ramp, never through the rim.
  const end=Math.min(along,lap-along)
  const lead=ease((end-4.5)/5)
  const out=along<lap/2
  m.u=4.46+(m.u-4.46)*lead
  m.v*=lead
  const start=out ? 0 : Math.PI
  m.heading=start+angleDiff(heading-start)*lead
  m.speed=speed
  m.stage='run'
  return m
}


// Walk on the rock first, then along the sloping bed. The return uses
// the same holds in reverse. Four carriers take turns through the cut.
function ramp(s:Schedule,seat:Move,finish:Move,t:number,duration:number,back=false) {
  const {head,foot}=s.rock.ramp
  const bearing=back ? Math.PI : 0
  const angle=Math.atan2(finish.v,finish.u)
  const bend=Math.abs(angle)>.3
  const onRock=bend ? 6 : duration*.56, down=bend ? 3.5 : duration*.30
  const clock=back ? duration-t : t
  let m:Move
  // Do not stop at the lip. Two walkers less than two seconds apart
  // used to stop on the same stone. Match the ramp velocity at both ends.
  const speed=(foot.u-head.u)/down
  if (clock<=onRock) {
    const f=clamp(clock/onRock), k=ease(f), tail=speed*onRock
    const du=head.u-seat.u, dv=head.v-seat.v
    // Coming back to the far shoulder, go round the pebble player's
    // side of the grid. The sideways step and its speed vanish at
    // both ends, preserving the velocity into the cut.
    const arc=back && !bend && seat.v>1.5 && seat.u>0 && seat.u<1.4 ? 7.6 : 0
    const u=seat.u+du*k-tail*f*f*(1-f)+arc*f*f*(1-f)*(1-f), v=seat.v+dv*k
    const dx=du*6*(1-f)+tail*(3*f-2)+2*arc*(1-f)*(1-2*f), dz=dv*6*(1-f)
    const heading=bearing+Math.atan2(dz,dx)
    m=sit(u,v,seat.heading+angleDiff(heading-seat.heading)*ease(clock/1.3))
    m.speed=f*Math.hypot(dx,dz)/onRock
  } else if (clock<=onRock+down) {
    m=sit(head.u+speed*(clock-onRock),0,bearing)
    m.speed=speed
  } else {
    const span=duration-onRock-down, f=clamp((clock-onRock-down)/span)
    const k=ease(f), dr=Math.hypot(finish.u,finish.v)-foot.u
    const r=foot.u+dr*k+speed*span*f*(1-f)**2
    // The tangent reverses on the way home. A returning swimmer
    // already faces the rock and should walk straight up the ramp.
    const turn=angleDiff(finish.heading-bearing)
    const heading=bearing+turn*k+Math.sign(angle)*1.44*Math.sin(Math.PI*f)*clamp(Math.abs(angle))
    m=sit(r*Math.cos(angle*k),r*Math.sin(angle*k),heading)
    const rate=6*f*(1-f)/span
    m.speed=Math.hypot(angle*r*rate,dr*rate+speed*(1-f)*(1-3*f))
  }
  return {...m,stage:'walk' as const}
}

function cool(seat:Move,t:number,i:number,seconds:number) {
  // The turn to look back is local to the run. Settle into the very
  // same breathing and head scan that continue in the sun afterwards.
  const settle=ease((t-2)/2)
  const m=bask(seat,seconds,i,settle)
  const look=within(t,0,4,1.1)
  m.rest=(m.rest??0)*settle
  m.look+=.87*look*(i%2 ? -1 : 1)
  m.tilt+=.19*look
  m.welcome=1
  m.stage='cool'
  return m
}

function outingMove(s:Schedule,i:number,rank:number,start:number,time:number,reverse:boolean,around:boolean) {
  const seat=s.rest(start-26,i)
  if (time< -12) return warmUp(seat,time+26,i)
  const at=(t:number)=>{
    if (!around) return race(t,rank,s.pack[i].creativity,reverse)
    const {distance,speed}=pace(t)
    const dir=reverse ? -1 : 1
    const a=dir*2*Math.PI*(distance-4.5)/(lap-9)
    const r=4.4+.15*Math.sin(3*a)
    const m=sit(r*Math.cos(a),r*Math.sin(a),a+dir*Math.PI/2)
    m.speed=speed*2*Math.PI*r/(lap-9)
    m.stage='run'
    m.lean=.21*dir*clamp(m.speed/2)
    return m
  }
  if (time<0) return ramp(s,seat,at(0),time+12,12)
  if (time<chaseSeconds) return at(time)
  const home=s.rest(start+chaseSeconds+17,i), t=time-chaseSeconds
  const m=t<13 ? ramp(s,home,at(chaseSeconds),t,13,true) : cool(home,t-13,i,start+time)
  if (!around && t>10 && t<12.9) {
    m.flick=within(t,10,12.9,.7)
    m.stage='shake'
  }
  return m
}

function rideWalk(s:Schedule,i:number,at:number,local:number) {
  if (local<0) {
    const begin=-leaveEarly+s.queue[i]*1.85
    if (local<begin) return
    const seat=s.rest(at+begin,i)
    return local<begin+14 ? warmUp(seat,local-begin,i)
      : ramp(s,seat,s.waiting[i],local-begin-14,-begin-14)
  }
  if (local<rideEnd) return
  const t=local-rideEnd
  const duration=16+(3-s.queue[i])*1.85
  const home=s.rest(at+rideEnd+duration+4,i)
  return t<duration ? ramp(s,home,s.waiting[i],t,duration,true)
    : t<duration+4 ? cool(home,t-duration,i,at+local) : undefined
}

type FindPlace={kind:Find;u:number;v:number;h:number}

/** After the far bend a second runner can pick up a find beside the
 * ramp. Retrace the ramp with the find in the jaw. Leaves go into the
 * crossing at the front of an empty lower sling. */
function bringHome(s:Schedule,i:number,kind:Find,time:number,start:number,
    anchor:Move,fetch:(Find|undefined)[]) {
  const bed=s.rock.beds[i%2 ? 0 : 2]
  const mend=kind==='leaf', size=s.pack[i].coat.size
  const target=mend ? {u:bed.u+.179,v:bed.v+.23*Math.sin(bed.heading)}
    : kind==='stone' ? {u:.71,v:1.55} : {u:.88,v:1.42}
  // Set a find down from outside the ring of players. Its place
  // stays fixed while a player stoops for the next pair of twigs.
  const a=mend ? Math.PI : -2.16
  const set=sit(target.u-.34*size*Math.cos(a),target.v-.34*size*Math.sin(a),a)
  const home=s.rest(start+32,i)
  if (time>=28) return cool(home,time-28,i,start+time)
  if (time>=21) {
    // Step along the wall before crossing the court. The direct line
    // from the lower sling runs through the waiting bowler.
    const roundBowler=mend && set.v<0 && home.v>0
    const via=roundBowler ? {u:set.u,v:home.v} :
      !mend && home.v<0 ? {u:2.04,v:.62} : undefined
    return walk(set,home,time-21,7,via)
  }
  if (time>=1 && time<19.7) fetch[i]=kind
  const m=time<2 ? {...anchor} : time<15 ? ramp(s,set,anchor,time-2,13,true) : {...set}
  m.stage='fetch'
  m.nod=-.89*(within(time,0,2,.87)+within(time,19,20.6,.62))
  m.flick=within(time,11,13.9,.7)
  if (mend && time>=15) {
    const reach=within(time,15,21,1.8)
    m.h=s.rock.deck+reach*(bed.h+.067-s.rock.deck-.11*size)
    m.climb=within(time,15,18.1,1.2)-within(time,19.9,21,.5)
  }
  return m
}

/** A driver can invite one warm lizard down when its route is clear
 * of other appointments. The route starts and ends at its own seat. */
export function extraRun(s:Schedule,match:Match,i:number,t:number,start:number) {
  const local=t-start
  if (local<0 || local>=54) return
  match.moves[i]=outingMove(s,i,0,start+26,local-26,false,false)
}

// One bowler crosses to the lane while the other circles behind.
// Each takes the place just vacated before the next roll.
function bowlPlayer(time:number,player:number) {
  const line=sit(-1.93,-2,0),seat=sit(-.74,-1.04,-.77)
  const m={...(player ? walk(seat,line,time-3.45,2.22) : walk(line,seat,time-3.12,2.35))}
  m.v+=Math.sin(Math.PI*clamp((time-3.45)/2))*(player ? -.54 : .54)
  if (player===Math.floor(time/5)) {
    const wind=Math.sin(Math.PI*clamp((time%5-.65)/.6))
    m.u-=wind*.16
    m.nod=wind
    m.tilt=-wind*.24
  } else m.look=.26*Math.sin(time*2)*within(time%5,0,5,.4)
  return m
}

function stones(s:Schedule,cycle:number,players:number[],time:number) {
  if (time<0 || time>=gridSeconds) {
    return {pins:s.roll(cycle,false,-1),bowl:0,rebuild:undefined,helpers:[] as Move[]}
  }
  const bowl=time<5 ? time : time-5
  const pins=s.roll(cycle,time>=5,clamp((bowl-1.22)/2)*2).slice()
  const fresh=s.roll(cycle,false,-1)
  let rebuild:Restore|undefined
  const helpers=[bowlPlayer(10,0),bowlPlayer(10,1)]
  if (time>3.64) {
    const ball=pins[0]
    const f=ease((bowl-3.64)/1.36)
    pins[0]={...ball,u:ball.u+(-1.55-ball.u)*f,v:ball.v+(-2-ball.v)*f}
  }
  if(time<10) return {pins,bowl,rebuild,helpers}
  const down=pins.slice(1).map((p,i)=>p.hit<0 ? 0 : i+1).filter(Boolean)
  const clock=(time-10)/4.6
  for (let j=0;j<down.length;j++) {
    const target=down[j], step=clock-j
    if(step<0) break
    if (step>=1) { pins[target]=fresh[target]; continue }
    const rank=j%2, carrier=players[rank]
    const point=cairnPiece(target,pins[target]), base=rack(target), rest=helpers[rank]
    // A flake knocked towards the sunny shoulder is approached
    // from the lane, leaving the basking neighbour their place.
    const shoulder=s.rock.spots[0]
    const near=Math.hypot(point.u-.27-shoulder.u,point.v+.26-shoulder.v)<.46
    const pick=sit(point.u-.27,point.v+(near ? -.26 : .26),near ? .78 : -.78)
    const set=sit(base.u-.25,base.v+.25,-.78)
    const m=step<.35 ? walk(rest,pick,step,.35)
      : step<.65 ? walk(pick,set,step-.35,.30) : walk(set,rest,step-.65,.35)
    helpers[rank]={...m,nod:-.82*(within(step,.21,.45,.1)+within(step,.55,.79,.1))}
    rebuild={target,progress:step,carrier}
  }
  return {pins,bowl,rebuild,helpers}
}

function tableMove(s:Schedule,i:number,rank:number,cycle:number,time:number,helpers:Move[]) {
  const {game}=s.round(cycle)
  const start=cycle*period+courtStart
  const seat=s.rest(start-25-rank,i)
  if (time< -11-rank) return warmUp(seat,time+25+rank,i)
  const book=s.books[Math.floor(cycle/2)&7]
  const at=(t:number)=>game==='grid' ? boardPlayer(book,t,rank,s.pack[i].coat.size)
    : t<10 ? bowlPlayer(t,rank) : helpers[rank]??bowlPlayer(10,rank)
  // Be in place before the swimmers return over the ramp head.
  // The second player sets out first, leaving room to cross.
  if (time<0) {
    // The line to the bowling mark passes through the waiting player's
    // seat. Approach from the wall side, as does the pebble player.
    const around=rank===(game==='grid' ? 1 : 0) ? {u:-.8,v:1.5} : undefined
    return walk(seat,at(0),time+11+rank,5.2-rank,around)
  }
  if (time<gridSeconds) return {...at(time),stage:'play' as const}
  const home=s.rest(start+gridSeconds+11,i)
  if (time<gridSeconds+7) {
    // After the sweep, watch the other player set off before crossing.
    const wait=game==='grid' && rank===0 ? 2.4 : 0
    return walk(at(gridSeconds),home,time-gridSeconds-wait,7-wait)
  }
  return cool(home,time-gridSeconds-7,i,start+time)
}

/** Use the inside holds rather than passing through the lower sling.
 * The high sleeper goes up first and comes down last. Each side has
 * its own route, with only one lizard on its vertical part at a time. */
function hammock(s:Schedule,i:number,seconds:number,light:ReturnType<typeof lightAt>,weights:number[],from?:Move) {
  const bed=s.rock.beds[i]
  const morning=light.up<=light.left
  const elapsed=morning ? light.up : light.left
  if (elapsed>=waking) return
  const clock=elapsed-(bed.upper ? 7 : 0)-(i>=2 ? 1 : 0)
  const stretch=morning ? within(clock,0,4,1.6) : 0
  const leave=ease((clock-4)/1.8)
  const load=1-leave
  weights[i]=load
  const centre=sit(bed.u,bed.v,bed.heading)
  centre.stage='sleep'
  centre.bed=i
  centre.h=bed.h-load*bed.sag+.009*load
  centre.curl=1-ease(clock/4)
  centre.rest=1-stretch
  centre.stretch=stretch
  centre.nod=.32*stretch
  if (clock<=4) return centre
  const anchor=seconds+(morning ? 1 : -1)*(waking-elapsed)
  const rest=from??s.rest(anchor,i)
  const first=bed.way[0]
  const approach=sit(first.u,first.v,bed.heading)
  if (clock>=10) {
    const m=morning ? walk(approach,rest,clock-10,4) : walk(rest,approach,14-clock,4)
    return {...m,rest:ease((clock-13)/1)}
  }
  const last=bed.way.length-1
  const f=last*ease((10-clock)/6), index=Math.min(last-1,Math.floor(f))
  const a=bed.way[index], b=bed.way[index+1], k=f-index
  const hold=within(clock,4.6,10,1.4)
  const heading=bed.heading+angleDiff(Math.PI-bed.heading)*hold
  const m=sit(a.u+(b.u-a.u)*k,a.v+(b.v-a.v)*k,heading)
  m.h=a.h+(b.h-a.h)*k-load*(bed.sag-.009)
  m.curl=centre.curl
  m.bed=i
  m.rest=load
  m.stage='climb'
  m.climb=hold
  m.speed=.54*within(clock,4,10,.9)
  return m
}

// A trip which straddles sunset stays at home in its entirety. No
// animal in midair has to choose between a hammock and a landing.
export function play(s:Schedule,seconds:number,surfing:readonly number[]=[]) {
  const cycle=Math.floor(seconds/period), t=seconds-cycle*period
  const at=cycle*period, light=s.sun(seconds)
  const {players,runners,lapTeam,curious,reverse,gather,find:kind,game:turn}=s.round(cycle)
  const runs=s.fits(at+runStart-26,at+runStart+chaseSeconds+(gather ? 34 : 20))
  const circuit=lapTeam.length>0 && s.fits(at+circuitStart-26,at+circuitStart+chaseSeconds+20)
  const table=players.length>0 && s.fits(at+courtStart-26,at+restStart+11)
  const leg=t-runStart
  const racing=runs && leg>=0 && leg<chaseSeconds+1.7*(runners.length-1)
  const playing=table && t>=courtStart && t<restStart
  const game=playing ? turn : racing ? 'chase' : 'bask'
  const cast=playing ? players : runners
  const runner=runners[0]
  const {pins,bowl,rebuild,helpers}=stones(s,cycle,players,game==='bowling' ? t-courtStart : -1)
  const book=s.books[Math.floor(cycle/2)&7]
  const board=boardAt(book,t-gridStart)
  const pickups=table && t>=gridStart-26 && t<restStart ? s.round(cycle).pickups : undefined
  const sweep=game==='grid' && t>=restStart-2 ? {progress:(t-restStart+2)/2,carrier:players[0]} : undefined
  const joy=game==='bowling' ? pins[0].hit>=0 && bowl>=1.96 && bowl<3.08
    : game==='grid' ? board.done && !!book.result && board.active===book.turns.length
    : racing && leg>8.2 && leg<9.1
  const cheer=!joy ? 0 : game==='bowling' ? within(bowl,Math.max(1.96,1.22+pins[0].hit),3.08,.25)
    : game==='grid' ? within(board.step,0,turnSeconds,.25) : within(leg,8.2,9.1,.25)
  const sound=game==='bowling' && pins[0].hit>=0 && Math.abs(bowl-1.22-pins[0].hit)<.18 ? CREATURE_SOUND_CLATTER
    : joy ? CREATURE_SOUND_GIGGLE : 0
  const beds=[0,0,0,0], fetch:(Find|undefined)[]=[undefined,undefined,undefined,undefined]
  // A find waits for the second runner, clear of the track of the first.
  const pickup=runStart+1.7+chaseSeconds
  let find:FindPlace|undefined
  if (runs && gather && leg>=-26 && t<pickup+1) {
    find={kind,u:4.46-.338*s.pack[runners[1]].coat.size,v:0,h:s.rock.ramp.foot.h+.022}
  }
  if (runs && gather && kind==='leaf' && t>=pickup+19.7 && t<pickup+36) {
    const bed=s.rock.beds[runners[1]%2 ? 0 : 2]
    find={kind,u:bed.u+.179,v:bed.v+.23*Math.sin(bed.heading),h:bed.h+.067}
  }
  const moves=s.pack.map(({id:i})=>{
    const bed=hammock(s,i,seconds,light,beds)
    if (bed) return bed
    const rank=runners.indexOf(i), player=players.indexOf(i), clock=leg-rank*1.7
    const lapRank=lapTeam.indexOf(i), lapDelay=lapRank*circuitGap, lapTime=t-circuitStart-lapDelay
    const trip=t>=period-leaveEarly ? t-period : t
    const ride=surfing.includes(i) ? rideWalk(s,i,seconds-trip,trip) : undefined
    let m:Move
    if (ride) m=ride
    else if (circuit && lapRank>=0 && lapTime>=-26 && lapTime<chaseSeconds+17)
      m=outingMove(s,i,lapRank,at+circuitStart+lapDelay,lapTime,!reverse,true)
    else if (runs && gather && rank===1 && clock>=chaseSeconds && clock<chaseSeconds+32) {
      const anchor=race(chaseSeconds,rank,s.pack[i].creativity,reverse)
      m=bringHome(s,i,kind,clock-chaseSeconds,at+pickup,anchor,fetch)
    } else if (runs && rank>=0 && clock>=-26 && clock<chaseSeconds+17)
      m=outingMove(s,i,rank,at+runStart+rank*1.7,clock,reverse,false)
    else if (table && player>=0 && t>=courtStart-25-player && t<restStart+11)
      m=tableMove(s,i,player,cycle,t-courtStart,helpers)
    else {
      // Finish any brief glance before the long stretch, with the chin
      // on the rock for a couple of breaths first.
      const until=Math.min(
        runs && rank>=0 && clock<0 ? -clock-26 : Infinity,
        circuit && lapRank>=0 && lapTime<0 ? -lapTime-26 : Infinity,
        table && player>=0 && t<courtStart ? courtStart-25-player-t : Infinity)
      const awake=ease((Math.min(light.up,light.left)-waking)/alertSeconds)
      m=bask(s.rest(seconds,i),seconds,i,awake*ease((until-2)/6))
    }
    const result={...m}
    if (cheer && cast.includes(i)) {
      result.joy=cheer
      result.nod+=(.4+.38*Math.cos(t*12+i)-result.nod)*cheer
    }
    return result
  })
  return {game,t,cycle,moves,cast,curious,runner,leg,pins,bowl,book,...board,joy,sound,
    light,beds,fetch,rebuild,find,pickups,sweep}
}
export type Match=ReturnType<typeof play>

/** The sky slider can skip the whole dusk walk. Only a lizard the
 * player could see needs to finish it. Start from its actual feet and
 * take the same ramp, holds, turn order and sling sag as at sunset. */
export function bedtime(s:Schedule,i:number) {
  let route:((t:number,match:Match)=>Move)|undefined
  return (t:number,match:Match,previous?:Move)=>{
    if (!previous || match.moves[i].stage!=='sleep') {
      route=undefined
      return
    }
    if (!route && previous.bed!==i) {
      const start=t,from={...previous}
      const {head}=s.rock.ramp
      const floor=s.rock.topAt(from.u,from.v)
      const home=floor===undefined ? s.rest(t,i) : floor!==s.rock.deck ? sit(head.u,0,Math.PI) : from
      const back=floor===undefined ? 10+Math.hypot(from.u,from.v)/2 : home===from ? 0 : 3
      route=(now,night)=>{
        const age=now-start
        night.beds[i]=0
        if (age===0) return from
        if (age<=back) return floor===undefined ? ramp(s,home,from,age,back,true) : walk(from,home,age,back)
        const left=waking-(age-back)
        if (left<=0) route=undefined
        return hammock(s,i,now,{...night.light,left,up:Infinity},night.beds,home)!
      }
    }
    if (route) match.moves[i]=route(t,match)
  }
}
