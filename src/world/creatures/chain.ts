/**
 * A run of joints that bends as one (#1065): a neck, a tail, an arm.
 *
 * Each joint hangs from the one before it and is unturned at rest, so its rotation is how far it is bent. A
 * wanted turn is spread over all of them, which is what makes a curve; then `reach` turns every joint a little
 * further until the tip is where it has to be. No joint bends past its limit. A spread starts from nothing every
 * time, so a pose depends on what was asked this frame and never on the frame before.
 */
import * as THREE from 'three/webgpu'

const lever = new THREE.Vector3(), axis = new THREE.Vector3(), error = new THREE.Vector3(), way = new THREE.Vector3()
const turned = new THREE.Quaternion(), above = new THREE.Quaternion(), angles = new THREE.Euler(), square = new THREE.Matrix3()
/** How much a run holds back from a turn that would gain it little, against the size of its own levers. */
const DAMP = .002

/** Bend a joint no further than `limit` from its rest, radians. */
export function limitTurn(turn: THREE.Quaternion, limit: number): THREE.Quaternion {
  if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w)
  const half = Math.sqrt(turn.x * turn.x + turn.y * turn.y + turn.z * turn.z), most = Math.sin(limit / 2)
  if (half <= most || limit >= Math.PI) return turn
  const k = most / half
  return turn.set(turn.x * k, turn.y * k, turn.z * k, Math.cos(limit / 2))
}

export class Chain {
  /** Where the tip is and how the last joint is turned, in the frame the first joint hangs in. */
  readonly end = new THREE.Vector3()
  readonly turn = new THREE.Quaternion()
  private readonly places: THREE.Vector3[]
  private readonly turns: THREE.Quaternion[]
  /** How freely each joint turns the way this pass wants, 1 to 0. One that nears its limit leaves it to the others. */
  private readonly free: number[]

  /**
   * `joints` from the root of the run to its last bone, and `tip`, whatever hangs from that bone at the far
   * end. `limits`: how far each joint may bend, radians. `shares`: how much of a wanted turn each takes, which
   * should add up to one.
   */
  constructor(readonly joints: readonly THREE.Object3D[], private readonly tip: THREE.Object3D,
    private readonly limits: readonly number[], private readonly shares: readonly number[]) {
    this.places = joints.map(() => new THREE.Vector3())
    this.turns = joints.map(() => new THREE.Quaternion())
    this.free = joints.map(() => 1)
    this.settle()
  }

  /** Spread a turn over the run: left, up and over, radians. */
  spread(yaw: number, pitch: number, roll = 0): this {
    this.joints.forEach((joint, i) => {
      const share = this.shares[i]
      limitTurn(joint.quaternion.setFromEuler(angles.set(roll * share, yaw * share, pitch * share, 'YZX')), this.limits[i])
    })
    return this.settle()
  }

  /**
   * A turn that runs down the run instead of arriving everywhere at once: each joint takes its share of the
   * turn as it was `lag` seconds before the joint above it. `at` gives the whole turn at a moment, so what
   * follows is a function of the clock like everything else.
   */
  trail(t: number, lag: number, at: (t: number, out: THREE.Euler) => void): this {
    this.joints.forEach((joint, i) => {
      at(t - i * lag, angles.set(0, 0, 0, 'YZX'))
      const share = this.shares[i]
      angles.set(angles.x * share, angles.y * share, angles.z * share, 'YZX')
      limitTurn(joint.quaternion.setFromEuler(angles), this.limits[i])
    })
    return this.settle()
  }

  /**
   * Bring the tip to `goal`, in the frame the first joint hangs in, by turning every joint a little. Given
   * `along`, only the distance that way is closed: a mouth finds the height of the grass and may land where it
   * likes on it. Returns how far off it still is, metres, when limits or length stop it short.
   */
  reach(goal: THREE.Vector3, along?: THREE.Vector3, tries = 16): number {
    if (along) way.copy(along).normalize()
    for (let n = 0; ; n++) {
      error.subVectors(goal, this.end)
      const short = along ? way.dot(error) : error.length(), off = Math.abs(short)
      if (n === tries || off < 1e-4) return off
      // The least turning, shared over every joint, that moves the tip by the error. Damped, so a straight run
      // asked to shorten bends gently and does not thrash.
      if (along) error.copy(way).multiplyScalar(short)
      let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0, all = 0, bow = 0
      for (let i = 0; i < this.joints.length; i++) {
        const { x, y, z } = lever.subVectors(this.end, this.places[i])
        const free = this.free[i] = this.room(i)
        // A run stretched towards a goal it cannot touch gains nothing by turning: past straight, the tip comes
        // back. Without this it swings from side to side of straight and stops wherever the last swing left it.
        bow += free * Math.max(0, lever.dot(error))
        xx += free * (y * y + z * z); yy += free * (x * x + z * z); zz += free * (x * x + y * y)
        xy -= free * x * y; xz -= free * x * z; yz -= free * y * z
        all += free * (x * x + y * y + z * z)
      }
      if (all < 1e-10) return off
      const damp = DAMP * all + bow
      if (along) {
        const gain = xx * way.x * way.x + yy * way.y * way.y + zz * way.z * way.z + 2 * (xy * way.x * way.y + xz * way.x * way.z + yz * way.y * way.z)
        error.multiplyScalar(1 / (gain + damp))
      } else {
        error.applyMatrix3(square.set(xx + damp, xy, xz, xy, yy + damp, yz, xz, yz, zz + damp).invert())
      }
      above.identity()
      for (let i = 0; i < this.joints.length; i++) {
        const angle = axis.crossVectors(lever.subVectors(this.end, this.places[i]), error).length()
        // The turn is known in the run's own frame, and the joint wants it in the frame of the joint above. The
        // turns made so far in this pass have not moved that one yet: the next pass sees them all.
        if (angle > 1e-8 && this.free[i]) {
          axis.multiplyScalar(1 / angle).applyQuaternion(turned.copy(above).invert())
          limitTurn(this.joints[i].quaternion.premultiply(turned.setFromAxisAngle(axis, Math.min(.5, angle * this.free[i]))), this.limits[i])
        }
        above.copy(this.turns[i])
      }
      this.settle()
    }
  }

  /** How freely joint `i` turns the tip by `error`: less and less over the last quarter of its bend, and all the way back. */
  private room(i: number): number {
    const { x, y, z, w } = this.joints[i].quaternion, limit = this.limits[i]
    const left = (limit - 2 * Math.acos(Math.min(1, w))) / (.25 * limit)
    if (left >= 1) return 1
    // The turn it has, in the frame of the joint above it, against the turn it would get.
    axis.crossVectors(lever, error)
    if (i) axis.applyQuaternion(turned.copy(this.turns[i - 1]).invert())
    return axis.x * x + axis.y * y + axis.z * z > 0 ? Math.max(0, left) : 1
  }

  /** Work out where every joint is now. */
  private settle(): this {
    this.turn.identity()
    this.end.set(0, 0, 0)
    for (let i = 0; i < this.joints.length; i++) {
      this.end.add(lever.copy(this.joints[i].position).applyQuaternion(this.turn))
      this.places[i].copy(this.end)
      this.turns[i].copy(this.turn.multiply(this.joints[i].quaternion))
    }
    this.end.add(lever.copy(this.tip.position).applyQuaternion(this.turn))
    return this
  }
}

/** Where a joint is and how it is turned in the frame of `root`, one of its ancestors, as the joints stand now. */
export function placeOf(node: THREE.Object3D, root: THREE.Object3D, place: THREE.Vector3, turn?: THREE.Quaternion): void {
  place.copy(node.position)
  turn?.copy(node.quaternion)
  for (let at = node.parent; at && at !== root; at = at.parent) {
    place.multiply(at.scale).applyQuaternion(at.quaternion).add(at.position)
    turn?.premultiply(at.quaternion)
  }
}

const mouthAt = new THREE.Vector3(), aim = new THREE.Vector3(), up = new THREE.Vector3(), lips = new THREE.Vector3(), size = new THREE.Vector3(), headTurn = new THREE.Quaternion()

/**
 * A head on a neck. The head faces `wanted` whatever the neck under it does, as far as `limit` lets it turn on
 * the last joint, and given a `goal` the neck bends until the mouth is there. `head` is the neck's tip and
 * `mouth` a point in the head's own frame. `wanted`, `goal` and `along` (see `Chain.reach`) are in the frame the
 * neck hangs in, `along` of length one. Spread the neck first. Returns how far off the mouth still is, metres.
 */
export function carryHead(neck: Chain, head: THREE.Object3D, mouth: THREE.Vector3, wanted: THREE.Quaternion, limit: number,
  goal?: THREE.Vector3, along?: THREE.Vector3): number {
  const face = () => limitTurn(head.quaternion.copy(neck.turn).invert().multiply(wanted), limit)
  face()
  if (!goal) return 0
  // A goal that is nowhere leaves the neck as it was spread, and out of the bones.
  if (!Number.isFinite(goal.x + goal.y + goal.z)) return Infinity
  const lipsFrom = () => mouthAt.copy(mouth).multiply(head.scale).applyQuaternion(headTurn.copy(neck.turn).multiply(head.quaternion))
  let off = 0
  // More than once: at its limit the head turns with the neck after all, and takes the mouth with it.
  for (let n = 0; n < 4; n++) {
    neck.reach(aim.subVectors(goal, lipsFrom()), along)
    face()
    // Where the mouth really is, not where the neck thought it would be before the head turned.
    aim.subVectors(goal, lipsFrom().add(neck.end))
    off = along ? Math.abs(aim.dot(along)) : aim.length()
    if (off < 5e-4) break
  }
  return off
}

/** A joint the body lowers when the neck alone is too short: where it rests in its own frame, and how far it may sink, metres. */
export interface Give { joint: THREE.Object3D; rest: THREE.Vector3; most: number }

/**
 * How far from the ground its feet are on a mouth follows the ground under it, metres at unit scale. An animal at
 * a ledge grazes along the lip and does not dive after the drop; at a step it does not climb the wall.
 */
export const LEDGE = .3

interface Footing { x: number; z: number; hx: number; hz: number; feet: readonly { x: number; y: number; z: number }[] }
const footings = new WeakMap<THREE.Object3D, Footing>()
/** Where an animal's feet are, by its root. `applyCreaturePose` says so for everyone, so no animal has to think of it. */
export function standsOn(root: THREE.Object3D, footing: Footing): void { footings.set(root, footing) }

/** The height of the slope the feet are on, carried on to (`dx`, `dz`) from the animal's own place. */
function footingAt({ x, z, hx, hz, feet }: Footing, dx: number, dz: number): number {
  let along = 0, high = 0, spread = 0, climb = 0
  for (const foot of feet) { along += (foot.x - x) * hx + (foot.z - z) * hz; high += foot.y }
  along /= feet.length; high /= feet.length
  for (const foot of feet) { const d = (foot.x - x) * hx + (foot.z - z) * hz - along; spread += d * d; climb += d * (foot.y - high) }
  // Two feet side by side say nothing about the slope ahead.
  return high + (spread > 1e-3 ? climb / spread * (dx * hx + dz * hz - along) : 0)
}

const start = new THREE.Vector3(), from = new THREE.Vector3()

/**
 * Lower the mouth to the ground under it, wherever that is, `clear` metres above it. `amount` eases it in, from
 * the pose the neck was spread to at 0 to the lips on the grass at 1. The ancestors of the neck must be posed.
 * For an animal that drinks, `ground` is the water. Ground more than `LEDGE` above or below the slope its feet
 * are on counts as that far. When the neck runs out before the lips are there, the body makes up the rest:
 * `give` is the chest, which sinks between feet that stay where they are, so solve the legs after this. Returns
 * how far off the lips still are, metres.
 */
export function mouthToGround(neck: Chain, head: THREE.Object3D, mouth: THREE.Vector3, wanted: THREE.Quaternion, limit: number,
  ground: (x: number, z: number) => number, amount: number, clear = .012, give?: Give): number {
  give?.joint.position.copy(give.rest)
  carryHead(neck, head, mouth, wanted, limit)
  const frame = neck.joints[0].parent
  if (!frame || amount <= 0) return 0
  frame.updateWorldMatrix(true, false)
  frame.matrixWorld.decompose(axis, headTurn, size)
  up.set(0, 1, 0).applyQuaternion(headTurn.invert())
  let root: THREE.Object3D | null = frame
  while (root && !footings.has(root)) root = root.parent
  const footing = root && footings.get(root)
  if (root) from.setFromMatrixPosition(root.matrixWorld)
  const lipsAt = () => mouthAt.copy(mouth).multiply(head.scale).applyQuaternion(headTurn.copy(neck.turn).multiply(head.quaternion)).add(neck.end)
  const height = start.copy(lipsAt()).applyMatrix4(frame.matrixWorld).y
  start.copy(mouthAt)
  // On its way down a mouth also swings in or out, so where it lands is not under where it was. First it finds its
  // place on the slope its feet are on, then it looks at the ground there, once, and follows the slope from then on.
  // Looking again after each correction would leave it, beside a wall, between two places that are both right.
  let rise = 0, short = 0, over = 0, flat = NaN
  for (let n = 0; n < 6; n++) {
    const at = aim.copy(lipsAt()).applyMatrix4(frame.matrixWorld)
    if (!footing && !n) flat = ground(at.x, at.z)
    const level = footing ? footingAt(footing, at.x - from.x, at.z - from.z) : flat
    if (n === 2) over = Math.max(-LEDGE * size.y, Math.min(LEDGE * size.y, ground(at.x, at.z) - level))
    const next = amount * ((level + over - height) / size.y + clear)
    if (!Number.isFinite(next)) { carryHead(neck, head, mouth, wanted, limit, start, up); return Infinity }
    if (n > 2 && Math.abs(next - rise) < 1e-4) break
    rise = next
    short = carryHead(neck, head, mouth, wanted, limit, lips.copy(start).addScaledVector(up, rise), up)
  }
  if (!give || short < 1e-3 || rise > 0) return short
  // Down, in the frame the chest itself hangs in. The mouth goes down with it.
  const sink = Math.min(short, give.most), hung = give.joint.parent
  up.set(0, 1, 0)
  if (hung) up.applyQuaternion(hung.getWorldQuaternion(headTurn).invert())
  give.joint.position.addScaledVector(up, -sink)
  return short - sink
}
