/** The four Mire manatees, in metres aft of the nose. All shapes follow
 * the same stations and the same shoulders, muzzle, wrists and paddle. */
import * as T from 'three/webgpu'
import type { SliceStep } from '../../../core/sliced'
import type { FaunaBatch } from '../worldFauna/batch'
import { restOf } from '../worldFauna/skin'

const { PI, cos, sin, exp, pow, min, max, abs, floor, round } = Math
const tau = 2 * PI
const vec = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const ease = (a: number, b: number, x: number) => T.MathUtils.smoothstep((x - a) / (b - a), 0, 1)
const bell = (x: number, m: number, s: number) => exp(-(((x-m)/s)**2))
const mix = T.MathUtils.lerp
export const lengths = [3.16, 2.94, 2.12, 1.32] as const
export const CHEST = 1.31
const parts = ['skull', 'shoulder', 'trunk', 'stock', 'fan', 'arm-1', 'arm1']
// Seven controls per animal share one distant skin. Parent and calf
// still swim independently and each keeps both flippers.
export const FAMILY_BONES = parts.length * lengths.length

export function manateeSkeleton(age: number) {
  const root = new T.Group()
  root.name = ['Manatee mother', 'Manatee', 'Young manatee', 'Manatee calf'][age]
  root.scale.setScalar(lengths[age] / lengths[0])
  const bones: T.Bone[] = [], ids: Record<string, T.Bone> = {}
  const bone = (id: string, parent: string | null, x: number, y = 0, z = 0) => {
    const b = new T.Bone()
    b.name = id
    const p = parent ? ids[parent] : root
    b.position.set(x - CHEST, y, z)
    if (parent) b.position.sub(p.userData.rest)
    b.userData.rest = vec(x - CHEST, y, z)
    p.add(b)
    ids[id] = b
    bones.push(b)
  }
  bone('trunk', null, 1.31)
  bone('chest', 'trunk', 1.12)
  bone('shoulder', 'chest', .88)
  bone('neck', 'shoulder', .60, .01)
  bone('skull', 'neck', .43, .035)
  bone('jaw', 'skull', .288, -.11)
  bone('back', 'trunk', 1.54)
  bone('loin', 'back', 1.86)
  bone('stock', 'loin', 2.126)
  bone('wrist', 'stock', 2.38, -.016)
  bone('fan', 'wrist', 2.62, -.052)
  bone('edge', 'fan', 2.96, -.079)
  for (const s of [-1, 1]) {
    bone('lip'+s, 'skull', .141, -.123, s*.068)
    bone('valve'+s, 'skull', .087, .030, s*.066)
    bone('arm'+s, 'shoulder', .748, -.116, s*.272)
    bone('elbow'+s, 'arm'+s, .762, -.338, s*.457)
    bone('palm'+s, 'elbow'+s, .935, -.492, s*.535)
  }
  // The clock can already be running by the time the late job sculpts
  // this body. Bind to neutral bones, never to the first displayed pose.
  const rests = bones.map(b => restOf(b, root))
  return { root, bones, ids, age, rests }
}
export type Manatee = ReturnType<typeof manateeSkeleton>

type Grip = [string, number][]
const fix = (id: string): Grip => [[id, 1]]
const pair = (a: string, b: string, k: number): Grip => [[a, 1-k], [b, k]]
function strand(xs: number[], ns: string[], x: number) {
  for (let i = 1; i<xs.length; i++) if (x<=xs[i]) return pair(ns[i-1], ns[i], ease(xs[i-1], xs[i], x))
  return fix(ns[ns.length-1])
}
function hold(x: number, y: number, z: number) {
  if (x<.22 && y<-.05) {
    if (y<-.20) return pair('skull', 'jaw', ease(-.17, -.235, y)*ease(.02, .095, x))
    return pair('skull', 'lip'+(z>0?1:-1), ease(.22, .085, x)*ease(-.05, -.125, y))
  }
  return strand([.375, .543, .733, 1.02, 1.31, 1.671, 1.97, 2.245, 2.5, 2.8, 3.16],
  ['skull', 'neck', 'shoulder', 'chest', 'trunk', 'back', 'loin', 'stock', 'wrist', 'fan', 'edge'], x)
}
// Long section through lip, neck, broad rib cage, peduncle and paddle.
const sections = [
  [0, -.119, .012, .021], [.009, -.117, .066, .103], [.03, -.120, .113, .158],
  [.061, -.116, .140, .192], [.104, -.113, .151, .207], [.145, -.103, .159, .209], [.19, -.081, .165, .197],
  [.235, -.059, .177, .201], [.283, -.03, .193, .218], [.355, -.002, .219, .231], [.45, .018, .241, .249],
  [.526, .017, .252, .264], [.565, .019, .251, .270], [.62, .02, .278, .3],
  [.73, .025, .321, .353], [.84, .022, .363, .395], [1.01, .019, .418, .448], [1.22, .013, .459, .484],
  [1.43, .010, .47, .485], [1.62, .013, .45, .455], [1.8, .019, .405, .408], [1.96, .024, .352, .359],
  [2.12, .022, .285, .296], [2.25, .009, .221, .245], [2.35, -.009, .172, .211],
  [2.42, -.021, .132, .202], [2.5, -.037, .103, .244], [2.61, -.056, .086, .319],
  [2.76, -.068, .067, .373], [2.90, -.074, .056, .375], [3.01, -.081, .044, .314],
  [3.10, -.085, .031, .216], [3.145, -.087, .02, .119], [3.16, -.089, .007, .026]]
const sample = (a: number[][], t: number) => {
  const i = min(floor(t), a.length-2), u = t-i
  return a[i].map((b, j) => {
    const p = a[max(i-1, 0)][j], c = a[i+1][j], d = a[min(i+2, a.length-1)][j]
    return b+u*.5*(c-p+u*(2*p-5*b+4*c-d+u*(3*(b-c)+d-p)))})
}

/** The natural colours live on the skin. The two texture coordinates
 * carry eye gloss and the patch of algae that catches the night light. */
function paint(geometry: T.BufferGeometry, rest: number[][], styles: number[], age: number) {
  const colours = new Float32Array(rest.length*3), uv = new Float32Array(rest.length*2)
  const c = new T.Color()
  for (let i = 0; i<rest.length; i++) {
    const [x, y, z] = rest[i], style = styles[i]
    const bloom = .5 + .25*sin(16*x+11*z+age)*cos(18*y-6*z)+.15*sin(34*z-25*x)+.10*cos(49*x+21*y)
    const mottle = .5 + .28*sin(7.3*x-9.1*z+1.7*age)*cos(8.4*y+6.2*z)+.22*cos(13.7*x+11.2*y-4.9*z)
    const algae = ease(.10, .40, y+.08*(bloom-.5))*ease(.30, .95, x)*[1, .75, .42, .12][age]*(.45+.55*bloom)
    const belly = ease(-.06, -.44, y)*ease(.10, .66, x)
    const fold = x+.095*y-.39*y*y
    const ripple = style === 0 ? bell(fold, .545, .032)+.55*bell(fold, .615, .030) : 0
    const value = (1-.045*ripple*ease(.14, -.12, y))*(.88+.14*bloom+.10*(mottle-.5))
    c.setHex([0x6d716c, 0x6d716c, 0x1a1715, 0x575650, 0x2c2522, 0xa18e73, 0x827769, 0xb9a88a][style])
    if (style < 2) {
      const flipperTip = style === 1 ? ease(.40, .61, abs(z)) : 0
      c.multiplyScalar([1, .92, 1.10, 1.24][age]*value*(1 - .10*flipperTip))
      c.r += .088*belly; c.g += .064*belly; c.b += .038*belly
      c.r += .014*algae; c.g += .068*algae; c.b *= 1-.72*algae
    }
    c.toArray(colours, 3*i)
    uv[2*i] = style === 2 ? 1 : 0
    uv[2*i+1] = algae
  }
  geometry.setAttribute('color', new T.BufferAttribute(colours, 3))
  geometry.setAttribute('uv', new T.BufferAttribute(uv, 2))
}

function* skin(age: number, lod: number, names: string[]): Generator<SliceStep, T.BufferGeometry> {
  const girth = [1, .95, .91, .91][age], head = [1, 1.015, 1.10, 1.24][age]
  const ring = [48, 44, 28, 18][lod], sub = [2, 2, 1, 1][lod], sides = [20, 18, 12, 8][lod]
  const verts: T.Vector3[] = [], rest: number[][] = [], faces: number[] = [], styles: number[] = []
  const slots: number[] = [], weights: number[] = []
  const farIndex: Record<string, number> = { skull:0, jaw:0, shoulder:1, chest:1, neck:0, trunk:2, back:2, loin:3, stock:3, wrist:4, fan:4, edge:4 }
  const index = (n: string) => lod!==3 ? names.indexOf(n) : farIndex[n] ??
  (n.startsWith('lip') || n.startsWith('valve') ? 0 : n.endsWith('-1') ? 5 : 6)
  const vtx = (p: T.Vector3, w = hold(p.x, p.y, p.z)) => {
    const {x, y, z}=p
    rest.push([x, y, z])
    slots.push(index(w[0][0]), w[1]?index(w[1][0]):0, 0, 0)
    weights.push(w[0][1], w[1]?.[1]??0, 0, 0)
    const a = ease(.96, .36, x), k = mix(girth, head, a), tail = ease(2.16, 2.7, x)
    const P = vec(x+(head-1)*x*ease(1.07, .35, x)-CHEST, y*k, z*mix(k, 1, tail))
    if (age===3)P.y-=.023*bell(x, 1.15, .5)
    verts.push(P)
    return verts.length-1
  }
  function tri(a: number, b: number, c: number, style = 0) {
    faces.push(a, c, b)
    styles[a] = styles[b] = styles[c] = style
  }
  function bridge(a: number[], b: number[], st = 0, omit: (j: number) => boolean = () => false) {
    for (let i = 0; i<a.length; i++) {
      if (omit(i))continue
      const j = (i+1)%a.length
      tri(a[i], b[i], a[j], st); tri(b[i], b[j], a[j], st)
    }
  }
  function seal(A: number[], st = 0) {
    for (let i = 1; i<A.length-1; i++) tri(A[0], A[i], A[i+1], st)
  }
  const rings: number[][] = [], holes: number[][] = []
  const taps = lod===3?[0, 2, 4, 6, 8, 10, 13, 14, 15, 16, 18, 20, 22, 24, 25, 27, 28, 30, 31, 32, 33]:sections.map((_, i) => i)
  const rows = (taps.length-1)*sub, lo = taps.indexOf(13)*sub, hi = taps.indexOf(15)*sub
  const at = (r: number, j: number) => rings[r][(j+ring*2)%ring]
  for (let r = 0; r<=rows; r++) {
    if (r%10===0) yield
    const t = r===rows?33:mix(taps[floor(r/sub)], taps[floor(r/sub)+1], (r%sub)/sub)
    const [x, cy, ry, rz] = sample(sections, t), R = []
    for (let j = 0; j<ring; j++) {
      const a = tau*j/ring
      const ca = cos(a), sa = sin(a)
      // Smooth organic cervical dip, broad gentle back, and full rib-flank weight (zero longitudinal ridges, #1729).
      const fold = 1-.022*bell(x, .575+.022*cos(a*2), .046)
      const trunkZone = ease(.55, .95, x)*ease(2.35, 1.95, x)
      const dorsalFlat = 1 - .028*trunkZone*pow(max(0, ca), 2)
      const flankBelly = 1 + .042*trunkZone*(.5 - .5*ca)
      // Thicker fleshy caudal peduncle keel and vaulted rounded spatulate paddle (#1729).
      const paddleZone = ease(2.42, 2.68, x)
      const paddleVault = 1 + .22*paddleZone*pow(abs(ca), 1.4)*ease(3.16, 2.75, x)
      const peduncleKeel = 1 + .055*bell(x, 2.34, .20)*pow(abs(sa), 2)
      let y = cy+ry*ca*fold*dorsalFlat*paddleVault, z = rz*sa*fold*flankBelly*peduncleKeel
      // Two independently moving muzzle pads meet at a recessed vertical cleft.
      const snout = ease(.21, .036, x)
      const cleft = snout*bell(z, 0, .034)*bell(y, -.156, .09)
      const brow = bell(x, .356, .078)*bell(y, .029, .036)
      const cheek = bell(x, .31, .09)*bell(y, -.097, .076)
      z*=1+.058*cheek+.043*brow-.047*bell(x, .32, .056)*bell(y, -.014, .038)
      y+=snout*(.018*bell(z, 0, .039)-.013)*ease(-.135, -.21, y)
      y-=.006*bell(x, .187, .017)*ease(-.10, .036, y)
      const pad = bell(y, -.175, .082)*bell(x, .101, .133)
      const X = x+.042*cleft-.015*snout*bell(abs(z), .090, .065)-.004*pad
      z*=1+.117*pad
      y-=.014*pad*bell(abs(z), .094, .085)
      R.push(vtx(vec(X, y, z)))
    }
    rings.push(R)
  }
  for (const side of [-1, 1]) {
    const j = round(ring*.315)*side, h = [4, 3, 2, 1][lod]/2
    const a = j-Math.ceil(h), b = j+Math.ceil(h)
    holes.push([side, a, b])
  }
  for (let r = 0; r<rows; r++)bridge(rings[r], rings[r+1], 0, j => r>=lo&&r<hi&&holes.some(([, a, b]) => (j>=a&&j<b)||(j-ring>=a&&j-ring<b)))
  seal(rings[0], 0); seal([...rings[rows]].reverse(), 0)
  yield
  // UV sphere-like closed detail with shared poles.
  function oval(o: T.Vector3, X: T.Vector3, Y: T.Vector3, Z: T.Vector3, st: number, w: Grip, n = sides, k = max(3, n/2)) {
    const top = vtx(o.clone().add(Y), w), bot = vtx(o.clone().sub(Y), w)
    let last: number[]|undefined
    for (let r = 1; r<k; r++) {
      let R = []
      for (let c = 0; c<n; c++) {
        let a = tau*c/n, e = PI*r/k
        R.push(vtx(o.clone().addScaledVector(X, cos(a)*sin(e)).addScaledVector(Y, cos(e)).addScaledVector(Z, sin(a)*sin(e)), w))
      }
      if (last)bridge(last, R, st)
      for (let c = 0; c<n; c++) {
        if (r===1)tri(top, R[c], R[(c+1)%n], st)
        if (r===k-1)tri(bot, R[(c+1)%n], R[c], st)
      }
      last = R
    }
  }
  function rim(path: T.Vector3[], rc:(t: number) => number, st: number, w: Grip, loop = true, m = [6, 4, 3, 3][lod]) {
    let last: number[]|undefined, first: number[]|undefined
    path.forEach((p, i) => {
      const d = path[(i+1)%path.length].clone().sub(path[(i-1+path.length)%path.length]).normalize()
      const Z = abs(d.z)<.93?vec(0, 0, 1):vec(0, 1, 0), X = d.clone().cross(Z).normalize(), Y = d.clone().cross(X)
      const R = []
      for (let k = 0; k<m; k++) {
        const a = tau*k/m, f = rc(i/path.length)
        R.push(vtx(p.clone().addScaledVector(X, f*cos(a)).addScaledVector(Y, f*sin(a)), w))
      }
      if (last)bridge(last, R, st); else first = R
      last = R
    })
    if (loop&&last&&first)bridge(last, first, st)
  }
  for (const [s, a, b] of holes) {
    // Knit each flipper into the open side of the animal.
    yield
    let skin: number[] = []
    for (let j = a; j<b; j++)skin.push(at(lo, j))
    for (let r = lo; r<hi; r++)skin.push(at(r, b))
    for (let j = b; j>a; j--)skin.push(at(hi, j))
    for (let r = hi; r>lo; r--)skin.push(at(r, a))
    if (s>0)skin = skin.slice(0, b-a+1).reverse().concat(skin.slice(b-a+1).reverse())
    const N = skin.length
    // Ease the rectangular boundary into a rounded armhole.
    for (let j = 0; j<N; j++) {
      const theta = tau*(j-(b-a)/2)/N, id = skin[j]
      const P = verts[id]
      const cx = .732-.113*cos(theta), R = .350+(cx-.73)*.41, el = -.387+.34*sin(theta)
      const K = mix(girth, head, ease(.96, .36, cx))
      P.set(cx+(head-1)*cx*ease(1.07, .35, cx)-CHEST, K*(.022+.94*R*sin(el)), K*s*R*cos(el))
      rest[id] = [cx, .022+.94*R*sin(el), s*R*cos(el)]
    }
    const hand = 'palm'+s
    const fp = [
      [.727, -.174, .364, .118, .105], [.732, -.227, .397, .122, .093],
      [.739, -.30, .429, .110, .087], [.778, -.374, .476, .106, .073],
      [.843, -.434, .51, .105, .055], [.929, -.498, .546, .108, .047],
      [1.02, -.539, .578, .097, .038], [1.092, -.566, .596, .071, .028],
      [1.123, -.576, .603, .038, .019], [1.137, -.579, .608, .009, .009]]
    if (lod < 2) {
      const [px0, py0, pz0, d0, w0] = fp[0]
      const wCollar = strand([-1.2, 2.0, 4.3, 6.5], ['shoulder', 'arm'+s, 'elbow'+s, hand], -0.5)
      const out0 = vec(0, .56, .83*s), R0 = []
      for (let j = 0; j<N; j++) {
        const theta = tau*(j-(b-a)/2)/N, [sx, sy, sz] = rest[skin[j]]
        const p0 = vec(px0 - cos(theta)*d0, py0 + sin(theta)*w0*out0.y, pz0*s + sin(theta)*w0*out0.z)
        R0.push(vtx(vec((sx + p0.x)*.5, (sy + p0.y)*.5, (sz + p0.z)*.5), wCollar))
      }
      if (s>0)bridge(R0, skin, 1); else bridge(skin, R0, 1); skin = R0
    }
    for (let f = 0; f<=9; f+=lod<2 ? .5:1) {
      const [px, py, pz, depth, wide] = sample(fp, f), R = []
      const w = strand([-1.2, 2.0, 4.3, 6.5], ['shoulder', 'arm'+s, 'elbow'+s, hand], f)
      const bend = ease(1, 6, f)*1.18, across = vec(cos(bend), sin(bend), 0)
      const outward = vec(-sin(bend)*.56, cos(bend)*.56, .83*s)
      for (let j = 0; j<N; j++) {
        const theta = tau*(j-(b-a)/2)/N
        R.push(vtx(vec(px, py, pz*s).addScaledVector(across, -cos(theta)*depth).addScaledVector(outward, sin(theta)*wide), w))
      }
      if (s>0)bridge(R, skin, 1); else bridge(skin, R, 1); skin = R
    }
    seal(skin, 1)
    for (let j = -1; j<=1; j++) {
      const p = vec(1.064+.015*j-.003*j*j, -.552+.037*j, s*(.615-.004*j*j))
      oval(p, vec(.031, -.012, .001*s), vec(.006, .015, -.003*s), vec(-.003, .001, .010*s), 5, fix(hand), [8, 6, 5, 4][lod], [4, 3, 3, 2][lod])
    }
  }

  const surfacePoint = (t: number, a: number) => {
    const r = floor(t), j = floor(a), u = t-r, v = a-j
    const p = (k: number, h: number) => vec(...rest[at(k, h)])
    return p(r, j).lerp(p(r, j+1), v).lerp(p(r+1, j).lerp(p(r+1, j+1), v), u)
  }
  // Recessed eyes, rolled lids, nasal valves and split mobile pads.
  const circle = (n: number, point:(a: number) => T.Vector3) => Array.from({length:n}, (_, i) => point(tau*i/n))
  const detail = [20, 12, 10, 7][lod], small = [10, 8, 6, 4][lod]
  for (const s of [-1, 1]) {
    yield
    const O = vec(.328, -.013, s*.209), normal = vec(-.38, .10, s*.92).normalize(), along = vec(.92, 0, s*.38), up = vec(.035, .995, -.09*s)
    const eye = fix('skull'), ek = age===3?1.16:age===2?1.07:1
    oval(O.clone().addScaledVector(normal, .008), along.clone().multiplyScalar(.032*ek), up.clone().multiplyScalar(.028*ek), normal.clone().multiplyScalar(.028*ek), 2, eye, detail, [9, 6, 4, 3][lod])
    const lids = circle(detail, a => O.clone().addScaledVector(along, .038*ek*cos(a)).addScaledVector(up, (sin(a)>.0 ? .028: .030)*ek*sin(a)).addScaledVector(normal, .014+.005*sin(a)))
    rim(lids, t => .009+max(0, sin(t*tau))*.004, 3, eye)
    if (lod<2) {
      const arc = Array.from({length:13}, (_, i) => {const a = -.27+3.70*i/12; return O.clone().addScaledVector(along, .049*ek*cos(a)).addScaledVector(up, .043*ek*sin(a)).addScaledVector(normal, .007)})
      rim(arc, t => .002+.006*sin(PI*t), 0, eye, false, 4)
    }
    // The valves close under water, leaving just a crescent.
    const N = vec(.052, .017, s*.066), D = vec(-.708, .646, .28*s).normalize()
    const L = vec(0, -.28, .646*s).normalize(), H = L.clone().cross(D).multiplyScalar(-s)
    const nose = circle(small+2, a => N.clone().addScaledVector(L, .034*cos(a)).addScaledVector(H, .023*sin(a)).addScaledVector(D, .003))
    rim(nose, () => .006, 0, eye)
    oval(N.clone().addScaledVector(D, .006), L.clone().multiplyScalar(.030), H.clone().multiplyScalar(.021), D.clone().multiplyScalar(.006), 4, eye, small, 4)
    oval(N.clone().addScaledVector(D, .008), L.clone().multiplyScalar(.029), H.clone().multiplyScalar(.020), D.clone().multiplyScalar(.008), 0, fix('valve'+s), small, 4)
    const lip = fix('lip'+s)

    // Grow the bristles from the mobile pads on the actual muzzle.
    const whiskers = [66, 24, 12, 0][lod]
    for (let i = 0; i<whiskers; i++) {
      const a = (i*.618034+.17)%1, b = ((i*.2071+.32)%1)
      const t = (.61+5.54*pow(a, 1.37))*sub, ai = s*ring*(1.63+(.98-.41*pow(a, 3))*b+.09*sin(i*2.96))/tau
      const v = surfacePoint(t, ai)
      const f = vec(-.79*(1-a)-.11, -.20-b*.68, s*(.17+.62*a)).normalize()
      const span = vec(.0013*a, .0005*cos(i), .0014*(1-a)*s)
      const h = vtx(v.clone().sub(span), lip), k = vtx(v.clone().add(span), lip)
      const tip = v.clone().addScaledVector(f, .028+.014*sin(i*4.211))
      tip.y-=.008+.007*sin(i*29)
      tri(h, k, vtx(tip, lip), 7)
    }
  }
  oval(vec(.151, -.242, 0), vec(.097, 0, 0), vec(0, .039, 0), vec(0, 0, .114), 0, fix('jaw'), detail, [6, 5, 4, 3][lod])

  const mouth = Array.from({length:detail+1}, (_, j) => {
    const t = 2*j/detail-1
    return surfacePoint((lod===3?1.45+1.5*t*t:2.72+3.40*t*t)*sub, ring*(PI-.879*t)/tau)
  })
  rim(mouth, t => .0009+.0038*sin(t*PI), 4, fix('jaw'), false, [5, 4, 3, 3][lod])

  yield
  const positions = new Float32Array(verts.length*3)
  for (let i = 0; i<verts.length; i++) verts[i].toArray(positions, 3*i)
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(positions, 3))
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(slots, 4))
  geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4))
  geometry.setIndex(faces)
  geometry.computeVertexNormals()
  yield
  paint(geometry, rest, styles, age)
  return geometry
}

export function* manateeBody(batch: FaunaBatch, far: T.Group, model: Manatee, mobile: boolean) {
  const { root, bones, ids, age, rests } = model
  const names = bones.map(b => b.name)
  const frame = new T.Matrix4()
  const levels = []
  for (const lod of [mobile ? 1 : 0, 2]) levels.push(yield* skin(age, lod, names))
  batch.add(root, false, levels, {root, frame, bones, rests})
  const distant = parts.map(n => ids[n])
  batch.add(far, false, [undefined, undefined, yield* skin(age, 3, names)], {
    root:far, frame, bones:distant, rests:distant.map(b => rests[bones.indexOf(b)]),
  })
}
