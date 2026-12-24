import { color, joint, mix } from '../../worldFauna/sculpt'
import type { Coat } from '../../worldFauna/sculpt'
import type { Group } from 'three/webgpu'
import type { BirdPose } from './types'
import { part, type Plumage } from './plumage'

const leading = .157
const stations = [0, .25, .55, .795]

export function wing(ctx: Coat, body: Group, side: number, plum: Plumage) {
  const reach = plum.span / (2 * plum.length) - .068
  const span = reach * side
  const arm = joint(body, 'Shoulder', leading, .045, side * .068)
  const elbow = joint(arm, 'Elbow', 0, 0, .25 * span)
  const wrist = joint(elbow, 'Wrist', 0, 0, .30 * span)
  const feathers = [arm, elbow, wrist].map((pivot, segment) => {
    const name = ['Scapulars', 'Secondaries', 'Primaries'][segment]
    const start = stations[segment], end = stations[segment + 1]
    const [front, back] = plum.outline[segment]
    const [nextFront, nextBack] = plum.outline[segment + 1]
    return part(ctx, pivot, name, (s, tier) => {
      // Elliptic cross sections close both sides of the aerofoil. The
      // leading edges overlap the next joint, as do the flight feathers.
      const hand = segment === 2
      const rows = tier === 2 ? (segment === 0 ? 1 : 2) : tier === 1 ? 3 : 6
      const sections = []
      for (let i = 0; i <= rows; i++) {
        const f = i / rows
        const at = start - .034 + f * (end - start + (hand ? .034 : .071))
        const arch = 4 * f * (1 - f)
        const a = front + (nextFront - front) * f + .013 * arch
        const b = back + (nextBack - back) * f - .018 * arch
        const height = (.048 - .043 * at) * (hand && i === rows ? .34 : 1)
        sections.push([(a + b) / 2 - leading, .009 * arch, span * (at - start), height, (a - b) / 2])
      }
      const axis: [number, number, number] = [-side, 0, 0]
      s.loft(sections, (p, top, edge) => {
        const at = start + p.z / span
        const tint = plum.wing(at, (.5 + .5 * edge * side), top)
        return tint.multiplyScalar(.92 + .08 * Math.cos(at * 68))
      }, { axis, rings: [12, 7, 4][tier], steps: 1, grain: 1.1 })

      if (!hand) {
        if (tier !== 0) return
        // Scallop the trailing edge with overlapping, individually arched vanes.
        const count = segment ? 8 : 5
        for (let i = 0; i < count; i++) {
          const f = (i + .5) / count, at = start + (end - start) * f
          const z = (at - start) * span
          const w = reach * (end - start) / count * .77
          const x = back + (nextBack - back) * f - leading - .048
          const curl = .009 * Math.cos(i * 1.6)
          s.loft([
            [x, curl, z - side * .022, .002, .005],
            [x + .026, curl + .003, z - side * .018, .005, w],
            [x + .112, .009, z, .012, w * 1.1],
            [x + .21, .01, z + side * .009, .013, w * .55],
          ], (_, top, edge, f) => plum.vane(at, top, 1 - f).multiplyScalar(1 - .32 * Math.abs(edge)),
          { rings: 6, steps: 1 })
        }
        return
      }

      const tips = tier === 2 ? (plum.fingers ? [plum.tips[0], plum.tips[2], plum.tips[4]] : [plum.tips[0]])
        : plum.tips
      for (let i = 0; i < tips.length; i++) {
        const [x, z, up] = tips[i]
        const f = (i + .5) / tips.length
        const base = nextFront * (1 - f) + nextBack * f
        const width = (nextFront - nextBack) / tips.length * (plum.fingers ? .8 : 1.18)
        const profile = tier === 2 ? [0, 1] : tier === 1 ? [0, .5, .95, 1] : [0, .3, .58, .8, .955, 1]
        s.loft(profile.map(u => {
          const fan = u * u
          const chord = base + (x - base) * fan + .012 * Math.sin(Math.PI * u)
          const r = tier === 2 ? (u ? .26 : .88) : u === 1 ? .075 : 1 - (plum.fingers ? .65 : .34) * fan
          return [chord - leading, up * fan + .006 * f, (.695 + (z - .695) * u - start) * span,
            .009 * (1 - .88 * u), width * r]
        }), (_, top, edge, u) => plum.vane(.695 + u * (z - .695), top, u)
          .multiplyScalar((1.05 - .29 * Math.abs(edge)) * (1 - f * .12)),
        { axis, rings: [7, 5, 3][tier], steps: 1 })
      }
    })
  })

  return (p: BirdPose) => {
    const open = p.spread * (1 - p.tuck)
    const fold = 1 - open, m = p.flex * open
    const stroke = p.flap * open
    const back = fold * 1.48 + m * .48
    const forward = fold * 1.54 + m * .62
    const sweep = fold * 1.565 + m * .89
    arm.rotation.set(-side * (p.dihedral * open + stroke * .83), -side * back, 0, 'XYZ')
    elbow.rotation.set(side * stroke * .13, side * (forward + back), 0, 'YXZ')
    wrist.rotation.set(side * stroke * .29, -side * (forward + sweep), 0, 'YXZ')
    for (const sheet of feathers) {
      sheet.rotation.z = 1.27 * fold
      sheet.scale.x = 1 - fold * (.67 + .08 * p.tuck) - .16 * m
    }
  }
}

export function tail(ctx: Coat, body: Group, plum: Plumage) {
  const fan = joint(body, 'Tail fan', -.19, .016)
  part(ctx, fan, 'Tail feathers', (s, tier) => {
    const rows = tier === 2 ? 2 : tier === 1 ? 5 : 10
    const profile = []
    for (let i = 0; i <= rows; i++) {
      const u = i / rows * 2 - 1
      const outer = Math.abs(u)
      const end = -.406 + plum.wedge * outer + .023 * u * u
      const base = .055 - .16 * outer
      profile.push([(base + end) * .5, -.025 + .029 * u * u, u * plum.fan, .019 - .015 * outer, (base - end) * .5])
    }
    s.loft(profile, plum.tail, { rings: [12, 7, 4][tier], axis: [-1, 0, 0], steps: 1 })
    if (tier) return
    for (let i = -5; i <= 5; i++) {
      const u = i / 5, w = plum.fan * .128
      const end = -.41 + plum.wedge * Math.abs(u) + .02 * u * u
      const z = plum.fan * u, y = -.025 + .029 * u * u
      s.loft([[end, y, z, .001, .004], [end + .032, y, z * .96, .007, w],
        [end + .17, y * .65, z * .62, .012, w], [.014, 0, z * .13, .01, w * .35]],
      (v, top, edge, t) => mix(plum.tail(v, top, edge, t), color(0x140f20), .22 * Math.abs(edge)),
      { rings: 6, steps: 1 })
    }
  })
  return (p: BirdPose) => {
    fan.scale.z = .43 + .57 * p.tail
    fan.rotation.set(-p.tailTwist, 0, p.tailPitch, 'ZXY')
  }
}
