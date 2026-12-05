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
 sky = (scene.children.find(o => 'sunDirection' in o) as SkyLike | undefined) ?? null
 sceneSkyCache.set(scene, sky)
 return sky
}

/** Match the effects' night ramp without changing the world's exposure or lighting. */
export function vehicleNightAmount(scene:T.Scene):number {
 const sky=sceneSky(scene)
 return T.MathUtils.clamp((.08-(sky?.sunDirection?.value.y??1))/.18,0,1)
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

const nightFillFn = Fn(([paint, night]: [Node<'vec3'>, Node<'float'>]) => {
 const out=vec3(0).toVar()
 // Uniform guard skips normalView/viewDir dot and rim shading across every vehicle pixel in daylight.
 If(night.greaterThan(.001),()=>{
  const edge=float(1).sub(dot(normalView,positionViewDirection).abs())
  const rim=edge.mul(edge)
  out.assign(paint.mul(.025).add(vec3(.009,.012,.018).mul(rim)).mul(night))
 })
 return out
})

/** Small art-directed fill keeps paint and tyre edges legible against the night ground. */
export function addNightReadability(root:T.Object3D):void {
 const seen=new Set<T.Material>()
 root.traverse(o=>{
  if(!(o instanceof T.Mesh))return
  for(const material of Array.isArray(o.material)?o.material:[o.material]){
   // A material shared between vehicles (skins/showroom.ts) is decorated once, by the first.
   if(seen.has(material)||material.transparent||(material.userData.sharedShowroom&&material.userData.nightReadable))continue
   if(!(material instanceof T.MeshStandardMaterial)&&!(material instanceof T.MeshStandardNodeMaterial))continue
   seen.add(material);if(material.userData.sharedShowroom)material.userData.nightReadable=true
   if(material instanceof T.MeshStandardNodeMaterial){
    const paint=material.colorNode??uniform(material.color)
    const original=material.emissiveNode??uniform(material.emissive).mul(material.emissiveIntensity)
    // New demo visibility aid, not a recovered Unity shader. No extra light or draw.
    material.emissiveNode=(original as Node<'vec3'>).mul(hotExposureNode()).add(nightFillFn(paint as Node<'vec3'>,sharedNight))
   }else{
    const original=material.emissive.clone(),before=material.onBeforeRender
    material.onBeforeRender=function(renderer,scene,camera,geometry,object,group){
     before.call(this,renderer,scene,camera,geometry,object,group)
     const sky=sceneSky(scene)
     const night=T.MathUtils.clamp((.08-(sky?.sunDirection?.value.y??1))/.18,0,1)
     this.emissive.copy(original).multiplyScalar(sky ? hotExposureDim(renderer.toneMappingExposure) : 1);this.emissive.r+=this.color.r*.018*night;this.emissive.g+=this.color.g*.018*night;this.emissive.b+=this.color.b*.018*night
    }
   }
  }
 })
}
