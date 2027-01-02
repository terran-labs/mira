import * as T from 'three/webgpu'
import { drain, type SliceStep } from '../../core/sliced'
import { hoodBase, stockSpec, type OmegaShapeSpec } from './stockShell'
import { StockParts, type Point } from './stockGeometry'
import { HEADLAMP_STRIP } from './stockHardware'
import { REAR_GLASS_CROWN, REAR_GLASS_FOOT_Y, REAR_GLASS_FOOT_Z, REAR_GLASS_HEADER_Y, REAR_GLASS_HEADER_Z, ROOF_BAY_Z, ROOF_BOW_Z, SIDE_GLASS_FOOT_Y } from './omegaGlb'
import { DOOR_HEADERS, FRONT_ROOF_BAR_TIPS, glassX, ROOF_GUIDE_X, roofBarSection, roofRail } from './stockTrim'
import { TRACK_POD_HALF_WIDTH, TRACK_POD_LIFT, TRACK_POD_TARGET_LENGTH } from '../trackPod'
import { OMEGA_BUILDS } from './omegaChassis'
import { POD_RADIUS } from './omegaWheels'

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
  // Clear the closed roof and the B-post as the frameless door swings.
  const top = (y: number) => crown(y) - 0.098
  const roofZ = (x: number, y: number) => crown(y) - 0.02 * (x / 0.9) ** 2 - 0.004
  for (const side of [-1, 1]) {
    const frontPane = [
      [0.79, SIDE_GLASS_FOOT_Y],
      ...[1, 2, 3, 4].map((i) => [mix(0.79, 0.6, i / 5), mix(SIDE_GLASS_FOOT_Y, top(0.6), i / 5)]),
      ...[0.6, 0.3, 0, -0.155].map((y) => [y, top(y)]),
      [-0.155, SIDE_GLASS_FOOT_Y]
    ]
    const rearPane = [[-0.265, SIDE_GLASS_FOOT_Y], ...[-0.265, -0.5, -0.75, -0.97].map((y) => [y, top(y)]), [-0.995, SIDE_GLASS_FOOT_Y]]
    for (const profile of [frontPane, rearPane]) {
      const pane = profile.map(([y, z]): Point => [side * glassX(z), y, z])
      sides.polygon('glass', side > 0 ? pane : pane.reverse())
    }
    for (const [start, end] of [
      [0.616, -0.212],
      [-0.322, -1.134]
    ]) {
      const verts: Point[] = [],
        faces: number[][] = []
      for (let layer = 0; layer < 2; layer++)
        for (let i = 0; i < 5; i++)
          for (let j = 0; j < 5; j++) {
            const x = side * [0.043, 0.218, 0.387, 0.713, 0.730][i],
              y = mix(start, end, j / 4)
            const n = new T.Vector3((0.04 * x) / 0.81, -(crown(y + 0.0001) - crown(y - 0.0001)) / 0.0002, 1).normalize()
            // The narrow laminated edge travels inside the pillar and cargo
            // rail clearance. The rear pane stops short of the fixed deck lip.
            const depth = layer * (i === 4 ? 0.017 : 0.016)
            verts.push([x - depth * n.x, y - depth * n.y, roofZ(x, y) - depth * n.z])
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
      // The flexible lip withdraws as the header folds under the pane.
      roof.rings('glass', [0, 0.25, 0.5, 0.75, 1].map(t => {
        const y = mix(start, end, t)
        const inner = roofZ(0.730, y) - 0.002
        const edge = ROOF_GUIDE_X + 0.002
        return [[0.730, inner], [edge, inner - 0.002], [edge, inner - 0.009], [0.730, inner - 0.009]]
          .map(([x, z]): Point => [side * x, y, z])
      }), 35)
    }
  }
  // A shallow crown lets a reflection travel across the liftgate without
  // moving its perimeter, its drop pivot or the closed-glass batch.
  const backPoints: Point[] = [], backFaces: number[][] = []
  for (const v of [0, 0.5, 1]) {
    for (const u of [-1, -0.5, 0, 0.5, 1]) {
      const crown = REAR_GLASS_CROWN * (1 - u * u) * (4 * v * (1 - v))
      backPoints.push([0.7 * u, -mix(REAR_GLASS_FOOT_Z, REAR_GLASS_HEADER_Z, v) - crown, mix(REAR_GLASS_FOOT_Y, REAR_GLASS_HEADER_Y, v)])
    }
  }
  for (let row = 0; row < 2; row++) for (let column = 0; column < 4; column++) {
    const i = row * 5 + column
    backFaces.push([i, i + 1, i + 6, i + 5])
  }
  back.surface('glass', backPoints, backFaces)
  const panels = group('omega-roof', roof)
  for (const pane of panels.children) {
    if (!(pane instanceof T.Mesh)) continue
    const position = pane.geometry.attributes.position
    const uv = new Float32Array(position.count * 2)
    for (let i = 0; i < position.count; i++) {
      if (Math.abs(position.getX(i)) < 0.7305) continue
      uv[i * 2] = 2
      uv[i * 2 + 1] = roofZ(0.727, -position.getZ(i)) - 0.008
    }
    pane.geometry.setAttribute('uv', new T.BufferAttribute(uv, 2))
  }
  return [panels, group('omega-drop-glass-side', sides), group('omega-drop-glass-back', back)]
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

/** The two pairs of side headers and the removable front spine share one opaque draw. */
function movingRoofFrame() {
  const parts = new StockParts(true)
  parts.rings('gloss', [FRONT_ROOF_BAR_TIPS[0], 0.4, 0.05, FRONT_ROOF_BAR_TIPS[1]]
    .map(y => roofBarSection(y, crown(y), 0.025)), 38)
  for (const side of [-1, 1]) {
    for (const stations of DOOR_HEADERS) roofRail(parts, stockSpec, side, stations, true)
  }
  const frame = group('omega-roof-frame', parts)
  for (const mesh of frame.children) {
    if (!(mesh instanceof T.Mesh)) continue
    const position = mesh.geometry.attributes.position
    const uv = new Float32Array(position.count * 2)
    for (let i = 0; i < position.count; i++) {
      // Same bay markers as the distant panels. Store the folded height on
      // the side headers only. The front spine slides as a rigid member.
      const z = position.getZ(i)
      uv[i * 2] = z > ROOF_BOW_Z ? 3 : 2
      if (Math.abs(position.getX(i)) > 0.7) uv[i * 2 + 1] = crown(-z) - 0.042
    }
    mesh.geometry.setAttribute('uv', new T.BufferAttribute(uv, 2))
  }
  return frame
}

/** Revolve the authored wheel profiles about their X axle. Radius zero is a
 * single pole, and closing a profile reuses its first ring. */
function spin(
  parts: StockParts,
  role: string,
  profile: number[][],
  segments: number | readonly number[],
  angle = 0,
  offset = 0
) {
  const points: Point[] = [],
    faces: number[][] = [],
    rings: number[][] = []
  for (let i = 0; i < profile.length; i++) {
    const [r, x] = profile[i]
    const count = typeof segments === 'number' ? segments : segments[i]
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
  for (let i = 1; i < rings.length; i++) {
    const a = rings[i - 1], b = rings[i]
    if (a.length !== b.length) {
      // The barrel keeps the full bead ring at each end and halves its
      // resolution inside. Fan each pair into its recessed neighbour.
      const aIsDense = a.length > b.length
      const dense = aIsDense ? a : b
      const sparse = aIsDense ? b : a
      for (let j = 0; j < sparse.length; j++) {
        const k = (j + 1) % sparse.length
        const first = dense[j * 2], mid = dense[j * 2 + 1], last = dense[k * 2]
        for (const face of [[first, mid, sparse[j]], [mid, sparse[k], sparse[j]], [mid, last, sparse[k]]])
          faces.push(aIsDense ? face : face.reverse())
      }
      continue
    }
    const count = a.length
    for (let j = 0; j < count; j++) {
      const k = (j + 1) % count
      const q = [...new Set([a[j], a[k], b[k], b[j]])]
      if (q.length >= 3) faces.push(q)
    }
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
    24
  )
  addShoulders?.(p)
  // Run from the inboard bead to the street so the barrel faces the axle.
  // Both sides of the recess meet that same ring behind the spokes.
  const throat = [rim - 0.03, face + 0.08]
  spin(
    p,
    'wheel',
    [
      [rim, w * 0.8],
      throat,
      [rim, face]
    ],
    [24, 12, 24]
  )
  // Closed solid hub backing dish: outboard face (-X, visible through spokes) and inboard back
  // face (+X, visible from under-body angles) seated cleanly inside the inner rim barrel (#1280).
  spin(
    p,
    'matte',
    [
      [0, face + 0.055],
      throat,
      [0, face + 0.1]
    ],
    12
  )
  const inner = rim - 0.028,
    outer = rim + 0.022,
    proud = face - 0.014
  spin(
    p,
    'gloss',
    [
      [inner, proud],
      [outer, proud],
      [outer + 0.005, face + 0.006],
      [inner, proud]
    ],
    12
  )
  for (let k = 0; k < 12; k++)
    spin(
      p,
      'wheel',
      [
        [0, proud - 0.007],
        [0.009, proud - 0.001],
        [0, proud - 0.001]
      ],
      4,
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
        [0.013, face + 0.055],
        [0, face + 0.055]
      ],
      4,
      ((k + 0.5) * tau) / 6,
      0.07
    )
  }
  spin(
    p,
    'gloss',
    [
      [0, face + 0.028],
      [0.046, face + 0.028],
      [0.048, face + 0.055],
      [0, face + 0.055]
    ],
    8
  )
  return group('omega-wheel', p)
}

function distant(name: string, stations: number, sides: number, spec: OmegaShapeSpec, silhouette = false) {
  const p = new StockParts(),
    points: Point[] = [],
    facesByRole: Record<string, number[][]> = { paint: [], gloss: [], matte: [], accent: [], silver: [], head: [], farlens: [] }
  const tail = -2.415 - spec.stretch
  const [front, back] = spec.arches
  const sillFront = front[0][0], sillBack = back[back.length - 1][0]
  // Sample the wheel openings themselves. The two rear wheels on the long truck
  // share a single opening, but both axle stations must clear their tyres.
  const ys = [...new Set([
    2.45, 2.28, HEADLAMP_STRIP.start, 1.12, sillFront, sillBack, back[0][0], ...spec.axles, tail,
    ...(silhouette ? [] : [
      2.05, ...spec.arches.flatMap(arch => arch.map(([y]) => y).filter(y => y < 2.09)),
      ...Array.from({ length: stations - 2 }, (_, i) => mix(tail, 2.45, (i + 1) / (stations - 1)))
    ])
  ])].sort((a, b) => b - a)
  // Stop the painted shell at the belt. The windscreen and side panes meet
  // above it, so the bonnet never samples the much higher roof profile.
  const rings = ys.map(y => {
    const w = spec.xPlan(Math.min(y, 2.41))
    const nose = y >= HEADLAMP_STRIP.start, rear = y < back[0][0]
    const arch = spec.archHeight(y)
    const low = y > front[front.length - 1][0] ? 0 : rear ? 0.008 : Math.max(arch, -0.38)
    const lip = Number.isFinite(arch) ? Math.max(1.115, spec.hubX + 0.185) : w
    const hood = hoodBase(y) + 0.03, belt = beltHeight(y)
    const half = [
      [0.49, -0.55],
      nose || rear ? [w - 0.055, -0.43] : [0.6, low],
      nose || rear ? [w + 0.008, -0.37] : [lip, low],
      nose || rear ? [w, low] : [lip - 0.012, low + 0.085],
      y > 1.12 ? [w - 0.04, mix(low, hood, 0.7)] : [w - 0.11, belt],
      y >= 1.12 ? [w - 0.14, hood + 0.014] : [0.8, belt + 0.006]
    ]
    return [...half, ...half.slice().reverse().map(([x, z]) => [-x, z])]
      .map(([x, z]) => points.push([x, y, z]) - 1)
  })
  // Cut lenses into the shell itself. Overlaid faces flicker as depth precision
  // falls with distance. Preserve the ring winding on both sides of the truck.
  const lensEnds = (ring: number[], j: number, bottom: number, top: number) => {
    const a = points[ring[j]], b = points[ring[j + 1]]
    const cut = (z: number) => points.push([mix(a[0], b[0], (z - a[2]) / (b[2] - a[2])), a[1], z]) - 1
    return a[2] < b[2] ? [cut(bottom), cut(top)] : [cut(top), cut(bottom)]
  }
  for (let i = 0; i < rings.length - 1; i++)
    for (let j = 0; j < 12; j++) {
      const k = (j + 1) % 12,
        slot = Math.min(j, 10 - j),
        role = slot < 2 ? 'matte'
          : slot === 2 ? 'accent'
          : slot === 5 && ys[i] <= 1.12 ? 'gloss' : 'paint'
      if (slot === 3 && ys[i + 1] >= HEADLAMP_STRIP.start) {
        const { height, halfHeight } = HEADLAMP_STRIP
        const [a, b] = lensEnds(rings[i], j, height - halfHeight, height + halfHeight)
        const [c, d] = lensEnds(rings[i + 1], j, height - halfHeight, height + halfHeight)
        facesByRole.paint.push([rings[i][j], a, c, rings[i + 1][j]], [b, rings[i][k], rings[i + 1][k], d])
        facesByRole.head.push([a, b, d, c])
      } else facesByRole[role].push([rings[i][j], rings[i][k], rings[i + 1][k], rings[i + 1][j]])
    }
  // The two rear uprights follow the end cap, including Leviathan's longer bay.
  const rear = rings[rings.length - 1]
  const inset = (id: number, width: number) => {
    const [x, y, z] = points[id]
    return points.push([x - Math.sign(x) * width, y, z]) - 1
  }
  const cap = rear.flatMap((id, j) => {
    if (j < 3 || j > 8) return []
    if (j !== 3 && j !== 7) return [id]
    const [a, b] = lensEnds(rear, j, 0.079, 0.429)
    // The whole opening is lit, and dimmed by its own material (FAR_LAMPS). A bright
    // thin edge has the same light on paper, but a phone draws none of it.
    const innerA = inset(a, 0.1), innerB = inset(b, 0.1)
    facesByRole.farlens.push([a, b, innerB, innerA])
    return [id, a, innerA, innerB, b]
  })
  const nose = rings[0]
  // Carry the two white bars around the corners into the grille. From
  // three quarters the further bar would otherwise be almost edge on.
  const { height, halfHeight } = HEADLAMP_STRIP
  const frontHalf = 2 * halfHeight
  const [r0, r1] = lensEnds(nose, 3, height - frontHalf, height + frontHalf)
  const [l1, l0] = lensEnds(nose, 7, height - frontHalf, height + frontHalf)
  const [a, b, c, d] = [r0, r1, l1, l0].map(id => inset(id, 0.24))
  facesByRole.head.push([r0, a, b, r1], [d, l0, l1, c])
  facesByRole.gloss.push([nose[3], nose[8], l0, r0], [a, d, c, b], [r1, l1, nose[7], nose[6], nose[5], nose[4]])
  facesByRole.silver.push([nose[0], nose[11], nose[10], nose[1]])
  facesByRole.accent.push([nose[1], nose[10], nose[9], nose[8], nose[3], nose[2]],
    [...rear.slice(8), ...rear.slice(0, 4)])
  facesByRole.paint.push(cap)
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
    const faces: number[][] = []
    for (let j = 0; j < sides; j++) {
      const k = (j + 1) % sides
      faces.push([j, k, k + sides, j + sides])
    }
    const first = sections[0].map((_, i) => sides - 1 - i)
    const last = sections[1].map((_, i) => sides + i)
    if (spare) {
      // The dark wrap continues onto the back of the spare. Colour the cap
      // in its own plane so the pressings cannot fight it for depth.
      p.surface('gloss', vertices, [...faces, last], 0)
      if (silhouette) {
        // The grip is below a pixel here. Keep the two dark ends of the hexagon.
        p.surface(['matte', 'paint', 'matte'], vertices, [[0, 5, 1], [1, 5, 4, 2], [2, 4, 3]], 0)
      } else {
        // The shared rear sculpt's 389 mm pressing, with the finger recess
        // between its two painted panels (sculptexterior.py, spare).
        const row = (height: number, halfWidth: number) =>
          [-halfWidth, halfWidth].map(dx => vertices.push([x + dx, y - half, z + height]) - 1)
        const [topL, topR] = row(.205, .31), [gripL, gripR] = row(.01, .38)
        const [lipL, lipR] = row(-.04, .38), [baseL, baseR] = row(-.275, .275)
        p.surface('matte', vertices, [
          [0, 9, 8, 7, 6, 5, baseL, lipL, gripL, topL], [0, topR, gripR, lipR, baseR, 5, 4, 3, 2, 1],
          [0, topL, topR], [5, baseR, baseL], [gripL, lipL, lipR, gripR],
        ], 0)
        p.surface('paint', vertices, [[topL, gripL, gripR, topR], [lipL, baseL, baseR, lipR]], 0)
      }
    } else {
      p.surface('tyre', vertices, [...faces, first, last], 0)
      if (!silhouette) {
        const edge = x + Math.sign(x) * (half - 0.005)
        p.rings('wheel', [edge, edge + Math.sign(x) * 0.023].map(u =>
          sections[0].map(([, v, w]): Point => [u, mix(y, v, 0.55), mix(z, w, 0.55)])), 0)
      }
    }
  }
  if (spec.build === 2) {
    const length = TRACK_POD_TARGET_LENGTH / 2
    const hubY = stockSpec.restHub - TRACK_POD_LIFT
    const outline = [
      [-length, -0.31], [-length * 0.79, -POD_RADIUS], [length * 0.86, -POD_RADIUS],
      [length, -0.26], [0.04, 0.22], [-0.18, 0.16]
    ]
    for (const axle of spec.axles) for (const side of [-1, 1]) {
      const x = side * (stockSpec.hubX + OMEGA_BUILDS[2].outset)
      p.rings('tyre', [-TRACK_POD_HALF_WIDTH, TRACK_POD_HALF_WIDTH].map(offset =>
        outline.map(([along, height]): Point => [x + offset, axle + along, hubY + height])
      ), 0)
    }
  } else {
    for (const y of spec.axles) for (const x of [-spec.hubX, spec.hubX]) wheel(false, x, y, spec.restHub)
  }
  wheel(true, 0, -2.55 - spec.stretch, 0.285)
  // The panes share the opaque trim slot. The feet follow the door belt
  // while their tops follow the roofline.
  const gate = -REAR_GLASS_FOOT_Z - spec.stretch
  const header = -REAR_GLASS_HEADER_Z - spec.stretch
  // Position of the foot and header, then the panel behind that station.
  const cabin: [number, number, string][] = [
    [1.12, 0.715, 'gloss'],
    [0.8, 0.64, 'gloss'],
    [-0.18, -0.18, 'matte'],
    [-0.265, -0.265, 'gloss'],
    [-0.995, -0.983, 'paint'],
    [-1.473, -1.243, 'gloss'],
    [gate, header, 'gloss']
  ]
  const roofEdge = (y: number) => y === 0.715 ? 0.915 : spec.crown(y) - 0.022
  const panes = cabin.map(([foot, top], i) => {
    const base = i === 0 ? 0.49 : beltHeight(foot) - 0.012
    const edge = i === 0 ? 0.865 : foot === gate ? 0.75 : glassX(base)
    const height = roofEdge(top)
    return [[edge, foot, base], [0.76, top, height], [-0.76, top, height], [-edge, foot, base]] as Point[]
  })
  p.polygon('gloss', [...panes[0]].reverse())
  p.polygon('gloss', panes[panes.length - 1])
  // Group each row of roof markers into one strip. Wrap the rear light
  // from the markers on the crown to the brake light below the lip.
  // Wider than the markers, and dimmed to their light (FAR_LAMPS).
  const spoiler = spec.rear + 0.345, z = spec.crown(spoiler)
  const lip = spoiler - 0.055, ridge = spoiler + 0.04
  p.polygon('farbar', [[0.26, lip, z - 0.055], [0.26, ridge, z + 0.01], [-0.26, ridge, z + 0.01], [-0.26, lip, z - 0.055]])
  p.polygon('faramber', [[0.26, 0.746, 0.895], [-0.26, 0.746, 0.895], [-0.26, 0.69, 0.955], [0.26, 0.69, 0.955]])
  const windows = new StockParts()
  for (let i = 1; i < panes.length; i++) {
    const a = panes[i - 1], b = panes[i], role = cabin[i - 1][2]
    const part = i === 2 || i === 4 ? windows : p
    part.polygon(role, [a[0], a[1], b[1], b[0]])
    part.polygon(role, [a[2], a[3], b[3], b[2]])
  }
  const deck = (front: number, back: number, left: number, right: number) => {
    p.polygon('gloss', [[left, front, roofEdge(front)], [left, back, roofEdge(back)],
      [right, back, roofEdge(back)], [right, front, roofEdge(front)]])
  }
  const [forward, aft] = ROOF_BAY_Z.map(z => -z)
  if (!silhouette) {
    for (const side of [-1, 1]) {
      p.box('paint', [0.22, 0.135, 0.18], [side * 1.07, 0.67, 0.526])
      p.box('gloss', [0.16, 0.08, 0.08], [side * 0.96, 0.67, 0.46])
      for (const y of [-0.064, -0.82]) p.box('matte', [0.055, 0.185, 0.04], [side * 0.946, y, 0.302])
      p.box('accent', [0.18, sillFront - sillBack, 0.22], [side * 0.97, (sillFront + sillBack) / 2, -0.49], 0, [0, 0, 0], 0)
    }
  }
  deck(0.715, forward + 0.41, -0.76, 0.76)
  deck(forward - 0.41, aft + 0.41, -0.76, 0.76)
  // The rear spine bridges the bow and deck even in silhouette.
  p.box('gloss', [0.08, 0.84, 0.034], [0, aft, spec.crown(aft) - 0.015])
  deck(aft - 0.41, -1.243, -0.76, 0.76)
  deck(-1.243, header, -0.76, 0.76)
  if (!silhouette) {
    // Silver skid plate and the dark bumper stand ahead of the grille.
    p.box('accent', [1.89, 0.32, 0.412], [0, 2.305, -0.203], 0.028)
    p.box('silver', [1.15, 0.115, 0.217], [0, 2.425, -0.296], 0.015)
    p.box('accent', [1.91, 0.24, 0.34], [0, tail + 0.05, -0.189], 0.022)
  }
  const result = group(name, p)
  const moving = (parts: StockParts, marker: number) => {
    for (const child of [...parts.build().children]) {
      if (!(child instanceof T.Mesh)) continue
      // These untextured faces carry their bay marker through mergeStatic's UV
      // channel. The mounted LOD can animate them in its existing packed draw.
      const uv = new Float32Array(child.geometry.attributes.position.count * 2)
      for (let i = 0; i < uv.length; i += 2) uv[i] = marker
      child.geometry.setAttribute('uv', new T.BufferAttribute(uv, 2))
      result.add(child)
    }
  }
  moving(windows, 4)
  for (const [bay, centre] of ROOF_BAY_Z.entries()) {
    const cover = new StockParts()
    cover.box('gloss', [1.52, 0.82, 0.018], [0, -centre, spec.crown(-centre) - 0.016], 0, [0, 0, 0], 0)
    moving(cover, bay + 2)
  }
  return result
}

function beltHeight(y: number): number {
  const t = Math.min(1, Math.max(0, (-1 - y) / 0.32))
  return y < -1.05 ? mix(0.465, 0.53, t * t * (3 - 2 * t)) : 0.465
}
export function buildOmegaDistant(spec: OmegaShapeSpec): T.Group[] {
  return drain(omegaDistantSteps(spec))
}
/** Both distant builds, with a pause between them (#866). */
export function* omegaDistantSteps(spec: OmegaShapeSpec): Generator<SliceStep, T.Group[]> {
  const near = distant('omega-lod1', spec.axles.length === 3 ? 20 : 18, 10, spec)
  yield
  return [near, distant('omega-lod2', 3, 6, spec, true)]
}
/** Glass, roof bar, steering wheel and road wheel, with a pause after each (#866). */
export function* stockMovingPartSteps(): Generator<SliceStep, T.Group[]> {
  const glass = buildGlass()
  yield
  const frame = movingRoofFrame()
  yield
  const wheel = steering()
  yield
  return [...glass, frame, wheel, buildOmegaWheel()]
}
