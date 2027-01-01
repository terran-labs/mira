/**
 * Mountain goats on granite (#820). +X points towards the nose, +Y is up and +Z is right.
 * All ages wear the same skeleton and the same continuous loft over the back and neck.
 */
import * as THREE from 'three/webgpu'
import { goatMineral } from '../../../../shared/faunaParams'
import { drain } from '../../../core/sliced'
import type { Coat } from './sculpt'
import type { LegSpec } from '../plan'
import type { CreatureRig } from '../rig'
import type { DeerLook } from './deer'
import { goatSkeleton, limits, type GoatSkeleton } from './goatSkeleton'
import { fixed, strand, type Hold } from './skin'
import { Chain, mouthToGround, placeOf, limitTurn } from '../chain'
import { type Socket, Sculpt, sides, color, mix, smooth } from './sculpt'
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
  kid:      { horn: .15, hornWidth: .54, beard: 0,   head: 1.34, muzzle: .49,  hump: .006, shag: .047 },
}

// The hair map adds cool highlights. The fibres shade from ivory to dry
// straw, with the darkest wool inside the legs and under the belly.
const wool = color(0xf3deb7), ivory = color(0xfaf3e1), oat = color(0xb19c6d), umber = color(0x604d2d)
const shell = color(0xb0968e)
const soot = color(0x292420), ash = color(0x817872), black = color(0x110f0f)

const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z)

function goatHead(ctx: Coat, root: THREE.Group, bones: GoatSkeleton, build: GoatBuild) {
  const { head, jaw, eyes, ears, withers } = bones
  const face = new Sculpt(ctx, head, 'Face and crown', false, fixed(root, head))
  const chin = new Sculpt(ctx, head, 'Jaw and beard', false, strand(root, head, [
    { bone: jaw, at: V(.67, withers + .1), way: V(.3, -1), soft: .046 },
  ]))
  const glass = new Sculpt(ctx, eyes, 'Corneas', true, fixed(root, eyes))
  // Shorten only the part in front of the orbit. The kid retains a round forehead.
  const { muzzle, beard } = build
  const kid = build === BUILDS.kid
  const eye = kid ? 1.15 : 1
  const snout = (points: number[][]) => points.map(([x, y, z, h, w = h]) => {
    const t = smooth(x, .055, .19)
    return [x + (muzzle - 1) * Math.max(0, x - .055), y - (muzzle - 1) * .154 * t, z, h, w]
  })
  // The pad spans the bridge, then pinches to a dark centre above the cleft lip.
  const pad = (points: number[][]) => snout(points).map(([x, y, ...rest]) =>
    [x - (kid ? .003 : 0), y - (kid ? .008 : 0), ...rest])
  face.loft(pad([[.205, -.146, 0, .012, .032], [.22, -.154, 0, .023, .04], [.236, -.164, 0, .021, .042],
    [.245, -.172, 0, .015, .035], [.248, -.177, 0, .007, .017]]),
  (p, h) => mix(black, ash, .27 * smooth(h, -.15, 1)), { rings: 10, steps: 1 })
  chin.loft(snout([[.007, -.064, 0, .031, .056], [.081, -.117, 0, .039, .052], [.146, -.166, 0, .03, .041],
    [.191, -.203, 0, .02, .035], [.216, -.205, 0, .009, .023]]),
  (p, h, f, t) => mix(oat, soot, .78 * smooth(t, .78, 1)), { rings: 10, steps: 1 })
  if (beard) {
    const fall = (ctx.mobile ? .179 : .186) * beard
    // Keep the hidden root in the jaw. Narrow the visible tuft with its
    // length so that the yearling has a point even before the guard hairs.
    const breadth = Math.min(1, beard / BUILDS.nanny.beard)
    const tuft = (x: number, y: number, z: number, h: number, w = h) =>
      [.111 + (x - .111) * breadth, y, z * breadth, h * breadth, w * breadth]
    chin.over(strand(root, jaw, [
      { bone: bones.beardRoot, at: V(.64 + .111 * build.head, withers + .165 - .18 * build.head),
        way: V(-.18, -1), soft: .061 * build.head * beard },
    ])).loft(snout([
      [.123, -.14 + .012 * breadth, 0, .042 * breadth, .039 * breadth],
      tuft(.111, -.172, 0, .061, .048), tuft(.094, -.18 - fall * .41, 0, .046, .037),
      tuft(.083, -.18 - fall * .77, 0, .021, .018), tuft(.077, -.18 - fall, 0, .002, .003)]),
    (p, h, f, t) => mix(oat, wool, smooth(t, .05, .83)), { rings: 10, steps: 2 })
    if (ctx.mobile) {
      // A few uneven locks break up the solid wedge even at phone resolution.
      for (const [x, z, reach] of [[.067, -.011, .97], [.079, .004, 1.05], [.094, .012, .91]]) {
        chin.loft([tuft(.11, -.172, z, .016), tuft(.068 + .3 * x, -.18 - .68 * fall, z, .012),
          tuft(x, -.18 - .186 * beard * reach, z * 1.25, .002)],
        (p, h) => mix(oat, wool, .52 + .29 * h), { rings: 6, steps: 1, near: true })
      }
    }
  }
  for (const s of sides) {
    face.tube(pad([[.219, -.15, s * .032, .001], [.234, -.157, s * .037, .007],
      [.243, -.171, s * .029, .006], [.244, -.183, s * .015, .002]]), 0x050404, 6, 1)
    face.tube(snout([[.149, -.16, s * .042, .001], [.179, -.186, s * .043, .003],
      [.215, -.198, s * .035, .0028], [.236, -.193, s * .006, .0015]]), soot, 5, 1)
    // The pupil and highlight sit forward on the dark brown cornea.
    glass.oval([.003, 0, s * .078], [.024 * eye, .019 * eye, .016], 0x301d13, -.09, 10)
    glass.oval([.009, 0, s * .088], [.015 * eye, .0064 * eye, .006], 0x080708, 0, 8)
    glass.oval([.013, .005, s * .0915], [.0032 * eye, .0026 * eye, .002], 0xe5f4ff, 0, 5)

    // A thick, ringed root holds nearly vertical. The last third turns back and out.
    const l = build.horn, w = build.hornWidth
    // A kid has two rounded buds just through the wool.
    const horn = kid ? [[0, 0, 0, .026], [0, .14, .01, .03], [-.008, .22, .022, .024],
      [-.017, .26, .029, .012], [-.021, .27, .03, .002]] : [
      [0, 0, 0, .028], [-.002, .032, .005, .026], [-.008, .076, .012, .0215],
      [-.021, .122, .021, .016], [-.042, .165, .03, .011], [-.071, .2, .04, .006],
      [-.105, .228, .05, .0008]]
    face.tube(horn.map(([x,y,z,r]) => [x * l - .014, .081 + y * l, s * (.047 + z * l), r * w]),
      (p, h, f, t) => mix(black, ash, kid ? .36 + .41 * t : (.51 + .22 * Math.cos(50 * t)) * (1 - smooth(t, .13, .69))), 10, 3)

    const pivot = ears[s < 0 ? 0 : 1]
    const ear = new Sculpt(ctx, pivot, 'Pinna', false, strand(root, head, [
      { bone: pivot, at: V(.57, withers + .218, s * .085), way: V(-.3, .7, s), soft: .045 },
    ]))
    // The kid's ears spread out and back so the tips clear the buds in profile.
    ear.loft(kid ? [[0, 0, 0, .012, .014], [-.014, .018, s * .027, .022, .031],
      [-.048, .034, s * .074, .024, .041], [-.081, .051, s * .12, .017, .03],
      [-.112, .069, s * .148, .002, .004]] : [
      [0, 0, 0, .012, .014], [-.014, .025, s * .026, .021, .032],
      [-.029, .055, s * .065, .019, .036], [-.038, .096, s * .113, .012, .021],
      [-.043, .135, s * .14, .001, .003]],
    (p, h, f, t) => {
      // The cup faces forward on both ears. Keep a cream fringe round the edge and tip.
      const cup = smooth(h * s, .2, .86) * (1 - smooth(t, .61, .94))
      const root = mix(oat, shell, smooth(t, .05, .43))
      return mix(wool, root, cup)
    }, { rings: 10, steps: 2, axis: [0, 1, 0], grain: 2.2 })
    ear.finish()
  }
  face.finish()
  chin.finish(true, beard ? comb(ctx, 'chin', .071 * beard) : undefined)
  glass.finish()
  const [x, y] = snout([[.232, -.202, 0, 0]])[0]
  return V(x, y)
}

/** The same weights on both sides of a socket. The blade and upper arm
 * carry the flank above the opening, fading towards spine and belly. */
function goatSkin(root: THREE.Group, b: GoatSkeleton, legs: readonly LegSpec[], back: Hold, fade: number) {
  const down = V(0, -1)
  const limbs = legs.map(({ hipX, hipY, hipZ, footX, ankle, fore }, i) => {
    const { upper, lower, cannon, foot, blade } = b.limbs[i]
    const elbow = V(0, 0), wrist = V(0, 0)
    placeOf(lower, root, elbow)
    placeOf(cannon, root, wrist)
    const support = blade ? strand(root, back, [
      { bone: blade, at: V(hipX, hipY + .062), way: down, soft: .184 },
    ]) : back
    const hold = strand(root, support, [
      { bone: upper, at: V(hipX, hipY - .066), way: down, soft: .177 },
      { bone: lower, at: elbow, way: down, soft: .134 },
      { bone: cannon, at: wrist, way: down, soft: fore ? .075 : .099 },
      { bone: foot, at: V(footX, ankle), way: down, soft: .05 },
    ])
    return { hipX, side: Math.sign(hipZ), hold, forearm: fore ? lower : undefined }
  })
  const bones = [...new Set(limbs.flatMap(l => l.hold.bones))]
  const patch = (own?: typeof limbs[number]): Hold => ({
    root, bones,
    weigh(p, amount, shares) {
      // Even at its lowest point the belly belongs to the spine. Only the
      // limb's own rings below the shared rim follow a leg all the way in.
      const limb = own ?? limbs.find(l => p.x * l.hipX > 0 && p.z * l.side > 0)
      if (!limb) return back.weigh(p, amount, shares)
      const inner = smooth(Math.abs(p.z), .009, fade)
      const around = 1 - smooth(Math.abs(p.x - limb.hipX), .076, .245)
      const flank = inner * around
      const share = own ? 1 - smooth(p.y, .362, .54) * (1 - flank) : flank
      back.weigh(p, amount * (1 - share), shares)
      limb.hold.weigh(p, amount * share, shares)
      // At full reach the forearm swings clear of the chest. Keep its
      // pull off the ribs and give it back gradually down the inside of the leg.
      if (limb.forearm) {
        const arm = shares.get(limb.forearm) ?? 0
        const ribs = (1 - smooth(p.x, .14, .275)) * (own ? smooth(p.y, .27, .47) : 1)
        if (arm && ribs) {
          shares.set(limb.forearm, arm * (1 - ribs))
          shares.set(b.chest, (shares.get(b.chest) ?? 0) + arm * ribs)
        }
      }
    },
  })
  return { body: patch(), legs: limbs.map(patch) }
}

function goatLeg(ctx: Coat, root: THREE.Group, spec: LegSpec, limb: GoatSkeleton['limbs'][number],
  body: Sculpt, socket: Socket, kid: boolean) {
  const { cannon, foot } = limb
  const { fore, hipX, footX, footZ, ankle } = spec
  const outer = Math.sign(spec.hipZ), z = footZ, x = footX
  const wrist = V(0, 0)
  placeOf(cannon, root, wrist)
  // The inside of the socket reaches the belly. Start there and flare out
  // towards the blade. Keep the front and back of each section level: a ring
  // square to the bent leg doubles back on its neighbour above the elbow.
  const dx = fore ? -.055 : .061, h = fore ? .126 : .132
  // Leave a strip of belly between the two inner arms, even in a long stride.
  // Carry the heel back around the cannon. The outer arc needs room as
  // the gaskin swings almost horizontal at full extension.
  const heel = fore ? 0 : .012
  const shank = [
    [hipX + .62 * dx, .503, .806 * z, h, .097],
    [hipX + .81 * dx, .467, .87 * z, h * .94, .088],
    [hipX + .92 * dx, .434, .922 * z, h * .86, .082],
    [hipX + .87 * dx, .397, .944 * z, .094, .072],
    [hipX + .61 * dx, .352, .96 * z, .081, .064],
    [x + .21 * dx, fore ? .299 : wrist.y + .036, z, .07, .055],
    [x - heel, wrist.y, z, .056 + .6 * heel, .049],
    [x - .5 * heel, fore ? .225 : wrist.y - .039, z, .044 + .32 * heel, .039],
    [x, .18, z, .035, .032], [x, .12, z, .032, .029],
    [x - .005, ankle, z, .04, .036], [x, ankle - .022, z, .028, .027],
  ]
  const sections = kid ? shank.map(([x, y, z, depth, width]) => {
    const taper = 1 - .195 * smooth(y, .11, .36)
    return [x, y + .056 * smooth(y, .24, .51), z, depth * taper, width * taper]
  }) : shank
  body.limb(socket, sections, (p, h, f, t) => {
    const light = .31 + .44 * f * outer + .12 * h
    const fold = (1 - smooth(t, 0, .32)) * (1 - smooth(f * outer, -.25, .45))
    return mix(mix(oat, wool, light + .18), umber, .54 * (1 - light) * (.36 + .64 * smooth(t, .32, 1)) + .31 * fold)
  }, { rings: 10, steps: 2, fixedUp: [1, 0, 0] })
  const toes = new Sculpt(ctx, foot, 'Cloven hoof', false, fixed(root, foot))
  toes.loft([[-.005, spec.ankle + .02, 0, .031, .03], [.005, spec.ankle, 0, .038, .037],
    [.017, .036, 0, .031, .032]], oat, { rings: 7, steps: 1 })
  for (const side of sides) {
    toes.loft([[-.034, .024, side * .017, .018, .018], [.003, .032, side * .02, .034, .022],
      [.051, .024, side * .023, .024, .02], [.074, .011, side * .025, .01, .011]],
    (p, h) => mix(black, ash, .23 * smooth(h, -.2, 1)), { rings: 7, steps: 1 })
  }
  toes.finish(true)
}

/** A single loft runs from the rump over the withers to the cleft lip. */
function* goatBody(ctx: Coat, root: THREE.Group, b: GoatSkeleton, build: GoatBuild, legs: readonly LegSpec[]) {
  const { pelvis, loin, chest, base, middle, upper, head, withers: y, tail, tip } = b
  const { hump, shag, head: size, muzzle } = build
  const kid = build === BUILDS.kid
  const forward = V(1, 0)
  const back = strand(root, pelvis, [
    { bone: loin, at: V(-.19, .73), way: forward, soft: .215 },
    { bone: chest, at: V(.084, .76), way: forward, soft: .19 },
    { bone: base, at: V(.335, y), way: V(1, .4), soft: .226 },
    { bone: middle, at: V(.452, y), way: V(1, .56), soft: .16 },
    { bone: upper, at: V(.537, y + .082), way: V(1, .64), soft: .132 },
    { bone: head, at: V(.586, y + .125), way: V(1, .19), soft: .084 },
  ])
  const skull = [
    [-.038, .004, .114, .102], [.022, -.012, .11, .087], [.077, -.045, .09, .076],
    [.122, -.084, .071, .059], [.167, -.128, .056, .048], [.199, -.158, .049, .047],
    [.218, -.173, .037, .043], [.232, -.185, .018, .029],
  ].map(([x, h, r, w]) => [.64 + size * (x + (muzzle - 1) * Math.max(0, x - .055)),
    y + .165 + size * (h - (muzzle - 1) * .154 * smooth(x, .055, .19)), 0, size * r * (1 + .25 * smooth(x, .02, .14)), size * w])
  const barrel = [
    [-.565, .711, 0, .035, .035], [-.547, .715, 0, .118, .104], [-.495, .719, 0, .198, .158],
    [-.394, .718, 0, .238, .195], [-.276, .729, 0, .23, .198], [-.202, .733, 0, .225, .196],
    [-.128, .733, 0, .232, .192],
    [-.047, .728 + .14 * hump, 0, .247 + .15 * hump, .188], [.068, .723 + .34 * hump, 0, .265 + .36 * hump, .199],
    [.121, .72 + .42 * hump, 0, .27 + .43 * hump, .199],
    [.17, .72 + .466 * hump, 0, .272 + .478 * hump, .197],
    [.218, .72 + .49 * hump, 0, .272 + .494 * hump, .195],
    [.264, .72 + .49 * hump, 0, .269 + .5 * hump, .191], [.316, .72 + .46 * hump, 0, .264 + .5 * hump, .185],
    [.397, y - .040, 0, .27 + .24 * hump, .172], [.46, y - .012, 0, .267, .159],
    [.509, y + .028, 0, .225, .141], [.552, y + .086, 0, .17, .119],
  ]
  // The kid stands on the same joints. A shallow rib cage reveals the full
  // upper legs. Let it fill out again where the neck meets the broad forehead.
  const sections = kid ? barrel.map(([x, y, z, height, width]) => {
    const lift = 1 - smooth(x, .31, .55)
    return [x, y + .052 * lift, z, height * (1 - .21 * lift), width * (1 - .115 * lift)]
  }) : barrel
  sections.push(...skull)
  // Give the first interval out from the belly less than half the pull,
  // even where the phone loft has only fourteen points round the barrel.
  const rings = 20, count = ctx.mobile ? Math.round(.7 * rings) : rings
  const spacing = Math.max(...barrel.map(row => row[4])) * Math.sin(2 * Math.PI / count)
  const skin = goatSkin(root, b, legs, back, Math.max(.152, 2 * spacing))
  const body = new Sculpt(ctx, root, 'Mountain goat', false, skin.body)
  const sockets = legs.map(({ hipX, hipZ, fore }) => {
    const side = Math.sign(hipZ)
    return { at: V(hipX + (fore ? -.018 : .018), kid ? .705 : .633, (kid ? .133 : .15) * side),
      way: V(0, -.77, .64 * side), along: fore ? .163 : .183, across: kid ? .132 : fore ? .158 : .145 }
  })
  const eye = kid ? 1.15 : 1
  const orbits = sides.map(s => ({
    at: V(.64 + .047 * size, y + .165 + .002 * size, s * .079 * size),
    way: V(.3, 0, s), along: .055 * size, across: .046 * size,
  }))
  body.loft(sections, (p, h, f, t) => {
    const x = (p.x - .64) / size, v = (p.y - y - .165) / size
    const orbit = ((x - .047) / .04) ** 2 + ((v - .002) / .036) ** 2
    const cheek = mix(mix(wool, ivory, smooth(h, .1, .96)), oat, .68 * (1 - smooth(h, -.88, -.02)))
    const mask = mix(cheek, ash, smooth(t, .89, 1) * .71)
    const face = mix(mask, soot, .73 * (1 - smooth(orbit, .08, 1.86)) * smooth(Math.abs(f), .5, .84))
    const under = (1 - smooth(h, -.98, -.08)) * smooth(p.x, -.54, -.31)
    const ridge = mix(wool, ivory, smooth(h, .1, .91))
    const crease = Math.exp(-(((p.x + .17 - h * .088) / .069) ** 2)) * (1 - smooth(h, .1, .8))
    return mix(mix(mix(ridge, oat, under + .17 * crease), umber, .62 * under * under), face, smooth(t, .49, .7))
  }, { rings, steps: 2, fixedUp: [0, 1, 0], sockets: [...sockets, ...orbits] })
  yield
  for (const [i, spec] of legs.entries()) {
    goatLeg(ctx, root, spec, b.limbs[i], body.over(skin.legs[i]), sockets[i], kid)
    yield
  }
  // The orbit grows out of the skull. The first ring carries the brow,
  // the next falls away into the cheek, and the last two form the bare rim.
  for (const [i, orbit] of orbits.entries()) {
    const s = sides[i]
    const way = V(.36, 0, s)
    const ring = (z: number, height: number, width: number) => [
      .64 + size * (.047 + .36 * (z - .077)), y + size * .002 + .165, s * size * z,
      size * eye * height, size * eye * width,
    ]
    const lid = strand(root, head, [
      { bone: b.eyes, at: new THREE.Vector3().fromArray(ring(.086, 0, 0)), way, soft: size * .007 },
    ])
    body.over(lid).limb(orbit, [
      ring(.079, .034, .041), ring(.084, .025, .031),
      ring(.087, .019, .025), ring(.088, .016, .022),
    ], (p, h, f, t) => {
      const cheek = mix(oat, wool, .62 + .38 * h)
      return mix(cheek, soot, smooth(t, .45, .73))
    }, { rings: 14, steps: 1, fixedUp: [0, 1, 0], near: true })
  }
  yield* body.finishSteps(true, comb(ctx, 'back', shag, kid))
  const flag = new Sculpt(ctx, tail, 'Stub tail', false, strand(root, pelvis, [
    { bone: tail, at: V(-.53, .828), way: V(-1, -.2), soft: .036 },
    { bone: tip, at: V(-.589, .758), way: V(-.3, -1), soft: .066 },
  ]))
  flag.loft([[.022, 0, 0, .021], [-.032, -.017, 0, .042], [-.064, -.07, 0, .039],
    [-.076, -.126, 0, .027], [-.09, -.16, 0, .006]],
  (p, h, f, t) => mix(wool, oat, .69 * smooth(t, .4, 1)), { rings: 8, steps: 2 })
  flag.finish(true, comb(ctx, 'tail', shag * .57))
}

export function mountainGoat(...args: Parameters<typeof sculptGoat>) {
  return drain(sculptGoat(...args))
}

export function* sculptGoat(ctx: Coat, root: THREE.Group, kind: GoatKind, legs: readonly LegSpec[], hipHeight: number,
  land: (x: number, z: number) => number) {
  const build = BUILDS[kind], young = kind === 'kid'
  const bones = goatSkeleton(root, legs, hipHeight, build)
  const { trunk, pelvis, loin, chest, base, middle, upper, head, jaw, beardRoot, ears, eyes, tail, tip, limbs } = bones
  yield* goatBody(ctx, root, bones, build, legs)
  yield
  const lips = goatHead(ctx, root, bones, build)
  head.userData.lips = lips
  const neck = new Chain([base, middle, upper], head, limits.neck, [.5, .31, .19])
  const flag = new Chain([tail, tip], new THREE.Group(), limits.tail, [.65, .35])
  const place = V(0, 0), turn = new THREE.Quaternion(), wanted = new THREE.Quaternion(), aim = new THREE.Euler()
  const down = V(0, -1), fall = V(0, -1)
  const glance = (t: number) => Math.tanh(2.8 * Math.sin(t * .47 + .7 * Math.sin(t * .72)))
  const watch = (t: number) => .29 * glance(t) + .13 * Math.sin(t * .36)
  function animate(t: number, look: DeerLook, lick?: number) {
    const { alert, pace } = look
    const dip = look.feed * (1 - alert), easy = look.rest * (1 - alert)
    const play = (look.play ?? 0) * (1 - pace), still = (1 - pace) * (1 - alert)
    const cycle = Math.PI * 2 * look.stride
    const breath = Math.sin(t * (young ? 2.25 : 1.54) + .31 * Math.sin(t * .52))
    const bite = t * (young ? 8.7 : 6.6) + .35 * Math.sin(t)
    const chew = lick === undefined ? Math.sin(bite) : 2 * lick - 1
    // The game supplies four stages of a glance. The stand-alone model can
    // also sample the same idle scan at four offsets on its own clock.
    const lookAt = look.gaze
    const idle = lookAt ? .73 * still : still
    const tracking = idle + alert
    const gaze = (1 - dip) * (lookAt ? tracking * lookAt.head : still * watch(t - .09) + alert * look.turn)
    const chestTurn = lookAt ? tracking * lookAt.chest : still * watch(t - .31) + alert * look.turn
    const bounce = young ? play * Math.max(0, Math.sin(t * 3.1)) ** 6 : 0
    // Front and rear pairs gather together in a bound. The pose already
    // lifts and pitches the whole trunk, so only flex the back here.
    const bound = look.gait?.bound
    const step = bound ? 0 : pace * Math.sin(cycle - .6)
    const extend = bound ? pace * Math.cos(cycle - 2 * Math.PI * bound.at) : 0
    pelvis.position.z = -.015 * step
    pelvis.rotation.set(.039 * step, -.04 * step, .041 * bounce - .024 * dip + .038 * extend)
    loin.rotation.set(-.041 * step, .042 * step, -.046 * dip + (bound ? -.083 * extend : .011 * pace * Math.sin(2 * cycle)))
    chest.rotation.set(-.029 * step, .042 * step + .13 * (1 - dip) * chestTurn, -.143 * dip + .062 * extend)
    // Scaling just the ribs shears the rotating legs under them. Let the
    // breast rise instead so the forearm stays the length the solver used.
    chest.position.y = .015 + .0025 * breath
    for (const { blade } of limbs) {
      if (blade) {
        const side = Math.sign(blade.position.z)
        blade.rotation.z = side * (-.112 * step + .067 * dip) + .11 * extend
        blade.position.y = .12 - .017 * dip * (1 + .63 * side)
      }
    }
    // The breast sinks first. The base slides down and forward between the blades,
    // spreading the reach over the back and the full length of the neck.
    base.position.set(.036 + .078 * dip, bones.withers - .855 - .08 * dip, 0)
    const nod = bound ? -.12 * pace - .069 * extend : pace * (.048 * Math.sin(2 * cycle - .5) - .12)
    const carry = .018 * breath + .145 * alert + .13 * play - .17 * easy + nod
    const reach = .54 * (lookAt ? tracking * lookAt.neck : still * watch(t - .21) + alert * look.turn)
    // Going down, the trunk supplies part of the bend. Going up, the
    // grass rises to meet the goat. In both directions shorten the arc
    // before the last part of the bite, when the lips follow the ground.
    const slope = trunk.rotation.z
    neck.spread((1 - dip) * reach, (carry - .2 * slope) * (1 - dip) - (1.69 - Math.abs(slope)) * dip)
    placeOf(chest, root, place, turn)
    aim.set((.22 * play * Math.sin(t * 2) + still * .045 * glance(t)) * (1 - dip),
      gaze + dip * (lick === undefined ? .083 * Math.sin(2.2 * t) : goatMineral.lick * chew),
      (.44 * carry + .02 * Math.sin(t * .93)) * (1 - dip) - dip * (.72 - .024 * chew - slope), 'YZX')
    wanted.copy(turn).invert().multiply(turn.setFromEuler(aim))
    // Two separate strokes, touching the rubbed surface at the bottom of each one.
    const clear = lick === undefined ? .012 : .003 + goatMineral.bob * (1 - lick)
    mouthToGround(neck, head, lips, wanted, limits.poll, land, smooth(dip, .66, 1), clear)
    const eating = dip + .55 * easy
    jaw.rotation.set(.033 * eating * Math.cos(bite), .024 * eating * Math.sin(bite - .57),
      -limits.jaw * .41 * (1 + chew) * eating)
    if (build.beard) {
      // In the jaw's frame gravity turns against both the neck and the bite. The
      // hanging end trails the chew and footfalls, and gathers against the grass.
      placeOf(jaw, root, place, turn)
      // While lifting, let the tip pass through vertical and settle. Use
      // the eased height for phase, including on the stationary feed loop.
      const rising = (look.since ?? 0) > 3 && (look.until ?? 0) > 0
      const settle = rising ? .13 * Math.sin(2 * Math.PI * smooth(dip, 0, .24)) * smooth(look.until ?? 0, 0, .4) : 0
      const swing = settle + .049 * eating * Math.sin(bite - .72) + .097 * pace * Math.sin(2 * cycle - 1.2)
        - .13 * Math.sin(Math.PI * dip) - .12 * dip
      fall.set(swing, -1, .055 * (watch(t - .26) - watch(t))).normalize().applyQuaternion(turn.invert())
      beardRoot.quaternion.setFromUnitVectors(down, fall)
      beardRoot.scale.y = 1
      if (dip > .5) {
        beardRoot.getWorldPosition(place)
        const room = (place.y - land(place.x, place.z)) / (root.scale.y * build.head)
        if (Number.isFinite(room)) beardRoot.scale.y = THREE.MathUtils.clamp(room / (.208 * build.beard), .38, 1)
      }
    }
    const lead = lookAt ? lookAt.eyes - lookAt.head : watch(t) - watch(t - .2)
    eyes.rotation.y = .039 * Math.tanh(lead * 3) * (1 - dip)
    const blink = smooth(Math.cos(t * 1.17 + .28 * Math.sin(t * .63)), .991, .9999)
    // The upper rim travels further than the lower one as they meet.
    eyes.position.y = .002 - .005 * blink
    eyes.scale.y = (1 - .997 * blink) * (1 - .14 * easy)
    eyes.scale.z = 1 - .35 * blink
    for (let i = 0; i < 2; i++) {
      const flick = Math.max(0, Math.cos(t * 1.71 + 2.6 * i + .7 * Math.sin(t * .6))) ** 42
      ears[i].rotation.x = sides[i] * (.095 * Math.sin(t * .7 + i) + .45 * flick + (i ? 0 : .28 * dip * Math.max(0, Math.cos(bite * .43)) ** 22) - .19 * alert + .24 * easy)
      ears[i].rotation.y = sides[i] * (.18 * Math.sin(t * .83 + i) + .18 * alert) + .33 * gaze
      limitTurn(ears[i].quaternion, limits.ear)
    }
    flag.trail(t, .09, (time, out) => {
      out.x = .25 * Math.max(0, Math.sin(time * 1.5)) ** 18
      out.z = young ? -.92 - .31 * play - .24 * pace : -.13 * alert - .16 * pace
      out.y = .1 * Math.sin(time * 1.1) + .49 * play * Math.sin(time * 8) + .13 * pace * Math.sin(cycle - .8)
    })
  }
  const rig: CreatureRig = { root, trunk, legs: limbs, fold: limits.fold, tread: land }
  return { rig, animate }
}
