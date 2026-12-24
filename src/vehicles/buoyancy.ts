/** Shared water forces. Native controllers and Rapier seabed contacts retain ownership of drive. */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../shared/params'
import { jetLiquidBuoyancy, jetLiquidFloat } from '../../shared/jetLiquidParams'
import type { RAPIER } from '../core/physics'
import type { Terrain } from '../world/Terrain'

export const waterSinking = defineParam<boolean>({ id:'water.sinking', label:'Sinking physics', group:'Water', scope:'world', default:true })
export const waterLinearDrag=defineParam({id:'water.linearDrag',label:'Linear drag (1/s)',group:'Water',scope:'world',default:.35,min:0,max:3,step:.05})
export const waterQuadraticDrag=defineParam({id:'water.quadraticDrag',label:'Quadratic drag (1/m)',group:'Water',scope:'world',default:.06,min:0,max:.5,step:.01})
function tuning(kind:string, buoyancy:number, friction=1, keep=1) {
 return {
  buoyancy:defineParam({id:`water.${kind}.buoyancy`,label:`${kind} buoyancy / weight`,group:'Water',scope:'world',default:buoyancy,min:0,max:4,step:.05}),
  // A factor on the planing speed derived from the vehicle's weight and footprint (skip.ts), so
  // one vehicle can be made to skip more or less without touching the others. It replaced the
  // absolute water.<kind>.planingSpeed, whose old values are ignored wherever they still arrive.
  planing:defineParam({id:`water.${kind}.planing`,label:`${kind} planing speed factor`,group:'Water',scope:'world',default:1,min:.25,max:4,step:.05}),
  // Factors on the shared skip friction and energy kept (skip.ts), default 1: the zorb's ball
  // keeps the feel it had before vehicles skipped, a lighter friction and a softer bounce.
  skipFriction:defineParam({id:`water.${kind}.skipFriction`,label:`${kind} skip friction factor`,group:'Water',scope:'world',default:friction,min:0,max:4,step:.05}),
  skipKeep:defineParam({id:`water.${kind}.skipKeep`,label:`${kind} skip energy kept factor`,group:'Water',scope:'world',default:keep,min:.1,max:1.4,step:.01}),
 }
}
// Sealed craft displace more than their weight; dense tracked armour has no reserve lift, and
// neither does the Omega, an open truck that floods and drives the bed (issue 451).
export const waterProfiles = { buggy:tuning('buggy',1.6,2.5,.3), cyber:tuning('cyber',1.85,2,.35), tank:tuning('tank',0), omega:tuning('omega',0), hovercraft:tuning('hovercraft',1.1), jet:tuning('jet',1,.75,1.2), zorb:tuning('zorb',2,.2,.5/.7) }
export const waterJetSkipPitch = defineParam({ id:'water.jet.skipPitch', label:'Jet skip bow lift', group:'Water', scope:'world', default:0.45, min:0, max:2, step:0.05 })
function lookupWaterProfile(kind: string) {
 switch (kind) {
  case 'buggy': return waterProfiles.buggy
  case 'cyber': return waterProfiles.cyber
  case 'tank': return waterProfiles.tank
  case 'omega': return waterProfiles.omega
  case 'hovercraft': return waterProfiles.hovercraft
  case 'jet': return waterProfiles.jet
  case 'zorb': return waterProfiles.zorb
  default: return kind.includes('buggy') ? waterProfiles.buggy : undefined
 }
}
/** A vehicle kind's water profile; a kind with no entry floats like a hovercraft and plans at factor 1. */
export function waterProfileOf(kind:string){return lookupWaterProfile(kind)??waterProfiles.hovercraft}
const skipFactorsScratch = { friction: 1, keep: 1 }
/** A vehicle kind's factors on the shared skip friction and energy kept: its own settings, or 1 for a kind with none. */
export function skipFactors(kind:string):{friction:number;keep:number}{
 const p=lookupWaterProfile(kind)
 skipFactorsScratch.friction=p?p.skipFriction.value:1
 skipFactorsScratch.keep=p?p.skipKeep.value:1
 return skipFactorsScratch
}
/**
 * A vehicle kind's buoyancy over weight in water. The Jet under the float rule (issue 632,
 * jet.liquidFloat) floats on jet.liquid.buoyancy instead of its neutral water.jet.buoyancy.
 */
export function buoyancyOf(kind:string):number{
 return kind==='jet'&&jetLiquidFloat.value>0?jetLiquidBuoyancy.value:waterProfileOf(kind).buoyancy.value
}
/**
 * Kinds that can take themselves down under water by their own controls (a submarine mode), and
 * whether that is on now. Each vehicle module with one registers it, so nothing here names a kind.
 */
const divers = new Map<string, () => boolean>()
export function registerDiver(kind: string, active: () => boolean): void { divers.set(kind, active) }
/**
 * Whether a vehicle of this kind could leave a seabed dome's air pocket by physics alone: the way
 * out is down through the moonpool and along the sea floor, so it must either be heavier than the
 * water it displaces (it drives the bed) or dive by its own controls. A floater would sit in the
 * moonpool for good (#542).
 */
export function canLeaveAirPocket(kind: string): boolean {
 return buoyancyOf(kind) < 1 || (divers.get(kind)?.() ?? false)
}
/** The planing speed factor for a vehicle kind: its own setting, or 1 for a kind with none. */
export function planingFactor(kind:string):number{const p=lookupWaterProfile(kind);return p?p.planing.value:1}
const flow={x:0,z:0},slope={x:0,z:0}
/** Match the four hull columns used by the force pass, including pitched contact. */
export function hasWaterContact(body:RAPIER.RigidBody,terrain:Terrain,pos?:{x:number;y:number;z:number},rot?:{x:number;y:number;z:number;w:number}):boolean {
 const liquidKindAt = terrain.liquidKindAt, liquidHeightAt = terrain.liquidHeightAt
 if (!liquidKindAt || !liquidHeightAt) return false
 const p=pos??body.translation(),r=rot??body.rotation()
 // Extract X (scaled by 0.8) and Z (scaled by 1.2) rotation columns once instead of 4x applyQuaternion.
 const x2=r.x+r.x,y2=r.y+r.y,z2=r.z+r.z
 const xx=r.x*x2,xy=r.x*y2,xz=r.x*z2,yy=r.y*y2,yz=r.y*z2,zz=r.z*z2,wx=r.w*x2,wy=r.w*y2,wz=r.w*z2
 const rxX=(1-(yy+zz))*.8,rxY=(xy+wz)*.8,rxZ=(xz-wy)*.8
 const rzX=(xz+wy)*1.2,rzY=(yz-wx)*1.2,rzZ=(1-(xx+yy))*1.2
 for(let i=0;i<4;i++){
  const sx=i&1?1:-1,sz=i&2?1:-1
  const px=p.x+rxX*sx+rzX*sz,py=p.y+rxY*sx+rzY*sz,pz=p.z+rxZ*sx+rzZ*sz
  if(liquidKindAt.call(terrain,px,pz)==='water' &&
     liquidHeightAt.call(terrain,px,pz,py)>py-.5)return true
 }
 return false
}
// Match ZORB_FLOAT_DEPTH in zorb.ts: the generated force field rides on its base, rather
// than displacing water like a solid sphere. Keep current-relative drag in the shared pass.
const ZORB_SUPPORT_DEPTH=.4
/**
 * A box's four displacement columns, or the sealed field's shallow support envelope. `bulk`
 * scales the drag and heave damping (not the buoyancy): a skipping zorb gives them way to its
 * own skimming lift (zorb.ts `skimForce`).
 */
const buoyForce={x:0,y:0,z:0}
const buoyTorque={x:0,y:0,z:0}
const INV_ZORB_SPAN = 1 / (2 * ZORB_SUPPORT_DEPTH)
export interface WaterKnown {
  pos?: { x: number; y: number; z: number }
  rot?: { x: number; y: number; z: number; w: number }
  lin?: { x: number; y: number; z: number }
  mass?: number
  kinematic?: boolean
}
export function applyWaterForces(body:RAPIER.RigidBody,world:RAPIER.World,terrain:Terrain,kind:string,dt:number, radius=0,centre?:THREE.Vector3,bulk=1,known?:WaterKnown):void {
 if(!(dt>0&&Number.isFinite(dt)))return
 const liquidKindAt = terrain.liquidKindAt, liquidHeightAt = terrain.liquidHeightAt
 if(!liquidKindAt || !liquidHeightAt || (known?.kinematic ?? body.isKinematic()))return
 const p=centre??known?.pos??body.translation()
 if(!Number.isFinite(p.x+p.y+p.z)||!Number.isFinite(bulk))return
 let rxX=0,rxY=0,rxZ=0,rzX=0,rzY=0,rzZ=0
 if(!radius){
  const r=known?.rot??body.rotation()
  const x2=r.x+r.x,y2=r.y+r.y,z2=r.z+r.z
  const xx=r.x*x2,xy=r.x*y2,xz=r.x*z2,yy=r.y*y2,yz=r.y*z2,zz=r.z*z2,wx=r.w*x2,wy=r.w*y2,wz=r.w*z2
  rxX=(1-(yy+zz))*.8;rxY=(xy+wz)*.8;rxZ=(xz-wy)*.8
  rzX=(xz+wy)*1.2;rzY=(yz-wx)*1.2;rzZ=(1-(xx+yy))*1.2
 }
 const n=radius?1:4
 // Defer mass/buoyancy/drag param reads until at least one column is actually submerged.
 let wetInit=false
 let buoyCoeff=0,buoyScale=0,bulkShare=0,maxDrag=0,linDrag=0,quadDrag=0
 let lin:{x:number;y:number;z:number}|null=known?.lin??null,ang:RAPIER.Vector|null=null,com:RAPIER.Vector|null=null
 let netFx=0,netFy=0,netFz=0,netTx=0,netTy=0,netTz=0,hasForce=false
 const liquidFlowAt = terrain.liquidFlowAt, liquidVerticalSpeedAt = terrain.liquidVerticalSpeedAt
 for(let i=0;i<n;i++){
  let px:number,py:number,pz:number
  if(radius){px=p.x;py=p.y;pz=p.z}
  else{const sx=i&1?1:-1,sz=i&2?1:-1;px=p.x+rxX*sx+rzX*sz;py=p.y+rxY*sx+rzY*sz;pz=p.z+rxZ*sx+rzZ*sz}
  if(liquidKindAt.call(terrain,px,pz)!=='water')continue
  const surface=liquidHeightAt.call(terrain,px,pz,py)
  if(!Number.isFinite(surface))continue
  const depth=surface-py
  const rawFrac=radius?(depth+radius)*INV_ZORB_SPAN:depth+.5
  if(rawFrac<=0)continue
  const fraction=rawFrac>1?1:rawFrac
  if(!wetInit){
   wetInit=true
   const mass=known?.mass??body.mass(),g=-world.gravity.y
   if(!(mass>0&&Number.isFinite(mass))||!Number.isFinite(g))return
   const share=mass/n
   buoyCoeff=buoyancyOf(kind);buoyScale=buoyCoeff*share*g;bulkShare=bulk*share
   maxDrag=.8/Math.max(dt,.001);linDrag=waterLinearDrag.value;quadDrag=waterQuadraticDrag.value
  }
  flow.x=0;flow.z=0
  if(liquidFlowAt) liquidFlowAt.call(terrain,px,pz,flow)
  const fxFlow=Number.isFinite(flow.x)?flow.x:0,fzFlow=Number.isFinite(flow.z)?flow.z:0
  // The surface's own rise and fall: its waves, and the sea gliding to a new level (terrain).
  const rawSurfaceSpeed=kind==='jet' && fraction===1 ? 0 : (liquidVerticalSpeedAt ? liquidVerticalSpeedAt.call(terrain,px,pz) : 0)
  const surfaceSpeed=Number.isFinite(rawSurfaceSpeed)?rawSurfaceSpeed:0
  // Sample the actual surface, including shoaling and geometric waves only (skip when buoyancy is 0).
  if (buoyCoeff !== 0) {
    const hx=liquidHeightAt.call(terrain,px+.25,pz,py)
    const hz=liquidHeightAt.call(terrain,px,pz+.25,py)
    slope.x=Number.isFinite(hx)?(hx-surface)*4:0
    slope.z=Number.isFinite(hz)?(hz-surface)*4:0
  } else {
    slope.x = 0; slope.z = 0
  }
  if(!ang){if(!lin)lin=body.linvel();ang=body.angvel();com=body.worldCom()}
  const rx=px-com!.x,ry=py-com!.y,rz=pz-com!.z
  const vx=lin!.x+(ang!.y*rz-ang!.z*ry)-fxFlow
  const vy=lin!.y+(ang!.z*rx-ang!.x*rz)-surfaceSpeed
  const vz=lin!.z+(ang!.x*ry-ang!.y*rx)-fzFlow
  const speed = quadDrag > 0 ? Math.sqrt(vx*vx+vy*vy+vz*vz) : 0
  // F/m = -(linear + quadratic |v|) v. Limit only the numerical decay per step.
  const drag=Math.min(maxDrag,linDrag+quadDrag*speed)*fraction*bulkShare
  const buoy=buoyScale*fraction
  // Planing lift is not here: every vehicle's skip and planing is skip.ts `applySkip`.
  // Heave damping: water resists a hull bobbing up and down far more than drag along it.
  // About critical for the buoyancy spring (omega = sqrt(lift per metre / mass) ~ 4.5 /s).
  // Only while the hull is crossing the surface: fully under, it sinks at its drag speed.
  const heave=24*fraction*(1-fraction)*bulkShare
  const fx=-vx*drag-buoy*slope.x
  const fy=buoy-vy*(drag+heave)
  const fz=-vz*drag-buoy*slope.z
  hasForce=true
  netFx+=fx;netFy+=fy;netFz+=fz
  netTx+=ry*fz-rz*fy;netTy+=rz*fx-rx*fz;netTz+=rx*fy-ry*fx
 }
 if(hasForce&&Number.isFinite(netFx+netFy+netFz)){
  buoyForce.x=netFx;buoyForce.y=netFy;buoyForce.z=netFz
  body.addForce(buoyForce,true)
  if((netTx!==0||netTy!==0||netTz!==0)&&Number.isFinite(netTx+netTy+netTz)){
   buoyTorque.x=netTx;buoyTorque.y=netTy;buoyTorque.z=netTz
   body.addTorque(buoyTorque,true)
  }
 }
}
