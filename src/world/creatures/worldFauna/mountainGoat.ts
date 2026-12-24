/**
 * A mountain goat (#820), sculpted from the same lofts, coat and joints as the deer (deer.ts) and
 * driven by the same rig. What makes it a goat and not a pale deer: a deep shaggy barrel under a
 * humped shoulder, short legs in wool breeches, a long straight face with a beard, and two small
 * black horns. White on grey granite is what lets a player find one from the road.
 *
 * Metres at unit scale in the body frame: +X forward, +Y up from the ground, +Z right.
 */
import * as THREE from 'three/webgpu'
import type { Coat, Paint } from './sculpt'
import type { LegSpec } from '../plan'
import type { CreatureRig, LegJoints } from '../rig'
import { splitHoof, type DeerLook } from './deer'
import { Sculpt, joint, sides, color, mix, smooth } from './sculpt'

export type GoatKind = 'nanny' | 'kid' | 'yearling' | 'billy'

interface GoatBuild {
  /** Horn length and thickness, and beard length, against a grown billy's. */
  horn: number; hornWidth: number; beard: number
  /** Head size: a kid's is large for its body. And how long its muzzle is: a young one's is short and round. */
  head: number; muzzle: number
  /** Height of the shoulder hump, and how long the coat hangs, metres. */
  hump: number; shag: number
}

const BUILDS: Readonly<Record<GoatKind, GoatBuild>> = {
  billy: { horn: 1, hornWidth: 1, beard: 1, head: 1.08, muzzle: 1.23, hump: .16, shag: .09 },
  nanny: { horn: .95, hornWidth: .8, beard: .7, head: 1.02, muzzle: 1.18, hump: .12, shag: .076 },
  yearling: { horn: .61, hornWidth: .72, beard: .43, head: 1.06, muzzle: 1.03, hump: .078, shag: .062 },
  kid: { horn: .1, hornWidth: .48, beard: 0, head: 1.22, muzzle: .74, hump: .025, shag: .047 },
}

// Cream, not white: under a blue sky a whiter coat has no shape left at a few metres. The shaded wool
// underneath and down the legs is painted, since the sky fills in what shadow there is.
const wool = color(0xede9df), warm = color(0xc5b69e), ivory = color(0xfffcf3), umber = color(0x786553)
const black = color(0x1c1917), slate = color(0x4a4340), inner = color(0x99796a)

/** Wool, warmer and darker down the flank and underneath, and palest along the back. */
const coatPaint: Paint = (p, h) => {
  // Broad changes of value survive the loss of individual hairs in the middle mesh.
  const fold = Math.sin(36 * p.x - 9 * p.y + 2 * Math.sin(11 * p.y))
  const flank = mix(wool, warm, .63 * (1 - smooth(h, -.85, .52)) + .09 * fold)
  return mix(mix(flank, umber, .45 * (1 - smooth(h, -1, -.55))), ivory, .75 * smooth(h, .3, 1))
}

function goatHead(ctx: Coat, neck: THREE.Group, build: GoatBuild) {
  const head = joint(neck, 'Poll', .253, .28)
  head.scale.setScalar(build.head)
  const face = new Sculpt(ctx, head, 'Face and crown')
  // Nose and horns share one polished part, so a goat has as many parts as a deer and draws with
  // the deer's own pipelines (batch.ts).
  const wet = new Sculpt(ctx, head, 'Nose and horns', true)
  const eyes = joint(head, 'Eyelids', .058, .004, 0)
  const glass = new Sculpt(ctx, eyes, 'Corneas', true)
  const earPivots: THREE.Group[] = []
  // Everything ahead of the eyes, drawn in and filled out by how short the muzzle is.
  const { muzzle } = build, blunt = 1 + .5 * (1 - muzzle)
  const snout = (points: number[][]) => points.map(([x, y, z, h, w = h]) => {
    const t = smooth(x, .04, .2), k = 1 + (blunt - 1) * t
    return [x > .04 ? .04 + (x - .04) * muzzle : x, y * (1 - .3 * (1 - muzzle) * t), z, h * k, w * k]
  })
  // A long, straight profile: no stop at the brow, as a deer has.
  face.loft(snout([[-.112, -.004, 0, .015, .03], [-.088, .002, 0, .078, .07], [-.03, .008, 0, .1, .086],
    [.04, -.008, 0, .097, .078], [.106, -.04, 0, .081, .06], [.168, -.073, 0, .066, .05],
    [.21, -.095, 0, .057, .048], [.238, -.109, 0, .044, .041], [.254, -.117, 0, .027, .028], [.261, -.12, 0, .008, .009]]),
  (p, h, f, t) => {
    const cheek = mix(mix(wool, warm, .08 + .38 * smooth(t, .5, .85)), umber, .4 * (1 - smooth(h, -.9, .1)))
    const lips = mix(cheek, slate, .55 * smooth(t, .78, 1))
    const orbit = ((p.x - .058) / .04) ** 2 + ((p.y - .004) / .026) ** 2
    return mix(lips, slate, .88 * (1 - smooth(orbit, .35, 2.5)) * smooth(Math.abs(f), .5, .9))
  }, { rings: 14, steps: 2, grain: 1.6 })
  // The lower jaw, and the beard that hangs from it.
  face.loft(snout([[.02, -.06, 0, .034, .052], [.094, -.105, 0, .037, .05], [.17, -.139, 0, .027, .04],
    [.216, -.147, 0, .02, .032], [.236, -.144, 0, .006, .012]]), mix(warm, wool, .5), { rings: 9, steps: 2 })
  if (build.beard > 0) {
    const long = .215 * build.beard
    face.loft(snout([[.144, -.114, 0, .042, .035], [.143, -.148, 0, .052, .04], [.156, -.148 - long * .5, 0, .035, .026],
      [.139, -.148 - long, 0, .004, .005]]), (p, h, f, t) => mix(warm, ivory, t),
    { rings: 9, steps: 3, coat: .055 * (.5 + build.beard * .5), direction: 1 })
  }
  const [nx, ny] = snout([[.243, -.103, 0, 0]])[0]
  wet.oval([nx, ny, 0], [.027, .023, .039], 0x191614, -.38, 10)
  for (const s of sides) {
    const z = s * .078
    glass.oval([0, 0, z], [.024, .0145, .011], 0x1b1513, -.12, 10)
    glass.oval([.003, 0, s * .083], [.018, .0115, .009], 0x523619, -.12, 8)
    // A goat's pupil is a level bar.
    glass.oval([.004, 0, s * .0885], [.0125, .0042, .0048], 0x080604, .22, 7)
    glass.oval([.01, .004, s * .0915], [.0022, .0016, .0011], 0xe7eff5, 0, 6)
    face.tube([[.03, .008, s * .083, .001], [.05, .021, s * .085, .004], [.072, .017, s * .081, .0036],
      [.092, -.002, s * .07, .0005]], slate)
    wet.oval([nx + .015, ny + .001, s * .028], [.011, .006, .006], 0x080707, .57, 7)
    face.tube(snout([[.164, -.114, s * .042, .0007], [.196, -.124, s * .043, .0024], [.224, -.127, s * .034, .0022],
      [.245, -.122, s * .011, .0011]]).map(([x, y, z, r]) => [x, y, z * blunt, r]), slate, 6)
    // Horns rise from the crown and sweep back in one clean curve to a point.
    const l = build.horn, w = build.hornWidth
    wet.tube([[-.03, .062, s * .034, .028 * w], [-.04, .098 * (.6 + .4 * l), s * .038, .026 * w],
      [-.04 - .032 * l, .1 + .078 * l, s * (.038 + .006 * l), .021 * w],
      [-.04 - .078 * l, .1 + .156 * l, s * (.038 + .013 * l), .015 * w],
      [-.04 - .139 * l, .1 + .208 * l, s * (.038 + .02 * l), .008 * w],
      [-.04 - .199 * l, .1 + .232 * l, s * (.038 + .046 * l), .0006]],
    (p, h, f, t) => mix(color(0x39312b), black, smooth(t, .1, .6) + .25 * Math.sin(43 * t)), 9, 2)
    const pivot = joint(head, 'Listening ear', -.062, .036, s * .055)
    const ear = new Sculpt(ctx, pivot, 'Pinna')
    ear.loft([[0, 0, 0, .011, .011], [-.018, .026, s * .036, .023, .02], [-.034, .05, s * .078, .025, .036],
      [-.044, .072, s * .116, .015, .027], [-.047, .083, s * .137, .001, .002]],
    (p, h, f, t) => mix(ivory, inner, .95 * smooth(p.x + t * .05, .0, .016) * (1 - smooth(t, .6, .92))),
    { rings: 9, steps: 2, grain: 2, axis: [0, 1, 0] })
    ear.finish()
    earPivots.push(pivot)
  }
  face.finish()
  glass.finish()
  wet.finish()
  // Where it crops from: the tip of the lips, however long the muzzle is.
  const [lipX, lipY] = snout([[.258, -.128, 0, 0]])[0]
  return { head, earPivots, eyes, lips: new THREE.Vector3(lipX, lipY, 0) }
}

// One leg as four rigid parts, as the deer's: each hangs down -Y from its upper joint and overlaps
// the next, so the coat closes over every angle a scramble reaches. The upper two wear the wool
// breeches, full at the thigh and forearm and cut off above a clean cannon.
function goatLeg(ctx: Coat, root: THREE.Group, spec: LegSpec, build: GoatBuild): LegJoints {
  const front = spec.fore, u = spec.upper, l = spec.lower, c = spec.cannon, shag = build.shag
  // One run of colour from the hip, as pale as the flank it lies on, to the knee.
  const thigh: Paint = (p, h, f, t) => mix(wool, warm, .04 + .26 * t), breeches: Paint = (p, h, f, t) => mix(wool, warm, .28 + .32 * t)
  // Darkest at the knee, where a goat kneels, and dusky down to the hoof.
  const shin: Paint = (p, h, f, t) => mix(warm, umber, .75 - .45 * smooth(t, .05, .45) + .3 * smooth(t, .8, 1))
  const upper = joint(root, front ? 'Shoulder' : 'Haunch'), lower = joint(root, front ? 'Forearm' : 'Gaskin')
  const cannon = joint(root, 'Cannon'), foot = joint(root, 'Hoof')
  const muscle = new Sculpt(ctx, upper, front ? 'Shoulder wool' : 'Haunch wool')
  muscle.loft(front
    ? [[.0, .15, 0, .06, .03], [.005, .05, 0, .125, .08], [0, -u * .5, 0, .122, .092], [0, -u, 0, .1, .084], [0, -u - .035, 0, .055, .05]]
    : [[.03, .16, 0, .07, .03], [.03, .05, 0, .15, .082], [.01, -u * .5, 0, .14, .096], [0, -u, 0, .104, .084], [0, -u - .04, 0, .056, .048]],
  thigh, { rings: 10, steps: 1, coat: shag * .8, direction: 1 })
  muscle.finish(true)
  const shank = new Sculpt(ctx, lower, front ? 'Forearm wool' : 'Gaskin wool')
  shank.loft(front
    ? [[0, .035, 0, .07, .06], [0, -.02, 0, .098, .084], [0, -l * .45, 0, .094, .083], [0, -l * .85, 0, .078, .07], [0, -l, 0, .04, .038], [0, -l - .02, 0, .023, .022]]
    : [[0, .04, 0, .07, .058], [0, -.02, 0, .1, .08], [-.006, -l * .45, 0, .092, .076], [-.008, -l * .85, 0, .07, .062], [0, -l, 0, .042, .038], [0, -l - .022, 0, .025, .023]],
  breeches, { rings: 10, steps: 1, coat: shag * .92, direction: 1 })
  shank.finish(true)
  const bone = new Sculpt(ctx, cannon, 'Cannon coat')
  bone.loft([[0, .02, 0, .034, .032], [0, -.03, 0, .031, .028], [0, -c * .5, 0, .024, .024], [0, -c * .9, 0, .027, .026],
    [0, -c, 0, .031, .029], [0, -c - .018, 0, .02, .02]], shin, { rings: 8, steps: 1 })
  bone.finish(true)
  const toes = new Sculpt(ctx, foot, 'Cloven hoof')
  toes.loft([[-.004, spec.ankle + .016, 0, .028, .026], [.004, spec.ankle - .02, 0, .028, .028], [.012, .03, 0, .024, .028]], shin, { rings: 8, steps: 2 })
  // Wide-set toes with a soft pad between them are how it stands on a slab.
  splitHoof(toes, 0x141315, 1.55)
  toes.finish(true)
  return { upper, lower, cannon, foot }
}

/** A goat built to be driven by `creatures/rig.ts`. `root` is posed by the rig, never frozen. */
export function mountainGoat(ctx: Coat, root: THREE.Group, kind: GoatKind, legs: readonly LegSpec[], hipHeight: number,
  land: (x: number, z: number) => number) {
  const build = BUILDS[kind], young = kind === 'kid', hump = build.hump, shag = build.shag
  const trunk = joint(root, 'Goat trunk', 0, hipHeight)
  const torso = joint(trunk, 'Goat torso', 0, -hipHeight)
  const body = new Sculpt(ctx, torso, 'Mountain goat')
  // The barrel closes to a point behind, so its dark underside would gather there as a stain on the rump.
  // Barrel and skirt turn pale together toward the tail, or the one would end in a line on the other.
  const under = (p: THREE.Vector3, h: number) => coatPaint(p, h + Math.max(0, .15 - h) * (1 - smooth(p.x, -.45, -.18)), 0, 0)
  // Carry the crest in the silhouette at every distance. A narrow waist opens
  // into the brisket, with a low saddle just ahead of the haunches.
  body.loft([[-.54, .727, 0, .058, .046], [-.477, .717, 0, .161, .136], [-.35, .71, 0, .214, .169],
    [-.19, .715, 0, .226, .168], [-.015, .735 + hump * .13, 0, .255 + hump * .13, .193],
    [.145, .753 + hump * .4, 0, .283 + hump * .4, .212], [.27, .757 + hump * .5, 0, .295 + hump * .5, .207],
    [.37, .75 + hump * .42, 0, .284 + hump * .42, .185], [.466, .744 + hump * .23, 0, .225 + hump * .23, .14],
    [.543, .726, 0, .075, .054]], under, { rings: 21, steps: 3, coat: shag * 1.24, drape: .38 })
  body.loft([[-.36, .64, 0, .012, .04], [-.24, .594, 0, .09, .113], [-.02, .556, 0, .11, .13],
    [.17, .546, 0, .123, .139], [.31, .56, 0, .119, .128], [.46, .65, 0, .018, .03]],
  (p, h) => under(p, -.55 + .25 * h), { rings: 12, steps: 2, coat: shag, drape: .52 })
  // Long hair over the ridge lies back in the wind.
  if (hump > .03) body.loft([[-.23, .905, 0, .009, .026], [-.035, .94 + hump * .23, 0, .059, .068],
    [.12, .974 + hump * .73, 0, .076, .085], [.257, .99 + hump, 0, .098, .089],
    [.373, .97 + hump * .88, 0, .083, .072], [.455, .91 + hump * .49, 0, .024, .039]],
  mix(wool, ivory, .75), { rings: 9, steps: 2, coat: shag, drape: 1.1 })
  // The bib hangs from the breastbone and stays down when the neck reaches forward.
  body.loft([[.415, .95, 0, .084, .089], [.46, .85, 0, .128, .148], [.463, .74, 0, .119, .135],
    [.452, .602, 0, .088, .103], [.419, .49 - shag, 0, .012, .018]],
  (p, h, f, t) => mix(wool, warm, .45 * t), { rings: 10, steps: 2, coat: shag * 1.17, direction: 1 })
  body.finish(true)
  const tail = joint(torso, 'Tail', -.495, .81)
  const flag = new Sculpt(ctx, tail, 'Stub tail')
  flag.loft([[.02, .01, 0, .03], [-.04, -.012, 0, .038], [-.066, -.062, 0, .028], [-.066, -.108, 0, .004]], ivory, { coat: shag * .7, direction: 1, rings: 9 })
  flag.finish(true)
  const joints = legs.map(spec => goatLeg(ctx, root, spec, build))
  const withers = .84 + hump * .55
  const neck = joint(torso, 'Withers', .32, withers)
  const mane = new Sculpt(ctx, neck, 'Neck and throat')
  // Where it comes out of the pale chest its underside is as pale, or the join is a dark hole with a hard edge.
  const throat: Paint = (p, h, f, t) => {
    const lit = h + Math.max(0, .1 - h) * (1 - smooth(t, .3, .75))
    return mix(coatPaint(p, lit, f, t), warm, .16 * (1 - smooth(lit, -.8, .1)))
  }
  mane.loft([[-.14, -.1, 0, .1, .09], [0, -.015, 0, .233, .169], [.095, .087, 0, .222, .156],
    [.165, .174, 0, .165, .128], [.212, .246, 0, .126, .102], [.254, .28, 0, .081, .076]],
  throat, { rings: 18, steps: 3, coat: shag * 1.28, drape: .46 })
  mane.finish(true)
  const { head, earPivots, eyes, lips } = goatHead(ctx, neck, build)
  const down = -1.98, noseDown = -1.02
  const nose = new THREE.Vector3(), size = new THREE.Vector3()
  function animate(t: number, look: DeerLook) {
    const dip = look.feed * (1 - look.alert), alert = look.alert, easy = look.rest * (1 - alert)
    const play = (look.play ?? 0) * (1 - look.pace)
    const swing = Math.sin(t * .31)
    // It carries its head low and level on the move and picks its footing with it.
    const cycle = Math.PI * 2 * look.stride
    const nod = look.pace * (.055 * Math.sin(2 * cycle - .6) - .115)
    const breath = Math.sin(t * (young ? 2.4 : 1.58) + .35 * swing)
    torso.scale.z = 1 + .013 * breath * (1 - look.pace)
    // The head counters the body's pitch on granite steps. Keep the muzzle
    // free to follow the ground during a bite.
    const balance = look.pace * trunk.rotation.z * .42
    // A kid meeting a patient visitor pops straight up on all fours.
    const hop = young && play > .01 ? play * Math.max(0, Math.sin(t * 3.1)) ** 6 : 0
    torso.position.y = -hipHeight + .06 * hop
    torso.rotation.z = .07 * hop
    neck.position.set(.32 + .075 * dip, withers - .2 * dip, 0)
    neck.rotation.z = (-.575 + .024 * breath + alert * .34 + .1 * play - .18 * easy + nod - balance) * (1 - dip) + down * dip
    neck.rotation.y = (.13 * swing * (1 - alert) * (1 - look.pace) + look.turn * alert * .42) * (1 - dip)
    head.rotation.y = ((-.1 + .24 * Math.sin(.47 * t)) * (1 - alert) * (1 - look.pace) + look.turn * alert * .6) * (1 - dip)
    head.rotation.x = .26 * play * Math.sin(t * 2) * (1 - dip)
    head.rotation.z = (.255 - alert * .14 + .125 * easy - nod * .55 + .033 * look.pace * Math.sin(cycle)) * (1 - dip) + dip * (noseDown - down + .055 * Math.sin(t * 5.6 + .6 * swing))
    if (dip > .001) {
      // The muzzle comes down to the ground it stands over. The trunk already lies along the
      // slope, so this is a small correction: any more would draw the neck out of the shoulder.
      neck.updateWorldMatrix(true, true)
      head.localToWorld(nose.copy(lips))
      root.getWorldScale(size)
      const target = land(nose.x, nose.z) + .012 * size.y
      if (Number.isFinite(target)) neck.position.y += Math.max(-.24, Math.min(.24, (target - nose.y) / size.y)) * dip
    }
    eyes.scale.y = (1 - .95 * smooth(Math.cos(t * 1.17 + .18 * Math.sin(t * .63)), .992, .9999)) * (1 - .4 * easy)
    for (let i = 0; i < 2; i++) {
      const flick = Math.max(0, Math.cos(t * 1.7 + 2.6 * i)) ** 42
      earPivots[i].rotation.x = sides[i] * (.1 * Math.sin(t * .7 + i) + .5 * flick - .3 * alert - .1 * play + .3 * easy)
    }
    tail.rotation.x = .3 * Math.max(0, Math.sin(t * 1.5)) ** 18
    tail.rotation.z = -.5 * alert * (young ? 1 : .4)
    tail.rotation.y = (.12 * Math.sin(t * 1.1) + .5 * play * Math.sin(t * 8)) * (1 - .5 * look.pace)
  }
  const rig: CreatureRig = { root, trunk, legs: joints, fold: [1.25, .64] }
  return { rig, animate }
}
