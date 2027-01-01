import {describe,it,expect} from 'vitest'
import {inlandClearance,submergedFraction,waterTransmission,underwaterLook,verticalHalfExtent,UNDERWATER_DEFAULTS,UNDERWATER_LIGHT_FLOOR,luminance} from '../../src/world/water/waterEffectsMath'
it('keeps a pool over the seam and the middle of a river in the landing lens check',()=>{
  const pool={x:510,z:0,radius:3,surface:5}
  const data={size:1024,lava:{lake:null,pools:[pool],rivers:[]}}
  expect(inlandClearance(data,{x:-511,z:0})).toBeLessThanOrEqual(0)
  expect(inlandClearance(data,{x:0,z:0})).toBeGreaterThan(0)
  const river={points:[{x:-80,y:5,z:0},{x:80,y:5,z:0}],width:2,pool,
    bounds:{minX:-80,maxX:80,minZ:0,maxZ:0},drops:[]}
  expect(inlandClearance({...data,lava:{...data.lava,rivers:[river]}},{x:0,z:0})).toBeLessThanOrEqual(0)
})
describe('vehicle submergence',()=>{
 it('clamps dry, half submerged and fully submerged bodies',()=>{expect(submergedFraction(1,3,0)).toBe(0);expect(submergedFraction(1,3,2)).toBe(.5);expect(submergedFraction(1,3,5)).toBe(1)})
 it('rejects absent surfaces and degenerate bounds',()=>{expect(submergedFraction(0,1,-Infinity)).toBe(0);expect(submergedFraction(1,1,2)).toBe(0)})
 it('projects upright and rolled box heights',()=>{const h={x:2,y:1,z:3};expect(verticalHalfExtent(h,{x:0,y:0,z:0,w:1})).toBe(1);expect(verticalHalfExtent(h,{x:0,y:0,z:Math.SQRT1_2,w:Math.SQRT1_2})).toBeCloseTo(2)})
})
describe('underwater attenuation',()=>{
 it('obeys Beer-Lambert and composes over distances',()=>{expect(waterTransmission(0)).toBe(1);expect(waterTransmission(10)).toBeCloseTo(Math.exp(-.85));expect(waterTransmission(10)*waterTransmission(20)).toBeCloseTo(waterTransmission(30))})
 it('clamps negative depth at the surface',()=>{expect(waterTransmission(-5)).toBe(1)})
 // The owner's rule: under water is a place, not an abyss. Light may fall with depth but never
 // below the floor at any depth a vehicle can reach, at any brightness setting.
 it('never falls below the light floor within reachable depth',()=>{
  for(const brightness of [.3,1,2])for(const visibility of [8,38,120]){
   const settings={...UNDERWATER_DEFAULTS,brightness,visibility},top=underwaterLook(0,settings),l0=luminance(top.red,top.green,top.blue)
   let previous=Infinity
   for(let depth=0;depth<=400;depth+=5){
    const look=underwaterLook(depth,settings),l=luminance(look.red,look.green,look.blue)
    for(const v of [look.transmission,look.extinction,look.red,look.green,look.blue])expect(Number.isFinite(v)).toBe(true)
    expect(look.transmission).toBeGreaterThanOrEqual(UNDERWATER_LIGHT_FLOOR)
    expect(look.transmission).toBeLessThanOrEqual(1)
    expect(l).toBeGreaterThanOrEqual(l0*UNDERWATER_LIGHT_FLOOR*.5)
    expect(look.transmission).toBeLessThanOrEqual(previous);previous=look.transmission
   }
  }
 })
})

import { Scene, PerspectiveCamera, DirectionalLight, HemisphereLight, Vector3 } from 'three/webgpu'
import { Underwater, waterUnderwater, underwaterAmountForCamera } from '../../src/world/water/underwater'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
describe('underwater restoration',()=>{
 function setup(){
  const scene=new Scene(),camera=new PerspectiveCamera(),sun=new DirectionalLight(0xffffff,2),hemi=new HemisphereLight(0xffffff,0x334455,.8)
  scene.add(sun,hemi);scene.environmentIntensity=.7;camera.position.y=-3
  const terrain={liquidKindAt:()=> 'water',liquidHeightAt:()=>0} as unknown as Terrain
  const originalFog=scene.fogNode
  const effect=new Underwater({scene,camera} as Game,terrain)
  return {scene,camera,sun,hemi,effect,originalFog}
 }
 it('keeps one fog graph across crossings and restores lights on exit',()=>{
  const s=setup(),fog=s.scene.fogNode
  waterUnderwater.value=true
  try{s.effect.update(.1);expect(s.sun.intensity).toBeLessThan(2);expect(s.scene.fogNode).toBe(fog);s.camera.position.y=1;s.effect.update(.1);expect(s.sun.intensity).toBe(2);expect(s.hemi.intensity).toBe(.8);expect(s.scene.environmentIntensity).toBe(.7);expect(s.scene.fogNode).toBe(fog)}finally{s.effect.dispose();waterUnderwater.value=false}
 })
 it('blends over frames and restores the original air graph only on disposal',()=>{
  const s=setup(),fog=s.scene.fogNode,previous=waterUnderwater.value
  waterUnderwater.value=true
  try{
   s.effect.update(1/60);const first=s.sun.intensity
   s.effect.update(1/60);expect(s.sun.intensity).toBeLessThan(first)
   for(let i=0;i<20;i++){s.camera.position.y=i%2?2:-3;s.effect.update(.1);expect(s.scene.fogNode).toBe(fog)}
   s.effect.dispose();expect(s.scene.fogNode).toBe(s.originalFog)
  }finally{s.effect.dispose();waterUnderwater.value=previous}
 })
 it('does not compound attenuation and respects Environment writes',()=>{
  const s=setup();waterUnderwater.value=true
  try{for(let i=0;i<5;i++)s.effect.update(.1);const first=s.sun.intensity;s.effect.update(.1);expect(s.sun.intensity).toBe(first);s.sun.intensity=4;s.effect.update(.1);expect(s.sun.intensity).toBeCloseTo(4*underwaterLook(3).transmission);waterUnderwater.value=false;s.effect.update(.1);expect(s.sun.intensity).toBe(4)}finally{s.effect.dispose();waterUnderwater.value=false}
 })
})

import { Ripples, waterRipples } from '../../src/world/water/ripples'
it('allows ripple nodes and updates before renderer attachment',()=>{
 const field=new Ripples()
 waterRipples.value=true
 try{expect(()=>{field.update(1/60,0,0);field.disturb(0,0,2,.1);field.dispose()}).not.toThrow()}finally{waterRipples.value=false}
})

import { underwaterRamp } from '../../src/world/water/waterEffectsMath'
describe('underwater look arrives with the lens',()=>{
 it('shares the eased blend only with its camera and clears it on exit and disposal',()=>{
  const scene=new Scene(),camera=new PerspectiveCamera(),reflection=new PerspectiveCamera()
  camera.position.y=-3
  const effect=new Underwater({scene,camera} as Game,{liquidKindAt:()=> 'water',liquidHeightAt:()=>0} as unknown as Terrain)
  const previous=waterUnderwater.value;waterUnderwater.value=true
  try{
   expect(underwaterAmountForCamera(camera)).toBe(0)
   effect.update(1/60)
   expect(underwaterAmountForCamera(camera)).toBeGreaterThan(0)
   expect(underwaterAmountForCamera(camera)).toBeLessThan(1)
   expect(underwaterAmountForCamera(reflection)).toBe(0)
   for(let i=0;i<30;i++)effect.update(1/60)
   expect(underwaterAmountForCamera(camera)).toBe(1)
   camera.position.y=3
   for(let i=0;i<30;i++)effect.update(1/60)
   expect(underwaterAmountForCamera(camera)).toBe(0)
   camera.position.y=-3;effect.update(.25)
   expect(underwaterAmountForCamera(camera)).toBe(1)
   effect.dispose();expect(underwaterAmountForCamera(camera)).toBe(0)
  }finally{effect.dispose();waterUnderwater.value=previous}
 })
 it('ramps over depth and time, not in one frame',()=>{
  expect(underwaterRamp(0)).toBe(0);expect(underwaterRamp(.225)).toBeCloseTo(.5);expect(underwaterRamp(2)).toBe(1)
  const scene=new Scene(),camera=new PerspectiveCamera();camera.position.y=-3
  const effect=new Underwater({scene,camera} as Game,{liquidKindAt:()=> 'water',liquidHeightAt:()=>0} as unknown as Terrain)
  waterUnderwater.value=true
  try{
   const seen:number[]=[];for(let i=0;i<30;i++){effect.update(1/60);seen.push(effect.amount)}
   for(let i=1;i<seen.length;i++)expect(seen[i]).toBeGreaterThanOrEqual(seen[i-1])
   expect(seen[0]).toBeLessThan(.1);expect(seen.at(-1)).toBe(1)
   camera.position.y=.3;effect.update(1/60,1);expect(effect.amount).toBeGreaterThan(.5)
   for(let i=0;i<60;i++)effect.update(1/60,0);expect(effect.amount).toBe(0)
  }finally{effect.dispose();waterUnderwater.value=false}
 })
 it('drives the sky seam for the player camera only and clears it on disposal',()=>{
  const scene=new Scene(),camera=new PerspectiveCamera();camera.position.y=-3
  const sky=Object.assign(new Scene(),{sunDirection:{},betaR:{},underwaterTint:{value:new Vector3()},underwaterAmount:0,underwaterCamera:null as unknown})
  scene.add(sky)
  const effect=new Underwater({scene,camera} as Game,{liquidKindAt:()=> 'water',liquidHeightAt:()=>0} as unknown as Terrain)
  waterUnderwater.value=true
  try{for(let i=0;i<30;i++)effect.update(1/60);expect(sky.underwaterCamera).toBe(camera);expect(sky.underwaterAmount).toBe(1);expect(sky.underwaterTint.value.z).toBeGreaterThan(0)
   effect.dispose();expect(sky.underwaterAmount).toBe(0);expect(sky.underwaterCamera).toBe(null)}finally{effect.dispose();waterUnderwater.value=false}
 })
})

import { afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { registerSunCover, sunCoverAt, syncSunCover, waterCausticCover } from '../../src/world/water/sunCover'
import { COVER_BLOCK, beginSkyAccess, fillSkyAccess, setSkyAccessGrids, skyAccessTextureState } from '../../src/world/terrain/caves/skyAccessNodes'
import type { AccessGrid } from '../../src/world/terrain/caves/skyAccessParams'
// The owner saw the bright network on beds no sun could reach (#1085): what lies in the shade of a
// floe or a deck must take none, and the open bed beside it must keep all of its own.
// The owner saw the network on the ceilings of underwater caves and the underside of ice: the size of the
// normal's height scored a ceiling like a floor. Nothing outside a shader can ask it, so this reads the source.
it('the caustics read which way a face looks, never only how level it is',()=>{
 const source=readFileSync(new URL('../../src/world/water/underwater.ts',import.meta.url),'utf8')
 expect(source).not.toMatch(/flatN\.y\.abs\(\)|abs\(flatN\.y\)/)
})
describe('the shade of what floats and stands over water, in the caustics',()=>{
 const NOON={x:0,y:1,z:0},SEA=0,WORLD=2048
 const square=[-1,-1,1,-1,1,1,-1,1]
 const releases:(()=>void)[]=[]
 const cover=(x:number,z:number,half:number,underside:number,moves=false)=>{
  const at={x,z};releases.push(registerSunCover({moves,pieces:add=>add(square,0,underside,at.x,at.z,0,half)}));return at
 }
 const look=(x=0,z=0,sun=NOON,dt=0,level=SEA)=>syncSunCover(undefined,dt,x,z,level,sun,WORLD)
 afterEach(()=>{for(const release of releases.splice(0))release();waterCausticCover.value=waterCausticCover.def.default;setSkyAccessGrids([],0)})

 it('takes the network off the bed under a floe and leaves the bed beside it and the floe itself alone',()=>{
  look();expect(sunCoverAt(0,-10,0)).toBe(0)
  cover(0,0,12,-2);look()
  expect(sunCoverAt(0,-10,0)).toBeCloseTo(1,3)
  expect(sunCoverAt(24,-10,0)).toBe(0)
  expect(sunCoverAt(0,-1,0)).toBe(0)
  releases.pop()!();look();expect(sunCoverAt(0,-10,0)).toBe(0)
 })
 it('has no hard line, and a softer edge the deeper the bed',()=>{
  cover(0,0,20,-2);look()
  const width=(y:number)=>{
   let from=NaN,to=NaN,previous=1
   for(let x=0;x<=36;x+=.1){const shade=sunCoverAt(x,y,0);expect(previous-shade).toBeLessThan(.2);previous=shade;if(shade<.95&&Number.isNaN(from))from=x;if(shade<.05&&Number.isNaN(to))to=x}
   return to-from
  }
  expect(width(-20)).toBeGreaterThan(width(-4)*1.5)
 })
 it('falls on the side away from the sun, for a floe in the water and a deck above it',()=>{
  const low={x:.8,y:.6,z:0}
  cover(0,0,8,-1);look(0,0,low)
  expect(sunCoverAt(-10,-15,0)).toBeGreaterThan(.9);expect(sunCoverAt(10,-15,0)).toBe(0)
  releases.pop()!();cover(0,0,8,9);look(0,0,low)
  expect(sunCoverAt(-14,-2,0)).toBeGreaterThan(.9);expect(sunCoverAt(4,-2,0)).toBe(0)
 })
 it('follows a drifting floe, and a floe across the seam of the world',()=>{
  const floe=cover(0,0,8,-1,true);look();floe.x=30
  look(0,0,NOON,1);expect(sunCoverAt(30,-8,0)).toBeGreaterThan(.9);expect(sunCoverAt(0,-8,0)).toBe(0)
  floe.x=-WORLD/2+10;look(WORLD/2-10,0,NOON,1);expect(sunCoverAt(WORLD/2+10,-8,0)).toBeGreaterThan(.9)
 })
 it('leaves a river bed above the sea alone, under a deck higher still',()=>{
  cover(0,0,12,30);look()
  expect(sunCoverAt(0,-3,0)).toBeGreaterThan(.9)
  for(const bed of [1,5,20])expect(sunCoverAt(0,bed,0)).toBe(0)
 })
 it('is off with its setting and where no water carries caustics',()=>{
  cover(0,0,12,-2)
  waterCausticCover.value=0;look();expect(sunCoverAt(0,-10,0)).toBe(0)
  waterCausticCover.value=1;look(0,0,NOON,0,-1e9);expect(sunCoverAt(0,-10,0)).toBe(0)
 })
 // The map shares the caves' texture: a cave whose grid lands in play uploads all of it, and a shade
 // that was only on the GPU would vanish or turn into a cave's darkness.
 it('survives a cave landing in the same texture, and a world laid out again over it',()=>{
  const ns=80,nt=70,grid={x:0,z:0,dirX:1,dirZ:0,s0:0,t0:0,ns,nt,baseY:0,centreX:0,centreZ:0,radius:60,
   d:new Float32Array(ns*nt).fill(9),roof:new Float32Array(ns*nt).fill(9)} as unknown as AccessGrid
  const block=()=>{
   const {texture,width}=skyAccessTextureState(),data=texture.image.data as unknown as Uint16Array,rows:number[]=[]
   for(let j=0;j<COVER_BLOCK;j++)rows.push(...data.subarray(j*width*4,(j*width+COVER_BLOCK)*4))
   return rows
  }
  beginSkyAccess([grid],WORLD);cover(0,0,12,-2);look()
  const before=block();expect(before.some(v=>v!==0)).toBe(true)
  fillSkyAccess(0,grid);expect(block()).toEqual(before)
  beginSkyAccess([grid,grid],WORLD);expect(block().every(v=>v===0)).toBe(true)
  look();expect(block()).toEqual(before)
 })
})
