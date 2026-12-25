import {headlightLevel as vehicleNightAmount} from '../../world/headlightDaylight'
export {vehicleNightAmount}
import {hotExposureDim,hotExposureNode} from './hotExposure'
import * as T from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import {Fn,If,dot,float,normalView,positionViewDirection,renderGroup,uniform,vec3} from 'three/tsl'

type SkyLike = T.Object3D & { sunDirection?: { value: T.Vector3 } }
const sceneSkyCache = new WeakMap<T.Scene, SkyLike | null>()
let lastNightScene: T.Scene | null = null
let lastNightFrame = -1
let lastNightValue = 0

function sceneSky(scene: T.Scene): SkyLike | null {
 let sky = sceneSkyCache.get(scene)
 if (sky && sky.parent === scene) return sky
 sky = null
 const children = scene.children
 for (let i = 0; i < children.length; i++) {
  if ('sunDirection' in children[i]) { sky = children[i] as SkyLike; break }
 }
 sceneSkyCache.set(scene, sky)
 return sky
}

const sharedNight = uniform(0).setGroup(renderGroup).onRenderUpdate(frame => {
 const scene = frame.scene as T.Scene
 const fid = frame.frameId ?? -1
 if (scene === lastNightScene && fid >= 0 && fid === lastNightFrame) return lastNightValue
 lastNightScene = scene
 lastNightFrame = fid
 lastNightValue = vehicleNightAmount(scene)
 return lastNightValue
})

function nightFill(paint: Node<'vec3'>): Node<'vec3'> {
 return Fn(() => {
  const out=vec3(0).toVar()
  // Uniform guard skips paint re-evaluation, normalView/viewDir dot, and rim shading in daylight.
  If(sharedNight.greaterThan(.001),()=>{
   const edge=float(1).sub(dot(normalView,positionViewDirection).abs()).toVar()
   const rimNight=edge.mul(edge).mul(sharedNight)
   out.assign(paint.mul(sharedNight.mul(.025)).add(vec3(.009,.012,.018).mul(rimNight)))
  })
  return out
 })()
}

/** Small art-directed fill keeps paint and tyre edges legible against the night ground. */
export function addNightReadability(root:T.Object3D):void {
 const seen=new Set<T.Material>()
 const decorate=(material:T.Material)=>{
  // A material shared between vehicles (skins/showroom.ts) is decorated once, by the first.
  if(seen.has(material)||material.transparent||(material.userData.sharedShowroom&&material.userData.nightReadable))return
  if(!(material instanceof T.MeshStandardMaterial)&&!(material instanceof T.MeshStandardNodeMaterial))return
  seen.add(material);material.userData.ownNightLook=true;if(material.userData.sharedShowroom)material.userData.nightReadable=true
  if(material instanceof T.MeshStandardNodeMaterial){
   const paint=material.colorNode??uniform(material.color)
   const original=material.emissiveNode??(material.emissiveIntensity!==0?uniform(material.emissive).mul(material.emissiveIntensity):null)
   // New demo visibility aid, not a recovered Unity shader. No extra light or draw.
   const fill=nightFill(paint as Node<'vec3'>)
   material.emissiveNode=original?(original as Node<'vec3'>).mul(hotExposureNode()).add(fill):fill
  }else{
   // Plain paint has the shader of any plain prop in the world, and three does not count userData as a difference:
   // without a key of its own, whichever drew first would decide whether both follow the dusk rule (#1156).
   material.customProgramCacheKey=()=>'vehicle-night'
   const original=material.emissive.clone(),before=material.onBeforeRender
   material.onBeforeRender=function(renderer,scene,camera,geometry,object,group){
    before.call(this,renderer,scene,camera,geometry,object,group)
    const sky=sceneSky(scene)
    const dim=sky?hotExposureDim(renderer.toneMappingExposure):1
    this.emissive.setRGB(original.r*dim,original.g*dim,original.b*dim)
    const night=vehicleNightAmount(scene)
    if(night>0){const fill=0.018*night;this.emissive.r+=this.color.r*fill;this.emissive.g+=this.color.g*fill;this.emissive.b+=this.color.b*fill}
   }
  }
 }
 root.traverse(o=>{
  if(!(o instanceof T.Mesh))return
  const mat=o.material
  if(Array.isArray(mat)){
   for(let i=0;i<mat.length;i++)decorate(mat[i])
  }else{
   decorate(mat)
  }
 })
}
