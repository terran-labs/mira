/**
 * How an animal is moved, read from what is drawn of it (#1065): a skin over bones, hard parts on joints, a shader that
 * bends it, or nothing at all. The sentence under its picture and the bones over its half clear body both come from here.
 * Nobody types what an animal is made of, so the page cannot say what is not so.
 *
 * The numbers follow what is on the stand: another level of detail, or the shapes a phone draws, may have fewer bones.
 */
import * as THREE from 'three/webgpu'
import { instanceSkinOf, type InstanceSkin } from '../../world/creatures/instanceSkin'
import type { Model } from './types'

/** A point goes with one bone alone from this share up, and no share under the second pulls it. */
const ALONE = .995, PULLS = .005
/** How far something turns or shifts against what it hangs from before it is a joint, radians and metres. */
const TURNS = 2 * Math.PI / 180, SHIFTS = .0005
/** One hard part begins where another ends if it is no further off than this share of the other's length. */
const MEETS = .35
/** A bone is drawn to the middle of the points this near its farthest one, as a share of its length: the farthest itself is on the hide. */
const ROUND_ITS_END = .25
/** A hard part whose joint lies further off than this share of the part's size is drawn from its own middle. */
const APART = .1

/** Drawn in one mesh with an animal and no part of it: what a ray throws up, a chipmunk eats and a fox has on its nose. */
const NOT_ITS_OWN = new Set(['Sand grains', 'Seed', 'snow'])

/** A point that goes with a bone, where it is in that bone's own frame. */
interface Held { bone: THREE.Object3D; at: THREE.Vector3 }
/** What one bone carries: how many points go with it more than with any other, their middle, their far end and the box they fill. */
interface Load { points: number; middle: THREE.Vector3; tip: THREE.Vector3; box: THREE.Box3; all: number[]; sheer: boolean }
/** One bone or joint as it is drawn: where it sits, what it hangs from, and its far end if nothing hangs from it. */
interface Piece { node: THREE.Object3D; seat?: Held; up?: Piece; tip?: Held }
type Line = (from: THREE.Vector3, to: THREE.Vector3) => void

const ORIGIN = new THREE.Vector3(), point = new THREE.Vector3(), from = new THREE.Vector3(), to = new THREE.Vector3()
const shown = (node: THREE.Object3D) => { for (let up: THREE.Object3D | null = node; up; up = up.parent) if (!up.visible) return false; return true }
/** Cloth: its points are written afresh as it moves, so it hangs from no bone and is no hard part. Rey's cape. */
const laidAnew = (mesh: THREE.Mesh) => (mesh.geometry.attributes.position as THREE.BufferAttribute).version > 1
/** A see-through sheet: a fin that stands on a tail is no part of where the tail ends. */
const sheer = (mesh: THREE.Mesh) => [mesh.material].flat().some(material => material.transparent)
const bent = (mesh: THREE.Mesh) => [mesh.material].flat().some(material => (material as THREE.NodeMaterial).positionNode)

export class Anatomy {
  private readonly joints = new Set<THREE.Object3D>()
  private readonly known = new WeakSet<THREE.Object3D>()
  private shapes = ''
  private pieces: Piece[] = []
  private readonly swimmers = new Map<InstanceSkin, (line: Line) => void>()
  private sentence = ''

  constructor(private readonly model: Model) {}

  /** The meshes of the animal itself that are drawn now. The ground and whoever stands with it are not among them. */
  drawn(): THREE.Mesh[] {
    // Empty distance batches stay visible for shader warmup.
    return this.meshes().filter(mesh => shown(mesh) && (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount !== 0)
  }

  /** How it moves, in a sentence. */
  get says(): string { this.read(); return this.sentence }

  /** Every bone as it lies now, from joint to joint, in the world. */
  bones(line: Line): void {
    this.read()
    for (const draw of this.swimmers.values()) draw(line)
    for (const piece of this.pieces) {
      seat(piece, from)
      if (piece.up) line(seat(piece.up, to), from)
      if (piece.tip) line(from, place(piece.tip, to))
    }
  }

  private meshes(): THREE.Mesh[] {
    const { model } = this, found: THREE.Mesh[] = []
    model.object.traverse(node => {
      if ((node as THREE.Mesh).isMesh && node.name !== 'Stand' && (!model.own || model.own(node))) found.push(node as THREE.Mesh)
    })
    return found
  }

  private read(): void {
    const drawn = this.drawn(), shapes = drawn.map(mesh => mesh.uuid + mesh.geometry.uuid).join()
    if (shapes === this.shapes) return
    if (carriers(drawn).some(node => !this.known.has(node))) this.watch()
    this.shapes = shapes
    this.model.object.updateMatrixWorld(true)
    this.assemble(drawn)
  }

  /** See which of all its nodes ever turn or shift, over everything it does. */
  private watch(): void {
    const first = new Map<THREE.Object3D, { turn: THREE.Quaternion; at: THREE.Vector3 }>()
    const look = () => {
      for (const carrier of carriers(this.meshes())) for (let node: THREE.Object3D | null = carrier; node && node !== this.model.object; node = node.parent) {
        const was = first.get(node)
        if (!was) { first.set(node, { turn: node.quaternion.clone(), at: node.position.clone() }); this.known.add(node) }
        else if (was.turn.angleTo(node.quaternion) > TURNS || was.at.distanceTo(node.position) > SHIFTS) this.joints.add(node)
      }
    }
    look()
    this.model.through?.(look)
  }

  /** The joint a hard part turns with: the nearest above it, itself included. */
  private jointOf(node: THREE.Object3D): THREE.Object3D {
    let up = node
    while (up !== this.model.object && !this.joints.has(up) && up.parent) up = up.parent
    return up
  }

  private assemble(drawn: THREE.Mesh[]): void {
    const loads = new Map<THREE.Object3D, Load>(), shared = new Map<THREE.Object3D, Map<THREE.Object3D, number>>()
    this.swimmers.clear()
    let instanced = 0
    for (const mesh of [...drawn].sort((a, b) => Number(sheer(a)) - Number(sheer(b)))) {
      const skin = instanceSkinOf(mesh)
      if (skin) {
        if (this.swimmers.has(skin)) continue
        this.swimmers.set(skin, swimmer(mesh, skin))
        instanced += skin.bones.length
      } else if ((mesh as THREE.SkinnedMesh).isSkinnedMesh || !bent(mesh) && !laidAnew(mesh)) weigh(mesh, loads, shared)
    }
    for (const load of loads.values()) comeIn(load)
    // A hard part that never moves against a bone of the skin belongs to that bone.
    const stiff = new Map([...shared.keys()].map(bone => [this.jointOf(bone), bone]))
    const parts = new Map<THREE.Object3D, { of: THREE.Object3D; load: Load }[]>([...shared.keys()].map(bone => [bone, []]))
    for (const [of, load] of loads) {
      const joint = this.jointOf(of), node = shared.has(of) ? of : stiff.get(joint) ?? joint
      parts.set(node, [...parts.get(node) ?? [], { of, load }])
    }
    const skin = shared.size + instanced, hard = parts.size - shared.size
    this.sentence = skin ? `How it moves: skin over ${count(skin, 'bone')}${hard ? `, and hard parts on ${count(hard, 'more joint')}` : ''}.`
      : drawn.some(bent) ? 'How it moves: the shader bends it, with no bones.'
        : hard > 1 ? `How it moves: hard parts on ${count(hard, 'joint')}.`
          : drawn.length ? 'How it moves: it does not. It is one hard part.' : ''

    const pieces = new Map<THREE.Object3D, Piece>([...parts.keys()].map(node => [node, { node }]))
    const over = (piece: Piece, above: Piece | undefined) => { while (above && above !== piece) above = above.up; return above === piece }
    for (const piece of pieces.values()) for (let node = piece.node.parent; node && !piece.up; node = node.parent) piece.up = pieces.get(node)
    const points = (piece: Piece) => parts.get(piece.node)!.reduce((sum, { load }) => sum + load.points, 0)
    const loose = [...pieces.values()].filter(piece => !piece.up).sort((a, b) => points(b) - points(a)), [trunk] = loose
    // The joint of a hard trunk is at the animal's feet, and so is a skin's that carries nothing round its own place.
    if (trunk && !(shared.has(trunk.node) && loads.get(trunk.node)?.box.containsPoint(ORIGIN))) trunk.seat = middle(parts.get(trunk.node)!)
    /** The far end of a piece, and how long that makes it. */
    const end = (piece: Piece) => {
      let long = 0, tip: Held | undefined
      seat(piece, from)
      for (const { of, load } of parts.get(piece.node)!) {
        const reach = place({ bone: of, at: load.tip }, to).distanceTo(from)
        if (reach > long) { long = reach; tip = { bone: of, at: load.tip } }
      }
      return { long, tip }
    }
    const ends = loose.filter(piece => piece !== trunk && !shared.has(piece.node)).map(piece => ({ piece, ...end(piece) }))
    for (const piece of loose) {
      // A leg that hangs from no bone of the back is joined to the bone it shares its skin with. A shin that hangs beside
      // its thigh, and not from it, is joined to the hard part that ends where it begins. All else is joined to the trunk.
      let near = Infinity
      seat(piece, from)
      if (shared.has(piece.node)) for (const [bone, points] of shared.get(piece.node)!) {
        const above = pieces.get(bone)!
        if (-points < near && !over(piece, above)) { near = -points; piece.up = above }
      } else if (piece !== trunk) for (const { piece: above, long, tip } of ends) {
        const gap = tip ? place(tip, to).distanceTo(from) : Infinity
        if (gap < Math.min(near, MEETS * long) && !over(piece, above)) { near = gap; piece.up = above }
      }
      if (!piece.up && !over(piece, trunk)) piece.up = trunk
    }
    // A tortoise's shell rises and falls on a joint that lies on the ground between its feet.
    for (const piece of pieces.values()) if (piece !== trunk && !shared.has(piece.node)) {
      const carried = parts.get(piece.node)!
      seat(piece, from)
      if (carried.every(({ of, load }) => !of.matrixWorld.determinant() || load.box.distanceToPoint(of.worldToLocal(to.copy(from))) > APART * load.box.getSize(point).length())) piece.seat = middle(carried)
    }
    const hung = new Set([...pieces.values()].map(piece => piece.up))
    for (const piece of pieces.values()) if (!hung.has(piece)) piece.tip = end(piece).tip
    this.pieces = [...pieces.values()]
  }
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`
const place = ({ bone, at }: Held, out: THREE.Vector3) => out.copy(at).applyMatrix4(bone.matrixWorld)
const seat = (piece: Piece, out: THREE.Vector3) => piece.seat ? place(piece.seat, out) : out.setFromMatrixPosition(piece.node.matrixWorld)

/** A staged batch has its own placement and skeleton. Keep it separate
 * from the animal beside it, even when both have a skin. At a leaf,
 * follow the weighted vertices near its end, just inside the hide. */
function swimmer(mesh: THREE.Mesh, skin: InstanceSkin): (line: Line) => void {
  const { bones, root, inverseBind } = skin
  const parent = bones.map(bone => {
    for (let up = bone.parent; up && up !== root; up = up.parent) {
      const slot = bones.indexOf(up)
      if (slot >= 0) return slot
    }
    return -1
  })
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes
  const carried: number[][] = bones.map(() => [])
  for (let i = 0; i < position.count; i++) {
    let most = 0
    for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, most)) most = k
    carried[skinIndex.getComponent(i, most)].push(i)
  }
  const ends = carried.map((indices, slot) => {
    if (parent.includes(slot)) return []
    const local = (i: number) => point.fromBufferAttribute(position, i).applyMatrix4(inverseBind[slot])
    const tip = new THREE.Vector3()
    for (const i of indices) if (local(i).lengthSq() > tip.lengthSq()) tip.copy(point)
    const near = endRegion(tip, indices.length, i => local(indices[i]))
    return indices.filter(i => near(local(i)))
  })
  const joints = bones.map(() => new THREE.Vector3()), frame = new THREE.Matrix4()
  return line => {
    for (const row of skin.rows()) {
      skin.frame(row, frame).premultiply(mesh.matrixWorld)
      for (let i = 0; i < bones.length; i++) skin.joint(row, i, joints[i]).applyMatrix4(frame)
      for (let i = 0; i < bones.length; i++) {
        if (parent[i] >= 0) line(joints[parent[i]], joints[i])
        if (!ends[i].length) continue
        to.set(0, 0, 0)
        for (const v of ends[i]) to.add(skin.place(row, mesh.geometry, v, point))
        line(joints[i], to.divideScalar(ends[i].length).applyMatrix4(frame))
      }
    }
  }
}

/** What each of these meshes hangs from: its bones, or itself. */
function carriers(meshes: readonly THREE.Mesh[]): THREE.Object3D[] {
  return [...new Set(meshes.flatMap(mesh => (mesh as THREE.SkinnedMesh).isSkinnedMesh ? (mesh as THREE.SkinnedMesh).skeleton.bones as THREE.Object3D[] : [mesh]))]
}

/** The middle of what several parts of one joint carry, held by the first of them. */
function middle(carried: readonly { of: THREE.Object3D; load: Load }[]): Held {
  // One hidden by shrinking it to nothing is nowhere, and cannot hold it.
  const there = carried.filter(({ of }) => of.matrixWorld.determinant()), at = new THREE.Vector3()
  if (!there.length) return { bone: carried[0].of, at }
  const bone = there[0].of
  let points = 0
  for (const { of, load } of there) { at.addScaledVector(point.copy(load.middle).applyMatrix4(of.matrixWorld), load.points); points += load.points }
  return { bone, at: bone.worldToLocal(at.divideScalar(points)) }
}

/** A broad jaw can have two equally distant corners. If the load
 * balances about a local plane and the other corner is there too,
 * include both neighbourhoods. Never pair opposite ends lengthwise. */
function endRegion(tip: THREE.Vector3, count: number, at: (index: number) => THREE.Vector3) {
  const reach = tip.length(), radius = (ROUND_ITS_END * reach) ** 2
  const tolerance = reach * 1e-5
  for (const axis of ['x', 'y', 'z'] as const) {
    const side = Math.abs(tip[axis])
    if (side <= ROUND_ITS_END * reach || side >= reach * Math.SQRT1_2) continue
    const other = tip.clone()
    other[axis] *= -1
    let sum = 0, paired = false
    for (let i = 0; i < count; i++) {
      const p = at(i)
      sum += p[axis]
      if (p.distanceToSquared(other) <= tolerance ** 2) paired = true
    }
    if (paired && Math.abs(sum) <= tolerance * count)
      return (p: THREE.Vector3) => p.distanceToSquared(tip) <= radius || p.distanceToSquared(other) <= radius
  }
  return (p: THREE.Vector3) => p.distanceToSquared(tip) <= radius
}

/** Bring a far end in from the hide to the middle of what lies round it, and let go of the points. */
function comeIn(load: Load): void {
  const { tip, all } = load, middle = new THREE.Vector3()
  const near = endRegion(tip, all.length / 3, i => point.fromArray(all, i * 3))
  let points = 0
  for (let i = 0; i < all.length; i += 3) if (near(point.fromArray(all, i))) { middle.add(point); points++ }
  tip.copy(middle.divideScalar(points))
  all.length = 0
}

/** Add what a mesh's points hang from: `loads` by the bone each goes with most, `shared` for every two bones that pull one point. */
function weigh(mesh: THREE.Mesh, loads: Map<THREE.Object3D, Load>, shared: Map<THREE.Object3D, Map<THREE.Object3D, number>>): void {
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes as Record<string, THREE.BufferAttribute>, thin = sheer(mesh)
  const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh ? mesh as THREE.SkinnedMesh : undefined
  const rests = skinned?.skeleton.boneInverses.map(inverse => new THREE.Matrix4().multiplyMatrices(inverse, skinned.bindMatrix))
  for (let i = 0; i < position.count; i++) {
    let bone: THREE.Object3D = mesh, slot = 0
    point.fromBufferAttribute(position, i)
    if (skinned) {
      let most = -1
      for (let k = 0; k < 4; k++) if (skinWeight.getComponent(i, k) > most) { most = skinWeight.getComponent(i, k); slot = skinIndex.getComponent(i, k) }
      bone = skinned.skeleton.bones[slot]
      if (most < ALONE) {
        const pull = [0, 1, 2, 3].filter(k => skinWeight.getComponent(i, k) > PULLS).map(k => skinned.skeleton.bones[skinIndex.getComponent(i, k)] as THREE.Object3D)
        for (const one of pull) {
          let others = shared.get(one)
          if (!others) shared.set(one, others = new Map())
          for (const other of pull) if (other !== one) others.set(other, (others.get(other) ?? 0) + 1)
        }
      }
      point.applyMatrix4(rests![slot])
    }
    if (NOT_ITS_OWN.has(bone.name)) continue
    let load = loads.get(bone)
    if (!load) loads.set(bone, load = { points: 0, middle: new THREE.Vector3(), tip: new THREE.Vector3(), box: new THREE.Box3(), all: [], sheer: thin })
    load.middle.multiplyScalar(load.points).add(point).divideScalar(++load.points)
    load.box.expandByPoint(point)
    if (thin && !load.sheer) continue
    if (point.lengthSq() > load.tip.lengthSq()) load.tip.copy(point)
    load.all.push(point.x, point.y, point.z)
  }
}
