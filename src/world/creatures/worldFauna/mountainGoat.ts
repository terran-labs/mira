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
  /** Head size: a kid's is large for its body. */
  head: number
  /** Height of the shoulder hump, and how long the coat hangs, metres. */
  hump: number; shag: number
}

const BUILDS: Readonly<Record<GoatKind, GoatBuild>> = {
  billy: { horn: 1, hornWidth: 1, beard: 1, head: 1, hump: .035, shag: .05 },
  nanny: { horn: .92, hornWidth: .78, beard: .62, head: .97, hump: .012, shag: .042 },
  yearling: { horn: .5, hornWidth: .74, beard: .28, head: 1.06, hump: 0, shag: .036 },
  kid: { horn: .16, hornWidth: .6, beard: 0, head: 1.24, hump: -.02, shag: .034 },
}

const wool = color(0xefe8d8), warm = color(0xcdbd9c), ivory = color(0xfaf5ea)
const black = color(0x1c1917), slate = color(0x4a4340), inner = color(0xb99a86)

/** Wool, yellower underneath and along the haunch where a goat sits and rolls. */
const coatPaint: Paint = (p, h) => {
  const under = mix(wool, warm, .5 * (1 - smooth(h, -1, -.2)))
  return mix(under, ivory, .55 * smooth(h, .35, 1))
}

function goatHead(ctx: Coat, neck: THREE.Group, build: GoatBuild) {
  const head = joint(neck, 'Poll', .215, .275)
  head.scale.setScalar(build.head)
  const face = new Sculpt(ctx, head, 'Face and crown')
  // Nose and horns share one polished part, so a goat has as many parts as a deer and draws with
  // the deer's own pipelines (batch.ts).
  const wet = new Sculpt(ctx, head, 'Nose and horns', true)
  const eyes = joint(head, 'Eyelids', .058, .004, 0)
  const glass = new Sculpt(ctx, eyes, 'Corneas', true)
  const earPivots: THREE.Group[] = []
  // A long, straight profile: no stop at the brow, as a deer has.
  face.loft([[-.112, -.004, 0, .015, .03], [-.088, .002, 0, .078, .07], [-.03, .008, 0, .1, .086],
    [.04, -.008, 0, .097, .078], [.106, -.04, 0, .081, .06], [.168, -.073, 0, .066, .049],
    [.214, -.097, 0, .056, .047], [.244, -.111, 0, .036, .039], [.254, -.117, 0, .014, .021]],
  (p, h, f, t) => {
    const cheek = mix(ivory, warm, .28 * (1 - smooth(h, -.9, -.2)))
    const muzzle = mix(cheek, slate, .5 * smooth(t, .84, 1))
    const orbit = ((p.x - .058) / .04) ** 2 + ((p.y - .004) / .026) ** 2
    return mix(muzzle, slate, .72 * (1 - smooth(orbit, .3, 1.9)) * smooth(Math.abs(f), .5, .9))
  }, { rings: 22, steps: 3, coat: .012, grain: 2 })
  // The lower jaw, and the beard that hangs from it.
  face.loft([[.02, -.06, 0, .034, .052], [.094, -.105, 0, .037, .05], [.17, -.139, 0, .027, .04],
    [.216, -.147, 0, .018, .031], [.234, -.143, 0, .004, .012]], warm, { rings: 12, steps: 2, coat: .012 })
  if (build.beard > 0) {
    const long = .17 * build.beard
    face.loft([[.128, -.118, 0, .03, .024], [.126, -.148, 0, .031, .023], [.112, -.148 - long * .5, 0, .02, .016],
      [.09, -.148 - long, 0, .0015, .0015]], ivory, { rings: 9, steps: 2, coat: .03 * (.5 + build.beard * .5), direction: 1 })
  }
  wet.oval([.241, -.105, 0], [.024, .021, .036], 0x191616, -.32, 14)
  for (const s of sides) {
    const z = s * .078
    glass.oval([0, 0, z], [.024, .0145, .011], 0x2b2119, -.12, 14)
    glass.oval([.003, 0, s * .083], [.018, .0115, .009], 0x6d4c22, -.12, 14)
    // A goat's pupil is a level bar.
    glass.oval([.004, 0, s * .0885], [.0125, .0042, .0048], 0x0d0b0a, 0, 10)
    glass.oval([.01, .004, s * .0915], [.0022, .0016, .0011], 0xc3ced2, 0, 7)
    face.tube([[.03, .008, s * .083, .001], [.05, .021, s * .085, .004], [.072, .017, s * .081, .0036],
      [.092, -.002, s * .07, .0005]], slate)
    wet.oval([.25, -.104, s * .024], [.01, .0048, .005], 0x080707, .57, 8)
    face.tube([[.164, -.114, s * .042, .0007], [.196, -.124, s * .043, .0024], [.224, -.127, s * .034, .0022],
      [.245, -.122, s * .011, .0011]], slate, 6)
    // Horns rise from the crown and sweep back in one clean curve to a point.
    const l = build.horn, w = build.hornWidth
    wet.tube([[-.03, .062, s * .032, .021 * w], [-.04, .098 * (.6 + .4 * l), s * .036, .02 * w],
      [-.04 - .026 * l, .1 + .07 * l, s * (.038 + .006 * l), .0155 * w],
      [-.04 - .075 * l, .1 + .132 * l, s * (.038 + .013 * l), .011 * w],
      [-.04 - .135 * l, .1 + .165 * l, s * (.038 + .02 * l), .006 * w],
      [-.04 - .182 * l, .1 + .172 * l, s * (.038 + .024 * l), .0006]],
    (p, h, f, t) => mix(color(0x2b2624), black, smooth(t, .1, .6)), 10, 3)
    const pivot = joint(head, 'Listening ear', -.062, .036, s * .055)
    const ear = new Sculpt(ctx, pivot, 'Pinna')
    ear.loft([[0, 0, 0, .011, .011], [-.018, .026, s * .036, .023, .02], [-.034, .05, s * .078, .025, .036],
      [-.044, .072, s * .116, .015, .027], [-.047, .083, s * .137, .001, .002]],
    (p, h, f, t) => mix(ivory, inner, .7 * smooth(p.x + t * .05, .0, .02) * (1 - smooth(t, .6, .92))),
    { rings: 12, steps: 3, coat: .008, grain: 2, axis: [0, 1, 0] })
    ear.finish()
    earPivots.push(pivot)
  }
  face.finish()
  glass.finish()
  wet.finish()
  return { head, earPivots, eyes }
}

// One leg as four rigid parts, as the deer's: each hangs down -Y from its upper joint and overlaps
// the next, so the coat closes over every angle a scramble reaches. The upper two wear the wool
// breeches, full at the thigh and forearm and cut off above a clean cannon.
function goatLeg(ctx: Coat, root: THREE.Group, spec: LegSpec, build: GoatBuild): LegJoints {
  const front = spec.fore, u = spec.upper, l = spec.lower, c = spec.cannon, shag = build.shag
  const breeches: Paint = (p, h, f, t) => mix(wool, warm, .12 + .3 * t)
  const shin: Paint = (p, h, f, t) => mix(wool, warm, .25 + .25 * t)
  const upper = joint(root, front ? 'Shoulder' : 'Haunch'), lower = joint(root, front ? 'Forearm' : 'Gaskin')
  const cannon = joint(root, 'Cannon'), foot = joint(root, 'Hoof')
  const muscle = new Sculpt(ctx, upper, front ? 'Shoulder wool' : 'Haunch wool')
  muscle.loft(front
    ? [[.0, .11, 0, .09, .055], [.005, .03, 0, .13, .095], [0, -u * .5, 0, .118, .094], [0, -u, 0, .094, .08], [0, -u - .035, 0, .055, .05]]
    : [[.02, .12, 0, .1, .055], [.02, .03, 0, .155, .098], [.01, -u * .5, 0, .138, .098], [0, -u, 0, .1, .08], [0, -u - .04, 0, .056, .048]],
  breeches, { rings: 13, steps: 2, coat: shag * .8, direction: 1 })
  muscle.finish(true)
  const shank = new Sculpt(ctx, lower, front ? 'Forearm wool' : 'Gaskin wool')
  shank.loft(front
    ? [[0, .035, 0, .07, .06], [0, -.02, 0, .094, .08], [0, -l * .45, 0, .083, .073], [0, -l * .8, 0, .052, .047], [0, -l, 0, .036, .034], [0, -l - .02, 0, .023, .022]]
    : [[0, .04, 0, .07, .058], [0, -.02, 0, .097, .077], [-.004, -l * .45, 0, .08, .066], [-.004, -l * .82, 0, .048, .043], [0, -l, 0, .039, .035], [0, -l - .022, 0, .025, .023]],
  breeches, { rings: 13, steps: 2, coat: shag, direction: 1 })
  shank.finish(true)
  const bone = new Sculpt(ctx, cannon, 'Cannon coat')
  bone.loft([[0, .02, 0, .034, .032], [0, -.03, 0, .031, .028], [0, -c * .5, 0, .024, .024], [0, -c * .9, 0, .027, .026],
    [0, -c, 0, .031, .029], [0, -c - .018, 0, .02, .02]], shin, { rings: 10, steps: 2, coat: .01, direction: 1 })
  bone.finish(true)
  const toes = new Sculpt(ctx, foot, 'Cloven hoof')
  toes.loft([[-.004, spec.ankle + .016, 0, .028, .026], [.004, spec.ankle - .02, 0, .028, .028], [.012, .03, 0, .024, .028]], shin, { rings: 8, steps: 2 })
  // Wide-set toes with a soft pad between them are how it stands on a slab.
  splitHoof(toes, 0x1f1b18, 1.45)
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
  body.loft([[-.535, .752, 0, .05, .055], [-.475, .748, 0, .176, .155], [-.35, .738, 0, .238, .198],
    [-.19, .728, 0, .247, .206], [-.02, .73, 0, .259, .21], [.14, .745 + hump * .4, 0, .281 + hump * .6, .212],
    [.262, .77 + hump * .5, 0, .294 + hump * .7, .198], [.372, .775 + hump * .3, 0, .25 + hump * .4, .165],
    [.455, .772, 0, .158, .116], [.482, .765, 0, .055, .06]],
  coatPaint, { rings: 24, steps: 3, coat: shag })
  // The skirt: wool that hangs below the barrel and hides where the legs begin.
  body.loft([[-.4, .56, 0, .012, .05], [-.27, .53, 0, .06, .13], [0, .515, 0, .07, .145], [.22, .52, 0, .075, .135],
    [.38, .56, 0, .06, .1], [.45, .6, 0, .012, .03]], coatPaint, { rings: 13, steps: 2, coat: shag * 1.25 })
  body.finish(true)
  const tail = joint(torso, 'Tail', -.5, .845)
  const flag = new Sculpt(ctx, tail, 'Stub tail')
  flag.loft([[.02, .01, 0, .03], [-.04, -.012, 0, .038], [-.066, -.062, 0, .028], [-.066, -.108, 0, .004]], ivory, { coat: shag * .7, direction: 1, rings: 9 })
  flag.finish(true)
  const joints = legs.map(spec => goatLeg(ctx, root, spec, build))
  const withers = .84 + hump
  const neck = joint(torso, 'Withers', .32, withers)
  const mane = new Sculpt(ctx, neck, 'Neck and throat')
  mane.loft([[-.13, -.115, 0, .085, .09], [.01, .01, 0, .172, .135], [.095, .108, 0, .158, .118],
    [.146, .19, 0, .126, .098], [.19, .25, 0, .1, .084], [.216, .278, 0, .078, .07]],
  (p, h) => mix(coatPaint(p, h, 0, 0), warm, .16 * (1 - smooth(h, -.8, .1))), { rings: 20, steps: 3, coat: shag })
  mane.finish(true)
  const { head, earPivots, eyes } = goatHead(ctx, neck, build)
  const down = -1.98, noseDown = -1.02
  const nose = new THREE.Vector3(), size = new THREE.Vector3()
  function animate(t: number, look: DeerLook) {
    const dip = look.feed * (1 - look.alert), alert = look.alert, easy = look.rest * (1 - alert)
    const play = (look.play ?? 0) * (1 - look.pace)
    const swing = Math.sin(t * .31)
    // It carries its head low and level on the move and picks its footing with it.
    const nod = look.pace * (.05 * Math.sin(Math.PI * 4 * look.stride) - .16)
    // A kid meeting a patient visitor pops straight up on all fours.
    const hop = young && play > .01 ? play * Math.max(0, Math.sin(t * 3.1)) ** 6 : 0
    torso.position.y = -hipHeight + .06 * hop
    torso.rotation.z = .07 * hop
    neck.position.set(.32 + .075 * dip, withers - .2 * dip, 0)
    neck.rotation.z = (-.16 + .028 * Math.sin(t * 1.5) + alert * .3 + .1 * play - .26 * easy + nod) * (1 - dip) + down * dip
    neck.rotation.y = (.13 * swing * (1 - alert) * (1 - look.pace) + look.turn * alert * .42) * (1 - dip)
    head.rotation.y = ((-.1 + .24 * Math.sin(.47 * t)) * (1 - alert) * (1 - look.pace) + look.turn * alert * .6) * (1 - dip)
    head.rotation.x = .26 * play * Math.sin(t * 2) * (1 - dip)
    head.rotation.z = (.04 - alert * .16 + .16 * easy - nod * .7) * (1 - dip) + dip * (noseDown - down + .045 * Math.sin(t * 5.6))
    if (dip > .001) {
      // The muzzle comes down to the ground it stands over. The trunk already lies along the
      // slope, so this is a small correction: any more would draw the neck out of the shoulder.
      neck.updateWorldMatrix(true, true)
      head.localToWorld(nose.set(.24, -.14, 0))
      root.getWorldScale(size)
      const target = land(nose.x, nose.z) + .018 * size.y
      if (Number.isFinite(target)) neck.position.y += Math.max(-.24, Math.min(.24, (target - nose.y) / size.y)) * dip
    }
    eyes.scale.y = 1 - .95 * smooth(Math.cos(t * 1.17 + .18 * Math.sin(t * .63)), .992, .9999) - .4 * easy
    for (let i = 0; i < 2; i++) {
      const flick = Math.max(0, Math.cos(t * 1.7 + 2.6 * i)) ** 42
      earPivots[i].rotation.x = sides[i] * (.1 * Math.sin(t * .7 + i) + .5 * flick - .3 * alert - .1 * play + .3 * easy)
    }
    tail.rotation.x = .3 * Math.max(0, Math.sin(t * 1.5)) ** 18
    tail.rotation.z = -.5 * alert * (young ? 1 : .4)
    tail.rotation.y = (.12 * Math.sin(t * 1.1) + .5 * play * Math.sin(t * 8)) * (1 - .5 * look.pace)
  }
  const rig: CreatureRig = { root, trunk, legs: joints, fold: [1.05, .5] }
  return { rig, animate }
}
