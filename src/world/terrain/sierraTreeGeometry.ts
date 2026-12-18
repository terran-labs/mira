import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { ALPINE_CROWN_RADIUS } from './alpineCanopy'
import { SIERRA_CROWN_HEIGHT } from './sierraForest'
import { sierraBarkU, sierraShootU } from './alpineNeedleAtlas'
import { hash2, lerp, smoothstep } from './noise'

type Stem = Readonly<{ height: number; radius: number; tip: number; lean: number }>
type Form = 'fir' | 'hemlock' | 'krum'
const TAU = Math.PI * 2
const GOLDEN_ANGLE = 2.39996323
const vector = (x: number, y: number, z: number) => new Vector3(x, y, z)

class SierraMesh {
  readonly positions: number[] = []
  private readonly colors: number[] = []
  private readonly uv: number[] = []
  private readonly indices: number[] = []
  private readonly foliageNormals: [number, Vector3][] = []
  readonly seams: [number, number][] = []

  vertex(point: Vector3, color: Color, u: number, v: number, normal?: Vector3): number {
    const index = this.positions.length / 3
    this.positions.push(point.x, point.y, point.z)
    this.colors.push(color.r, color.g, color.b)
    this.uv.push(u, v)
    if (normal) this.foliageNormals.push([index, normal])
    return index
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d)
  }

  triangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c)
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3))
    geometry.setAttribute('color', new Float32BufferAttribute(this.colors, 3))
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uv, 2))
    geometry.setIndex(this.indices)
    geometry.computeVertexNormals()
    const normals = geometry.getAttribute('normal')
    for (const [a, b] of this.seams) {
      // Both sides of the UV cut belong to the same cylinder.
      const n = vector(normals.getX(a) + normals.getX(b), normals.getY(a) + normals.getY(b), normals.getZ(a) + normals.getZ(b)).normalize()
      normals.setXYZ(a, n.x, n.y, n.z)
      normals.setXYZ(b, n.x, n.y, n.z)
    }
    for (const [i, n] of this.foliageNormals) normals.setXYZ(i, n.x, n.y, n.z)
    return geometry
  }
}

interface Ring {
  center: Vector3
  radius: number
  v: number
  barkV?: number
  tint: Color
  flare?: number
  tangent?: Vector3
}

function wood(mesh: SierraMesh, rings: readonly Ring[], sides: number, phase: number, upright = false, compactTip = false): Vector3[] {
  const first = mesh.positions.length / 3, stride = sides + 1
  const anchors: Vector3[] = []
  for (let i = 0; i < rings.length; i++) {
    const { center, radius, v, barkV = v, tint, flare = 0 } = rings[i]
    if (compactTip && radius === 0) {
      const cap = mesh.vertex(center, tint, sierraBarkU(0.5), barkV)
      const lower = first + (i - 1) * stride
      for (let j = 0; j < sides; j++) mesh.triangle(lower + j, cap, lower + j + 1)
      anchors.push(center)
      continue
    }
    const tangent = rings[i].tangent ?? rings[Math.min(i + 1, rings.length - 1)].center.clone().sub(rings[Math.max(i - 1, 0)].center).normalize()
    const across = upright ? vector(1, 0, 0) : tangent.clone().cross(Math.abs(tangent.y) > 0.91 ? vector(1, 0, 0) : vector(0, 1, 0)).normalize()
    const cross = upright ? vector(0, 0, 1) : across.clone().cross(tangent)
    const start = first + i * stride
    for (let j = 0; j <= sides; j++) {
      const u = j / sides
      const a = (j === sides ? 0 : u) * TAU + phase
      const ribs = flare * (0.62 * Math.cos(3 * a + 0.34) + 0.38 * Math.cos(5 * a - 0.35 - v * 0.72))
      const grain = 0.041 * Math.sin(7 * a + v * 6.1) + 0.026 * Math.sin(4 * a - v * 12)
      const r = radius * (1 + ribs + grain)
      const color = tint.clone().multiplyScalar(0.94 + 0.06 * Math.cos(3 * a + v * 3.6))
      const p = center.clone().addScaledVector(across, Math.cos(a) * r).addScaledVector(cross, Math.sin(a) * r)
      mesh.vertex(p, color, sierraBarkU(u), barkV)
      if (j === 0) anchors.push(p)
    }
    mesh.seams.push([start, start + sides])
    if (i > 0) for (let j = 0; j < sides; j++) {
      const lo = start - stride + j, hi = start + j
      if (radius === 0) mesh.triangle(lo, hi, lo + 1)
      else mesh.quad(lo, hi, hi + 1, lo + 1)
    }
  }
  return anchors
}

/** A tapered foliage volume. Its longitudinal ridges carry the solid atlas stem. */
function spray(mesh: SierraMesh, from: Vector3, center: Vector3, to: Vector3, width: number, depth: number, roll: number,
  shade: Color, tint: Color, sides: number, interior = false): void {
  const direction = to.clone().sub(from).normalize()
  const across = vector(-direction.z, 0, direction.x)
  if (across.lengthSq() < 1e-6) across.set(1, 0, 0)
  across.normalize().applyAxisAngle(direction, roll)
  const up = across.clone().cross(direction).normalize()
  const rim: Vector3[] = [], tones: Color[] = [], normals: Vector3[] = []
  for (let i = 0; i < sides; i++) {
    const angle = TAU * i / sides + 0.18
    const wave = 0.87 + 0.13 * Math.cos(i * 3.7 + roll * 4)
    rim.push(center.clone().addScaledVector(across, Math.cos(angle) * width * wave)
      .addScaledVector(up, Math.sin(angle) * depth * wave))
    tones.push(shade.clone().lerp(tint, smoothstep(-0.65, 0.9, Math.sin(angle)) * 0.83))
    normals.push(across.clone().multiplyScalar(Math.cos(angle) / width).addScaledVector(up, Math.sin(angle) / depth).normalize())
  }
  const root = sierraShootU(0), middle = sierraShootU(0.47), tip = sierraShootU(1)
  const a = mesh.vertex(from, shade, root, 0.5, direction.clone().negate())
  const d = mesh.vertex(to, tint, tip, 0.5, direction)
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides, side = (i % 2 ? -1 : 1) * (interior ? 0.27 : 0.45)
    const b = mesh.vertex(rim[i], tones[i], middle, i % 2 ? 0.5 + side : 0.5, normals[i])
    const c = mesh.vertex(rim[j], tones[j], middle, i % 2 ? 0.5 : 0.5 + side, normals[j])
    mesh.triangle(a, b, c)
    mesh.triangle(b, d, c)
  }
}

/** Open foliage around one twig. Its outer margins fall in the atlas's clear gutters. */
function feather(mesh: SierraMesh, from: Vector3, tip: Vector3, width: number, roll: number, bend: number,
  shade: Color, tint: Color, near: boolean, woodTip?: Vector3): void {
  const axis = tip.clone().sub(from).normalize()
  const side = vector(-axis.z, 0, axis.x).normalize().applyAxisAngle(axis, roll)
  const up = side.clone().cross(axis).normalize()
  // Where a twig ends, put the wide section of the spray around its cap.
  const middle = woodTip?.clone() ?? from.clone().lerp(tip, 0.46).addScaledVector(up, bend)
  const leftNormal = up.clone().addScaledVector(side, near ? -0.72 : -0.34).normalize()
  const rightNormal = up.clone().addScaledVector(side, near ? 0.64 : 0.28).normalize()
  const start = mesh.vertex(from, shade, sierraShootU(0), 0.5, up)
  const end = mesh.vertex(tip, tint, sierraShootU(1), 0.5, up)
  const shift = near ? from.distanceTo(tip) * 0.10 : 0
  const left = mesh.vertex(middle.clone().addScaledVector(side, -width).addScaledVector(axis, -shift), tint, sierraShootU(0.46), 0.04, leftNormal)
  const right = mesh.vertex(middle.clone().addScaledVector(side, width * 0.86).addScaledVector(axis, shift), shade, sierraShootU(0.47), 0.96, rightNormal)
  if (!near) {
    mesh.triangle(start, right, left)
    mesh.triangle(left, right, end)
    return
  }
  const ridge = mesh.vertex(middle.addScaledVector(up, woodTip ? 0 : width * 0.31), shade, sierraShootU(0.46), 0.5, up)
  mesh.triangle(start, ridge, left)
  mesh.triangle(start, right, ridge)
  mesh.triangle(left, ridge, end)
  mesh.triangle(ridge, right, end)
}

/** Two triangles for one narrow spray, leaving room for a second spray at a different angle. */
function crownSpray(mesh: SierraMesh, root: Vector3, tip: Vector3, width: number, roll: number,
  shade: Color, tint: Color, cap?: Vector3): void {
  const axis = tip.clone().sub(root).normalize()
  const across = vector(-axis.z, 0, axis.x).normalize().applyAxisAngle(axis, roll)
  const normal = across.clone().cross(axis).normalize()
  const middle = cap ?? root.clone().lerp(tip, 0.46).addScaledVector(normal, width * 0.20)
  const u = sierraShootU(0.46)
  const a = mesh.vertex(root, shade, sierraShootU(0), 0.5, normal)
  // The midpoint of the shared edge is on the woody cap when supplied.
  const b = mesh.vertex(middle.clone().addScaledVector(across, -width), tint, u, 0.04, normal)
  const c = mesh.vertex(middle.clone().addScaledVector(across, width), shade, u, 0.96, normal)
  const d = mesh.vertex(tip, tint, sierraShootU(1), 0.5, normal)
  mesh.triangle(a, c, b)
  mesh.triangle(b, c, d)
}

/** A short woody fork with a vertex exactly at its tip for overlapping foliage. */
function branchlet(mesh: SierraMesh, from: Vector3, to: Vector3, width: number, bark: Color): Vector3[] {
  return wood(mesh, [
    { center: from, radius: width, v: 0.26, tint: bark },
    { center: to, radius: 0, v: 0.81, tint: bark },
  ], 3, 0.31)
}

/** Two rolled banks share an indexed, full-length UV spine. */
function distantBanks(mesh: SierraMesh, root: Vector3, tip: Vector3, width: number, hand: number, shade: Color, tint: Color): void {
  const direction = tip.clone().sub(root).normalize()
  const across = vector(-direction.z, 0, direction.x).normalize()
  const normal = across.clone().cross(direction).normalize()
  const a = mesh.vertex(root, shade, sierraShootU(0), 0.5, normal)
  const d = mesh.vertex(tip, tint, sierraShootU(1), 0.5, normal)
  for (const [station, turn, scale, uv] of [[0.34, 0.42, 1, 0.05], [0.54, -0.68, -0.86, 0.95],
    [0.56, 1.14, 0.74, 0.08], [0.41, 0.78, -0.91, 0.92]]) {
    const wing = across.clone().applyAxisAngle(direction, turn * hand)
    const point = root.clone().lerp(tip, station).addScaledVector(wing, width * scale)
    const b = mesh.vertex(point, tint, sierraShootU(0.46), uv, wing.clone().cross(direction).normalize())
    if (scale > 0) mesh.triangle(a, b, d)
    else mesh.triangle(a, d, b)
  }
}

type Bough = { id: number; t: number; angle: number; reach: number }
type BoleSection = { center: Vector3; radius: number }

function boleSection(rings: readonly Ring[], y: number, sides: number): BoleSection {
  const hi = rings.findIndex(ring => ring.center.y >= y)
  const a = rings[hi - 1], b = rings[hi]
  const f = (y - a.center.y) / (b.center.y - a.center.y)
  return {
    center: a.center.clone().lerp(b.center, f),
    // Inscribed radius inside the upright bark facets, including ring grain.
    radius: lerp(a.radius, b.radius, f) * 0.93 * Math.cos(Math.PI / sides),
  }
}

function sharedSeat(near: BoleSection, far: BoleSection): BoleSection {
  // Interpolate by the two radii so the same socket has clearance in both meshes.
  const sum = near.radius + far.radius
  return {
    center: near.center.clone().lerp(far.center, near.radius / sum),
    radius: Math.min(near.radius, far.radius) * Math.max(0, 1 - near.center.distanceTo(far.center) / sum),
  }
}

function infillBoughs(primary: readonly Bough[], shared: readonly Bough[], count: number, roll: (i: number, salt: number) => number): Bough[] {
  const infill: Bough[] = []
  for (let i = 0; i < count; i++) {
    const id = primary.length + i
    const t = 0.22 + 0.60 * (i + lerp(0.16, 0.84, roll(id, 2))) / count
    const neighbours = primary.filter(bough => Math.abs(bough.t - t) < 0.19)
    const headings = [...neighbours, ...infill.filter(bough => t - bough.t < 0.16)]
      .map(bough => (bough.angle % TAU + TAU) % TAU).sort((a, b) => a - b)
    let gap = 0, start = 0
    for (let j = 0; j < headings.length; j++) {
      const end = j + 1 < headings.length ? headings[j + 1] : headings[0] + TAU
      if (end - headings[j] > gap) { start = headings[j]; gap = end - start }
    }
    const angle = start + gap * lerp(0.38, 0.62, roll(id, 3))
    const sharedNeighbours = shared.filter(bough => Math.abs(bough.t - t) < 0.19)
    const local = sharedNeighbours.length ? sharedNeighbours : shared
    const reach = Math.max(...local.map(bough => bough.reach)) * lerp(0.60, 0.75, roll(id, 4))
    infill.push({ id, t, angle, reach })
  }
  return infill
}

/** Both tiers use the same stem axis, overhang limit and branch scaffold. */
export function sierraTreeGeometry(stem: Stem, form: Form, identity: number, near: boolean, glacial = false): BufferGeometry {
  const fir = form === 'fir', windswept = form === 'krum'
  const height = SIERRA_CROWN_HEIGHT[form]
  const spread = windswept ? 3.10 : fir ? 4.52 : 4.12
  const bend = windswept ? 1.64 : fir ? 0.42 : 0.85
  const bark = new Color(fir ? 0xd4c9bd : 0xcdc8bb), roots = new Color(0xa49c87)
  const twigBark = glacial && near ? bark.clone().multiplyScalar(0.71) : bark
  const foliage = new Color(glacial ? (fir ? 0xb8c49e : 0xaab99f) : fir ? 0xc3d0a4 : 0xaec4aa)
  const inner = new Color(glacial ? 0x72836e : 0x80947d)
  const mesh = new SierraMesh()
  const barkV = (y: number) => glacial ? (y + 0.13) / 5.8 : undefined
  const axis = (t: number) => {
    const sway = Math.sin(t * Math.PI) * t
    return vector(stem.lean + bend * t ** 1.7 - sway * bend * 0.34, stem.height + (height - stem.height) * t,
      0.29 * t ** 2 + sway * (fir ? 0.24 : -0.32))
  }
  const makeBole = (detailed: boolean) => {
    const base = detailed ? -0.5 : -0.67
    const heights = detailed ? [base, 0, 0.17, 0.47, 0.95, stem.height * 0.56, stem.height]
      : [base, 0, 0.58, stem.height]
    const rings: Ring[] = heights.map(y => {
      const t = Math.max(0, y / stem.height)
      const flare = (detailed ? 0.64 : 0.36) * Math.exp(-Math.max(0, y) * 2.50)
      return {
        center: vector(stem.lean * y / stem.height, y, 0),
        radius: lerp(stem.radius, stem.tip, t) + stem.radius * flare,
        v: 0.026 + 0.53 * (y - base) / (stem.height - base),
        barkV: barkV(y),
        tint: roots.clone().lerp(bark, smoothstep(base, 0.8, y)),
        flare: (detailed ? 0.22 : 0.10) * Math.exp(-Math.max(0, y) * 2.45),
      }
    })
    for (const t of detailed ? [0.28, 0.52, 0.76, 0.92, 1] : [0.48, 0.79, 1]) {
      const center = axis(t)
      rings.push({ center, radius: Math.max(0.004, stem.tip * (1 - t) ** 0.88), v: 0.556 + 0.41 * t, barkV: barkV(center.y), tint: bark })
    }
    return rings
  }
  const nearSides = windswept ? 10 : 12
  const rings = makeBole(near)
  const bole = wood(mesh, rings, near ? nearSides : 7, 0.18, true)
  const nearBole = near ? rings : glacial ? makeBole(true) : rings
  const farBole = !near ? rings : glacial ? makeBole(false) : rings

  const roll = (i: number, salt: number) => (hash2(i, salt, identity * 1999) & 65535) / 65535
  const boughs = windswept ? 12 : 18
  const primary: Bough[] = Array.from({ length: boughs }, (_, i) => {
    const secondary = i % 3 === 2
    const u = (i + 0.66 * roll(i, 2)) / boughs
    const t = glacial ? 0.014 + 0.91 * (1 - (1 - u) ** 1.25) : 0.014 + 0.914 * (i + 0.66 * roll(i, 2)) / boughs
    const angle = i * GOLDEN_ANGLE + (roll(i, 3) - 0.5) * (glacial ? 0.82 : 0.96)
    const dx = Math.cos(angle)
    const bias = windswept ? 0.83 + 0.35 * dx : 0.96 + 0.14 * dx
    const length = secondary ? 0.73 : 1
    const reach = spread * length * (1 - t) ** 0.68 * bias * lerp(0.77, 1.17, roll(i, 4))
    return { id: i, t, angle, reach }
  })
  const shared = glacial && windswept ? primary.filter(bough => bough.id !== 2 && bough.id !== 8) : primary
  const thickest = glacial && windswept && !near
    ? new Set([...shared].sort((a, b) => b.reach - a.reach).slice(0, 5).map(bough => bough.id)) : undefined
  const scaffold = near && glacial ? [...primary, ...infillBoughs(primary, shared, windswept ? 8 : 12, roll)] : glacial ? shared : primary
  for (const { id: i, t, angle, reach } of scaffold) {
    const secondary = i % 3 === 2
    if (!glacial && !near && secondary) continue
    const dx = Math.cos(angle), dz = Math.sin(angle)
    const droop = reach * lerp(0.23, 0.42, roll(i, 5)) * (1 - t * 0.55)
    const sweep = (roll(i, 6) - 0.5) * 0.9 + (windswept ? -0.24 : 0)
    const bank = glacial ? [0.04, 0.42, -0.30][i % 3] : 0.28
    const shoulder = vector(dx * reach * 0.27, droop * bank, dz * reach * 0.27)
    const curveAzimuth = angle + sweep * 0.43
    const curve = vector(Math.cos(curveAzimuth) * reach * 0.71, -droop * 0.22, Math.sin(curveAzimuth) * reach * 0.71)
    const drop = glacial ? droop * [0.75, 0.43, 1.11][i % 3] : droop
    const tip = vector(Math.cos(angle + sweep) * reach, -drop, Math.sin(angle + sweep) * reach)
    let root = axis(t), clearance = Infinity
    if (glacial) {
      // Both boles keep their existing rings. Find one socket inside their overlap.
      for (let station = t; ; station = Math.max(0, station - 0.015)) {
        const y = axis(station).y
        const seat = sharedSeat(boleSection(nearBole, y, nearSides), boleSection(farBole, y, 7))
        if (seat.radius >= 0.003 || station === 0) {
          root = seat.center
          clearance = 0.85 * seat.radius
          break
        }
      }
    }
    const onBough = (s: number) => {
      const u = 1 - s
      return root.clone().addScaledVector(shoulder, 3 * u * u * s)
        .addScaledVector(curve, 3 * u * s * s).addScaledVector(tip, s ** 3)
    }
    const start = glacial ? 0 : Math.min(0.17, 0.59 * stem.tip * (1 - t) ** 0.88 / reach)
    const width = Math.max(0.006, reach * 0.0185)
    const lowerFork = i < (windswept ? 2 : 4) && !secondary
    const close = glacial && near
    const infill = i >= boughs
    const woodEnd = glacial ? lerp(0.62, 0.71, roll(i, 43)) : 0.97
    const knots = infill ? [start, 0.37, woodEnd] : near ? [start, 0.28, 0.59, woodEnd]
      : glacial ? [start, woodEnd] : lowerFork ? [start, 0.59, woodEnd] : [start, woodEnd]
    const limb = knots.map(s => {
      const u = 1 - s
      const tangent = shoulder.clone().multiplyScalar(u * u)
        .addScaledVector(curve.clone().sub(shoulder), 2 * u * s)
        .addScaledVector(tip.clone().sub(curve), s * s).normalize()
      const radius = glacial && s === woodEnd ? 0 : Math.min(s === start ? clearance : Infinity, width * (0.06 + 1.06 * u ** 1.5))
      return { center: onBough(s), tangent, radius, v: 0.14 + 0.67 * s, tint: bark }
    })
    const sides = glacial && !near ? (thickest?.has(i) ? 5 : 4) : near && lowerFork && !glacial ? 4 : 3
    const anchors = wood(mesh, limb, sides, angle, false, glacial && !near)
    const branchStart = anchors[0], branchEnd = anchors[anchors.length - 1]
    const tone = inner.clone().lerp(foliage, 0.55 + 0.41 * roll(i, 12))
    const hand = i % 2 ? 1 : -1
    const span = Math.min(1.18, reach * lerp(0.30, 0.38, roll(i, 39)))
    const offset = (heading: number, length: number, rise: number) => vector(Math.cos(heading) * length, rise, Math.sin(heading) * length)
    const end = glacial ? onBough(0.99).add(offset(curveAzimuth - hand * 1.15, span * 0.34, -span * 0.10)) : branchEnd
    if (infill) {
      const mid = anchors[1]
      const innerTip = mid.clone().add(offset(angle + hand * 0.66, span * 0.61, span * 0.14))
      const outerTip = onBough(0.88).add(offset(curveAzimuth - hand * 0.84, span * 0.39, -span * 0.24))
      crownSpray(mesh, branchStart, innerTip, span * 0.46, hand * 0.52, inner, tone)
      crownSpray(mesh, mid, outerTip, span * 0.43, -hand * 0.69, inner, tone, branchEnd)
      crownSpray(mesh, branchEnd, end, span * 0.31, hand * 0.82, inner, foliage)
      if ((i - boughs) % 4 !== 3) {
        const sideTip = mid.clone().add(offset(angle + hand * 1.61, span * 0.74, -span * 0.35))
        crownSpray(mesh, mid, sideTip, span * 0.36, hand * 1.04, inner, tone)
      }
      continue
    }
    if (close) {
      const [, shoulder, outer] = anchors
      const inward = lerp(0.34, 0.57, roll(i, 40))
      const alongInner = shoulder.clone().add(offset(angle + hand * 0.45, span * 0.20, -span * 0.17))
      const acrossInner = branchStart.clone().add(offset(angle - hand * inward, span * 0.87, span * 0.20))
      crownSpray(mesh, branchStart, alongInner, span * 0.31, hand * 0.52, inner, tone)
      crownSpray(mesh, branchStart, acrossInner, span * 0.29, -hand * 0.95, inner, foliage)
      if (!(windswept && secondary)) {
        // Aim along the actual knot spacing so lower, longer limbs get the same overlap.
        const alongShoulder = outer.clone().add(offset(curveAzimuth - hand * 0.65, span * 0.24, span * 0.15))
        const drape = shoulder.clone().lerp(outer, 0.62).add(offset(angle + hand * 1.05, span * 0.46, -span * 0.35))
        crownSpray(mesh, shoulder, alongShoulder, span * 0.33, -hand * 0.71, inner, tone)
        crownSpray(mesh, shoulder, drape, span * 0.32, hand * 0.38, inner, foliage)
      }
      const outerTip = branchEnd.clone().addScaledVector(branchEnd.clone().sub(outer), 0.48)
        .add(offset(curveAzimuth + hand * 1.21, span * 0.34, span * 0.11))
      crownSpray(mesh, outer, outerTip, span * 0.36, hand * 0.74, inner, tone, branchEnd)
      crownSpray(mesh, branchEnd, end, span * 0.31, -hand * 0.83, inner, foliage)

      for (const j of [1, 2]) {
        if (j === 2 && (secondary || windswept)) continue
        const side = j === 1 ? -hand : hand
        const from = j === 1 ? shoulder : outer
        const heading = angle + side * lerp(j === 2 ? 0.28 : 0.78, j === 2 ? 0.55 : 1.24, roll(i, 52 + j))
        const length = span * lerp(0.34, 0.54, roll(i, 56 + j))
        const to = from.clone().add(offset(heading, length, length * (j === 1 ? 0.17 : -0.27)))
        const [socket, twig] = branchlet(mesh, from, to, width * 0.28, twigBark)
        const lower = twig.clone().add(offset(heading + side * 0.62, length * 0.71, -length * 0.35))
        const back = socket.clone().add(offset(heading - side * 0.80, span * 0.59, -span * 0.16))
        const upper = twig.clone().add(offset(heading - side * 0.56, span * 0.51, span * 0.15))
        const tipFan = twig.clone().add(offset(heading + side * 1.02, span * 0.43, -span * 0.22))
        crownSpray(mesh, socket, lower, span * 0.27, side * 0.56, inner, tone, twig)
        crownSpray(mesh, socket, back, span * 0.25, -side * 0.55, inner, tone)
        crownSpray(mesh, twig, upper, span * 0.23, -side * 0.91, inner, foliage)
        crownSpray(mesh, twig, tipFan, span * 0.24, side * 0.36, inner, tone)
      }
      continue
    }
    if (glacial) {
      const bankTip = branchEnd.clone().addScaledVector(branchEnd.clone().sub(branchStart), 0.16)
      distantBanks(mesh, branchStart, bankTip, span * 0.83, hand, inner, tone)
      crownSpray(mesh, branchEnd, end, span * 0.31, -hand * 0.83, inner, foliage)
      continue
    }
    // Both tiers keep the solid shaft under the same irregular foliage volume.
    const mid = onBough(0.46).add(vector(0, Math.min(0.29, reach * 0.09), 0))
    const bowl = Math.min(windswept ? 0.99 : 1.30, reach * lerp(0.37, 0.50, roll(i, 13)))
    const thickness = Math.min(0.89, reach * lerp(0.23, 0.30, roll(i, 14)))
    spray(mesh, branchStart, mid, branchEnd, bowl, thickness, (roll(i, 18) - 0.5) * 1.28, inner, tone, windswept ? 3 : 4, true)

    if (near) for (const side of [-1, 1]) {
      const upper = side === 1
      const socket = anchors[upper ? 1 : 2]
      const heading = angle + sweep * (upper ? 0.33 : 0.64) + side * lerp(0.61, 1.22, roll(i, 20 + side))
      const length = Math.min(1.34, reach * lerp(0.38, 0.58, roll(i, 26 + side)))
      const end = socket.clone().add(vector(Math.cos(heading) * length, length * (upper ? 0.34 : -0.56), Math.sin(heading) * length))
      const fork = wood(mesh, [
        { center: socket, radius: width * 0.32, v: 0.33, tint: bark },
        { center: end, radius: width * 0.065, v: 0.79, tint: bark },
      ], 3, heading)
      const at = socket.clone().lerp(end, 0.48)
      at.y -= length * (upper ? 0.05 : 0.12)
      spray(mesh, fork[0], at, fork[1], length * 0.49, length * 0.26, side * lerp(0.34, 0.92, roll(i, 29 + side)),
        inner, tone, windswept ? 3 : 4)
    }
    if (near && !windswept && !secondary) {
      const shoulder = anchors[2], end = branchEnd.clone().add(vector(0, -reach * 0.21, 0))
      spray(mesh, shoulder, shoulder.clone().lerp(end, 0.48), end, reach * 0.23, reach * 0.13,
        (roll(i, 33) - 0.5) * 1.8, inner, foliage, 3)
    }
  }
  const leader = bole[bole.length - 1]
  if (glacial) {
    // Seat each upper sprig on an edge of the actual, tessellated bole.
    for (const [i, t] of [0.88, 0.932, 0.977].entries()) {
      const y = stem.height + (height - stem.height) * t
      const hi = rings.findIndex(ring => ring.center.y >= y)
      const lo = hi - 1
      const foot = bole[lo].clone().lerp(bole[hi], (y - bole[lo].y) / (bole[hi].y - bole[lo].y))
      const a = 0.8 + i * GOLDEN_ANGLE, span = 0.59 - i * 0.12
      const tip = foot.clone().add(vector(Math.cos(a) * span, -0.13 + i * 0.07, Math.sin(a) * span))
      const cap = near ? foot.clone().lerp(tip, 0.52) : tip
      const [socket, end] = branchlet(mesh, foot, cap, 0.023 - 0.005 * i, bark)
      feather(mesh, socket, near ? tip : end, span * 0.57, (i - 1) * 0.7, 0.08, inner, foliage, near, near ? end : undefined)
    }
  } else {
    for (const a of [0.8, 3.85]) {
      const tip = leader.clone().add(vector(Math.cos(a) * 0.52, -0.96, Math.sin(a) * 0.52))
      spray(mesh, leader, leader.clone().lerp(tip, 0.42), tip, 0.21, 0.18, a, inner, foliage, 3)
    }
  }
  // Bound wood and foliage together after assembly so their shared anchors
  // and coincident seam vertices survive the maximum instance girth of 1.15.
  const limit = ALPINE_CROWN_RADIUS / 1.15
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const d = Math.hypot(mesh.positions[i], mesh.positions[i + 2])
    if (d > limit) {
      mesh.positions[i] *= limit / d
      mesh.positions[i + 2] *= limit / d
    }
  }
  return mesh.build()
}
