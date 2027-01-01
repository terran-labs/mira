import { expect, it } from 'vitest'
import { Group, Vector3 } from 'three/webgpu'
import { decodeCreatureEvent, encodeCreatureEvent } from '../../shared/creatureEvents'
import { drain } from '../../src/core/sliced'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { flamingo, plumages } from '../../src/world/creatures/drylandFauna/flamingos/model'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { lineDance } from '../../src/world/creatures/drylandFauna/flamingos/dance'
import { place, saltPool, shore, station } from '../../src/world/creatures/drylandFauna/flamingos/pool'
import { invitations } from '../../src/world/creatures/drylandFauna/flamingos/visits'
import { sharedTerrain } from './sharedTerrain'

function desert() {
  const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!),{sealed:true})
  const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
  const pool=drain(saltPool({data,sampler,stillWater,liquidHeightAt:stillWater}))!
  const land=(x:number,z:number)=>sampler.heightAt(x,z)
  return {pool,land,flock:()=>lineDance(pool,land,randomStream(data.seed^0x31a4))}
}

it('keeps the public flock wading and gives a returning observer the same curious pair',()=>{
  const {pool,land,flock}=desert()
  const car={...place(pool,0,7),y:pool.water+1.6,id:1,hull:2.2}
  const now=1800000040
  const local=invitations(pool)(now,[car])!
  const agreed=decodeCreatureEvent(encodeCreatureEvent(local))!
  const a=flock(),b=flock()
  a.update(now-1,[car])
  const homes=a.birds.map(bird=>{
    const u=station(bird.i),home=place(pool,u,shore(pool,u))
    expect(land(home.x,home.z)).toBeLessThan(pool.water)
    expect(land(home.x,home.z)).toBeGreaterThan(pool.water-.3)
    return home
  })
  for(let k=0;k<=240;k++) a.update(now+k/30,[car],local)
  b.update(now+8,[car],agreed)
  let curious=0
  for(const bird of a.birds) {
    const other=b.birds[bird.i],home=homes[bird.i]
    expect(Math.hypot(other.x-bird.x,other.z-bird.z)).toBeLessThan(.002)
    expect(other.pose.turn).toBeCloseTo(bird.pose.turn)
    if(Math.hypot(bird.x-home.x,bird.z-home.z)>.5) curious++
  }
  expect(curious).toBeGreaterThanOrEqual(2)
  for(let k=241;k<=600;k++) a.update(now+k/30,[car],k/30<local.end-now?local:undefined)
  for(const bird of a.birds) {
    const home=homes[bird.i]
    expect(Math.hypot(bird.x-home.x,bird.z-home.z)).toBeLessThan(.2)
  }
})

for(const parked of [false,true]) it(parked ?
  'bows the marching line around a parked vehicle at every frame rate' :
  'keeps the same steps and planted feet for a whole round at 20, 30 and 60 Hz',()=>{
  const {pool,flock}=desert()
  const car={...place(pool,0,0),y:pool.water+.75,id:2,hull:2.2}
  const cars=parked ? [car] : []
  const views=[60,30,20].map(rate=>{
    const dance=flock()
    const last=dance.birds.map(()=>({x:0,y:0,z:0,toes:[{x:0,z:0,down:false},{x:0,z:0,down:false}]}))
    return {rate,dance,last}
  })
  let gap=Infinity,spacing=Infinity,split=0,jump=0,skate=0,rings=0
  const ring=()=>{rings++}
  for(let k=0;k<=240*60;k++) {
    const t=1800000000+k/60
    for(const {rate,dance,last} of views) {
      if(k%(60/rate)) continue
      dance.update(t,cars,undefined,ring)
      for(const bird of dance.birds) {
        const {x,y,z,i,heading,pose}=bird,other=views[0].dance.birds[i],prev=last[i]
        split=Math.max(split,Math.abs(other.x-x)+Math.abs(other.z-z),Math.abs(pose.salute-other.pose.salute))
        if(k) jump=Math.max(jump,Math.hypot(x-prev.x,y-prev.y,z-prev.z))
        if(parked) gap=Math.min(gap,Math.hypot(x-car.x,z-car.z)-car.hull)
        prev.x=x; prev.y=y; prev.z=z
        if(i) spacing=Math.min(spacing,Math.hypot(x-dance.birds[i-1].x,z-dance.birds[i-1].z))
        for(let j=0;j<2;j++) {
          const p=pose.prints[j],toe=prev.toes[j]
          const c=bird.scale*Math.cos(heading),s=bird.scale*Math.sin(heading)
          const tx=x+c*p.at.x-s*p.at.z,tz=z+s*p.at.x+c*p.at.z
          const down=p.lift<1e-9 && !pose.tuck
          if(down && toe.down) skate=Math.max(skate,Math.hypot(tx-toe.x,tz-toe.z))
          toe.x=tx; toe.z=tz; toe.down=down
        }
      }
    }
  }
  expect(split).toBeLessThan(.001)
  expect(jump).toBeLessThan(.5)
  expect(spacing).toBeGreaterThan(.8)
  expect(gap).toBeGreaterThan(.35)
  expect(skate).toBeLessThan(.001)
  expect(rings).toBeGreaterThan(0)
})

it('feeds with the hips high and the inverted bill sweeping underwater toward its feet',()=>{
  const {pool,flock}=desert(),dance=flock()
  const root=new Group(),batch=new FaunaBatch(),palette=materials(false)
  try {
    const model=drain(flamingo({batch,palette,mobile:false,random:randomStream(558900)},root,plumages[0]))
    const hip=root.getObjectByName('right shin')!
    const position=new Vector3()
    model.pose({})
    const standing=hip.getWorldPosition(position).y
    const bill=new Vector3(),crown=new Vector3()
    let samples=0
    for(let second=32;second<112;second++) {
      dance.update(1800000000+second,[])
      for(const b of dance.birds) {
        if(b.pose.feed<1) continue
        model.pose(b.pose)
        const height=(pool.water-b.y)/b.scale
        const hips=hip.getWorldPosition(position).y
        model.bill.getWorldPosition(bill)
        model.head.localToWorld(crown.set(0,.05,0))
        expect(hips).toBeGreaterThanOrEqual(.9*standing)
        expect(bill.y).toBeLessThan(height)
        expect(crown.y).toBeGreaterThan(height)
        for(const foot of b.pose.prints) expect(bill.distanceTo(foot.at)).toBeLessThan(crown.distanceTo(foot.at))
        samples++
      }
    }
    expect(samples).toBeGreaterThan(0)
  } finally {
    batch.dispose()
    palette.dispose()
  }
})
