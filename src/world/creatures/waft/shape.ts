import { Bone, BufferGeometry, CatmullRomCurve3, Color, Float32BufferAttribute, MathUtils, Uint16BufferAttribute, Vector3 } from 'three/webgpu'
import { SIDES, SLEEVE_SCALE, sleeve, type WaftRig } from './rig'

export type Detail = 'near' | 'phone' | 'middle' | 'far'
export type Bell = 'husk' | 'petals'
const resolution = {
  near:   { shell: 56, rows: 29, inner: 32, arm: 14, along: 35, eye: 16, finger: 8 },
  phone:  { shell: 32, rows: 20, inner: 20, arm: 10, along: 22, eye: 10, finger: 6 },
  middle: { shell: 24, rows: 15, inner: 16, arm: 8, along: 16, eye: 8, finger: 5 },
  far:    { shell: 14, rows: 9, inner: 12, arm: 5, along: 9, eye: 6, finger: 3 },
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
const shade = new Color(0x213d38)

export function waftShape(rig: WaftRig, detail: Detail, bell: Bell) {
  const d = resolution[detail]
  const skin = new Skin(rig), shell = new Skin(rig)
  const petals = bell === 'petals'
  // The underside rolls out from the open throat. The two sleeve sockets
  // share their edge vertices with this lining, under the lip of the bell.
  const n = d.inner, span = Math.max(1, Math.round(n / 14))
  const centres = [3 * n / 4, n / 4]
  const lines: number[][] = []
  for (const [r, y] of [[.145, .19], [.20, .155], [.318, .11], [.439, .061]]) {
    const line = ring(n, a => bodyPoint(shell, new V(r * sin(a), y, .913 * r * cos(a)), wax, 2.08, .77))
    const j = lines.length
    if (j) shell.join(lines[j - 1], line, i => j >= 2 && centres.some(c => i >= c - span && i < c + span))
    lines.push(line)
  }
  let last = lines[3]

  // One sheet from hem to crown. The heart is the light transmitted by
  // this skin, so it can never leave an inner silhouette in the lantern.
  const profile = new CatmullRomCurve3((petals ? [
    [.439, .061], [.612, -.012], [.766, -.047], [.803, .036], [.635, .29], [.555, .58],
    [.505, .82], [.445, 1.06], [.31, 1.3], [.145, 1.4], [.216, 1.5], [.172, 1.52],
  ] : [
    [.439, .061], [.497, .018], [.529, .044], [.519, .14], [.49, .35], [.56, .7],
    [.532, 1.04], [.44, 1.38], [.285, 1.57], [.148, 1.655], [.21, 1.745], [.157, 1.78],
  ]).map(([r, y]) => new V(r, y, 0)), false, 'catmullrom', .42)
  for (let j = 1; j <= d.rows; j++) {
    const t = j / d.rows, section = profile.getPoint(t)
    const lip = 1 - smooth(t, .22, .44), top = smooth(t, .78, 1)
    const row = ring(d.shell, a => {
      const rib = .5 + .5 * cos(7 * a + .36 * sin(3 * a + t * 4) - .52 * t)
      const fold = rib ** 2
      // Four long waves carry the folds round the skirt together. Holding
      // their phase through the roll keeps the inside away from the outside.
      const wave = cos(4 * a + .26) + .35 * sin(2 * a - .1)
      const lobe = lip * smooth(t, 0, .18) * wave
      const r = section.x * (1 + (.026 + top * .031) * (1 - .85 * lip) * (rib * 2 - 1)
        + .021 * sin(3 * a - 4 * t) + (petals ? .046 : .019) * lobe)
      const front = smooth(cos(a), .18, .62)
      const hood = front * exp(-(((t - .43) / .15) ** 2))
      // The narrow hem needs a little extra fall over the raised sleeve.
      const shoulder = petals ? 0 : .068 * smooth(sin(a), .68, .99) * lip * smooth(t, 0, .09)
      const y = section.y + (petals ? .087 : .028) * lobe + .035 * top * (rib - .4) + hood * .065 - shoulder
      // A shallow hollow hugs the eyes. Above them the skin rounds forward
      // into the brow, leaving both upper lids clear when the bell bows.
      const cheek = front * smooth(y, .09, .26) * (1 - smooth(y, .525, .77))
      const p = new V(sin(a) * MathUtils.lerp(r, .469, cheek) - .058 * t * t,
        y, cos(a) * MathUtils.lerp(r * .913, .371, cheek))
      const warmth = 1 - smooth(y, .36, petals ? 1.07 : 1.27)
      const heart = front * exp(-(((y - .33) / .295) ** 2))
      const tissue = sage.clone().lerp(reed, .35 + .6 * fold).lerp(wax, .59 * lip + .22 * heart)
        .lerp(shade, .72 * (1 - warmth))
      tissue.multiplyScalar(.85 + .08 * cos(a * 11 - t * 9) + .07 * sin(a * 4 + t * 8))
      const light = .012 + .64 * lip + warmth * (.68 + .58 * heart + 1.19 * (1 - fold))
      return bodyPoint(shell, p, tissue, light, .72 + .16 * fold + .07 * top - .06 * lip)
    })
    shell.join(last, row)
    last = row
  }
  const throat = ring(d.shell, a => bodyPoint(shell, new V(.117 * sin(a) - .053,
    petals ? 1.355 : 1.61, .107 * cos(a)), reed, .025, .94))
  shell.join(last, throat)
  shell.join(throat, [bodyPoint(shell, new V(-.053, petals ? 1.30 : 1.57, 0), shade, .012)])
  for (const [k, side] of SIDES.entries()) {
    const c = centres[k], lo = c - span, hi = c + span
    const opening = [...lines[1].slice(lo, hi + 1), lines[2][hi], ...lines[3].slice(lo, hi + 1).reverse(), lines[2][lo]]
    const { run } = rig.arms[k]
    const path = new CatmullRomCurve3(sleeve(side), false, 'catmullrom', .48)
    last = opening
    for (let i = 1; i <= d.along; i++) {
      const t = i / d.along, along = t * 7.04, centre = path.getPoint(along / 8)
      const tangent = path.getTangent(along / 8)
      const root = 1 - smooth(t, .02, .31)
      const width = new V(-side * tangent.y, side * tangent.x * (1 - root), 0).normalize()
      centre.y -= .114 * root
      const radius = .166 - .081 * smooth(t, .06, .97)
      const index = Math.min(5, Math.floor(along - .5))
      const aBone = index < 0 ? rig.hem : run[index], bBone = run[index + 1]
      const row = ring(d.arm, angle => {
        const a = angle - PI * .75
        const rib = exp(-38 * sin(a) ** 2)
        const flute = .5 + .5 * cos(6 * a + .75 * t)
        const p = centre.clone().addScaledVector(width, sin(a) * radius)
        p.z -= side * cos(a) * (radius * .285 + .011 * rib + .007 * flute + .035 * root)
        const edge = smooth(t, .84, 1)
        p.y -= edge * (.027 * sin(a) + .009 * flute)
        const paint = reed.clone().lerp(sage, .34 + .28 * flute).lerp(wax, .43 * root + edge * .65)
        const light = (.51 + .27 * flute + .55 * root + .23 * edge) * (1 - .21 * rib)
        return shell.point(p, paint, light, .72 + .1 * rib + .04 * flute,
          aBone, bBone, smooth(along, index + .5, index + 1.5))
      })
      shell.join(last, row)
      last = row
    }
    // Turn the cloth inward to a shadowed cuff, with the hand set inside it.
    const wrist = path.getPoint(6.25 / 8)
    shell.join(last, [shell.point(wrist, shade, .08, .87, run[6])])
    for (const f of [-1, 0, 1]) {
      for (const [j, [drop, radius]] of [[-.116, .031], [0, .024], [.087, .018], [.128, .022], [.15, .018], [.16, .003]].entries()) {
        const row = ring(d.finger, a => {
          const p = new V(side * .485 + f * (.033 + drop * .162) + sin(a) * radius,
            (-1.19 - drop + .022 * Math.abs(f)) * SLEEVE_SCALE, .009 + cos(a) * radius)
          return skin.point(p, wax, .58 + drop, 1, run[6], run[7], smooth(drop, 0, .086))
        })
        if (j) skin.join(row, last)
        last = row
      }
    }

    // Concentric rings form the lid, iris, pupil and a wet glint on the dome.
    const eye = rig.eyes[k]
    const rows = [
      [.15, -.023, 0x827653], [.141, .018, 0x46573d], [.127, .044, 0x152b26],
      [.107, .062, 0x344d3c], [.084, .071, 0x182e2a], [.061, .075, 0x061816], [.001, .079, 0x061112],
    ]
    for (const [j, [r, z, paint]] of rows.entries()) {
      const row = ring(d.eye, a => {
        const focus = smooth(j, 2, 5)
        const p = new V(side * (.226 - .032 * focus) + cos(a) * r,
          .39 + sin(a) * r * (sin(a) < 0 ? .71 : .82) - .017 * focus, .345 + z)
        const shine = (j === 4 || j === 5) && cos(a) < -.14 && cos(a) > -.78 && sin(a) > .52
        return skin.point(p, new Color(shine ? 0xffedce : paint), shine ? 1.65 : .02, .24, eye)
      })
      if (j) skin.join(last, row)
      last = row
    }
  }
  return { inner: skin.finish(), mantle: shell.finish() }
}
