import { describe, expect, it } from 'vitest'
import { PLANT_SHADOW_LAYER } from '../../src/world/terrain/plantShadows'
import { Lane } from '../../src/world/riftTraffic/motion'
import { circuit, separated } from '../../src/world/riftTraffic/tracks'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { raceLights } from '../../src/world/riftTraffic/raceLights'
import { together } from '../../src/world/riftTraffic/colony'
import { setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { portCollision } from '../../src/world/spaceport/collision'
import { canonical, portSite } from '../../src/world/spaceport/site'
import { Mesh } from 'three/webgpu'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { curveParam, syncCurveObject } from '../../src/world/curve'
import { makeTown } from '../../src/world/architecture/riftColony'
import { lookout, townCircuit } from '../../src/world/riftTraffic/tour'
import { townRoutes } from '../../src/world/architecture/riftColony/roads'
import { wrapDelta } from '../../shared/wrap'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import type { HeightSampler } from '../../src/world/terrain/sampler'

const line=Array.from({length:201},(_,i)=>({x:i*5,z:0}))
const path=circuit(line)
const lane=new Lane({...path,town:{...line[0],y:0,yaw:Math.PI/2},townPad:{x:120,y:0,z:32},port:{...line[200],y:0},
  townStop:path.town,portStop:path.port,rocks:[]})

describe('Rift roads',()=>{
  it('leaves the opposite lane, parked truck and lookout turn clear on a canyon return trip',()=>{
    const streets=townRoutes(lane.plan.town,{heightAt:()=>0})
    const course=townCircuit(lane.plan,streets,2048)
    expect(separated(course.points,2048)).toBe(true)
    const loop=new Lane(lane.plan,course,2048)
    const spiral=new Lane(lane.plan,lookout(streets),2048)
    const rear=[course.bay!]
    for(let i=-24;i<=24;i++)rear.push(spiral.sample(i))
    const diameter=2*Math.hypot(2.8,1.06)
    let gap=Infinity
    for(let s=loop.at[course.townStop];s<loop.length;s+=.25){
      const p=loop.sample(s)
      for(const q of rear)gap=Math.min(gap,Math.hypot(p.x-q.x,p.z-q.z))
    }
    expect(gap).toBeGreaterThan(diameter)
  })

  it('keeps heading and speed across the map edge and the end of a lap',()=>{
    // A road around the planet crosses the seam once per lap. The final
    // point belongs to a different copy of the map from the first one.
    const points=[0, 500, 1000, -900, -500].map(x=>({x,z:0}))
    const circuit=new Lane(lane.plan,{points,townStop:1,portStop:3},2048)
    expect(circuit.length).toBe(2048)
    for(const edge of [1024,circuit.length]){
      const before=circuit.pose(edge-.1,()=>0)
      const after=circuit.pose(edge+.1,()=>0)
      expect(wrapDelta(before.x,after.x,2048)).toBeCloseTo(.2)
      expect(before.dx).toBeCloseTo(1)
      expect(after.dx).toBeCloseTo(1)
    }
  })

  it('leaves room to pass the parked Cyber on the town deck',()=>{
    const bay=lane.pose(lane.at[path.town],()=>0,true)
    for(let d=-30;d<=30;d+=.25){
      const p=lane.sample(lane.at[path.town]+d)
      expect(Math.hypot(p.x-bay.x,p.z-bay.z)).toBeGreaterThan(2*Math.hypot(2.8,1.06))
    }
  })
})

it('borrows base stone before any base is built and follows the correct level of the spiral',async()=>{
  await initPhysics()
  const world=createWorld(0), scene=new Scene(), camera=new PerspectiveCamera()
  const settings={look:LOOK_MARS,marsOceans:0}
  const ground={data:{seed:1,size:2048,cell:4,settings,spaceBases:[],
    riftStart:{x:lane.plan.town.x+320,z:lane.plan.town.z}},heightAt:()=>0} as unknown as HeightSampler
  const bases=new SpaceBaseSystem(scene,world,ground,camera,false,true)
  // A page can already have warmed a different world before entering Rift.
  const [first]=bases.precompileMeshes()
  const ordinary=first.material
  expect(first.geometry.hasAttribute('folded')).toBe(false)
  settings.marsOceans=1
  const materials=bases.colonyMaterials
  expect(materials.solid).not.toBe(ordinary)
  const baseMask=materials.solid.maskNode
  const released:string[]=[]
  for(const [name,material] of Object.entries(materials)){
    material.addEventListener('dispose',()=>released.push(name))
  }
  try {
    const originalCount=world.colliders.len()
    const town=await makeTown({game:{scene,camera,world},ground,plan:lane.plan,materials,staged:true},()=>false)
    if (!town) throw new Error('Town construction stopped on an active world')
    const removed=new Set<unknown>()
    const all=[...town.meshes()]
    const geometries=new Set(all.map(m=>m.geometry))
    for(const geometry of geometries)geometry.addEventListener('dispose',()=>removed.add(geometry))
    try {
      const active=()=>{
        let count=0
        world.forEachCollider(c=>{if(c.isEnabled())count++})
        return count
      }
      expect(active()).toBe(0)
      expect(all.some(m=>m.visible)).toBe(false)
      expect(scene.getObjectByName('Spoketown')?.visible).toBe(false)
      const home = town.lights[1]
      const lot = { id: 0, x: home.x, y: 1, z: home.z, radius: 3 }
      const site = portSite(lane.plan.port, 0, 2048, lane.plan.townPad, 125)
      const pad = canonical(site,site.pads[0])
      const remote = { id: 7, ...pad, x: pad.x-2048, y: pad.y+1, radius: 3 }
      const cars: WorldPerson[] = [lot,remote]
      const port = portCollision(world,site,true)
      const group = together([town,{
        occupied: port.occupied, stand: port.stand, fixedUpdate(){}, draw(){}, meshes:()=>[], dispose:port.dispose,
      }])
      setWorldVehicles(()=>cars)
      try {
        group.stand!(true)
        expect(group.waiting).toBe(true)
        expect(active()).toBe(0)
        cars.pop()
        group.stand!(true)
        expect(active()).toBeGreaterThan(0)
        expect(group.waiting).toBe(true)
        expect(group.lights).toBeUndefined()
        expect(scene.getObjectByName('Spoketown')?.visible).toBe(false)
        const high = town.roads.climb.at(-1)!
        Object.assign(lot,{x:high.x+2048,y:high.y+1,z:high.z})
        group.stand!(true)
        expect(group.waiting).toBe(true)
        cars.length=0
        group.stand!(true)
        expect(group.waiting).toBe(false)
        expect(group.lights).toBe(town.lights)
      } finally {
        setWorldVehicles(()=>[])
        port.dispose()
      }
      expect(active()).toBeGreaterThan(0)
      town.draw()
      expect(all.some(m=>m.visible)).toBe(true)
      // At either distance the visible meshes must be in the covered
      // preparation set, with room for the whole town on Medium.
      const decks=all.filter(m=>m.name==='Spoketown')
      const far=decks.reduce((a,b)=>a.geometry.getIndex()!.count<b.geometry.getIndex()!.count?a:b)
      const visibleDecks=()=>{
        const casters=all.filter(m=>m.visible&&m.castShadow)
        expect(casters).toHaveLength(1)
        const [shadow]=casters
        expect(shadow.layers.isEnabled(PLANT_SHADOW_LAYER)).toBe(true)
        expect(shadow.layers.test(camera.layers)).toBe(false)
        expect(shadow.geometry).toBe(far.geometry)
        expect(shadow.material).toBe(materials.solid)
        expect(shadow.position.equals(far.position)).toBe(true)
        return all.filter(m=>m.visible&&m.layers.test(camera.layers))
      }
      const count=()=>{
        town.draw(0)
        town.draw(2)
        const active=visibleDecks()
        expect(active.length).toBeLessThanOrEqual(7)
        expect(active.filter(m=>m.name==='Lantern terraces')).toHaveLength(1)
        return active.reduce((sum,m)=>sum+(m.geometry.index?.count??m.geometry.attributes.position.count)/3,0)
      }
      const near=count()
      expect(near).toBeLessThanOrEqual(105000)
      expect(town.lights).toHaveLength(8)
      // Every opaque town surface and the crater inlays must match the
      // base's covered draw, including the steady and moving decks.
      const lights=raceLights({game:{camera,scene},ground,materials,staged:true},
        {x:0,z:0,dx:1,dz:0,hand:1,radius:120,floor:0,natural:true})
      try{
        const savedCurve=curveParam.value
        let prepared:Mesh[]
        try{
          curveParam.value=1
          prepared=[...bases.precompileMeshes()]
          const layers=prepared.flatMap(m=>m.material)
          const firstDraw=layers.map(m=>m.version)
          syncCurveObject(scene,true)
          expect(layers.map(m=>m.version)).toEqual(firstDraw)
        }finally{curveParam.value=savedCurve}
        const [base]=prepared
        const layout=(m:Mesh)=>Object.fromEntries(Object.entries(m.geometry.attributes).map(([name,a])=>
          [name,[a.array.constructor.name,a.itemSize,a.normalized]]))
        const opaque=all.filter(m=>['Spoketown','Lantern terraces','Lantern galleries','Lantern undergrowth'].includes(m.name))
        expect(opaque).toHaveLength(5)
        for(const m of [...opaque,...lights.meshes()]){
          expect(m.material).toBe(base.material)
          expect(m.receiveShadow).toBe(base.receiveShadow)
          expect(layout(m)).toEqual(layout(base))
          for(const a of Object.values(m.geometry.attributes)){
            expect(a.count).toBe(m.geometry.attributes.position.count)
            expect(a.array.every(Number.isFinite)).toBe(true)
          }
        }
      }finally{lights.dispose()}
      // Approach from the far level as the flight does. A wide portrait
      // lens must not leave the arrival looking at the unplanted shell.
      for(const [aspect,fov] of [[16/9,65],[9/16,100]]){
        camera.aspect=aspect
        camera.fov=fov
        for(const range of [245,250,286,320,380]){
          camera.position.set(680,410,800)
          expect(count()).toBeLessThan(near)
          camera.position.set(lane.plan.town.x+range,lane.plan.town.y+6,lane.plan.town.z)
          const landing=count()
          expect(landing).toBeLessThanOrEqual(40000)
          expect(landing).toBeLessThan(near)
          expect(all.find(m=>m.name==='Lantern galleries')?.visible).toBe(true)
          expect(all.find(m=>m.name==='Lantern grove')?.visible).toBe(false)
          expect(all.find(m=>m.name==='Lantern glass')?.visible).toBe(true)
        }
      }
      camera.position.set(0,0,0)
      town.draw(.01)
      town.draw(.08)
      const visible=visibleDecks()
      expect(visible.length).toBeLessThanOrEqual(7)
      expect(visible.reduce((sum,m)=>sum+(m.geometry.index?.count??m.geometry.attributes.position.count)/3,0)).toBeLessThanOrEqual(105000)
      const changing=visible.filter(m=>m.name==='Spoketown')
      expect(changing).toHaveLength(2)
      expect(changing[0].material).toBe(changing[1].material)
      expect(changing[0].material).toBe(materials.solid)
      const masks=changing.map(m=>m.userData.lodFade).sort((a,b)=>a-b)
      expect(masks[0]).toBeLessThan(-1)
      expect(masks[0]+masks[1]).toBeCloseTo(-1)
      expect(count()).toEqual(near)
      // A pilot pressing against the roof from below stays in the dome.
      const pilot=world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(3,107,2).setLinvel(0,12,0))
      world.createCollider(RAPIER.ColliderDesc.ball(1),pilot)
      for(let i=0;i<50;i++)world.step()
      expect(pilot.translation().y).toBeLessThan(111)
      world.removeRigidBody(pilot)
      const used=[...town.meshes()].map(m=>m.material)
      // A handover changes per-object fade values, never the shared mask.
      expect(changing.find(m=>m.visible)?.material).toBe(materials.solid)
      expect(materials.solid.maskNode).toBe(baseMask)
      expect(used).not.toContain(materials.glass)
      // Count only submitted materials. The other deck is hidden.
      expect(new Set(all.filter(m=>m.visible).map(m=>m.material)).size).toBeLessThanOrEqual(6)
      for(const name of ['Lantern terraces','Lantern undergrowth']){
        const shell=all.find(m=>m.name===name)!
        expect(shell.castShadow).toBe(false)
        if(name==='Lantern undergrowth'){
          const folded=shell.geometry.getAttribute('folded')
          expect(folded.count).toBe(shell.geometry.getAttribute('position').count)
          expect(folded.array.every(Number.isFinite)).toBe(true)
        }
      }
      expect(all.find(m=>m.name==='Lantern glass')?.visible).toBe(true)
      const hill=new Lane(lane.plan,lookout(town.roads),2048)
      let previous=hill.pose(0,(x,z,y)=>town.roadHeight(x,z,y)??0)
      for(let i=1;i<hill.length;i++){
        const p=hill.sample(i), y=town.roadHeight(p.x,p.z,p.y)
        expect(y).toBeDefined()
        const vehicle=hill.pose(i,(x,z,level)=>town.roadHeight(x,z,level)??0)
        expect(Math.abs(vehicle.y-previous.y)).toBeLessThan(1)
        previous=vehicle
      }
    } finally { town.dispose() }
    expect(removed).toEqual(geometries)
    expect(scene.getObjectByName('Spoketown deck shadow')).toBeUndefined()
    expect(world.colliders.len()).toBe(originalCount)
    expect(released).toEqual([])
    settings.marsOceans=0
    const [back]=bases.precompileMeshes()
    expect(back.material).toBe(ordinary)
    expect(scene.getObjectByName('Spoketown')).toBeUndefined()
  } finally {
    bases.dispose()
    world.free()
  }
  expect(released.sort()).toEqual(['glass','solid'])
})

it('prepares every site mesh and advances both sites before releasing them on departure',()=>{
  const seen:string[]=[]
  function site(name:string) {
    const mesh=new Mesh()
    mesh.name=name
    return {
      fixedUpdate:(dt:number)=>seen.push(name+' physics '+dt),
      draw:(dt:number)=>seen.push(name+' draw '+dt),
      meshes:()=>[mesh],
      dispose:()=>seen.push(name+' removed'),
    }
  }
  const colony=together([site('town'),site('port')])
  expect([...colony.meshes()].map(m=>m.name)).toEqual(['town','port'])
  colony.fixedUpdate(.02)
  colony.draw(.03)
  colony.dispose()
  expect(seen).toEqual(['town physics 0.02','port physics 0.02','town draw 0.03','port draw 0.03','port removed','town removed'])
})
