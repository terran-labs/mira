import {hotExposureNode} from './hotExposure'
import { movedInFrame } from '../../core/movedInFrame'
import * as T from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import {Fn,If,float,positionWorld,renderGroup,uniform,vec3} from 'three/tsl'
import type {LiquidState} from '../lava'

// TSL node types do not compose through arithmetic chains, so shader values stay loosely typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** The vehicle (the object carrying userData.vehicleHeat) a mesh belongs to, or null. */
export function heatOwner(object:T.Object3D):T.Object3D|null {
 let owner:T.Object3D|null=object
 while(owner&&!owner.userData.vehicleHeat)owner=owner.parent
 return owner
}

const glowFromFn = Fn(([plane, heat]: [N, N]) => {
 const out=vec3(0).toVar()
 // Uniform guard skips plane dot, smoothstep, and exposure lookup on cold vehicles,
 // and inner dist guard skips smoothstep + exposure multiply above the lava heat line.
 If(heat.greaterThan(.001),()=>{
  const dist=positionWorld.dot(plane.xyz).add(plane.w).toVar()
  If(dist.lessThan(.15),()=>{
   const wet=float(1).toVar()
   If(dist.greaterThan(-.15),()=>{
    const wt=float(.15).sub(dist).mul(1/.3).toVar()
    wet.assign(wt.mul(wt).mul(float(3).sub(wt.mul(2))))
   })
   out.assign(vec3(.9,.055,.002).mul(heat.mul(heat).mul(wet).mul(hotExposureNode())))
  })
 })
 return out
})

/** The glow at a vehicle's heat line, from its heat plane and level as uniforms. */
function glowFrom(plane:N,heat:N):Node<'vec3'> {
 return glowFromFn(plane,heat)
}
const noPlane=new T.Vector4(0,1,0,1e9)
const scratch={normal:new T.Vector3(),position:new T.Vector3(),rotation:new T.Quaternion()}
function planeOf(vehicle:T.Object3D,out:T.Vector4):T.Vector4 {
 const state=vehicle.userData.vehicleHeat as LiquidState
 let pos:T.Vector3,rot:T.Quaternion
 if(vehicle.parent?.type==='Scene'){
  pos=vehicle.position;rot=vehicle.quaternion
 }else{
  pos=vehicle.getWorldPosition(scratch.position);rot=vehicle.getWorldQuaternion(scratch.rotation)
 }
 const n=scratch.normal.copy(state.heatNormal).applyQuaternion(rot)
 return out.set(n.x,n.y,n.z,-(n.x*pos.x+n.y*pos.y+n.z*pos.z)-state.heatHeight)
}

/**
 * A vehicle's own materials: its heat as two uniforms updated once a frame, as it always was.
 * Per-object uniforms here cost every mesh of every vehicle its own uniform binding, and the
 * first frame of a many-meshed vehicle (a jet) then stalled for half a second at Low.
 */
function vehicleGlow(vehicle:T.Object3D):Node<'vec3'> {
 const planeValue=new T.Vector4().copy(noPlane)
 let lastPlaneFrame=-1
 const plane=uniform(planeValue).setGroup(renderGroup).onRenderUpdate((frame:{frameId?:number})=>{
  if(!((vehicle.userData.vehicleHeat as LiquidState).heat>0))return noPlane
  const fid=frame?.frameId??-1
  if(fid>=0&&fid===lastPlaneFrame)return planeValue
  lastPlaneFrame=fid
  return planeOf(vehicle,planeValue)
 })
 const heat=uniform(0).setGroup(renderGroup).onRenderUpdate(()=>(vehicle.userData.vehicleHeat as LiquidState).heat)
 return glowFrom(plane,heat)
}

// Materials shared between vehicles (skins/showroom.ts, userData.sharedShowroom): one heat line
// and level read per object as each mesh draws, from the vehicle that mesh belongs to, so a shared
// material glows only on the one in the lava. Those materials read their colours per object
// already. A mesh with no vehicle (a warm-up proxy, a viewer) reads no heat.
const owners=new WeakMap<T.Object3D,T.Object3D|null>()
let lastOwnerObj:T.Object3D|null=null
let lastOwnerVal:T.Object3D|null=null
export const drawOwner=(object:T.Object3D|undefined|null):T.Object3D|null=>{
 if(!object)return null
 if(object===lastOwnerObj)return lastOwnerVal
 let owner=owners.get(object)
 if(owner===undefined){owner=heatOwner(object);if(owner)owners.set(object,owner)}
 lastOwnerObj=object;lastOwnerVal=owner
 return owner
}
// The heat plane runs for every mesh in every pass, so it costs nothing when the vehicle is cold
// (almost always): no plane, and the glow is zero by heat anyway. A hot vehicle's plane is worked
// out once per frame (its world position and rotation walk the parent chain) and reused by all
// its meshes and passes.
const planes=new WeakMap<T.Object3D,{frame:number;places:number;value:T.Vector4}>()
let lastPlaneVehicle:T.Object3D|null=null
let lastPlaneFrameId=-1
let lastPlanePlaces=-1
let lastPlaneResult:T.Vector4=noPlane
function sharedPlane(vehicle:T.Object3D|null,frame:number):T.Vector4 {
 if(!vehicle||!((vehicle.userData.vehicleHeat as LiquidState).heat>0))return noPlane
 const places=movedInFrame.places
 if(vehicle===lastPlaneVehicle&&frame===lastPlaneFrameId&&places===lastPlanePlaces)return lastPlaneResult
 let cached=planes.get(vehicle)
 if(!cached){cached={frame:-1,places:-1,value:new T.Vector4()};planes.set(vehicle,cached)}
 if(cached.frame!==frame||cached.places!==places){planeOf(vehicle,cached.value);cached.frame=frame;cached.places=places}
 lastPlaneVehicle=vehicle;lastPlaneFrameId=frame;lastPlanePlaces=places;lastPlaneResult=cached.value
 return cached.value
}
let shared:Node<'vec3'>|null=null
function sharedGlow():Node<'vec3'> {
 if(shared)return shared
 const plane=uniform(new T.Vector4().copy(noPlane)).onObjectUpdate((frame:{object?:T.Object3D|null;frameId?:number})=>sharedPlane(drawOwner(frame.object),frame.frameId??-1))
 const heat=uniform(0).onObjectUpdate(({object})=>{const vehicle=drawOwner(object);return vehicle?(vehicle.userData.vehicleHeat as LiquidState).heat:0})
 return shared=glowFrom(plane,heat)
}

/** A coating on existing surfaces, not a light, particle explosion or extra draw. */
export function addLavaGlow(root:T.Object3D):void {
 const vehicle=heatOwner(root)
 if(!vehicle)return
 let own:Node<'vec3'>|null=null
 const converted=new Map<T.Material,T.Material>()
 const convert=(source:T.Material):T.Material=>{
  const cached=converted.get(source);if(cached)return cached
  if(!(source instanceof T.MeshStandardMaterial)&&!(source instanceof T.MeshStandardNodeMaterial))return source
  const isShared=source.userData.sharedShowroom===true
  // A shared material is coated once, by the first vehicle that wears it.
  if(isShared&&source.userData.lavaGlow)return source
  // Same field-reference transfer used by Three's NodeLibrary.fromMaterial, so paint setters
  // retained by vehicle classes still address the rendered Color and texture objects.
  const material=source instanceof T.MeshStandardNodeMaterial?source:Object.assign(source instanceof T.MeshPhysicalMaterial?new T.MeshPhysicalNodeMaterial():new T.MeshStandardNodeMaterial(),source)
  const glow=isShared?sharedGlow():(own??=vehicleGlow(vehicle))
  // The intensity as a uniform, not a literal: materials that differ only in it share a shader.
  const original=material.emissiveNode??(material.emissiveIntensity!==0?uniform(material.emissive).mul(uniform(material.emissiveIntensity)):null)
  material.emissiveNode=original?(original as Node<'vec3'>).add(glow):glow
  if(isShared)material.userData.lavaGlow=true
  converted.set(source,material)
  return material
 }
 root.traverse(o=>{if(o instanceof T.Mesh)o.material=Array.isArray(o.material)?o.material.map(convert):convert(o.material)})
}
