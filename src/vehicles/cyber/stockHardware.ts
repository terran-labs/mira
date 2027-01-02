import * as T from 'three/webgpu'
import type { SliceStep } from '../../core/sliced'
import { box, carve, intersect, offset, solidGroup, type Solid } from './cyberSolid'
import { lightBarClip, stockCyberEnvelope } from './stockHull'
import { buildCyberWindowCutters } from './stockGlassCuts'
import { StockParts, type Point } from '../omega/stockGeometry'
import { CYBER_CONFIG } from './params'
import { aeroCover } from './aeroCover'
import { CYBER_SHAPE, CYBER_THRUSTER_SPEC, beltHeight, doorSkinX, sideGlassX } from './shape'

const tau = Math.PI * 2
type Pair = readonly [number, number]

function named(name: string, parts: StockParts) {
  const node = parts.build()
  node.name = name
  return node
}

// Blender's folded cabin panels have flat face normals. Building separate named groups keeps the
// driver's seat hideable in cockpit view and the stationary caliper independent of wheel spin.
export function cyberCabin(offroad = false) {
  const interior = new StockParts(),
    trim = new StockParts(),
    seats = new StockParts()
  const driver = new StockParts(),
    screen = new StockParts()
  const box = (parts: StockParts, role: string, size: Point, at: Point, turn: Point = [0, 0, 0]) =>
    parts.box(role, size, at, 0, turn, 0)
  if (!offroad) fitCyberCabin(CYBER_CONFIG.standard, interior, seats)
  // The shared offroad door card ends above the rear idler of the front
  // pod when it rocks toward the dash at maximum bump.
  dashboard(interior, screen, offroad ? 0.835 : 0.63)
  box(interior, 'CyberInterior', [0.3, 1.3, 0.22], [0, 0.62, 0.61])
  box(seats, 'CyberSeat', [0.26, 0.42, 0.05], [0, 0.42, 0.745])
  box(interior, 'CyberLiner', [1.1, 0.012, 0.3], [0, -0.948, 1.22])
  for (const z of [1.382, 1.058]) box(trim, 'CyberInteriorLight', [1.14, 0.014, 0.024], [0, -0.946, z])
  for (const side of [-1, 1]) {
    box(trim, 'CyberInteriorLight', [0.024, 0.014, 0.33], [side * 0.57, -0.946, 1.22])
    // The pillar leans with the glass above the belt. Below it the door
    // turns back inward. Seat the foot inside the narrowest shared skin
    // before applying the tandem truck's scale to the whole cabin.
    trim.rings('CyberInteriorLight', [[0.15, 1.05], [0.135, beltHeight(0.135)], [0.096, 1.678]].map(([y, z]) =>
      [[-0.039, 0.024], [0.039, 0.024], [0.039, 0.055], [-0.039, 0.055]].map(([dy, inset]): Point => {
        const x = Math.min(doorSkinX(z), sideGlassX(y + dy, z), cabinWallX(y + dy, z))
        return [side * (x - inset), y + dy, z]
      })
    ), 0)
    const x = side * 0.42
    box(seats, 'CyberSeat', [0.5, 0.5, 0.13], [x, 0.54, 0.62])
    const dst = side < 0 ? driver : seats,
      role = side < 0 ? 'CyberDriverSeat' : 'CyberSeat'
    box(dst, role, [0.48, 0.12, 0.62], [x, 0.25, 0.96], [-0.16, 0, 0])
    box(dst, role, [0.24, 0.09, 0.16], [x, 0.185, 1.33], [-0.16, 0, 0])
  }
  for (const [size, at] of [
    [
      [0.34, 0.03, 0.035],
      [-0.42, 1.06, 1.005],
    ],
    [
      [0.24, 0.03, 0.03],
      [-0.42, 1.06, 0.915],
    ],
    [
      [0.035, 0.03, 0.12],
      [-0.575, 1.06, 0.96],
    ],
    [
      [0.035, 0.03, 0.12],
      [-0.265, 1.06, 0.96],
    ],
  ] as [Point, Point][])
    box(interior, 'CyberInterior', size, at, [-0.35, 0, 0])
  box(interior, 'CyberInterior', [0.05, 0.22, 0.05], [-0.42, 1.17, 0.94], [0.35, 0, 0])
  return [
    named('Shared_Interior', interior),
    named('Shared_Trim', trim),
    named('Shared_Seats', seats),
    named('Shared_DriverSeat', driver),
    named('Shared_Screen', screen),
  ]
}

/** End the footwell at the tub. The tandem rises under the bench and
 * the articulated pods swing under the front floor. Only these parts
 * need to travel with a particular body instead of the common cabin. */
export function fitCyberCabin(config: number, interior: StockParts, seats = interior) {
  const six = config === CYBER_CONFIG.leviathan, tracked = config === CYBER_CONFIG.tracks
  const start = six ? -0.40 : tracked ? -0.72 : -0.84
  const end = tracked ? 0.924 : config === CYBER_CONFIG.knobby ? 1.31 : 1.44
  interior.box('CyberInterior', [1.76, end - start, 0.06], [0, (end + start) / 2, 0.48], 0, [0, 0, 0], 0)
  const bench = six ? 1.06 : 1.5
  seats.box('CyberSeat', [bench, 0.48, 0.13], [0, -0.46, 0.62], 0, [0, 0, 0], 0)
  seats.box('CyberSeat', [bench, 0.12, 0.56], [0, -0.74, 0.93], 0, [-0.12, 0, 0], 0)
  for (const x of [-bench / 3, 0, bench / 3]) seats.box('CyberSeat', [0.24, 0.08, 0.14], [x, -0.785, 1.25], 0, [-0.12, 0, 0], 0)
}

/** Where the inside of the body closes across a cabin trim section. */
function cabinWallX(y: number, z: number): number {
  return Math.min(...stockCyberEnvelope().cabin.flatMap(({ plane }) => {
    const { x, y: ny, z: nz } = plane.normal
    return x > 1e-6 ? [-(ny * y + nz * z + plane.constant) / x] : []
  })) + 0.003
}

function dashboard(interior: StockParts, screen: StockParts, doorBase: number) {
  const matte = 'CyberInterior'
  const satin = 'CyberInteriorLight'
  // The strip sits on the back of a formed channel, with the top lip and lower
  // return sharing their edges.
  const profile: readonly Pair[] = [
    [1.91, 1.124], [1.50, 1.085], [1.27, 1.062], [1.245, 1.047],
    [1.26, 1.039], [1.259, 1.031], [1.24, 1.025], [1.26, 0.998],
    [1.46, 0.981], [1.86, 1.068],
  ]
  const stations = [-0.86, -0.68, 0.68, 0.86]
  const endReturn = 0.11
  const strip = 4
  const count = profile.length
  const sections = stations.map((x, i) => profile.map(([y, z]): Point => {
    // Return the brow into the door at each end, following the glazing taper.
    const sideReturn = i === 0 || i === stations.length - 1 ? endReturn : 0
    return [x, y - sideReturn, z]
  }))
  // The windshield-side shoulder needs to pass in front of the upper cladding
  // from the driver's eye. The deeper underside seats into the door cap.
  const corner = (side: number, section: Point[]): Point[] => section.map(([, y, z], i) => {
    const shoulder = 1.085 + (y - 1.39) * (1.124 - 1.085) / (1.80 - 1.39)
    const height = i < 2 ? Math.max(z, shoulder) + 0.014 : z + (i < 4 ? 0.014 : i < 7 ? 0 : -0.020)
    const station = i >= 7 ? y + 0.052 : y
    return [side * cabinWallX(station, height), station, height]
  })
  sections.unshift(corner(-1, sections[0]))
  sections.push(corner(1, sections.at(-1)!))
  const points = sections.flat()
  const liner = 'CyberLiner'
  const faces: number[][] = [profile.map((_, i) => count - 1 - i)]
  const materials = [liner]
  for (let station = 0; station < sections.length - 1; station++) {
    const offset = station * count
    const returnFace = station === 0 || station === sections.length - 2
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % count
      faces.push([offset + i, offset + next, offset + next + count, offset + i + count])
      materials.push(returnFace ? liner : i === strip ? satin : matte)
    }
  }
  faces.push(profile.map((_, i) => (sections.length - 1) * count + i))
  materials.push(liner)
  interior.surface(materials, points, faces, 0)

  const [topY, topZ] = profile[strip]
  const [bottomY, bottomZ] = profile[strip + 1]
  doorCards(interior, matte, satin, stations.at(-1)!, [topY - endReturn, topZ], [bottomY - endReturn, bottomZ], doorBase)
  interior.box(matte, [0.46, 0.036, 0.238], [0.02, 1.220, 1.124], 0.012, [-0.3, 0, 0], 0)
  // Sink the display into the chamfered housing. A taper flares into the shelf
  // behind it, leaving the offset display visibly supported when viewed sideways.
  displayFace(screen, [0.426, 0.012, 0.206], [0.02, 1.202, 1.130], -0.3)
  interior.rings(matte, [
    [[-0.074, 1.25, 1.04], [0.114, 1.25, 1.04], [0.114, 1.39, 1.04], [-0.074, 1.39, 1.04]],
    [[-0.046, 1.228, 1.105], [0.086, 1.228, 1.105], [0.086, 1.266, 1.105], [-0.046, 1.266, 1.105]],
  ], 0)
}

/** A narrow bevel around the display glass, using its existing
 * material so the driver sees an edge highlight as the viewing angle changes. */
function displayFace(parts: StockParts, size: Point, at: Point, pitch: number) {
  const [width, thickness, height] = size
  const turn = new T.Euler(pitch, 0, 0)
  const centre = new T.Vector3(...at)
  const sections = [[thickness / 2, 0], [-thickness / 2 + 0.002, 0], [-thickness / 2, 0.003]]
  const rings = sections.map(([y, inset]) => {
    const w = width / 2 - inset, h = height / 2 - inset, corner = 0.009 - inset
    return [
      [-w + corner, -h], [w - corner, -h], [w, -h + corner], [w, h - corner],
      [w - corner, h], [-w + corner, h], [-w, h - corner], [-w, -h + corner],
    ].map(([x, z]): Point => new T.Vector3(x, y, z).applyEuler(turn).add(centre).toArray())
  })
  parts.rings('CyberScreen', rings, 0)
}

/** The satin face is inset into the same door card that forms its cap and
 * lower return. Follow the height and rake of the brow at the A-pillar. */
function doorCards(parts: StockParts, matte: string, satin: string, dashEdge: number, top: Pair, bottom: Pair, doorBase: number) {
  for (const side of [-1, 1]) {
    const back = (y: number): Point[] => section(0.885, y, y)
    const points = [...back(-0.29), ...back(0.38), ...section(dashEdge - 0.002, top[0], bottom[0], 0.076)]
    const count = points.length / 3
    const faces = [Array.from({ length: count }, (_, i) => i)]
    const roles = [matte]
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < count; i++) {
        const a = row * count + i
        const b = row * count + (i + 1) % count
        faces.push([a, a + count, b + count, b])
        roles.push(row === 1 && i === 4 ? satin : i === 2 ? 'CyberLiner' : matte)
      }
    }
    faces.push(Array.from({ length: count }, (_, i) => points.length - 1 - i))
    if (side < 0) for (const face of faces) face.reverse()
    roles.push(matte)
    parts.surface(roles, points, faces, 0)

    function section(x: number, topY: number, bottomY: number, overlap = 0): Point[] {
      const [zTop, zBottom] = [top[1], bottom[1]]
      // Back the dash seam with the door cap itself. Only the outer edge
      // extends under the brow, so the inset strip still meets its original end.
      const wallY0 = bottomY + overlap, wallY1 = topY + overlap
      return [
        [side * x, bottomY, doorBase],
        [side * cabinWallX(wallY0, doorBase), wallY0, doorBase],
        [side * cabinWallX(wallY1, zTop + 0.016), wallY1, zTop + 0.016],
        [side * x, topY, zTop + 0.009],
        [side * (x + 0.002), topY, zTop],
        [side * (x + 0.002), bottomY, zBottom],
        [side * x, bottomY, zBottom - 0.008],
      ]
    }
  }
}

/** Sleeved bumper jets in the existing alloy and dark liner palette. StockParts
 * uses forward Y and up Z. Extend the sleeve into the sloping cladding. */
export function bumperJets() {
  const parts = new StockParts()
  const segments = 12
  const { rear, retro, yaw } = CYBER_THRUSTER_SPEC
  for (const port of [...yaw, ...retro, ...rear]) {
    const lip = port.r * 1.28
    const section = [[-0.2, lip], [-0.01, lip], [0, port.r * 1.16], [0, port.r], [-0.022, port.r * 0.67]]
    const dx = -port.dir[0], dy = port.dir[2]
    const points: Point[] = [], faces: number[][] = [], roles: string[] = []
    for (const [depth, radius] of section) {
      for (let i = 0; i < segments; i++) {
        const angle = tau * i / segments, u = Math.cos(angle) * radius
        points.push([port.x + dx * depth - dy * u, -port.z + dy * depth + dx * u,
          port.y + CYBER_SHAPE.ground + Math.sin(angle) * radius])
      }
    }
    for (let k = 0; k < section.length - 1; k++) {
      for (let i = 0; i < segments; i++) {
        const a = k * segments + i, b = k * segments + (i + 1) % segments
        faces.push([a, b, b + segments, a + segments])
        roles.push(k === 1 || k === 2 ? 'CyberAlloy' : 'CyberLiner')
      }
    }
    faces.push(Array.from({ length: segments }, (_, i) => points.length - segments + i))
    faces.push(Array.from({ length: segments }, (_, i) => segments - 1 - i))
    roles.push('CyberLiner', 'CyberLiner')
    parts.surface(roles, points, faces, 0)
  }
  return named('Standard_BumperJets', parts)
}

/** Split the fallback lens without changing the shared variant models. */
export function fallbackRearLight() {
  const parts = new StockParts()
  parts.box('CyberLiner', [1.98, 0.061, 0.077], [0, -2.808, 1.309])
  parts.box('CyberRunningLamp', [1.66, 0.012, 0.014], [0, -2.836, 1.327])
  parts.box('CyberTailLamp', [0.692, 0.012, 0.017], [0, -2.836, 1.301])
  for (const side of [-1, 1])
    parts.box('CyberTailLamp', [0.131, 0.012, 0.068], [side * 0.92, -2.836, 1.309])
  return named('Shared_RearLight', parts)
}

export function standardThrusters() {
  return thrusters(true)
}

function thrusters(standard = false) {
  const parts = new StockParts()
  const profile = [
    [0, 0.03],
    [0.055, 0.038],
    [0.095, 0.052],
    [0.114, 0.064],
    [0.119, 0.062],
    [0.112, 0.054],
    [0.075, 0.036],
    [0.02, 0.02],
  ]
  function bell(mouth: Point, dy: number, dz: number, segments: number, radial: number, axial: number, mouthDistance: number) {
    const points: Point[] = [],
      faces: number[][] = [],
      roles: string[] = []
    for (const [s, r] of profile)
      for (let j = 0; j < segments; j++) {
        const angle = (tau * j) / segments,
          length = s * axial - mouthDistance
        points.push([
          mouth[0] + r * radial * Math.cos(angle),
          mouth[1] + dy * length + dz * r * radial * Math.sin(angle),
          mouth[2] + dz * length - dy * r * radial * Math.sin(angle),
        ])
      }
    for (let k = 1; k < profile.length; k++)
      for (let j = 0; j < segments; j++) {
        const a = (k - 1) * segments + j,
          b = (k - 1) * segments + ((j + 1) % segments)
        faces.push([a, b, b + segments, a + segments])
        roles.push(k < 5 ? 'CyberAlloy' : 'CyberLiner')
      }
    for (const k of [0, profile.length - 1]) {
      const length = profile[k][0] * axial - mouthDistance
      const centre = points.push([mouth[0], mouth[1] + dy * length, mouth[2] + dz * length]) - 1
      for (let j = 0; j < segments; j++) {
        const a = k * segments + j,
          b = k * segments + ((j + 1) % segments)
        faces.push(k === 0 ? [centre, b, a] : [centre, a, b])
        roles.push(k === 0 ? 'CyberAlloy' : 'CyberLiner')
      }
    }
    parts.surface(roles, points, faces, 0)
  }
  if (standard) {
    for (const p of CYBER_THRUSTER_SPEC.lift) bell([p.x, -p.z, p.y + CYBER_SHAPE.ground], 0, -1, 16, 1.35, 0.8, 0.119 * 0.8)
    return named('Shared_Thruster', parts)
  }
  const angle = (20 * Math.PI) / 180,
    diffuser = -2.745,
    my = diffuser + 0.105
  const mz = 0.355 + ((0.425 - 0.105) / 0.425) * 0.145 - 0.01
  for (const x of [-0.6, -0.2, 0.2, 0.6]) bell([x, my, mz], -Math.cos(angle), -Math.sin(angle), 14, 1, 1, 0.114)
  for (const x of [-0.6, 0.6]) for (const y of [0.997, -0.889]) bell([x, y, 0.4], 0, -1, 16, 1.35, 0.8, 0.119 * 0.8)
  return named('Shared_Thruster', parts)
}

/** Build the shared carcass, rim barrel, rotor and stationary caliper around the X axle. */
export function buildCyberWheel(hw: number, rim: number, finish: (spin: StockParts) => void) {
  const spin = new StockParts(),
    caliper = new StockParts()
  const radius = 0.45,
    face = hw * 0.82
  // Revolve each closed radial section around the axle, welding the centre at each end of a cap.
  function lathe(role: string, profile: Pair[], segments: number, smooth = false) {
    const points: Point[] = [],
      faces: number[][] = []
    const rings = profile.map(([r, x]) => {
      if (r === 0) return Array<number>(segments).fill(points.push([x, 0, 0]) - 1)
      return Array.from({ length: segments }, (_, j) => {
        const a = (tau * j) / segments
        return points.push([x, r * Math.sin(a), r * Math.cos(a)]) - 1
      })
    })
    let area = 0
    profile.forEach(([r, x], i) => {
      const [r1, x1] = profile[(i + 1) % profile.length]
      area += r * x1 - r1 * x
    })
    for (let i = 0; i < rings.length; i++)
      for (let j = 0; j < segments; j++) {
        const next = (i + 1) % rings.length,
          k = (j + 1) % segments
        const ids = [...new Set([rings[i][j], rings[next][j], rings[next][k], rings[i][k]])]
        if (ids.length >= 3) faces.push(area > 0 ? ids : ids.reverse())
      }
    spin.surface(role, points, faces, smooth ? 180 : 0)
  }
  lathe(
    'CyberTyre',
    [
      [rim, -hw * 0.82],
      [rim + 0.022, -hw * 0.94],
      [radius * 0.78, -hw * 1.02],
      [radius * 0.93, -hw * 0.99],
      [radius * 0.985, -hw * 0.89],
      [radius, -hw * 0.74],
      [radius, hw * 0.74],
      [radius * 0.985, hw * 0.89],
      [radius * 0.93, hw * 0.99],
      [radius * 0.78, hw * 1.02],
      [rim + 0.022, hw * 0.94],
      [rim, hw * 0.82],
    ],
    32,
    true,
  )
  lathe(
    'CyberAlloy',
    [
      [rim, -hw * 0.82],
      [rim - 0.022, -hw * 0.7],
      [rim - 0.026, face - 0.045],
      [rim - 0.01, face - 0.01],
      [rim, face],
    ],
    24,
  )
  lathe(
    'CyberLiner',
    [
      [rim - 0.026, face - 0.045],
      [rim * 0.52, face - 0.095],
      [0.085, face - 0.075],
      [0, face - 0.065],
      [0, face - 0.09],
      [rim - 0.026, face - 0.065],
    ],
    24,
  )
  lathe(
    'CyberRotor',
    [
      [0.065, face - 0.115],
      [0.195, face - 0.115],
      [0.195, face - 0.09],
      [0.065, face - 0.09],
    ],
    20,
  )
  finish(spin)
  caliper.box('CyberAccent', [0.056, 0.135, 0.082], [face - 0.102, -0.158, 0.035], 0, [0.22, 0, 0], 0)
  return [named('Wheel_Spin', spin), named('Wheel_Caliper', caliper)]
}

export function aeroWheel() {
  return buildCyberWheel(0.152, 0.258, spin => aeroCover(spin, 0.45, 0.152))
}

function lightsAndGlass() {
  const { hull, cabin: cavity } = stockCyberEnvelope()
  const windows = buildCyberWindowCutters().map((slab) => carve(intersect(hull, slab), [cavity]))
  function material(s: Solid, name: string): Solid {
    return s.map((f) => ({ ...f, mat: name }))
  }
  function slice(lo: Point, hi: Point, grow: number, role: string) {
    const low = new T.Vector3(...lo),
      high = new T.Vector3(...hi)
    const clipBox = box(high.clone().sub(low), high.clone().add(low).multiplyScalar(0.5), role)
    return material(offset(intersect(hull, clipBox), grow), role)
  }
  const bar = (end: 'front' | 'rear', role: string) =>
    material(offset(intersect(hull, lightBarClip(end, role)), 0.0045), role)
  const front = bar('front', 'CyberHeadLamp')
  const rear = bar('rear', 'CyberTailLamp')
  const bumper = slice([-1.3, 2.25, 0.36], [1.3, 3.0, 0.665], 0.014, 'CyberCladding')
  function noseY(x: number, z: number) {
    const ray = new T.Ray(new T.Vector3(x, 3.8, z), new T.Vector3(0, -1, 0))
    const hit = new T.Vector3()
    let closest = -Infinity
    for (const { pts } of bumper)
      for (let i = 1; i + 1 < pts.length; i++) {
        if (ray.intersectTriangle(pts[0], pts[i], pts[i + 1], false, hit)) closest = Math.max(closest, hit.y)
      }
    return Number.isFinite(closest) ? closest : 2.8
  }
  const lamps = new StockParts()
  for (const x of [-0.4, 0.4]) {
    const turn = Math.atan2(noseY(x + 0.12, 0.575) - noseY(x - 0.12, 0.575), 0.24)
    lamps.box('CyberHeadLamp', [0.27, 0.03, 0.036], [x, noseY(x, 0.575) - 0.035, 0.575], 0, [0, 0, turn], 0)
  }
  const headlamps = solidGroup('Shared_FrontLight', [front])
  headlamps.add(...lamps.build().children.slice())
  return [
    solidGroup(
      'Shared_Window',
      windows.map((w) => material(w, 'CyberGlass')),
    ),
    headlamps,
    solidGroup('Shared_RearLight', [rear]),
  ]
}

/** The cabin, glass and lights every Cyber shares, a piece at a time (#866). */
export function* cyberSharedHardwareSteps(): Generator<SliceStep, T.Group[]> {
  // Kept once made; the glass, the lamps and the cabin all measure from it.
  stockCyberEnvelope()
  yield
  const lights = lightsAndGlass()
  yield
  const inside = cyberCabin()
  yield
  return [...lights, ...inside, thrusters()]
}
