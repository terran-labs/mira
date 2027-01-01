import { it, expect } from 'vitest'
import { Raycaster, Vector3 } from 'three/webgpu'
import { MAX_DRIVABLE_RAMP_TAN } from '../architecture/grammar'
import { STAND } from './flight'
import { rampHeight, sill } from './boarding'
import { buildPort } from './tower'

it('meets the deck and raised hold with a continuous drivable grade', () => {
  expect(rampHeight(42)).toBe(0)
  expect(rampHeight(4)).toBeCloseTo(STAND+sill)
  for(let i=40;i<420;i++){
    const grade=10*(rampHeight(i/10)-rampHeight((i+1)/10))
    expect(grade).toBeGreaterThanOrEqual(0)
    expect(grade).toBeLessThanOrEqual(MAX_DRIVABLE_RAMP_TAN)
  }
})

it('opens the actual hull at rest and lets an occupant see out on departure', () => {
  for(const detail of ['near','middle'] as const){
    const {ship,showBay}=buildPort(detail,()=>0,-1,true)
    const door=new Raycaster(new Vector3(0,5.2,9),new Vector3(0,0,-1),0,8)
    const view=new Raycaster(new Vector3(0,5.2,0),new Vector3(0,0,1),0,9)
    showBay(0, 0, false)
    expect(door.intersectObject(ship).length).toBeGreaterThan(0)
    showBay(0, 48, false)
    expect(door.intersectObject(ship)).toHaveLength(0)
    showBay(0, 315, true)
    expect(view.intersectObject(ship)).toHaveLength(0)
    showBay(0, 315, false)
    expect(door.intersectObject(ship).length).toBeGreaterThan(0)
  }
})
