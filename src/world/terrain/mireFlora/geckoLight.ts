import * as T from 'three/webgpu'
import { attribute, normalWorld, positionGeometry, positionWorld, uniform, vec3 } from 'three/tsl'
import { hotExposureNode } from '../../../vehicles/skins/hotExposure'
import { skyAccessLight } from '../caves/skyAccessNodes'
import type { Circle } from './geckoSites'

/** Fit the lit part of the pool once, while planting. Pull it in on broken
 * ground rather than lifting a wide patch into the dancers' feet. */
export function fitPool(site: Circle, x: number, z: number) {
  const height = (u: number,v: number) => site.ground(site.x+x+u,site.z+z+v)-site.y
  const y = height(0,0)
  let radius = 1.85
  for (;;) {
    const r = radius*.6
    const dx = (height(r,0)-height(-r,0))/(2*r)
    const dz = (height(0,r)-height(0,-r))/(2*r)
    let rise = 0
    for (let i=-2;i<=2;i++) for (let j=-2;j<=2;j++) {
      if (i*i+j*j > 5) continue
      const u = i*radius*.36, v = j*radius*.36
      rise = Math.max(rise,height(u,v)-y-u*dx-v*dz)
    }
    if (rise < .026 || radius < .7) {
      return new T.Matrix4().set(
        radius,0,0,x,
        radius*dx,1,radius*dz,y+Math.min(.026,rise)+.026,
        0,0,radius,z,
        0,0,0,1,
      )
    }
    radius *= .7
  }
}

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

  // Use spare instances in this grove's existing body shadows.
  function ground(mesh: T.InstancedMesh) {
    const colour = new T.InstancedBufferAttribute(new Float32Array(mesh.instanceMatrix.count*4),4)
    mesh.geometry.setAttribute('mossPool',colour)
    const pool = attribute<'vec4'>('mossPool','vec4')
    const mat = mesh.material as T.MeshBasicNodeMaterial
    const spot = pool.w.greaterThan(0)
    mat.colorNode = spot.select(pool.xyz.mul(hotExposureNode()),mat.colorNode as T.Node<'vec3'>)
    // Evaluate per pixel. The shared shadow's four vertex rings show up
    // against dark rock. Here less than 1% remains at 80% of the radius.
    const uv = positionGeometry.xz
    const edge = uv.dot(uv).oneMinus().max(0)
    const soft = edge.mul(edge)
    const falloff = soft.mul(soft).mul(edge)
    mat.opacityNode = spot.select(falloff.mul(pool.w),mat.opacityNode as T.Node<'float'>)
    const matrix = new T.Matrix4(), point = new T.Vector3()
    const phase = new T.Vector3()
    return (count: number, stage: {pads: T.InstancedMesh, pools: T.Matrix4[]} | undefined, centres: number[], wave: T.Vector3) => {
      night.value = skyAccessLight.night
      mesh.count = count
      if (!stage || !night.value) {
        for (const source of sources) source.value.w = 0
        return
      }
      const {pads,pools} = stage
      const phases = pads.geometry.getAttribute('mossPhase')
      for (const [i,index] of centres.entries()) {
        pads.getMatrixAt(index,matrix)
        point.setFromMatrixPosition(matrix).add(pads.position)
        const level = (.56+.49*phase.fromBufferAttribute(phases,index).dot(wave))*pads.userData.fade
        sources[i].value.set(point.x,point.y+.47,point.z,level)
        if (!pools[i] || mesh.count >= mesh.instanceMatrix.count) continue
        matrix.copy(pools[i])
        point.setFromMatrixPosition(matrix).add(pads.position)
        const slot = mesh.count++, c = colours[i]
        mesh.setMatrixAt(slot,matrix.setPosition(point))
        colour.setXYZW(slot,c.x*.48,c.y*.48,c.z*.48,night.value*level*.26)
      }
      mesh.instanceMatrix.needsUpdate = colour.needsUpdate = true
    }
  }
  return { night, light, ground }
}
