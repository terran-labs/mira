import * as THREE from 'three/webgpu'
import { limitTurn, placeOf } from '../chain'
import type { CreaturePose, CreatureGround } from '../pose'
import { padTurn, solveLimb } from '../rig'
import { smooth } from '../worldFauna/sculpt'
import type { LegSpec } from '../plan'
import type { YetiLook } from './yeti'
import type { YetiSkeleton } from './yetiSkeleton'
import type { YetiCue } from './yetiLife'

const V = THREE.Vector3
const at = new V(), fingers = new V(), palm = new V(), pole = new V()
const turn = new THREE.Quaternion(), saved = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()]

/** The soft pad, in the palm's own frame. Fingers point down at rest and curl towards +X. */
export function palmPad(b: YetiSkeleton, out: THREE.Vector3) {
  return out.set(.101, -.126, 0).multiplyScalar(b.spec.upper / .64)
}

const pad = new V(), reached = new V(), allowed = new THREE.Quaternion()
const roll = new THREE.Quaternion(), longAxis = new V(0, 1, 0)
const wristLimit = 2.45
const handTarget = { at, turn, pad, pole, limit: undefined as number | undefined }
type Arm = YetiSkeleton['arms'][number]

/** Fade into the solve from the current gesture. Never move the joint at the top of the arm. */
export function hold(b: YetiSkeleton, arm: Arm, goal: THREE.Vector3, facing: THREE.Quaternion,
  elbow: THREE.Vector3, weight: number, pronation = 0) {
  const { upper, lower, foot } = arm
  if (weight < 1) {
    saved[0].copy(upper.quaternion)
    saved[1].copy(lower.quaternion)
    saved[2].copy(foot.quaternion)
  }
  const target = handTarget
  target.at = goal
  target.turn = facing
  palmPad(b, pad)
  target.pole = elbow
  target.limit = pronation ? undefined : wristLimit
  let missed = solveLimb(arm, b.root, b.spec, target)
  if (pronation) {
    // The elbow plane fixes the forearm's bend but leaves its long axis free.
    // Roll it before limiting the wrist, or a palm warming by the fire can
    // pass through a half turn and hit the opposite stop in one frame.
    roll.setFromAxisAngle(longAxis, pronation)
    lower.quaternion.multiply(roll)
    foot.quaternion.premultiply(roll.invert())
    limitTurn(foot.quaternion, wristLimit)
  }
  // When the wrist hits its limit, use the angle it actually reached. Only
  // accept a correction within the width of the pad, never lengthen an arm.
  if (!pronation && missed > .0001 && missed < .1) {
    placeOf(foot, b.root, reached, allowed)
    target.turn = allowed
    missed = solveLimb(arm, b.root, b.spec, target)
  }
  if (weight < 1) {
    upper.quaternion.slerp(saved[0], 1 - weight)
    lower.quaternion.slerp(saved[1], 1 - weight)
    if (pronation) {
      // Both poses are inside the wrist stops. Interpolate on the side
      // containing neutral, even if the shorter path would go through a stop.
      const q = foot.quaternion, rest = saved[2], k = rest.w < 0 ? weight - 1 : 1 - weight
      q.set(q.x * weight + rest.x * k, q.y * weight + rest.y * k,
        q.z * weight + rest.z * k, q.w * weight + rest.w * k).normalize()
    } else foot.quaternion.slerp(saved[2], 1 - weight)
  }
  return missed
}

export function pressSnow(t: number, look: YetiLook) {
  const phase = t % 12
  return smooth(phase, 1, 2.4) * (1 - smooth(phase, 3.6, 4.8)) * smooth(look.sit, .86, 1) * (1 - look.huddle)
}

const shoulder = new V(), chest = new V(), frame = new THREE.Quaternion()

/** Map an adult's palm displacement from the shoulder to each walker's
 * own reach. The ordinary knee pose remains underneath a fading gesture. */
export function campHands(b: YetiSkeleton, cue: YetiCue) {
  if (!cue.left.weight && !cue.right.weight) return
  placeOf(b.chest, b.root, chest, frame)
  const reach = b.spec.upper / .64
  for (const arm of b.arms) {
    const { s } = arm, hand = s > 0 ? cue.right : cue.left
    if (!(hand.weight > 0)) continue
    placeOf(arm.upper, b.chest, shoulder)
    at.set(hand.x, hand.y - .14, hand.z - s*.62).multiplyScalar(reach).add(shoulder)
      .applyQuaternion(frame).add(chest)
    palm.set(hand.palm.x, hand.palm.y, hand.palm.z).normalize()
    // The fingers point up on the open sign, forward near the fire.
    fingers.set(-.52, -1, s*.18)
    fingers.addScaledVector(palm, -palm.dot(fingers))
    padTurn(fingers, palm, turn).premultiply(frame)
    pole.set(-.19, -.85, s*.92).applyQuaternion(frame)
    hold(b, arm, at, turn, pole, Math.min(1, hand.weight), -s * Math.PI / 2)
    arm.fingers.rotation.z *= 1 - .88 * hand.weight
  }
}

const walked = [0, 1, 2, 3].map(() => ({ at: new V(), turn: new THREE.Quaternion() }))

/** The footfall solver points the knee forward. Sitting brings the heel
 * almost straight ahead of the hip, so steer the knee up before it can turn
 * inward. Keep the exact heel position and angle from the walk.
 * A foot the walk still holds in the air has its heel tucked, and this solve
 * stands the heel up. Such a leg eases from one to the other as it folds. */
export function foldKnees(b: YetiSkeleton, legs: readonly LegSpec[], sit: number) {
  const fold = smooth(sit, .2, .82)
  if (!fold) return
  for (const [i, limb] of b.limbs.entries()) {
    const spec = legs[i]
    placeOf(limb.foot, b.root, at, turn)
    pole.set(1 - .8 * fold, 1.2 * fold, Math.sign(spec.hipZ) * .58 * fold)
    const weight = fold / (fold + limb.aloft * (1 - fold))
    if (weight === 1) {
      solveLimb(limb, b.root, spec, { at, turn, pole })
      continue
    }
    const bones = [limb.upper, limb.lower, limb.cannon, limb.foot]
    for (const [j, bone] of bones.entries()) {
      walked[j].at.copy(bone.position)
      walked[j].turn.copy(bone.quaternion)
    }
    solveLimb(limb, b.root, spec, { at, turn, pole })
    for (const [j, bone] of bones.entries()) {
      bone.position.lerp(walked[j].at, 1 - weight)
      bone.quaternion.slerp(walked[j].turn, 1 - weight)
    }
  }
}

/** The knee is known only after the feet are down. Lift one palm away to pat a
 * single point in the snow, then turn it up under the chin to see what stuck. */
export function restHands(b: YetiSkeleton, look: YetiLook, pose: CreaturePose, t: number, ground?: CreatureGround) {
  const settle = smooth(look.sit, .45, .92) * (1 - look.huddle)
  if (!settle) return
  const scale = b.root.scale.x
  for (const arm of b.arms) {
    const { s } = arm
    const weight = settle * (s > 0 ? 1 - look.wave : 1)
    if (!weight) continue
    placeOf(b.limbs[s > 0 ? 0 : 1].lower, b.root, at)
    palm.set(-.57, -.58, -s*.54).normalize()
    at.addScaledVector(palm, -.164)
    fingers.set(-.74, .36, s*.58)
    padTurn(fingers, palm, turn)
    pole.set(-.12, -.71, s)
    hold(b, arm, at, turn, pole, weight)
    if (!look.pat || !ground || s < 0) continue
    const press = pressSnow(t, look)
    const study = smooth(t % 12, 3.7, 5) * (1 - smooth(t % 12, 6, 7.5))
    if (study) {
      at.set(.61, 1.62, .28)
      padTurn(fingers.set(-.21, -.59, .76), palm.set(-.42, .86, .1), turn)
      hold(b, arm, at, turn, pole, weight * study)
    }
    if (!press) continue
    const { x, z, hx, hz } = pose
    const px = .38, pz = .79, d = .07 * scale
    const gx = x + scale * (hx * px - hz * pz), gz = z + scale * (hz * px + hx * pz)
    const dx = (ground(gx + d, gz) - ground(gx - d, gz)) / (2 * d)
    const dz = (ground(gx, gz + d) - ground(gx, gz - d)) / (2 * d)
    at.set(px, (ground(gx, gz) - pose.y) / scale, pz)
    if (!Number.isFinite(at.y + dx + dz) || Math.hypot(dx, dz) > .38) continue
    palm.set(hx * dx + hz * dz, -1, hx * dz - hz * dx).normalize()
    fingers.set(-.66, 0, .76)
    fingers.addScaledVector(palm, -fingers.dot(palm))
    padTurn(fingers, palm, turn)
    pole.set(-.41, -.19, 1)
    arm.fingers.rotation.z *= 1 - press
    hold(b, arm, at, turn, pole, weight * press)
  }
}
