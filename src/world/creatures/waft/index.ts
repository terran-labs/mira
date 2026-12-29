import { Color, Group, MathUtils, Mesh, MeshStandardNodeMaterial, Vector3 } from 'three/webgpu'
import { positionWorld, smoothstep, uniform } from 'three/tsl'
import { solidGeometry } from '../../terrain/BenthicReef'
import { buildGrottoShroom } from '../../terrain/grottoShapes'
import { createBody } from './body'
import { workingCap } from './cap'
import { REST_HEIGHT, WORK_HEIGHT } from './rig'
import type { Detail } from './shape'

const moments = [
  { id: 'rest', label: 'Resting', at: 1, lasts: 4 },
  { id: 'tend', label: 'Brushing the cap', at: 8, lasts: 9 },
  { id: 'listen', label: 'Listening to a drip', at: 18, lasts: 3 },
  { id: 'notice', label: 'Looking up', at: 21, lasts: 4 },
] as const

/** The laboratory supplies the floor, Rey for scale and the time in seconds.
 * Only the single mushroom belongs to this stand. The field uses its own. */
export function createWaftStudy(seed: number, detail: Detail) {
  const root = new Group()
  const gardener = createBody(seed, [detail], true)
  const shape = buildGrottoShroom(0, 1, seed, 2)
  const scale = .42
  const { summit: cap, grid } = workingCap(shape, scale, scale)
  gardener.task.dome = grid
  const color = new Color()
  for (let i = 0; i < shape.position.length / 3; i++) {
    const zone = shape.bio[i * 4]
    color.setHex(zone < 1 ? 0x997a5b : zone < 2.5 ? 0xe2b277 : zone < 3.5 ? 0xe3c293 : 0x9f5041)
    color.multiplyScalar(shape.color[i * 3] * (.96 + .04 * Math.sin(zone * 14)))
    color.toArray(shape.color, i * 3)
  }
  const material = new MeshStandardNodeMaterial({ vertexColors: true, roughness: .63 })
  const mushroom = new Mesh(solidGeometry(shape), material)
  mushroom.name = 'Mushroom'
  mushroom.scale.setScalar(scale)
  mushroom.position.set(-cap.x, 0, .71 - cap.z)
  cap.add(mushroom.position)
  const source = uniform(new Vector3())
  const d = positionWorld.sub(source)
  material.emissiveNode = gardener.light.mul(smoothstep(.25, 3.75, d.dot(d)).oneMinus()).mul(.9)
  root.add(mushroom, gardener.root)

  function update(seconds: number, visitor?: Vector3, night = 0) {
    const t = MathUtils.euclideanModulo(seconds, 28)
    const work = MathUtils.smoothstep(t, 4, 9) * (1 - MathUtils.smoothstep(t, 17, 21))
    const watch = MathUtils.smoothstep(t, 18, 21) * (1 - MathUtils.smoothstep(t, 24, 27))
    const { task, root: body } = gardener
    body.position.set(.1 * Math.sin(t * Math.PI / 14), cap.y + MathUtils.lerp(REST_HEIGHT, WORK_HEIGHT, work) + .036 * Math.sin(seconds * .94), 0)
    const toward = visitor ? Math.atan2(visitor.x - body.position.x, visitor.z) : .51
    task.descent = t - 4
    task.duration = 5
    task.dripAge = t - 17
    task.dripSide = 1 - watch
    task.tending = work
    // Past either shoulder, give back half a degree of the glance per degree
    // of travel. Both sides reach zero at 150°, before the bearing wraps (#1148).
    const limit = Math.max(0, (5 * Math.PI / 6 - Math.abs(toward)) / 2)
    task.look = MathUtils.clamp(toward * watch, -limit, limit) + .085 * Math.sin(seconds * .72)
    // Lift the eyes and hood together when the visitor is above the stand.
    const elevation = visitor ? Math.atan2(visitor.y - body.position.y, Math.hypot(visitor.x, visitor.z)) : .45
    task.lookUp = watch * MathUtils.smoothstep(elevation, -.2, .5)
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
