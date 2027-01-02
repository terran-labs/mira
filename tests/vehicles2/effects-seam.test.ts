import {headlampOptics} from '../../src/vehicles/effects/headlampOptics'
import {beforeEach,describe,expect,it} from 'vitest'
import * as T from 'three/webgpu'
import type {Game,System} from '../../src/core/Game'
import type {Terrain} from '../../src/world/Terrain'
import {Vehicle} from '../../src/vehicles/Vehicle'
import {RibbonBatch} from '../../src/vehicles/effects/RibbonBatch'
import {ParticleBatch} from '../../src/vehicles/effects/ParticleBatch'
import {dustSprite} from '../../src/vehicles/effects/sprites'
import {attachVehicleEffects,writeVehicleLamps} from '../../src/vehicles/effects'
import {buggyHeadlights,HeadlightFade,headlightFadeIn,headlightFadeOut,headlightsEnabled} from '../../src/vehicles/effects/headlights'
import {lightTwilightReadability} from '../../shared/previewParams'
import {headlightCones} from '../../src/vehicles/effects/cones'
import {qualityLevel} from '../../src/core/quality'
import {params} from '../../shared/params'
import {tyreMarkStrength} from '../../src/vehicles/effects/markParams'
import {resetWaterSplitSurface,setWaterSplitSurface,syncWaterHalves} from '../../src/world/water/sideOfSurface'

/** Effects that follow the player across a world seam. */
const TILE=400
/** An attribute's own values in order, whether it has a buffer of its own or shares one (interleaved). */
const read=(a:T.BufferAttribute|T.InterleavedBufferAttribute)=>{const out:number[]=[];for(let i=0;i<a.count;i++)for(let k=0;k<a.itemSize;k++)out.push(a.getComponent(i,k));return out}
/** The buffer that uploads an attribute: its own, or the interleaved buffer it shares. */
const upload=(a:T.BufferAttribute|T.InterleavedBufferAttribute)=>a instanceof T.InterleavedBufferAttribute?a.data:a

describe('shared effect batches shift with a world seam',()=>{
 it('moves every ribbon vertex by exactly the vector and uploads the whole buffer',()=>{
  const r=new RibbonBatch(8),side=new T.Vector3(1,0,0),c=new T.Color()
  for(let i=0;i<5;i++)r.add(new T.Vector3(190+i,.1,i),new T.Vector3(190.5+i,.1,i+.5),side,.5,60,.25,c)
  const pos=r.mesh.geometry.attributes.position as T.InterleavedBufferAttribute,before=read(pos),version=upload(pos).version,whole=upload(pos).array.length
  r.shift(-TILE,TILE)
  const after=read(pos)
  for(let i=0;i<before.length;i+=3){expect(after[i]).toBe(Math.fround(before[i]-TILE));expect(after[i+1]).toBe(before[i+1]);expect(after[i+2]).toBe(Math.fround(before[i+2]+TILE))}
  expect(upload(pos).version).toBeGreaterThan(version)
  expect(upload(pos).updateRanges).toEqual([{start:0,count:whole}])
  // A mark added after the shift lands where asked, and the full range survives beside it.
  r.add(new T.Vector3(-205,.1,400),new T.Vector3(-204.5,.1,400.5),side,.5,60,.25,c)
  expect(pos.getY(5*4)).toBeCloseTo(.1);expect(pos.getX(5*4)).toBeCloseTo(-204.75);expect(pos.getZ(5*4)).toBeCloseTo(400)
  expect(upload(pos).updateRanges[0]).toEqual({start:0,count:whole})
  expect(r.used).toBe(6);r.dispose()
 })
 it('moves every particle origin by exactly the vector; velocities and later emits are untouched',()=>{
  const p=new ParticleBatch(6,dustSprite),c=new T.Color(),geo=p.mesh.geometry
  for(let i=0;i<6;i++)p.emit(new T.Vector3(195+i,1+i,-3*i),new T.Vector3(i,2,-i),1,.3,2,c)
  const origin=geo.attributes.fxOrigin as T.InterleavedBufferAttribute,velocity=geo.attributes.fxVelocity as T.InterleavedBufferAttribute
  const before=read(origin),vBefore=read(velocity)
  p.shift(-TILE,0)
  const after=read(origin)
  for(let i=0;i<before.length;i+=3){expect(after[i]).toBe(Math.fround(before[i]-TILE));expect(after[i+1]===before[i+1]&&after[i+2]===before[i+2]).toBe(true)}
  expect(read(velocity)).toEqual(vBefore)
  expect(upload(origin).updateRanges).toEqual([{start:0,count:upload(origin).array.length}])
  p.emit(new T.Vector3(-210,3,7),new T.Vector3(),1,.3,2,c)
  expect([origin.getX(0),origin.getY(0),origin.getZ(0)]).toEqual([-210,3,7])
  // The shift did not run twice: the other slots still hold the shifted values.
  expect(origin.getX(1)).toBe(Math.fround(196-TILE))
  p.dispose()
 })
})

/** A stand-in buggy: the real Vehicle.shiftBy on a minimal body, with wheel contacts on flat ground. */
function stand(){
 const object=new T.Group(),speed=10
 let x=0,y=.5,z=0
 const body={translation:()=>({x,y,z}),setTranslation:(t:{x:number,y:number,z:number})=>{x=t.x;y=t.y;z=t.z},linvel:()=>({x:speed,y:0,z:0})}
 const contacts=[[-1,-1.3],[1,-1.3],[-1,1.3],[1,1.3]].map(()=>({grounded:true,point:new T.Vector3(),normal:new T.Vector3(0,1,0),slip:3}))
 const offsets=[[-1.1,-1.3],[1.1,-1.3],[-1.1,1.3],[1.1,1.3]]
 const v={kind:'buggy',object,body,prevPos:new T.Vector3(),currPos:new T.Vector3(),input:{x:0,y:1,z:1,brakes:false,special:false},colors:{accent:'#40c0ff'},
  wheelsGrounded:4,wingsOpen:false,landedThisStep:false,landingImpact:0,
  getWheelEffects(){contacts.forEach((c,i)=>c.point.set(object.position.x+offsets[i][0],0,object.position.z+offsets[i][1]));return contacts},
  shiftBy(dx:number,dz:number){Vehicle.prototype.shiftBy.call(this as unknown as Vehicle,dx,dz)},
  /** Advance along +X as physics would, keeping body and drawn position together. */
  drive(dt:number){x+=speed*dt;object.position.set(x,y,z)},
 }
 object.position.set(x,y,z)
 return v
}
function scene(){
 const systems:System[]=[],camera=new T.PerspectiveCamera()
 const game={scene:new T.Scene(),camera,renderer:{toneMappingExposure:1},add(s:System){systems.push(s);return s},remove(s:System){systems.splice(systems.indexOf(s),1);s.dispose?.()}} as unknown as Game
 const terrain={size:TILE,heightAt:()=>0,normalAt:(_x:number,_z:number,o:T.Vector3)=>o.set(0,1,0)} as unknown as Terrain
 const effects=()=>game.scene.userData.vehicleEffects as {marks:number}
 const world=()=>systems[0] as unknown as {marks:RibbonBatch,dust:ParticleBatch,update(dt:number):void}
 return {game,terrain,systems,effects,world}
}

it('prepares sleeping tyre marks under cover and draws the same halves when the wheels lay a strip', ({onTestFinished}) => {
 const s=scene(),buggy=stand(),strength=tyreMarkStrength.value
 params.set(tyreMarkStrength.def.id,0)
 setWaterSplitSurface(true,0,true)
 const detach=attachVehicleEffects(s.game,s.terrain,buggy as unknown as Vehicle,{local:true})
 onTestFinished(()=>{detach();resetWaterSplitSurface();params.set(tyreMarkStrength.def.id,strength)})
 const {marks}=s.world(), halves=[marks.mesh,marks.beyond]
 const visibility=()=>halves.map(mesh=>mesh.visible)
 const tick=()=>{buggy.drive(.1);s.world().update(.1);syncWaterHalves(5)}
 tick()
 expect(visibility()).toEqual([false,false])
 const prepared=new Map<T.Mesh,T.Material|T.Material[]>()
 const warm=s.systems.find(system=>system.drawCoveredGear)!
 warm.drawCoveredGear!(()=>{
  s.game.scene.traverseVisible(object=>{
   if(object instanceof T.Mesh && (object===marks.mesh||object===marks.beyond)){
    expect(object.geometry.drawRange.count).toBeGreaterThan(0)
    prepared.set(object,object.material)
   }
  })
 })
 expect(prepared.size).toBe(2)
 expect(visibility()).toEqual([false,false])
 expect(marks.mesh.geometry.drawRange.count).toBe(0)
 params.set(tyreMarkStrength.def.id,1)
 tick()
 expect(marks.used).toBe(0)
 expect(visibility()).toEqual([false,false])
 tick()
 expect(marks.used).toBeGreaterThan(0)
 expect(visibility()).toEqual([true,true])
 for(const mesh of halves)expect(prepared.get(mesh)).toBe(mesh.material)
 params.set(tyreMarkStrength.def.id,0)
 tick()
 expect(marks.used).toBeGreaterThan(0)
 expect(visibility()).toEqual([false,false])
 // A distant vehicle stops emitting. Its existing strips still belong to the world.
 s.game.camera.position.x=1e6
 params.set(tyreMarkStrength.def.id,1)
 tick()
 expect(visibility()).toEqual([true,true])
 setWaterSplitSurface(false,0,false)
 tick()
 expect(visibility()).toEqual([true,false])
})

describe('shared vehicle headlight fade', () => {
 it('reverses from its current level, settles exactly, and advances only once per frame', ({onTestFinished}) => {
  const up=headlightFadeIn.value, down=headlightFadeOut.value
  onTestFinished(()=>{headlightFadeIn.value=up; headlightFadeOut.value=down})
  headlightFadeIn.value=1; headlightFadeOut.value=2
  let frame=0, target=0
  const fade=new HeadlightFade(()=>frame,()=>target)
  expect(fade.sample(.1)).toBe(0)
  target=1; frame++
  const rising=fade.sample(.5)!
  expect(rising).toBeGreaterThan(0); expect(rising).toBeLessThan(1)
  expect(fade.sample(.5)).toBe(rising)
  for(const bad of [NaN,Infinity,-Infinity,-1]){frame++;expect(fade.sample(bad)).toBe(rising)}
  for(const bad of [NaN,Infinity,-Infinity]){frame++;target=bad;expect(fade.sample(.1)).toBe(rising)}
  target=0; frame++
  const falling=fade.sample(.25)!
  expect(falling).toBeGreaterThan(0); expect(falling).toBeLessThan(rising)
  target=.625; frame++
  expect(fade.sample(2)).toBe(.625)
  target=1; frame++
  expect(fade.sample(2)).toBe(1)
  target=0; frame++
  expect(fade.sample(3)).toBe(0)
  frame++; expect(fade.sample(1)).toBe(0)
  headlightFadeIn.value=0; headlightFadeOut.value=0
  expect(fade.sample(.01)).toBeUndefined()
 })
 it('shares the manual fade with spots, remote pools, cones and optics in a dark world', ({onTestFinished}) => {
  const up=headlightFadeIn.value, down=headlightFadeOut.value, optics=headlampOptics.value, enabled=headlightsEnabled.value, cones=headlightCones.value, twilight=lightTwilightReadability.value
  onTestFinished(()=>{headlightFadeIn.value=up;headlightFadeOut.value=down;headlampOptics.value=optics;headlightsEnabled.value=enabled;headlightCones.value=cones;lightTwilightReadability.value=twilight})
  headlightFadeIn.value=.2;headlightFadeOut.value=.2;headlampOptics.value=1;headlightCones.value=1;lightTwilightReadability.value=0
  const s=scene(), own=stand(), remote=stand()
  let submerged=false, sheltered=false
  s.terrain.liquidKindAt=()=>submerged?'water':null
  s.terrain.liquidHeightAt=()=>submerged?5:-Infinity
  s.terrain.isInsideCavernAt=()=>sheltered
  s.game.scene.userData.headlightLevel=1
  s.game.scene.add(own.object,remote.object)
  const disposeOwn=attachVehicleEffects(s.game,s.terrain,own as unknown as Vehicle,{local:true})
  const disposeRemote=attachVehicleEffects(s.game,s.terrain,remote as unknown as Vehicle,{local:false})
  onTestFinished(()=>{disposeRemote();disposeOwn()})
  const spot=s.game.scene.getObjectByName('Left headlight') as T.SpotLight
  const pool=s.game.scene.getObjectByName("Other vehicles' headlight pools") as T.Mesh
  const lamp=s.game.scene.getObjectByName('headlamps') as T.InstancedMesh
  const beam=s.game.scene.getObjectByName('headlight-cones') as T.InstancedMesh
  const render=(mesh:T.InstancedMesh)=>mesh.onBeforeRender({} as never,s.game.scene,s.game.camera,mesh.geometry,mesh.material as T.Material,s.game.scene as never)
  const sample=()=>{
   s.world().update(.1);s.game.scene.updateMatrixWorld()
   render(lamp);render(beam)
   return [spot.intensity,pool.visible?pool.geometry.attributes.poolStrength.getX(0):0,
    // The cone's colour is its own attribute since #728 (three multiplied instanceColor in twice).
    lamp.geometry.attributes.lampLight.getW(0),beam.visible?(beam.geometry.attributes.coneColour as T.InstancedBufferAttribute).getX(0):0]
  }
  headlightsEnabled.value=true
  const half=sample(),full=sample()
  full.forEach((value,i)=>{expect(value).toBeGreaterThan(0);expect(half[i]/value).toBeCloseTo(.5)})
  // Turning real-time spotlights off fades spots and ground pools smoothly while cones stay active at headlightCones=1.
  headlightsEnabled.value=false
  const spotHalf=sample()
  expect(spotHalf[0]).toBeCloseTo(half[0]);expect(spotHalf[1]).toBeCloseTo(half[1])
  expect(spotHalf[3]).toBeCloseTo(full[3])
  const spotOff=sample()
  expect(spotOff[0]).toBe(0);expect(spotOff[1]).toBe(0)
  expect(spotOff[3]).toBeCloseTo(full[3])
  expect(lamp.visible).toBe(true)
  // Daylight ramps all four outputs (spots, pools, optics, cones) down smoothly; headlamp optics keep DRL glow.
  headlightsEnabled.value=true
  sample();sample()
  s.game.scene.userData.headlightLevel=0
  const dawnHalf=sample()
  expect(dawnHalf[0]).toBeCloseTo(half[0]);expect(dawnHalf[1]).toBeCloseTo(half[1]);expect(dawnHalf[3]).toBeCloseTo(half[3])
  const daySample=sample()
  expect(daySample[0]).toBe(0);expect(daySample[1]).toBe(0);expect(daySample[3]).toBe(0)
  expect(daySample[2]).toBeGreaterThan(0)
  submerged=true;expect(sample()[0]).toBeCloseTo(half[0]);expect(sample()[0]).toBeCloseTo(full[0])
  submerged=false;expect(sample()[0]).toBeCloseTo(half[0]);expect(sample()[0]).toBe(0)
  sheltered=true;params.set(headlightCones.def.id,0)
  const cave=sample();expect(cave[0]).toBeCloseTo(half[0]);expect(cave[3]).toBe(0)
  expect(sample()[0]).toBeCloseTo(full[0]);sheltered=false
  expect(sample()[0]).toBeCloseTo(half[0]);expect(sample()[0]).toBe(0)
 })
})

describe('buggy headlights',()=>{
 beforeEach(()=>{headlightsEnabled.value=true;return ()=>{headlightsEnabled.value=false}})
 it('uses two lamp positions, shares the night intensity, and turns both off by day',()=>{
  const s=scene(),v=stand()
  s.game.scene.userData.headlightLevel=1
  const dispose=attachVehicleEffects(s.game,s.terrain,v as unknown as Vehicle,{local:true})
  const beams:T.SpotLight[]=[]
  s.game.scene.add(v.object)
  s.game.scene.traverse(o=>{if(o instanceof T.SpotLight)beams.push(o)})
  expect(beams).toHaveLength(2)
  expect(beams[0].position.x).toBeLessThan(0)
  expect(beams[1].position.x).toBe(-beams[0].position.x)
  for(const beam of beams){expect(beam.position.z).toBeLessThan(0);expect(beam.target.position.z).toBeLessThan(beam.position.z);expect(beam.castShadow).toBe(false)}
  const updateLights=()=>{s.world().update(1);s.game.scene.updateMatrixWorld()}
  updateLights()
  headlightsEnabled.value=false;updateLights()
  expect(beams.every(beam=>beam.intensity===0)).toBe(true)
  expect(beams.every(beam=>beam.castShadow===false)).toBe(true)
  // One-way session latch (#408): once attached, SpotLights stay in the scene at intensity 0
  // so disabling headlights during gameplay/Auto drops never recompiles lit scene shaders.
  { const attached:T.SpotLight[]=[]; s.game.scene.traverse(o=>{if(o instanceof T.SpotLight)attached.push(o)}); expect(attached).toHaveLength(2) }
  headlightsEnabled.value=true;updateLights()
  { const attached:T.SpotLight[]=[]; s.game.scene.traverse(o=>{if(o instanceof T.SpotLight)attached.push(o)}); expect(attached).toHaveLength(2) }
  // Both beams share the night strength, which follows the headlight setting (headlights.ts).
  const night=beams.map(b=>b.intensity)
  expect(night[0]).toBeGreaterThan(0);expect(night[1]).toBe(night[0])
  v.object.visible=false;s.game.scene.updateMatrixWorld()
  expect(beams.map(b=>b.intensity)).toEqual([0,0])
  const visible:T.Object3D[]=[];s.game.scene.traverseVisible(o=>visible.push(o))
  expect(beams.every(b=>visible.includes(b)&&visible.includes(b.target))).toBe(true)
  v.object.visible=true;s.game.scene.updateMatrixWorld()
  expect(beams.map(b=>b.intensity)).toEqual(night)
  params.set(buggyHeadlights.def.id,1);updateLights();const full=beams[0].intensity
  params.set(buggyHeadlights.def.id,.5);updateLights();expect(beams[0].intensity).toBeCloseTo(full/2,6)
  params.set(buggyHeadlights.def.id,buggyHeadlights.def.default)
  s.game.scene.userData.headlightLevel=0;updateLights()
  expect(beams.map(b=>b.intensity)).toEqual([0,0])
  let disposed=0
  for(const beam of beams)beam.addEventListener('dispose',()=>disposed++)
  dispose();dispose()
  expect(disposed).toBe(2)
  expect(v.object.getObjectByName('Vehicle effects')).toBeUndefined()
 })
 it('does not allocate road lights for remote vehicles',()=>{
  const s=scene(),v=stand(),dispose=attachVehicleEffects(s.game,s.terrain,v as unknown as Vehicle,{local:false})
  const beams:T.SpotLight[]=[];s.game.scene.traverse(o=>{if(o instanceof T.SpotLight)beams.push(o)})
  expect(beams).toHaveLength(0);dispose()
 })
 it('latches headlights one-way per session: detached if never enabled, stays attached at intensity 0 once enabled',()=>{
  headlightsEnabled.value=false
  const s=scene(),v1=stand(),v2=stand()
  s.game.scene.userData.headlightLevel=1
  s.game.scene.add(v1.object,v2.object)
  const spotsInScene=()=>{const out:T.SpotLight[]=[];s.game.scene.traverse(o=>{if(o instanceof T.SpotLight)out.push(o)});return out}
  const d1=attachVehicleEffects(s.game,s.terrain,v1 as unknown as Vehicle,{local:true})
  try{
   // Never enabled at start: zero SpotLights attached to scene (cold-entry savings).
   s.world().update(1);s.game.scene.updateMatrixWorld()
   expect(spotsInScene()).toHaveLength(0)
   // Enable once: attaches and lights up.
   headlightsEnabled.value=true
   s.world().update(1);s.game.scene.updateMatrixWorld()
   const latched=spotsInScene()
   expect(latched).toHaveLength(2)
   expect(latched.every(b=>b.intensity>0)).toBe(true)
   // Disable during gameplay or covered sync: stays attached with intensity 0 and castShadow false.
   headlightsEnabled.value=false
   s.world().update(1);s.game.scene.updateMatrixWorld()
   expect(spotsInScene()).toHaveLength(2)
   expect(latched.every(b=>b.intensity===0&&!b.castShadow&&b.visible)).toBe(true)
   ;(s.world() as unknown as {prepareClimb():void}).prepareClimb()
   s.game.scene.updateMatrixWorld()
   expect(spotsInScene()).toHaveLength(2)
   expect(latched.every(b=>b.intensity===0&&!b.castShadow)).toBe(true)
   // Vehicle swap on the same session while headlights are off keeps the latched rig attached at 0.
   const d2=attachVehicleEffects(s.game,s.terrain,v2 as unknown as Vehicle,{local:true})
   try{
    d1()
    s.world().update(1);s.game.scene.updateMatrixWorld()
    const swapped=spotsInScene()
    expect(swapped).toHaveLength(2)
    expect(swapped.every(b=>b.intensity===0&&!b.castShadow)).toBe(true)
   }finally{d2()}
   // After final disposal, teardown detaches the rig cleanly.
   expect(spotsInScene()).toHaveLength(0)
  }finally{d1()}
 })
})
/** Drive a stand-in buggy 40 m along +X from x=180, shifting it back a tile at x=204 if asked. */
function run(local:boolean,shift:boolean){
 const s=scene(),v=stand(),dispose=attachVehicleEffects(s.game,s.terrain,v as unknown as Vehicle,{local})
 v.object.position.x=180;v.body.setTranslation({x:180,y:.5,z:0})
 let shifted=false,marksBefore=0,positionsBefore:number[]=[]
 for(let i=0;i<80;i++){
  v.drive(.05)
  if(shift&&!shifted&&v.object.position.x>204){
   marksBefore=s.world().marks.used;positionsBefore=read(s.world().marks.mesh.geometry.attributes.position as T.InterleavedBufferAttribute)
   v.shiftBy(-TILE,0);shifted=true
  }
  s.game.camera.position.copy(v.object.position)
  s.world().update(.05)
 }
 const w=s.world()
 const out={marks:w.marks.used,positions:read(w.marks.mesh.geometry.attributes.position as T.InterleavedBufferAttribute),dust:read(w.dust.mesh.geometry.attributes.fxOrigin as T.InterleavedBufferAttribute),marksBefore,positionsBefore}
 dispose();return out
}
/** Longest quad in the ring, from the midpoints of its two ends. */
function longestQuad(positions:number[],used:number){
 let longest=0
 for(let q=0;q<used;q++){const o=q*12,ax=(positions[o]+positions[o+3])/2,az=(positions[o+2]+positions[o+5])/2,bx=(positions[o+6]+positions[o+9])/2,bz=(positions[o+8]+positions[o+11])/2;longest=Math.max(longest,Math.hypot(bx-ax,bz-az))}
 return longest
}

describe('vehicle effects across a world seam',()=>{
 it('Vehicle.shiftBy announces the move on its object after moving',()=>{
  const v=stand(),seen:{dx:number,dz:number,x:number}[]=[]
  v.object.addEventListener('tileshift' as never,((e:{dx:number,dz:number})=>seen.push({dx:e.dx,dz:e.dz,x:v.object.position.x})) as never)
  v.object.position.x=201;v.body.setTranslation({x:201,y:.5,z:0});v.shiftBy(-TILE,TILE)
  expect(seen).toEqual([{dx:-TILE,dz:TILE,x:201-TILE}])
  expect(v.body.translation()).toEqual({x:201-TILE,y:.5,z:TILE});expect(v.prevPos.x).toBe(-TILE);expect(v.currPos.z).toBe(TILE)
 })
 it('the local player keeps its marks and dust behind it, unbroken, as if no seam were there',()=>{
  const straight=run(true,false),crossed=run(true,true)
  expect(crossed.marksBefore).toBeGreaterThan(40)
  // No reset: exactly as many marks as the same drive with no seam, and none bridges the tile.
  expect(crossed.marks).toBe(straight.marks)
  expect(longestQuad(crossed.positions,crossed.marks)).toBeLessThan(1.2)
  // Everything drawn, before and after the seam, is the seamless drive moved by one tile.
  for(let i=0;i<crossed.positions.length;i+=3){expect(crossed.positions[i]).toBeCloseTo(straight.positions[i]-TILE,3);expect(crossed.positions[i+2]).toBeCloseTo(straight.positions[i+2],5)}
  expect(crossed.dust.some(x=>x!==0)).toBe(true)
  for(let i=0;i<crossed.dust.length;i+=3)if(straight.dust[i]!==0)expect(crossed.dust[i]).toBeCloseTo(straight.dust[i]-TILE,3)
 })
 it('a re-imaged vehicle that is not the player leaves its marks where they were and restarts its own',()=>{
  const crossed=run(false,true),n=crossed.marksBefore
  expect(n).toBeGreaterThan(40)
  // Marks made before the re-image are untouched.
  expect(crossed.positions.slice(0,n*12)).toEqual(crossed.positionsBefore.slice(0,n*12))
  // New marks start fresh near the new position: no quad spans the jump.
  expect(crossed.marks).toBeGreaterThan(n)
  expect(longestQuad(crossed.positions,crossed.marks)).toBeLessThan(1.2)
  for(let q=n;q<crossed.marks;q++)expect(crossed.positions[q*12]).toBeLessThan(-150)
 })
})

describe("other vehicles' headlights on the ground",()=>{
 beforeEach(()=>{headlightsEnabled.value=true;return ()=>{headlightsEnabled.value=false}})
 const night=(s:ReturnType<typeof scene>)=>{s.game.scene.userData.headlightLevel=1}
 const pools=(s:ReturnType<typeof scene>)=>(s.game.scene.userData.vehicleEffects as {pools:number}).pools
 it('a bot or other player lights the ground ahead of it at night, on the ground, not by day',()=>{
  const s=scene(),v=stand();night(s)
  const dispose=attachVehicleEffects(s.game,s.terrain,v as unknown as Vehicle,{local:false})
  s.world().update(1)
  expect(pools(s)).toBe(1)
  // The patch lies on the ground (height 0 here) ahead of the vehicle (-z), not floating or sunk.
  const mesh=s.game.scene.getObjectByName("Other vehicles' headlight pools") as T.Mesh,pos=mesh.geometry.attributes.position
  const n=mesh.geometry.drawRange.count/3,ys=[],zs=[]
  for(let i=0;i<Math.min(pos.count,84);i++){ys.push(pos.getY(i));zs.push(pos.getZ(i))}
  expect(n).toBeGreaterThan(0)
  for(const y of ys)expect(Math.abs(y)).toBeLessThan(.2)
  expect(Math.min(...zs)).toBeLessThan(-10)
  s.game.scene.userData.headlightLevel=0;s.world().update(1)
  expect(pools(s)).toBe(0)
  dispose()
 })
 it('never for your own vehicle (it has real lights), nor with the setting off',()=>{
  const s=scene();night(s)
  const own=stand(),disposeOwn=attachVehicleEffects(s.game,s.terrain,own as unknown as Vehicle,{local:true})
  s.world().update(1)
  expect(pools(s)).toBe(0)
  const other=stand(),disposeOther=attachVehicleEffects(s.game,s.terrain,other as unknown as Vehicle,{local:false})
  params.set('light.groundPools',0);s.world().update(1)
  expect(pools(s)).toBe(0)
  params.set('light.groundPools',1);s.world().update(1)
  expect(pools(s)).toBe(1)
  disposeOther();disposeOwn()
 })
 it('none from a vehicle high above the ground, such as a jet in flight',()=>{
  const s=scene();night(s)
  const v=stand(),dispose=attachVehicleEffects(s.game,s.terrain,v as unknown as Vehicle,{local:false})
  v.object.position.y=40;s.world().update(1)
  expect(pools(s)).toBe(0)
  dispose()
 })
})

describe('independent headlight cones',()=>{
 const poolsCount=(s:ReturnType<typeof scene>)=>(s.game.scene.userData.vehicleEffects as {pools:number}).pools
 function makeVehicle(kind:'buggy'|'hovercraft'|'jet'|'tank'|'cyber'|'omega',x:number){
  const object=new T.Group();object.position.set(x,.5,0);object.updateMatrixWorld(true)
  return {kind,object,body:{translation:()=>({x,y:.5,z:0}),linvel:()=>({x:0,y:0,z:0})},prevPos:new T.Vector3(),currPos:new T.Vector3(),input:{x:0,y:0,z:0,brakes:false,special:false},colors:{accent:'#40c0ff'},wheelsGrounded:4,wingsOpen:false,landedThisStep:false,landingImpact:0,zorbed:false} as unknown as Vehicle
 }
 it.each(['buggy','hovercraft','jet','cyber','omega'] as const)('%s keeps its scene lighting when Rey would be in daylight',kind=>{
  const s=scene(),v=makeVehicle(kind,0),enabled=headlightsEnabled.value
  headlightsEnabled.value=true
  s.game.scene.add(v.object)
  s.game.scene.userData.headlightLevel=1
  s.game.scene.userData.outdoorHeadlightLevel=0
  const detach=attachVehicleEffects(s.game,s.terrain,v,{local:true})
  try{
   s.world().update(1)
   s.game.scene.updateMatrixWorld()
   const beams:T.SpotLight[]=[]
   s.game.scene.traverse(o=>{if(o instanceof T.SpotLight)beams.push(o)})
   expect(beams.some(spot=>spot.intensity>0)).toBe(true)
  }finally{detach();headlightsEnabled.value=enabled}
 })
 it('draws cones for player, bot and remote vehicles at Low quality even when Headlights is off',({onTestFinished})=>{
  const initialHeadlights=headlightsEnabled.value,initialCones=headlightCones.value,initialQuality=qualityLevel.value,initialTwilight=lightTwilightReadability.value
  onTestFinished(()=>{headlightsEnabled.value=initialHeadlights;params.set(headlightCones.def.id,initialCones);qualityLevel.value=initialQuality;lightTwilightReadability.value=initialTwilight})
  headlightsEnabled.value=false;params.set(headlightCones.def.id,1);qualityLevel.value=1
  const s=scene()
  s.game.scene.userData.headlightLevel=1
  const localBuggy=makeVehicle('buggy',0),botHover=makeVehicle('hovercraft',10),remoteJet=makeVehicle('jet',20),botTank=makeVehicle('tank',30)
  s.game.scene.add(localBuggy.object,botHover.object,remoteJet.object,botTank.object)
  const disposers=[
   attachVehicleEffects(s.game,s.terrain,localBuggy,{local:true}),
   attachVehicleEffects(s.game,s.terrain,botHover,{local:false}),
   attachVehicleEffects(s.game,s.terrain,remoteJet,{local:false}),
   attachVehicleEffects(s.game,s.terrain,botTank,{local:false}),
  ]
  try{
   const cones=s.game.scene.getObjectByName('headlight-cones') as T.InstancedMesh
   const collectBeams=()=>{const out:T.SpotLight[]=[];s.game.scene.traverse(o=>{if(o instanceof T.SpotLight)out.push(o)});return out}
   s.world().update(1)
   s.game.scene.updateMatrixWorld()
   expect(cones.visible).toBe(true)
   // Graduated #549 (light.twilightReadability = 1) adds 1 zero-SpotLight local ground pool at Low quality; 0 when off.
   expect(poolsCount(s)).toBe(1)
   expect(collectBeams()).toHaveLength(0)
   lightTwilightReadability.value=0
   s.world().update(1)
   expect(poolsCount(s)).toBe(0)
   lightTwilightReadability.value=initialTwilight
   s.world().update(1)
   cones.onBeforeRender({} as never,s.game.scene,s.game.camera,cones.geometry,cones.material as T.Material,s.game.scene as never)
   const m=new T.Matrix4()
   // Four vehicles * 2 front lamps = 8 cone slots; every vehicle draws non-zero cones.
   for(let i=0;i<8;i++){cones.getMatrixAt(i,m);expect(Math.hypot(m.elements[0],m.elements[1],m.elements[2])).toBeGreaterThan(0)}

   // Switching Headlights on attaches real spot lights and enables ground pools while keeping cones active.
   headlightsEnabled.value=true
   s.world().update(1);s.game.scene.updateMatrixWorld()
   const beams=collectBeams()
   expect(beams).toHaveLength(2)
   expect(cones.visible).toBe(true)
   expect(poolsCount(s)).toBe(3)
   expect(beams.every(b=>b.intensity>0)).toBe(true)

   // Dim the environment sensor while geometry and lamp settings stay fixed.
   const opticsBefore = headlampOptics.value
   onTestFinished(() => {headlampOptics.value = opticsBefore})
   headlampOptics.value = 1
   const lens = s.game.scene.getObjectByName('headlamps') as T.InstancedMesh
   const pool = s.game.scene.getObjectByName("Other vehicles' headlight pools") as T.Mesh
   const sample = (level: number) => {
    s.game.scene.userData.headlightLevel = level
    s.world().update(1)
    s.game.scene.updateMatrixWorld()
    lens.onBeforeRender({} as never,s.game.scene,s.game.camera,lens.geometry,lens.material as T.Material,s.game.scene as never)
    return [beams[0].intensity, pool.geometry.attributes.poolStrength.getX(0), lens.geometry.attributes.lampLight.getW(0)]
   }
   const full = sample(1), twilight = sample(.625)
   full.forEach((value, i) => {
    expect(value).toBeGreaterThan(0)
    expect(twilight[i] / value).toBeCloseTo(.625)
   })

   // Turning cones off or advancing to day hides the cones batch without touching Headlights.
   params.set(headlightCones.def.id,0);s.world().update(1)
   expect(cones.visible).toBe(false)
   params.set(headlightCones.def.id,1);s.game.scene.userData.headlightLevel=0;s.world().update(1)
   expect(cones.visible).toBe(false)
  }finally{for(const d of disposers)d()}
 })
 it('lights front lamp blobs when cones are active and hides them only when both headlights and cones are off',({onTestFinished})=>{
  const initialHeadlights=headlightsEnabled.value,initialCones=headlightCones.value
  onTestFinished(()=>{headlightsEnabled.value=initialHeadlights;params.set(headlightCones.def.id,initialCones)})
  const batch=new T.InstancedMesh(new T.BufferGeometry(),new T.MeshBasicMaterial(),8);batch.count=4
  const object=new T.Object3D();object.updateMatrixWorld(true)
  const points=[0,1,2,3].map(()=>{const p=new T.Object3D();object.add(p);return p})
  const head=new T.Color(1,1,1),tail=new T.Color(1,0,0),m=new T.Matrix4()
  headlightsEnabled.value=false;params.set(headlightCones.def.id,1)
  writeVehicleLamps(batch,0,object,points,head,tail)
  for(let i=0;i<4;i++){batch.getMatrixAt(i,m);expect(m.elements[0]).toBe(1)}
  params.set(headlightCones.def.id,0)
  writeVehicleLamps(batch,0,object,points,head,tail)
  for(let i=0;i<4;i+=2){batch.getMatrixAt(i,m);expect(m.elements[0]).toBe(0)}
  for(let i=1;i<4;i+=2){batch.getMatrixAt(i,m);expect(m.elements[0]).toBe(1)}
  batch.geometry.dispose();batch.material.dispose()
 })
})
