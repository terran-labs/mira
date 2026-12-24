/**
 * A plain smooth bird, sized and coloured per species, that meets the `BirdModel` contract.
 *
 * It stands in until each species' own sculpt lands (golden eagle, red-tailed hawk, peregrine,
 * raven), and is what the flight tests fly: body, head and bill, a fan tail, legs, and wings of
 * three hinged sheets that spread flat, draw back at the wrist, tuck for a dive and fold on a perch.
 */
import * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import type { BirdBuilder, BirdModel, BirdPose } from './types'

export interface StandInLook {
  span: number
  length: number
  /** Wing chord at the root as a share of body length. */
  chord: number
  /** How pointed the hand is: 0 broad and fingered, 1 a falcon's sickle. */
  point: number
  above: THREE.ColorRepresentation
  below: THREE.ColorRepresentation
  head: THREE.ColorRepresentation
  tail: THREE.ColorRepresentation
  bill: THREE.ColorRepresentation
}

export function standInBird(look: StandInLook): BirdBuilder {
  return (ctx: Coat, root: THREE.Group): BirdModel => {
    const L = look.length, half = look.span / 2
    const above = color(look.above), below = color(look.below), headShade = color(look.head), tailShade = color(look.tail)
    const body = joint(root, 'Bird body')
    const trunk = new Sculpt(ctx, body, 'Bird trunk')
    trunk.loft([
      [-.30 * L, .0, 0, .020 * L, .030 * L],
      [-.16 * L, .0, 0, .075 * L, .085 * L],
      [.02 * L, .0, 0, .105 * L, .110 * L],
      [.18 * L, .012 * L, 0, .085 * L, .085 * L],
      [.27 * L, .03 * L, 0, .052 * L, .052 * L],
    ], (_p, top) => mix(below, above, smooth(top, -.25, .35)), { rings: 12, steps: 2, grain: 2 })
    trunk.finish()

    const neck = joint(body, 'Bird neck', .25 * L, .03 * L, 0)
    const head = joint(neck, 'Bird head', .07 * L, .02 * L, 0)
    const skull = new Sculpt(ctx, head, 'Bird head')
    skull.loft([
      [-.07 * L, -.012 * L, 0, .05 * L, .05 * L],
      [.0, .0, 0, .058 * L, .054 * L],
      [.06 * L, -.004 * L, 0, .040 * L, .036 * L],
      [.09 * L, -.012 * L, 0, .018 * L, .016 * L],
    ], headShade, { rings: 10, steps: 2, grain: 2 })
    skull.finish()
    const wet = new Sculpt(ctx, head, 'Bird bill and eyes', true)
    wet.loft([
      [.075 * L, -.008 * L, 0, .020 * L, .016 * L],
      [.125 * L, -.016 * L, 0, .012 * L, .009 * L],
      [.155 * L, -.036 * L, 0, .002 * L, .002 * L],
    ], look.bill, { rings: 7, steps: 1 })
    for (const s of sides) wet.oval([.035 * L, .014 * L, s * .046 * L], [.012 * L, .012 * L, .008 * L], 0x1a1208, 0, 6)
    wet.finish()
    const beakTip = joint(head, 'Bird beak tip', .155 * L, -.036 * L, 0)

    const tail = joint(body, 'Bird tail', -.27 * L, .0, 0)
    const fan = new Sculpt(ctx, tail, 'Bird tail fan')
    fan.loft([
      [.02 * L, 0, 0, .006 * L, .035 * L],
      [-.12 * L, 0, 0, .005 * L, .075 * L],
      [-.25 * L, 0, 0, .003 * L, .105 * L],
    ], (_p, top) => mix(below, tailShade, smooth(top, -.2, .2)), { rings: 8, steps: 1 })
    fan.finish()

    // Three sheets a side, each lofted along the span: section "height" is the chord, "width" the thickness.
    const c0 = look.chord * L, t0 = .014 * L
    const l1 = half * .26, l2 = half * .34, l3 = half * .40
    const tip = c0 * (.5 - .32 * look.point)
    const wings = sides.map(s => {
      const inner = joint(body, `Bird wing inner ${s}`, .06 * L, .045 * L, s * .07 * L)
      const middle = joint(inner, `Bird wing middle ${s}`, 0, 0, s * l1)
      const outer = joint(middle, `Bird wing outer ${s}`, 0, 0, s * l2)
      const paint = (_p: THREE.Vector3, _top: number, flank: number) => mix(below, above, smooth(flank * s, -.3, .3))
      const sheet = (parent: THREE.Group, name: string, rows: number[][]) => {
        const sc = new Sculpt(ctx, parent, name)
        sc.loft(rows, paint, { rings: 8, steps: 1 })
        sc.finish()
      }
      // Each sheet overlaps the next by a little so a hinge never opens a gap.
      sheet(inner, 'Bird wing inner', [[-.25 * c0, 0, -s * .02 * L, c0 * .50, t0], [-.22 * c0, 0, s * l1 * .5, c0 * .52, t0], [-.2 * c0, 0, s * l1 * 1.06, c0 * .5, t0 * .9]])
      sheet(middle, 'Bird wing middle', [[-.2 * c0, 0, -s * l2 * .05, c0 * .5, t0 * .9], [-.2 * c0, 0, s * l2 * .5, c0 * .47, t0 * .8], [-.18 * c0, 0, s * l2 * 1.05, c0 * .43, t0 * .7]])
      sheet(outer, 'Bird wing outer', [[-.18 * c0, 0, -s * l3 * .05, c0 * .43, t0 * .7], [-.2 * c0 - look.point * .1 * c0, 0, s * l3 * .55, (c0 * .43 + tip) / 2, t0 * .5], [-.26 * c0 - look.point * .3 * c0, 0, s * l3, tip * .45, t0 * .25]])
      return { s, inner, middle, outer }
    })

    const legs = sides.map(s => {
      const leg = joint(body, `Bird leg ${s}`, -.06 * L, -.07 * L, s * .05 * L)
      const sc = new Sculpt(ctx, leg, 'Bird leg')
      sc.tube([[0, 0, 0, .022 * L], [.01 * L, -.09 * L, 0, .012 * L], [.0, -.17 * L, 0, .009 * L]], look.bill, 6, 1)
      sc.tube([[-.03 * L, -.17 * L, 0, .008 * L], [.055 * L, -.172 * L, 0, .007 * L]], look.bill, 5, 1)
      sc.finish()
      return leg
    })
    const perch = new THREE.Vector3(-.06 * L, -.07 * L - .178 * L, 0)
    // Upright on a perch the body tips back about its hips, so the feet stay where they grip.
    const stance = .95

    return {
      span: look.span, length: look.length, perch, beakTip,
      pose(p: BirdPose, t: number) {
        const spread = Math.min(1, Math.max(0, p.spread)) * (1 - .8 * p.tuck)
        const fold = 1 - spread
        body.rotation.z = (1 - p.level) * stance
        // Tip back about the hip joint, not the centre: shift so the leg root stays put.
        const hx = -.06 * L, hy = -.07 * L, a = body.rotation.z
        body.position.set(hx - (hx * Math.cos(a) - hy * Math.sin(a)), hy - (hx * Math.sin(a) + hy * Math.cos(a)), 0)
        neck.rotation.z = -(1 - p.level) * .55 + Math.sin(t * .7) * .02
        head.rotation.set(0, -p.headYaw, -p.headPitch - (1 - p.level) * .3)
        tail.rotation.set(p.tailTwist, 0, -p.tailPitch)
        tail.scale.set(1, 1, .42 + .58 * p.tail)
        const lift = p.dihedral + p.flap * .62
        for (const w of wings) {
          const s = w.s
          w.inner.rotation.set(-s * lift * spread, -s * 1.15 * fold, 0)
          w.middle.rotation.set(-s * p.flap * .18 * spread, s * (2.25 * fold + .28 * p.flex * spread), 0)
          w.outer.rotation.set(-s * (p.flap * .3 - .12 * p.dihedral) * spread, -s * (2.5 * fold + .62 * p.flex * spread), 0)
        }
        for (const leg of legs) {
          leg.visible = p.legs > .08
          // The legs hang plumb whatever the body does, and swing back under the tail in flight.
          leg.rotation.z = -body.rotation.z - (1 - p.legs) * 1.3 + Math.sin(p.stride + (leg === legs[0] ? 0 : Math.PI)) * .35 * p.legs * (p.stride ? 1 : 0)
        }
      },
    }
  }
}

export const standInEagle = standInBird({ span: 2.1, length: .85, chord: .40, point: 0, above: 0x3a2a1c, below: 0x2a1e14, head: 0x9a7438, tail: 0x33261a, bill: 0xd9b23a })
export const standInHawk = standInBird({ span: 1.25, length: .52, chord: .42, point: .15, above: 0x5a4030, below: 0xd9c8a8, head: 0x60452f, tail: 0xa8492a, bill: 0xd6b042 })
export const standInFalcon = standInBird({ span: 1.05, length: .42, chord: .34, point: 1, above: 0x40495a, below: 0xd8d2c4, head: 0x1f232c, tail: 0x3a4250, bill: 0xd9b23a })
export const standInRaven = standInBird({ span: 1.2, length: .62, chord: .38, point: .3, above: 0x0e0f16, below: 0x0a0a0e, head: 0x0c0d13, tail: 0x0d0e15, bill: 0x15151a })
