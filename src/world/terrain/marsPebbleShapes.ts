/**
 * The pebble shapes (issue 486, Phase 2): one welded icosphere carrying four targets on the same
 * vertices, so a single draw blends any stone between them per instance:
 *  - round: a wind-polished pebble, gently lumpy
 *  - block: an angular basalt block whose fracture planes meet in rounded edges
 *  - wedge: a ventifact, two wind-cut faces meeting in a keel
 *  - plate: a flat slab with a rounded rim
 * Every target has its own smooth vertex normals (docs/ART-STYLE.md: natural rocks are never flat
 * faceted). Local units: the base plane is y = 0, the crown about y = 1, the horizontal half size
 * about 1, and a skirt reaches below the base so a stone on a slope never shows its underside.
 */
import * as THREE from 'three/webgpu'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { PEBBLE_BASE_REACH } from './marsPebbleLayout'

/** How far the skirt reaches below the base plane, local units of height. */
export const PEBBLE_SKIRT = 0.5

type Plane = readonly [number, number, number, number]
const norm = (p: Plane): Plane => { const l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l, p[3]] }
const BLOCK: readonly Plane[] = ([
  [0.1, 1, -0.12, 0.74], [0.95, 0.2, 0.2, 0.78], [-0.9, 0.25, -0.25, 0.8], [0.2, 0.25, 0.95, 0.76],
  [-0.25, 0.2, -0.92, 0.8], [0.6, 0.55, -0.55, 0.84], [-0.55, 0.5, 0.6, 0.82],
] as Plane[]).map(norm)
const WEDGE: readonly Plane[] = ([
  [0, 0.75, 0.66, 0.5], [0, 0.75, -0.66, 0.52], [0.95, 0.15, 0, 0.86], [-0.95, 0.15, 0, 0.84],
] as Plane[]).map(norm)
const PLATE: readonly Plane[] = ([[0, 1, 0, 0.42], [0.9, 0.3, 0.3, 0.86], [-0.85, 0.3, -0.35, 0.9]] as Plane[]).map(norm)

/** Push a point inside the planes with a soft bevel of `bevel` either side of each face. */
function cut(x: number, y: number, z: number, planes: readonly Plane[], bevel: number): [number, number, number] {
  for (const [nx, ny, nz, d] of planes) {
    const over = x * nx + y * ny + z * nz - d
    if (over > -bevel) {
      const u = over + bevel
      const push = over > bevel ? over : (u * u) / (4 * bevel)
      x -= nx * push; y -= ny * push; z -= nz * push
    }
  }
  return [x, y, z]
}

/** Seat a raw shape on its base plane: crown to about 1, base reach to PEBBLE_BASE_REACH, skirt below. */
function seat(p: [number, number, number], top: number): [number, number, number] {
  let [x, y, z] = p
  if (y < 0) {
    y = Math.max(-PEBBLE_SKIRT, y * 0.6)
    x *= 1.06; z *= 1.06
  } else y /= top
  // Keep the base ring inside the reach the seating samples.
  const rr = Math.hypot(x, z), cap = y <= 0.05 ? PEBBLE_BASE_REACH : PEBBLE_BASE_REACH * 1.1
  if (rr > cap) { x *= cap / rr; z *= cap / rr }
  return [x, y, z]
}

/** A low-frequency lump on the unit sphere so no two faces of a shape are quite alike. */
const lump = (x: number, y: number, z: number, s: number): number =>
  0.07 * Math.sin(x * 2.9 + z * 1.7 + s) + 0.05 * Math.cos(y * 3.4 - x * 2.3 + s * 1.7) + 0.03 * Math.sin(x * 5.1 - y * 4.3 + z * 3.7)

export const PEBBLE_TARGETS = ['round', 'block', 'wedge', 'plate'] as const

/**
 * The pebble geometry at `detail` (0: 12 vertices and 20 triangles for the far draw, 1: 42 and 80
 * for the near one). `position` and `normal` carry the round target; `aBlockP`, `aBlockN`,
 * `aWedgeP`, `aWedgeN`, `aPlateP` and `aPlateN` the others.
 */
export function buildPebbleGeometry(detail: 0 | 1): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  raw.deleteAttribute('normal')
  const g = mergeVertices(raw, 1e-4)
  raw.dispose()
  const base = g.getAttribute('position') as THREE.BufferAttribute
  const count = base.count
  const shaped = (fn: (x: number, y: number, z: number) => [number, number, number]) => {
    const arr = new Float32Array(count * 3)
    let top = 0
    const pts: [number, number, number][] = []
    for (let i = 0; i < count; i++) {
      const p = fn(base.getX(i), base.getY(i), base.getZ(i))
      pts.push(p)
      if (p[1] > top) top = p[1]
    }
    for (let i = 0; i < count; i++) arr.set(seat(pts[i], Math.max(1e-3, top)), i * 3)
    return arr
  }
  const targets = {
    round: shaped((x, y, z) => { const m = 1 + lump(x, y, z, 0.4); return [x * m, y * m * 0.9, z * m] }),
    block: shaped((x, y, z) => { const m = 1 + lump(x, y, z, 1.9); return cut(x * m, y * m, z * m, BLOCK, 0.16) }),
    wedge: shaped((x, y, z) => { const m = 1 + 0.6 * lump(x, y, z, 3.1); return cut(x * m * 1.05, y * m, z * m, WEDGE, 0.12) }),
    plate: shaped((x, y, z) => { const m = 1 + 0.5 * lump(x, y, z, 4.6); return cut(x * m, y * m * 0.9, z * m, PLATE, 0.2) }),
  }
  const normalsFor = (positions: Float32Array) => {
    const tmp = new THREE.BufferGeometry()
    tmp.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    tmp.setIndex(g.getIndex())
    tmp.computeVertexNormals()
    const n = (tmp.getAttribute('normal') as THREE.BufferAttribute).array as Float32Array
    tmp.dispose()
    return n
  }
  // All eight vec3s of a vertex in one interleaved buffer: one vertex buffer for the shape.
  const parts = [
    targets.round, normalsFor(targets.round), targets.block, normalsFor(targets.block),
    targets.wedge, normalsFor(targets.wedge), targets.plate, normalsFor(targets.plate),
  ]
  const packed = new Float32Array(count * 24)
  for (let i = 0; i < count; i++) for (let t = 0; t < 8; t++) packed.set(parts[t].subarray(i * 3, i * 3 + 3), i * 24 + t * 3)
  const buffer = new THREE.InterleavedBuffer(packed, 24)
  const out = new THREE.BufferGeometry()
  out.setIndex(g.getIndex())
  const names = ['position', 'normal', 'aBlockP', 'aBlockN', 'aWedgeP', 'aWedgeN', 'aPlateP', 'aPlateN']
  names.forEach((name, t) => out.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, 3, t * 3)))
  g.dispose()
  return out
}

/** The blended local position of vertex `i` for weights (block, wedge, plate); round takes the rest. */
export function blendedVertex(g: THREE.BufferGeometry, i: number, wb: number, ww: number, wp: number, out: [number, number, number]): [number, number, number] {
  const wr = Math.max(0, 1 - wb - ww - wp)
  const R = g.getAttribute('position'), B = g.getAttribute('aBlockP'), W = g.getAttribute('aWedgeP'), P = g.getAttribute('aPlateP')
  out[0] = R.getX(i) * wr + B.getX(i) * wb + W.getX(i) * ww + P.getX(i) * wp
  out[1] = R.getY(i) * wr + B.getY(i) * wb + W.getY(i) * ww + P.getY(i) * wp
  out[2] = R.getZ(i) * wr + B.getZ(i) * wb + W.getZ(i) * ww + P.getZ(i) * wp
  return out
}
