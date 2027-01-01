// Authored fixed roof and configuration-specific running gear from blender/omega_class_a.py.
// All stations are in its forward-positive, Z-up frame.
import { doorFront, doorBack } from './driverDoor'
import { glassX } from './omegaGlb'
import { Vector3 } from 'three/webgpu'
import { TRACK_POD_HALF_WIDTH, TRACK_POD_MAX_STEER_DEG, TRACK_POD_TARGET_LENGTH } from '../trackPod'
import { OMEGA_BUILDS, omegaSpareCollider } from './omegaChassis'
import { StockParts, type Point } from './stockGeometry'
import { dIn, fenderBulge, quarterBulge, stockSpec, type OmegaShapeSpec } from './stockShell'

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (x: number, a: number, b: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
export { glassX }
export const stockCrown = stockSpec.crown
/** Front I-bar tips in the drawing frame, where the fixed roof sockets meet it. */
export const FRONT_ROOF_BAR_TIPS = [0.611, -0.194] as const
/** Inside of the side header, outside the rigid edge of the sliding glass. */
export const ROOF_GUIDE_X = 0.738
export const SCREEN_CORNER_Y = 0.733
// Cut the cant rails at the pillar shoulders. Both sides of each joint use
// the same section, so closing the panels restores the continuous roof edge.
// Leave the exposed caps 2 mm proud of the post faces when open.
export const DOOR_HEADERS = [[0.583, 0.28, -0.163], [-0.277, -0.78, -0.981]] as const
/** The two centre bars have the same weather lip above the glass. Their
 * webs stay inside the rigid pane edges for the whole vertical release. */
export function roofBarSection(y: number, z: number, depth: number): Point[] {
  return [
    [-0.039, -depth], [0.039, -depth], [0.039, 0], [0.047, 0],
    [0.043, 0.003], [-0.043, 0.003], [-0.047, 0], [-0.039, 0],
  ].map(([x, dz]) => [x, y, z + dz])
}
/** Rear end of the door belt seal at the forward edge of the C-pillar. */
export const CARGO_SAIL_BELT_Y = -1.016
type Section = readonly (readonly [number, number])[]
/** Outer roof skin datum used by the fixed deck and the rear post cap. */
export function fixedRoofZ(spec: OmegaShapeSpec, x: number, y: number) {
  const spoiler = spec.rear + 0.345
  return spec.crown(y) - 0.02 * (Math.min(Math.abs(x), 0.74) / 0.9) ** 2
    - 0.028 * (1 - smooth(0.72 - y, 0, 0.055))
    - 0.018 * smooth(y, spoiler + 0.04, spoiler)
}

/** Closed inner wings in the same frame as the arch profiles. Each end flares
 * back out past the tyre shoulder to close the view behind the bumper. */
export function innerBody(parts: StockParts, spec: OmegaShapeSpec, hybrid: boolean) {
  const tracks = OMEGA_BUILDS[spec.build].gear === 'tracks'
  const tail = spec.axles[spec.axles.length - 1]
  const nose = spec.axles[0]
  const back = spec.rear + 0.105
  // Half sections from the boxed frame up to the returns under the fenders.
  // Keep the waist inboard of the largest turned tyre at full compression.
  // A rocked track has a flatter, longer swept volume than a tyre.
  const sections: Section = tracks
    ? [[-0.445, 0.27], [0.09, 0.32], [0.16, 0.84], [0.215, 0.84]]
    : [[-0.445, 0.128], [-0.12, 0.302], [0.06, 0.485], [0.137, 0.635], [0.16, 0.84], [0.215, 0.84]]
  for (const frontWell of [true, false]) {
    const aft = frontWell ? 0.64 : back
    const first = frontWell ? nose : tail
    const last = frontWell ? nose : spec.axles[1]
    parts.rings('matte', sections.map(([z, x]) => {
      // The lamp bar wraps around the nose. Neck down the core support
      // behind it so the closing face cannot break through the grille.
      const shoulder = tracks ? x : Math.min(0.84, x + 0.285)
      const fore = frontWell ? mix(2.436, 2.382, smooth(z, -0.26, 0.05)) : -0.66
      const rear = frontWell || tracks ? shoulder : Math.min(0.84, x + 0.155)
      const front = frontWell ? Math.min(0.49, tracks ? x : x + 0.16) : shoulder
      // Keep the six-wheeler's front liner inside its steering sweep. The
      // returns at the bumper and firewall still need their full width.
      const waist = frontWell && spec.build === 3 && z <= spec.archHeight(nose) ? Math.min(x, spec.wellDepth(true)) : x
      return [
        [-rear, aft, z], [rear, aft, z], [waist, first - 0.38, z], [waist, last + 0.38, z],
        [front, fore, z], [-front, fore, z], [-waist, last + 0.38, z], [-waist, first - 0.38, z],
      ]
    }), 32)
  }
  // Wrap the lining up the firewall into the arch. Taper the lower
  // corners for steering. The longer track needs this entire recess.
  if (!tracks) {
    parts.rings('matte', [
      [0.38, 1.085, -0.25], [0.605, 1.126, -0.083],
      [0.716, 1.146, -0.016], [0.825, 1.205, 0.087], [0.84, 1.24, 0.17],
    ].map(([x, y, z]) => [
      [-x, 0.99, z], [x, 0.99, z], [x, y, z], [-x, y, z],
    ]), 32)
  }
  // Two closed channels run through both wells. The lower stamping rises
  // from the rails into the back of the existing silver recovery plate.
  const rail = tracks ? 0.245 : 0.107
  if (hybrid && spec.build === 3) frontDriveHousing(parts, spec, rail)
  for (const side of [-1, 1]) {
    parts.box('gloss', [0.078, 2.28 - back, 0.122], [side * (rail - 0.039), (back + 2.28) / 2, -0.46], 0, [0, 0, 0], 30)
  }
  parts.rings('matte', [[1.94, rail, -0.522], [2.23, rail + 0.06, -0.514], [2.435, 0.305, -0.468]]
    .map(([y, width, floor]) => [
      [-width, y, floor], [width, y, floor], [width, y, -0.402], [-width, y, -0.402],
    ]), 25)
}

export function roofRail(parts: StockParts, spec: OmegaShapeSpec, side: number, stations: readonly number[], removable = false) {
  const spoiler = spec.rear + 0.345, quarter = spec.rear + 0.395
  const half = glassX(0.88) + 0.014
  const section = (y: number, inset = 0) => {
    const deck = smooth(-y, 1.154, 1.34)
    const lip = smooth(y, 0.64, SCREEN_CORNER_Y)
    const width = mix(half, 0.74, smooth(quarter + 0.08 - y, 0, quarter + 0.08 - spoiler))
    const top = fixedRoofZ(spec, 0.74, y) + 0.003 + lip * 0.011
    const foot = mix(spec.crown(y) - 0.095, top - 0.052, deck) + lip * 0.041
    const outer = mix(glassX(foot) + 0.014, width, deck)
    const inner = mix(ROOF_GUIDE_X, width - 0.062, deck)
    return [
      [inner, top - 0.005], [inner + 0.006, top], [outer - 0.026, top - 0.001],
      [outer - 0.014, top - 0.008], [outer, foot + 0.007], [outer - 0.005, foot],
      [inner + 0.014, foot], [inner, foot + 0.012],
    ].map(([x, z]): Point => [
      side * mix(x, (inner + outer) / 2, inset), y, mix(z, (top + foot) / 2, inset),
    ])
  }
  const rings = stations.map(y => section(y))
  if (removable) {
    // Recess the ends 3 mm into their sockets. Only the bevel meets the
    // fixed rail at the parting line, never two overlapping cap faces.
    const front = stations[0], back = stations[stations.length - 1]
    rings[0] = section(front - 0.003)
    rings[rings.length - 1] = section(back + 0.003)
    rings.unshift(section(front + 0.003, 0.14))
    rings.push(section(back - 0.003, 0.14))
  }
  parts.rings('gloss', rings, 38)
}

function fixedRoof(parts: StockParts, spec: OmegaShapeSpec) {
  const spoiler = spec.rear + 0.345,
    quarter = spec.rear + 0.395
  const roofZ = (x: number, y: number) => fixedRoofZ(spec, x, y)
  const across = (y: number, xs: number[], profile: Section) =>
    parts.rings(
      'gloss',
      xs.map((x) => profile.map(([u, v]) => [x, y + u, roofZ(x, y) + v])),
      38,
    )
  // The front lip rolls down over the glass. At the sides it finishes
  // inside the corner radius of the cant rail, above the pillar shoulder.
  parts.rings('gloss', [-0.775, -0.52, -0.26, 0, 0.26, 0.52, 0.775].map(x => {
    const z = roofZ(x, 0.616)
    return [
      [x, 0.616, z - 0.048], [x, SCREEN_CORNER_Y, z - 0.036],
      [x, SCREEN_CORNER_Y, z - 0.017], [x, 0.708, z - 0.003],
      [x, 0.616, z + 0.002],
    ]
  }), 38)
  across(
    -0.267,
    [-0.758, -0.52, -0.26, 0, 0.26, 0.52, 0.758],
    [
      [-0.055, -0.036],
      [0.055, -0.036],
      [0.052, 0.004],
      [-0.052, 0.004],
    ],
  )

  // Each socket bridges from solid header/bow to just above the moving bar.
  // Keep the mouth open below so the bar can drop before it slides.
  const socket = (tip: number, direction: number, back: number, support: number) => {
    const mouth = stockCrown(tip) + 0.006
    const profile: Section = [
      [back, support - 0.014],
      [tip + direction * 0.006, mouth],
      [tip - direction * 0.008, mouth],
      [tip - direction * 0.008, mouth + 0.006],
      [back, Math.max(support + 0.008, mouth + 0.009)],
    ]
    parts.rings('gloss', [-0.046, -0.037, 0.037, 0.046].map((x) => {
      const edge = Math.abs(x) > 0.04
      return profile.map(([y, z], i): Point => [x, y, z - (edge && i >= 3 ? 0.002 : 0)])
    }), 38)
  }
  socket(FRONT_ROOF_BAR_TIPS[0], 1, 0.651, roofZ(0, 0.688))
  socket(FRONT_ROOF_BAR_TIPS[1], -1, -0.245, roofZ(0, -0.267))

  const half = glassX(0.88) + 0.014
  for (const side of [-1, 1]) {
    const [front, rear] = DOOR_HEADERS
    roofRail(parts, spec, side, [SCREEN_CORNER_Y, 0.685, 0.616, front[0]])
    roofRail(parts, spec, side, [front[2], -0.267, rear[0]])
    roofRail(parts, spec, side, [rear[2], -1.154, quarter + 0.1, spoiler + 0.03])
  }

  const spine = [-0.267, -0.317, -0.68, -0.94, -1.194].map(y => roofBarSection(y, roofZ(0, y), 0.032))
  parts.rings('gloss', spine, 38)

  const stations = [
    ...Array.from({ length: 8 }, (_, k) => mix(-1.134, spoiler + 0.08, k / 7)),
    spoiler + 0.02,
    spoiler - 0.055,
    spoiler - 0.075,
  ]
  const deck = stations.map((y, k) => {
    const overhang = Math.max(0, (spoiler + 0.04 - y) / 0.115)
    const hw = mix(half, 0.755, smooth(quarter + 0.08 - y, 0, quarter + 0.08 - spoiler + 0.075))
    const zCentre = roofZ(0, Math.max(y, spoiler)) - 0.01 * overhang
    const zEdge = roofZ(hw * 0.92, Math.max(y, spoiler)) - 0.012 * overhang
    const depth = k === stations.length - 1 ? 0.022 : 0.036 + 0.026 * overhang
    const top: Point[] = [],
      bottom: Point[] = []
    for (const s of [-1, -0.72, -0.34, 0, 0.34, 0.72, 1]) {
      const u = Math.abs(s)
      const z = mix(zCentre, zEdge, u * u) + 0.014 * overhang * smooth(u, 0.28, 0.78) * (1 - 0.35 * smooth(u, 0.85, 1))
      top.push([hw * s, y, z])
      bottom.push([hw * s, y, z - depth * (1 - 0.25 * u * u)])
    }
    return [...top, ...bottom.reverse()]
  })
  parts.rings('gloss', deck, 34, 0, spec.shadeRoof)
}

/** Miter the swept bumper at every bend in plan. The profile width is a perpendicular distance. */
export function planSweep(parts: StockParts, role: string, path: number[][], profile: Section, sharp: number, side?: number) {
  const normals = path.slice(1).map(([x, y], i) => {
    const dx = x - path[i][0],
      dy = y - path[i][1],
      len = Math.hypot(dx, dy)
    return [dy / len, -dx / len]
  })
  parts.rings(
    role,
    path.map(([x, y], i) => {
      const a = normals[Math.max(0, i - 1)],
        b = normals[Math.min(i, normals.length - 1)]
      const length = Math.hypot(a[0] + b[0], a[1] + b[1])
      let nx = (a[0] + b[0]) / length,
        ny = (a[1] + b[1]) / length
      const direction = side === undefined ? Math.sign(-x * nx + (1.6 - y) * ny) : -side
      const scale = direction / Math.max(0.35, nx * a[0] + ny * a[1])
      nx *= scale
      ny *= scale
      return profile.map(([u, z]): Point => [x + u * nx, y + u * ny, z])
    }),
    sharp,
  )
}

type ArchPoint = readonly [number, number]

/** Join adjacent surface roles on the same vertices, including the rolled edge. */
function trimSweep(parts: StockParts, rings: Point[][], roles: readonly string[],
  opening?: { station: number; edge: number }): Point[] | undefined {
  const width = roles.length
  const points = rings.flat()
  const faces = [Array.from({ length: width }, (_, i) => width - 1 - i)]
  const materials = ['matte']
  let rim: Point[] | undefined
  for (let row = 0; row < rings.length - 1; row++) {
    for (let i = 0; i < width; i++) {
      const a = row * width + i, b = row * width + (i + 1) % width
      const face = [a, b, b + width, a + width]
      if (opening?.station === row && opening.edge === i) {
        rim = face.map(j => points[j])
        continue
      }
      faces.push(face)
      materials.push(roles[i])
    }
  }
  faces.push(Array.from({ length: width }, (_, i) => points.length - width + i))
  materials.push('matte')
  // Orient with the first cap. Mirroring a side flips the entire sweep.
  const [o, a, b] = faces[0].map(i => points[i])
  const cross = new Vector3().subVectors(new Vector3(...a), new Vector3(...o))
    .cross(new Vector3(...b).sub(new Vector3(...o)))
  const direction = new Vector3(...rings[1][0]).sub(new Vector3(...rings[0][0]))
  if (cross.dot(direction) > 0) {
    for (const face of faces) face.reverse()
    rim?.reverse()
  }
  parts.surface(materials, points, faces, 44)
  return rim
}

const nominalHubHeight = (spec: OmegaShapeSpec, front: boolean) => {
  const build = OMEGA_BUILDS[spec.build]
  return Math.min(stockSpec.restHub - build.lift + build.travel / 2,
    build.archTop[front ? 0 : 1] - spec.wheelRadius - 0.002)
}

/** Support of a yawed cylindrical tyre along a unit direction in the side plane. */
function tyreSupport(radius: number, halfWidth: number, fore: number, yaw: number) {
  const sine = Math.min(Math.abs(fore) * Math.sin(yaw), halfWidth / Math.hypot(radius, halfWidth))
  return radius * Math.sqrt(1 - sine * sine) + halfWidth * sine
}

// The mounted belt in stockTrackPod.ts runs round unequal idlers. The mount
// scales its full length and seats its bottom, leaving the pivot uncentred.
const mountedBeltCircles = [
  [0, 0, 0.15], [0.603, -0.245, 0.125], [-0.499, -0.3, 0.115],
  [-0.30, -0.354, 0.075], [-0.06, -0.354, 0.075],
  [0.12, -0.354, 0.075], [0.36, -0.354, 0.075],
] as const
const beltThickness = 0.03
const mountedBeltScale = TRACK_POD_TARGET_LENGTH / (0.603 + 0.125 + 0.499 + 0.115 + 2 * beltThickness)

/** Side support of the rocking belt, with the larger idler on either side. */
function podSupport(fore: number, up: number, front: boolean) {
  const scale = TRACK_POD_TARGET_LENGTH / 1.3
  const beltCorner = 0.15 * scale
  // As in the mounted pod, put the belt's lowest point 0.49 m below the pivot.
  const centres: Section = [[0, 0.51 * scale - 0.49], [-0.5 * scale, beltCorner - 0.49],
    [0.5 * scale, beltCorner - 0.49]]
  let support = -Infinity
  for (const steer of [0, TRACK_POD_MAX_STEER_DEG / 2, TRACK_POD_MAX_STEER_DEG]) {
    const yaw = steer * Math.PI / 180
    const along = fore * Math.cos(yaw)
    for (const rock of [-0.5, -0.25, 0, 0.25, 0.5]) {
      const ny = along * Math.cos(rock) + up * Math.sin(rock)
      const nz = up * Math.cos(rock) - along * Math.sin(rock)
      const sideReach = TRACK_POD_HALF_WIDTH * Math.abs(fore) * Math.sin(yaw)
      const radialReach = Math.hypot(ny, nz)
      if (front) {
        // The left pod is mounted half a turn around. Bound both flares
        // by the longer end, including the rolled belt's thickness.
        for (const [y, z, r] of mountedBeltCircles) {
          const foreReach = Math.abs(y * ny) * mountedBeltScale
          const height = (z + 0.459) * mountedBeltScale - 0.49
          const round = (r + beltThickness) * mountedBeltScale * radialReach
          support = Math.max(support, foreReach + height * nz + round + sideReach)
        }
      } else {
        const edge = beltCorner * radialReach + sideReach
        for (const [y, z] of centres) support = Math.max(support, y * ny + z * nz + edge)
      }
    }
  }
  return support
}

function moldedFlare(parts: StockParts, spec: OmegaShapeSpec, arch: readonly ArchPoint[],
  side: number, front: boolean, lip: number) {
  // Keep the original opening polyline. Short stations around a bend round
  // the outside of the lip without cutting a chord across the tyre opening.
  const normals = arch.slice(1).map(([y, z], i): ArchPoint => {
    const dy = y - arch[i][0], dz = z - arch[i][1], length = Math.hypot(dy, dz)
    return [-dz / length, dy / length]
  })
  const stations = arch.flatMap(([y, z], i) => {
    const a = normals[Math.max(0, i - 1)], b = normals[Math.min(i, normals.length - 1)]
    const length = Math.hypot(a[0] + b[0], a[1] + b[1])
    const join = { y, z, ny: (a[0] + b[0]) / length, nz: (a[1] + b[1]) / length }
    if (i === 0 || i === arch.length - 1 || a[0] * b[0] + a[1] * b[1] > 0.984) return [join]
    const prev = arch[i - 1], next = arch[i + 1]
    const before = Math.min(0.24, 0.026 / Math.hypot(y - prev[0], z - prev[1]))
    const after = Math.min(0.24, 0.026 / Math.hypot(y - next[0], z - next[1]))
    return [
      { y: mix(y, prev[0], before), z: mix(z, prev[1], before), ny: a[0], nz: a[1] },
      join,
      { y: mix(y, next[0], after), z: mix(z, next[1], after), ny: b[0], nz: b[1] },
    ]
  })
  const [start] = arch[0], [end] = arch[arch.length - 1]
  const top = Math.max(...arch.map(([, z]) => z))
  const span = end - start
  const relief = spec.build !== 0
  const tracks = spec.build === 2
  const bump = nominalHubHeight(spec, front)
  // Default yaw envelopes used by the mounted probe, including precision creep and crab.
  const yaw = (spec.build === 3 ? (front ? 29 : 11) : (front ? 48 : 22)) * Math.PI / 180
  const profiles = stations.map(({ y, z, ny, nz }) => {
    const t = (y - start) / span
    const lead = smooth(t, 0, 0.17), trail = smooth(1 - t, 0, 0.17)
    const fullness = lead * trail, crown = smooth(z, top - 0.22, top - 0.045)
    const reach = mix(front ? 0.044 : 0.061, 0.106, fullness)
    const xs = spec.xPlan(y) - dIn(z) + fenderBulge(y) + quarterBulge(y)
    const width = Math.max(0.05, lip - xs)
    const stand = width * (0.62 + fullness * 0.22 + crown * 0.15)
    const authored = [-0.024, -0.021, -0.015, -0.002, reach * 0.23,
      reach * 0.50, reach * 0.76, reach * 0.94, reach, reach * 0.66]
    if (!relief) return { xs, stand, offsets: authored }

    // On the shared tandem arch use the nearest axle. The gap between axles
    // stays a single sculpted span, as it does in the shell opening.
    const axle = front || spec.axles.length === 2 || y >= (spec.axles[1] + spec.axles[2]) / 2
      ? spec.axles[front ? 0 : 1] : spec.axles[2]
    const support = tracks ? podSupport(ny, nz, front) : tyreSupport(spec.wheelRadius, spec.wheelHalfWidth, ny, yaw)
    const required = Math.max(authored[0], support - (y - axle) * ny - (z - bump) * nz + 0.012)
    // Pod crossings are at the ends facing the other axle. Leave the
    // bumper-side ends seated and blend the relief in along the opening.
    const opening = tracks ? mix(authored[0], required, smooth((y - axle) * (front ? -1 : 1), 0.35, 0.55)) : required
    // Share the relief across the liner and rolled edge. Keep enough profile
    // depth for the highlight and seat the outer rail into the painted shell.
    const shoulder = Math.max(reach, opening + (reach - authored[0]) * 0.68)
    const offsets = authored.map(offset => mix(opening, shoulder, (offset - authored[0]) / (reach - authored[0])))
    return { xs, stand, offsets }
  })
  // Keep each offset rail moving forward through the tight miter stations.
  // Averaging limits from both directions shares the correction around the bend.
  const rails = profiles[0].offsets.map((_, column) => {
    const raw = stations.map(({ y, ny }, i) => y + ny * profiles[i].offsets[column])
    const lower = raw.slice(), upper = raw.slice()
    for (let i = 1; i < raw.length; i++) {
      const step = (stations[i].y - stations[i - 1].y) * 0.2
      lower[i] = Math.max(raw[i], lower[i - 1] + step)
    }
    for (let i = raw.length - 2; i >= 0; i--) {
      const step = (stations[i + 1].y - stations[i].y) * 0.2
      upper[i] = Math.min(raw[i], upper[i + 1] - step)
    }
    return raw.map((_, i) => (lower[i] + upper[i]) * 0.5)
  })
  const sections = stations.map(({ z, nz }, i) => {
    const { xs, stand, offsets } = profiles[i]
    const height = (column: number) => z + nz * offsets[column]
    const onShell = (column: number) => {
      const fore = rails[column][i], heightAtRail = height(column)
      return spec.xPlan(fore) - dIn(heightAtRail) + fenderBulge(fore) + quarterBulge(fore)
    }
    const point = (column: number, x: number): Point => [side * x, rails[column][i], height(column)]
    return [
      point(0, xs - (relief ? 0.12 : 0.28)), // shallow return on the relieved opening
      point(1, xs + stand * 0.69),
      point(2, xs + stand * 0.9),           // rolled inner edge
      point(3, xs + stand),
      point(4, xs + stand * 0.99),          // convex highlight band
      point(5, xs + stand * 0.81),
      point(6, mix(xs + stand * 0.55, onShell(6), 0.25)),
      point(7, onShell(7) + 0.009),
      point(8, onShell(8) + 0.003),         // narrow shadow seam into painted shoulder
      point(8, onShell(8) - 0.032),
      point(9, xs - (relief ? 0.08 : 0.13)),
    ]
  })
  trimSweep(parts, sections, ['matte', 'matte', 'gloss', 'gloss', 'gloss', 'gloss',
    'gloss', 'matte', 'matte', 'matte', 'matte'])
}

function mudguard(parts: StockParts, foot: ArchPoint, side: number, lip: number, width: number, height: number,
  rearAtHeight?: (z: number) => number, maxOutX = Infinity, minY = -Infinity) {
  const [y, z] = foot
  const outline: Section = [[-0.42, -0.5], [0.36, -0.5], [0.50, -0.18], [0.5, 0.25],
    [0.38, 0.5], [-0.37, 0.5], [-0.5, 0.22], [-0.5, -0.23]]
  // Keep the mudguard flush under the bumper corner / fender arch rather than overhanging into empty air (#1280).
  const clampedLip = Math.min(lip, maxOutX)
  parts.rings('matte', [0, 0.14, 0.53, 0.88, 1].map(t => {
    const w = width * mix(0.86, 0.96, t) * (1 - 0.23 * smooth(t, 0.82, 1))
    const depth = mix(0.017, 0.009, t)
    const heightAtRing = z + (0.08 - t) * height
    const foreAtRing = Math.max(minY, Math.min(y - 0.028 - 0.040 * t, rearAtHeight?.(heightAtRing) ?? Infinity))
    return outline.map(([x, fore]): Point => [
      side * (clampedLip - width * 0.53 + x * w - smooth(t, 0.58, 1) * 0.014),
      foreAtRing + fore * depth,
      heightAtRing,
    ])
  }), 52)
}

/** Rolled bumper end with a recessed lamp cut directly into the corner skin. */
function rearBumperCorner(parts: StockParts, spec: OmegaShapeSpec, side: number) {
  const rearAxle = spec.axles[spec.axles.length - 1]
  const archFoot = spec.arches[1][0][0]
  const tracks = spec.build === 2
  const rearBump = OMEGA_BUILDS[spec.build].archTop[1] - spec.wheelRadius
  const rise = 0.5
  // A supporting plane for the yawed tyre at its highest hub. At the lower
  // edge it retreats from the tyre while the shoulder can close at the arch.
  const wheelReach = Math.hypot(spec.wheelRadius, spec.wheelHalfWidth) * Math.hypot(1, rise)
  const wheelLimit = (z: number) => rearAxle + rise * (z - rearBump) - wheelReach
  // The pod rocks up to 0.5 rad either way. Bound its belt at nominal size
  // by its mounted length, half width, and 0.49 m drop from the pivot.
  const podYaw = TRACK_POD_MAX_STEER_DEG * Math.PI / 180
  const podFore = TRACK_POD_TARGET_LENGTH / 2 * Math.cos(0.5) + 0.49 * Math.sin(0.5)
  const podReach = Math.hypot(podFore, TRACK_POD_HALF_WIDTH)
  const podInboard = stockSpec.hubX + OMEGA_BUILDS[spec.build].outset
    - podFore * Math.sin(podYaw) - TRACK_POD_HALF_WIDTH * Math.cos(podYaw)
  const podLimit = rearAxle - podReach
  const spare = omegaSpareCollider(spec.stretch)
  // Tracks has about 45 mm between the rear collider plane and the pod-side
  // cap limit. Leave 14 mm behind the skin for the 13 mm lamp recess.
  const tracksBack = -spare.center[2] - spare.half[2] + 0.014
  // The Tracks root turns behind the pod while still inboard of its swept
  // width. The rest of that corner stays behind the pod at every height.
  const path: Section = [[tracks ? podInboard - 0.060 : 0.55, 0.015],
    [tracks ? podInboard - 0.034 : 0.742, 0.010], [0.811, 0.025],
    [0.855, 0.046], [0.905, 0.081], [0.951, 0.138], [0.987, 0.213], [1.015, 0.299], [1.026, 0.37]]
  const sections = path.map(([x, y], i) => {
    const prev = path[Math.max(0, i - 1)], next = path[Math.min(path.length - 1, i + 1)]
    const dx = next[0] - prev[0], dy = next[1] - prev[1], len = Math.hypot(dx, dy)
    const tuck = smooth(i, 5, path.length - 1)
    const profile: Section = [
      [0.182, -0.010], [0.046, 0.007], [0.021, 0.003], [0.007, -0.014],
      [0.001, -0.060], [0.004, -0.193], [0.014, -0.306], [0.045, -0.414],
      [0.085, -0.472], [0.182, -0.425],
    ]
    return profile.map(([depth, z]): Point => [
      tracks && i < 2 ? x : x - dy / len * depth * (1 - 0.38 * tuck),
      y + dx / len * depth * (1 - 0.38 * tuck),
      z + (z < -0.22 ? 0.072 : -0.01) * tuck,
    ])
  })
  const sectionReach = sections[0].map((_, j) => Math.max(...sections.map(section => section[j][1])))
  const rings = sections.map((section, i) => section.map(([x, y, z], j): Point => {
    if (tracks && i === 0) return [side * x, spec.rear + y * 0.65, z]
    // Let the tucked upper return land behind the arch foot while the
    // visible edge stops short. The running-gear limit still applies to both.
    const archLimit = archFoot + (j === 0 ? 0.010 : -0.018)
    // Reserve depth for the recessed lamp behind the cap skin as well.
    const limit = Math.min(archLimit, tracks ? podLimit - 0.023 : wheelLimit(z) - 0.023)
    const back = tracks ? tracksBack : Math.min(spec.rear + 0.006, limit - 0.085)
    return [side * x, mix(back, limit, y / sectionReach[j]), z]
  }))
  const rim = trimSweep(parts, rings, ['matte', 'accent', 'gloss', 'gloss', 'accent',
    'accent', 'accent', 'matte', 'matte', 'matte'], { station: 2, edge: 4 })
  if (!rim) return
  const centre = rim.reduce((sum, point) => sum.add(new Vector3(...point)), new Vector3()).multiplyScalar(0.25)
  const normal = new Vector3(...rim[1]).sub(new Vector3(...rim[0]))
    .cross(new Vector3(...rim[2]).sub(new Vector3(...rim[0]))).normalize()
  const inset = (scale: number, depth: number) => rim.map((point): Point =>
    new Vector3(...point).lerp(centre, scale).addScaledVector(normal, -depth).toArray())
  const points = [...rim, ...inset(0.11, 0.007), ...inset(0.23, 0.013)]
  const faces: number[][] = [], roles: string[] = []
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < 4; i++) {
      const a = row * 4 + i, b = row * 4 + (i + 1) % 4
      faces.push([a, b, b + 4, a + 4])
      roles.push(row === 0 ? 'matte' : 'gloss')
    }
  }
  const lensCentre = points.slice(8).reduce((sum, point) => sum.add(new Vector3(...point)), new Vector3())
    .multiplyScalar(0.25).addScaledVector(normal, 0.003)
  points.push(lensCentre.toArray())
  for (let i = 0; i < 4; i++) {
    faces.push([8 + i, 8 + (i + 1) % 4, 12])
    roles.push('tail')
  }
  parts.surface(roles, points, faces, 45)
}

function runningGear(parts: StockParts, spec: OmegaShapeSpec) {
  const { rear, axles, arches } = spec
  const tracks = spec.build === 2,
    offroad = spec.build === 1
  const right = tracks
    ? [
        [0.83, 2.33],
        [0.68, 2.4],
        [0.55, 2.46],
      ]
    : offroad
      ? [
          [0.96, 2.24],
          [0.9, 2.29],
          [0.82, 2.34],
          [0.68, 2.4],
          [0.55, 2.46],
        ]
      : [
          [1.035, 2.09],
          [0.995, 2.19],
          [0.93, 2.27],
          [0.83, 2.33],
          [0.68, 2.4],
          [0.55, 2.46],
        ]
  planSweep(
    parts,
    'accent',
    [
      ...right,
      ...right
        .slice()
        .reverse()
        .map(([x, y]) => [-x, y]),
    ],
    [
      [0, -0.43],
      [0, -0.048],
      [0.008, -0.022],
      [0.02, 0.012],
      [0.24, 0.012],
      [0.24, -0.525],
      [0.07, -0.525],
      [0.014, -0.48],
    ],
    35,
  )
  const lip = Math.max(1.115, spec.hubX + 0.185)
  const rearFlapLimit = offroad ? (z: number) => {
    // The rear flap slopes back from its high attachment as it approaches
    // the swept section of the tyre. Allow for the fore edge of its thickness.
    const aboveHub = Math.max(0, z - nominalHubHeight(spec, false))
    if (aboveHub >= spec.wheelRadius) return Infinity
    const radiusAtHeight = Math.sqrt(spec.wheelRadius ** 2 - aboveHub ** 2)
    return axles[1] - tyreSupport(radiusAtHeight, spec.wheelHalfWidth, 1, 22 * Math.PI / 180) - 0.020
  } : undefined
  for (const side of [-1, 1]) {
    rearBumperCorner(parts, spec, side)
    for (const [i, arch] of arches.entries()) {
      const front = i === 0
      // The front bumper owns the last section ahead of the opening.
      const exposed = front ? arch.filter(([y]) => y < 2.09) : arch
      moldedFlare(parts, spec, exposed, side, front, lip)
      if (!tracks) mudguard(parts, arch[0], side, lip, front ? (offroad ? 0.28 : 0.25) : 0.24, front ? 0.22 : 0.25,
        front ? undefined : rearFlapLimit, front ? Infinity : 1.024, front ? -Infinity : rear + 0.024)
    }
    const margin = tracks || offroad ? 0.24 : 0.08
    const y0 = arches[0][0][0] - margin,
      y1 = arches[1][arches[1].length - 1][0] + margin
    const cy = (y0 + y1) * 0.5
    parts.box('accent', [0.16, y0 - y1, 0.22], [side * 0.93, cy, -0.49], 0.015)
    parts.rings(
      'accent',
      [y1 + 0.06, y0 - 0.06].map((y) =>
        Array.from({ length: 10 }, (_, i): Point => {
          const angle = (i * Math.PI) / 5
          return [side * 1.035 + 0.034 * Math.sin(angle), y, -0.555 + 0.034 * Math.cos(angle)]
        }),
      ),
      40,
    )
    for (const sy of [0.346, -0.65])
      if (y1 + 0.22 < sy && sy < y0 - 0.22) {
        parts.box('matte', [0.12, 0.36, 0.022], [side * 1.05, sy, -0.513], 0.006)
      }
    fixedGlassAndLinks(parts, spec, side)
  }
  const bellyWidth = Math.min(0.54, Math.min(spec.wellDepth(true), spec.wellDepth(false)) - 0.05)
  parts.box('silver', [2 * bellyWidth, 2.07 - rear - 0.34, 0.028], [0, (2.07 + rear + 0.34) / 2, -0.605], 0.008)
}

function cargoSail(parts: StockParts, spec: OmegaShapeSpec, side: number) {
  // The forward edge clears the rear door's drop glass. The aft edge pulls
  // forward into the roof, leaving a broad foot that rolls into the quarter.
  const frontRoofY = -0.983, rearRoofY = -1.243
  const frontTop = stockCrown(frontRoofY), rearTop = spec.crown(rearRoofY)
  const rows = [
    { front: -1.006, rear: -1.514, frontZ: 0.439, rearZ: 0.496, flare: 0.044 },
    { front: CARGO_SAIL_BELT_Y, rear: -1.473, frontZ: 0.487, rearZ: 0.534, flare: 0.024 },
    { front: -1.001, rear: -1.395, frontZ: 0.545, rearZ: 0.562, flare: 0.014 },
    { front: -0.997, rear: -1.343, frontZ: 0.665, rearZ: 0.671, flare: 0.012 },
    { front: frontRoofY, rear: rearRoofY, frontZ: frontTop - 0.115, rearZ: rearTop - 0.115, flare: 0.012 },
    { front: frontRoofY, rear: rearRoofY, frontZ: frontTop - 0.09, rearZ: rearTop - 0.09, flare: 0.010 },
  ]
  const points = rows.flatMap(({ front, rear, frontZ, rearZ, flare }): Point[] => [
    [side * (glassX(frontZ) + flare), front, frontZ],
    [side * (glassX(rearZ) + flare), rear, rearZ],
    [side * (glassX(rearZ) - 0.026), rear, rearZ],
    [side * (glassX(frontZ) - 0.026), front, frontZ],
  ])
  const faces: number[][] = [], roles: string[] = []
  const face = (role: string, loop: number[]) => {
    roles.push(role)
    faces.push(side > 0 ? loop : loop.reverse())
  }
  face('paint', [0, 1, 2, 3])
  for (let row = 0; row < rows.length - 1; row++) {
    const role = row === rows.length - 2 ? 'gloss' : 'paint'
    for (let corner = 0; corner < 4; corner++) {
      const a = row * 4 + corner, b = row * 4 + (corner + 1) % 4
      face(role, [a, a + 4, b + 4, b])
    }
  }
  const last = points.length - 1
  face('gloss', [last, last - 1, last - 2, last - 3])
  parts.surface(roles, points, faces, 36)

  // The cargo pane seats against the aft return, inside the painted face.
  // Use the same edge stations so the pane never extends behind the sail.
  const quarter = spec.rear + 0.395
  const aftPaneY = quarter - 0.02
  const paneTop: Section = [rearRoofY, (rearRoofY + aftPaneY) / 2, aftPaneY]
    .map((y) => [y, spec.crown(y) - 0.115])
  const quarterGlass = [
    ...rows.slice(1, -1).map(({ rear, rearZ }) => [rear, rearZ]),
    ...paneTop.slice(1),
    [quarter - 0.01, 0.534],
  ].map(([y, z]): Point => [side * glassX(z), y, z])
  parts.polygon('glass', side > 0 ? quarterGlass : quarterGlass.reverse())

  // The fixed header starts inside the sail, laps the pane's top edge, and
  // ends inside the D-post. Its upper edge tucks inboard under the deck skin.
  const header: Section = [[-1.144, rearTop - 0.115], ...paneTop]
  parts.rings('matte', header.map(([y, z]) => {
    const paneX = glassX(z), low = z - 0.008
    const high = fixedRoofZ(spec, 0.765, y) - 0.012
    return [
      [paneX + 0.006, low], [0.775, high], [0.756, high], [paneX - 0.011, low],
    ].map(([x, height]): Point => [side * x, y, height])
  }), 38)
}

function fixedGlassAndLinks(parts: StockParts, spec: OmegaShapeSpec, side: number) {
  // Dynamic articulated linkages are always mounted by OmegaLinkage (#1269); do not bake static
  // frozen bars that duplicate or clip through the moving suspension arms on fallback stock bodies.
  cargoSail(parts, spec, side)
}

/** Taper the housing to the rails where a fully turned tyre reaches
 * furthest inward. Keep the whole side profile behind the front wheel. */
function frontDriveHousing(parts: StockParts, spec: OmegaShapeSpec, rail: number) {
  const x = spec.wellDepth(true)
  const axle = spec.axles[0], r = spec.wheelRadius
  const top = spec.archHeight(axle) + 0.04, base = spec.restHub, bottom = base - 0.08
  const profile: Section = [
    [axle - r, top], [axle + r, top],
    [axle + r, base + 0.15], [axle + r - 0.15, bottom],
    [axle - r + 0.12, bottom], [axle - r, base + 0.05],
  ]
  parts.rings('matte', [-1, 1].map(side => profile.map(([y, z]): Point =>
    [side * mix(rail, x, (z - bottom) / (top - bottom)), y, z],
  )), 28)
}

// Close the cut skins with a recessed edge, leaving room under the belt for
// the pane. The fixed return covers the exposed end of the dash when open.
function doorReturns(parts: StockParts, side: number, tracks: boolean) {
  const heights = [-.374, -.30, -.20, -.10, .03, .20, .30, .40, .45]
  const inner = .773
  for (const fixed of [false, true]) {
    parts.rings('matte', heights.map(height => {
      const outer = 1.004 - dIn(height)
      const edge = (width: number, front: boolean): Point => {
        const lip = -doorFront(height, width, tracks)
        const y = fixed ? lip + (front ? .032 : .003) : front ? lip - .004 : -doorBack(width) + .004
        return [side * width, y, height]
      }
      return [edge(inner, false), edge(outer, false), edge(outer, true), edge(inner, true)]
    }), 36)
  }
}

export function buildStockTrim(spec: OmegaShapeSpec = stockSpec, hybrid = false) {
  const parts = new StockParts()
  innerBody(parts, spec, hybrid)
  const roof = new StockParts(true)
  fixedRoof(roof, spec)
  if (hybrid) {
    // The mounted hybrid already has control arms that follow each wheel hub.
    for (const side of [-1, 1]) cargoSail(parts, spec, side)
  } else {
    runningGear(parts, spec)
  }
  const tracks = OMEGA_BUILDS[spec.build].gear === 'tracks'
  for (const side of [-1, 1]) doorReturns(parts, side, tracks)
  const trim = parts.build()
  trim.add(...roof.build().children.slice())
  trim.userData.trackJamb = tracks
  return trim
}
