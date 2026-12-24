import { Bone, BufferGeometry, CatmullRomCurve3, Color, Float32BufferAttribute, MathUtils, Uint16BufferAttribute, Vector3 } from 'three/webgpu'
import { SIDES, sleeve, type WaftRig } from './rig'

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
  // The mantle doubles back at the lower edge. From below the amber lining
  // is visible through the open hem. The darker ribs are thicker tissue.
  const profile = new CatmullRomCurve3((petals ? [
    [.34, .24], [.57, .09], [.79, .025], [.855, .08], [.74, .21], [.596, .45],
    [.505, .77], [.445, 1.06], [.31, 1.3], [.145, 1.4], [.216, 1.5], [.172, 1.52],
  ] : [
    [.26, .21], [.303, .06], [.335, .015], [.39, .06], [.51, .35], [.56, .7],
    [.532, 1.04], [.44, 1.38], [.285, 1.57], [.148, 1.655], [.21, 1.745], [.157, 1.78],
  ]).map(([r, y]) => new V(r, y, 0)), false, 'catmullrom', .42)
  let last: number[] = []
  for (let j = 0; j <= d.rows; j++) {
    const t = j / d.rows, section = profile.getPoint(t)
    const lip = 1 - smooth(t, .21, .44), top = smooth(t, .78, 1)
    const row = ring(d.shell, a => {
      const rib = .5 + .5 * cos(7 * a + .45 * sin(3 * a + t * 4) - .52 * t)
      const fold = rib ** 3
      const r = section.x * (1 + (.058 + top * .024 + lip * (petals ? .18 : .05)) * (rib * 2 - 1) + .026 * sin(3 * a - 4 * t))
      // The forward fold rises into a hood and rolls out above the eyes.
      const front = smooth(cos(a), .52, .97)
      const hood = front * exp(-(((t - .358) / .143) ** 2))
      const y = section.y + (.052 * lip + .035 * top) * (rib - .4 + .55 * sin(3 * a)) + hood * .19
      const p = new V(sin(a) * r - .058 * t * t, y, cos(a) * r * .913 + .066 * hood)
      const tissue = sage.clone().lerp(reed, .3 + .65 * fold).lerp(wax, .76 * lip).lerp(shade, top * .48)
      tissue.multiplyScalar(.88 + .08 * cos(a * 11 - t * 9) + .07 * sin(a * 4 + t * 8))
      const window = smooth(cos(a), .18, .66) * (1 - smooth(y, .485, .616)) * smooth(y, .1, .214)
      const light = .68 * lip + (.067 + .27 * (1 - rib)) * (1 - smooth(y, .26, 1.5)) + .008
      return bodyPoint(shell, p, tissue, light, (.86 + .1 * fold + .025 * lip) * (1 - .998 * window))
    })
    if (j) shell.join(last, row)
    last = row
  }
  // The crown curls back into the neck. From above, see tissue inside
  // the gathering instead of a hole straight through to the sky.
  const throat = ring(d.shell, a => bodyPoint(shell, new V(.117 * sin(a) - .053,
    petals ? 1.355 : 1.61, .107 * cos(a)), reed, .088, .94))
  shell.join(last, throat)
  shell.join(throat, [bodyPoint(shell, new V(-.053, petals ? 1.30 : 1.57, 0), shade, .062)])
  // Inner lantern. The face is recessed in this skin, the heart low in it.
  const stations = [
    [.085, .01], [.107, .22], [.216, .307], [.36, .39], [.51, .414], [.65, .406],
    [.79, .37], [1.02, .294], [1.235, .166], [1.29, .015],
  ]
  const lines: number[][] = []
  const n = d.inner, span = Math.max(1, Math.round(n / 14))
  const centres = [3 * n / 4, n / 4]
  for (const [y, r] of stations) {
    const line = ring(n, a => {
      const mask = smooth(cos(a), .45, .89) * smooth(y, .16, .41) * (1 - smooth(y, .55, .82))
      const fluted = r * (1 + .065 * cos(7 * a + y) * (1 - mask))
      const p = new V(fluted * sin(a), y, fluted * cos(a) - .04 * mask * smooth(cos(a), .91, 1))
      const heat = 1 - smooth(y, .16, .94)
      const socket = mask * smooth(Math.abs(sin(a)), .13, .47)
      const paint = reed.clone().lerp(wax, heat).lerp(shade, .56 * socket)
      return bodyPoint(skin, p, paint, (1 - .96 * socket) * (.09 + .81 * heat))
    })
    const j = lines.length
    if (j) skin.join(lines[j - 1], line, i => (j === 2 || j === 3) && centres.some(c => i >= c - span && i < c + span))
    lines.push(line)
  }
  for (const [k, side] of SIDES.entries()) {
    const c = centres[k], lo = c - span, hi = c + span
    const opening = [...lines[1].slice(lo, hi + 1), lines[2][hi], ...lines[3].slice(lo, hi + 1).reverse(), lines[2][lo]]
    const { run } = rig.arms[k]
    const path = new CatmullRomCurve3(sleeve(side), false, 'catmullrom', .48)
    last = opening
    for (let i = 1; i <= d.along; i++) {
      const t = i / d.along, along = t * 7.04, centre = path.getPoint(along / 8)
      const tangent = path.getTangent(along / 8)
      const width = new V(-side * tangent.y, side * tangent.x, 0)
      const pad = smooth(t, .28, .8)
      const radius = .108 + .09 * pad - .043 * smooth(t, .78, .97) + .023 * smooth(t, .96, 1)
      const index = Math.min(5, Math.floor(along - .5))
      const aBone = index < 0 ? rig.hem : run[index], bBone = run[index + 1]
      const row = ring(d.arm, angle => {
        const a = angle - PI * .75
        const rib = exp(-38 * sin(a) ** 2)
        const flute = .5 + .5 * cos(6 * a + .75 * t)
        const p = centre.clone().addScaledVector(width, sin(a) * radius)
        p.z -= side * cos(a) * (radius * .30 + .018 * rib + .009 * flute)
        const edge = smooth(t, .84, 1)
        p.y -= edge * (.042 * sin(a) + .012 * flute)
        const paint = reed.clone().lerp(sage, .18 + flute * .43 + rib * .32).lerp(wax, edge * .76)
        return skin.point(p, paint, .058 + .055 * flute + edge * (.16 + flute * .19), 1,
          aBone, bBone, smooth(along, index + .5, index + 1.5))
      })
      skin.join(last, row)
      last = row
    }
    // Turn the cloth inward to a shadowed cuff, with the hand set inside it.
    const wrist = path.getPoint(6.25 / 8)
    skin.join(last, [skin.point(wrist, shade, .015, 1, run[6])])
    for (const f of [-1, 0, 1]) {
      for (const [j, [drop, radius]] of [[-.116, .031], [0, .024], [.087, .018], [.128, .022], [.15, .018], [.16, .003]].entries()) {
        const row = ring(d.finger, a => {
          const p = new V(side * .485 + f * (.033 + drop * .162) + sin(a) * radius,
            -1.19 - drop + .022 * Math.abs(f), .009 + cos(a) * radius)
          return skin.point(p, wax, .34 + drop, 1, run[6], run[7], smooth(drop, 0, .086))
        })
        if (j) skin.join(row, last)
        last = row
      }
    }

    // Concentric rings form the lid, iris, pupil and a wet glint on the dome.
    const eye = rig.eyes[k]
    const rows = [
      [.132, -.022, 0x526048], [.122, .024, 0x404831], [.106, .052, 0x142223],
      [.084, .065, 0x304434], [.063, .074, 0x172928], [.045, .079, 0x081616], [.001, .081, 0x061112],
    ]
    for (const [j, [r, z, paint]] of rows.entries()) {
      const row = ring(d.eye, a => {
        const p = new V(side * .226 + cos(a) * r, .39 + sin(a) * r * (sin(a) < 0 ? .63 : .57), .329 + z)
        const shine = (j === 4 || j === 5) && cos(a) < -.29 && sin(a) > .42
        return skin.point(p, new Color(shine ? 0xffedce : paint), shine ? 1.45 : .035, .18, eye)
      })
      if (j) skin.join(last, row)
      last = row
    }
  }
  return { inner: skin.finish(), mantle: shell.finish() }
}
