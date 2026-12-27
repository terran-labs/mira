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

type Run=NonNullable<ReturnType<typeof leafOuting>>
type Rider={
  run:Run
  traffic:ReturnType<typeof rideTraffic>
  decision:number
  trip?:ReturnType<Run['sample']>
}

/** One home goes out. Prepare one invited rider per slice, during the
 * games at home. Keep showing the current leaves until the cycle turns. */
export function surfCrew(site:Site,slide:Slide,games:ReturnType<typeof schedule>,ground:Ground,
    size:number,height:(m:Move)=>number,leaves:Map<Fan,Harvest>) {
  const loose=slide.plants.map(()=>({period,elapsed:0} as Harvest))
  let riders:Rider[]=[]
  let cycle=NaN, next:ReturnType<typeof choose>|undefined
  let ready:{round:number;chosen:Rider[]}|undefined
  function* choose(round:number) {
    const runs:Run[]=[]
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
      chosen.push({run,traffic:rideTraffic(site,run,size,height,together),decision:Infinity})
    }
    return {round,chosen}
  }
  function take({round,chosen}:{round:number;chosen:Rider[]}) {
    cycle=round
    riders=chosen
    for (const [i,fan] of slide.plants.entries()) leaves.set(fan,loose[i])
    for (const {run} of chosen) leaves.set(run.fan,run.harvest)
  }
  function* prepare(seconds:number) {
    take(yield* choose(Math.floor(seconds/period)))
  }
  function clock(t:number,round:number,cars:readonly WorldPerson[],paused:boolean) {
    if (cycle!==round) {
      // A room clock seek can skip the whole planning interval.
      take(ready?.round===round ? ready : drain(round===cycle+1 && next ? next : choose(round)))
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
      r.decision=r.traffic.signal(t,round,cars,paused)
      r.run.ripen(t)
    }
    return riders
  }
  // Look ahead without moving a real leaf, advancing the preparation
  // generator, or claiming another driver's view of the lane.
  let forecast:typeof ready
  function at(round:number) {
    if (cycle===round) return riders
    if (ready?.round===round) return ready.chosen
    if (forecast?.round!==round) forecast=drain(choose(round))
    return forecast.chosen
  }
  return {prepare,clock,at,get riders(){return riders}}
}
