import type * as THREE from 'three/webgpu'
import type { Coat, Ground } from '../../worldFauna/sculpt'
import type { Print } from './limb'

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

export type BirdBuilder = (ctx: Coat, root: THREE.Group) => BirdModel

// The flight fields match the SKY contract structurally so this branch can
// also be built without the flight recipe mounted.
export interface HeronPose extends BirdPose {
  prints?: readonly Print[]
  balance?: number
  dip?: number
  stretch?: number
  step?: number
  restLeg?: number
  ruffle?: number
  shake?: number
}
export interface HeronModel extends BirdModel {
  pose(p: HeronPose, t: number): void
}

export interface CapybaraPose {
  earPerk?: number
  prints?: readonly Print[]
  /** Height of the bank or bed, in the same local frame as the feet. */
  ground?: Ground
  passenger?: number
  gallop?: number
  climb?: number
  doze?: number
  headYaw: number
  headPitch: number
  blink: number
  stride: number
  gait: number
  loaf: number
  float: number
  side: number
}

export interface TreeFrogPose {
  headYaw: number
  headPitch: number
  blink: number
  crouch: number
  leap: number
  cling: number
  call: number
}

export interface MireModel<P> {
  pose(p: P, t: number): void
  readonly length: number
  readonly stand: number
  readonly nose: THREE.Object3D
  readonly halfExtents: THREE.Vector3
}
export interface CapybaraModel extends MireModel<CapybaraPose> {
  readonly perch: THREE.Object3D
  readonly waterline: number
}
export type MireBuilder<T> = (ctx: Coat, scale?: number) => {root: THREE.Group, model: T}
