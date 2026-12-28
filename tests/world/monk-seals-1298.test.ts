import { beforeAll, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { drain } from '../../src/core/sliced'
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

let b: Beach, other: Beach, height: (x:number,z:number)=>number
beforeAll(() => {
  applyPlanet('archipelago',8526,{nameSeed:1,fresh:true})
  const data = sharedTerrain(8526,currentTerrainSettings()), sampler = new HeightSampler(data)
  const forest = forestOccupancy(data), sea = worldLavaAltitude.value
  const clear = (x:number,z:number,r:number) => !forest.overlaps(x,z,r)
  const ctx = {data,sampler,clear} as WorldFaunaContext
  const {turtles} = planTropicSea(data,{sea,seaKind:1,frozen:false})
  b = drain(beachSteps(ctx,sea,turtles))!
  expect(b).toBeDefined()
  other = drain(beachSteps(ctx,sea,turtles))!
  expect([other.x,other.z]).toEqual([b.x,b.z])
  height = (x,z) => sampler.heightAt(x,z)
},10000)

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
