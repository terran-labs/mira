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
  /** 0..1 playful corkscrew / back-float / underwater peering. */
  play: number
  /** 0..1 quiet visitor curiosity. */
  curiosity: number
  /** Head turn angle toward visitor (radians). */
  turn: number
}

const V = THREE.Vector3

function cut(bone: THREE.Object3D, x: number, y: number, soft: number, dx = 1, dy = 0): Link {
  return { bone, at: new V(x, y, 0), way: new V(dx, dy, 0), soft }
}

/** The tail and the rib cage bend away from the pelvis in opposite directions.
 * Weigh the entire coat in a single pass along +X, right through the skull. */
export function riverOtter(ctx: Coat, root: THREE.Group, scale = 1): (t: number, look: FreshwaterLook) => void {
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
  fur.finish(false, geometry => {
    const p = geometry.attributes.position
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i)
      if (y >= -.084) continue
      const u = Math.min(1, (-y - .084) / .012)
      p.setY(i, -.084 - .012 * u * (1 + u * (1 - u)))
    }
  })
  wet.finish()

  return (t, look) => {
    const { rest, pace, curiosity } = look
    const swim = look.submerged
    const bank = Math.max(0, 1 - swim - rest)
    // Change the amplitude with speed. Multiplying absolute time by speed would jump between strokes.
    const phase = t * (young ? 4.66 : 4.12)
    const wave = (.36 + .64 * pace) * swim
    const arch = bank * look.play * (.045 + .04 * Math.sin(phase))
    hips.rotation.z = -.105 * Math.sin(phase - .8) * wave + arch
    lumbar.rotation.z = .117 * Math.sin(phase - .22) * wave - 1.8 * arch
    chest.rotation.z = .084 * Math.sin(phase + .9) * wave + .8 * arch
    for (let i = 0; i < tail.length; ++i) {
      const lag = phase - 1.35 - i * .54
      tail[i].rotation.z = -.13 * Math.sin(lag) * wave + .037 * rest * Math.sin(lag * .48) - (i ? 0 : arch)
      tail[i].rotation.y = (.057 + .018 * i) * Math.sin(lag * .68) * (swim + rest * .56)
    }
    const glance = look.turn * (.59 + .41 * curiosity) * (1 - 2 * rest)
    const lift = .58 * bank - .39 * rest + .1 * curiosity + .027 * Math.sin(t * 2)
    throat.rotation.z = .53 * lift - .048 * wave * Math.sin(phase)
    nape.rotation.z = .39 * lift
    skull.rotation.z = -.38 * lift + .054 * Math.sin(t * 1.67) * (rest + curiosity)
    throat.rotation.y = .24 * glance
    nape.rotation.y = .33 * glance
    skull.rotation.y = .43 * glance + .093 * Math.sin(t * 1.48) * rest
    skull.rotation.x = .13 * Math.sin(t * 1.91) * (rest + curiosity)
    for (const { s, front, shoulder, elbow, wrist } of legs) {
      const kick = Math.sin(phase + s * 1.17)
      shoulder.rotation.z = front ? -1.04 * swim + .12 * rest : -.32 * swim + .14 * kick * wave
      shoulder.rotation.x = s * (front ? .68 * rest - .28 * swim : -.09 * swim)
      elbow.rotation.z = front ? -.77 * swim - (.34 + s * .075) * rest : .15 * swim + .22 * kick * wave
      elbow.rotation.x = s * (front ? .25 * rest : -.22 * swim)
      wrist.rotation.z = front ? -.49 * swim - (.45 + .09 * kick) * rest : -.16 * kick * swim
      wrist.rotation.x = front ? 0 : s * .31 * Math.cos(phase + s) * swim
      wrist.rotation.y = front ? s * .98 * rest : 0
      // The lower paw comes across the sternum first, the other rests over it.
      if (front) wrist.position.z = s * (.009 - (.016 + .005 * s) * rest)
      // Reach just before settling. Once braced, the paws stay on the bank
      // while the throat rises independently in front of the shoulders.
      if (front && s > 0) {
        const reach = bank * look.play
        elbow.rotation.z += .45 * reach
        wrist.rotation.z += .22 * reach
      }
    }
  }
}

/** Rigid olive dome, tail and striped throat on a continuous skin. The thin
 * plastron and all four planted feet share the local y = 0 resting plane. */
export function pondTurtle(ctx: Coat, root: THREE.Group, scale = 1): (t: number, look: FreshwaterLook) => void {
  root.scale.setScalar(scale)
  const shell = joint(root, 'Carapace')
  const tail = joint(shell, 'Turtle tail', -.147, .022)
  const neck = joint(shell, 'Neck root', .128, .032)
  const throat = joint(neck, 'Striped throat', .033, .004)
  const crown = joint(throat, 'Upper neck', .033, .008)
  const head = joint(crown, 'Turtle head', .028, .006)
  const spine = strand(root, tail, [cut(shell, -.15, 0, .016), cut(neck, .13, 0, .014),
    cut(throat, .161, 0, .026), cut(crown, .194, 0, .024), cut(head, .222, 0, .018)])
  const feet = [true, false].flatMap(front => sides.map(s => {
    const f = front ? 1 : -1
    const x = f * .094
    const socket: Socket = {
      at: new V(x, .02, s * .09), way: new V(.24 * f, -.65, s), along: .026, across: .019,
    }
    const shoulder = joint(shell, front ? 'Turtle shoulder' : 'Turtle hip', x, .026, .081 * s)
    const elbow = joint(shoulder, front ? 'Elbow' : 'Knee', f * .011, -.005, s * .033)
    const wrist = joint(elbow, front ? 'Wrist' : 'Ankle', f * .027, -.009, s * .018)
    return { s, f, x, front, socket, shoulder, elbow, wrist }
  }))
  const skin = new Sculpt(ctx, root, 'Painted turtle', false, spine)
  const eyes = new Sculpt(ctx, root, 'Turtle eyes', true, fixed(root, head))
  const olive = mix(turtleShell, turtleScute, ctx.random() * .43)
  const red = color(0xd24823)
  const straw = color(0xcaa957)
  const rim = color(0xbfa570)
  const profile = [
    [-.203, .014, 0, .001, .001], [-.18, .017, 0, .006, .007], [-.158, .02, 0, .009, .012],
    [-.153, .025, 0, .012, .042], [-.145, .03, 0, .018, .063], [-.13, .036, 0, .027, .082],
    [-.114, .041, 0, .035, .097], [-.096, .046, 0, .043, .107],
    [-.076, .05, 0, .048, .114], [-.053, .053, 0, .052, .119],
    [-.03, .055, 0, .054, .121], [-.007, .055, 0, .054, .121],
    [.017, .054, 0, .053, .12], [.04, .052, 0, .051, .116],
    [.062, .049, 0, .047, .111], [.082, .045, 0, .042, .105],
    [.101, .041, 0, .036, .096], [.116, .037, 0, .03, .081],
    [.128, .034, 0, .024, .061], [.137, .034, 0, .019, .036],
    [.145, .034, 0, .016, .019], [.16, .036, 0, .016, .017],
    [.177, .04, 0, .015, .016], [.194, .044, 0, .015, .016],
    [.21, .048, 0, .018, .02], [.222, .05, 0, .022, .024],
    [.237, .051, 0, .024, .025], [.251, .051, 0, .022, .023],
    [.264, .05, 0, .016, .018], [.273, .05, 0, .01, .012], [.277, .05, 0, .004, .007],
  ]
  skin.loft(profile, (p, top, side, along) => {
    if (p.x < -.151) return turtleSkin
    if (p.x > .136) {
      const cheek = smooth(p.x, .191, .22) * (1 - smooth(p.x, .235, .25))
      const stripe = Math.max(1 - smooth(Math.abs(top), .03, .27),
        (1 - smooth(Math.abs(top + .83), .015, .14)) * .84,
        (1 - smooth(Math.abs(top - .48), .035, .19)) * (.54 + .46 * cheek))
      const beak = smooth(p.x, .257, .274)
      const yellow = stripe * smooth(Math.abs(side), .36, .7)
      return mix(turtleSkin, straw, yellow * (1 - beak) + beak * (.51 - .18 * top))
    }
    if (top < -.53) return mix(turtlePlastron, turtleRim, .45 * smooth(Math.abs(p.z), .04, .11))
    // Each pair of shell stations spans one marginal plate. Vertebral
    // plates cover twice the pitch, offset half a plate from the ribs.
    const station = along * (profile.length - 1)
    const angle = Math.acos(top)
    const spineEdge = Math.PI * 2 / 15
    const marginal = top < .23
    const period = marginal ? 2 : 4
    const offset = marginal ? 0 : angle < spineEdge ? 1 : 3
    const boundary = offset + period * Math.round((station - offset) / period)
    const distance = Math.abs(station - boundary)
    // Cluster the adjacent samples beside each seam. The shared coat
    // shader interpolates across a fine line instead of half a plate.
    if (marginal) {
      if (distance > .1 && distance < .9) {
        const end = boundary + Math.sign(station - boundary)
        p.x = THREE.MathUtils.lerp(profile[boundary][0], profile[end][0], distance < .5 ? .45 : .55)
      }
      if (top < -.24 || top > .13) return rim
      return distance > .4 ? red : distance < .02 ? rim : olive
    }
    if (distance > .01 && distance < .4) p.x = THREE.MathUtils.lerp(p.x, profile[boundary][0], .77)
    const join = Math.abs(angle - spineEdge)
    if (join < .09 || distance < .02) return mix(olive, rim, .48)
    const hue = .25 + .5 * smooth(distance, 0, 1.9)
    return mix(olive, turtleScute, hue)
  }, { rings: 24, nearRings: 30, steps: 3, fixedUp: [0, 1, 0], sockets: feet.map(f => f.socket) })
  for (const { s, f, x, shoulder, elbow, wrist, socket } of feet) {
    const at = (bone: THREE.Group, x: number, z: number, soft: number): Link =>
      ({ bone, at: new V(x, 0, s * z), way: new V(f * .63, 0, s), soft })
    skin.over(strand(root, shell, [at(shoulder, x, .092, .018), at(elbow, x + f * .011, .114, .016),
      at(wrist, x + f * .038, .132, .018)]))
    skin.limb(socket, [
      [x, .022, s * .104, .015, .019], [x + f * .012, .021, s * .115, .014, .016],
      [x + f * .027, .015, s * .125, .011, .013], [x + f * .038, .011, s * .132, .009, .012],
      [x + f * .055, .008, s * .14, .0075, .02], [x + f * .072, .006, s * .146, .004, .018],
      [x + f * .079, .005, s * .148, .002, .01],
    ], (_p, top, side, along) => {
      const stripe = 1 - smooth(Math.abs(top - .53), .035, .34)
      return mix(turtleSkin, along < .42 ? red : turtleStripe, stripe * (.53 + .38 * Math.abs(side)))
    }, { rings: 10, nearRings: 14, steps: 2, fixedUp: [0, 1, 0] })
    skin.over(fixed(root, wrist))
    for (let i = -2; i <= 2; ++i) {
      const reach = .09 - i * i * .0024 - i * .003
      skin.tube([[x + f * .06, .008, s * (.142 + i * .006), .0042],
        [x + f * (reach - .005), .004, s * (.148 + i * .009), .0037],
        [x + f * reach, .003, s * (.149 + i * .009), .001]], turtleSkin, 6, 2)
    }
  }
  skin.over(fixed(root, head))
  for (const s of sides) {
    skin.oval([.229, .05, .023 * s], [.009, .005, .003], turtleStripe, .17, 10, true)
    eyes.oval([.25, .058, .02 * s], [.0078, .0075, .006], turtleStripe, .09, 12)
    // Recess a long eye into the skull. Only the pupil projects beyond the
    // gold iris and it remains a dark point even on the coarsest head.
    eyes.oval([.251, .058, .016 * s], [.0074, .0076, .0115], 0x13130c, 0, 11)
    skin.tube([[.241, .061, .022 * s, .002], [.25, .065, .022 * s, .002],
      [.257, .062, .018 * s, .001]], turtleSkin, 6)
    skin.tube([[.277, .0465, 0, .0009], [.274, .0455, .009 * s, .001],
      [.265, .044, .017 * s, .0011], [.252, .047, .023 * s, .00035]], 0x231f12, 6)
    eyes.oval([.272, .058, .006 * s], [.002, .0017, .0018], 0x191d12, .2, 7)
  }
  skin.finish()
  eyes.finish()

  return (t, look) => {
    const { rest, submerged, turn, curiosity } = look
    const stretch = .5 + .5 * Math.sin(t * .61)
    const lift = (.45 + .29 * stretch) * rest + .11 * curiosity - .28 * look.play
    const glance = .55 * turn + .13 * Math.sin(t * .49) * rest
    neck.position.x = .128 + .006 * stretch * rest
    neck.rotation.z = .32 * lift
    throat.rotation.z = .58 * lift
    crown.rotation.z = -.21 * lift
    head.rotation.z = -.43 * lift + .031 * Math.sin(t * 1.13)
    neck.rotation.y = .18 * glance
    throat.rotation.y = .3 * glance
    crown.rotation.y = .25 * glance
    head.rotation.y = .27 * glance
    tail.rotation.y = .12 * Math.sin(1.4 * t) * submerged
    const phase = t * (scale < .95 ? 3.04 : 2.69)
    shell.rotation.y = -.064 * Math.sin(phase - .47) * submerged
    // The diagonal pair plants together. Turn each web edge on for recovery.
    for (const { shoulder, elbow, wrist, s, f } of feet) {
      const sweep = Math.sin(phase) * s * f * submerged
      const recovery = Math.cos(phase) * s * f * submerged
      shoulder.rotation.y = s * (.53 * sweep - f * .2 * submerged)
      shoulder.rotation.x = s * (.21 * submerged + .14 * recovery)
      elbow.rotation.y = s * (.29 * sweep - f * .32 * recovery)
      elbow.rotation.x = s * .13 * recovery
      wrist.rotation.z = f * (.53 * recovery + .22 * submerged)
      wrist.rotation.y = s * .31 * sweep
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
