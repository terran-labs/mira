import { expect, it } from 'vitest'
import { parkedHulls, ValleyPassage } from '../../src/world/creatures/worldFauna/valleyTraffic'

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
