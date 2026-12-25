import * as T from 'three/webgpu'
import { color, joint, mix, Sculpt, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import { fixed, grip, restOf, strand, type Shares } from '../../worldFauna/skin'
import type { Tier } from './parts'
import type { SkimmerBuilder, SkimmerPose } from './types'

const { sin, cos, PI, abs, sqrt } = Math
const V = T.Vector3
const shale = color(0x203847), lagoon = color(0x38787a), salt = color(0xffebcb)
const rust = color(0xc45232), apricot = color(0xffbc70), pupil = color(0x100e20)
const span = 2.02, half = span / 2, shoulder = .18, rays = 7, step = (half - shoulder) / rays

function wing(root: T.Group, body: T.Group, side: number) {
  const joints: T.Group[] = []
  const links = Array.from({ length: rays }, (_, i) => {
    const bone = joint(joints[i - 1] ?? body, 'Pectoral fin ' + i, 0, 0, side * (i ? step : shoulder))
    joints.push(bone)
    return { bone, at: new V(0, 0, side * (shoulder + i * step)), way: new V(0, 0, side), soft: step * .72 }
  })
  const hold = strand(root, body, links)
  // Lay the broad root down first. The thin outer span follows the sand.
  const rest = [-.31, -.23, -.14, -.069, -.029, -.011, .005]
  return {
    hold, joints,
    pose(p: SkimmerPose) {
      let previous = 0
      for (let i = 0; i < rays; i++) {
        const r = i / (rays - 1)
        const wave = (.18 + .52 * r) * sin(p.ripple - 4.8 * r)
        const angle = (.066 + p.amplitude * wave) * (1 - p.settle) + rest[i] * p.settle
        // A slope relative to the breast. Apply only its change at each joint.
        joints[i].rotation.x = -side * (angle - previous)
        previous = angle
      }
    },
  }
}

function mantle(ctx: Coat, root: T.Group, body: T.Group, fins: ReturnType<typeof wing>[]) {
  const bones = [body, ...fins[0].joints, ...fins[1].joints]
  const build = (tier: Tier) => {
    const rows = tier === 2 ? 8 : tier ? 17 : ctx.mobile ? 24 : 34
    const chords = tier === 2 ? 4 : tier ? 8 : ctx.mobile ? 11 : 14
    const ring = 2 * chords
    const xyz: number[] = [], rgb: number[] = [], uv: number[] = [], faces: number[] = []
    const slots: number[] = [], weights: number[] = []
    const shares: Shares = new Map(), point = new V()
    const starts: number[] = []
    // Each cross section runs from the leading edge over the back and
    // returns under the belly. The shoulder is part of the same surface.
    for (let i = -rows; i <= rows; i++) {
      const s = i / rows, z = half * s * (1.18 - .18 * s * s)
      const width = abs(z), reach = Math.max(0, (width - shoulder) / (half - shoulder))
      const tip = abs(i) === rows
      const flare = sqrt(Math.max(0, 1 - reach * reach))
      const cheek = 1 - smooth(width, .105, .25)
      const leading = .282 + .074 * cheek - .406 * reach ** 1.4 - .12 * (1 - flare)
      const rear = -.35 - .194 * (1 - smooth(width, 0, .20)) + .07 * sin(PI * reach) + .106 * (1 - flare)
      const thin = smooth(width, .08, .29)
      const deep = .069 * (1 - smooth(width, .05, .27)) + (.031 - .028 * reach) * flare
      const hold = fins[i < 0 ? 0 : 1].hold
      // Every point on this section has the same spanwise weights.
      shares.clear()
      hold.weigh(point.set(0, body.position.y, z), 1, shares)
      starts.push(xyz.length / 3)
      for (let j = 0; j < (tip ? 1 : ring); j++) {
        const a = PI * j / chords, t = .5 - .5 * cos(a)
        const x = leading + (rear - leading) * t
        const edge = thin * smooth(t, .68, .96)
        const camber = thin * (.017 * sin(PI * t) - .012 * t * t) * flare
        const y = camber + deep * sin(a) * (1 + .29 * cos(a)) * (1 - .86 * edge)
        const sweep = .5 + .5 * cos(15 * reach + 4 * t + 1.3 * sin(7 * t))
        const stripe = mix(shale, lagoon, .34 + .53 * sweep)
        const underside = mix(salt, apricot, .08 + .19 * sweep)
        const shade = mix(underside, stripe, smooth(sin(a), -.45, .22))
        const spot = Math.hypot((reach - .55) * 1.6, t - .4)
        if (j < chords) shade.lerp(salt, .78 * (1 - smooth(abs(spot - .135), .012, .064)))
        const hem = Math.max(edge, thin * (1 - smooth(t, 0, .075)), smooth(reach, .78, 1))
        shade.lerp(mix(rust, apricot, .18 + .66 * edge + .14 * sweep), hem)
        xyz.push(x, y, z)
        rgb.push(shade.r * 1.34, shade.g * 1.34, shade.b * 1.34)
        uv.push(s + 1, j / ring)
        grip(shares, bones, slots, weights)
      }
    }
    const at = (i: number, j: number) => starts[i] + (i && i < 2 * rows ? j % ring : 0)
    for (let i = 0; i < 2 * rows; i++) {
      const fromCentre = abs(i + .5 - rows)
      const slot = !tier && fromCentre > .31 * rows && fromCentre < .84 * rows && Math.floor(fromCentre) % 2 === 0
      for (let j = 0; j < ring; j++) {
        const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j), d = at(i + 1, j + 1)
        // The amber rim lets daylight between its ribs. Join the two
        // surfaces around each opening, leaving the outer edge intact.
        if (slot && j === chords + 1) continue
        if (slot && j === chords - 2) {
          const top = [a, b, d, c]
          const bottom = [at(i, j + 4), at(i, j + 3), at(i + 1, j + 3), at(i + 1, j + 4)]
          for (let k = 0; k < 4; k++) {
            const next = (k + 1) % 4
            faces.push(top[k], top[next], bottom[k], bottom[k], top[next], bottom[next])
          }
        } else {
          if (a !== b) faces.push(a, b, c)
          if (c !== d) faces.push(c, b, d)
        }
      }
    }
    const mesh = new T.BufferGeometry()
    mesh.setAttribute('position', new T.Float32BufferAttribute(xyz, 3))
    mesh.setAttribute('color', new T.Float32BufferAttribute(rgb, 3))
    mesh.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
    mesh.setAttribute('skinIndex', new T.Uint16BufferAttribute(slots, 4))
    mesh.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4))
    mesh.setIndex(faces)
    mesh.computeVertexNormals()
    return mesh
  }
  if (ctx.batch) ctx.batch.add(body, false, [build(0), build(1), build(2)],
    { root, frame: restOf(body, root), bones, rests: bones.map(b => restOf(b, root)) })
  else body.add(new T.Mesh(build(0), ctx.palette.fur))
}

function streamers(ctx: Coat, root: T.Group, body: T.Group) {
  const base = joint(body, 'Tail', -.418)
  const middle = joint(base, 'Tail sweep', -.17)
  const end = joint(middle, 'Tail paddle', -.194)
  const hold = strand(root, body, [base, middle, end].map((bone, i) => ({
    bone, at: new V([-.418, -.588, -.782][i], 0, 0), way: new V(-1, 0, 0), soft: .093,
  })))
  const tail = new Sculpt(ctx, body, 'Soft paddle', false, hold)
  tail.loft([[-1.005, 0, 0, .003, .011], [-.968, 0, 0, .012, .054],
    [-.91, 0, 0, .016, .061], [-.838, .002, 0, .012, .025], [-.724, .002, 0, .014, .019],
    [-.591, 0, 0, .022, .034], [-.485, 0, 0, .032, .059], [-.401, 0, 0, .046, .095]],
  (_, top, _side, t) => mix(apricot, mix(shale, lagoon, .54 + .4 * top), smooth(t, .06, .52)),
  { rings: 10, nearRings: 12 })
  tail.finish(true)
  return (p: SkimmerPose) => {
    const sweep = p.amplitude * (1 - p.settle)
    base.rotation.set(0, .11 * sweep * sin(p.ripple - 1.1), .22 * p.settle)
    middle.rotation.set(0, .17 * sweep * sin(p.ripple - 1.9), -.07 * p.settle)
    end.rotation.set(0, .22 * sweep * sin(p.ripple - 2.7), -.12 * p.settle)
  }
}

function face(ctx: Coat, root: T.Group, body: T.Group, side: number) {
  const lobe = joint(body, 'Cephalic fin', .287, -.016, side * .11)
  const lip = new Sculpt(ctx, body, 'Curled cheek', false, strand(root, body, [
    { bone: lobe, at: new V(.302, 0, 0), way: new V(1, 0, 0), soft: .055 },
  ]))
  lip.loft([[.235, -.012, side * .102, .038, .045], [.322, -.023, side * .121, .036, .049],
    [.381, -.032, side * .124, .03, .041], [.418, -.023, side * .111, .024, .033],
    [.439, -.003, side * .088, .013, .021], [.437, .009, side * .077, .005, .009]],
  (_, top, flank, t) => mix(mix(apricot, rust, .42 + top * .33 + side * flank * .22), lagoon, 1 - smooth(t, .04, .58)),
  { rings: 8, nearRings: 10 })
  lip.finish(true)

  // A shallow socket facing up and out of the leading edge. The dark eye
  // recedes under the mantle when the animal closes its lids.
  const socket = joint(body, 'Brow', .296, .033, side * .161)
  socket.rotation.set(0, -side * .86, .76, 'YXZ')
  const eye = joint(socket, 'Gaze')
  const lens = new Sculpt(ctx, eye, 'Amber iris', true, fixed(root, eye))
  lens.loft([[0, 0, -.035, .004], [0, .001, -.021, .021, .025],
    [0, .001, .012, .025, .027], [0, 0, .035, .005]],
  (p, top) => mix(pupil, rust, .52 * (1 - smooth(p.x, .009, .021)) + .12 * Math.max(0, -top)),
  { axis: [-1, 0, 0], rings: 9, nearRings: 12, steps: 3 })
  lens.oval([.024, .008, -.004 * side], [.004, .005, .005], 0xfff9db, 0, 5, 'only')
  lens.finish(true)
  return {
    eye,
    pose(p: SkimmerPose) {
      lobe.rotation.set(0, side * .22 * p.settle, .075 * (1 - p.settle) * p.amplitude * sin(p.ripple + .36))
      eye.position.set(-.038 * p.blink, 0, .012 * p.look)
      eye.scale.y = 1 - .87 * p.blink
    },
  }
}

export const dustSkimmer: SkimmerBuilder = (ctx, root) => {
  const body = joint(root, 'Dust skimmer', 0, .108)
  const fins = sides.map(side => wing(root, body, side))
  mantle(ctx, root, body, fins)
  const tail = streamers(ctx, root, body)
  const cheeks = sides.map(side => face(ctx, root, body, side))
  const mouth = new Sculpt(ctx, body, 'Smile', false, fixed(root, body))
  mouth.loft([[.353, -.003, -.083, .002], [.355, -.011, -.047, .005],
    [.354, -.014, 0, .005], [.355, -.011, .047, .005], [.353, -.003, .083, .002]],
  shale, { axis: [-1, 0, 0], rings: 5, near: true })
  mouth.finish(true)
  return {
    span, length: 1.444, eyes: cheeks.map(c => c.eye),
    pose(p) {
      body.rotation.x = p.bank * (1 - p.settle)
      tail(p)
      for (const fin of fins) fin.pose(p)
      for (const cheek of cheeks) cheek.pose(p)
    },
  }
}
