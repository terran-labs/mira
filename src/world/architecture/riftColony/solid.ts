import { BufferAttribute, type BufferGeometry, type MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, mix, modelPosition, mx_noise_float, normalLocal, positionGeometry, positionLocal, smoothstep, uniform, vec3 } from 'three/tsl'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import type { ColonySite } from '../../riftTraffic/colony'
import { roomColour } from './rooms'

// A separate attribute keeps the same WebGPU buffer layout as the moving
// flanges. Static stone can reuse the positions without a second CPU copy.
export function riftLayout(g:BufferGeometry){
  g.setAttribute('folded',new BufferAttribute(g.getAttribute('position').array,3))
  return g
}

// All opaque architecture on Rift uses the base material. Its per-object
// uniforms select the finish without changing programs during a handover.
export function riftFinish(stone:MeshStandardNodeMaterial,night:ColonySite['materials']['night']){
  const baseKey=stone.customProgramCacheKey.bind(stone)
  stone.customProgramCacheKey=()=>baseKey()+':rift'
  const surface=uniform(0).onObjectUpdate(({object})=>{
    const data=object?.userData
    return data?.gallery?2:data?.gardenBed?1:0
  })
  const fade=uniform(1).onObjectUpdate(({object})=>object?.userData.lodFade??1)
  const keep=lodDitherKeep(fade)
  stone.maskNode=stone.maskNode?keep.and(stone.maskNode as Node<'bool'>):keep

  // In a gallery the folded slot contains the wall tangent and aspect.
  const seam=attribute('folded','vec3')
  const distance=modelPosition.add(seam).sub(cameraPosition).length()
  stone.positionNode=surface.equal(2).select(positionGeometry,mix(positionGeometry,seam,smoothstep(48,68,distance)))

  const ink=attribute('aPaint','vec4')
  const bed=surface.equal(1).and(ink.g.greaterThan(ink.r)).and(ink.g.greaterThan(ink.b)).and(normalLocal.y.abs().greaterThan(.995))
  const colour=stone.colorNode as Node<'vec3'>|null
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
    stone.roughnessNode=bed.select(1,stone.roughnessNode as Node<'float'>)
    stone.metalnessNode=bed.select(0,stone.metalnessNode as Node<'float'>)
  }

  // Replace lit radiance before the shared atmosphere is applied. Rooms
  // keep their own lamps and reflections, even with the sun behind them.
  const standard=stone.setupLighting
  stone.setupLighting=function(builder){
    const result=vec3(standard.call(this,builder) as Node<'vec3'>).toVar()
    If(surface.equal(2),()=>{result.assign(roomColour(night))})
    return result
  }
}
