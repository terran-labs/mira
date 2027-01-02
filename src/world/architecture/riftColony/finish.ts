import type { Mesh, MeshBasicNodeMaterial } from 'three/webgpu'
import { attribute, cameraPosition, float, normalWorld, positionWorld, uniform, vec3 } from 'three/tsl'
import { showroomLights } from '../../../vehicles/skins/showroomLights'
import { lodDitherKeep, lodFadeValue } from '../../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind } from '../../lod/lodTransitions'
import type { ColonySite } from '../../riftTraffic/colony'

// Both lenses see the planted silhouette from the landing. The two
// fields let a driver on the straight keep the lane inlays beneath them.
const reach=[198]
const kind=registerLodKind({
  id:'rift.lantern', levels:['walk','landing'], reaches:()=>reach, transition:'dither', shadow:'none',
})
export function handover(){
  const field=new LodField(kind,1)
  return (distance:number,fov:number,dt:number)=>{
    field.begin()
    field.step(0,distance*Math.max(.93,Math.min(1,lodViewFactor(fov))),dt)
    return show
  }
  function show(mesh:Mesh,level:number){
    const leaving=level!==field.level[0]
    mesh.visible=!leaving||field.from[0]===level
    mesh.userData.lodFade=lodFadeValue(field.mix[0],leaving)
  }
}

export function screenMask(){
  return lodDitherKeep(uniform(1).onObjectUpdate(({object})=>object?.userData.lodFade??1))
}

export function daylightGlass(material:MeshBasicNodeMaterial,night:ColonySite['materials']['night']){
  const view=cameraPosition.sub(positionWorld).normalize()
  const shine=normalWorld.dot(view.add(showroomLights.sunDir).normalize()).clamp(0,1).pow(96)
  const edge=float(1).sub(normalWorld.dot(view).abs()).pow(2)
  const daylight=float(1).sub(night??float(0))
  // Vertex colours already contain the amber light after dusk.
  material.vertexColors=false
  const tint=vec3(.026,.105,.17).mul(edge.add(.34))
  material.colorNode=attribute('color','vec3').add(tint.add(vec3(.92,.91,.73).mul(shine)).mul(daylight))
}
