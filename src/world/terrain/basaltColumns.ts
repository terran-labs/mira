import * as THREE from 'three/webgpu'
import { hash2, lerp } from './noise'
import type { OutcropArchetype } from './TerrainOutcroppings'

/** Dimensions are in column radii. +Z runs downhill. */
export const BASALT_BASE = -7
export const BASALT_GRADE = 0.65
export const MAX_SITES = 10
export const DRUMS = [
  { x: -3.1, z: 3.19, yaw: 0.27, length: 2.33, radius: 0.74 },
  { x: -1.98, z: 3.98, yaw: 1.24, length: 0.93, radius: 0.61 },
]

type Point = { x: number; z: number }
const noise = (i: number, j: number) => hash2(i, j, 884) / 0x80000000 - 1

/** Intersect a cell with the centre's side of a perpendicular bisector.
 * Neighbours cut along exactly the same line, including at triple junctions. */
function clip(rim: Point[], centre: Point, other: Point): Point[] {
  const dx = other.x - centre.x, dz = other.z - centre.z
  const mid = (dx * dx + dz * dz) * 0.5
  const side = (p: Point) => (p.x - centre.x) * dx + (p.z - centre.z) * dz - mid
  const out: Point[] = []
  for (let i = 0; i < rim.length; i++) {
    const a = rim[i], b = rim[(i + 1) % rim.length]
    const u = side(a), v = side(b)
    if (u <= 0) out.push(a)
    if ((u > 0) !== (v > 0)) {
      const t = u / (u - v)
      out.push({ x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) })
    }
  }
  return out
}

/** Leave a complete ring of neighbours outside the flow. Each interior
 * edge then belongs to two cells, and each corner to at most three. */
export function coolingCells() {
  const widths = [10, 11, 12, 11, 10]
  const field: Point[] = []
  const rows = widths.map(() => [] as Point[])
  for (let row = -1; row <= widths.length; row++) {
    const width = widths[row] ?? 11
    for (let i = -2; i < width + 2; i++) {
      const x = (i - (width - 1) / 2) * Math.sqrt(3) + noise(row, i) * 0.22
      const p = { x, z: 2.52 - row * 1.5 + noise(row + 19, i) * 0.17 + 0.015 * x * x }
      field.push(p)
      if (rows[row] && i >= 0 && i < width) rows[row].push(p)
    }
  }
  // Flip one cooling junction. Two of its cells lose a side and two gain one.
  Object.assign(rows[1][5], { x: -0.04, z: 0.37 })
  Object.assign(rows[3][5], { x: 0.04, z: -1.31 })
  Object.assign(rows[2][5], { x: -1.04, z: -0.44 })
  Object.assign(rows[2][6], { x: 1.04, z: -0.51 })
  return rows.flatMap((strip, row) => strip.map((centre, i) => {
    let rim = [{ x: -18, z: -12 }, { x: 18, z: -12 }, { x: 18, z: 12 }, { x: -18, z: 12 }]
    for (const p of field) if (p !== centre) rim = clip(rim, centre, p)
    // Ground-level pavement, low steps, a tall face, shattered entablature,
    // then a buried return. One flank always dives under the flow.
    const x = centre.x
    const end = Math.min(1, Math.max(0, (x + 9.4) / 5), Math.max(0, (10.8 - x) / 3))
    const crown = [1.12, 1.93, 3.86, 5.31, -0.52][row]
    const relief = [0.11, 0.36, 1.28, 1.52, 0.65][row] * noise(row + 8, i)
    const step = end * (crown + relief) - 1.7 * (1 - end)
    const height = step - BASALT_GRADE * centre.z
    return { centre, rim, height }
  }))
}

interface Junction extends Point {
  id: number
  code: number
  neighbours: Junction[]
  levels: number[]
  vertices: Map<number, number>
}
interface Edge {
  a: Junction
  b: Junction
  left: number
  right: number
}

/** Emit each cap once. Along a shared edge only the step above the lower
 * cap is exposed. At triple junctions split the tallest face at the third
 * height as well, so the visual mesh and Rapier have no T junctions. */
export function basaltColumns(lod: OutcropArchetype): THREE.BufferGeometry {
  const vertices: number[] = [], indices: number[] = [], tones: number[] = []
  const seams: number[] = []
  const corners = new Map<string, Junction>(), edges = new Map<string, Edge>()
  function vertex(x: number, y: number, z: number, lift: number, tone: number, stain = 0, code = -1) {
    vertices.push(x, y, z)
    tones.push(tone, lift, stain)
    if (code < 0) seams.push(0, 0)
    else seams.push(code & 1 ? 1 : -1, code & 2 ? 1 : -1)
    return vertices.length / 3 - 1
  }

  function corner(p: Point, height: number) {
    const key = p.x.toFixed(6) + '/' + p.z.toFixed(6)
    let c = corners.get(key)
    if (!c) {
      c = { ...p, id: corners.size, code: -1, neighbours: [], levels: [], vertices: new Map() }
      corners.set(key, c)
    }
    c.levels.push(height)
    return c
  }

  // Register all shared heights before deciding where the exposed joints run.
  const caps = coolingCells().map(({ centre, rim, height }) => {
    const ring = rim.map(p => corner(p, height))
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const key = Math.min(a.id, b.id) + '/' + Math.max(a.id, b.id)
      const edge = edges.get(key)
      if (edge) edge.right = height
      else {
        a.neighbours.push(b)
        b.neighbours.push(a)
        edges.set(key, { a, b, left: height, right: BASALT_BASE })
      }
    }
    return { centre, ring, height }
  })
  for (const p of corners.values()) {
    p.levels.sort((a, b) => a - b)
    // Four codes suffice for three neighbours. Across any face the two
    // codes interpolate, reaching full length only on its vertical arrises.
    p.code = 0
    while (p.neighbours.some(q => q.code === p.code)) p.code++
  }

  // Give the whole cap one rise. Preserve the order of neighbouring
  // steps even at maximum dip, then interpolate along each shared edge.
  const rise = new Map<number, number>([[BASALT_BASE, 0]])
  for (const { centre, ring, height } of [...caps].sort((a, b) => a.height - b.height)) {
    let offset = Math.max(0, height - 0.5) * (0.5 + 0.32 * Math.cos(centre.x * 0.69))
    for (const p of ring) for (const h of p.levels) {
      if (h < height) offset = Math.max(offset, rise.get(h)! - 0.75 * (height - h))
    }
    rise.set(height, offset)
  }
  function liftAt(p: Junction, h: number) {
    if (rise.has(h)) return rise.get(h)!
    let prev = BASALT_BASE
    for (const next of p.levels) {
      if (next > h) return lerp(rise.get(prev)!, rise.get(next)!, (h - prev) / (next - prev))
      prev = next
    }
    return rise.get(prev)!
  }

  function at(p: Junction, h: number, notch = 0, stain = 0) {
    const prev = p.vertices.get(h)
    if (prev !== undefined) return prev
    const root = h === BASALT_BASE
    const shift = root ? 0 : noise(p.id, 12) * 0.116
    const exposure = Math.max(0, Math.min(1, (h + p.z * BASALT_GRADE + 0.8) / 1.8))
    const tone = (0.31 + 0.56 * exposure) * (1 - 0.67 * notch)
    const i = vertex(p.x + notch * noise(p.id, 19) * 0.035, h + shift,
      p.z - notch * 0.048, liftAt(p, h), tone, stain, p.code)
    p.vertices.set(h, i)
    return i
  }

  for (const [id, cap] of caps.entries()) {
    const { centre, ring, height } = cap
    const outer = ring.map(p => at(p, height))
    const tone = 1 + noise(id, 73) * 0.15
    const cut = lod < 2 ? ring.map(p => {
      const t = 0.875 + noise(id, p.id) * 0.078
      const x = lerp(centre.x, p.x, t), z = lerp(centre.z, p.z, t)
      const chip = noise(p.id, 12) * 0.116 + 0.076 + noise(id, p.id + 19) * 0.056
      return vertex(x, height + chip, z, rise.get(height)!, tone)
    }) : outer
    if (lod === 3) {
      for (let i = 1; i + 1 < outer.length; i++) indices.push(outer[0], outer[i + 1], outer[i])
      continue
    }
    const centreIndex = vertex(centre.x, height + 0.082, centre.z, rise.get(height)!, tone)
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length
      if (cut !== outer) indices.push(outer[i], cut[i], outer[j], outer[j], cut[i], cut[j])
      indices.push(centreIndex, cut[j], cut[i])
    }
  }
  function chain(p: Junction, low: number, high: number) {
    const path = [{ index: at(p, low), h: low }]
    let from = low
    for (const h of p.levels) {
      if (h <= low || h > high) continue
      // Hide cross joints under the bed. Cut actual grooves at close range.
      const start = Math.max(from, -p.z * BASALT_GRADE - 0.18)
      if (lod < 2) {
        for (let i = Math.ceil(start / 1.72); i * 1.72 < h; i++) {
          const y = i * 1.72 + noise(p.id, i) * 0.078
          if (y < start + 0.24 || y > h - 0.24) continue
          if (lod === 0) path.push({ index: at(p, y - 0.053, 0, 1), h: y - 0.053 })
          path.push({ index: at(p, y, lod === 0 ? 1 : 0.38), h: y })
          if (lod === 0) path.push({ index: at(p, y + 0.046), h: y + 0.046 })
        }
      }
      path.push({ index: at(p, h), h })
      from = h
    }
    return path
  }

  const border = new Map<Junction, Junction>()
  for (const { a, b, left, right } of edges.values()) {
    if (right === BASALT_BASE) border.set(a, b)
    if (left === right) continue
    const low = Math.min(left, right), high = Math.max(left, right)
    const u = chain(left > right ? a : b, low, high)
    const v = chain(left > right ? b : a, low, high)
    let i = 0, j = 0
    while (i + 1 < u.length || j + 1 < v.length) {
      const start = u[i].index, end = v[j].index
      if (j + 1 === v.length || (i + 1 < u.length && u[i + 1].h <= v[j + 1].h)) {
        indices.push(start, u[++i].index, end)
      } else indices.push(start, v[++j].index, end)
    }
  }

  // Only the outside skirt reaches the underside, even on a concave front.
  const perimeter = [border.keys().next().value!]
  while (perimeter.length < border.size) perimeter.push(border.get(perimeter[perimeter.length - 1])!)
  const floor = perimeter.map(p => at(p, BASALT_BASE))
  const plan = perimeter.map(p => new THREE.Vector2(p.x, p.z))
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(plan, [])) {
    indices.push(floor[a], floor[b], floor[c])
  }

  // Two broken pieces of one shaft caught together at the downhill toe.
  for (const [id, d] of DRUMS.entries()) {
    const tilt = -Math.PI / 2 + Math.atan(BASALT_GRADE * Math.sin(d.yaw))
    const euler = new THREE.Euler(0, d.yaw, tilt, 'YXZ')
    function drumPoint(u: number, v: number, w: number, tone: number) {
      const p = new THREE.Vector3(u, v, w).applyEuler(euler)
      return vertex(d.x + p.x, p.y - BASALT_GRADE * d.z + 0.12, d.z + p.z, 0, tone)
    }
    const first = vertices.length / 3
    const rings = lod < 2 ? [-0.5, -0.43, 0.43, 0.5] : [-0.5, 0.5]
    for (const f of rings) {
      const base = vertices.length / 3
      for (let i = 0; i < 6; i++) {
        const a = i * Math.PI / 3
        const r = d.radius * (Math.abs(f) === 0.5 && lod < 2 ? 0.85 : 1)
        drumPoint(r * Math.cos(a), f * d.length + 0.22 * noise(id + 2, i), r * Math.sin(a), 0.78)
      }
      if (base === first) continue
      for (let i = 0; i < 6; i++) {
        const a = base + i, b = base + (i + 1) % 6
        indices.push(a - 6, a, b - 6, b - 6, a, b)
      }
    }
    const top = vertices.length / 3 - 6
    const bottomCap = drumPoint(0, -d.length / 2, 0, 0.91)
    const topCap = drumPoint(0, d.length / 2, 0, 0.91)
    for (let i = 0; i < 6; i++) {
      const j = (i + 1) % 6
      indices.push(bottomCap, first + i, first + j, topCap, top + j, top + i)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('cliffCavity', new THREE.Float32BufferAttribute(tones, 3))
  geometry.setAttribute('cliffDip', new THREE.InstancedBufferAttribute(new Float32Array(MAX_SITES * 2), 2))
  geometry.setAttribute('basaltSeam', new THREE.Float32BufferAttribute(seams, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}
