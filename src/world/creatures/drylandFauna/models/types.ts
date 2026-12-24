import type { Group, Object3D } from 'three/webgpu'
import type { Coat } from '../../worldFauna/sculpt'

/** Radians, positive yaw looks right, positive pitch looks up. Blink is 0 open to 1 closed. */
export interface Gaze {
  yaw: number
  pitch: number
  blink: number
}

export interface FennecPose extends Gaze {
  stride: number
  trot: number
  sit: number
  dig: number
  curl: number
  earLeft: number
  earRight: number
}

export interface JerboaPose extends Gaze {
  hop: number
  phase: number
  upright: number
  groom: number
}

export interface OwlPose extends Gaze {
  bob: number
  flight: number
  flap: number
  stretchLeft: number
  stretchRight: number
}

export interface PrairieDogPose extends Gaze {
  stride: number
  walk: number
  stand: number
  yip: number
  greet: number
}

export interface DrylandModel<P> {
  /** Reachable muzzle or bill tip for the behavior layer. */
  readonly nose: Object3D
  /** Resting nose to tail length in metres, excluding whiskers. */
  readonly length: number
  pose(p: P): void
}

export type DrylandBuilder<P> = (ctx: Coat, root: Group) => DrylandModel<P>
