/**
 * Two shapes of one kind of Mars rock in one draw (#830).
 *
 * The two share an index and differ only in where each vertex goes, so one mesh carries both and
 * each rock picks its own. A rock takes the shape its nearest neighbour does not have, unless the
 * ground there would hide most of it: many rocks sit deep in a slope, where a thin crest that leans
 * the wrong way shows as a crack in the sand.
 *
 * WebGPU allows 8 vertex buffers and 16 vertex inputs to a draw, and motion vectors take five of
 * the inputs and one of the buffers. That is why the second normal is folded into two numbers
 * beside the two wear masks.
 */
import * as THREE from 'three/webgpu'
import { attribute, mix, normalLocal, positionGeometry, positionLocal, positionPrevious, referenceAttribute, select, vec3, vec4 } from 'three/tsl'
import { wrapDelta } from '../../../shared/wrap'
import type { MarsRock } from './marsRockLayout'
import type { MarsRockGround } from './marsRockSurface'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** The value of a look setting that mixes two shapes, and the two it mixes for each kind. */
export const MIXED = 4
const PAIRS = [[1, 2], [1, 3]] as const

/** The shapes a kind of rock shows for its look setting: 0 is the original. */
export const formsOf = (variant: 0 | 1, look: number): readonly [number, number] => look === MIXED ? PAIRS[variant] : [look, look]

const pose = new THREE.Matrix4(), turn = new THREE.Quaternion(), tilt = new THREE.Euler(), at = new THREE.Vector3(), size3 = new THREE.Vector3()

/** Square metres of a rock's stone that show above its ground, seen from the side and averaged round the compass. */
export function standingArea(g: THREE.BufferGeometry, r: MarsRock, o: MarsRockGround): number {
  const e = pose.compose(at.set(0, r.y, 0), turn.setFromEuler(tilt.set(r.pitch, r.yaw, r.roll, 'YXZ')), size3.set(r.sx, r.sy, r.sz)).elements
  const p = g.getAttribute('position').array, idx = g.index!.array
  const w = new Float64Array(p.length), up = new Uint8Array(p.length / 3)
  for (let i = 0; i < up.length; i++) {
    const k = i * 3, x = p[k], y = p[k + 1], z = p[k + 2]
    const wx = w[k] = e[0] * x + e[4] * y + e[8] * z, wy = w[k + 1] = e[1] * x + e[5] * y + e[9] * z + e[13], wz = w[k + 2] = e[2] * x + e[6] * y + e[10] * z
    up[i] = wy > o.y + o.gx * wx + o.gz * wz + o.bx * (wx * wx - wz * wz) + o.bz * 2 * wx * wz ? 1 : 0
  }
  let area = 0
  for (let i = 0; i < idx.length; i += 3) {
    const n = up[idx[i]] + up[idx[i + 1]] + up[idx[i + 2]]
    if (!n) continue
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3
    const ux = w[b] - w[a], uy = w[b + 1] - w[a + 1], uz = w[b + 2] - w[a + 2], vx = w[c] - w[a], vy = w[c + 1] - w[a + 1], vz = w[c + 2] - w[a + 2]
    area += Math.hypot(uy * vz - uz * vy, ux * vy - uy * vx) * n / 3
  }
  return area / (2 * Math.PI)
}

/** A shape gives way when it would show less than this share of what the other would. */
const HIDDEN = 0.8
/** Metres of radius below which nobody can tell: most rocks are small, and weighing one takes 20 microseconds. */
const WEIGHED = 1

/** For each rock, which of its kind's two `shapes` it takes on the ground it stands on. */
export function marsRockPicks(
  rocks: readonly MarsRock[], size: number, grounds: readonly MarsRockGround[], shapes: readonly (readonly [THREE.BufferGeometry, THREE.BufferGeometry])[],
): Uint8Array {
  const picks = new Uint8Array(rocks.length)
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i]
    let best = Infinity
    for (let j = 0; j < i; j++) {
      if (rocks[j].variant !== r.variant) continue
      const dx = wrapDelta(rocks[j].x, r.x, size), dz = wrapDelta(rocks[j].z, r.z, size), d = dx * dx + dz * dz
      if (d < best) { best = d; picks[i] = 1 - picks[j] }
    }
    if (r.radius < WEIGHED) continue
    const own = shapes[r.variant], other = 1 - picks[i]
    if (standingArea(own[picks[i]], r, grounds[i]) < standingArea(own[other], r, grounds[i]) * HIDDEN) picks[i] = other
  }
  return picks
}

/** `a` carrying `b` as its second shape. Both must come from the same builder: they share the index. */
export function pairForms(a: THREE.BufferGeometry, b: THREE.BufferGeometry): THREE.BufferGeometry {
  const count = a.getAttribute('position').count
  if (b.getAttribute('position').count !== count || b.index?.count !== a.index?.count) throw new Error('Mars rock shapes differ in layout')
  const wearA = a.getAttribute('marsWear'), wearB = b.getAttribute('marsWear'), n = b.getAttribute('normal')
  const wear = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) {
    // Octahedral: the normal on an octahedron, its lower half folded out to the corners.
    const x = n.getX(i), y = n.getY(i), z = n.getZ(i), l = Math.abs(x) + Math.abs(y) + Math.abs(z)
    const u = x / l, v = z / l, below = y < 0
    wear[i * 4] = wearA.getX(i)
    wear[i * 4 + 1] = wearB.getX(i)
    wear[i * 4 + 2] = below ? (1 - Math.abs(v)) * (u < 0 ? -1 : 1) : u
    wear[i * 4 + 3] = below ? (1 - Math.abs(u)) * (v < 0 ? -1 : 1) : v
  }
  const g = new THREE.BufferGeometry().setIndex(a.index)
  g.setAttribute('position', a.getAttribute('position'))
  g.setAttribute('normal', a.getAttribute('normal'))
  g.setAttribute('marsOther', b.getAttribute('position'))
  g.setAttribute('marsWear', new THREE.BufferAttribute(wear, 4))
  g.boundingSphere = a.boundingSphere
  return g
}

const pick = (): N => (attribute('marsBend', 'vec3') as N).z

/** How scoured the rock's own shape is at this point, 0 to about 1. */
export function pickedWear(): N {
  const w = attribute('marsWear', 'vec4') as N
  return mix(w.x, w.y, pick()).toVarying('vMarsRockWear')
}

/** Gives each instance its own shape, in the colour, motion and shadow passes. */
export function drawPickedForm(mat: THREE.MeshStandardNodeMaterial): void {
  const m = mat as N, other = attribute('marsOther', 'vec3') as N, wear = attribute('marsWear', 'vec4') as N
  // Shadows and the film mattes draw with a material of their own, after instancing, and take only this.
  const move = other.sub(positionGeometry).mul(pick())
  mat.positionNode = (positionLocal as N).add((referenceAttribute('instanceMatrix', 'mat4') as N).mul(vec4(move, 0)).xyz)
  // This material changes shape before three applies the instance matrix, which costs no input.
  m.setupPosition = function pickedPosition(this: N, builder: N) {
    const p = pick()
    ;(positionLocal as N).assign(mix(positionGeometry, other, p))
    if (builder.needsPreviousData()) (positionPrevious as N).addAssign(move)
    const up = wear.z.abs().add(wear.w.abs()).oneMinus().toVar(), fold = up.negate().max(0)
    const side = (v: N): N => v.sub(select(v.greaterThanEqual(0), fold, fold.negate()))
    ;(normalLocal as N).assign(mix(normalLocal, vec3(side(wear.z), up, side(wear.w)).normalize(), p))
    const stand = this.positionNode
    this.positionNode = null
    try { return THREE.MeshStandardNodeMaterial.prototype.setupPosition.call(this, builder) } finally { this.positionNode = stand }
  }
}
