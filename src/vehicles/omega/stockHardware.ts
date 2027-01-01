import { ShapeUtils, Vector2, Vector3, type Group } from 'three/webgpu'
import { drain, type SliceStep } from '../../core/sliced'
import { StockParts, type Point } from './stockGeometry'
import { dIn, hermite, quarterBulge, stockSpec, xPlan } from './stockShell'
import { CARGO_SAIL_BELT_Y, fixedRoofZ, glassX, planSweep, SCREEN_CORNER_Y, stockCrown } from './stockTrim'
import { REAR_GLASS_CROWN, REAR_GLASS_FOOT_Z, REAR_GLASS_WIPER_Y } from './omegaGlb'

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const steps = (n: number) => Array.from({ length: n }, (_, i) => i / (n - 1))
const sides = [-1, 1]

function frontQuad(p: StockParts, role: string, left: number, right: number,
  bottom: number, top: number, y: number, topY = y) {
  p.polygon(role, [[right, y, bottom], [left, y, bottom], [left, topY, top], [right, topY, top]])
}

const grilleLetters = [
  ['#####', '#...#', '#...#', '#...#', '#####'],
  ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
  ['#####', '#....', '####.', '#....', '#####'],
  ['#####', '#....', '#.###', '#...#', '#####'],
  ['#####', '#...#', '#####', '#...#', '#...#'],
]

function grilleWordmark(p: StockParts, hybrid: boolean) {
  const pitch = hybrid ? 0.160 : 0.228
  const pixel = hybrid ? 0.009 : 0.013
  const height = hybrid ? 0.173 : 0.143
  for (const [i, rows] of grilleLetters.entries()) {
    const cx = (2 - i) * pitch
    if (!hybrid) p.box('silver', [0.216, 0.024, 0.12], [cx, 2.377, height], 0.005)
    for (const [rowIndex, row] of rows.entries())
      for (const run of row.matchAll(/#+/g)) {
        const right = cx + (2.5 - run.index) * pixel
        const left = right - run[0].length * pixel
        const top = height + (2.5 - rowIndex) * pixel
        frontQuad(p, 'head', left, right, top - pixel, top, hybrid ? 2.400 : 2.393)
      }
  }
}

/** Dark upper optic frame, with the identity above six separate recessed light bars. */
function grilleHousing(p: StockParts) {
  frontQuad(p, 'matte', -0.568, 0.568, 0.078, 0.207, 2.384)
  frontQuad(p, 'gloss', -0.568, 0.568, 0.196, 0.212, 2.398, 2.414)
  frontQuad(p, 'gloss', -0.568, 0.568, 0.142, 0.152, 2.418, 2.398)
  frontQuad(p, 'gloss', -0.568, 0.568, 0.078, 0.108, 2.413, 2.418)
  const pitch = 0.184
  let previous = -0.568
  for (let slot = 0; slot < 6; slot++) {
    const x = (slot - 2.5) * pitch
    const left = x - 0.081, right = x + 0.081
    frontQuad(p, 'gloss', previous, left, 0.108, 0.142, 2.418)
    p.surface('matte', [
      [right, 2.418, 0.108], [left, 2.418, 0.108], [left, 2.418, 0.142], [right, 2.418, 0.142],
      [right - 0.006, 2.399, 0.113], [left + 0.006, 2.399, 0.113],
      [left + 0.006, 2.399, 0.137], [right - 0.006, 2.399, 0.137],
    ], [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], [4, 5, 6, 7]], 25)
    // The narrow silver edges read as the framed optic's long chamfers.
    frontQuad(p, 'silver', left + 0.008, right - 0.008, 0.114, 0.117, 2.401, 2.405)
    frontQuad(p, 'head', left + 0.008, right - 0.008, 0.117, 0.133, 2.405)
    frontQuad(p, 'silver', left + 0.008, right - 0.008, 0.133, 0.136, 2.405, 2.401)
    previous = right
  }
  frontQuad(p, 'gloss', previous, 0.568, 0.108, 0.142, 2.418)
}

export const HEADLAMP_STRIP = { start: 2.195, height: 0.143, halfHeight: 0.026 } as const

function lights(p: StockParts, hybrid: boolean, tracks: boolean) {
  const { height: bar, halfHeight } = HEADLAMP_STRIP
  // The front track at full bump and rock passes below the fog lens.
  const lowerBezelLift = tracks ? 0.017 : 0
  const flush = (side: number, y: number) => [side * (xPlan(y) - (xPlan(y) > 0.571 ? dIn(bar) : 0)), y]
  const corner = [2.15, 2.2, 2.25, 2.3, 2.35, 2.41].map((y) => flush(1, y))
  planSweep(
    p,
    'gloss',
    [
      ...corner,
      ...corner
        .slice()
        .reverse()
        .map(([x, y]) => [-x, y]),
    ],
    [
      [0, 0.05],
      [0, 0.076],
      [0.045, 0.076],
      [0.045, 0.21],
      [0, 0.21],
      [0, 0.236],
      [0.085, 0.236],
      [0.085, 0.05],
    ],
    20,
  )
  if (hybrid) grilleHousing(p)
  grilleWordmark(p, hybrid)
  for (const side of sides) {
    const path = [HEADLAMP_STRIP.start, 2.25, 2.3, 2.35, 2.385, 2.41].map((y) => flush(side, y))
    planSweep(
      p,
      hybrid ? 'gloss' : 'silver',
      path,
      [
        [0.021, bar - 0.06],
        [0.021, bar + 0.06],
        [0.041, bar + 0.06],
        [0.041, bar - 0.06],
      ],
      20,
    )
    planSweep(
      p,
      'head',
      path,
      [
        [0.014, bar - halfHeight],
        [0.014, bar + halfHeight],
        [0.021, bar + halfHeight],
        [0.021, bar - halfHeight],
      ],
      20,
    )
    planSweep(
      p,
      'amber',
      [2.154, 2.17, 2.186].map((y) => flush(side, y)),
      [
        [0.025, bar - 0.03],
        [0.025, bar + 0.03],
        [0.041, bar + 0.03],
        [0.041, bar - 0.03],
      ],
      20,
    )
    if (!hybrid) p.box('silver', [0.39, 0.022, 0.2], [side * 0.395, 2.472, -0.345], 0.006)
    frontRecoveryLoop(p, side * 0.51, hybrid)
    const nx = (side * 0.52) / Math.hypot(0.52, 0.85),
      ny = 0.85 / Math.hypot(0.52, 0.85)
    const at = (depth: number, dx: number, dz: number): Point => [
      side * 0.78 + nx * (depth + 0.016) + dx * ny,
      2.355 + ny * (depth + 0.016) - dx * nx,
      -0.13 + dz,
    ]
    const turn: Point = [0, 0, -side * Math.atan2(0.52, 0.85)]
    for (const dz of [-0.045 + lowerBezelLift, 0.045]) {
      p.box('gloss', [0.21, 0.022, 0.014], at(0.006, 0, dz), 0, turn)
    }
    for (const dx of [-0.098, 0.098]) {
      p.box('gloss', [0.014, 0.022, 0.104 - lowerBezelLift], at(0.006, dx, lowerBezelLift / 2), 0, turn)
    }
    p.box('matte', [0.19, 0.008, 0.076], at(-0.004, 0, 0), 0, turn)
    if (tracks) {
      // Compact matte mounting hanger (+12 tris/side, +24 total) tying the fog bezel back and up
      // into the relieved Tracks upper bumper shelf (#789). Bottom stays at z >= -0.092 (+85 mm
      // above the -0.177 full-bump/rock belt crown) and all rear corners bury 17..23 mm inside the bumper.
      const hangerPoints: Point[] = [
        at(-0.002, -side * 0.085, 0.038),
        at(-0.002, side * 0.040, 0.038),
        at(-0.002, side * 0.040, 0.051),
        at(-0.002, -side * 0.085, 0.051),
        at(-0.076, -side * 0.085, 0.044),
        at(-0.056, side * 0.030, 0.052),
        at(-0.026, side * 0.038, 0.074),
        at(-0.042, -side * 0.085, 0.074),
      ]
      const hangerFaces = [
        [3, 2, 1, 0],
        [4, 5, 6, 7],
        [7, 6, 2, 3],
        [1, 5, 4, 0],
        [2, 6, 5, 1],
        [4, 7, 3, 0],
      ]
      p.surface(
        'matte',
        hangerPoints,
        side < 0 ? hangerFaces.map(([a, b, c, d]) => [a, d, c, b]) : hangerFaces,
        25,
      )
    }
    p.box('fog', [0.15, 0.01, 0.034], at(0.002, 0, 0), 0.003, turn)
  }
  p.box('gloss', [0.92, 0.028, 0.018], [0, 2.412, 0.015])
  if (hybrid) {
    frontQuad(p, 'matte', -0.515, 0.515, -0.239, -0.064, 2.478, 2.472)
    for (const z of [-0.198, -0.163, -0.128, -0.093]) {
      frontQuad(p, 'gloss', -0.493, 0.493, z, z + 0.010, 2.487, 2.479)
    }
    frontBashPlate(p, tracks)
    return
  }
  p.box('matte', [0.92, 0.014, 0.16], [0, 2.469, -0.13])
  for (let k = 0; k < 5; k++) p.box('gloss', [0.88, 0.016, 0.012], [0, 2.476, -0.185 + k * 0.028], 0.003)
  p.box('silver', [1.16, 0.1, 0.028], [0, 2.42, -0.45], 0.008)
  p.box('silver', [0.86, 0.44, 0.024], [0, 2.24, -0.515], 0.008, [0.28, 0, 0])
}

/** One satin stamping with a closed silver rim around each black shackle pocket. */
function frontBashPlate(p: StockParts, tracks: boolean) {
  const right = [
    [0, -0.263], [0.389, -0.263], [0.446, -0.252], [0.586, -0.252],
    [0.612, -0.278], [0.612, -0.435], [0.582, -0.473], [0.483, -0.485],
    [0, -0.490],
  ]
  const outline = [
    ...right, ...right.slice(1, -1).reverse().map(([x, z]) => [-x, z]),
  ].map(([x, z]) => new Vector2(x, z))
  const pocket = (inset: number) => {
    const left = 0.430 + inset, right = 0.592 - inset
    const top = -0.282 - inset, bottom = -0.459 + inset
    const cut = 0.012 - inset / 2
    return [
      [left + cut, top], [right - cut, top], [right, top - cut], [right, bottom + cut],
      [right - cut, bottom], [left + cut, bottom], [left, bottom + cut], [left, top - cut],
    ].map(([x, z]) => new Vector2(x, z))
  }
  const mirror = (loop: Vector2[]) => loop.map(({ x, y }) => new Vector2(-x, y)).reverse()
  const width = outline.length
  const faceY = tracks ? 2.505 : 2.489
  const edgeY = tracks ? 2.499 : 2.481
  // At nominal size the turned, rocked belt stays aft of the thin outer
  // jambs. Step their backs forward while the middle seats on the bumper.
  const backY = (x: number) => tracks ? 2.428 + Math.max(0, Math.abs(x) - 0.420) * 0.36 : 2.428
  const points: Point[] = [
    ...outline.map(({ x, y }): Point => [x, backY(x), y + 0.010]),
    ...outline.map(({ x, y }): Point => [x, edgeY, y]),
    ...outline.map(({ x, y }): Point => [x * 0.994, faceY, y + 0.004]),
  ]
  const faces: number[][] = [], roles: string[] = []
  const face = (ids: number[], role = 'silver') => {
    faces.push(ids)
    roles.push(role)
  }
  const bridge = (from: number, to: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count
      face([from + i, from + j, to + j, to + i])
    }
  }
  // Split the back at the middle so each half follows the outboard depth taper.
  const backRight = outline.slice(0, right.length)
  const backLeft = outline.slice(right.length - 1).concat(outline[0])
  for (const [half, start] of [[backRight, 0], [backLeft, right.length - 1]] as const) {
    for (const [a, b, c] of ShapeUtils.triangulateShape(half.slice(), [])) {
      face([a, b, c].map(i => (start + i) % width))
    }
  }
  bridge(0, width, width)
  bridge(width, width * 2, width)

  const boundary = points.slice(width * 2).map(([x, , z]) => new Vector2(x, z))
  const openings = [pocket(0), mirror(pocket(0))]
  const beds = [pocket(0.004), mirror(pocket(0.004))]
  const frontIds = boundary.map((_, i) => width * 2 + i)
  for (const [side, opening] of openings.entries()) {
    const bed = beds[side]
    const start = points.length, count = opening.length
    frontIds.push(...opening.map((_, i) => start + i))
    points.push(...opening.map(({ x, y }): Point => [x, faceY, y]))
    // Bound the triangulated back by the line from the centre to the outer edge.
    points.push(...bed.map(({ x, y }): Point => [x, tracks ? 2.432 + Math.abs(x) * 0.113 : 2.459, y]))
    bridge(start, start + count, count)
    face(bed.map((_, i) => start + count + i), 'matte')
  }
  for (const [a, b, c] of ShapeUtils.triangulateShape(boundary, openings)) {
    face([a, c, b].map(i => frontIds[i]))
  }
  p.surface(roles, points, faces, 28)
}

/** An upright shackle with two seated legs and a slightly forward-raked bottom. */
function frontRecoveryLoop(p: StockParts, cx: number, hybrid: boolean) {
  const halfWidth = 0.052, radius = 0.029, top = -0.304, bottom = -0.435
  if (!hybrid) p.box('matte', [0.146, 0.023, 0.135], [cx, 2.481, -0.364])
  for (const side of sides) {
    p.box('matte', [0.034, 0.05, 0.054], [cx + side * halfWidth, 2.498, -0.313])
  }
  const corner = (side: number) => steps(4).map((t): [number, number, number, number] => {
    const angle = (side < 0 ? Math.PI : 1.5 * Math.PI) + t * Math.PI / 2
    const nx = Math.cos(angle), nz = Math.sin(angle)
    return [side * (halfWidth - radius) + nx * radius, bottom + radius + nz * radius, nx, nz]
  })
  const path = [[-halfWidth, top, -1, 0], ...corner(-1), ...corner(1), [halfWidth, top, 1, 0]]
  // Chamfer the front edges of the cast section. Bury the end caps in the hinge ears.
  const section = [[-0.014, -0.017], [0.014, -0.017], [0.014, 0.012],
    [0.009, 0.017], [-0.009, 0.017], [-0.014, 0.012]]
  p.rings('gloss', path.map(([x, z, nx, nz]) => {
    const y = mix(2.497, 2.525, (top - z) / (top - bottom))
    return section.map(([radial, depth]): Point => [cx + x + nx * radial, y + depth, z + nz * radial])
  }), 38)
}

function greenhouse(p: StockParts, hybrid: boolean) {
  const hood = [
    [1.12, 0.495],
    [1.3, 0.488],
    [1.55, 0.47],
    [1.75, 0.448],
    [1.95, 0.422],
    [2.1, 0.39],
    [2.25, 0.344],
    [2.35, 0.312],
    [2.41, 0.292],
  ] as const
  const cowl = (y: number) => {
    const t = (y - 1.135) / 0.515,
      width = mix(0.5, 0.3, t),
      z = hermite(hood, y) - 0.044 + 0.016
    const height = Math.max(0.008, mix(0.49, z + 0.012, t ** 1.15) - z)
    return { width, z, height }
  }
  const rings = steps(10).map((t) => {
    const y = mix(1.135, 1.65, t),
      { width: w, z, height: h } = cowl(y)
    return [
      [-w - 0.03, -0.01],
      [-w, 0.55 * h],
      [-w + 0.05, h],
      [0, h + 0.007],
      [w - 0.05, h],
      [w, 0.55 * h],
      [w + 0.03, -0.01],
    ].map(([x, d]): Point => [x, y, z + d])
  })
  const faces = [
      [6, 5, 4, 3, 2, 1, 0],
      [63, 64, 65, 66, 67, 68, 69],
    ],
    roles = ['gloss', 'gloss']
  for (let k = 0; k < 9; k++)
    for (let j = 0; j < 6; j++) {
      const a = k * 7 + j
      roles.push(j >= 2 && j <= 3 && rings[k][j][1] < 1.38 ? 'matte' : 'gloss')
      faces.push([a, a + 1, a + 8, a + 7])
    }
  p.surface(roles, rings.flat(), faces, 32)
  for (let k = 0; k < 6; k++) {
    const y = 1.16 + k * 0.036,
      { width, z, height } = cowl(y)
    p.box('gloss', [2 * (width - 0.07), 0.016, 0.014], [0, y, z + height + 0.004], 0.004)
  }
  p.box('gloss', [1.76, 0.075, 0.034], [0, 1.116, 0.488], 0.008)
  for (const x of [-0.56, 0, 0.56]) p.box('matte', [0.46, 0.022, 0.016], [x, 1.09, 0.525], 0, [0.75, 0, 0.05])
  p.polygon('glass', [
    [-0.76, 0.715, 0.915],
    [0.76, 0.715, 0.915],
    [0.865, 1.12, 0.5],
    [-0.865, 1.12, 0.5],
  ])
  for (const k of [-1, 0, 1]) p.box('amber', [0.085, 0.045, 0.024], [k * 0.2, 0.69, stockCrown(0.69) - 0.007], 0.008, [0.3, 0, 0])

  for (const side of sides) {
    for (let k = 0; k < 4; k++) {
      const y = 1.16 + k * 0.048,
        w = 0.28 - k * 0.035
      p.box('gloss', [w, 0.026, 0.012], [side * (0.885 - w * 0.5), y, hermite(hood, y) + 0.005], 0.004)
    }
    p.rings(
      'gloss',
      [0, 0.85, 1].map(t => frontPillarSection(t).map(([x, y, z]): Point => [side * x, y, z])),
      40,
    )
    const slab = (outline: number[][]) =>
      p.rings(
        'gloss',
        [0.012, -0.026].map((dx) => outline.map(([y, z]): Point => [side * (glassX(z) + dx), y, z])),
        40,
      )
    slab([
      [-0.165, 0.457],
      [-0.165, stockCrown(-0.165) - 0.09],
      [-0.275, stockCrown(-0.275) - 0.09],
      [-0.275, 0.457],
    ])
    p.rings(
      'gloss',
      [0, 1].map((t) => {
        const y = mix(0.82, CARGO_SAIL_BELT_Y, t), z = 0.465
        return [
          [0, -0.008],
          [0.048, -0.008],
          [0.048, 0.008],
          [0, 0.014],
        ].map(([u, v]): Point => [side * (glassX(z) + 0.004 + u), y, z + v])
      }),
      40,
    )

    const x = side * 1.07
    p.roundedBox('paint', [0.22, 0.115, 0.135], [x, 0.67, 0.5525], 0.018)
    p.roundedBox('gloss', [0.22, 0.115, 0.07], [x, 0.67, 0.452], 0.012)
    p.box('glass', [0.205, 0.006, 0.022], [x, 0.7305, 0.49])
    for (const dz of [-0.093, 0.093]) p.box('gloss', [0.22, 0.025, 0.014], [x, 0.6, 0.52 + dz])
    for (const dx of [-0.103, 0.103]) p.box('gloss', [0.014, 0.025, 0.2], [x + dx, 0.6, 0.52])
    p.box('mirror', [0.194, 0.005, 0.174], [x, 0.61, 0.52])
    const foot = side * (1.01 - dIn(0.33)),
      dx = side * 0.99 - foot,
      dy = -0.0275,
      dz = 0.1
    p.box('gloss', [0.05, 0.06, Math.hypot(dx, dy, dz) + 0.03], [(side * 0.99 + foot) / 2, 0.69625, 0.38], 0.012, [
      -Math.atan2(dy, dz),
      Math.atan2(dx, dz),
      0,
    ])
    if (!hybrid) {
      for (const [y, z] of [[.069, .335], [-.81, .145]]) {
        p.box('paint', [.014, .19, .034], [side * (1.025 - dIn(z)), y, z], .004)
      }
    }
  }
}

function frontPillarSection(t: number): Point[] {
  // Bury the last section inside the header, with the outboard arris
  // following the rake of the side glass right into the fixed rail.
  const z = mix(0.455, 0.912, t)
  const front = mix(1.158, SCREEN_CORNER_Y - 0.018, t), rear = mix(0.8, 0.581, t)
  const outer = glassX(z) + 0.014 - Math.max(0, t - 0.85) * 0.035
  const shoulder = mix(0.865, 0.76, t)
  return [
    [outer, rear, z],
    [outer, front + 0.038 - 0.02 * t, z],
    [shoulder + 0.022, front + 0.016, z],
    [shoulder - 0.032, front + 0.008, z],
    [outer - 0.055, rear, z],
  ]
}

function pillarTrim(p: StockParts, side: number) {
  // Follow the inner wall between the two section corners shared with the
  // fixed pillar. Keep the trim shallow where the windscreen narrows.
  const along = (t: number, fromRear: number, inset: number): Point => {
    const [, , , front, rear] = frontPillarSection(t)
    return [side * (mix(rear[0], front[0], fromRear) - inset), mix(rear[1], front[1], fromRear), rear[2]]
  }
  const panel = (role: string, low: number, high: number, from: number, to: number, base: number, face: number) => {
    p.rings(role, [low, high].map(t => [
      along(t, from, base), along(t, to, base), along(t, to, face), along(t, from, face),
    ]), 38)
  }
  panel('trimlight', 0.16, 0.56, 0.09, 0.24, -0.009, 0.009)
  panel('matte', 0.095, 0.218, 0.36, 0.65, -0.009, 0.008)
  for (const t of [0.119, 0.149, 0.179]) panel('cabin', t, t + 0.009, 0.4, 0.61, 0.006, 0.011)
}

function interiorMirror(p: StockParts) {
  // Hang the mirror ahead of the I-bar's straight-down release path.
  p.box('gloss', [0.25, 0.025, 0.065], [0, 0.693, stockCrown(0.693) - 0.1])
  p.box('matte', [0.04, 0.026, 0.062], [0, 0.702, stockCrown(0.702) - 0.047], 0.004)
}

function interior(p: StockParts, dashboard: StockParts, structure: StockParts) {
  const floor = -0.525,
    top = 0.457,
    inner = top - ((top - floor) * 0.5 * 1.45 - 0.055)
  const tub = [
    [-0.785, -2.28, 1.06, floor],
    [-0.785, -2.28, 1.06, top],
    [-0.73, -2.225, 1.005, inner],
  ].map(([x, back, front, z]) =>
    [
      [x, back],
      [-x, back],
      [-x, front],
      [x, front],
    ].map(([xx, y]): Point => [xx, y, z]),
  )
  // Keep the welded tub behind the trim when Ride fades the body.
  structure.rings('cabin', tub)
  // Bridge the dash to the underside of the windshield sill. The outer
  // sections reach back beside the dash, inboard of the door glass slot.
  const cowlHalf = [
    [0, 0.83, 0.421, 0.488],
    [0.65, 0.77, 0.406, 0.488],
    [0.74, 0.56, 0.355, 0.488],
    [0.83, 0.51, 0.376, 0.483],
    [glassX(0.465) - 0.02, 0.58, 0.404, 0.462],
  ]
  p.rings('matte', [
    ...cowlHalf.slice(1).reverse().map(([x, ...section]) => [-x, ...section]),
    ...cowlHalf,
  ].map(([x, rear, rearTop, frontTop]): Point[] => [
    [x, rear, 0.29],
    [x, 1.10, 0.29],
    [x, 1.10, frontTop],
    [x, rear, rearTop],
  ]), 38)
  // The light upper pad wraps down to a broad metallic rail. The pods sit
  // proud of that rail while the lower dashboard recedes into shadow.
  p.rings('matte', [-0.77, -0.66, 0, 0.66, 0.77].map((x) => {
    const taper = Math.abs(x) ** 3 * 0.05
    const section = [[0.60, 0.313], [1.04, 0.34], [1.04, 0.416], [0.81, 0.44],
      [0.58, 0.418], [0.54, 0.387], [0.54, 0.347]]
    return section.map(([y, z]): Point => [x, y + taper, z - taper])
  }), 38)
  dashboard.box('trimlight', [1.25, 0.13, 0.013], [0, 0.74, 0.437], 0.004)
  // Back the shelf just inside its bevel and rake the return into the pad.
  p.rings('matte', [-0.6215, 0.6215].map((x): Point[] => [
    [x, 0.691, 0.406],
    [x, 0.718, 0.406],
    [x, 0.718, 0.433],
    [x, 0.6785, 0.433],
  ]), 38)
  p.box('matte', [1.46, 0.3, 0.204], [0, 0.702, 0.235], 0.024)
  // Seat the passenger footwell return inside the lower fascia and taper
  // it into the tub so the inboard flare is screened when the liner fades.
  p.rings('matte', [
    [0.157, 0.690, 0.40, 0.69],
    [-0.060, 0.741, 0.35, 0.822],
    [-0.225, 0.780, 0.49, 0.800],
  ].map(([z, y, innerX, outerX]): Point[] => [
    [innerX, y, z],
    [outerX, y, z],
    [outerX, y + 0.021, z],
    [innerX, y + 0.021, z],
  ]), 38)
  for (const [x, w] of [[-0.51, 0.49], [0.46, 0.58]]) {
    p.box('matte', [w, 0.055, 0.073], [x, 0.545, 0.335], 0.012)
    p.box('bronze', [w - 0.028, 0.012, 0.014], [x, 0.516, 0.359], 0.004)
    p.box('seat', [w - 0.055, 0.017, 0.032], [x, 0.513, 0.335], 0.004)
    p.box('cabin', [w - 0.073, 0.011, 0.005], [x, 0.502, 0.337])
  }
  for (const [x, w, h, z] of [[-0.45, 0.296, 0.129, 0.426], [0, 0.36, 0.18, 0.415]]) {
    const tilt: Point = [-0.20, 0, 0]
    p.box('matte', [w, 0.041, h], [x, 0.526, z], 0.01, tilt)
    dashboard.box('seat', [w - 0.018, 0.015, h - 0.015], [x, 0.503, z], 0.006, tilt)
    dashboard.box('screen', [w - 0.047, 0.005, h - 0.043], [x, 0.493, z], 0, tilt)
  }
  p.box('matte', [0.33, 0.05, 0.049], [0, 0.518, 0.299], 0.009)
  for (const x of [-0.11, -0.055, 0, 0.055, 0.11]) {
    dashboard.box('bronze', [0.033, 0.018, 0.014], [x, 0.486, 0.301], 0.004)
  }
  p.box('cabin', [0.3, 1.1, 0.42], [0, 0, -0.08], 0.03)
  p.box('trimlight', [0.2, 0.42, 0.012], [0, 0.2, 0.134])
  p.box('cabin', [0.065, 0.11, 0.075], [-0.03, -0.08, 0.165], 0.015)
  p.box('cabin', [0.2, 0.55, 0.25], [0, -1.05, -0.16])
  interiorMirror(p)
  for (const side of sides) {
    for (const [y, l] of [
      [0.05, 0.92],
      [-0.72, 0.86],
    ]) {
      p.box('trimlight', [0.022, l, 0.26], [side * 0.72, y, 0.275])
      p.box('seat', [0.085, l * 0.72, 0.055], [side * 0.685, y - 0.04, 0.155], 0.015)
    }
    pillarTrim(p, side)
    for (const [x, y, w] of [
      [side * 0.45, -0.22, 0.52],
      [side * 0.3, -1.17, 0.36],
    ]) {
      p.box('seat', [w, 0.52, 0.13], [x, y + 0.05, -0.2], 0.04)
      p.box('seat', [w - 0.02, 0.12, 0.62], [x, y - 0.26, 0.13], 0.04, [-0.13, 0, 0])
      p.box('seat', [0.25, 0.09, 0.17], [x, y - 0.31, 0.55], 0.03, [-0.13, 0, 0])
      p.box('trimlight', [w - 0.22, 0.4, 0.012], [x, y + 0.06, -0.131])
      p.box('trimlight', [w - 0.24, 0.012, 0.42], [x, y - 0.198, 0.11], 0, [-0.13, 0, 0])
      p.box('bronze', [0.07, 0.012, 0.022], [x, y - 0.232, 0.375], 0, [-0.13, 0, 0])
    }
  }
}

function* stockFrontSteps(hybrid: boolean, tracks: boolean): Generator<SliceStep, Group[]> {
  const parts = new StockParts(true)
  const dashboard = new StockParts(true)
  const structure = new StockParts(true)
  lights(parts, hybrid, tracks)
  yield
  greenhouse(parts, hybrid)
  yield
  if (hybrid) interiorMirror(parts)
  else interior(parts, dashboard, structure)
  yield
  const group = parts.build()
  group.name = 'omega-shared-front'
  if (hybrid) return [group]
  const fascia = dashboard.build()
  fascia.name = 'omega-dashboard-fascia'
  const tub = structure.build()
  tub.name = 'omega-cabin-tub'
  return [group, fascia, tub]
}

function buildStockRear(hybrid: boolean) {
  const p = new StockParts(hybrid)
  const rear = -2.495,
    gate = rear + 0.105,
    spoiler = rear + 0.345,
    quarter = rear + 0.395,
    end = gate + 0.085
  // The glass crosses the belt between two wipers. Leave room for the
  // centre of its crown, then return the outside lip to the tailgate skin.
  const innerZ = REAR_GLASS_FOOT_Z - 0.002
  const outerZ = REAR_GLASS_FOOT_Z + REAR_GLASS_CROWN + 0.002
  const sillY = REAR_GLASS_WIPER_Y
  const wiperProfile: [number, number][] = [
    [innerZ - 0.014, sillY + 0.001], [innerZ, sillY + 0.001],
    [innerZ, sillY - 0.016], [outerZ, sillY - 0.016],
    [outerZ, sillY + 0.001], [outerZ + 0.008, sillY + 0.001],
    [-gate + 0.014, sillY - 0.009], [-gate + 0.014, sillY - 0.029],
    [innerZ - 0.014, sillY - 0.029],
  ]
  p.rings('matte', [-0.7175, 0.7175].map(x => wiperProfile.map(([z, y]): Point => [x, -z, y])), 35)
  p.box('gloss', [1.48, 0.039, 0.023], [0, spoiler + 0.054, 0.842], 0.006)
  p.box('gloss', [1.48, 0.04, 0.075], [0, spoiler + 0.02, 0.87])
  if (!hybrid) {
    p.box('accent', [1.14, 0.06, 0.18], [0, gate + 0.02, -0.18])
    p.box('gloss', [0.035, 0.032, 0.16], [-0.62, gate - 0.018, 0.22], 0.01)
    for (const z of [0.02, 0.4]) p.box('gloss', [0.1, 0.036, 0.05], [0.64, gate - 0.018, z], 0.012)
  }

  for (const side of sides) {
    rearPillar(p, side, gate, quarter, spoiler, hybrid ? undefined : tailAssembly(p, side, gate, end))
  }
  if (!hybrid) {
    p.roundedBox('accent', [1.14, 0.24, 0.3], [0, rear + 0.12, -0.33], 0.015)
    rearTread(p, rear)
    rearCornerSteps(p, rear)
  }
  rearReceiver(p, rear, hybrid)
  p.box('gloss', [0.03, 0.06, 0.06], [0.32, rear + 0.01, -0.36], 0.008)
  if (!hybrid) p.box('silver', [1.02, 0.05, 0.12], [0, rear + 0.05, -0.44], 0.018, [0.35, 0, 0])
  for (const k of [-1, 0, 1]) p.box('tail', [0.085, 0.035, 0.022], [k * 0.2, spoiler + 0.04, stockCrown(spoiler + 0.04) - 0.004], 0.006)
  const fy = spoiler + 0.22
  const fin = [
    [fy + 0.13, stockCrown(fy + 0.13) - 0.02],
    [fy - 0.01, stockCrown(fy) + 0.072],
    [fy - 0.03, stockCrown(fy - 0.03) - 0.02],
  ]
  p.rings(
    'gloss',
    [-0.022, 0.022].map((x) => fin.map(([y, z]): Point => [x, y, z])),
    180,
    0.008,
  )
  p.box('tail', [0.52, 0.026, 0.022], [0, spoiler - 0.03, stockCrown(spoiler) - 0.045], 0.006)
  if (!hybrid) {
    spareCover(p, gate)
    p.box('gloss', [0.2, 0.05, 0.3], [0, gate - 0.01, 0.285], 0.01)
  }
  const group = p.build()
  group.name = 'omega-shared-rear'
  return group
}

/** Corresponding plan stations around the sculpted lamp and D-post,
 * from the quarter window to the tailgate. The level 490 mm lamp rim
 * and the 530 mm painted belt must both land inside this same sweep. */
const lampFoot = [
  // Flange X, forward of gate, pillar X, forward of gate
  [0.912, 0.344, 0.897, 0.305],
  [0.912, 0.193, 0.897, 0.208],
  [0.939, 0.087, 0.891, 0.171],
  [0.939, 0.028, 0.875, 0.134],
  [0.918, 0.006, 0.846, 0.104],
  [0.870, -0.006, 0.807, 0.084],
  [0.787, -0.006, 0.756, 0.078],
  [0.700, -0.003, 0.700, 0.078],
]

function rearPillar(
  p: StockParts, side: number, gate: number, quarter: number, spoiler: number, browSeat?: (fraction: number) => Point,
) {
  const columns = lampFoot.length
  const glassEdge = 0.70
  const ease = (t: number) => t * t * (3 - 2 * t)
  const turn = (j: number) => Math.max(0, j - 1) / (columns - 2)
  const section = (point: (j: number, angle: number) => [Point, Point]) => {
    const outer: Point[] = [], inner: Point[] = []
    for (let j = 0; j < columns; j++) {
      const [a, b] = point(j, turn(j) * Math.PI / 2)
      outer.push([side * a[0], a[1], a[2]])
      inner.push([side * b[0], b[1], b[2]])
    }
    return [...outer, ...inner.reverse()]
  }
  const front = quarter + 0.015
  // Keep the whole upper bend below its flat cap, even at the spoiler
  // where the deck falls away faster than the sides of the roof.
  const capZ = fixedRoofZ(stockSpec, 0.74, spoiler) - 0.012
  const topSide = stockCrown(quarter) - 0.091, topBack = capZ - 0.035
  // On sculpted bodies the lip, bevel and post share vertices. A separate
  // cap here leaves the quarter skin visible through the base of the post.
  const rings = browSeat ? [] : [
    // Height, roll into the post, reach along the window seat. The seat
    // extends forward of the post on the six wheeler's longer quarter.
    [0.445, 0.13, 0], [0.482, 0, 0], [0.489, 0.01, 0], [0.493, 0.05, 0.04],
    [0.499, 0.19, 0.24], [0.525, 0.83, 1], [0.529, 0.91, 1],
    [0.533, 0.97, 0.4], [0.538, 1, 0],
  ].map(([z, t, reach]) => section((j, angle) => {
    const [lipX, lipY, postX, postY] = lampFoot[j]
    const toe = j === 0 ? reach : 0
    const x = mix(mix(lipX, postX, t), 0.918, toe)
    const y = gate + mix(mix(lipY, postY, t), 0.39, toe)
    return [[x, y, z], [x - 0.045 * Math.cos(angle), y + 0.045 * Math.sin(angle), z]]
  }))
  rings.push(...steps(7).slice(browSeat ? 0 : 1).map(t => section((j, angle) => {
    const co = Math.cos(angle), si = Math.sin(angle)
    const foot = browSeat ? (1 - t) ** 4 : 0
    const z = mix(mix(0.53, 0.52, j / (columns - 1)) - 0.006, mix(topSide, topBack, ease(turn(j))), t)
      - 0.022 * foot
    const yBack = mix(gate + 0.085, spoiler + 0.012, Math.max(0, Math.min(1, (z - 0.525) / 0.315))) - 0.006
    const depth = mix(0.12, 0.034, ease(t)), width = glassX(z) + 0.014 - glassEdge
    const x = glassEdge + width * co - 0.022 * (1 - ease(turn(j))) * foot
    const y = j === 0 ? front : yBack + depth * (1 - si)
    if (!browSeat) {
      // A concentric return stays inside the tight bend at the spoiler.
      return [[x, y, z], [x - 0.045 * co, y + depth * 0.375 * si, z]]
    }
    // Keep the foot on the lamp datum, and ease that fit out of the visible sweep.
    const blend = ease(Math.min(1, turn(j) * 3)) * (1 - ease(Math.min(1, t / 0.44)))
    const seat = blend > 0 ? browSeat(turn(j)) : [x, y, z]
    const a: Point = [mix(x, seat[0], blend), mix(y, seat[1], blend), mix(z, seat[2], blend)]
    const nx = co / width, ny = -si / depth, thickness = 0.045 / Math.hypot(nx, ny)
    return [a, [a[0] - nx * thickness, a[1] - ny * thickness, a[2]]]
  })))
  // Turn the top into the fixed roof instead of hanging a separate block
  // beneath the spoiler. The end stops inside the roof skin on both lengths.
  const cap = section((j, angle) => {
    const co = Math.cos(angle), si = Math.sin(angle)
    const x = 0.711 + 0.055 * co
    const y = j === 0 ? front : mix(quarter - 0.012, spoiler + 0.003, si)
    return [[x, y, capZ], [x - 0.024 * co, y + 0.016 * si, capZ]]
  })
  rings.push(cap)

  // Keep the sculpted post's area-weighted normals and split the end caps.
  // The generated curved brow instead follows the outer surface tangents.
  if (!browSeat) return p.rings('gloss', rings, 52)
  const across = new Vector3(), up = new Vector3(), end = new Vector3()
  p.rings('gloss', rings, 180, 0, (normal, row, column) => {
    if (column >= columns) return
    across.fromArray(rings[row][Math.min(columns - 1, column + 1)])
      .sub(end.fromArray(rings[row][Math.max(0, column - 1)]))
    up.fromArray(rings[Math.min(rings.length - 1, row + 1)][column])
      .sub(end.fromArray(rings[Math.max(0, row - 1)][column]))
    normal.crossVectors(up, across).normalize().multiplyScalar(side)
  })
}

function rearCornerSteps(p: StockParts, rear: number) {
  for (const side of sides) {
    // Roll the outboard end forward and down into the corner skin before
    // their outer faces cross.
    p.rings('gloss', [0.55, 0.65, 0.81, 0.85, 0.875].map((x) => {
      const roll = Math.max(0, (x - 0.81) / 0.065)
      const tuck = Math.max(0, x - 0.67) * 0.31 + 0.022 * roll
      return [[0.01, -0.238], [0.003, -0.198], [0.034 + 0.011 * roll, -0.181],
        [0.125, -0.186], [0.132, -0.243]].map(([y, z]): Point => [side * x, rear + tuck + y, z - 0.018 * roll])
    }), 35)
    for (const x of [0.62, 0.69, 0.75, 0.80]) {
      p.box('matte', [0.027, 0.064, 0.008], [side * x, rear + 0.071 + Math.max(0, x - 0.67) * 0.31, -0.18], 0, [0, 0, side * 0.2])
    }
  }
}

/** One closed housing, with a dark shoulder and a painted face that rolls into its dish. */
function spareCover(p: StockParts, gate: number) {
  const profile = [
    [0.38, 0.008], [0.42, -0.017], [0.447, -0.066], [0.447, -0.232],
    [0.441, -0.265], [0.421, -0.298], [0.405, -0.302], [0.396, -0.299],
    [0.377, -0.322], [0.342, -0.343], [0.295, -0.347], [0.24, -0.339],
  ] as const
  const segments = 32
  const ring = Array.from({ length: segments }, (_, i) => i)
  const points = profile.flatMap(([r, y]) => ring.map((i): Point => {
    const angle = i * 2 * Math.PI / segments
    return [r * Math.sin(angle), gate + y, 0.285 + r * Math.cos(angle)]
  }))
  // Continue the face into a rounded rectangular finger recess. The outer
  // clearcoat, bevel and dark grip floor are parts of the same surface.
  const grip = [[0.155, 0.049, -0.333], [0.135, 0.036, -0.319], [0.124, 0.027, -0.296]]
  for (const [width, height, y] of grip) {
    for (const i of ring) {
      const angle = i * 2 * Math.PI / segments
      const s = Math.sin(angle), c = Math.cos(angle)
      const r = ((s / width) ** 4 + (c / height) ** 4) ** -0.25
      points.push([r * s, gate + y, 0.203 + r * c])
    }
  }
  const faces = [ring, ring.map(i => i + points.length - segments).reverse()]
  const roles = ['matte', 'matte']
  const bandRoles = ['matte', 'matte', 'matte', 'gloss', 'gloss', 'gloss', 'matte', 'paint', 'paint', 'paint', 'paint', 'paint', 'gloss', 'matte']
  for (const [row, role] of bandRoles.entries()) {
    for (const i of ring) {
      const start = row * segments, next = (i + 1) % segments
      faces.push([start + i, start + segments + i, start + segments + next, start + next])
      roles.push(role)
    }
  }
  p.surface(roles, points, faces, 48)
}

type LensPoint = readonly [u: number, z: number]
type LensSurface = (u: number, z: number, depth: number) => Point

/** Rounded housing contours across the rear face, corner and side reflector. */
function tailAssembly(p: StockParts, side: number, gate: number, end: number) {
  const bend = 0.856
  const cornerWidth = xPlan(end) + quarterBulge(end) - dIn(0.252)
  const radius = cornerWidth - bend
  const sideStart = bend + radius * Math.PI / 2
  const rearFace = gate - 0.020
  const shoulderCrease = 0.40
  const browProfile = [
    [0.70, 0.009], [0.75, 0.018], [bend, 0.020],
    [sideStart - 0.034, 0.002], [sideStart + 0.023, -0.037],
  ] as const
  const browRise = (u: number) => hermite(browProfile, u)
  const map: LensSurface = (u, z, depth) => {
    const angle = Math.max(0, Math.min(Math.PI / 2, (u - bend) / radius))
    const land = Math.max(0, u - sideStart)
    const sin = Math.sin(angle), cos = Math.cos(angle)
    const tuck = (dIn(z) - dIn(0.252)) * mix(0.4, 0.96, Math.min(1, Math.max(0, (u - 0.72) / 0.23)))
    const y = rearFace + radius * (1 - cos) + land
    const x = Math.min(u, bend) + radius * sin + 0.28 * land - tuck
    // The rear shell cage joins the .40 crease directly to the .53 belt.
    // Its straight section stands outboard of the smooth dIn profile between
    // them. Clear both, including the subdivided return around the shoulder.
    const shoulderInset = z > shoulderCrease && z < 0.53
      ? Math.min(dIn(z), mix(dIn(shoulderCrease), dIn(0.53), (z - shoulderCrease) / 0.13))
      : dIn(z)
    const width = xPlan(y) + quarterBulge(y) + 0.009
    const wrap = Math.min(1, Math.max(0, (y - gate + 0.022) / 0.015))
    // Ease the switch from the rear radius to the shoulder envelope so the
    // lip stays round in plan. The flange depth is measured from that datum.
    const gap = width - shoulderInset - x
    const transition = Math.max(0, 0.012 - Math.abs(gap))
    const join = Math.max(0, gap) + transition ** 2 / 0.048
    // Leave the existing optical guide and side reflector on their datum.
    const brow = Math.min(1, Math.max(0, (u - 0.868) / 0.016))
      * Math.min(1, Math.max(0, (z - shoulderCrease) / 0.026))
    const clearance = mix(Math.max(0, width - dIn(z) - x) * wrap, join * wrap * wrap * (3 - 2 * wrap), brow)
    return [side * (x + clearance + depth * sin), y - depth * cos, z]
  }
  const browSeat = (fraction: number): Point => {
    const u = mix(sideStart + 0.024, 0.793, fraction)
    const [x, y, z] = map(u, 0.474 + browRise(u), -0.020)
    // Keep the seal outboard of the .70 m dropping rear glass.
    return [Math.max(0.722, Math.abs(x)), y, z]
  }
  // The outer moulding seats against the painted quarter and rolls into the
  // black pillar. The top and bottom of the optical pocket stay dark.
  const unit = (t: number) => Math.max(0, Math.min(1, t))
  const quarterPaintX = (y: number, z: number) => {
    // The subdivided quarter has two plan slopes through the .40 crease.
    // Use its measured crease stations, relative to the tailgate so the
    // envelope follows the shared rear module on the longer wheelbase.
    const fromGate = y - gate
    const creaseX = fromGate < 0.069
      ? mix(0.907, 0.9145, unit((fromGate - 0.031) / 0.038))
      : mix(0.9145, 0.9325, unit((fromGate - 0.069) / 0.050))
    const height = z - shoulderCrease
    return creaseX - height * (height > 0 ? 0.77 : 0.27)
  }
  const stations = [
    0, 0.025, 0.06, 0.12, 0.28, 0.42, 0.49, 0.54, 0.60,
    0.66, 0.72, 0.78, 0.84, 0.9, 0.945, 0.98, 1,
  ]
  const rims = [
    // Keep the buried flange inside the visible outline so it cannot break
    // through the shoulder above the finished edge.
    [0.719, sideStart + 0.037, 0.039, 0.470, 0.021, -0.038],
    [0.711, sideStart + 0.043, 0.032, 0.486, 0.024, -0.011],
    [0.718, sideStart + 0.043, 0.036, 0.484, 0.024, 0.013],
    [0.731, sideStart + 0.031, 0.050, 0.464, 0.019, 0.018],
    [0.738, sideStart + 0.018, 0.059, 0.451, 0.013, 0.002],
  ] as const
  const upperRow = 0.84
  const levels = [0.2, 0.43, 0.65, upperRow]
  const grids = rims.map(([left, right, bottom, top, radius, depth]) =>
    [0, ...levels, 1].map(height => stations.map(t => {
      const u = mix(left, right, t)
      const fromEdge = Math.min(radius, u - left, right - u)
      const round = radius - Math.sqrt(Math.max(0, radius ** 2 - (radius - fromEdge) ** 2))
      const low = bottom + round, high = top + browRise(u) - round
      const flank = unit((u - sideStart + 0.035) / 0.041)
      const z = mix(low, high, height)
      if (flank === 0 || (height !== upperRow && height !== 1)) return map(u, z, depth)
      // Break the tall corner face at the painted quarter's crease. Keep
      // room for the rolled rim. Seat both ends of the face above the
      // crease against the paint envelope, keeping the moulding depths.
      const seatedZ = height === upperRow ? mix(z, Math.min(shoulderCrease, high - 0.008), flank) : z
      const [datumX, datumY] = map(u, seatedZ, 0)
      const shoulder = Math.min(unit((seatedZ - 0.375) / 0.025), unit((0.465 - seatedZ) / 0.030))
      const fit = (quarterPaintX(datumY, seatedZ) + 0.005 - Math.abs(datumX)) * shoulder
      const point = map(u, seatedZ, depth)
      point[0] += side * Math.max(height === upperRow ? 0.004 : 0, fit) * flank
      return point
    }))
  )
  const points = grids.flatMap(grid => {
    const last = grid.length - 1
    return [
      ...grid[0],
      ...grid.slice(1, last).map(row => row.at(-1)!),
      ...grid[last].slice().reverse(),
      ...grid.slice(1, last).reverse().map(row => row[0]),
    ]
  })
  const columns = stations.length
  const rowSize = 2 * (columns + levels.length)
  const faces: number[][] = [], roles: string[] = []
  const face = (role: string, ids: number[]) => {
    faces.push(side > 0 ? ids : ids.reverse())
    roles.push(role)
  }
  for (const [row, role] of ['matte', 'gloss', 'gloss', 'matte'].entries()) {
    for (let i = 0; i < rowSize; i++) {
      const a = row * rowSize + i, b = row * rowSize + (i + 1) % rowSize
      face(role, [a, b, b + rowSize, a + rowSize])
    }
  }
  // Reuse the rim vertices at the boundary. Interior height stations follow
  // the shoulder's inset rather than spanning it with long straight faces.
  const bed = (rims.length - 1) * rowSize
  const bedRows = grids.at(-1)!.map((row, height, grid) => row.map((point, i) => {
    if (height === 0) return bed + i
    if (height === grid.length - 1) return bed + 2 * columns + levels.length - 1 - i
    if (i === 0) return bed + rowSize - height
    if (i === columns - 1) return bed + columns + height - 1
    return points.push(point) - 1
  }))
  for (let row = 0; row < bedRows.length - 1; row++) {
    for (let i = 0; i < columns - 1; i++) {
      face(i < 10 ? 'matte' : 'gloss', [bedRows[row][i], bedRows[row][i + 1], bedRows[row + 1][i + 1], bedRows[row + 1][i]])
    }
  }
  p.surface(roles, points, faces, 55)

  // One joined light guide. The uprights have bevelled tips and narrow
  // slightly at the bridge. Open dark pockets carry the H at a glance.
  const h: LensPoint[] = [
    [0.751, 0.079], [0.778, 0.079], [0.788, 0.088], [0.788, 0.199],
    [0.792, 0.221], [0.817, 0.221], [0.821, 0.199], [0.821, 0.089],
    [0.829, 0.079], [0.855, 0.079], [0.866, 0.090], [0.863, 0.196],
    [0.868, 0.221], [0.868, 0.291], [0.863, 0.314], [0.866, 0.417],
    [0.856, 0.429], [0.830, 0.429], [0.821, 0.420], [0.821, 0.315],
    [0.817, 0.288], [0.792, 0.288], [0.788, 0.315], [0.788, 0.419],
    [0.779, 0.429], [0.752, 0.429], [0.744, 0.417], [0.747, 0.314],
    [0.743, 0.291], [0.743, 0.221], [0.747, 0.196], [0.743, 0.090],
  ]
  opticalGuide(p, side, map, h, 0.014, 0.004)
  // The narrow side lens lives in the same pocket, around the corner from
  // the H. Its short ends follow the outer moulding rather than the paint.
  const u = sideStart - 0.035
  const reflector: LensPoint[] = [
    [u + 0.004, 0.141], [u + 0.026, 0.151], [u + 0.030, 0.161],
    [u + 0.030, 0.348], [u + 0.026, 0.357], [u + 0.004, 0.369],
    [u, 0.363], [u, 0.149],
  ]
  opticalGuide(p, side, map, reflector, 0.012, 0.003)
  return browSeat
}

/** Inset the diffuser face to expose the polished edge of the moulded guide. */
function opticalGuide(p: StockParts, side: number, map: LensSurface, outline: LensPoint[], depth: number, bevel: number) {
  const count = outline.length
  const inset = outline.map(([u, z], i): LensPoint => {
    const [up, zp] = outline[(i + count - 1) % count]
    const [un, zn] = outline[(i + 1) % count]
    const before = Math.hypot(u - up, z - zp), after = Math.hypot(un - u, zn - z)
    const a = [(zp - z) / before, (u - up) / before]
    const b = [(z - zn) / after, (un - u) / after]
    const miter = bevel / (1 + a[0] * b[0] + a[1] * b[1])
    return [u + (a[0] + b[0]) * miter, z + (a[1] + b[1]) * miter]
  })
  const points = [
    ...outline.map(([u, z]) => map(u, z, -0.002)),
    ...outline.map(([u, z]) => map(u, z, depth - 0.005)),
    ...inset.map(([u, z]) => map(u, z, depth)),
  ]
  const faces: number[][] = [], roles: string[] = []
  const face = (role: string, ids: number[]) => {
    faces.push(side > 0 ? ids : ids.reverse())
    roles.push(role)
  }
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count
    face('gloss', [i, j, j + count, i + count])
    // End bevels catch daylight without putting a metal stripe down the lamp.
    const edgeRole = Math.abs(outline[i][1] - outline[j][1]) < 0.014 ? 'silver' : 'tail'
    face(edgeRole, [i + count, j + count, j + 2 * count, i + 2 * count])
  }
  // Triangulate the concave H in its flat moulding plane. Projecting the
  // wrapped cap first can put a triangle across one of its dark pockets.
  const contour = inset.map(([u, z]) => new Vector2(u, z))
  for (const [i, j, k] of ShapeUtils.triangulateShape(contour, [])) {
    const a = contour[i], b = contour[j], c = contour[k]
    const winding = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
    const triangle = winding > 0 ? [i, j, k] : [i, k, j]
    face('tail', triangle.map(index => index + 2 * count))
  }
  p.surface(roles, points, faces, 40)
}

/** Centre tread seated between the existing corner steps. */
function rearTread(p: StockParts, rear: number) {
  const endRoll = (x: number) => Math.max(0, Math.abs(x) - 0.49) * 0.5
  p.rings('matte', [-0.54, -0.49, 0, 0.49, 0.54].map(x => {
    const trim = endRoll(x)
    return [[0.014 + trim, -0.208], [0.011 + trim, -0.185], [0.035 + trim, -0.165],
      [0.161 - trim, -0.166], [0.188 - trim, -0.190], [0.185 - trim, -0.208]]
      .map(([y, z]): Point => [x, rear + y, z])
  }), 35)
  for (const side of sides) {
    for (const x of [0.08, 0.15, 0.22, 0.29, 0.36, 0.43, 0.49]) {
      // Follow the changing top face at each tip, including the outboard roll.
      const rib = [[x - 0.017, 0.89], [x, 0.89], [x + 0.041, 0.15], [x + 0.030, 0.07]]
        .map(([u, t]): Point => {
          const trim = endRoll(u)
          return [side * u, rear + mix(0.035 + trim, 0.161 - trim, t), mix(-0.165, -0.166, t) + 0.0015]
        })
      p.polygon('gloss', side < 0 ? rib : rib.reverse())
    }
  }
}

/** Hollow the receiver on its existing tow axis. Keep the cup ahead of the lip
 * and entirely behind the central bumper face at `rear`. */
function rearReceiver(p: StockParts, rear: number, hybrid: boolean) {
  const sections = [
    [0.064, 0.058, 0.008, 0.026], [0.057, 0.054, 0.006, -0.032],
    [0.051, 0.049, 0.005, -0.045], [0.034, 0.033, 0.003, -0.045],
    [0.031, 0.030, 0.002, -0.037], [0.028, 0.027, 0.002, -0.008],
  ] as const
  const points = sections.flatMap(([w, h, cut, y]) => [
    [-w + cut, -h], [w - cut, -h], [w, -h + cut], [w, h - cut],
    [w - cut, h], [-w + cut, h], [-w, h - cut], [-w, -h + cut],
  ].map(([x, z]): Point => [x, rear + y, -0.34 + z]))
  const faces: number[][] = [], roles: string[] = []
  // Give the lip its own source name so a hybrid can keep older cladding matte.
  for (const [row, role] of ['matte', 'gloss', hybrid ? 'receiver-lip' : 'gloss', 'silver', 'matte'].entries()) {
    for (let i = 0; i < 8; i++) {
      const a = row * 8 + i, b = row * 8 + (i + 1) % 8
      faces.push([a, b, b + 8, a + 8])
      roles.push(role)
    }
  }
  faces.push([40, 41, 42, 43, 44, 45, 46, 47])
  roles.push('matte')
  p.surface(roles, points, faces, 30)
}

export function buildStockHardware(hybrid = false, tracks = false) {
  return drain(stockHardwareSteps(hybrid, tracks))
}

/** The front and the rear hardware, a piece at a time (#866). */
export function* stockHardwareSteps(hybrid = false, tracks = false): Generator<SliceStep, Group[]> {
  const front = yield* stockFrontSteps(hybrid, hybrid && tracks)
  yield
  return [...front, buildStockRear(hybrid)]
}
