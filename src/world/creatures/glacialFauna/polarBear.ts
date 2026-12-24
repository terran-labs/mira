/**
 * A polar bear (#1012), sculpted from the same lofts, coat and joints as the deer
 * (`worldFauna/deer.ts`) and driven by the same rig. The owner: "Give some cute, peaceful polar
 * bears, too." A mother, her two cubs and a lone bear live on the Glacial shore and sea ice.
 *
 * What makes it a bear and not a pale deer: a deep barrel carried level on thick column legs,
 * a long neck that carries a small head low, a straight Roman nose, small round ears set wide,
 * and broad paws turned in at the toe. A cub is the same animal with its proportions moved
 * toward a head, a belly and four paws.
 *
 * Animals never show fear (AGENTS.md): nothing here startles, flinches, flees or threatens. The
 * mouth never gapes, the ears never pin and no pose is quick.
 *
 * Three looks (`variant` 0, 1, 2) are offered for the owner to choose between. All are real polar
 * bears, and they differ in outline as well as coat so the choice can be made from a vehicle.
 *
 * Metres at unit scale in the body frame: +X forward, +Y up from the ground, +Z right.
 */
import * as THREE from 'three/webgpu'
import type { CreatureMember, LegSpec } from '../plan'
import { REACH, creatureHip, legReach, type CreaturePose } from '../pose'
import type { CreatureRig, LegJoints } from '../rig'
import { color, joint, mix, sides, smooth, type Coat, type Paint, type Sculpt } from '../worldFauna/sculpt'
import { Lean } from './lean'

export type BearKind = 'mother' | 'cub' | 'lone'

/** How many looks `variant` chooses between. */
export const BEAR_LOOK_COUNT = 3

/** What a bear is doing this frame. Every value is eased here as well, so nothing snaps. */
export interface BearLook {
  /** Nose down, sniffing the snow, 0 to 1. */
  feed: number
  /** Head up, looking about or at a visitor, 0 to 1. Calm attention: there is no startled pose. */
  alert: number
  /** Where the attentive head turns, radians from straight ahead. */
  turn: number
  /** Lying easy, chin toward its paws, 0 to 1. */
  rest: number
  /** How fast it is going against its cruise, 0 to 1, and strides walked. */
  pace: number
  stride: number
  /** A cub's wrestling bounce and head tilt, 0 to 1. A grown bear only joins in gently. */
  play: number
  /** On its haunches, fore paws on the ground, 0 to 1. */
  sit: number
  /** On its back, wriggling in the snow with its paws in the air, 0 to 1. */
  roll: number
  /** Lying flat with its nose at an ice hole: long stillness and an occasional slow paw dip, 0 to 1. */
  fish: number
  /** Flat on its belly with its legs trailing, 0 to 1. */
  slide: number
}

interface Build {
  cub: boolean
  /** Barrel and neck thickness, neck length, and head size against the classic adult. */
  girth: number; neck: number; neckGirth: number; head: number
  /** Muzzle length: a short one is also blunter. */
  muzzle: number
  /** Paw, ear and leg thickness against the classic adult. */
  paw: number; ear: number; leg: number
  /** How long the coat hangs, and how much longer again at the throat. */
  shag: number; ruff: number
  /** Sunlit coat, the shaded coat underneath, the pale back, and the deepest shade between the legs. */
  coat: THREE.Color; shade: THREE.Color; light: THREE.Color; deep: THREE.Color
  /** How far the short fur of the muzzle lets the dark skin show, 0 to 1. */
  mask: number
}

// Cream and ivory, never white: under a bright sky a white coat loses its shape at a few metres.
// The shade under the belly and inside the legs is painted, because sky light fills in most of
// what real shadow there is.
const LOOKS = [
  // 0: true ivory, classic proportions.
  { girth: 1, neck: 1, neckGirth: 1, head: 1, muzzle: 1, paw: 1, ear: 1, leg: 1, shag: 1, ruff: 1, coat: 0xe9dfc4, shade: 0xb6a888, light: 0xf4eddb, mask: .2 },
  // 1: rounder, with a shorter muzzle, bigger paws and a fuller ruff.
  { girth: 1.08, neck: .9, neckGirth: 1.12, head: 1.05, muzzle: .84, paw: 1.16, ear: 1.1, leg: 1.08, shag: 1.25, ruff: 1.7, coat: 0xede5cf, shade: 0xbcb096, light: 0xf6f0e0, mask: .12 },
  // 2: leaner and longer in the neck, with a yellower coat and a darker muzzle.
  { girth: .92, neck: 1.22, neckGirth: .9, head: .97, muzzle: 1.1, paw: .95, ear: .95, leg: .94, shag: .8, ruff: .7, coat: 0xe4d19d, shade: 0xae9862, light: 0xf0e3bb, mask: .45 },
] as const

const skin = color(0x191615), claw = color(0x1d1a18), umber = color(0x6f6450)
const muzzleSkin = color(0x86776a), earSkin = color(0x6b5a50)

function buildOf(kind: BearKind, variant: number): Build {
  const index = Number.isFinite(variant) ? ((Math.floor(variant) % BEAR_LOOK_COUNT) + BEAR_LOOK_COUNT) % BEAR_LOOK_COUNT : 0
  const look = LOOKS[index]
  const cub = kind === 'cub', lone = kind === 'lone'
  const shade = color(look.shade)
  return {
    cub,
    // A cub is round in the belly, short in the neck and muzzle, and large in the head, ears and
    // paws. A lone bear is a big male: thicker through the neck and chest.
    girth: look.girth * (cub ? 1.1 : lone ? 1.03 : 1),
    neck: look.neck * (cub ? .8 : 1),
    neckGirth: look.neckGirth * (cub ? 1.05 : lone ? 1.07 : 1),
    head: look.head * (cub ? 1.22 : lone ? 1.03 : 1),
    muzzle: look.muzzle * (cub ? .66 : 1),
    paw: look.paw * (cub ? 1.2 : 1),
    ear: look.ear * (cub ? 1.35 : 1),
    leg: look.leg * (cub ? 1.12 : 1),
    shag: look.shag * (cub ? 1.3 : 1),
    ruff: look.ruff,
    coat: color(look.coat), shade, light: color(look.light), deep: mix(shade, umber, .55),
    mask: look.mask * (cub ? .6 : 1),
  }
}

/** Sizes read from the legs the bear is built on, so an adult and a cub share one sculpt. */
interface Dims {
  /** Length and height against the classic adult, and the middle of the body. */
  kx: number; ky: number; cx: number
  /** Mean pivot height (the trunk turns about it), and the mean shoulder and hip pivots. */
  mid: number; fx: number; fy: number; hx: number; hy: number
  /** Lowest point of the belly and highest of the back when standing. */
  belly: number; back: number
}

function dimsOf(legs: readonly LegSpec[], hipHeight: number, girth: number): Dims {
  let mid = 0, fx = 0, fy = 0, fn = 0, hx = 0, hy = 0, hn = 0
  for (const leg of legs) {
    mid += leg.hipY
    if (leg.fore) { fx += leg.hipX; fy += leg.hipY; fn++ } else { hx += leg.hipX; hy += leg.hipY; hn++ }
  }
  mid = legs.length ? mid / legs.length : hipHeight
  if (!(mid > 0) || !Number.isFinite(mid)) mid = .96
  fx = fn ? fx / fn : .58; fy = fn ? fy / fn : mid
  hx = hn ? hx / hn : -.6; hy = hn ? hy / hn : mid
  const kx = Math.max(.2, (fx - hx) / 1.18), ky = mid / .96
  return {
    kx, ky, cx: (fx + hx) * .5, mid, fx, fy, hx, hy,
    belly: (.83 - .43 * girth) * ky, back: (.88 + .43 * girth) * ky,
  }
}

function bearHead(ctx: Coat, neck: THREE.Group, at: readonly [number, number], b: Build) {
  const head = joint(neck, 'Poll', at[0], at[1])
  head.scale.setScalar(b.head)
  const face = new Lean(ctx, head, 'Face and crown')
  const jaw = joint(head, 'Jaw hinge', .05, -.075)
  const chin = new Lean(ctx, jaw, 'Lower jaw')
  const wet = new Lean(ctx, head, 'Nose', true)
  const ex = .12, ey = .04
  const eyes = joint(head, 'Eyelids', ex, ey, 0)
  const glass = new Lean(ctx, eyes, 'Eyes', true)
  // Everything ahead of the eyes, drawn in and filled out by how short the muzzle is.
  const { muzzle } = b, blunt = 1 + .35 * (1 - muzzle)
  const snout = (points: number[][]) => points.map(([x, y, z, h, w = h]) => {
    const t = smooth(x, .14, .3), k = 1 + (blunt - 1) * t
    return [x > .14 ? .14 + (x - .14) * muzzle : x, y * (1 - .25 * (1 - muzzle) * t), z, h * k, w * k]
  })
  // A broad skull behind small eyes, then a long straight nose with no stop at the brow.
  face.loft(snout([[-.12, 0, 0, .05, .07], [-.08, .005, 0, .14, .145], [-.01, .01, 0, .165, .17],
    [.07, .005, 0, .16, .16], [.14, -.01, 0, .135, .125], [.2, -.03, 0, .105, .095],
    [.26, -.045, 0, .09, .082], [.31, -.055, 0, .078, .074], [.345, -.06, 0, .058, .06], [.36, -.063, 0, .02, .03]]),
  (p, h, f, t) => {
    const crown = mix(b.coat, b.light, .4 * smooth(h, .3, 1))
    const cheek = mix(crown, b.shade, .7 * (1 - smooth(h, -.9, 0)))
    // Short fur on the muzzle lets the dark skin show through, most at the nose and the lips.
    const nose = mix(cheek, muzzleSkin, b.mask * smooth(t, .5, .88))
    const lips = mix(nose, skin, .7 * smooth(t, .5, .7) * (1 - smooth(h, -.97, -.62)))
    const tip = mix(lips, skin, .85 * smooth(t, .95, 1))
    const orbit = ((p.x - ex) / .034) ** 2 + ((p.y - ey) / .026) ** 2
    return mix(tip, skin, .9 * (1 - smooth(orbit, .35, 1.5)) * smooth(Math.abs(f), .45, .85))
  }, { rings: 24, steps: 3, coat: .012 * b.shag, grain: 2 })
  // The lower jaw hangs on its own hinge so the mouth can part a little; its edge is the dark lip.
  chin.loft(snout([[.05, -.085, 0, .05, .1], [.13, -.11, 0, .05, .088], [.22, -.125, 0, .04, .066],
    [.295, -.13, 0, .03, .05], [.325, -.125, 0, .008, .02]]).map(([x, y, z, h, w]) => [x - .05, y + .075, z, h, w]),
  (p, h, f, t) => {
    const under = mix(b.coat, b.shade, .75)
    return mix(under, skin, .75 * smooth(h, .25, .8) * smooth(Math.abs(f), .2, .7) + .6 * smooth(t, .9, 1))
  }, { rings: 14, steps: 3, coat: .014 * b.shag })
  const [nx, ny] = snout([[.352, -.05, 0, 0]])[0]
  wet.oval([nx, ny, 0], [.03, .027, .044], 0x151212, -.25, 14)
  const earPivots: THREE.Group[] = []
  for (const s of sides) {
    // Black skin round a small dark eye, set forward and well apart.
    face.oval([ex, ey, s * .122], [.03, .021, .012], skin, -.15, 12)
    glass.oval([0, 0, s * .121], [.02, .0165, .016], 0x1d140f, -.12, 12)
    glass.oval([.004, 0, s * .129], [.013, .011, .009], 0x080707, 0, 10)
    glass.oval([.009, .005, s * .136], [.003, .0024, .0015], 0xd2dadd, 0, 7)
    wet.oval([nx + .012, ny - .002, s * .02], [.012, .006, .007], 0x050505, .5, 8)
    // Small, round and furred, low on the side of the crown.
    const e = b.ear
    const pivot = joint(head, 'Ear', -.035, .115, s * .11)
    const ear = new Lean(ctx, pivot, 'Round ear')
    ear.loft([[0, -.015, 0, .02 * e, .032 * e], [-.004 * e, .022 * e, s * .008 * e, .024 * e, .048 * e],
      [-.008 * e, .052 * e, s * .016 * e, .021 * e, .045 * e], [-.011 * e, .073 * e, s * .021 * e, .012 * e, .027 * e],
      [-.012 * e, .082 * e, s * .023 * e, .001, .002]],
    // The section's top faces the back of the ear; the dusky skin shows in the hollow at the front.
    (p, h, f, t) => mix(b.coat, earSkin, .6 * (1 - smooth(h, -.6, .1)) * (1 - smooth(t, .7, .95)) * smooth(t, .08, .3)),
    { rings: 12, steps: 3, coat: .01 * b.shag, grain: 2 })
    ear.finish(true)
    earPivots.push(pivot)
  }
  face.finish(true)
  chin.finish(true)
  glass.finish(true)
  wet.finish(true)
  return { head, jaw, eyes, earPivots, nose: [nx, ny] as const }
}

// One leg as four rigid parts, as the deer's: each hangs down -Y from its upper joint and overlaps
// the next, so the coat closes over every angle a stride or a sprawl reaches. A bear's leg is a
// column: nearly as thick at the wrist as at the elbow, and shaggy down the back of it.
function bearLeg(ctx: Coat, root: THREE.Group, spec: LegSpec, d: Dims, b: Build): LegJoints {
  const front = spec.fore, s = spec.footZ < 0 ? -1 : 1
  const u = spec.upper, l = spec.lower, c = spec.cannon, a = spec.ankle
  const k = d.ky * b.leg, pk = d.ky * b.paw
  // The side that faces the other leg sits in shade. A part keeps its +Z to the animal's right.
  const inner = (f: number) => smooth(-s * f, .1, .9)
  const sleeve: Paint = (p, h, f, t) => mix(mix(b.coat, b.shade, .12 + .3 * t), b.deep, .55 * inner(f))
  const cuff: Paint = (p, h, f, t) => mix(mix(b.coat, b.shade, .4 + .2 * t), b.deep, .6 * inner(f))
  const upper = joint(root, front ? 'Shoulder' : 'Haunch'), lower = joint(root, front ? 'Forearm' : 'Shin')
  const cannon = joint(root, front ? 'Wrist' : 'Heel'), foot = joint(root, 'Paw')
  const muscle = new Lean(ctx, upper, front ? 'Shoulder coat' : 'Haunch coat')
  muscle.loft(front
    ? [[0, .14 * k, 0, .16 * k, .1 * k], [.01, .03 * k, 0, .215 * k, .15 * k], [.005, -u * .5, 0, .19 * k, .14 * k],
      [0, -u, 0, .14 * k, .118 * k], [0, -u - .05 * k, 0, .08 * k, .07 * k]]
    : [[.03 * k, .16 * k, 0, .18 * k, .1 * k], [.03 * k, .03 * k, 0, .25 * k, .155 * k], [.015, -u * .5, 0, .215 * k, .15 * k],
      [0, -u, 0, .15 * k, .122 * k], [0, -u - .05 * k, 0, .085 * k, .075 * k]],
  sleeve, { rings: 14, steps: 2, coat: .05 * b.shag * d.ky, direction: 1 })
  muscle.finish(true)
  const shank = new Lean(ctx, lower, front ? 'Forearm coat' : 'Shin coat')
  shank.loft(front
    ? [[0, .05 * k, 0, .115 * k, .1 * k], [0, -.03 * k, 0, .14 * k, .12 * k], [0, -l * .45, 0, .128 * k, .11 * k],
      [0, -l * .85, 0, .11 * k, .1 * k], [0, -l, 0, .105 * k, .1 * k], [0, -l - .03 * k, 0, .07 * k, .065 * k]]
    : [[0, .05 * k, 0, .12 * k, .1 * k], [0, -.03 * k, 0, .15 * k, .122 * k], [-.008, -l * .45, 0, .13 * k, .108 * k],
      [-.005, -l * .85, 0, .106 * k, .096 * k], [0, -l, 0, .1 * k, .096 * k], [0, -l - .03 * k, 0, .065 * k, .065 * k]],
  sleeve, { rings: 14, steps: 2, coat: .06 * b.shag * d.ky, direction: 1 })
  shank.finish(true)
  const wrist = new Lean(ctx, cannon, front ? 'Wrist coat' : 'Heel coat')
  wrist.loft([[0, .04 * k, 0, .098 * k, .095 * k], [0, -.02 * k, 0, .105 * k, .1 * k], [0, -c * .6, 0, .104 * k, .104 * k],
    [0, -c, 0, .1 * k, .106 * k], [0, -c - .03 * k, 0, .06 * k, .07 * k]],
  cuff, { rings: 12, steps: 2, coat: .04 * b.shag * d.ky, direction: 1 })
  wrist.finish(true)
  // The paw is built at the sole with +X forward, then turned in at the toe: a bear is pigeon-toed
  // in front and nearly straight behind.
  const toeIn = front ? (b.cub ? .3 : .22) : .05, ca = Math.cos(toeIn), sa = Math.sin(toeIn)
  const turned = (points: number[][]) => points.map(([x, y, z, h, w = h]) =>
    [(x * ca + s * z * sa) * pk, y * pk, (-s * x * sa + z * ca) * pk, h * pk, w * pk])
  const paw = new Lean(ctx, foot, front ? 'Fore paw' : 'Hind paw')
  paw.loft([[-.01 * pk, a + .04 * k, 0, .092 * k, .092 * k], [-.005 * pk, a - .01 * pk, 0, .1 * pk, .1 * pk],
    [.012 * pk, .055 * pk, 0, .085 * pk, .115 * pk]], cuff, { rings: 12, steps: 2 })
  paw.loft(turned(front
    ? [[-.1, .072, 0, .066, .09], [-.05, .068, 0, .082, .118], [.03, .06, 0, .07, .132], [.11, .05, 0, .055, .136],
      [.17, .042, 0, .042, .118], [.2, .04, 0, .012, .05]]
    // The hind paw is longer in the heel: the whole sole takes the weight.
    : [[-.15, .066, 0, .055, .07], [-.08, .066, 0, .078, .105], [.02, .06, 0, .07, .125], [.11, .05, 0, .055, .13],
      [.17, .042, 0, .042, .112], [.2, .04, 0, .012, .05]]),
  // Black pads underneath, seen when a paw lifts or a bear rolls over.
  (p, h, f, t) => mix(mix(b.coat, b.shade, .45), skin, .9 * (1 - smooth(h, -1, -.72))),
  { rings: 14, steps: 2, coat: .028 * b.shag * d.ky, direction: 1 })
  for (let toe = -2; toe <= 2; toe++) {
    const z = toe * .052, back = Math.abs(toe)
    paw.loft(turned([[.165 - .012 * back, .034, z, .02], [.205 - .014 * back, .026, z * 1.04, .014],
      [.238 - .016 * back, .01, z * 1.07, .003]]), claw, { rings: 6, steps: 2 })
  }
  paw.finish(true)
  return { upper, lower, cannon, foot }
}

const clamp01 = (x: number) => x > 0 ? (x < 1 ? x : 1) : 0
const ease = (x: number) => { const c = clamp01(x); return c * c * (3 - 2 * c) }
const finite = (x: number) => Number.isFinite(x) ? x : 0

/** How much of each way of holding itself a bear is in. The six sum to 1. */
interface Hold { stand: number; sit: number; roll: number; fish: number; rest: number; slide: number }

function weigh(look: BearLook, out: Hold): void {
  // A bear lies down, sits or rolls only once it has stopped. A slide is the one that travels.
  const still = 1 - ease(look.pace)
  let sit = ease(look.sit) * still, roll = ease(look.roll) * still, fish = ease(look.fish) * still
  let rest = ease(look.rest) * still, slide = ease(look.slide)
  const total = sit + roll + fish + rest + slide
  if (total > 1) { const k = 1 / total; sit *= k; roll *= k; fish *= k; rest *= k; slide *= k }
  out.sit = sit; out.roll = roll; out.fish = fish; out.rest = rest; out.slide = slide
  out.stand = 1 - Math.min(1, total)
}

/** A bear built to be driven by `creatures/rig.ts`. `root` is posed by the rig, never frozen. */
export function polarBear(ctx: Coat, root: THREE.Group, kind: BearKind, variant: number, legs: readonly LegSpec[], hipHeight: number): {
  rig: CreatureRig
  animate(t: number, look: BearLook): void
  posture(pose: CreaturePose, member: CreatureMember, look: BearLook): void
} {
  const b = buildOf(kind, variant), cub = b.cub
  const d = dimsOf(legs, hipHeight, b.girth)
  const { kx, ky } = d, g = b.girth
  const trunk = joint(root, 'Bear trunk', 0, hipHeight)
  // `carry` turns about the trunk's own middle, so a rolling walk or a wriggle on its back turns
  // the body where it lies instead of swinging it about the ground under it.
  const carry = joint(trunk, 'Bear carriage')
  const torso = joint(carry, 'Bear torso', 0, -hipHeight)
  const X = (x: number) => (x + .01) * kx + d.cx
  const ring = (x: number, y: number, h: number, w: number) => [X(x), y * ky, 0, h * ky * g, w * ky * g]
  // Palest along the back, warmer down the flank, and properly shaded underneath, with a faint
  // unevenness so the coat is not one flat tone.
  const coatPaint: Paint = (p, h) => {
    const stain = .05 * Math.sin(p.x * 37 + p.y * 23) * Math.cos(p.z * 31)
    const back = mix(b.coat, b.light, .6 * smooth(h, .35, 1))
    const flank = mix(back, b.shade, .85 * (1 - smooth(h, -.9, .15)) + stain)
    return mix(flank, b.deep, .55 * (1 - smooth(h, -1, -.6)))
  }
  const body = new Lean(ctx, torso, 'Polar bear')
  // Rump high and round, a long level barrel, and a deep chest that narrows to the neck.
  body.loft([ring(-1.1, .87, .05, .06), ring(-1.02, .89, .27, .25), ring(-.84, .9, .4, .36),
    ring(-.58, .88, .43, .39), ring(-.28, .86, .43, .4), ring(.02, .86, .42, .39), ring(.3, .88, .41, .37),
    ring(.54, .91, .39, .34), ring(.72, .93, .32, .28), ring(.84, .93, .19, .18), ring(.89, .92, .05, .06)],
  coatPaint, { rings: 28, steps: 4, coat: .045 * b.shag * ky })
  // The skirt: long hair under the barrel that hides where the legs begin. Its widest part is
  // inside the barrel, or it would stand out as a ledge and catch the sky.
  body.loft([ring(-.78, .58, .02, .07), ring(-.5, .5, .1, .2), ring(-.1, .47, .11, .22), ring(.3, .5, .1, .2),
    ring(.55, .57, .06, .13), ring(.68, .66, .015, .05)],
  p => coatPaint(p, -.8, 0, 0), { rings: 14, steps: 2, coat: .075 * b.shag * ky })
  const bodyNode = body.finish(true)
  const tail = joint(torso, 'Tail', X(-1.06), .93 * ky)
  const stub = new Lean(ctx, tail, 'Stub tail')
  stub.loft([[.04 * ky, .02 * ky, 0, .05 * ky], [-.03 * ky, -.01 * ky, 0, .06 * ky], [-.075 * ky, -.07 * ky, 0, .045 * ky],
    [-.085 * ky, -.125 * ky, 0, .006]], (p, h, f, t) => mix(b.coat, b.shade, .3 + .3 * t), { rings: 10, steps: 2, coat: .035 * b.shag * ky, direction: 1 })
  stub.finish(true)
  const joints = legs.map(spec => bearLeg(ctx, root, spec, d, b))

  // The neck leaves the top of the chest and reaches forward and a little down.
  const neckAt = [X(.64), ky] as const
  const neck = joint(torso, 'Withers', neckAt[0], neckAt[1])
  const nl = b.neck * ky, ng = b.neckGirth * ky
  const collar = (x: number, y: number, h: number, w: number) => [x < 0 ? x * ky : x * nl, y * ky, 0, h * ng, w * ng]
  const mane = new Lean(ctx, neck, 'Neck and throat')
  mane.loft([collar(-.2, -.1, .27, .24), collar(-.04, -.05, .275, .245), collar(.1, -.03, .24, .215),
    collar(.22, -.025, .205, .19), collar(.31, -.02, .18, .17), collar(.37, -.02, .155, .15)],
  (p, h) => mix(coatPaint(p, h, 0, 0), b.shade, .2 * (1 - smooth(h, -.8, .1))), { rings: 22, steps: 4, coat: .05 * b.shag * ky })
  // The ruff: longer hair under the throat and down the front of the chest.
  mane.loft([collar(-.1, -.2, .1, .16), collar(.06, -.17, .12, .17), collar(.2, -.13, .1, .14), collar(.3, -.1, .05, .09)],
    p => coatPaint(p, -.7, 0, 0), { rings: 12, steps: 2, coat: .07 * b.shag * b.ruff * ky })
  mane.finish(true)
  const headAt = [.33 * nl, -.015 * ky] as const
  const { head, jaw, eyes, earPivots, nose } = bearHead(ctx, neck, headAt, b)

  // How it carries itself: a grown bear low, level and unhurried, a cub upright and rolling.
  const neckRest = cub ? -.02 : kind === 'lone' ? -.24 : -.2, headRest = cub ? -.05 : -.14
  const walkLow = cub ? .02 : .1, sway = cub ? .085 : .035, wag = cub ? .05 : .02, headSway = cub ? .1 : .07
  const lively = cub ? 1 : .35
  // Sniffing: the neck reaches down through the shoulder (as the deer's does to graze) by as much
  // as puts the nose just above the ground it stands on.
  const feedNeck = -1.2, feedHead = -1.45
  const feedDrop = Math.max(0, Math.min(.45 * ky,
    neckAt[1] - (.33 * nl * Math.sin(-feedNeck) + .015 * ky + b.head * (nose[0] * Math.sin(-feedHead) + Math.abs(nose[1]) * Math.cos(feedHead)) + .02 * ky)))
  // Each bear keeps its own time for the small things, so two cubs never blink together.
  const quirk = ctx.random() * Math.PI * 2

  // Lying down, the trunk comes down until the belly is in the snow; on its back, until the spine is.
  const sink = .025 * ky
  const lieDy = -(d.belly + sink)
  const rollDy = (d.back - d.mid - sink) - d.mid
  // Sitting: the trunk pitches up about hips lowered to the ground, no further than the fore legs
  // can still stand under the shoulders.
  let foreReach = 1, foreAnkle = .09
  for (const leg of legs) if (leg.fore) { foreReach = leg.upper + leg.lower + leg.cannon; foreAnkle = leg.ankle }
  const seat = .42 * ky, span = Math.max(.1, d.fx - d.hx)
  const sitPitch = Math.min(.58, Math.asin(Math.max(0, Math.min(.9, (.95 * foreReach + foreAnkle - seat - (d.fy - d.hy)) / span))))
  const sitCos = Math.cos(sitPitch), sitSin = Math.sin(sitPitch)
  const sitBack = .05 * ky
  const sitShift = (d.hx + sitBack) - (d.hx * sitCos - (d.hy - d.mid) * sitSin)
  const sitDy = (seat - (d.hx * sitSin + (d.hy - d.mid) * sitCos)) - d.mid
  const sitShoulder = sitShift + d.fx * sitCos - (d.fy - d.mid) * sitSin

  const w: Hold = { stand: 1, sit: 0, roll: 0, fish: 0, rest: 0, slide: 0 }
  const hipAt = { x: 0, y: 0, z: 0 }
  // The room time `animate` was last given, for the paws' slow movements in `posture`.
  let clock = 0
  // Where one foot is being carried this frame: the ground under the bear as a plane through its
  // standing feet, and the sum of each hold's pull on the foot.
  let ox = 0, oz = 0, hx = 1, hz = 0, size = 1, y0 = 0, ga = 0, gb = 0
  let fromX = 0, fromY = 0, fromZ = 0, pullX = 0, pullY = 0, pullZ = 0
  /** Pull the foot by `weight` toward a point `a` ahead and `b` right of where the bear stood, `up` above the ground. Unit scale. */
  function carryTo(weight: number, a: number, b2: number, up: number): void {
    if (!(weight > 0)) return
    const da = a * size, db = b2 * size
    pullX += weight * (ox + da * hx - db * hz - fromX)
    pullZ += weight * (oz + da * hz + db * hx - fromZ)
    pullY += weight * (y0 + ga * da + gb * db + up * size - fromY)
  }

  /**
   * Sit, lie, roll over or sprawl: lower and turn the trunk and carry the feet to where that
   * needs them, before the rig folds the legs onto them. Display only, like `sitUp`.
   */
  function posture(pose: CreaturePose, member: CreatureMember, look: BearLook): void {
    weigh(look, w)
    const total = 1 - w.stand
    if (!(total > 1e-4)) return
    const specs = member.spec.species.legs, scale = member.spec.scale
    const n = Math.min(specs.length, pose.feet.length)
    if (!n || !(scale > 0) || !Number.isFinite(scale)) return
    if (!Number.isFinite(pose.x + pose.y + pose.z + pose.hx + pose.hz + pose.pitch + pose.roll)) return
    ox = pose.x; oz = pose.z; hx = pose.hx; hz = pose.hz; size = scale
    // The ground as a plane through the feet it stands on: there is no height sampler here, and
    // a bear lies down on the ground it was already standing on.
    let foreA = 0, foreY = 0, foreN = 0, hindA = 0, hindY = 0, hindN = 0
    let rightB = 0, rightY = 0, rightN = 0, leftB = 0, leftY = 0, leftN = 0
    for (let i = 0; i < n; i++) {
      const foot = pose.feet[i], spec = specs[i]
      if (!Number.isFinite(foot.x + foot.y + foot.z + foot.hx + foot.hz)) return
      const dx = foot.x - ox, dz = foot.z - oz
      const a = dx * hx + dz * hz, across = dz * hx - dx * hz
      if (spec.fore) { foreA += a; foreY += foot.y; foreN++ } else { hindA += a; hindY += foot.y; hindN++ }
      if (spec.footZ < 0) { leftB += across; leftY += foot.y; leftN++ } else { rightB += across; rightY += foot.y; rightN++ }
    }
    if (!foreN || !hindN || !rightN || !leftN) return
    foreA /= foreN; foreY /= foreN; hindA /= hindN; hindY /= hindN
    rightB /= rightN; rightY /= rightN; leftB /= leftN; leftY /= leftN
    ga = Math.abs(foreA - hindA) > .05 * scale ? Math.max(-.7, Math.min(.7, (foreY - hindY) / (foreA - hindA))) : 0
    gb = Math.abs(rightB - leftB) > .05 * scale ? Math.max(-.7, Math.min(.7, (rightY - leftY) / (rightB - leftB))) : 0
    y0 = (foreY + hindY) * .5 - ga * (foreA + hindA) * .5 - gb * (rightB + leftB) * .5

    // The trunk. Turned right over, what was nose up is nose down, so the slope's pitch turns with it.
    pose.pitch = pose.pitch * (1 - 2 * w.roll) + w.sit * sitPitch
    pose.roll += Math.PI * w.roll
    pose.y += (w.sit * sitDy + (w.fish + w.rest + w.slide) * lieDy + w.roll * rollDy) * scale
    const shift = w.sit * sitShift * scale
    pose.x += shift * hx; pose.z += shift * hz

    // Now and then, while it waits at the hole, one paw reaches slowly in and comes back.
    const dip = Math.max(0, Math.sin(clock * .19 + quirk)) ** 14
    const lying = w.fish + w.rest
    for (let i = 0; i < n; i++) {
      const foot = pose.feet[i], spec = specs[i], s = spec.footZ < 0 ? -1 : 1
      const wide = Math.abs(spec.hipZ)
      fromX = foot.x; fromY = foot.y; fromZ = foot.z
      pullX = pullY = pullZ = 0
      let splay = 0
      if (spec.fore) {
        // Sitting: fore paws together under the shoulders.
        carryTo(w.sit, sitShoulder + .04 * ky, spec.footZ * .85, 0)
        // Lying: fore legs stretched out in front, elbows down.
        carryTo(w.rest, spec.hipX + .6 * ky, s * (wide + .06 * ky), 0)
        const reach = i === 0 ? dip : 0
        carryTo(w.fish, spec.hipX + (.6 + .12 * reach) * ky, s * (wide - .04 * ky), -.05 * ky * reach)
        // Sliding: swept back along the flanks.
        carryTo(w.slide, spec.hipX - .55 * ky, s * (wide + .3 * ky), 0)
        // On its back: held up over the chest, loose at the wrist, paddling at the air.
        const hipUp = d.mid + rollDy - (spec.hipY - d.mid)
        carryTo(w.roll, spec.hipX - (.08 - .07 * Math.sin(clock * 2.3 + i * 2.1 + quirk)) * ky, -spec.hipZ * 1.5,
          hipUp + (.5 + .05 * Math.sin(clock * 1.7 + i * 1.3)) * ky - spec.ankle)
      } else {
        // Sitting: hind paws out in front of the haunches, toes turned out.
        carryTo(w.sit, spec.hipX + sitBack + .42 * ky, spec.footZ + s * .16 * ky, 0)
        // Lying: tucked forward beside the belly.
        carryTo(lying, spec.hipX + .6 * ky, s * (wide + .2 * ky), 0)
        // Sliding: trailing straight out behind.
        carryTo(w.slide, spec.hipX - .7 * ky, s * (wide + .1 * ky), 0)
        const hipUp = d.mid + rollDy - (spec.hipY - d.mid)
        carryTo(w.roll, spec.hipX + (.28 + .05 * Math.sin(clock * 1.9 + i + quirk)) * ky, -spec.hipZ * (1.7 + .15 * Math.sin(clock * 1.3 + i)),
          hipUp + .42 * ky - spec.ankle)
        splay = s * (.5 * w.sit + .3 * lying)
      }
      foot.x += pullX; foot.y += pullY; foot.z += pullZ
      if (splay) {
        // Turn the sole toward the animal's own side: its heading swings toward its right or left.
        const c = Math.cos(splay), sn = Math.sin(splay), fx = foot.hx, fz = foot.hz
        foot.hx = fx * c - fz * sn; foot.hz = fz * c + fx * sn
      }
      // A carried foot is neither mid-step nor toe-down: it is set down wherever it ends up.
      foot.swing *= w.stand; foot.lift *= w.stand
      // Never ask a leg to reach further than its bones: bring the paw in toward the pivot.
      creatureHip(pose, member, i, hipAt)
      const far = legReach(spec) * scale * REACH, ankle = spec.ankle * scale
      const rx = foot.x - hipAt.x, ry = foot.y + ankle - hipAt.y, rz = foot.z - hipAt.z
      const dist = Math.sqrt(rx * rx + ry * ry + rz * rz)
      if (dist > far && Number.isFinite(dist)) {
        const k = far / dist
        foot.x = hipAt.x + rx * k; foot.y = hipAt.y + ry * k - ankle; foot.z = hipAt.z + rz * k
      }
    }
  }

  /** The weighted mean of one joint angle over the six ways of holding itself. */
  const held = (stand: number, sit: number, roll: number, fish: number, rest: number, slide: number) =>
    w.stand * stand + w.sit * sit + w.roll * roll + w.fish * fish + w.rest * rest + w.slide * slide

  function animate(t: number, look: BearLook): void {
    if (!Number.isFinite(t)) t = 0
    clock = t
    weigh(look, w)
    const pace = clamp01(look.pace), stride = finite(look.stride)
    const alert = ease(look.alert), play = ease(look.play) * (1 - pace) * lively
    const turn = Math.max(-.64, Math.min(.64, finite(look.turn)))
    // It sniffs the snow only on its feet, and looks up from it when something has its attention.
    const feed = ease(look.feed) * (1 - alert) * w.stand
    const step = Math.sin(2 * Math.PI * stride)
    // A cub at play bounces on the spot, front end first.
    const bounce = play * Math.max(0, Math.sin(t * 3.4 + quirk)) ** 4 * w.stand
    carry.position.y = .08 * ky * bounce
    // The walk rolls onto the side whose feet are planted; on its back it wriggles into the snow.
    carry.rotation.x = sway * pace * step + .24 * w.roll * Math.sin(t * 2.7) + .1 * play * Math.sin(t * 5.1) * w.stand
    carry.rotation.y = wag * pace * Math.cos(2 * Math.PI * stride) + .07 * w.roll * Math.sin(t * 1.9)
    carry.rotation.z = .1 * bounce
    // Breathing, slower when it is lying still.
    const breath = Math.sin(t * (cub ? 2.2 : 1.25) * (1 - .3 * (w.rest + w.fish)) + quirk)
    bodyNode.scale.set(1, 1 + .006 * breath, 1 + .011 * breath)

    // The head nods once a step and is carried lower at the walk.
    const nod = pace * (.03 * Math.sin(4 * Math.PI * stride) - walkLow)
    const idle = (1 - alert) * (1 - pace)
    const neckStand = (neckRest + .03 * Math.sin(t * .9 + quirk) + alert * (cub ? .22 : .3) + .12 * play + nod) * (1 - feed)
      + (feedNeck + .03 * Math.sin(t * 2.1)) * feed
    const neckTurnStand = (.1 * Math.sin(t * .31 + quirk) * idle + turn * alert * .42 + headSway * pace * step) * (1 - feed)
      + .12 * Math.sin(t * .7) * feed
    const headStand = (headRest - alert * .05 - nod * .5 + .08 * bounce) * (1 - feed)
      + (feedHead - feedNeck + .04 * Math.sin(t * 4.3)) * feed
    const headTurnStand = (.18 * Math.sin(t * .47 + quirk) * idle + turn * alert * .58) * (1 - feed)
    neck.position.set(neckAt[0] + .12 * ky * feed, neckAt[1] - feedDrop * feed, 0)
    neck.rotation.z = held(neckStand,
      // Sitting, the neck comes back level against the raised chest and the bear looks about.
      neckRest - .3 + .04 * Math.sin(t * .8) + alert * .2,
      // On its back, the head curls up off the snow toward its paws.
      -.5 + .1 * Math.sin(t * 1.1),
      // At the ice hole: nose down between the fore paws, and held there.
      -.55,
      // Resting: chin down toward the paws.
      -.5 + .015 * Math.sin(t * .6),
      // Sliding: head up to see where it is going.
      .12)
    neck.rotation.y = held(neckTurnStand, .25 * Math.sin(t * .37 + quirk) * (1 - alert) + turn * alert * .42,
      .2 * Math.sin(t * 1.3), .02 * Math.sin(t * .21), .12, 0)
    head.rotation.z = held(headStand, -.1 - alert * .05, -.3, -.6 + .015 * Math.sin(t * .5), -.25, .12)
    head.rotation.y = held(headTurnStand, .3 * Math.sin(t * .29 + 1 + quirk) * (1 - alert) + turn * alert * .58,
      .45 * Math.sin(t * 1.7), 0, .1, .1 * Math.sin(t * .8))
    // The head tilt of a cub that wants to play, and the lolling of one on its back.
    head.rotation.x = held(.28 * play * Math.sin(t * 2.3), .15 * play * Math.sin(t * 2.3) + (cub ? .12 * Math.sin(t * .6 + quirk) : 0),
      .4 * Math.sin(t * .9), 0, .08, 0)
    // The mouth only ever parts a little: a play face, a sniff, a contented roll. Never a gape.
    jaw.rotation.z = -(.02 + .1 * play * (.5 + .5 * Math.sin(t * 4.1)) + .04 * feed * Math.max(0, Math.sin(t * 6)) + .06 * w.roll)
    const blink = 1 - .95 * smooth(Math.cos(t * 1.24 + .18 * Math.sin(t * .7) + quirk), .992, .9999)
    eyes.scale.y = Math.max(.06, blink - .55 * w.rest - .3 * w.roll * (.5 + .5 * Math.sin(t * .8)))
    for (let i = 0; i < earPivots.length; i++) {
      const flick = Math.max(0, Math.cos(t * 1.6 + 2.4 * i + quirk)) ** 42
      earPivots[i].rotation.x = sides[i] * (.06 * Math.sin(t * .8 + i) + .3 * flick - .12 * alert + .15 * w.rest)
    }
    tail.rotation.z = .08 * Math.sin(t * 1.3 + quirk) * (1 - pace)
    tail.rotation.y = .3 * play * Math.sin(t * 7)
    // On its back the hind paws show their soles. The rig has just levelled them, so this only
    // ever adds to a level paw and is the same however often it runs.
    for (let i = 0; i < joints.length && i < legs.length; i++) {
      if (legs[i].fore) continue
      const paw = joints[i].foot
      paw.rotation.z = Math.max(paw.rotation.z, .9 * w.roll)
    }
  }

  const rig: CreatureRig = { root, trunk, legs: joints, fold: [.5, .3] }
  return { rig, animate, posture }
}
