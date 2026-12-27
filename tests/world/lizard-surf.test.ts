import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { schedule, period, tagRound, outings } from '../../src/world/creatures/drylandFauna/lizards/games'
import { paddleStands } from '../../src/world/creatures/drylandFauna/lizards/grove'
import { territories, world } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { paddleGeometry, shedding } from '../../src/world/creatures/drylandFauna/lizards/paddles'
import { descent, leafOuting } from '../../src/world/creatures/drylandFauna/lizards/surf'
import { sharedTerrain } from './sharedTerrain'

function slope() {
  const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
  const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
  const ctx={data,sampler,stillWater,liquidHeightAt:stillWater}
  const {slides}=drain(paddleStands(ctx,drain(territories(ctx))))
  const [site,slide]=[...slides][0]
  const h=(x:number,z:number)=>sampler.heightAt(x,z)
  const games=schedule(site.seed,site)
  const outing=leafOuting(site,slide,games,h)!
  return {ctx,site,slide,h,games,outing}
}

describe('Surfing a fallen paddle leaf',()=>{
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
    const last=o.sample(end-.0001,0)!.move,next=games.choice(outings).seats[o.id]
    expect(last.u).toBeCloseTo(next.u)
    expect(last.v).toBeCloseTo(next.v)
    expect(o.sample(end,0)).toBeUndefined()
    console.info('Leaf ride',{travel,peak,seconds:stop-launch,jump})
  })

  it('lifts with both hands, clears the casque and plants both hind paws on the moving blade',()=>{
    const {ctx,site,h,outing:o}=slope()
    let clock=0
    setDayClock(()=>clock)
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    camera.position.set(site.x,site.y+1,site.z)
    const system=drain(LIZARDS.create({...ctx,game:{scene,camera} as Game}))
    const geometry=paddleGeometry(0)
    const pos=geometry.getAttribute('position'),tri=geometry.getIndex()!
    const a=new T.Vector3(),b=a.clone(),c=a.clone(),hit=a.clone(),ray=new T.Ray()
    const centre=a.clone(),inverse=new T.Quaternion()
    try {
      const g=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups.find((v:{outing:unknown})=>v.outing)
      const root=g.animals[o.id].root as T.Group
      const length=o.fan.length
      // Intersect the actual triangles independently of the rig's analytic surface.
      function gap(joint:string,x=0,y=0) {
        const p=root.getObjectByName(joint)!.localToWorld(new T.Vector3(x,y,0))
          .sub(centre).applyQuaternion(inverse).divideScalar(length)
        ray.origin.set(p.x,1,p.z)
        ray.direction.set(0,-1,0)
        for (let j=0;j<tri.count;j+=3) {
          a.fromBufferAttribute(pos,tri.getX(j))
          b.fromBufferAttribute(pos,tri.getX(j+1))
          c.fromBufferAttribute(pos,tri.getX(j+2))
          if (ray.intersectTriangle(a,b,c,false,hit)) return (p.y-hit.y)*length
        }
        throw new Error(joint+' missed the leaf at '+clock)
      }
      let hand=0,foot=0,crest=-Infinity
      for (const t of [11.5,12.1,12.6,14,o.climb,37,41, ...Array.from({length:41},(_,i)=>o.launch+(o.stop-o.launch)*i/40)]) {
        clock=t
        system.update(t)
        const leaf=g.outing.harvest.board
        centre.set(leaf.x,leaf.y,leaf.z)
        inverse.setFromEuler(new T.Euler(leaf.roll,-leaf.bearing,leaf.pitch,'YZX')).invert()
        if (t<o.launch) {
          for(const side of ['left','right']) hand=Math.max(hand,Math.abs(gap(side+' fore paw',5,.12)))
          if (t>=12.6) crest=Math.max(crest,gap('head',-6.7,9),gap('head',-4,8.5),gap('head',2,5.5))
        } else {
          expect(leaf.y).toBeLessThanOrEqual(h(leaf.x,leaf.z))
          for(const side of ['left','right']) foot=Math.max(foot,Math.abs(gap(side+' hind paw')))
        }
      }
      console.info('Rust contact in metres',{hand,foot,crest})
      expect(hand).toBeLessThan(.01)
      expect(crest).toBeLessThanOrEqual(0)
      expect(foot).toBeLessThan(.01)
    } finally {
      geometry.dispose()
      system.dispose()
      setDayClock(()=>Date.now()/1000)
    }
  })

  it('holds the rider and board through pause and shows a late arrival the same turn',()=>{
    const {ctx,site,outing:o}=slope()
    let clock=period*7+o.launch
    setDayClock(()=>clock)
    function mount() {
      const scene=new T.Scene(),camera=new T.PerspectiveCamera()
      camera.position.set(site.x,site.y+1,site.z)
      const game={scene,camera,isPaused:false}
      const system=drain(LIZARDS.create({...ctx,game:game as Game}))
      const group=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups.find((g:{outing:unknown})=>g.outing)
      const root=group.animals[o.id].root as T.Group
      function pose() {
        expect(root.visible).toBe(true)
        const points:number[]=[]
        for (const name of ['head','left fore paw','right hind paw','whip 6'])
          points.push(...root.getObjectByName(name)!.getWorldPosition(new T.Vector3()).toArray())
        expect(points.every(Number.isFinite)).toBe(true)
        return {points,board:{...group.outing.harvest.board}}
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
