import { PerspectiveCamera, Scene } from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { roomSeconds } from '../../src/core/clock'
import { drain } from '../../src/core/sliced'
import { meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { MONK_SEALS } from '../../src/world/creatures/monkSeals'
import { seaSkin } from '../../src/world/creatures/seaFauna/skin'
import { beachSteps, point, type Beach } from '../../src/world/creatures/monkSeals/beach'
import { loop, sealAt } from '../../src/world/creatures/monkSeals/round'
import { greeter } from '../../src/world/creatures/monkSeals/visit'
import { planTropicSea } from '../../src/world/creatures/seaFauna/world'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { setDayClock } from '../../src/world/sky/dayCycle'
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

it('shows both drivers the same seal beds for a whole round when each lists their own car first (#2056)', () => {
  const west = {id:12,...point(b,-2.15,0),y:b.sea+1,hull:1.55}
  const east = {id:3,...point(b,2.15,1.35),y:b.sea+1,hull:1.55}
  function round(cars:readonly WorldPerson[]) {
    let clock = 1_800_000_000
    setDayClock(()=>clock)
    setWorldVehicles(()=>cars)
    const palette = seaSkin(false)
    const seals = drain(MONK_SEALS.create(world,{plan:()=>reef,palette}))
    try {
      const top = world.game.scene.getObjectByName('Tropic monk seals')!
      const poses:ReturnType<typeof sealAt>[] = top.userData.fauna.poses
      const beds:number[][][] = []
      for (let t=0;t<=loop;t+=.5) {
        clock = 1_800_000_000+t
        seals.update(t)
        beds.push(poses.slice(0,3).map(p=>[p.x,p.y,p.z,p.yaw]))
      }
      return beds
    } finally {
      seals.dispose()
      palette.dispose()
    }
  }
  try {
    const first = round(Object.freeze([west,east]))
    expect(first[0]).toHaveLength(3)
    expect(round(Object.freeze([east,west]))).toEqual(first)
  } finally {
    setWorldVehicles(()=>[])
    setDayClock(roomSeconds)
  }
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

it('keeps a parked hull clear of both seal beds and the elder’s greeting walk (#1148)', () => {
  const beach = { ...b, ux:1, uz:0, x:0, z:0 }
  const ground = () => beach.sea+1, now = 1_800_000_058
  for (const [x,z] of [[.953,.315],[-4,1]]) {
    const car = {id:1,x,z,y:ground()+1,hull:2}
    const family = [0,1,2].map(i=>sealAt(beach,i,now,ground,[car]))
    for (const [i,p] of family.entries()) {
      expect(Math.hypot(p.x-x,p.z-z)).toBeGreaterThanOrEqual(car.hull+(i===1?.65:1.3))
      if (i<2) expect(Math.hypot(p.x-family[2].x,p.z-family[2].z)).toBeGreaterThan(2)
    }
  }

  const visitor = {id:1,x:-2,z:11,y:ground()+1,hull:2}
  const trip = greeter(beach,ground)(now-8,[visitor])!
  const mid = sealAt(beach,2,now,ground,[visitor],trip)
  const second = {id:2,x:mid.x,z:mid.z,y:ground()+1,hull:2}
  for (const t of [now-.5, now, now+.5]) {
    const p = sealAt(beach,2,t,ground,[visitor,second],trip)
    expect(Math.hypot(p.x-second.x,p.z-second.z)).toBeGreaterThanOrEqual(second.hull+1.3)
  }
})

it('walks out and back without jumping when a visitor parks or leaves (#1148)', () => {
  const beach = { ...b, ux:1, uz:0, x:0, z:0 }
  const ground = () => beach.sea+1
  const fps = 60, dt = 1/fps
  for (const member of [0,1,2]) {
    const [x,z] = member===2 ? [-4,1] : [-.14,.735]
    const car = {id:1,x,z,y:ground()+1,hull:2}
    const shift = {u:0,v:0}
    // The driver stops as the pair rolls. A new observer starts at the
    // parked position. Everyone sees the same seal once it gets there.
    // Allow time to pivot at each end of the slower return.
    for (let k=0;k<15*fps;k++) {
      const t = 1_800_000_058+k*dt
      const cars = k<5*fps ? [car] : []
      const u = shift.u, v = shift.v
      const p = sealAt(beach,member,t,ground,cars,undefined,undefined,undefined,shift,dt)
      expect(Math.hypot(shift.u-u,shift.v-v)).toBeLessThanOrEqual(1.9*dt+1e-9)
      if (!k) {
        const paused = sealAt(beach,member,t,ground,cars,undefined,undefined,undefined,shift,0)
        expect(paused).toEqual(p)
      }
      if (k+1===5*fps || k+1===15*fps) {
        const late = sealAt(beach,member,t,ground,cars,undefined,undefined,undefined,{u:0,v:0})
        expect(p).toEqual(late)
      }
    }
  }
})

it('makes room once for a creeping Buggy and hauls home head first, including after a ride (#1148)', () => {
  const beach = {...b, ux:1, uz:0, x:0, z:0}
  const ground = () => beach.sea+1
  const fps = 60, dt = 1/fps
  for (const [start,stay,x,z] of [[1,10,-2.43,.83],[26.55,4,-1.23,.58]]) {
    const steps = [{u:0,v:0},{u:0,v:0}]
    let runs = 0, backwards = 0, furthest = 0, moving = false
    const last = [0,1].map(i=>sealAt(beach,i,start,ground,[]))
    for (let k=0;k<=(stay+10)*fps;k++) {
      const s = k*dt, car = {id:1,x:x+.08*Math.sin(4*s),y:ground()+1,z,hull:1.5,vx:k ? .32*Math.cos(4*s) : 0}
      const cars = s<stay ? [car] : []
      const {u,v} = steps[0]
      for (const i of [0,1]) {
        const p = sealAt(beach,i,start+s,ground,cars,undefined,undefined,undefined,steps[i],dt)
        // The pup's own climb is across her mother's back. Measure the
        // walking steps, not the sideways dismount.
        const stride = Math.hypot(steps[i].u-u,steps[i].v-v)
        if (stride>1e-8) {
          const dx = p.x-last[i].x, dz = p.z-last[i].z
          backwards += Math.max(0,-dx*p.hx-dz*p.hz)
          if (s>=stay) expect(stride).toBeLessThan(.025)
        }
        last[i] = p
      }
      const walked = Math.hypot(steps[0].u-u,steps[0].v-v)>1e-8
      if (walked && !moving && s<stay) runs++
      moving = walked
      furthest = Math.max(furthest,Math.hypot(steps[0].u,steps[0].v))
      expect(Math.hypot(steps[0].u-steps[1].u,steps[0].v-steps[1].v)).toBeLessThan(1e-6)
    }
    expect(runs).toBe(1)
    expect(furthest).toBeGreaterThan(1)
    expect(backwards).toBeLessThan(.025)
    expect(Math.hypot(steps[0].u,steps[0].v)).toBeLessThan(.001)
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
