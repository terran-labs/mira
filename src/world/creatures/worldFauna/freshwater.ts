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
  fur.finish(false, (geometry, level) => {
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
  wet.finish()

  return (t, look) => {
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
      // Follow the same two latitudes along either side. The upper line
      // stops behind the eye, the lower at the jaw. Neither wraps the nose.
      const upper = (1 - smooth(Math.abs(top - .16), .08, .29)) * (1 - smooth(p.x, .23, .245))
      const lower = (1 - smooth(Math.abs(top + .55), .065, .21)) * (1 - smooth(p.x, .249, .264))
      const yellow = Math.max(upper, lower) * smooth(Math.abs(side), .58, .79)
      const beak = smooth(p.x, .249, .267)
      return mix(turtleSkin, straw, yellow * (1 - beak) + beak * (.53 - .17 * top))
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
  skin.finish(false, (geometry, level) => {
    if (!level) return
    // Interpolating a pale seam across a whole distant plate turns it tan.
    // The coarser levels use the mean dome green and one row of red, with
    // three pale breaks in the middle shape. The tail gives the coat gain.
    const { position, color } = geometry.attributes
    // On the phone the close rings cover less seam and more red. Match
    // that footprint in both projections, keeping the seeded olive tint.
    const middle = level === 1
    const green = ctx.mobile ? (middle ? 0x3d4a33 : 0x365333) : (middle ? 0x4e5439 : 0x595c38)
    const dome = mix(olive, new THREE.Color(green), .84)
    const band = new THREE.Color(ctx.mobile ? (middle ? 0xd24e36 : 0xb35c41) : (middle ? 0xa45b40 : 0x956247))
    const pale = new THREE.Color(0xe0d29e)
    const gain = color.getX(0) / turtleSkin.r
    const sections = new Map(profile.map(([x], i) => [Math.fround(x), i]))
    for (let i = 0; i < position.count; i++) {
      // Both coarse levels sample the section centres exactly.
      const k = sections.get(position.getX(i))
      if (k === undefined || k < 4 || k > 18) continue
      const top = (position.getY(i) - profile[k][1]) / profile[k][3]
      if (top < -.53) continue
      const edge = middle ? top < 0 : top < .1
      const tint = !edge ? dome : middle && k % 5 === 1 ? pale : band
      color.setXYZ(i, tint.r * gain, tint.g * gain, tint.b * gain)
    }
  })
  eyes.finish()

  return (t, look) => {
    const { rest, submerged, turn, curiosity } = look
    const stretch = .5 + .5 * Math.sin(t * .61)
    const lift = (.45 + .29 * stretch) * rest + .11 * curiosity - 1.12 * rest * submerged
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
    for (const { shoulder, elbow, wrist, s, f, front } of feet) {
      const sweep = Math.sin(phase) * s * f * submerged
      const recovery = Math.cos(phase) * s * f * submerged
      const sun = !front && s > 0 ? look.play : 0
      shoulder.rotation.y = s * (.53 * sweep - f * .2 * submerged) - .49 * sun
      shoulder.rotation.x = s * (.21 * submerged + .14 * recovery)
      shoulder.rotation.z = -.38 * sun
      elbow.position.x = f * .011 - .023 * sun
      elbow.rotation.y = s * (.29 * sweep - f * .32 * recovery)
      elbow.rotation.x = s * .13 * recovery
      wrist.position.x = f * .027 - .014 * sun
      wrist.rotation.x = -.46 * sun
      wrist.rotation.z = f * (.53 * recovery + .22 * submerged) - .17 * sun
      wrist.rotation.y = s * .31 * sweep
      wrist.scale.z = 1 + .43 * sun
    }
  }
}

/** Breeding common loon. The hull sits low and the shoulders are high.
 * Both webbed feet work behind the centre of buoyancy, well aft of the wings. */
export function divingLoon(ctx: Coat, root: THREE.Group): (t: number, look: FreshwaterLook) => void {
  const hull = joint(root, 'Loon keel')
  const tail = joint(hull, 'Tail fan', -.231, .067)
  const breast = joint(hull, 'Breast', .111, .09)
  const neck = joint(breast, 'Neck root', .094, .036)
  const throat = joint(neck, 'Collar', .032, .072)
  const nape = joint(throat, 'Nape', .014, .069)
  const head = joint(nape, 'Loon head', .035, .046)
  const back = strand(root, tail, [cut(hull, -.231, .067, .065), cut(breast, .111, .09, .075)])
  const collar: Socket = { at: new V(.21, .15, 0), way: new V(.55, .84, 0), along: .064, across: .066 }
  const wings = sides.map(s => {
    const socket: Socket = { at: new V(.133, .106, s * .119), way: new V(0, .23, s), along: .06, across: .042 }
    const wing = joint(breast, 'Folded wing', .022, .016, s * .118)
    const primaries = joint(wing, 'Primaries', -.219, -.012, -.01 * s)
    return { s, socket, wing, primaries }
  })
  const feet = sides.map(s => {
    const socket: Socket = { at: new V(-.19, .012, .076 * s), way: new V(-.56, -.71, s), along: .033, across: .028 }
    const hip = joint(hull, 'Loon hip', -.184, .034, .069 * s)
    const ankle = joint(hip, 'Hock', -.06, -.047, .023 * s)
    const web = joint(ankle, 'Loon web', -.049, -.031, .013 * s)
    return { s, socket, hip, ankle, web }
  })
  const feathers = new Sculpt(ctx, root, 'Loon plumage', false, back)
  const wet = new Sculpt(ctx, root, 'Loon bill and eyes', true, fixed(root, head))
  const sheen = mix(loonBlack, loonGreen, .48 + .35 * ctx.random())
  const mantle = mix(loonBlack, sheen, .22)
  const spot = (x: number, row: number) => {
    // Offset adjacent feather rows by half a check.
    const u = (x + .25) / .0775 + .5 * row
    return 1 - smooth(Math.abs(u - Math.round(u)), .15, .31)
  }
  feathers.loft([
    [-.377, .064, 0, .002, .012], [-.354, .062, 0, .012, .037], [-.303, .061, 0, .026, .061],
    [-.265, .057, 0, .045, .078], [-.228, .056, 0, .064, .091], [-.197, .058, 0, .076, .103],
    [-.166, .06, 0, .086, .117], [-.135, .062, 0, .093, .127], [-.104, .064, 0, .099, .134],
    [-.073, .066, 0, .103, .14], [-.042, .068, 0, .106, .143], [-.011, .07, 0, .108, .144],
    [.02, .071, 0, .109, .143], [.051, .072, 0, .109, .142], [.082, .073, 0, .107, .139],
    [.113, .075, 0, .104, .134], [.144, .076, 0, .1, .126], [.175, .078, 0, .094, .117],
    [.206, .081, 0, .084, .103], [.235, .084, 0, .072, .083], [.26, .088, 0, .05, .056],
    [.274, .092, 0, .022, .024], [.276, .093, 0, .004, .007],
  ], (p, top, side) => {
    const bib = smooth(p.x, .128, .241)
    const white = 1 - smooth(top, -.31 + bib * .85, -.12 + bib * .86)
    if (white > 0) return mix(mantle, loonBelly, white)
    if (p.x < -.267 || p.x > .16 || top < .14) return mantle
    const row = Math.round(Math.abs(side) * 5)
    return mix(mantle, loonWhite, spot(p.x, row) * (row % 2 ? .44 : .87))
  }, { rings: 24, nearRings: 32, steps: 3, fixedUp: [0, 1, 0], sockets: [collar, ...wings.map(w => w.socket), ...feet.map(f => f.socket)] })

  feathers.over(strand(root, breast, [cut(neck, .205, .126, .055, .39, 1),
    cut(throat, .237, .198, .048, .15, 1), cut(nape, .251, .267, .041, .3, 1),
    cut(head, .286, .313, .04, 1, .56)]))
  feathers.limb(collar, [
    [.223, .16, 0, .061, .065], [.229, .176, 0, .055, .057], [.236, .195, 0, .049, .051],
    [.241, .207, 0, .046, .048], [.244, .218, 0, .043, .046], [.246, .235, 0, .041, .043],
    [.248, .249, 0, .04, .042], [.251, .266, 0, .04, .042], [.256, .284, 0, .042, .045],
    [.268, .302, 0, .046, .049], [.285, .315, 0, .051, .052], [.306, .321, 0, .053, .054],
    [.317, .322, 0, .052, .053], [.327, .323, 0, .05, .052], [.34, .323, 0, .046, .049],
    [.347, .323, 0, .043, .046], [.367, .321, 0, .03, .032],
    [.384, .321, 0, .016, .017], [.39, .321, 0, .009, .01],
  ], (p, top, side) => {
    const ink = mix(loonBlack, sheen, smooth(p.y, .16, .31))
    const band = p.y - .015 * top
    if (band > .193 && band < .242 && Math.abs(side) > .28) {
      const ribs = Math.cos(20 * Math.acos(top))
      return mix(ink, loonWhite, smooth(ribs, -.33, .49))
    }
    return mix(ink, loonBelly, smooth(p.x, .225, .277) * (1 - smooth(p.y, .157, .186)))
  }, { rings: 29, nearRings: 32, steps: 2 })
  feathers.over(fixed(root, head))
  for (const s of sides) {
    wet.oval([.336, .335, s * .046], [.012, .0115, .009], loonCrimson, 0, 13)
    wet.oval([.337, .335, s * .051], [.0067, .0069, .005], 0x0b0b0c, 0, 10)
    feathers.tube([[.321, .34, s * .049, .003], [.335, .346, s * .047, .003],
      [.348, .341, s * .042, .0015]], sheen, 6)
  }
  const ridge = color(0x40494b)
  wet.loft([[.364, .321, 0, .019, .019], [.385, .321, 0, .017, .016],
    [.409, .321, 0, .013, .013], [.445, .321, 0, .009, .01],
    [.49, .321, 0, .005, .006], [.527, .321, 0, .0008, .001]],
  (_p, top) => mix(loonBlack, ridge, smooth(top, .47, .98)), { rings: 12, nearRings: 16, steps: 2 })

  for (const { s, socket, wing, primaries } of wings) {
    feathers.over(strand(root, wing, [cut(primaries, -.086, 0, .086, -1, 0)]))
    feathers.limb(socket, [
      [.15, .105, .118 * s, .032, .016], [.122, .104, .13 * s, .044, .021],
      [.091, .102, .135 * s, .049, .023], [.06, .102, .137 * s, .053, .024],
      [.029, .102, .137 * s, .054, .025], [-.002, .101, .137 * s, .054, .025],
      [-.033, .1, .135 * s, .053, .025], [-.064, .099, .131 * s, .052, .025],
      [-.095, .096, .125 * s, .051, .024], [-.126, .092, .116 * s, .048, .024],
      [-.157, .087, .106 * s, .044, .024], [-.188, .082, .096 * s, .04, .023],
      [-.219, .079, .081 * s, .036, .021], [-.25, .078, .066 * s, .029, .019],
      [-.286, .077, .047 * s, .017, .016], [-.327, .072, .025 * s, .004, .006],
    ], (p, top) => {
      if (p.x < -.25 || top < -.72) return loonBlack
      const row = Math.round((top + 1) * 2.5)
      return mix(mantle, loonWhite, spot(p.x, row) * (row % 2 ? .94 : .06))
    }, { rings: 17, nearRings: 22, steps: 2, fixedUp: [0, 1, 0] })
  }
  for (const { s, socket, hip, ankle, web } of feet) {
    feathers.over(strand(root, hull, [cut(hip, -.19, .02, .03, -.5, -1),
      cut(ankle, -.244, -.013, .025, -1, -.45), cut(web, -.293, -.044, .022, -1, -.16)]))
    feathers.limb(socket, [
      [-.207, .005, .081 * s, .022, .021], [-.232, -.007, .09 * s, .017, .016],
      [-.253, -.02, .096 * s, .013, .011], [-.285, -.041, .102 * s, .009, .008],
      [-.306, -.047, .11 * s, .007, .012], [-.335, -.051, .115 * s, .005, .031],
      [-.374, -.056, .123 * s, .003, .042], [-.385, -.057, .125 * s, .002, .029],
    ], 0x383f40, { rings: 10, nearRings: 12, steps: 2 })
    feathers.over(fixed(root, web))
    for (const digit of [-1, 0, 1]) {
      feathers.tube([[-.301, -.043, s * .109, .005], [-.347, -.049, s * (.118 + digit * .032), .0035],
        [-.393 + digit * digit * .008, -.057, s * (.124 + digit * .043), .0014]], 0x292f2b, 6)
    }
  }
  feathers.finish(false, (geometry, level) => {
    if (!level) return
    // Once a check fits between adjacent samples it aliases into a stripe.
    // Carry the value of the whole mantle instead, and one pale collar.
    const { position, color } = geometry.attributes
    const grey = mix(mantle, loonWhite, ctx.mobile ? .258 : .282)
    const band = mix(sheen, loonWhite, .63)
    // A broad white belly triangle includes the shadow under the wing.
    // Keep its share separate from the grey measured over the back.
    const underside = level === 1 ? .85 : .93
    const gain = color.getX(0) / mantle.r
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), y = position.getY(i)
      if (x > -.266 && x < .161 && y > .052) {
        color.setXYZ(i, grey.r * gain, grey.g * gain, grey.b * gain)
      } else if (x > .17 && y > .178 && y < .263) {
        const dye = y > .195 && y < .239 ? band : sheen
        color.setXYZ(i, dye.r * gain, dye.g * gain, dye.b * gain)
      } else if (y < .17) {
        color.setXYZ(i, color.getX(i) * underside, color.getY(i) * underside, color.getZ(i) * underside)
      }
    }
  })
  wet.finish()
  neck.rotation.order = 'YXZ'

  return (t, look) => {
    const dive = look.submerged
    const peer = look.play * (1 - dive)
    const surface = (1 - dive) * (1 - peer)
    const breath = .033 * Math.sin(t * 1.27) * surface
    neck.rotation.y = (.58 * look.turn + .17 * Math.sin(t * .64)) * surface
    neck.rotation.z = -.87 * peer - .95 * dive + breath
    throat.rotation.z = -.52 * peer - .62 * dive + breath * .5
    nape.rotation.z = .15 * peer + .31 * dive
    // Counter the entire bend at the skull. Only the peer tips the bill.
    head.rotation.z = -1.07 * peer - neck.rotation.z - throat.rotation.z - nape.rotation.z
    tail.rotation.z = -.086 * dive - .039 * Math.sin(t * 1.27)
    for (const { s, wing, primaries } of wings) {
      wing.rotation.x = s * (.078 * dive + breath * .55)
      primaries.rotation.y = -.05 * s * dive
    }
    const stretch = smooth(Math.sin(t * .46 - 2.62), .74, .98) * surface
    for (const { s, hip, ankle, web } of feet) {
      const lift = s > 0 ? stretch : 0
      const stroke = s * (.19 * Math.sin(t * 2.28) * (1 - dive) + .61 * Math.sin(t * 5.36) * dive)
      hip.rotation.z = -.16 - .89 * lift + .47 * stroke * (1 - lift)
      hip.rotation.y = s * (.12 + .42 * lift + .16 * stroke)
      ankle.rotation.z = -.23 * dive - .5 * lift + .67 * stroke * (1 - lift)
      web.rotation.x = s * (.34 * stroke + .37 * lift * Math.sin(t * 6.21))
      web.rotation.z = .11 - .25 * stroke + .23 * lift
    }
  }
}
