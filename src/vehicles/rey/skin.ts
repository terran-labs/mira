import * as T from 'three/webgpu'
import type { ReySkeleton } from './skeleton'
import type { SculptLevel, Surface } from './sculptForms'
import type { Section } from './sculptGeometry'

const { smoothstep } = T.MathUtils
type Weights = [T.Bone, number][]

/** The material seams use duplicate rings with identical positions and weights.
 * The under-suit itself branches at the groin and both armpits. No end caps
 * inside the joints, even in the silhouette mesh. */
export function suit(r: ReySkeleton, level: SculptLevel, chest: readonly Section[]) {
  const near = level === 0, far = level === 2
  const n = near ? 24 : far ? 8 : 12
  const limb = n / 2
  const positions: number[] = [], indices: number[] = [], surfaces: Surface[] = []
  const weights: Weights[] = []
  const vertex = (x: number, y: number, z: number, w: Weights, s: Surface) => {
    positions.push(x, y, z)
    surfaces.push(s)
    weights.push(w)
    return weights.length - 1
  }
  const ring = (count: number, add: (c: number, s: number, i: number) => number) =>
    Array.from({ length: count }, (_, i) => add(Math.cos(i * 2 * Math.PI / count), Math.sin(i * 2 * Math.PI / count), i))
  // Zip loops with different sample counts. Each edge belongs to exactly one triangle per side.
  function join(a: number[], b: number[], omit = 0) {
    let i = 0, j = 0
    while (i < a.length || j < b.length) {
      const k = i % a.length, l = j % b.length
      const skip = omit && Math.abs((k + .5) % (n / 2) - n / 4) > n / 4 - omit
      const lower = (i + 1) * b.length, upper = (j + 1) * a.length
      if (lower <= upper) {
        if (!skip) indices.push(a[k], b[l], a[(i + 1) % a.length])
        i++
      }
      if (upper <= lower) {
        if (!skip) indices.push(b[l], b[(j + 1) % b.length], a[i % a.length])
        j++
      }
    }
  }
  // Coordinates relative to the waist. The bottom loop splits into two half
  // ellipses sharing the same short inseam from front to back.
  const seat = ring(n, (c, s) => vertex(.184 * c, -.104, .113 * s, [[r.pelvis, 1]], 'suit'))
  const seam = vertex(0, -.188, 0, [[r.pelvis, .68], [r.leftLeg.hip, .16], [r.rightLeg.hip, .16]], 'suit')
  let prev = seat
  const rows: Section[] = [[-.05, .184, .122], [.002, .155, .106], chest[2], chest[3], chest[4],
    [.312, .201, .145, .006], chest[5], chest[6], chest[7], [.472, .103, .088, .005],
    [.501, .076, .074, .006]]
  let lower: number[] = [], bottom: number[] = [], upper: number[] = [], top: number[] = []
  const hole = near ? 2 : 1
  for (const [row, [y, rx, rz, z = 0]] of rows.entries()) {
    if ((!near && [6, 7, 9].includes(row)) || (far && [0, 2, 4].includes(row))) continue
    const next = ring(n, (c, s) => {
      const side = c < 0 ? r.leftArm : r.rightArm
      const cap = smoothstep(Math.abs(c), .72, 1) * smoothstep(y, .26, .38) * (1 - smoothstep(y, .41, .48))
      const w = spineWeights(r, y)
      if (cap) {
        for (const pair of w) pair[1] *= 1 - .68 * cap
        w.push([side.clavicle, .48 * cap], [side.shoulder, .20 * cap])
      }
      return vertex(rx * c, y, z + rz * s, w, y < 0 || far ? 'suit' : 'shell')
    })
    if (row === 5) bottom = next
    if (row === 6) lower = next
    if (row === 7) upper = next
    if (row === 8) top = next
    join(prev, next, row > 5 && row <= 8 ? hole : 0)
    prev = next
  }
  for (const side of [-1, 1]) {
    const left = side < 0
    const leg = left ? r.leftLeg : r.rightLeg
    const arm = left ? r.leftArm : r.rightArm
    const at = (loop: number[], j: number) => loop[((left ? n / 2 : 0) + j + n) % n]
    const hipLoop = Array.from({ length: limb + 1 }, (_, i) => at(seat, i - Math.floor(n / 4)))
    hipLoop.push(seam)
    // Start at the outer thigh, as on each ring of the leg.
    hipLoop.push(...hipLoop.splice(0, Math.floor(n / 4)))
    const legRows: Section[] = [[-.601, .051, .051, .010], [-.555, .056, .058, .012],
      [-.461, .061, .062, .003], [-.414, .057, .058, -.003], [-.38, .057, .059, -.006],
      [-.35, .057, .058, -.007], [-.325, .057, .058, -.008], [-.215, .072, .071, -.011],
      [-.119, .082, .08, -.006], [-.064, .085, .081], [-.028, .084, .079]]
    let legLoop: number[] = []
    for (const [i, [y, rx, rz, z = 0]] of legRows.entries()) {
      if (!near && !(far ? [0, 4, 8] : [0, 2, 4, 6, 8, 10]).includes(i)) continue
      const w = limbWeights(y, leg.knee, leg.hip, r.pelvis, -.38, .069)
      const next = ring(limb, (c, s) => vertex(side * (.115 + rx * c), y - .13, side * rz * s + z, w,
        far || i <= 4 ? 'suit' : 'shell'))
      if (i) join(legLoop, next)
      legLoop = next
    }
    join(legLoop, hipLoop)
    // Around each opening, start at the high point of the deltoid, continue
    // toward the back on the right and toward the front on the left.
    const socket = [at(top, 0)]
    for (let j = 1; j <= hole; j++) socket.push(at(top, j))
    if (near) socket.push(at(upper, hole), at(lower, hole))
    for (let j = hole; j >= -hole; j--) socket.push(at(bottom, j))
    if (near) socket.push(at(lower, -hole), at(upper, -hole))
    for (let j = 1 - hole; j < 0; j++) socket.push(at(top, j))
    const sleeve: Section[] = [[-.558, .021, .017, -.005], [-.54, .041, .024, -.003],
      [-.52, .044, .026, -.003], [-.496, .033, .027], [-.48, .034, .031], [-.413, .039, .04],
      [-.339, .046, .045, -.004], [-.297, .044, .044], [-.277, .043, .043], [-.26, .042, .043],
      [-.241, .041, .042], [-.22, .041, .042], [-.198, .041, .043, -.004],
      [-.103, .054, .052, -.004], [-.065, .063, .064], [-.032, .066, .067], [-.006, .065, .066],
      [.008, .056, .059], [.016, .046, .050]]
    let sleeveLoop: number[] = []
    for (const [i, [y, rx, rz, z = 0]] of sleeve.entries()) {
      if (!near && !(far ? [0, 3, 5, 9, 14] : [0, 2, 4, 6, 9, 12, 14, 16, 18]).includes(i)) continue
      const w: Weights = y < -.41 ? pair(arm.wrist, arm.elbow, smoothstep(y, -.527, -.452))
        : limbWeights(y, arm.elbow, arm.shoulder, arm.clavicle, -.26, .05)
      const next = ring(limb, (c, s) => {
        const slope = smoothstep(y, -.08, .01)
        const round = smoothstep(y, -.021, .016)
        return vertex(side * (.23 + rx * c - round * .026), y + .38 + slope * c * .044,
          side * rz * s + z + .005, w, i < 3 ? 'skin' : far ? 'suit' : 'shell')
      })
      if (i) join(sleeveLoop, next)
      else for (let j = 1; j < limb - 1; j++) indices.push(next[0], next[j], next[j + 1])
      sleeveLoop = next
    }
    join(sleeveLoop, socket)
  }
  // Split only the finish boundary. Never interpolate unrelated showroom IDs.
  const twins = new Map<number, number>()
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]]
    // Give both triangles of each panel the same finish. Majority voting
    // creates a sawtooth along every diagonal across a material change.
    const surface = surfaces[a] === 'skin' || surfaces[b] === 'skin' || surfaces[c] === 'skin' ? 'skin'
      : surfaces[a] === 'suit' || surfaces[b] === 'suit' || surfaces[c] === 'suit' ? 'suit' : 'shell'
    for (let j = i; j < i + 3; j++) {
      const k = indices[j]
      if (surfaces[k] === surface) continue
      if (!twins.has(k)) twins.set(k, vertex(positions[3*k], positions[3*k+1], positions[3*k+2], weights[k], surface))
      indices[j] = twins.get(k)!
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(weights.length * 2), 2))
  g.setIndex(indices)
  g.computeVertexNormals()
  g.userData.reySuit = true
  return { g, weights, surfaces }
}

function pair(a: T.Bone, b: T.Bone, t: number): Weights {
  return t > .5 ? [[b, t], [a, 1 - t]] : [[a, 1 - t], [b, t]]
}

export function spineWeights(r: ReySkeleton, y: number): Weights {
  if (y < .073) return pair(r.pelvis, r.torso, smoothstep(y, -.046, .073))
  if (y < .216) return pair(r.torso, r.back, smoothstep(y, .073, .216))
  if (y < .38) return pair(r.back, r.chest, smoothstep(y, .216, .365))
  return pair(r.chest, r.neck, smoothstep(y, .446, .53))
}

export function limbWeights(y: number, end: T.Bone, root: T.Bone, parent: T.Bone, hinge: number, radius: number) {
  return y < hinge / 2 ? pair(end, root, smoothstep(y, hinge - radius, hinge + radius))
    : pair(root, parent, smoothstep(y, -radius, radius))
}

export function faceWeights(r: ReySkeleton, y: number, z: number): Weights {
  if (y < .01) return spineWeights(r, y + .52)
  if (y < .05) return pair(r.neck, r.nape, smoothstep(y, .01, .05))
  if (y < .115) return pair(r.nape, r.head, smoothstep(y, .05, .115))
  const jaw = smoothstep(-z, .01, .145) * (1 - smoothstep(y, .154, .19))
  return pair(r.head, r.jaw, jaw)
}
