import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { PlantSpace } from '../../src/world/terrain/plantSpace'
import { desertLayoutSteps } from '../../src/world/terrain/biomeFlora/desertLayout'
import { paddleStands, type Fan } from '../../src/world/creatures/drylandFauna/lizards/grove'
import { territories } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { paddleBed, shedding } from '../../src/world/creatures/drylandFauna/lizards/paddles'
import { sharedTerrain } from './sharedTerrain'

const f:Fan={x:0,z:0,direction:0,length:1.35,seed:5,age:.8,landing:{x:1.83,z:0}}
const slope=(x:number,z:number)=>.14*x-.07*z
describe('Desert paddle fans',()=>{
  it('keeps a distant stand on a phone with wildlife hidden, and holds its wind while paused',()=>{
    const root=new T.Group(), bed=paddleBed(root,[f],1000,slope,true)
    const camera=new T.PerspectiveCamera(60,1), saved=faunaRange.value
    try {
      params.set(faunaRange.def.id,0)
      camera.position.z=160
      bed.draw(70,camera)
      const mesh=bed.meshes[2]
      expect(mesh.visible).toBe(true)
      const held=mesh.instanceMatrix.array.slice()
      bed.draw(70,camera)
      expect(mesh.instanceMatrix.array).toEqual(held)
      bed.draw(70,camera,100)
      expect(mesh.visible).toBe(false)
    } finally {
      params.set(faunaRange.def.id,saved)
      bed.dispose()
    }
  })

  it('loses exactly one blade, sets it down on the slope and grows it back at every viewing distance',()=>{
    const root=new T.Group(), bed=paddleBed(root,[f],1000,slope,false)
    const camera=new T.PerspectiveCamera(60,1)
    try {
      for (const [level,d] of [4,16,65].entries()) {
        camera.position.z=d
        const mesh=bed.meshes[level]
        for (const [t,count] of [[-4,6],[0,6],[140,7],[320,6]]) {
          bed.harvest.set(f,{elapsed:t,period:330})
          bed.draw(t,camera)
          expect(mesh.count).toBe(count)
          expect(mesh.visible).toBe(true)
          expect(bed.meshes.filter(m=>m.visible)).toHaveLength(1)
          for (let i=0;i<count;i++) {
            const m=new T.Matrix4()
            mesh.getMatrixAt(i,m)
            expect(m.elements.every(Number.isFinite)).toBe(true)
            if (t===0 && i===5) {
              const p=new T.Vector3().setFromMatrixPosition(m)
              expect(p.x).toBeCloseTo(f.landing.x)
              expect(p.y).toBeCloseTo(slope(p.x,p.z),1)
            }
          }
        }
      }
      const pose=(elapsed:number)=>shedding(f,slope,{elapsed,period:330}).p
      const first=pose(-2)
      pose(80)
      expect(pose(-2)).toEqual(first)
      expect(pose(-.001).y).toBeCloseTo(pose(0).y,3)
      expect(pose(0).pitch).toBeCloseTo(Math.atan(.14))
    } finally {bed.dispose()}
    expect(root.children).toHaveLength(0)
  })

  it('plants away from the courts too and never consumes the existing canopy on a second visit',()=>{
    const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const space=new PlantSpace(data.size)
    drain(desertLayoutSteps(data,sampler,stillWater,undefined,{space}))
    const original=space.count
    const ctx={data,sampler,stillWater,liquidHeightAt:stillWater,desertPlants:space}
    const homes=drain(territories(ctx))
    const {fans,slides}=drain(paddleStands(ctx,homes))
    expect(fans.some(f=>homes.every(h=>Math.hypot(h.x-f.x,h.z-f.z)>80))).toBe(true)
    expect(space.count).toBe(original)
    expect(drain(paddleStands(ctx,homes))).toEqual({fans,slides})
    expect(drain(paddleStands(ctx,[])).fans.length).toBeGreaterThan(1)
    expect(drain(paddleStands({...ctx,stillWater:()=>Infinity},homes)).fans).toEqual([])
    for (const f of fans) {
      expect(sampler.heightAt(f.x,f.z)).toBeGreaterThan(stillWater(f.x,f.z))
      expect(sampler.heightAt(f.landing.x,f.landing.z)).toBeGreaterThan(stillWater(f.landing.x,f.landing.z))
    }
  })
})
