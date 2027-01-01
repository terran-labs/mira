/** A walrus is measured aft from the muzzle. The origin is at its ribs. */
import * as T from 'three/webgpu'
import type { SliceStep } from '../../../../core/sliced'
import { thinRed } from '../../thinParts'
import type { FaunaBatch } from '../../worldFauna/batch'
import { restOf } from '../../worldFauna/skin'

const { PI, cos, sin, exp, pow, min, max, abs, floor } = Math
const tau = 2 * PI
const cl = (x: number) => T.MathUtils.clamp(x, 0, 1)
export const ease = (a: number, b: number, x: number) => T.MathUtils.smoothstep((x - a) / (b - a), 0, 1)
const mix = T.MathUtils.lerp
const bell = (x: number, m: number, r: number) => exp(-(((x - m) / r) ** 2))
const vec = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z)
const sample = (a: number[][], t: number) => {
  const i = min(floor(t), a.length - 2),
    u = t - i
  return a[i].map((b, j) => {
    const p = a[max(i - 1, 0)][j],
      c = a[i + 1][j],
      d = a[min(i + 2, a.length - 1)][j]
    return b + u * 0.5 * (c - p + u * (2 * p - 5 * b + 4 * c - d + u * (3 * (b - c) + d - p)))
  })
}

export const sizes = [1, 0.815, 0.815, 0.414] as const
export const faceScales = [1, 0.966, 1.21] as const
export const padRadius = 0.251
export const straw = { light: 0xd0bf9c, dark: 0xbcaa89 }
export const CENTRE = 1.8
// Distance along the paddle from the buried elbow to the load-bearing palm.
export const PALM = 0.55
const sections = [
  // rest x, centre y, depth, half width
  [0.098, 0.01, 0.06, 0.08],
  [0.136, 0.003, 0.171, 0.204],
  [0.23, 0.014, 0.235, 0.257],
  [0.35, 0.038, 0.263, 0.289],
  [0.46, 0.028, 0.293, 0.311],
  [0.547, 0.0, 0.333, 0.346],
  [0.64, -0.004, 0.361, 0.376],
  [0.76, -0.012, 0.418, 0.414],
  [0.882, -0.024, 0.461, 0.449],
  [1, -0.022, 0.508, 0.49],
  [1.135, -0.008, 0.549, 0.537],
  [1.255, 0.0, 0.57, 0.564],
  [1.407, 0, 0.578, 0.587],
  [1.62, 0.008, 0.581, 0.602],
  [1.83, 0.01, 0.568, 0.593],
  [2.08, 0.007, 0.526, 0.557],
  [2.31, -0.008, 0.479, 0.509],
  [2.54, -0.027, 0.417, 0.454],
  [2.76, -0.055, 0.35, 0.383],
  [2.955, -0.077, 0.278, 0.299],
  [3.082, -0.1, 0.196, 0.22],
  [3.165, -0.115, 0.104, 0.116],
  [3.19, -0.12, 0.028, 0.04],
]

export function walrusSkeleton(index: number) {
  const root = new T.Group()
  root.name = ['Walrus bull', 'Walrus cow', 'Walrus mother', 'Walrus calf'][index]
  root.scale.setScalar(sizes[index])
  const age = index === 0 ? 0 : index === 3 ? 2 : 1,
    face = faceScales[age],
    girth = [1, 0.927, 0.91][age]
  const bones: T.Bone[] = [],
    ids: Record<string, T.Bone> = {}
  const bone = (id: string, parent: string | null, x: number, y = 0, z = 0) => {
    const b = new T.Bone()
    b.name = id
    b.userData.p = vec(x, y, z)
    if (parent) {
      b.position.set(x, y, z).sub(ids[parent].userData.p)
      ids[parent].add(b)
    } else {
      b.position.set(x - CENTRE, y, z)
      root.add(b)
    }
    ids[id] = b
    bones.push(b)
  }
  bone('centre', null, 1.8)
  bone('rib', 'centre', 1.68)
  bone('chest', 'rib', 1.372)
  bone('neck', 'chest', 1.075)
  bone('nape', 'neck', 0.794)
  bone('head', 'nape', 0.548)
  bone('jaw', 'head', 0.317, -0.096)
  bone('back', 'centre', 1.905)
  bone('hips', 'back', 2.395)
  bone('rump', 'hips', 2.824, -0.05)
  for (const s of [-1, 1]) {
    bone('lip' + s, 'head', 0.173, -0.035, s * 0.1 * face)
    // In bind space the front paddle extends sideways. The palm can
    // stay planted as the elbow travels with the chest under the skin.
    const z = s * (0.432 * girth - 0.086)
    bone('fore' + s, 'chest', 1.234, -0.345 * girth, z)
    bone('foreW' + s, 'centre', 1.234, -0.345 * girth, z + s * PALM)
    const hip = s * 0.239 * girth
    bone('aft' + s, 'hips', 2.785, -0.147, hip)
    bone('aftRoot' + s, 'hips', 2.785, -0.147, hip)
    bone('aftE' + s, 'aft' + s, 2.785, -0.147 - 0.19, hip)
    bone('aftW' + s, 'aftE' + s, 2.785, -0.147 - 0.397, hip)
    bone('aftT' + s, 'aftW' + s, 2.785, -0.147 - 0.54, hip)
  }

  const rests = bones.map((b) => restOf(b, root))
  return { root, index, age, face, girth, bones, ids, rests }
}
export type Walrus = ReturnType<typeof walrusSkeleton>

// Centre of a tusk section in the bind pose. Also sampled by the
// climb to place the lower end on the ice.
export function tusk(m: Walrus, side: number, t: number) {
  const bull = m.index === 0
  return vec(
    0.123 - 0.179 * t + 0.146 * t * t,
    -0.083 * m.face - (bull ? 0.696 : 0.482) * t,
    side * m.face * ((bull ? 0.174 : 0.164) + 0.066 * t - 0.047 * t * t),
  )
}

type Grip = [string, number][]
function* sculpt(m: Walrus, lod: number, mobile: boolean): Generator<SliceStep, T.BufferGeometry> {
  const { age, face, girth, ids } = m,
    isCalf = age === 2,
    bull = age === 0
  const names = m.bones.map((b) => b.name)
  // Keep all 38 adult bristles at every distance. Spend fewer phone
  // triangles on the broad trunk and paddles, then on subpixel eye detail.
  const farPhone = mobile && lod === 3
  const ring = mobile ? [20, 14, 8][lod - 1] : [36, 24, 18, 10][lod],
    sides = farPhone ? 4 : [14, 10, 8, 6][lod]
  const h = (x: number) => mix(face, girth, ease(0.38, 1.14, x))
  const verts: T.Vector3[] = [],
    weights: number[] = [],
    slots: number[] = [],
    faces: number[] = [],
    styles: number[] = []
  const fix = (id: string): Grip => [[id, 1]]
  const pair = (a: string, b: string, k: number): Grip => [
    [a, 1 - k],
    [b, k],
  ]
  const spine = ['head', 'nape', 'neck', 'chest', 'rib', 'centre', 'back', 'hips', 'rump']
  const trunk = (x: number): Grip => {
    const xs = [0.547, 0.794, 1.075, 1.372, 1.68, 1.905, 2.395, 2.824]
    let a = 1
    const W: Grip = []
    for (let i = 0; i < xs.length; i++) {
      const w = [0.238, 0.31, 0.326, 0.36, 0.34, 0.35, 0.4, 0.38][i],
        b = ease(xs[i] - w, xs[i] + w, x)
      if (a > b) W.push([spine[i], a - b])
      a = b
      if (!a) break
    }
    if (a) W.push(['rump', a])
    return W
  }

  const vtx = (p: T.Vector3, w = trunk(p.x)) => {
    for (let k = 0; k < 4; k++) {
      slots.push(w[k] ? names.indexOf(w[k][0]) : 0)
      weights.push(w[k]?.[1] ?? 0)
    }
    return verts.push(p) - 1
  }
  function tri(a: number, b: number, c: number, style = 0) {
    faces.push(a, c, b)
    styles[a] = styles[b] = styles[c] = style
  }
  function bridge(a: number[], b: number[], style = 0) {
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length
      tri(a[i], b[i], a[j], style)
      tri(b[i], b[j], a[j], style)
    }
  }
  function seal(a: number[], style = 0) {
    for (let i = 1; i < a.length - 1; i++) tri(a[0], a[i], a[i + 1], style)
  }
  function oval(o: T.Vector3, X: T.Vector3, Y: T.Vector3, Z: T.Vector3, st: number, w: Grip, n = sides, k = max(3, n / 2)) {
    const top = vtx(o.clone().add(Y), w),
      bot = vtx(o.clone().sub(Y), w)
    let last: number[] = []
    for (let r = 1; r < k; r++) {
      let R: number[] = []
      for (let c = 0; c < n; c++) {
        let a = (tau * c) / n,
          e = (PI * r) / k
        R.push(
          vtx(
            o
              .clone()
              .addScaledVector(X, cos(a) * sin(e))
              .addScaledVector(Y, cos(e))
              .addScaledVector(Z, sin(a) * sin(e)),
            w,
          ),
        )
      }
      if (last.length) bridge(last, R, st)
      for (let c = 0; c < n; c++) {
        if (r === 1) tri(top, R[c], R[(c + 1) % n], st)
        if (r === k - 1) tri(bot, R[(c + 1) % n], R[c], st)
      }
      last = R
    }
  }

  const sph = (
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    st: number,
    w: Grip,
    n = sides,
    k = max(3, n / 2),
  ) => oval(vec(x, y, z), vec(rx, 0, 0), vec(0, ry, 0), vec(0, 0, rz), st, w, n, k)
  const signed = (a: number, b: number) => Math.sign(a) * pow(abs(a), b)
  const tube = (fun: (t: number) => [T.Vector3, number], steps: number, cols: number, st: number, w: Grip) => {
    let last: number[] = []
    for (let i = 0; i <= steps; i++) {
      const u = i / steps,
        [p, r] = fun(u),
        R: number[] = []
      const axis = fun(min(1, u + 0.001))[0]
        .sub(fun(max(0, u - 0.001))[0])
        .normalize()
      const ortho = vec(0, 0, 1).cross(axis).normalize(),
        second = axis.clone().cross(ortho)
      for (let j = 0; j < cols; j++) {
        const a = (tau * j) / cols
        R.push(
          vtx(
            p
              .clone()
              .addScaledVector(ortho, r * cos(a))
              .addScaledVector(second, r * sin(a)),
            w,
          ),
        )
      }
      if (last.length) bridge(last, R, st)
      else seal(R, st)
      last = R
    }
    seal(last, st)
  }
  // Lobed cross sections let the shoulders crease around the arm instead of around the mesh.
  const nr = farPhone ? 13 : [66, 40, 29, 17][lod]
  let last: number[] = []
  for (let i = 0; i <= nr; i++) {
    if (i % 7 === 0) yield
    const [x, ym, dy, dz] = sample(sections, (i * (sections.length - 1)) / nr),
      R: number[] = []
    for (let j = 0; j < ring; j++) {
      const a = (tau * j) / ring,
        t = cos(a),
        u = sin(a),
        fold = x + 0.079 * t + 0.042 * sin(3 * a + 4 * x) + 0.025 * u
      const r = fold * 36 + 0.69 * sin(fold * 7)
      const rumple = (0.11 + 0.89 * ease(0.44, 0.76, x)) * (1 - ease(1.27, 2.1, x)) * (0.55 + 0.45 * ease(0.35, -0.47, t))
      const skin = (lod < 3 ? 0.008 * (sin(r) - 0.23 * cos(2 * r)) * rumple : 0) + 0.012 * sin(4 * a + x * 7) * bell(x, 1.4, 1.04)
      const boss = bull ? 0.004 * sin(15 * a + x) * sin(25 * x + 4 * t) * bell(x, 1, 0.5) : 0
      const y = ym + (dy + skin + boss) * signed(t, 0.915),
        z = (dz + skin + boss) * signed(u, 0.954)
      // Let the rib carry the nape earlier on the inside of the bend.
      const dorsal = 0.22 * ease(0.1, 0.93, t) * bell(x, 0.991, 0.51)
      R.push(vtx(vec(x, y * h(x), z * h(x)), trunk(x + dorsal)))
    }
    if (last.length) bridge(last, R)
    else seal(R, 0)
    last = R
  }
  seal(last, 0)
  // Soft paired pads either side of the cleft. Bristle roots sample this surface.
  const pad = (a: number, t: number) => {
    const radi = pow(cl(1 - pow(abs(a), 2.56) - pow(abs(t), 2.54)), 1 / 2.38)
    return vec(
      0.15 - 0.188 * radi - 0.036 * bell(abs(a), 0.465, 0.33) * radi + 0.028 * bell(a, 0, 0.105) * ease(0.73, -0.08, t),
      face * (-0.005 + 0.156 * t - 0.024 * a * a + 0.026 * bell(a, 0, 0.128) * ease(0.64, -0.54, t)),
      padRadius * face * a,
    )
  }
  const head = fix('head')
  const lipw = (a: number, t: number) =>
    pair('head', 'lip' + (a < 0 ? -1 : 1), 0.64 * ease(0.1, 0.64, abs(a)) * ease(0.45, -0.4, t))
  const pc = farPhone ? 8 : [36, 24, 16, 12][lod],
    pr = farPhone ? 3 : [9, 7, 5, 4][lod]
  yield
  const base = vtx(pad(0, 0), head)
  for (let j = 1; j <= pr; j++) {
    let R: number[] = []
    for (let i = 0; i < pc; i++) {
      const th = (tau * i) / pc,
        r = sin((PI * j) / (2 * pr)),
        a = r * signed(cos(th), 0.782),
        t = r * signed(sin(th), 0.787)
      R.push(vtx(pad(a, t), lipw(a, t)))
    }
    if (j === 1) {
      for (let i = 0; i < pc; i++) tri(base, R[i], R[(i + 1) % pc], 3)
    } else bridge(last, R, 3)
    last = R
  }
  // Return the rolled edge into the cheek. It follows the head, so
  // breathing can move the pads without opening a slit over the tusks.
  const cheek = last.map((i) => {
    const { y, z } = verts[i]
    return vtx(vec(0.245, y * 0.85, z * 0.86), head)
  })
  bridge(last, cheek, 3)
  sph(0.21, -0.146 * face, 0, 0.125, 0.085 * face, 0.166 * face, 10, fix('jaw'), sides)
  for (const s of [-1, 1]) {
    yield
    const nostril = pad(s * 0.157, 0.718)
    const n = vec(-0.901, 0.433, 0.04 * s).normalize(),
      o = nostril.clone().addScaledVector(n, -0.005)
    const vertical = vec(0.43, 0.89, 0.18 * s),
      wide = vec(-0.075, -0.16, 0.98 * s)
    oval(
      o,
      n.clone().multiplyScalar(0.019),
      vertical.clone().multiplyScalar(0.038 * face),
      wide.clone().multiplyScalar(0.028 * face),
      9,
      head,
      farPhone ? 4 : [10, 8, 6, 5][lod],
      farPhone ? 3 : 4,
    )
    oval(
      o.clone().addScaledVector(n, 0.014),
      n.clone().multiplyScalar(0.009),
      vertical.clone().multiplyScalar(0.027 * face),
      wide.clone().multiplyScalar(0.017 * face),
      4,
      head,
      [10, 8, 6, 4][lod],
      3,
    )
    const dark = vec(-0.46, 0.08, s * 0.886).normalize(),
      horiz = vec(0.886, 0, s * 0.46)
    const eye = vec(0.262, 0.119 * face, s * 0.222 * face)
    const radius = [0.034, 0.037, 0.046][age] * face

    const eyeW = head
    oval(
      eye.clone().addScaledVector(dark, -0.016),
      horiz.clone().multiplyScalar(radius * 1.84),
      vec(0, radius * 1.43, 0),
      dark.clone().multiplyScalar(0.033 * face),
      7,
      eyeW,
      sides,
      max(3, sides / 2),
    )
    const dot = eye.clone().addScaledVector(dark, 0.011 * face)
    oval(
      dot,
      horiz.clone().multiplyScalar(radius * 1.04),
      vec(0, radius * 0.9, 0),
      dark.clone().multiplyScalar(0.021 * face),
      2,
      eyeW,
      sides,
      [7, 5, 4, 3][lod],
    )
    {
      const glint = dot
        .clone()
        .addScaledVector(dark, 0.019 * face)
        .addScaledVector(horiz, -radius * 0.26)
      glint.y += 0.34 * radius
      const r = radius * (lod < 2 ? 0.2 : 0.245)
      sph(...glint.toArray(), r, r, r, 12, eyeW, lod > 1 ? 4 : 6, farPhone ? 2 : 3)
    }
    // Both adult sexes have downward swept tusks. The tips are blunt.
    if (!isCalf) {
      tube(
        (t) => [tusk(m, s, t), (bull ? 0.056 : 0.042) * pow(1 - t * 0.96, 0.7) + 0.0035],
        [12, 8, 6, 4][lod],
        [12, 8, 7, 5][lod],
        5,
        head,
      )
    }
  }
  // The whiskers grow in rows. The outer ones turn down around each tusk.
  const layout = mobile ? 2 : lod
  const rows = (isCalf ? [4, 3, 3, 2] : [6, 5, 4, 3])[layout],
    cols = (isCalf ? [6, 5, 4, 3] : [10, 7, 5, 4])[layout]
  const firstBristle = verts.length
  const bristles: { root: T.Vector3; radial: T.Vector3; radius: number }[] = []
  for (const s of [-1, 1])
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const t = 0.379 - ((j + 0.11 * sin(i * 23 + j * 14)) * 1.135) / (rows - 1)
        if (i === 0) yield
        const a = s * (0.084 + ((0.856 - 0.16 * t * t) * (i + 0.29 + 0.36 * (j % 2) + 0.12 * sin(i * 17 + j * 7))) / cols)
        if (pow(abs(a), 2.55) + pow(abs(t), 2.54) > 0.983) continue
        const o = pad(a, t),
          w = lipw(a, t),
          k = abs(a)
        const len = (0.047 + 0.067 * ease(0.4, -0.86, t) + 0.093 * k * k + 0.014 * sin(j * 56 + i * 37)) * (isCalf ? 0.591 : 1)
        const r = [0.0037, 0.0042, 0.0055, 0.007][mobile ? 1 : lod] * face * (isCalf ? 0.85 : 1)
        const st = (i + j * 7) % 3 === 0 ? 11 : 6
        const across = vec(0.17 + 0.51 * k, 0, s).normalize(),
          other = vec(0.53, -0.75, -0.48 * s).normalize()
        let prevRing: number[] = []
        for (let q = 0; q < 3; q++) {
          const f = [-0.105, 0.48, 1][q],
            arc = 0.35 + 0.41 * f + 0.29 * k + 0.09 * cos(i * j)
          const p = o
            .clone()
            .add(
              vec(
                -len * (0.82 * f - 0.5 * f * f) * (1 - 0.21 * k),
                -len * f * arc,
                len * s * f * (0.59 * k + 0.068 * sin(i * 7 + j * 3)),
              ),
            )
          const span = r * (1 - 0.67 * f)
          if (mobile) {
            // A point at the end would still leave the last half of the hair
            // dotted. Keep a fine ring there, square to the curve all the way.
            const tangent = vec(
              (f - .82) * (1 - .21 * k),
              -arc - .41 * f,
              s * (.59 * k + .068 * sin(i * 7 + j * 3)),
            ).normalize()
            other.crossVectors(tangent, across).normalize()
            across.crossVectors(other, tangent)
            const ring = Array.from({ length: 3 }, (_, u) => {
              const radial = across.clone().multiplyScalar(sin(tau * u / 3)).addScaledVector(other, cos(tau * u / 3))
              const index = vtx(p.clone().addScaledVector(radial, span), w)
              bristles.push({ root: o, radial, radius: span })
              return index
            })
            if (prevRing.length) bridge(prevRing, ring, st)
            if (q === 2) seal(ring, st)
            prevRing = ring
            continue
          }
          if (q === 2) {
            const tip = vtx(p, w)
            for (let u = 0; u < 3; u++) tri(prevRing[u], tip, prevRing[(u + 1) % 3], st)
            continue
          }
          const ring = Array.from({ length: 3 }, (_, u) =>
            vtx(
              p
                .clone()
                .addScaledVector(across, span * sin((tau * u) / 3))
                .addScaledVector(other, span * cos((tau * u) / 3)),
              w,
            ),
          )
          if (prevRing.length) bridge(prevRing, ring, st)
          prevRing = ring
        }
      }

  // Interpolate the actual triangles, including the wrinkles. Snapping
  // to a column would collapse adjacent points on the coarser skins.
  const join: [vertex: number, skin: number, blend: number, centre?: T.Vector3][] = []
  function flank(x: number, angle: number) {
    let row = 0
    while (verts[row + ring].x < x) row += ring
    const a = (angle * ring) / tau + ring
    const i = row + (floor(a) % ring),
      j = row + ((floor(a) + 1) % ring)
    const u = (x - verts[i].x) / (verts[i + ring].x - verts[i].x)
    const v = a - floor(a)
    const point = vec()
    if (u + v < 1) point.addScaledVector(verts[i], 1 - u - v)
    else point.addScaledVector(verts[j + ring], u + v - 1)
    point.addScaledVector(verts[i + ring], min(u, 1 - v)).addScaledVector(verts[j], min(v, 1 - u))
    return { point, near: (v < 0.5 ? i : j) + (u < 0.5 ? 0 : ring) }
  }
  for (const s of [-1, 1]) {
    yield
    const fore = 'fore' + s, palm = 'foreW' + s
    const elbow: T.Vector3 = ids[fore].userData.p
    const count = mobile ? [18, 12, 8][lod - 1] : [32, 24, 16, 12][lod]
    const rings = farPhone ? 5 : [16, 12, 10, 8][lod]
    // The trailing web takes longer to leave the flank. The first ring
    // is inside the barrel, and the last five spread the wrist bend.
    const arc = Array.from({ length: count }, (_, k) => {
      const a = tau * k / count
      const x = cos(a), y = s * sin(a)
      const { point, near } = flank(elbow.x + 0.138 * x + 0.023 * max(x, 0), s * (2.21 - 0.04 * x - 0.124 * y))
      return { x, y, point, near }
    })
    for (let j = 0; j <= rings; j++) {
      if (j % 6 === 0) yield
      const d = j === 0 ? -0.061 : j === 1 ? 0 : 0.608 * (j - 1) / (rings - 1)
      const u = max(0, d) / 0.608, fan = ease(0.2, 0.96, u), end = ease(0.56, 1, u)
      const R: number[] = []
      for (const { x, y, point, near } of arc) {
        const fillet = 0.205 + 0.045 * x
        const web = ease(0, fillet, d)
        const bend = ease(fillet, PALM - 0.086, d)
        const finger = cos((x + 1) * 5 * PI)
        const edge = pow(abs(x), 2.35)
        const wide = mix(x, signed(x, 0.83), 0.55 * fan)
        const thick = mix(0.064, 0.023, ease(0.04, 0.94, u)) * (j === rings ? 0.23 : 1)
        const reach = d - (0.071 * edge + 0.027 * x + 0.007 * finger) * end
        const p = vec(
          elbow.x + wide * (0.155 + 0.04 * fan + 0.013 * sin(PI * u) + 0.024 * max(0, x) * (1 - web)),
          elbow.y + thick * signed(y, 0.84 - 0.24 * fan) + fan * (0.004 * finger + 0.008 * edge),
          elbow.z + s * (0.086 + reach),
        )
        const skin = point.clone()
        const rise = j === 0 ? d : 0.012 + 0.32 * d
        skin.y -= 0.56 * rise
        skin.z += 0.83 * s * rise
        p.lerp(skin, 1 - ease(0, 0.115, d))
        const grip = web < 1
          ? trunk(point.x).map(([id, w]): [string, number] => [id, w * (1 - web)])
          : []
        if (web > 0 && grip.length === 4) {
          // A trace of neck or back influence can reach this ring. Fold
          // the lighter one into its neighbour to keep a slot for the arm.
          if (grip[0][1] < grip[3][1]) grip[1][1] += grip.shift()![1]
          else grip[2][1] += grip.pop()![1]
        }
        if (web > 0) grip.push([fore, web * (1 - bend)])
        if (bend > 0) grip.push([palm, web * bend])
        if (d < 0.34) join.push([verts.length, near, 1 - ease(0.022, 0.34, d)])
        R.push(vtx(p, grip))
      }
      if (j) bridge(last, R, 1)
      last = R
    }
    for (let j = 0; j < count / 2; j++) {
      if (j > 0) tri(last[j], last[j + 1], last[count - j], 1)
      if (j < count / 2 - 1) tri(last[j + 1], last[count - j - 1], last[(count - j) % count], 1)
    }
  }
  for (const s of [-1, 1]) {
    const pre = 'aft',
      names = [pre + s, pre + 'E' + s, pre + 'W' + s, pre + 'T' + s]
    yield
    const A: T.Vector3 = ids[names[0]].userData.p,
      wristAt = 0.397
    const len = 0.452
    const bands = [
      [-0.14, 0.061, 0.086],
      [0, 0.201, 0.167],
      [0.16, 0.193, 0.164],
      [0.32, 0.183, 0.15],
      [0.48, 0.174, 0.137],
      [0.64, 0.166, 0.11],
      [0.79, 0.16, 0.092],
      [0.897, 0.164, 0.078],
      [1, 0.171, 0.066],
      [1.136, 0.194, 0.054],
      [1.29, 0.213, 0.045],
      [1.49, 0.233, 0.039],
      [1.69, 0.238, 0.031],
      [1.83, 0.233, 0.022],
      [1.95, 0.221, 0.015],
      [2, 0.209, 0.003],
    ]
    const ringsL = farPhone ? 4 : [18, 10, 8, 6][lod],
      depth = mobile ? [16, 10, 6][lod - 1] : [30, 20, 12, 10][lod]
    const outward = vec(0.38, -0.63, s * 0.84).normalize()
    const anchors = Array.from({ length: depth }, (_, i) => {
      const t = (tau * i) / depth
      const angle = s * 1.99 - 0.266 * sin(t)
      return flank(A.x + 0.056 + 0.11 * cos(t), angle)
    })
    for (let j = 0; j <= ringsL; j++) {
      if (j % 7 === 0) yield
      // Keep the same socket and first moving ring at every detail.
      const along = j < 2 ? j : j === 2 ? 2.7 : max(3.32 + (j - 3) * 0.5, (15 * j) / ringsL)
      const [u, bw, bd] = sample(bands, along),
        R: number[] = [],
        end = ease(1.28, 1.96, u)
      const l = u <= 1 ? u * wristAt : wristAt + (u - 1) * len
      for (let i = 0; i < depth; i++) {
        const t = (tau * i) / depth,
          a = cos(t),
          across = mix(a, 4 * abs(0.5 - i / depth) - 1, end),
          flat = sin(t),
          rel = across * s
        const delta = end * (-0.095 * across * across - 0.039 * rel + 0.015 * cos(PI * 5 * across))
        const k = mix(0.55, 1, ease(0.79, 1, u))
        const p = A.clone().add(
          vec(
            across * bw * k * (u < 1 ? 0.89 : 1),
            -l - delta,
            flat * bd * k * (1 + 0.174 * end * cos(PI * 5 * across)),
          ),
        )
        // Cross the skin on a short, steep sleeve before the arm
        // bends. Two rings on the trunk keep the fold out of the seam.
        const { point, near } = anchors[i]
        let weight: Grip
        if (j < 2) {
          p.copy(point).addScaledVector(outward, j ? 0.024 : -0.065)
          weight = trunk(point.x)
        } else if (l < wristAt + 0.131) {
          const lower = ease(0.36, 0.91, u)
          const endGrip = ease(0.43, 1, u)
          weight = [
            [pre + 'Root' + s, 1 - lower],
            [names[1], lower * (1 - endGrip)],
            [names[2], lower * endGrip],
          ]
        } else weight = pair(names[2], names[3], ease(wristAt + 0.131, wristAt + len * 0.78, l))
        if (u < 0.54) join.push([verts.length, near, ease(0.54, 0.04, u), A])
        R.push(vtx(p, weight))
      }
      // The trunk closes the inlet. A flat cap across the oval
      // would cut through the folds when the shoulder compresses.
      if (j > 0) bridge(last, R, 1)
      last = R
    }
    // Close each finger across its own thickness, never across the fan.
    for (let j = 0; j < depth / 2; j++) {
      if (j > 0) tri(last[j], last[j + 1], last[depth - j], 1)
      if (j < depth / 2 - 1) tri(last[j + 1], last[depth - j - 1], last[(depth - j) % depth], 1)
    }
  }
  yield
  const geometry = new T.BufferGeometry()
  const pos = new Float32Array(verts.length * 3),
    colors = new Float32Array(verts.length * 3),
    uv = new Float32Array(verts.length * 2)
  const c = new T.Color(),
    padTint = new T.Color()
  const muzzle = (x: number, patch: number) => ease(-0.012, 0.118, x + 0.012 * patch)
  const mottling = (x: number, y: number, z: number) =>
    sin(14 * x + 5 * y) * cos(9 * z + 21 * y) + 0.43 * cos(33 * z - 22 * x)
  const pigments = [0, 0, 0x1d1716, 0x886955, 0x312322, 0xf5e2bf, straw.light, 0x6a5145, 0, 0x563d32, 0x533c32, straw.dark, 0xfff5de]
  for (let i = 0; i < verts.length; i++) {
    if (i % 512 === 0) yield
    const p = verts[i]
    pos[3 * i] = p.x - CENTRE
    pos[3 * i + 1] = p.y
    pos[3 * i + 2] = p.z
    // A phone whisker carries the skin colour and warmth sampled at
    // its own root, using the very same paint as the pad below.
    const bristle = i >= firstBristle && i < firstBristle + bristles.length ? bristles[i - firstBristle] : undefined
    const { x, y, z } = bristle?.root ?? p
    const style = bristle ? 3 : styles[i]
    // The second coordinate is the warmth mask. Negative values mark polished eyes.
    const skin = style === 0 || style === 1 || style === 3
    const patch = mottling(x, y, z)
    // Use the same mottling, folds and warmth on both sides of each
    // join. A 13 cm band in bind space is 10.6 cm on the mother.
    const shoulder = style === 1 && x < CENTRE ? ease(-0.43, -0.3, y + 0.014 * patch) : 0
    const faceSkin = style === 3 ? muzzle(x, patch) : 1
    const trunkSkin = style === 0 ? 1 : shoulder
    const back = trunkSkin * ease(-0.32, 0.16, y) * ease(0.18, 0.75, x)
    const thick = bull ? bell(x, 1.005, 0.49) * ease(-0.32, 0.13, y) : 0
    const crease = trunkSkin
      ? trunkSkin * bell(x, 1.034, 0.44) * ease(0.5, 0.74, x) * pow(max(0, -sin(36 * (x + 0.079 * y + 0.03 * z) + 0.69 * sin(x * 7))), 3)
      : 0
    const value = 1 + 0.19 * back + 0.4 * thick + 0.089 * patch - 0.14 * crease
    if (skin) {
      c.setHex([0x806859, 0x977c69, 0x785b47][age]).multiplyScalar(value)
      if (style === 1) c.multiplyScalar(x < CENTRE ? 1 - 0.27 * ease(0.49, 0.95, abs(z)) : 1 - 0.43 * ease(-0.28, -0.86, y))
      if (style === 3) c.lerp(padTint.setHex(pigments[style]).multiplyScalar(0.93 + 0.04 * patch), 1 - faceSkin)
    } else {
      c.setHex(pigments[style])
      if (style === 5) c.multiplyScalar(1 - 0.34 * ease(-0.39, -0.09, y))
    }
    c.toArray(colors, 3 * i)
    uv[2 * i] = m.index
    uv[2 * i + 1] = skin ? faceSkin * (0.25 + 0.75 * back) : style === 2 ? -1 : 0
  }
  geometry.setAttribute('position', new T.BufferAttribute(pos, 3))
  geometry.setAttribute('color', new T.BufferAttribute(colors, 3))
  geometry.setAttribute('uv', new T.BufferAttribute(uv, 2))
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(slots, 4))
  geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4))
  geometry.setIndex(faces)
  geometry.computeVertexNormals()
  const normal = geometry.getAttribute('normal')
  for (let j = 0; j < bristles.length; j++) {
    const index = firstBristle + j
    const { radial, radius } = bristles[j]
    normal.setXYZ(index, radial.x, radial.y, radial.z)
    colors[3 * index] = thinRed(colors[3 * index], radius)
    // Green is positive on every pad. Its sign selects the straw shade.
    if (styles[index] === 11) colors[3 * index + 1] *= -1
  }
  // Blend the light across the rim too. The two lip pads are wound
  // from the cleft out, so their normals point into the face.
  const n = vec(),
    onto = vec()
  for (let i = base; styles[i] === 3; i++) {
    const { x, y, z } = verts[i]
    onto.set(0.19, -y, -z).normalize()
    n.fromBufferAttribute(normal, i).lerp(onto, muzzle(x, mottling(x, y, z))).normalize()
    normal.setXYZ(i, n.x, n.y, n.z)
  }
  for (const [i, near, blend, centre] of join) {
    // The front web blends directly into the flank. The hind root
    // follows the axis of the folding leg.
    if (blend === 1) n.fromBufferAttribute(normal, near)
    else if (!centre) n.fromBufferAttribute(normal, i).lerp(onto.fromBufferAttribute(normal, near), blend).normalize()
    else {
      const { x, z } = verts[i]
      n.set(x - centre.x, 0, z - centre.z).normalize().lerp(onto.set(0, -1, 0), blend).normalize()
    }
    normal.setXYZ(i, n.x, n.y, n.z)
    for (let j = 0; j < 3; j++) colors[3 * i + j] = mix(colors[3 * i + j], colors[3 * near + j], blend)
    uv[2 * i + 1] = mix(uv[2 * i + 1], uv[2 * near + 1], blend)
  }
  return geometry
}

export function* walrusBody(batch: FaunaBatch, m: Walrus, mobile: boolean) {
  const levels: T.BufferGeometry[] = []
  if (!batch.worn) for (const lod of [mobile ? 1 : 0, 2, 3]) levels.push(yield* sculpt(m, lod, mobile))
  const { root, bones, rests } = m
  batch.add(root, false, levels, { root, bones, rests, frame: new T.Matrix4() })
}
