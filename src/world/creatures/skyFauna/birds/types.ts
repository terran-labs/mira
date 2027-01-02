/** What a bird model takes and gives (issue #863). The flight code sets a `BirdPose` each frame. */
import type * as THREE from 'three/webgpu'
import type { SliceStep } from '../../../../core/sliced'
import type { Coat } from '../../worldFauna/sculpt'

/** Everything the flight code sets each frame. All fields are always finite. */
export interface BirdPose {
  /** 0 wings folded against the body (perched) .. 1 fully spread flat (soaring). */
  spread: number
  /** 0 straight wing .. 1 wrist drawn back into an M (fast glide). Meaningful while spread > 0.5. */
  flex: number
  /** 0 .. 1 wings pulled tight to the body in a teardrop for a stoop. Overrides spread and flex as it rises. */
  tuck: number
  /** Wing stroke, -1 bottom of the downstroke .. +1 top of the upstroke; 0 is level. The outer wing lags the inner. */
  flap: number
  /** Signed stroke cue from -1 to 1, scaled by flapping effort. Positive
   * as flap rises, zero at each turn. Dimensionless, in phase with the room clock. */
  strokeSpeed?: number
  /** Resting upward angle of the spread wings in radians (an eagle holds a slight V, about 0.1). */
  dihedral: number
  /** 0 tail closed .. 1 tail fanned. */
  tail: number
  /** Tail roll about the body axis in radians, for steering (+ lowers the right edge). */
  tailTwist: number
  /** Tail pitch in radians (+ tail down, braking). */
  tailPitch: number
  /** Head turn in radians, yaw (+ to the right) and pitch (+ down), relative to the body. */
  headYaw: number
  headPitch: number
  /** 0 legs tucked under the tail in flight .. 1 extended down (landing, perched, walking). */
  legs: number
  /** 0 toes open .. 1 closed round a perch. */
  grip: number
  /** 0 upright perched stance .. 1 body horizontal (about to take off, or flying). */
  level: number
  /** Leg compression over planted feet, before pushing off and just after landing. */
  crouch?: number
  /** Stride phase for hopping or walking on the ground (ravens), radians; ignored unless legs is 1. */
  stride: number
  /** 0 beak closed .. 1 open (a call, or a raven holding a stick). */
  beak: number
}

export interface BirdModel {
  /** Apply a pose. `t` is seconds, for small autonomous life (blink, feather ruffle, breathing). */
  pose(p: BirdPose, t: number): void
  /** Wing tip to wing tip in metres at spread 1. */
  readonly span: number
  /** Beak tip to tail tip in metres. */
  readonly length: number
  /** Where the feet grip, in root space, at legs 1, grip 1, level 0 (the perched stance). The flight code puts this point on the perch. */
  readonly perch: THREE.Vector3
  /** Root-space point at the tip of the beak, to carry a stick. */
  readonly beakTip: THREE.Object3D
}

export type BirdBuilder = ((ctx: Coat, root: THREE.Group) => BirdModel) & {
  steps?: (ctx: Coat, root: THREE.Group) => Generator<SliceStep, BirdModel>
}
