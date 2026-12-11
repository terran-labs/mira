import type { RingNormal } from './stockGeometry'
import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three/webgpu'

/** Stock dimensions and profiles from blender/omega_class_a.py, in its Z-up frame. */
export type Profile = readonly (readonly [number, number])[]
const lower: Profile = [
  [-0.62, 0.175],
  [-0.5, 0.132],
  [-0.4, 0.088],
  [-0.3, 0.054],
  [-0.2, 0.03],
  [-0.1, 0.008],
  [0.03, 0],
  [0.2, 0.006],
  [0.3, 0.016],
  [0.35, 0.026],
  [0.4, 0.042]
]
const upper: Profile = [
  [0.4, 0.042],
  [0.43, 0.072],
  [0.45, 0.093],
  [0.465, 0.118],
  [0.53, 0.14],
  [0.6, 0.16]
]
const nose: Profile = [
  [2.05, 1.02],
  [2.15, 1],
  [2.2, 0.925],
  [2.25, 0.825],
  [2.3, 0.73],
  [2.35, 0.64],
  [2.41, 0.57]
]
const rear: Profile = [
  [-2.305, 0.948],
  [-2.25, 0.975],
  [-2.2, 1.008],
  [-2.15, 1.035],
  [-2.05, 1.07]
]
const hood: Profile = [
  [1.12, 0.495],
  [1.3, 0.488],
  [1.55, 0.47],
  [1.75, 0.448],
  [1.95, 0.422],
  [2.1, 0.39],
  [2.25, 0.344],
  [2.35, 0.312],
  [2.41, 0.292]
]

export function hermite(points: Profile, x: number): number {
  const last = points.length - 1
  if (x <= points[0][0]) return points[0][1]
  if (x >= points[last][0]) return points[last][1]
  let k = 0
  while (x > points[k + 1][0]) k++
  const slope = (i: number) => {
    const a = points[Math.max(0, i - 1)],
      b = points[Math.min(last, i + 1)]
    return (b[1] - a[1]) / (b[0] - a[0])
  }
  const [x0, y0] = points[k],
    [x1, y1] = points[k + 1]
  const h = x1 - x0,
    t = (x - x0) / h
  return (
    (1 - t) * (1 - t) * ((1 + 2 * t) * y0 + t * h * slope(k)) + t * t * ((3 - 2 * t) * y1 + (t - 1) * h * slope(k + 1))
  )
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
function smooth(x: number, a: number, b: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
export const dIn = (z: number) => hermite(z <= 0.4 ? lower : upper, z)
export const quarterBulge = (y: number) => 0.054 * smooth(y, -1.1, -1.34)
export const fenderBulge = (y: number) => 0.056 * smooth(y, 0.98, 1.24) * (1 - smooth(y, 1.98, 2.16))
export const xPlan = (y: number) =>
  y > 2.05 ? hermite(nose, y) : y < -2.05 ? hermite(rear, y) - quarterBulge(y) : 1.02
const fullWidth = (spec: OmegaShapeSpec, y: number) => spec.xPlan(y) + quarterBulge(y) + fenderBulge(y)
export const hoodBase = (y: number) => hermite(hood, y) - 0.044 * (1 - 0.68 * smooth(y, 2.24, 2.41))
export const frontOpen: Profile = [
  [-0.55, -0.378],
  [-0.511, -0.271],
  [-0.461, -0.169],
  [-0.411, -0.08],
  [-0.361, 0.001],
  [-0.311, 0.067],
  [-0.261, 0.083],
  [0, 0.08],
  [0.24, 0.072],
  [0.289, 0.039],
  [0.339, -0.003],
  [0.41, -0.006]
]
export const rearOpen: Profile = [
  [-0.459, -0.012],
  [-0.359, -0.012],
  [-0.309, 0.028],
  [-0.259, 0.088],
  [-0.209, 0.123],
  [-0.159, 0.125],
  [0, 0.122],
  [0.241, 0.118],
  [0.291, 0.095],
  [0.341, 0.024],
  [0.391, -0.059],
  [0.441, -0.15],
  [0.491, -0.242],
  [0.541, -0.37],
  [0.564, -0.378]
]
export const stockArches = [frontOpen, rearOpen].map((profile, i) =>
  profile
    .map(([dy, z]): [number, number] => {
      const axle = i === 0 ? 1.6 : -1.694
      const dz = z + 0.48,
        scale = Math.max(1, 0.502 / Math.hypot(dy, dz))
      // The reference grows an arch using Blender's single precision mathutils.Vector.
      return [axle + Math.fround(Math.fround(dy) * scale), -0.48 + Math.fround(Math.fround(dz) * scale)]
    })
    .sort((a, b) => a[0] - b[0])
)
export function sampleArch(arch: Profile, y: number) {
  if (y < arch[0][0]) return -Infinity
  for (let i = 1; i < arch.length; i++) {
    const [y1, z1] = arch[i],
      [y0, z0] = arch[i - 1]
    if (y <= y1) return lerp(z0, z1, (y - y0) / (y1 - y0))
  }
  return -Infinity
}
export const archHeight = (y: number) => sampleArch(stockArches[y > 0 ? 0 : 1], y)

export interface OmegaShapeSpec {
  build: number
  stretch: number
  rear: number
  axles: readonly number[]
  hubX: number
  restHub: number
  wheelRadius: number
  wheelHalfWidth: number
  arches: readonly Profile[]
  xPlan(y: number): number
  archHeight(y: number): number
  wellDepth(front: boolean): number
  crown(y: number): number
  shadeRoof?: RingNormal
}

const crownPoints: Profile = [
  [0, 0.945],
  [0.094, 0.96],
  [0.164, 0.97],
  [0.251, 0.982],
  [0.425, 0.993],
  [0.53, 0.995],
  [0.634, 0.99],
  [0.739, 0.982],
  [0.843, 0.972],
  [0.948, 0.958],
  [1, 0.948]
]
/** The rear roof stretch begins behind the stock crown's peak. */
export function roofCrown(y: number, stretch: number) {
  const d = 0.72 - y,
    span = 2.87,
    peak = 0.53 * span
  const u = stretch === 0 || d <= peak ? d / span : 0.53 + (0.47 * (d - peak)) / (span + stretch - peak)
  return hermite(crownPoints, u)
}
const rearYaw = (31 * Math.PI) / 180
export const stockSpec: OmegaShapeSpec = {
  build: 0,
  stretch: 0,
  rear: -2.495,
  axles: [1.6, -1.694],
  hubX: 0.93,
  restHub: -0.48,
  wheelRadius: 0.47,
  wheelHalfWidth: 0.2,
  arches: stockArches,
  xPlan,
  archHeight,
  crown: (y) => roofCrown(y, 0),
  wellDepth: (front) =>
    0.93 - 0.03 - (front ? Math.hypot(0.47, 0.2) : 0.2 * Math.cos(rearYaw) + 0.47 * Math.sin(rearYaw))
}

function stations(spec: OmegaShapeSpec) {
  const anchors = [
    -2.39 - spec.stretch,
    -2.33 - spec.stretch,
    -2.305 - spec.stretch,
    -2.215 - spec.stretch,
    -2.055 - spec.stretch,
    -1.13,
    -1.11,
    -0.96,
    -0.78,
    -0.58,
    -0.38,
    -0.19,
    -0.18,
    0.02,
    0.24,
    0.48,
    0.72,
    0.972,
    1.12,
    2.05,
    2.15,
    2.24,
    2.32,
    2.38,
    2.41
  ]
  for (const arch of spec.arches) {
    for (let i = 0; i <= 10; i++) anchors.push(lerp(arch[0][0] - 0.04, arch[arch.length - 1][0] + 0.04, i / 10))
  }
  const ys: number[] = []
  for (const y of anchors.sort((a, b) => a - b)) {
    if (!ys.length || y - ys[ys.length - 1] > 0.032) ys.push(y)
  }
  ys[ys.length - 1] = 2.41
  return ys
}
function section(spec: OmegaShapeSpec, y: number) {
  const width = fullWidth(spec, y),
    az = spec.archHeight(y)
  const [f, r] = spec.arches
  const arch = Math.max(az, y > f[f.length - 1][0] ? -0.006 : y < r[0][0] ? 0.008 : -0.38)
  const wellDepth = spec.wellDepth(y > 0)
  const well = isFinite(az) ? Math.max(0.46, wellDepth - 0.02) : Math.max(0.54, width - 0.22)
  const bottom = isFinite(az) || y < 2.15 ? -0.57 : -0.44
  let belt: number, crease: number
  let xo: number, xp: number, xi: number, zo: number, zp: number, zi: number, center: number
  if (y >= 1.11) {
    const hr = 0.044 * (1 - 0.68 * smooth(y, 2.24, 2.41)),
      hb = hermite(hood, y) - hr
    belt = Math.max(arch + 0.055, Math.min(hb - 0.018, 0.415 - 0.145 * smooth(y, 1.12, 2.41)))
    crease = lerp(arch, belt, 0.72)
    const ridge = 1.02 + fenderBulge(y) - 0.45 * smooth(y, 2.02, 2.41)
    xo = Math.min(width - dIn(belt) - 0.012, ridge - 0.03)
    xp = Math.max(0.14, ridge - 0.13)
    xi = Math.max(0.08, ridge - 0.34)
    const brow = smooth(y, 2.34, 2.41)
    zo = hb + hr * 0.62 - 0.018 * brow
    zp = hb + hr * 1.05 - 0.02 * brow
    zi = hb + hr * 0.28 - 0.016 * brow
    center = hb + 0.018 - 0.014 * brow
  } else {
    belt = lerp(0.465, 0.53, smooth(y, -1, -1.32))
    crease = Math.max(arch + 0.04, Math.min(0.4, belt - 0.045))
    const gate = 1 - smooth(y, -2.39 - spec.stretch, -2.25 - spec.stretch)
    xo = Math.max(0.2, width - dIn(belt) - 0.055)
    xp = lerp(0.895 - (0.1 * (belt - 0.465)) / 0.41 - 0.055, 0.72, gate)
    xi = 0.56
    zo = belt - 0.008
    zp = lerp(belt - 0.018, 0.512, gate)
    zi = lerp(-0.505, 0.505, gate)
    center = lerp(-0.505, 0.51, gate)
  }
  const recess = (z: number) => (z <= 0.248 ? y - 0.068 * smooth(y, 2.26, 2.41) : y)
  const low = recess(bottom),
    mid = lerp(arch, crease, 0.42),
    high = lerp(arch, crease, 0.78)
  const right = [
    [0, low, bottom],
    [well * 0.78, low, bottom],
    [well, low, bottom + 0.03],
    [well, low, Math.max(bottom + 0.06, arch - 0.015)],
    [width - dIn(arch) - 0.025, low, arch - 0.01],
    ...[arch, mid, high, crease, belt].map((z) => [width - dIn(z), recess(z), z]),
    [xo, y, zo],
    [xp, y, zp],
    [xi, y, zi],
    [0, y, center]
  ]
  return [
    ...right,
    ...right
      .slice(1, -1)
      .reverse()
      .map(([x, yy, z]) => [-x, yy, z])
  ].map(([x, yy, z]) => new Vector3(x, yy, z))
}

export const STOCK_SHELL_MATERIALS = ['paint', 'matte', 'cabin', 'gloss'] as const
type Face = { loop: number[]; material: number }
const key = (a: number, b: number) => Math.min(a, b) * 65536 + Math.max(a, b)
const mean = (verts: Vector3[], loop: number[]) =>
  loop.reduce((s, i) => s.add(verts[i]), new Vector3()).divideScalar(loop.length)
const edges = (loop: number[], visit: (a: number, b: number) => void) =>
  loop.forEach((a, i) => visit(a, loop[(i + 1) % loop.length]))
function shellCage(spec: OmegaShapeSpec) {
  const rings = stations(spec).map((y) => section(spec, y)),
    n = rings[0].length,
    verts = rings.flat(),
    faces: Face[] = []
  const face = (loop: number[]) => faces.push({ loop, material: 0 })
  for (let r = 0; r < rings.length - 1; r++)
    for (let i = 0; i < n; i++) {
      const a = r * n + i,
        b = r * n + ((i + 1) % n)
      face([a, a + n, b + n, b])
    }
  for (const end of [0, rings.length - 1]) {
    const ring = rings[end].map((_, i) => end * n + i)
    if (end !== 0) ring.reverse()
    const center = mean(verts, ring),
      inner = ring.map((v) => verts.push(verts[v].clone().lerp(center, 0.45)) - 1)
    const pole = verts.push(center) - 1
    ring.forEach((a, i) => {
      const j = (i + 1) % n
      face([a, ring[j], inner[j], inner[i]])
      face([inner[i], inner[j], pole])
    })
  }
  const creases = new Map<number, number>()
  for (const f of faces) {
    const { x, y, z } = mean(verts, f.loop)
    if (z < -0.53 || (Math.abs(x) < 0.74 && y < 1.08 && y > -2.25 - spec.stretch)) {
      f.material = z > -0.54 && Math.abs(x) < 0.74 && y < 1.08 ? 2 : 1
    } else if (z < spec.archHeight(y) - 0.004 && Math.abs(x) < fullWidth(spec, y) - 0.04) f.material = 1
    else if (y > 2.38 && z >= 0.04 && z <= 0.246) f.material = 3
    edges(f.loop, (a, b) => {
      const p = verts[a],
        q = verts[b],
        edge = key(a, b)
      if (Math.abs(p.z - 0.4) < 0.025 && Math.abs(q.z - 0.4) < 0.025 && Math.abs(p.x) > 0.85 && p.y < 1.17)
        creases.set(edge, 0.8)
      if (p.y > 1.1 && q.y > 1.1 && p.z > 0.28 && q.z > 0.28 && Math.abs(p.x) > 0.5 && Math.abs(p.x - q.x) < 0.12)
        creases.set(edge, 0.72)
      if (
        Number.isFinite(spec.archHeight((p.y + q.y) / 2)) &&
        Math.abs(p.z - spec.archHeight(p.y)) < 0.025 &&
        Math.abs(q.z - spec.archHeight(q.y)) < 0.025
      )
        creases.set(edge, 0.85)
    })
  }
  const cut = (select: (c: Vector3) => boolean, lip: number, crease: number) => {
    const panel = faces.filter((f) => f.material === 0 && select(mean(verts, f.loop)))
    for (const [width, depth, material] of [
      [lip, -0.00225, 0],
      [0.006, -0.00675, 3],
      [lip, 0.009, 3]
    ])
      inset(verts, faces, panel, creases, width, depth, material, crease)
  }
  for (const side of [-1, 1])
    for (const [start, end] of [
      [-0.17, 0.962],
      [-1.1, -0.2]
    ]) {
      cut(({ x, y, z }) => x * side > 0.84 && y > start && y < end && z > -0.36 && z < 0.455, 0.008, 0.65)
    }
  cut(({ x, y, z }) => y > 1.14 && y < 2.35 && z > 0.28 && Math.abs(x) < 0.88, 0.009, 0.6)
  cut(({ x, y, z }) => y < -2.35 - spec.stretch && Math.abs(x) < 0.68 && z > -0.04 && z < 0.48, 0.008, 0.6)
  return { verts, faces, creases }
}

/** Inset one contiguous panel region along the boundary. The three passes form
 * the painted lip, recessed gloss floor and returning inside wall of each seam. */
function inset(
  verts: Vector3[],
  faces: Face[],
  panel: Face[],
  creases: Map<number, number>,
  width: number,
  depth: number,
  material: number,
  sharp: number
) {
  const boundary = new Map<number, [number, number, Vector3]>(),
    normals = new Map<number, Vector3>()
  for (const f of panel) {
    const normal = new Vector3()
    edges(f.loop, (a, b) => normal.add(new Vector3().crossVectors(verts[a], verts[b])))
    normal.normalize()
    edges(f.loop, (a, b) => {
      const k = key(a, b)
      if (boundary.has(k)) boundary.delete(k)
      else boundary.set(k, [a, b, normal])
      if (!normals.has(a)) normals.set(a, new Vector3())
      normals.get(a)!.add(normal)
    })
  }
  const directions = new Map<number, Vector3>()
  for (const [a, b, n] of boundary.values()) {
    const inside = new Vector3().subVectors(verts[b], verts[a]).normalize().cross(n).negate()
    for (const v of [a, b]) {
      if (!directions.has(v)) directions.set(v, new Vector3())
      directions.get(v)!.add(inside)
    }
  }
  const inner = new Map<number, number>()
  for (const [v, normal] of normals) {
    const offset = normal.normalize().multiplyScalar(depth),
      d = directions.get(v)
    if (d) inner.set(v, verts.push(verts[v].clone().add(offset).addScaledVector(d.normalize(), width)) - 1)
    else verts[v].add(offset)
  }
  for (const f of panel) {
    edges(f.loop, (a, b) => {
      const sharpness = creases.get(key(a, b))
      if (sharpness !== undefined) creases.set(key(inner.get(a) ?? a, inner.get(b) ?? b), sharpness)
    })
    f.loop = f.loop.map((i) => inner.get(i) ?? i)
  }
  for (const [a, b] of boundary.values()) {
    const loop = [a, b, inner.get(b)!, inner.get(a)!]
    faces.push({ loop, material })
    edges(loop, (p, q) => creases.set(key(p, q), Math.max(sharp, creases.get(key(p, q)) ?? 0)))
  }
}

type ShellCage = ReturnType<typeof shellCage>
function subdivide({ verts, faces, creases }: ShellCage) {
  const centers = faces.map((f) => mean(verts, f.loop))
  const incident = verts.map(() => [] as number[]),
    neighbors = verts.map(() => [] as number[])
  const edgeIds = new Map<number, number>(),
    edgeFaces: number[][] = []
  const endpoints: [number, number][] = []
  faces.forEach((f, index) =>
    edges(f.loop, (a, b) => {
      incident[a].push(index)
      const k = key(a, b)
      let id = edgeIds.get(k)
      if (id === undefined) {
        id = endpoints.push([a, b]) - 1
        edgeIds.set(k, id)
        edgeFaces.push([])
        neighbors[a].push(b)
        neighbors[b].push(a)
      }
      edgeFaces[id].push(index)
    })
  )
  const updated = verts.map((p, i) => {
    const facesHere = incident[i],
      adjacent = neighbors[i],
      count = adjacent.length
    const sharp = adjacent.filter((j) => creases.has(key(i, j)))
    if (sharp.length >= 3) return p.clone()
    if (sharp.length === 2)
      return p
        .clone()
        .multiplyScalar(0.75)
        .addScaledVector(verts[sharp[0]], 0.125)
        .addScaledVector(verts[sharp[1]], 0.125)
    return p
      .clone()
      .multiplyScalar(count - 2)
      .add(mean(verts, adjacent))
      .add(mean(centers, facesHere))
      .divideScalar(count)
  })
  const childCreases = new Map<number, number>()
  const mid = endpoints.map(([a, b], i) => {
    const p = verts[a].clone().add(verts[b]),
      sharp = creases.get(key(a, b))
    if (sharp !== undefined) {
      childCreases.set(key(a, verts.length + i), sharp)
      childCreases.set(key(b, verts.length + i), sharp)
      return p.multiplyScalar(0.5)
    }
    const [f, g] = edgeFaces[i]
    return p.add(centers[f]).add(centers[g]).multiplyScalar(0.25)
  })
  const split: Face[] = []
  faces.forEach((f, i) => {
    const ring = f.loop
    const sides = ring.map((v, j) => verts.length + edgeIds.get(key(v, ring[(j + 1) % ring.length]))!)
    ring.forEach((v, j) =>
      split.push({
        loop: [v, sides[j], verts.length + mid.length + i, sides[(j + ring.length - 1) % ring.length]],
        material: f.material
      })
    )
  })
  return { verts: [...updated, ...mid, ...centers], faces: split, creases: childCreases }
}

/** Blender evaluates its Catmull-Clark subdivision samples on the limit surface. */
type Corner = { next: number; previous: number; diagonal: number }

/** Evaluate semi-sharp creases by refining just the one-ring around the
 * sample. Its valence stays constant even as the surrounding mesh subdivides. */
function creaseEvaluator(size: number) {
  const p = new Vector3(),
    smooth = new Vector3(),
    temp = new Vector3()
  const vectors = () => Array.from({ length: size }, () => new Vector3())
  const neighbors = vectors()
  let diagonals = vectors(),
    centers = vectors()
  const adjacent = new Int32Array(size),
    previous = new Int32Array(size),
    rank = new Array<number>(size)
  return (point: Vector3, corners: Corner[], verts: Vector3[], weights: number[]) => {
    p.copy(point)
    for (let i = 0; i < size; i++) {
      const c = corners[i]
      neighbors[i].copy(verts[c.next])
      diagonals[i].copy(verts[c.diagonal])
      const j = corners.findIndex((other) => other.previous === c.next)
      adjacent[i] = j
      previous[j] = i
      rank[i] = i
    }
    // All crease weights decay at the same rate. Their order and the ring's
    // connectivity stay fixed through every refinement of this sample.
    rank.sort((a, b) => weights[b] - weights[a])
    while (weights[rank[0]] > 0) {
      smooth.copy(p).multiplyScalar(size - 2)
      for (let i = 0; i < size; i++) {
        centers[i].copy(p).add(neighbors[i]).add(neighbors[previous[i]]).add(diagonals[i]).multiplyScalar(0.25)
        smooth.addScaledVector(neighbors[i], 1 / size).addScaledVector(centers[i], 1 / size)
      }
      smooth.divideScalar(size)
      if (weights[rank[1]] > 0) {
        temp
          .copy(p)
          .multiplyScalar(0.75)
          .addScaledVector(neighbors[rank[0]], 0.125)
          .addScaledVector(neighbors[rank[1]], 0.125)
        smooth.lerp(temp, Math.min(1, weights[rank[1]])).lerp(p, Math.min(1, weights[rank[2]]))
      }
      for (let i = 0; i < size; i++) {
        temp.copy(p).add(neighbors[i]).multiplyScalar(0.5)
        neighbors[i]
          .copy(centers[i])
          .add(centers[adjacent[i]])
          .multiplyScalar(0.25)
          .addScaledVector(temp, 0.5)
          .lerp(temp, Math.min(1, weights[i]))
        weights[i] = Math.max(0, weights[i] - 1)
      }
      const oldDiagonals = diagonals
      diagonals = centers
      centers = oldDiagonals
      p.copy(smooth)
    }
    p.multiplyScalar(size * size)
    for (let i = 0; i < size; i++) p.addScaledVector(neighbors[i], 4).add(diagonals[i])
    return p.clone().divideScalar(size * (size + 5))
  }
}

function limitSurface({ verts, faces, creases }: ShellCage) {
  const evaluators = new Map<number, ReturnType<typeof creaseEvaluator>>()
  const corners = verts.map(() => [] as Corner[])
  for (const { loop } of faces)
    loop.forEach((v, i) => {
      corners[v].push({ next: loop[(i + 1) % 4], previous: loop[(i + 3) % 4], diagonal: loop[(i + 2) % 4] })
    })
  return verts.map((p, i) => {
    const ring = corners[i],
      n = ring.length
    const weights = ring.map((c) => {
      const w = creases.get(key(i, c.next)) ?? 0
      return Math.max(0, 10 * w * w - 1)
    })
    if (weights.some((w) => w > 0)) {
      let evaluate = evaluators.get(n)
      if (!evaluate) evaluators.set(n, (evaluate = creaseEvaluator(n)))
      return evaluate(p, ring, verts, weights)
    }
    const limit = p.clone().multiplyScalar(n * n)
    for (const c of ring) limit.addScaledVector(verts[c.next], 4).add(verts[c.diagonal])
    return limit.divideScalar(n * (n + 5))
  })
}
export function buildStockShell(spec: OmegaShapeSpec = stockSpec): BufferGeometry {
  const subdivided = subdivide(shellCage(spec)),
    points = limitSurface(subdivided)
  const g = new BufferGeometry(),
    indices: number[] = []
  const position = new Float32BufferAttribute(points.length * 3, 3)
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    position.setXYZ(i, p.x, p.z, -p.y)
  }
  g.setAttribute('position', position)
  for (let m = 0; m < STOCK_SHELL_MATERIALS.length; m++) {
    const start = indices.length
    for (const f of subdivided.faces)
      if (f.material === m) {
        const [a, b, c, d] = f.loop
        indices.push(a, b, c, a, c, d)
      }
    g.addGroup(start, indices.length - start, m)
  }
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}
