import * as T from 'three/webgpu'
import { params } from '../shared/params'
import { qualityBudget, resolvedQualityProfile } from '../src/core/quality'
import { walkStroke } from '../src/world/creatures/featherNewts/motion'
import { buildNewt, newtLevel, newtParams } from '../src/world/creatures/featherNewts/model'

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
  const models = {}
  const counts = {}
  for (const coat of ['lake','cave']) {
    const levels = [0,1,2].map(level=>buildNewt(mobile,coat,level))
    models[coat] = levels
    counts[coat] = levels.map(({mesh})=>[mesh.geometry.attributes.position.count,mesh.geometry.index.count/3])
    for (const {root,rig,mesh} of levels) {
      walkStroke(rig,.25,0)
      mesh.castShadow = mesh.receiveShadow = true
      root.visible = false
      scene.add(root)
    }
  }
  window.shot = async ({coat,view,action,frame}) => {
    for (const levels of Object.values(models)) for (const m of levels) m.root.visible = false
    const [x,y,z,tx,ty,tz,fov] = view
    const [near,middle] = models[coat]
    const {scale} = near
    near.root.visible = true
    near.root.position.set(0,0,0)
    if (frame!==undefined) {
      const {period} = walkStroke(near.rig,0,0,scale)
      walkStroke(near.rig,period*(.18+frame/8),0,scale)
    }
    const compare = action==='compare'
    const reach = compare ? newtParams.near+.01 : 1.5
    if (compare) {
      if (newtLevel(reach)!==1) throw Error('Wrong handoff distance')
      middle.root.visible = true
      near.root.position.x = -.42*scale
      middle.root.position.x = .42*scale
    }
    const aim = new T.Vector3(tx,ty,tz).multiplyScalar(scale)
    camera.position.set(x,y,z).setLength(reach).add(aim)
    camera.lookAt(aim)
    camera.far = compare ? 35 : 12
    camera.near = compare ? 20 : .01
    scene.fog.density = compare ? .19*1.5/reach : .19
    camera.fov = 360/Math.PI*Math.atan(Math.tan(fov*Math.PI/360)*scale*1.5/reach)
    camera.updateProjectionMatrix()
    renderer.render(scene,camera)
    await new Promise(requestAnimationFrame)
    renderer.render(scene,camera)
    return renderer.domElement.toDataURL()
  }
  return {quality,mobile,counts}
}
