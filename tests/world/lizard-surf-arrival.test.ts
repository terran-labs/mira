import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { lizardOffset, sunSpatialScale } from '../../shared/params'
import { flashSwitches } from '../../src/core/flashSwitches'
import type { Game } from '../../src/core/Game'
import { linkCameraHold } from '../../src/core/linkCamera'
import { drain } from '../../src/core/sliced'
import type { MeetPose } from '../../src/world/Terrain'
import { setWorldPeople } from '../../src/world/people'
import { sunTimeOfDay, sunDayLength, sunDayEpoch } from '../../src/world/sky/skyParams'
import { effectiveDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { meetThrough } from '../../src/world/creatures/meet'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { settleDesertFlora } from '../../src/world/terrain/biomeFlora/desertLayout'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { period } from '../../src/world/creatures/drylandFauna/lizards/games'
import { sharedTerrain } from './sharedTerrain'

const aspect=1600/900

// Start in a quiet part of the day. Let the cover stay down for longer
// than the entire ride, then use the lens that actually follows the guide.
function visit(seed:number,occupied=false,online=false) {
  const data=sharedTerrain(seed,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!),{sealed:true})
  const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
  const forest=forestOccupancy(data)
  const {space}=drain(settleDesertFlora(sampler,stillWater))
  const clear=(x:number,z:number,r:number)=>!forest.overlaps(x,z,r)
  const scene=new T.Scene(),camera=new T.PerspectiveCamera()
  const entry={scene,camera,worldInView:false}
  let now=1798420000+seed
  const saved=[sunTimeOfDay.value,sunDayLength.value,sunSpatialScale.value,sunDayEpoch.value,lizardOffset.value]
  const old=flashSwitches.meet
  flashSwitches.meet='lizard-surf'
  setDayClock(()=>now)
  sunSpatialScale.value=0
  sunDayEpoch.value=now
  sunDayLength.value=effectiveDayLength(-1,'desert')
  sunTimeOfDay.value=11
  lizardOffset.value=occupied ? 6 : 0
  const others=occupied ? [{id:2,x:2,y:3,z:2}] : []
  setWorldPeople(()=>[{id:1,x:0,y:3,z:0},...others])
  if(online) setCreatureRoom({active:()=>true,speaksFor:id=>id===1,send:e=>{
    expect(Math.abs(e.start-now)).toBeLessThan(2)
    receiveCreatureEvent(e)
  }})
  const fauna=drain(LIZARDS.create({data,sampler,stillWater,liquidHeightAt:stillWater,clear,bare:clear,
    desertPlants:space,game:entry as Game}))
  try {
    const inactive={active:false}, marker:never[]=[]
    const terrain:ProceduralTerrain=Object.assign(Object.create(ProceduralTerrain.prototype),{
      data,sampler,fauna,version:1,playerBases:marker,moonMarker:{obstacles:()=>marker},
      grottos:{solidWithin:()=>false},seabed:{kelpWithin:()=>false},
      marsRocks:inactive,outcroppings:inactive,lakeFloor:inactive,
      heightAt:sampler.heightAt.bind(sampler),normalAt:sampler.normalAt.bind(sampler),
      liquidHeightAt:stillWater,liquidKindAt:()=>'water',
    })
    const name='lizard-surf'
    const parking=terrain.meetStart(name,aspect,others)?.position
    if(!parking) throw Error('No place for a visitor on '+seed)
    now+=19.5
    fauna.update(now)
    const start=terrain.meetStart(name,aspect,others,0,parking)
    if(!start?.position || !start.pose) throw Error('No lens on '+seed)
    const {x,y,z}=start.position
    setWorldPeople(()=>[{id:1,x,y,z,heading:start.heading,beam:1.1,long:2.2},...others])
    let eye:MeetPose=start.pose
    const hold=linkCameraHold({armHeld:true,holdArm(){},holdLine(){},releaseArm(){},
      holdPose(p){if(p) eye=p}},()=>data.size,{ground:terrain.heightAt,clear:terrain.meetClear.bind(terrain)})
    hold.take(start,0)
    entry.worldInView=true
    const {groups,slides}=scene.getObjectByName('Desert Lizards')!.userData.fauna
    const home=groups.find((g:{crew:unknown})=>g.crew)
    if(occupied) {
      fauna.update(now+=.1)
      expect(lizardOffset.value).toBe(6)
      expect(start.follow).toBeUndefined()
      expect(slides.get(home.site).plants.some((p:T.Vector3)=>Math.hypot(p.x-eye.x,p.z-eye.z)<6)).toBe(true)
      return
    }
    let largest=0,delay=Infinity
    for(let frame=0;frame<=5*15;frame++) {
      now+=1/15
      camera.position.set(eye.x,eye.y,eye.z)
      fauna.update(now)
      hold.step(1/15,1,x,z,false,start.follow ? terrain.meetWhere(start.follow) : undefined)
      if(!hold.posed) break
      for(const {run,trip} of home.crew.riders) {
        const age=(now+lizardOffset.value)%period-run.launch
        if(!trip || age<.05 || trip.handling.ride<.95 || trip.move.speed<.1) continue
        const root=home.animals[run.id].root as T.Group
        if(!root.visible) continue
        const project=(joint:string,offset:number)=>{
          const p=root.getObjectByName(joint)!.localToWorld(new T.Vector3(offset,0,0))
          return meetThrough(eye,p.x,p.y,p.z,aspect,data.size)
        }
        const nose=project('head',10),tail=project('whip 6',-8.4)
        if(![nose,tail].every(p=>p.ahead>0 && p.at>0 && p.at<1 && p.up>0 && p.up<1)) continue
        largest=Math.max(largest,Math.hypot(1600*(nose.at-tail.at),900*(nose.up-tail.up)))
        if(largest>24) delay=Math.min(delay,frame/15)
      }
    }
    console.info('Surf visit',seed,delay,largest)
    expect(largest,'Visible rider by five seconds on '+seed).toBeGreaterThan(24)
  } finally {
    fauna.dispose()
    if(online) {resetCreatureEvents();setCreatureRoom(undefined)}
    setWorldPeople(()=>[])
    setDayClock(()=>Date.now()/1000)
    flashSwitches.meet=old
    ;[sunTimeOfDay.value,sunDayLength.value,sunSpatialScale.value,sunDayEpoch.value,lizardOffset.value]=saved
  }
}

it.each([558900,907400])('opens on a moving rider in Desert %i',seed=>visit(seed))
it('starts the ride with clearance on the real room clock',()=>visit(907400,false,true))
it('keeps the clock in an occupied room and looks out from the leaf stand',()=>visit(558900,true))
