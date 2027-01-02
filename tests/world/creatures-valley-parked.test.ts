import { expect, it } from 'vitest'
import { parkedHulls, ValleyPassage } from '../../src/world/creatures/worldFauna/valleyTraffic'

import type { CreatureGroup } from '../../src/world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { SIERRA_BANK_BEAVER, SWIMMING_BEAVER } from '../../src/world/creatures/worldFauna/speciesSmall'

const delta = (a:number,b:number)=>b-a
const buggy = { id:7,x:0,z:0,y:0,beam:1.37,tail:2.17,nose:2.05,heading:0 }
const parked = parkedHulls([],[buggy],()=>0)

it('keeps a stroke clear of a parked corner even when both ends miss it',()=>{
  const path = new ValleyPassage(delta), wet = ()=>true
  const before = {x:buggy.beam+.06,z:buggy.tail-.05}
  path.swim(1,parked,0,before,0,wet)
  const after = {x:buggy.beam-.08,z:buggy.tail+.02}
  path.swim(1.1,parked,0,after,0,wet)
  for (let i=0;i<=16;i++) {
    const x = before.x+(after.x-before.x)*i/16
    const z = before.z+(after.z-before.z)*i/16
    expect(x>=buggy.beam || z>=buggy.tail).toBe(true)
  }
})

it('keeps the same clearance across the world seam and returns to the route after departure',()=>{
  const path = new ValleyPassage((a,b)=>b-a-100*Math.round((b-a)/100))
  const car = parkedHulls([],[{...buggy,x:-49.9}],()=>0)
  const at = {x:49.9,z:0}
  for (let frame=0;frame<100;frame++) {
    at.x=49.9; at.z=0
    path.swim(frame/20,frame<20 ? car : [],.5,at,0,()=>true)
    if (frame<20) expect(Math.abs(at.x-50.1)>=buggy.beam+.5 || Math.abs(at.z)>=buggy.nose+.5).toBe(true)
  }
  expect(at.x).toBeCloseTo(49.9)
  expect(at.z).toBeCloseTo(0)
})

const flat = ()=>0, open = ()=>true
function shoreline() {
  const member = {spec:SIERRA_BANK_BEAVER.members[0],seed:9,x:0,z:0,hx:1,hz:0,legs:[]}
  const group:CreatureGroup = {id:4,stops:[],cycle:60,phase:0,members:[member]}
  const path = new ValleyPassage(delta), p = newCreaturePose(4)
  return (t:number,cars=parked,land=open)=>{
    creaturePose({groups:[group]},0,0,t,flat,p)
    return path.walk(t,cars,.42,p,group,0,flat,land) ? {x:p.x,z:p.z} : undefined
  }
}

it('finds the same safe bank on a late join, and walks home even without a planning grid',()=>{
  const second={...buggy,id:8,x:3}, cars=parkedHulls([],[buggy,second],()=>0)
  const watched=shoreline(), late=shoreline()
  const at=watched(0,cars)!
  expect(at.x < -buggy.beam || Math.abs(at.z)>buggy.nose).toBe(true)
  expect(watched(9,cars)).toEqual(at)
  expect(late(9,[...cars].reverse())).toEqual(at)
  let before=at
  for (let i=1;i<=600;i++) {
    const next=watched(9+i/20,[])!
    expect(Math.hypot(next.x-before.x,next.z-before.z)).toBeLessThanOrEqual(SIERRA_BANK_BEAVER.members[0].species.walk.speed/20+1e-6)
    before=next
  }
  expect(before).toEqual({x:0,z:0})
})

it('never falls back inside a hull when every way out is blocked',()=>{
  const land=shoreline(), water=new ValleyPassage(delta), p={x:0,y:0,z:0}
  expect(land(1,parked,()=>false)).toBeUndefined()
  expect(water.swim(1,parked,0,p,0,()=>false)).toBe(false)
  expect(land(1.1,[])).toEqual({x:0,z:0})
  expect(water.swim(1.1,[],0,p,0,open)).toBe(true)
})

it('leaves a newly covered print at walking speed and stays clear of the first car',()=>{
  const step=shoreline(), at=step(0)!
  const cars=parkedHulls([],[buggy,{...buggy,...at,id:8}],()=>0)
  let before=at
  for (let i=1;i<=260;i++) {
    const next=step(i/20,cars)!
    expect(Math.hypot(next.x-before.x,next.z-before.z)).toBeLessThanOrEqual(SIERRA_BANK_BEAVER.members[0].species.walk.speed/20+1e-6)
    expect(Math.abs(next.x)>=buggy.beam || Math.abs(next.z)>=buggy.nose).toBe(true)
    before=next
  }
  expect(Math.hypot(before.x-at.x,before.z-at.z)).toBeGreaterThan(buggy.beam)
})

it('tests a dive at its actual depth and a deflected stroke along its length',()=>{
  const path=new ValleyPassage(delta), dive=parkedHulls([],[{...buggy,y:-4}],()=>0)
  const deep={x:-1.45,y:-4,z:0}
  path.swim(0,dive,0,deep,0,open)
  const next={x:-1.20,y:-4,z:0}
  path.swim(.2,dive,0,next,0,open)
  expect(next.x).toBeLessThanOrEqual(-buggy.beam)
  // Both endpoints clear a narrow shoal. The belly cannot cross it.
  const shoal=(x:number)=>x<next.x+.04 || x>next.x+.13
  const last={x:next.x+.3,y:-4,z:next.z}
  path.swim(.4,[],0,last,0,shoal)
  expect(last.x).toBeLessThan(next.x+.04)
})

it('steers back across a wrapping seam by the short way',()=>{
  const path=new ValleyPassage((a,b)=>b-a-100*Math.round((b-a)/100))
  const at={x:49.85,z:0}, vehicle=parkedHulls([],[{...buggy,x:-48.7}],()=>0)
  path.swim(0,[],0,at,0,open)
  path.swim(.05,vehicle,0,{x:-49.8,z:0},0,open)
  const next={x:-49.8,z:0}
  path.swim(.1,[],0,next,0,open)
  expect(next.x).toBeGreaterThan(at.x)
})

it('spends one swimming stroke on the whole exit, including the change in depth',()=>{
  const speed=SWIMMING_BEAVER.fast.speed
  const path=new ValleyPassage(delta,speed)
  const start={x:0,y:0,z:0}
  path.swim(0,[],.45,start,0,open)
  let previous=start
  for (let frame=1;frame<=300;frame++) {
    const point={x:0,y:-.6,z:0}
    const cars=frame<=150 ? parked : []
    path.swim(frame/20,cars,.45,point,0,open)
    expect(Math.hypot(point.x-previous.x,point.y-previous.y,point.z-previous.z)).toBeLessThanOrEqual(speed/20+1e-9)
    if (frame===150) expect(Math.abs(point.x)).toBeGreaterThan(buggy.beam)
    previous=point
  }
  expect(previous.x).toBeCloseTo(0)
  expect(previous.y).toBeCloseTo(-.6)
})

// The turtle stopped for good where the bed was in the way of every step down to its round (#2186).
it('swims on at its own depth where the bed is in the way down to its round',()=>{
  const path=new ValleyPassage(delta), at={x:-2,y:-.4,z:0}
  const shoal=(x:number,_z:number,y:number)=>y>=(x<2 ? -.45 : -5)
  path.swim(0,[],0,at,0,open)
  for (let frame=1;frame<=160;frame++) {
    Object.assign(at,{x:3,y:-1,z:0})
    path.swim(frame/20,frame<10 ? parked : [],0,at,0,shoal)
    if (at.x<2) expect(at.y).toBeGreaterThanOrEqual(-.45)
  }
  expect(at).toEqual({x:3,y:-1,z:0})
})
