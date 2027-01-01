import * as T from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { createWorld, FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { drain } from '../../src/core/sliced'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { PlantSpace } from '../../src/world/terrain/plantSpace'
import { PuddleField } from '../../src/world/terrain/vegBlend'
import { recordPaddleContacts, shadeSceneryContacts } from '../../src/world/terrain/sceneryFootprints'
import { PLANT_SHADOW_LAYER } from '../../src/world/terrain/plantShadows'
import { buildDesertFloraLayout } from '../../src/world/terrain/biomeFlora/desertLayout'
import { BiomeFloraSystem } from '../../src/world/terrain/biomeFlora/BiomeFloraSystem'
import { paddleStands, type Fan } from '../../src/world/creatures/drylandFauna/lizards/grove'
import { territories } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { paddleBed, shedding } from '../../src/world/creatures/drylandFauna/lizards/paddles'
import { sharedTerrain } from './sharedTerrain'

const f:Fan={x:0,z:0,direction:0,length:1.35,seed:5,age:.8,landing:{x:1.83,z:0}}
const slope=(x:number,z:number)=>.14*x-.07*z
describe('Desert paddle fans',()=>{
  beforeAll(initPhysics)

  it('brushes a passing vehicle without a hard stop or lift, then releases it and the fan',()=>{
    const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const camera=new T.PerspectiveCamera(60,1), world=createWorld(0)
    const forest=new BiomeFloraSystem(new T.Scene(),world,new HeightSampler(data),camera)
    const bed=paddleBed(new T.Group(),[f],data.size,()=>0,false)
    const sites=bed.springSites(()=>0), unplant=forest.registerFans(sites)
    try {
      const observer=world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(48,1,0))
      const car=world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0,.7,5))
      world.createCollider(RAPIER.ColliderDesc.cuboid(.85,.48,1.4),car)
      car.setLinvel({x:0,y:0,z:-5},true)
      camera.position.z=4
      bed.draw(0,camera)
      forest.stepSprings(observer,FIXED_DT)
      expect(world.colliders.len()).toBe(1)
      const others=[car]
      let bent=false, slowed=false
      for (let i=0;i<Math.ceil(4/FIXED_DT);i++) {
        const before=car.linvel().z
        forest.stepSprings(observer,FIXED_DT,others)
        world.step()
        const v=car.linvel()
        expect(Math.abs(v.x)+Math.abs(v.y)).toBeLessThan(1e-5)
        expect(v.z).toBeGreaterThanOrEqual(before-1e-5)
        expect(v.z).toBeLessThan(0)
        slowed ||= v.z>before+1e-5
        bent ||= sites[0].tilt.w<.9999
      }
      expect(bent).toBe(true)
      expect(slowed).toBe(true)
      expect(car.translation().z).toBeLessThan(-3)
      expect(sites[0].tilt.w).toBeCloseTo(1,2)
      unplant()
      expect(world.colliders.len()).toBe(1)
    } finally {unplant();bed.dispose();forest.dispose();world.free()}
  })

  it('parts the blades but leaves the falling leaf on its clock and the board where it lands',()=>{
    const bed=paddleBed(new T.Group(),[f],1000,slope,false)
    const [{tilt}]=bed.springSites(slope), camera=new T.PerspectiveCamera(60,1)
    camera.position.z=4
    function pose(elapsed:number,bend:number,board?:ReturnType<typeof shedding>['p']) {
      tilt.setFromAxisAngle(new T.Vector3(1,0,0),bend)
      bed.harvest.set(f,{elapsed,period:330,board})
      bed.draw(40,camera)
      const inner=new T.Matrix4(), loose=new T.Matrix4()
      bed.meshes[0].getMatrixAt(4,inner)
      bed.meshes[0].getMatrixAt(5,loose)
      return {inner,loose}
    }
    try {
      const mesh=bed.meshes[0], versions=()=>[mesh.instanceMatrix.version,mesh.instanceColor!.version,
        (mesh.geometry.getAttribute('paddle') as T.InstancedBufferAttribute).version]
      const before=pose(-2,0), initial=versions(), pressed=pose(-2,.5)
      const moving=versions()
      expect(moving[0]).toBeGreaterThan(initial[0])
      expect(moving.slice(1)).toEqual(initial.slice(1))
      expect(pressed.inner).not.toEqual(before.inner)
      expect(pressed.loose).not.toEqual(before.loose)
      expect(pose(-2,.5)).toEqual(pressed)
      expect(versions()).toEqual(moving)
      const resting=pose(0,0).loose, almost=pose(-.001,.5).loose
      expect(pose(0,.5).loose).toEqual(resting)
      expect(versions()[2]).toBeGreaterThan(moving[2])
      for (const [i,v] of almost.elements.entries()) expect(v).toBeCloseTo(resting.elements[i],3)
      const carried={x:2,y:1,z:.3,bearing:1,pitch:.1,roll:0}
      expect(pose(12,.5,carried).loose).toEqual(pose(12,0,carried).loose)
    } finally {bed.dispose()}
  })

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
          expect(mesh.count).toBe(count+1)
          expect(mesh.geometry.getAttribute('paddle').getX(count)).toBeLessThan(0)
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

  it('buries the foot across a slope and keeps a single shadow while the eye changes detail',()=>{
    const bed=paddleBed(new T.Group(),[f],1000,slope,false)
    const camera=new T.PerspectiveCamera(60,1)
    try {
      const {caster}=bed
      expect(caster.castShadow && caster.layers.isEnabled(PLANT_SHADOW_LAYER)).toBe(true)
      expect(camera.layers.test(caster.layers)).toBe(false)
      const shadow=new T.Matrix4(), stock=new T.Matrix4()
      bed.harvest.set(f,{elapsed:-2,period:330})
      for (const [level,d] of [4,16,65].entries()) {
        camera.position.z=d
        bed.draw(4,camera)
        const mesh=bed.meshes[level], g=mesh.geometry
        expect(mesh.castShadow).toBe(false)
        expect(caster.count).toBe(mesh.count)
        caster.getMatrixAt(5,shadow)
        const falling=new T.Matrix4()
        mesh.getMatrixAt(5,falling)
        expect(falling).toEqual(shadow)
        const i=mesh.count-1, state=g.getAttribute('paddle')
        mesh.getMatrixAt(i,stock)
        const blade=g.getAttribute('position'), delta=g.getAttribute('stockDelta')
        const rim:number[]=[], heights:number[]=[]
        const surface=g.getAttribute('stockNormal')
        for (let j=0;j<blade.count;j++) {
          const p=new T.Vector3().fromBufferAttribute(blade,j).applyMatrix4(stock)
          p.addScaledVector(new T.Vector3().fromBufferAttribute(delta,j),state.getY(i))
          p.y+=p.x*state.getZ(i)+p.z*state.getW(i)
          heights.push(p.y-slope(p.x,p.z))
          if (surface.getW(j)===-1) rim.push(p.y-slope(p.x,p.z))
        }
        expect(rim.length).toBeGreaterThan(0)
        expect(Math.max(...rim)).toBeLessThan(0)
        expect(Math.max(...heights)).toBeGreaterThan(0)
      }
    } finally {bed.dispose()}
  })

  it('leaves ground shade at the fan through a replant and removes it when the stand goes',()=>{
    const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const field=new PuddleField()
    const first=recordPaddleContacts(data,[f]), second=recordPaddleContacts(data,[f])
    function shade() {
      field.begin(f.x,f.z)
      shadeSceneryContacts(data,field)
      field.end()
      return field.valueAt(f.x,f.z)
    }
    try {
      first()
      expect(shade()).toBeGreaterThan(0)
      second()
      expect(shade()).toBe(0)
    } finally {second();field.dispose()}
  })

  it('plants away from the courts too and never consumes the existing canopy on a second visit',()=>{
    const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const space=new PlantSpace(data.size)
    buildDesertFloraLayout(data,sampler,stillWater,undefined,{space})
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
