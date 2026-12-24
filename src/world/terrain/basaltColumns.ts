import * as THREE from 'three/webgpu'
import { hash2, lerp } from './noise'
import type { HeightSampler } from './sampler'
import type { OutcropArchetype, TerrainOutcropping } from './TerrainOutcroppings'

/** Dimensions are in column radii. +Z runs downhill. */
export const BASALT_GRADE = 0.65
export const MAX_SITES = 10
type Point = { x: number; z: number }
type Ground = (x: number, z: number) => number
const flatSlope: Ground = (_, z) => -BASALT_GRADE * z
const fieldNoise = (seed: number) => (i: number, j: number) => hash2(i, j, seed) / 0x80000000 - 1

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
export function coolingCells(seed = 884, ground: Ground = flatSlope) {
  const noise = fieldNoise(seed)
  const n = noise(80, 0) > 0 ? 10 : 9
  const widths = [n, n + 1, n + 2, n + 1, n]
  const field: Point[] = []
  const rows = widths.map(() => [] as Point[])
  const bend = noise(91, 2) * 0.013
  const phase = noise(91, 3) * Math.PI
  for (let row = -1; row <= widths.length; row++) {
    const width = widths[row] ?? n + 1
    for (let i = -2; i < width + 2; i++) {
      const x = (i - (width - 1) / 2) * Math.sqrt(3) + noise(row, i) * 0.39
      const z = 2.44 - row * 1.49 + noise(row + 19, i) * 0.3 + bend * x * x + 0.41 * Math.sin(phase + x * 0.42)
      const p = { x, z }
      field.push(p)
      if (rows[row] && i >= 0 && i < width) rows[row].push(p)
    }
  }
  // Bring a pair of junctions together at a different fault on each flow.
  const k = 3 + Math.floor((noise(53, 6) + 1) * 1.8)
  const centre = rows[1][k]
  const x0 = centre.x, z0 = (centre.z + rows[3][k].z) * 0.5
  Object.assign(centre, { x: x0, z: z0 + 0.81 })
  Object.assign(rows[3][k], { x: x0, z: z0 - 0.81 })
  Object.assign(rows[2][k], { x: x0 - 1.02, z: z0 + 0.04 })
  Object.assign(rows[2][k + 1], { x: x0 + 1.02, z: z0 - 0.04 })
  return rows.flatMap((strip, row) => strip.map((centre, i) => {
    let rim = [{ x: -18, z: -12 }, { x: 18, z: -12 }, { x: 18, z: 12 }, { x: -18, z: 12 }]
    for (const p of field) if (p !== centre) rim = clip(rim, centre, p)
    const { x, z } = centre
    const end = Math.min(i, strip.length - 1 - i)
    const buried = row === 4 || end === 0
    const low = Math.min(ground(x, z), ...rim.map(p => ground(p.x, p.z)))
    const front = row === 0
    const strength = 0.72 + 0.22 * Math.cos(x * 0.54 + phase) + 0.21 * noise(row + 10, i)
    const bench = row === 1 ? 1.3 : row === 2 ? 3.4 : 4.9
    const rise = bench * strength * Math.min(1, (end - 0.6) / 2.1)
    const bed = Math.min(-z * BASALT_GRADE + 0.7, ground(x, z))
    const height = buried ? low - 0.62 + 0.08 * noise(row, i)
      : front ? Math.min(bed + 0.33, low + 0.92) + 0.22 * noise(12, i)
      : bed + rise + 0.32 * noise(16 + row, i)
    return { centre, rim, height, buried, front }
  }))
}

export function siteGround(it: TerrainOutcropping, sampler: HeightSampler): Ground {
  const c = Math.cos(it.yaw), s = Math.sin(it.yaw)
  return (x, z) => (sampler.heightAt(it.x + c * x * it.sx + s * z * it.sz,
    it.z - s * x * it.sx + c * z * it.sz) - it.y) / it.sy
}

export function buildBasaltSite(it: TerrainOutcropping, sampler: HeightSampler, lod: OutcropArchetype) {
  const seed = hash2(Math.floor(it.x * 128), Math.floor(it.z * 128), sampler.data.seed)
  return basaltColumns(lod, seed, siteGround(it, sampler), it.sy)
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
export function basaltColumns(lod: OutcropArchetype, seed = 884, ground: Ground = flatSlope, sy = 1): THREE.BufferGeometry {
  const noise = fieldNoise(seed)
  const cells = coolingCells(seed, ground)
  const floorY = Math.min(-8, ...cells.flatMap(c => [c.height - 2, ...c.rim.map(p => ground(p.x, p.z) - 2)]))
  const lean = noise(20, 51) * 0.086
  const supports: { first: number; end: number }[] = []
  const vertices: number[] = [], indices: number[] = [], tones: number[] = []
  const seams: number[] = []
  const corners = new Map<string, Junction>(), edges = new Map<string, Edge>()
  function vertex(x: number, y: number, z: number, tone: number, code = -1, rubble = 0) {
    vertices.push(x, y, z)
    tones.push(tone, (y - ground(x, z)) * sy, rubble)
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
  const caps = cells.map(({ centre, rim, height, buried }) => {
    const ring = rim.map(p => corner(p, height))
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const key = Math.min(a.id, b.id) + '/' + Math.max(a.id, b.id)
      const edge = edges.get(key)
      if (edge) edge.right = height
      else {
        a.neighbours.push(b)
        b.neighbours.push(a)
        edges.set(key, { a, b, left: height, right: floorY })
      }
    }
    return { centre, ring, height, buried }
  })
  for (const p of corners.values()) {
    p.levels.sort((a, b) => a - b)
    // Four codes suffice for three neighbours. Across any face the two
    // codes interpolate, reaching full length only on its vertical arrises.
    p.code = 0
    while (p.neighbours.some(q => q.code === p.code)) p.code++
  }

  // Every cap sharing this arris has the same small displacement. This
  // tilts the tops without swapping the low and high ends of a joint.
  const shift = (p: Junction) => 0.115 * noise(p.id, 12)
  const leanX = (x: number, y: number, z: number) => x + Math.max(0, y + z * BASALT_GRADE) * lean
  function at(p: Junction, h: number, notch = 0) {
    const prev = p.vertices.get(h)
    if (prev !== undefined) return prev
    const y = h === floorY ? h : h + shift(p)
    const x = leanX(p.x, y, p.z) + notch * noise(p.id, 19) * 0.015
    const i = vertex(x, y, p.z - notch * 0.018, 0.94 - 0.38 * notch, p.code)
    p.vertices.set(h, i)
    return i
  }

  // Split the shading normal at the lip. Keep identical cap colours and
  // slope normals at distance, even where there is no inner erosion ring.
  for (const [id, { centre, ring, height, buried }] of caps.entries()) {
    const tone = 0.91 + noise(id, 73) * 0.13
    const outer = ring.map(p => {
      const y = height + shift(p)
      return vertex(leanX(p.x, y, p.z), y, p.z, tone)
    })
    const cut = lod < 2 && !buried ? ring.map(p => {
      const t = 0.81 + noise(id, p.id) * 0.09
      const x = lerp(centre.x, p.x, t), z = lerp(centre.z, p.z, t)
      const y = height + shift(p) * t + 0.035 + noise(id, p.id + 19) * 0.045
      return vertex(leanX(x, y, z), y, z, tone)
    }) : outer
    if (lod === 3) {
      for (let i = 1; i + 1 < outer.length; i++) indices.push(outer[0], outer[i + 1], outer[i])
      continue
    }
    const y = height + 0.132 * noise(id, 41)
    const centreIndex = vertex(leanX(centre.x, y, centre.z), y, centre.z, tone)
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
      const start = Math.max(from, ground(p.x, p.z))
      if (lod < 2 && h - start > 1.7) {
        const y = lerp(start, h, 0.54 + noise(p.id, 30) * 0.18)
        if (lod === 0) path.push({ index: at(p, y - 0.047), h: y - 0.047 })
        path.push({ index: at(p, y, lod === 0 ? 1 : 0.38), h: y })
        if (lod === 0) path.push({ index: at(p, y + 0.044), h: y + 0.044 })
      }
      path.push({ index: at(p, h), h })
      from = h
    }
    return path
  }

  const border = new Map<Junction, Junction>()
  for (const { a, b, left, right } of edges.values()) {
    if (right === floorY) border.set(a, b)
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
  const floor = perimeter.map(p => at(p, floorY))
  const plan = perimeter.map(p => new THREE.Vector2(p.x, p.z))
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(plan, [])) {
    indices.push(floor[a], floor[b], floor[c])
  }

  // The exposed halves of fallen drums form a low convex apron. Drape
  // every rim below the actual bed. There is no vertical lip at the toe
  // or exposed underside for a wheel to hook under.
  const wallEnd = vertices.length / 3
  const front = cells.filter(c => c.front && !c.buried)
  function fragment(i: number, chip: boolean) {
    const source = front[i % front.length].centre
    const x = source.x + noise(i, 21) * (chip ? 1.1 : 0.38)
    const z = source.z + (chip ? 1.96 + noise(i, 22) * 1.35 : 1.19 + noise(i, 22) * 0.46)
    const a = noise(i, 23) * 1.19
    const rx = (chip ? 0.24 : 0.94) * (1 + 0.39 * noise(i, 24))
    const rz = (chip ? 0.14 : 0.52) * (1 + 0.42 * noise(i, 25))
    const top = (chip ? 0.14 : 0.36) * (1 + 0.32 * noise(i, 28))
    const count = chip ? 4 : 6
    const first = vertices.length / 3
    const rim: Point[] = []
    let min = ground(x, z)
    for (let j = 0; j < count; j++) {
      const angle = (j + 0.11 * noise(i + 45, j)) * Math.PI * 2 / count
      const u = Math.cos(angle) * rx, v = Math.sin(angle) * rz
      const px = x + u * Math.cos(a) - v * Math.sin(a), pz = z + u * Math.sin(a) + v * Math.cos(a)
      const bed = ground(px, pz)
      min = Math.min(min, bed)
      rim.push({ x: px, z: pz })
      vertex(px, bed - 0.16 / sy, pz, 0.54, -1, 1)
    }
    const detailed = !chip && lod < 2
    if (detailed) {
      for (const p of rim) {
        const px = lerp(x, p.x, 0.66), pz = lerp(z, p.z, 0.56)
        vertex(px, ground(px, pz) + top * 0.68 / sy, pz, 0.78, -1, 1)
      }
    }
    const crown = vertex(x, ground(x, z) + top / sy, z, 0.96, -1, 1)
    const bottom = vertex(x, min - 0.55 / sy, z, 0.42, -1, 1)
    for (let j = 0; j < count; j++) {
      const a = first + j, b = first + (j + 1) % count
      indices.push(bottom, a, b)
      if (detailed) indices.push(a, a + count, b, b, a + count, b + count, crown, b + count, a + count)
      else indices.push(crown, b, a)
    }
    supports.push({ first, end: bottom + 1 })
  }
  for (let i = 0; i < front.length; i++) fragment(i, false)
  const chips = [68, 38, 19, 5][lod]
  for (let i = 0; i < chips; i++) fragment(80 + i, true)

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('basaltStone', new THREE.Float32BufferAttribute(tones, 3))
  geometry.setAttribute('basaltSeam', new THREE.Float32BufferAttribute(seams, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  geometry.userData = { wallEnd, supports, floorY }
  return geometry
}
