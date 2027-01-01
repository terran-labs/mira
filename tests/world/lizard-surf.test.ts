import * as T from 'three/webgpu'
import { sunSpatialScale } from '../../shared/params'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Game, System } from '../../src/core/Game'
import { flashSwitches } from '../../src/core/flashSwitches'
import { drain } from '../../src/core/sliced'
import { setWorldPeople } from '../../src/world/people'
import { sunDayEpoch, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { sunDayLength } from '../../src/world/sky/dayParams'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { MEET_LATER, MEET_NEAREST, meetReply, meetThrough, memberOf, type Whereabouts } from '../../src/world/creatures/meet'
import { CREATURE_LIVE_PER_PERSON, creatureTripFits, type CreatureEvent } from '../../shared/creatureEvents'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { slabPlan } from '../../src/world/creatures/drylandFauna/lizards/slabPlan'
import { rideTraffic } from '../../src/world/creatures/drylandFauna/lizards/rideTraffic'
import { clearance, footprints, topSpeed } from '../../src/world/creatures/drylandFauna/lizards/traffic'
import type { Move } from '../../src/world/creatures/drylandFauna/lizards/motion'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { LIZARDS, surfVisit } from '../../src/world/creatures/drylandFauna/lizards'
import { rack } from '../../src/world/creatures/drylandFauna/lizards/bowling'
import { schedule, period, tagRound, outings, play, leaveEarly, backHome, surfHour } from '../../src/world/creatures/drylandFauna/lizards/games'
import { paddleStands } from '../../src/world/creatures/drylandFauna/lizards/grove'
import { territories, world } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { paddleGeometry, shedding } from '../../src/world/creatures/drylandFauna/lizards/paddles'
import { descent, leafOuting, surfParty } from '../../src/world/creatures/drylandFauna/lizards/surf'
import { surfCrew } from '../../src/world/creatures/drylandFauna/lizards/surfCrew'
import { passage, surfTrail } from '../../src/world/creatures/drylandFauna/lizards/surfTrail'
import { sharedTerrain } from './sharedTerrain'

// A steering or pickup check must not accidentally watch a sleeping family.
beforeEach(()=>{
  const hour=sunTimeOfDay.value,day=sunDayLength.value,scale=sunSpatialScale.value
  sunSpatialScale.value=0
  sunTimeOfDay.value=9
  sunDayLength.value=0
  return ()=>{ sunDayLength.value=day; sunTimeOfDay.value=hour; sunSpatialScale.value=scale }
})

function slope() {
  const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
  const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
  const ctx={data,sampler,stillWater,liquidHeightAt:stillWater}
  const sites=drain(territories(ctx))
  const {slides}=drain(paddleStands(ctx,sites))
  const [site,slide]=[...slides][0]
  const h=(x:number,z:number)=>sampler.heightAt(x,z)
  const games=schedule(site.seed,site,ctx.data.size,slide.harvest,sites.length>1 ? site.seed : undefined)
  const outing=leafOuting(site,slide,games,h,{id:2,carve:slide.reverse ? 1.45 : -1.45,delay:0,again:false})!
  return {ctx,site,slide,h,games,outing}
}

function fullTrip(games:ReturnType<typeof schedule>) {
  for(let i=0;i<64;i++) if (games.allOut(i)) return i
  throw Error('No outing with both guides')
}

describe('Surfing a fallen paddle leaf',()=>{
  it('chooses companions once per outing and gives a newcomer the same leaf and turn',()=>{
    const {site,slide,games,h,ctx}=slope()
    const height=(m:Move)=>{
      const p=world(site,m.u,m.v)
      return h(p.x,p.z)
    }
    const crew=()=>surfCrew(site,slide,games,h,ctx.data.size,height,new Map())
    const a=crew()
    drain(a.prepare(0))
    const seen=new Set<number>()
    let together=false, watching=false,secondRun=false
    // Include the rarer four together. A pair may take separate climbs.
    const last=Math.max(5,fullTrip(games))
    for(let round=0;round<=last;round++) {
      const riders=a.clock(0,round,[],false)
      expect(riders.length).toBeGreaterThanOrEqual(2)
      expect(riders.some(({run})=>run.id===2 || run.id===3),'A guide joins the public ride').toBe(true)
      const b=crew()
      drain(b.prepare(period*round+37))
      expect(b.riders.map(r=>r.run.id)).toEqual(riders.map(r=>r.run.id))
      for (const [i,{run}] of riders.entries()) {
        seen.add(run.id)
        expect(run.fan).toBe(slide.plants[run.id])
        const when=run.launch+.48*(run.stop-run.launch)
        expect(run.sample(when,round)).toEqual(b.riders[i].run.sample(when,round))
        for (const other of riders) if (other.run!==run) {
          together ||= other.run.sample(when,round)!.handling.ride===1
          const waiting=other.run.sample(run.launch,round)!
          watching ||= waiting.handling.hold===1 && Math.abs(waiting.move.look)>.1
        }
        if (run.repeat) {
          secondRun=true
          expect(run.sample(when+run.repeat,round)!.handling.ride).toBe(1)
          expect(run.sample(when+run.repeat,round,run.launch+1)!.handling.ride).toBe(0)
          expect(run.sample(run.home,round,run.launch+1)).toEqual(run.sample(run.home,round))
          expect(run.sample(run.home,round,run.launch+run.repeat+1)).toEqual(run.sample(run.home,round))
          expect(run.home-run.lay).toBeLessThan(40)
        }
        run.sample(outings*tagRound,round)
        expect(run.harvest.board!.pitch).toBeGreaterThan(Math.PI/4)
      }
      // Prepare the next party while the games at home are still going.
      for(let frame=0;frame<6;frame++) a.clock(outings*tagRound+frame/30,round,[],false)
    }
    expect(seen.size).toBe(games.pack.length)
    expect({together,watching,secondRun}).toEqual({together:true,watching:true,secondRun:true})
  })

  it('keeps two at home while pairs take turns, with an unhurried walk before every trip',()=>{
    const {site,slide,games}=slope()
    const neighbour=schedule(site.seed+1,undefined,undefined,undefined,site.seed)
    const from=fullTrip(games)
    let lastGuide=-1, lastLearner=-1
    for(let cycle=from;cycle<=from+3;cycle++) {
      const party=surfParty(games,cycle,slide).map(r=>r.id)
      const at=cycle*period
      if (cycle===from) {
        expect(party.length).toBe(4)
        for (let t=-leaveEarly;t<backHome;t+=2) {
          expect(play(neighbour,at+t).moves.every(m=>m.stage==='lie')).toBe(true)
        }
      } else {
        expect(party.length).toBe(2)
        const guide=party.find(i=>i>=2), learner=party.find(i=>i<2)
        expect(guide).toBeDefined()
        expect(learner).toBeDefined()
        expect(guide).not.toBe(lastGuide)
        expect(learner).not.toBe(lastLearner)
        lastGuide=guide!
        lastLearner=learner!
      }
      for (const i of party) {
        const phases=new Map<string,number>()
        for (let t=-leaveEarly-1;t<0;t+=.25) {
          const stage=play(games,at+t,party).moves[i].stage!
          phases.set(stage,(phases.get(stage)??0)+.25)
        }
        expect([...phases.keys()]).toEqual(['lie','stretch','look','push','walk'])
        expect(phases.get('walk')).toBeGreaterThanOrEqual(10)
      }
    }
  })

  it('keeps room for all four riders to brake for the driver who cleared the slope',()=>{
    const {site,slide,games,h,ctx}=slope()
    const round=fullTrip(games),base=period*round
    const crew=surfCrew(site,slide,games,h,ctx.data.size,()=>site.y,new Map())
    drain(crew.prepare(base))
    expect(crew.riders).toHaveLength(games.pack.length)
    const foot=world(site,slide.foot.u,slide.foot.v)
    const truck={id:1,...foot,y:h(foot.x,foot.z)+.9,beam:1.7,long:3.5,
      heading:-Math.atan2(site.dz,site.dx)-slide.uphill}
    const clear={id:1,...world(site,slide.foot.u+90,slide.foot.v),y:truck.y}
    const latest=Math.max(...crew.riders.map(r=>r.run.lay))
    const sent:CreatureEvent[]=[]
    let time=0
    try {
      resetCreatureEvents()
      setCreatureRoom({active:()=>true,speaksFor:id=>id===truck.id,send:e=>{
        expect(creatureTripFits(e,base+time)).toBe(true)
        expect(sent.filter(other=>other.end>base+time).length).toBeLessThan(CREATURE_LIVE_PER_PERSON)
        sent.push(e)
        receiveCreatureEvent(e)
      }})
      const stopped=new Set<number>()
      for (let i=0;i<outings*tagRound*10;i++) {
        time=i/10
        const riders=crew.clock(time,round,[time<latest ? clear : truck],false)
        for (const {run,decision} of riders) {
          if (time>=run.lay && time<latest) expect(decision).toBe(Infinity)
          if (time>=latest && time>=decision) stopped.add(run.id)
        }
      }
      expect(sent.filter(e=>e.group===1)).toHaveLength(crew.riders.length)
      expect(stopped.size).toBe(crew.riders.length)
    } finally {
      resetCreatureEvents()
      setCreatureRoom(undefined)
    }
  })

  it('sends the groove as it forms and fades, but never repeats an unchanged frame',()=>{
    const {site,outing:run,h}=slope(),trail=surfTrail(new T.Group(),h,false,undefined)
    const colour=trail.mesh.geometry.getAttribute('color') as T.BufferAttribute
    function draw(t:number) {
      trail.begin(0,0)
      trail.draw(site,run,t,Infinity,Infinity)
      trail.finish()
      return colour.version
    }
    try {
      const empty=draw(run.launch)
      const moving=draw(run.stop)
      expect(moving).toBeGreaterThan(empty)
      expect(draw(run.stop)).toBe(moving)
      expect(draw(run.stop+1)).toBeGreaterThan(moving)
    } finally { trail.dispose() }
  })

  it('leaves no groove beyond the point of a stop, or for a rider waiting at the crest',()=>{
    const {outing:o}=slope()
    const stop=o.launch+(o.stop-o.launch)*.35
    for(const p of o.sweep) {
      expect(passage(o,o.lay,0,p.time)).toBe(Infinity)
      expect(passage(o,Infinity,0,p.time)).toBeCloseTo(o.launch+p.time)
    }
    const cut=o.sample(stop+.78,0,stop)!.move
    const end=o.sweep.filter(p=>Number.isFinite(passage(o,stop,0,p.time))).at(-1)!
    const step=Math.max(...o.sweep.slice(1).map((p,i)=>Math.hypot(p.u-o.sweep[i].u,p.v-o.sweep[i].v)))
    expect(Math.hypot(cut.u-end.u,cut.v-end.v)).toBeLessThanOrEqual(step)
  })

  it('keeps a full leaf length between the four boards from pickup through the last turn and walk back',()=>{
    const {site,slide,games,h,ctx}=slope()
    const round=fullTrip(games)
    const crew=surfCrew(site,slide,games,h,ctx.data.size,m=>{
      const p=world(site,m.u,m.v)
      return h(p.x,p.z)
    },new Map())
    drain(crew.prepare(round*period))
    const starts=new Set(crew.riders.map(r=>r.run.launch))
    expect(starts.size).toBe(4)
    let min=Infinity, pair='', at=0, seated=false
    for (let frame=0;frame<outings*tagRound*20;frame++) {
      const time=frame/20
      const riders=crew.clock(time,round,[],false)
      crew.pose(time,round,[],1/20,[])
      const boards:{x:number;z:number;id:number;length:number}[]=[]
      for(const r of riders) {
        const trip=r.trip!
        if(!trip.carried) continue
        const leaf=r.run.place(trip,h)!
        seated ||= trip.handling.seated>.9
        for(const other of boards) {
          const space=Math.hypot(leaf.x-other.x,leaf.z-other.z)-Math.max(r.run.fan.length,other.length)
          if(space<min) {min=space; pair=other.id+' and '+r.run.id; at=time}
        }
        boards.push({...leaf,id:r.run.id,length:r.run.fan.length})
      }
    }
    console.info('Room between leaves beyond one length',{min,pair,at})
    expect(min,pair+' at '+at).toBeGreaterThanOrEqual(0)
    expect(seated).toBe(true)
  })

  it('uses the slope for speed, carves both ways and brakes to rest',()=>{
    const {site,slide}=slope()
    const face={...slide,uphill:0}
    const run=(grade:number)=>descent({...site,dx:1,dz:0},face,face.foot,x=>x*grade)
    const steep=run(.32)!, gentle=run(.17)!
    expect(run(-.2)).toBeUndefined()
    expect(steep.duration).toBeLessThan(gentle.duration)
    expect(steep.at(0).speed).toBe(0)
    expect(steep.at(steep.duration).speed).toBeCloseTo(0)
    const turns=Array.from({length:60},(_,i)=>steep.at(steep.duration*i/60).turn)
    expect(Math.min(...turns)).toBeLessThan(0)
    expect(Math.max(...turns)).toBeGreaterThan(0)
  })

  it('takes the fallen blade, stays on it and puts it down before returning to the game',()=>{
    const {site,games,h,outing:o}=slope()
    const {fan,launch,stop}=o
    const end=outings*tagRound
    let jump=0,travel=0,mismatch=0,previous:ReturnType<typeof shedding>['p']|undefined
    let peak=0, height=0, missing=false
    for(let frame=0;frame<=end*30;frame++) {
      const t=frame/30, trip=o.sample(t,0)
      if (trip) o.place(trip,h)
      const {p,dry,fall}=shedding(fan,h,o.harvest)
      if (fall<1 || t<9) continue
      if (previous) jump=Math.max(jump,Math.hypot(previous.x-p.x,previous.y-p.y,previous.z-p.z))
      previous=p
      height=Math.max(height,p.y-h(p.x,p.z))
      if (!trip || t<launch || t>stop) continue
      const point=world(site,trip.move.u,trip.move.v)
      missing ||= dry!==1 || o.harvest.hidden===true || !o.harvest.board
      mismatch=Math.max(mismatch,Math.hypot(point.x-p.x,point.z-p.z))
      peak=Math.max(peak,trip.move.speed)
      travel+=trip.move.speed/30
    }
    expect(jump).toBeLessThan(fan.length*.2)
    expect(height).toBeGreaterThan(.2)
    expect(travel).toBeGreaterThan(0)
    expect(missing).toBe(false)
    expect(mismatch).toBeLessThan(.001)
    expect(previous!.x).toBeCloseTo(fan.landing.x)
    expect(previous!.z).toBeCloseTo(fan.landing.z)
    const last=o.sample(end-.0001,0)!.move,next=games.waiting[o.id]
    expect(last.u).toBeCloseTo(next.u)
    expect(last.v).toBeCloseTo(next.v)
    expect(o.sample(end,0)).toBeUndefined()
    console.info('Leaf ride',{travel,peak,seconds:stop-launch,jump})
  })

  it('keeps the drawn sand below the whole blade and its belly within 2 cm on every turn',()=>{
    const {h,outing:o}=slope()
    const geometry=paddleGeometry(0)
    const pos=geometry.getAttribute('position'), tri=geometry.getIndex()!
    const rotation=new T.Quaternion(),angles=new T.Euler(),p=new T.Vector3(),v=p.clone()
    let low=Infinity,highest=0
    try {
      for(let i=0;i<=300;i++) {
        const trip=o.sample(o.launch+(o.stop-o.launch)*i/300,0)!
        const leaf=o.place(trip,h)!
        rotation.setFromEuler(angles.set(leaf.roll,-leaf.bearing,leaf.pitch,'YZX'))
        let belly=Infinity
        function probe(q:T.Vector3) {
          const middle=q.x>-.34 && q.x<.31
          q.multiplyScalar(o.fan.length).applyQuaternion(rotation)
          const gap=leaf.y+q.y-h(leaf.x+q.x,leaf.z+q.z)
          low=Math.min(low,gap)
          if(middle) belly=Math.min(belly,gap)
        }
        for(let j=0;j<pos.count;j++) probe(p.fromBufferAttribute(pos,j))
        for(let j=0;j<tri.count;j+=3) {
          p.fromBufferAttribute(pos,tri.getX(j)).add(v.fromBufferAttribute(pos,tri.getX(j+1)))
          probe(p.add(v.fromBufferAttribute(pos,tri.getX(j+2))).multiplyScalar(1/3))
        }
        highest=Math.max(highest,belly)
      }
      console.info('Lowest face and highest belly over the ride in metres',{low,highest})
      expect(low).toBeGreaterThan(0)
      expect(highest).toBeLessThanOrEqual(.02)
    } finally {geometry.dispose()}
  })

  it('lifts with both hands, clears the casque and plants both hind paws on the moving blade',()=>{
    const {ctx,site,h,games,slide}=slope()
    const cycle=fullTrip(games)
    const start=cycle*period
    let clock=start
    setDayClock(()=>clock)
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    camera.position.set(site.x,site.y+1,site.z)
    const system=drain(LIZARDS.create({...ctx,game:{scene,camera} as Game}))
    const geometry=paddleGeometry(0)
    const pos=geometry.getAttribute('position'),tri=geometry.getIndex()!
    const a=new T.Vector3(),b=a.clone(),c=a.clone(),hit=a.clone(),ray=new T.Ray()
    const centre=a.clone(),inverse=new T.Quaternion()
    try {
      const g=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups.find((v:{crew:unknown})=>v.crew)
      const all=surfParty(games,cycle,slide)
      for (const chosen of all) {
        const o=leafOuting(site,slide,games,h,chosen)!
        const live=g.crew.riders.find((r:{run:{id:number}})=>r.run.id===o.id).run
        const root=g.animals[o.id].root as T.Group
        const length=o.fan.length
        // Intersect the actual triangles independently of the rig's analytic surface.
        function bladeGap(at:T.Vector3) {
          const p=at.sub(centre).applyQuaternion(inverse).divideScalar(length)
          ray.origin.set(p.x,1,p.z)
          ray.direction.set(0,-1,0)
          for (let j=0;j<tri.count;j+=3) {
            a.fromBufferAttribute(pos,tri.getX(j))
            b.fromBufferAttribute(pos,tri.getX(j+1))
            c.fromBufferAttribute(pos,tri.getX(j+2))
            if (ray.intersectTriangle(a,b,c,false,hit)) return (p.y-hit.y)*length
          }
          return Infinity
        }
        function gap(joint:string,x=0,y=0) {
          const d=bladeGap(root.getObjectByName(joint)!.localToWorld(new T.Vector3(x,y,0)))
          if (!Number.isFinite(d)) throw new Error(joint+' missed the leaf at '+clock)
          return d
        }
        let hand=0,foot=0,crest=-Infinity,tail=Infinity
        for (const t of [o.pick+.5,o.pick+1.1,o.pick+1.6,14,o.climb,o.lay-1, ...Array.from({length:41},(_,i)=>o.launch+(o.stop-o.launch)*i/40)]) {
          clock=start+t
          system.update(clock)
          const leaf=live.harvest.board
          centre.set(leaf.x,leaf.y,leaf.z)
          inverse.setFromEuler(new T.Euler(leaf.roll,-leaf.bearing,leaf.pitch,'YZX')).invert()
          if (t<o.launch) {
            for(const side of ['left','right']) hand=Math.max(hand,Math.abs(gap(side+' fore paw',5,.12)))
            if (t>=o.pick+1.6) crest=Math.max(crest,gap('head',-6.7,9),gap('head',-4,8.5),gap('head',2,5.5))
          } else {
            for(const side of ['left','right']) foot=Math.max(foot,Math.abs(gap(side+' hind paw')))
            // Follow the underside from the thick root of the tail to its
            // tip. Beyond the leaf the only possible contact is the slope.
            // A curled stalk can rise between two joints.
            for (const [i,radius] of [3.6,3.1,2.4,1.9,1.45,1,.68].entries()) {
              const node=root.getObjectByName('whip '+i)!
              for(let j=0;j<=8;j++) {
                const local=new T.Vector3(-(i===6 ? 8.4 : 7.6)*j/8,0,0)
                const v=node.localToWorld(local),thick=radius*root.scale.x*.01
                tail=Math.min(tail,v.y-h(v.x,v.z)-thick,bladeGap(v)-thick)
              }
            }
          }
        }
        console.info('Leaf contact in metres',{id:o.id,hand,foot,crest,tail})
        expect(hand).toBeLessThan(.01)
        expect(crest).toBeLessThanOrEqual(0)
        expect(foot).toBeLessThan(.01)
        expect(tail).toBeGreaterThan(0)
      }
    } finally {
      geometry.dispose()
      system.dispose()
      setDayClock(()=>Date.now()/1000)
    }
  })

  it('carries the board around parked cars and waits before setting it down on a blocked run',()=>{
    const {ctx,site,h,outing:o}=slope()
    const height=(p:{u:number;v:number})=>{
      const at=world(site,p.u,p.v)
      return h(at.x,at.z)
    }
    const middle=o.sweep[o.sweep.length>>1]
    // Halfway to the foot a parked Buggy also clips the run. Back
    // it out along the fall line to leave only the carrying walk blocked.
    const approach={u:(o.plant.u+o.base.u)/2,v:(o.plant.v+o.base.v)/2}
    const walk={u:approach.u-1.2*Math.cos(o.uphill),v:approach.v-1.2*Math.sin(o.uphill)}
    const fromPlant=(f:number)=>({u:o.plant.u+(o.base.u-o.plant.u)*f,v:o.plant.v+(o.base.v-o.plant.v)*f})
    for (const [where,p] of Object.entries({crest:o.lip,laying:o.sweep[0],lane:middle,foot:o.foot,approach,walk,
      nearPlant:fromPlant(.3),besidePlant:fromPlant(.2),atPlant:fromPlant(.1)})) {
      const car={id:2,...world(site,p.u,p.v),y:height(p)+.6,beam:1,long:1.86,radius:2.18,
        heading:-Math.atan2(site.dz,site.dx)-o.uphill+Math.PI/2}
      const traffic=rideTraffic(site,o,ctx.data.size,height)
      const [hull]=footprints(site,[car],ctx.data.size,'sweep')
      let previous:Move|undefined, lastBoard:{x:number;z:number}|undefined
      let riding=false, waited=false, samples=0, crossings=0, jump=0, boardJump=0
      for(let i=0;i<outings*tagRound*30;i++) {
        const t=i/30,stop=traffic.signal(t,0,[car])
        const trip=o.sample(t,0,stop)!
        traffic.walk(trip,[car],previous,1/30,stop,t)
        const m=trip.move,leaf=o.place(trip,h)
        if (previous) jump=Math.max(jump,Math.hypot(m.u-previous.u,m.v-previous.v,height(m)-height(previous)))
        previous=m
        riding ||= trip.handling.ride>0
        waited ||= t>=o.launch && trip.handling.hold===1 && Math.hypot(m.u-o.lip.u,m.v-o.lip.v)<5
        samples++
        let gap=clearance(hull,m.u,m.v)-.58
        if (leaf) {
          const x=leaf.x-site.x,z=leaf.z-site.z
          gap=Math.min(gap,clearance(hull,x*site.dx+z*site.dz,z*site.dx-x*site.dz)-o.fan.length*.5)
          if(lastBoard) boardJump=Math.max(boardJump,Math.hypot(leaf.x-lastBoard.x,leaf.z-lastBoard.z))
        }
        lastBoard=leaf
        if (gap<0) crossings++
      }
      console.info('Parked Buggy at '+where,{crossings,samples,jump,boardJump,riding,waited})
      expect(crossings,where).toBe(0)
      expect(jump,where).toBeLessThanOrEqual(topSpeed/30+.001)
      expect(boardJump,where).toBeLessThan(o.fan.length*.2)
      const clear=where==='walk' || where.endsWith('Plant')
      expect(riding,where).toBe(clear)
      if (!clear) expect(waited,where).toBe(true)
    }
  })

  it('brakes on the same carve before a crossing and walks home without trying to launch again',()=>{
    const {ctx,site,h,outing:o}=slope()
    const height=(m:Move)=>{
      const p=world(site,m.u,m.v)
      return h(p.x,p.z)
    }
    const traffic=rideTraffic(site,o,ctx.data.size,height)
    const angle=Math.atan2(site.dz,site.dx)+o.uphill
    const at=o.sweep[Math.floor(o.sweep.length*.65)]
    const center=world(site,at.u,at.v)
    const vx=-Math.sin(angle)*2.6,vz=Math.cos(angle)*2.6
    let previous:Move|undefined,braked=false,stopped=false,walking=false,minimum=Infinity,jump=0
    let brakingMetres=0
    for(let i=0;i<=30*(o.release-o.lay+2);i++) {
      const t=o.lay-2+i/30,until=o.launch+at.time-t
      const x=center.x-until*vx,z=center.z-until*vz
      const cars=[{x,z,id:1,y:h(x,z)+.64,vx,vz,beam:1,long:1.87,heading:-angle}]
      const stop=traffic.signal(t,0,cars)
      const trip=o.sample(t,0,stop)!
      traffic.walk(trip,cars,previous,1/30,stop,t)
      const m=trip.move
      const [car]=footprints(site,cars,ctx.data.size,'sweep')
      minimum=Math.min(minimum,clearance(car,m.u,m.v)-o.fan.length*.5)
      if (previous) {
        const step=Math.hypot(m.u-previous.u,m.v-previous.v,height(m)-height(previous))
        jump=Math.max(jump,step)
        if (braked && !stopped) brakingMetres+=step
      }
      previous=m
      braked ||= t>o.launch && stop>o.launch && stop<o.stop && m.speed>0 && trip.handling.ride>0
      stopped ||= braked && trip.handling.ride===1 && m.speed<.01
      if (walking) expect(trip.handling.ride).toBe(0)
      walking ||= stopped && trip.handling.hold===1 && m.speed>0
    }
    console.info('Crossing Buggy',{minimum,jump,braked,stopped,walking,brakingMetres})
    expect(brakingMetres).toBeGreaterThan(0)
    expect(minimum).toBeGreaterThan(0)
    expect(jump).toBeLessThanOrEqual(topSpeed/30+.001)
    expect(walking).toBe(true)
  })

  it('holds without clearance, then follows the agreed stop even if the driver leaves or a viewer joins',()=>{
    const {ctx,site,outing:o}=slope()
    const active=()=>rideTraffic(site,o,ctx.data.size,()=>site.y)
    const at=o.sweep[Math.floor(o.sweep.length*.83)]
    const driver={id:1,x:site.x,z:site.z,y:site.y}
    const car={id:2,...world(site,at.u,at.v),y:at.y+.5,beam:1,long:1.9}
    const sent:CreatureEvent[]=[]
    let speaker=driver.id
    const cycle=17
    try {
      resetCreatureEvents()
      setCreatureRoom({active:()=>true,speaksFor:id=>id===speaker,send:e=>sent.push(e)})
      const a=active(),b=active()
      a.signal(o.lay-1,cycle,[driver])
      expect(sent).toHaveLength(1)
      expect(b.signal(o.lay,cycle,[driver])).toBe(o.lay)
      receiveCreatureEvent(sent[0])
      const entry=o.launch+2
      expect(a.signal(entry,cycle,[driver,car])).toBe(Infinity)
      expect(sent).toHaveLength(1)
      speaker=car.id
      b.signal(entry,cycle,[driver,car])
      expect(sent).toHaveLength(2)
      receiveCreatureEvent(sent[1])
      speaker=0
      const decision=sent[1].start-period*cycle
      const t=entry+2
      const stopped=o.sample(t,cycle,a.signal(t,cycle,[driver]))!
      expect(stopped.move.speed).toBe(0)
      expect(stopped.handling.ride).toBeGreaterThan(0)
      expect(b.signal(t,cycle,[driver])).toBe(decision)
      resetCreatureEvents(sent)
      for(const offset of [0,1,2,4,8,12]) {
        const time=t+offset
        const late=active().signal(time,cycle,[driver])
        expect(o.sample(time,cycle,late)).toEqual(o.sample(time,cycle,decision))
      }
      for (const time of [o.home,o.home+.25,o.release+.5]) {
        const home=o.sample(time,cycle)
        expect(o.sample(time,cycle,decision)).toEqual(home)
        expect(o.sample(time,cycle,o.lay)).toEqual(home)
      }
      // The lift takes place while Rust is still. The leaf must be
      // raised by the first step and stay up all the way to the foot.
      let walked=false
      for (let time=t;time<o.back;time+=1/30) {
        const trip=o.sample(time,cycle,decision)!
        if (trip.move.speed===0) continue
        expect(trip.move.speed).toBeGreaterThan(0)
        walked=true
        expect(trip.handling.ride).toBe(0)
        expect(trip.handling.hold).toBe(1)
        expect(trip.handling.grip).toBe(1)
      }
      expect(walked).toBe(true)
    } finally {
      resetCreatureEvents()
      setCreatureRoom(undefined)
    }
  })

  it.each(['pad','visit','reload'])('prepares the family the visitor will see before the camera moves (%s)',async start=>{
    const {ctx,site}=slope()
    const previous=flashSwitches.meet
    const clock=1798420346.747 // Between pickup and the crest.
    setDayClock(()=>clock)
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    camera.position.set(site.x+Math.min(1000,ctx.data.size*.4),site.y+1,site.z)
    let cover!:System
    const entry={scene,camera,worldInView:false,add:(s:System)=>{cover=s}}
    const game=entry as unknown as Game
    const system=drain(LIZARDS.create({...ctx,game}))
    try {
      const groups=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups
      const family=groups.find((g:{crew:unknown})=>g.crew)
      const other=groups.find((g:typeof family)=>g!==family)
      if (start==='reload') {
        flashSwitches.meet='lizard-surf'
        setWorldPeople(()=>[{id:1,...other.site}])
      }
      const before=start==='visit' ? system.whereabouts?.('lizard-surf',clock) : undefined
      await cover.warmCpuDuringBatch!(async()=>{})
      expect(family.bodies.done).toBe(start!=='pad')
      if (start==='pad') return
      expect(other.bodies.done).toBe(start==='reload')
      if (start==='reload') return
      if (!before) throw Error('Missing guide for the public link')
      const tracks=({root}:{root:T.Group})=>root.visible && root.getObjectByName('eyes') &&
        Math.hypot(root.position.x-before.x,root.position.y-before.y,root.position.z-before.z)<.01
      expect(family.animals.some(tracks)).toBe(true)
      system.update(.1)
      expect(family.animals.some(tracks)).toBe(true)
      camera.position.set(before.x,before.y+1,before.z+4)
      entry.worldInView=true
      system.update(.2)
      expect(family.animals.some(tracks)).toBe(true)
      camera.position.x+=500
      system.update(.3)
      expect(family.animals.some(tracks)).toBe(false)
    } finally {
      system.dispose()
      flashSwitches.meet=previous
      setWorldPeople(()=>[])
      setDayClock(()=>Date.now()/1000)
    }
  })

  it('keeps the actual phone sightline clear of the cairns after bowling',()=>{
    const {ctx,site,h}=slope()
    const clock=1798421843.301 // Rust was behind the pins when the cover lifted.
    const camera=new T.PerspectiveCamera(),scene=new T.Scene()
    camera.position.set(site.x,site.y+1,site.z)
    setDayClock(()=>clock)
    const system=drain(LIZARDS.create({...ctx,game:{scene,camera} as Game}))
    try {
      const normal={x:0,y:1,z:0}
      const ground={heightAt:h,size:ctx.data.size,liquidHeightAt:ctx.stillWater,lavaAt:()=>false,
        upAt:(x:number,z:number)=>ctx.sampler.normalAt(x,z,normal).y}
      const ask=(t:number,who='lizard-surf')=>system.whereabouts?.(who,t)
      const aspect=390/844
      const parking=meetReply('lizard-surf',ask,clock-MEET_LATER,ground,aspect)?.position
      if (!parking) throw Error('No place for the visiting Buggy')
      const start=meetReply('lizard-surf',ask,clock,ground,aspect,[],0,parking)
      if (!start?.position || !start.pose) throw Error('No view at the court')
      const eye=start.pose
      const guide=ask(clock,start.follow)!
      const dx=eye.x-guide.x,dz=eye.z-guide.z
      for (let i=1;i<=6;i++) {
        const {u,v}=rack(i),pin=world(site,u,v)
        const f=((pin.x-guide.x)*dx+(pin.z-guide.z)*dz)/(dx*dx+dz*dz)
        if (f<=0 || f>=1) continue
        const chest=guide.y+guide.tall!*.4
        if (chest+(eye.y-chest)*f>site.y+slabPlan(site).deck+.36) continue
        expect(Math.hypot(pin.x-guide.x-dx*f,pin.z-guide.z-dz*f),'pin '+i).toBeGreaterThan(.086)
      }
    } finally {
      system.dispose()
      setDayClock(()=>Date.now()/1000)
    }
  })

  it('offers the next descent, including repeats and late visits after the last run',()=>{
    const {ctx,site,h,games,slide}=slope()
    const crew=surfCrew(site,slide,games,h,ctx.data.size,()=>0,new Map())
    for (let round=0;round<12;round++) {
      const runs=[round,round+1].flatMap(cycle=>crew.at(cycle).flatMap(({run})=>{
        if (run.id!==2 && run.id!==3) return []
        return (run.repeat ? [0,run.repeat] : [0]).map(offset=>({
          id:run.id,from:cycle*period+run.launch+offset,to:cycle*period+run.stop+offset,
        }))
      }))
      for (const t of [round*period,...runs.filter(r=>r.to<(round+1)*period).map(r=>r.to+.01)]) {
        const next=runs.filter(r=>r.to>t)
        if (!next.length) continue
        const first=Math.max(t,Math.min(...next.map(r=>r.from)))
        const {order,offers}=surfVisit(games.pack,crew.at,t)
        for (const id of order.slice(0,offers))
          expect(next.some(r=>r.id===id && r.from<=first && first<r.to)).toBe(true)
      }
    }
  })

  it('opens a fresh visit with daylight for the whole next trip, including the walk home',()=>{
    const {ctx,site,games,slide,h}=slope()
    const saved=sunDayEpoch.value
    try {
      sunDayLength.value=720
      const crew=surfCrew(site,slide,games,h,ctx.data.size,()=>0,new Map())
      for(const local of [0,31,45,46,80,141,234,period-1]) {
        const t=period*3000000+local
        sunDayEpoch.value=t
        sunTimeOfDay.value=surfHour(site,ctx.data.size,t)
        const guide=surfVisit(games.pack,crew.at,t).order[0]
        const cycle=Math.floor(t/period)
        const waits=[cycle,cycle+1].flatMap(n=>crew.at(n).flatMap(({run})=>{
          if (run.id!==guide || n*period+run.stop+run.repeat<=t) return []
          const launch=run.launch+(n*period+run.stop<=t ? run.repeat : 0)
          return [Math.max(0,n*period+launch-t)]
        }))
        expect(Math.min(...waits),'guide at '+local).toBeLessThanOrEqual(300)
      }
    } finally { sunDayEpoch.value=saved }
  })

  it('frames a rider on the public slope and cannot mistake the court link for the ride',()=>{
    const {ctx,site,h,games,slide}=slope()
    const round=fullTrip(games)
    const rust=surfParty(games,round,slide).find(a=>a.id===2)!
    const run=leafOuting(site,slide,games,h,rust)!
    const other=leafOuting(site,slide,games,h,surfParty(games,round,slide).find(a=>a.id===3)!)!
    const clock=period*round+(Math.max(run.launch,other.launch)+Math.min(run.stop,other.stop))/2
    setDayClock(()=>clock)
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    camera.position.set(site.x,site.y+1,site.z)
    const system=drain(LIZARDS.create({...ctx,game:{scene,camera} as Game}))
    try {
      const normal={x:0,y:1,z:0}
      const ground={heightAt:h,size:ctx.data.size,liquidHeightAt:ctx.stillWater,lavaAt:()=>false,
        upAt:(x:number,z:number)=>ctx.sampler.normalAt(x,z,normal).y}
      const ask=(t:number,who='lizard-surf'):Whereabouts|undefined=>system.whereabouts?.(who,t)
      const crew=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups.find((g:{crew:unknown})=>g.crew)
      const here=ask(clock)!
      const home=ask(clock,'desert-lizard')!
      expect(Math.hypot(home.x-site.x,home.z-site.z)).toBeGreaterThan(7)
      expect(here.herd).toHaveLength(1)
      const reserved=here.about!().way
      for (const name of ['lizard-surf:2','lizard-surf:3']) {
        const small=ask(clock,name)!
        expect(reserved.some(p=>Math.hypot(p.x-small.x,p.z-small.z)<.01)).toBe(true)
      }
      expect(ask(clock,'lizard-surf:4')).toBeUndefined()
      expect(memberOf('desert-lizard:1','lizard-surf')).toBeUndefined()
      const root=crew.animals[run.id].root
      expect(Math.hypot(here.x-root.position.x,here.z-root.position.z)).toBeLessThan(.01)
      const boards=()=>crew.crew.riders.map((r:{run:typeof run})=>({...r.run.harvest.board}))
      const before=boards()
      for (const aspect of [1.6,390/844]) {
        const start=meetReply('lizard-surf',ask,clock-MEET_LATER,ground,aspect)
        if (!start?.position || !start.pose) throw Error('No lens beside the public run')
        const eye=start.pose
        const target=ask(clock,start.follow)!
        expect(Math.hypot(eye.x-target.x,eye.z-target.z)).toBeGreaterThanOrEqual(MEET_NEAREST-.01)
        const feet=meetThrough(eye,target.x,target.y,target.z,aspect,ctx.data.size)
        const head=meetThrough(eye,target.x,target.y+target.tall!,target.z,aspect,ctx.data.size)
        expect(feet.ahead).toBeGreaterThan(0)
        expect(feet.at).toBeGreaterThan(0)
        expect(feet.at).toBeLessThan(1)
        expect((head.up-feet.up)*844).toBeGreaterThanOrEqual(40)
      }
      expect(boards()).toEqual(before)
    } finally {
      system.dispose()
      setDayClock(()=>Date.now()/1000)
    }
  })

  it('follows the same four names across a change of riders and a round with no ride',()=>{
    const {ctx,site,games}=slope()
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    camera.position.set(site.x,site.y+1,site.z)
    setDayClock(()=>0)
    const system=drain(LIZARDS.create({...ctx,game:{scene,camera} as Game}))
    try {
      const groups=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups
      const crew:ReturnType<typeof surfCrew>=groups.find((g:{crew:unknown})=>g.crew).crew
      const party=crew.at
      const full=fullTrip(games)
      // Simulate a slope that cannot support the invited pair next time.
      crew.at=round=>round===full+1 ? [] : party(round)
      for (let i=0;i<4;i++) {
        const name=i ? 'lizard-surf:'+i : 'lizard-surf'
        for(let round=full+1;round<=full+3;round++) {
          let previous:Whereabouts|undefined
          for(let frame=-10;frame<=10;frame++) {
            const at=system.whereabouts?.(name,round*period+frame/20)
            if(!at) throw Error(name+' lost at round '+round)
            if(previous) {
              const step=Math.hypot(at.x-previous.x,at.y-previous.y,at.z-previous.z)
              expect(step,name+' at round '+round).toBeLessThanOrEqual(topSpeed/20+.001)
            }
            previous=at
          }
        }
      }
    } finally {
      system.dispose()
      setDayClock(()=>Date.now()/1000)
    }
  })

  it('holds the rider and board through pause and shows a late arrival the same turn',()=>{
    const {ctx,site,h,games,slide}=slope()
    const o=leafOuting(site,slide,games,h,surfParty(games,7,slide)[0])!
    let clock=period*7+o.launch
    setDayClock(()=>clock)
    function mount() {
      const scene=new T.Scene(),camera=new T.PerspectiveCamera()
      camera.position.set(site.x,site.y+1,site.z)
      const game={scene,camera,isPaused:false}
      const system=drain(LIZARDS.create({...ctx,game:game as Game}))
      const group=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups.find((g:{crew:unknown})=>g.crew)
      const live=group.crew.riders.find((r:{run:{id:number}})=>r.run.id===o.id).run
      const root=group.animals[o.id].root as T.Group
      function pose() {
        expect(root.visible).toBe(true)
        const points:number[]=[]
        for (const name of ['head','left fore paw','right hind paw','whip 6'])
          points.push(...root.getObjectByName(name)!.getWorldPosition(new T.Vector3()).toArray())
        expect(points.every(Number.isFinite)).toBe(true)
        return {points,board:{...live.harvest.board}}
      }
      return {system,game,pose}
    }
    let first:ReturnType<typeof mount>|undefined, late:typeof first
    try {
      first=mount()
      clock+=(o.stop-o.launch)*.45
      first.system.update(1)
      const expected=first.pose()
      late=mount()
      expect(late.pose()).toEqual(expected)
      first.game.isPaused=true
      clock+=12
      first.system.update(2)
      expect(first.pose()).toEqual(expected)
    } finally {
      first?.system.dispose()
      late?.system.dispose()
      setDayClock(()=>Date.now()/1000)
    }
  })
})
