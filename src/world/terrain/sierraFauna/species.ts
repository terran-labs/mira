/**
 * Sierra residents as clients of the ground animal system (`world/creatures`). Lengths are
 * metres at unit scale in the body frame: +X forward, +Y up from the ground, +Z right. Legs
 * are listed fore right, fore left, hind right, hind left.
 */
import type { GroupSpec, SpeciesSpec } from '../../creatures/plan'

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

/** Where the arrival pad is kept clear of animals, local Sierra metres. */
export const SIERRA_PAD_KEEP_OUT = { x: 0, z: 23, radius: 9.5 }

export const SIERRA_DEER_FAMILY: GroupSpec = {
  id: 1,
  home: { x: 9, z: 3, radius: 40 },
  // The doe leads. Her fawn dawdles and trots to catch up; the buck follows at his own pace.
  members: [
    { species: MULE_DEER, scale: .91, lag: 0, hurries: false },
    { species: MULE_DEER, scale: .57, lag: 1.6, hurries: true },
    { species: MULE_DEER, scale: 1.01, lag: 2.6, hurries: false },
  ],
  stops: 5,
  drinks: true,
  linger: [9, 20],
  cell: .5,
  reach: 22,
  maxSlope: .36,
}
