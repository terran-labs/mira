import { buggySkipCoastDrag, hoverSubMode } from '../../shared/previewParams'
import { jetSubMode } from '../../shared/jetSubParams'
import { jetLiquidDepth, jetLiquidFloat, jetLiquidLavaRise } from '../../shared/jetLiquidParams'
import { omegaLavaDrag } from '../../shared/omegaParams'
import { JET_WATERLINE } from './hover/subPhysics'
/** Indestructible vehicles: viscous lava, cooling paint and legacy water buoyancy. */
import * as THREE from 'three/webgpu'
import { applyWaterForces, buoyancyOf, waterSinking, hasWaterContact, waterProfiles, waterProfileOf, planingFactor, skipFactors, waterJetSkipPitch } from './buoyancy'
import { ageWheelSkips, applySkip, applyWetGrip, createWheelSkips, type PlaningPatch, type WheelSkips, skipFrictionApplied, wetGripRear, wetGripSkip, wetSkeg, type SkipKeel, hullGiveWay, planingPatch, planingSpeed, ploughGiveWay } from './skip'
import { defineParam } from '../../shared/params'
import { buggySpeed } from './buggyParams'
import { cyberWaterBuoyancy, cyberWaterPaddle, cyberWaterSteer } from './cyber/params'
import type { RAPIER } from '../core/physics'
import type { Terrain } from '../world/Terrain'
import { type UnityBody, signedAngle, unityEulerAngles } from './unityBody'
import { STEER, applyHull, applyWings, createHullState, hullBottom, type HullInput, type HullProfile, type HullState, type WingProfile } from './liquidHull'

export const buggyLavaFloat = defineParam({
  id: 'buggy.lavaFloat', label: 'Float on water', group: 'Buggy', scope: 'world',
  default: true,
})

const tmpP = new THREE.Vector3()
const tmpF = new THREE.Vector3()
const tmpE = new THREE.Vector3()
const tmpV = new THREE.Vector3()

export interface LavaInput {
  x: number
  y: number
  wingsOpen: boolean
}

/**
 * Apply floating or diving forces. Returns true when the vehicle is in the liquid, in which case
 * the original also set angular drag 2 (done here).
 */
export function applyLava(
  ub: UnityBody,
  points: readonly THREE.Vector3[],
  liquidAt: (x: number, z: number) => number,
  input: LavaInput,
): boolean {
  const terrain=liquidTerrains.get(ub.body)
  if (terrain && liquidKind(terrain,ub.pos.x,ub.pos.z)!=='water') return false
  // The shared hydrodynamic pass owns forces, but controllers still need contact for motor drag.
  if (waterSinking.value) return terrain ? hasWaterContact(ub.body, terrain, ub.pos, ub.q) : false
  if (!buggyLavaFloat.value) return false
  const b = ub.body
  const pos = ub.pos
  const h = liquidAt(pos.x, pos.z)
  if (!Number.isFinite(h)) return false
  const mass = b.mass()
  const g = -ub.world.gravity.y
  const weight = mass * g

  // Floating, Buggy.js 436-469.
  if (pos.y < h + 0.1 && pos.y - h > -3) {
    // The original's `hit.distance` here is from a ray cast 3 m above the body down to the surface.
    const hitDistance = pos.y + 3 - h
    if (input.wingsOpen && hitDistance < 2) ub.addForce(tmpF.set(0, 400, 0))
    const e = unityEulerAngles(ub.q, tmpE)
    const roll = signedAngle(e.z)
    const pitch = signedAngle(e.x)
    ub.angularDrag = 2

    const n = points.length
    const invN = 1 / n
    const liftBase = weight * 1.6 * invN
    const skipBase = 1.8 * invN
    const dragBase = 200 * invN
    for (let i = 0; i < n; i++) {
      ub.transformPointLocal(points[i], tmpP)
      const depth = liquidAt(tmpP.x, tmpP.z) - tmpP.y
      if (depth <= 0) continue
      const v = ub.velocityAtPoint(tmpP, tmpV)
      const speed = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
      // Static lift by depth (changed), skip force by speed (original), drag (original).
      const lift = liftBase * Math.min(1, depth * 2)
      const skip = skipBase * speed * (speed > 15 ? 100 : 15)
      tmpF.set(-v.x * dragBase, lift + skip - v.y * dragBase, -v.z * dragBase)
      ub.addForceAtPosition(tmpF, tmpP)
    }
    if (input.y >= 0) {
      ub.addRelativeTorque(
        -input.y * 500 * ((70 - Math.min(70, Math.max(1, -pitch))) / 70),
        input.y * input.x * 300,
        roll * -3 + input.y * input.x * -50,
      )
    }
    if (!input.wingsOpen && hitDistance < 3) ub.addRelativeForce(0, 0, input.y * 1200)
    return true
  }

  // Diving, Buggy.js 472-475: the original's upward push (200, or 400 with wings) was below the
  // buggy's weight; 1.5 times the weight brings it back up to the float band.
  if (pos.y < h) {
    const v = ub.linvel
    ub.addForce(tmpF.set(-v.x * 8, -v.y * 8 + weight * (input.wingsOpen ? 2 : 1.5), -v.z * 8))
    ub.angularDrag = 2
    return true
  }
  return false
}

/**
 * Float points: Mars Explorer's twelve (Buggy.prefab "Floats", scale 0.25), stretched to a
 * body footprint. Our frame: -Z forward.
 */
export function floatPoints(halfWidth: number, halfLength: number, yLow: number, yHigh: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = []
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    pts.push(new THREE.Vector3(sx * halfWidth * 0.5, yLow, sz * halfLength * 0.875))
    pts.push(new THREE.Vector3(sx * halfWidth * 0.5, yHigh, sz * halfLength * 0.875))
    pts.push(new THREE.Vector3(sx * halfWidth, yLow - 0.2, sz * halfLength))
  }
  return pts
}


// Open wings in a liquid float the buggy and act as hydrofoils (liquidHull.ts applyWings).
export const liquidWingBuoyancy=defineParam({id:'liquid.wingBuoyancy',label:'Wings: buoyancy / weight',group:'Liquid',scope:'world',default:.9,min:0,max:3,step:.05})
export const liquidWingAuthority=defineParam({id:'liquid.wingAuthority',label:'Wings: underwater authority',group:'Liquid',scope:'world',default:1,min:0,max:3,step:.05})
/** Lava pushes this much harder on a wing than water: a slower, heavier, lazier rise. */
export const LAVA_DENSITY={value:2.5}
const hullInput:HullInput={throttle:0,wheelSpeed:0}
const wingProfile:WingProfile={buoyancy:.9,authority:1,density:1}

export const lavaViscosity=defineParam({id:'lava.viscosity',label:'Viscosity',group:'Lava',scope:'world',default:6,min:0,max:20,step:.1})
export const lavaSinkDepth=defineParam({id:'lava.sinkDepth',label:'Sink depth (m)',group:'Lava',scope:'world',default:.45,min:.1,max:2,step:.05})
export const lavaCrawlPower=defineParam({id:'lava.crawlPower',label:'Crawl power (m/s²)',group:'Lava',scope:'world',default:3,min:0,max:15,step:.1})
// The buggy's lava: a dense, thick liquid it rides half in, paddles through and struggles across.
const L={group:'Lava',scope:'world' as const}
export const lavaThickness=defineParam({...L,id:'lava.thickness',label:'Buggy: thickness (drag)',default:1,min:0,max:4,step:.05})
export const lavaBuoyancy=defineParam({...L,id:'lava.buoyancy',label:'Buggy: buoyancy / weight',default:2,min:.5,max:5,step:.05})
export const lavaPaddle=defineParam({...L,id:'lava.paddle',label:'Buggy: paddle thrust (m/s²)',default:9,min:0,max:30,step:.5})
export const lavaPorpoise=defineParam({...L,id:'lava.porpoise',label:'Buggy: porpoise (0 to 1)',default:.6,min:0,max:1,step:.05})
export const lavaGrip=defineParam({...L,id:'lava.grip',label:'Buggy: wheel grip on the bed (0 to 1)',default:.3,min:0,max:1,step:.05})
export const lavaSteer=defineParam({...L,id:'lava.steer',label:'Buggy: steering (0 to 2)',default:1,min:0,max:2,step:.05})
export const lavaWaddle=defineParam({...L,id:'lava.waddle',label:'Buggy: waddle (0 to 1)',default:.65,min:0,max:1,step:.05})
export const GAIT={lava:.9}
const lavaHull:HullProfile={buoyancy:2,thickness:1,linear:2,quadratic:.3,heave:6,paddle:9,paddleSpeed:12,porpoise:.6,waddle:.5,gait:GAIT.lava,planing:6,skim:.6,planeLift:0,deep:10,steer:1}
function lavaProfile():HullProfile{
 lavaHull.buoyancy=lavaBuoyancy.value;lavaHull.thickness=lavaThickness.value;lavaHull.paddle=lavaPaddle.value
 lavaHull.porpoise=lavaPorpoise.value;lavaHull.waddle=lavaWaddle.value;lavaHull.gait=GAIT.lava;lavaHull.steer=lavaSteer.value
 return lavaHull
}
// The buggy's water: light and quick. It floats half in, paddles and steers, and at speed it
// planes and skips across the top.
const W={group:'Water',scope:'world' as const}
export const waterThickness=defineParam({...W,id:'water.thickness',label:'Buggy: thickness (drag)',default:1,min:0,max:4,step:.05})
export const waterPaddle=defineParam({...W,id:'water.paddle',label:'Buggy: paddle thrust (m/s²)',default:6,min:0,max:30,step:.5})
export const waterPorpoise=defineParam({...W,id:'water.porpoise',label:'Buggy: porpoise (0 to 1)',default:.3,min:0,max:1,step:.05})
export const waterSink=defineParam({...W,id:'water.sink',label:'Buggy: buoyancy when stopped (lower sinks faster)',default:.6,min:0,max:1.5,step:.05})
export const waterLiftSpeed=defineParam({...W,id:'water.liftSpeed',label:'Buggy: speed below which lift is lost (m/s)',default:3,min:.5,max:15,step:.25})
export const waterCoast=defineParam({...W,id:'water.coast',label:'Buggy: coasting drag (1/s)',default:1,min:0,max:6,step:.05})
export const waterSteer=defineParam({...W,id:'water.steer',label:'Buggy: steering (0 to 2)',default:.75,min:0,max:2,step:.05})
export const waterWaddle=defineParam({...W,id:'water.waddle',label:'Buggy: waddle (0 to 1)',default:.2,min:0,max:1,step:.05})
// The owner, 18 November 2026: "once it starts sinking, the water should feel like water and not
// like honey", and the tyres "should even be able to pull it a little bit further up and out of
// the water under full throttle if it's skimming across the top".
export const waterSunkDrag=defineParam({...W,id:'water.sunkDrag',label:'Buggy: vertical drag once under (1/s, lower sinks faster)',default:1.2,min:.2,max:6,step:.05})
export const waterTyreLift=defineParam({...W,id:'water.tyreLift',label:'Buggy: skimming tyre lift / weight',default:.5,min:0,max:1.5,step:.05})
export const waterTyrePull=defineParam({...W,id:'water.tyrePull',label:'Buggy: skimming tyre pull (m/s²)',default:10,min:0,max:20,step:.5})
/**
 * Skimming near top speed: the owner, 26 November 2026, "skims only near top speed". Above this
 * share of the buggy's top speed, flat out, the tyres hold the skim: they cancel the skip's
 * friction and pull toward top speed, so it skims as long as it stays flat out. Below it, off the
 * throttle or slower, the skip decays into the wallow. A share, so retuning buggy.speed moves it.
 */
export const waterSkimAbove=defineParam({...W,id:'water.buggy.skimAbove',label:'Buggy: skims on flat out above this share of top speed',default:.85,min:.3,max:1.2,step:.01})
/** The buggy's top speed on the flat per unit of buggy.speed (the handling report: 101.8 m/s at 30). */
export const BUGGY_TOP_PER_SPEED=101.8/30
const skipCoast={drag:0,dt:0}
const skipKeel:SkipKeel={grip:0,skeg:0,steer:0,rearSteer:0}
/** Seconds a skim is held after the tyres last touched; the speed hold's gain (1/s) and its most pull (m/s²). */
const SKIM_HOLD=1.5,SKIM_GAIN=2,SKIM_MAX_PULL=30
export const waterPaddleLift=defineParam({...W,id:'water.buggy.paddleLift',label:'Buggy: paddle wheel lift / weight at full churn',default:.95,min:0,max:2,step:.05})
export const waterPaddleSpin=defineParam({...W,id:'water.buggy.paddleSpin',label:'Buggy: wheel churn for full paddle lift (m/s)',default:10,min:1,max:60,step:.5})
export const waterPaddleBob=defineParam({...W,id:'water.buggy.paddleBob',label:'Buggy: paddle wheel bob (0 to 1)',default:.15,min:0,max:1,step:.05})
/** Speed (m/s) up to which the wet tyres' keel turns through the paddles' whole lock; faster, it narrows in proportion. */
export const waterKeelSpeed=defineParam({...W,id:'water.buggy.keelSpeed',label:'Buggy: wet tyre steer narrows above (m/s)',default:20,min:2,max:100,step:1})
export const waterTyreSpeed=defineParam({...W,id:'water.tyreSpeed',label:'Buggy: speed from which skimming tyres lift (m/s)',default:12,min:3,max:40,step:.5})
export const waterGrip=defineParam({...W,id:'water.grip',label:'Buggy: wheel grip on the bed (0 to 1)',default:.6,min:0,max:1,step:.05})
const cyberWaterHull:HullProfile={buoyancy:1.85,thickness:1,linear:.55,quadratic:.045,heave:4.5,paddle:7.5,paddleSpeed:11,porpoise:.2,waddle:.15,gait:1.4,planing:12,skim:.35,planeLift:0,deep:0,steer:1.15}
function cyberWaterProfile(mass:number,g:number,patch:PlaningPatch|null):HullProfile{
 const w=waterProfiles.cyber
 cyberWaterHull.buoyancy=cyberWaterBuoyancy.value;cyberWaterHull.thickness=waterThickness.value;cyberWaterHull.paddle=cyberWaterPaddle.value
 cyberWaterHull.planing=patch?planingSpeed(mass,patch.area,g,w.planing.value):Infinity
 cyberWaterHull.porpoise=.2;cyberWaterHull.waddle=.15;cyberWaterHull.planeLift=0;cyberWaterHull.steer=cyberWaterSteer.value
 cyberWaterHull.sink=undefined;cyberWaterHull.liftSpeed=undefined;cyberWaterHull.coast=.35
 cyberWaterHull.sunkHeave=waterSunkDrag.value;cyberWaterHull.tyreLift=waterTyreLift.value*.4;cyberWaterHull.tyrePull=waterTyrePull.value*.4;cyberWaterHull.tyreSpeed=waterTyreSpeed.value
 cyberWaterHull.paddleLift=.35;cyberWaterHull.paddleSpin=waterPaddleSpin.value;cyberWaterHull.paddleBob=.08
 return cyberWaterHull
}
const waterHull:HullProfile={buoyancy:1.6,thickness:1,linear:.5,quadratic:.04,heave:3,paddle:6,paddleSpeed:8,porpoise:.3,waddle:.2,gait:1.6,planing:10,skim:.3,planeLift:0,deep:0,steer:.55}
/**
 * The buggy's water hull. Its lift from speed is the shared planing contact (skip.ts), so the
 * hull's own whole-hull planing lift is off here. Its bow lift stays: that is the hull's attitude
 * at speed (the nose riding up, the porpoise), on the front columns, not a lift that skips it.
 * `planing` (how far it has risen onto the plane, which wets less hull) is the buggy's derived
 * planing speed.
 */
function waterProfile(mass:number,g:number,patch:PlaningPatch|null):HullProfile{
 const w=waterProfiles.buggy
 waterHull.buoyancy=w.buoyancy.value;waterHull.thickness=waterThickness.value;waterHull.paddle=waterPaddle.value
 waterHull.planing=patch?planingSpeed(mass,patch.area,g,w.planing.value):Infinity
 waterHull.porpoise=waterPorpoise.value;waterHull.waddle=waterWaddle.value;waterHull.planeLift=0;waterHull.steer=waterSteer.value;waterHull.liftSpeed=waterLiftSpeed.value;waterHull.coast=waterCoast.value
 waterHull.sunkHeave=waterSunkDrag.value;waterHull.tyreLift=waterTyreLift.value;waterHull.tyrePull=waterTyrePull.value;waterHull.tyreSpeed=waterTyreSpeed.value;waterHull.paddleLift=waterPaddleLift.value;waterHull.paddleSpin=waterPaddleSpin.value;waterHull.paddleBob=waterPaddleBob.value
 return waterHull
}
export const lavaCoolingTime=defineParam({id:'lava.coolingTime',label:'Cooling time (s)',group:'Lava',scope:'world',default:20,min:1,max:120,step:1})
const liquidTerrains=new WeakMap<RAPIER.RigidBody,Terrain>()
const liquidStates=new WeakMap<RAPIER.RigidBody,LiquidState>()
export function registerLiquidTerrain(body:RAPIER.RigidBody,terrain:Terrain,state:LiquidState):void {liquidTerrains.set(body,terrain);liquidStates.set(body,state)}
export function liquidKind(terrain:Terrain,x:number,z:number):'lava'|'water'|null {
 return terrain.liquidKindAt?terrain.liquidKindAt(x,z):'lava'
}
/** The hull probes and their previous contact state are valid only within this band. */
export function inHullBand(y:number,surface:number,wingsOpen=false):boolean {
 return Number.isFinite(surface)&&y<=surface+1.2+(wingsOpen?1:0)
}
export interface LiquidState {
 lavaDepth:number
 /** Planing lift over weight at the water this step (skip.ts), 0 when not planing or skipping. */
 skipping:number
 entrySpeed:number
 wasImmersed:boolean
 /** The controller already supplied the water forces for this body. */
 ownsWaterForces?:boolean
 wingWasOpen:boolean
 fastWingContact:boolean
 wingLaunchSpeed:number
 wingLiftAvailable:boolean
 wingLiftSpeed:number
 wingLiftSurface:number
 stuck:boolean
 heat:number
 /** Wet surface plane in the vehicle frame; follows the paint when the car turns. */
 heatNormal:THREE.Vector3
 heatHeight:number
 /** Corner lag and gait phase of the buggy's liquid hull. */
 hull:HullState
 /** Wheel surface speed along the nose, m/s, set by a wheeled controller each step. */
 wheelSpeed:number
 /** Live wheel geometry, set by a wheeled controller: hub half track, half wheelbase, tyre radius. */
 wheel:{x:number;z:number;radius:number;steerFront?:number;steerRear?:number}
 /** Velocity and spin before this step's controller ran. */
 preV:THREE.Vector3
 preW:THREE.Vector3
 /** Mean wetness of the hull last step, 0..1. */
 hullWet:number
 /** Seconds left of a skim's hold since the tyres last touched the water (water.buggy.skimAbove). */
 skimT:number
 /** Each tyre's skips on the water (skip.ts `applySkip`), for its own splash and sound. */
 wheelSkips:WheelSkips
}
export function createLiquidState():LiquidState {return {entrySpeed:0,wasImmersed:false,wingWasOpen:false,fastWingContact:false,wingLaunchSpeed:0,wingLiftSpeed:0,wingLiftAvailable:false,wingLiftSurface:-Infinity,lavaDepth:0,skipping:0,stuck:false,heat:0,heatNormal:new THREE.Vector3(0,1,0),heatHeight:-100,hull:createHullState(),wheelSpeed:0,wheel:{x:1.1,z:1.3,radius:.5},preV:new THREE.Vector3(),preW:new THREE.Vector3(),hullWet:0,skimT:0,wheelSkips:createWheelSkips()}}
const wetNormal=new THREE.Vector3()
const scratchVec={x:0,y:0,z:0}
const liquidKnown: { pos?: { x: number; y: number; z: number }; rot?: { x: number; y: number; z: number; w: number }; lin?: { x: number; y: number; z: number }; mass?: number; kinematic?: boolean } = {}
const softenedLin = { x: 0, y: 0, z: 0 }

/**
 * Scale what the vehicle's own controller did this step (forces it added and velocity it set) by
 * `grip`: tyres and suspension on a bed under a heavy liquid bite less and carry less.
 */
function softenController(body:RAPIER.RigidBody,state:LiquidState,grip:number,knownLin?:{x:number;y:number;z:number}):{x:number;y:number;z:number}|undefined {
 if(grip>=1)return knownLin
 const F=body.userForce(),T=body.userTorque(),v=knownLin??body.linvel(),w=body.angvel(),a=state.preV,b=state.preW
 body.resetForces(true);body.resetTorques(true)
 if(F.x!==0||F.y!==0||F.z!==0){scratchVec.x=F.x*grip;scratchVec.y=F.y*grip;scratchVec.z=F.z*grip;body.addForce(scratchVec,true)}
 if(T.x!==0||T.y!==0||T.z!==0){scratchVec.x=T.x*grip;scratchVec.y=T.y*grip;scratchVec.z=T.z*grip;body.addTorque(scratchVec,true)}
 softenedLin.x=Math.fround(a.x+(v.x-a.x)*grip);softenedLin.y=Math.fround(a.y+(v.y-a.y)*grip);softenedLin.z=Math.fround(a.z+(v.z-a.z)*grip);body.setLinvel(softenedLin,true)
 scratchVec.x=b.x+(w.x-b.x)*grip;scratchVec.y=b.y+(w.y-b.y)*grip;scratchVec.z=b.z+(w.z-b.z)*grip;body.setAngvel(scratchVec,true)
 return softenedLin
}
/** Runs after each vehicle controller, so wheel, wing and jet forces cannot skim through lava. */
export function applyVehicleLiquid(body:RAPIER.RigidBody,world:RAPIER.World,terrain:Terrain,input:{x:number;y:number;z:number;brakes?:boolean},kind:string,state:LiquidState,dt:number,wingsOpen=false,knownPos?:{x:number;y:number;z:number}|null,knownKinematic?:boolean,knownRot?:{x:number;y:number;z:number;w:number}|null,knownMass?:number):void {
 const p=knownPos??body.translation()
 if(!Number.isFinite(p.x+p.y+p.z))return
 const safeDt=Number.isFinite(dt)&&dt>0?dt:0
 const type=liquidKind(terrain,p.x,p.z)
 // Only a water step in the skim band can renew the hold. A dry or high exit
 // returns early below and must leave the next jump free of water control.
 const previousSkim=state.skimT
 state.stuck=false;state.skipping=0;state.skimT=0
 ageWheelSkips(state.wheelSkips,safeDt)
 if(state.heat>0)state.heat=Math.max(0,state.heat-safeDt/Math.max(1e-3,lavaCoolingTime.value))
 else if(!Number.isFinite(state.heat))state.heat=0
 state.wingLiftSurface=-Infinity;state.wingLiftSpeed=0;state.wingLaunchSpeed=0;state.fastWingContact=false
 state.wingWasOpen=wingsOpen
 // The wheeled hull: the buggy, and the Cyber truck built on its chassis code (issue 450).
 const buggy=kind==='buggy'||kind==='buggy-syn3h'||kind==='buggy-classic'||kind==='cyber'
 if(!type){
  state.lavaDepth=0;state.wingLiftAvailable=false;state.wasImmersed=false
  if(buggy){state.hullWet=0;state.hull.mean=0;state.hull.axle=0}
  return
 }
 const surface=terrain.liquidHeightAt?.(p.x,p.z,p.y)??-Infinity
 const lava=type==='lava'
 state.lavaDepth=lava&&Number.isFinite(surface)?Math.max(0,surface-p.y):0
 // Contact begins when the lower chassis enters, not while a hover vehicle rides above it.
 const immersion=Number.isFinite(surface)?Math.max(0,surface-p.y+.25):0
 // Wings get a buggy out of trouble by floating it, not by a lift field: no escape state.
 state.wingLiftAvailable=buggy&&liquidWingBuoyancy.value>0&&immersion>0
 state.wasImmersed=immersion>0
 if(type==='water'&&immersion>0){state.heat=0;state.heatHeight=-100}
 let cachedRot: { x: number; y: number; z: number; w: number } | undefined = knownRot ?? undefined
 if(lava&&immersion>0){
  if(!cachedRot)cachedRot=body.rotation()
  const rx=cachedRot.x,ry=cachedRot.y,rz=cachedRot.z,rw=cachedRot.w
  const wasCold=state.heat===0
  // Omega's thermal armor shields its sealed cabin and upper body in lava (#477): keep a subtle
  // lower-chassis/wheel ember glow below the beltline instead of washing the cockpit out to flat orange.
  state.heat=kind==='omega'?0.42:1
  // Inverse rotation of world up (0, 1, 0) is row 1 of the rotation matrix.
  wetNormal.set(2*(rx*ry+rw*rz),1-2*(rx*rx+rz*rz),2*(ry*rz-rw*rx))
  const bandTop=kind==='omega'?Math.min(surface-p.y,-0.15):surface-p.y
  // Keep the deepest wetted band while hot. A new cold entry starts a fresh band.
  if(state.heatHeight===-100||bandTop>state.heatHeight||wasCold){state.heatNormal.copy(wetNormal);state.heatHeight=bandTop}
 }
 // Out of the liquid the hull is dry: nothing stale may drag the motor or soften the tyres.
 if(buggy&&!(lava||waterSinking.value)){state.hullWet=0;state.hull.mean=0;state.hull.axle=0}
 if(buggy&&(lava||waterSinking.value)){
  // The buggy's hull columns reach a metre above its centre, so it feels the liquid before its centre is in.
  if(!inHullBand(p.y,surface,wingsOpen)){state.hullWet=0;state.hull.mean=0;state.hull.axle=0;return}
  const isKin = knownKinematic ?? body.isKinematic()
  if(isKin && !(lava && state.lavaDepth>=.3))return
  const v0=body.linvel()
  state.stuck=lava&&state.lavaDepth>=.3&&(v0.x*v0.x+v0.z*v0.z<2.25)
  if(isKin)return
  if(!cachedRot){cachedRot=body.rotation()}
  // Forces only. Tyres on the bed bite less as the liquid carries the weight; with the wings
  // open the air flight model fades out as the hull goes under and the wings work as hydrofoils.
  const grip=wingsOpen?1-Math.min(1,state.hull.mean*2):1-(1-(lava?lavaGrip:waterGrip).value)*Math.min(1,state.hullWet*2)
  const v=softenController(body,state,grip,v0)!
  const mass=knownMass??body.mass(),g=-world.gravity.y
  liquidKnown.pos=p;liquidKnown.rot=cachedRot;liquidKnown.lin=v;liquidKnown.mass=mass;liquidKnown.kinematic=false
  hullInput.throttle=input.y;hullInput.steer=input.x;hullInput.brakes=!!input.brakes;hullInput.wheelSpeed=state.wheelSpeed;hullInput.wheel=state.wheel
  const patch=lava?null:planingPatch(body)
  const isCyber=kind==='cyber'
  const profile=lava?lavaProfile():(isCyber?cyberWaterProfile(mass,g,patch):waterProfile(mass,g,patch))
  // Water holds a buggy up only while it works to stay up; open wings carry it instead.
  // Cyber's sealed stainless hull floats cleanly at rest as a passable boat (sink stays undefined).
  if(!lava&&!isCyber)profile.sink=wingsOpen?undefined:waterSink.value
  // Skipping and planing: the shared planing contact on the buggy's own hull, first, so the
  // hull's drag and heave give way to it once it carries the hull (skip.ts `hullGiveWay`).
  // The front keel turns at least as far as the steering input turns the paddles' wash
  // (liquidHull.ts STEER), narrowing with speed (water.buggy.keelSpeed): the wheels' own angle is
  // the dry tyres' and their limiter takes it to a fraction of a degree at speed. Slow, the
  // wheels' four-wheel steer is larger and is kept.
  const wheel=state.wheel
  const steerCmd=lava?0:THREE.MathUtils.clamp(input.x,-1,1)
  const bottom=lava?0:hullBottom(wheel)
  const spSq=lava?0:v0.x*v0.x+v0.z*v0.z
  if(!lava){
   const skipSteer=steerCmd===0?0:0.85*steerCmd*Math.max(0.45,Math.min(1,waterKeelSpeed.value/(spSq>1?Math.sqrt(spSq):1)))
   skipKeel.grip=wetGripSkip.value;skipKeel.skeg=wetSkeg.value;skipKeel.steer=skipSteer;skipKeel.rearSteer=skipSteer*wetGripRear.value;skipKeel.dt=dt
   let drive=input.y
   if(drive<0&&buggySkipCoastDrag.value>0){
    // Reverse while rolling forward is regenerative braking. Once travelling backwards
    // the same input drives the buggy and relieves the water drag again.
    const {x:rx,y:ry,z:rz,w:rw}=cachedRot
    const forward=-(2*(rx*rz+rw*ry)*v.x+2*(ry*rz-rw*rx)*v.y+(1-2*(rx*rx+ry*ry))*v.z)
    if(forward<0)drive=-drive
   }
   skipCoast.drag=buggySkipCoastDrag.value*(1-THREE.MathUtils.clamp(drive,0,1))
   skipCoast.dt=dt
   state.skipping=applySkip(body,terrain,g,profile.buoyancy,planingFactor(kind),bottom,state.hull.lift,skipFactors(kind),skipKeel,wheel,state.wheelSkips,0,patch,liquidKnown,skipCoast)
  } else {
   state.skipping=0
  }
  // Flat out near top speed the tyres hold the skim (water.buggy.skimAbove): they cancel the
  // skip's friction at each touch and drive horizontally toward top speed through wave hops
  // (SKIM_HOLD seconds after a touch), dropping at once when throttle lifts. The next wet tyre contact then applies coasting drag.
  if(!lava){
   let flatOut=0
   if(input.y>=1)flatOut=1
   else if(input.y>.9){const u=(input.y-.9)*10;flatOut=u*u*(3-2*u)}
   state.skimT=state.skipping>0?SKIM_HOLD:(flatOut>0?Math.max(0,previousSkim-safeDt):0)
   if(state.skimT>0&&flatOut>0){
    const top=BUGGY_TOP_PER_SPEED*buggySpeed.value,a=waterSkimAbove.value
    const hiSkim=a*top,minSkim=(a-.05)*top
    if(minSkim<=0||spSq>minSkim*minSkim){
     const rx=cachedRot.x,ry=cachedRot.y,rz=cachedRot.z,rw=cachedRot.w
     const fx=-2*(rx*rz+rw*ry),fz=-(1-2*(rx*rx+ry*ry))
     const fl=Math.sqrt(fx*fx+fz*fz),fhx=fl>1e-4?fx/fl:0,fhz=fl>1e-4?fz/fl:-1
     const fv=v0.x*fhx+v0.z*fhz
     let skimH=0
     if(fv>=hiSkim)skimH=1
     else if(fv>minSkim){const u=(fv-minSkim)/(hiSkim-minSkim);skimH=u*u*(3-2*u)}
     const hold=flatOut*skimH
     if(hold>0){const rawPull=(top-fv)*SKIM_GAIN;const pull=mass*hold*(rawPull<=0?0:rawPull>=SKIM_MAX_PULL?SKIM_MAX_PULL:rawPull)
      scratchVec.x=-skipFrictionApplied.x*hold+fhx*pull;scratchVec.y=-skipFrictionApplied.y*hold;scratchVec.z=-skipFrictionApplied.z*hold+fhz*pull
      body.addForce(scratchVec,true)}
    }
   }
  }
  hullInput.bulk=1-hullGiveWay(state.skipping);hullInput.plough=1-ploughGiveWay(state.skipping);hullInput.rudder=lava||isCyber?1:0
  state.hullWet=applyHull(body,world,terrain,type,profile,state.hull,hullInput,dt,liquidKnown)
  // Wet tyres grip the water sideways while wallowing, driven directly by steering input.
  if(!lava){
   const ownFront=wheel.steerFront,ownRear=wheel.steerRear
   wheel.steerFront=-STEER.angle*profile.steer*steerCmd
   wheel.steerRear=0.5*STEER.angle*profile.steer*steerCmd
   applyWetGrip(body,terrain,wheel,bottom,state.skipping,dt,profile.planing,liquidKnown)
   wheel.steerFront=ownFront;wheel.steerRear=ownRear
  }
  if(wingsOpen){
   wingProfile.buoyancy=liquidWingBuoyancy.value;wingProfile.authority=liquidWingAuthority.value;wingProfile.density=lava?LAVA_DENSITY.value:1
   applyWings(body,world,terrain,type,wingProfile,state.hull,input,dt,liquidKnown)
  }
  return
 }
 if(type==='water' && state.ownsWaterForces)return
 // The submarine controller owns water forces; the contact and heat state above still applies.
 if(type==='water' && kind==='hovercraft' && wingsOpen && hoverSubMode.value)return
 if(type==='water'&&waterSinking.value){
  if(kind==='jet' && !wingsOpen && jetSubMode.value>0 && !jetLiquidFloat.value && surface>p.y+JET_WATERLINE)return
  // Airborne jets/hovercraft well above the water cannot touch any 0.8x1.2 hull corner: skip FFI and wave queries.
  if(!Number.isFinite(surface)||p.y>surface+4)return
  const isKin = knownKinematic ?? body.isKinematic()
  if(isKin)return
  liquidKnown.pos=p;liquidKnown.rot=cachedRot??body.rotation();liquidKnown.lin=body.linvel();liquidKnown.mass=knownMass??body.mass();liquidKnown.kinematic=false
  // Skipping and planing: the shared planing contact, first, so the bulk drag and heave give way
  // to it by its share. No reserve buoyancy, no planing (the tank).
  state.skipping=applySkip(body,terrain,-world.gravity.y,buoyancyOf(kind),planingFactor(kind),undefined,undefined,skipFactors(kind),undefined,undefined,undefined,kind==='jet'?waterJetSkipPitch.value:0,undefined,liquidKnown)
  applyWaterForces(body,world,terrain,kind,dt,0,undefined,1-hullGiveWay(state.skipping),liquidKnown)
  return
 }
 // The Omega and Rey keep their own forces in lava (issues 451, 459); lava slows them by viscous drag.
 if(lava&&(kind==='omega'||kind==='rey')){
  if(!immersion||(knownKinematic ?? body.isKinematic()))return
  const v=body.linvel(),drag=(kind==='rey'?2.4:omegaLavaDrag.value)*Math.min(1,immersion*2)*(knownMass??body.mass())
  state.stuck=state.lavaDepth>=.3&&(v.x*v.x+v.z*v.z<2.25)
  scratchVec.x=-v.x*drag;scratchVec.y=-v.y*drag;scratchVec.z=-v.z*drag
  body.addForce(scratchVec,true)
  return
 }
 if(!immersion||type==='water')return
 const v=body.linvel(),w=body.angvel(),r=cachedRot??body.rotation()
 const rx=r.x,ry=r.y,rz=r.z,rw=r.w
 const fraction=Math.min(1,immersion*2)
 state.stuck=state.lavaDepth>=lavaSinkDepth.value*.65&&(v.x*v.x+v.z*v.z<2.25)
 if(knownKinematic ?? body.isKinematic())return
 // Replace native drive forces only while immersed. Gravity still belongs to Rapier. The
 // vehicle's own upward lift (a jet's hover thrust, a hovercraft's fans) is kept as a climb
 // through the lava's drag: a vehicle that can climb out under its own power must be able to
 // (the owner's rule of 18 November 2026, AGENTS.md). Its wheels and thrust along the ground
 // stay replaced by the crawl below, so driving through lava feels the same.
 // The lava already carries the weight (the support below), so only lift beyond it climbs.
 const mass=knownMass??body.mass()
 if(!(mass>0&&Number.isFinite(mass)))return
 const gravUp=-world.gravity.y*mass
 const ownLift=Math.max(0,body.userForce().y-gravUp)
 // The Jet under the float rule (issue 632): its engines are dead under the surface, so it
 // crawls nowhere; the player's roll, pitch and yaw (Jet.ts) are its own torques and stay, with
 // no leveller; a harder crash goes deeper; it rises fast and flies off from the surface.
 const floatJet=kind==='jet'&&lava&&jetLiquidFloat.value>0
 const jetUnder=floatJet&&surface>p.y+jetLiquidDepth.value
 body.resetForces(true);if(!floatJet)body.resetTorques(true)
 const drag=(lava?lavaViscosity.value:1.2)*fraction*(1+Math.min(2,state.lavaDepth))
 const decay=Math.exp(-drag*safeDt)
 // In shallows, support the chassis above the bed instead of commanding it into the shore.
 const target=Math.max(surface-(lava?lavaSinkDepth.value:0),Math.min(surface+.3,terrain.heightAt(p.x,p.z)+.7))
 // The vehicle's own lift climbs at its terminal speed through the lava's drag.
 const verticalTarget=THREE.MathUtils.clamp((target-p.y)*2,-1.5,floatJet?jetLiquidLavaRise.value:2)+ownLift/mass/Math.max(1,drag)
 // A floating Jet still falling faster than the target sheds its entry speed at the lava's own
 // drag, so impact sets the depth; everything else is steered to the target quickly.
 const verticalBlend=1-Math.exp(-(floatJet&&v.y<verticalTarget?drag:Math.max(3,drag*2))*safeDt)
 const fx=-2*(rx*rz+rw*ry),fz=-(1-2*(rx*rx+ry*ry))
 const fLenSq=fx*fx+fz*fz
 let fwdX=0,fwdZ=-1
 if(fLenSq>=.01){const invF=1/Math.sqrt(fLenSq);fwdX=fx*invF;fwdZ=fz*invF}
 const rawThrottle=kind==='jet'?input.z:input.y
 const throttle=jetUnder||!Number.isFinite(rawThrottle)?0:THREE.MathUtils.clamp(rawThrottle,-1,1)
 const acceleration=(lava?lavaCrawlPower.value:4)*throttle
 scratchVec.x=v.x*decay+fwdX*acceleration*safeDt;scratchVec.y=THREE.MathUtils.lerp(v.y,verticalTarget,verticalBlend);scratchVec.z=v.z*decay+fwdZ*acceleration*safeDt
 if(Number.isFinite(scratchVec.x+scratchVec.y+scratchVec.z))body.setLinvel(scratchVec,true)
 scratchVec.x=0;scratchVec.y=gravUp;scratchVec.z=0
 if(Number.isFinite(gravUp))body.addForce(scratchVec,true)
 // No leveller and no crawl turn for the floating Jet: righting it is the player's job.
 if(floatJet)return
 // A damped leveller and slow yaw permit deliberate crawling out even after a tumble.
 // upAxis = q * (0,1,0); angular = upAxis x (0,1,0) = (-upAxis.z, 0, upAxis.x).
 const upX=2*(rx*ry-rw*rz),upZ=2*(ry*rz+rw*rx)
 const rawTurnX=Number.isFinite(input.x)?input.x:0
 const turn=-rawTurnX*(lava?.35:.7)*Math.max(.25,Math.abs(throttle))
 const angularBlend=1-Math.exp(-Math.max(2,drag)*safeDt)
 scratchVec.x=THREE.MathUtils.lerp(w.x,-upZ,angularBlend);scratchVec.y=THREE.MathUtils.lerp(w.y,turn,angularBlend);scratchVec.z=THREE.MathUtils.lerp(w.z,upX,angularBlend)
 if(Number.isFinite(scratchVec.x+scratchVec.y+scratchVec.z))body.setAngvel(scratchVec,true)
}
