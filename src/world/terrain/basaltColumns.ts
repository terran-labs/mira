import * as THREE from 'three/webgpu'
import { hash2, lerp } from './noise'
import type { OutcropArchetype } from './TerrainOutcroppings'

/** Units are column radii. Local +Z faces downhill. */
export const BASALT_BASE = -5
export const BASALT_GRADE = 0.65
export const MAX_SITES = 21
export const DRUMS = [
  { x: -3.48, z: 2.41, yaw: 0.38, length: 1.56, radius: 0.59 },
  { x: -1.32, z: 2.88, yaw: -0.43, length: 2.17, radius: 0.79 },
  { x: 2.35, z: 2.54, yaw: 0.84, length: 1.35, radius: 0.64 },
]

type Point = { x: number; z: number }
type Cell = { centre: Point; rim: Point[]; low: number; high: number; broken: boolean }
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

/** A ring of unextruded neighbours closes the outside cells. */
export function coolingCells(): Cell[] {
  const lattice: Point[][] = []
  for (let row = -1; row <= 3; row++) {
    const strip: Point[] = []
    for (let i = -2; i < 8; i++) {
      strip.push({
        x: (i - 2.5 + row / 2) * Math.sqrt(3) + noise(row, i) * 0.17,
        z: 1 - 1.5 * row + noise(row + 19, i) * 0.16,
      })
    }
    lattice.push(strip)
  }
  // Pinch the front between two cooling centres. The short diagonal of
  // this diamond flips, taking one side off each neighbouring hexagon.
  lattice[0][5] = { x: -0.05, z: 1.81 }
  lattice[2][4] = { x: 0.04, z: 0.17 }
  lattice[1][4] = { x: -1.03, z: 1.04 }
  lattice[1][5] = { x: 1.04, z: 0.96 }
  const field = lattice.flat()
  // Heights above the local bed for two cooling fronts. The highest step
  // changes sides, and the rear joint disappears into the hill at the low end.
  const fronts = [
    [[0.04, 0.42], [0.73, 1.32], [0.38, 2.2], [1.42, 0.84], [1.06, 0.46], [0.58, -0.18]],
    [[0.54, 2.55], [1.1, 4.12], [1.67, 5.05], [2.76, 2.57], [1.65, 1.08]],
    [[-0.42, 2.06], [0.26, 4.68], [1.06, 2.41], [0.14, -0.39]],
  ]
  return fronts.flatMap((heights, row) => heights.map(([low, high], i) => {
    const centre = lattice[row + 1][i + 2]
    let rim = [{ x: -10, z: -10 }, { x: 10, z: -10 }, { x: 10, z: 10 }, { x: -10, z: 10 }]
    for (const p of field) if (p !== centre) rim = clip(rim, centre, p)
    return { centre, rim, low, high, broken: row === 2 || (row === 1 && i === 2) }
  }))
}

export function basaltColumns(lod: OutcropArchetype): THREE.BufferGeometry {
  const vertices: number[] = [], indices: number[] = [], tones: number[] = []
  const point = new THREE.Vector3()
  const rotation = new THREE.Euler(0, 0, 0, 'YXZ')
  const cells = coolingCells()
  const samples = lod < 2 ? [0.032, 0.968] : [0]

  function column(cell: Cell, id: number, drum?: typeof DRUMS[number]) {
    const { centre, rim, low, high, broken } = cell
    const first = vertices.length / 3
    const count = rim.length * samples.length
    const bed = -BASALT_GRADE * centre.z
    const length = drum?.length ?? 0
    const value = 0.93 + noise(id, 71) * 0.14
    const tilt = drum ? -Math.PI / 2 + Math.atan(BASALT_GRADE * Math.sin(drum.yaw)) : 0
    rotation.set(0, drum?.yaw ?? 0, tilt, 'YXZ')
    function vertex(u: number, y: number, w: number, lift: number, tone: number, stain: number) {
      point.set(u, y, w).applyEuler(rotation)
      vertices.push(centre.x + point.x, point.y + bed + (drum ? 0.06 : 0), centre.z + point.z)
      // The second component is the vertical displacement per metre of dip.
      // Both the shader and Rapier read it, including at the fracture steps.
      tones.push(value * tone, lift, stain)
    }

    // A closed, shallow socket at each break. The exposed ledge leans
    // slightly on the shattered back row, but the long joint faces stay put.
    function ring(f: number, dy: number, scale: number, tone: number, stain = 0) {
      const base = vertices.length / 3
      for (let i = 0; i < rim.length; i++) {
        const a = rim[i], b = rim[(i + 1) % rim.length]
        for (const t of samples) {
          const u = lerp(a.x, b.x, t) - centre.x, w = lerp(a.z, b.z, t) - centre.z
          const cut = (u * noise(id, 34) + w * noise(id, 35)) * (broken ? 0.24 : 0.073)
          const chip = f === 1 && dy === 0 ? noise(id, i + 51) * 0.064 : 0
          const h = drum ? (f - 0.5) * length : lerp(-0.92, low, f)
          const y = f < 0 ? BASALT_BASE - bed : h + dy + cut
          const offset = broken ? Math.max(0, f - 0.69) * 0.45 * noise(id, 37) : 0
          vertex(u * (scale + chip) + offset, y, w * (scale + chip),
            f < 0 ? 0 : f * (high - low), tone, stain)
        }
      }
      if (base === first) return
      for (let i = 0; i < count; i++) {
        const a = base + i, b = base + (i + 1) % count
        indices.push(a - count, a, b - count, b - count, a, b)
      }
    }

    if (drum) {
      ring(0, 0, 0.87, 0.72)
      if (lod < 2) ring(0, 0.083, 1, 0.82)
    } else {
      ring(-1, 0, 1, 0.18)
      if (lod < 3) ring(0, 0, 1, 0.34)
      if (lod < 2) {
        for (const f of [0.4 + noise(id, 81) * 0.04, 0.71 + noise(id, 82) * 0.035]) {
          if (lod === 0) ring(f, -0.045, 1, 0.92, 1)
          ring(f, 0, lod === 0 ? 0.947 : 0.98, lod === 0 ? 0.25 : 0.81)
          ring(f, 0.045, 1, 0.96)
        }
      }
    }
    if (lod < 3) ring(1, -0.075, 1, 0.99)
    if (lod === 0) ring(1, -0.019, 0.976, 1)
    ring(1, 0, lod === 3 ? 1 : 0.885, 1)
    const top = vertices.length / 3 - count
    const centreIndex = vertices.length / 3
    vertex(0, drum ? -length / 2 : BASALT_BASE - bed, 0, 0, 0.45, 0)
    vertex(0, drum ? length / 2 : low, 0, high - low, 1, 0)
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % count
      indices.push(centreIndex, first + i, first + next, centreIndex + 1, top + next, top + i)
    }
  }

  cells.forEach((cell, i) => column(cell, i))
  DRUMS.forEach((drum, i) => {
    const rim = Array.from({ length: 6 }, (_, j) => ({
      x: drum.x + drum.radius * Math.cos(j * Math.PI / 3),
      z: drum.z + drum.radius * Math.sin(j * Math.PI / 3),
    }))
    column({ centre: drum, rim, low: 0, high: 0, broken: false }, cells.length + i, drum)
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('cliffCavity', new THREE.Float32BufferAttribute(tones, 3))
  geometry.setAttribute('cliffDip', new THREE.InstancedBufferAttribute(new Float32Array(MAX_SITES * 2), 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}
