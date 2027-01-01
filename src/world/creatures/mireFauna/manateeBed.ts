import { Bone, BufferAttribute, BufferGeometry, Matrix4, Vector3, type Group } from 'three/webgpu'
import type { FaunaBatch } from '../worldFauna/batch'
import type { Ground } from '../worldFauna/sculpt'
import { CIRCUIT } from './manateeRound'
import type { ManateePool } from './manateeSite'

// The rooted leaves run along the part of the round where the lips
// reach the bed. Four fixed joints share the closest and distant draws.
// Replanting moves those joints, never the vertices or a swimmer's bones.
const feeding = [71, 75, 79, 83]
export const BED_JOINTS = feeding.length
const { cos, sin, PI } = Math

export function grazingBed(top: Group, ground: Ground) {
  const bones = feeding.map(() => new Bone())
  top.add(...bones)
  const up = new Vector3(0, 1, 0), normal = new Vector3()
  function plant(home: ManateePool) {
    feeding.forEach((t, j) => {
      const a = t * 2 * PI / CIRCUIT
      const r = 7 + .35 * cos(2 * a)
      const x = r * cos(a) - 1.08 * sin(a), z = r * sin(a) + 1.08 * cos(a)
      const u = home.x + x, v = home.z + z
      normal.set(ground(u - .4, v) - ground(u + .4, v), .8, ground(u, v - .4) - ground(u, v + .4))
      bones[j].position.set(x, ground(u, v), z)
      bones[j].quaternion.setFromUnitVectors(up, normal.normalize())
    })
  }
  function* build(batch: FaunaBatch, mother: Group, far: Group, mobile: boolean) {
    const bend = { frame: new Matrix4(), bones, rests: bones.map(() => new Matrix4()) }
    const near = yield* leaves(mobile ? 24 : 42, mobile ? 1 : 2)
    const middle = yield* leaves(16, 1)
    batch.add(mother, false, [near, middle], { ...bend, root: mother })
    batch.add(far, false, [undefined, undefined, yield* leaves(8, 0)], { ...bend, root: far })
  }
  return { plant, build }
}

function* leaves(count: number, bends: number) {
  const position: number[] = [], colour: number[] = [], index: number[] = [], slots: number[] = [], weights: number[] = []
  for (let j = 0; j < BED_JOINTS; j++) {
    const heading = feeding[j] * 2 * PI / CIRCUIT
    for (let i = 0; i < count; i++) {
      const a = i * 2.39996 + j, d = .92 * ((i * .618 + .18) % 1)
      const along = d * cos(a), across = d * sin(a) * .64
      const x = across * cos(heading) - along * sin(heading), z = across * sin(heading) + along * cos(heading)
      const length = .29 + .09 * sin(a * 7) + .04 * cos(4 * x)
      const width = bends ? .028 + .011 * cos(9 * a) : .072
      function point(t: number, side: number) {
        const lean = t * t * length * .62, w = width * side * (1 - t * .42)
        position.push(x + lean * cos(a) + w * sin(a), -.051 + t * length, z + lean * sin(a) - w * cos(a))
        colour.push(.016 + .11 * t, .043 + .24 * t, .013 + .018 * t)
        slots.push(j, 0, 0, 0)
        weights.push(1, 0, 0, 0)
      }
      for (let row = 0; row <= bends; row++) {
        const n = position.length / 3
        point(row / (bends + 1), -1)
        point(row / (bends + 1), 1)
        if (row) index.push(n - 2, n - 1, n, n, n - 1, n + 1)
        if (row === bends) { point(1, 0); index.push(n, n + 1, n + 2) }
      }
    }
    yield
  }
  const g = new BufferGeometry()
  g.setIndex(index)
  g.setAttribute('position', new BufferAttribute(new Float32Array(position), 3))
  g.setAttribute('color', new BufferAttribute(new Float32Array(colour), 3))
  g.setAttribute('uv', new BufferAttribute(new Float32Array(position.length / 3 * 2), 2))
  g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(slots), 4))
  g.setAttribute('skinWeight', new BufferAttribute(new Float32Array(weights), 4))
  g.computeVertexNormals()
  return g
}
