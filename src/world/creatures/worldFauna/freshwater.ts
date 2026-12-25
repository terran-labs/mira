/**
 * Procedural freshwater lake animals sculpted into the shared `FaunaBatch` skinned-mesh
 * pipeline with one coat and one polished surface.
 * - River otter: streamlined dark-chestnut swimmer with pale throat, whiskers, sinuous rudder
 *   tail, corkscrew swimming, playful belly-up back-floating, and curious underwater glances.
 * - Western painted pond turtle: domed olive-charcoal carapace with warm amber-vermilion rim
 *   markings, ochre plastron, striped throat, calm log basking and webbed feet.
 * - Common diving loon: bold black-and-white checkered alpine plumage, dark emerald head with
 *   crisp white ribbed necklace collar, dagger bill, ruby eye, peering pose, and smooth deep dives.
 */
import * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../../core/sliced'
import type { Coat, Socket } from './sculpt'
import { fixed, strand, type Link } from './skin'
import { Sculpt, color, joint, mix, sides, smooth } from './sculpt'

const otterDark = color(0x36241a)
const otterMid = color(0x5b3e2b)
const otterCream = color(0xc9b69c)
const otterNose = color(0x1f1714)

const turtleShell = color(0x283422)
const turtleScute = color(0x3a4a2f)
const turtleRim = color(0xba5b29)
const turtlePlastron = color(0xdab76c)
const turtleSkin = color(0x2c3825)
const turtleStripe = color(0xd8b857)

const loonBlack = color(0x161a1c)
const loonWhite = color(0xf0f2ee)
const loonGreen = color(0x14332a)
const loonBelly = color(0xe4e8e4)
const loonCrimson = color(0xa51d26)

export interface FreshwaterLook {
  /** 0..1 forward swimming speed. */
  pace: number
  /** 0..1 fully underwater. */
  submerged: number
  /** 0..1 calm basking or belly-up back-floating rest. */
  rest: number
  /** 0..1 corkscrew, back float, basking stretch or underwater peering. */
  play: number
  /** Seconds since the otter pushed off the bank. */
  slideTime?: number
  /** 0..1 quiet visitor curiosity. */
  curiosity: number
  /** Head turn angle toward visitor (radians). */
  turn: number
  /** Signed share of a full steering stroke while following a diver. */
  bend?: number
}

const V = THREE.Vector3

function cut(bone: THREE.Object3D, x: number, y: number, soft: number, dx = 1, dy = 0): Link {
  return { bone, at: new V(x, y, 0), way: new V(dx, dy, 0), soft }
}

/** The tail and the rib cage bend away from the pelvis in opposite directions.
 * Weigh the entire coat in a single pass along +X, right through the skull. */
export function riverOtter(ctx: Coat, root: THREE.Group, scale = 1) {
  return drain(riverOtterSteps(ctx, root, scale))
}

export function* riverOtterSteps(ctx: Coat, root: THREE.Group, scale = 1):
  Generator<SliceStep, (t: number, look: FreshwaterLook) => void> {
  root.scale.setScalar(scale)
  const young = scale < .95
  const snout = young ? .461 : .482
  const cheek = young ? .078 : .071
  const chin = young ? .057 : .052
  const hips = joint(root, 'Otter pelvis', -.19)
  const lumbar = joint(hips, 'Waist', .124)
  const chest = joint(lumbar, 'Ribs', .128, .005)
  const throat = joint(chest, 'Throat', .124, .013)
  const nape = joint(throat, 'Nape', .073, .012)
  const skull = joint(nape, 'Skull', .066, .012)
  const tail: THREE.Group[] = []
  const bends: Link[] = []
  let back = hips
  let x = -.19
  for (const at of [-.29, -.374, -.47, -.57, -.67, -.759]) {
    const next = joint(back, 'Rudder ' + tail.length, at - x)
    tail.push(next)
    bends.unshift(cut(back, at, 0, .069))
    back = next
    x = at
  }
  const spine = strand(root, back, [...bends, cut(lumbar, -.066, 0, .101), cut(chest, .062, 0, .09),
    cut(throat, .186, 0, .06), cut(nape, .259, 0, .06), cut(skull, .325, 0, .043)])
  const legs = [false, true].flatMap(front => sides.map(s => {
    const x = front ? .14 : -.215
    const socket: Socket = {
      at: new V(x, -.025, s * .083), way: new V(0, -.4, s),
      along: front ? .042 : .055, across: .035,
    }
    const shoulder = joint(front ? chest : hips, front ? 'Shoulder' : 'Haunch',
      x - (front ? .062 : -.19), front ? -.028 : -.023, s * .066)
    const elbow = joint(shoulder, front ? 'Elbow' : 'Knee', front ? -.036 : .021, -.029, s * .031)
    const wrist = joint(elbow, front ? 'Wrist' : 'Hock', front ? .052 : -.065, -.028, s * .009)
    return { s, front, x, socket, shoulder, elbow, wrist }
  }))
  const fur = new Sculpt(ctx, root, 'Otter coat', false, spine)
  const wet = new Sculpt(ctx, root, 'Otter face', true, fixed(root, skull))
  const underfur = mix(otterMid, otterDark, .24 + ctx.random() * .34)
  const honey = mix(otterCream, otterMid, ctx.random() * .23)
  yield
  fur.loft([
    [-.843, -.015, 0, .002, .004], [-.829, -.014, 0, .01, .014],
    [-.754, -.01, 0, .016, .023], [-.66, -.008, 0, .022, .03],
    [-.54, -.004, 0, .033, .042], [-.435, 0, 0, .045, .052],
    [-.344, .003, 0, .061, .068], [-.277, .007, 0, .086, .088],
    [-.213, .013, 0, .101, .099], [-.132, .016, 0, .109, .094],
    [-.052, .009, 0, .105, .09], [.018, .004, 0, .096, .089],
    [.085, .008, 0, .09, .087], [.139, .014, 0, .086, .087],
    [.183, .018, 0, .078, .078], [.222, .022, 0, .069, .069],
    [.269, .03, 0, .06, .06], [.311, .044, 0, .061, .061],
    [.34, .049, 0, .066, cheek * .96], [.364, .05, 0, .067, cheek],
    [.388, .049, 0, .061, cheek * .986], [snout - .066, .04, 0, chin, cheek * .875],
    [snout - .047, .032, 0, .039, .056], [snout - .026, .033, 0, .034, .052],
    [snout - .01, .037, 0, .026, .04], [snout, .042, 0, .013, .023],
  ], (p, top, side) => {
    const dark = mix(underfur, otterDark, smooth(top, -.28, .66))
    const bib = smooth(p.x, -.16, .25)
    const face = smooth(p.x, .345, snout - .02)
    const edge = -.69 + .28 * bib + (.5 + .29 * Math.abs(side)) * face
    return mix(dark, honey, (1 - smooth(top, edge - .29, edge + .32)) * (.04 + .65 * bib + .23 * face))
  }, { rings: 23, nearRings: 26, steps: 2, coat: .0021, grain: 3, fixedUp: [0, 1, 0], sockets: legs.map(l => l.socket) })

  for (const { s, x, front, shoulder, elbow, wrist, socket } of legs) {
    yield
    const f = front ? 1 : -1
    const heel = x + (front ? .016 : -.044)
    const tip = heel + f * (front ? .058 : .081)
    fur.over(strand(root, spine, [cut(shoulder, x, -.03, .025, 0, -1),
      cut(elbow, x - f * .03, -.052, .026, f * .29, -1), cut(wrist, heel, -.08, .029, f, -.24)]))
    fur.limb(socket, [
      [x, -.034, .09 * s, front ? .038 : .05, .029],
      [x - f * .023, -.052, .098 * s, .031, .024],
      [x - f * .016, -.064, .103 * s, .024, .02],
      [heel, -.078, .106 * s, .015, .018],
      [heel + f * .024, -.082, .106 * s, .014, .025],
      [tip - f * .009, -.086, .109 * s, .009, front ? .024 : .031],
      [tip, -.087, .109 * s, .005, .016],
    ], (_p, _top, _side, along) => mix(underfur, otterDark, smooth(along, 0, .84)),
    { rings: 10, nearRings: 13, steps: 2 })
    fur.over(fixed(root, wrist))
    for (let i = -2; i <= 2; ++i) {
      const z = s * (.109 + i * (front ? .009 : .012))
      const end = tip + f * (.012 - .0026 * i * i)
      fur.tube([[tip - f * .023, -.084, z, .006], [end - f * .007, -.089, z + s * i * .001, .0065],
        [end, -.089, z + s * i * .0015, .002]], otterDark, 6, 1)
    }
  }

  yield
  fur.over(fixed(root, skull))
  const eyeZ = cheek * .811
  const eyeX = young ? .391 : .402
  for (const s of sides) {
    fur.oval([.332, .077, s * (cheek - .008)], [.018, .019, .012], underfur, -.31, 10)
    fur.oval([.335, .077, s * cheek], [.011, .012, .005], otterDark, -.36, 8, true)
    // One round wet cornea catches the sky. The lower rim disappears into
    // the cheek and the upper lid rises gently towards the bridge.
    wet.oval([eyeX, .071, s * eyeZ], [.013, .012, .012], 0x151212, 0, 16)
    fur.tube([[eyeX - .016, .074, s * (eyeZ - .002), .003],
      [eyeX - .007, .081, s * (eyeZ + .003), .0033],
      [eyeX + .004, .082, s * eyeZ, .003], [eyeX + .013, .078, s * (eyeZ - .006), .0016]], otterDark, 8, 3)
    wet.oval([snout + .004, .05, s * .012], [.004, .0027, .004], 0x100e0d, -.3, 7, true)
    fur.tube([[snout - .006, .016, 0, .0007], [snout - .013, .013, s * .02, .0013],
      [snout - .023, .012, s * .039, .0014], [snout - .035, .021, s * .051, .00035]], underfur, 5, 3)
    for (let w = 0; w < 5; w++) {
      const y = .022 + .0047 * w
      const x = snout - .011 - .005 * w
      fur.tube([[x, y, .032 * s, .00093], [x + .003, y + .003, .049 * s, .0008],
        [x - .004 * w, y + .0025 * w, .071 * s, .00061],
        [x - .011 * w, y - .023 + .009 * w, (.091 + .006 * w) * s, .00014]], honey, 5, 3)
    }
  }
  wet.oval([snout - .009, .05, 0], [.015, .0105, .024], otterNose, -.18, 14)
  // The toes fan out on tilted rings. Round the bottom of each pad into the
  // same support plane as the belly, once in the bind pose at every level.
  yield
  yield* fur.finishSteps(false, (geometry, level) => {
    const { position: p, normal, color } = geometry.attributes
    for (let i = 0; i < p.count; i++) {
      if (level) {
        // Losing the guard hairs darkens the back. The last broad rings
        // also spread the pale bib farther around the flanks.
        const back = smooth(normal.getY(i), .45, .61)
        const gain = level === 1 ? 1 + .085 * back : 1 - .085 * (1 - back)
        color.setXYZ(i, color.getX(i) * gain, color.getY(i) * gain, color.getZ(i) * gain)
      }
      const y = p.getY(i)
      if (y >= -.084) continue
      const u = Math.min(1, (-y - .084) / .012)
      p.setY(i, -.084 - .012 * u * (1 + u * (1 - u)))
    }
  })
  yield* wet.finishSteps()

  return (t: number, look: FreshwaterLook) => {
    const { rest, pace, curiosity, slideTime = 0 } = look
    const swim = look.submerged
    const bank = Math.max(0, 1 - swim - rest)
    // Load the hocks, fold the forepaws backwards, then let the hind legs
    // trail. The paws stay folded as the water takes the animal's weight.
    const push = smooth(slideTime, 0, .43) * (1 - smooth(slideTime, .43, 1.12))
    const launch = smooth(slideTime, .18, 1.13)
    const slide = launch * (1 - smooth(slideTime, 7, 10))
    const trail = smooth(slideTime, .48, 1.35) * (1 - smooth(slideTime, 6, 9))
    const fold = swim + slide * bank
    // The bed falls away at different rates on each lake. Let the nose go
    // down first and roll the bend back as the chest and hips come free.
    const dive = slide * swim
    const chestDip = slide * smooth(swim, .07, .64)
    const hipDip = slide * smooth(swim, .45, 1)
    // Change the amplitude with speed. Multiplying absolute time by speed would jump between strokes.
    const phase = t * (young ? 4.66 : 4.12)
    const stroke = swim * (1 - trail)
    const wave = (.36 + .64 * pace) * stroke
    // A turn stays horizontal through a corkscrew. Resolve the water's
    // vertical axis in the rolled body before bending each run of joints.
    const bend = (look.bend ?? 0) * stroke
    const yaw = bend * Math.cos(root.rotation.x), pitch = -bend * Math.sin(root.rotation.x)
    const arch = bank * look.play * (.045 + .04 * Math.sin(phase)) + .073 * push
    // Settle into the clearance used by the walking stroke. The track
    // itself, including the height of the supporting plane, stays fixed.
    hips.position.y = -.015 * pace / .65 * bank * slide / scale
    hips.rotation.z = -.105 * Math.sin(phase - .8) * wave + arch - .15 * hipDip
    lumbar.rotation.z = .117 * Math.sin(phase - .22) * wave - 1.8 * arch - .09 * chestDip
    chest.rotation.z = .084 * Math.sin(phase + .9) * wave + .8 * arch - .14 * (chestDip - hipDip)
    hips.rotation.y = -.16 * yaw
    hips.rotation.z -= .16 * pitch
    lumbar.rotation.y = .13 * yaw
    lumbar.rotation.z += .13 * pitch
    chest.rotation.y = .14 * yaw
    chest.rotation.z += .14 * pitch
    for (let i = 0; i < tail.length; ++i) {
      const lag = phase - 1.35 - i * .54
      const follow = slide * smooth(slideTime, 5 + .3 * i, 6.5 + .3 * i) * swim
      tail[i].rotation.z = -.13 * Math.sin(lag) * wave + .037 * rest * Math.sin(lag * .48)
        - (i ? 0 : arch) - .044 * follow
      tail[i].rotation.y = (.057 + .018 * i) * Math.sin(lag * .68) * (stroke + rest * .56) - .09 * yaw
      tail[i].rotation.z -= .09 * pitch
    }
    const glance = look.turn * (.59 + .41 * curiosity) * (1 - 2 * rest) * (1 - slide)
    const lift = (.58 * bank - .39 * rest + .1 * curiosity + .027 * Math.sin(t * 2)) * (1 - slide)
    const low = slide * bank
    throat.rotation.z = .53 * lift - .048 * wave * Math.sin(phase) - .385 * low - .21 * dive
    nape.rotation.z = .39 * lift - .13 * low - .12 * dive
    skull.rotation.z = -.38 * lift + .31 * low + .07 * dive
      + .054 * Math.sin(t * 1.67) * (rest + curiosity) * (1 - slide)
    throat.rotation.y = .24 * glance + .11 * yaw
    throat.rotation.z += .11 * pitch
    nape.rotation.y = .33 * glance
    skull.rotation.y = .43 * glance + .093 * Math.sin(t * 1.48) * rest
    skull.rotation.x = .13 * Math.sin(t * 1.91) * (rest + curiosity) * (1 - slide)
    for (const { s, front, shoulder, elbow, wrist } of legs) {
      const kick = Math.sin(phase + s * 1.17)
      if (front) {
        // Sweep around the ribs instead of through the bed. In open water
        // the wrists turn in under the chest. On the back they cross over it.
        const sweep = 4 * launch * (1 - launch)
        const reach = s > 0 ? bank * look.play : 0
        shoulder.position.y = -.028 + .019 * sweep
        shoulder.rotation.set(s * (.68 * rest - 1.12 * sweep), -s * (.34 * stroke + .04 * trail),
          -1.12 * fold + .12 * rest)
        // The outside paw sweeps further while the inside one sculls.
        const paddle = (.24 * Math.abs(bend) + .12 * s * yaw) * kick
        elbow.rotation.set(s * .25 * rest, 0, -.88 * fold - (.34 + s * .075) * rest + .45 * reach + paddle)
        wrist.rotation.set(0, s * .98 * rest, -.71 * fold - (.45 + .09 * kick) * rest + .22 * reach)
        wrist.position.z = s * (.009 - (.016 + .005 * s) * rest)
      } else {
        shoulder.rotation.set(-s * .09 * stroke, -s * (.12 * trail + .19 * stroke),
          .47 * push - 1.48 * trail - .59 * stroke + .14 * kick * wave)
        elbow.rotation.set(-s * .22 * stroke, 0, -.4 * push + 1.18 * trail + .29 * stroke + .22 * kick * wave)
        wrist.rotation.set(s * .31 * Math.cos(phase + s) * stroke, 0, -.07 * push + .33 * trail - .16 * kick * stroke)
      }
    }
  }
}

/**
 * Western painted freshwater pond turtle (~7 bones: carapace/plastron, head/neck, 4 webbed flippers).
 * Local +X forward, +Y up, +Z right; origin sits at bottom-centre of the plastron.
 */
export function pondTurtle(ctx: Coat, root: THREE.Group, scale = 1): (t: number, look: FreshwaterLook) => void {
  root.scale.setScalar(scale)
  const shellPivot = joint(root, 'Turtle shell')

  // Domed carapace + warm ochre plastron painted with crisp scute patterns and vermilion rim.
  const shell = new Sculpt(ctx, shellPivot, 'Turtle carapace')
  shell.loft([
    [-0.165, 0.022, 0, 0.012, 0.042],
    [-0.125, 0.044, 0, 0.040, 0.112],
    [-0.045, 0.056, 0, 0.054, 0.136],
    [0.040, 0.054, 0, 0.052, 0.132],
    [0.118, 0.040, 0, 0.036, 0.102],
    [0.155, 0.020, 0, 0.010, 0.038],
  ], (p, top, flank) => {
    if (top < -0.18) return turtlePlastron
    // Warm amber-vermilion painted border along the lower carapace margin.
    const rimBand = (1 - smooth(top, 0.05, 0.34)) * smooth(Math.abs(flank), 0.52, 0.92)
    // Subtle dark hex/ring scute grooves across the dome.
    const ridge = 0.5 + 0.5 * Math.sin(p.x * 46) * Math.cos(p.z * 38)
    const dome = mix(turtleShell, turtleScute, ridge * 0.65)
    return mix(dome, turtleRim, rimBand * 0.85)
  }, { rings: 14, steps: 2, grain: 2.0 })
  // Short tapered dark tail at rear of shell.
  shell.loft([
    [-0.215, 0.016, 0, 0.004, 0.005],
    [-0.165, 0.022, 0, 0.011, 0.012],
  ], turtleSkin, { rings: 6, steps: 1 })
  shell.finish()

  // Extendable olive-striped head & neck (stretches upward to soak in the sun while basking).
  const headPivot = joint(shellPivot, 'Turtle head', 0.145, 0.036, 0)
  const head = new Sculpt(ctx, headPivot, 'Turtle head')
  const eyes = new Sculpt(ctx, headPivot, 'Turtle eyes', true)
  head.loft([
    [-0.025, 0.0, 0, 0.018, 0.019],
    [0.025, 0.005, 0, 0.017, 0.018],
    [0.068, 0.010, 0, 0.022, 0.023],
    [0.105, 0.008, 0, 0.016, 0.017],
    [0.122, 0.005, 0, 0.007, 0.008],
  ], (_p, top, flank) => {
    // Signature yellow neck and cheek stripes of a western painted turtle.
    const stripe = smooth(Math.abs(flank), 0.65, 0.92) * (1 - smooth(Math.abs(top), 0.18, 0.45))
    return mix(turtleSkin, turtleStripe, stripe * 0.85)
  }, { rings: 9, steps: 1 })
  for (const s of sides) {
    eyes.oval([0.088, 0.016, s * 0.018], [0.006, 0.006, 0.005], 0x161410, 0, 6)
  }
  head.finish()
  eyes.finish()

  // Four articulated webbed paddle flippers.
  const flippers = [
    { x: 0.088, y: 0.024, z: 0.105, fore: true, s: 1 },
    { x: 0.088, y: 0.024, z: -0.105, fore: true, s: -1 },
    { x: -0.095, y: 0.022, z: 0.098, fore: false, s: 1 },
    { x: -0.095, y: 0.022, z: -0.098, fore: false, s: -1 },
  ].map(({ x, y, z, fore, s }) => {
    const p = joint(shellPivot, `Turtle ${fore ? 'fore' : 'hind'} flipper ${s > 0 ? 'R' : 'L'}`, x, y, z)
    const sc = new Sculpt(ctx, p, 'Turtle flipper')
    const len = fore ? 0.095 : 0.085
    sc.loft([
      [0, 0, 0, 0.013, 0.014],
      [fore ? 0.018 : -0.022, -0.005, s * len * 0.55, 0.011, 0.020],
      [fore ? 0.010 : -0.036, -0.008, s * len, 0.006, 0.026],
    ], (_p, top) => mix(turtleSkin, turtleStripe, 0.25 * smooth(top, 0.2, 0.8)), { rings: 6, steps: 1 })
    sc.finish()
    return { p, fore, s }
  })

  return (t, look) => {
    // Stretch head up calmly while basking in the sun; hold sleekly forward while underwater gliding.
    const extend = 0.018 * look.rest
    headPivot.position.x = 0.145 + extend
    headPivot.rotation.z = 0.28 * look.rest + 0.08 * look.curiosity + 0.04 * Math.sin(t * 1.1)
    headPivot.rotation.y = look.turn * 0.55 + 0.12 * Math.sin(t * 0.55) * look.rest

    const swim = 1 - look.rest
    const stroke = t * (2.6 + 1.4 * look.pace)
    for (const { p, fore, s } of flippers) {
      const phaseOffset = fore ? (s > 0 ? 0 : Math.PI) : (s > 0 ? Math.PI * 0.85 : -Math.PI * 0.15)
      const sweep = Math.sin(stroke + phaseOffset) * swim
      const feather = Math.cos(stroke + phaseOffset) * swim
      // Calm basking splays hind legs lazily back and rests forelegs on the log.
      const baskY = fore ? s * 0.35 : -s * 0.55
      p.rotation.y = baskY * look.rest + s * (0.48 * sweep)
      p.rotation.x = -s * (0.14 * look.rest + 0.22 * feather)
    }
  }
}

/**
 * Common Diving Loon (~7 bones: checkered body, curved neck/head + dagger bill, ruby eyes,
 * 2 sleek wings, 2 rear webbed feet).
 * Local +X forward, +Y up, +Z right; origin sits at waterline belly height.
 */
export function divingLoon(ctx: Coat, root: THREE.Group): (t: number, look: FreshwaterLook) => void {
  const bodyPivot = joint(root, 'Loon body')

  // Streamlined boat-shaped loon body with iconic geometric white-on-black checkered back.
  const body = new Sculpt(ctx, bodyPivot, 'Loon body')
  body.loft([
    [-0.36, 0.03, 0, 0.018, 0.036],
    [-0.26, 0.05, 0, 0.068, 0.095],
    [-0.08, 0.07, 0, 0.105, 0.140],
    [0.10, 0.075, 0, 0.108, 0.136],
    [0.24, 0.085, 0, 0.082, 0.095],
    [0.32, 0.105, 0, 0.050, 0.056],
  ], (p, top, flank) => {
    if (top < -0.25) return loonBelly
    // Crisp white rectangular checkerboard rows across the upper mantle & scapulars!
    const onBack = smooth(top, -0.02, 0.28) * (1 - smooth(p.x, 0.19, 0.27)) * smooth(p.x, -0.29, -0.19)
    const row = Math.sin(p.x * 52) > -0.05
    const col = Math.cos(flank * 16) > -0.05
    const checker = onBack > 0.2 && row && col ? onBack : 0
    return mix(loonBlack, loonWhite, checker * 0.96)
  }, { rings: 14, steps: 2, grain: 2.0 })
  body.finish()

  // Graceful neck + dark emerald head + crisp white ribbed necklace collar + black dagger bill.
  const neckPivot = joint(bodyPivot, 'Loon neck', 0.27, 0.10, 0)
  const head = new Sculpt(ctx, neckPivot, 'Loon head and neck')
  const wet = new Sculpt(ctx, neckPivot, 'Loon eyes and bill', true)
  head.loft([
    [-0.02, -0.02, 0, 0.044, 0.046],
    [0.02, 0.055, 0, 0.036, 0.038],
    [0.035, 0.135, 0, 0.033, 0.035],
    [0.045, 0.205, 0, 0.038, 0.040],
    [0.075, 0.232, 0, 0.044, 0.042],
    [0.120, 0.228, 0, 0.032, 0.030],
    [0.145, 0.222, 0, 0.016, 0.016],
  ], (p, _top, flank) => {
    // Crisp white vertical-striped collar band mid-neck (the unmistakable Common Loon necklace).
    const inCollar = p.y > 0.085 && p.y < 0.145 && Math.abs(flank) > 0.18
    const stripe = inCollar && Math.sin(flank * 28) > -0.15
    if (stripe) return loonWhite
    return mix(loonBlack, loonGreen, smooth(p.y, 0.14, 0.23))
  }, { rings: 12, steps: 2, grain: 2.5 })
  // Sleek tapered dark dagger bill.
  wet.loft([
    [0.135, 0.224, 0, 0.014, 0.012],
    [0.190, 0.220, 0, 0.008, 0.007],
    [0.242, 0.216, 0, 0.002, 0.002],
  ], 0x1b2024, { rings: 7, steps: 1 })
  // Iconic ruby-crimson glossy eyes!
  for (const s of sides) {
    wet.oval([0.106, 0.234, s * 0.034], [0.009, 0.009, 0.007], loonCrimson, 0, 7)
    wet.oval([0.110, 0.235, s * 0.038], [0.004, 0.004, 0.003], 0x0b0b0c, 0, 5)
  }
  head.finish()
  wet.finish()

  // Two sleek tucked wings (press tighter against flanks during underwater dives).
  const wings = sides.map(s => {
    const w = joint(bodyPivot, `Loon wing ${s > 0 ? 'R' : 'L'}`, 0.04, 0.08, s * 0.125)
    const sc = new Sculpt(ctx, w, 'Loon wing')
    sc.loft([
      [-0.30, -0.01, 0, 0.016, 0.012],
      [-0.12, 0.008, s * 0.015, 0.046, 0.022],
      [0.08, 0.005, s * 0.010, 0.044, 0.020],
      [0.18, -0.005, 0, 0.020, 0.010],
    ], (p, top) => {
      const spot = top > -0.1 && Math.sin(p.x * 52) > 0.35 && Math.cos(p.y * 85) > 0.1
      return spot ? loonWhite : loonBlack
    }, { rings: 8, steps: 1 })
    sc.finish()
    return { w, s }
  })

  // Rear-set webbed feet (powerful underwater propulsion, tucked near tail).
  const feet = sides.map(s => {
    const f = joint(bodyPivot, `Loon foot ${s > 0 ? 'R' : 'L'}`, -0.27, 0.005, s * 0.075)
    const sc = new Sculpt(ctx, f, 'Loon webbed foot')
    sc.loft([
      [0.01, 0.01, 0, 0.012, 0.012],
      [-0.06, -0.035, s * 0.010, 0.010, 0.022],
      [-0.12, -0.055, s * 0.015, 0.007, 0.044],
    ], 0x222628, { rings: 6, steps: 1 })
    sc.finish()
    return { f, s }
  })

  return (t, look) => {
    // When underwater, stretch neck sleekly forward into a torpedo silhouette!
    // When peering (`look.play > 0` on surface), dip bill gently into water to scout the lake floor!
    const peerDip = look.play * (1 - look.submerged)
    const torpedo = look.submerged
    neckPivot.rotation.z = -0.92 * torpedo - 0.58 * peerDip + 0.04 * Math.sin(t * 1.3) * (1 - torpedo)
    neckPivot.rotation.y = (look.turn * 0.5 + 0.22 * Math.sin(t * 0.65)) * (1 - torpedo) * (1 - peerDip)

    for (const { w, s } of wings) {
      // Press sleekly flat while diving; slight relaxed breathing rise on surface.
      w.rotation.x = s * (0.08 * (1 - torpedo) - 0.10 * torpedo)
      w.rotation.z = -0.06 * torpedo
    }
    const kickFreq = 2.4 + 4.2 * torpedo
    for (const { f, s } of feet) {
      const stroke = Math.sin(t * kickFreq + (s > 0 ? 0 : Math.PI))
      f.rotation.z = -0.25 - 0.35 * torpedo + stroke * (0.28 + 0.45 * torpedo)
      f.rotation.y = s * (0.15 + 0.20 * stroke * torpedo)
    }
  }
}
