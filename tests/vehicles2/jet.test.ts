import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Jet, JET_LIFT_KEYS, jetFlightThrust, jetHoverHold, jetHoverYaw, shouldDeployJetGear } from '../../src/vehicles/Jet'
import { jetScale } from '../../src/vehicles/jetgen/size'
import type { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { harness } from './harness'
import { brakeTurn, flightSpeedAfter, vectorRate } from './jetScenarios'
import { jetHoverBrakeTurn } from '../../shared/previewParams'

// Invariants only. Thrust, climb, vectoring rates and the like are tuned by feel and measured by
// tools/handling-report.ts from ./jetScenarios.ts; here they only have to point the right way.

beforeAll(initPhysics)
/** With the hover hold on, as the owner may set it (jet.hoverHold; off by default since issue 74). */
const holdOn=(fn:()=>void)=>()=>{const old=jetHoverHold.value;jetHoverHold.value=1;try{fn()}finally{jetHoverHold.value=old}}
describe('Jet hover and flight',()=>{
 it.each(['x', 'w'] as const)('turns faster with hover brakes on axis %s and settles on release', axis => {
   const previous = jetHoverBrakeTurn.value
   try {
     for (const hz of [50, 60]) {
       jetHoverBrakeTurn.value = 0
       const normal = brakeTurn(axis, false, hz)
       expect(brakeTurn(axis, true, hz).rate).toBeLessThan(normal.rate)
       const flight = brakeTurn(axis, true, hz, true)
       jetHoverBrakeTurn.value = jetHoverBrakeTurn.def.default
       const held = brakeTurn(axis, true, hz)
       expect(held.rate).toBeGreaterThan(normal.rate)
       expect(held.minUp).toBeGreaterThan(0)
       // The bank settles under the righting torque. Any residual yaw must be below 0.2% of the turn.
       const residual = held.rate * 0.002
       expect(Math.abs(held.released)).toBeLessThan(residual)
       expect(held.minReleased).toBeGreaterThan(-residual)
       expect(brakeTurn(axis, true, hz, true)).toEqual(flight)
     }
   } finally { jetHoverBrakeTurn.value = previous }
 })
 it('smooths its controls: full lift takes a moment to stop a fall',()=>{const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,30,0));v.isLocal=false;v.input.z=1;h.step(v);expect(v.body.linvel().y).toBeLessThan(0);h.step(v,30);expect(v.body.linvel().y).toBeGreaterThan(0);v.dispose();h.world.free()})
 it('starts in hover mode and half throttle balances its weight',()=>{
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,30,0));v.isLocal=false;v.input.z=.5
  expect(v.hoverMode).toBe(true);expect(v.body.mass()).toBeCloseTo(200)
  h.step(v,100);expect(Math.abs(v.body.linvel().y)).toBeLessThan(1)
  v.input.z=1;h.step(v,10);expect(v.body.linvel().y).toBeGreaterThan(0)
  v.dispose();h.world.free()
 })
 it('flies toward -Z and brakes cut main thrust',()=>{
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,100,0));v.isLocal=false;v.input.special=true;v.input.z=1
  h.step(v);expect(v.hoverMode).toBe(false);expect(v.body.linvel().z).toBeLessThan(0)
  v.body.setLinvel({x:0,y:0,z:0},true);v.input.brakes=true;h.step(v)
  expect(v.body.linvel().z).toBeCloseTo(0)
  v.dispose();h.world.free()
 })
 it('has doubled configurable hover yaw rate and density falls with altitude',()=>{
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,100,0));v.isLocal=false;v.input.w=1
  const savedYaw=jetHoverYaw.value
  try{
   jetHoverYaw.value=4;h.step(v,10);const slowYaw=-v.body.angvel().y
   v.body.setAngvel({x:0,y:0,z:0},true);v.input.w=1
   jetHoverYaw.value=savedYaw;h.step(v,10);const fastYaw=-v.body.angvel().y
   expect(slowYaw).toBeGreaterThan(0)
   expect(fastYaw/slowYaw).toBeGreaterThan(1.7)
   v.input.special=true;h.step(v);const low=v.atmosDensity
   v.teleport(new THREE.Vector3(0,6000,0));h.step(v);expect(v.atmosDensity).toBeLessThan(low)
  }finally{jetHoverYaw.value=savedYaw;v.dispose();h.world.free()}
 })
 it('stalls at low speed and reduces a downward flight velocity with lift',()=>{
  const h=harness(0,false);const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,100,0));v.isLocal=false;v.input.special=true
  h.step(v);expect(v.stallFactor).toBe(1)
  v.body.setLinvel({x:0,y:-2,z:-40},true);h.step(v)
  expect(v.stallFactor).toBe(0);expect(v.body.linvel().y).toBeGreaterThan(-2)
  v.dispose();h.world.free()
 })
 it('remains finite through sustained mode changes and has no legacy buoyancy',()=>{
  const h=harness(0,false);const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,-21,0));v.isLocal=false
  h.step(v);expect(v.body.linvel().y).toBeCloseTo(0)
  v.teleport(new THREE.Vector3(0,100,0));v.input.z=.5
  for(let i=0;i<10;i++){v.input.special=!v.input.special;v.input.x=.2;h.step(v,50)}
  expect([...v.getState().p,...v.getState().q,...v.getState().v].every(Number.isFinite)).toBe(true)
  v.dispose();h.world.free()
 })
 it('flight thrust moves it forward and a lower thrust setting accelerates less',()=>{
  const setting=jetFlightThrust.value
  const full=flightSpeedAfter(100);jetFlightThrust.value=setting/2
  try{const half=flightSpeedAfter(100);expect(half).toBeGreaterThan(0);expect(half).toBeLessThan(full)}
  finally{jetFlightThrust.value=setting}
 })
 it('thrust vectoring steers below stall speed in pitch and yaw, and more of it steers harder',()=>{
  const pitch=vectorRate('y',.3),yaw=vectorRate('w',.3)
  expect(pitch).toBeGreaterThan(0);expect(yaw).toBeGreaterThan(0)
  expect(vectorRate('y',1)).toBeGreaterThan(pitch);expect(vectorRate('w',1)).toBeGreaterThan(yaw)
 })
 it('hover hold lets go near the ground so a landed jet keeps its weight',()=>{
  const h=harness(9.81,false);const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,1.4,0));v.isLocal=false
  h.step(v,25);expect(v.body.linvel().y).toBeLessThan(-1)
  v.dispose();h.world.free()
 })
 it('hands-off hover keeps its vertical momentum at hold 0, and hold 1 holds altitude',()=>{
  // Owner, issue 74: a jet should keep moving up or down after the thrusters, not fall or stop.
  const hold=jetHoverHold.value
  const h=harness(9.81,false);const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,100,0));v.isLocal=false
  jetHoverHold.value=0
  try{h.step(v,50);expect(Math.abs(v.body.linvel().y)).toBeLessThan(.5)
   v.body.setLinvel({x:0,y:4,z:0},true);h.step(v,50);expect(v.body.linvel().y).toBeGreaterThan(2)
   jetHoverHold.value=1
   h.step(v,250);expect(Math.abs(v.body.linvel().y)).toBeLessThan(.5)
   const y=v.body.translation().y;h.step(v,100);expect(Math.abs(v.body.translation().y-y)).toBeLessThan(1)
   v.input.z=1;h.step(v,25);expect(v.body.linvel().y).toBeGreaterThan(0)}
  finally{jetHoverHold.value=hold;v.dispose();h.world.free()}
 })
 it('deploys landing gear near ground or along descending trajectories and retracts it aloft',()=>{
  const s=jetScale()
  expect(shouldDeployJetGear({hoverMode:true,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:25,z:0},velocity:{x:0,y:0,z:0},terrain:{heightAt:()=>0}})).toBe(false)
  expect(shouldDeployJetGear({hoverMode:true,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:16,z:0},velocity:{x:0,y:-12,z:0},terrain:{heightAt:()=>0}})).toBe(true)
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:18,z:0},velocity:{x:0,y:-10,z:-45},terrain:{heightAt:()=>0}})).toBe(true)
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:40,z:0},velocity:{x:0,y:0,z:-60},terrain:{heightAt:()=>0}})).toBe(false)
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,2.5*s,0));v.isLocal=false
  // Near ground hover lowers the gear; the hold lets go so the jet lands cleanly without creeping.
  h.step(v,400);const onGear=v.body.translation().y
  expect((v as unknown as {gearAmount:number}).gearAmount).toBeGreaterThan(.95)
  expect(Math.abs(v.body.linvel().y)).toBeLessThan(.05)
  const x=v.body.translation().x,z=v.body.translation().z;h.step(v,200)
  expect(Math.hypot(v.body.translation().x-x,v.body.translation().z-z)).toBeLessThan(.05)
  // High above terrain in hover, the gear retracts; climbing and then diving extends it before touchdown.
  v.teleport(new THREE.Vector3(0,30,0));h.step(v,120)
  expect((v as unknown as {gearAmount:number}).gearAmount).toBeLessThan(.05)
  v.teleport(new THREE.Vector3(0,18,0));v.body.setLinvel({x:0,y:-12,z:0},true);h.step(v,45)
  expect((v as unknown as {gearAmount:number}).gearAmount).toBeGreaterThan(.3)
  v.teleport(new THREE.Vector3(0,onGear,0));v.body.setLinvel({x:0,y:0,z:0},true);v.input.special=false;h.step(v,200)
  expect(v.body.translation().y).toBeCloseTo(onGear,1)
  v.dispose();h.world.free()
 })
 it('keeps landing gear stowed during steep high-speed dives while deploying on shallow approaches, hover descents, and ground contact (#661)',()=>{
  const s=jetScale()
  const flat={heightAt:()=>0}
  // Cold open 18Z8 vertical/steep dive: vy = -70 m/s, ~85 m/s total speed, 150 m AGL -> stowed.
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:150,z:0},velocity:{x:0,y:-70,z:-48},terrain:flat})).toBe(false)
  // Pure vertical dive at 150 m and 40 m AGL -> stowed.
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:150,z:0},velocity:{x:0,y:-70,z:0},terrain:flat})).toBe(false)
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:40,z:0},velocity:{x:0,y:-70,z:0},terrain:flat})).toBe(false)
  // Steep 40-deg high-speed flight dive -> stowed.
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:60,z:0},velocity:{x:0,y:-35,z:-42},terrain:flat})).toBe(false)
  // Normal shallow landing approach (flight mode) -> deployed early.
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:18,z:0},velocity:{x:0,y:-10,z:-45},terrain:flat})).toBe(true)
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:22,z:0},velocity:{x:0,y:-12,z:-40},terrain:flat})).toBe(true)
  // Low-altitude terrain skim in flight mode -> deployed.
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:3.0*s,z:0},velocity:{x:0,y:-1,z:-50},terrain:flat})).toBe(true)
  // Hover descent (even fast vertical sink) -> deployed.
  expect(shouldDeployJetGear({hoverMode:true,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:16,z:0},velocity:{x:0,y:-12,z:0},terrain:flat})).toBe(true)
  expect(shouldDeployJetGear({hoverMode:true,zorbed:false,gearContact:false,deployed:false,size:s,position:{x:0,y:25,z:0},velocity:{x:0,y:-24,z:0},terrain:flat})).toBe(true)
  // Ground contact always keeps gear deployed.
  expect(shouldDeployJetGear({hoverMode:false,zorbed:false,gearContact:true,deployed:true,size:s,position:{x:0,y:1,z:0},velocity:{x:0,y:-30,z:-40},terrain:flat})).toBe(true)
  // Simulated Jet instance in flight mode (special = true -> hoverMode = false) diving steeply
  // through 150 m AGL keeps gear stowed, then deploys cleanly when flared shallow near ground.
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,220,0));v.isLocal=false
  v.input.special=true
  expect(v.hoverMode).toBe(false)
  h.step(v,90)
  expect((v as unknown as {gearAmount:number}).gearAmount).toBeLessThan(.05)
  v.teleport(new THREE.Vector3(0,180,0));v.body.setLinvel({x:0,y:-70,z:-48},true)
  h.step(v,45)
  expect(v.hoverMode).toBe(false)
  expect((v as unknown as {gearAmount:number}).gearAmount).toBeLessThan(.05)
  const glideRad=-12*Math.PI/180
  v.teleport(new THREE.Vector3(0,14,0));v.body.setRotation({x:Math.sin(glideRad/2),y:0,z:0,w:Math.cos(glideRad/2)},true)
  v.body.setLinvel({x:0,y:-6,z:-28},true);v.input.brakes=true
  h.step(v,45)
  expect((v as unknown as {gearAmount:number}).gearAmount).toBeGreaterThan(.3)
  v.dispose();h.world.free()
 })
 it('Q and E lift, lower and throttle the player\'s own jet, and no longer yaw it',holdOn(()=>{
  expect(JET_LIFT_KEYS).toBe(1)
  const keys=new Set<string>()
  const fly=(special:boolean,held:string[],setup?:(v:Jet,input:{w:number;z:number;special:boolean})=>void)=>{
   const h=harness(9.81,false);const state=(h.game.input as unknown as {state:{w:number;z:number;special:boolean}}).state
   ;(h.game.input as unknown as {held:(code:string)=>boolean}).held=code=>keys.has(code)
   const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,300,0));state.special=special
   // The player's own jet takes its input from the game; the shared input puts Q and E on w.
   keys.clear();held.forEach(k=>keys.add(k));state.w=(keys.has('KeyE')?1:0)-(keys.has('KeyQ')?1:0);setup?.(v,state)
   h.step(v,60);const out={vy:v.body.linvel().y,vz:v.body.linvel().z,yaw:v.body.angvel().y,sent:v.getState().input};v.dispose();h.world.free();return out}
  // Hover: E climbs, Q descends faster than the altitude hold allows, and neither turns the jet.
  const up=fly(false,['KeyE']),down=fly(false,['KeyQ']),none=fly(false,[])
  expect(up.vy).toBeGreaterThan(0);expect(down.vy).toBeLessThan(none.vy)
  // Exactly what R and F do, turn included: the keys' own yaw is gone.
  const r=fly(false,[],(_v,s)=>{s.z=1}),f=fly(false,[],(_v,s)=>{s.z=-1})
  expect(up.vy).toBeCloseTo(r.vy,4);expect(up.yaw).toBeCloseTo(r.yaw,5);expect(down.vy).toBeCloseTo(f.vy,4);expect(down.yaw).toBeCloseTo(f.yaw,5)
  // Other players are sent what was flown: thrust on z, nothing on yaw.
  expect(up.sent.z).toBe(1);expect(up.sent.w).toBe(0)
  // Flight: E is forward thrust, exactly as R is.
  const thrustE=fly(true,['KeyE']),thrustR=fly(true,[],(_v,s)=>{s.z=1})
  expect(thrustE.vz).toBeLessThan(0);expect(thrustE.vz).toBeCloseTo(thrustR.vz,3)
  // R and F still work, and a gamepad's yaw stick still yaws when Q and E are up.
  const pad=fly(false,[],(_v,s)=>{s.w=.8})
  expect(Math.abs(pad.yaw)).toBeGreaterThan(.05)
  // A bot's jet is not the player's: its pilot keeps w as yaw whatever keys are down.
  const h=harness(9.81,false);(h.game.input as unknown as {held:(code:string)=>boolean}).held=()=>true
  const bot=new Jet(h.game,h.terrain,new THREE.Vector3(0,300,0));bot.isLocal=false;bot.input.w=1;h.step(bot,30)
  expect(Math.abs(bot.body.angvel().y)).toBeGreaterThan(.05);expect(bot.input.w).toBe(1)
  bot.dispose();h.world.free()
 }))
 it('opts out of shared lamp blobs because the Mk2 has no lamp fittings',()=>{
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,30,0));v.isLocal=false
  expect(v.object.userData.ownLamps).toBe(true)
  v.dispose();h.world.free()
 })
 it('stows landing gear and hides all generated thrust inside Zorb, restoring it on exit',()=>{
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,3,0));v.isLocal=false
  const model=(v as unknown as {model:import('../../src/vehicles/jetgen/GameJet').GameJet}).model
  h.step(v,100);v.update(1/60,1)
  expect(model.near.gearAmount).toBe(1);expect(model.plume.mesh.visible).toBe(true)
  v.input.zorb=true;v.input.z=1;h.step(v,100);v.update(1/60,1)
  expect(v.zorbed).toBe(true);expect(model.near.gearAmount).toBe(0);expect(model.plume.mesh.visible).toBe(false)
  for(let i=0;i<3;i++){v.input.special=!v.input.special;h.step(v,60);v.update(1/60,1);expect(model.plume.mesh.visible).toBe(false);expect(model.near.gearAmount).toBe(0)}
  v.input.zorb=false;v.input.special=false;v.input.z=0;h.step(v,300);v.update(1/60,1)
  expect(v.zorbed).toBe(false);expect(model.plume.mesh.visible).toBe(true);expect(model.near.gearAmount).toBe(1)
  v.dispose();h.world.free()
 })

 it('settles onto its gear after materializing in the air, then holds altitude again once flown',holdOn(()=>{
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,2.8,0));v.isLocal=false
  // Without the release it would hang here: 2.8 m is above the height where the hold lets go.
  h.step(v,120);expect(v.body.translation().y).toBeGreaterThan(2.5)
  // Held in the air by the materializer, then let go: it drops and rests on its gear.
  v.object.userData.materializing=true;h.step(v,5);v.object.userData.materializing=false
  h.step(v,300);expect(v.body.translation().y).toBeLessThan(1.6);expect(Math.abs(v.body.linvel().y)).toBeLessThan(.05)
  // The method does the same as the flag.
  v.teleport(new THREE.Vector3(0,2.8,0));v.releaseHoverHold();h.step(v,300);expect(v.body.translation().y).toBeLessThan(1.6)
  // The player lifts off and lets go: the hold is back.
  v.input.z=1;h.step(v,150);v.input.z=0;h.step(v,250)
  expect(v.body.translation().y).toBeGreaterThan(3);expect(Math.abs(v.body.linvel().y)).toBeLessThan(.5)
  // Lift input in mid-air also ends the release at once.
  v.teleport(new THREE.Vector3(0,40,0));v.releaseHoverHold();v.input.z=.5;h.step(v,5);v.input.z=0;h.step(v,250)
  expect(v.body.translation().y).toBeGreaterThan(30)
  v.dispose();h.world.free()
 }))
 it('returns a parked jet to neutral before the next kinematic arrival takes a physics step',()=>{
  const h = harness(0, false), spawn = new THREE.Vector3(0, 6000, 0)
  const jet = new Jet(h.game, h.terrain, new THREE.Vector3(0, 2, 0))
  const { model, gearCollider } = jet as unknown as { model: GameJet; gearCollider: RAPIER.Collider }
  jet.isLocal = false
  const { atmosDensity: freshDensity, stallFactor: freshStall } = jet
  try {
   h.step(jet, 70)
   jet.teleport(spawn)
   jet.input.special = true
   jet.input.y = -.8
   jet.input.w = .4
   jet.body.setLinvel({ x: 0, y: 0, z: -40 }, true)
   h.step(jet)
   jet.update(1 / 60, 1)
   expect(gearCollider.isEnabled()).toBe(true)
   expect(model.near.gear.visible).toBe(true)
   expect(model.near.vector.length()).toBeGreaterThan(0)
   expect(model.near.controls.length()).toBeGreaterThan(0)
   expect(jet.wingsOpen).toBe(true)
   expect(jet.atmosDensity).not.toBe(freshDensity)
   expect(jet.stallFactor).not.toBe(freshStall)

   jet.setParked(true)
   jet.resetForWorld()
   expect(jet.object.parent).toBeNull()
   jet.teleport(spawn)
   jet.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true)
   jet.setParked(false)

   expect(gearCollider.isEnabled()).toBe(false)
   expect(model.near.gear.visible).toBe(false)
   expect(model.near.vector.length()).toBe(0)
   expect(model.near.controls.length()).toBe(0)
   expect(model.plume.levels[1]).toBe(0)
   expect(model.plume.levels[3]).toBe(0)
   expect(jet.hoverMode).toBe(true)
   expect(jet.wingsOpen).toBe(false)
   expect(jet.atmosDensity).toBe(freshDensity)
   expect(jet.stallFactor).toBe(freshStall)
  } finally {
   jet.dispose()
   h.world.free()
  }
 })
 it('observes the kinematic materialization flag and does not rearm hold on descend',()=>{
  const h=harness();const v=new Jet(h.game,h.terrain,new THREE.Vector3(0,30,0));v.isLocal=false
  v.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased,true)
  v.object.userData.materializing=true;h.step(v,2)
  delete v.object.userData.materializing
  v.body.setBodyType(RAPIER.RigidBodyType.Dynamic,true)
  v.input.z=-1;h.step(v,10);v.input.z=0;h.step(v,60)
  expect(v.body.linvel().y).toBeLessThan(-3)
  expect((v as unknown as {holdReleased:boolean}).holdReleased).toBe(true)
  v.dispose();h.world.free()
 })

 it('levels cleanly from a small tilt without creeping, and keeps hover hold off when resting on a slope', () => {
  const h = harness()
  const v = new Jet(h.game, h.terrain, new THREE.Vector3(0, 30, 0))
  v.isLocal = false
  try {
   h.step(v, 50)
   v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 3 * Math.PI / 180), true)
   v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
   v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
   h.step(v, Math.round(3 / FIXED_DT))
   const r = v.body.rotation()
   const up = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w))
   const tiltDeg = up.angleTo(new THREE.Vector3(0, 1, 0)) * 180 / Math.PI
   const lv = v.body.linvel()
   expect(tiltDeg).toBeLessThan(0.25)
   expect(Math.hypot(lv.x, lv.z)).toBeLessThan(1.5)
  } finally { v.dispose(); h.world.free() }

  const slopeRad = 30 * Math.PI / 180
  const sh = harness(9.81, false)
  sh.terrain.heightAt = (_x, z) => z * Math.tan(slopeRad)
  const qSlope = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(-1, 0, 0), slopeRad)
  sh.world.createCollider(
   RAPIER.ColliderDesc.cuboid(200, 0.5, 200)
    .setTranslation(0, -0.5 * Math.cos(slopeRad), 0.5 * Math.sin(slopeRad))
    .setRotation({ x: qSlope.x, y: qSlope.y, z: qSlope.z, w: qSlope.w })
    .setFriction(1)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
  sh.world.step()
  const sv = new Jet(sh.game, sh.terrain, new THREE.Vector3(0, 1.45 * jetScale(), 0))
  sv.isLocal = false
  try {
   sh.step(sv, 60)
   const p0 = sv.body.translation()
   sh.step(sv, Math.round(4 / FIXED_DT))
   const p1 = sv.body.translation()
   expect(p1.y - p0.y).toBeLessThan(0.2)
  } finally { sv.dispose(); sh.world.free() }
 })

})
