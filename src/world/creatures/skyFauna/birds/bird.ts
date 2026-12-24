import { Vector3, type Group } from 'three/webgpu'
import { color, joint, mix, sides, type Coat } from '../../worldFauna/sculpt'
import type { BirdBuilder, BirdPose } from './types'
import { part, type Plumage } from './plumage'
import { tail, wing } from './wings'

function leg(ctx: Coat, body: Group, side: number, plum: Plumage) {
  const shin = joint(body, 'Leg', -.026, -.053, side * .045)
  const foot = joint(shin, 'Foot', .022, -.107)
  part(ctx, shin, 'Feathered hock', (s, tier) => {
    s.loft([[-.01, .035, 0, .029], [-.027, -.027, 0, .025],
      [-.013, -.057, 0, .011], [.022, -.107, 0, .008]],
    (v, top) => v.y < -.052 ? color(plum.leg) : plum.breast(v, top, side, .4),
    { rings: tier ? 4 : 7, steps: tier ? 1 : 2 })
  }, false, 2)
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
    shin.rotation.z = -pitch - (1 - p.legs) * 1.56 + .39 * step
    foot.rotation.z = -pitch - shin.rotation.z - Math.PI * (1 - p.legs)
    foot.scale.set(1 - .33 * p.grip, .5 + .5 * p.grip, 1)
  }
}

export function bird(plum: Plumage): BirdBuilder {
  return (ctx, root) => {
    const body = joint(root, plum.name)
    body.scale.setScalar(plum.length)
    part(ctx, body, 'Mantle and breast', (s, tier) => {
      const profile = [[-.29, .005, 0, .013, .031], [-.2, .005, 0, .053, .068],
        [-.1, 0, 0, .079, .088], [0, 0, 0, .097, .096],
        [.097, .002, 0, .096, .091], [.16, .011, 0, .073, .072], [.205, .025, 0, .041, .041]]
      s.loft(tier === 2 ? [profile[0], profile[2], profile[4], profile[6]] : profile,
        plum.breast, { rings: [13, 8, 4][tier], steps: tier ? 1 : 2 })
    })
    const neck = joint(body, 'Neck', .135, .017)
    const head = joint(neck, 'Head', .107, .026)
    part(ctx, neck, 'Nape and throat', (s, tier) => {
      const profile = [[-.01, 0, 0, .076, .069], [.042, .008, 0, .064, .059], [.113, .025, 0, .059, .055]]
      s.loft(tier === 2 ? [profile[0], profile[2]] : profile, plum.nape,
        { rings: [10, 6, 4][tier], steps: tier ? 1 : 3 })
      if (!tier) for (let i = -2; i <= 2; i++) {
        const z = i * .018, drop = plum.throat * (1 - .1 * Math.abs(i))
        s.loft([[.04, -.046 - drop, z, .001], [.08, -.043 - drop * .42, z, .011, .015],
          [.115, -.015, z * .7, .017, .012]], plum.nape, { rings: 5, steps: 1 })
      }
    })
    const bill = .4 - .242
    const base = bill - plum.bill
    const jaw = joint(head, 'Mandible', base, -.014)
    const beakTip = joint(head, 'Bill tip', bill, -.012 - plum.hook)
    part(ctx, head, 'Crown and cheeks', (s, tier) => {
      const profile = [[-.074, 0, 0, .022], [-.049, .009, 0, .058, .054],
        [-.012, .01, 0, .07, .065], [.025, .008, 0, .066, .059],
        [base + .014, 0, 0, .048, .041], [base + .03, -.007, 0, .026, .018]]
      s.loft(tier === 2 ? [profile[0], profile[2], profile[5]] : profile,
        plum.face, { rings: [14, 8, 4][tier], steps: tier ? 1 : 2 })
    })
    part(ctx, head, 'Eyes and upper bill', (s, tier) => {
      const profile = [[base, -.001, 0, .031, .033], [base + plum.bill * .35, .003, 0, .025, .023],
        [bill - .016, -.001, 0, .015, .013], [bill, -.012 - plum.hook, 0, .0015, .0015]]
      s.loft(tier === 2 ? [profile[0], profile[1], profile[3]] : profile,
        (_, top, _side, t) => mix(color(t < .31 ? plum.cere : 0x171622), color(0xb2bfca), .13 * Math.max(top, 0)),
        { rings: [9, 5, 3][tier], steps: tier ? 1 : 2 })
      if (tier === 2) return
      for (const side of sides) {
        s.oval([.028, .017, side * .057], [.016, .015, .009], plum.iris, 0, tier ? 4 : 8)
        if (tier) continue
        s.oval([.031, .017, side * .063], [.01, .011, .006], 0x090910, 0, 6)
        s.oval([.035, .022, side * .068], [.0028, .0028, .002], 0xf7fcff, 0, 4)
        s.oval([base + .029, .011, side * .022], [.008, .003, .003], 0x211b21, .1, 4)
      }
    }, true)
    part(ctx, jaw, 'Lower bill', (s, tier) => {
      s.loft([[0, 0, 0, .016, .03], [plum.bill * .44, -.006, 0, .009, .02],
        [plum.bill - .013, -.004, 0, .002]], 0x292732, { rings: tier ? 5 : 8, steps: tier ? 1 : 2 })
    }, true, 2)
    const wings = sides.map(side => wing(ctx, body, side, plum))
    const legs = sides.map(side => leg(ctx, body, side, plum))
    const steer = tail(ctx, body, plum)
    const perch = new Vector3(-.026 * Math.cos(.23) + .053 * Math.sin(.23) + .022,
      -.026 * Math.sin(.23) - .053 * Math.cos(.23) - .125, 0).multiplyScalar(plum.length)
    return {
      span: plum.span, length: plum.length, beakTip, perch,
      pose(p) {
        const pitch = .23 * (1 - p.level)
        body.rotation.z = pitch
        neck.rotation.set(0, -.28 * p.headYaw, .08 * (1 - p.level) - .22 * p.headPitch)
        head.rotation.set(0, -.72 * p.headYaw, -pitch - .08 * (1 - p.level) - .78 * p.headPitch, 'YZX')
        jaw.rotation.z = -.48 * p.beak
        for (const move of wings) move(p)
        steer(p)
        for (const move of legs) move(p, pitch)
      },
    }
  }
}
