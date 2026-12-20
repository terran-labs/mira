import { PodPart, type P2, type P3 } from './podGeometry'

const TAU = 2 * Math.PI
const rotor = 'CyberRotor',
  tyre = 'CyberTyre'
const lead: P2 = [0.603, -0.245],
  trail: P2 = [-0.499, -0.3]
const bogieRadius = 0.075,
  bogieZ = -0.459 + 0.03 + bogieRadius
const tandems = [-0.18, 0.24],
  bogieSpan = 0.12,
  pivotZ = -0.3,
  chordZ = -0.238
const plateInner = 0.148,
  plateOuter = 0.164,
  armInner = 0.166,
  armOuter = 0.18
const armPivot: P2 = [0.322, -0.192]
const springTop: P2 = [0.188, -0.1],
  springLow: P2 = [0.468, -0.206]

function axis(a: P2, b: P2) {
  const dy = b[0] - a[0],
    dz = b[1] - a[1],
    length = Math.hypot(dy, dz)
  return { y: dy / length, z: dz / length, length }
}
const spring = axis(springTop, springLow)
const alongSpring = (start: P2, t: number): P2 => [start[0] + t * spring.y, start[1] + t * spring.z]

/** One flat chamfer at each corner of the forged plate, limited by both adjacent edges. */
function rounded(points: P2[], radius: number, compact = false): P2[] {
  if (compact) return points
  return points.flatMap((p, i) => {
    const a = axis(p, points[(i + points.length - 1) % points.length])
    const b = axis(p, points[(i + 1) % points.length])
    const r = Math.min(radius, a.length * 0.45, b.length * 0.45)
    return [
      [p[0] + r * a.y, p[1] + r * a.z],
      [p[0] + r * b.y, p[1] + r * b.z]
    ] as P2[]
  })
}

/** The bosses at either end of a forged link have independent radii. */
function capsule(a: P2, b: P2, ra: number, rb: number, steps: number): P2[] {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
  const arc = (p: P2, r: number, start: number) =>
    Array.from({ length: steps + 1 }, (_, k): P2 => {
      const t = start + (Math.PI * k) / steps
      return [p[0] + r * Math.cos(t), p[1] + r * Math.sin(t)]
    })
  return [...arc(b, rb, angle - Math.PI / 2), ...arc(a, ra, angle + Math.PI / 2)]
}

function across(part: PodPart, at: P2, minX: number, maxX: number, radius: number, sides: number) {
  part.tube([minX, ...at], [maxX, ...at], radius, sides)
}

function boltCircle(part: PodPart, at: P2, x: number, radius: number, count: number, phase: number, head: number, sides = 6) {
  for (let k = 0; k < count; k++) {
    const a = phase + (k * TAU) / count
    part.lathe(
      [
        [0, x - 0.001],
        [head, x - 0.001],
        [head, x + 0.005],
        [0, x + 0.005]
      ],
      at[0] + radius * Math.cos(a),
      at[1] + radius * Math.sin(a),
      sides,
      Math.PI / 6
    )
  }
}

function sprocket(phase: number, compact: boolean) {
  const part = new PodPart('Track_SprocketMesh', rotor)
  part.lathe(
    compact ? [
      [0, -0.19], [0.084, -0.18], [0.045, -0.172],
      [0.045, 0.17], [0.056, 0.184], [0, 0.199]
    ] : [
      [0, -0.19],
      [0.084, -0.18],
      [0.045, -0.172],
      [0.045, 0.17],
      [0.056, 0.172],
      [0.056, 0.184],
      [0.03, 0.19],
      [0.02, 0.199],
      [0, 0.199]
    ],
    0,
    0,
    compact ? 8 : 16
  )
  boltCircle(part, [0, 0], 0.184, 0.043, 5, 0, 0.0058, compact ? 3 : 6)

  // Two toothed rings straddle the row of horns. A bar across each tooth
  // gap drives the belt, with its angular position taken from the belt seam.
  const teeth = 10,
    pitch = TAU / teeth,
    ring: P2[] = []
  const profile = compact ? [[-0.5, 0.112], [-0.17, 0.147], [0.17, 0.147]] : [
    [-0.34, 0.112], [-0.17, 0.147], [0.17, 0.147], [0.34, 0.112]
  ]
  for (let i = 0; i < teeth; i++) {
    const tooth = phase + (i + 0.5) * pitch
    for (const [fraction, r] of profile) {
      const a = tooth + fraction * pitch
      ring.push([r * Math.cos(a), r * Math.sin(a)])
    }
  }
  part.plate(ring, [], 0.02, 0.048, 0)
  part.plate(ring, [], -0.048, -0.02, 0)
  for (let i = 0; i < teeth; i++) {
    const a = phase + i * pitch
    across(part, [0.124 * Math.cos(a), 0.124 * Math.sin(a)], -0.044, 0.044, 0.0085, 3)
  }
  return part.build()
}

function clevis(part: PodPart, top: P2, pin: P2, gap: number, thick = 0.01, wide = 0.022, chamfer = 0.002, n = 3) {
  const ear = capsule(top, pin, wide * 0.9, wide * 0.75, n)
  part.plate(ear, [], gap, gap + thick, chamfer)
  part.plate(ear, [], -gap - thick, -gap, 0)
}

function carrier(compact: boolean) {
  const part = new PodPart('Track_Carrier', 'CyberAlloy')
  const [ty, tz] = trail,
    [ay, az] = armPivot
  const outline = rounded(
    [
      [ty - 0.045, tz + 0.005],
      [ty - 0.005, tz - 0.045],
      [ty + 0.06, tz - 0.035],
      [tandems[0], chordZ - 0.032],
      [tandems[1], chordZ - 0.03],
      [ay + 0.03, az - 0.034],
      [ay + 0.046, az + 0.012],
      [ay + 0.005, az + 0.058],
      [0.08, 0.058],
      [0.03, 0.096],
      [-0.03, 0.096],
      [-0.085, 0.052],
      [ty + 0.03, tz + 0.06]
    ],
    0.03,
    compact
  )
  const holes = [
    rounded(
      [
        [-0.105, -0.075],
        [-0.395, -0.24],
        [-0.14, -0.225]
      ],
      0.022,
      compact
    ),
    rounded(
      [
        [0.09, -0.05],
        [0.15, -0.118],
        [0.105, -0.196],
        [-0.075, -0.205],
        [-0.085, -0.12]
      ],
      0.02,
      compact
    ),
    rounded(
      [
        [0.205, -0.14],
        [0.285, -0.17],
        [0.225, -0.2],
        [0.14, -0.205]
      ],
      0.012,
      compact
    )
  ]
  part.plate(outline, holes, plateInner, plateOuter, compact ? 0 : 0.005)
  part.plate(outline, [], -plateOuter, -plateInner, 0)
  const xa = plateInner - 0.008,
    xb = plateOuter + 0.006
  part.lathe(
    [
      [0.047, xa],
      [0.066, xa],
      [0.066, xb - 0.004],
      [0.084, xb - 0.004],
      [0.084, xb],
      [0.047, xb]
    ],
    0,
    0,
    compact ? 6 : 14,
    0,
    true
  )
  part.lathe(
    [
      [0.047, -xa],
      [0.08, -xa],
      [0.08, -xb],
      [0.047, -xb]
    ],
    0,
    0,
    6,
    0,
    true
  )
  boltCircle(part, [0, 0], xb, 0.0715, 5, 0.26, 0.0055, compact ? 3 : 6)

  for (const [y, z, r] of [
    [...trail, 0.032],
    [...armPivot, 0.028]
  ]) {
    part.lathe(
      [
        [0, plateOuter - 0.002],
        [r, plateOuter - 0.002],
        [r - 0.0025, plateOuter + 0.005],
        [0, plateOuter + 0.005]
      ],
      y,
      z,
      compact ? 6 : 12
    )
  }
  for (const y of tandems) {
    across(part, [y, chordZ], -plateInner - 0.001, plateInner + 0.001, 0.016, 6)
    clevis(part, [y, chordZ], [y, pivotZ], 0.015, 0.01, 0.022, compact ? 0 : 0.002, compact ? 2 : 3)
  }
  across(part, springTop, -plateInner - 0.001, plateInner + 0.001, 0.015, 6)
  clevis(part, springTop, alongSpring(springTop, 0.03), 0.012, 0.008, 0.018, 0, 2)

  const arm = capsule(armPivot, lead, 0.03, 0.028, compact ? 3 : 5)
  part.plate(arm, [], armInner, armOuter, compact ? 0 : 0.004)
  part.plate(arm, [], -armOuter, -armInner, 0)
  part.lathe(
    [
      [0, armOuter - 0.002],
      [0.022, armOuter - 0.002],
      [0.022, armOuter + 0.007],
      [0, armOuter + 0.007]
    ],
    ...lead,
    compact ? 6 : 12
  )
  const yoke = alongSpring(springLow, 0.03)
  across(part, yoke, -armInner - 0.001, armInner + 0.001, 0.014, 8)
  clevis(part, yoke, springLow, 0.012, 0.008, 0.018, 0, 2)
  return part.build()
}

function wheel(part: PodPart, at: P2, radius: number, side: number, idler: boolean, compact: boolean) {
  const x = side * 0.14,
    width = 0.1,
    d = (depth: number) => x - side * depth
  const cap = 0.24 * radius
  if (side < 0) {
    part.lathe(
      [
        [0, d(0)],
        [0.76 * radius, d(0)],
        [radius, d(0.006)],
        [radius, d(width)],
        [0, d(width)]
      ],
      ...at,
      compact ? 4 : 10,
      0,
      false,
      [rotor, tyre, tyre, rotor]
    )
  } else if (idler) {
    part.lathe(
      compact ? [
        [0, d(-0.004)], [cap, d(-0.004)], [0.76 * radius, d(-0.002)],
        [radius, d(0.01)], [radius, d(width - 0.008)], [0, d(width)]
      ] : [
        [0, d(-0.004)],
        [cap, d(-0.004)],
        [cap, d(0.016)],
        [0.66 * radius, d(0.006)],
        [0.76 * radius, d(-0.002)],
        [radius, d(0.01)],
        [radius, d(width - 0.008)],
        [0, d(width)]
      ],
      ...at,
      compact ? 8 : 24,
      0,
      false,
      compact ? [rotor, rotor, tyre, tyre, rotor] : [rotor, rotor, rotor, rotor, tyre, tyre, rotor]
    )
    boltCircle(part, at, d(0.0135), 0.4 * radius, 3, 0.5, 0.0065, compact ? 3 : 6)
  } else {
    part.lathe(
      compact ? [
        [0, d(-0.003)], [cap, d(-0.003)], [0.74 * radius, d(-0.001)],
        [radius, d(0.011)], [radius, d(width)], [0, d(width)]
      ] : [
        [0, d(-0.003)],
        [cap, d(-0.003)],
        [cap * 1.15, d(0.012)],
        [0.74 * radius, d(-0.001)],
        [radius, d(0.011)],
        [radius, d(width)],
        [0, d(width)]
      ],
      ...at,
      compact ? 6 : 20,
      0,
      false,
      compact ? [rotor, rotor, tyre, tyre, rotor] : [rotor, rotor, rotor, tyre, tyre, rotor]
    )
  }
}

function coilover(part: PodPart, compact: boolean) {
  const pos = (t: number): P3 => [0, ...alongSpring(springTop, t)]
  for (const eye of [springTop, springLow]) {
    part.lathe(
      [
        [0.006, -0.011],
        [0.013, -0.011],
        [0.013, 0.011],
        [0.006, 0.011]
      ],
      ...eye,
      6,
      Math.PI / 6,
      true
    )
    across(part, eye, -0.0145, 0.0145, 0.0064, 4)
  }
  const join = spring.length * 0.17 + 0.11
  part.tube(pos(0.01), pos(join), 0.016, 8)
  part.tube(pos(join), pos(spring.length - 0.01), 0.0065, 6)
  const start = 0.045,
    end = spring.length - 0.04
  for (const t of [start, end]) part.tube(pos(t - 0.003), pos(t + 0.003), 0.03, 6)

  const turns = 4.5,
    steps = Math.floor(turns * (compact ? 4 : 7)),
    section = 3
  const vertices: P3[] = [],
    faces: number[][] = []
  for (let k = 0; k <= steps; k++) {
    const t = k / steps,
      a = turns * TAU * t
    for (let j = 0; j < section; j++) {
      const b = (TAU * j) / section,
        radius = 0.0235 + 0.0048 * Math.cos(b)
      const station = start + 0.006 + t * (end - start - 0.012) + 0.0048 * Math.sin(b)
      const [, y, z] = pos(station)
      vertices.push([-radius * Math.cos(a), y - spring.z * radius * Math.sin(a), z + spring.y * radius * Math.sin(a)])
      if (k) {
        const last = (k - 1) * section,
          next = k * section,
          jj = (j + 1) % section
        faces.push([last + j, last + jj, next + jj, next + j])
      }
    }
  }
  faces.push([2, 1, 0], [steps * section, steps * section + 1, steps * section + 2])
  part.solid(vertices, faces)
}

function runningGear(compact: boolean) {
  const part = new PodPart('Track_Metal', rotor)
  for (const side of [1, -1]) {
    wheel(part, lead, 0.125, side, true, compact)
    wheel(part, trail, 0.115, side, true, compact)
  }
  across(part, trail, -plateOuter - 0.006, plateOuter + 0.008, 0.018, 8)
  across(part, lead, -armOuter - 0.004, armOuter + 0.004, 0.016, 8)
  for (const side of [1, -1]) {
    const pin = side * (plateInner - 0.002),
      head = side * (armOuter + 0.008)
    part.lathe(
      [
        [0, pin],
        [0.019, pin],
        [0.019, head],
        [0, head]
      ],
      ...armPivot,
      6,
      Math.PI / 6
    )
  }
  for (const py of tandems) {
    const a = py - bogieSpan,
      b = py + bogieSpan
    const rocker = rounded(
      [
        [a - 0.024, bogieZ + 0.002],
        [a - 0.004, bogieZ - 0.022],
        [py, pivotZ - 0.026],
        [b + 0.004, bogieZ - 0.022],
        [b + 0.024, bogieZ + 0.002],
        [b - 0.004, bogieZ + 0.022],
        [py + 0.024, pivotZ + 0.022],
        [py - 0.024, pivotZ + 0.022],
        [a + 0.004, bogieZ + 0.022]
      ],
      0.012,
      compact
    )
    part.plate(rocker, [], -0.01, 0.01, compact ? 0 : 0.0025)
    for (const side of [1, -1]) {
      const inner = side * 0.0105,
        outer = side * 0.0145
      part.lathe(
        [
          [0.0085, inner],
          [0.018, inner],
          [0.018, outer],
          [0.0085, outer]
        ],
        py,
        pivotZ,
        6,
        0,
        true
      )
    }
    part.lathe(
      [
        [0, -0.03],
        [0.01, -0.03],
        [0.01, -0.025],
        [0.008, -0.025],
        [0.008, 0.025],
        [0.014, 0.025],
        [0.014, 0.031],
        [0, 0.031]
      ],
      py,
      pivotZ,
      6,
      Math.PI / 6
    )
    for (const y of [a, b]) {
      across(part, [y, bogieZ], -0.042, 0.042, 0.014, 6)
      for (const side of [1, -1]) wheel(part, [y, bogieZ], bogieRadius, side, false, compact)
    }
  }
  coilover(part, compact)
  return part.build()
}

function antiRotationLink() {
  const part = new PodPart('Track_Struts', 'CyberAccent')
  const y = -0.17,
    z = -0.035,
    anchor: P3 = [-plateOuter - 0.012, y, z]
  const eye: P3 = [-0.222, y + 0.045, z + 0.04]
  const bracket = rounded(
    [
      [y - 0.035, z - 0.03],
      [y + 0.035, z - 0.03],
      [y + 0.022, z + 0.028],
      [y - 0.022, z + 0.028]
    ],
    0.01
  )
  part.plate(bracket, [], anchor[0], -plateOuter + 0.001, 0)
  const lerp = (t: number): P3 => [anchor[0] + (eye[0] - anchor[0]) * t, y + (eye[1] - y) * t, z + (eye[2] - z) * t]
  part.tube(anchor, lerp(0.55), 0.011, 6)
  part.tube(lerp(0.5), eye, 0.0055, 6)
  part.lathe(
    [
      [0.006, eye[0] - 0.008],
      [0.013, eye[0] - 0.008],
      [0.013, eye[0] + 0.008],
      [0.006, eye[0] + 0.008]
    ],
    eye[1],
    eye[2],
    6,
    -Math.PI / 2,
    true
  )
  return part.build()
}

export function buildPodHardware(sprocketPhase: number, compact = false) {
  return [carrier(compact), runningGear(compact), sprocket(sprocketPhase, compact), antiRotationLink()]
}
