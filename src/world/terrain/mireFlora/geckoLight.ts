import * as T from 'three/webgpu'
import { attribute, normalWorld, positionWorld, uniform, vec3, vertexColor } from 'three/tsl'
import { hotExposureNode } from '../../../vehicles/skins/hotExposure'
import { skyAccessLight } from '../caves/skyAccessNodes'

// Soft sources at the tuft crowns. Work in the same uncurved world frame as
// the skinned vertices so the light stays on the bank across the world seam.
export function mossLight() {
  const night = uniform(0)
  const colours = [
    new T.Vector3(.18,1,.84), new T.Vector3(1,.69,.24), new T.Vector3(.53,.37,1),
    new T.Vector3(.25,.89,1), new T.Vector3(.45,1,.74),
  ]
  const sources = colours.map(() => uniform(new T.Vector4(0,0,0,0)))
  const reflected = sources.map((source,i) => {
    const ray = source.xyz.sub(positionWorld)
    const r2 = ray.dot(ray)
    const fall = r2.div(9).oneMinus().max(0)
    const facing = normalWorld.dot(ray).div(r2.max(.01).sqrt())
    // These are broad patches with soft light scattered off the surrounding moss.
    const diffuse = facing.mul(.65).add(.36).max(.16)
    const c = colours[i]
    return vec3(c.x,c.y,c.z).mul(diffuse).mul(fall.mul(fall)).mul(source.w)
  }).reduce((sum,c) => sum.add(c))
  const light = reflected.mul(hotExposureNode()).mul(night)

  // Use spare instances in this grove's existing body shadows. Their soft
  // discs follow the tilt of the centre pad and share its beat coefficient.
  function ground(mesh: T.InstancedMesh) {
    const colour = new T.InstancedBufferAttribute(new Float32Array(mesh.instanceMatrix.count*4),4)
    mesh.geometry.setAttribute('mossPool',colour)
    const pool = attribute<'vec4'>('mossPool','vec4')
    const mat = mesh.material as T.MeshBasicNodeMaterial
    const spot = pool.w.greaterThan(0)
    mat.colorNode = spot.select(pool.xyz.mul(hotExposureNode()),mat.colorNode as T.Node<'vec3'>)
    const disc = vertexColor() as T.Node<'vec4'>
    mat.opacityNode = spot.select(disc.a.mul(pool.w),mat.opacityNode as T.Node<'float'>)
    const matrix = new T.Matrix4(), point = new T.Vector3(), stretch = new T.Vector3()
    const phase = new T.Vector3()
    return (count: number, pads: T.InstancedMesh | undefined, centres: number[], wave: T.Vector3) => {
      night.value = skyAccessLight.night
      mesh.count = count
      if (!pads || !night.value) {
        for (const source of sources) source.value.w = 0
        return
      }
      const phases = pads.geometry.getAttribute('mossPhase')
      for (const [i,index] of centres.entries()) {
        pads.getMatrixAt(index,matrix)
        point.setFromMatrixPosition(matrix).add(pads.position)
        const level = (.56+.49*phase.fromBufferAttribute(phases,index).dot(wave))*pads.userData.fade
        sources[i].value.set(point.x,point.y+.47,point.z,level)
        if (mesh.count >= mesh.instanceMatrix.count) continue
        // Undo the cushion scale, keeping the bank's tangent plane.
        stretch.setFromMatrixScale(matrix)
        matrix.scale(stretch.set(1.55/stretch.x,1,1.35/stretch.z))
        point.y += .024
        const slot = mesh.count++, c = colours[i]
        mesh.setMatrixAt(slot,matrix.setPosition(point))
        colour.setXYZW(slot,c.x*.48,c.y*.48,c.z*.48,night.value*level*.86)
      }
      mesh.instanceMatrix.needsUpdate = colour.needsUpdate = true
    }
  }
  return { night, light, ground }
}
