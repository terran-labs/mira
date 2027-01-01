import type * as THREE from 'three/webgpu'
import type { PoseFade } from '../../fade'
import type { Coat } from '../../worldFauna/sculpt'

/** Shared by every ice animal. All fields always finite. Angles in radians. */
export interface IceHeadPose {
  /** Head turn relative to the body: yaw + to the right, pitch + nose down, roll + right ear down. */
  headYaw: number
  headPitch: number
  headRoll: number
  /** 0 eyes open .. 1 closed (blink, doze). */
  blink: number
}

export interface PenguinPose extends IceHeadPose {
  /** Only the part of the root rotation due to the ice underfoot. */
  bankPitch?: number
  bankRoll?: number
  /** 0 upright standing/waddling .. 1 body horizontal (tobogganing on the belly, or swimming). */
  prone: number
  /** Walk phase radians; the body rocks side to side with it (the waddle). Ignored above prone 0.5. */
  stride: number
  /** 0 standing still .. 1 full waddle amplitude. */
  gait: number
  /** Flipper stroke -1 down .. +1 up, both flippers together (swimming, or pushing a toboggan). */
  flap: number
  /** Flippers held out from the body for balance, 0 at the sides .. 1 straight out. */
  flipperSpread: number
  /** Feet kicking behind while tobogganing, phase radians; 0 amplitude when kick = 0. */
  kickPhase: number
  kick: number
  /** Bill 0 closed .. 1 open (a call). */
  bill: number
  /** 0 neutral .. 1 the head-up "ecstatic" display: bill to the sky, flippers out (a happy greeting). */
  display: number
}

/**
 * The part of one hump, as fractions of its turn, in which the chest is thrown forward with the
 * weight on the hips. The seal's body advances only then (`sealAt`); the model's wave is timed to it.
 */
export const SEAL_THROW: readonly [number, number] = [.45, .8]

export interface SealPose extends IceHeadPose {
  /** Body bend in the horizontal plane, + curving the tail to the right (a lazy side-curl or a swim beat). */
  bend: number
  /** Swim stroke phase radians; hind flippers sweep side to side with it. Amplitude by `stroke`. */
  strokePhase: number
  stroke: number
  /** Whole-body arch, + head and tail lifted ("banana" pose while lounging). */
  arch: number
  /**
   * 0 .. 1 the hitch across the ice, one hump for each turn of `humpPhase` (radians). The chest
   * goes down and plants, the back humps as the hips are drawn up under it, the weight rocks onto
   * the hips and the chest is thrown forward and lands. The hump travels front to back. The model
   * raises itself by what the joints need, so chest or hips stay on the ice throughout.
   */
  hump: number
  humpPhase: number
  /** Fore flippers: 0 along the body .. 1 lifted out (a lazy scratch or a wave). Left and right apart. */
  foreL: number
  foreR: number
  /** Fore flipper scratch wiggle phase radians (only shown while fore > 0.3). */
  scratch: number
  /** 0 mouth closed .. 1 a wide sleepy yawn. */
  yawn: number
}

export interface WhalePose extends IceHeadPose {
  /** Fluke stroke phase radians; the travelling wave runs head to fluke. Amplitude by `stroke`. */
  strokePhase: number
  stroke: number
  /** Body bend in the horizontal plane (+ tail to the right) for turns. */
  bend: number
  /** Body bend in the vertical plane (+ head and tail up) for spy-hopping and arching to blow. */
  arch: number
  /** The beluga lifts its chest while its tail trails down the ice shelf. */
  shelfRise?: number
  /** Flippers: rotation out from the body, 0 tucked .. 1 spread. Left and right apart. */
  flipperL: number
  flipperR: number
  /** Melon shape change, -1 flattened .. +1 bulged (belugas change melon shape when they vocalise). */
  melon: number
  /** 0 mouth closed .. 1 lips pursed into an O (blowing a bubble ring). */
  purse: number
  /** Blowhole 0 closed .. 1 open (breathing at the surface). */
  blowhole: number
}

export interface FoxPose extends IceHeadPose {
  /** Gait phase radians and blend: 0 stand, 0.5 trot, 1 bound (gallop). */
  stride: number
  gait: number
  /** 0 standing .. 1 crouched low (stalking a sound, or curled to sleep with curl below). */
  crouch: number
  /** 0 .. 1 the mousing leap: hind legs extended and body arched nose-down, forepaws together ahead. */
  pounce: number
  /** 0 .. 1 curled into a ball with the tail over the nose (sleeping). Overrides crouch. */
  curl: number
  /** Tail: lift (-1 down .. +1 straight up) and sway (+ to the right). */
  tailLift: number
  tailSway: number
  /** Ears: 0 relaxed .. 1 pricked forward (listening). */
  ears: number
  /** 0 .. 1 the playful "bow": forequarters down, hindquarters and tail up. */
  playBow: number
  /** Powder left on the nose as the fox shakes itself out of a snow dive. */
  snow?: number
}

export interface IceModel<P> {
  /** Apply a pose. `t` is seconds, for your own small life (breathing, ear flicks, whisker twitch). */
  pose(p: P, t: number): void
  /** Nose to tail tip (fluke notch for the whales), metres at scale 1. */
  readonly length: number
  /** Root-space height of the soles below the root at prone 0 / stand (walkers); 0 for whales. */
  readonly stand: number
  /** Root-space point at the nose tip (bubble rings, curiosity sniffs). */
  readonly nose: THREE.Object3D
  /** Half extents of a box that holds the animal at rest, for the force field and terrain clearance. */
  readonly halfExtents: THREE.Vector3
  /** For an animal that changes from one pose to another at once. `pose` carries it; whoever drives the animal begins it. */
  readonly fade?: PoseFade
}

export interface IceModelBuild<P> {
  model: IceModel<P>
  root: THREE.Group
}

export type IceBuilder<P> = (ctx: Coat, scale?: number) => IceModelBuild<P>
