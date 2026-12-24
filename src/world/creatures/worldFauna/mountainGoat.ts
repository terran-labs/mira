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
  billy: { horn: .86, hornWidth: 1, beard: 1, head: 1.04, muzzle: 1.04, hump: .148, shag: .083 },
  nanny: { horn: .79, hornWidth: .8, beard: .7, head: 1, muzzle: 1.01, hump: .115, shag: .071 },
  yearling: { horn: .55, hornWidth: .78, beard: .38, head: 1.06, muzzle: .9, hump: .07, shag: .058 },
  kid: { horn: .18, hornWidth: .65, beard: 0, head: 1.22, muzzle: .74, hump: .02, shag: .041 },
}

// Long white guard hairs, a warmer undercoat and the dust on the lower legs. Keep shadow
// in the vertex colours where skylight would flatten the hollows between muscles.
const wool = color(0xede9dc), warm = color(0xc6b69b), ivory = color(0xfffcf0), umber = color(0x8e806d)
const black = color(0x191819), slate = color(0x514842), inner = color(0xad806d)

const coatPaint: Paint = (p, h) => {
  const ivoryBack = mix(wool, ivory, smooth(h, .26, .92))
  const flank = mix(ivoryBack, warm, .78 * (1 - smooth(h, -.8, .33)))
  return mix(flank, umber, .62 * (1 - smooth(h, -1, -.56)))
}

function goatHead(ctx: Coat, neck: THREE.Group, build: GoatBuild) {
  const head = joint(neck, 'Poll', .275, .288)
  head.scale.setScalar(build.head)
  const face = new Sculpt(ctx, head, 'Face and crown')
  const wet = new Sculpt(ctx, head, 'Nose and horns', true)
  const eyes = joint(head, 'Eyelids', .063, .002)
  const glass = new Sculpt(ctx, eyes, 'Corneas', true)
  const earPivots: THREE.Group[] = []
  const { muzzle } = build, blunt = 1 + .5 * (1 - muzzle)
  // The orbit stays put as the bridge lengthens with age.
  const snout = (points: number[][]) => points.map(([x, y, z, h, w = h]) => {
    const t = smooth(x, .07, .22), k = 1 + (blunt - 1) * t
    return [x > .07 ? .07 + (x - .07) * muzzle : x, y * (1 - .38 * (1 - muzzle) * t), z, h * k, w * k]
  })
  face.loft(snout([[-.106, .005, 0, .036, .042], [-.055, .006, 0, .097, .082],
    [.018, -.003, 0, .117, .099], [.065, -.014, 0, .103, .082], [.108, -.039, 0, .089, .069],
    [.176, -.077, 0, .071, .058], [.228, -.108, 0, .062, .053], [.258, -.12, 0, .048, .049],
    [.274, -.125, 0, .032, .034]]), (p, h, f, t) => {
    const cheek = mix(mix(wool, warm, .17 + .32 * smooth(t, .5, .9)), umber, .55 * (1 - smooth(h, -.94, -.04)))
    const bridge = mix(cheek, ivory, smooth(h, .37, 1))
    const lips = mix(bridge, slate, .68 * smooth(t, .8, 1))
    const orbit = ((p.x - .063) / .045) ** 2 + ((p.y - .002) / .032) ** 2
    return mix(lips, slate, .84 * (1 - smooth(orbit, .13, 1.65)) * smooth(Math.abs(f), .5, .9))
  }, { rings: 16, steps: 2, vertical: true, grain: 1.7, coat: .018, comb: { locks: 9, drop: .85 } })
  face.loft(snout([[.014, -.066, 0, .031, .043], [.096, -.103, 0, .043, .057], [.19, -.144, 0, .036, .046],
    [.241, -.158, 0, .027, .042], [.261, -.151, 0, .01, .017]]), warm, { rings: 10, steps: 1 })
  if (build.beard > 0) {
    const long = .226 * build.beard
    face.loft(snout([[.174, -.122, 0, .044, .038], [.171, -.172, 0, .056, .041],
      [.178, -.172 - long * .56, 0, .042, .032], [.168, -.172 - long, 0, .012, .01]]),
    (p, h, f, t) => mix(warm, wool, smooth(t, 0, .7)),
    { rings: 8, steps: 2, coat: .093 * build.beard, direction: 1, comb: { locks: 30, drop: .4 } })
  }
  const [nx, ny] = snout([[.266, -.115, 0, 0]])[0]
  wet.oval([nx, ny, 0], [.033, .029, .047], 0x161515, -.39, 10)
  for (const s of sides) {
    glass.oval([0, 0, s * .081], [.026, .016, .013], 0x211b17, -.12, 10)
    glass.oval([.002, 0, s * .087], [.018, .012, .01], 0x694827, -.12, 8)
    glass.oval([.003, 0, s * .093], [.014, .0047, .0057], 0x090808, .13, 7)
    glass.oval([.008, .004, s * .097], [.003, .0023, .0017], 0xf0faff, 0, 6)
    face.tube([[.032, .007, s * .097, .001], [.054, .02, s * .093, .004], [.076, .016, s * .085, .0036],
      [.092, -.002, s * .074, .0005]], slate, 6)
    wet.oval([nx + .017, ny + .002, s * .037], [.012, .0055, .006], 0x050504, .6, 7)
    face.tube(snout([[.178, -.133, s * .051, .001], [.209, -.147, s * .052, .0034],
      [.246, -.152, s * .05, .0033], [.267, -.15, s * .025, .0018]]).map(([x, y, z, r]) => [x, y, z * blunt, r]), slate, 5)
    // Widest at the burr. The tips diverge and hook behind the ears.
    const l = build.horn, w = build.hornWidth
    wet.tube([[-.02, .064, s * .041, .031 * w], [-.026, .098, s * .044, .03 * w],
      [-.026 - .017*l, .098 + .073*l, s * (.044 + .011*l), .025*w],
      [-.026 - .044*l, .098 + .133*l, s * (.044 + .021*l), .02*w],
      [-.026 - .084*l, .098 + .182*l, s * (.044 + .032*l), .015*w],
      [-.026 - .138*l, .098 + .213*l, s * (.044 + .04*l), .008*w],
      [-.026 - .192*l, .098 + .224*l, s * (.044 + .045*l), .0005]],
    (p, h, f, t) => mix(slate, black, .44 + .56 * smooth(t, 0, .57) + .12 * Math.cos(12 * Math.PI * t)), 10, 2)
    const pivot = joint(head, 'Listening ear', -.068, .045, s * .07)
    const ear = new Sculpt(ctx, pivot, 'Pinna')
    ear.loft([[0, 0, 0, .01, .012], [-.032, .022, s * .035, .022, .028], [-.059, .045, s * .076, .023, .046],
      [-.092, .064, s * .108, .015, .033], [-.125, .078, s * .139, .001, .002]],
    (p, h, f, t) => mix(ivory, inner, smooth(s * h, .15, .86) * (1 - smooth(t, .55, .9))),
    { rings: 10, steps: 2, grain: 2, axis: [0, 1, 0] })
    ear.finish()
    earPivots.push(pivot)
  }
  face.finish()
  glass.finish()
  wet.finish()
  const [lipX, lipY] = snout([[.279, -.144, 0, 0]])[0]
  return { head, earPivots, eyes, lips: new THREE.Vector3(lipX, lipY, 0) }
}

// One leg as four rigid parts, as the deer's: each hangs down -Y from its upper joint and overlaps
// the next, so the coat closes over every angle a scramble reaches. The upper two wear the wool
// breeches, full at the thigh and forearm and cut off above a clean cannon.
function goatLeg(ctx: Coat, root: THREE.Group, spec: LegSpec, build: GoatBuild): LegJoints {
  const front = spec.fore, u = spec.upper, l = spec.lower, c = spec.cannon, shag = build.shag
  // One run of colour from the hip, as pale as the flank it lies on, to the knee.
  const thigh: Paint = (p, h, f, t) => mix(wool, warm, .05 + .38 * t), breeches: Paint = (p, h, f, t) => mix(wool, warm, .26 + .42 * t)
  // Darkest at the knee, where a goat kneels, and dusky down to the hoof.
  const shin: Paint = (p, h, f, t) => mix(warm, umber, .66 - .53 * smooth(t, .05, .45) + .3 * smooth(t, .8, 1))
  const upper = joint(root, front ? 'Shoulder' : 'Haunch'), lower = joint(root, front ? 'Forearm' : 'Gaskin')
  const cannon = joint(root, 'Cannon'), foot = joint(root, 'Hoof')
  const muscle = new Sculpt(ctx, upper, front ? 'Shoulder wool' : 'Haunch wool')
  muscle.loft(front
    ? [[.0, .15, 0, .06, .03], [.005, .05, 0, .137, .099], [0, -u * .5, 0, .122, .092], [0, -u * .85, 0, .117, .095], [0, -u - .071, 0, .067, .06]]
    : [[.03, .16, 0, .07, .03], [.03, .05, 0, .155, .104], [.01, -u * .5, 0, .15, .109], [0, -u * .84, 0, .124, .101], [0, -u - .073, 0, .067, .061]],
  thigh, { rings: 10, steps: 2, coat: shag, direction: 1, comb: { locks: 13, drop: .8 } })
  muscle.finish(true)
  const shank = new Sculpt(ctx, lower, front ? 'Forearm wool' : 'Gaskin wool')
  shank.loft(front
    ? [[0, .064, 0, .09, .076], [0, -.02, 0, .105, .092], [0, -l * .45, 0, .087, .077], [0, -l * .85, 0, .066, .06], [0, -l, 0, .056, .05], [0, -l - .036, 0, .035, .032]]
    : [[0, .07, 0, .092, .078], [0, -.02, 0, .108, .093], [-.006, -l * .45, 0, .087, .074], [-.008, -l * .85, 0, .061, .058], [0, -l, 0, .054, .049], [0, -l - .036, 0, .032, .032]],
  breeches, { rings: 10, steps: 2, coat: shag * .93, direction: 1, comb: { locks: 14, drop: .75 } })
  shank.finish(true)
  const bone = new Sculpt(ctx, cannon, 'Cannon coat')
  bone.loft([[0, .02, 0, .052, .045], [0, -.03, 0, .046, .041], [0, -c * .5, 0, .033, .031], [0, -c * .9, 0, .035, .032],
    [0, -c, 0, .038, .034], [0, -c - .018, 0, .03, .03]], shin, { rings: 8, steps: 1 })
  bone.finish(true)
  const toes = new Sculpt(ctx, foot, 'Cloven hoof')
  toes.loft([[-.004, spec.ankle + .016, 0, .035, .031], [.004, spec.ankle - .02, 0, .033, .033], [.012, .03, 0, .024, .028]], shin, { rings: 7, steps: 1 })
  // Wide-set toes with a soft pad between them are how it stands on a slab.
  splitHoof(toes, 0x181614, 1.26)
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
  // Top and bottom of each vertical cut. The bony ridge climbs from the short loin to
  // the shoulder blade while the brisket drops in front of the elbow. One unbroken hide.
  const barrel = [
    [-.565, .778, .675, .046], [-.515, .87, .58, .132], [-.399, .936, .53, .177],
    [-.285, .94, .524, .178], [-.19, .958, .525, .174], [-.076, .981 + hump*.2, .496, .19],
    [.066, 1.009 + hump*.67, .473, .207], [.19, 1.052 + hump*.99, .455, .218],
    [.28, 1.071 + hump, .448, .207], [.365, 1.046 + hump*.76, .469, .181],
    [.463, .975 + hump*.33, .536, .132], [.514, .856, .65, .064],
  ].map(([x, top, bottom, width]) => [x, (top + bottom) / 2, 0, (top - bottom) / 2, width])
  body.loft(barrel, (p, h, f, t) => {
    const back = coatPaint(p, h, f, t)
    // Shallow hollow behind the shoulder and forward of the haunch.
    const furrow = Math.exp(-(((p.x - .074 - h * .095) / .066) ** 2)) + .7 * Math.exp(-(((p.x + .228) / .071) ** 2))
    return back.multiplyScalar(1 - .14 * furrow * f*f)
  }, { rings: 22, steps: 2, vertical: true, coat: shag * 1.35, comb: { locks: 72, drop: 1.85 } })
  body.loft([[.385, .91, 0, .111, .128], [.44, .807, 0, .125, .146], [.467, .69, 0, .108, .121],
    [.464, .596, 0, .074, .087], [.422, .505, 0, .041, .049], [.37, .449, 0, .008, .012]],
  (p, h, f, t) => mix(wool, warm, .55 * t + .22 * (1 - h)),
  { rings: 12, steps: 2, coat: shag * 1.68, direction: 1, comb: { locks: 27, drop: .8 } })
  body.finish(true)
  const tail = joint(torso, 'Tail', -.52, .825)
  const flag = new Sculpt(ctx, tail, 'Stub tail')
  flag.loft([[.02, .01, 0, .03], [-.042, -.011, 0, .041], [-.078, -.05, 0, .032], [-.094, -.102, 0, .005]],
    ivory, { coat: shag * .75, direction: 1, rings: 8, comb: { locks: 8, drop: .35 } })
  flag.finish(true)
  const joints = legs.map(spec => goatLeg(ctx, root, spec, build))
  const withers = .845 + hump * .59
  const neck = joint(torso, 'Withers', .315, withers)
  const mane = new Sculpt(ctx, neck, 'Neck and throat')
  // The ruff narrows behind the jaw. Long hair falls off its underside into a separate
  // breast tuft, so a grazing head can swing down through the tuft without dragging it.
  mane.loft([[-.12, -.082, 0, .135, .109], [.0, .0, 0, .234, .175], [.075, .077, 0, .221, .166],
    [.142, .142, 0, .189, .142], [.208, .209, 0, .154, .116], [.258, .259, 0, .115, .099],
    [.291, .289, 0, .08, .07]], (p, h, f, t) => {
    const lit = h + Math.max(0, .1 - h) * (1 - smooth(t, .28, .68))
    return mix(coatPaint(p, lit, f, t), warm, .18 * (1 - smooth(lit, -.8, .1)))
  }, { rings: 18, steps: 3, coat: shag * 1.24, comb: { locks: 43, drop: 1.65 } })
  mane.finish(true)
  const { head, earPivots, eyes, lips } = goatHead(ctx, neck, build)
  const down = -1.92, noseDown = -1.04
  const nose = new THREE.Vector3(), size = new THREE.Vector3()
  function animate(t: number, look: DeerLook) {
    const dip = look.feed * (1 - look.alert), alert = look.alert, easy = look.rest * (1 - alert)
    const play = (look.play ?? 0) * (1 - look.pace)
    const phase = Math.PI * 2 * look.stride, standing = (1 - alert) * (1 - look.pace)
    const breath = Math.sin(t * (young ? 2.1 : 1.42) + .24 * Math.sin(t * .48))
    // Weight passes from hoof to hoof twice per stride. The muzzle steadies against
    // the rising chest and the ears trail the poll as it comes back down.
    const nod = look.pace * (.054 * Math.sin(2 * phase - .8) - .115)
    const seek = Math.sin(.37*t + .68 * Math.sin(t * .53)) * standing
    const chew = Math.sin(5.6*t + .4 * Math.sin(t * 2))
    const hop = young && play > .01 ? play * Math.max(0, Math.sin(t * 3.1)) ** 6 : 0
    torso.position.y = -hipHeight + .06 * hop
    torso.rotation.z = .07 * hop
    torso.scale.z = 1 + .012 * breath
    neck.position.set(.315 + .08 * dip, withers - .177 * dip + .005 * breath, 0)
    neck.rotation.z = (-.685 + (young ? .16 : 0) + .025 * breath + alert * .33 + .1 * play - .22 * easy + nod) * (1 - dip) + down * dip
    neck.rotation.y = (.16 * seek + look.turn * alert * .42 + .032 * look.pace * Math.sin(phase)) * (1 - dip)
    head.rotation.y = (.2 * seek + look.turn * alert * .6) * (1 - dip) + dip * .035 * chew
    head.rotation.x = (.26 * play * Math.sin(t * 2) + .035 * standing * Math.sin(t * .87)) * (1 - dip)
    head.rotation.z = (.51 - (young ? .11 : 0) - alert * .19 + .12 * easy - nod * .73 - .016 * breath) * (1 - dip)
      + dip * (noseDown - down + .031 * chew)
    if (dip > .001) {
      // The muzzle comes down to the ground it stands over. The trunk already lies along the
      // slope, so this is a small correction: any more would draw the neck out of the shoulder.
      neck.updateWorldMatrix(true, true)
      head.localToWorld(nose.copy(lips))
      root.getWorldScale(size)
      const target = land(nose.x, nose.z) + .012 * size.y
      if (Number.isFinite(target)) neck.position.y += Math.max(-.24, Math.min(.24, (target - nose.y) / size.y)) * dip
    }
    eyes.scale.y = (1 - .4 * easy) * (1 - .95 * smooth(Math.cos(t * 1.17 + .18 * Math.sin(t * .63)), .992, .9999))
    for (let i = 0; i < 2; i++) {
      const flick = Math.max(0, Math.cos(t * 1.7 + 2.6 * i)) ** 42
      earPivots[i].rotation.x = sides[i] * (.1 * Math.sin(t * .7 + i) + .05 * look.pace * Math.sin(2 * phase - 1.5) + .5 * flick - .3 * alert - .1 * play + .3 * easy)
    }
    tail.rotation.x = .3 * Math.max(0, Math.sin(t * 1.5)) ** 18
    tail.rotation.z = .1 * look.pace * Math.sin(phase - .4) - .5 * alert * (young ? 1 : .4)
    tail.rotation.y = (.12 * Math.sin(t * 1.1) + .5 * play * Math.sin(t * 8)) * (1 - .5 * look.pace)
  }
  const rig: CreatureRig = { root, trunk, legs: joints, fold: [1.05, .5] }
  return { rig, animate }
}
