import { Color, Group, MathUtils, Mesh, MeshStandardNodeMaterial, Vector3 } from 'three/webgpu'
import { positionWorld, smoothstep, uniform } from 'three/tsl'
import { solidGeometry } from '../../terrain/BenthicReef'
import { buildGrottoShroom } from '../../terrain/grottoShapes'
import { createBody } from './body'
import type { Bell, Detail } from './shape'

const moments = [
  { id: 'rest', label: 'Resting', at: 1, lasts: 4 },
  { id: 'tend', label: 'Brushing the cap', at: 8, lasts: 9 },
  { id: 'notice', label: 'Looking up', at: 21, lasts: 4 },
] as const

/** The laboratory supplies the floor, Rey for scale and the time in seconds.
 * Only the single mushroom belongs to this stand. The field uses its own. */
export function createWaftStudy(seed: number, detail: Detail, bell: Bell = 'husk') {
  const root = new Group()
  const gardener = createBody(seed, [detail], bell, true)
  const shape = buildGrottoShroom(0, 1, seed, 2)
  const scale = .42
  let top = 0
  const color = new Color()
  for (let i = 0; i < shape.position.length / 3; i++) {
    if (shape.position[i * 3 + 1] > shape.position[top * 3 + 1]) top = i
    const zone = shape.bio[i * 4]
    color.setHex(zone < 1 ? 0x997a5b : zone < 2.5 ? 0xe2b277 : zone < 3.5 ? 0xe3c293 : 0x9f5041)
    color.multiplyScalar(shape.color[i * 3] * (.96 + .04 * Math.sin(zone * 14)))
    color.toArray(shape.color, i * 3)
  }
  const cap = new Vector3().fromArray(shape.position, 3 * top).multiplyScalar(scale)
  const material = new MeshStandardNodeMaterial({ vertexColors: true, roughness: .63 })
  const mushroom = new Mesh(solidGeometry(shape), material)
  mushroom.name = 'Mushroom'
  mushroom.scale.setScalar(scale)
  mushroom.position.set(-cap.x, 0, .86 - cap.z)
  cap.add(mushroom.position)
  const source = uniform(new Vector3())
  const d = positionWorld.sub(source)
  material.emissiveNode = gardener.light.mul(smoothstep(.2, 6, d.dot(d)).oneMinus()).mul(.46)
  root.add(mushroom, gardener.root)

  function update(seconds: number, visitor?: Vector3, night = 0) {
    const t = MathUtils.euclideanModulo(seconds, 28)
    const work = MathUtils.smoothstep(t, 4, 9) * (1 - MathUtils.smoothstep(t, 17, 21))
    const watch = MathUtils.smoothstep(t, 18, 21) * (1 - MathUtils.smoothstep(t, 24, 27))
    const { task, root: body } = gardener
    body.position.set(.1 * Math.sin(t * Math.PI / 14), cap.y + 1.84 - .58 * work + .036 * Math.sin(seconds * .94), 0)
    const toward = visitor ? Math.atan2(visitor.x - body.position.x, visitor.z) : .51
    task.tending = work
    task.look = toward * watch + .085 * Math.sin(seconds * .72)
    task.turn = 1.3
    task.cap.subVectors(cap, body.position)
    gardener.pose(seconds, 0, night)
    source.value.copy(body.position).applyMatrix4(root.matrixWorld)
  }
  function dispose() {
    gardener.dispose()
    material.dispose()
    mushroom.geometry.dispose()
    root.removeFromParent()
    root.clear()
  }
  update(0)
  return { root, update, moments, dispose }
}
