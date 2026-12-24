import type * as THREE from 'three/webgpu'
import type { Coat } from '../../worldFauna/sculpt'

export interface SkimmerPose {
  /** Wing wave phase, radians. */
  ripple: number
  /** Wave strength from 0 (still) to 1. */
  amplitude: number
  /** Bank in radians, positive lowers the right wing. */
  bank: number
  /** 0 in flight, 1 lying flat on the sand. */
  settle: number
  /** Gaze in radians, positive to the right. */
  look: number
  /** 0 open, 1 closed. */
  blink: number
}

export interface TumblerPose {
  /** 0 open, 1 a ball, taking precedence over the other poses. */
  curl: number
  /** Roll angle in radians, increasing for forward travel. */
  roll: number
  /** Trot phase in radians and stride strength from 0 to 1. */
  stride: number
  trot: number
  /** 0 on four feet, 1 upright on the hind pair. */
  stand: number
  /** Look right and look up in radians. */
  yaw: number
  pitch: number
  /** 0 open, 1 closed. */
  blink: number
}

export interface SkimmerModel {
  readonly span: number
  readonly length: number
  readonly eyes: readonly THREE.Object3D[]
  pose(p: SkimmerPose): void
}

export interface TumblerModel {
  readonly length: number
  readonly radius: number
  readonly nose: THREE.Object3D
  pose(p: TumblerPose): void
}

export type SkimmerBuilder = (ctx: Coat, root: THREE.Group) => SkimmerModel
export type TumblerBuilder = (ctx: Coat, root: THREE.Group) => TumblerModel
