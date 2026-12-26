import { color, joint, mix, smooth } from '../../worldFauna/sculpt'
import type { Coat } from '../../worldFauna/sculpt'
import type { Group } from 'three/webgpu'
import type { BirdPose } from './types'
import { part, type Plumage } from './plumage'

/** How far a wing sheet runs past its joint under its neighbour, in stations along the wing, near and middle levels. */
const WING_LAP = .05
/** The length of the rounded lobe that ends a sheet at a joint (less than the lap, so full chords overlap), and its chord there. */
const WING_LOBE = .03, WING_LOBE_CHORD = .45
const stations = [0, .25, .55]

export function wing(ctx: Coat, body: Group, side: number, plum: Plumage) {
  // Fold about this bird's leading edge at the elbow. A common hinge
  // fell in front of the raven's narrower wing and pulled the joint apart.
  const leading = plum.outline[1][0]
  const reach = plum.span / (2 * plum.length) - .068
  const span = reach * side
  const arm = joint(body, 'Shoulder', leading, .045, side * .068)
  const elbow = joint(arm, 'Elbow', 0, 0, .25 * span)
  const wrist = joint(elbow, 'Wrist', 0, 0, .30 * span)
  const feathers = [arm, elbow, wrist].map((pivot, segment) => {
    const name = ['Scapulars', 'Secondaries', 'Primaries'][segment]
    const start = stations[segment]
    const hand = segment === 2
    const end = hand ? plum.split : stations[segment + 1]
    const [front, back] = plum.outline[segment]
    const [nextFront, nextBack] = plum.outline[segment + 1]
    const bow = segment === 1 ? .053 : hand ? .018 : .019
    const trailing = (u: number) => back + (nextBack - back) * u - 4 * u * (1 - u) * bow

    return part(ctx, pivot, name, (s, tier) => {
      const axis: [number, number, number] = [-side, 0, 0]
      const farHand = hand && tier === 2 && plum.tips.length > 0
      // Keep the fan about one pixel deep edge on at a 50 px span.
      // The close view resolves the thinner individual vanes.
      const fanDepth = tier && hand && plum.tips.length ? plum.span / (2 * plum.length * 50) : 0
      // The far level's inner sheets are one span each: that pays for the folded wing there (`foldedWings`).
      const rows = tier === 2 ? (hand ? 3 : 1) : tier === 1 ? (segment ? 4 : 3) : (segment ? 6 : 4)
      const sections = []
      const centers: number[] = []
      // Where two sheets meet, at the elbow and the wrist, each ends in a rounded lobe that lies
      // under its neighbour's full chord, so a half-open wing reads as one wing. Square ends showed
      // as steps there. The lobe is the sheet's last span drawn short: no rows are added. Below a
      // pixel at the far level, where the ends stay as they were.
      const lobed = tier < 2
      const lobeIn = lobed && segment > 0, lobeOut = lobed && !hand
      const from = start - (lobeIn ? WING_LAP : .036)
      const to = (farHand ? 1 : end) + (hand ? 0 : lobeOut ? WING_LAP : .036)
      const first = from + (lobeIn ? WING_LOBE : 0), last = to - (lobeOut ? WING_LOBE : 0)
      const inner = rows - (lobeIn ? 1 : 0) - (lobeOut ? 1 : 0)
      const knots: number[] = []
      if (lobeIn) knots.push(from)
      for (let i = 0; i <= inner; i++) knots.push(first + (last - first) * i / inner)
      if (lobeOut) knots.push(to)
      for (let i = 0; i <= rows; i++) {
        const at = knots[i]
        const f = (at - from) / (to - from)
        const arch = 4 * f * (1 - f)
        const lobe = (lobeIn && i === 0) || (lobeOut && i === rows)
        const u = Math.min(1, Math.max(0, (at - start) / (end - start)))
        let a = front + (nextFront - front) * u
        let b = trailing(u)
        if (hand && !plum.tips.length) {
          // The falcon's leading edge arcs back to a single point.
          a += .061 * arch
          b -= .061 * arch
        } else if (hand) {
          a += .018 * arch
          b -= .023 * arch
        }
        if (farHand && i === rows) {
          a = plum.tips[1][0]
          b = plum.tips[plum.tips.length - 2][0]
        }
        const h = Math.max(.042 - .035 * at, fanDepth) * (hand && i === rows && !fanDepth ? .25 : lobe ? .4 : 1)
        centers.push((a + b) * .5 - leading)
        sections.push([0, 0, span * (at - start), h, (a - b) * (lobe ? .5 * WING_LOBE_CHORD : .5)])
      }

      // Work in parallel chord planes. Sculpt samples the surface point before
      // storing the vertex and computing normals. Shift its centre here so
      // sweeping the leading edge never twists a cross section past its neighbour.
      s.loft(sections, (p, top, edge, along) => {
        const chord = .5 + .5 * edge * side
        p.x += centers[Math.round(along * rows)]
        if (tier === 2 && !hand && along === 1 - segment) {
          // Without the overlapping flight feathers at this distance the
          // trailing edges pull apart as the elbow bends. Carry each under
          // the next sheet, leaving the leading edge on its original line.
          p.z += (segment ? -side : side) * .21 * (leading - plum.outline[1][1]) * chord
        }
        p.y += .014 * Math.sin(Math.PI * chord) * (1 - along * .55)
        if (farHand && along === 1) {
          // One shallow notch replaces separate fingers below a pixel.
          p.z -= span * .012 * Math.abs(top)
          p.y += .03
        }
        const at = start + p.z / span
        return plum.wing(at, chord, top).multiplyScalar(.91 + .09 * Math.cos(at * 68))
      }, { axis, rings: tier === 2 ? 4 : tier ? 6 : hand ? 10 : 12, steps: 1, grain: 1.1 })

      if (!hand) {
        if (tier) return
        // The inner flight feathers overlap the rear half of the coverts.
        const count = segment ? 7 : 4
        for (let i = 0; i < count; i++) {
          const f = (i + .5) / count, at = start + (end - start) * f
          const z = (at - start) * span, width = reach * (end - start) / count * .72
          const x = trailing(f) - leading
          const depth = front + (nextFront - front) * f - trailing(f)
          const h = .042 - .035 * at
          s.loft([
            [x - .018, -.002, z - side * .012, .001, width * .4],
            [x, 0, z - side * .01, .007, width],
            [x + depth * .14, .004, z, h * .86, width],
            [x + depth * .28, .009, z, h * 1.03, width * .84],
            [x + depth * .47, .01, z + side * .012, h * .81, width * .51],
          ], (_, top, edge, u) => plum.vane(at, top, 1 - u).multiplyScalar(1 - .38 * Math.abs(edge)),
          { rings: 4, steps: 1 })
        }
        return
      }
      if (tier === 2) return
      const tips = plum.tips
      for (let i = 0; i < tips.length; i++) {
        const [x, z, up] = tips[i]
        const f = (i + .5) / tips.length
        const base = nextFront * (1 - f) + nextBack * f
        const width = (nextFront - nextBack) / tips.length * .83
        const root = end - .135
        const profile = tier ? [0, .55, .94, 1] : [0, .33, .55, .8, .95, 1]
        s.loft(profile.map(u => {
          const r = u === 1 ? .12 : 1 - .66 * u * u
          // Seen edge on, the curved vane needs depth almost to the tip.
          // A long linear taper broke into dots on the fastest strokes.
          const depth = u === 1 ? .001 : Math.max(.014 - .002 * u, fanDepth)
          return [0, up * u * u + .004, (root + (z - root) * u - start) * span, depth, width * r]
        }), (p, top, edge, along) => {
          const u = profile[Math.round(along * (profile.length - 1))]
          p.x += base - leading + (x - base) * u * u + .012 * Math.sin(Math.PI * u)
          return plum.vane(root + u * (z - root), top, u).multiplyScalar(1 - .32 * Math.abs(edge))
        }, { axis, rings: tier ? 5 : 6, steps: 1 })
      }
    })
  })

  return (p: BirdPose) => {
    const open = p.spread * (1 - p.tuck)
    const fold = 1 - open, m = p.flex * open
    const stroke = p.flap * open
    // Fold the elbow aft, return the wrist to the front of the chest,
    // then lay the primaries back along the spine. The two hands overlap.
    const back = fold * 1.49 + m * .52
    const forward = fold * 1.53 + m * .6
    const sweep = fold * 1.78 + m * .93
    const rest = fold * (1 - p.level)
    // Draw the whole chain into the breast as the folded wing takes over.
    // Shrinking each sheet about its own joint left the hand in midair.
    const inset = 1 - .996 * smooth(fold, FOLD_SHEETS_FROM, FOLD_SHEETS_GONE)
    arm.position.set(leading * inset, (.045 + .024 * fold) * inset, side * .068 * inset)
    arm.scale.setScalar(inset)
    wrist.position.z = span * (.30 - .092 * fold)
    arm.rotation.set(-side * (p.dihedral * open + stroke * .83), -side * back, 0, 'XYZ')
    elbow.rotation.set(side * stroke * .13, side * (forward + back), 0, 'YXZ')
    wrist.rotation.set(side * (stroke * .29 - .47 * rest), -side * (forward + sweep), 0, 'YXZ')
    for (let i = 0; i < feathers.length; i++) {
      const sheet = feathers[i]
      sheet.rotation.z = fold * 1.48
      sheet.scale.x = 1 - fold * (.62 + p.tuck * .11) - .16 * m
      // Slide the inner primaries over one another as their roots rotate.
      sheet.scale.z = i === 2 ? open + fold * (1.29 / reach) : i === 1 ? 1 - .30 * fold : 1
    }
  }
}

/** How far shut a wing is (0 open, 1 folded) when its open sheets begin to shrink and when they are gone. */
const FOLD_SHEETS_FROM = .6, FOLD_SHEETS_GONE = .97
/** The same measure for the folded wing: where it starts to grow out of the flank and where it is whole. */
const FOLD_FORM_FROM = .5, FOLD_FORM_WHOLE = .92
const PERCHED_TAIL = .69

/**
 * Both wings as a bird carries them shut: one smooth closed form a side, lying on the flank from
 * the shoulder to past the rump, deep where the coverts and secondaries lie and running out to
 * the primaries' tips over the base of the tail. Outer colours only, from the wing's own plumage.
 *
 * One part for the two sides, so the bird gains a single bone. It is scaled about the middle of
 * the trunk: nothing while the wing is open, growing out through the flank as the open sheets
 * shrink (`wing`), whole when they are gone. In a stoop it lies flatter and further back, so the
 * bird is one teardrop.
 */
export function foldedWings(ctx: Coat, body: Group, plum: Plumage) {
  // The primaries reach nearly to the tail's tip on a falcon and a little short of it on the broad wings.
  const tip = Math.min(-.4, (plum.neck - .595) * (plum.tips.length ? .84 : .88))
  // The tail lifts relative to the upright trunk. Aim the closed primaries at
  // its upper surface, allowing for the different rump positions of the four birds.
  const rump = plum.train + plum.neck - .595
  const overlap = rump - tip
  const carry = Math.atan2(.03 + overlap * Math.sin(PERCHED_TAIL), overlap * Math.cos(PERCHED_TAIL) - rump)
    - Math.atan2(.044, -tip)
  const anchor = part(ctx, body, 'Folded wings', (s, tier) => {
    for (const side of [-1, 1]) {
      // [x, y, z, half height, half thickness]: shoulder, coverts, secondaries, then the primaries' bundle.
      const all = [
        [.134, .039, .067, .029, .013], [.081, .03, .083, .051, .019], [0, .024, .089, .063, .021],
        [-.1, .022, .081, .059, .02], [-.2, .02, .063, .051, .018], [-.3, .023, .045, .04, .012],
        [(tip - .3) / 2, .027 + side * .002, .018, .029, .009], [tip, .044 + side * .001, .01, .003, .002],
      ]
      const pick = tier === 2 ? [0, 3, 7] : tier === 1 ? [0, 2, 4, 5, 7] : [0, 1, 2, 3, 4, 5, 6, 7]
      const sections = pick.map(i => [all[i][0], all[i][1], side * all[i][2], all[i][3], all[i][4]])
      // A loft has open ends: close the shoulder on a point tucked against the body where it shows.
      if (tier < 2) sections.unshift([.151, .039, side * .052, .006, .004])
      // The section leans in at the top to lie on the curve of the back.
      s.loft(sections, (_p, top, _edge, along) => {
        const station = .08 + .9 * along
        // The upper edge is the wing's leading edge, the coverts; the lower its flight feathers.
        return plum.wing(station, .5 - .45 * top, 1).multiplyScalar(.9 + .1 * Math.cos(along * 40 + top * 3))
      }, { axis: [0, side * .3, 1], rings: tier === 2 ? 3 : tier ? 4 : 7, steps: tier ? 1 : 2, grain: 1.1 })
    }
  })
  return (p: BirdPose) => {
    const fold = 1 - p.spread * (1 - p.tuck)
    const whole = Math.max(.001, smooth(fold, FOLD_FORM_FROM, FOLD_FORM_WHOLE))
    anchor.scale.set(whole, whole * (1 - .22 * p.tuck), whole * (1 - .08 * p.tuck))
    anchor.position.x = -.035 * p.tuck * whole
    anchor.rotation.z = -carry * (1 - p.level)
  }
}

export function tail(ctx: Coat, body: Group, plum: Plumage) {
  const fan = joint(body, 'Tail fan', plum.train + plum.neck - .595, .015)
  part(ctx, fan, 'Tail feathers', (s, tier) => {
    const length = plum.train, width = plum.fan
    // A thick, narrow rump opens into a fan. The longer the central pair
    // projects beyond the outer feathers, the deeper the wedge.
    const edge = -length + plum.wedge
    const profile = [
      [-length, .003, 0, .003, width * .095],
      [-length + plum.wedge * .48, .003, 0, .006, width * .55],
      [edge, .005, 0, .009, width],
      [edge * .84, .006, 0, .014, width * .94],
      [edge * .43, .006, 0, .021, width * .68],
      [0, .008, 0, .031, .07],
      [.051, .009, 0, .015, .034],
    ]
    s.loft(tier === 2 ? [profile[0], profile[2], profile[4], profile[5]] : profile,
      plum.tail, { rings: [10, 6, 4][tier], steps: 1 })
    if (tier === 2) return
    const n = tier ? 2 : 5
    for (let i = -n; i <= n; i++) {
      const f = i / n, u = Math.abs(f)
      const end = -length + plum.wedge * u
      const z = width * f, w = width * .68 / n
      const rows = [
        [end, .004, z, .002, w * .4],
        [end + .023, .005, z * .96, .009, w],
        [end * .7, .007, z * .81, .018, w * .92],
        [end * .38, .008, z * .57, .022, w * .77],
        [.027, 0, z * .22, .021, w * .43],
      ]
      s.loft(tier ? [rows[0], rows[2], rows[4]] : rows,
        (v, top, edge, t) => mix(plum.tail(v, top, edge, t), color(0x140f20), .37 * Math.abs(edge)),
        { rings: tier ? 4 : 6, steps: 1 })
    }
  })
  return (p: BirdPose) => {
    fan.scale.z = .35 + .65 * p.tail * (1 - p.tuck)
    fan.rotation.set(-p.tailTwist, 0, p.tailPitch - PERCHED_TAIL * (1 - p.level), 'ZXY')
  }
}
