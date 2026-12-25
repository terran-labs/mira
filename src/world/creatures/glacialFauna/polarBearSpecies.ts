/**
 * Polar bears of the Glacial world (#1012) as clients of the ground animal system
 * (`world/creatures`). Lengths are metres at unit scale in the body frame: +X forward, +Y up from
 * the ground, +Z right. Legs are listed fore right, fore left, hind right, hind left, as
 * `worldFauna/species.ts` documents.
 *
 * A bear walks on the whole sole. The rig's third bone (the deer's cannon) is here the short
 * wrist or heel that stands over the paw, and `ankle` is the height of the paw itself.
 *
 * Animals never show fear (AGENTS.md), so there is no fast gait to flee with: `fast` is only a
 * brisker walk, every foot still on the ground in turn, and `hurryOver` is Infinity so a leader
 * never chooses it. A cub following its mother is the one animal that uses `fast`, because the
 * planner makes followers match the leader's speed.
 *
 * Every stride below keeps inside its legs' reach on level ground, so the body does not dip to
 * find its feet: with the foot planted for `duty * stride`, the pivot travels half of that either
 * side of the sole, and sqrt((hipY - ankle)^2 + (duty * stride / 2)^2) stays under the bones' sum.
 */
import type { SpeciesSpec } from '../plan'

// The adult: about 1.3 m at the shoulder and 2.4 m from nose to rump. The pivots sit inside the
// chest and the haunch, and the bones are a little longer than the standing height, so the legs
// stand bent like a bear's and never lock.
const fore = { hipX: .58, hipY: .95, upper: .42, lower: .44, cannon: .14, ankle: .09, footX: .60, fore: true }
const hind = { hipX: -.60, hipY: .97, upper: .42, lower: .44, cannon: .16, ankle: .08, footX: -.62, fore: false }

export const POLAR_BEAR: SpeciesSpec = {
  legs: [
    { ...fore, hipZ: .21, footZ: .24 }, { ...fore, hipZ: -.21, footZ: -.24 },
    { ...hind, hipZ: .20, footZ: .22 }, { ...hind, hipZ: -.20, footZ: -.22 },
  ],
  radius: 1.25,
  // A slow lateral-sequence amble, close to a pace: left hind, left fore soon after it, then the
  // right pair. Long planted steps, low feet, a little roll and no hurry.
  walk: { phases: [.68, .18, .5, 0], duty: .66, stride: 1.2, speed: 1.1, lift: .085, bob: .012, bobRate: 2, rock: .008, ramp: 1.5 },
  // The same walk, a touch brisker. Never chosen by a leader (`hurryOver` below).
  fast: { phases: [.7, .2, .5, 0], duty: .6, stride: 1.4, speed: 1.5, lift: .1, bob: .016, bobRate: 2, rock: .012, ramp: 1.5 },
  turnRadius: 1.6,
  hurryOver: Infinity,
}

// A cub, drawn at a scale of about 0.42: shorter in the leg and the back than its mother, wide in
// the stance, and bent enough at elbow and knee to toddle.
const cubFore = { hipX: .50, hipY: .80, upper: .37, lower: .37, cannon: .13, ankle: .10, footX: .51, fore: true }
const cubHind = { hipX: -.50, hipY: .80, upper: .37, lower: .37, cannon: .13, ankle: .10, footX: -.52, fore: false }

export const POLAR_CUB: SpeciesSpec = {
  legs: [
    { ...cubFore, hipZ: .20, footZ: .25 }, { ...cubFore, hipZ: -.20, footZ: -.25 },
    { ...cubHind, hipZ: .20, footZ: .25 }, { ...cubHind, hipZ: -.20, footZ: -.25 },
  ],
  radius: 1.05,
  // On its own a cub potters: about 0.55 m/s at scale 0.42.
  walk: { phases: [.68, .18, .5, 0], duty: .64, stride: 1.0, speed: 1.3, lift: .1, bob: .02, bobRate: 2, rock: .02, ramp: .9 },
  // Keeping up with its mother: a quick toddle, still a walk with every foot down in turn and no
  // bound. 2.75 m/s at unit scale is 1.16 m/s at scale 0.42, a little over her 1.1 m/s, at
  // not quite two strides a second.
  fast: { phases: [.7, .2, .5, 0], duty: .54, stride: 1.5, speed: 2.75, lift: .12, bob: .03, bobRate: 2, rock: .03, ramp: .8 },
  turnRadius: 1.2,
  hurryOver: Infinity,
}
