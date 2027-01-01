import type { Mesh, MeshStandardNodeMaterial, MeshBasicNodeMaterial, Node } from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, float, mix, modelPosition, mx_noise_float, normalLocal, normalWorld, positionGeometry, positionLocal, positionWorld, smoothstep, uniform, vec3 } from 'three/tsl'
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

// The lane inlays and the moving detail never need the garden's soil
// shader. The steady terraces never need a screen door.
export function fadingStone(base:MeshStandardNodeMaterial,fold=false){
  const stone=base.clone()
  stone.maskNode=screenMask()
  if(fold){
    // This mesh is translated to the local image of the town, never rotated.
    const seam=attribute('folded','vec3')
    const distance=modelPosition.add(seam).sub(cameraPosition).length()
    stone.positionNode=mix(positionGeometry,seam,smoothstep(48,68,distance))
  }
  return stone
}

// Keep the port's finish intact. Only the horizontal planted beds get
// the matte soil, worn paths and mottled moss, all in local metres.
export function lanternStone(base:MeshStandardNodeMaterial){
  const stone=base.clone()
  stone.name='Lantern stone'
  const ink=attribute('aPaint','vec4')
  const bed=ink.g.greaterThan(ink.r).and(ink.g.greaterThan(ink.b)).and(normalLocal.y.abs().greaterThan(.995))
  const colour=base.colorNode as Node<'vec3'>|null
  if(colour){
    stone.colorNode=Fn(()=>{
      const result=vec3(colour).toVar()
      If(bed,()=>{
        const p=positionLocal.xz
        const tuft=mx_noise_float(p.mul(.46)).add(mx_noise_float(p.mul(4.2)).mul(.36))
        const path=p.length().sub(46).abs()
        const soil=vec3(.19,.091,.039).mul(tuft.mul(.45).add(.92))
        const plant=result.mul(tuft.mul(.56).add(.85))
        const tread=smoothstep(.51,1.17,path.add(tuft.mul(.44)))
        result.assign(mix(soil,plant,smoothstep(-.34,.08,tuft).mul(tread)))
      })
      return result
    })()
    stone.roughnessNode=bed.select(1,base.roughnessNode as Node<'float'>)
    stone.metalnessNode=bed.select(0,base.metalnessNode as Node<'float'>)
  }
  return stone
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
