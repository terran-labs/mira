/**
 * One skin over several bones (#1065).
 *
 * A part sculpted the plain way follows one joint, and two parts show an edge where they turn against each
 * other. A part sculpted over a `Hold` follows several: the hold is asked, for every point of the skin at rest,
 * how much of each bone that point belongs to. Ask the same hold for two parts that overlap, a neck and the
 * chest it grows from, and they move together where they meet, because a point belongs to the same bones
 * whichever part it was sculpted in.
 *
 * The animal's joints must stand in its rest pose, the one its shapes were modelled in, from the moment a part
 * is begun until it is finished. After that they are free to move.
 */
import * as THREE from 'three/webgpu'

/** Shares of one point, by bone. They need not add up to one until the end. */
export type Shares = Map<THREE.Object3D, number>

export interface Hold {
  /** The animal: every point and joint here is in its frame. */
  readonly root: THREE.Object3D
  /** Every bone it can give a share to, always in the same order. */
  readonly bones: readonly THREE.Object3D[]
  /** Divide `amount` of the point `p`, in the animal's frame at rest, among the bones. */
  weigh(p: THREE.Vector3, amount: number, shares: Shares): void
}

/**
 * Where a bone takes over from the one before it: a cut through the body, square to the way the strand runs
 * there. The cut need not pass through the joint. A shoulder turns about its own joint, but the skin over it
 * belongs to the back until well below that.
 */
export interface Link {
  bone: THREE.Object3D
  /** A point on the cut, and the way the strand runs through it. Any length. */
  at: THREE.Vector3
  way: THREE.Vector3
  /** The skin passes from one bone to the next over this far each side of the cut, metres. */
  soft: number
}

/** A part that follows one bone alone, without a bone of its own: a horn on a skull. */
export function fixed(root: THREE.Object3D, bone: THREE.Object3D): Hold {
  return { root, bones: [bone], weigh: (p, amount, shares) => { shares.set(bone, (shares.get(bone) ?? 0) + amount) } }
}

/**
 * Bones one after another, each taking over at its link's cut. `first` holds everything before the first cut:
 * a bone, or another hold, which is how a leg grows out of a back that bends.
 */
export function strand(root: THREE.Object3D, first: THREE.Object3D | Hold, links: readonly Link[]): Hold {
  const base = 'weigh' in first ? first : fixed(root, first)
  const cuts = links.map(({ bone, at, way, soft }) => ({ hold: fixed(root, bone), at, way: way.clone().normalize(), soft }))
  const from = new THREE.Vector3()
  return {
    root, bones: [...new Set([...base.bones, ...links.map(link => link.bone)])],
    weigh(p, amount, shares) {
      let hold = base
      for (const cut of cuts) {
        const past = THREE.MathUtils.smoothstep(from.subVectors(p, cut.at).dot(cut.way), -cut.soft, cut.soft)
        if (past < 1) hold.weigh(p, amount * (1 - past), shares)
        amount *= past
        if (!amount) return
        hold = cut.hold
      }
      hold.weigh(p, amount, shares)
    },
  }
}

/** A joint's place in its animal's frame as it stands now. The animal's own place and size are left out. */
export function restOf(node: THREE.Object3D, root: THREE.Object3D): THREE.Matrix4 {
  const rest = new THREE.Matrix4()
  for (let at: THREE.Object3D | null = node; at && at !== root; at = at.parent) {
    at.updateMatrix()
    rest.premultiply(at.matrix)
  }
  return rest
}

// Asked for every point of every skin and every hair (#1113), so the four largest are kept in place, without lists.
const largest = [0, 0, 0, 0], holder: (THREE.Object3D | undefined)[] = [undefined, undefined, undefined, undefined]
let held = 0

/** Keep a share if it is among the four largest so far. Of two equal ones the first stays ahead. Returns its place, or 4. */
function keep(share: number): number {
  let k = held
  while (k > 0 && share > largest[k - 1]) k--
  if (k === 4) return 4
  if (held < 4) held++
  for (let j = held - 1; j > k; j--) largest[j] = largest[j - 1]
  largest[k] = share
  return k
}

function hold(share: number, bone: THREE.Object3D): void {
  const k = keep(share)
  if (k === 4) return
  for (let j = held - 1; j > k; j--) holder[j] = holder[j - 1]
  holder[k] = bone
}

/** The four largest shares, made to add up to one: slots into `bones`, then weights. */
export function grip(shares: Shares, bones: readonly THREE.Object3D[], slots: number[], weights: number[]): void {
  held = 0
  shares.forEach(hold)
  let sum = 0
  for (let k = 0; k < held; k++) sum += largest[k]
  for (let k = 0; k < 4; k++) {
    slots.push(k < held ? bones.indexOf(holder[k]!) : 0)
    weights.push(k < held ? largest[k] / sum : 0)
  }
}

const mixedSlot = new Array<number>(12).fill(0), mixedShare = new Array<number>(12).fill(0), slotOf = [0, 0, 0, 0]

/**
 * Give vertices `start` to `start + count` the skin's own hold at a point inside one of its triangles, so a
 * hair moves with the skin it grows from. `by` is the point's place among the three corners.
 */
export function growFrom(slots: THREE.BufferAttribute, weights: THREE.BufferAttribute, corners: readonly number[],
  by: readonly number[], start: number, count: number): void {
  const slot = slots.array, weight = weights.array
  let bones = 0
  for (let c = 0; c < 3; c++) for (let k = 0; k < 4; k++) {
    const at = corners[c] * 4 + k, share = weight[at] * by[c]
    if (!share) continue
    let b = 0
    while (b < bones && mixedSlot[b] !== slot[at]) b++
    if (b === bones) { mixedSlot[bones] = slot[at]; mixedShare[bones++] = share } else mixedShare[b] += share
  }
  held = 0
  for (let b = 0; b < bones; b++) {
    const k = keep(mixedShare[b])
    if (k === 4) continue
    for (let j = held - 1; j > k; j--) slotOf[j] = slotOf[j - 1]
    slotOf[k] = mixedSlot[b]
  }
  let sum = 0
  for (let k = 0; k < held; k++) sum += largest[k]
  for (let i = start; i < start + count; i++) for (let k = 0; k < 4; k++) {
    slot[i * 4 + k] = k < held ? slotOf[k] : 0
    weight[i * 4 + k] = k < held ? largest[k] / sum : 0
  }
}

/**
 * Where the vertex shader puts vertex `i` of a mesh: its bones, its weights and its rest pose. `into` leads
 * from the world to the frame the answer is wanted in. The joints' places in the world must be up to date.
 */
export function skinPlacer(mesh: THREE.SkinnedMesh, into: THREE.Matrix4): (i: number, out: THREE.Vector3) => THREE.Vector3 {
  const { bones, boneInverses } = mesh.skeleton
  const matrices = bones.map((bone, b) => new THREE.Matrix4().multiplyMatrices(into, bone.matrixWorld).multiply(boneInverses[b]))
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes as Record<string, THREE.BufferAttribute>
  const at = new THREE.Vector3(), one = new THREE.Vector3()
  return (i, out) => {
    at.fromBufferAttribute(position, i)
    if (skinWeight.getX(i) === 1) return out.copy(at).applyMatrix4(matrices[skinIndex.getX(i)])
    out.set(0, 0, 0)
    for (let k = 0; k < 4; k++) {
      const weight = skinWeight.getComponent(i, k)
      if (weight) out.addScaledVector(one.copy(at).applyMatrix4(matrices[skinIndex.getComponent(i, k)]), weight)
    }
    return out
  }
}
