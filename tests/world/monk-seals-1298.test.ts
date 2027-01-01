import { PerspectiveCamera, Scene } from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { drain } from '../../src/core/sliced'
import { meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { MONK_SEALS } from '../../src/world/creatures/monkSeals'
import { seaSkin } from '../../src/world/creatures/seaFauna/skin'
import { beachSteps, point, type Beach } from '../../src/world/creatures/monkSeals/beach'
import { loop, sealAt } from '../../src/world/creatures/monkSeals/round'
import { greeter } from '../../src/world/creatures/monkSeals/visit'
import { planTropicSea } from '../../src/world/creatures/seaFauna/world'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

let world: WorldFaunaContext, reef: ReturnType<typeof planTropicSea>
let b: Beach, other: Beach, height: (x:number,z:number)=>number
beforeAll(() => {
  applyPlanet('archipelago',8526,{nameSeed:1,fresh:true})
  const data = sharedTerrain(8526,currentTerrainSettings()), sampler = new HeightSampler(data)
  const forest = forestOccupancy(data), sea = worldLavaAltitude.value
  const clear = (x:number,z:number,r:number) => !forest.overlaps(x,z,r)
  const game = {scene:new Scene(),camera:new PerspectiveCamera()}
  world = {data,sampler,clear,game} as unknown as WorldFaunaContext
  reef = planTropicSea(data,{sea,seaKind:1,frozen:false})
  const {turtles} = reef
  b = drain(beachSteps(world,sea,turtles))!
  expect(b).toBeDefined()
  other = drain(beachSteps(world,sea,turtles))!
  expect([other.x,other.z]).toEqual([b.x,b.z])
  height = (x,z) => sampler.heightAt(x,z)
})

it('opens the public beach visit within reach of the curious seal on both screens', () => {
  const palette = seaSkin(false)
  const family = drain(MONK_SEALS.create(world,{plan:()=>reef,palette}))
  const ground: MeetGround = {
    size:b.size,clear:world.clear,heightAt:height,liquidHeightAt:()=>b.sea,lavaAt:()=>false,
    upAt:(x,z)=>world.sampler.normalAt(x,z,{x:0,y:1,z:0}).y,
  }
  const ask = (t:number) => family.whereabouts?.('monk-seals',t)
  const now = 1_800_000_000
  try {
    for (const aspect of [1.6,390/844]) {
      // The first player already has a fallback parking spot when the cover lifts.
      const start = meetReply('monk-seals',ask,now,ground,aspect,[],0,{x:b.x-23,z:b.z+8})
      if (!start?.position || !start.pose) throw new Error('Missing beach view')
      for (const after of [0,6]) for (const i of [0,1]) {
        const p = sealAt(b,i,now+after,height,[])
        const {at,up,ahead} = meetThrough(start.pose,p.x,p.y,p.z,aspect,b.size)
        expect(ahead>0 && at>0 && at<1 && up>0 && up<1).toBe(true)
      }
      const {x,z} = start.position
      expect(Math.hypot(x-b.x,z-b.z)).toBeGreaterThanOrEqual(8)
      expect(Math.hypot(x-b.x,z-b.z)).toBeLessThanOrEqual(15)
      expect(greeter(b,height)(now,[{id:1,x,z,y:height(x,z)+.65,hull:2.25}])).toBeDefined()
    }
  } finally {
    family.dispose()
    palette.dispose()
  }
})

it('keeps the pair and the elder clear without swapping sides as the Buggy circles (#1148)', () => {
  const beach: Beach = { ...b, ux:1, uz:0, x:0, z:0 }
  const ground = () => beach.sea+1
  const fps = 60, speed = 3
  // Cross the two bed axes from the recorded visit. At these distances
  // turning around the hull can at most double the visitor's lateral speed.
  for (const [member,time,u,v] of [[0,58,4.15,.65],[1,58,4.15,.65],[2,56.036,-4,-1.39]]) {
    let previous: ReturnType<typeof sealAt> | undefined
    for (let k=-6;k<=6;k++) {
      const along = k*speed/fps
      const car = {id:1,hull:2,x:member===2 ? u+along : u,z:member===2 ? v : v+along,y:ground()+1}
      const p = sealAt(beach,member,1_800_000_000+time+k/fps,ground,[car])
      expect(Math.hypot(p.x-car.x,p.z-car.z)).toBeGreaterThanOrEqual(car.hull+(member===1?.65:1.3))
      if (previous) expect(Math.hypot(p.x-previous.x,p.z-previous.z)).toBeLessThanOrEqual(2*speed/fps)
      previous = p
    }
  }
  // Circling the elder takes the car right over the pair's bed.
  const car = {id:1,hull:2,x:.953,z:.315,y:ground()+1}
  const [adult,pup,elder] = [0,1,2].map(i=>sealAt(beach,i,1_800_000_058,ground,[car]))
  for (const other of [adult,pup]) expect(Math.hypot(other.x-elder.x,other.z-elder.z)).toBeGreaterThan(2)
})

it('limits the sidestep through either bed and agrees with a new arrival after a stop (#1148)', () => {
  const beach = { ...b, ux:1, uz:0, x:0, z:0 }
  const ground = () => beach.sea+1
  const fps = 60
  for (const member of [0,1,2]) for (const speed of [5,12]) {
    const shift = {u:0,v:0}
    const [x,z] = member===2 ? [-4,1] : [-.14,.735]
    const car = {id:1,x,y:ground()+1,z,hull:2,vx:speed}
    let last: ReturnType<typeof sealAt> | undefined
    for (let k=-fps;k<=fps+1;k++) {
      car.x = x+speed*Math.min(k,1)/fps
      car.vx = k>1 ? 0 : speed
      const t = 1_800_000_058+k/fps
      const p = sealAt(beach,member,t,ground,[car],undefined,undefined,undefined,shift,last ? 1/fps : undefined)
      if (last) expect(Math.hypot(p.x-last.x,p.z-last.z)).toBeLessThan(.15)
      if (k===1) {
        const held = sealAt(beach,member,t,ground,[car],undefined,undefined,undefined,shift,0)
        expect(held.x).toBeCloseTo(p.x,8)
        expect(held.z).toBeCloseTo(p.z,8)
      }
      if (k===fps+1) {
        const late = sealAt(beach,member,t,ground,[car],undefined,undefined,undefined,{u:0,v:0})
        expect(late).toEqual(sealAt(beach,member,t,ground,[car]))
        expect(p).toEqual(late)
      }
      last = p
    }
  }

  // A second visitor stops just ahead of the elder while she greets the first.
  const parked = {id:1,x:-2,z:11,y:ground()+1,hull:2}
  const now = 1_800_000_058
  const trip = greeter(beach,ground)(now-8,[parked])!
  const mid = sealAt(beach,2,now,ground,[parked],trip)
  const second = {id:2,x:mid.x,z:mid.z,y:ground()+1,hull:2,vz:5}
  const shift = {u:0,v:0}
  let last: ReturnType<typeof sealAt> | undefined
  for (let k=-fps;k<=fps;k++) {
    second.z = mid.z+5*Math.min(k,0)/fps
    second.vz = k<0 ? 5 : 0
    const t = now+k/fps, cars = [parked,second]
    const p = sealAt(beach,2,t,ground,cars,trip,undefined,undefined,shift,last ? 1/fps : undefined)
    if (last) expect(Math.hypot(p.x-last.x,p.z-last.z)).toBeLessThan(.15)
    if (k===fps) expect(p).toEqual(sealAt(beach,2,t,ground,cars,trip))
    last = p
  }
})

it.each([20,30,60])('keeps the same family on the strand and clear of a parked Buggy at %i fps', fps => {
  const parked = point(b,-2,11)
  const car = { ...parked,y:height(parked.x,parked.z)+.65,hull:2.25,id:1 }
  const guest = greeter(b,height)
  const base = 1_800_000_000
  const trip = guest(base,[car])
  expect(trip).toBeDefined()
  const secondTrip = greeter(other,height)(base,[car])
  let copied = false
  let jump = 0, closest = Infinity, visitor = Infinity, farthest = 0
  const last: ReturnType<typeof sealAt>[] = []
  for (const cars of [[],[car]]) {
    last.length = 0
    const visit = cars.length ? trip : undefined
    for (let k=0;k<=fps*loop;k++) {
      const t = base + k/fps
      for (let i=0;i<4;i++) {
        const p = sealAt(b,i,t,height,cars,visit)
        const prev = last[i]
        if (prev) jump = Math.max(jump,Math.hypot(p.x-prev.x,p.y-prev.y,p.z-prev.z))
        if (cars.length) {
          const distance = Math.hypot(p.x-car.x,p.z-car.z)
          closest = Math.min(closest,distance-car.hull-(i===1?.65:1.3))
          if (i===2) visitor = Math.min(visitor,distance)
        }
        farthest = Math.max(farthest,Math.hypot(p.x-b.x,p.z-b.z))
        if (k%fps===0) {
          const late = sealAt(other,i,t,height,cars,cars.length ? secondTrip : undefined)
          expect([p.x,p.y,p.z,p.yaw,p.roll]).toEqual([late.x,late.y,late.z,late.yaw,late.roll])
        }
        if (i===1 && !cars.length && k%fps===0) {
          // The child follows the mother's roll even for a viewer joining mid-turn.
          const mother = sealAt(b,0,t-.55,height,[])
          if (mother.pose.fan>.5 && t-base<60) copied = true
          expect(p.pose.fan).toBeCloseTo(mother.pose.fan,5)
        }
        last[i] = p
      }
    }
    for (let i=0;i<4;i++) {
      const start = sealAt(b,i,base,height,[],undefined)
      if (!cars.length) expect(Math.hypot(start.x-last[i].x,start.z-last[i].z)).toBeLessThan(.001)
    }
  }
  expect(copied).toBe(true)
  expect(visitor).toBeLessThan(5)
  expect(closest).toBeGreaterThan(0)
  expect(farthest).toBeLessThan(b.offshore+6)
  expect(jump).toBeLessThan(.5)
})
