import { Vector3, type Group } from 'three/webgpu'
import { color, joint, mix, sides, type Coat } from '../../worldFauna/sculpt'
import type { BirdBuilder, BirdPose } from './types'
import { part, type Plumage } from './plumage'
import { foldedWings, tail, wing } from './wings'

const upright = .86
const hipX = -.067, hipY = -.048, ankleX = .016, ankleY = -.17
const toeDepth = .014
const compression = .28
type AlpinePlumage = Plumage & { booted?: boolean }

function leg(ctx: Coat, body: Group, side: number, plum: AlpinePlumage) {
  const shin = joint(body, 'Leg', hipX, hipY, side * .045)
  const foot = joint(shin, 'Foot', ankleX, ankleY)
  part(ctx, shin, 'Feathered hock', (s, tier) => {
    if (plum.booted) {
      // The golden eagle carries feathers right to the toes.
      const boot = [[0, .045, 0, .046], [-.023, -.029, 0, .042],
        [-.018, -.086, 0, .029], [.008, -.147, 0, .021], [ankleX, ankleY, 0, .014]]
      s.loft(tier === 2 ? [boot[0], boot[4]] : boot, plum.breast,
        { rings: [7, 5, 3][tier], steps: tier ? 1 : 2 })
      return
    }
    if (tier === 2) {
      s.tube([[0, 0, 0, .023], [ankleX, ankleY, 0, .011]], plum.leg, 3, 1)
      return
    }
    s.loft([[0, .045, 0, .037], [-.026, -.034, 0, .033],
      [-.022, -.084, 0, .014], [ankleX, ankleY, 0, .01]],
    (v, top) => v.y < -.072 ? color(plum.leg) : plum.breast(v, top, side, .4),
    { rings: tier ? 4 : 7, steps: tier ? 1 : 2 })
  })
  part(ctx, foot, 'Gripping toes', (s, tier) => {
    if (tier) {
      s.loft([[-.045, -.016, 0, .003], [0, 0, 0, .012, .018], [.052, -.018, 0, .003]], plum.leg,
        { rings: 4, steps: 1 })
      return
    }
    // Three forward toes cradle the branch opposite the hind toe.
    for (const i of [-1, 0, 1, 2]) {
      const x = i === 2 ? -.04 : i === 0 ? .054 : .041
      const z = i === 2 ? 0 : i * .026
      s.loft([[0, .004, 0, .009], [x * .57, .003, z * .6, .007], [x, -.009, z, .0055],
        [x * 1.08, -.022, z, .0038], [x * .9, -.031, z, .0006]],
      (_, top, _side, t) => mix(color(plum.leg), color(0x221a20), t > .6 ? 1 : .18 - .16 * top),
      { rings: 5, steps: 1 })
    }
  }, false, 2)
  return (p: BirdPose, pitch: number) => {
    const step = side * Math.sin(p.stride) * p.legs
    shin.scale.y = .68 + .32 * p.legs - compression * (p.crouch ?? 0)
    shin.rotation.z = -pitch - (1 - p.legs) * 1.56 + .39 * step
    foot.rotation.z = -pitch - shin.rotation.z - Math.PI * (1 - p.legs)
    foot.scale.set(1 - .33 * p.grip, .5 + .5 * p.grip, 1)
  }
}

export function bird(plum: AlpinePlumage): BirdBuilder {
  return (ctx, root) => {
    const body = joint(root, plum.name)
    body.scale.setScalar(plum.length)
    part(ctx, body, 'Mantle and breast', (s, tier) => {
      // End the mantle at the tail hinge. A longer rump hangs below the raised fan.
      const rump = plum.train + plum.neck - .595
      const profile = [[rump - .016, .02, 0, .018, .032], [rump * .68 - .038, .013, 0, .049, .064],
        [-.1, 0, 0, .079, .088], [0, 0, 0, .097, .096],
        [.097, .002, 0, .096, .091], [.16, .011, 0, .073, .072], [.205, .025, 0, .041, .041]]
      s.loft(tier === 2 ? [profile[0], profile[2], profile[4], profile[6]] : profile,
        plum.breast, { rings: [13, 8, 4][tier], steps: tier ? 1 : 2 })
    })
    const neck = joint(body, 'Neck', .135, .017)
    const head = joint(neck, 'Head', .107 + plum.neck, .026)
    part(ctx, neck, 'Nape and throat', (s, tier) => {
      const profile = [[-.01, 0, 0, .076, .069], [.047, .016, 0, .076, .062], [.113 + plum.neck, .033, 0, .066, .055]]
      s.loft(tier === 2 ? [profile[0], profile[2]] : profile, plum.nape,
        { rings: [10, 6, 4][tier], steps: tier ? 1 : 3 })
      if (!tier) for (let i = -2; i <= 2; i++) {
        const z = i * .018, drop = plum.throat * (1 - .16 * Math.abs(i))
        const throat = .105 + plum.neck
        s.loft([[throat - .077, -.044 - drop, z, .001], [throat - .038, -.041 - drop * .5, z, .012, .013],
          [throat, -.012, z * .7, .022, .014]], plum.nape, { rings: 5, steps: 1 })
      }
    })
    const hooked = plum.hook > .01
    const base = hooked ? .054 : .03
    const bill = base + plum.bill
    const jaw = joint(head, 'Mandible', base, -.014)
    const beakTip = joint(head, 'Bill tip', bill, -.012 - plum.hook)
    part(ctx, head, 'Crown and cheeks', (s, tier) => {
      const profile = [[-.056, -.039, 0, .01], [-.045, -.012, 0, .036, .046], [-.027, .005, 0, .051, .057],
        [-.012, .01, 0, .07, .065], [.025, .008, 0, .066, .059],
        [base + .014, 0, 0, .048, .041], [base + .03, -.007, 0, .026, .018]]
      s.loft(tier === 2 ? [profile[1], profile[3], profile[6]] : profile,
        plum.face, { rings: [14, 8, 4][tier], steps: tier ? 1 : 2 })
      if (hooked && tier < 2) for (const side of sides) {
        // A level ledge above the eye with both ends fading into the cheek.
        s.loft([[-.007, .032, side * .05, .005], [.018, .036, side * .056, .009],
          [.037, .036, side * .054, .009], [.058, .031, side * .04, .004]],
        (v, _top, _edge, t) => plum.face(v, .55, side, t), { rings: tier ? 4 : 6, steps: 1 })
      }
    })
    part(ctx, head, 'Eyes and upper bill', (s, tier) => {
      const profile = [[base, 0, 0, .034, .034], [base + plum.bill * .4, .004, 0, .031, .026],
        [bill - (hooked ? .01 : .016), hooked ? -.01 : -.001, 0, hooked ? .017 : .021, .015],
        [bill, -.012 - plum.hook, 0, .0015, .0015]]
      s.loft(tier === 2 ? [profile[0], profile[1], profile[3]] : profile,
        (_, top, _side, t) => mix(color(t < .31 ? plum.cere : 0x171622), color(0xb2bfca), .13 * Math.max(top, 0)),
        { rings: [9, 5, 3][tier], steps: tier ? 1 : 2 })
      if (tier === 2) return
      for (const side of sides) {
        s.oval([.028, .017, side * .057], [.016, .015, .009], tier ? 0x201616 : plum.iris, 0, tier ? 4 : 8)
        if (tier) continue
        s.oval([.031, .017, side * .063], [.01, .011, .006], 0x090910, 0, 6)
        s.oval([.035, .022, side * .068], [.0028, .0028, .002], 0xf7fcff, 0, 4)
        s.oval([base + .029, .011, side * .022], [.008, .003, .003], 0x211b21, .1, 4)
      }
    }, true)
    part(ctx, jaw, 'Lower bill', (s, tier) => {
      s.loft([[0, 0, 0, .021, .03], [plum.bill * .44, -.008, 0, .014, .021],
        [plum.bill - .013, -.006, 0, .003]], 0x292732, { rings: tier ? 5 : 8, steps: tier ? 1 : 2 })
    }, true, 2)
    const wings = sides.map(side => wing(ctx, body, side, plum))
    const folded = foldedWings(ctx, body, plum)
    const legs = sides.map(side => leg(ctx, body, side, plum))
    const steer = tail(ctx, body, plum)
    const perch = new Vector3(hipX * Math.cos(upright) - hipY * Math.sin(upright) + ankleX,
      hipX * Math.sin(upright) + hipY * Math.cos(upright) + ankleY - toeDepth, 0).multiplyScalar(plum.length)
    return {
      span: plum.span, length: plum.length, beakTip, perch,
      pose(p) {
        const pitch = upright * (1 - p.level)
        // Lean about the hips, then take up the shortened shins in the
        // body. At full grip both feet stay on the same spot on the rock.
        const dx = Math.cos(upright) - Math.cos(pitch), dy = Math.sin(upright) - Math.sin(pitch)
        body.position.set(
          (hipX * dx - hipY * dy) * p.grip * plum.length,
          ((hipX * dy + hipY * dx) * p.grip + ankleY * compression * (p.crouch ?? 0)) * plum.length, 0,
        )
        body.rotation.z = pitch
        neck.rotation.set(0, -.28 * p.headYaw, .08 * (1 - p.level) - .22 * p.headPitch)
        neck.scale.x = 1 - .14 * (1 - p.level)
        head.rotation.set(0, -.72 * p.headYaw, -pitch - .08 * (1 - p.level) - .78 * p.headPitch, 'YZX')
        jaw.rotation.z = -.48 * p.beak
        for (const move of wings) move(p)
        folded(p)
        steer(p)
        for (const move of legs) move(p, pitch)
      },
    }
  }
}
