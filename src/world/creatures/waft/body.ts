import { MeshStandardNodeMaterial, SkinnedMesh, Vector3 } from 'three/webgpu'
import { attribute, dot, float, normalView, positionGeometry, positionViewDirection, sin, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { nightVisNode } from '../../terrain/bioGlow'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { createRig, type Task } from './rig'
import { waftShape, type Detail } from './shape'

export const AMBER = vec3(1, .465, .14)

/** One skeleton and two surfaces. Switching distance changes only the two
 * geometry references. A stand only needs its selected distance. */
export function createBody(seed: number, levels: readonly Detail[], stand = false) {
  const rig = createRig(seed)
  const { root, skeleton } = rig
  root.name = 'Waft'
  const shapes = levels.map(detail => waftShape(rig, detail))
  const dusk = uniform(0), pulse = uniform(0)
  const light = AMBER.mul(pulse).mul((stand ? dusk : nightVisNode).mul(.76).add(.028))
  const flesh = new MeshStandardNodeMaterial({ vertexColors: true, metalness: 0, roughness: .51 })
  const tissue = new MeshStandardNodeMaterial({ transparent: true, depthWrite: false, roughness: .62 })
  flesh.name = 'Waft eyes and hands'
  tissue.name = 'Waft folded mantle'
  // The glint stays small. Thin tissue transmits more near the middle of
  // the bell and less where we look through it along the edge.
  flesh.emissiveNode = light.mul(uv().x)
  flesh.roughnessNode = uv().y.mul(.55)
  const rim = float(1).sub(dot(normalView, positionViewDirection).abs()).pow(2)
  // Thin branching veins and flecks in rest space, so the pattern bows
  // and breathes with the tissue. No texture lookups.
  const p = positionGeometry
  const grain = sin(p.x.mul(47).add(sin(p.y.mul(9)))).mul(sin(p.z.mul(37).add(p.y.mul(4))))
  const vein = smoothstep(.82, .99, grain.abs())
  const fleck = smoothstep(.88, .99, grain.mul(sin(p.y.mul(36))))
  tissue.colorNode = attribute('color', 'vec3').mul(vein.mul(-.18).add(1)).add(fleck.mul(.25)).add(rim.mul(.055))
  tissue.opacityNode = uv().y.mul(rim.mul(.34).add(1)).min(.975)
  tissue.emissiveNode = light.mul(uv().x).mul(vein.mul(-.23).add(1)).add(light.mul(fleck).mul(.15))
  if (!stand) { applyCurve(flesh); applyCurve(tissue) }
  const inner = new SkinnedMesh(shapes[0].inner, flesh)
  const mantle = new SkinnedMesh(shapes[0].mantle, tissue)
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
    tissue.dispose()
  }
  return { root, rig, inner, mantle, light, task, pose, dispose }
}
