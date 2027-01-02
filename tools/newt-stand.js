import * as T from 'three/webgpu'
import { params } from '../shared/params'
import { qualityBudget, resolvedQualityProfile } from '../src/core/quality'
import { walkStroke } from '../src/world/creatures/featherNewts/motion'
import { buildNewt } from '../src/world/creatures/featherNewts/model'

export async function stand(phone) {
  params.set('gfx.profile',phone ? 1 : 2)
  params.set('gfx.quality',phone ? 2 : 4)
  const quality = qualityBudget().name
  const mobile = resolvedQualityProfile() === 'mobile'
  const renderer = new T.WebGPURenderer({antialias:true})
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  await renderer.init()
  if (!renderer.backend.isWebGPUBackend) throw Error('WebGPU required')
  const width = mobile ? 1200 : 1800, height = width/2
  renderer.setSize(width,height)
  document.body.appendChild(renderer.domElement)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(17,2,.01,12)
  scene.background = new T.Color(0x263c41)
  scene.fog = new T.FogExp2(0x344e52,.19)
  const bed = new T.Mesh(new T.PlaneGeometry(12,12),new T.MeshStandardNodeMaterial({color:0x354b50,roughness:.93}))
  bed.rotation.x = -Math.PI/2
  bed.receiveShadow = true
  scene.add(bed,new T.HemisphereLight(0xfff7ed,0xe7a276,1.3))
  function light(color,intensity,x,y,z,shadow) {
    const lamp = new T.DirectionalLight(color,intensity)
    lamp.position.set(x,y,z)
    if (shadow) {
      lamp.castShadow = true
      Object.assign(lamp.shadow.camera,{left:-.6,right:.6,top:.6,bottom:-.6,near:.1,far:6})
      lamp.shadow.mapSize.set(2048,2048)
      lamp.shadow.bias = -.00009
      lamp.shadow.normalBias = .0008
      lamp.shadow.radius = 5
    }
    scene.add(lamp)
  }
  light(0xffe3cb,2.15,1.6,2,1,true)
  light(0xb5efff,2.5,-.7,1,-1.8,false)
  const {root,rig,mesh} = buildNewt(mobile)
  walkStroke(rig,.25,0)
  mesh.castShadow = mesh.receiveShadow = true
  scene.add(root)
  window.shot = async ([x,y,z,tx,ty,tz,fov]) => {
    const aim = new T.Vector3(tx,ty,tz)
    camera.position.set(x,y,z).setLength(1.5).add(aim)
    camera.lookAt(aim)
    camera.fov = fov
    camera.updateProjectionMatrix()
    renderer.render(scene,camera)
    await new Promise(requestAnimationFrame)
    renderer.render(scene,camera)
    return renderer.domElement.toDataURL()
  }
  return {quality,mobile,vertices:mesh.geometry.attributes.position.count,triangles:mesh.geometry.index.count/3}
}
