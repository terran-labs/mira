// Authored fixed roof and configuration-specific running gear from blender/omega_class_a.py.
// All stations are in its forward-positive, Z-up frame.
import { StockParts, type Point } from './stockGeometry'
import { dIn, fenderBulge, quarterBulge, stockSpec, type OmegaShapeSpec } from './stockShell'

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (x: number, a: number, b: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
export const glassX = (z: number) => 0.895 - (0.1 * (z - 0.465)) / 0.41
export const stockCrown = stockSpec.crown
/** Front I-bar tips in the drawing frame, where the fixed roof sockets meet it. */
export const FRONT_ROOF_BAR_TIPS = [0.611, -0.194] as const
type Section = readonly (readonly [number, number])[]
function fixedRoof(parts: StockParts, spec: OmegaShapeSpec) {
  const spoiler = spec.rear + 0.345,
    quarter = spec.rear + 0.395
  function roofZ(x: number, y: number) {
    return (
      spec.crown(y) -
      0.02 * (Math.min(Math.abs(x), 0.74) / 0.9) ** 2 -
      0.028 * (1 - smooth(0.72 - y, 0, 0.055)) -
      0.018 * smooth(y, spoiler + 0.04, spoiler)
    )
  }
  const across = (y: number, xs: number[], profile: Section) =>
    parts.rings(
      'gloss',
      xs.map((x) => profile.map(([u, v]) => [x, y + u, roofZ(x, y) + v])),
      38,
    )
  across(
    0.688,
    [-0.77, -0.55, -0.28, 0, 0.28, 0.55, 0.77],
    [
      [-0.065, -0.045],
      [0.048, -0.025],
      [0.045, 0.008],
      [-0.065, 0.006],
    ],
  )
  across(
    -0.267,
    [-0.78, -0.52, -0.26, 0, 0.26, 0.52, 0.78],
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
    const postCap = (stations: readonly Point[]) => {
      parts.rings('gloss', stations.map(([y, low, high]) => {
        const post = glassX(low), cap = glassX(high)
        return [
          [post - 0.017, low], [post + 0.010, low], [cap + 0.016, high - 0.011],
          [cap + 0.008, high], [cap - 0.015, high], [cap - 0.017, high - 0.009],
        ].map(([x, z]): Point => [side * x, y, z])
      }), 38)
    }
    // The common pillars end below the fixed roof. Join only their tops to
    // the B-pillar bow and the cargo deck, outboard of the sliding panes.
    const bowSeat = roofZ(0.77, -0.267) - 0.006
    postCap([-0.220, -0.245, -0.273].map((y): Point => [y, stockCrown(y) - 0.099, bowSeat]))
    postCap([-1.138, -1.161, -1.196].map((y): Point => {
      const postTop = mix(stockCrown(-0.96), stockCrown(-1.335), (-0.96 - y) / 0.375) - 0.09
      return [y, postTop - 0.010, roofZ(0.77, y) - 0.019]
    }))
    // The fixed side rail begins behind the rear doors, at the cargo deck.
    const rails = [-1.154, quarter + 0.1, spoiler + 0.03].map((y) => {
      const hw = mix(half, 0.74, smooth(quarter + 0.08 - y, 0, quarter + 0.08 - spoiler))
      return [
        [0, -0.052],
        [0.012, -0.006],
        [0.062, 0.002],
        [0.062, -0.03],
        [0.018, -0.052],
      ].map(([u, v]): Point => [side * (hw - u), y, roofZ(hw * 0.94, y) + v])
    })
    parts.rings('gloss', rails, 38)
    parts.box(
      'gloss',
      [0.065, 0.14, 0.095],
      [side * 0.735, spoiler - 0.015, roofZ(0.735, spoiler) - 0.055],
      0.014,
      [0.24, 0, -side * 0.08],
      36,
    )
  }

  const spine = [-0.267, -0.317, -0.68, -1.194].map((y) =>
    [
      [-0.04, -0.032],
      [0.04, -0.032],
      [0.034, 0.004],
      [-0.034, 0.004],
    ].map(([x, v]): Point => [x, y, roofZ(0, y) + v]),
  )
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

function runningGear(parts: StockParts, spec: OmegaShapeSpec) {
  const { rear, axles, arches } = spec,
    quarter = rear + 0.395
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
  const rearTuck = arches[1][0][0] + 0.02
  const lip = Math.max(1.115, spec.hubX + 0.185)
  for (const side of [-1, 1]) {
    const corner = [
      [0.54, 0],
      [0.8, 0],
      [0.85, 0.045],
      [0.92, 0.095],
      [0.955, 0.155],
      [0.985, 0.225],
      [1.015, 0.305],
    ].map(([x, dy]) => [side * x, rear + dy])
    if (!tracks && !offroad) corner.push([side * 1.048, rearTuck])
    planSweep(
      parts,
      'accent',
      corner,
      [
        [0, -0.46],
        [0, -0.007],
        [0.02, 0.008],
        [0.24, 0.008],
        [0.24, -0.5],
        [0.05, -0.5],
      ],
      35,
      side,
    )
    // Sink the lower marker into a straight bumper facet. Its position follows
    // the local rear station for every wheelbase, and only the lens face clears
    // the cladding.
    const [ax, ay] = corner[2], [bx, by] = corner[3]
    const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy)
    const nx = side * dy / length, ny = -Math.abs(dx) / length
    parts.box('tail', [0.035, 0.009, 0.12], [(ax + bx) / 2 - 0.003 * nx, (ay + by) / 2 - 0.003 * ny, -0.1],
      0.002, [0, 0, Math.atan2(dy, dx)])

    for (const [i, arch] of arches.entries()) {
      const curve = arch.filter(([y]) => y < 2.09)
      const axle = i === 0 ? axles[0] : (axles[1] + axles[axles.length - 1]) * 0.5
      const top = Math.max(...arch.map(([, z]) => z))
      const sections = curve.map(([y, z], k) => {
        const prev = curve[Math.max(0, k - 1)],
          next = curve[Math.min(curve.length - 1, k + 1)]
        const dy = next[0] - prev[0],
          dz = next[1] - prev[1],
          len = Math.hypot(dy, dz)
        const sign = (y - axle) * -dz + (z - top + 0.5) * dy < 0 ? -1 : 1
        const xs = spec.xPlan(y) - dIn(z) + fenderBulge(y) + quarterBulge(y)
        const width = Math.max(0.05, lip - xs)
        return [
          [-0.026, -0.28],
          [-0.024, width],
          [0.056, width],
          [0.092, width * 0.35],
          [0.096, -0.12],
        ].map(([out, w]): Point => [side * (xs + w), y - (out * sign * dz) / len, z + (out * sign * dy) / len])
      })
      parts.rings('accent', sections, 35)
      if (tracks) continue
      const flapWidth = offroad ? 0.3 : 0.25
      const [footY, footZ] = arch[0],
        height = i === 0 ? 0.22 : 0.25
      const flap = [0, 1].map((level) => {
        const w = flapWidth * (level ? 1.02 : 0.88)
        return [
          [-0.5, 0.5],
          [0.5, 0.5],
          [0.5, -0.5],
          [-0.5, -0.5],
        ].map(
          ([xx, yy]): Point => [
            side * (lip - flapWidth * 0.52 + xx * w),
            footY - 0.025 + yy * 0.016 - level * 0.022,
            footZ + (0.08 - level) * height,
          ],
        )
      })
      parts.rings('matte', flap, 180, 0.005)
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
    const quarterGlass = [
      [-1.32, 0.534],
      ...[-1.31, (-1.31 + quarter - 0.02) / 2, quarter - 0.02].map((y) => [y, spec.crown(y) - 0.115]),
      [quarter - 0.01, 0.534],
    ].map(([y, z]): Point => [side * glassX(z), y, z])
    parts.polygon('glass', side > 0 ? quarterGlass : quarterGlass.reverse())

    const armLength = Math.max(0.08, spec.hubX - spec.wheelHalfWidth - 0.02 - 0.5)
    if (!tracks)
      for (const y of axles)
        for (const dy of [-0.11, 0.11]) {
          parts.box('silver', [armLength, 0.05, 0.04], [side * (0.5 + armLength / 2), y + dy, spec.restHub - 0.09])
        }
  }
  const bellyWidth = Math.min(0.54, Math.min(spec.wellDepth(true), spec.wellDepth(false)) - 0.05)
  parts.box('silver', [2 * bellyWidth, 2.07 - rear - 0.34, 0.028], [0, (2.07 + rear + 0.34) / 2, -0.605], 0.008)
}

export function buildStockTrim(spec: OmegaShapeSpec = stockSpec) {
  const parts = new StockParts()
  fixedRoof(parts, spec)
  runningGear(parts, spec)
  return parts.build()
}
