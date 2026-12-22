/**
 * Ground animals (issue #762): turn a pose from `pose.ts` into joint transforms.
 *
 * A leg is three rigid segments and a foot, each its own scene node: shoulder or hip pivot,
 * forearm or gaskin, cannon, hoof. Only matrices change from frame to frame; no vertex is
 * rewritten and nothing is uploaded. The foot is put exactly on the pose's footfall, the cannon
 * is set by the phase of the step, and the two long bones above it are solved to close the gap
 * to the pivot, folding back at the elbow and forward at the stifle as a deer's do.
 *
 * Segment nodes are children of the animal's root (position, heading and scale from the
 * pose), not of its tilting trunk, so a planted foot stays planted while the trunk pitches.
 * Each segment's mesh hangs down its local -Y from its upper joint, with +X forward.
 */
import * as THREE from 'three/webgpu'
import type { CreatureMember } from './plan'
import { creatureHip, type CreaturePose } from './pose'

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
}

const hip = new THREE.Vector3(), ankle = new THREE.Vector3(), joint = new THREE.Vector3(), knee = new THREE.Vector3()
const line = new THREE.Vector3(), cannon = new THREE.Vector3(), pole = new THREE.Vector3()
const bx = new THREE.Vector3(), by = new THREE.Vector3(), bz = new THREE.Vector3()
const basis = new THREE.Matrix4(), world = { x: 0, y: 0, z: 0 }
const UP = new THREE.Vector3(0, 1, 0)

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

export function applyCreaturePose(rig: CreatureRig, member: CreatureMember, pose: CreaturePose): void {
  const species = member.spec.species, scale = member.spec.scale
  if (!(scale > 0) || !Number.isFinite(scale)) return
  const inv = 1 / scale
  rig.root.position.set(pose.x, pose.y, pose.z)
  rig.root.rotation.y = pose.yaw
  rig.trunk.rotation.set(pose.roll, 0, pose.pitch)
  for (let i = 0; i < rig.legs.length; i++) {
    const spec = species.legs[i], foot = pose.feet[i], leg = rig.legs[i]
    // Everything below is in the root's frame at unit scale.
    creatureHip(pose, member, i, world)
    let dx = world.x - pose.x, dz = world.z - pose.z
    hip.set((dx * pose.hx + dz * pose.hz) * inv, (world.y - pose.y) * inv, (dz * pose.hx - dx * pose.hz) * inv)
    dx = foot.x - pose.x; dz = foot.z - pose.z
    const sx = (dx * pose.hx + dz * pose.hz) * inv, sy = (foot.y - pose.y) * inv, sz = (dz * pose.hx - dx * pose.hz) * inv
    ankle.set(sx, sy + spec.ankle, sz)
    line.subVectors(hip, ankle)
    const span = line.length()
    if (span > 1e-6) line.multiplyScalar(1 / span)
    else line.copy(UP)
    // The cannon stands nearly upright under a planted foot and folds as the foot is carried:
    // a foreleg tucks its hoof back under the knee, a hind leg lets the hock trail.
    const lifted = Math.sin(Math.PI * foot.swing)
    const fold = (spec.fore ? rig.fold[0] : -rig.fold[1]) * lifted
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
    leg.foot.position.set(sx, sy, sz)
    const fx = foot.hx * pose.hx + foot.hz * pose.hz, fz = foot.hz * pose.hx - foot.hx * pose.hz
    // Toe down while the foot is carried, level as it lands.
    leg.foot.rotation.set(0, Math.atan2(-fz, fx), -(spec.fore ? .9 : .55) * lifted, 'YZX')
  }
}
