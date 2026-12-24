import { MeshStandardNodeMaterial, SkinnedMesh, Vector3 } from 'three/webgpu'
import { dot, float, normalView, positionViewDirection, uniform, uv, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { nightVisNode } from '../../terrain/bioGlow'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { createRig, type Task } from './rig'
import { waftShape, type Bell, type Detail } from './shape'

export const AMBER = vec3(1, .465, .14)

/** One skeleton and two surfaces. Switching distance changes only the two
 * geometry references. A stand only needs its selected distance. */
export function createBody(seed: number, levels: readonly Detail[], bell: Bell, stand = false) {
  const rig = createRig(seed)
  const { root, skeleton } = rig
  root.name = 'Waft'
  const shapes = levels.map(detail => waftShape(rig, detail, bell))
  const dusk = uniform(0), pulse = uniform(0)
  const light = AMBER.mul(pulse).mul((stand ? dusk : nightVisNode).mul(.76).add(.028))
  const flesh = new MeshStandardNodeMaterial({ vertexColors: true, metalness: 0, roughness: .51 })
  const husk = new MeshStandardNodeMaterial({ vertexColors: true, transparent: true, depthWrite: false, roughness: .62 })
  flesh.name = 'Waft heart and sleeves'
  husk.name = 'Waft folded mantle'
  // The glint stays small. Thin tissue transmits more near the middle of
  // the bell and less where we look through it along the edge.
  flesh.emissiveNode = light.mul(uv().x)
  flesh.roughnessNode = uv().y.mul(.55)
  const rim = float(1).sub(dot(normalView, positionViewDirection).abs()).pow(2)
  husk.opacityNode = uv().y.add(rim.mul(.41)).min(.975)
  husk.emissiveNode = light.mul(uv().x)
  if (!stand) { applyCurve(flesh); applyCurve(husk) }
  const inner = new SkinnedMesh(shapes[0].inner, flesh)
  const mantle = new SkinnedMesh(shapes[0].mantle, husk)
  for (const mesh of [inner, mantle]) {
    mesh.name = mesh.material.name
    mesh.frustumCulled = false
    mesh.bind(skeleton)
    root.add(mesh)
  }
  registerAcrossWater(mantle, 'above')
  const task: Task = { cap: new Vector3(), tending: 0, look: 0, turn: 0 }

  function pose(seconds: number, level = 0, night = 0) {
    inner.geometry = shapes[level].inner
    mantle.geometry = shapes[level].mantle
    dusk.value = night
    pulse.value = rig.pose(seconds, task)
    return pulse.value
  }
  function dispose() {
    root.removeFromParent()
    unregisterAcrossWater(mantle)
    skeleton.dispose()
    for (const shape of shapes) { shape.inner.dispose(); shape.mantle.dispose() }
    flesh.dispose()
    husk.dispose()
  }
  return { root, rig, inner, mantle, light, task, pose, dispose }
}
