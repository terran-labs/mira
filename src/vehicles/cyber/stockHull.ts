import * as T from 'three/webgpu'
import { cyberArches } from './shape'
import { buildCyberWindowCutters } from './stockGlassCuts'
import {
  box,
  carve,
  convex,
  facet,
  inside,
  intersect,
  offset,
  outside,
  slice,
  solidGroup,
  transform,
  type Solid
} from './cyberSolid'

const v = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
const steel = 'CyberSteel',
  clad = 'CyberCladding',
  liner = 'CyberLiner',
  interior = 'CyberInterior'
const frontZ = (y: number) => 1.791 + ((0.997 - 1.791) * (y - 0.375)) / (2.8 - 0.375)
const deckZ = (y: number) => 1.358 + ((1.791 - 1.358) * (y + 2.84)) / (0.375 + 2.84)
const recolor = (s: Solid, mat: string) => s.map((f) => ({ ...f, mat }))
const front = frontZ(2.49)
type Pair = [number, number]
function hullEnvelope() {
  const shoulder = v(1.016, 2.49, front)
  const plane = new T.Plane().setFromCoplanarPoints(shoulder, v(1.016, -2.84, 1.358), v(0.942, 1.297, 0.6))
  const flank = (p: T.Vector3) => p.setX(p.x - plane.distanceToPoint(p) / plane.normal.x)
  const brow = [v(0, 2.8, frontZ(2.8)), v(0.65, 2.8 - 0.069 * 0.65, frontZ(2.8 - 0.069 * 0.65)), shoulder]
  const corners = [
    v(0, 0.375, 1.791),
    v(0.775, 0.375, 1.791),
    v(0, -2.84, 1.358),
    v(1.016, -2.84, 1.358),
    ...brow,
    ...brow.map((p) => v(p.x, p.y - 0.04, p.z - 0.297)),
    v(0, 2.678, 0.453),
    v(0.68, 2.642, 0.453),
    v(0.943, 2.464, 0.453),
    ...[0, 0.875].flatMap((x) => [v(x, 1.297, 0.414), v(x, -1.189, 0.456)]),
    v(0.942, 1.297, 0.6),
    flank(v(0.942, -1.189, 0.6)),
    flank(v(0.933, -2.296, 0.705)),
    v(0, -2.74, 0.729),
    v(0.889, -2.74, 0.729)
  ]
  return convex(
    corners.flatMap((p) => (p.x > 0 ? [p, v(-p.x, p.y, p.z)] : [p])),
    steel
  )
}
/** Clip each primary fold with the single 3.8mm press-brake chamfer. */
function bevelHull(original: Solid) {
  let s = original
  for (let i = 0; i < original.length; i++)
    for (let j = i + 1; j < original.length; j++) {
      const a = original[i],
        b = original[j],
        angle = a.plane.normal.angleTo(b.plane.normal)
      if (angle < (14 * Math.PI) / 180) continue
      const edge = a.pts.filter((p) => Math.abs(b.plane.distanceToPoint(p)) < 1e-6)
      if (edge.length < 2) continue
      const n = a.plane.normal.clone().add(b.plane.normal).normalize()
      const plane = new T.Plane().setFromNormalAndCoplanarPoint(n, edge[0])
      plane.constant += 0.0038 * Math.sin(angle / 2)
      s = slice(s, plane, steel)
    }
  return s
}
const arches = cyberArches(0).map((a) => ({ axle: -a.axleZ[0], points: a.points.map(([z, y]): Pair => [-z, y]) }))
function prism(profile: Pair[], x0: number, x1: number, mat: string) {
  return convex(
    [x0, x1].flatMap((x) => profile.map(([y, z]) => v(x, y, z))),
    mat
  )
}
function buildWellCutters(grow: number) {
  return arches.flatMap(({ points }) =>
    [-1, 1].map((side) => {
      const mid = points.reduce((sum, p) => sum + p[0], 0) / points.length
      const outline = points.map(([y, z]): Pair => [y + Math.sign(y - mid) * grow, z + (z > 0.45 ? grow : 0)])
      return prism(
        [[outline[0][0], -1], ...outline, [outline[outline.length - 1][0], -1]],
        side * (0.54 - grow),
        side * 2,
        liner
      )
    })
  )
}
const wellProfiles = new Map<number, Solid[]>()
function wellCutters(grow: number) {
  let wells = wellProfiles.get(grow)
  if (!wells) {
    wells = buildWellCutters(grow)
    wellProfiles.set(grow, wells)
  }
  return wells
}
let envelope: ReturnType<typeof buildEnvelope> | undefined
function buildEnvelope() {
  const rough = hullEnvelope(),
    hull = bevelHull(rough)
  const cabin = intersect(
    transform(hull, (p) => v(p.x * 0.965, (p.y - 0.3) * 0.985 + 0.3, (p.z - 1) * 0.96 + 1)),
    box(v(2.4, 3.02, 1.53), v(0, 0.55, 1.235), interior)
  )
  return { rough, hull, cabin: recolor(cabin, interior), wells: wellCutters(0) }
}
export const stockCyberEnvelope = () => (envelope ??= buildEnvelope())

function shutlines() {
  const cuts: Solid[] = []
  for (const side of [-1, 1]) {
    for (const [y, top] of [
      [1.06, 1.16],
      [-0.08, 1.36],
      [-1.04, 1.41]
    ])
      cuts.push(box(v(0.04, 0.0055, top - 0.56), v(side * 1.01, y, (top + 0.56) / 2), liner))
    cuts.push(box(v(0.04, 2.1, 0.0055), v(side * 0.974, 0.01, 0.565), liner))
    cuts.push(box(v(0.0055, 0.055, 0.54), v(side * 0.895, -2.825, 1.01), liner))
    const dy = 1.88 - 2.58,
      dz = frontZ(1.88) - frontZ(2.58),
      pitch = Math.atan2(dz, dy)
    cuts.push(
      transform(box(v(0.0055, Math.hypot(dy, dz), 0.024), v(0, 0, 0), liner), (p) =>
        p
          .clone()
          .applyAxisAngle(v(1, 0, 0), pitch)
          .add(v(side * 0.905, 2.23, (frontZ(1.88) + frontZ(2.58)) / 2 + 0.004))
      )
    )
  }
  return cuts
}
function bellyCuts(sides: number) {
  return [-0.6, 0.6].flatMap((x) =>
    [0.997, -0.889].map((y) =>
      convex(
        [0.375, 0.46].flatMap((z) =>
          Array.from({ length: sides }, (_, j) =>
            v(x + 0.098 * Math.cos((2 * Math.PI * j) / sides), y + 0.098 * Math.sin((2 * Math.PI * j) / sides), z)
          )
        ),
        liner
      )
    )
  )
}
function tonneau(s: Solid) {
  const cover = convex(
    [0, 2].flatMap((z) => [-1, 1].flatMap((sign) => [v(sign * 0.8, -0.858, z), v(sign * 0.93, -2.84, z)])),
    steel
  )
  return s.flatMap((f) => {
    if (f.mat !== steel || f.plane.normal.dot(v(0, -0.433 / 3.215, 1).normalize()) < 0.9998) return [f]
    const pts = inside(f.pts, cover)
    return pts.length < 3 ? [f] : [...outside(f, cover), { ...f, pts, mat: 'CyberTonneau' }]
  })
}
function steelShell(hull: Solid, cabin: Solid, wells: Solid[], detail: boolean) {
  const windows = buildCyberWindowCutters(),
    cuts = [...windows, ...wells]
  if (detail) cuts.push(...shutlines(), ...bellyCuts(16))
  const keep = [
    ...(wells.length ? wellCutters(0.03) : []),
    prism(
      [
        [1.4, 0.1],
        [2.08, 0.1],
        [2.08, 1.104],
        [1.4, 0.96]
      ],
      -1.2,
      1.2,
      interior
    )
  ]
  const outer = carve(hull, cuts).flatMap((f) => {
    const inCab = inside(f.pts, cabin)
    if (inCab.length < 3) return [f]
    const result = outside(f, cabin)
    for (const k of keep) {
      const pts = inside(inCab, k)
      if (pts.length >= 3) result.push({ ...f, pts })
    }
    return result
  })
  const inner = carve(cabin, keep).flatMap((f) => {
    let fs: Solid = [{ ...f, pts: [...f.pts].reverse(), plane: f.plane.clone().negate() }]
    for (const cut of cuts) fs = fs.flatMap((q) => outside(q, cut))
    return fs
  })
  return tonneau([...outer, ...inner])
}

function surface(hull: Solid, axis: 'x' | 'z', at: T.Vector3, positive: boolean) {
  let bound = positive ? Infinity : -Infinity
  for (const f of hull) {
    const n = f.plane.normal[axis]
    if (positive ? n < 1e-8 : n > -1e-8) continue
    const hit = at[axis] - f.plane.distanceToPoint(at) / n
    bound = positive ? Math.min(bound, hit) : Math.max(bound, hit)
  }
  return bound
}
function archBand(hull: Solid, profile: Pair[], side: number, axle: number, level: number) {
  const pts = profile.map((p) => [...p] as Pair),
    floor = (y: number) => surface(hull, 'z', v(0.8 * side, y, 0), false)
  for (const back of [false, true]) {
    if (back) pts.reverse()
    while (pts.length > 2) {
      const [a, b] = pts,
        fa = floor(a[0]),
        fb = floor(b[0])
      if (a[1] >= fa - 0.001) break
      if (b[1] < fb) {
        pts.shift()
        continue
      }
      const t = (fa - a[1]) / (b[1] - a[1] - (fb - fa) + 1e-9)
      pts[0] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
      break
    }
    if (back) pts.reverse()
  }
  const stations = [pts[0]],
    dist = [0]
  for (let i = 1; i < pts.length; i++) {
    const [ay, az] = pts[i - 1],
      [by, bz] = pts[i],
      len = Math.hypot(by - ay, bz - az)
    const n = level ? 1 : Math.max(1, Math.min(3, Math.floor(len / 0.22)))
    for (let j = 1; j <= n; j++) {
      stations.push([ay + ((by - ay) * j) / n, az + ((bz - az) * j) / n])
      dist.push(dist[dist.length - 1] + len / n)
    }
  }
  const rings = stations.map(([y, z], i) => {
    const n = new T.Vector2()
    for (const j of [i - 1, i + 1])
      if (j >= 0 && j < stations.length) {
        const d = new T.Vector2(stations[j][0] - y, stations[j][1] - z).normalize()
        n.add(new T.Vector2(-d.y, d.x).multiplyScalar(j > i ? 1 : -1))
      }
    n.normalize()
    if (n.dot(new T.Vector2(y - axle, z - 0.45)) < 0) n.negate()
    let t = Math.min(1, dist[i] / 0.22, (dist[dist.length - 1] - dist[i]) / 0.22)
    t *= t * (3 - 2 * t)
    const band = 0.02 + 0.048 * t,
      flare = 0.005 + 0.083 * t
    const oy = Math.min(2.796, Math.max(-2.836, y + n.x * band)),
      oz = z + n.y * band
    const xs = surface(hull, 'x', v(0, y, z), true),
      xo = surface(hull, 'x', v(0, oy, oz), true)
    return [
      v(side * Math.max(0.56, xs - 0.22), y, z),
      v(side * (xs + flare), y, z),
      v(side * (xo + flare), oy, oz),
      v(side * (xo - 0.045), oy, oz)
    ]
  })
  const solid: Solid = []
  for (let j = 1; j < rings.length; j++)
    for (let k = 0; k < 4; k++) {
      const m = (k + 1) % 4,
        points = [rings[j - 1][k], rings[j][k], rings[j][m], rings[j - 1][m]]
      // The outer lip follows the changing flank planes, so each quad can twist.
      for (const ids of [
        [0, 1, 2],
        [0, 2, 3]
      ])
        solid.push(
          facet(
            (side > 0 ? ids : ids.reverse()).map((i) => points[i]),
            clad
          )
        )
    }
  solid.push(
    facet(side > 0 ? rings[0] : [...rings[0]].reverse(), clad),
    facet(side < 0 ? rings[rings.length - 1] : [...rings[rings.length - 1]].reverse(), clad)
  )
  return solid
}

function cladding(hull: Solid, level: number) {
  const solids = arches.flatMap(({ axle, points }) => [-1, 1].map((s) => archBand(hull, points, s, axle, level)))
  const clears = wellCutters(0.02),
    rearFace = -2.745,
    start = rearFace + 0.425
  const diffuserZ = (y: number) => 0.355 + ((start - y) / 0.425) * 0.145
  let bumper = recolor(offset(intersect(hull, box(v(2.6, 0.75, 0.305), v(0, 2.625, 0.5125), clad)), 0.014), clad)
  const slots: Solid[] = []
  for (const side of [-1, 1]) {
    const x = side * 0.4,
      z = 0.575
    const ny = (xx: number) =>
      Math.min(
        ...bumper
          .filter((f) => f.plane.normal.y > 1e-6)
          .map((f) => -f.plane.distanceToPoint(v(xx, 0, z)) / f.plane.normal.y)
      )
    const turn = Math.atan2(ny(x + 0.12) - ny(x - 0.12), 0.24)
    slots.push(
      transform(box(v(0.3, 0.1, 0.058), v(0, 0, 0), liner), (p) =>
        p
          .clone()
          .applyAxisAngle(v(0, 0, 1), turn)
          .add(v(x, ny(x), z))
      )
    )
  }
  solids.push(carve(bumper, level ? clears : [...slots, ...clears]))
  const rear = prism(
    [
      [rearFace + 0.585, 0.355],
      [start, 0.355],
      [rearFace, 0.5],
      [rearFace, 0.735],
      [rearFace + 0.075, 0.765],
      [rearFace + 0.585, 0.745]
    ],
    -0.975,
    0.975,
    clad
  )
  const rearCuts: Solid[] = []
  for (const s of [-1, 1]) {
    const edge = arches[1].points[0][0]
    rearCuts.push(
      convex(
        [0, 1.2].flatMap((z) => [v(s * 0.8, edge + 0.02, z), v(s * 1.4, edge + 0.02, z), v(s * 1.4, edge - 0.28, z)]),
        clad
      )
    )
  }
  if (!level) {
    const angle = (20 * Math.PI) / 180,
      d = v(0, -Math.cos(angle), -Math.sin(angle))
    for (const x of [-0.6, -0.2, 0.2, 0.6]) {
      const y = rearFace + 0.105,
        mouth = v(x, y, diffuserZ(y) - 0.01)
      rearCuts.push(
        convex(
          [-0.16, 0.06].flatMap((t) =>
            Array.from({ length: 16 }, (_, i) => {
              const a = (2 * Math.PI * i) / 16
              return mouth
                .clone()
                .addScaledVector(d, t)
                .add(
                  v(0.074 * Math.cos(a), -0.074 * Math.sin(a) * Math.sin(angle), 0.074 * Math.sin(a) * Math.cos(angle))
                )
            })
          ),
          liner
        )
      )
    }
  }
  solids.push(carve(rear, [...rearCuts, ...clears]))
  if (level !== 2)
    for (const x of [-0.8, -0.4, 0, 0.4, 0.8])
      solids.push(
        prism(
          [
            [start + 0.02, 0.36],
            [rearFace + 0.035, 0.405],
            [rearFace + 0.013, 0.43],
            [rearFace + 0.013, diffuserZ(rearFace + 0.013) + 0.02],
            [start + 0.02, diffuserZ(start + 0.02) + 0.02]
          ],
          x - 0.011,
          x + 0.011,
          clad
        )
      )
  for (const s of [-1, 1]) solids.push(carve(box(v(0.1, 3.7, 0.12), v(s * 0.955, 0.074, 0.4), clad), clears))
  const lo = arches[1].points[arches[1].points.length - 1][0] + 0.05,
    hi = arches[0].points[0][0] - 0.05
  const plate = convex(
    [-1, 1].flatMap((s) => [
      v(s * 0.9, lo, 0.428),
      v(s * 0.9, hi, 0.428),
      v(s * 0.88, lo + 0.02, 0.395),
      v(s * 0.88, hi - 0.02, 0.395)
    ]),
    clad
  )
  solids.push(level ? plate : carve(plate, bellyCuts(16)))
  return solids
}
/** The belly plate is viewed from below. Four square mouths represent the
 * same thruster clearances that use sixteen sides in the near build. */
function farBellyPlate(): Solid {
  const lo = arches[1].points[arches[1].points.length - 1][0] + 0.07,
    hi = arches[0].points[0][0] - 0.07
  const outline = [
    [-0.88, lo],
    [0.88, lo],
    [0.88, hi],
    [-0.88, hi]
  ].map(([x, y]) => new T.Vector2(x, y))
  const holes = [-0.6, 0.6].flatMap((x) =>
    [0.997, -0.889].map((y) =>
      [
        [0.098, 0],
        [0, 0.098],
        [-0.098, 0],
        [0, -0.098]
      ].map(([dx, dy]) => new T.Vector2(x + dx, y + dy))
    )
  )
  const coords = [...outline, ...holes.flat()]
  const at = (p: T.Vector2, z: number) => v(p.x, p.y, z)
  const faces = T.ShapeUtils.triangulateShape(outline, holes).flatMap((t) => [
    facet(t.map((i) => at(coords[i], 0.428)), clad),
    facet(t.map((i) => at(coords[i], 0.395)).reverse(), clad)
  ])
  for (const hole of holes)
    hole.forEach((p, i) => {
      const q = hole[(i + 1) % hole.length]
      faces.push(facet([at(p, 0.395), at(p, 0.428), at(q, 0.428), at(q, 0.395)], liner))
    })
  return faces
}

/** At silhouette distance Blender's collapse leaves broad folded panels. Build
 * those spans directly from the roof planes, wheel openings and sill stations.
 * The glass and light bars are added by distant() with their own materials. */
function farFoldedShell(): Solid[] {
  const panels: Solid = []
  // Split twisted panels along their fold, retaining a flat normal on each half.
  function panel(mat: string, outward: T.Vector3, ...corners: T.Vector3[]) {
    for (let i = 2; i < corners.length; i++) {
      const triangle = [corners[0], corners[i - 1], corners[i]]
      const face = facet(triangle, mat)
      if (face.plane.normal.dot(outward) < 0) {
        face.pts.reverse()
        face.plane.negate()
      }
      panels.push(face)
    }
  }
  const up = v(0, 0, 1), ahead = v(0, 1, 0), behind = v(0, -1, 0), down = v(0, 0, -1)
  const mirror = (p: T.Vector3) => v(-p.x, p.y, p.z)
  function span(mat: string, normal: T.Vector3, a: T.Vector3, b: T.Vector3) {
    panel(mat, normal, a, mirror(a), mirror(b), b)
  }
  const roofFront = (x: number, y: number) => v(x, y, frontZ(y))
  const roofRear = (x: number, y: number) => v(x, y, deckZ(y))
  const peak = roofFront(0.77, 0.39), deck = roofRear(0.78, -0.86)
  const brow = roofFront(0.885, 2.665), shoulder = roofFront(1.016, 2.49)
  const windshield = roofFront(0.915, 1.90), nose = v(0.966, 2.53, 0.51)
  const tail = v(0.98, -2.84, 1.34), tailFoot = v(0.89, -2.61, 0.665)
  const rearSill = v(0.93, arches[1].points.at(-1)![0], 0.59)
  const rearHaunch = v(0.84, arches[1].points[0][0] - 0.08, 0.63)
  const door = v(1.01, -0.07, 1.30), quarter = v(0.99, -1, 1.36)
  const glassFront = v(0.965, 2.015, 1.195), glassRear = v(0.86, -0.94, 1.58)
  const pillarTop = v(0.83, -0.12, deckZ(-0.12) - 0.045)
  const noseFloor = v(0.54, 2.54, 0.50), floorFront = v(0.70, 1.1, 0.42)
  const floorRear = v(0.70, -0.99, 0.45)
  // The glazing dips to a V at the base of the windshield. Keep the hood
  // below that edge and carry the narrow steel bridge across the roof peak.
  const windshieldToe = roofFront(0, 2.0)
  panel(steel, up, brow, mirror(brow), windshieldToe)
  panel(steel, up, brow, windshieldToe, windshield)
  panel(steel, up, mirror(brow), mirror(windshield), windshieldToe)
  span(steel, up, peak, roofRear(0.745, 0.36))
  span('CyberTonneau', up, deck, tail)
  // Opposite ends of the lower folds meet different stations on the
  // collapsed pan. Their diagonal crease breaks the broad bumper highlight.
  panel(steel, ahead, nose, brow, mirror(brow))
  panel(steel, ahead, nose, mirror(brow), mirror(noseFloor))
  panel(steel, ahead, mirror(nose), mirror(noseFloor), mirror(brow))
  const tailCorner = (side: number) => v(side * tailFoot.x, tailFoot.y - side * 0.135, tailFoot.z + side * 0.065)
  panel(steel, behind, tail, mirror(tail), tailCorner(-1))
  panel(steel, behind, tail, tailCorner(-1), tailCorner(1))
  span(steel, down, noseFloor, floorFront)
  span(steel, down, floorFront, floorRear)
  span(steel, down, floorRear, rearHaunch)
  panel(steel, down, rearHaunch, mirror(rearHaunch), tailCorner(-1), tailCorner(1))

  // The cabin stays open under the separate panes. The deep dash and rear
  // bulkhead give the glazing its dark backing without carving an inner hull.
  const dash = v(0.96, 1.36, 0.87), seatFloor = v(0.85, -0.96, 0.47)
  const footwell = v(0.51, dash.y, 0.525), dashLip = v(0.51, 1.55, 1.0)
  span(interior, up, footwell, seatFloor)
  span(interior, behind, dash, footwell)
  span(interior, up, dashLip, dash)
  span(interior, up, glassFront, dashLip)
  span(interior, down, windshield, glassFront)
  span(interior, ahead, seatFloor, glassRear)
  for (const side of [-1, 1]) {
    const flank = v(side, 0, 0)
    // The sill on the right collapses into the floor at the front arch.
    // The left retains the higher outer edge, changing the highlight for
    // someone approaching the same fold from the other side.
    const frontSill = v(0.875 - side * 0.085, arches[0].points[0][0], 0.475 - side * 0.065)
    const frontFold = v(1.016 - side * 0.01, 1.10 + side * 0.04, 1.07 - side * 0.08)
    const handed = (p: T.Vector3) => side > 0 ? p : mirror(p)
    function sidePanel(mat: string, ...points: T.Vector3[]) {
      panel(mat, mat === interior ? flank.clone().negate() : flank, ...points.map(handed))
    }
    sidePanel(steel, shoulder, brow, nose)
    sidePanel(steel, windshield, brow, shoulder)
    sidePanel(steel, peak, windshield, shoulder)
    sidePanel(steel, peak, shoulder, glassFront)
    sidePanel(steel, door, glassFront, shoulder, frontFold)
    sidePanel(steel, door, frontFold, rearSill, quarter)
    sidePanel(steel, frontFold, shoulder, nose, frontSill)
    sidePanel(steel, frontFold, frontSill, rearSill)
    sidePanel(steel, rearSill, frontSill, floorFront, floorRear)
    sidePanel(steel, quarter, rearSill, rearHaunch, tail)
    panel(steel, flank, handed(rearHaunch), tailCorner(side), handed(tail))
    sidePanel(steel, tail, deck, peak)
    sidePanel(steel, quarter, tail, glassRear)
    const roofLip = v(0.79, 0.37, 1.75), backSill = v(0.95, -0.12, 1.34)
    sidePanel(steel, glassFront, roofLip, peak)
    sidePanel(steel, door, peak, pillarTop, backSill)
    sidePanel(steel, glassRear, pillarTop, peak, tail)
    sidePanel(steel, quarter, door, backSill)
    sidePanel(steel, quarter, backSill, v(0.97, -0.9, 1.39))
    sidePanel(clad, door, glassFront, v(0.93, -0.04, 1.34))
    sidePanel(clad, peak, door, v(0.79, -0.07, pillarTop.z))
    // The outer fender collapses against the steel on the left. At the
    // opposite wheel its liner opens back from the outboard lip to the pan.
    if (side > 0) sidePanel(liner, frontFold, frontSill, noseFloor, nose)
    else sidePanel(steel, nose, frontSill, noseFloor)
    sidePanel(liner, rearSill, floorRear, rearHaunch)
    sidePanel(interior, footwell, dash, seatFloor)
    sidePanel(interior, quarter, seatFloor, dash, glassFront)
    sidePanel(interior, quarter, glassRear, seatFloor)
    // Each wheel arch collapses to a single dark fold. The inner station
    // turns behind the steel flank; only the outer shoulder breaks its outline.
    for (const { axle, points } of arches) {
      const fore = axle > 0
      const root = fore ? v(1, points[0][0] - 0.06, 0.51) : v(0.98, points.at(-1)![0] + 0.04, 0.65)
      const lip = fore ? v(1.10, axle + 0.47, 0.96) : v(1.09, axle - 0.025, 1.13)
      const inner = fore ? v(0.77, axle - 0.13, 1.10) : v(0.92, points[0][0] + 0.04, 0.88)
      const stations = [root, lip, inner].map(handed)
      panel(clad, fore ? flank.clone().negate() : flank, ...stations)
    }
    const rocker = [v(0.95, rearSill.y, 0.4), v(0.955 - side * 0.015, frontSill.y, 0.34), v(0.96, frontSill.y, 0.46)]
    panel(clad, v(-1, 0, 0), ...rocker.map(handed))
  }
  const chin = v(0.925, 2.54, 0.465), chinTip = v(0.43, 2.735, 0.625)
  span(clad, ahead, chin, chinTip)
  const chinRear = v(0.52, 2.34, 0.59)
  span(clad, down, chin, chinRear)
  span(clad, up, chinTip, chinRear)
  for (const side of [-1, 1]) {
    const cap = [chin, chinTip, chinRear].map((p) => side > 0 ? p : mirror(p))
    panel(clad, v(side, 0, 0), ...cap)
  }
  const panEdge = v(0.67, -2.75, 0.525)
  const panTop = v(0.55, -2.22, 0.76), panFloor = v(0.54, -2.23, 0.41)
  span(clad, behind, panEdge, panTop)
  for (const side of [-1, 1]) {
    const cap = [panEdge, panTop, panFloor].map((p) => side > 0 ? p : mirror(p))
    panel(clad, v(side, 0, 0), ...cap)
  }
  span(clad, down, panEdge, panFloor)
  for (const x of [-0.8, -0.4, 0, 0.4, 0.8]) {
    for (const side of [-1, 1]) {
      const edge = x + side * 0.006
      panel(clad, v(side, 0, 0), v(edge, -2.32, 0.365), v(edge, -2.72, 0.41), v(edge, -2.73, 0.52))
    }
  }
  return [panels, farBellyPlate()]
}
function distant(geometry: Solid[], hardware: readonly T.Group[], level: number) {
  const g = solidGroup('LOD' + level, geometry)
  for (const node of hardware)
    if (['Shared_Window', 'Shared_FrontLight', 'Shared_RearLight'].includes(node.name)) g.add(node.clone(true))
  return g
}
export function buildCyberHull(hardware: readonly T.Group[]): T.Group[] {
  const { hull, rough, cabin, wells } = stockCyberEnvelope()
  const skin = solidGroup('LOD0_Steel', [steelShell(hull, cabin, wells, true)])
  const trim = solidGroup('LOD0_Cladding', cladding(hull, 0))
  const midTrim = cladding(rough, 1)
  const medium = distant([steelShell(rough, cabin, wells, false), ...midTrim], hardware, 1)
  const farGeometry = farFoldedShell()
  const far = distant(farGeometry, hardware, 2)
  return [skin, trim, medium, far]
}
