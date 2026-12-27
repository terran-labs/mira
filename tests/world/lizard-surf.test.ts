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
          for(const side of ['left','right']) foot=Math.max(foot,Math.abs(gap(side+' hind paw')))
          // Follow the underside from the thick root of the tail to its
          // tip. Beyond the leaf the only possible contact is the slope.
          for (const [i,radius] of [3.6,3.1,2.4,1.9,1.45,1,.68,.1].entries()) {
            const node=root.getObjectByName('whip '+Math.min(i,6))!
            const local=new T.Vector3(i===7 ? -8.4 : 0,0,0)
            const v=node.localToWorld(local),thick=radius*root.scale.x*.01
            tail=Math.min(tail,v.y-h(v.x,v.z)-thick)
            tail=Math.min(tail,bladeGap(v)-thick)
          }
        }
      }
      console.info('Rust contact in metres',{hand,foot,crest,tail})
      expect(hand).toBeLessThan(.01)
      expect(crest).toBeLessThanOrEqual(0)
      expect(foot).toBeLessThan(.01)
      expect(tail).toBeGreaterThan(0)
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
