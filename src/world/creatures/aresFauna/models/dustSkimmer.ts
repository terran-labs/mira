import * as T from 'three/webgpu'
import { Fn, If, abs as magnitude, attribute, cos as cosine, fwidth, materialColor, max, mix as blend,
  sin as sine, smoothstep, uv, vec3, vec4 } from 'three/tsl'
import { color, joint, mix, Sculpt, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import { fixed, grip, restOf, strand, type Shares } from '../../worldFauna/skin'
import { surfaces, type Tier } from './parts'
import type { SliceStep } from '../../../../core/sliced'
import type { SkimmerModel, SkimmerPose } from './types'

const { sin, cos, PI, abs, sqrt } = Math
const V = T.Vector3
const shale = color(0x203847), lagoon = color(0x38787a), salt = color(0xffebcb)
const rust = color(0xc45232), apricot = color(0xffbc70), pupil = color(0x100e20)
const span = 2.02, half = span / 2, shoulder = .18, rays = 7, step = (half - shoulder) / rays

/** The orange hem follows the resting wing, even when its sparse phone mesh banks.
 * Negative V marks the wing alone on the shared, prewarmed Ares coat. */
export const aresColour = Fn(() => {
  const result = vec4(materialColor.rgb, 1).toVar()
  const st = uv(), pixel = fwidth(st.y).mul(.5).toVar()
  If(st.y.lessThan(-1.5), () => {
    const width = magnitude(st.x.sub(1)).mul(half)
    const reach = width.sub(shoulder).div(half - shoulder).clamp(0, 1).toVar()
    const t = st.y.add(3).toVar()
    const thin = smoothstep(.08, .29, width)
    const rear = thin.mul(smoothstep(.68, .96, t))
    const blur = max(.03, pixel)
    const front = thin.mul(smoothstep(blur.negate().add(.04), blur.add(.04), t).oneMinus())
    const hem = max(max(rear, front), smoothstep(.78, 1, reach))
    const sweep = cosine(reach.mul(15).add(t.mul(4)).add(sine(t.mul(7)).mul(1.3))).mul(.5).add(.5)
    const dye = blend(vec3(rust.r, rust.g, rust.b), vec3(apricot.r, apricot.g, apricot.b),
      rear.mul(.66).add(sweep.mul(.14)).add(.18))
    const base = max(attribute('color', 'vec3'), vec3(.001))
    result.mulAssign(vec4(dye.mul(1.34).div(base).sub(1).mul(hem).add(1), 1))
  })
  return result
})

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

function* mantle(ctx: Coat, root: T.Group, body: T.Group, fins: ReturnType<typeof wing>[]) {
  const bones = [body, ...fins[0].joints, ...fins[1].joints]
  const build = (tier: Tier) => {
    const rows = tier === 2 ? 8 : tier ? 17 : ctx.mobile ? 24 : 34
    const chords = tier === 2 ? 4 : tier ? 8 : ctx.mobile ? 11 : 14
    const ring = 2 * chords
    const xyz: number[] = [], rgb: number[] = [], uv: number[] = [], faces: number[] = []
    const slots: number[] = [], weights: number[] = []
    const shares: Shares = new Map(), point = new V()
    const grid: number[][] = []
    // Keep a continuous tangent through the last few millimetres of the tip.
    function across(i: number) {
      const s = i / rows
      return half * (s * (1.18 - .18 * s * s) + .64 * (Math.sign(s) - s) * smooth(abs(s), .82, 1))
    }

    // Sections run from the leading edge over the back and return under
    // the belly. Both skins and the markings share this same curved foil.
    function section(z: number) {
      const width = abs(z), reach = Math.max(0, (width - shoulder) / (half - shoulder))
      const flare = sqrt(Math.max(0, 1 - reach * reach))
      const cheek = 1 - smooth(width, .105, .25)
      const leading = .282 + .074 * cheek - .406 * reach ** 1.4 - .12 * (1 - flare)
      const rear = -.35 - .194 * (1 - smooth(width, 0, .20)) + .07 * sin(PI * reach) + .106 * (1 - flare)
      const thin = smooth(width, .08, .29)
      const deep = .069 * (1 - smooth(width, .05, .27)) + (.031 - .028 * reach) * flare
      shares.clear()
      fins[z < 0 ? 0 : 1].hold.weigh(point.set(0, body.position.y, z), 1, shares)
      return { z, reach, flare, leading, rear, thin, deep }
    }

    function vertex(row: ReturnType<typeof section>, a: number, pale = 0) {
      const { z, reach, flare, leading, rear, thin, deep } = row
      const t = .5 - .5 * cos(a)
      const x = leading + (rear - leading) * t
      const edge = thin * smooth(t, .68, .96)
      const camber = thin * (.017 * sin(PI * t) - .012 * t * t) * flare
      const y = camber + deep * sin(a) * (1 + .29 * cos(a)) * (1 - .86 * edge)
      const sweep = .5 + .5 * cos(15 * reach + 4 * t + 1.3 * sin(7 * t))
      const stripe = mix(shale, lagoon, .34 + .53 * sweep)
      const underside = mix(salt, apricot, .08 + .19 * sweep)
      const shade = mix(underside, stripe, smooth(sin(a), -.45, .22))
      if (tier === 2 && a < PI) pale = .32 * (1 - smooth(Math.hypot(abs(z) - .62, x + .083), .05, .14))
      shade.lerp(salt, pale)
      const index = xyz.length / 3
      xyz.push(x, y, z)
      rgb.push(shade.r * 1.34, shade.g * 1.34, shade.b * 1.34)
      // Both surfaces carry the same chord fraction, with no wrap at the leading edge.
      uv.push(z / half + 1, t - 3)
      grip(shares, bones, slots, weights)
      return index
    }

    // Leave one patch in each upper wing for the round marking. A colour
    // sampled on the coarse grid alone fills its centre at middle distance.
    const inner = Math.floor(.445 * rows), outer = Math.ceil(.67 * rows)
    const front = Math.floor(.15 * chords), back = Math.ceil(.71 * chords)
    const patch = (i: number, j: number) => tier !== 2 && abs(i) > inner && abs(i) < outer && j > front && j < back
    for (let i = -rows; i <= rows; i++) {
      const row = section(across(i)), indices: number[] = []
      for (let j = 0; j < (abs(i) === rows ? 1 : ring); j++) {
        indices.push(patch(i, j) ? -1 : vertex(row, PI * j / chords))
      }
      grid.push(indices)
    }
    const at = (i: number, j: number) => grid[i][j % grid[i].length]
    if (tier !== 2) for (const side of sides) {
      const lo = rows + (side < 0 ? -outer : inner), hi = rows + (side < 0 ? -inner : outer)
      let rim: number[] = []
      for (let j = front; j < back; j++) rim.push(at(lo, j))
      for (let i = lo; i < hi; i++) rim.push(at(i, back))
      for (let j = back; j > front; j--) rim.push(at(hi, j))
      for (let i = hi; i > lo; i--) rim.push(at(i, front))
      const cx = -.083, cz = side * .62
      function mark(x: number, z: number, pale: number) {
        const row = section(z)
        const t = (x - row.leading) / (row.rear - row.leading)
        return vertex(row, Math.acos(1 - 2 * t), pale)
      }
      // Project the rim onto concentric circles in metres. Each ring
      // replaces faces in the wing and follows its spanwise weights.
      for (const [radius, pale] of [[.084, 0], [.061, .76], [.037, .03]]) {
        const inside = rim.map(k => {
          const x = xyz[k * 3] - cx, z = xyz[k * 3 + 2] - cz
          const scale = radius / Math.hypot(x, z)
          return mark(cx + x * scale, cz + z * scale, pale)
        })
        for (let j = 0; j < rim.length; j++) {
          const k = (j + 1) % rim.length
          faces.push(rim[j], rim[k], inside[j], inside[j], rim[k], inside[k])
        }
        rim = inside
      }
      const centre = mark(cx, cz, 0)
      for (let j = 0; j < rim.length; j++) faces.push(rim[j], rim[(j + 1) % rim.length], centre)
    }
    for (let i = 0; i < 2 * rows; i++) {
      const fromCentre = abs(i + .5 - rows)
      for (let j = 0; j < ring; j++) {
        if (patch(fromCentre, j + .5)) continue
        const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j), d = at(i + 1, j + 1)
        if (a !== b) faces.push(a, b, c)
        if (c !== d) faces.push(c, b, d)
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
  if (ctx.batch) ctx.batch.add(body, false, yield* surfaces(ctx, build),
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

export function* dustSkimmer(ctx: Coat, root: T.Group): Generator<SliceStep, SkimmerModel> {
  const body = joint(root, 'Dust skimmer', 0, .108)
  const fins = sides.map(side => wing(root, body, side))
  yield* mantle(ctx, root, body, fins)
  const tail = streamers(ctx, root, body)
  yield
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
