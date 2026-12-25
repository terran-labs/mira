import {describe,it,expect} from 'vitest'
import * as T from 'three/webgpu'
import {RibbonBatch} from '../../src/vehicles/effects/RibbonBatch'
import {ParticleBatch} from '../../src/vehicles/effects/ParticleBatch'
import {dustSprite,glowSprite,plasmaSprite} from '../../src/vehicles/effects/sprites'
import {flashSprite} from '../../src/gear/impact/flashSprite'
import {DUST_WIND,EXHAUST_WIND,attachVehicleEffects,createGearEffects,effectNoise,hideUnusedLamps,writeVehicleLamps} from '../../src/vehicles/effects'
import {headlightCones} from '../../src/vehicles/effects/cones'
import {headlightsEnabled} from '../../src/vehicles/effects/headlights'
import {groundPools} from '../../src/vehicles/effects/pools'
import type {Game,System} from '../../src/core/Game'
import type {Terrain} from '../../src/world/Terrain'
import type {Vehicle} from '../../src/vehicles/Vehicle'
import {graphicsLevel,qualityLevel} from '../../src/core/quality'
import {params} from '../../shared/params'
describe('bounded vehicle effects',()=>{
 it('caps the quad ring and rejects teleport bridges',()=>{
  const r=new RibbonBatch(4),a=new T.Vector3(),b=new T.Vector3(0,0,1),side=new T.Vector3(1,0,0),color=new T.Color()
  for(let i=0;i<20;i++)r.add(a,b,side,.5,60,.25,color)
  expect(r.used).toBe(4);expect(r.mesh.geometry.drawRange.count).toBe(24)
  expect(r.mesh.geometry.attributes.position.count).toBe(16)
  r.clear();r.add(a,new T.Vector3(0,0,1000),side,.5,60,.25,color);expect(r.used).toBe(0)
  r.dispose()
 })
 it('overwrites fixed particle slots without growing buffers',()=>{
  const p=new ParticleBatch(8,dustSprite),v=new T.Vector3(),c=new T.Color()
  for(let i=0;i<500;i++)p.emit(v,v,.3,1,2,c)
  expect(p.mesh.geometry.instanceCount).toBe(8);expect(p.mesh.geometry.attributes.fxOrigin.count).toBe(8)
  expect(p.emitted).toBe(500);p.dispose()
 })
 it('pools additive FX sprites and unfogged fireworks batches into shared SpriteNodeMaterials (#151)', () => {
  const dustFog = new ParticleBatch(8, dustSprite, false, 2, { fog: true })
  const smokeNoFog = new ParticleBatch(8, dustSprite, false, 2, { fog: false })
  const energy = new ParticleBatch(8, glowSprite, true, 2)
  const green = new ParticleBatch(8, plasmaSprite(false), true, 2)
  const red = new ParticleBatch(8, plasmaSprite(true), true, 2)
  const impactFlash = new ParticleBatch(8, flashSprite, true, 2, { fog: true })
  const fireworkFlash = new ParticleBatch(8, flashSprite, true, 2, { fog: false })
  try {
   expect(smokeNoFog.mesh.material).toBe(dustFog.mesh.material)
   expect((dustFog.mesh.userData.particleBatchState as { fogScale: number }).fogScale).toBe(1)
   expect((smokeNoFog.mesh.userData.particleBatchState as { fogScale: number }).fogScale).toBe(0)
   expect(green.mesh.material).toBe(energy.mesh.material)
   expect(red.mesh.material).toBe(energy.mesh.material)
   expect(impactFlash.mesh.material).toBe(energy.mesh.material)
   expect(fireworkFlash.mesh.material).toBe(energy.mesh.material)
   expect((impactFlash.mesh.userData.particleBatchState as { fogScale: number }).fogScale).toBe(1)
   expect((fireworkFlash.mesh.userData.particleBatchState as { fogScale: number }).fogScale).toBe(0)
  } finally {
   dustFog.dispose(); smokeNoFog.dispose(); energy.dispose(); green.dispose(); red.dispose(); impactFlash.dispose(); fireworkFlash.dispose()
  }
 })
 it('restores particle detail after a failed preview and reuses the prepared Minimal graph', () => {
  const scene = new T.Scene()
  const dust = new ParticleBatch(8, dustSprite)
  scene.add(dust.mesh)
  // Each look is its own material, so neither pipeline is released while the other draws.
  const low = dust.mesh.material
  let minimal: typeof low | null = null
  try {
   expect(() => ParticleBatch.drawCoveredMinimal(scene, () => {
    minimal = dust.mesh.material
    throw new Error('Draw failed')
   })).toThrow('Draw failed')
   expect(dust.mesh.material).toBe(low)
   expect(minimal).not.toBe(low)
   dust.resetCapacity(4, 1)
   expect(dust.mesh.material).toBe(minimal)
   dust.resetCapacity(8, 2)
   expect(dust.mesh.material).toBe(low)
  } finally { dust.dispose() }
 })
 it('keeps each live effect material while resetting its quality-sized emission ring', () => {
  const graphics = graphicsLevel.value, quality = qualityLevel.value
  const scene = new T.Scene()
  let effects: System | undefined
  const game = {
   scene,
   add(system: System) { effects = system },
   remove(system: System) { system.dispose?.() },
  } as unknown as Game
  const meshes = () => scene.children.filter((mesh): mesh is ParticleBatch['mesh'] =>
   mesh instanceof T.Mesh && mesh.material instanceof T.SpriteNodeMaterial)
  const position = new T.Vector3(5, 6, 7), direction = new T.Vector3(0, 0, 1)
  let gearFx: ReturnType<typeof createGearEffects> | undefined
  try {
   graphicsLevel.value = 1
   qualityLevel.value = 2
   gearFx = createGearEffects(game)
   const batches = meshes(), materials = batches.map(mesh => mesh.material)
   const uniqueMaterials = new Set(materials)
   // Dust, pooled additive FX (green/red plasma), flames, and shared embers/crust sparks.
   expect(uniqueMaterials.size).toBe(4)
   // Idle parents and water-disabled children can both be hidden when preparation starts.
   for (const fixtures of [effects!.precompileMeshes!(), effects!.precompileQualityMeshes!()]) {
    const prepared = new Set(fixtures)
    for (const mesh of batches) {
     expect(prepared.has(mesh)).toBe(true)
     expect(prepared.has(mesh.children.find(child => child.userData.splitAcrossWater) as T.Mesh)).toBe(true)
    }
   }
   const medium = batches.map(mesh => mesh.geometry.instanceCount)
   let releasedGeometry = 0, releasedMaterials = 0
   for (const mesh of batches) {
    mesh.geometry.addEventListener('dispose', () => releasedGeometry++)
   }
   for (const material of uniqueMaterials) {
    material.addEventListener('dispose', () => releasedMaterials++)
   }
   effects!.update!(.05, 1)
   gearFx.muzzle(position, direction, true)
   expect(batches[2].geometry.attributes.fxSettings.getX(0)).toBeCloseTo(.05)
   expect(batches[1].geometry.attributes.fxSettings.getX(0)).toBeLessThan(0)

   graphicsLevel.value = 2
   qualityLevel.value = 3
   effects!.update!(.05, 1)
   expect(meshes()).toEqual(batches)
   const high = batches.map(mesh => mesh.geometry.instanceCount)
   for (let i = 0; i < batches.length; i++) {
    expect(batches[i].material).toBe(materials[i])
    expect(high[i]).toBeGreaterThan(medium[i])
    expect(batches[i].geometry.attributes.fxSettings.count).toBe(high[i])
    expect(batches[i].geometry.attributes.fxSettings.getX(0)).toBeLessThan(0)
   }
   expect(releasedGeometry).toBe(6)
   expect(releasedMaterials).toBe(0)
   gearFx.muzzle(position, direction)
   expect(batches[1].geometry.attributes.fxSettings.getX(0)).toBeCloseTo(.1)
   expect(batches[2].geometry.attributes.fxSettings.getX(0)).toBeLessThan(0)

   graphicsLevel.value = 1
   qualityLevel.value = 2
   effects!.update!(.05, 1)
   expect(batches.map(mesh => mesh.geometry.instanceCount)).toEqual(medium)
   for (let i = 0; i < batches.length; i++) expect(batches[i].material).toBe(materials[i])
   gearFx.dispose()
   expect(releasedMaterials).toBe(4)
   expect(meshes()).toHaveLength(0)
  } finally {
   gearFx?.dispose()
   graphicsLevel.value = graphics
   qualityLevel.value = quality
  }
 })
 it('has repeatable cosmetic variation',()=>{
  expect(effectNoise(42)).toBe(effectNoise(42));expect(effectNoise(42)).not.toBe(effectNoise(43))
  for(let i=0;i<100;i++){expect(effectNoise(i)).toBeGreaterThanOrEqual(0);expect(effectNoise(i)).toBeLessThan(1)}
 })
 it('skips lamp blobs for a vehicle whose skin has its own lamps and collapses the spare slots',({onTestFinished})=>{
  const initial=headlightsEnabled.value
  onTestFinished(()=>{headlightsEnabled.value=initial})
  headlightsEnabled.value=true
  const batch=new T.InstancedMesh(new T.BufferGeometry(),new T.MeshBasicMaterial(),512);batch.count=8
  const head=new T.Color(1,1,.8),tail=new T.Color(1,0,0),m=new T.Matrix4(),p=new T.Vector3(),q=new T.Quaternion(),scale=new T.Vector3()
  const vehicle=(x:number,own:boolean)=>{const object=new T.Object3D();object.position.x=x;if(own)object.userData.ownLamps=true
   const points=[0,1,2,3].map(i=>{const point=new T.Object3D();point.position.z=i;object.add(point);return point});object.updateWorldMatrix(true,true);return {object,points}}
  const plain=vehicle(10,false),own=vehicle(20,true)
  // Stale data from an earlier frame, when both vehicles still drew blobs.
  for(let i=0;i<8;i++)batch.setMatrixAt(i,new T.Matrix4().makeTranslation(99,0,0))
  let index=writeVehicleLamps(batch,0,own.object,own.points,head,tail)
  expect(index).toBe(0)
  index=writeVehicleLamps(batch,index,plain.object,plain.points,head,tail)
  expect(index).toBe(4)
  hideUnusedLamps(batch,index)
  for(let i=0;i<4;i++){batch.getMatrixAt(i,m);m.decompose(p,q,scale);expect(p.x).toBe(10);expect(p.z).toBe(i);expect(scale.x).toBe(1)}
  const c=new T.Color();batch.getColorAt(0,c);expect(c.g).toBeCloseTo(1);batch.getColorAt(1,c);expect(c.g).toBe(0)
  // Three's decompose reports unit scale for a singular matrix, so read the element itself.
  for(let i=4;i<8;i++){batch.getMatrixAt(i,m);expect(m.elements[0]).toBe(0);expect(m.elements[12]).toBe(0)}
  // The flag is read every frame: a skin that sets it after loading stops its blobs.
  plain.object.userData.ownLamps=true
  index=writeVehicleLamps(batch,0,plain.object,plain.points,head,tail);hideUnusedLamps(batch,index)
  expect(index).toBe(0);batch.getMatrixAt(0,m);expect(m.elements[0]).toBe(0)
  batch.geometry.dispose();batch.material.dispose()
 })
 it('gives a new particle its share of the wind at its birth position, once',()=>{
  const p=new ParticleBatch(4,dustSprite),at=new T.Vector3(10,2,-30),v=new T.Vector3(1,3,0),c=new T.Color(),asked:number[][]=[]
  const v3=p.mesh.geometry.getAttribute('fxVelocity'),velocity=()=>Array.from({length:v3.count*3},(_,k)=>v3.getComponent(Math.floor(k/3),k%3))
  // No share: untouched, and the wind is not even asked.
  p.drift=(x,y,z,out)=>{asked.push([x,y,z]);out.x=4;out.z=-2};p.emit(at,v,1,1,0,c)
  expect(velocity().slice(0,3)).toEqual([1,3,0]);expect(asked.length).toBe(0)
  p.windShare=.5;p.emit(at,v,1,1,0,c)
  expect(velocity().slice(3,6)).toEqual([3,3,-1]);expect(asked).toEqual([[10,2,-30]])
  // A calm world, or a wind function that fails, leaves the particle as emitted.
  p.drift=(_x,_y,_z,out)=>{out.x=0;out.z=0};p.emit(at,v,1,1,0,c);expect(velocity().slice(6,9)).toEqual([1,3,0])
  p.drift=(_x,_y,_z,out)=>{out.x=NaN;out.z=NaN};p.emit(at,v,1,1,0,c);expect(velocity().slice(9,12)).toEqual([1,3,0])
  p.dispose()
 })
 it('dust takes more of the wind than exhaust',()=>{expect(DUST_WIND).toBeCloseTo(.6);expect(EXHAUST_WIND).toBeCloseTo(.3)})
 it('collapses front lamp blobs without hiding tail lamps when headlights are off',({onTestFinished})=>{
  const initial=headlightsEnabled.value
  onTestFinished(()=>{headlightsEnabled.value=initial})
  headlightsEnabled.value=true
  const batch=new T.InstancedMesh(new T.BufferGeometry(),new T.MeshBasicMaterial(),512);batch.count=4
  const object=new T.Object3D()
  const points=[0,1,2,3].map(i=>{const point=new T.Object3D();point.position.z=i+1;object.add(point);return point})
  object.updateWorldMatrix(true,true)
  const head=new T.Color(1,1,.8),tail=new T.Color(1,0,0),m=new T.Matrix4()
  const next=writeVehicleLamps(batch,0,object,points,head,tail,m,false)
  expect(next).toBe(4)
  for(const front of [0,2]){batch.getMatrixAt(front,m);expect(m.elements[0]).toBe(0)}
  for(const rear of [1,3]){batch.getMatrixAt(rear,m);expect(m.elements[0]).toBe(1)}
  batch.geometry.dispose();batch.material.dispose()
 })
 it('turns off local spotlights, cones, and ground pools while zorbed at night and restores them afterwards',({onTestFinished})=>{
  const savedEnabled=headlightsEnabled.value
  const savedCones=headlightCones.value
  const savedPools=groundPools.value
  onTestFinished(()=>{
   headlightsEnabled.value=savedEnabled
   params.set(headlightCones.def.id,savedCones)
   params.set(groundPools.def.id,savedPools)
  })
  headlightsEnabled.value=true
  params.set(headlightCones.def.id,1)
  params.set(groundPools.def.id,true)
  const systems:System[]=[]
  const scene=new T.Scene()
  scene.userData.headlightLevel=1
  const camera=new T.PerspectiveCamera()
  camera.position.set(0,3,8);camera.updateMatrixWorld(true)
  const game={
   scene,camera,frames:0,
   renderer:{toneMappingExposure:1},
   add(system:System){systems.push(system)},
   remove(system:System){system.dispose?.();const idx=systems.indexOf(system);if(idx>=0)systems.splice(idx,1)},
  } as unknown as Game
  const terrain={
   size:1000,renderCellSize:4,
   heightAt:()=>0,
   normalAt:(_x:number,_z:number,out:T.Vector3)=>out.set(0,1,0),
   spawnPoint:()=>({position:new T.Vector3(0,2,0),heading:0}),
   dispose(){},
  } as unknown as Terrain
  const makeVehicle=(kind:Vehicle['kind'],x:number)=>{
   const object=new T.Object3D();object.position.set(x,0,0)
   const v={
    kind,object,wheelsGrounded:4,wingsOpen:false,zorbed:false,landedThisStep:false,landingImpact:0,
    colors:{body:'#1768b4',accent:'#49e6ff'},
    input:{x:0,y:0,z:0,w:0,brakes:false,special:false,fire:false,zorb:false},
    body:{linvel:()=>({x:0,y:0,z:0})},
    getWingTip:()=>false,
   } as unknown as Vehicle & {zorbed:boolean}
   scene.add(object)
   return v
  }
  const local=makeVehicle('buggy-syn3h',0)
  const remote=makeVehicle('buggy-syn3h',12)
  const detachLocal=attachVehicleEffects(game,terrain,local,{local:true})
  const detachRemote=attachVehicleEffects(game,terrain,remote,{local:false})
  try{
   const cones=scene.getObjectByName('headlight-cones') as T.InstancedMesh
   const spots:T.SpotLight[]=[];scene.traverse(o=>{if(o instanceof T.SpotLight)spots.push(o)})
   expect(spots.length).toBeGreaterThan(0)
   const drawFrame=(dt=1)=>{
    game.frames=(game.frames??0)+1
    for(const s of systems)s.update?.(dt,1)
    scene.updateMatrixWorld(true)
    cones.onBeforeRender({} as Parameters<typeof cones.onBeforeRender>[0],scene,camera,cones.geometry,cones.material as T.Material,new T.Group())
   }
   const activeCones=()=>{
    let count=0;const m=new T.Matrix4()
    for(let i=0;i<cones.count;i++){cones.getMatrixAt(i,m);if(m.elements[0]!==0)count++}
    return count
   }
   drawFrame()
   expect(spots[0].intensity).toBeGreaterThan(0)
   expect(activeCones()).toBe(4)
   expect((scene.userData.vehicleEffects as {pools:number}).pools).toBeGreaterThan(0)

   local.zorbed=true;remote.zorbed=true
   drawFrame()
   for(const s of spots)expect(s.intensity).toBe(0)
   expect(activeCones()).toBe(0)
   expect((scene.userData.vehicleEffects as {pools:number}).pools).toBe(0)

   local.zorbed=false;remote.zorbed=false
   drawFrame()
   expect(spots[0].intensity).toBeGreaterThan(0)
   expect(activeCones()).toBe(4)
   expect((scene.userData.vehicleEffects as {pools:number}).pools).toBeGreaterThan(0)
  }finally{detachRemote();detachLocal()}
 })
 // Every lit shader is built for the lights in the scene. A climb to High attaches the two headlights; when
 // Resume stopped it they stayed, and play rebuilt the whole view for lights that were off (#932).
 it('takes off the headlights a stopped climb attached, and keeps the ones play has drawn with',({onTestFinished})=>{
  const saved=headlightsEnabled.value
  onTestFinished(()=>{headlightsEnabled.value=saved})
  headlightsEnabled.value=false
  const systems:System[]=[],scene=new T.Scene()
  scene.userData.headlightLevel=1 // night: the lamps would be lit
  const game={
   scene,camera:new T.PerspectiveCamera(),frames:0,renderer:{toneMappingExposure:1},isApplyingQuality:false,
   add(system:System){systems.push(system)},remove(system:System){system.dispose?.()},
  }
  const terrain={
   size:1000,renderCellSize:4,heightAt:()=>0,normalAt:(_x:number,_z:number,out:T.Vector3)=>out.set(0,1,0),
   spawnPoint:()=>({position:new T.Vector3(0,2,0),heading:0}),dispose(){},
  } as unknown as Terrain
  const object=new T.Object3D();scene.add(object)
  const vehicle={
   kind:'buggy-syn3h',object,wheelsGrounded:4,wingsOpen:false,zorbed:false,landedThisStep:false,landingImpact:0,
   colors:{body:'#1768b4',accent:'#49e6ff'},input:{x:0,y:0,z:0,w:0,brakes:false,special:false,fire:false,zorb:false},
   body:{linvel:()=>({x:0,y:0,z:0})},getWingTip:()=>false,
  } as unknown as Vehicle
  const detach=attachVehicleEffects(game as unknown as Game,terrain,vehicle,{local:true})
  const frame=()=>{game.frames++;for(const s of systems)s.update?.(1/60,1);for(const s of systems)s.prepareWorldDraw?.()}
  const lights=()=>{let n=0;scene.traverse(o=>{if(o instanceof T.SpotLight)n++});return n}
  const climb=(finishes:boolean)=>{
   game.isApplyingQuality=true;headlightsEnabled.value=true
   frame();for(const s of systems)s.prepareClimb?.()
   expect(lights()).toBe(2)
   if(finishes){game.isApplyingQuality=false;frame()}
   headlightsEnabled.value=false
   for(const s of systems)s.abandonClimb?.()
   frame();game.isApplyingQuality=false;frame()
  }
  try{
   frame();expect(lights()).toBe(0)
   climb(false);expect(lights()).toBe(0)
   climb(false);expect(lights()).toBe(0) // a second try starts clean
   climb(true);expect(lights()).toBe(2) // play's shaders count them now: taking them off would rebuild the view (#408)
  }finally{detach()}
 })
 // Issues 658 and 675: primary thruster plumes are drawn exclusively by procedural cones
 // (JetPlume / GameHover / CyberSkin); legacy trailing puff-flame particle emission is deleted
 // fleet-wide across every vehicle kind while ground dust wash and wingtip trails stay intact.
 it('emits zero legacy trailing puff-flame particles across the entire fleet while preserving dust wash and wingtip trails (#658, #675)',()=>{
  const systems:System[]=[]
  const scene=new T.Scene()
  const camera=new T.PerspectiveCamera()
  camera.position.set(0,30,10);camera.updateMatrixWorld(true)
  const game={
   scene,camera,frames:0,
   renderer:{toneMappingExposure:1},
   add(system:System){systems.push(system)},
   remove(system:System){system.dispose?.();const idx=systems.indexOf(system);if(idx>=0)systems.splice(idx,1)},
  } as unknown as Game
  const terrain={
   size:1000,renderCellSize:4,
   heightAt:()=>0,
   normalAt:(_x:number,_z:number,out:T.Vector3)=>out.set(0,1,0),
   spawnPoint:()=>({position:new T.Vector3(0,2,0),heading:0}),
   dispose(){},
  } as unknown as Terrain
  const makeActor=(kind:Vehicle['kind'],y:number,special:boolean,vz:number)=>{
   const object=new T.Object3D();object.position.set(0,y,0)
   return {
    kind,object,wheelsGrounded:0,wingsOpen:false,zorbed:false,landedThisStep:false,landingImpact:0,
    colors:{body:'#1768b4',accent:'#49e6ff'},
    input:{x:0,y:1,z:1,w:0,brakes:false,special,fire:false,zorb:false},
    body:{linvel:()=>({x:0,y:0,z:vz})},
    getWingTip:()=>false,
   } as unknown as Vehicle & {zorbed:boolean}
  }
  const spriteBatches=()=>scene.children.filter((o):o is ParticleBatch['mesh']=>
   o instanceof T.Mesh && o.material instanceof T.SpriteNodeMaterial)
  const additiveBatches=()=>spriteBatches().filter(m=>m.material.blending===T.AdditiveBlending)
  const dustBatch=()=>spriteBatches().find(m=>m.material.blending!==T.AdditiveBlending)!
  const activeCount=(mesh:ParticleBatch['mesh'])=>{
   const settings=mesh.geometry.getAttribute('fxSettings') as T.BufferAttribute
   let count=0
   for(let i=0;i<settings.count;i++)if(settings.getX(i)>=0)count++
   return count
  }
  const trailRibbon=()=>scene.children.find((o):o is T.Mesh=>
   o instanceof T.Mesh && !(o instanceof T.InstancedMesh) && !(o.material instanceof T.SpriteNodeMaterial) && o.visible && o.geometry.drawRange.count>0)

  const totalAdditive=()=>additiveBatches().reduce((sum,m)=>sum+activeCount(m),0)
  const jet=makeActor('jet',30,true,-35)
  scene.add(jet.object)
  const detachJet=attachVehicleEffects(game,terrain,jet,{local:true})
  try{
   // No legacy exhaust energy batch is allocated (only dust, sparks, redSparks, lava batches, marks, trails, lamps).
   expect((scene.userData.vehicleEffects as {batches:number}).batches).toBe(9)

   // Jet flight: high throttle, high forward speed -> zero additive puff flames, wingtip trails live.
   for(let i=0;i<10;i++){
    jet.object.position.z-=2.5
    camera.position.z=jet.object.position.z+10
    for(const s of systems)s.update?.(.05,1)
   }
   expect(totalAdditive()).toBe(0)
   expect(trailRibbon()).toBeDefined()

   // Jet hover: airborne hover thrusters -> still zero additive puff flames.
   jet.input.special=false
   jet.object.position.set(0,5,0)
   camera.position.set(0,6,10)
   for(let i=0;i<15;i++)for(const s of systems)s.update?.(.05,1)
   expect(totalAdditive()).toBe(0)
  }finally{detachJet();scene.remove(jet.object)}

  // Hovercraft, Buggy, Omega, Cyber, Rey, and Tank each tested solo: zero additive puff flames on dry terrain;
  // Hovercraft still raises non-additive ground dust wash under its cushion.
  const fleet: readonly (readonly [Vehicle['kind'], number, number, boolean])[] = [
   ['hovercraft', 1.2, -18, false],
   ['hovercraft', 1.2, -26, true],
   ['buggy', 1.0, -20, false],
   ['omega', 1.2, -18, false],
   ['cyber', 1.2, -18, true],
   ['rey', 1.0, -14, false],
   ['tank', 1.0, -10, false],
  ]
  for(const [kind, y, vz, special] of fleet){
   const actor=makeActor(kind, y, special, vz)
   scene.add(actor.object)
   camera.position.set(0, y+3, 10)
   const detach=attachVehicleEffects(game,terrain,actor,{local:true})
   try{
    expect((scene.userData.vehicleEffects as {batches:number}).batches).toBe(9)
    for(let i=0;i<10;i++)for(const s of systems)s.update?.(.05,1)
    expect(totalAdditive(),`${kind} (special=${special}) must emit zero legacy puff-flame particles`).toBe(0)
    if(kind==='hovercraft')expect(activeCount(dustBatch())).toBeGreaterThan(0)
   }finally{detach();scene.remove(actor.object)}
  }
 })
})
