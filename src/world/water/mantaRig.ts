/** One skeleton for a shoal. The disc spans two local units, with the mouth facing -Z.
 * Banking and the travelling wave both live on the bones. Only placement, heading
 * and uniform scale are left for the instance transform. */
import * as T from 'three/webgpu'
import { LateJob } from '../../core/sliced'
import { InstanceSkin } from '../creatures/instanceSkin'
import { joint } from '../creatures/worldFauna/sculpt'
import { grip } from '../creatures/worldFauna/skin'

const arms = [.17, .385, .61, .82]
const lobes = [.06, .55]
const whip = [.395, .741, 1.131]
const sides = [-1, 1]
const { sin, cos, PI } = Math
const { smoothstep, lerp } = T.MathUtils

function mantaRig() {
  const root = new T.Group()
  const body = joint(root, 'Disc')
  const wings = sides.map(side => {
    let parent = body
    return arms.map((r, i) => {
      parent = joint(parent, 'Wing ' + (i + 1), side * (r - (arms[i - 1] ?? 0)), 0, [-.16, .04, .08, .102][i])
      return parent
    })
  })
  const fins = sides.map(side => {
    const base = joint(body, 'Head fin', side * .125, 0, -.494)
    return [base, joint(base, 'Rolled tip', side * .008, 0, -.094)]
  })
  const tail = [joint(body, 'Tail', 0, 0, whip[0])]
  tail.push(joint(tail[0], 'Whip', 0, 0, whip[1] - whip[0]))
  tail.push(joint(tail[1], 'Thread', 0, 0, whip[2] - whip[1]))
  return { root, body, wings, fins, tail, bones: [body, ...wings.flat(), ...fins.flat(), ...tail] }
}

const spans = [.075, .142, .175, .204, .272, .393, .535, .663, .778, .88, .961, 1]
const ribs = [...spans.slice().reverse().map(x => -x), 0, ...spans]
const folds = [0, .285, .469, .714, .923, 1]
const thread = [0, .09, .17, .35, .56, .78, 1]
const vertices = ribs.length * 12 + 2 * folds.length * 6 + thread.length * 5

// Warm the final buffer layout even if the covered draw comes before the body.
function buffers() {
  const g = new T.InstancedBufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(vertices * 3), 3))
  g.setAttribute('normal', new T.BufferAttribute(new Float32Array(vertices * 3), 3))
  g.setAttribute('faunaPart', new T.BufferAttribute(new Float32Array(vertices * 4), 4))
  g.setAttribute('skinIndex', new T.BufferAttribute(new Uint16Array(vertices * 4), 4))
  g.setAttribute('skinWeight', new T.BufferAttribute(new Float32Array(vertices * 4), 4))
  // Four closed surfaces, each with two fewer pairs of triangles than vertices.
  g.setIndex(new T.BufferAttribute(new Uint16Array((vertices - 8) * 6), 1))
  g.instanceCount = 0
  return g
}

export class MantaRig {
  readonly geometry = buffers()
  private readonly rig = mantaRig()
  readonly skin: InstanceSkin
  readonly shapeJob = new LateJob(this.build())

  constructor(capacity: number) {
    this.skin = new InstanceSkin(this.rig.root, this.rig.bones, capacity)
  }

  pose(row: number, seconds: number, seed: number, bank: number): void {
    const { body, wings, fins, tail } = this.rig
    // Take the angles on the CPU. A float loses whole strokes at room-clock scale.
    const rate = 1.45 + ((seed * 7.13 + .17) % 1) * .5
    const beat = seconds * rate + seed * 2 * PI
    const open = .5 - .5 * cos(beat * .31 + seed * 13)
    body.position.y = .04 * sin(beat + 1.2)
    body.rotation.set(.027 * sin(beat + .2), 0, bank)
    for (let k = 0; k < 2; k++) {
      const sign = sides[k]
      // Each angle is a tangent along the fin. A child adds only the change in
      // tangent since its parent. The outer edge trails the leading edge.
      let last = 0, twist = 0
      for (let j = 0; j < arms.length; j++) {
        const t = (arms[j] + (arms[j + 1] ?? 1)) * .5
        const angle = sign * (.08 + (.065 + .965 * t) * sin(beat - 2.56 * t + .53)) - .19 * bank
        const next = .175 * t * cos(beat - 1.8 * t + .2)
        wings[k][j].rotation.set(next - twist, 0, angle - last, 'ZYX')
        last = angle
        twist = next
      }
      const [base, tip] = fins[k]
      base.rotation.set(.083 * sin(beat) - .097 * open, -sign * (.01 + .12 * open), sign * (.91 - .79 * open), 'YXZ')
      tip.rotation.set(.31 - .28 * open, sign * (.24 - .13 * open), sign * (.44 - .43 * open))
    }
    for (let k = 0; k < tail.length; k++) {
      const f = beat * .6 - .96 * k
      tail[k].rotation.set(.047 * sin(f), .124 * sin(f - .8), 0)
    }
    this.skin.write(row)
  }

  private *build() {
    const { body, bones, wings, fins, tail } = this.rig
    const g = this.geometry
    const slots: number[] = [], weights: number[] = []
    const shares = new Map<T.Object3D, number>()
    // Share each section across the joints on either side of it.
    function bend(x: number, starts: number[], chain: T.Group[]) {
      shares.clear()
      let left = 1
      for (let k = 0; k < starts.length; k++) {
        const t = starts[k], r = (starts[k + 1] ?? (2 * t - starts[k - 1])) - t
        const right = smoothstep(x, t - r * .56, t + r * .68)
        if (left > right) shares.set(k ? chain[k - 1] : body, left - right)
        left = right
      }
      if (left > 0) shares.set(chain[chain.length - 1], left)
    }
    let vertex = 0, offset = 0
    function put(x: number, y: number, z: number, span: number, chord: number, piece: number, face: number) {
      g.attributes.position.setXYZ(vertex, x, y, z)
      g.attributes.faunaPart.setXYZW(vertex++, span, chord, piece, face)
      grip(shares, bones, slots, weights)
    }
    function tube(rows: number[], count: number, section: (x: number, angle: number) => void, reverse = false) {
      function triangle(i: number, j: number, k: number) {
        g.index!.array[offset++] = i
        g.index!.array[offset++] = reverse ? k : j
        g.index!.array[offset++] = reverse ? j : k
      }
      for (let i = 0; i < rows.length; i++) {
        const base = vertex
        for (let j = 0; j < count; j++) section(rows[i], j * 2 * PI / count)
        if (i > 0) for (let j = 0; j < count; j++) {
          const p = base + j, q = base + (j + 1) % count
          triangle(p - count, q - count, p)
          triangle(q - count, q, p)
        }
        if (!i || i === rows.length - 1) for (let j = 1; j < count - 1; j++) {
          if (i === 0) triangle(base, base + j + 1, base + j)
          else triangle(base, base + j, base + j + 1)
        }
      }
    }
    const bump = (x: number, centre: number, width: number) => Math.exp(-(((x - centre) / width) ** 2))
    // A full section through the shoulder, narrowing to a thin trailing edge.
    // Positive face values belong to the back, negative to the belly, even in a bank.
    tube(ribs, 12, (x, t) => {
      const a = Math.abs(x), c = .5 - .5 * cos(t)
      const front = lerp(-.54 - .015 * bump(a, .115, .045), -.61 + .781 * a ** 1.57, smoothstep(a, .13, .28))
      const back = .466 - .263 * a - .086 * sin(a * PI)
      const thickness = .002 + .026 * (1 - a) ** .72 + .078 * bump(a, 0, .211)
      const mid = .008 + .031 * (1 - a) * sin(c * PI) + .017 * (1 - a) * cos(c * PI)
      const smile = (.019 * Math.min(1, (a / .154) ** 2) - .011) * (1 - smoothstep(a, .171, .282)) * (1 - smoothstep(c, 0, .185))
      const brow = .016 * bump(a, .178, .044) * bump(c, .028, .034) * smoothstep(sin(t), 0, .33)
      const y = mid + sin(t) * thickness * (1.12 - .77 * c) + smile + brow
      bend(a, arms, wings[x > 0 ? 1 : 0])
      put(x, y, lerp(front, back, c), x, c, 0, T.MathUtils.clamp(sin(t) * 1.65, -1, 1))
    })
    yield
    for (const side of sides) {
      tube(folds, 6, (r, t) => {
        const across = cos(t), taper = Math.sqrt(Math.max(.003, 1 - r ** 4))
        const x = side * (.116 + .013 * r) + across * .046 * taper
        const y = .022 - .045 * r + .019 * (1 - .55 * r) * sin(t) * taper + .014 * across ** 2 * r * taper * taper
        bend(r, lobes, fins[side > 0 ? 1 : 0])
        put(x, y, -.462 - .24 * r, x, r, 2, sin(t))
      }, true)
    }
    tube(thread, 5, (r, t) => {
      const z = .285 + 1.245 * r, width = .0027 + .016 * (1 - r) ** 2 + .012 * (1 - smoothstep(r, 0, .15))
      bend(z, whip, tail)
      put(width * cos(t), .003 + .006 * (1 - r) + width * sin(t) * .63, z, 0, r, 1, sin(t))
    })
    g.attributes.skinIndex.array.set(slots)
    g.attributes.skinWeight.array.set(weights)
    // Give both sides of the thin rim equal weight. Otherwise a large triangle
    // can turn the normal of its smaller neighbour inside out.
    const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3()
    const n = g.attributes.normal, pos = g.attributes.position
    for (let i = 0; i < offset; i += 3) {
      const x = g.index!.array[i], y = g.index!.array[i + 1], z = g.index!.array[i + 2]
      a.fromBufferAttribute(pos, x)
      b.fromBufferAttribute(pos, y).sub(a)
      c.fromBufferAttribute(pos, z).sub(a)
      b.cross(c).normalize()
      for (let k = i; k < i + 3; k++) {
        const j = g.index!.array[k]
        n.setXYZ(j, n.getX(j) + b.x, n.getY(j) + b.y, n.getZ(j) + b.z)
      }
    }
    g.normalizeNormals()
    n.needsUpdate = true
    g.index!.needsUpdate = true
    for (const name of ['position', 'faunaPart', 'skinIndex', 'skinWeight']) g.attributes[name].needsUpdate = true
  }

  dispose(): void {
    this.shapeJob.drop()
    this.skin.dispose()
  }
}
