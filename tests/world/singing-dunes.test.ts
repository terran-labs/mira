import { afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { roomSeconds } from '../../src/core/clock'
import { duneGrains, grainFundamental, grainRate } from '../../src/audio/duneGrains'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { setWorldVehicles } from '../../src/world/people'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { CREATURE_ASIDE, CREATURE_PLANS, DUNE_SECONDS, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { duneTrack } from '../../src/world/dunes/track'
import { humEnvelope, modeOf, pressure, ridgeHeight, ridgeRise, sandEnvelope, wakeRise, waveSpeed } from '../../src/world/dunes/mode'
import { sandPeaks } from '../../src/world/terrain/duneRelief'
import { findFace, type Face } from '../../src/world/dunes/face'
import { dunePath } from '../../src/world/dunes/clearing'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { designedArrival } from '../../src/world/terrain/spawn'
import { territories } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { sharedTerrain } from './sharedTerrain'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { drain } from '../../src/core/sliced'
import { surf } from '../../src/world/creatures/drylandFauna/lizards/surf'
import { clearance, footprints, keepClear, makeRoom, stride, topSpeed } from '../../src/world/creatures/drylandFauna/lizards/traffic'
import { type Move } from '../../src/world/creatures/drylandFauna/lizards/motion'

const face:Face={x:0,z:0,y:10,dx:1,dz:0,foot:9,fall:7.3,span:Math.hypot(12,7.3)/4,seed:7,shelves:[],shore:false}
const ground=(x:number)=>10-x*.61
const car=(x:number,z=0)=>({id:8,x,y:ground(x)+.7,z,beam:1.37})

afterEach(()=>{setCreatureRoom(undefined);resetCreatureEvents()})

it('leaves sand along the nodes of the very wave the driver hears',()=>{
  for (const i of [0,1,2]) {
    const mode=modeOf(face.span,i)
    const p=(u:number,v:number)=>pressure(mode,u,v)
    const k=2*Math.PI*mode.frequency*face.span/waveSpeed, step=1e-5
    let min=Infinity,max=0
    for (let j=1;j<50;j++) {
      const u=j/50,v=.367
      const lap=(p(u+step,v)+p(u-step,v)+p(u,v+step)+p(u,v-step)-4*p(u,v))/step**2
      expect(Math.abs(lap/k**2+p(u,v))).toBeLessThan(.0001)
      const h=ridgeHeight(mode,u,v)
      min=Math.min(min,h); max=Math.max(max,h)
    }
    expect(max).toBeGreaterThan(min)
    expect(ridgeHeight(mode,0,0)).toBeLessThan(max)
  }
  for (const envelope of [sandEnvelope,humEnvelope]) {
    expect(envelope(0)).toBe(0)
    expect(envelope(3)).toBeGreaterThan(0)
    expect(envelope(DUNE_SECONDS)).toBe(0)
  }
})

it('keeps the moving wakes on the same height scale as the figure they leave',()=>{
  expect(sandPeaks.travel/sandPeaks.settled).toBeCloseTo(wakeRise/ridgeRise,6)
})

it('keeps the fundamental strongest while carrying the note in the upper partials on a phone',()=>{
  const sound=duneGrains(), period=grainRate/grainFundamental
  const harmonics=new Float64Array(8)
  let power=0
  for (let i=0;i<sound.length;i+=period) {
    for (let j=0;j<period;j++) power+=sound[i+j]**2
    for (let h=1;h<=harmonics.length;h++) {
      let s=0,c=0
      for (let j=0;j<period;j++) {
        const x=sound[i+j],a=h*2*Math.PI*j/period
        s+=x*Math.sin(a); c+=x*Math.cos(a)
      }
      harmonics[h-1]+=2*(s*s+c*c)/period
    }
  }
  expect(Number.isFinite(power)).toBe(true)
  expect(harmonics[0]).toBeGreaterThan(Math.max(...harmonics.slice(1)))
  // Counting all non-bass energy would let a silent phone pass on hiss alone.
  expect(harmonics.slice(3).reduce((a,b)=>a+b,0)).toBeGreaterThan(power*.01)
})

it('accepts downhill or traverse prints, and ignores climbing, stopped and airborne vehicles',()=>{
  for (const [v,ok] of [[car(1),true],[car(0,1),true],[car(-1),false],[car(0),false],[{...car(1),y:18},false]] as const) {
    const tick=duneTrack(face,2048,ground)
    tick(1,[car(0)])
    tick(1.1,[v])
    expect(!!tick(1.2,[])).toBe(ok)
  }
})

it('follows one grounded tyre on steep sand and ignores dangling or changing wheels',()=>{
  const tyre=(x:number,grounded:boolean)=>({grounded,point:new T.Vector3(x,ground(x),0),normal:new T.Vector3(0,1,0),slip:0})
  const high=(x:number)=>({...car(x),y:ground(x)+1.9,wheelEffects:[tyre(x,true)]})
  const tick=duneTrack(face,2048,ground)
  tick(1,[high(0)])
  tick(1.1,[high(1)])
  expect(tick(1.2,[])).toBeDefined()
  for (const switchFeet of [false,true]) {
    const jump=duneTrack(face,2048,ground)
    jump(1,[{...car(0),wheelEffects:[tyre(0,true),tyre(1,false)]}])
    jump(1.1,[{...car(1),wheelEffects:[tyre(1,false),tyre(1,switchFeet)]}])
    expect(jump(1.2,[])).toBeUndefined()
  }
})

it('holds one patch for the room and reconstructs the same mode from the welcome',()=>{
  const records:CreatureEvent[]=[]
  setCreatureRoom({active:()=>true,speaksFor:id=>id===8,send:e=>records.push(e)})
  const a=duneTrack(face,2048,ground)
  a(20,[car(-2)])
  expect(a(20.1,[car(-1)])).toBeUndefined()
  expect(records).toHaveLength(1)
  const wire=encodeCreatureEvent(records[0])
  const event=decodeCreatureEvent(wire)!
  expect(event).toEqual(records[0])
  expect(event.plan).toBe(CREATURE_PLANS.singingDunes)
  expect(event.kind).toBe(CREATURE_ASIDE)
  for (const bad of [wire.slice(0,9),[...wire.slice(0,11),768],[...wire.slice(0,9),0,0,1]]) expect(decodeCreatureEvent(bad)).toBeNull()
  resetCreatureEvents([event])
  expect(a(event.start-.01,[])).toBeUndefined()
  const at=a(event.start+4,[car(0)])
  expect(at).toBeDefined()
  expect(a(event.start+4,[car(2)])).toEqual(at)
  const b=duneTrack(face,2048,ground)
  expect(b(event.start+4,[])).toEqual(at)
  expect(records).toHaveLength(1)
  expect(b(event.end,[])).toBeUndefined()
})

it('brings all three riders down on their stones and back to play, clear of a parked and a passing vehicle',()=>{
  const tick=duneTrack(face,2048,ground)
  tick(1,[car(0)])
  tick(1.1,[car(1)])
  const song=tick(1.2,[])!
  const h=(m:Move)=>ground(m.u)+m.hop
  const previous:Move[]=[]
  const range=[0,1,2].map(()=>({min:Infinity,max:-Infinity}))
  let least=Infinity, fastest=0
  for (let frame=0;frame<=DUNE_SECONDS*30;frame++) {
    const t=song.start+frame/30
    const hulls=footprints(face,[{...car(2),long:2},{...car(5,(frame-260)*.2),id:4,vz:6}],2048)
    for (let i=0;i<3;i++) {
      const {move:m,board}=surf(face,i,t,song)
      if (board>.8) {
        range[i].min=Math.min(range[i].min,m.u)
        range[i].max=Math.max(range[i].max,m.u)
      }
      if (frame===DUNE_SECONDS*30) expect(m).toEqual(surf(face,i,t).move)
      makeRoom(m,hulls)
      if (previous[i]) stride(m,previous[i],1/30,hulls,h)
      keepClear(m,hulls)
      least=Math.min(least,...hulls.map(c=>clearance(c,m.u,m.v)))
      fastest=Math.max(fastest,m.speed)
      previous[i]=m
    }
  }
  expect(least).toBeGreaterThan(.5)
  expect(fastest).toBeLessThanOrEqual(topSpeed)
  for (const r of range) { expect(r.min).toBeLessThan(0); expect(r.max).toBeGreaterThan(0) }
})

it('mounts a trio on an open bank, holds their ride during pause and drops their stones on leaving',()=>{
  // An isolated, dry bank with flat sand at both ends. No seed is obliged to have one.
  const desert=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
  const n=257,cell=4,size=(n-1)*cell
  const heights=Float32Array.from({length:n*n},(_,k)=>30-.68*Math.max(-8,Math.min(8,(k%n)*cell-size/2-180)))
  const data={...desert,size,cell,resolution:n,heights,spaceBases:[],volcanic:new Float32Array(n*n),
    roadDist:new Float32Array(n*n).fill(100),layout:{...desert.layout,spawns:[{...desert.layout.spawns[0],x:0,z:0}]}}
  const sampler=new HeightSampler(data)
  const scene=new T.Scene(),camera=new T.PerspectiveCamera()
  const game={scene,camera,isPaused:false}
  const ctx={game:game as Game,data,sampler,liquidHeightAt:()=>0}
  const site=drain(findFace(ctx))!
  expect(site).toBeDefined()
  expect(drain(findFace({...ctx,liquidHeightAt:()=>100}))).toBeUndefined()
  camera.position.set(site.x,site.y+2,site.z)
  let time=31
  setDayClock(()=>time)
  const driver={id:8,x:site.x,y:site.y+.6,z:site.z}
  setWorldVehicles(()=>[driver])
  const system=drain(LIZARDS.create(ctx))
  try {
    const top=scene.getObjectByName('Desert Lizards')!
    const {riders}=top.userData.fauna
    expect(riders.animals).toHaveLength(3)
    const path=dunePath(data)!
    expect(path.overlaps(site.x+size,site.z,.12)).toBe(true)
    expect(path.overlaps(site.x,site.z+40,.12)).toBe(false)
    driver.x+=1
    driver.y=sampler.heightAt(driver.x,driver.z)+.6
    system.update(time+=.1)
    driver.x+=60
    system.update(time+=8)
    const stones=scene.getObjectByName('Skimming stones') as T.InstancedMesh
    expect(stones.visible).toBe(true)
    expect(stones.count).toBe(3)
    expect(dunePath(data)).toBe(path)
    const before=stones.instanceMatrix.array.slice()
    expect(before.every(Number.isFinite)).toBe(true)
    game.isPaused=true
    system.update(time+=35)
    expect(stones.instanceMatrix.array).toEqual(before)
    game.isPaused=false
    system.update(time+=1)
    expect(stones.visible).toBe(false)
    console.info('Riders',riders.batch.triangles,'stones',stones.geometry.index!.count*stones.count/3,'triangles')
  } finally {
    system.dispose()
    setWorldVehicles(()=>[])
    setDayClock(roomSeconds)
  }
  expect(scene.getObjectByName('Skimming stones')).toBeUndefined()
  expect(dunePath(data)).toBeUndefined()
})

it.each([558900,856324,540219])('selects only dry accessible faces on Desert %i',seed=>{
  const data=sharedTerrain(seed,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
  const sampler=new HeightSampler(data), {stillWater}=faunaGround(sampler,0)
  const ctx={data,sampler,stillWater,liquidHeightAt:stillWater}
  const courts=drain(territories(ctx))
  const site=drain(findFace(ctx,courts))
  console.info('Dune survey',JSON.stringify({seed,pad:designedArrival(sampler),site}))
  expect(drain(findFace({...ctx,bare:()=>false}))).toBeUndefined()
  if (!site) return
  expect(drain(findFace(ctx,courts))).toEqual(site)
  const {x,z,dx,dz,foot}=site
  expect(site.fall).toBeGreaterThan(0)
  for (let u=-6;u<=foot+2;u++) {
    const a=x+dx*u,b=z+dz*u
    expect(sampler.heightAt(a,b)).toBeGreaterThan(stillWater(a,b))
  }
})
