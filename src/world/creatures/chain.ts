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
const turned = new THREE.Quaternion(), above = new THREE.Quaternion(), angles = new THREE.Euler()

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

  /**
   * `joints` from the root of the run to its last bone, and `tip`, whatever hangs from that bone at the far
   * end. `limits`: how far each joint may bend, radians. `shares`: how much of a wanted turn each takes, which
   * should add up to one.
   */
  constructor(readonly joints: readonly THREE.Object3D[], private readonly tip: THREE.Object3D,
    private readonly limits: readonly number[], private readonly shares: readonly number[]) {
    this.places = joints.map(() => new THREE.Vector3())
    this.turns = joints.map(() => new THREE.Quaternion())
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
    let off = Infinity
    for (let n = 0; ; n++) {
      error.subVectors(goal, this.end)
      if (along) error.copy(way.copy(along).normalize()).multiplyScalar(way.dot(axis.subVectors(goal, this.end)))
      off = error.length()
      if (n === tries || off < 1e-4) return off
      way.copy(error).multiplyScalar(1 / off)
      // How far the tip moves that way if every joint turns to match its own lever: the least turning that does it.
      let gain = 0
      for (const place of this.places) gain += axis.crossVectors(lever.subVectors(this.end, place), way).lengthSq()
      if (gain < 1e-8) return off
      above.identity()
      for (let i = 0; i < this.joints.length; i++) {
        axis.crossVectors(lever.subVectors(this.end, this.places[i]), way)
        const angle = axis.length() * off / gain
        // The turn is known in the run's own frame. The joint wants it in the frame of the joint above, which
        // the turns made so far in this pass have not moved: each is small, and the next pass sees them all.
        if (angle > 1e-7) {
          axis.normalize().applyQuaternion(turned.copy(above).invert())
          limitTurn(this.joints[i].quaternion.premultiply(turned.setFromAxisAngle(axis, Math.min(.4, angle))), this.limits[i])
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

const mouthAt = new THREE.Vector3(), aim = new THREE.Vector3(), up = new THREE.Vector3(), size = new THREE.Vector3(), headTurn = new THREE.Quaternion()

/**
 * A head on a neck. The head faces `wanted` whatever the neck under it does, as far as `limit` lets it turn on
 * the last joint, and given a `goal` the neck bends until the mouth is there. `head` is the neck's tip and
 * `mouth` a point in the head's own frame. `wanted`, `goal` and `along` (see `Chain.reach`) are in the frame the
 * neck hangs in. Spread the neck first. Returns how far off the mouth still is, metres.
 */
export function carryHead(neck: Chain, head: THREE.Object3D, mouth: THREE.Vector3, wanted: THREE.Quaternion, limit: number,
  goal?: THREE.Vector3, along?: THREE.Vector3): number {
  const face = () => limitTurn(head.quaternion.copy(neck.turn).invert().multiply(wanted), limit)
  face()
  if (!goal) return 0
  let off = 0
  // Twice: at its limit the head turns with the neck after all, and takes the mouth with it.
  for (let n = 0; n < 2; n++) {
    mouthAt.copy(mouth).multiply(head.scale).applyQuaternion(headTurn.copy(neck.turn).multiply(head.quaternion))
    off = neck.reach(aim.subVectors(goal, mouthAt), along)
    face()
  }
  return off
}

/**
 * Lower the mouth to the ground under it, wherever that is, `clear` metres above it. `amount` eases it in, from
 * the pose the neck was spread to at 0 to the lips on the grass at 1. The ancestors of the neck must be posed.
 */
export function mouthToGround(neck: Chain, head: THREE.Object3D, mouth: THREE.Vector3, wanted: THREE.Quaternion, limit: number,
  ground: (x: number, z: number) => number, amount: number, clear = .012): number {
  carryHead(neck, head, mouth, wanted, limit)
  const frame = neck.joints[0].parent
  if (!frame || amount <= 0) return 0
  frame.updateWorldMatrix(true, false)
  mouthAt.copy(mouth).multiply(head.scale).applyQuaternion(headTurn.copy(neck.turn).multiply(head.quaternion)).add(neck.end)
  const at = aim.copy(mouthAt).applyMatrix4(frame.matrixWorld), grass = ground(at.x, at.z)
  if (!Number.isFinite(grass)) return Infinity
  frame.matrixWorld.decompose(axis, headTurn, size)
  up.set(0, 1, 0).applyQuaternion(headTurn.invert())
  const goal = mouthAt.clone().addScaledVector(up, amount * ((grass - at.y) / size.y + clear))
  return carryHead(neck, head, mouth, wanted, limit, goal, up)
}
