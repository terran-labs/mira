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
/** Whether the last `limitTurn` had to. */
let held = false

/** Bend a joint no further than `limit` from its rest, radians. */
export function limitTurn(turn: THREE.Quaternion, limit: number): THREE.Quaternion {
  held = false
  if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w)
  const half = Math.sqrt(turn.x * turn.x + turn.y * turn.y + turn.z * turn.z), most = Math.sin(limit / 2)
  if (half <= most || limit >= Math.PI) return turn
  held = true
  const k = most / half
  return turn.set(turn.x * k, turn.y * k, turn.z * k, Math.cos(limit / 2))
}

export class Chain {
  /** Where the tip is and how the last joint is turned, in the frame the first joint hangs in. */
  readonly end = new THREE.Vector3()
  readonly turn = new THREE.Quaternion()
  private readonly places: THREE.Vector3[]
  private readonly turns: THREE.Quaternion[]
  /** Joints that have come to their limit during this reach. The others make up for them. */
  private readonly stopped: boolean[]

  /**
   * `joints` from the root of the run to its last bone, and `tip`, whatever hangs from that bone at the far
   * end. `limits`: how far each joint may bend, radians. `shares`: how much of a wanted turn each takes, which
   * should add up to one.
   */
  constructor(readonly joints: readonly THREE.Object3D[], private readonly tip: THREE.Object3D,
    private readonly limits: readonly number[], private readonly shares: readonly number[]) {
    this.places = joints.map(() => new THREE.Vector3())
    this.turns = joints.map(() => new THREE.Quaternion())
    this.stopped = joints.map(() => false)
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
  reach(goal: THREE.Vector3, along?: THREE.Vector3, tries = 8): number {
    if (along) way.copy(along).normalize()
    this.stopped.fill(false)
    for (let n = 0; ; n++) {
      error.subVectors(goal, this.end)
      const off = along ? Math.abs(way.dot(error)) : error.length()
      if (n === tries || off < 1e-4) return off
      // The least turning, shared over every joint, that moves the tip by the error. Damped, so a straight run
      // asked to shorten bends gently and does not thrash.
      let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0, all = 0
      for (let i = 0; i < this.joints.length; i++) {
        if (this.stopped[i]) continue
        const { x, y, z } = lever.subVectors(this.end, this.places[i])
        xx += y * y + z * z; yy += x * x + z * z; zz += x * x + y * y
        xy -= x * y; xz -= x * z; yz -= y * z
        all += x * x + y * y + z * z
      }
      if (all < 1e-10) return off
      if (along) {
        const gain = xx * way.x * way.x + yy * way.y * way.y + zz * way.z * way.z + 2 * (xy * way.x * way.y + xz * way.x * way.z + yz * way.y * way.z)
        error.copy(way).multiplyScalar(way.dot(axis.subVectors(goal, this.end)) / (gain + DAMP * all))
      } else {
        const damp = DAMP * all
        error.applyMatrix3(square.set(xx + damp, xy, xz, xy, yy + damp, yz, xz, yz, zz + damp).invert())
      }
      above.identity()
      for (let i = 0; i < this.joints.length; i++) {
        const angle = axis.crossVectors(lever.subVectors(this.end, this.places[i]), error).length()
        // The turn is known in the run's own frame, and the joint wants it in the frame of the joint above. The
        // turns made so far in this pass have not moved that one yet: the next pass sees them all.
        if (angle > 1e-8 && !this.stopped[i]) {
          axis.multiplyScalar(1 / angle).applyQuaternion(turned.copy(above).invert())
          limitTurn(this.joints[i].quaternion.premultiply(turned.setFromAxisAngle(axis, Math.min(.5, angle))), this.limits[i])
          this.stopped[i] = held
        }
        above.copy(this.turns[i])
      }
      this.settle()
    }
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
 * Lower the mouth to the ground under it, wherever that is, `clear` metres above it. `amount` eases it in, from
 * the pose the neck was spread to at 0 to the lips on the grass at 1. The ancestors of the neck must be posed.
 * For an animal that drinks, `ground` is the water. When the neck runs out before the lips are there, the body
 * makes up the rest: `give` is the chest, which sinks between feet that stay where they are, so solve the legs
 * after this.
 */
export function mouthToGround(neck: Chain, head: THREE.Object3D, mouth: THREE.Vector3, wanted: THREE.Quaternion, limit: number,
  ground: (x: number, z: number) => number, amount: number, clear = .012, give?: Give): number {
  give?.joint.position.copy(give.rest)
  carryHead(neck, head, mouth, wanted, limit)
  const frame = neck.joints[0].parent
  if (!frame || amount <= 0) return 0
  frame.updateWorldMatrix(true, false)
  mouthAt.copy(mouth).multiply(head.scale).applyQuaternion(headTurn.copy(neck.turn).multiply(head.quaternion)).add(neck.end)
  const at = aim.copy(mouthAt).applyMatrix4(frame.matrixWorld), grass = ground(at.x, at.z)
  if (!Number.isFinite(grass)) return Infinity
  frame.matrixWorld.decompose(axis, headTurn, size)
  up.set(0, 1, 0).applyQuaternion(headTurn.invert())
  const rise = amount * ((grass - at.y) / size.y + clear)
  const short = carryHead(neck, head, mouth, wanted, limit, lips.copy(mouthAt).addScaledVector(up, rise), up)
  if (!give || short < 1e-3 || rise > 0) return short
  // Down, in the frame the chest itself hangs in. The mouth goes down with it.
  const sink = Math.min(short, give.most), hung = give.joint.parent
  up.set(0, 1, 0)
  if (hung) up.applyQuaternion(hung.getWorldQuaternion(headTurn).invert())
  give.joint.position.addScaledVector(up, -sink)
  return short - sink
}
