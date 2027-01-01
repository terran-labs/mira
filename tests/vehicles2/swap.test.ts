import {beforeAll,describe,expect,it} from 'vitest'
import * as T from 'three/webgpu'
import {ChaseCamera} from '../../src/core/ChaseCamera'
import {RIDE_HULL_LAYER,rideOverlayState} from '../../src/vehicles/effects/rideOverlayState'
import {initPhysics,FIXED_DT,createWorld,GROUP_ALL,GROUP_TERRAIN,groups,RAPIER} from '../../src/core/physics'
import {emptyInput,KEEP_SPECIAL_ON_EXIT} from '../../src/core/Input'
import type {Game,System} from '../../src/core/Game'
import type {Terrain} from '../../src/world/Terrain'
import {createVehicle,isVehicleAvailable,type VehicleKind} from '../../src/vehicles'
import {PlayerSlot} from '../../src/vehicles/PlayerSlot'
import {SWAP_CLEARANCE,capturePlayerSwap,createVehicleSwapper} from '../../src/vehicles/swap'
import {REST_HEIGHT} from '../../src/vehicles/Vehicle'
import type {Vehicle} from '../../src/vehicles/Vehicle'
import {Materialize} from '../../src/vehicles/effects/Materialize'
import {LAMP_POSES} from '../../src/vehicles/effects/lamps'
import {headlightsEnabled} from '../../src/vehicles/effects/headlights'
import {MiraBuggy} from '../../src/vehicles/MiraBuggy'
import {MiraBuggySkin} from '../../src/vehicles/skins/MiraBuggySkin'
import {params} from '../../shared/params'
beforeAll(initPhysics)

/** A flat world with the parts of Game the vehicles, their effects and the swap use. */
function world(){
 const physics=createWorld(9.81)
 physics.createCollider(RAPIER.ColliderDesc.cuboid(500,.5,500).setTranslation(0,-.5,0).setCollisionGroups(groups(GROUP_TERRAIN,GROUP_ALL)))
 const systems:System[]=[],camera=new T.PerspectiveCamera();camera.position.set(0,12,30)
 const game={world:physics,scene:new T.Scene(),camera,renderer:{toneMappingExposure:1},input:{state:emptyInput()},
  add<S extends System>(s:S){systems.push(s);return s},remove(s:System,dispose=true){const i=systems.indexOf(s);if(i>=0)systems.splice(i,1);if(dispose)s.dispose?.()}} as unknown as Game
 const terrain={size:1000,heightAt:()=>0,normalAt:(_x:number,_z:number,out:T.Vector3)=>out.set(0,1,0),spawnPoint:()=>({position:new T.Vector3(0,2,0),heading:0}),dispose(){}} as unknown as Terrain
 physics.step()
 const step=(n=1)=>{for(let i=0;i<n;i++){for(const s of [...systems])s.fixedUpdate?.(FIXED_DT);physics.step();for(const s of [...systems])s.postPhysics?.(FIXED_DT);for(const s of [...systems])s.update?.(FIXED_DT,1)}}
 return {physics,game,terrain,systems,step}
}
/** Everything a vehicle can leave behind. */
function census(w:ReturnType<typeof world>){
 let objects=0;w.game.scene.traverse(()=>{objects++})
 const effects=w.game.scene.userData.vehicleEffects as {vehicles:number}|undefined
 return {bodies:w.physics.bodies.len(),colliders:w.physics.colliders.len(),sceneChildren:w.game.scene.children.length,objects,systems:w.systems.length,effectVehicles:effects?.vehicles??0}
}
const listeners=(v:Vehicle)=>Object.values((v.object as unknown as {_listeners?:Record<string,unknown[]>})._listeners??{}).reduce((n,l)=>n+l.length,0)
function player(w:ReturnType<typeof world>,kind:VehicleKind='buggy',chase?:ChaseCamera){
 const v=w.game.add(createVehicle(w.game,w.terrain,kind,new T.Vector3(20,2,-30),.8));v.isLocal=true;v.id='7';v.name='Ada';v.spawnSlot=3;v.setColors('#ff8800','#00ffaa')
 const slot=new PlayerSlot(v),swapper=createVehicleSwapper(w.game,w.terrain,slot,undefined,chase?.drawParkedRide.bind(chase))
 return {slot,swapper}
}
// Every kind on offer (a hidden tank is built as the buggy, src/vehicles/available.ts).
const KINDS:VehicleKind[]=(['jet','hovercraft','tank','buggy'] as VehicleKind[]).filter(isVehicleAvailable)

describe('swapping the player vehicle in place',()=>{
 it('reuses both covered Jet panes when a bot arrives after the High preset settles (#1846)',async({onTestFinished})=>{
  for(const id of ['gfx.vehicleShading','gfx.ddgi','vehicles.newTrucks']){
   const value=params.get(id)!.value
   onTestFinished(()=>{params.set(id,value)})
  }
  params.set('vehicles.newTrucks',0)
  params.set('gfx.ddgi',0)
  params.set('gfx.vehicleShading',1)
  const w=world(),{slot,swapper}=player(w)
  const fleet=w.systems.find(s=>s.warmEntryFleet&&s.warmClimbLooks)!
  const warm={yieldFrame:async()=>{},prepared:(key:string)=>!key.startsWith('player:jet')}
  const panes=(root:T.Object3D)=>{
   const found=new Map<string,T.Material>()
   root.traverseVisible(o=>{
    if(o instanceof T.Mesh&&(o.name==='Jet ribbon windows'||o.name==='jet-glass'))found.set(o.name,o.material)
   })
   expect(found.size).toBe(2)
   return found
  }
  try{
   await fleet.warmEntryFleet!({...warm,draw:()=>{}})
   // The parked Jet builds its High materials on the first write. A new Jet sees both.
   params.set('gfx.vehicleShading',2)
   params.set('gfx.ddgi',1)
   let covered!:Map<string,T.Material>
   await fleet.warmClimbLooks!({...warm,draw:(kind,root)=>{if(kind==='jet')covered=panes(root!)}})
   const bot=createVehicle(w.game,w.terrain,'jet',w.game.camera.position.clone(),0)
   try{
    bot.isLocal=false
    bot.update(0,1)
    for(const [name,material] of panes(bot.object))expect(material===covered.get(name),name).toBe(true)
   }finally{bot.dispose()}
  }finally{swapper.dispose();slot.current.dispose();w.physics.free()}
 })
 it('keeps Jet on its native opaque PBR material across RIDE_HULL_LAYER isolation and shading swaps (#653)',async({onTestFinished})=>{
  for(const id of ['gfx.vehicleShading','camera.mode','camera.rideVehicleVisibility','vehicles.newTrucks']){
   const value=params.get(id)!.value
   onTestFinished(()=>{params.set(id,value)})
  }
  params.set('vehicles.newTrucks',0)
  params.set('gfx.vehicleShading',1)
  const w=world(),chase=new ChaseCamera(w.game,w.terrain),{slot,swapper}=player(w,'buggy',chase)
  const buggy=slot.current
  chase.setVehicle(buggy)
  slot.onChange(next=>chase.setVehicle(next))
  try{
   const fleet=w.systems.find(s=>s.warmEntryFleet&&s.warmClimbLooks)!
   const warm={yieldFrame:async()=>{},prepared:(key:string)=>!key.startsWith('player:jet')}
   const hasWire=(root:T.Object3D)=>{let found=false;root.traverse(o=>{if((o as T.LineSegments).isLineSegments)found=true});return found}
   let entryHasWire=true
   await fleet.warmEntryFleet!({...warm,draw:()=>{},stage:pose=>pose.expose((_,root)=>{entryHasWire=hasWire(root!)})})
   expect(entryHasWire).toBe(false)
   const jet=swapper.cached('jet')!
   let body!:T.Mesh
   jet.object.traverse(o=>{
    if(o instanceof T.Mesh&&!o.userData.arrivalGhost&&o.geometry.userData.rideInteriorSurfaces?.size)body=o
   })
   expect(body).toBeDefined()
   // The parked body changes paint immediately, before its next covered pose.
   const original=body.material
   params.set('gfx.vehicleShading',0)
   const plain=body.material
   expect(plain).not.toBe(original)
   let climbHasWire=true
   await fleet.warmClimbLooks!({...warm,draw:(_,root)=>{climbHasWire=hasWire(root!)}})
   expect(climbHasWire).toBe(false)
   expect(body.material).toBe(plain)
   expect(jet.object.parent).toBeNull()
   expect(chase.target).toBe(buggy.object)
   expect(swapper.swap('jet')).toBe(jet)
   params.set('camera.mode',1)
   params.set('camera.rideVehicleVisibility',25)
   chase.update(FIXED_DT)
   expect(body.material).toBe(plain)
   expect(body.layers.isEnabled(RIDE_HULL_LAYER)).toBe(true)
   expect(body.layers.isEnabled(0)).toBe(false)
   expect(rideOverlayState.active).toBe(true)
   expect(rideOverlayState.contour).toBeGreaterThan(0)
   expect(hasWire(jet.object)).toBe(false)
   params.set('camera.mode',0)
   chase.update(FIXED_DT)
   expect(body.material).toBe(plain)
   expect(body.layers.isEnabled(0)).toBe(true)
   expect(body.layers.isEnabled(RIDE_HULL_LAYER)).toBe(false)
   expect(rideOverlayState.active).toBe(false)
  }finally{
   chase.dispose();swapper.dispose();slot.current.dispose();w.physics.free()
  }
 })
 it('captures velocity before tearing down an expanding Zorb', ({onTestFinished}) => {
  const initial = params.get('zorb.constantOpening')!.value
  const initialLively = params.get('zorb.lively')!.value
  onTestFinished(() => {
   params.set('zorb.constantOpening', initial)
   params.set('zorb.lively', initialLively)
  })
  params.set('zorb.constantOpening', true)
  params.set('zorb.lively', false)
  const w = world(), {slot, swapper} = player(w)
  try {
   const old = slot.current
   old.isLocal = false
   w.step(60)
   old.input.zorb = true
   const steps = Math.ceil(Number(params.get('zorb.morphTime')!.value) / FIXED_DT)
   for (let i = 0; i < steps && old.body.linvel().y < 2; i++) w.step()
   expect(old.zorb.radius).toBeGreaterThan(0)
   expect(old.zorb.radius).toBeLessThan(old.zorb.target)
   expect(old.body.linvel().y).toBeGreaterThan(2)
   const velocity = old.body.linvel().y
   const next = swapper.swap('jet')
   expect(next.body.linvel().y).toBeCloseTo(velocity, 5)
   expect(next.input.zorb).toBe(true)
  } finally { swapper.dispose(); w.physics.free() }
 })
 it('includes the idle buggy motor batch in covered quality draws before throttle',async()=>{
  const w=world()
  const buggy=new MiraBuggy(w.game,w.terrain,new T.Vector3(0,2,0),0,'buggy',()=>new MiraBuggySkin())
  try {
   expect(await buggy.waitForCoveredBody()).toBe(true)
   const sparks=buggy.object.getObjectByName('Motor sparks') as T.Mesh<T.InstancedBufferGeometry>
   expect(sparks.visible).toBe(false)
   expect([...buggy.precompileMeshes()]).toContain(sparks)
   expect([...buggy.precompileQualityMeshes()]).toContain(sparks)
   expect([...buggy.precompileFirstMeshes()]).toContain(sparks)
   expect(sparks.geometry.instanceCount).toBeGreaterThan(0)
  } finally {buggy.dispose();w.physics.free()}
 })
 it('carries skin into the parked driver and refreshes it on each handoff', async () => {
  const w = world(), { slot, swapper } = player(w, 'rey')
  try {
   expect(slot.current.colors.skin).toBe('#ef7719')
   slot.current.setColors('#446688', '#201000', '#112233', '#aa79e6')
   await swapper.prepare('omega')
   expect(swapper.cached('omega')?.colors.skin).toBe('#aa79e6')
   slot.current.setColors('#446688', '#201000', '#112233', '#21bfad')
   const truck = swapper.swap('omega')
   expect(truck.colors.skin).toBe('#21bfad')
   truck.setColors('#ffffff', '#000000', '#555555')
   expect(swapper.swap('rey').colors).toEqual({ body: '#ffffff', accent: '#000000', trim: '#555555', skin: '#21bfad' })
  } finally {
   swapper.dispose()
   slot.current.dispose()
   w.physics.free()
  }
 })
 it('keeps the full pose, velocity, identity and controls',()=>{
  const w=world(),{slot,swapper}=player(w);w.step(60)
  const old=slot.current,p=old.body.translation()
  old.body.setLinvel({x:3,y:0,z:-9},true);old.input.y=1;old.input.zorb=false;old.wind.set(1,0,2)
  const attitude = new T.Quaternion().setFromEuler(new T.Euler(0,.8,2.4,'YXZ'))
  old.body.setRotation(attitude,true)
  old.body.setAngvel({x:.25,y:-.5,z:.75},true)
  const next=swapper.swap('jet'),n=next.body.translation(),v=next.body.linvel(),r=next.body.rotation(),w3=next.body.angvel()
  expect(next).not.toBe(old);expect(slot.current).toBe(next);expect(next.kind).toBe('jet')
  expect(n).toEqual(p)
  expect([v.x,v.y,v.z]).toEqual([3,0,-9])
  expect([w3.x,w3.y,w3.z]).toEqual([.25,-.5,.75])
  expect(Math.abs(attitude.dot(new T.Quaternion().copy(r)))).toBeCloseTo(1,6)
  expect(Math.abs(attitude.dot(next.object.quaternion))).toBeCloseTo(1,6)
  expect({id:next.id,name:next.name,slot:next.spawnSlot,colors:next.colors,throttle:next.input.y}).toEqual({id:'7',name:'Ada',slot:3,colors:{body:'#ff8800',accent:'#00ffaa',trim:'#0c0e11',skin:'#ef7719'},throttle:1})
  expect(next.wind.toArray()).toEqual([1,0,2])
  expect(old.body.isEnabled()).toBe(false)
  w.physics.free()
 })
 it('keeps both shared headlights lit on the next frame of a nighttime round trip',({onTestFinished})=>{
  const initial=headlightsEnabled.value
  onTestFinished(()=>{headlightsEnabled.value=initial})
  headlightsEnabled.value=true
  const w=world(),{swapper}=player(w)
  w.game.scene.userData.headlightLevel=1
  const beams=()=>w.game.scene.getObjectsByProperty('isSpotLight',true) as T.SpotLight[]
  const original=beams()
  expect(original).toHaveLength(2)
  for(const kind of ['hovercraft','buggy'] as const){
   const oldRig=original[0].parent!
   swapper.swap(kind)
   expect(oldRig.parent).toBeNull()
   // Simulate a stale traversal after the new owner, with the former vehicle parked.
   w.game.scene.add(oldRig)
   w.step();w.game.scene.updateMatrixWorld()
   expect(beams().map(b=>b.id)).toEqual(original.map(b=>b.id))
   expect(original.every(b=>b.intensity>0&&b.parent===b.target.parent)).toBe(true)
   oldRig.removeFromParent()
  }
  swapper.dispose();w.physics.free()
 })
 it('does nothing when the player already drives that kind, aliases included',()=>{
  const w=world(),{slot,swapper}=player(w),before=slot.current
  expect(swapper.swap('buggy')).toBe(before);expect(swapper.swap('buggy-syn3h')).toBe(before);expect(swapper.swap('buggy-classic')).toBe(before);expect(before.body.isValid()).toBe(true)
  w.physics.free()
 })
 it('lifts a resting switch clear of the ground or the lava surface',()=>{
  const w=world(),{slot,swapper}=player(w)
  slot.current.body.setTranslation({x:5,y:-4,z:5},true)
  slot.current.wheelsGrounded=1
  expect(swapper.swap('jet').body.translation().y).toBeCloseTo(REST_HEIGHT.jet+SWAP_CLEARANCE,5)
  ;(w.terrain as {liquidHeightAt?:(x:number,z:number)=>number}).liquidHeightAt=()=>6
  slot.current.wheelsGrounded=1
  expect(swapper.swap('hovercraft').body.translation().y).toBeCloseTo(6+REST_HEIGHT.hovercraft+SWAP_CLEARANCE,5)
  w.physics.free()
 })
 it('leaves no orphaned body, collider, object, system, effect or listener after twelve swaps',()=>{
  const w=world(),{slot,swapper}=player(w);w.step(30)
  // One full cycle first, so each kind's census is taken from a world that has already swapped.
  for(const kind of KINDS){swapper.swap(kind);w.step(5)}
  const baseline=new Map<VehicleKind,ReturnType<typeof census>>(),hooks=new Map<VehicleKind,number>()
  for(const kind of KINDS){swapper.swap(kind);w.step(5);baseline.set(kind,census(w));hooks.set(kind,listeners(slot.current))}
  const seen=new Set<Vehicle>()
  for(let round=0;round<3;round++)for(const kind of KINDS){
   const previous=slot.current,next=swapper.swap(kind);w.step(5)
   expect(previous.body.isEnabled(),`${kind}: old body disabled`).toBe(false)
   expect(previous.object.parent,`${kind}: old object out of the scene`).toBeNull()
   expect(listeners(previous),`${kind}: nothing still listening to the old vehicle`).toBe(0)
   expect(census(w),`${kind}: same census as the first time`).toEqual(baseline.get(kind))
   expect(listeners(next),`${kind}: same listeners as the first time`).toBe(hooks.get(kind))
   seen.add(next)
  }
  expect(seen.size).toBe(KINDS.length)
  const p=slot.current.body.translation();expect(Number.isFinite(p.y)).toBe(true);expect(p.y).toBeGreaterThan(-.3)
  const cached=[...seen].filter(v=>v!==slot.current)
  swapper.dispose()
  for(const v of cached)expect(v.body.isValid()).toBe(false)
  expect(slot.current.body.isValid()).toBe(true)
  w.physics.free()
 })
 it('keeps the same two lights and parks inactive controllers and colliders',()=>{
  const w=world(),{slot,swapper}=player(w),old=slot.current
  const lights:T.SpotLight[]=[];w.game.scene.traverse(o=>{if(o instanceof T.SpotLight)lights.push(o)})
  expect(lights).toHaveLength(2)
  const next=swapper.swap('hovercraft'),parked=old.body.translation()
  expect(w.systems).not.toContain(old);expect(old.body.isEnabled()).toBe(false)
  w.step(30)
  expect(old.body.translation()).toEqual(parked)
  const after:T.SpotLight[]=[];w.game.scene.traverse(o=>{if(o instanceof T.SpotLight)after.push(o)})
  expect(after).toEqual(lights)
  // The same two lights, moved to the hovercraft's own lamps: its one lamp pose (effects/lamps.ts).
  const lamp=LAMP_POSES.hovercraft
  expect(after.map(o=>o.position.toArray())).toEqual([[-lamp.x,lamp.y,lamp.z],[lamp.x,lamp.y,lamp.z]])
  expect(swapper.swap('buggy')).toBe(old)
  expect(next.body.isEnabled()).toBe(false)
  expect(old.body.isEnabled()).toBe(true)
  swapper.dispose();w.physics.free()
 })
 it('does not emit engine particles while the vehicle is zorbed',()=>{
  const w=world(),{swapper}=player(w,'jet')
  w.step(60)
  const stats=w.game.scene.userData.vehicleEffects as {emitted:number}
  expect(stats.emitted).toBeGreaterThan(0)
  w.game.input.state.zorb=true;w.step(2)
  const before=stats.emitted
  w.step(60)
  expect(stats.emitted).toBe(before)
  swapper.dispose();w.physics.free()
 })
 it('releases a parked hold before reusing the same cached body',()=>{
  const w=world(),{slot,swapper}=player(w),materialize=w.game.add(new Materialize(w.game,w.terrain))
  const change=(kind:VehicleKind)=>{const previous=slot.current,next=swapper.swap(kind);if(next!==previous){materialize.cancel(previous);void materialize.begin(next)}return next}
  const jet=change('jet');w.step(10)
  expect(jet.body.isKinematic()).toBe(true)
  expect(change('jet')).toBe(jet);expect(materialize.isHeld(jet)).toBe(true)
  const tank=change('tank');w.step(10)
  expect(jet.body.isEnabled()).toBe(false);expect(jet.body.isKinematic()).toBe(false)
  expect(jet.object.userData.materializing).toBeUndefined()
  const holdSteps=Math.ceil((Number(params.get('materialize.hold')!.value)+0.5)/FIXED_DT)
  expect(change('jet')).toBe(jet);w.step(holdSteps)
  expect(tank.body.isEnabled()).toBe(false);expect(tank.object.userData.materializing).toBeUndefined()
  expect(jet.body.isEnabled()).toBe(true);expect(jet.body.isKinematic()).toBe(false)
  expect(materialize.isHeld(jet)).toBe(false)
  materialize.dispose();swapper.dispose();w.physics.free()
 })
 it.each([
  { label: 'a slow creep', linear: {x:.00001,y:0,z:0}, angular: {x:0,y:0,z:0}, support: true },
  { label: 'a pure spin', linear: {x:0,y:0,z:0}, angular: {x:.25,y:0,z:0}, support: true },
  { label: 'an unsupported apex', linear: {x:0,y:0,z:0}, angular: {x:0,y:0,z:0}, support: false },
 ])('keeps physics active for $label throughout the scan', ({linear, angular, support}) => {
  const w=world(),{slot,swapper}=player(w),materialize=w.game.add(new Materialize(w.game,w.terrain))
  const old=slot.current
  old.body.setTranslation({x:0,y:40,z:0},true)
  old.body.setLinvel(linear,true);old.body.setAngvel(angular,true)
  old.wheelsGrounded=support?1:0
  const pose=capturePlayerSwap(old,w.physics)
  const next=swapper.swap('tank',0,pose)
  void materialize.begin(next,{swap:pose.atRest?'resting':'moving',holdSeconds:.5})
  expect(next.body.translation().y).toBe(40)
  expect(materialize.isHeld(next)).toBe(false)
  expect(next.object.userData.materializing).toBeUndefined()
  w.step(10)
  expect(next.body.translation().y).toBeLessThan(40)
  const falling=next.body.linvel().y
  w.step(20)
  expect(materialize.isMaterializing(next)).toBe(false)
  expect(next.body.linvel().y).toBeLessThan(falling)
  materialize.dispose();swapper.dispose();w.physics.free()
 })
 it('retains the resting attitude through a lifted scan and release',()=>{
  const w=world(),{slot,swapper}=player(w),materialize=w.game.add(new Materialize(w.game,w.terrain))
  const old=slot.current
  const attitude=new T.Quaternion().setFromEuler(new T.Euler(.2,.8,.3))
  old.body.setRotation(attitude,true)
  old.wheelsGrounded=1
  // Match the ordinary grounded Buggy's awake suspension residue, with a stable recent pose.
  old.body.setLinvel({x:.000002,y:.00009,z:.000002},true)
  old.body.setAngvel({x:0,y:0,z:-.0000014},true)
  expect(capturePlayerSwap(old,w.physics).atRest).toBe(false)
  for(let i=0;i<8;i++)old.postPhysics(FIXED_DT)
  const pose=capturePlayerSwap(old,w.physics)
  expect(pose.atRest).toBe(true)
  old.body.setLinvel({x:.00001,y:0,z:0},true)
  expect(capturePlayerSwap(old,w.physics).atRest).toBe(false)
  old.body.setLinvel(pose.linvel,true)
  const next=swapper.swap('tank',0,pose)
  void materialize.begin(next,{swap:'resting',hover:3,holdSeconds:.3})
  const height=next.body.translation().y
  expect(height).toBeGreaterThan(pose.position.y)
  w.step(10)
  expect(materialize.isHeld(next)).toBe(true)
  expect(next.body.translation().y).toBe(height)
  expect(Math.abs(attitude.dot(new T.Quaternion().copy(next.body.rotation())))).toBeCloseTo(1,6)
  materialize.cancel(next)
  expect(next.body.isDynamic()).toBe(true)
  expect(Math.abs(attitude.dot(new T.Quaternion().copy(next.body.rotation())))).toBeCloseTo(1,6)
  materialize.dispose();swapper.dispose();w.physics.free()
 })
 // Issue 83: a swap must not stop a moving vehicle. Every kind, from and to, at speed in the air.
 it.each(KINDS)('never stops a vehicle switched to the %s at speed: no hold, the same velocity',kind=>{
  const w=world(),{slot,swapper}=player(w,kind==='buggy'?'jet':'buggy'),materialize=w.game.add(new Materialize(w.game,w.terrain))
  slot.current.body.setTranslation({x:0,y:60,z:0},true);slot.current.body.setLinvel({x:30,y:-2,z:-10},true)
  const next=swapper.swap(kind),v=next.body.linvel()
  expect([v.x,v.y,v.z]).toEqual([30,-2,-10].map(n=>expect.closeTo(n,4)))
  void materialize.begin(next,{swap:'moving'})
  expect(materialize.isHeld(next)).toBe(false);expect(next.body.isKinematic()).toBe(false)
  expect(next.object.userData.materializing).toBeUndefined()
  const x0=next.body.translation().x
  w.step(15)
  const after=next.body.linvel()
  expect(Math.hypot(after.x,after.z)).toBeGreaterThan(20)
  expect(next.body.translation().x-x0).toBeGreaterThan(5)
  expect(materialize.isMaterializing(next)).toBe(true)
  materialize.dispose();swapper.dispose();w.physics.free()
 })
 it('keeps a vehicle switched on the sea bed on the bed, and lifts one out of lava',()=>{
  const w=world(),{slot,swapper}=player(w),materialize=w.game.add(new Materialize(w.game,w.terrain))
  const t=w.terrain as {liquidHeightAt?:(x:number,z:number)=>number;liquidKindAt?:(x:number,z:number)=>'water'|'lava'|null}
  t.liquidHeightAt=()=>8;t.liquidKindAt=()=>'water'
  w.step(30)
  slot.current.body.setLinvel({x:0,y:0,z:0},true)
  slot.current.body.setAngvel({x:0,y:0,z:0},true)
  slot.current.wheelsGrounded=1
  const bedY=slot.current.body.translation().y,jet=swapper.swap('jet')
  expect(jet.body.translation().y).toBeCloseTo(Math.max(bedY,REST_HEIGHT.jet+SWAP_CLEARANCE),5)
  materialize.cancel(slot.current);void materialize.begin(jet,{carry:{linvel:{...jet.body.linvel()},angvel:{x:0,y:0,z:0}}})
  w.step(5)
  expect(jet.body.translation().y).toBeLessThan(8)
  materialize.cancel(jet)
  t.liquidKindAt=()=>'lava'
  jet.body.setLinvel({x:0,y:0,z:0},true)
  jet.body.setAngvel({x:0,y:0,z:0},true)
  jet.wheelsGrounded=1
  expect(swapper.swap('tank').body.translation().y).toBeCloseTo(8+REST_HEIGHT.tank+SWAP_CLEARANCE,5)
  materialize.dispose();swapper.dispose();w.physics.free()
 })
 it('still removes the old vehicle when a slot listener throws',()=>{
  const w=world(),{slot,swapper}=player(w),old=slot.current
  slot.onChange(()=>{throw new Error('listener failed')})
  expect(()=>swapper.swap('jet')).toThrow('listener failed')
  expect(old.body.isEnabled()).toBe(false);expect(slot.current.kind).toBe('jet');expect(w.systems.includes(old)).toBe(false)
  w.physics.free()
 })
 it('releases parked ZorbShield cleanly when swapping while zorbed and never flashes a stale shield on return',()=>{
  const w=world(),{slot,swapper}=player(w,'buggy')
  const countZorbShields=()=>{
   let total=0,visible=0
   w.game.scene.traverse(o=>{
    if(o.name==='zorb-shield'){total++;if(o.visible)visible++}
   })
   return {total,visible}
  }
  try{
   w.step(10)
   w.game.input.state.zorb=true
   slot.current.input.zorb=true
   w.step(15)
   expect(countZorbShields()).toEqual({total:1,visible:1})
   for(const kind of ['jet','hovercraft','buggy'] as const){
    swapper.swap(kind)
    w.step(10)
    expect(countZorbShields(),`after zorbed swap to ${kind}`).toEqual({total:1,visible:1})
   }
   // Turn Zorb off and let the active shield collapse completely.
   w.game.input.state.zorb=false
   slot.current.input.zorb=false
   w.step(120)
   expect(countZorbShields()).toEqual({total:0,visible:0})
   // Swapping back to previously zorbed cached vehicles with Zorb OFF must never flash a stale shield.
   for(const kind of ['jet','hovercraft'] as const){
    swapper.swap(kind)
    expect(countZorbShields(),`immediate frame swapping back to ${kind} with Zorb off`).toEqual({total:0,visible:0})
    w.step(5)
    expect(countZorbShields(),`after stepping ${kind} with Zorb off`).toEqual({total:0,visible:0})
   }
  }finally{
   swapper.dispose();slot.current.dispose();w.physics.free()
  }
 })
 it('clears vehicle-specific special toggle across vehicle-kind swaps while keeping zorb',()=>{
  const w=world(),{slot,swapper}=player(w,'hovercraft')
  try{
   w.step(10)
   w.game.input.state.special=true
   w.game.input.state.zorb=true
   KEEP_SPECIAL_ON_EXIT.add(w.game.input.state)
   slot.current.input.special=true
   slot.current.input.zorb=true
   KEEP_SPECIAL_ON_EXIT.add(slot.current.input)
   const buggy=swapper.swap('buggy')
   expect(w.game.input.state.special).toBe(false)
   expect(buggy.input.special).toBe(false)
   expect(KEEP_SPECIAL_ON_EXIT.has(w.game.input.state)).toBe(false)
   expect(KEEP_SPECIAL_ON_EXIT.has(buggy.input)).toBe(false)
   expect(buggy.input.zorb).toBe(true)
   w.step(5)
   expect(buggy.wingsOpen).toBe(false)
   // Enable Buggy wings and verify swapping to Jet also clears special while keeping zorb.
   w.game.input.state.special=true
   buggy.input.special=true
   const jet=swapper.swap('jet')
   expect(w.game.input.state.special).toBe(false)
   expect(jet.input.special).toBe(false)
   expect(jet.input.zorb).toBe(true)
  }finally{
   swapper.dispose();slot.current.dispose();w.physics.free()
  }
 })
 // Bug caught (#970): a Space tap in a Cyber build without thrusters (Knobby, Leviathan; Tracks is
 // lab only and cannot be swapped into in play) left the toggle on, and the swap to Standard carried it, so Standard arrived boosting with no
 // key held and nothing but another Space press would stop it.
 it.each([['Knobby',1],['Leviathan',3]] as const)('a Space tap in Cyber %s does not arrive in Standard as a burning thruster (#970)',(_name,config)=>{
  const w=world(),{slot,swapper}=player(w,'cyber')
  try{
   w.step(10)
   const other=swapper.swap('cyber',config)
   expect(other.config).toBe(config)
   w.step(10)
   w.game.input.state.special=true
   other.input.special=true
   const standard=swapper.swap('cyber',0) as Vehicle&{thrusterMode:string;thrusterFuel:number}
   expect(standard.config).toBe(0)
   expect(w.game.input.state.special).toBe(false)
   expect(standard.input.special).toBe(false)
   w.step(150)
   expect(standard.thrusterMode).toBe('off')
   expect(standard.thrusterFuel).toBe(1)
  }finally{
   swapper.dispose();slot.current.dispose();w.physics.free()
  }
 })
})
