/**
 * Mountain goats on granite (#820). +X points towards the nose, +Y is up and +Z is right.
 * All four ages use the grazer skeleton. The jaw takes the place of the deer's separate
 * nose bone, so a chew moves the beard without moving the bridge of the nose.
 */
import * as THREE from 'three/webgpu'
import type { Coat, Paint } from './sculpt'
import type { LegSpec } from '../plan'
import type { CreatureRig, LegJoints } from '../rig'
import type { DeerLook } from './deer'
import { Sculpt, joint, sides, color, mix, smooth } from './sculpt'
import { comb } from './goatFleece'

export type GoatKind = 'nanny' | 'kid' | 'yearling' | 'billy'

interface GoatBuild {
  horn: number; hornWidth: number; beard: number
  head: number; muzzle: number
  /** Extra height over the shoulder blade and length of the flank hair, in metres. */
  hump: number; shag: number
}

const BUILDS: Readonly<Record<GoatKind, GoatBuild>> = {
  billy:    { horn: 1,   hornWidth: 1,   beard: 1,   head: 1.06, muzzle: 1.07, hump: .16, shag: .09 },
  nanny:    { horn: .94, hornWidth: .78, beard: .84, head: 1,    muzzle: 1,    hump: .129, shag: .078 },
  yearling: { horn: .54, hornWidth: .73, beard: .34, head: 1.07, muzzle: .92,  hump: .088, shag: .063 },
  kid:      { horn: .12, hornWidth: .58, beard: 0,   head: 1.26, muzzle: .7,   hump: .037, shag: .042 },
}

const wool = color(0xf3e2be), ivory = color(0xfff7e4), oat = color(0xbc9a70), umber = color(0x6b4935)
const soot = color(0x292420), ash = color(0x817872), black = color(0x110f0f)

function goatHead(ctx: Coat, neck: THREE.Group, build: GoatBuild) {
  const head = joint(neck, 'Poll', .325, .165)
  head.scale.setScalar(build.head)
  const face = new Sculpt(ctx, head, 'Face and crown')
  const jaw = joint(head, 'Mandible')
  const chin = new Sculpt(ctx, jaw, 'Jaw and beard')
  const eyes = joint(head, 'Eyelids', .047, .002)
  const glass = new Sculpt(ctx, eyes, 'Corneas', true)
  const earPivots: THREE.Group[] = []
  // Shorten only the part in front of the orbit. The kid retains a round forehead.
  const { muzzle, beard } = build
  const snout = (points: number[][]) => points.map(([x, y, z, h, w = h]) => {
    const t = smooth(x, .055, .19)
    return [x + (muzzle - 1) * Math.max(0, x - .055), y - (muzzle - 1) * .154 * t, z, h, w]
  })
  face.loft(snout([
    [-.121, -.006, 0, .018, .034], [-.089, .006, 0, .086, .081], [-.038, .004, 0, .112, .094],
    [.022, -.012, 0, .11, .087], [.077, -.045, 0, .09, .076], [.122, -.084, 0, .071, .059],
    [.167, -.128, 0, .056, .048], [.199, -.158, 0, .049, .047], [.218, -.173, 0, .037, .043],
    [.232, -.185, 0, .018, .029],
  ]), (p, h, f, t) => {
    const orbit = ((p.x - .047) / .04) ** 2 + ((p.y - .002) / .036) ** 2
    const bridge = mix(wool, ivory, smooth(h, .1, .96))
    const cheek = mix(bridge, oat, .68 * (1 - smooth(h, -.88, -.02)))
    const mask = mix(cheek, ash, smooth(t, .73, 1) * .71)
    return mix(mask, soot, .73 * (1 - smooth(orbit, .08, 1.86)) * smooth(Math.abs(f), .5, .84))
  }, { rings: 18, steps: 2, grain: 1.7 })
  // The pad spans the bridge, then pinches to a dark centre above the cleft lip.
  face.loft(snout([[.205, -.146, 0, .012, .032], [.22, -.154, 0, .023, .04], [.236, -.164, 0, .021, .042],
    [.245, -.172, 0, .015, .035], [.248, -.177, 0, .007, .017]]),
  (p, h) => mix(black, ash, .27 * smooth(h, -.15, 1)), { rings: 10, steps: 1 })
  chin.loft(snout([[.007, -.064, 0, .031, .056], [.081, -.117, 0, .039, .052], [.146, -.166, 0, .03, .041],
    [.191, -.203, 0, .02, .035], [.216, -.205, 0, .009, .023]]),
  (p, h, f, t) => mix(oat, soot, .78 * smooth(t, .78, 1)), { rings: 10, steps: 1 })
  if (beard) {
    const fall = .186 * beard
    chin.loft(snout([[.123, -.128, 0, .042, .039], [.111, -.172, 0, .061, .048],
      [.094, -.18 - fall * .41, 0, .046, .037], [.083, -.18 - fall * .77, 0, .021, .018],
      [.077, -.18 - fall, 0, .002, .003]]),
    (p, h, f, t) => mix(oat, ivory, smooth(t, .05, .83)), { rings: 10, steps: 2 })
  }
  for (const s of sides) {
    face.tube(snout([[.219, -.15, s * .032, .001], [.234, -.157, s * .037, .007],
      [.243, -.171, s * .029, .006], [.244, -.183, s * .015, .002]]), 0x050404, 6, 1)
    face.tube(snout([[.149, -.16, s * .042, .001], [.179, -.186, s * .043, .003],
      [.215, -.198, s * .035, .0028], [.236, -.193, s * .006, .0015]]), soot, 5, 1)
    // An overhanging upper lid, a dark iris and a horizontal pupil. The blink only closes the eye.
    face.tube([[.022, .006, s * .086, .001], [.037, .021, s * .088, .0038],
      [.057, .019, s * .082, .0037], [.072, -.003, s * .078, .001]],
    (p, h) => mix(soot, oat, smooth(h, .12, 1)), 6, 2)
    glass.oval([0, 0, s * .084], [.022, .0175, .014], 0x362318, -.12, 10)
    glass.oval([.003, 0, s * .094], [.015, .0064, .0058], 0x080708, 0, 8)
    glass.oval([.007, .006, s * .097], [.0032, .0026, .002], 0xe5f4ff, 0, 5)

    // A thick, ringed root holds nearly vertical. The last third turns back and out.
    const l = build.horn, w = build.hornWidth
    const horn = [[0, 0, 0, .028], [-.002, .032, .005, .026], [-.008, .076, .012, .0215],
      [-.021, .122, .021, .016], [-.042, .165, .03, .011], [-.071, .2, .04, .006],
      [-.105, .228, .05, .0008]]
    face.tube(horn.map(([x,y,z,r]) => [x * l - .014, .081 + y * l, s * (.047 + z * l), r * w]),
      (p, h, f, t) => mix(black, ash, (.51 + .22 * Math.cos(50 * t)) * (1 - smooth(t, .13, .69))), 10, 3)

    const pivot = joint(head, 'Listening ear', -.062, .04, s * .067)
    const ear = new Sculpt(ctx, pivot, 'Pinna')
    ear.loft([[0, 0, 0, .012, .014], [-.014, .025, s * .026, .021, .032],
      [-.029, .055, s * .065, .019, .036], [-.038, .096, s * .113, .012, .021],
      [-.043, .135, s * .14, .001, .003]],
    (p, h, f, t) => mix(ivory, umber, .88 * smooth(h * s, .47, .89) * (1 - smooth(t, .54, .96))),
    { rings: 10, steps: 2, axis: [0, 1, 0] })
    ear.finish()
    earPivots.push(pivot)
  }
  face.finish()
  chin.finish(true, beard ? comb(ctx, 'chin', .071 * beard) : undefined)
  glass.finish()
  const [x, y] = snout([[.232, -.202, 0, 0]])[0]
  return { head, jaw, earPivots, eyes, lips: new THREE.Vector3(x, y, 0) }
}

// Follow the existing inverse kinematics. Each cuff hangs beyond the next joint but
// leaves the hoof free to turn downhill or fold back when it leaves the ground.
function goatLeg(ctx: Coat, root: THREE.Group, spec: LegSpec, build: GoatBuild): LegJoints {
  const front = spec.fore, u = spec.upper, l = spec.lower, c = spec.cannon, shag = build.shag
  const upper = joint(root, front ? 'Shoulder' : 'Haunch'), lower = joint(root, front ? 'Forearm' : 'Gaskin')
  const cannon = joint(root, 'Cannon'), foot = joint(root, 'Hoof')
  const outer = Math.sign(spec.hipZ)
  const feather: Paint = (p, h, f, t) => {
    const light = .31 + .44 * f * outer + .12 * h
    return mix(mix(oat, wool, light + .18), umber, .54 * (1 - light) * (.36 + .64 * smooth(t, .32, 1)))
  }
  const muscle = new Sculpt(ctx, upper, front ? 'Shoulder wool' : 'Haunch wool')
  muscle.loft(front
    ? [[0, .133, 0, .048, .042], [.022, .044, 0, .128, .094], [.051, -u * .48, 0, .14, .094],
      [.09, -u, 0, .12, .087], [.098, -u - .048, 0, .072, .055]]
    : [[.025, .135, 0, .08, .057], [-.002, .04, 0, .149, .097], [-.043, -u * .45, 0, .15, .107],
      [-.089, -u, 0, .129, .092], [-.095, -u - .052, 0, .071, .057]],
  feather, { rings: 10, steps: 2 })
  muscle.finish(true, comb(ctx, 'thigh', shag * .99, front ? .45 : -.58))
  const shank = new Sculpt(ctx, lower, front ? 'Forearm wool' : 'Gaskin wool')
  shank.loft(front
    ? [[.086, .044, 0, .074, .059], [.077, -.018, 0, .108, .084], [.047, -l * .44, 0, .097, .079],
      [.01, -l * .77, 0, .078, .063], [-.014, -l, 0, .062, .051], [-.02, -l - .034, 0, .034, .032]]
    : [[-.088, .045, 0, .069, .06], [-.076, -.025, 0, .118, .088], [-.05, -l * .47, 0, .105, .08],
      [-.038, -l * .83, 0, .081, .06], [-.023, -l, 0, .057, .048], [-.016, -l - .034, 0, .036, .031]],
  feather, { rings: 10, steps: 2 })
  shank.finish(true, comb(ctx, 'cuff', shag * 1.03, front ? -.63 : .37))
  const shin: Paint = (p, h, f, t) => mix(oat, wool, .64 * Math.sin(t * Math.PI))
  const bone = new Sculpt(ctx, cannon, 'Cannon coat')
  bone.loft([[0, .016, 0, .043, .039], [0, -.045, 0, .041, .036], [0, -c * .65, 0, .032, .029],
    [-.005, -c, 0, .04, .036], [0, -c - .022, 0, .028, .027]], shin, { rings: 9, steps: 1 })
  bone.finish(true)
  const toes = new Sculpt(ctx, foot, 'Cloven hoof')
  toes.loft([[-.005, spec.ankle + .02, 0, .031, .03], [.005, spec.ankle, 0, .038, .037],
    [.017, .036, 0, .031, .032]], oat, { rings: 7, steps: 1 })
  for (const side of sides) {
    toes.loft([[-.034, .024, side * .017, .018, .018], [.003, .032, side * .02, .034, .022],
      [.051, .024, side * .023, .024, .02], [.074, .011, side * .025, .01, .011]],
    (p, h) => mix(black, ash, .23 * smooth(h, -.2, 1)), { rings: 7, steps: 1 })
  }
  toes.finish(true)
  return { upper, lower, cannon, foot }
}

/** A high, narrow ridge over the scapula, a short saddle and a round haunch.
 * The brisket, skirt and crest belong to the same skin, even in the far mesh. */
export function mountainGoat(ctx: Coat, root: THREE.Group, kind: GoatKind, legs: readonly LegSpec[], hipHeight: number,
  land: (x: number, z: number) => number) {
  const build = BUILDS[kind], young = kind === 'kid', { hump, shag } = build
  const trunk = joint(root, 'Goat trunk', 0, hipHeight)
  const torso = joint(trunk, 'Goat torso', 0, -hipHeight)
  const body = new Sculpt(ctx, torso, 'Mountain goat')
  body.loft([
    [-.565, .711, 0, .035, .035], [-.547, .715, 0, .118, .104], [-.495, .719, 0, .198, .158],
    [-.394, .718, 0, .238, .195], [-.276, .729, 0, .23, .191], [-.16, .729, 0, .229, .184],
    [-.047, .728 + .14 * hump, 0, .247 + .15 * hump, .188], [.068, .723 + .34 * hump, 0, .265 + .36 * hump, .199],
    [.194, .72 + .5 * hump, 0, .272 + .5 * hump, .196], [.316, .72 + .46 * hump, 0, .264 + .5 * hump, .185],
    [.421, .722 + .31 * hump, 0, .23 + .33 * hump, .164], [.496, .732 + .18 * hump, 0, .18, .126],
    [.551, .747, 0, .055, .05],
  ], (p, h) => {
    const under = (1 - smooth(h, -.98, -.08)) * smooth(p.x, -.54, -.31)
    const back = mix(wool, ivory, smooth(h, .1, .91))
    const crease = Math.exp(-(((p.x + .17 - h * .088) / .069) ** 2)) * (1 - smooth(h, .1, .8))
    return mix(mix(back, oat, under + .32 * crease), umber, .62 * under * under)
  }, { rings: 23, steps: 3 })
  body.finish(true, comb(ctx, 'back', shag))
  const tail = joint(torso, 'Tail', -.525, .828)
  const flag = new Sculpt(ctx, tail, 'Stub tail')
  flag.loft([[.022, 0, 0, .021], [-.032, -.017, 0, .042], [-.064, -.07, 0, .039],
    [-.076, -.126, 0, .027], [-.09, -.16, 0, .006]],
  (p, h, f, t) => mix(wool, oat, .69 * smooth(t, .4, 1)), { rings: 8, steps: 2 })
  flag.finish(true, comb(ctx, 'tail', shag * .57))
  const joints = legs.map(spec => goatLeg(ctx, root, spec, build))
  const withers = .792 + .38 * hump
  const neck = joint(torso, 'Withers', .315, withers)
  const mane = new Sculpt(ctx, neck, 'Neck and throat')
  mane.loft([
    [-.135, -.09, 0, .139, .102], [-.033, -.039, 0, .25, .172],
    [.069, .012, 0, .261, .17], [.156, .039, 0, .226, .153],
    [.224, .079, 0, .187, .136], [.278, .127, 0, .128, .109],
    [.323, .151, 0, .105, .092], [.368, .17, 0, .065, .06],
  ], (p, h, f, t) => {
    const bib = mix(wool, ivory, smooth(h, .18, .82))
    const root = smooth(t, .06, .41) * (1 - smooth(h, -.85, .34))
    return mix(mix(bib, oat, .8 * root), umber, .38 * root * smooth(t, .24, .72))
  }, { rings: 20, steps: 2 })
  mane.finish(true, comb(ctx, 'ruff', shag * 1.48))
  const { head, jaw, earPivots, eyes, lips } = goatHead(ctx, neck, build)
  const nose = new THREE.Vector3(), size = new THREE.Vector3()
  function animate(t: number, look: DeerLook) {
    const { alert, pace } = look
    const dip = look.feed * (1 - alert), easy = look.rest * (1 - alert)
    const play = (look.play ?? 0) * (1 - pace), still = (1 - pace) * (1 - alert)
    const cycle = Math.PI * 2 * look.stride
    const breath = Math.sin(t * (young ? 2.25 : 1.54) + .31 * Math.sin(t * .52))
    const chew = Math.sin(t * (young ? 8.7 : 6.6) + .35 * Math.sin(t))
    // Let the eyes settle on a view, then pick another. An ear can listen independently.
    const glance = Math.tanh(2.8 * Math.sin(t * .47 + .7 * Math.sin(t * .72)))
    const gaze = (still * (.29 * glance + .13 * Math.sin(t * .36)) + alert * look.turn) * (1 - dip)
    const bounce = young ? play * Math.max(0, Math.sin(t * 3.1)) ** 6 : 0
    torso.position.y = -hipHeight + .052 * bounce
    torso.scale.z = 1 + .011 * breath
    torso.rotation.z = .06 * bounce
    torso.rotation.x = pace * .023 * Math.sin(cycle - .6)
    // Each forefoot takes weight in turn. The head steadies the view as the trunk pitches
    // into a climb or tips over the nose on landing. No adjustment reaches a planted foot.
    const nod = pace * (.048 * Math.sin(2 * cycle - .5) - .12)
    const lean = trunk.rotation.z * (.27 + .24 * pace)
    const carry = .018 * breath + .145 * alert + .13 * play - .17 * easy + nod
    neck.position.set(.315 + .091 * dip, withers - .18 * dip, 0)
    neck.rotation.z = (carry - .35 * lean) * (1 - dip) - 1.54 * dip
    neck.rotation.y = .36 * gaze + .02 * pace * Math.sin(cycle)
    head.rotation.y = .64 * gaze + dip * .098 * Math.sin(2.2 * t)
    head.rotation.x = (.22 * play * Math.sin(t * 2) - .54 * trunk.rotation.x + still * .045 * glance) * (1 - dip)
    head.rotation.z = (-.56 * carry - .65 * lean + .02 * Math.sin(t * .93)) * (1 - dip) + dip * (.82 + .034 * chew)
    jaw.rotation.z = -.045 * (.5 + .5 * chew) * (dip + .55 * easy)
    if (dip > .001) {
      // Put the lips at the local patch of grass. Cap the reach at a sudden drop in the granite.
      neck.updateWorldMatrix(true, true)
      head.localToWorld(nose.copy(lips))
      root.getWorldScale(size)
      const target = land(nose.x, nose.z) + .012 * size.y
      if (Number.isFinite(target)) neck.position.y += Math.max(-.24, Math.min(.24, (target - nose.y) / size.y)) * smooth(dip, .72, 1)
    }
    const blink = smooth(Math.cos(t * 1.17 + .28 * Math.sin(t * .63)), .991, .9999)
    eyes.scale.y = (1 - .97 * blink) * (1 - .14 * easy)
    for (let i = 0; i < 2; i++) {
      const flick = Math.max(0, Math.cos(t * 1.71 + 2.6 * i + .7 * Math.sin(t * .6))) ** 42
      earPivots[i].rotation.x = sides[i] * (.095 * Math.sin(t * .7 + i) + .5 * flick - .19 * alert + .24 * easy)
      earPivots[i].rotation.y = sides[i] * (.18 * Math.sin(t * .83 + i) + .18 * alert) + .33 * gaze
    }
    tail.rotation.x = .25 * Math.max(0, Math.sin(t * 1.5)) ** 18
    tail.rotation.z = young ? -.92 - .31 * play - .24 * pace : -.13 * alert - .16 * pace
    tail.rotation.y = .1 * Math.sin(t * 1.1) + .49 * play * Math.sin(t * 8) + .13 * pace * Math.sin(cycle - .8)
  }
  const rig: CreatureRig = { root, trunk, legs: joints, fold: [1.05, .5] }
  return { rig, animate }
}
