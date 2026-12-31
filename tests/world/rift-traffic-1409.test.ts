import { describe, expect, it } from 'vitest'
import { Lane, traffic } from '../../src/world/riftTraffic/motion'
import { circuit, separated } from '../../src/world/riftTraffic/tracks'
import { MeshBasicNodeMaterial, PerspectiveCamera, Scene } from 'three/webgpu'
import { createWorld, groups, GROUP_ALL, GROUP_VEHICLE, initPhysics, RAPIER, FIXED_DT } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { HiddenMeshes } from '../../src/core/hiddenMeshes'
import { detailLevel } from '../../src/vehicles/skins/mergeStatic'
import { vehicleAwaited, vehiclePartsAsked, vehiclePartsWait, vehiclesSeen } from '../../src/core/lateVehicleParts'
import { setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { roomSeconds } from '../../src/core/clock'
import { together } from '../../src/world/riftTraffic/colony'
import { Mesh } from 'three/webgpu'
import { makeFleet } from '../../src/world/riftTraffic/fleet'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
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
const fleet=(now=0)=>traffic(lane,2048,()=>0,now)
const dt=1/60

describe('Rift traffic',()=>{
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
    const bay=fleet().trucks[10].pose
    for(let d=-30;d<=30;d+=.25){
      const p=lane.sample(lane.at[path.town]+d)
      expect(Math.hypot(p.x-bay.x,p.z-bay.z)).toBeGreaterThan(2*Math.hypot(2.8,1.06))
    }
  })

  it('keeps a convoy and two parked trucks on a common room clock',()=>{
    const sim=fleet()
    const parked=sim.trucks.filter(t=>t.parked).map(t=>t.pose)
    expect(parked).toHaveLength(2)
    expect(sim.trucks).toHaveLength(12)
    for(let i=1;i<=1800;i++)sim.tick(i*dt,dt,[])
    const late=fleet(30)
    for(const t of sim.trucks)expect(Math.abs(t.s-late.trucks[t.id].s)).toBeLessThan(.1)
    expect(sim.trucks.filter(t=>t.parked).map(t=>t.pose)).toEqual(parked)
    expect(sim.trucks[2].s-sim.trucks[0].s).toBeLessThan(sim.trucks[3].s-sim.trucks[2].s)
  })

  it('keeps road trucks clear of each other at a late join with or without a lookout driver',()=>{
    const streets=townRoutes(lane.plan.town,{heightAt:()=>0})
    const spiral=new Lane(lane.plan,lookout(streets),2048)
    for(const climb of [undefined,spiral]){
      const sim=traffic(lane,2048,()=>0,0,climb)
      const moving=sim.trucks.filter(t=>!t.parked)
      expect(moving.filter(t=>t.lane===spiral)).toHaveLength(climb?1:0)
      const road=moving.filter(t=>t.lane===lane)
      let closest=Infinity
      for(let second=0;second<lane.length/lane.cruiseSpeed;second++){
        sim.sync(second)
        for(const [i,a] of road.entries())for(const b of road.slice(i+1)){
          closest=Math.min(closest,Math.abs(wrapDelta(a.s,b.s,lane.length)))
        }
      }
      expect(closest).toBeGreaterThan(2*Math.hypot(2.8,1.06))
    }
  })

  it('brakes before an overturned car across the seam, blinks, queues and pulls away',()=>{
    const sim=fleet()
    const car:WorldPerson={id:5,x:115-2048,z:3.6,y:.4,beam:1.2,long:3}
    let blink=false
    for(let i=1;i<=1200;i++){
      sim.tick(i*dt,dt,[car])
      blink ||= sim.trucks[2].blink
    }
    const [a,b,c]=sim.trucks
    expect(blink).toBe(true)
    expect(c.s).toBeLessThan(109)
    expect(c.s).toBeGreaterThan(98)
    expect(c.speed).toBe(0)
    expect(b.speed).toBe(0)
    expect(a.speed).toBe(0)
    expect(c.s-b.s).toBeGreaterThan(6)
    expect(b.s-a.s).toBeGreaterThan(6)
    const stop=c.s
    sim.tick(20+dt,dt,[])
    expect(c.s-stop).toBeLessThan(.01)
    for(let i=2;i<=300;i++)sim.tick(20+i*dt,dt,[])
    expect(c.s).toBeGreaterThan(115)
    expect(c.speed).toBeGreaterThan(0)
  })

  it('settles on the same stop when a second client sees the obstruction slightly later',()=>{
    const a=fleet(),b=fleet()
    const car={id:5,x:115,z:3.6,y:.4,beam:1.2,long:3}
    for(let i=1;i<=600;i++){
      a.tick(i*dt,dt,i>=180?[car]:[])
      b.tick(i*dt,dt,i>=189?[car]:[])
    }
    const lead=a.trucks[2],peer=b.trucks[2]
    expect([lead.speed,peer.speed]).toEqual([0,0])
    expect(Math.abs(lead.s-peer.s)).toBeLessThan(1)
    for(let i=1;i<=120;i++){
      const before=peer.s
      a.tick(10+i*dt,dt,[])
      b.tick(10+i*dt,dt,[])
      expect(peer.s-before).toBeLessThan(.25)
    }
    expect(Math.abs(lead.s-peer.s)).toBeLessThan(1)
  })

  it('checks the lane through a turn and resumes after a long interruption',()=>{
    const sim=fleet(92)
    const lead=sim.trucks[2], s=lead.s
    const car={...lane.sample(s+19),id:4,y:1,radius:2.5}
    for(let i=1;i<=240;i++)sim.tick(92+i*dt,dt,[car])
    expect(lead.speed).toBe(0)
    expect(lead.s-s).toBeLessThan(14)
    const stop=lead.s
    for(let i=1;i<=180;i++)sim.tick(215+i*dt,dt,[])
    expect(lead.s-stop).toBeGreaterThan(0)
    expect(lead.s-stop).toBeLessThan(11)
  })
})

it('keeps a solid queue clear of an overturned chassis and releases every body on exit',async()=>{
  await initPhysics()
  const world=createWorld(0)
  const game={world,scene:new Scene(),camera:new PerspectiveCamera(),worldInView:true} as Game
  const ground={data:{size:2048},heightAt:()=>0} as unknown as HeightSampler
  let now=0
  const car=world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(115,.55,3.6).setRotation({x:0,y:0,z:1,w:0}))
  world.createCollider(RAPIER.ColliderDesc.cuboid(2.8,.5,1.1)
    .setCollisionGroups(groups(GROUP_VEHICLE,GROUP_ALL)),car)
  const original=car.translation()
  setDayClock(()=>now)
  setWorldVehicles(()=>[{id:1,...car.translation(),chassis:car,beam:1.1,long:2.8}])
  try {
    const spill=new MeshBasicNodeMaterial()
    let released=false
    spill.addEventListener('dispose',()=>{ released=true })
    Object.assign(game,{holdDraws:true,worldInView:false})
    const fleet=await makeFleet(game,ground,lane.plan,()=>false,undefined,spill)
    expect(fleet).toBeDefined()
    const lights=game.scene.getObjectByName('Convoy running lights') as Mesh
    expect(lights.material).toBe(spill)
    expect(Object.keys(lights.geometry.attributes).sort()).toEqual(['normal','position','uv'])
    expect(lights.visible).toBe(false)
    game.scene.userData.headlightLevel=1
    fleet!.draw()
    expect(lights.visible).toBe(true)
    expect(lights.geometry.drawRange.count).toBeGreaterThan(0)
    expect(lights.geometry.drawRange.count).toBeLessThanOrEqual(lights.geometry.index!.count)
    const convoy=game.scene.getObjectByName('Rift road traffic')!
    expect(convoy.visible).toBe(false)
    expect([...fleet!.meshes()]).toHaveLength(0)
    const trucks=convoy.getObjectsByProperty('isMesh',true) as Mesh[]
    const masks=trucks.map(m=>m.layers.mask)
    const passes:number[]=[]
    const roots=game.scene.getObjectByName('Rift road traffic')!.children.slice(0,12)
    // The container is at (0,0), just inside the range from the canyon.
    const eye={x:4,z:-298}
    expect(vehiclesSeen(game.scene,undefined,eye,2048).has('cyber')).toBe(false)
    expect(vehiclesSeen(game.scene,undefined,eye,2048,Infinity).has('cyber')).toBe(false)
    // Without this owner the showroom builds separate paint, trim and tyre
    // programs for the convoy, delaying the first frame on a cold phone.
    for (const truck of roots) expect(truck.userData.vehicleHeat).toMatchObject({heat:0,hullWet:0})
    expect(new Set(roots.map(truck=>truck.userData.vehicleHeat)).size).toBe(roots.length)
    const cover={
      yieldFrame:async()=>{},
      draw(){
        const shown=new HiddenMeshes(game.scene)
        try {
          shown.show(trucks)
          passes.push(roots.filter(root=>root.getObjectsByProperty('isMesh',true)
            .some(m=>m.layers.test(game.camera.layers))).length)
        } finally {shown.restore()}
      },
    }
    await fleet!.warm(cover)
    await fleet!.warm(cover)
    expect(passes).toEqual([0,6,12])
    expect(world.bodies.len()).toBe(13)
    world.forEachRigidBody(body=>{if(body.handle!==car.handle)expect(body.isEnabled()).toBe(false)})
    expect(convoy.visible).toBe(true)
    // Only the night lights need forcing on. Hidden truck levels stay hidden
    // during entry, including the world confirmation between the two poses.
    expect([...fleet!.meshes()]).toEqual([lights])
    Object.assign(game,{holdDraws:false,worldInView:true})
    expect([...fleet!.meshes()]).toHaveLength(trucks.length)
    fleet!.draw()
    expect(trucks.map(m=>m.layers.mask)).toEqual(masks)
    game.camera.position.y+=500
    vehiclePartsAsked(['instanced vehicle surface'],Promise.resolve())
    Object.assign(game,{landingSettled:false})
    fleet!.draw()
    expect(vehicleAwaited('instanced vehicle surface')).toBe(false)
    Object.assign(game,{landingSettled:true})
    fleet!.draw()
    expect(vehicleAwaited('instanced vehicle surface')).toBe(true)
    game.camera.position.copy(roots[0].position)
    // The synchronous Node fallback builds before it can subscribe to
    // detail changes. Observe the selector through the browser skin's hook.
    let level=2
    const detach=roots[0].userData.registerVehicleDetail((d:number,remote:boolean)=>{level=detailLevel(d,remote)})
    const ready=vehiclePartsWait('cyber')
    fleet!.draw()
    expect(roots[0].visible).toBe(true)
    expect(level).toBe(1)
    await ready
    fleet!.draw()
    expect(level).toBe(0)
    detach()
    for(let i=0;i<1000;i++){
      now+=FIXED_DT
      fleet!.fixedUpdate(FIXED_DT)
      world.step()
    }
    expect(world.bodies.len()).toBe(13)
    expect(car.translation()).toEqual(original)
    expect(fleet!.sim.trucks[2].speed).toBe(0)
    expect(fleet!.sim.trucks[1].speed).toBe(0)
    fleet!.dispose()
    expect(lights.parent).toBeNull()
    expect(released).toBe(false)
    spill.dispose()
    expect(world.bodies.len()).toBe(1)
  } finally {
    setDayClock(roomSeconds)
    setWorldVehicles(()=>[])
    world.free()
  }
},15000)

it('borrows base materials before any base is built and follows the correct level of the spiral',async()=>{
  await initPhysics()
  const world=createWorld(0), scene=new Scene(), camera=new PerspectiveCamera()
  const ground={data:{seed:1,size:2048,cell:4,settings:{look:LOOK_MARS},spaceBases:[]},heightAt:()=>0} as unknown as HeightSampler
  const bases=new SpaceBaseSystem(scene,world,ground,camera,false,true)
  const materials=bases.colonyMaterials
  const released:string[]=[]
  for(const [name,material] of Object.entries(materials)){
    material.addEventListener('dispose',()=>released.push(name))
  }
  try {
    const town=await makeTown({game:{scene,camera,world},ground,plan:lane.plan,materials},()=>false)
    if (!town) throw new Error('Town construction stopped on an active world')
    try {
      const used=[...town.meshes()].map(m=>m.material)
      expect(used).toContain(materials.solid)
      expect(used).toContain(materials.glass)
      const [garden]=town.farGroups()
      const here=lane.plan.town
      expect(garden.unseenFrom([here])).toBe(false)
      expect(garden.unseenFrom([{...here,x:here.x+2048}])).toBe(false)
      expect(garden.unseenFrom([{...here,x:here.x+900}])).toBe(true)
      const queued=garden.leave(()=>()=>{})
      expect(queued.length).toBeGreaterThan(0)
      expect(queued.every(mesh=>mesh.material!==materials.glass&&mesh.material!==materials.solid)).toBe(true)
      const hill=new Lane(lane.plan,lookout(town.roads),2048,5)
      let previous=hill.pose(0,(x,z,y)=>town.roadHeight(x,z,y)??0)
      for(let i=1;i<hill.length;i++){
        const p=hill.sample(i), y=town.roadHeight(p.x,p.z,p.y)
        expect(y).toBeDefined()
        const vehicle=hill.pose(i,(x,z,level)=>town.roadHeight(x,z,level)??0)
        expect(Math.abs(vehicle.y-previous.y)).toBeLessThan(1)
        previous=vehicle
      }
    } finally { town.dispose() }
    expect(released).toEqual([])
    expect(scene.getObjectByName('Spoke town')).toBeUndefined()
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
