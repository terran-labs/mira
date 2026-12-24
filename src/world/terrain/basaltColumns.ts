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
  // The short stump in the apron reaches past the three rows. Complete
  // its outside edge so the two oblique bisectors cannot meet in a spike.
  field.push({ x: -0.89, z: 3.25 }, { x: 0.81, z: 3.34 })
  // Heights above the local bed for two cooling fronts. The highest step
  // changes sides, and the rear joint disappears into the hill at the low end.
  const fronts = [
    [[-0.08, 1.14], [0.92, 2.38], [0.64, 3.82], [1.76, 1.13], [1.32, 1.85], [0.69, -0.21]],
    [[0.77, 3.28], [1.68, 5.48], [2.25, 7.29], [4.08, 3.87], [1.21, 1.74]],
    [[-0.38, 2.61], [0.65, 5.9], [2.19, 3.8], [0.17, -0.34]],
  ]
  function cell(centre: Point, low: number, high: number, broken: boolean) {
    let rim = [{ x: -10, z: -10 }, { x: 10, z: -10 }, { x: 10, z: 10 }, { x: -10, z: 10 }]
    for (const p of field) if (p !== centre) rim = clip(rim, centre, p)
    return { centre, rim, low, high, broken }
  }
  const cells = fronts.flatMap((heights, row) => heights.map(([low, high], i) =>
    cell(lattice[row + 1][i + 2], low, high, row === 2 || (row === 1 && i === 2))))
  cells.push(cell(lattice[0][5], 0.43, 1.18, false))
  return cells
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
    const value = 0.97 + noise(id, 71) * 0.19
    const tilt = drum ? -Math.PI / 2 + Math.atan(BASALT_GRADE * Math.sin(drum.yaw)) : 0
    rotation.set(0, drum?.yaw ?? 0, tilt, 'YXZ')
    function vertex(u: number, y: number, w: number, lift: number, tone: number, stain: number) {
      point.set(u, y, w).applyEuler(rotation)
      vertices.push(centre.x + point.x, point.y + bed + (drum ? 0.21 : 0), centre.z + point.z)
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
          // Follow the same chipped corner on both sides of its narrow bevel.
          // Keep the three rings of a joint registered, even on a short stump.
          const corner = t < 0.5 ? i : (i + 1) % rim.length
          const split = noise(id, corner + 41)
          const chip = Math.max(0, noise(id, corner + 51)) ** 2
          const cut = (u * noise(id, 34) + w * noise(id, 35)) * (broken ? 0.29 : 0.105)
            + f * (0.11 * split - chip * 0.15)
          const breakage = f === 1 ? 0.21 * chip : 0
          const socket = dy === 0 && f > 0 && f < 1 ? 0.019 * split : 0
          const r = scale - breakage + socket
          const h = drum ? (f - 0.5) * length : lerp(-0.92, low, f)
          // The shortest profile limits bevel thickness so a buried stub
          // cannot invert its last cross joint when the other profile rises.
          const thickness = drum ? 1 : Math.min(1, 0.92 + Math.min(low, high))
          const y = f < 0 ? BASALT_BASE - bed : h + dy * thickness + cut
          const offset = broken ? Math.max(0, f - 0.64) * 0.85 * noise(id, 37) : 0
          vertex(u * r + offset, y, w * r, f < 0 ? 0 : f * (high - low),
            tone * (1 + split * 0.097 - breakage * 0.8), stain)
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
        for (const f of [0.32 + noise(id, 81) * 0.14, 0.68 + noise(id, 82) * 0.115]) {
          const depth = 0.044 + noise(id, f < 0.5 ? 91 : 92) * 0.021
          if (lod === 0) ring(f, -depth, 1, 0.92, 1)
          ring(f, 0, lod === 0 ? 1 - depth : 0.97, lod === 0 ? 0.4 : 0.81)
          ring(f, depth, 1, 0.96)
        }
      }
    }
    if (lod < 3) ring(1, -0.086, 1, 0.99)
    if (lod === 0) ring(1, -0.022, 0.956, 1.18)
    ring(1, 0, lod === 3 ? 1 : 0.843, 1)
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
