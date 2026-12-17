import * as T from 'three/webgpu'
import { hoodBase, stockSpec, type OmegaShapeSpec } from './stockShell'
import { StockParts, type Point } from './stockGeometry'

const tau = Math.PI * 2
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const crown = stockSpec.crown
function group(name: string, parts: StockParts) {
  const g = parts.build()
  g.name = name
  return g
}
function buildGlass() {
  const sides = new StockParts(),
    back = new StockParts(),
    roof = new StockParts()
  const top = (y: number) => crown(y) - 0.087
  for (const side of [-1, 1]) {
    const frontPane = [
      [0.8, 0.469],
      ...[1, 2, 3, 4].map((i) => [mix(0.8, 0.64, i / 5), mix(0.465, top(0.64), i / 5)]),
      ...[0.6, 0.3, 0, -0.18].map((y) => [y, top(y)]),
      [-0.18, 0.469]
    ]
    const rearPane = [[-0.265, 0.469], ...[-0.265, -0.5, -0.75, -0.97].map((y) => [y, top(y)]), [-0.995, 0.469]]
    for (const profile of [frontPane, rearPane]) {
      const pane = profile.map(([y, z]): Point => [side * (0.895 - (0.1 * (z - 0.465)) / 0.41), y, z])
      sides.polygon('glass', side > 0 ? pane : pane.reverse())
    }
    for (const [start, end] of [
      [0.62, -0.217],
      [-0.317, -1.154]
    ]) {
      const verts: Point[] = [],
        faces: number[][] = []
      const roofZ = (x: number, y: number) => crown(y) - 0.02 * (x / 0.9) ** 2 - 0.004
      for (let layer = 0; layer < 2; layer++)
        for (let i = 0; i < 5; i++)
          for (let j = 0; j < 5; j++) {
            const x = side * mix(0.048, 0.725, i / 4),
              y = mix(start - 0.012, end + 0.012, j / 4)
            const n = new T.Vector3((0.04 * x) / 0.81, -(crown(y + 0.0001) - crown(y - 0.0001)) / 0.0002, 1).normalize()
            verts.push([x - layer * 0.016 * n.x, y - layer * 0.016 * n.y, roofZ(x, y) - layer * 0.016 * n.z])
          }
      const face = (loop: number[]) => faces.push(side > 0 ? loop.reverse() : loop)
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 4; j++) {
          const a = i * 5 + j,
            b = a + 5
          face([a, b, b + 1, a + 1])
          face([a + 25, a + 26, b + 26, b + 25])
        }
      const perimeter = [0, 5, 10, 15, 20, 21, 22, 23, 24, 19, 14, 9, 4, 3, 2, 1]
      perimeter.forEach((a, i) => {
        const b = perimeter[(i + 1) % perimeter.length]
        face([b, a, a + 25, b + 25])
      })
      roof.surface('glass', verts, faces, 32)
    }
  }
  // A shallow crown lets a reflection travel across the liftgate without
  // moving its perimeter, its drop pivot or the closed-glass batch.
  const backPoints: Point[] = [], backFaces: number[][] = []
  for (const v of [0, 0.5, 1]) {
    for (const u of [-1, -0.5, 0, 0.5, 1]) {
      const crown = 0.014 * (1 - u * u) * (4 * v * (1 - v))
      backPoints.push([0.7 * u, mix(-2.305, -2.138, v) - crown, mix(0.525, 0.84, v)])
    }
  }
  for (let row = 0; row < 2; row++) for (let column = 0; column < 4; column++) {
    const i = row * 5 + column
    backFaces.push([i, i + 1, i + 6, i + 5])
  }
  back.surface('glass', backPoints, backFaces)
  return [group('omega-roof', roof), group('omega-drop-glass-side', sides), group('omega-drop-glass-back', back)]
}
function steering() {
  const p = new StockParts()
  const rim: Point[] = [],
    faces: number[][] = []
  for (let i = 0; i < 24; i++)
    for (let j = 0; j < 8; j++) {
      const t = (tau * i) / 24,
        v = (tau * j) / 8,
        r = 0.17 + 0.016 * Math.cos(v)
      rim.push([r * Math.cos(t), r * Math.sin(t), 0.016 * Math.sin(v)])
      const a = i * 8 + j,
        b = ((i + 1) % 24) * 8 + j
      faces.push([a, b, ((i + 1) % 24) * 8 + ((j + 1) % 8), i * 8 + ((j + 1) % 8)])
    }
  p.surface('cabin', rim, faces, 34.38)
  for (const a of [0, Math.PI, -Math.PI / 2])
    p.box('cabin', [0.14, 0.03, 0.012], [0.1 * Math.cos(a), 0.1 * Math.sin(a), -0.012], 0, [0, 0, a], 0)
  p.box('gloss', [0.13, 0.11, 0.035], [0, 0, -0.012], 0.012, [0, 0, 0], 34.38)
  for (const x of [-0.085, 0.085]) p.box('silver', [0.035, 0.05, 0.014], [x, 0, -0.004], 0, [0, 0, 0], 0)
  p.box('cabin', [0.055, 0.055, 0.4], [0, 0, -0.22], 0, [0, 0, 0], 0)
  const g = group('omega-steering', p)
  const basis = new T.Matrix4().makeRotationX(Math.PI / 2 - 0.42).setPosition(-0.45, 0.36, -0.16)
  g.traverse((o) => {
    if (o instanceof T.Mesh) o.geometry.applyMatrix4(basis)
  })
  return g
}

/** Revolve the authored wheel profiles about their X axle. Radius zero is a
 * single pole, and closing a profile reuses its first ring. */
function spin(
  parts: StockParts,
  role: string,
  profile: number[][],
  count: number,
  angle = 0,
  offset = 0,
  reverse = false
) {
  const points: Point[] = [],
    faces: number[][] = [],
    rings: number[][] = []
  for (let i = 0; i < profile.length; i++) {
    const [r, x] = profile[i]
    if (i && r === profile[0][0] && x === profile[0][1]) {
      rings.push(rings[0])
      continue
    }
    if (r === 0) {
      const pole = points.push([x, -offset * Math.sin(angle), offset * Math.cos(angle)]) - 1
      rings.push(Array(count).fill(pole))
      continue
    }
    rings.push(
      Array.from({ length: count }, (_, j) => {
        const t = (tau * j) / count + angle
        return (
          points.push([x, -r * Math.sin(t) - offset * Math.sin(angle), r * Math.cos(t) + offset * Math.cos(angle)]) - 1
        )
      })
    )
  }
  // The profile with an inward radial normal is the rim barrel, visible inside the tire.
  for (let i = 1; i < rings.length; i++)
    for (let j = 0; j < count; j++) {
      const k = (j + 1) % count
      const q = [...new Set([rings[i - 1][j], rings[i - 1][k], rings[i][k], rings[i][j]])]
      if (q.length >= 3) faces.push(reverse ? q.reverse() : q)
    }
  parts.surface(role, points, faces, (0.6 * 180) / Math.PI)
}
export function buildOmegaWheel(r = 0.47, w = 0.18, addShoulders?: (parts: StockParts) => void) {
  const p = new StockParts(),
    rim = 0.232,
    face = -w * 0.8
  spin(
    p,
    'tyre',
    [
      [rim, -w * 0.8],
      [rim + 0.025, -w * 0.94],
      [r * 0.78, -w * 1.03],
      [r * 0.93, -w],
      [r * 0.985, -w * 0.91],
      [r, -w * 0.74],
      [r, w * 0.74],
      [r * 0.985, w * 0.91],
      [r * 0.93, w],
      [r * 0.78, w * 1.03],
      [rim + 0.025, w * 0.94],
      [rim, w * 0.8]
    ],
    32
  )
  addShoulders?.(p)
  spin(
    p,
    'wheel',
    [
      [rim, w * 0.8],
      [rim - 0.02, w * 0.7],
      [rim - 0.03, face + 0.05],
      [rim - 0.012, face + 0.012],
      [rim, face]
    ],
    24,
    0,
    0,
    true
  )
  spin(
    p,
    'matte',
    [
      [rim - 0.03, face + 0.05],
      [rim * 0.55, face + 0.115],
      [0.095, face + 0.1],
      [0.085, face + 0.055],
      [0, face + 0.055]
    ],
    24
  )
  const inner = rim - 0.028,
    outer = rim + 0.022,
    proud = face - 0.014
  spin(
    p,
    'gloss',
    [
      [inner - 0.004, face + 0.02],
      [inner, proud],
      [outer, proud],
      [outer + 0.005, face + 0.006],
      [inner - 0.004, face + 0.02]
    ],
    24
  )
  for (let k = 0; k < 12; k++)
    spin(
      p,
      'wheel',
      [
        [0, proud - 0.007],
        [0.0075, proud - 0.007],
        [0.009, proud - 0.001],
        [0, proud - 0.001]
      ],
      5,
      (k * tau) / 12,
      (inner + outer) / 2
    )
  for (let k = 0; k < 6; k++) {
    const a = (k * tau) / 6
    for (const twin of [-1, 1]) {
      const l = inner - 0.075,
        y = twin * 0.034,
        z = 0.07 + l / 2
      const rot = new T.Matrix4()
        .makeRotationX(a)
        .multiply(new T.Matrix4().makeRotationFromEuler(new T.Euler(twin * -0.1, -0.22, 0, 'ZYX')))
      const e = new T.Euler().setFromRotationMatrix(rot, 'ZYX')
      p.box(
        'wheel',
        [0.045, 0.03, l],
        [face + 0.052, y * Math.cos(a) - z * Math.sin(a), z * Math.cos(a) + y * Math.sin(a)],
        0,
        [e.x, e.y, e.z],
        0
      )
    }
    spin(
      p,
      'gloss',
      [
        [0, face + 0.03],
        [0.011, face + 0.03],
        [0.013, face + 0.055],
        [0, face + 0.055]
      ],
      6,
      ((k + 0.5) * tau) / 6,
      0.07
    )
  }
  spin(
    p,
    'gloss',
    [
      [0, face + 0.028],
      [0.04, face + 0.028],
      [0.048, face + 0.04],
      [0.048, face + 0.055],
      [0, face + 0.055]
    ],
    16
  )
  return group('omega-wheel', p)
}

function distant(name: string, stations: number, sides: number, spec: OmegaShapeSpec = stockSpec) {
  const p = new StockParts(),
    points: Point[] = [],
    facesByRole: Record<string, number[][]> = { paint: [], gloss: [], accent: [] }
  const ys = [
    ...new Set([
      2.45,
      2.05,
      2.28,
      1.12,
      ...Array.from({ length: stations }, (_, i) => mix(-2.415 - spec.stretch, 2.45, i / (stations - 1)))
    ])
  ].sort((a, b) => b - a)
  const rail = (y: number) => {
    const w = spec.xPlan(Math.min(y, 2.41)),
      az = spec.archHeight(y),
      low = Number.isFinite(az)
        ? Math.max(az, -0.38)
        : y > 2.1
          ? 0
          : y < spec.axles[spec.axles.length - 1] - 0.5
            ? 0.008
            : -0.38
    const well = Number.isFinite(az) ? 0.6 : w - 0.05
    const front = y > 1.12,
      cz = spec.crown(y)
    const t = Math.min(1, Math.max(0, (-1 - y) / 0.32)),
      belt = y < -1.05 ? mix(0.465, 0.53, t * t * (3 - 2 * t)) : 0.465
    const h = hoodBase(y) + 0.03
    return [
      [0, -0.55],
      [0.58, -0.55],
      [well, low],
      [w, low],
      ...(front
        ? [
            [w - 0.04, mix(low, h, 0.7)],
            [w - 0.14, h],
            [0, h + 0.015]
          ]
        : [
            [w - 0.11, belt],
            [0.8, cz - 0.04],
            [0, cz]
          ])
    ]
  }
  const rings = ys.map((y) => {
    const half = rail(y)
    return [
      ...half,
      ...half
        .slice(1, -1)
        .reverse()
        .map(([x, z]) => [-x, z])
    ].map(([x, z]) => points.push([x, y, z]) - 1)
  })
  for (let i = 0; i < rings.length - 1; i++)
    for (let j = 0; j < 12; j++) {
      const k = (j + 1) % 12,
        slot = Math.min(j, 11 - j),
        role = slot < 2 ? 'accent' : slot >= 4 && ys[i] <= 1.12 ? 'gloss' : 'paint'
      facesByRole[role].push([rings[i][j], rings[i][k], rings[i + 1][k], rings[i + 1][j]])
    }
  facesByRole.paint.push([...rings[0]].reverse(), rings[rings.length - 1])
  if (spec.build === 0) {
    for (const [role, faces] of Object.entries(facesByRole)) p.surface(role, points, faces, 40)
  } else {
    // The authored far hull shares its smoothing fans across material boundaries.
    const panels = Object.entries(facesByRole)
    p.surface(
      panels.flatMap(([role, faces]) => faces.map(() => role)),
      points,
      panels.flatMap(([, faces]) => faces),
      40
    )
  }
  const wheel = (spare: boolean, x: number, y: number, z: number) => {
    const r = spare ? 0.445 : spec.wheelRadius,
      half = spare ? 0.14 : Math.max(0.12, spec.wheelHalfWidth - 0.015)
    const sections = [-half, half].map((along) =>
      Array.from({ length: sides }, (_, i): Point => {
        const a = (tau * i) / sides
        return spare
          ? [x + r * Math.sin(a), y + along, z + r * Math.cos(a)]
          : [x + along, y + r * Math.cos(a), z + r * Math.sin(a)]
      })
    )
    const vertices = sections.flat()
    const near = vertices.push(spare ? [x, y - half, z] : [x - half, y, z]) - 1
    const far = vertices.push(spare ? [x, y + half, z] : [x + half, y, z]) - 1
    const faces: number[][] = []
    for (let j = 0; j < sides; j++) {
      const k = (j + 1) % sides
      faces.push([j, k, k + sides, j + sides], [k, j, near], [j + sides, k + sides, far])
    }
    p.surface(spare ? 'gloss' : 'tyre', vertices, faces, 0)
  }
  for (const y of spec.axles) for (const x of [-spec.hubX, spec.hubX]) wheel(false, x, y, spec.restHub)
  wheel(true, 0, -2.55 - spec.stretch, 0.285)
  return group(name, p)
}
export function buildOmegaDistant(spec: OmegaShapeSpec): T.Group[] {
  return [distant('omega-lod1', spec.axles.length === 3 ? 20 : 18, 10, spec), distant('omega-lod2', 7, 6, spec)]
}
export function buildStockMovingParts(): T.Group[] {
  return [...buildGlass(), steering(), buildOmegaWheel()]
}
