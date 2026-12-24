/**
 * A Yeti (#1012), sculpted from the same lofts, coat and joints as the deer (worldFauna/deer.ts)
 * and driven by the same rig, on two legs. The owner, 24 December 2026: "an adorable, fairly large
 * family of Yeti-like creatures".
 *
 * Adorable comes from proportion and movement, not from drawing style (docs/ART-STYLE.md): a round
 * belly under heavy shoulders, short legs, hands that reach below the knee, a large head set low with a
 * small bare face and wide-set dark eyes, and a long coat that hangs and hides the joints. The
 * young have a head far too big for them and a shorter trunk. Every form is a smooth loft; nothing
 * is faceted, outlined or flat shaded.
 *
 * Metres at unit scale (a grown adult about 2.8 m) in the body frame: +X forward, +Y up from the
 * ground, +Z right. An upward loft's first radius runs front to back and its second side to side;
 * its `top` paint coordinate is +1 at the back and -1 at the front.
 */
import * as THREE from 'three/webgpu'
import type { Coat, Paint } from '../worldFauna/sculpt'
import type { CreatureMember, LegSpec } from '../plan'
import type { CreaturePose } from '../pose'
import type { CreatureRig, LegJoints } from '../rig'
import { joint, sides, color, mix, smooth } from '../worldFauna/sculpt'
import type { Sculpt } from '../worldFauna/sculpt'
import { Lean } from './lean'
import type { YetiAge } from './yetiSpecies'

export const YETI_LOOK_COUNT = 3

interface Palette {
  /** The coat, the paler fur of the back and crown, the shaded underfur, and a darker mantle over the shoulders. */
  fur: THREE.Color; pale: THREE.Color; under: THREE.Color; mantle: THREE.Color
  /** Bare skin of the face, hands and soles, and its lighter middle. */
  skin: THREE.Color; skinLight: THREE.Color
  /** The darker rim of the face and the lighter skin around the eyes and mouth. */
  face: THREE.Color; faceLight: THREE.Color
  /** How much of the mantle shows, 0 to 1. */
  mantled: number
  /** A fuller ruff round the face, and a rounder build, as scales. */
  ruff: number; round: number
}

// The snow fills in most of the shadows. Give the roots their own colour so a lock
// still reads against the next layer of coat in the light of the midday sky.
const LOOKS: readonly Palette[] = [
  // Wind-weathered charcoal skin inside a hood of ivory fur.
  { fur: color(0xc7bfaf), pale: color(0xede7d8), under: color(0x756c63), mantle: color(0x998d7e),
    skin: color(0x493f3d), skinLight: color(0x786862), face: color(0x433d3b), faceLight: color(0x927c6b),
    mantled: .45, ruff: 1, round: 1 },
  // A fuller silver ruff and a blue-grey face.
  { fur: color(0xa5b2bf), pale: color(0xe3e7ed), under: color(0x586479), mantle: color(0x737e94),
    skin: color(0x333b4b), skinLight: color(0x637285), face: color(0x637c93), faceLight: color(0xb5ccdb),
    mantled: .6, ruff: 1.12, round: 1.05 },
  // Tan cheeks, honey guard hairs and a dark saddle.
  { fur: color(0xc6a77b), pale: color(0xf0dfc2), under: color(0x795939), mantle: color(0x876039),
    skin: color(0x453431), skinLight: color(0x886453), face: color(0x986953), faceLight: color(0xe0b88c),
    mantled: .85, ruff: 1.04, round: 1.02 },
]

interface Build {
  /** Height of the trunk above the hips against an adult's, and its girth. */
  tall: number; girth: number
  /** Head and eye size against an adult's. */
  head: number; eye: number
  /** Arm length against an adult's, and how long the coat hangs, metres. */
  arm: number; shag: number
  /** How far it carries its head forward and down, and how grey its face fur has gone, 0 to 1. */
  stoop: number; grey: number
}

const BUILDS: Readonly<Record<YetiAge | 'baby', Build>> = {
  elder: { tall: .96, girth: 1.04, head: .98, eye: .95, arm: 1, shag: .073, stoop: 1, grey: 1 },
  adult: { tall: 1, girth: 1, head: 1, eye: 1, arm: 1, shag: .057, stoop: .25, grey: 0 },
  adolescent: { tall: .95, girth: .86, head: 1.14, eye: 1.1, arm: .95, shag: .052, stoop: 0, grey: 0 },
  young: { tall: .76, girth: 1.06, head: 1.5, eye: 1.3, arm: .795, shag: .061, stoop: 0, grey: 0 },
  baby: { tall: .72, girth: 1.1, head: 1.62, eye: 1.38, arm: .735, shag: .063, stoop: 0, grey: 0 },
}

const HIP = 1.05, SHOULDER = 2.14, UPPER_ARM = .72, FOREARM = .735

export interface YetiLook {
  /** Head up and turned to something, 0 to 1, and where, radians from straight ahead. */
  alert: number
  turn: number
  /** How fast it is going against its cruise, 0 to 1, and strides walked. */
  pace: number
  stride: number
  /** Sitting in the snow, 0 to 1. */
  sit: number
  /** A young one playing: hopping, arms up, turning about, 0 to 1. */
  play: number
  /** A slow wave with one raised arm, 0 to 1. */
  wave: number
  /** Head tipped to one side, -1 to 1. */
  tilt: number
  /** Drawn in against the weather: head down, arms folded across the chest, 0 to 1. */
  huddle: number
  /** Hands up at its shoulders, holding the feet of the child it carries, 0 to 1. */
  carry: number
}

export const yetiLookAtRest = (): YetiLook => ({ alert: 0, turn: 0, pace: 0, stride: 0, sit: 0, play: 0, wave: 0, tilt: 0, huddle: 0, carry: 0 })

export interface Yeti {
  rig: CreatureRig
  animate(t: number, look: YetiLook): void
  /** Lowers the hips and brings the feet forward for a sit. Run it on a pose before the rig is applied. */
  posture(pose: CreaturePose, member: CreatureMember, look: YetiLook, ground?: (x: number, z: number) => number): void
  /** On its shoulders, where a carried child sits. */
  seat: THREE.Object3D
}

// A lock starts under the coat, swells out of it, then curls back towards the
// next layer. The small fringe is for close views. The curve survives without it.
function lock(part: Sculpt, rows: number[][], look: Palette, across: [number, number, number] = [0, 0, 1]) {
  // Rounder than it is wide by half again at most, and close to the coat's own colour: as thin
  // pale plates these read as armour, not hair. The longer fringe breaks the outline.
  const full = rows.map(([x, y, z, d, w]) => [x, y, z, Math.max(d, w * .5), w])
  part.loft(full, (p, h, f, t) => {
    const ridge = mix(look.fur, look.pale, .16 * (1 - f * f))
    return mix(ridge, look.under, .3 * (1 - smooth(t, .08, .52)) + .22 * f * f + .16 * t * t)
  }, { rings: 10, steps: 2, axis: across, grain: 1.6, coat: .05, direction: 1 })
}

function yetiHead(ctx: Coat, neck: THREE.Group, look: Palette, build: Build) {
  const head = joint(neck, 'Skull', .09 + .04 * build.stoop, .14)
  head.scale.setScalar(build.head)
  const skull = new Lean(ctx, head, 'Crown and ruff')
  const face = new Lean(ctx, head, 'Bare face')
  const wet = new Lean(ctx, head, 'Nose', true)
  const lids = joint(head, 'Eyelids', .315, .008)
  const glass = new Lean(ctx, lids, 'Eyes', true)
  const r = look.ruff
  // High at the back, widest at the cheeks and tucked in under the chin.
  const frost = mix(look.fur, look.pale, .45 + .5 * build.grey)
  skull.loft([[-.04, .363, 0, .032, .055], [-.04, .324, 0, .16, .18], [-.04, .23, 0, .246, .272 * r],
    [-.04, .105, 0, .292, .327 * r], [-.04, -.04, 0, .29, .357 * r], [-.04, -.157, 0, .269, .335 * r],
    [-.04, -.244, 0, .2, .245 * r], [-.04, -.284, 0, .08, .11]],
  (p, h, f, t) => mix(frost, look.under, .7 * smooth(t, .27, 1) + .32 * smooth(h, .4, 1)),
  { rings: 24, steps: 3, coat: .044, grain: 1.5, direction: 1 })

  // Two overlapping sweeps of hair, a little off centre at the parting.
  lock(skull, [[-.16, .24, -.06, .066, .11], [-.055, .344, -.04, .072, .126],
    [.092, .367, .013, .045, .085], [.185, .317, .083, .004, .009]], look)
  lock(skull, [[-.046, .245, .118, .061, .079], [.09, .298, .124, .066, .094],
    [.188, .262, .08, .045, .067], [.237, .189, -.04, .003, .008]], look)
  for (const s of sides) {
    // Cheek locks spread to the sides of the hood, then turn back in under the jaw.
    lock(skull, [[.04, .195, s * .205 * r, .054, .076], [.074, .086, s * .294 * r, .077, .132],
      [.045, -.067, s * .347 * r, .06, .102], [-.055, -.182, s * .382 * r, .004, .008]], look, [1, 0, 0])
    lock(skull, [[.158, .089, s * .203, .065, .086], [.2, -.016, s * .247, .076, .099],
      [.175, -.164, s * .278 * r, .056, .074], [.111, -.264, s * .25 * r, .004, .008]], look)
    lock(skull, [[.117, -.076, s * .16, .056, .089], [.206, -.155, s * .162, .068, .094],
      [.197, -.244, s * .13, .056, .073], [.126, -.315 - .055 * build.grey, s * .07, .005, .009]], look)
  }

  // A shallow, broad face. Keep the centre line vertical so the front of the
  // loft stays at x + depth, including at the corners of the smile.
  face.loft([[.19, .17, 0, .063, .106], [.19, .111, 0, .117, .2], [.19, .016, 0, .136, .242],
    [.19, -.064, 0, .144, .233], [.19, -.132, 0, .143, .19], [.19, -.186, 0, .115, .129], [.19, -.21, 0, .047, .048]],
  (p, h, f) => {
    const cheek = .6 * (1 - smooth(p.y, -.13, .017)) + .2 * smooth(Math.abs(f), .35, .82)
    return mix(look.face, look.faceLight, cheek * smooth(h, .12, .92))
  }, { rings: 26, steps: 3, grain: 2 })
  const border = mix(look.faceLight, look.pale, .23)
  const iris = color(0x53321e), pupil = color(0x100b0b)
  const e = .056 * build.eye
  for (const s of sides) {
    // A deep arched brow with high inner ends. The young get room for larger eyes.
    const lift = e - .056
    skull.loft([[.253, .118 + lift, 0, .044, .044], [.274, .137 + lift, s * .087, .066, .067],
      [.252, .119 + lift, s * .177, .058, .068], [.195, .065, s * .263, .02, .03]],
    (p, h) => mix(frost, look.under, .72 * (1 - smooth(p.y, .056, .145))),
    { rings: 12, steps: 3, axis: [1, 0, 0], coat: .022, direction: 1 })

    // Keep the eyes facing forward. Tilting the pupils out towards the cheeks
    // makes the two eyes appear to be looking in different directions.
    // Paint iris and pupil into successive rings of one cornea.
    const z = s * .111
    face.oval([.285, .004, z], [.042, e * 1.36, e * 1.42], border, 0, 12)
    glass.loft([[-.037, 0, z, .65 * e], [-.008, 0, z, e, e * 1.06],
      [.011, 0, z, .93 * e], [.021, 0, z, .76 * e],
      [.027, 0, z, .59 * e], [.032, 0, z, .06 * e]],
    (p, h, f, t) => mix(pupil, iris, smooth(t, .2, .43) * (1 - smooth(t, .5, .72)) * (.68 - .32 * h)),
    { rings: 14, steps: 2 })
    glass.oval([.03, e * .34, z - e * .2], [.006, e * .18, e * .16], 0xf1f8ff, 0, 7)
  }
  // A flat bridge, nostrils and a closed mouth with the corners lifted.
  wet.oval([.337, -.066, 0], [.028, .031, .059], 0x261f1e, 0, 12)
  for (const s of sides) wet.oval([.359, -.073, s * .027], [.007, .009, .012], 0x090707, 0, 7)
  face.tube([[.303, -.115, -.117, .002], [.318, -.13, -.088, .007], [.331, -.145, -.04, .008],
    [.333, -.147, 0, .008], [.331, -.145, .04, .008], [.318, -.13, .088, .007], [.303, -.115, .117, .002]],
  0x281a18, 7, 2)
  skull.finish(true)
  face.finish(true)
  wet.finish(true)
  glass.finish(true)
  return { head, lids }
}

// One leg as four rigid parts, as the deer's: each hangs down -Y from its upper joint and overlaps
// the next, so the coat closes over every angle a stride or a sit reaches.
function yetiLeg(ctx: Coat, root: THREE.Group, spec: LegSpec, look: Palette, build: Build, coatPaint: Paint): LegJoints {
  const part = (name: string) => joint(root, name)
  const upper = part('Thigh'), lower = part('Shin'), cannon = part('Heel'), foot = part('Foot')
  const u = spec.upper, l = spec.lower, c = spec.cannon, g = build.girth, shag = build.shag
  // Carry one gradient across overlapping parts, including the heel.
  const leg = (start: number): Paint => (p, h, f) =>
    mix(coatPaint(p, h, f, 0), look.under, .21 + .35 * smooth(start - p.y, 0, u + l + c))
  const thigh = new Lean(ctx, upper, 'Thigh coat')
  thigh.loft([[0, .16, 0, .2 * g, .2 * g], [0, .02, 0, .26 * g, .24 * g], [0, -u * .5, 0, .22 * g, .2 * g], [0, -u, 0, .17, .16], [0, -u - .05, 0, .1, .1]],
    leg(0), { rings: 16, steps: 2, coat: shag, direction: 1 })
  thigh.finish(true)
  // Long hair down the shin, falling over the foot like a boot.
  const shin = new Lean(ctx, lower, 'Shin coat')
  shin.loft([[0, .06, 0, .15, .15], [0, -l * .3, 0, .17, .16], [0, -l * .7, 0, .16, .15], [0, -l, 0, .15, .145], [0, -l - .04, 0, .09, .09]],
    leg(u), { rings: 14, steps: 2, coat: shag * 1.15, direction: 1 })
  shin.finish(true)
  const heel = new Lean(ctx, cannon, 'Heel coat')
  heel.loft([[0, .04, 0, .11, .11], [0, -c * .5, 0, .13, .125], [0, -c, 0, .12, .12], [0, -c - .03, 0, .07, .07]], leg(u + l), { rings: 12, steps: 2, coat: shag, direction: 1 })
  heel.finish(true)
  // A broad, flat foot, furred on top and bare underneath, with five round toes.
  const sole = new Lean(ctx, foot, 'Broad foot')
  sole.loft([[-.14, .06, 0, .05, .08], [-.07, .08, 0, .085, .12], [.08, .075, 0, .075, .15], [.22, .055, 0, .052, .15], [.3, .04, 0, .03, .11]],
    (p, h) => mix(look.skin, coatPaint(p, 0, 0, 0), smooth(h, -.5, .1)), { rings: 14, steps: 2, coat: shag * .5, direction: -1 })
  for (let toe = 0; toe < 5; toe++) {
    const z = (toe - 2) * .056
    sole.oval([.31 - .012 * Math.abs(toe - 1.6), .032, z], [.04, .03, .026], look.skin, 0, 8)
  }
  sole.finish(true)
  return { upper, lower, cannon, foot }
}

function yetiArm(ctx: Coat, torso: THREE.Group, side: number, y: number, look: Palette, build: Build) {
  const g = build.girth * look.round, u = UPPER_ARM * build.arm, l = FOREARM * build.arm
  const shoulder = joint(torso, 'Shoulder', -.015, y, side * .555 * g)
  const elbow = joint(shoulder, 'Elbow', 0, -u, 0)
  const wrist = joint(elbow, 'Wrist', 0, -l, 0)
  // Both parts meet at the same shade, even with a light crown on a dark coat.
  const arm = (start: number): Paint => (p, h, f) => {
    const t = (start - p.y) / (u + l)
    const outer = mix(look.pale, look.fur, smooth(t, -.1, .26))
    return mix(outer, look.under, .52 * smooth(-side * f, -.15, .94) + .37 * smooth(t, .32, 1))
  }
  const upper = new Lean(ctx, shoulder, 'Upper arm coat')
  upper.loft([[0, .19, 0, .1 * g, .078 * g], [0, .104, 0, .237 * g, .196 * g],
    [0, -.07, 0, .296 * g, .262 * g], [0, -u * .49, 0, .244 * g, .221 * g],
    [0, -u, 0, .178, .164], [0, -u - .082, 0, .132, .117]],
  arm(0), { rings: 16, steps: 2, coat: build.shag, direction: 1 })
  // The cap of the shoulder hangs down over the upper arm.
  for (const s of sides) {
    lock(upper, [[s * .074, .12, side * .073, .075, .09], [s * .145, .005, side * .167, .096, .148],
      [s * .147, -u * .26, side * .218, .081, .131], [s * .083, -u * (.56 - .081 * s), side * .231, .006, .01]],
    look, [1, 0, -s * side])
  }
  upper.finish(true)
  const fore = new Lean(ctx, elbow, 'Forearm coat')
  fore.loft([[0, .11, 0, .124, .11], [0, 0, 0, .182, .176], [0, -l * .34, 0, .223, .21],
    [0, -l * .69, 0, .206, .182], [0, -l, 0, .163, .147], [0, -l - .068, 0, .106, .093]],
  arm(u), { rings: 16, steps: 2, coat: build.shag * 1.25, direction: 1 })
  lock(fore, [[0, -l * .21, side * .135, .06, .111], [-.044, -l * .46, side * .183, .078, .14],
    [-.055, -l * .72, side * .201, .054, .098], [.007, -l * 1.03, side * .165, .005, .01]], look, [1, 0, 0])
  fore.finish(true)

  const hand = new Lean(ctx, wrist, 'Hand')
  hand.loft([[0, .04, 0, .106, .12], [.01, -.087, 0, .091, .146], [.023, -.18, 0, .071, .133], [.028, -.236, 0, .038, .095]],
    (p, h, f, t) => mix(look.under, look.skin, smooth(t, .05, .51)), { rings: 12, steps: 2 })
  // Relaxed fingers fold back into the palm, the little finger first.
  for (let k = 0; k < 4; k++) {
    const z = side * (k - 1.5) * .062, end = -.388 + .014 * (k - 1) ** 2
    hand.tube([[.02, -.178, z, .037], [.043, -.267, z, .035], [.068, end + .035, z, .03], [.093, end, z, .012]],
      (p, h, f, t) => mix(look.skin, look.skinLight, .57 * t), 7, 2)
  }
  hand.tube([[.021, -.076, -side * .091, .047], [.082, -.147, -side * .151, .039],
    [.113, -.228, -side * .132, .022]], look.skin, 8, 2)
  hand.finish(true)
  return { shoulder, elbow, wrist }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x

/** A Yeti built to be driven by `creatures/rig.ts`. `root` is posed by the rig, never frozen. */
export function yeti(ctx: Coat, root: THREE.Group, age: YetiAge | 'baby', variant: number, legs: readonly LegSpec[], hipHeight: number): Yeti {
  const look = LOOKS[Math.min(LOOKS.length - 1, Math.max(0, Math.round(variant)))]
  const build = BUILDS[age]
  const g = build.girth * look.round
  /** A height on an adult's trunk, carried to this one's shorter or taller trunk. */
  const Y = (y: number) => HIP + (y - HIP) * build.tall
  // Paler down the back and over the crown, the coat's own colour on the flanks, shaded underfur
  // at the front below the chest and wherever the hair parts, and a darker mantle on the shoulders.
  const coatPaint: Paint = (p, h, f, t) => {
    const flank = mix(look.fur, look.pale, .55 * smooth(h, .15, 1))
    const belly = mix(flank, look.under, .5 * (1 - smooth(h, -1, -.35)) * (1 - smooth(t, .45, .8)))
    return mix(belly, look.mantle, look.mantled * smooth(t, .62, .86) * smooth(h, -.4, .6))
  }
  const trunk = joint(root, 'Yeti hips', 0, hipHeight)
  // Between the rig's tilt and the body: this is what sways, leans and hops.
  const sway = joint(trunk, 'Yeti sway')
  const torso = joint(sway, 'Yeti torso', 0, -hipHeight)
  const body = new Lean(ctx, torso, 'Yeti body')
  // Broad across the shoulder blades, narrower at the waist. On the youngest
  // the belly still sticks out further than the chest.
  const belly = .44 + .14 * (build.head - 1)
  const sections = [[.86, .21, .28], [.98, .367, .442], [1.21, belly, .494], [1.47, belly, .498],
    [1.72, .438, .538], [1.96, .461, .627], [2.13, .442, .683], [2.27, .384, .595],
    [2.386, .253, .36], [2.425, .083, .132]]
  body.loft(sections.map(([y, d, w]) => [0, Y(y), 0, d * g, w * g]), coatPaint,
    { rings: 28, steps: 3, coat: build.shag, grain: 1.2, direction: -1 })

  // A staggered collar over the shoulder blades and a shorter bib below the
  // chin. Keep the roots inside the body so there is no seam across the chest.
  for (const s of sides) {
    for (const front of sides) {
      const fall = front > 0 ? .04 : 0
      lock(body, [[front * .18 * g, Y(2.3), s * .31 * g, .067, .11],
        [front * .322 * g, Y(2.17), s * .411 * g, .112, .212],
        [front * .37 * g, Y(1.99), s * .429 * g, .084, .157],
        [front * .31 * g, Y(1.79 + fall), s * .466 * g, .005, .011]], look, [-s * front * .65, 0, 1])
      lock(body, [[front * .25 * g, Y(2.264), s * .138 * g, .061, .105],
        [front * .421 * g, Y(2.084), s * .193 * g, .113, .184],
        [front * .453 * g, Y(1.892), s * .182 * g, .08, .142],
        [front * .46 * g, Y(1.64 + fall), s * .116 * g, .005, .01]], look)
    }
  }
  lock(body, [[.366 * g, Y(2.106), 0, .06, .113], [.479 * g, Y(1.922), 0, .109, .179],
    [.505 * g, Y(1.746), .028, .073, .116], [.473 * g, Y(1.532), -.019, .005, .01]], look)
  body.finish(true)
  const joints = legs.map(spec => yetiLeg(ctx, root, spec, look, build, coatPaint))
  const arms = sides.map(side => yetiArm(ctx, torso, side, Y(SHOULDER), look, build))
  const neckHeight = Y(2.23) - .055 * build.stoop + .14 * (build.head - 1)
  const neck = joint(torso, 'Yeti neck', .188 + .067 * build.stoop, neckHeight)
  const { head, lids } = yetiHead(ctx, neck, look, build)
  const seat = joint(torso, 'Shoulder seat', -.175, Y(2.39), 0)
  const idle = .025 + .073 * build.stoop

  function animate(t: number, v: YetiLook) {
    const sit = clamp01(v.sit), pace = clamp01(v.pace) * (1 - sit), huddle = clamp01(v.huddle), carry = clamp01(v.carry)
    const play = clamp01(v.play) * (1 - pace) * (1 - sit), wave = clamp01(v.wave) * (1 - pace), alert = clamp01(v.alert)
    const step = 2 * Math.PI * v.stride
    // The weight rolls over whichever foot is down, and the head stays level over it.
    const roll = .075 * pace * Math.sin(step - .44)
    const hop = play * Math.max(0, Math.sin(t * 3.3)) ** 2
    const breath = Math.sin(t * 1.15)
    sway.position.y = .11 * hop
    sway.rotation.set(roll, .55 * play * Math.sin(t * 1.25), -(.05 * pace + .12 * sit + .14 * huddle + .05 * build.stoop) + .03 * hop)
    neck.position.y = neckHeight + .006 * breath
    // An easy look about when nothing has its attention; toward whatever does when something has.
    const scan = .34 * Math.sin(t * .31) * (1 - alert) * (1 - pace) * (1 - huddle)
    neck.rotation.set(-.5 * roll, .45 * (v.turn * alert + scan), -(idle + .22 * huddle) * (1 - .6 * alert) + .03 * breath * (1 - pace))
    head.rotation.set(-.5 * roll + .3 * clamp01(Math.abs(v.tilt)) * Math.sign(v.tilt) + .18 * play * Math.sin(t * 2.1),
      .55 * (v.turn * alert + scan), -.25 * huddle + .09 * alert + .05 * pace * Math.sin(2 * step))
    lids.scale.y = (1 - .3 * huddle) * (1 - .94 * smooth(Math.cos(t * 1.07 + .2 * Math.sin(t * .63)), .993, .9999))
    for (let i = 0; i < 2; i++) {
      const s = sides[i], arm = arms[i]
      // Arms swing against the legs: the right one comes forward as the left foot does.
      const swing = .34 * pace * Math.sin(step - 1.95) * s
      // Standing: hanging a little out from the body and forward, elbows soft.
      let fwd = -.09 + swing, out = .095, bend = .35 + .2 * pace * Math.max(0, s * Math.sin(step - 1.95)), twist = 0
      // Sitting: the forearms turn in and the hands hang over the knees.
      fwd = lerp(fwd, .5, sit); bend = lerp(bend, 1.14, sit)
      // Huddled: arms folded across the chest.
      fwd = lerp(fwd, .55, huddle); out = lerp(out, .08, huddle); bend = lerp(bend, 1.7, huddle)
      // Carrying: hands up at its own shoulders, holding a small foot each.
      fwd = lerp(fwd, .25, carry); out = lerp(out, .16, carry); bend = lerp(bend, 2.85, carry)
      // Playing: both arms flung up, one after the other.
      const fling = play * (.5 + .5 * Math.sin(t * 3.3 + i * Math.PI))
      out = lerp(out, 2.1, fling); bend = lerp(bend, .4, fling)
      // Waving: the right arm raised out and up, the forearm tipping slowly from side to side.
      if (i === 1 && wave > 0) {
        out = lerp(out, 2.35, wave); fwd = lerp(fwd, .15, wave); bend = lerp(bend, .5, wave)
        twist = wave * .42 * Math.sin(t * 2.6)
      }
      arm.shoulder.rotation.set(-s * out, 0, fwd)
      const inward = lerp(.58 * sit, 1.2, huddle) * (1 - carry)
      arm.elbow.rotation.set(-s * twist, s * inward, bend)
      arm.wrist.rotation.set(s * .72 * carry, 0, .06 - sit + .62 * carry)
    }
  }

  function posture(pose: CreaturePose, member: CreatureMember, v: YetiLook, ground?: (x: number, z: number) => number) {
    const sit = clamp01(v.sit)
    if (sit <= 0) return
    const scale = member.spec.scale
    // Down onto the snow, knees up and feet out in front.
    pose.y -= (HIP - .2) * scale * sit
    for (const foot of pose.feet) {
      foot.x += pose.hx * .55 * scale * sit
      foot.z += pose.hz * .55 * scale * sit
      if (ground) foot.y = ground(foot.x, foot.z)
    }
  }

  const rig: CreatureRig = { root, trunk, legs: joints, fold: [0, .5] }
  return { rig, animate, posture, seat }
}
