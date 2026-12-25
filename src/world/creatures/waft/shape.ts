import { Bone, BufferGeometry, CatmullRomCurve3, Color, Float32BufferAttribute, MathUtils, Uint16BufferAttribute, Vector3 } from 'three/webgpu'
import { HEM_RADIUS, SIDES, SLEEVE_SCALE, sleeve, type WaftRig } from './rig'

export type Detail = 'near' | 'phone' | 'middle' | 'far'
const resolution = {
  near:   { shell: 72, rows: 29, inner: 32, arm: 14, along: 35, eye: 16, finger: 8 },
  phone:  { shell: 48, rows: 20, inner: 20, arm: 10, along: 22, eye: 10, finger: 6 },
  middle: { shell: 36, rows: 15, inner: 16, arm: 8, along: 16, eye: 8, finger: 5 },
  far:    { shell: 28, rows: 9, inner: 12, arm: 5, along: 9, eye: 6, finger: 3 },
}
const { PI, sin, cos, exp } = Math
const tau = PI * 2
const V = Vector3
const smooth = MathUtils.smoothstep

// A ring can change its point count at a socket or a lip. Join it in angle
// order so a sleeve shares the actual rim of the hole it grows from.
class Skin {
  positions: number[] = []
  colors: number[] = []
  uv: number[] = []
  ids: number[] = []
  weights: number[] = []
  indices: number[] = []
  rig: WaftRig
  constructor(rig: WaftRig) { this.rig = rig }
  point(p: Vector3, c: Color, light: number, film: number, a: Bone, b = a, share = 0) {
    this.positions.push(p.x, p.y, p.z)
    this.colors.push(c.r, c.g, c.b)
    this.uv.push(light, film)
    const bones = this.rig.skeleton.bones
    this.ids.push(bones.indexOf(a), bones.indexOf(b), 0, 0)
    this.weights.push(1 - share, share, 0, 0)
    return this.positions.length / 3 - 1
  }
  join(a: number[], b: number[], skip?: (i: number) => boolean) {
    let i = 0, j = 0
    while (i < a.length || j < b.length) {
      const l = (i + 1) * b.length, r = (j + 1) * a.length
      const x = a[i % a.length], y = b[j % b.length], next = a[(i + 1) % a.length]
      if (!skip?.(i)) {
        if (l <= r && x !== next) this.indices.push(x, next, y)
        if (l >= r && b.length > 1) this.indices.push(l === r ? next : x, b[(j + 1) % b.length], y)
      }
      if (l <= r) i++
      if (l >= r) j++
    }
  }
  finish() {
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(this.positions, 3))
    g.setAttribute('color', new Float32BufferAttribute(this.colors, 3))
    g.setAttribute('uv', new Float32BufferAttribute(this.uv, 2))
    g.setAttribute('skinIndex', new Uint16BufferAttribute(this.ids, 4))
    g.setAttribute('skinWeight', new Float32BufferAttribute(this.weights, 4))
    g.setIndex(this.indices)
    g.computeVertexNormals()
    return g
  }
}

function bodyPoint(skin: Skin, p: Vector3, color: Color, light: number, film = 1) {
  const { hem, face, pod, crown } = skin.rig
  const y = p.y
  if (y < .55) return skin.point(p, color, light, film, hem, face, smooth(y, .12, .44))
  if (y < 1.1) return skin.point(p, color, light, film, face, pod, smooth(y, .56, 1.04))
  return skin.point(p, color, light, film, pod, crown, smooth(y, 1.12, 1.53))
}

function ring(n: number, point: (a: number, i: number) => number) {
  return Array.from({ length: n }, (_, i) => point(tau * i / n, i))
}

const reed = new Color(0x3b6352), sage = new Color(0x85a776), wax = new Color(0xe9c882)
const shade = new Color(0x213d38), teal = new Color(0x286465)

// Angle with the fold relaxed, angle at the overlap, height above the
// surface and tint. Keep the return shallow enough to follow the rolled
// underside of the lip without folding back through it.
const overlap = [
  [0, 0, 0, 1], [.086, .092, .004, 1.025], [.142, .153, .011, 1.08],
  [.185, .17, .003, 1.03], [.234, .143, -.009, .82], [.335, .302, -.005, .96],
]

export function waftShape(rig: WaftRig, detail: Detail) {
  const d = resolution[detail]
  const skin = new Skin(rig), shell = new Skin(rig)
  // The underside rolls out from the luminous throat. The two sleeve sockets
  // share their edge vertices with this lining, under the lip of the bell.
  const n = d.inner, span = Math.max(1, Math.round(n / 14))
  const centres = [3 * n / 4, n / 4]
  const lines: number[][] = []
  for (const [r, y] of [[.145, .19], [.20, .155], [.318, .11], [.439, .061]]) {
    const line = ring(n, a => bodyPoint(shell, new V(r * sin(a), y, .913 * r * cos(a)), wax, 2.08, r < .2 ? .94 : .77))
    const j = lines.length
    if (j) shell.join(lines[j - 1], line, i => j >= 2 && centres.some(c => i >= c - span && i < c + span))
    lines.push(line)
  }
  // From the floor the driver sees the light through a shallow membrane.
  // Share its rim with the lining so a bow cannot open a hole to the sky.
  shell.join([bodyPoint(shell, new V(0, .212, 0), wax, 2.24, 1)], lines[0])
  // Both sleeves sit behind the lip. Draw them first on the same
  // transparent surface so the lining cannot show through the face.
  for (const [k, side] of SIDES.entries()) {
    const c = centres[k], lo = c - span, hi = c + span
    const opening = [...lines[1].slice(lo, hi + 1), lines[2][hi], ...lines[3].slice(lo, hi + 1).reverse(), lines[2][lo]]
    const { run, fingers } = rig.arms[k]
    const path = new CatmullRomCurve3(sleeve(side), false, 'catmullrom', .48)
    let last = opening
    for (let i = 1; i <= d.along; i++) {
      const t = i / d.along, along = t * 6.76, centre = path.getPoint(along / 8)
      const tangent = path.getTangent(along / 8)
      const root = 1 - smooth(t, .02, .31)
      const wrist = smooth(t, .76, 1)
      const width = new V(-side * tangent.y, side * tangent.x * (1 - root) * (1 - wrist), 0).normalize()
      centre.y -= .128 * root
      const radius = .149 - .082 * smooth(t, .09, .97) + .012 * sin(PI * t)
      // Spread the hand's retraction along the last joint. Otherwise
      // its palm doubles back over the end of the wrist when it rests.
      const joint = along - .5 * (1 - smooth(along, 4, 6))
      const index = Math.floor(joint)
      const aBone = index < 0 ? rig.hem : run[index], bBone = run[index + 1]
      const row = ring(d.arm, angle => {
        const a = angle - PI * .75
        const rib = exp(-38 * sin(a) ** 2)
        const flute = .5 + .5 * cos(6 * a + .75 * t)
        const p = centre.clone().addScaledVector(width, sin(a) * radius)
        const depth = radius * .285 + .011 * rib + .007 * flute + .035 * root
        p.z += .006 * wrist - side * cos(a) * MathUtils.lerp(depth, .032, wrist)
        const paint = reed.clone().lerp(sage, .34 + .28 * flute).lerp(wax, .86 * root + wrist * .69)
        // Keep the sleeve visible against copper caps, fading back into
        // the same gold as the palm before the end of the wrist.
        paint.lerp(teal, .65 * smooth(t, .27, .73) * (1 - wrist))
        const light = MathUtils.lerp((.51 + .27 * flute + 1.15 * root) * (1 - .21 * rib), .72, wrist)
        const film = MathUtils.lerp(.72 + .1 * rib + .04 * flute - .42 * root, .96, wrist)
        return shell.point(p, paint, light, film, aBone, bBone, smooth(joint, index, index + 1))
      })
      shell.join(last, row)
      last = row
    }
    // Continue the same skin and ring direction across the palm. A
    // separately capped sleeve left a sawtooth across the knuckles.
    for (const [drop, width, depth, gold] of [
      [0, .068, .033, .74], [.024, .072, .034, .86], [.046, .065, .027, .95], [.059, .044, .018, 1],
    ]) {
      const row = ring(d.arm, angle => {
        const a = angle - PI * .75
        const p = new V(side * (.485 + sin(a) * width), -1.19 * SLEEVE_SCALE - drop, .006 - side * cos(a) * depth)
        return shell.point(p, reed.clone().lerp(sage, .48).lerp(wax, gold), .72, .97, run[7])
      })
      shell.join(last, row)
      last = row
    }
    shell.join(last, [shell.point(new V(side * .485, -1.19 * SLEEVE_SCALE - .067, .006), wax, .7, .97, run[7])])
    for (const f of [-1, 0, 1]) {
      const finger = fingers[f + 1]
      for (const [j, [drop, radius]] of [[.027, .021], [.052, .023], [.088, .017], [.128, .021], [.15, .016], [.16, 0]].entries()) {
        const row = ring(radius ? d.finger : 1, a => {
          const p = new V(side * (.485 - .005 * drop / .16) + f * (.04 + drop * .038) + sin(a) * radius,
            (-1.19 - drop + .018 * Math.abs(f)) * SLEEVE_SCALE, .009 * sin(PI * drop / .16) + cos(a) * radius)
          return skin.point(p, wax, .67 + drop * .56, 1, run[7], finger, smooth(drop, .039, .114))
        })
        if (j) skin.join(row, last)
        last = row
      }
    }

    // Concentric rings form the lid, iris, pupil and a wet glint on the dome.
    const eye = rig.eyes[k]
    const rows = [
      [.15, -.023, 0x827653], [.141, .018, 0x46573d], [.127, .044, 0x152b26],
      [.107, .062, 0x344d3c], [.084, .071, 0x182e2a], [.061, .075, 0x061816],
    ]
    for (const [j, [r, z, paint]] of rows.entries()) {
      const row = ring(d.eye, a => {
        const focus = smooth(j, 2, 5)
        const p = new V(side * (.226 - .032 * focus) + cos(a) * r,
          .39 + sin(a) * r * (sin(a) < 0 ? .71 : .82) - .017 * focus, .345 + z)
        return skin.point(p, new Color(paint), .02, .24, eye)
      })
      if (j) skin.join(last, row)
      last = row
    }
    // Close the pupil around an offset round reflection. Its soft edge
    // belongs to the dome itself and narrows with the eyelid in a blink.
    const centre = new V(side * .194 - .02, .39, .424)
    for (const [radius, paint, light] of [[.022, 0x061112, .02], [.012, 0xffedce, 1.42], [0, 0xfff6df, 1.65]]) {
      const row = ring(radius ? Math.min(10, d.eye) : 1, a => {
        const p = new V(radius * cos(a), radius * sin(a), 0).add(centre)
        p.z -= (p.x - side * .194) ** 2 + ((p.y - .373) / .82) ** 2
        return skin.point(p, new Color(paint), light, .24, eye)
      })
      skin.join(last, row)
      last = row
    }
  }

  let last = lines[3]

  // One sheet from hem to crown. The heart is the light transmitted by
  // this skin, so it can never leave an inner silhouette in the lantern.
  const profile = new CatmullRomCurve3([
    [.439, .061], [.612, -.012], [.766, -.047], [.803, .036], [.635, .29], [.555, .58],
    [.505, .82], [.445, 1.06], [.31, 1.3], [.145, 1.4], [.216, 1.5], [.172, 1.52],
  ].map(([r, y]) => new V(r, y, 0)), false, 'catmullrom', .42)
  // Keep a row on the widest part of the roll even in the far mesh.
  // It is the part that meets the other gardener.
  const rim = .25, hemRow = Math.round(d.rows * rim)
  for (let j = 1; j <= d.rows; j++) {
    const t = j <= hemRow ? rim * j / hemRow : MathUtils.lerp(rim, 1, (j - hemRow) / (d.rows - hemRow))
    const section = profile.getPoint(t)
    const lip = 1 - smooth(t, .22, .44), top = smooth(t, .78, 1)
    const tangent = profile.getTangent(t)
    // Unroll before spreading the columns back out across the cheek.
    // Doing both at once drags a thin crease up to the eye.
    const gather = smooth(t, 0, .115) * (1 - smooth(t, .34, .55))
    const roll = smooth(t, .055, .156) * (1 - smooth(t, .24, .336))
    const quarter = d.shell / 4
    const row = ring(d.shell, (angle, column) => {
      const i = column % quarter
      const u = (i - 5) / (quarter - 5)
      const [flat, folded, depth, tint] = overlap[i] ?? [
        MathUtils.lerp(.335, PI / 2, u), MathUtils.lerp(.302, PI / 2, u), 0, 1,
      ]
      const turn = Math.floor(column / quarter) * PI / 2 + MathUtils.lerp(flat, folded, roll)
      const a = MathUtils.lerp(angle, turn, gather)
      const rib = .5 + .5 * cos(7 * a + .36 * sin(3 * a + t * 4) - .52 * t)
      const fold = rib ** 2
      // Four long waves carry the folds round the skirt together. Holding
      // their phase through the roll keeps the inside away from the outside.
      const wave = cos(4 * a + .26) + .35 * sin(2 * a - .1)
      const lobe = lip * smooth(t, 0, .18) * wave
      const r = depth * roll * tangent.y + section.x * (1 + (.026 + top * .031) * (1 - .85 * lip) * (rib * 2 - 1)
        + .021 * sin(3 * a - 4 * t) + .046 * lobe)
      const front = smooth(cos(a), .18, .62)
      const hood = front * exp(-(((t - .43) / .15) ** 2))
      const y = section.y - depth * roll * tangent.x + .087 * lobe + .035 * top * (rib - .4) + hood * .065
      // A shallow hollow hugs the eyes. Above them the skin rounds forward
      // into the brow, leaving both upper lids clear when the bell bows.
      const cheek = smooth(cos(a), -.09, .76) * smooth(y, .085, .28) * (1 - smooth(y, .435, .95))
      const p = new V(sin(a) * MathUtils.lerp(r, .493, cheek) - .058 * t * t,
        y, cos(a) * MathUtils.lerp(r * .913, .369, cheek))
      // Ease the two front lobes apart over the same continuous lining.
      // Level the roll under the eyes, leaving the side contact arcs alone.
      const edge = Math.abs(sin(a))
      const part = exp(-((edge / .16) ** 2))
      const drape = smooth(cos(a), .24, .55) * smooth(t, 0, .16) * (1 - smooth(t, .26, .4))
      p.y += drape * (.044 * smooth(edge, .13, .79) - .016 * part - .087 * wave)
      p.z -= .055 * drape * part
      // The rest of the bell can lean, but the two touching arcs need
      // the same radius and height at every mesh resolution.
      const side = smooth(Math.abs(sin(a)), .9, 1) * (1 - smooth(Math.abs(t - rim), .037, .095))
      const arc = HEM_RADIUS - 9 * (t - rim) ** 2
      p.x = MathUtils.lerp(p.x, sin(a) * arc, side)
      const warmth = 1 - smooth(y, .36, 1.07)
      const heart = front * exp(-(((y - .33) / .295) ** 2))
      const tissue = sage.clone().lerp(reed, .35 + .6 * fold).lerp(wax, .59 * lip + .22 * heart)
        .lerp(shade, .72 * (1 - warmth))
      tissue.multiplyScalar(.85 + .08 * cos(a * 11 - t * 9) + .07 * sin(a * 4 + t * 8))
      const light = .012 + .64 * lip + warmth * (.68 + .58 * heart + 1.19 * (1 - fold))
      const edgeTint = MathUtils.lerp(1, tint, roll)
      const v = bodyPoint(shell, p, tissue.multiplyScalar(edgeTint), light * edgeTint, .74 + .16 * fold + .07 * top + .075 * lip)
      const swing = smooth(t, 0, .17) * (1 - smooth(t, .28, .4)) * (1 - .85 * cheek)
      if (swing > 0) {
        const sector = MathUtils.euclideanModulo((4 * a + .26 - PI) / tau, 4)
        const i = Math.floor(sector), share = smooth(sector - i, 0, 1)
        for (let h = 0; h < 2; h++) {
          const at = v * 4 + h
          shell.weights[at] *= 1 - swing
          shell.ids[at + 2] = rig.skeleton.bones.indexOf(rig.petals[(i + h) % 4].joint)
          shell.weights[at + 2] = swing * (h ? share : 1 - share)
        }
      }
      return v
    })
    shell.join(last, row)
    last = row
  }
  const throat = ring(d.shell, a => bodyPoint(shell, new V(.117 * sin(a) - .053,
    1.355, .107 * cos(a)), reed, .025, .94))
  shell.join(last, throat)
  shell.join(throat, [bodyPoint(shell, new V(-.053, 1.30, 0), shade, .012)])
  return { inner: skin.finish(), mantle: shell.finish() }
}
