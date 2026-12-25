/**
 * Alpine's small residents as clients of the ground animal system (`world/creatures`, #762):
 * a pair of cottontails, a chipmunk and the beaver on the bank. Lengths are metres at unit
 * scale in the body frame: +X forward, +Y up from the ground, +Z right. Legs are listed fore
 * right, fore left, hind right, hind left, as for the deer (species.ts).
 *
 * The rabbits and the chipmunk bound: the fore feet land one after the other, the hind feet
 * swing through and land ahead of where the body was, and the body is airborne for the span
 * `bound` names. The beaver waddles in a lateral walk.
 *
 * Nothing here reacts to a player except the quiet-visit glance in index.ts. There is no
 * flee, flinch or fear behaviour (owner, 18 December 2026).
 */
import type { CreatureMember, GroupSpec, LegSpec, SpeciesSpec } from '../plan'
import type { CreaturePose } from '../pose'
import { homeIn, type FaunaFrame } from './species'

const pair = (fore: Omit<LegSpec, 'hipZ' | 'footZ'>, hind: Omit<LegSpec, 'hipZ' | 'footZ'>,
  foreZ: [number, number], hindZ: [number, number]): LegSpec[] => [
  { ...fore, hipZ: foreZ[0], footZ: foreZ[1] }, { ...fore, hipZ: -foreZ[0], footZ: -foreZ[1] },
  { ...hind, hipZ: hindZ[0], footZ: hindZ[1] }, { ...hind, hipZ: -hindZ[0], footZ: -hindZ[1] },
]

// The hind `footX` is the heel: a rabbit's long hind paw lies forward of it on the ground.
export const COTTONTAIL: SpeciesSpec = {
  legs: pair(
    { hipX: .083, hipY: .12, upper: .061, lower: .067, cannon: .025, ankle: .008, footX: .043, fore: true },
    { hipX: -.09, hipY: .1, upper: .07, lower: .085, cannon: .035, ankle: .012, footX: -.1, fore: false },
    [.035, .029], [.05, .061]),
  radius: .17,
  // A slow hop: fore feet down one after the other, hind feet swing through and the body
  // sails for the last quarter of the stride.
  walk: { phases: [0, .05, .45, .47], duty: .28, stride: .36, speed: .55, lift: .05, bob: .042, bobRate: 1, rock: .18,
    ramp: .25, bound: { at: .75, span: .25, surge: .5 } },
  fast: { phases: [0, .08, .5, .53], duty: .22, stride: .52, speed: 1.5, lift: .05, bob: .05, bobRate: 1, rock: .24,
    ramp: .3, bound: { at: .75, span: .25, surge: .6 } },
  turnRadius: .25,
  hurryOver: 2.5,
}

// A kit has a shorter barrel and stands lower even after allowing for size.
const KIT: SpeciesSpec = {
  ...COTTONTAIL,
  // Shorter hops let the kit keep pace without overextending its forelegs.
  walk: { ...COTTONTAIL.walk, stride: .31 },
  fast: { ...COTTONTAIL.fast, stride: .44 },
  legs: pair(
    { hipX: .067, hipY: .102, upper: .058, lower: .059, cannon: .023, ankle: .008, footX: .032, fore: true },
    { hipX: -.075, hipY: .088, upper: .064, lower: .073, cannon: .029, ankle: .011, footX: -.09, fore: false },
    [.033, .028], [.049, .058]),
}

export const CHIPMUNK: SpeciesSpec = {
  legs: pair(
    { hipX: .039, hipY: .04, upper: .024, lower: .029, cannon: .011, ankle: .004, footX: .049, fore: true },
    { hipX: -.044, hipY: .041, upper: .03, lower: .035, cannon: .015, ankle: .005, footX: -.056, fore: false },
    [.016, .017], [.022, .025]),
  radius: .1,
  // Scurrying is a quick bound with a blink of a start and a blink of a stop.
  walk: { phases: [0, .06, .48, .5], duty: .3, stride: .14, speed: 1.1, lift: .018, bob: .012, bobRate: 1, rock: .15,
    ramp: .12, bound: { at: .8, span: .2, surge: .4 } },
  fast: { phases: [0, .06, .5, .52], duty: .25, stride: .2, speed: 2, lift: .022, bob: .016, bobRate: 1, rock: .18,
    ramp: .12, bound: { at: .77, span: .23, surge: .45 } },
  turnRadius: .12,
  hurryOver: 1.2,
}

/**
 * How far the bank beaver's body rides above its first sculpt, metres. On film its belly slid
 * along the ground and its legs read as stubs; this much keeps daylight under it at mid-stride.
 */
export const BEAVER_RISE = .05

export const BEAVER: SpeciesSpec = {
  legs: pair(
    // Forepaws under the shoulders (footX), so the stride stays within the legs.
    { hipX: .13, hipY: .15 + BEAVER_RISE, upper: .095, lower: .125, cannon: .03, ankle: .01, footX: .165, fore: true },
    { hipX: -.19, hipY: .16 + BEAVER_RISE, upper: .1, lower: .13, cannon: .045, ankle: .02, footX: -.17, fore: false },
    [.09, .095], [.12, .13]),
  radius: .38,
  // A lateral walk, low and rolling, and a hurried version of it.
  walk: { phases: [.75, .25, .5, 0], duty: .7, stride: .2, speed: .28, lift: .03, bob: .008, bobRate: 2, rock: 0, ramp: .6 },
  fast: { phases: [0, .5, .5, 0], duty: .55, stride: .3, speed: .55, lift: .04, bob: .015, bobRate: 2, rock: 0, ramp: .5 },
  turnRadius: .35,
  hurryOver: 4,
}

// Group ids seed each plan; the deer family is 1.
export const SIERRA_COTTONTAILS: GroupSpec = {
  id: 2,
  // The strip of meadow between the arrival pad and the lake shore.
  home: { x: -6, z: -3, radius: 5 },
  // The adult leads; the kit sets off a moment later at its shoulder.
  members: [
    { species: COTTONTAIL, scale: 1, lag: 0, side: 0 },
    { species: KIT, scale: .71, lag: .5, side: .22 },
  ],
  stops: 6,
  drinks: false,
  linger: [8, 20],
  cell: .15,
  reach: 2.6,
  maxSlope: .5,
  // Seen when its stops are in short grass (with the world's `cover`).
  sparse: 1,
}

export const SIERRA_CHIPMUNK: GroupSpec = {
  id: 3,
  home: { x: -13, z: 0, radius: 3 },
  members: [{ species: CHIPMUNK, scale: 1, lag: 0, side: 0 }],
  stops: 7,
  drinks: false,
  // Stop and go is the whole character.
  linger: [1.5, 6],
  cell: .1,
  reach: 2.2,
  maxSlope: .55,
  sparse: 1,
}

export const SIERRA_BANK_BEAVER: GroupSpec = {
  id: 4,
  home: { x: 5, z: -8, radius: 5 },
  members: [{ species: BEAVER, scale: 1, lag: 0, side: 0 }],
  stops: 4,
  // Its shore stop is where it gnaws and grooms at the water's edge.
  drinks: true,
  linger: [10, 24],
  cell: .2,
  reach: 5,
  maxSlope: .38,
}

/** The small groups with frame-local homes: the world at revision 0. Place them with `smallGroupsIn`. */
export const SIERRA_SMALL_GROUPS = [SIERRA_COTTONTAILS, SIERRA_CHIPMUNK, SIERRA_BANK_BEAVER] as const

/** The small groups' homes carried into a world by its basin frame. */
export function smallGroupsIn(frame: FaunaFrame): GroupSpec[] {
  return SIERRA_SMALL_GROUPS.map(spec => homeIn(frame, spec))
}

/**
 * The swimming beaver: no legs, so no footfalls; it rides the lake's surface. Its stops are
 * places to float and chew its willow sprig. It never hurries.
 */
export const SWIMMING_BEAVER: SpeciesSpec = {
  legs: [],
  radius: .45,
  walk: { phases: [], duty: .5, stride: .6, speed: .3, lift: 0, bob: 0, bobRate: 1, rock: 0, ramp: 2.5 },
  fast: { phases: [], duty: .5, stride: .6, speed: .3, lift: 0, bob: 0, bobRate: 1, rock: 0, ramp: 2.5 },
  turnRadius: 1.4,
  hurryOver: Infinity,
}

/** The swimming beaver's round on the lake, centred on the lane it used to swim. */
export function swimmingBeaverGroup(home: { x: number; z: number }): GroupSpec {
  return {
    id: 5,
    home: { x: home.x, z: home.z, radius: 9 },
    members: [{ species: SWIMMING_BEAVER, scale: 1, lag: 0, side: 0 }],
    stops: 4,
    drinks: false,
    linger: [5, 14],
    cell: .5,
    reach: 8,
    maxSlope: 1,
    // Deep enough for the body and both ripples of its wake.
    swim: .5,
  }
}

/**
 * Where the swimming beaver lives: the first clear, submerged lane by the inlet, searched in
 * the frame's local coordinates (the inlet mouth is local (0, -40) and its water flows to local
 * -z), so the lane turns and moves with the basin. The first rows are today's search exactly;
 * if none of them is deep enough, it looks further out along the line to the lake's centre.
 */
export function swimHome(land: (x: number, z: number) => number, frame: FaunaFrame, waterY = 0): { x: number; z: number } | undefined {
  // Each candidate wants open water 9 m along the lane and about 4.4 m across it.
  const deep = (at: { x: number; z: number }) => {
    for (let i = -4; i <= 4; i++) {
      for (const dz of [-1.55,0,1.55,2.85]) {
        const d = frame.dirToWorld({ x: i, z: dz })
        if (!(land(at.x+d.x,at.z+d.z) < waterY - .5)) return false
      }
    }
    return true
  }
  for (const z of [-18,-21,-24,-28,-33,-40,-48,-60]) {
    for (const x of [4,0,-4,9,-10]) {
      const at = frame.toWorld({ x, z })
      if (deep(at)) return at
    }
  }
  const { inlet, lake } = frame
  for (const f of [.15, .3, .45, .6, .8, 1.0]) {
    const at = { x: inlet.x + (lake.centre.x - inlet.x) * f, z: inlet.z + (lake.centre.z - inlet.z) * f }
    if (deep(at)) return at
  }
  for (const [ox, oz] of [[8, 0], [-8, 0], [0, 8], [0, -8]]) {
    const at = { x: lake.centre.x + ox, z: lake.centre.z + oz }
    if (deep(at)) return at
  }
}

const smooth01 = (x: number) => !(x > 0) ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)

/**
 * A lingering animal's lookout, 0 to 1: every 17 to 23 seconds it rises for about four. Read
 * from the room clock and the member's seed only, so every player sees the same rabbit sit up
 * at the same moment. It waits until the animal has settled after arriving and is down again
 * well before it sets off.
 */
export function lookout(t: number, seed: number, since: number, until: number): number {
  if (!Number.isFinite(t) || !Number.isFinite(since) || !Number.isFinite(until)) return 0
  const s = seed >>> 0, period = 17 + s % 7
  const w = ((t + s % 101) % period + period) % period
  const up = smooth01(w / .9) * (1 - smooth01((w - 4.2) / 1.1))
  return up * smooth01(since - 2.5) * smooth01(until - 3)
}

/**
 * A waddle: the trunk rolls onto the side whose feet are planted, once each way per stride,
 * and settles as the animal pulls up. Display only, like `sitUp`.
 */
export function waddle(pose: CreaturePose, amount: number, pace: number): void {
  if (!Number.isFinite(amount + pace + pose.stride)) return
  pose.roll += amount * pace * Math.sin(2 * Math.PI * pose.stride)
}

/**
 * Rear up by `angle` radians about the hind hips and carry the fore paws towards `paw` (a
 * point in the body frame at unit scale, before rising) by `lift`, 0 to 1. The hind feet and
 * hips stay where they are, so only the front of the animal moves. For display only: call it
 * on a pose from `creaturePose` between that and `applyCreaturePose`, never on a moving pose.
 */
export function sitUp(pose: CreaturePose, member: CreatureMember, angle: number, lift: number,
  paw: readonly [number, number], spread = .7, roll = 0): void {
  if (!Number.isFinite(angle) || !Number.isFinite(lift)) return
  if (!(angle > 1e-4) && !(lift > 1e-4)) return
  const legs = member.spec.species.legs, scale = member.spec.scale
  if (!legs.length || !(scale > 0) || !Number.isFinite(scale)) return
  let mid = 0, hx = 0, hy = 0, hind = 0
  for (const leg of legs) {
    mid += leg.hipY
    if (!leg.fore) { hx += leg.hipX; hy += leg.hipY; hind++ }
  }
  if (!hind) return
  mid /= legs.length; hx /= hind; hy = hy / hind - mid
  const p0 = pose.pitch, p1 = p0 + angle
  const c0 = Math.cos(p0), s0 = Math.sin(p0), c1 = Math.cos(p1), s1 = Math.sin(p1)
  // Keep the hind hip pivot fixed in the world while the trunk pitches about its middle.
  const dx = ((hx * c0 - hy * s0) - (hx * c1 - hy * s1)) * scale
  const dy = ((hx * s0 + hy * c0) - (hx * s1 + hy * c1)) * scale
  // The trunk's roll turns the height part of that shift partly sideways.
  const cr = Math.cos(pose.roll), sr = Math.sin(pose.roll)
  pose.x += dx * pose.hx - dy * sr * pose.hz; pose.z += dx * pose.hz + dy * sr * pose.hx; pose.y += dy * cr
  pose.pitch = p1
  const clampedLift = Math.min(1, Math.max(0, lift))
  if (!(clampedLift > 1e-4)) return
  const lx = paw[0], ly = paw[1] - mid
  const px = (lx * c1 - ly * s1) * scale, py = (lx * s1 + ly * c1) * scale
  // The rig folds a paw by the sine of its swing: fold it as far as it is lifted.
  const swing = Math.asin(clampedLift) / Math.PI
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i], foot = pose.feet[i]
    if (!leg.fore) continue
    const z = leg.footZ * spread * scale
    const tx = pose.x + px * pose.hx - z * pose.hz, tz = pose.z + px * pose.hz + z * pose.hx
    const ty = pose.y + mid * scale + py - leg.ankle * scale + roll * z
    foot.x += (tx - foot.x) * clampedLift; foot.y += (ty - foot.y) * clampedLift; foot.z += (tz - foot.z) * clampedLift
    foot.stance = 0; foot.swing = swing; foot.lift = foot.y - pose.y
  }
}
