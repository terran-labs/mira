import { MeshStandardNodeMaterial, SkinnedMesh, Vector3 } from 'three/webgpu'
import { atan, attribute, dot, float, normalView, positionGeometry, positionViewDirection, sin, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { lampsAsPainted } from '../../../vehicles/effects/lampDarkGround'
import { applyCurve } from '../../curve'
import { nightVisNode } from '../../terrain/bioGlow'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { createRig, type Task } from './rig'
import { waftShape, type Detail } from './shape'

export const AMBER = vec3(1, .465, .14)

/** One skeleton and two surfaces. Switching distance changes only the two
 * geometry references. A stand only needs its selected distance. */
export function createBody(seed: number, levels: readonly Detail[], stand = false,
  shared?: readonly ReturnType<typeof waftShape>[]) {
  const rig = createRig(seed)
  const { root, skeleton } = rig
  root.name = 'Waft'
  const shapes = shared ?? levels.map(detail => waftShape(rig, detail))
  const dusk = uniform(0), pulse = uniform(0)
  const light = AMBER.mul(pulse).mul((stand ? dusk : nightVisNode).mul(.76).add(.028))
  const flesh = new MeshStandardNodeMaterial({ vertexColors: true, metalness: 0, roughness: .51 })
  const tissue = new MeshStandardNodeMaterial({ transparent: true, depthWrite: false, roughness: .62 })
  flesh.name = 'Waft eyes and hands'
  tissue.name = 'Waft folded mantle'
  // Keep the pupils and the dark folds between petals out of the
  // headlight boost for roads. The wet glint and the inner light remain.
  lampsAsPainted(flesh)
  lampsAsPainted(tissue)
  // The glint stays small. Thin tissue transmits more near the middle of
  // the bell and less where we look through it along the edge.
  flesh.emissiveNode = light.mul(uv().x)
  flesh.roughnessNode = uv().y.mul(.55)
  const rim = float(1).sub(dot(normalView, positionViewDirection).abs()).pow(2)
  // Follow the folds in bind space. Integer frequencies meet at the back
  // seam. Fade the ribs before they become smaller than a pixel.
  const p = positionGeometry
  const angle = atan(p.x.add(p.y.mul(p.y).mul(.023)), p.z.add(.00001))
  const path = angle.mul(7).add(sin(angle.mul(3).add(p.y.mul(3))).mul(.36)).sub(p.y.mul(.39))
  const fibre = path.mul(6).add(sin(path.mul(2).sub(p.y.mul(5))).mul(.75))
  const clarity = smoothstep(.65, 2.6, fibre.fwidth()).oneMinus()
  const rib = smoothstep(.37, .99, sin(fibre)).mul(clarity)
  // A faint midrib follows each of the four petals down from the
  // gathered crown, curving between the finer parallel fibres.
  const stem = angle.mul(4).sub(1.31).add(sin(p.y.mul(4).add(angle)).mul(.27))
  const vein = smoothstep(.978, 1, sin(stem)).mul(smoothstep(.05, .36, p.y))
    .mul(smoothstep(.08, .4, stem.fwidth()).oneMinus())
  const edge = smoothstep(.59, .76, p.xz.length()).mul(smoothstep(.1, .3, p.y).oneMinus())
  const down = edge.mul(rim).mul(sin(fibre.mul(3)).mul(clarity).mul(.23).add(.77))
  const grain = sin(p.y.mul(64).add(sin(angle.mul(19)).mul(3)))
  const pore = smoothstep(.9, .998, grain.mul(sin(fibre.mul(1.5)))).mul(clarity)
    .mul(smoothstep(1.25, 2.4, uv().x))
  const damp = smoothstep(-.25, .9, sin(path.add(p.y.mul(6)))).mul(edge.oneMinus())
  const tone = attribute('color', 'vec3').mul(rib.mul(-.24).add(vein.mul(.19)).add(1))
  tissue.colorNode = tone.add(vec3(1, .88, .54).mul(down.mul(.22).add(pore.mul(.18)))).add(rim.mul(.04))
  tissue.roughnessNode = damp.mul(-.29).add(.69).add(rib.mul(.08)).add(down.mul(.12))
  tissue.opacityNode = uv().y.mul(rim.mul(.28).add(1)).sub(down.mul(.12)).min(.975)
  tissue.emissiveNode = light.mul(uv().x.mul(rib.mul(-.115).add(1)).add(pore.mul(.58)).add(down.mul(.15)))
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

  function setLevel(level: number) {
    root.userData.level = level
    inner.geometry = shapes[level].inner
    mantle.geometry = shapes[level].mantle
  }
  function pose(seconds: number, level = 0, night = 0) {
    setLevel(level)
    dusk.value = night
    pulse.value = rig.pose(seconds, task)
    return pulse.value
  }
  function dispose() {
    root.removeFromParent()
    unregisterAcrossWater(mantle)
    skeleton.dispose()
    if (!shared) for (const shape of shapes) { shape.inner.dispose(); shape.mantle.dispose() }
    flesh.dispose()
    tissue.dispose()
  }
  return { root, rig, inner, mantle, shapes, light, task, pose, setLevel, dispose }
}
