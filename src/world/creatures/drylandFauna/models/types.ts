import type { Group, Object3D } from 'three/webgpu'
import type { Coat } from '../../worldFauna/sculpt'

/** Radians, positive yaw looks right, positive pitch looks up. Blink is 0 open to 1 closed. */
export interface Gaze {
  yaw: number
  pitch: number
  blink: number
}

export interface Slope {
  slopeX?: number
  slopeZ?: number
}

/** Local route distances in centimetres and turns in radians. The lab
 * can still pose a stationary animal without supplying a world route. */
export interface Route extends Slope {
  travel?: number
  strides?: number
  distance?: number
  arc?: number
  turn?: number
}

export interface FennecPose extends Gaze, Route {
  recline?: number
  frontStretch?: number
  backStretch?: number
  spring?: number
  gather?: number
  push?: number
  land?: number
  flick?: number
  stride: number
  trot: number
  sit: number
  dig: number
  curl: number
  earLeft: number
  earRight: number
}

export interface JerboaPose extends Gaze, Slope {
  steer?: number
  earSettle?: number
  tuftLift?: number
  hop: number
  phase: number
  upright: number
  groom: number
}

export interface OwlPose extends Gaze {
  bob: number
  flight: number
  /** How far the wings are out, 0 to 1. They open on the ground, before it flies. Never less than `flight`. */
  open?: number
  flap: number
  stretchLeft: number
  stretchRight: number
}

export interface PrairieDogPose extends Gaze, Route {
  stride: number
  walk: number
  stand: number
  yip: number
  greet: number
  tilt?: number
}

export interface DrylandModel<P> {
  /** Reachable muzzle or bill tip for the behavior layer. */
  readonly nose: Object3D
  /** Resting nose to tail length in metres, excluding whiskers. */
  readonly length: number
  pose(p: P): void
}

export type DrylandBuilder<P> = (ctx: Coat, root: Group) => DrylandModel<P>
