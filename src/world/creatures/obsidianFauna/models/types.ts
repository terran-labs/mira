import type * as THREE from 'three/webgpu'
import type { Coat } from '../../worldFauna/sculpt'
import type { LegSpec } from '../../plan'
import type { CreatureRig } from '../../rig'

/** Everything the Emberling's behaviour sets each frame, apart from its legs (the rig's). All finite. */
export interface EmberlingLook {
  /** Speed against cruise, 0 standing .. 1 running. Carries the body more level and the tail straighter. */
  pace: number
  /** Head turn relative to the body, radians: yaw (+ to its right), pitch (+ nose down). Yaw reaches +-1.9 (it looks back over its shoulder). */
  headYaw: number
  headPitch: number
  /** Head roll, radians, +-0.7: the quizzical tilt. Rolls about the snout axis at the skull, not the neck base. */
  tilt: number
  /** 0 neck drawn into a tight S, head low over the shoulders .. 1 neck stretched tall like a periscope. 0.45 is the carry. */
  neck: number
  /** Head slides fore (+) and aft (-) along the body axis by this many metres (+-0.06) with no rotation: the neck S absorbs it. Used to hold the head still in the world while the body walks under it. */
  thrust: number
  /** Nose to the ground, 0 .. 1: neck and head reach down until `nose` touches y = 0 at 1 (sniffing, dust bath). Wins over `neck`. */
  dip: number
  /** Crest feathers flat (0) .. fanned up (1). */
  crest: number
  /** Tail base swing, radians: yaw (+ tip to its right, +-0.9) and pitch (+ tip up, -0.5 .. 0.9). Each later segment adds the same again times 0.6, so the tail curves. */
  tailYaw: number
  tailPitch: number
  /** 0 .. 1: the tail curls forward round the animal's right side until its fan lies over the snout of a curled sleeper. At 1, with `curl` 1, fan and snout touch. */
  tailWrap: number
  /** 0 standing carriage .. 1 curled to sleep: body settles onto folded legs (I lower the trunk; you tuck neck, head and arms so the animal is a compact loaf no longer than 0.5 m and no taller than 0.24 m). */
  curl: number
  /** Feathers sleek (0) .. puffed (1): body, neck and thigh parts swell by up to 12 percent. */
  fluff: number
  /** Arms folded against the flank (0) .. held out and down for balance or a dust-bath shuffle (1). */
  arms: number
  /** Arm flutter, -1 .. 1, added on top of `arms` (a quick shake). */
  armFlap: number
  /** Mouth closed (0) .. open (1): a chirp or a yawn. No teeth show. */
  jaw: number
  /** Eyes open (0) .. closed (1). The model blinks by itself from `t` while this is 0. */
  sleep: number
}

export interface EmberlingModel {
  /** Legs, root and trunk for `creatures/rig.ts`, exactly as `muleDeer` returns them. `fold` is yours to tune. */
  readonly rig: CreatureRig
  /** Apply a look. `t` is seconds, only for small autonomous life (blink, breathing, feather settle). */
  pose(look: EmberlingLook, t: number): void
  /** Nodes at the snout tip and between the eyes, for aiming and for tests. */
  readonly nose: THREE.Object3D
  readonly eyes: THREE.Object3D
  /** Snout tip to tail tip in metres at unit scale, standing, tail straight. */
  readonly length: number
}

/** `variant` 0..4 picks one of five individuals: small differences in crest shape and accent placement, same budgets. */
export type EmberlingBuilder = (ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number, variant: number) => EmberlingModel

/** Everything the flight and roost code sets each frame. Field names match the birds' pose where the meaning is the same. All finite. */
export interface GlasswingPose {
  /** 0 wings folded .. 1 fully spread (soaring). */
  spread: number
  /** 0 straight wing .. 1 wrist drawn back (fast glide). */
  flex: number
  /** Wing stroke, -1 bottom of the downstroke .. +1 top of the upstroke. The outer wing lags the inner. */
  flap: number
  /** Resting upward angle of the spread wings, radians (it soars in a shallow V, about 0.12). */
  dihedral: number
  /** Membrane billow, 0 taut .. 1 bellied full of rising air (each panel cups upward). */
  billow: number
  /** Head turn relative to the body, radians: yaw (+ right), pitch (+ down). */
  headYaw: number
  headPitch: number
  /** Head roll, radians, +-0.6. */
  tilt: number
  /** 0 neck straight ahead (flight) .. 1 neck in a relaxed S. */
  neck: number
  /** 0 legs trailing flat behind in flight .. 1 legs extended to grip. */
  legs: number
  /** 0 toes open .. 1 closed round a perch. */
  grip: number
  /** 0 flying or standing .. 1 hanging head down from its feet with the wings wrapped round the body like a folded cloak. Overrides spread as it rises. At 1 the animal fits a cylinder 0.5 m across and 1.25 m long below `perch`. */
  hang: number
  /** Beak closed (0) .. open (1). */
  beak: number
  /** Eyes open (0) .. closed (1). */
  sleep: number
}

export interface GlasswingModel {
  pose(p: GlasswingPose, t: number): void
  /** Wing tip to wing tip at spread 1, metres. */
  readonly span: number
  /** Beak tip to the end of the trailing legs, metres. */
  readonly length: number
  /** Where the feet grip, in root space, at legs 1, grip 1. The roost code puts this point on the shard. */
  readonly perch: THREE.Vector3
  readonly nose: THREE.Object3D
  readonly eyes: THREE.Object3D
}

export type GlasswingBuilder = (ctx: Coat, root: THREE.Group, variant: number) => GlasswingModel
