import { drain } from '../../../../core/sliced'
import type { WorldPerson } from '../../../people'
import type { Ground } from '../../worldFauna/sculpt'
import { outings, period, tagRound, type schedule } from './games'
import type { Fan, Slide } from './grove'
import type { Site } from './habitat'
import type { Move } from './motion'
import type { Harvest } from './paddles'
import { rideTraffic } from './rideTraffic'
import { leafOuting, ripenAt, surfParty } from './surf'
import { keepClear, type Hull } from './traffic'

type Run=NonNullable<ReturnType<typeof leafOuting>>
type Rider={
  run:Run
  traffic:ReturnType<typeof rideTraffic>
  decision:number
  trip?:ReturnType<Run['sample']>
  hulls:Hull[]
  du:number
  dv:number
  give:number
}

// Two boards can meet on the walk around a parked car even though the
// carves never cross. Only the carriers step aside. Keep the board in
// its own lane while it rests on the ground or slides down the face.
function makeSpace(riders:Rider[]) {
  for (const r of riders) {
    const t=r.trip
    if (!t?.carried) continue
    const {hold,ride,length}=t.handling
    const reach=.15*(1-ride)-.08*hold, side=(.174*length+.09)*(1-ride)*(1-hold)
    const c=Math.cos(t.move.heading),s=Math.sin(t.move.heading)
    r.du=reach*c-side*s
    r.dv=reach*s+side*c
    r.give=hold*hold
  }
  for (let pass=0;pass<10;pass++) {
    let moved=false
    for (let i=0;i<riders.length;i++) for (let j=0;j<i;j++) {
      const a=riders[i],b=riders[j]
      if (!a.trip?.carried || !b.trip?.carried || !(a.give+b.give)) continue
      const p=a.trip.move,q=b.trip.move
      const du=p.u+a.du-q.u-b.du,dv=p.v+a.dv-q.v-b.dv
      const d=Math.hypot(du,dv)
      const gap=Math.max(a.run.fan.length,b.run.fan.length)+.21*(a.give+b.give)-d
      if (gap<=.001) continue
      const k=gap/Math.max(1,a.give+b.give)
      const x=d>.001 ? du/d : 1,z=d>.001 ? dv/d : 0
      p.u+=a.give*x*k; p.v+=a.give*z*k
      q.u-=b.give*x*k; q.v-=b.give*z*k
      if(a.hulls.length) keepClear(p,a.hulls,a.run.fan.length*.5+.25)
      if(b.hulls.length) keepClear(q,b.hulls,b.run.fan.length*.5+.25)
      moved=true
    }
    if (!moved) break
  }
}

/** One home goes out. Prepare one invited rider per slice, during the
 * games at home. Keep showing the current leaves until the cycle turns. */
export function surfCrew(site:Site,slide:Slide,games:ReturnType<typeof schedule>,ground:Ground,
    size:number,height:(m:Move)=>number,leaves:Map<Fan,Harvest>) {
  const loose=slide.plants.map(()=>({period,elapsed:0} as Harvest))
  let riders:Rider[]=[], enabled=false
  let cycle=NaN, next:ReturnType<typeof choose>|undefined
  let ready:{round:number;chosen:Rider[]}|undefined
  function* choose(round:number,previewDay=false) {
    const runs:Run[]=[]
    if (!previewDay && !games.canSurf(round)) return {round,chosen:[] as Rider[]}
    for (const invitation of surfParty(games,round,slide)) {
      const run=leafOuting(site,slide,games,ground,invitation)
      if (run) runs.push(run)
      yield
    }
    // Early riders have time to go up twice. Each departure needs just
    // one clearance, leaving room for all four to brake for the same car.
    const chosen:Rider[]=[]
    if (runs.length>=2) for (const run of runs) {
      const together=runs.filter(r=>!!r.repeat===!!run.repeat)
      chosen.push({run,traffic:rideTraffic(site,run,size,height,together),decision:Infinity,
        hulls:[],du:0,dv:0,give:0})
    }
    return {round,chosen}
  }
  function pose(t:number,round:number,cars:readonly WorldPerson[],dt:number,previous:readonly {drawn?:Move}[]) {
    for (const r of riders) {
      r.trip=r.run.sample(t,round,r.decision)
      // Reserve shoulder room while the rider crouches to lift the leaf.
      if (r.trip && t>=r.run.pick-1.5) r.hulls=r.traffic.walk(r.trip,cars,previous[r.run.id]?.drawn,dt,r.decision,t)
    }
    if (riders[0]?.trip) makeSpace(riders)
  }
  // Before the covered pose has been drawn, a link sees this same
  // separation between carriers. Previewing cannot lift a real leaf.
  function preview(t:number,round:number,party=at(round)) {
    const samples=party.map(r=>({...r,hulls:[],trip:r.run.sample(t,round,r.decision,true)}))
    makeSpace(samples)
    return samples
  }
  function take({round,chosen}:{round:number;chosen:Rider[]}) {
    cycle=round
    enabled=games.canSurf(round)
    riders=chosen
    for (const [i,fan] of slide.plants.entries()) leaves.set(fan,loose[i])
    for (const {run} of chosen) leaves.set(run.fan,run.harvest)
  }
  function* prepare(seconds:number) {
    take(yield* choose(Math.floor(seconds/period)))
  }
  function clock(t:number,round:number,cars:readonly WorldPerson[],paused:boolean,
      arrival?:{offset:number;waiting:boolean;starting:boolean}) {
    if (cycle!==round || enabled!==games.canSurf(round)) {
      // A room clock seek can skip the whole planning interval.
      const allowed=games.canSurf(round)
      const planned=ready?.round===round && !!ready.chosen.length===allowed
      take(planned ? ready! : drain(choose(round)))
      ready=undefined
      next=undefined
    }
    if (t>=outings*tagRound && !paused && !ready) {
      next??=choose(round+1)
      const part=next.next()
      if (part.done) ready=part.value
    }
    for (const [id,leaf] of loose.entries()) leaf.elapsed=ripenAt(id,t)
    for (const r of riders) {
      r.decision=arrival?.waiting ? Infinity : r.traffic.signal(t,round,cars,paused,arrival?.offset,arrival?.starting)
      r.run.ripen(t)
    }
    return riders
  }
  // Look ahead without moving a real leaf, advancing the preparation
  // generator, or claiming another driver's view of the lane.
  let forecast:typeof ready
  function at(round:number,previewDay=false) {
    if (!previewDay && !games.canSurf(round)) return []
    if (cycle===round && enabled) return riders
    if (ready?.round===round && ready.chosen.length) return ready.chosen
    if (forecast?.round!==round) forecast=drain(choose(round,previewDay))
    return forecast.chosen
  }
  return {prepare,clock,pose,at,preview,get riders(){return riders}}
}
