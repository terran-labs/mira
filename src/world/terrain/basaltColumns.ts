import * as THREE from 'three/webgpu'
import { hash2, lerp } from './noise'
import type { HeightSampler } from './sampler'
import type { OutcropArchetype, TerrainOutcropping } from './TerrainOutcroppings'

export const MAX_SITES = 8
type Ground = (x: number, z: number) => number

export function siteGround(it: TerrainOutcropping, sampler: HeightSampler): Ground {
  const c = Math.cos(it.yaw), s = Math.sin(it.yaw)
  return (x, z) => (sampler.heightAt(it.x + c * x * it.sx + s * z * it.sz,
    it.z - s * x * it.sx + c * z * it.sz) - it.y) / it.sy
}

type Point = { x: number; z: number }
type Bounds = (rim: Point[]) => { low: number; high: number }
type Ring = { rim: Point[]; y: number; tone: number }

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

/** The ground consists of triangles split on x + z = constant. Bound the
 * whole footprint by its world rectangle. A plane can only reach an extreme
 * at a corner, a grid vertex or a grid edge crossing the rectangle. */
function footprint(it: TerrainOutcropping, sampler: HeightSampler): Bounds {
  const { cell, size } = sampler.data
  const c = Math.cos(it.yaw), s = Math.sin(it.yaw)
  return rim => {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (const p of rim) {
      const x = (it.x + c * p.x + s * p.z + size / 2) / cell
      const z = (it.z - s * p.x + c * p.z + size / 2) / cell
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      z0 = Math.min(z0, z)
      z1 = Math.max(z1, z)
    }
    let low = Infinity, high = -Infinity
    function sample(x: number, z: number) {
      const h = sampler.heightAt(cell * x - size / 2, cell * z - size / 2) - it.y
      low = Math.min(h, low)
      high = Math.max(h, high)
    }
    for (const x of [x0, x1]) {
      sample(x, z0)
      sample(x, z1)
      for (let d = Math.ceil(x + z0); d < x + z1; d++) sample(x, d - x)
      for (let j = Math.ceil(z0); j < z1; j++) sample(x, j)
    }
    for (const z of [z0, z1]) {
      for (let d = Math.ceil(z + x0); d < z + x1; d++) sample(d - z, z)
    }
    for (let i = Math.ceil(x0); i < x1; i++) {
      sample(i, z0)
      sample(i, z1)
      for (let j = Math.ceil(z0); j < z1; j++) sample(i, j)
    }
    return { low, high }
  }
}

export function buildBasaltSite(it: TerrainOutcropping, sampler: HeightSampler, lod: OutcropArchetype) {
  const seed = hash2(Math.floor(it.x * 128), Math.floor(it.z * 128), sampler.data.seed)
  return basaltColumns(lod, seed, siteGround(it, sampler), footprint(it, sampler))
}

/** Local +Z points downhill. Plan, roots and break heights stay the same at
 * every distance. The lower levels omit joint lips, cap chips and small falls. */
export function basaltColumns(lod: OutcropArchetype, seed: number, ground: Ground,
  bounds?: Bounds): THREE.BufferGeometry {
  const noise = (i: number, channel: number) => hash2(i, channel, seed) / 0x80000000 - 1
  const range: Bounds = bounds ?? (rim => {
    const h = rim.map(p => ground(p.x, p.z))
    return { low: Math.min(...h), high: Math.max(...h) }
  })
  const supports: { first: number; end: number; count: number; column: boolean }[] = []
  const vertices: number[] = [], indices: number[] = [], tones: number[] = [], normals: number[] = []
  function vertex(p: Point, y: number, tone: number, size: number, nx: number, ny: number, nz: number) {
    vertices.push(p.x, y, p.z)
    tones.push(tone, y - ground(p.x, p.z), size)
    const scale = 1 / Math.hypot(nx, ny, nz)
    normals.push(nx * scale, ny * scale, nz * scale)
    return vertices.length / 3 - 1
  }

  // Duplicate vertical edges for narrow, readable arrises. The normals lean
  // toward each corner without a lighting diagonal across a long quad.
  function prism(i: number, rings: Ring[], column: boolean) {
    const bottom = rings[0], cap = rings[rings.length - 1], count = bottom.rim.length
    const first = vertices.length / 3
    const size = column ? 0.9 : cap.y - bottom.y
    const tilt = column ? 0.13 : 0.045
    const heights = cap.rim.map((_, j) => cap.y + tilt * noise(i, j + 200))
    for (const p of bottom.rim) vertex(p, bottom.y, 0.5, size, 0, -1, 0)
    for (let j = 0; j < count; j++) vertex(cap.rim[j], heights[j], cap.tone, size, 0, 1, 0)
    for (let j = 1; j < count - 1; j++) {
      indices.push(first, first + j, first + j + 1)
      indices.push(first + count, first + count + j + 1, first + count + j)
    }
    for (let j = 0; j < count; j++) {
      const k = (j + 1) % count
      const a = bottom.rim[j], b = bottom.rim[k]
      const length = Math.hypot(b.z - a.z, b.x - a.x)
      const nx = (b.z - a.z) / length, nz = (a.x - b.x) / length
      for (let r = 1; r < rings.length; r++) {
        const lo = rings[r - 1], hi = rings[r]
        const dy = hi.y - lo.y
        const ny = ((lo.rim[j].x - hi.rim[j].x) * nx + (lo.rim[j].z - hi.rim[j].z) * nz) / dy
        const start = vertices.length / 3
        for (const ring of [lo, hi]) {
          for (const t of [j, k]) {
            const bevel = (j === t ? -1 : 1) * 0.18
            vertex(ring.rim[t], ring === cap ? heights[t] : ring.y, ring.tone, size,
              nx - nz * bevel, ny, nz + nx * bevel)
          }
        }
        indices.push(start, start + 2, start + 1, start + 1, start + 2, start + 3)
      }
    }
    supports.push({ first, end: vertices.length / 3, count, column })
  }

  // Find the exposed contour at a particular elevation. Intersect it at
  // several levels so the shafts follow the scarp even where its grade bends.
  function contour(x: number, y: number) {
    let back = -8, front = 2
    for (let n = 0; n < 10; n++) {
      const mid = (back + front) * 0.5
      if (ground(x, mid) > y) back = mid
      else front = mid
    }
    return (back + front) * 0.5
  }

  const lean = noise(405, 1) * 0.065
  const phase = noise(405, 2) * Math.PI
  const half = 8 + Math.floor(1.5 * (1 + noise(405, 3)))
  const cells: { x: number; z: number; row: number; id: number }[] = []
  for (let row = -2; row <= 3; row++) {
    for (let j = -half - 2; j <= half + 2; j++) {
      const id = (row + 2) * 32 + j + 14
      cells.push({ x: (j + 0.5 * (row & 1)) * 0.94 + noise(id, 51) * 0.16,
        z: row * 0.8 + noise(id, 52) * 0.16, row, id })
    }
  }
  for (const cell of cells) {
    const { x, z, id, row } = cell
    if (row < 0 || row > 1 || Math.abs(x) > half * 0.94) continue
    const taper = Math.min(1, (half * 0.94 - Math.abs(x)) / (x > 0 ? 3.2 : 4.3))
    if (taper < 0.06 || (row && noise(id, 32) > 0.48 + 0.25 * taper)) continue
    const base = ground(x, 0)
    const available = ground(x, -7) - base
    if (available < 3.5 || Math.abs(base) > 5) continue
    const fold = Math.sin(x * 0.51 + phase) + 0.46 * Math.sin(1.39 * x - phase)
    const height = Math.min(available, 14 + 2.4 * fold + noise(id, 35) * 1.8)
    const broken = noise(id, 54) < -0.61 ? 0.52 : 1
    const rise = height * (0.18 + 0.82 * taper) * (row ? 0.69 + 0.24 * noise(id, 53) : 1) * broken
    if (rise < 1.1) continue
    let rim: Point[] = [{ x: x - 1, z: z - 1 }, { x: x + 1, z: z - 1 },
      { x: x + 1, z: z + 1 }, { x: x - 1, z: z + 1 }]
    for (const other of cells) {
      if (cell !== other && Math.abs(x - other.x) < 1.9 && Math.abs(z - other.z) < 1.9)
        rim = clip(rim, cell, other)
    }
    const tone = 0.98 + noise(id, 61) * 0.14
    const exposure = (z + 0.76) * taper - 0.66 + 0.1 * fold
    function section(elevation: number, scale = 1, slip = 0, tint = 1): Ring {
      const cx = x + lean * elevation
      const cz = contour(cx, base + elevation) + exposure
      return { y: base + elevation, tone: tone * tint, rim: rim.map(p => ({
        x: cx + scale * (p.x - x) + slip, z: cz + scale * (p.z - z) + slip * 0.4,
      })) }
    }
    const root = section(Math.min(1.3, rise * 0.42))
    const cap = section(rise, 0.87, noise(id, 63) * 0.055)
    const rings = [root]
    const joints = rise > 9 ? 2 : rise > 3 ? 1 : 0
    for (let j = 1; j <= joints; j++) {
      const cut = rise * (j + 0.19 * noise(id, 64 + j)) / (joints + 1)
      const slip = 0.055 * noise(id, 68 + j)
      if (lod < 2) {
        rings.push(section(cut - 0.091, 1, -slip))
        rings.push(section(cut, 0.87, slip, 0.69))
        rings.push(section(cut + 0.046, 1, slip))
      } else if (lod === 2) rings.push(section(cut, 1, slip))
    }
    if (lod === 0) rings.push(section(rise - 0.23, 1, 0, 0.98))
    rings.push(cap)
    // Cover the swept plan including joint offsets. The lowest point is
    // shared by the entire base, even on a triangle boundary.
    root.y = Math.min(base, range(rings.flatMap(r => r.rim)).low) - 0.62
    if (cap.rim.every(p => ground(p.x, p.z) > cap.y + 0.14)) continue
    prism(id, rings, true)
  }

  // Fallen blocks stay rigid. Discard an uneven seat instead of stretching
  // the stone up a cliff. Their exposed height stays below the buggy axle.
  const falls = Array.from({ length: 5 }, (_, i) => ({
    x: noise(i, 21) * 6.4, z: 0.55 + noise(i, 22) * 1.1,
  }))
  function fragment(i: number, chip: boolean) {
    const source = falls[i % falls.length]
    const travel = (1 + noise(i, 20)) ** 2 * (chip ? 1 : 0.65)
    const x = source.x + noise(i, 19) * (0.68 + travel * 0.64), z = source.z + travel
    const angle = noise(i, 23) * 1.55
    const c = Math.cos(angle), s = Math.sin(angle)
    const rx = (chip ? 0.24 : 0.69) * (1 + 0.38 * noise(i, 24))
    const rz = (chip ? 0.15 : 0.39) * (1 + 0.34 * noise(i, 25))
    const count = chip ? 4 : 6
    const rim = Array.from({ length: count }, (_, j) => {
      const a = (j + 0.08 * noise(i + 45, j)) * Math.PI * 2 / count
      const u = Math.cos(a) * rx, v = Math.sin(a) * rz
      return { x: x + u * c - v * s, z: z + u * s + v * c }
    })
    const { low, high } = range(rim)
    if (high - low > (chip ? 0.103 : 0.26)) return
    const top = low + (chip ? 0.20 : 0.31) + noise(i, 28) * 0.04
    const rings: Ring[] = [{ y: low - 0.54, rim, tone: 0.6 }]
    if (!chip && lod === 0) rings.push({ y: top - 0.13, rim, tone: 0.89 })
    rings.push({ y: top, tone: 1, rim: rim.map(p => ({
      x: lerp(x, p.x, chip ? 0.36 : 0.75), z: lerp(z, p.z, chip ? 0.39 : 0.66),
    })) })
    prism(i, rings, false)
  }
  for (let i = 0; i < [16, 12, 7, 0][lod]; i++) fragment(i, false)
  for (let i = 0; i < [60, 28, 0, 0][lod]; i++) fragment(80 + i, true)

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('basaltStone', new THREE.Float32BufferAttribute(tones, 3))
  geometry.setIndex(indices)
  geometry.userData = { supports }
  return geometry
}
