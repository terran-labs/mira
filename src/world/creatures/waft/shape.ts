import { Bone, BufferGeometry, CatmullRomCurve3, Color, Float32BufferAttribute, MathUtils, Uint16BufferAttribute, Vector3 } from 'three/webgpu'
import { CROWN_HEIGHT, EYE_DEPTH, EYE_HEIGHT, FINGER_REACH, HEM_RADIUS, SIDES, SLEEVE_SCALE, sleeve, type WaftRig } from './rig'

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
  if (y < 1.1) return skin.point(p, color, light, film, face, pod, smooth(y, .55, .78))
  return skin.point(p, color, light, film, pod, crown, smooth(y, 1.12, 1.53))
}

function ring(n: number, point: (a: number, i: number) => number) {
  return Array.from({ length: n }, (_, i) => point(tau * i / n, i))
}

const reed = new Color(0x3b6352), sage = new Color(0x85a776), wax = new Color(0xe9c882)
const shade = new Color(0x213d38), lichen = new Color(0x91a18f)

const lining = sage.clone().lerp(wax, .62)

export function waftShape(rig: WaftRig, detail: Detail) {
  const d = resolution[detail]
  const skin = new Skin(rig), shell = new Skin(rig)
  // Carry the pad's full width nearly to the end, then round over
  // the last two centimetres. The extra arc disappears at distance.
  const fingerRows = [[.13, .021], [.26, .023], [.55, .018], [.86, .023]]
  if (detail !== 'far') fingerRows.push([.935, .020])
  fingerRows.push([.975, .013], [1, 0])
  // The underside rolls out from the luminous throat. The two sleeve sockets
  // share their edge vertices with this lining, under the lip of the bell.
  const n = d.inner, span = Math.max(1, Math.round(n / 14))
  const centres = [3 * n / 4, n / 4]
  const lines: number[][] = []
  for (const [r, y] of [[.145, .104], [.20, .093], [.318, .074], [.439, .061]]) {
    const paint = wax.clone().lerp(lining, smooth(r, .08, .44))
    const line = ring(n, a => bodyPoint(shell, new V(r * sin(a), y, .913 * r * cos(a)), paint, r < .2 ? -.76 : 0, .94))
    const j = lines.length
    if (j) shell.join(lines[j - 1], line, i => j >= 2 && centres.some(c => i >= c - span && i < c + span))
    lines.push(line)
  }
  // From the floor the driver sees the light through a shallow membrane.
  // Share its rim with the lining so a bow cannot open a hole to the sky.
  shell.join([bodyPoint(shell, new V(0, .11, 0), wax, -1)], lines[0])
  const sleeveStart = shell.indices.length
  for (const [k, side] of SIDES.entries()) {
    const c = centres[k], lo = c - span, hi = c + span
    const opening = [...lines[1].slice(lo, hi + 1), lines[2][hi], ...lines[3].slice(lo, hi + 1).reverse(), lines[2][lo]]
    // Round the shared edge into an oval. Keep the inner point of the
    // sleeve on the inner edge of the socket, even on the coarse rings.
    const phase = -PI / 2 - span * tau / opening.length
    opening.forEach((v, i) => {
      const a = phase + tau * i / opening.length
      shell.positions[3 * v] = side * (.316 + .139 * sin(a))
      shell.positions[3 * v + 1] = .077 - .018 * sin(a)
      shell.positions[3 * v + 2] = -side * .114 * cos(a)
    })
    const { run, fingers } = rig.arms[k]
    const path = new CatmullRomCurve3(sleeve(side), false, 'catmullrom', .48)
    let last = opening
    for (let i = 1; i <= d.along; i++) {
      const t = i / d.along, along = t * 6.76, centre = path.getPoint(along / 8)
      const tangent = path.getTangent(along / 8)
      const root = 1 - smooth(t, .105, .32)
      const collar = 1 - smooth(t, 0, .23)
      const wrist = smooth(t, .76, 1)
      const width = new V(-side * tangent.y, side * tangent.x * (1 - root) * (1 - wrist), 0).normalize()
      centre.y = MathUtils.lerp(.077 - .78 * t, centre.y, smooth(t, .06, .34))
      const shoulder = exp(-(((t - .27) / .155) ** 2))
      const radius = .149 - .082 * smooth(t, .09, .97) + .012 * sin(PI * t) + .022 * shoulder
      // Spread the hand's retraction along the last joint. Otherwise
      // its palm doubles back over the end of the wrist when it rests.
      const joint = along - .5 * (1 - smooth(along, 4, 6)) - .5 * collar
      const index = Math.floor(joint)
      const aBone = index < 0 ? rig.hem : run[index], bBone = run[index + 1]
      const row = ring(d.arm, angle => {
        const a = angle + MathUtils.lerp(-PI * .75, phase, collar)
        const rib = exp(-38 * sin(a) ** 2)
        const flute = .5 + .5 * cos(6 * a + .75 * t)
        const p = centre.clone().addScaledVector(width, sin(a) * radius)
        const depth = radius * .285 + .011 * rib + .007 * flute + .035 * root + .012 * shoulder
        p.z += .006 * wrist - side * cos(a) * MathUtils.lerp(depth, .032, wrist)
        // Hold the root against the lining. Roll inwards before
        // letting the shoulder carry the rest of the sleeve away.
        const neck = smooth(t, 0, .1)
        p.x = MathUtils.lerp(p.x, side * (.316 + (.139 - .035 * neck) * sin(a)), collar)
        p.y -= .018 * sin(a) * collar
        p.z = MathUtils.lerp(p.z, -side * (.114 - .04 * neck) * cos(a), collar)
        const paint = reed.clone().lerp(lichen, .48 + .26 * flute).lerp(lining, root).lerp(wax, wrist * .69)
        const film = MathUtils.lerp(.72 + .1 * rib + .04 * flute, .94, root + wrist)
        return shell.point(p, paint, 0, film, aBone, bBone, smooth(joint, index, index + 1))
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
        return shell.point(p, reed.clone().lerp(sage, .48).lerp(wax, gold), 0, .97, run[7])
      })
      shell.join(last, row)
      last = row
    }
    shell.join(last, [shell.point(new V(side * .485, -1.19 * SLEEVE_SCALE - .067, .006), wax, 0, .97, run[7])])
    for (const f of [-1, 0, 1]) {
      const finger = fingers[f + 1]
      // Arch the finger between the knuckle and the pad. The last point
      // on the middle finger is also the target the chain places on the cap.
      for (const [j, [t, radius]] of fingerRows.entries()) {
        const drop = FINGER_REACH * t
        const row = ring(radius ? d.finger : 1, a => {
          const p = new V(side * (.485 - .005 * t) + f * (.04 + drop * .038) + sin(a) * radius,
            (-1.19 - drop + .018 * Math.abs(f)) * SLEEVE_SCALE, .016 * sin(PI * t) + cos(a) * radius)
          return skin.point(p, wax, .14 * smooth(t, .33, .86), .55, run[7], finger, smooth(drop, .039, .114))
        })
        if (j) skin.join(row, last)
        last = row
      }
    }

    // Grow the lid out of the cheek, roll its upper edge over the iris
    // and tuck the lower edge under it. Both close with the eye.
    const eye = rig.eyes[k]
    const rows = [
      [.161, -.046, 0x3b6352], [.15, .018, 0x577455], [.133, .046, 0x85915d],
      [.12, .043, 0x345747], [.105, .056, 0x203d35], [.082, .065, 0x102220], [.061, .069, 0x061816],
    ]
    for (const [j, [r, z, paint]] of rows.entries()) {
      const row = ring(d.eye, a => {
        const focus = smooth(j, 3, 6)
        const lid = Math.max(0, sin(a)) ** 2 * (j === 2 ? 1 : j === 3 ? .6 : 0)
        const p = new V(side * (.226 - .032 * focus) + cos(a) * r,
          EYE_HEIGHT + sin(a) * r * (sin(a) < 0 ? .71 : .82) - .017 * focus - .009 * lid,
          EYE_DEPTH + z + .015 * lid)
        return skin.point(p, new Color(paint), 0, .82, eye)
      })
      if (j) skin.join(last, row)
      last = row
    }
    // Close the pupil around an offset round reflection. Its soft edge
    // belongs to the dome itself and narrows with the eyelid in a blink.
    const centre = new V(side * .194 - .02, EYE_HEIGHT, EYE_DEPTH + .073)
    for (const [radius, paint, light] of [[.022, 0x061112, 0], [.012, 0xffedce, .47], [0, 0xfff6df, .52]]) {
      const row = ring(radius ? Math.min(10, d.eye) : 1, a => {
        const p = new V(radius * cos(a), radius * sin(a), 0).add(centre)
        p.z -= (p.x - side * .194) ** 2 + ((p.y - EYE_HEIGHT + .017) / .82) ** 2
        return skin.point(p, new Color(paint), light, light ? .38 : .82, eye)
      })
      skin.join(last, row)
      last = row
    }
  }

  // This translucent mesh writes no depth. Paint the lining behind the
  // sleeves, then the outside over them, all in the same draw. Otherwise
  // the inner ring cuts a straight window across each moving shoulder.
  const sleeves = shell.indices.splice(sleeveStart)
  let last = lines[3]

  // One sheet from hem to crown. The heart is the light transmitted by
  // this skin, so it can never leave an inner silhouette in the lantern.
  const profile = new CatmullRomCurve3([
    [.439, .061], [.612, -.012], [.766, -.047], [.803, .036], [.635, .29], [.555, .58],
    [.505, .82], [.445, 1.06], [.31, 1.3], [.145, 1.4], [.216, 1.5], [.172, CROWN_HEIGHT],
  ].map(([r, y]) => new V(r, y, 0)), false, 'catmullrom', .42)
  // Keep a row on the widest part of the roll even in the far mesh.
  const rim = .25, hemRow = Math.round(d.rows * rim)
  const sideScale = HEM_RADIUS / profile.getPoint(rim).x
  for (let j = 1; j <= d.rows; j++) {
    const t = j <= hemRow ? rim * j / hemRow : MathUtils.lerp(rim, 1, (j - hemRow) / (d.rows - hemRow))
    const section = profile.getPoint(t)
    const lip = 1 - smooth(t, .22, .44), top = smooth(t, .78, 1)
    // Each column runs straight around the roll. Reversing the order
    // at a petal overlap left back-facing slivers inside the bell.
    const roll = smooth(t, 0, .16) * lip
    const row = ring(d.shell, a => {
      const front = smooth(cos(a), .25, .69)
      const pleat = 1 - front
      const rib = .5 + .5 * cos(7 * a + .36 * sin(3 * a + t * 4) - .52 * t)
      const fold = rib ** 2
      // Four long waves carry the folds round the skirt together. Holding
      // their phase through the roll keeps the inside away from the outside.
      const wave = cos(4 * a + .26) + .35 * sin(2 * a - .1)
      const lobe = roll * wave * pleat
      const ribDepth = (.026 + top * .031) * (1 - .85 * lip) * (rib * 2 - 1)
      const r = section.x * (1 + .046 * lobe
        + (ribDepth + .021 * sin(3 * a - 4 * t)) * (1 - front * (1 - top)) * smooth(t, 0, .18))
      const trim = front * smooth(t, 0, .23) * (1 - smooth(t, .27, .47))
      const y = section.y + .081 * lobe + .035 * top * (rib - .4) + .062 * trim
      // The eye sockets follow the upper bell. The surface runs in
      // one curve from beneath them to the rolled edge.
      const cheek = smooth(cos(a), -.09, .76) * smooth(y, .27, .765) * (1 - smooth(y, .935, 1.2))
      const p = new V(sin(a) * MathUtils.lerp(r, .493, cheek) - .058 * t * t * (1 - cheek),
        y, cos(a) * MathUtils.lerp(r * .913 - .135 * trim, .369, cheek))
      // Let the sides follow the same curve as the rest of the lip.
      const side = sin(a) ** 4 * smooth(t, 0, .16) * (1 - smooth(t, .27, .46))
      p.x = MathUtils.lerp(p.x, sin(a) * section.x * sideScale, side)
      const warmth = 1 - smooth(y, .36, 1.07)
      const tissue = sage.clone().lerp(reed, .27 + .65 * fold).lerp(wax, .48 * lip)
        .lerp(shade, .72 * (1 - warmth))
      tissue.multiplyScalar(.85 + .08 * cos(a * 11 - t * 9) + .07 * sin(a * 4 + t * 8))
      const outer = smooth(t, .08, .29)
      tissue.lerp(lining, 1 - outer)
      // Interpolate distance along the petal, so the shader can keep
      // a narrow luminous rim even on the coarsest mesh.
      const v = bodyPoint(shell, p, tissue, t, MathUtils.lerp(.94, .76 + .16 * fold + .055 * top + .075 * lip, outer))
      const swing = smooth(t, 0, .17) * (1 - smooth(t, .28, .4)) * pleat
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
    if (j === Math.round(.18 * d.rows)) shell.indices.push(...sleeves)
    last = row
  }
  const throat = ring(d.shell, a => bodyPoint(shell, new V(.117 * sin(a) - .053,
    1.355, .107 * cos(a)), reed, 1, .94))
  shell.join(last, throat)
  shell.join(throat, [bodyPoint(shell, new V(-.053, 1.30, 0), shade, 1)])
  return { inner: skin.finish(), mantle: shell.finish() }
}
