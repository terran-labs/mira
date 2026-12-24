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
import { limitTurn, placeOf } from './chain'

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
  /** The ground its feet lie flat on, up to `TREAD_LIMIT`. Without it a planted foot stays level. */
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
/** The slope last felt under each foot. A planted foot stays where it is, and so does its slope. */
const felt = new WeakMap<LegJoints, { ground?: CreatureGround; x: number; z: number; up: THREE.Vector3 }>()

/** The gentler of the slopes to either side: at the lip of a ledge a foot lies on the ledge, not over the drop. */
const slope = (before: number, here: number, after: number, reach: number) => {
  const a = (here - before) / reach, b = (after - here) / reach
  return a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b
}

/** Which way the ground faces under a foot, in the world. */
function underfoot(leg: LegJoints, ground: CreatureGround, x: number, z: number, reach: number): THREE.Vector3 {
  let at = felt.get(leg)
  if (!at) felt.set(leg, at = { x: NaN, z: NaN, up: new THREE.Vector3(0, 1, 0) })
  if (at.ground === ground && at.x === x && at.z === z) return at.up
  at.ground = ground; at.x = x; at.z = z
  const here = ground(x, z)
  at.up.set(-slope(ground(x - reach, z), here, ground(x + reach, z), reach), 1, -slope(ground(x, z - reach), here, ground(x, z + reach), reach))
  if (!Number.isFinite(at.up.x + at.up.z)) at.up.copy(UP)
  return at.up.normalize()
}

/** Aim a segment's -Y from `a` to `b`, keeping its +X as near forward as the bone allows. */
function aim(node: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3): void {
  by.subVectors(a, b).normalize()
  bx.set(1, 0, 0).addScaledVector(by, -by.x)
  if (bx.lengthSq() < 1e-6) bx.set(0, 0, 1).addScaledVector(by, -by.z)
  bx.normalize()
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

/**
 * Put one leg between its hip and its sole, both in the animal's frame. `fold` is how far the cannon folds,
 * forward positive, and `up` is the way the foot's own bone stands on the sole.
 */
function placeLeg(leg: LegJoints, spec: LegSpec, fold: number, up: THREE.Vector3): void {
  ankle.copy(sole).addScaledVector(up, spec.ankle)
  line.subVectors(hip, ankle)
  const span = line.length()
  if (span > 1e-6) line.multiplyScalar(1 / span)
  else line.copy(UP)
  const reach = spec.upper + spec.lower - 1e-4
  for (let lean = .3; ; lean += .175) {
    const t = Math.min(1, lean)
    cannon.copy(UP).multiplyScalar(1 - t).addScaledVector(line, t)
    cannon.x += fold * (1 - t)
    cannon.normalize()
    joint.copy(ankle).addScaledVector(cannon, spec.cannon)
    if (t >= 1 || joint.distanceTo(hip) <= reach) break
  }
  line.subVectors(joint, hip)
  const d = Math.min(reach, Math.max(Math.abs(spec.upper - spec.lower) + 1e-4, line.length()))
  line.normalize()
  pole.set(spec.fore ? -1 : 1, 0, 0).addScaledVector(line, -(spec.fore ? -line.x : line.x)).normalize()
  const along = (spec.upper * spec.upper - spec.lower * spec.lower + d * d) / (2 * d)
  knee.copy(hip).addScaledVector(line, along).addScaledVector(pole, Math.sqrt(Math.max(0, spec.upper * spec.upper - along * along)))
  aim(leg.upper, hip, knee)
  aim(leg.lower, knee, joint)
  aim(leg.cannon, joint, ankle)
  leg.foot.position.copy(sole)
}

const above = new THREE.Matrix4(), local = new THREE.Matrix4()

/** Whether an animal's legs hang from joints of its body, and have to wait for them. */
const inChain = (rig: CreatureRig) => rig.legs.length > 0 && rig.legs[0].upper.parent !== rig.root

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
  placeLeg(leg, spec, 0, UP)
  leg.foot.quaternion.identity()
}

/** The pose's body: the animal's place and heading, and the pitch and roll of its trunk. Then its legs, unless they wait for the body to bend. */
export function applyCreaturePose(rig: CreatureRig, member: CreatureMember, pose: CreaturePose): void {
  const species = member.spec.species, scale = member.spec.scale
  if (!(scale > 0) || !Number.isFinite(scale)) return
  rig.root.position.set(pose.x, pose.y, pose.z)
  rig.root.rotation.y = pose.yaw
  rig.trunk.rotation.set(pose.roll, 0, pose.pitch)
  if (!inChain(rig)) solveLegs(rig, member, pose)
}

/**
 * The legs of a body that bends, solved from wherever its back and shoulder blades now are. Call it after the
 * animal's own `animate`. A body with a stiff trunk has its legs already, and this does nothing. The pose lowers
 * the body until every leg reaches from the trunk's own pivots, so let a hip wander a few centimetres, not more.
 */
export function applyCreatureLegs(rig: CreatureRig, member: CreatureMember, pose: CreaturePose): void {
  if (inChain(rig)) solveLegs(rig, member, pose)
}

function solveLegs(rig: CreatureRig, member: CreatureMember, pose: CreaturePose): void {
  const species = member.spec.species, scale = member.spec.scale
  if (!(scale > 0) || !Number.isFinite(scale)) return
  const inv = 1 / scale, chain = inChain(rig)
  // Far off, a hoof is a pixel or two.
  const tread = rig.root.userData.level === 2 ? undefined : rig.tread
  for (let i = 0; i < rig.legs.length; i++) {
    const spec = species.legs[i], foot = pose.feet[i], leg = rig.legs[i]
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
      const face = underfoot(leg, tread, foot.x, foot.z, TREAD * scale)
      heel.set(face.x * pose.hx + face.z * pose.hz, face.y, face.z * pose.hx - face.x * pose.hz)
      limitTurn(tilt.setFromUnitVectors(UP, heel), TREAD_LIMIT)
      if (lies < 1) tilt.slerp(IDENTITY, 1 - lies)
      heel.copy(UP).applyQuaternion(tilt)
    }
    placeLeg(leg, spec, (spec.fore ? rig.fold[0] : -rig.fold[1]) * lifted, heel)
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
