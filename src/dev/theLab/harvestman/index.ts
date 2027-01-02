import * as T from 'three/webgpu'
import type { Model } from '../types'
import { walkingStudy, bank, RADIUS, type Study } from '../../../world/creatures/harvestman/walk'

/** Keep the display and the feet on the same surveyed cross section. */
export function ridge(ground = bank) {
  const surface = new T.PlaneGeometry(12, 10, 240, 40).rotateX(-Math.PI/2)
  const at = surface.getAttribute('position')
  // Let the edges fall beyond the camera without coarsening the crossing.
  const spread = (v: number, edge: number) => v + Math.sign(v) * 14 * Math.max(0, Math.abs(v) - edge) ** 2
  for (let i = 0; i < at.count; i++) {
    const x = spread(at.getX(i), 5), z = spread(at.getZ(i), 4)
    at.setXYZ(i, x, ground(x,z), z)
  }
  surface.computeVertexNormals()
  const floor = new T.Mesh(surface,new T.MeshStandardMaterial({color:0xadb8b8, roughness:1}))
  floor.receiveShadow = true
  return floor
}

function capsules(study: Study) {
  const clay = new T.MeshStandardMaterial({color:0x969ca0,roughness:.69})
  const dot = new T.MeshBasicMaterial({color:0xffb02e})
  const rim = new T.MeshBasicMaterial({color:0x113b44})
  function part(bone:T.Bone, radius:number, length:number) {
    const shape=new T.CapsuleGeometry(radius,length,6,12)
    const mesh=new T.Mesh(shape,clay)
    mesh.castShadow=true
    bone.add(mesh)
    return mesh
  }
  part(study.body,.205,.21).rotation.z=Math.PI/2
  const marks=study.limbs.map(({upper,lower,foot},i)=>{
    const spec=study.member.spec.species.legs[i]
    part(upper,RADIUS,spec.upper).position.y=-spec.upper*.5
    part(lower,RADIUS,spec.lower).position.y=-spec.lower*.5
    const mark=new T.Mesh(new T.RingGeometry(.044,.077,24),rim)
    mark.rotation.x=-Math.PI/2
    mark.position.y=.018
    mark.add(new T.Mesh(new T.CircleGeometry(.045,24),dot))
    foot.add(mark)
    return mark
  })
  return () => {
    for (let i=0;i<marks.length;i++) marks[i].visible=!!study.pose.feet[i].stance
  }
}

export function crossing(): Model & { study: Study; at(seconds:number):void } {
  const object=new T.Group(), study=walkingStudy(), floor=ridge()
  const markers=capsules(study)
  object.add(floor,study.root)
  const target=new T.Vector3()
  let t=6
  function at(seconds:number) {
    t=seconds
    const p=study.at(t)
    markers()
    target.set(p.x,p.y+.66,p.z)
  }
  at(t)
  return {
    object, dry:true, study, at, radius:2.3,
    view:{yaw:0,pitch:.16,lens:33,at:target,across:4.9},
    own(node){return node!==floor},
    update(dt){at(t+dt)},
    dispose(){
      const materials=new Set<T.Material>()
      object.traverse(node=>{
        if(node instanceof T.Mesh) { node.geometry.dispose(); materials.add(node.material) }
      })
      materials.forEach(m=>m.dispose())
    },
  }
}
