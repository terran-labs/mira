import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { setVehicleDeflector, setWorldVehicles } from '../../src/world/people'
import { geckoResident, geckoWildlife } from '../../src/world/terrain/mireFlora/geckoWildlife'
import { climbProgress } from '../../src/world/terrain/mireFlora/geckos'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

it.each(['buggy','omega'] as const)('a climber cannot push a parked %s at any frame rate', kind => {
  const h = harness()
  const vehicle = createVehicle(h.game,h.terrain,kind,new Vector3(0,1.5,0),0)
  h.step(vehicle,180)
  const body = vehicle.body, p = body.translation(), radius = vehicle.hullPlanRadius()
  const start = new Vector3(p.x+radius-.24,p.y,p.z), end = start.clone().add(new Vector3(.47,.18,0))
  const visitor = { x:p.x, y:p.y, z:p.z, id:1, hull:radius, radius, chassis:body, vx:0, vz:0, driving:false }
  const climber = geckoResident(start.x,start.y,start.z)
  const wildlife = geckoWildlife(h.game,[climber],[],1000,false)
  setWorldVehicles(() => [visitor])
  let impulses = 0
  setVehicleDeflector((_id,x,y,z) => {
    impulses++
    body.setLinvel({x,y,z},true)
    return true
  })
  try {
    for (const fps of [20,30,60]) {
      body.sleep()
      climber.root.position.copy(start)
      let drift = 0, u = 0
      for (let i=0;i<fps*30;i++) {
        const dt = 1/fps, t = i*dt
        wildlife.approach(dt)
        const near = climber.close
        u = near ? climbProgress(u,dt,t,start.distanceToSquared(near),end.distanceToSquared(near)) : climbProgress(u,dt,t)
        if (i === 0) {
          expect(u).toBeGreaterThan(0)
          expect(u).toBeLessThan(1)
          expect(climbProgress(u,0,t,1,0)).toBe(u)
        }
        climber.root.position.lerpVectors(start,end,u)
        wildlife.contact(dt,t)
        if (!body.isSleeping()) h.world.step()
        const q = body.translation()
        drift = Math.max(drift, Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z))
      }
      expect(climber.root.position.distanceTo(end)).toBeLessThan(1e-6)
      expect(drift).toBeLessThan(.02)
      expect(impulses).toBe(0)
    }
  } finally {
    setWorldVehicles(() => [])
    setVehicleDeflector(() => false)
    wildlife.dispose()
    h.world.free()
  }
})
