/**
 * Sierra residents as clients of the ground animal system (`world/creatures`). Lengths are
 * metres at unit scale in the body frame: +X forward, +Y up from the ground, +Z right. Legs
 * are listed fore right, fore left, hind right, hind left.
 */
import type { GroupSpec, SpeciesSpec } from '../plan'
import { sierraBasinFrame, type SierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { defaultTerrainSettings } from '../../terrain/settings'

/**
 * What the fauna reads from the basin frame (sierraBasinFrame.ts). Every home below is a
 * frame-local point, today's fixed coordinates, sent through `toWorld`; at revision 0 the frame
 * is the identity, so every saved world keeps its animals exactly where they were.
 */
export type FaunaFrame = Pick<SierraBasinFrame, 'origin' | 'toWorld' | 'toLocal' | 'dirToWorld' | 'pad' | 'inlet' | 'lake'>

let identity: FaunaFrame | undefined
/** The revision 0 frame: local is world. Built once, by the frame module itself. */
export function identityFaunaFrame(): FaunaFrame {
  return identity ??= sierraBasinFrame({ seed: 0, settings: { ...defaultTerrainSettings(), alpineRevision: 0 }, size: 2048 })
}

/** A group's home: its frame-local centre carried into the world, radius unchanged. */
export function homeIn(frame: FaunaFrame, spec: GroupSpec): GroupSpec {
  return { ...spec, home: { ...frame.toWorld(spec.home), radius: spec.home.radius } }
}

// The shoulder pivot sits inside the chest and the hip inside the haunch, so the long bones
// fold in a Z as a deer's do and a stride never straightens them.
const fore = { hipX: .36, hipY: .84, upper: .27, lower: .32, cannon: .26, ankle: .06, footX: .35, fore: true }
const hind = { hipX: -.37, hipY: .86, upper: .27, lower: .31, cannon: .30, ankle: .06, footX: -.396, fore: false }

export const MULE_DEER: SpeciesSpec = {
  legs: [
    { ...fore, hipZ: .08, footZ: .119 }, { ...fore, hipZ: -.08, footZ: -.119 },
    { ...hind, hipZ: .085, footZ: .128 }, { ...hind, hipZ: -.085, footZ: -.128 },
  ],
  radius: .72,
  // Lateral sequence walk: left hind, left fore, right hind, right fore.
  walk: { phases: [.75, .25, .5, 0], duty: .64, stride: .78, speed: .95, lift: .09, bob: .006, bobRate: 2, rock: 0 },
  // Trot: diagonal pairs together.
  fast: { phases: [0, .5, .5, 0], duty: .46, stride: 1.22, speed: 2.2, lift: .13, bob: .018, bobRate: 2, rock: 0 },
  turnRadius: 1.1,
  hurryOver: 14,
}

/**
 * The arrival pad and its apron, kept clear of animals (SIERRA_PAD in sierraForest.ts), at
 * revision 0. Animals keep further off than plants do: the frame's own keepOut is the plants'.
 */
export const SIERRA_PAD_KEEP_OUT = { x: 0, z: 24, radius: 26 }

/** The pad keep-out in a frame: the frame's pad, and the wider of its keep-out and the animals'. */
export function padKeepOut(frame: FaunaFrame): { x: number; z: number; radius: number } {
  return { x: frame.pad.x, z: frame.pad.z, radius: Math.max(frame.pad.keepOut, SIERRA_PAD_KEEP_OUT.radius) }
}

/** The deer family. `home` is frame-local (and the world at revision 0): see `homeIn`. */
export const SIERRA_DEER_FAMILY: GroupSpec = {
  id: 1,
  home: { x: 18, z: -6, radius: 44 },
  // The doe leads. Her fawn sets off a moment late and trots to keep up; the buck follows.
  members: [
    { species: MULE_DEER, scale: .91, lag: 0, side: 0 },
    { species: MULE_DEER, scale: .57, lag: 1.6, side: .95 },
    { species: MULE_DEER, scale: 1.01, lag: 3.6, side: 2.1 },
  ],
  stops: 5,
  drinks: true,
  linger: [16, 32],
  cell: .5,
  reach: 22,
  maxSlope: .36,
  canopy: 5,
}
