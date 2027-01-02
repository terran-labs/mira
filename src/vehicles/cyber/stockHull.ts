import * as T from 'three/webgpu'
import { drain, type SliceStep } from '../../core/sliced'
import { cyberArches } from './shape'
import { buildCyberWindowCutters } from './stockGlassCuts'
import {
  box,
  carve,
  carveSteps,
  convex,
  eachFace,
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
  interior = 'CyberInterior',
  foldedEdge = 'CyberAlloy'
const frontZ = (y: number) => 1.791 + ((0.997 - 1.791) * (y - 0.375)) / (2.8 - 0.375)
const deckZ = (y: number) => 1.358 + ((1.791 - 1.358) * (y + 2.84)) / (0.375 + 2.84)
const recolor = (s: Solid, mat: string) => s.map((f) => ({ ...f, mat }))
const front = frontZ(2.49)
export type Pair = [number, number]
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
export function prism(profile: Pair[], x0: number, x1: number, mat: string) {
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
/** The shared cabin was originally carved around Standard’s four wheel wells. */
export const stockTubGuards = () => wellCutters(0.03)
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

export function lightBarClip(end: 'front' | 'rear', role: string, border = 0): Solid {
  const [low, high] = end === 'front'
    ? [v(-0.97, 2.4, 0.968), v(0.97, 2.9, 0.992)]
    : [v(-0.99, -2.94, 1.286), v(0.99, -2.76, 1.343)]
  return box(high.clone().sub(low).addScalar(2 * border), low.add(high).multiplyScalar(0.5), role)
}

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
    const dy = 1.88 - 2.58,
      dz = frontZ(1.88) - frontZ(2.58),
      pitch = Math.atan2(dz, dy),
      halfLength = Math.hypot(dy, dz) / 2
    // The close hood gap opens at the surface and pinches into a dark
    // channel. The sloped walls catch light on both folded panel edges.
    const hoodCut = convex([-halfLength, halfLength].flatMap((y) =>
      [[-0.006, -0.012], [0.006, -0.012], [-0.00275, 0.012], [0.00275, 0.012]]
        .map(([x, z]) => v(x, y, z))), liner).map((face) => ({
      ...face, mat: Math.abs(face.plane.normal.x) > 0.5 ? steel : liner,
    }))
    cuts.push(
      transform(hoodCut, (p) =>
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
function tonneau(s: Solid, finished: boolean) {
  const coverClip = (border: number) => convex(
    [0, 2].flatMap((z) => [-1, 1].flatMap((sign) => [
      v(sign * (0.8 + border), -0.858 + border, z),
      v(sign * (0.93 + border), -2.84, z),
    ])), steel
  )
  const cover = coverClip(0)
  const seal = finished ? coverClip(0.013) : undefined
  return s.flatMap((f) => {
    if (f.mat !== steel || f.plane.normal.dot(v(0, -0.433 / 3.215, 1).normalize()) < 0.9998) return [f]
    const pts = inside(f.pts, cover)
    if (pts.length < 3) return [f]
    const coverFace = { ...f, pts, mat: 'CyberTonneau' }
    if (!seal) return [...outside(f, cover), coverFace]
    const rim = { ...f, pts: inside(f.pts, seal), mat: liner }
    return [...outside(f, seal), ...outside(rim, cover), ...formedTonneau(coverFace)]
  })
}

/** Press the inset into the cover so it hides with the plain cover on solar deployment. */
function formedTonneau(face: Solid[number]): Solid {
  const y0 = -2.700, y1 = -0.973, w = 0.721
  const die = box(v(2 * w, y1 - y0, 2), v(0, (y0 + y1) / 2, 1.35), liner)
  const inset = inside(face.pts, die)
  const at = (x: number, y: number, depth: number) =>
    v(x, y, -(face.plane.normal.x * x + face.plane.normal.y * y + face.plane.constant) / face.plane.normal.z - depth)
  const loop = (x: number, rear: number, fore: number, depth: number) =>
    [at(-x, rear, depth), at(x, rear, depth), at(x, fore, depth), at(-x, fore, depth)]
  const outer = loop(w, y0, y1, 0)
  if (inset.length !== 4 || outer.some(point => !inset.some(hit => point.distanceToSquared(hit) < 1e-10))) return [face]
  const floor = loop(w - 0.031, y0 + 0.038, y1 - 0.028, 0.014)
  const lip = outer.map((p, i) => {
    const next = (i + 1) % outer.length
    return facet([p, outer[next], floor[next], floor[i]], face.mat)
  })
  return [...outside(face, die), ...lip, facet(floor, face.mat)]
}

/** A matching dark socket and folded shoulder around the original blade. */
function tailSocket(hull: Solid) {
  const opening = lightBarClip('rear', liner, 0.008)
  const seat = lightBarClip('rear', liner, 0.017)
  // Extend only the rear-facing cover of the socket. Its inner faces join
  // the existing tailgate and the blade keeps its original lit plane.
  const bezel = carve(intersect(transform(hull, p => v(p.x, p.y - 0.014, p.z)), seat), [opening])
    .filter(f => f.plane.normal.y < -0.1 || f.mat === liner)
    .flatMap(f => outside(f, hull))
    .map(f => ({ ...f, mat: f.mat === liner ? liner : foldedEdge }))
  return { opening, bezel }
}

function sideSeamBands(panels: Solid) {
  // Recessed shutlines remain in the shell. Darken their shoulders on the
  // stock wall plane where the raked doors otherwise catch a flat highlight.
  const stripes = [1.06, -0.08, -1.04].map(y =>
    box(v(2.5, 0.010, 0.52), v(0, y, 0.825), liner))
  let result = panels
  for (const stripe of stripes) {
    result = result.flatMap(face => {
      if (face.mat !== steel || Math.abs(face.plane.normal.x) < 0.88) return [face]
      const shadow = inside(face.pts, stripe)
      return shadow.length < 3 ? [face] : [...outside(face, stripe), { ...face, pts: shadow, mat: liner }]
    })
  }
  return result
}

function dressApertures(outer: Solid, windows: Solid[]): Solid {
  // Split the existing steel faces into seal and lens-return bands. No second
  // skin over the metal, and the actual glass and lamp surfaces stay in place.
  const surrounds = [
    ...windows.map((window) => window.map((face) => {
      const plane = face.plane.clone()
      plane.constant -= 0.014
      return { ...face, plane }
    })),
    lightBarClip('front', liner, 0.018),
    lightBarClip('rear', liner, 0.018),
  ]
  let panels = outer
  for (const surround of surrounds) {
    panels = panels.flatMap((f) => {
      if (f.mat !== steel) return [f]
      const pts = inside(f.pts, surround)
      return pts.length < 3 ? [f] : [...outside(f, surround), { ...f, pts, mat: liner }]
    })
  }
  return panels
}

function cleanLoop(points: T.Vector3[], minArea: number) {
  const distinct = points.filter((p, i) => p.distanceToSquared(points[(i + points.length - 1) % points.length]) > 1e-14)
  const loop = distinct.filter((p, i) => {
    const a = p.clone().sub(distinct[(i + distinct.length - 1) % distinct.length])
    const b = distinct[(i + 1) % distinct.length].clone().sub(p)
    return a.cross(b).lengthSq() > 1e-18
  })
  const area = v(0, 0, 0)
  for (let i = 1; i + 1 < loop.length; i++)
    area.add(loop[i].clone().sub(loop[0]).cross(loop[i + 1].clone().sub(loop[0])))
  return loop.length >= 3 && area.lengthSq() > (2 * minArea) ** 2 ? loop : []
}

function tailgateGrooves(panels: Solid, hull: Solid): Solid {
  const rearPlanes = new Set(hull.filter(face => face.plane.normal.y < -1e-6).map(face => face.plane))
  const heel = 0.729, socket = 1.278, runout = 0.016, half = 0.00275
  const breaks = [heel, heel + runout, socket - runout, socket]
  const depth = (z: number) => 0.005 * Math.max(0, Math.min(1, (z - heel) / runout, (socket - z) / runout))
  const clipBox = (x: number, a: number, b: number) => box(v(2 * half, 6, b - a), v(x, 0, (a + b) / 2), liner)
  const slots = [-0.895, 0.895].map(x => ({
    x,
    outline: clipBox(x, heel, socket),
    sections: breaks.slice(1).map((b, i) => clipBox(x, breaks[i], b)),
  }))
  // Recess the surface fragments themselves, keeping the existing folds.
  // Sidewalls belong only on the two long slot edges.
  return slots.reduce((faces, { x, outline, sections }) => faces.flatMap(face => {
    if (face.mat !== steel || !rearPlanes.has(face.plane)) return [face]
    const strip = cleanLoop(inside(face.pts, outline), 1e-9)
    if (!strip.length) return [face]
    const formed = sections.flatMap(section => {
      const lip = cleanLoop(inside(strip, section), 1e-9)
      if (!lip.length) return []
      const floor = lip.map(p => v(p.x, p.y + depth(p.z), p.z))
      const parts = [facet(floor, liner)]
      for (let i = 0; i < lip.length; i++) {
        const j = (i + 1) % lip.length
        if (Math.abs(lip[i].x - lip[j].x) > 1e-7 || Math.abs(Math.abs(lip[i].x - x) - half) > 1e-7) continue
        const wall = cleanLoop([lip[i], lip[j], floor[j], floor[i]], 1e-9)
        if (wall.length) parts.push(facet(wall, liner))
      }
      return parts
    })
    return formed.length ? [...outside(face, outline), ...formed] : [face]
  }), panels)
}

/** Form the back of the Standard wheel tub from the actual cut wall. The
 * shared perimeter stays put, and every new face recedes from the opening. */
function* formedWellCeilings(panels: Solid, hull: Solid, wells: Solid[], guards: Solid[], otherCuts: Solid[]): Generator<SliceStep, Solid> {
  const roofPlanes = wells.flatMap(well => well
    .filter(face => face.plane.normal.z > 0.28)
    .map(face => face.plane.clone().negate()))
  return yield* eachFace(panels, face => {
    const { plane, mat } = face
    if (mat !== liner || !roofPlanes.some(roof =>
      roof.normal.dot(plane.normal) > 1 - 1e-7 && Math.abs(roof.constant - plane.constant) < 1e-6)) return [face]
    const pts = cleanLoop(face.pts, 0.004)
    if (!pts.length) return [face]
    const width = Math.max(...pts.map(p => p.x)) - Math.min(...pts.map(p => p.x))
    const length = Math.max(...pts.map(p => p.y)) - Math.min(...pts.map(p => p.y))
    if (width < 0.15 || length < 0.06) return [face]
    const centre = pts.reduce((sum, p) => sum.add(p), v(0, 0, 0)).divideScalar(pts.length)
    const back = pts.map(p => p.clone().lerp(centre, 0.22).add(v(0, 0, 0.020)))
    if (back.some(p => hull.some(wall => wall.plane.distanceToPoint(p) >= -1e-5))) return [face]
    if (!guards.some(guard => back.every(p => guard.every(wall => wall.plane.distanceToPoint(p) <= 1e-7)))) return [face]
    const recess = convex([...pts, ...back], mat)
    if (otherCuts.some(cut => intersect(recess, cut).length)) return [face]
    return [...pts.map((p, i) => {
      const next = (i + 1) % pts.length
      return facet([p, pts[next], back[next], back[i]], mat)
    }), facet(back, mat)]
  })
}

export function steelShell(...shape: Parameters<typeof steelShellSteps>): Solid {
  return drain(steelShellSteps(...shape))
}

function* steelShellSteps(
  hull: Solid,
  cabin: Solid,
  wells: Solid[],
  detail: boolean,
  tubGuards = wells.length ? wellCutters(0.03) : [],
  bells = true,
): Generator<SliceStep, Solid> {
  const windows = buildCyberWindowCutters(),
    cuts = [...windows, ...wells]
  if (detail) {
    cuts.push(...shutlines())
    if (bells) cuts.push(...bellyCuts(16))
  }
  const keep = [
    ...tubGuards,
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
  const rear = detail ? tailSocket(hull) : null
  yield
  const outer = yield* eachFace(yield* carveSteps(hull, rear ? [...cuts, rear.opening] : cuts), (f) => {
    const inCab = inside(f.pts, cabin)
    if (inCab.length < 3) return [f]
    const result = outside(f, cabin)
    for (const k of keep) {
      const pts = inside(inCab, k)
      if (pts.length >= 3) result.push({ ...f, pts })
    }
    return result
  })
  const inner = yield* eachFace(yield* carveSteps(cabin, keep), (f) => {
    let fs: Solid = [{ ...f, pts: [...f.pts].reverse(), plane: f.plane.clone().negate() }]
    for (const cut of cuts) fs = fs.flatMap((q) => outside(q, cut))
    return fs
  })
  const tub = rear && wells === wellCutters(0)
    ? yield* formedWellCeilings(outer, hull, wells, tubGuards, [...cuts.filter(cut => !wells.includes(cut)), rear.opening])
    : outer
  yield
  const exterior = rear ? [...sideSeamBands(dressApertures(tailgateGrooves(tub, hull), windows)), ...rear.bezel] : tub
  return tonneau([...exterior, ...inner], detail)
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
export interface CladdingShape {
  width: number
  height: number
  length: number
  shift: number
  hub: number
  arches: { axle: number; points: Pair[] }[]
  plateEnds: [number, number]
  clearances: (grow: number) => Solid[]
  bells: boolean
  chamfer: boolean
}
const stockCladding: CladdingShape = {
  width: 1,
  height: 1,
  length: 1,
  shift: 0,
  hub: 0.45,
  arches,
  plateEnds: [arches[1].points.at(-1)![0], arches[0].points[0][0]],
  clearances: wellCutters,
  bells: true,
  chamfer: false
}
function archBand(hull: Solid, profile: Pair[], side: number, axle: number, level: number, shape: CladdingShape) {
  const pts = profile.map((p) => [...p] as Pair),
    floor = (y: number) => surface(hull, 'z', v(0.8 * shape.width * side, y, 0), false)
  for (const back of [false, true]) {
    if (back) pts.reverse()
    if (shape.chamfer) {
      // Find the first point that still has bodywork at its longitudinal
      // station. Both ends of a track arch can extend past a bumper corner.
      const [a, b] = pts
      const count = Math.max(1, Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.008))
      for (let i = 0; i <= count; i++) {
        const y = a[0] + ((b[0] - a[0]) * i) / count,
          z = a[1] + ((b[1] - a[1]) * i) / count
        const lo = floor(y)
        if (lo <= surface(hull, 'z', v(0.8 * side, y, 0), true) && z >= lo) {
          pts[0] = [y, z]
          break
        }
      }
    }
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
    if (n.dot(new T.Vector2(y - axle, z - shape.hub)) < 0) n.negate()
    let t = Math.min(1, dist[i] / 0.22, (dist[dist.length - 1] - dist[i]) / 0.22)
    t *= t * (3 - 2 * t)
    const band = 0.02 + 0.048 * t,
      flare = 0.005 + 0.083 * t
    const oy = Math.min(
        2.8 * shape.length + shape.shift - 0.004,
        Math.max(-2.84 * shape.length + shape.shift + 0.004, y + n.x * band)
      ),
      oz = z + n.y * band
    const xs = surface(hull, 'x', v(0, y, z), true),
      xo = surface(hull, 'x', v(0, oy, oz), true)
    if (!level) {
      const lipY = y + (oy - y) * 0.38, lipZ = z + (oz - z) * 0.38
      const lipX = surface(hull, 'x', v(0, lipY, lipZ), true)
      // Standard uses the same opening profile as the steel die. Start
      // its wheel-facing strip at the exact cut edge instead of overlapping
      // the cavity wall. The other builds use their own carried or chamfered dies.
      const seat = shape === stockCladding
        ? v(side * xs, y, z)
        : v(side * 0.542 * shape.width, y + (oy - y) * 0.24, z + (oz - z) * 0.24)
      return [
        seat,
        v(side * (xs + flare * 0.79), y, z),
        v(side * (lipX + flare), lipY, lipZ),
        v(side * (xo + flare * 0.73), oy, oz),
        v(side * (xo + 0.003), oy, oz),
        v(side * (xo - 0.045), oy, oz),
      ]
    }
    return [
      v(side * Math.max(0.56 * shape.width, xs - 0.22), y, z),
      v(side * (xs + flare), y, z),
      v(side * (xo + flare), oy, oz),
      v(side * (xo - 0.045), oy, oz)
    ]
  })
  const solid: Solid = []
  const roles = level ? [clad, clad, clad, clad] : [liner, foldedEdge, clad, foldedEdge, liner, liner]
  for (let j = 1; j < rings.length; j++)
    for (let k = 0; k < roles.length; k++) {
      const m = (k + 1) % roles.length,
        points = [rings[j - 1][k], rings[j][k], rings[j][m], rings[j - 1][m]]
      // The outer lip follows the changing flank planes, so each quad can twist.
      for (const ids of [
        [0, 1, 2],
        [0, 2, 3]
      ])
        solid.push(
          facet(
            (side > 0 ? ids : ids.reverse()).map((i) => points[i]),
            roles[k]
          )
        )
    }
  solid.push(
    facet(side > 0 ? rings[0] : [...rings[0]].reverse(), level ? clad : liner),
    facet(side < 0 ? rings[rings.length - 1] : [...rings[rings.length - 1]].reverse(), level ? clad : liner)
  )
  return solid
}

/** A single formed section over the lower steel hem. The end tapers into
 * the doorsill ahead of the two existing running gear cuts. */
function foldedRocker(hull: Solid, side: number, shape: CladdingShape): Solid {
  const rear = shape.plateEnds[0], front = shape.plateEnds[1]
  const points = [[rear + 0.012, 0], [rear + 0.127, 1], [front - 0.129, 1], [front - 0.013, 0]]
    .flatMap(([y, full]) => {
      const h = shape.height
      const heel = 0.05 * (1 - full)
      const section = [
        [0.506 + heel, -0.062], [0.482 + heel, 0.008 + 0.015 * full],
        [0.442 + heel, 0.008 + 0.032 * full], [0.371 + heel, 0.007 + 0.027 * full],
        [0.347 + heel, -0.042], [0.365 + heel, -0.092],
      ]
      return section.map(([z, rise]) => {
        const hZ = z * h
        const x = surface(hull, 'x', v(0, y, Math.max(0.49 * h, hZ)), true)
        return v(side * (x + rise * shape.width), y, hZ)
      })
    })
  return convex(points, clad).map(face => ({
    ...face,
    mat: face.plane.normal.z > 0.38 && Math.abs(face.plane.normal.x) > 0.22 ? foldedEdge
      : face.plane.normal.z < -0.45 ? liner : clad,
  }))
}

/** Arch caps and diffuser cuts can leave several points on the same edge.
 * Keep the original liner fan and plane, dropping only its collapsed triangles. */
function nearCladdingLiner(solids: Solid[]): Solid[] {
  const a = v(0, 0, 0), b = v(0, 0, 0)
  return solids.map(solid => solid.flatMap(face => {
    if (face.mat !== liner || face.pts.length < 3) return [face]
    // solidGroup stores Float32 points and fans from the first vertex.
    const points = face.pts.map(p => v(Math.fround(p.x), Math.fround(p.y), Math.fround(p.z)))
    const triangles: Solid = []
    for (let i = 2; i < points.length; i++) {
      a.subVectors(points[i - 1], points[0])
      b.subVectors(points[i], points[0])
      if (a.cross(b).lengthSq() === 0) continue
      triangles.push({ ...face, pts: [face.pts[0], face.pts[i - 1], face.pts[i]] })
    }
    return triangles.length === points.length - 2 ? [face] : triangles
  }))
}

export const cladding = (hull: Solid, level: number, shape = stockCladding) => drain(claddingSteps(hull, level, shape))

function* claddingSteps(hull: Solid, level: number, shape = stockCladding): Generator<SliceStep, Solid[]> {
  const { arches, width, height, length, shift, bells, chamfer } = shape
  const solids: Solid[] = []
  for (const { axle, points } of arches) for (const s of [-1, 1]) {
    solids.push(archBand(hull, points, s, axle, level, shape))
    yield
  }
  const clears = shape.clearances(0.02),
    rearFace = -2.74 * length + shift - 0.005,
    start = rearFace + 0.425
  const diffuserZ = (y: number) => (0.355 + ((start - y) / 0.425) * 0.145) * height
  const bumperBlank = box(
    v(2.6 * width, 0.55 * length + 0.2, 0.305 * height),
    v(0, 2.525 * length + shift + 0.1, 0.5125 * height),
    clad
  )
  const bumper = recolor(offset(intersect(hull, bumperBlank), 0.014), clad)
  const slots: Solid[] = []
  for (const side of [-1, 1]) {
    const x = side * 0.4 * width,
      z = 0.575 * height
    const ny = (xx: number) =>
      Math.min(
        ...bumper
          .filter((f) => f.plane.normal.y > 1e-6)
          .map((f) => -f.plane.distanceToPoint(v(xx, 0, z)) / f.plane.normal.y)
      )
    const turn = Math.atan2(ny(x + 0.12) - ny(x - 0.12), 0.24)
    slots.push(
      transform(box(v(0.3 * width, 0.1, 0.058 * height), v(0, 0, 0), liner), (p) =>
        p
          .clone()
          .applyAxisAngle(v(0, 0, 1), turn)
          .add(v(x, ny(x), z))
      )
    )
  }
  yield
  solids.push(yield* carveSteps(bumper, level ? clears : [...slots, ...clears]))
  const rearProfile: Pair[] = [
      [rearFace + 0.585, 0.355 * height],
      [start, 0.355 * height],
      [rearFace, 0.5 * height],
      [rearFace, 0.735 * height],
      [rearFace + 0.075, 0.765 * height],
      [rearFace + 0.585, 0.745 * height]
  ]
  const rear = level ? prism(rearProfile, -0.975 * width, 0.975 * width, clad)
    : convex([-0.975, -0.79, 0.79, 0.975].flatMap(x => {
      const end = Math.abs(x) > 0.8
      return rearProfile.map(([y, z], i) => v(x * width,
        y + (end && i >= 2 && i <= 4 ? 0.063 * length : 0),
        z + (end && i >= 2 ? -0.025 * height : 0)))
    }), clad).map(face => ({
      ...face, mat: face.plane.normal.z > 0.38 && face.plane.normal.y < -0.16 ? foldedEdge
        : face.plane.normal.z < -0.42 ? liner : clad,
    }))
  const rearCuts: Solid[] = []
  if (!chamfer)
    for (const s of [-1, 1]) {
      const edge = arches[1].points[0][0]
      rearCuts.push(
        convex(
          [0, 1.2].flatMap((z) => [
            v(s * 0.8 * width, edge + 0.02, z),
            v(s * 1.4 * width, edge + 0.02, z),
            v(s * 1.4 * width, edge - 0.28, z)
          ]),
          clad
        )
      )
    }
  // Rocketman's generated fallback now exhausts through the bumper.
  if (!level && bells && shape !== stockCladding) {
    const angle = (20 * Math.PI) / 180,
      d = v(0, -Math.cos(angle), -Math.sin(angle))
    for (const x of [-0.6, -0.2, 0.2, 0.6]) {
      const y = rearFace + 0.105,
        mouth = v(x * width, y, diffuserZ(y) - 0.01)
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
  solids.push(yield* carveSteps(rear, [...rearCuts, ...clears]))
  if (level !== 2) {
    for (const x of [-0.8, -0.4, 0, 0.4, 0.8]) {
      const strake = prism(
        [
          [start + 0.02, 0.36 * height],
          [rearFace + 0.035, 0.405 * height],
          [rearFace + 0.013, 0.43 * height],
          [rearFace + 0.013, diffuserZ(rearFace + 0.013) + 0.02],
          [start + 0.02, diffuserZ(start + 0.02) + 0.02]
        ],
        x * width - 0.011,
        x * width + 0.011,
        clad
      )
      solids.push(shape === stockCladding ? strake : carve(strake, clears))
      yield
    }
  }
  for (const side of [-1, 1]) {
    const [front, rear] = arches
    const sill = level ? box(
      v(0.1, front.axle - rear.axle, 0.12),
      v(side * 0.955 * width, (front.axle + rear.axle) / 2, 0.4 * height),
      clad
    ) : foldedRocker(hull, side, shape)
    solids.push(yield* carveSteps(sill, clears))
  }
  const lo = shape.plateEnds[0] + 0.05,
    hi = shape.plateEnds[1] - 0.05
  const plate = convex(
    [-1, 1].flatMap((s) => [
      v(s * 0.9 * width, lo, 0.428 * height),
      v(s * 0.9 * width, hi, 0.428 * height),
      v(s * 0.88 * width, lo + 0.02, 0.395 * height),
      v(s * 0.88 * width, hi - 0.02, 0.395 * height)
    ]),
    clad
  )
  const plateCuts = !level && bells ? bellyCuts(16) : []
  if (chamfer) plateCuts.push(...clears)
  solids.push(plateCuts.length ? yield* carveSteps(plate, plateCuts) : plate)
  return level === 0 ? nearCladdingLiner(solids) : solids
}
/** The belly plate is viewed from below. Four square mouths represent the
 * same thruster clearances that use sixteen sides in the near build. */
function farBellyPlate([rear, front]: Pair, bells: boolean): Solid {
  const lo = rear + 0.07,
    hi = front - 0.07
  const outline = [
    [-0.88, lo],
    [0.88, lo],
    [0.88, hi],
    [-0.88, hi]
  ].map(([x, y]) => new T.Vector2(x, y))
  const holes = (bells ? [-0.6, 0.6] : []).flatMap((x) =>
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
    facet(
      t.map((i) => at(coords[i], 0.428)),
      clad
    ),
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
export interface FarFolds {
  nose: T.Vector3
  noseFloor: T.Vector3
  frontSill: T.Vector3
  rearSill: T.Vector3
  rearHaunch: T.Vector3
  doorDrop: number
  plateEnds: Pair
  archFacet: (front: boolean) => T.Vector3[]
  tailCorner: T.Vector3
  chin: T.Vector3
}
export function farFoldedShell(arches = stockCladding.arches, bells = true, fold?: FarFolds): Solid[] {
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
  const up = v(0, 0, 1),
    ahead = v(0, 1, 0),
    behind = v(0, -1, 0),
    down = v(0, 0, -1)
  const mirror = (p: T.Vector3) => v(-p.x, p.y, p.z)
  function span(mat: string, normal: T.Vector3, a: T.Vector3, b: T.Vector3) {
    panel(mat, normal, a, mirror(a), mirror(b), b)
  }
  const roofFront = (x: number, y: number) => v(x, y, frontZ(y))
  const roofRear = (x: number, y: number) => v(x, y, deckZ(y))
  const peak = roofFront(0.77, 0.39),
    deck = roofRear(0.78, -0.86)
  const brow = roofFront(0.885, 2.665),
    shoulder = roofFront(1.016, 2.49)
  const windshield = roofFront(0.915, 1.9),
    nose = fold?.nose ?? v(0.966, 2.53, 0.51)
  const tail = v(0.98, -2.84, 1.34),
    tailFoot = v(0.89, -2.61, 0.665)
  const rearSill = fold?.rearSill ?? v(0.93, arches[1].points.at(-1)![0], 0.59)
  const rearHaunch = fold?.rearHaunch ?? v(0.84, arches[1].points[0][0] - 0.08, 0.63)
  const door = v(1.01, -0.07, 1.3 - (fold?.doorDrop ?? 0)),
    quarter = v(0.99, -1, 1.36 - (fold?.doorDrop ?? 0))
  const glassFront = v(0.965, 2.015, 1.195),
    glassRear = v(bells ? 0.86 : 0.82, -0.94, 1.58)
  const pillarTop = v(0.83, -0.12, deckZ(-0.12) - (bells ? 0.045 : 0.16))
  const noseFloor = fold?.noseFloor ?? v(0.54, 2.54, 0.5),
    floorFront = v(0.7, 1.1, 0.42)
  const floorRear = v(0.7, -0.99, 0.45)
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
  const tailCorner = (side: number) =>
    fold
      ? v(side * fold.tailCorner.x, fold.tailCorner.y, fold.tailCorner.z)
      : v(side * tailFoot.x, tailFoot.y - side * 0.135, tailFoot.z + side * 0.065)
  panel(steel, behind, tail, mirror(tail), tailCorner(-1))
  panel(steel, behind, tail, tailCorner(-1), tailCorner(1))
  span(steel, down, noseFloor, floorFront)
  span(steel, down, floorFront, floorRear)
  span(steel, down, floorRear, rearHaunch)
  panel(steel, down, rearHaunch, mirror(rearHaunch), tailCorner(-1), tailCorner(1))

  // The cabin stays open under the separate panes. The deep dash and rear
  // bulkhead give the glazing its dark backing without carving an inner hull.
  const dash = v(0.96, 1.36, 0.87),
    seatFloor = v(0.85, -0.96, 0.47)
  const footwell = v(0.51, dash.y, 0.525),
    dashLip = v(0.51, 1.55, 1.0)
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
    const frontSill = fold?.frontSill ?? v(0.875 - side * 0.085, arches[0].points[0][0], 0.475 - side * 0.065)
    const frontFold = fold ? v(1.02, 1.06, 1.15) : v(1.016 - side * 0.01, 1.1 + side * 0.04, 1.07 - side * 0.08)
    const handed = (p: T.Vector3) => (side > 0 ? p : mirror(p))
    function sidePanel(mat: string, ...points: T.Vector3[]) {
      panel(mat, mat === interior ? flank.clone().negate() : flank, ...points.map(handed))
    }
    sidePanel(steel, shoulder, brow, nose)
    sidePanel(steel, windshield, brow, shoulder)
    sidePanel(steel, peak, windshield, shoulder)
    sidePanel(steel, peak, shoulder, glassFront)
    sidePanel(steel, door, glassFront, shoulder, frontFold)
    sidePanel(steel, door, frontFold, rearSill, quarter)
    if (fold) {
      sidePanel(steel, frontFold, shoulder, frontSill)
      sidePanel(liner, shoulder, nose, noseFloor, frontSill)
    } else sidePanel(steel, frontFold, shoulder, nose, frontSill)
    sidePanel(steel, frontFold, frontSill, rearSill)
    sidePanel(steel, rearSill, frontSill, floorFront, floorRear)
    sidePanel(bells ? steel : liner, quarter, rearSill, rearHaunch)
    sidePanel(steel, quarter, rearHaunch, tail)
    panel(steel, flank, handed(rearHaunch), tailCorner(side), handed(tail))
    sidePanel(steel, tail, deck, peak)
    sidePanel(steel, quarter, tail, glassRear)
    const roofLip = v(0.79, 0.37, 1.75),
      backSill = v(0.95, -0.12, 1.34)
    sidePanel(steel, glassFront, roofLip, peak)
    sidePanel(steel, door, peak, pillarTop, backSill)
    sidePanel(steel, glassRear, pillarTop, peak, tail)
    sidePanel(steel, quarter, door, backSill)
    sidePanel(steel, quarter, backSill, v(0.97, -0.9, 1.39))
    sidePanel(clad, door, glassFront, v(0.93, -0.04, 1.34))
    sidePanel(clad, peak, door, v(0.79, -0.07, pillarTop.z))
    // The outer fender collapses against the steel on the left. At the
    // opposite wheel its liner opens back from the outboard lip to the pan.
    if (!fold) {
      if (side > 0) sidePanel(liner, frontFold, frontSill, noseFloor, nose)
      else sidePanel(steel, nose, frontSill, noseFloor)
    }
    sidePanel(liner, rearSill, floorRear, rearHaunch)
    sidePanel(interior, footwell, dash, seatFloor)
    sidePanel(interior, quarter, seatFloor, dash, glassFront)
    sidePanel(interior, quarter, glassRear, seatFloor)
    // Each wheel arch collapses to a single dark fold. The inner station
    // turns behind the steel flank; only the outer shoulder breaks its outline.
    for (const { axle, points } of arches) {
      const fore = axle > 0
      if (fold) {
        const [a, b, c, d] = fold.archFacet(fore).map(handed)
        panel(clad, flank, a, b, c)
        panel(clad, flank, a, c, d)
        continue
      }
      const root = fore ? v(1, points[0][0] - 0.06, 0.51) : v(0.98, points.at(-1)![0] + 0.04, 0.65)
      const lip = fore ? v(1.1, axle + 0.47, 0.96) : v(1.09, axle - 0.025, 1.13)
      const inner = fore ? v(0.77, axle - 0.13, 1.1) : v(0.92, points[0][0] + 0.04, 0.88)
      const stations = [root, lip, inner].map(handed)
      panel(clad, fore ? flank.clone().negate() : flank, ...stations)
    }
    const rocker = [v(0.95, rearSill.y, 0.4), v(0.955 - side * 0.015, frontSill.y, 0.34), v(0.96, frontSill.y, 0.46)]
    panel(clad, v(-1, 0, 0), ...rocker.map(handed))
  }
  const chin = fold?.chin ?? v(0.925, 2.54, 0.465),
    chinTip = v(0.43, 2.735, 0.625)
  span(clad, ahead, chin, chinTip)
  const chinRear = v(0.52, 2.34, 0.59)
  span(clad, down, chin, chinRear)
  span(clad, up, chinTip, chinRear)
  for (const side of [-1, 1]) {
    const cap = [chin, chinTip, chinRear].map((p) => (side > 0 ? p : mirror(p)))
    panel(clad, v(side, 0, 0), ...cap)
  }
  // The long chassis has no diffuser bells. Its far pan collapses to a
  // short, shallow wedge near the rear rocker, leaving the strakes exposed.
  const panEdge = bells ? v(0.67, -2.75, 0.525) : v(0.98, rearHaunch.y + 0.03, 0.57)
  const panTop = bells ? v(0.55, -2.22, 0.76) : v(0.55, rearHaunch.y + 0.22, 0.6)
  const panFloor = bells ? v(0.54, -2.23, 0.41) : v(0.54, rearHaunch.y + 0.22, 0.5)
  span(clad, behind, panEdge, panTop)
  for (const side of [-1, 1]) {
    const cap = [panEdge, panTop, panFloor].map((p) => (side > 0 ? p : mirror(p)))
    panel(clad, v(side, 0, 0), ...cap)
  }
  span(clad, down, panEdge, panFloor)
  for (const x of [-0.8, -0.4, 0, 0.4, 0.8]) {
    for (const side of [-1, 1]) {
      const edge = x + side * 0.006
      panel(clad, v(side, 0, 0), v(edge, -2.32, 0.365), v(edge, -2.72, 0.41), v(edge, -2.73, 0.52))
    }
  }
  return [panels, farBellyPlate(fold?.plateEnds ?? stockCladding.plateEnds, bells)]
}
export function distant(geometry: Solid[], hardware: readonly T.Group[], level: number, carry?: T.Matrix4) {
  const g = solidGroup('LOD' + level, geometry)
  for (const node of hardware)
    if (['Shared_Window', 'Shared_FrontLight', 'Shared_RearLight'].includes(node.name)) {
      const child = node.clone(true)
      if (carry) child.applyMatrix4(carry)
      g.add(child)
    }
  return g
}
/** Standard's body and its distant builds, a piece at a time (#866). */
export function* cyberHullSteps(hardware: readonly T.Group[]): Generator<SliceStep, T.Group[]> {
  const { hull, rough, cabin, wells } = stockCyberEnvelope()
  const skin = solidGroup('LOD0_Steel', [yield* steelShellSteps(hull, cabin, wells, true)])
  yield
  const trim = solidGroup('LOD0_Cladding', yield* claddingSteps(hull, 0))
  yield
  const midTrim = yield* claddingSteps(rough, 1)
  yield
  const medium = distant([yield* steelShellSteps(rough, cabin, wells, false), ...midTrim], hardware, 1)
  yield
  const farGeometry = farFoldedShell()
  const far = distant(farGeometry, hardware, 2)
  return [skin, trim, medium, far]
}
