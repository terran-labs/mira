/**
 * A run of joints that bends as one (#1065): a neck, a tail, an arm.
 *
 * Each joint hangs from the one before it and is unturned at rest, so its rotation is how far it is bent. A
 * wanted turn is spread over all of them, which is what makes a curve; then `reach` turns every joint a little
 * further until the tip is where it has to be. No joint bends past its limit, and it eases into it: asked for more
 * than three quarters of that, it gives a little less than asked. A spread starts from nothing every time, so a pose
 * depends on what was asked this frame and never on the frame before. Only `spread`, `trail` and `reach` turn the joints.
 * Do not scale one either: how long the run is, is read from where its joints hang.
 */
import * as THREE from 'three/webgpu'

const aim = new THREE.Vector3(), up = new THREE.Vector3(), lips = new THREE.Vector3(), size = new THREE.Vector3()
const lever = new THREE.Vector3(), axis = new THREE.Vector3(), error = new THREE.Vector3(), way = new THREE.Vector3()
const bent = new THREE.Quaternion(), turned = new THREE.Quaternion(), above = new THREE.Quaternion(), angles = new THREE.Euler(), square = new THREE.Matrix3()
const begun = new THREE.Vector3(), GAIN = new Float64Array(9), AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)]
/** How much a run holds back from a turn that would gain it little, against the size of its own levers. */
const DAMP = .002
/**
 * How much it holds back from folding. A run asked for a point nearer than it can fold to gets closest by buckling
 * out of its own plane, to the left or to the right by chance. It must not find that out.
 */
const FOLD = .5
/** The share of its bend after which a joint, and a head, feel their stop, and how much of a turn beyond it still counts. */
const SOFT = .75, FACE = .9, LEAST = .3
/** Passes in which the goal is led to its place, passes in all, and the most a joint turns in one, radians. */
const LEAD = 12, TRIES = 20, STEP = .4

/** Bend a joint no further than `limit` from its rest, radians. */
export function limitTurn(turn: THREE.Quaternion, limit: number): THREE.Quaternion {
  if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w)
  const half = Math.sqrt(turn.x * turn.x + turn.y * turn.y + turn.z * turn.z), most = Math.sin(limit / 2)
  if (half <= most || limit >= Math.PI) return turn
  const k = most / half
  return turn.set(turn.x * k, turn.y * k, turn.z * k, Math.cos(limit / 2))
}

/** Ease a turn into its stop: as it is over the first `soft` of its bend, then less and less, and never past `limit`. */
function easeTurn(turn: THREE.Quaternion, limit: number, soft: number): THREE.Quaternion {
  if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w)
  const from = soft * limit, bend = 2 * Math.acos(Math.min(1, turn.w))
  return bend <= from || limit >= Math.PI ? turn : bendTo(turn, bend, eased(bend, limit, from))
}
const eased = (bend: number, limit: number, from: number) =>
  bend <= from ? bend : bend >= 2 * limit - from ? limit : bend - (bend - from) ** 2 / (4 * (limit - from))
function bendTo(turn: THREE.Quaternion, bend: number, to: number): THREE.Quaternion {
  const k = Math.sin(to / 2) / Math.sin(bend / 2)
  return turn.set(turn.x * k, turn.y * k, turn.z * k, Math.cos(to / 2))
}

/** What a small turn still does to a joint this near its stop: further out, and to the side. */
const left = { out: 1, side: 1 }
function nearStop(bend: number, limit: number, soft: number): boolean {
  const from = soft * limit
  if (bend <= from || limit >= Math.PI) return false
  left.out = Math.max(0, 1 - (bend - from) / (2 * (limit - from)))
  left.side = Math.sin(eased(bend, limit, from) / 2) / Math.sin(bend / 2)
  return true
}

/** What the tip carries: a head that keeps facing its own way until its stop, and the mouth on it. */
interface Held { node: THREE.Object3D; point: THREE.Vector3; wanted: THREE.Quaternion; limit: number }

export class Chain {
  /** Where the tip is and how the last joint is turned, in the frame the first joint hangs in. */
  readonly end = new THREE.Vector3()
  readonly turn = new THREE.Quaternion()
  private readonly places: THREE.Vector3[]
  private readonly turns: THREE.Quaternion[]
  /** The held point, and what the head's own swing adds to a turn along each row. */
  private readonly at = new THREE.Vector3()
  private readonly swing = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
  /** Each joint's turn before its stop eases it, what a small turn of it does along each row, and what holds it back. */
  private readonly raws: THREE.Quaternion[]
  private readonly gains: THREE.Vector3[][]
  private readonly stiff: number[]
  /** The turn each joint is to be given next, and the one it was last seen to make, in its parent's frame. */
  private readonly plans: THREE.Vector3[]
  private readonly moved: THREE.Vector3[]

  /**
   * `joints` from the root of the run to its last bone, and `tip`, whatever hangs from that bone at the far
   * end. `limits`: how far each joint may bend, radians. `shares`: how much of a wanted turn each takes, which
   * should add up to one.
   */
  constructor(readonly joints: readonly THREE.Object3D[], private readonly tip: THREE.Object3D,
    private readonly limits: readonly number[], private readonly shares: readonly number[]) {
    this.places = joints.map(() => new THREE.Vector3())
    this.turns = joints.map(() => new THREE.Quaternion())
    this.raws = joints.map(() => new THREE.Quaternion())
    this.gains = joints.map(() => [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()])
    this.stiff = joints.map(() => 1)
    this.plans = joints.map(() => new THREE.Vector3())
    this.moved = joints.map(() => new THREE.Vector3())
    this.settle()
  }

  /** Spread a turn over the run: left, up and over, radians. */
  spread(yaw: number, pitch: number, roll = 0): this {
    this.joints.forEach((joint, i) => {
      const share = this.shares[i]
      this.raws[i].setFromEuler(angles.set(roll * share, yaw * share, pitch * share, 'YZX'))
      this.bend(i)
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
      this.raws[i].setFromEuler(angles)
      this.bend(i)
    })
    return this.settle()
  }

  /**
   * Bring the tip to `goal`, in the frame the first joint hangs in, by turning every joint a little. Given
   * `along`, only the distance that way is closed: a mouth finds the height of the grass and may land where it
   * likes on it. With `held` it is the held point that goes there, and a head at its stop swings with the neck.
   * Returns how far off it still is when limits or length stop it short, metres: given `along`, times its length,
   * and below 0 on the near side of the goal.
   *
   * The goal is led from where the tip is to where it has to be, and a joint eases into its stop, so that goals
   * next to each other give poses next to each other, in reach or not: for a millimetre no joint turns by three
   * degrees (tests/world/creature-skin-1065.test.ts). That holds for goals ahead of the animal, on the ground and
   * out along its flank. Behind the shoulder, high overhead or within 20 cm of the root of the run, on a neck .5 m
   * long, a joint has been seen to turn by 18 to 54: look there again before an animal grooms itself.
   */
  reach(goal: THREE.Vector3, along?: THREE.Vector3, held?: Held): number {
    const n = this.joints.length, rows = along ? [along] : AXES, base = this.places[0]
    this.hold(rows, held)
    for (const moved of this.moved) moved.set(0, 0, 0)
    begun.copy(this.at)
    // Round the root of the run and not straight through it.
    way.subVectors(begun, base); lever.subVectors(goal, base)
    const near = way.length(), far = lever.length(), round = !along && near > 1e-6 && far > 1e-6
    if (round) turned.setFromUnitVectors(way.multiplyScalar(1 / near), lever.multiplyScalar(1 / far))
    for (let k = 1; ; k++) {
      const lag = Math.max(0, 1 - k / LEAD)
      error.subVectors(goal, this.at)
      const off = along ? -error.dot(along) : error.length()
      if (k > TRIES || k > LEAD + 1 && Math.abs(off) < 1e-6) return off
      if (along) {
        const short = error.dot(along) - lag * lever.subVectors(goal, begun).dot(along)
        error.copy(along).multiplyScalar(short)
      } else if (lag && round) {
        error.copy(way).applyQuaternion(above.identity().slerp(turned, 1 - lag)).multiplyScalar(near + (far - near) * (1 - lag)).add(base).sub(this.at)
      } else if (lag) error.lerpVectors(goal, begun, lag).sub(this.at)

      let all = 0
      for (let i = 0; i < n; i++) all += lever.subVectors(this.at, this.places[i]).lengthSq()
      GAIN.fill(0)
      let bow = 0
      for (let i = n - 1; i >= 0; i--) {
        // Past straight a turn brings the tip back, so a run stretched towards a goal it cannot touch holds still.
        const ahead = lever.subVectors(this.at, this.places[i]).dot(error), pull = ahead > 0 ? ahead : -FOLD * ahead
        bow += pull
        const hold = this.stiff[i] = DAMP * all + bow + i * pull
        // What turning this joint does along each row, as far as its own stop lets it turn. A head at its stop swings
        // with it, which counts in as the goal is led: on a neck folded right down it would at first point the wrong way.
        const raw = this.raws[i], stopped = nearStop(2 * Math.acos(Math.min(1, raw.w)), this.limits[i], SOFT)
        if (stopped) { axis.set(raw.x, raw.y, raw.z).normalize(); if (i) axis.applyQuaternion(this.turns[i - 1]) }
        lever.subVectors(this.end, this.places[i])
        for (let r = 0; r < rows.length; r++) {
          const g = this.gains[i][r].crossVectors(lever, rows[r]).addScaledVector(this.swing[r], 1 - lag)
          if (stopped) { const most = g.dot(axis); g.multiplyScalar(left.side).addScaledVector(axis, most * (Math.max(LEAST, left.out) - left.side)) }
          for (let q = 0; q <= r; q++) GAIN[3 * r + q] += g.dot(this.gains[i][q]) / hold
        }
      }
      if (along) error.set(error.dot(along) / (1 + GAIN[0]), 0, 0)
      else error.applyMatrix3(square.set(1 + GAIN[0], GAIN[3], GAIN[6], GAIN[3], 1 + GAIN[4], GAIN[7], GAIN[6], GAIN[7], 1 + GAIN[8]).invert())
      let undone = 0, before = 0
      for (let i = 0; i < n; i++) {
        axis.set(0, 0, 0)
        for (let r = 0; r < rows.length; r++) axis.addScaledVector(this.gains[i][r], error.getComponent(r) / this.stiff[i])
        if (i) axis.applyQuaternion(above.copy(this.turns[i - 1]).invert())
        const angle = axis.length()
        if (angle > 1e-9) axis.multiplyScalar(STEP * Math.tanh(angle / STEP) / angle)
        this.plans[i].copy(axis)
        undone -= axis.dot(this.moved[i]); before += this.moved[i].lengthSq()
      }
      // A head comes to its stop on one pass and leaves it on the next. A pass that takes back the last one is
      // cut short, or they would go on for ever and end on one side or the other by chance.
      const share = undone > 0 ? before / (before + undone) : 1
      for (let i = 0; i < n; i++) {
        const plan = this.plans[i].multiplyScalar(share), angle = plan.length(), raw = this.raws[i], moved = this.moved[i].set(0, 0, 0)
        if (angle < 1e-9) continue
        above.copy(raw).invert()
        raw.premultiply(bent.setFromAxisAngle(plan.multiplyScalar(1 / angle), angle))
        this.bend(i)
        // What came of it: a joint against its stop only slides along it.
        above.premultiply(raw)
        moved.set(above.x, above.y, above.z).multiplyScalar(above.w < 0 ? -2 : 2)
      }
      this.settle().hold(rows, held)
    }
  }

  /** Turn a joint as `raws` asks. What is asked counts to as far past the limit as the easing reaches back from it. */
  private bend(i: number): void {
    const raw = this.raws[i], limit = this.limits[i]
    limitTurn(raw, Math.min(Math.PI, (2 - SOFT) * limit))
    easeTurn(this.joints[i].quaternion.copy(raw), limit, SOFT)
  }

  /** Let the tip hold something without going anywhere. */
  carry(held: Held): void { this.hold([], held) }

  /** Where the held point is, in the frame the first joint hangs in. */
  get held(): THREE.Vector3 { return this.at }

  /** Face what the tip holds its own way, and work out where the held point is and how it swings with the run. */
  private hold(rows: readonly THREE.Vector3[], held?: Held): void {
    this.at.copy(this.end)
    this.swing.forEach(swing => swing.set(0, 0, 0))
    if (!held) return
    const { node, limit } = held, turn = node.quaternion.copy(this.turn).invert().multiply(held.wanted)
    if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w)
    const stopped = nearStop(2 * Math.acos(Math.min(1, turn.w)), limit, FACE)
    if (stopped) axis.set(turn.x, turn.y, turn.z).normalize().applyQuaternion(this.turn)
    easeTurn(turn, limit, FACE)
    this.at.add(lever.copy(held.point).multiply(node.scale).applyQuaternion(above.copy(this.turn).multiply(turn)))
    if (stopped) for (let r = 0; r < rows.length; r++) {
      const swing = this.swing[r].crossVectors(lever, rows[r]), most = swing.dot(axis)
      swing.multiplyScalar(1 - left.side).addScaledVector(axis, most * (left.side - left.out))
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

const held: Held = { node: new THREE.Object3D(), point: new THREE.Vector3(), wanted: new THREE.Quaternion(), limit: 0 }

/**
 * A head on a neck. The head faces `wanted` whatever the neck under it does, as far as `limit` lets it turn on
 * the last joint, and given a `goal` the neck bends until the mouth is there. `head` is the neck's tip and
 * `mouth` a point in the head's own frame. `wanted`, `goal` and `along` (see `Chain.reach`) are in the frame the
 * neck hangs in. Spread the neck first. Returns how far off the mouth still is, metres.
 *
 * Keep `wanted` short of straight behind the neck. The head turns the shorter way round, so a gaze followed past
 * there would come round over the other shoulder at once.
 */
export function carryHead(neck: Chain, head: THREE.Object3D, mouth: THREE.Vector3, wanted: THREE.Quaternion, limit: number,
  goal?: THREE.Vector3, along?: THREE.Vector3): number {
  held.node = head; held.point.copy(mouth); held.wanted.copy(wanted); held.limit = limit
  // A goal that is nowhere leaves the neck as it was spread, and out of the bones.
  const real = !goal || Number.isFinite(goal.x + goal.y + goal.z)
  if (!goal || !real) { neck.carry(held); return real ? 0 : Infinity }
  return neck.reach(goal, along, held)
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

/** How the slope the feet are on climbs the way the animal faces, and how high it is where the animal is. */
function slopeOf({ x, z, hx, hz, feet }: Footing): { climb: number; high: number } {
  let along = 0, high = 0, spread = 0, climb = 0
  for (const foot of feet) { along += (foot.x - x) * hx + (foot.z - z) * hz; high += foot.y }
  along /= feet.length; high /= feet.length
  for (const foot of feet) { const d = (foot.x - x) * hx + (foot.z - z) * hz - along; spread += d * d; climb += d * (foot.y - high) }
  // Two feet side by side say nothing about the slope ahead.
  climb = spread > 1e-3 ? climb / spread : 0
  return { climb, high: high - climb * along }
}

const start = new THREE.Vector3(), from = new THREE.Vector3(), ahead = new THREE.Vector3(), place = new THREE.Vector3(), facing = new THREE.Quaternion()
/** How often a mouth looks at the ground under it, how far to each side it feels for its slope, metres, and the steepest it follows. */
const LOOKS = 2, FEEL = .06, STEEP = 1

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
  frame.matrixWorld.decompose(place, facing, size)
  facing.invert()
  let root: THREE.Object3D | null = frame
  while (root && !footings.has(root)) root = root.parent
  const footing = root && footings.get(root), { hx, hz } = footing ?? { hx: 0, hz: 0 }
  if (root) from.setFromMatrixPosition(root.matrixWorld)
  const at = aim.copy(start.copy(neck.held)).applyMatrix4(frame.matrixWorld), first = at.y, begin = (at.x - from.x) * hx + (at.z - from.z) * hz
  // On its way down a mouth also swings in or out, so where it lands is not under where it was. It is led to a
  // slope, which is the same slope wherever it lands: at first the one its feet are on, then the one it finds there.
  const feet = footing ? slopeOf(footing) : { climb: 0, high: ground(at.x, at.z) }, reach = LEDGE * size.y, feel = FEEL * size.y
  let { climb, high } = feet, short = 0
  for (let n = 0; ; n++) {
    const rise = amount * ((high + climb * begin - first) / size.y + clear)
    up.set(0, 1, 0).applyQuaternion(facing).sub(ahead.set(hx, 0, hz).applyQuaternion(facing).multiplyScalar(amount * climb))
    if (!Number.isFinite(rise)) { carryHead(neck, head, mouth, wanted, limit, start, up.set(0, 1, 0).applyQuaternion(facing)); return Infinity }
    short = carryHead(neck, head, mouth, wanted, limit, lips.copy(start).addScaledVector(up, rise / up.lengthSq()), up)
    if (n === LOOKS) break
    at.copy(neck.held).applyMatrix4(frame.matrixWorld)
    const along = (at.x - from.x) * hx + (at.z - from.z) * hz
    // Beside a wall two places are both right, so what lies further from the slope of the feet than a ledge does not count.
    const look = (d: number) => { const level = feet.high + feet.climb * (along + d); return level + Math.max(-reach, Math.min(reach, ground(at.x + d * hx, at.z + d * hz) - level)) }
    // Water ends at its shore: where there is none to one side, it is taken to be as high as under the mouth.
    const here = look(0), beside = (d: number) => { const high = look(d); return Number.isFinite(high) ? high : here }
    climb = footing ? feet.climb + Math.max(-STEEP, Math.min(STEEP, (beside(feel) - beside(-feel)) / (2 * feel) - feet.climb)) : 0
    high = here - climb * along
  }
  if (!give || short < 1e-3) return Math.abs(short)
  // Down, in the frame the chest itself hangs in. The mouth goes down with it.
  const sink = Math.min(short, give.most), hung = give.joint.parent
  up.set(0, 1, 0)
  if (hung) up.applyQuaternion(hung.getWorldQuaternion(facing).invert())
  give.joint.position.addScaledVector(up, -sink)
  return short - sink
}
