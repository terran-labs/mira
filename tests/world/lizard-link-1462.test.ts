import * as T from 'three/webgpu'
import { sunSpatialScale } from '../../shared/params'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'
import { sunDayLength } from '../../src/world/sky/dayParams'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { MEET_LATER, MEET_NEAREST, meetThrough, meetView } from '../../src/world/creatures/meet'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { period } from '../../src/world/creatures/drylandFauna/lizards/games'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { sharedTerrain } from './sharedTerrain'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { slabObstacles } from '../../src/world/creatures/drylandFauna/lizards/slab'

beforeEach(()=>{
  const hour=sunTimeOfDay.value,day=sunDayLength.value,scale=sunSpatialScale.value
  sunSpatialScale.value=0
  sunTimeOfDay.value=9
  sunDayLength.value=0
  return ()=>{ sunDayLength.value=day; sunTimeOfDay.value=hour; sunSpatialScale.value=scale }
})

// The posed model runs from the snout to 8.4 cm past the last tail joint.
function ends(a:T.Object3D,eye:Parameters<typeof meetThrough>[0],aspect:number,size:number) {
  const project=(joint:string,x:number)=>{
    const p=a.getObjectByName(joint)!.localToWorld(new T.Vector3(x,0,0))
    return meetThrough(eye,p.x,p.y,p.z,aspect,size)
  }
  return [project('head',10),project('whip 6',-8.4)]
}

// A start tested against sand alone could pass while every actual visit
// fell back to the chase camera, with the Buggy hiding the family.
describe('Arriving beside the oasis',()=>{
  const screens=[1600/900,915/412,390/844]
  it('keeps framing the whole family unless the visit names a pair',()=>{
    const view={entry:{x:0,z:16},eye:{x:0,y:1.4,z:3},aim:{x:0,y:.1,z:0}}
    const ground={heightAt:()=>0,liquidHeightAt:()=>-Infinity,lavaAt:()=>false,upAt:()=>1}
    const pair=[{x:-.34,z:0},{x:.34,z:0}], all=[...pair,{x:2.4,z:0}]
    const family=meetView(view,all,ground,390/844)
    expect(family?.pose?.z).toBeGreaterThan(view.eye.z)
    expect(family).toEqual(meetView({...view,subjects:all},pair,ground,390/844))
    expect(meetView({...view,subjects:pair},all,ground,390/844)).toEqual(meetView(view,pair,ground,390/844))
    const residents=pair.map(p=>({...p,long:.9}))
    expect(meetView({...view,subjects:residents},all,ground,390/844)?.pose?.z).toBe(view.eye.z)
  })

  it.each([907400,558900,1,2,3])('sees across the deck from both links in Desert %i',seed=>{
    const data=sharedTerrain(seed,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    let now=126
    setDayClock(()=>now)
    const fauna=drain(LIZARDS.create({data,sampler,stillWater,liquidHeightAt:stillWater,game:{scene,camera} as Game}))
    try {
      // Keep both the production solid grid and static list. Supply
      // only the sampler, fauna and inactive scenery of other worlds.
      const inactive={active:false}, marker:never[]=[]
      const terrain:ProceduralTerrain=Object.assign(Object.create(ProceduralTerrain.prototype),{
        data,sampler,fauna,version:1,playerBases:marker,moonMarker:{obstacles:()=>marker},
        grottos:{solidWithin:()=>false},seabed:{kelpWithin:()=>false},
        marsRocks:inactive,outcroppings:inactive,lakeFloor:inactive,
        heightAt:sampler.heightAt.bind(sampler),normalAt:sampler.normalAt.bind(sampler),
        liquidHeightAt:stillWater,liquidKindAt:()=>'water',
      })
      const discs=slabObstacles(data)!
      const deck=discs.find(o=>o.deck)!, wall=discs.find(o=>!o.deck)!
      expect(terrain.meetClear(deck.x,deck.z,.3)).toBe(false)
      expect(terrain.meetClear(deck.x,deck.z,.3,deck.topY-.05)).toBe(false)
      expect(terrain.meetClear(deck.x,deck.z,.3,deck.topY+.15)).toBe(true)
      expect(terrain.meetClear(wall.x,wall.z,.3,wall.topY+.15)).toBe(false)
      for(const name of ['desert-lizard','lizard-surf']) for(const aspect of screens) {
        const say=seed+' '+name+' '+aspect
        now=126-MEET_LATER
        const parking=terrain.meetStart(name,aspect)?.position
        if (!parking) throw Error('No place for the Buggy at '+say)
        now=126
        const start=terrain.meetStart(name,aspect,[],0,parking)
        if (!start?.position || !start.pose) throw Error('Chase camera instead of a meeting lens at '+say)
        const eye=start.pose
        if(name==='desert-lizard') {
          expect(start.follow,say).toBeUndefined()
          camera.position.set(eye.x,eye.y,eye.z)
          fauna.update(now)
          const residents:T.Object3D[]=[]
          scene.traverse(a=>{if(a.visible && /^Desert lizard [0-3]$/.test(a.name)) residents.push(a)})
          const distance=(a:T.Object3D)=>Math.hypot(a.position.x-eye.x,a.position.z-eye.z)
          const subjects=fauna.whereabouts!(name,now)!.about!().view?.subjects
          expect(subjects,say).toHaveLength(2)
          const pair=residents.filter(a=>subjects!.some(p=>Math.hypot(
            a.position.x-p.x,a.position.z-p.z)<.01)).sort((a,b)=>distance(a)-distance(b))
          expect(pair,say).toHaveLength(2)
          expect(distance(pair[0]),say).toBeCloseTo(Math.min(...residents.map(distance)),2)
          for(const a of pair) {
            const [nose,tail]=ends(a,eye,aspect,data.size)
            for(const point of [nose,tail]) {
              expect(point.ahead,say).toBeGreaterThan(0)
              expect(Math.abs(point.at-.5),say).toBeLessThan(.5)
              expect(Math.abs(point.up-.5),say).toBeLessThan(.44)
            }
            if(a===pair[0]) {
              const share=Math.abs(nose.at-tail.at)
              console.info('Nearest',say,a.name,distance(a),share)
              if(aspect<1) expect(share,say).toBeGreaterThanOrEqual(1/6)
              if(aspect===16/9) expect(share,say).toBeGreaterThanOrEqual(1/9)
            }
          }
        }
        const names=name==='desert-lizard' ? [name,name+':1',name+':2',name+':3'] : [start.follow??name]
        const guides=names.map(n=>fauna.whereabouts!(n,now)!)
        const off=(a:{x:number;z:number})=>Math.hypot(eye.x-a.x,eye.z-a.z)
        const guide=guides.sort((a,b)=>off(a)-off(b))[0]
        const distance=Math.hypot(eye.x-guide.x,eye.z-guide.z)
        expect(distance,say).toBeGreaterThanOrEqual((name==='desert-lizard' ? 2.5 : MEET_NEAREST)-.01)
        expect(distance,say).toBeLessThanOrEqual(6)
        const chest=guide.y+guide.tall!*.5
        const body=meetThrough(eye,guide.x,chest,guide.z,aspect,data.size)
        expect(body.ahead,say).toBeGreaterThan(0)
        expect(Math.abs(body.at-.5),say).toBeLessThan(.45)
        expect(Math.abs(body.up-.5),say).toBeLessThan(.45)
        // Sample the line between lens and chest against the same
        // solids, and the real footprint of the parked vehicle.
        for (let i=0;i<=16;i++) {
          const f=i/16, x=eye.x+(guide.x-eye.x)*f,z=eye.z+(guide.z-eye.z)*f
          expect(terrain.meetClear(x,z,.15,eye.y+(chest-eye.y)*f),say).toBe(true)
          expect(Math.hypot(parking.x-x,parking.z-z),say).toBeGreaterThan(2.6)
        }
      }
      if (seed===907400) {
        // A held view cannot follow a resident who goes for a swim.
        // Keep at least one whole lizard on screen through the changeover.
        for(const aspect of screens) for(let t=0;t<period;t+=period/24) {
          now=t-MEET_LATER
          const parked=terrain.meetStart('desert-lizard',aspect)?.position
          now=t
          const start=parked && terrain.meetStart('desert-lizard',aspect,[],0,parked)
          if(!start?.position || !start.pose) throw Error('No home view at '+t+' on '+aspect)
          const eye=start.pose
          camera.position.set(eye.x,eye.y,eye.z)
          for(const age of [0,6]) {
            now=t+age
            fauna.update(now)
            let widest=0
            scene.traverseVisible(a=>{
              if(!/^Desert lizard [0-3]$/.test(a.name)) return
              const [nose,tail]=ends(a,eye,aspect,data.size)
              if([nose,tail].every(p=>p.ahead>0 && p.at>0 && p.at<1 && p.up>0 && p.up<1))
                widest=Math.max(widest,Math.abs(nose.at-tail.at))
            })
            expect(widest,'No whole resident at '+now+' on '+aspect).toBeGreaterThan(0)
          }
        }
      }
      if (seed===907400 || seed===558900) {
        sunTimeOfDay.value=22
        now+=1
        const names=['desert-lizard','desert-lizard:1','desert-lizard:2','desert-lizard:3']
        const sleepers=names.map(n=>fauna.whereabouts!(n,now)!)
        const aim=sleepers[0].about!().view!.aim
        const near=sleepers.filter(p=>Math.hypot(p.x-aim.x,p.z-aim.z)<.3)
        expect(near).toHaveLength(2)
        for (const aspect of screens) {
          const night=terrain.meetStart('desert-lizard',aspect)
          const say=seed+' night '+aspect
          if (!night?.position || !night.pose || night.follow) throw Error('No fixed view of the bunks on '+say)
          for (const p of near) {
            const body=meetThrough(night.pose,p.x,p.y+.08,p.z,aspect,data.size)
            expect(body.ahead,say).toBeGreaterThan(0)
            expect(Math.abs(body.at-.5),say).toBeLessThan(.45)
            expect(Math.abs(body.up-.5),say).toBeLessThan(.45)
          }
        }
      }
    } finally {
      fauna.dispose()
      setDayClock(()=>Date.now()/1000)
    }
  })
})
