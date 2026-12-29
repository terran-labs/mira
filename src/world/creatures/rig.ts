/**
 * Ground animals (issue #762): turn a pose from `pose.ts` into joint transforms.
 *
 * A leg is three rigid segments and a foot, each its own scene node: shoulder or hip pivot,
 * forearm or gaskin, cannon, hoof. Only matrices change from frame to frame; no vertex is
 * rewritten and nothing is uploaded. The foot is put exactly on the pose's footfall, the cannon
 * is set by the phase of the step, and the two long bones above it are solved to close the gap
 * to the pivot, folding back at the elbow and forward at the stifle as a deer's do.
 *
 * A leg is solved in the frame of the animal's root (position, heading and scale from the
 * pose), not of its tilting trunk, so a planted foot stays planted while the trunk pitches.
 * Segment nodes are the root's own children, or hang from one another and from a shoulder blade
 * or pelvis in a true chain. The leg of a chain starts wherever the body has taken its hip, so it is
 * solved after the body has been moved (`applyCreatureLegs`).
 * Each segment's mesh hangs down its local -Y from its upper joint, with +X forward.
 */
import * as THREE from 'three/webgpu'
import type { CreatureMember, LegSpec } from './plan'
import { creatureHip, type CreatureGround, type CreaturePose } from './pose'
import { limitTurn, placeOf, standsOn } from './chain'

export interface LegJoints {
  upper: THREE.Object3D
  lower: THREE.Object3D
  cannon: THREE.Object3D
  foot: THREE.Object3D
}

export interface CreatureRig {
  /** Positioned, turned and scaled by the pose. */
  root: THREE.Object3D
  /** Child of root at hip height that carries the trunk: pitched and rolled by the pose. */
  trunk: THREE.Object3D
  legs: readonly LegJoints[]
  /** How far the cannon folds in the air, radians, for fore and hind legs. */
  fold: readonly [number, number]
  /** The ground its feet lie flat on, up to `TREAD_LIMIT`, and across the foot of a rise. Without it a planted foot stays level. */
  tread?: CreatureGround
}

const hip = new THREE.Vector3(), sole = new THREE.Vector3(), ankle = new THREE.Vector3(), joint = new THREE.Vector3(), knee = new THREE.Vector3()
const line = new THREE.Vector3(), cannon = new THREE.Vector3(), pole = new THREE.Vector3()
const bx = new THREE.Vector3(), by = new THREE.Vector3(), bz = new THREE.Vector3()
const basis = new THREE.Matrix4(), world = { x: 0, y: 0, z: 0 }
const UP = new THREE.Vector3(0, 1, 0)

/** As far as a planted foot turns to lie on a slope, radians: 24 degrees. On anything steeper it stands on its edge. */
export const TREAD_LIMIT = 24 * Math.PI / 180
/** How far from the middle of the sole the slope is felt, metres at unit scale. */
const TREAD = .06
const seat = new THREE.Vector3(), heel = new THREE.Vector3(), tilt = new THREE.Quaternion(), IDENTITY = new THREE.Quaternion(), ONE = new THREE.Vector3(1, 1, 1)
interface Footing { ground?: CreatureGround; x: number; z: number; up: THREE.Vector3; lift: number }
/** The slope last felt under each foot. A planted foot stays where it is, and so does its slope. */
const felt = new WeakMap<LegJoints, Footing>()

const footing = { slope: 0, lift: 0 }
/**
 * How a stiff sole lies along one line over the ground: its slope, and how far its middle is held off the ground.
 * At the lip of a ledge it lies on the gentler side, on the ledge and not over the drop. At the foot of a rise it
 * rests on both sides, or its edge would go into the rise. What rises like a wall, by 45 to 63 degrees more than
 * the ground before it, is nothing to rest on, and the sole goes back to the gentler side.
 */
function layAcross(before: number, here: number, after: number, reach: number): void {
  const a = (here - before) / reach, b = (after - here) / reach
  const gentle = a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b
  const both = b > a ? 1 - THREE.MathUtils.smoothstep(b - a, 1, 2) : 0
  footing.slope = both ? gentle + both * ((a + b) / 2 - gentle) : gentle
  footing.lift = both ? both * (b - a) / 2 * reach : 0
}

/**
 * Which way a sole faces on the ground under it, in the world, and how far its middle is held off that ground.
 * Remembered for as long as the foot stays where it is and `ground` is the same function: heights that change under
 * a standing animal are not felt until it steps, or until the rig is handed a new function.
 */
function underfoot(leg: LegJoints, ground: CreatureGround, x: number, z: number, reach: number): Footing {
  let at = felt.get(leg)
  if (!at) felt.set(leg, at = { x: NaN, z: NaN, up: new THREE.Vector3(0, 1, 0), lift: 0 })
  if (at.ground === ground && at.x === x && at.z === z) return at
  at.ground = ground; at.x = x; at.z = z
  const here = ground(x, z)
  layAcross(ground(x - reach, z), here, ground(x + reach, z), reach)
  const along = footing.slope
  at.lift = footing.lift
  layAcross(ground(x, z - reach), here, ground(x, z + reach), reach)
  at.up.set(-along, 1, -footing.slope)
  at.lift = Math.max(at.lift, footing.lift)
  if (!Number.isFinite(at.up.x + at.up.z + at.lift)) { at.up.copy(UP); at.lift = 0 }
  at.up.normalize()
  return at
}

/**
 * How a leg is bent. `rest` is the pose a skin is sculpted over, and `alive` a leg of a body that bends. `stiff` is the
 * rule the meadow's animals have walked by from the start (#762), kept to the last bit: their legs are rigid pieces that
 * were sculpted and looked at with it. The rule for `alive` turns a rabbit's elbows round as it sits up and lifts its paws.
 */
type Bend = 'rest' | 'alive' | 'stiff'

/** The front of a walking leg's bone that lies along `way`: square to it, in the plane of the animal's flank. */
function flank(way: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  out.set(way.y, -way.x, 0)
  if (out.lengthSq() < 1e-6) out.set(1, 0, 0).addScaledVector(way, -way.x)
  return out.normalize()
}

/**
 * Aim a segment's -Y from `a` to `b`, with its +X forward and square to the animal's side. Forward alone would not do:
 * a crouching animal's bones pass through level, and there they would turn right round in one frame.
 */
function aim(node: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, bend: Bend): void {
  by.subVectors(a, b).normalize()
  if (bend === 'stiff') {
    bx.set(1, 0, 0).addScaledVector(by, -by.x)
    if (bx.lengthSq() < 1e-6) bx.set(0, 0, 1).addScaledVector(by, -by.z)
    bx.normalize()
  } else flank(by, bx)
  bz.crossVectors(bx, by)
  node.position.copy(a)
  node.quaternion.setFromRotationMatrix(basis.makeBasis(bx, by, bz))
}

/** The mean pivot height the trunk tilts about, at unit scale. */
export function trunkHeight(member: CreatureMember): number {
  const legs = member.spec.species.legs
  if (!legs.length) return 0
  let mid = 0
  for (const leg of legs) mid += leg.hipY
  return mid / legs.length
}

const shin = new THREE.Vector3()

/**
 * Stand the third bone, `length` long, on `ankle`: along `stand`, folded `fold` forward, and leaning a share `t`
 * of the way to the hip. Sets `joint`, its upper end, and returns how far that is from the hip.
 */
function leanTo(t: number, length: number, stand: THREE.Vector3, fold: number): number {
  cannon.copy(stand).multiplyScalar(1 - t).addScaledVector(line, t)
  cannon.x += fold * (1 - t)
  return joint.copy(ankle).addScaledVector(cannon.normalize(), length).distanceTo(hip)
}

/** Lean it just as far as the other two bones need to reach it, and not in steps: a limb at full stretch must not jump. */
function raise(length: number, reach: number, stand: THREE.Vector3, fold: number): void {
  if (leanTo(.3, length, stand, fold) <= reach) return
  let near = .3, far = 1
  for (let k = 0; k < 16; k++) { const t = (near + far) / 2; if (leanTo(t, length, stand, fold) <= reach) far = t; else near = t }
  leanTo(far, length, stand, fold)
}

/**
 * How long a limb's two long bones may get before it leans its third: a knee or an elbow that is allowed to lock snaps as it
 * opens again. A leg that walks and a limb that is told where to go have to agree on it, or a paw jumps as it leaves its stance.
 */
const shy = (spec: LimbSpec) => .995 * (spec.upper + spec.lower - 1e-4)

/** Some direction square to `way`. */
function square(way: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  return Math.abs(way.x) < .9 ? out.set(1, 0, 0).addScaledVector(way, -way.x) : out.set(0, 1, 0).addScaledVector(way, -way.y)
}

/** Find the knee: two bones from `hip` towards `joint`, bent the way `pole` points. Returns how far they reach. */
function bendTo(spec: LimbSpec, pole: THREE.Vector3): number {
  line.subVectors(joint, hip)
  const d = Math.min(spec.upper + spec.lower - 1e-4, Math.max(Math.abs(spec.upper - spec.lower) + 1e-4, line.length()))
  line.normalize()
  pole.addScaledVector(line, -pole.dot(line))
  // Pointing straight along the limb it says nothing. Any side will do, as long as there is one.
  if (pole.lengthSq() < 1e-12) square(line, pole)
  pole.normalize()
  const along = (spec.upper * spec.upper - spec.lower * spec.lower + d * d) / (2 * d)
  knee.copy(hip).addScaledVector(line, along).addScaledVector(pole, Math.sqrt(Math.max(0, spec.upper * spec.upper - along * along)))
  return d
}

/**
 * Turn the way a knee points with its leg, from `hip` to `joint`. The knee of a leg that hangs points straight ahead. One that is
 * held out level, or stands higher than its hip, would find it on the other side as it passes, as a cub's legs do on the way over
 * its mother: there it keeps square to the leg in the plane of the flank. `walk` is how much of this is a walk, 0 to 1.
 */
function follow(pole: THREE.Vector3, walk: number): void {
  const long = joint.distanceTo(hip) || 1, down = (hip.y - joint.y) / long, ahead = (joint.x - hip.x) / long
  const level = walk * THREE.MathUtils.smoothstep(Math.hypot(ahead, Math.min(0, down)), .5, .8), { x, y } = pole
  pole.x += (x * down - y * ahead - x) * level
  pole.y += (x * ahead + y * down - y) * level
}

/** The bones of an arm or a leg, from the joint it hangs from: the lengths of its two long bones and what is below them. */
export interface LimbSpec {
  upper: number; lower: number
  /** A third length above the foot: a leg's cannon, a paw's long wrist. */
  cannon?: number
  /** How far up the last bone, from its own origin, the bone above it ends: a fetlock over a sole. A hand hangs from its origin. */
  ankle?: number
  /** It bends backwards, like an elbow, and not forwards, like a stifle. */
  fore: boolean
}

/** What a hand, a paw or a hoof is asked to do when it is not walking. All in the frame of the animal's root. */
export interface LimbGoal {
  /** Where its pad has to be, and how the last bone is turned there (`padTurn` makes one from the surface it lies on). */
  at: THREE.Vector3
  turn: THREE.Quaternion
  /** The point of the last bone, in its own frame, that goes to `at`: a palm, a heel, a toe. Its origin when left out. */
  pad?: THREE.Vector3
  /** The way the elbow or the knee points. Keep it well off the line from the hip to the goal, or the knee swings round. */
  pole: THREE.Vector3
  /**
   * How much of this is still a walk, 0 to 1: the knee then turns with the leg as a walking leg's does, on from `pole`, and
   * its bones face the way a walking leg's do. None when left out. A limb that takes over from a walk starts at 1, or its
   * bones spin round their own length as it does.
   */
  walk?: number
  /** How far the last bone may turn from the one above it, radians. */
  limit?: number
}

/** The turn of a foot whose sole lies on a surface facing `normal` and whose toes point as near `ahead` as that allows. */
export function padTurn(normal: THREE.Vector3, ahead: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  by.copy(normal).normalize()
  bx.copy(ahead).addScaledVector(by, -ahead.dot(by))
  if (bx.lengthSq() < 1e-8) square(by, bx)
  bx.normalize()
  return out.setFromRotationMatrix(basis.makeBasis(bx, by, bz.crossVectors(bx, by)))
}

const front = new THREE.Vector3()
const wrist = new THREE.Quaternion(), short = new THREE.Vector3(), held = new THREE.Quaternion(), out = new THREE.Vector3()

/**
 * Put a limb where it is wanted: a palm on a child's heel, a paw in the water, a hoof held up. The limb hangs
 * from wherever the body now is, and never stretches: when the goal is too far, the hand stops short on the way
 * there. Returns how far short, metres. After `applyCreatureLegs`, for a leg that has just been solved for
 * walking. To leave a stance, start from where `placeOf(limb.foot, root, ...)` says the foot is and move the goal.
 */
export function solveLimb(limb: Omit<LegJoints, 'cannon'> & { cannon?: THREE.Object3D }, root: THREE.Object3D, spec: LimbSpec, goal: LimbGoal): number {
  // A goal that is nowhere leaves the limb as it was, and out of the bones.
  if (!Number.isFinite(goal.at.x + goal.at.y + goal.at.z + goal.turn.x + goal.turn.y + goal.turn.z + goal.turn.w)) return Infinity
  const long = spec.cannon ?? 0, chained = limb.upper.parent !== root
  placeOf(limb.upper, root, hip)
  seat.copy(limb.upper.position)
  wrist.copy(goal.turn)
  const above = limb.cannon ?? limb.lower
  // Again when the wrist is at its limit: the hand then turns less than was asked, and its palm lies elsewhere.
  for (let n = 0; n < 3; n++) {
    sole.copy(goal.at)
    if (goal.pad) sole.sub(short.copy(goal.pad).applyQuaternion(wrist))
    heel.set(0, 1, 0).applyQuaternion(wrist)
    ankle.copy(sole).addScaledVector(heel, spec.ankle ?? 0)
    joint.copy(ankle)
    if (long) {
      line.subVectors(hip, ankle).normalize()
      // It stands as it does in a stride for as long as the pad lies on something a foot can stand on, so a leg
      // goes from walking to this without a jump. On anything steeper, a wall or a flank, it stands off the pad.
      const over = THREE.MathUtils.smoothstep(Math.acos(Math.min(1, Math.max(-1, heel.y))), TREAD_LIMIT, 2.2 * TREAD_LIMIT)
      raise(long, shy(spec), shin.copy(UP).lerp(heel, over).normalize(), 0)
    }
    pole.copy(goal.pole)
    if (goal.walk) follow(pole, goal.walk)
    const d = bendTo(spec, pole)
    // What the two bones cannot close is taken off the hand's end, along the same line.
    short.copy(hip).addScaledVector(line, d).sub(joint)
    joint.add(short); ankle.add(short); sole.add(short)
    // The bones keep one side out, square to the plane they bend in, however far the limb folds.
    if (spec.fore) out.crossVectors(pole, line).normalize()
    else out.crossVectors(line, pole).normalize()
    lay(limb.upper, hip, knee, goal.walk)
    lay(limb.lower, knee, joint, goal.walk)
    if (limb.cannon) lay(limb.cannon, joint, ankle, goal.walk)
    if (goal.limit === undefined) break
    held.copy(above.quaternion).invert().multiply(goal.turn)
    wrist.copy(above.quaternion).multiply(limitTurn(held, goal.limit))
    sole.copy(ankle).sub(short.set(0, spec.ankle ?? 0, 0).applyQuaternion(wrist))
  }
  limb.foot.position.copy(sole)
  limb.foot.quaternion.copy(wrist)
  if (chained) {
    hang(limb.upper, root); hang(limb.lower, root)
    if (limb.cannon) hang(limb.cannon, root)
    hang(limb.foot, root)
    limb.upper.position.copy(seat)
  }
  if (goal.pad) sole.add(short.copy(goal.pad).applyQuaternion(wrist))
  return sole.distanceTo(goal.at)
}

/** Aim a bone's -Y from `a` to `b` with its +Z as near `out` as that allows, or facing as in a walk for a share `walk` of the way. */
function lay(node: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, walk = 0): void {
  by.subVectors(a, b).normalize()
  bx.crossVectors(by, out)
  if (bx.lengthSq() < 1e-12) square(by, bx)
  bx.normalize()
  if (walk) bx.lerp(flank(by, front), walk).normalize() // both are square to the bone, and so is any mix
  bz.crossVectors(bx, by)
  node.position.copy(a)
  node.quaternion.setFromRotationMatrix(basis.makeBasis(bx, by, bz))
}

/**
 * Put one leg between its hip and its sole, both in the animal's frame. `fold` is how far the cannon folds,
 * forward positive, and `up` is the way the foot's own bone stands on the sole. A leg that is `alive` leans as far as it
 * has to and no further, so it never jumps. The pose skins are sculpted over keeps the steps they were sculpted with.
 */
function placeLeg(leg: LegJoints, spec: LegSpec, fold: number, up: THREE.Vector3, bend: Bend): void {
  const alive = bend === 'alive'
  ankle.copy(sole).addScaledVector(up, spec.ankle)
  line.subVectors(hip, ankle)
  const span = line.length()
  if (span > 1e-6) line.multiplyScalar(1 / span)
  else line.copy(UP)
  const reach = spec.upper + spec.lower - 1e-4
  if (alive) raise(spec.cannon, shy(spec), UP, fold)
  else for (let lean = .3; ; lean += .175) if (leanTo(Math.min(1, lean), spec.cannon, UP, fold) <= reach || lean >= 1) break
  pole.set(spec.fore ? -1 : 1, 0, 0)
  if (alive) follow(pole, 1)
  bendTo(spec, pole)
  aim(leg.upper, hip, knee, bend)
  aim(leg.lower, knee, joint, bend)
  aim(leg.cannon, joint, ankle, bend)
  leg.foot.position.copy(sole)
}

const above = new THREE.Matrix4(), local = new THREE.Matrix4()

/** Whether a leg hangs from a joint of the body, and has to wait for it. */
const waits = (leg: LegJoints, rig: CreatureRig) => leg.upper.parent !== rig.root

/** A bone's place was worked out in the animal's frame. Put it there from whatever joint the bone hangs from. */
function hang(node: THREE.Object3D, root: THREE.Object3D): void {
  above.identity()
  for (let at: THREE.Object3D | null = node.parent; at && at !== root; at = at.parent) {
    above.premultiply(local.compose(at.position, at.quaternion, at.scale))
  }
  local.compose(node.position, node.quaternion, ONE).premultiply(above.invert()).decompose(node.position, node.quaternion, node.scale)
}

/**
 * The pose a leg rests in: standing square on level ground, from the pivot in its spec. A skin that bends is
 * sculpted over it. For segments that are still the root's own children; `attach` them to one another after.
 */
export function standLeg(leg: LegJoints, spec: LegSpec): void {
  hip.set(spec.hipX, spec.hipY, spec.hipZ)
  sole.set(spec.footX, 0, spec.footZ)
  placeLeg(leg, spec, 0, UP, 'rest')
  leg.foot.quaternion.identity()
}

/** The pose's body: the animal's place and heading, and the pitch and roll of its trunk. Then its legs, unless they wait for the body to bend. */
export function applyCreaturePose(rig: CreatureRig, member: CreatureMember, pose: CreaturePose): void {
  const species = member.spec.species, scale = member.spec.scale
  if (!(scale > 0) || !Number.isFinite(scale)) return
  rig.root.position.set(pose.x, pose.y, pose.z)
  rig.root.rotation.y = pose.yaw
  rig.trunk.rotation.set(pose.roll, 0, pose.pitch)
  standsOn(rig.root, pose)
  solveLegs(rig, member, pose, false)
}

/**
 * The legs of a body that bends, solved from wherever its back and shoulder blades now are. Call it after the
 * animal's own `animate`. A body with a stiff trunk has its legs already, and this does nothing. The pose lowers
 * the body until every leg reaches from the trunk's own pivots, so let a hip wander a few centimetres, not more.
 */
export function applyCreatureLegs(rig: CreatureRig, member: CreatureMember, pose: CreaturePose): void {
  solveLegs(rig, member, pose, true)
}

function solveLegs(rig: CreatureRig, member: CreatureMember, pose: CreaturePose, chain: boolean): void {
  const species = member.spec.species, scale = member.spec.scale
  if (!(scale > 0) || !Number.isFinite(scale)) return
  const inv = 1 / scale
  // On its slope however far off it is: a pose that asks for the distance changes in the frame the camera crosses it.
  const { tread } = rig
  // Legs that are the root's own children, on a body that is told nothing of the ground: the meadow's animals.
  const bend: Bend = chain || tread ? 'alive' : 'stiff'
  for (let i = 0; i < rig.legs.length; i++) {
    const spec = species.legs[i], foot = pose.feet[i], leg = rig.legs[i]
    if (waits(leg, rig) !== chain) continue
    // Everything below is in the root's frame at unit scale.
    creatureHip(pose, member, i, world)
    let dx = world.x - pose.x, dz = world.z - pose.z
    hip.set((dx * pose.hx + dz * pose.hz) * inv, (world.y - pose.y) * inv, (dz * pose.hx - dx * pose.hz) * inv)
    seat.copy(leg.upper.position)
    if (chain) placeOf(leg.upper, rig.root, hip)
    dx = foot.x - pose.x; dz = foot.z - pose.z
    sole.set((dx * pose.hx + dz * pose.hz) * inv, (foot.y - pose.y) * inv, (dz * pose.hx - dx * pose.hz) * inv)
    // The cannon stands nearly upright under a planted foot and folds as the foot is carried:
    // a foreleg tucks its hoof back under the knee, a hind leg lets the hock trail.
    const lifted = Math.sin(Math.PI * foot.swing)
    // A planted foot lies on its slope. It leaves it as it lifts and turns to the next one before it lands.
    const lies = tread ? 1 - THREE.MathUtils.smoothstep(foot.swing, 0, .3) + THREE.MathUtils.smoothstep(foot.swing, .7, 1) : 0
    heel.copy(UP)
    if (tread && lies > 0) {
      const { up: face, lift } = underfoot(leg, tread, foot.x, foot.z, TREAD * scale)
      sole.y += lift * inv * lies
      heel.set(face.x * pose.hx + face.z * pose.hz, face.y, face.z * pose.hx - face.x * pose.hz)
      limitTurn(tilt.setFromUnitVectors(UP, heel), TREAD_LIMIT)
      if (lies < 1) tilt.slerp(IDENTITY, 1 - lies)
      heel.copy(UP).applyQuaternion(tilt)
    }
    placeLeg(leg, spec, (spec.fore ? rig.fold[0] : -rig.fold[1]) * lifted, heel, bend)
    const fx = foot.hx * pose.hx + foot.hz * pose.hz, fz = foot.hz * pose.hx - foot.hx * pose.hz
    // Toe down while the foot is carried, level as it lands.
    leg.foot.rotation.set(0, Math.atan2(-fz, fx), -(spec.fore ? .9 : .55) * lifted, 'YZX')
    if (tread && lies > 0) leg.foot.quaternion.premultiply(tilt)
    if (chain) {
      hang(leg.upper, rig.root); hang(leg.lower, rig.root); hang(leg.cannon, rig.root); hang(leg.foot, rig.root)
      leg.upper.position.copy(seat) // where it hangs is the body's to say, to the last bit
    }
  }
}

const centrePole = new THREE.Vector3(), trialPole = new THREE.Vector3(), offset = new THREE.Vector3()

/**
 * Look for room along an arched leg without changing its footfall. Inputs are in the
 * animal's frame. The callback returns the smaller clearance along the two bones in
 * metres. It may inspect the scratch knee but must not retain it or call the rig.
 *
 * Use the same knee circle as solveLimb. The first direction is up and out. Try both
 * sides of it within this leg's sector, nearer bends first. A narrow margin eases the
 * change before a bone would touch. Failure means the planner must try another step.
 */
export function chooseLimbPole(spec: LimbSpec, socket: THREE.Vector3, target: THREE.Vector3,
  direction: THREE.Vector3, clearance: (at: THREE.Vector3) => number): boolean {
  const span = socket.distanceTo(target)
  if (!(span > Math.abs(spec.upper - spec.lower) + 1e-4 && span < spec.upper + spec.lower - 1e-4)) return false
  hip.copy(socket)
  joint.copy(target)
  bendTo(spec, centrePole.copy(direction))
  const room = clearance(knee)
  // Keep the allowance smaller than a toe. Measuring an extra few centimetres
  // at the ankle would swivel a long knee just because the foot lifted.
  const margin = .012
  if (room >= margin) return true
  // Rotate only the radius about the hip to ankle axis. No second solve per trial.
  const along = offset.subVectors(knee, hip).dot(line)
  offset.addScaledVector(line, -along)
  const radius = offset.length()
  let best = 0, gap = room
  for (let i = 1; i <= 8; i++) {
    const angle = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * .16
    trialPole.copy(centrePole).applyAxisAngle(line, angle)
    knee.copy(hip).addScaledVector(line, along).addScaledVector(trialPole, radius)
    const free = clearance(knee)
    if (free > gap) { gap = free; best = angle }
    if (gap >= margin) break
  }
  if (gap < 0 || !Number.isFinite(gap)) return false
  if (best) {
    const turn = best * (1 - THREE.MathUtils.smoothstep(room, 0, margin))
    trialPole.copy(centrePole).applyAxisAngle(line, turn)
    knee.copy(hip).addScaledVector(line, along).addScaledVector(trialPole, radius)
    if (clearance(knee) < 0) trialPole.copy(centrePole).applyAxisAngle(line, best)
    direction.copy(trialPole)
  }
  return true
}
