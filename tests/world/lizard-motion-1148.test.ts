import * as T from 'three/webgpu'
import { MeshBVH } from 'three-mesh-bvh'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { basilisk, scales } from '../../src/world/creatures/drylandFauna/lizards/model'
import { sandstoneSteps } from '../../src/world/creatures/drylandFauna/lizards/slab'
import { newPose, sit, stand, type Move } from '../../src/world/creatures/drylandFauna/lizards/motion'
import { chaseSeconds, lightAt, period, play, restStart, runStart, schedule } from '../../src/world/creatures/drylandFauna/lizards/games'
import { territories, world } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { sunDayLength } from '../../src/world/sky/dayParams'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { inspect } from '../../src/world/creatures/drylandFauna/lizards/traffic'

const dt=1/60, seed=373048
const home={x:0,y:0,z:0,dx:1,dz:0,seed,shore:true}
const plan=schedule(seed,home)
const first=1800000000
const root=new T.Group(), rig=basilisk(root,true), palette=scales(true)
const batch=new FaunaBatch()
beforeAll(()=>{
  const coat={batch,palette,mobile:true,random:randomStream(seed)}
  drain(batch.alikeSteps('rider',()=>rig.sculpt(coat,plan.pack[0].coat)))
})
afterAll(()=>{ batch.dispose(); palette.dispose() })

const paws=['left fore paw','right fore paw','left hind paw','right hind paw'].map(name=>root.getObjectByName(name)!)
function points(m:Move,t:number,handling?:Parameters<typeof rig.pose>[1]) {
  const p=newPose()
  stand(p,home,m,t,()=>0,()=>-Infinity,undefined,plan.rock)
  rig.pose(p,handling)
  return [rig.jaw,...paws].map(b=>b.getWorldPosition(new T.Vector3()))
}
function step(a:T.Vector3[],b:T.Vector3[]) {
  return Math.max(...a.map((point,i)=>point.distanceTo(b[i])))
}

it('takes up the bank over the stride, both at the ramp foot and at the water line',()=>{
  const p=newPose(), foot=plan.rock.ramp.foot.u, shore=foot+3
  const grade=(x:number,z:number)=>.5*(x-foot)+.4*z
  // Check a half metre tail against the change of supporting plane.
  const side=plan.rock.ramp.width*.45
  for (const [at,speed,v] of [[foot,1,0],[foot,1,side],[foot,1,-side],[shore,6,0]]) {
    function up(t:number) {
      const m={...sit(at+t*speed,v,0),speed}
      stand(p,home,m,t,grade,()=>at===shore ? grade(shore,0) : -Infinity,undefined,plan.rock)
      return new T.Vector3(-p.slopeX,1,-p.slopeZ).normalize()
    }
    expect(up(-dt/2).distanceTo(up(dt/2))*.5).toBeLessThan(.025)
  }
})

it('finishes cooling and waking without starting half way into a head lift',()=>{
  let worst=0
  for (let n=0;n<23;n++) {
    for (const dawn of [false,true]) {
      const at=first+n*period+(dawn ? 35 : runStart+chaseSeconds+17)
      const sun=(t:number)=>({...plan.sun(t),up:22+t-at})
      const s=dawn ? {...plan,sun} : plan
      const prev=play(s,at-dt).moves
      play(s,at).moves.forEach((m,i)=>{
        worst=Math.max(worst,step(points(prev[i],at-dt),points(m,at)))
      })
    }
  }
  expect(worst).toBeLessThan(.025)
})

it('leaves time to lower the head after the last game before dusk',()=>{
  const saved=sunDayLength.value, clock={offset:0}
  try {
    sunDayLength.value=720
    const s=schedule(seed,home,1024,undefined,undefined,clock)
    // Sample every phase of the glance with the scheduled handover
    // a quarter second before the walk to bed.
    let worst=0
    for (let n=0;n<23;n++) {
      const end=first+n*period+restStart+11
      clock.offset=22.25-lightAt(home,1024,end).left
      const before=play(s,end-dt/2), after=play(s,end+dt/2)
      for (const i of s.round(after.cycle).players) {
        worst=Math.max(worst,step(points(before.moves[i],end-dt/2),points(after.moves[i],end+dt/2)))
      }
    }
    expect(worst).toBeLessThan(.025)
  } finally { sunDayLength.value=saved }
})

it('lowers the head before the runners begin to stretch',()=>{
  plan.round(first/period).runners.forEach((i,rank)=>{
    const at=first+runStart-26+1.7*rank
    const before=play(plan,at-dt), after=play(plan,at)
    expect(step(points(before.moves[i],at-dt),points(after.moves[i],at))).toBeLessThan(.025)
  })
})

it('looks ahead between shoulders when the visitor is directly behind',()=>{
  const look=(t:number)=>{
    const match=play(plan,first+dt)
    const i=match.curious[0]
    match.moves[i]=sit(0,0,t)
    match.t=6
    inspect(plan,match,{u:-5,v:0,visit:1,settle:0,id:1,du:0,dv:0,c:1,s:0,
      beam:1,length:2,halfU:1,halfV:2,parked:true},i,()=>true)
    return points(match.moves[i],first+t)
  }
  expect(step(look(-dt/2),look(dt/2))).toBeLessThan(.025)
})

it('holds the same knots going up to bed and down to the deck',()=>{
  const joints=[rig.jaw,...paws,rig.tailTip]
  const at=new T.Vector3(), last=joints.map(()=>new T.Vector3())
  const p=newPose()
  const turns=paws.map(paw=>paw.parent!)
  const previous=turns.map(()=>new T.Quaternion()), worldTurns=turns.map(()=>new T.Quaternion())
  const rot=new T.Quaternion()
  let miss=0, biggest=0, worst='', slipped='', fastest=0, turn=''
  try {
    for(const {id,coat} of plan.pack) for(const morning of [true,false]) {
      const bed=plan.rock.beds[id], {cord}=bed
      const held=paws.map(()=>new Map<number,{low:number;high:number}>())
      root.scale.setScalar(coat.size)
      const sun=(t:number)=>{
        const clock=(morning ? t-first : first+6-t)+4+(bed.upper ? 7 : 0)+(id>=2 ? 1 : 0)
        return {...plan.sun(t),[morning ? 'up' : 'left']:clock}
      }
      const s={...plan,sun}
      const walking=[0,0,0,0], climbing=[0,0,0,0]
      const start=morning ? -1 : -240
      for(let frame=start;frame<=(morning ? 600 : 361);frame++) {
        const t=first+frame*dt
        const match=play(s,t), m=match.moves[id]
        stand(p,home,m,t+id*.029,()=>0,()=>-Infinity,undefined,s.rock,coat.size)
        root.position.set(m.u,p.y,m.v)
        root.rotation.y=-m.heading
        rig.pose(p)
        root.updateMatrixWorld(true)
        // Compare each bend and each swing in space with that same
        // animal walking between its basking spot and the cords.
        const peaks=frame<=0 && !morning || frame>360 && morning ? walking : climbing
        for(const [j,b] of turns.entries()) {
          const k=j<2 ? 0 : 2
          b.getWorldQuaternion(rot)
          if (frame>start) {
            peaks[k]=Math.max(peaks[k],previous[j].angleTo(b.quaternion))
            peaks[k+1]=Math.max(peaks[k+1],worldTurns[j].angleTo(rot))
          }
          previous[j].copy(b.quaternion)
          worldTurns[j].copy(rot)
        }
        if(frame< -1 || frame>361) continue
        for(const [j,b] of joints.entries()) {
          at.setFromMatrixPosition(b.matrixWorld)
          const delta=at.distanceTo(last[j])
          if(frame>=0 && delta>biggest) {
            biggest=delta
            worst=[id,morning,frame,b.name].join('/')
          }
          last[j].copy(at)
        }
        if(!p.grips || p.climb!==1) continue
        for(const [j,paw] of paws.entries()) {
          const side=j%2 ? 1 : -1
          const {knot}=p.grips.grip(side,j<2)
          if(knot<0) continue
          const a=cord.strand(side,knot/cord.count)
          const give=a.give*(side<0 ? p.grips.leftPull : p.grips.rightPull)
          const range=held[j].get(knot)??{low:Infinity,high:0}
          range.low=Math.min(range.low,give)
          range.high=Math.max(range.high,give)
          held[j].set(knot,range)
          at.set(a.u,a.h-a.drop*match.beds[id]-give,a.v)
          const pad=.0125
          at.x-=Math.sin(cord.pitch)*Math.cos(cord.heading)*pad
          at.z-=Math.sin(cord.pitch)*Math.sin(cord.heading)*pad
          at.y+=Math.cos(cord.pitch)*pad
          const error=at.distanceTo(paw.getWorldPosition(new T.Vector3()))
          if(error>miss) {
            miss=error
            slipped=[id,morning,frame,paw.name,knot].join('/')
          }
        }
      }
      // A rigid cord could pass a distance check if the paw stayed
      // glued to it. Each loaded knot must sink as weight transfers.
      for(const knots of held) {
        expect(knots.size).toBeGreaterThan(2)
        for(const {low,high} of knots.values()) {
          expect(low).toBeGreaterThan(0)
          expect(high).toBeGreaterThan(low)
        }
      }
      for(const [j,rate] of climbing.entries()) {
        if(rate/walking[j]>fastest) {
          fastest=rate/walking[j]
          turn=[id,morning,j<2 ? 'elbow' : 'knee',j%2 ? 'world' : 'local',rate,walking[j]].join('/')
        }
      }
    }
  } finally {
    root.scale.setScalar(1)
    root.position.set(0,0,0)
    root.rotation.y=0
  }
  console.info('Climbing at 60 Hz, largest step and grip error in mm',biggest*1000,worst,miss*1000,slipped)
  expect(miss,slipped).toBeLessThan(.001)
  expect(biggest,worst).toBeLessThan(.025)
  console.info('Largest climbing turn relative to walking',fastest,turn)
  expect(fastest,turn).toBeLessThanOrEqual(1)
})

it('sweeps the tail tip clear of the stone tie while curling and unfolding',()=>{
  const stone=drain(sandstoneSteps(home,plan.rock,()=>0,true,true))
  const rock=new MeshBVH(stone)
  const ray=new T.Ray(), p=newPose()
  try {
    for(const {id,coat} of plan.pack) for(const morning of [false,true]) {
      const bed=plan.rock.beds[id]
      root.scale.setScalar(coat.size)
      const sun=(t:number)=>({...plan.sun(t),[morning ? 'up' : 'left']:
        (morning ? t-first : first+4-t)+(bed.upper ? 7 : 0)+(id>=2 ? 1 : 0)})
      const s={...plan,sun}
      for(let frame=0;frame<=240;frame++) {
        const t=first+frame*dt, m=play(s,t).moves[id]
        stand(p,home,m,t+id*.029,()=>0,()=>-Infinity,undefined,s.rock,coat.size)
        root.position.set(m.u,p.y,m.v)
        root.rotation.y=-m.heading
        rig.pose(p)
        // The skin extends 8.4 cm beyond the last joint on a unit lizard.
        rig.tailTip.getWorldPosition(ray.origin)
        ray.direction.set(-1,0,0).transformDirection(rig.tailTip.matrixWorld)
        if (rock.raycastFirst(ray,T.DoubleSide,0,.084*coat.size))
          throw Error(`Tail through stone at bed ${id}, ${morning ? 'dawn' : 'dusk'} frame ${frame}`)
      }
    }
  } finally {
    stone.dispose()
    root.scale.setScalar(1)
    root.position.set(0,0,0)
    root.rotation.y=0
  }
})

it('folds the splayed feet into bed without pulling them in at the first bend',()=>{
  const feet=(t:number)=>points({...sit(0,0,0),rest:1,curl:t*t},t)
  expect(step(feet(0),feet(dt))).toBeLessThan(.025)
})

it('reaches for the board while the arms are still balancing',()=>{
  const reach=(t:number)=>points(sit(0,0,0),t,{
    board:{x:0,y:0,z:0,roll:0,bearing:0,pitch:0},
    ride:.25,grip:t*t,hold:0,turn:0,length:1.25,seated:0,
  })
  expect(step(reach(0),reach(dt))).toBeLessThan(.025)
})

// A smooth change of angle alone can still put the snout through the
// ramp. Follow the actual bones on both banks for a day. Also give each
// animal both crossings at 60 Hz, including those that stay home today.
it.each([373048,558900,907400])('keeps the head, chest and hands above the ramp and sand on Desert %i',seed=>{
  const data=sharedTerrain(seed,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
  const sampler=new HeightSampler(data), {stillWater}=faunaGround(sampler,0)
  const ground=(x:number,z:number)=>sampler.heightAt(x,z)
  const sites=drain(territories({data,sampler,stillWater,liquidHeightAt:stillWater}))
  expect(sites).toHaveLength(2)
  const parts=['head','lower jaw','ribs','left fore paw','right fore paw'].map(n=>root.getObjectByName(n)!)
  parts.push(rig.jaw)
  const worst=()=>parts.map(()=>({depth:-Infinity,at:''}))
  const stone=worst(), sand=worst()
  const tail=Array.from({length:7},(_,i)=>root.getObjectByName('whip '+i)!)
  const tip=new T.Group()
  tip.position.x=-8.4
  tip.name='tail tip'
  rig.tailTip.add(tip)
  tail.push(tip)
  let lowest=Infinity, joint=''
  const point=new T.Vector3(), p=newPose(), saved=sunDayLength.value
  let samples=0
  try {
    sunDayLength.value=720
    for(const site of sites) {
      const game=schedule(site.seed,site,data.size)
      const {rock}=game
      const check=(m:Move,i:number,t:number)=>{
        const size=game.pack[i].coat.size
        stand(p,site,m,t+i*.029,ground,stillWater,undefined,rock,size)
        // Express the rig in the local coordinates of the ramp.
        root.position.set(m.u,p.y,m.v)
        root.rotation.y=-m.heading
        root.scale.setScalar(size)
        rig.pose(p,undefined,undefined,ground)
        root.updateMatrixWorld(true)
        for(const [j,part] of parts.entries()) {
          point.setFromMatrixPosition(part.matrixWorld)
          const at=world(site,point.x,point.z)
          const h=rock.topAt(point.x,point.z)
          const ramp=h===undefined ? -Infinity : site.y+h
          const soil=ground(at.x,at.z)
          const worst=ramp>=soil ? stone : sand
          const depth=Math.max(soil,ramp)-point.y
          if (!Number.isFinite(depth)) throw Error(part.name)
          if (depth>worst[j].depth) worst[j]={depth,at:[site.slot,i,t.toFixed(3),m.stage,m.u.toFixed(2),m.v.toFixed(2)].join('/')}
        }
        for (const bone of tail) {
          point.setFromMatrixPosition(bone.matrixWorld)
          const at=world(site,point.x,point.z)
          const gap=point.y-ground(at.x,at.z)
          if (gap<lowest) {
            lowest=gap
            joint=[site.slot,i,t.toFixed(3),bone.name].join('/')
          }
        }
        samples++
      }
      for(let frame=0;frame<720*4;frame++) {
        const t=first+frame/4
        play(game,t).moves.forEach((m,i)=>check(m,i,t))
      }
      const crossing=first+96.35
      check(play(game,crossing).moves[1],1,crossing)
      const {head,foot}=rock.ramp
      for(const {id} of game.pack) for(const sign of [1,-1]) {
        const start=sign===1 ? head.u-.46 : foot.u+.46
        for(let n=0;n*dt*.5<foot.u-head.u+.92;n++) {
          const m=sit(start+sign*n*dt*.5,0,sign===1 ? 0 : Math.PI)
          m.speed=.5
          check(m,id,first+n*dt)
        }
      }
    }
  } finally {
    sunDayLength.value=saved
    tip.removeFromParent()
    root.scale.setScalar(1)
    root.position.set(0,0,0)
    root.rotation.y=0
  }
  console.info('Lowest tail over sand',seed,(lowest*1000).toFixed(3),'mm',joint)
  expect(lowest).toBeGreaterThanOrEqual(0)
  for (const [surface,probes] of [['stone',stone],['sand',sand]] as const) {
    console.info('Desert clearance',seed,samples,surface,parts.map((b,i)=>
      b.name+' '+(Math.max(0,probes[i].depth)*1000).toFixed(2)+' mm '+probes[i].at).join(', '))
    // Stone permits one millimetre. On sand a paw must never go deeper
    // than on the live build at the same pose. Require zero penetration
    // apart from roundoff, so even a previously clear paw stays clear.
    expect(Math.max(...probes.map(w=>w.depth))).toBeLessThan(surface==='stone' ? .001 : 1e-6)
  }
})
