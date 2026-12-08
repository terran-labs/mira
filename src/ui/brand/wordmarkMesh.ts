/**
 * The Mira wordmark path turned into geometry the GPU can draw: closed contours sorted into
 * filled shapes and holes by the even-odd rule, a wide band outward from the outline for the
 * plasma's glow, plus points spread along the outline by arc length for the plasma's
 * particles. The face itself is drawn from a distance field (wordmarkField.ts). Pure functions with no DOM, so the tests run
 * them directly.
 *
 * Units: one unit is the height of the wordmark box (226 path units), x to the right, y up,
 * the origin at the centre of the 962 by 226 box. The face covers exactly the box the SVG
 * wordmark covers.
 */
import { WORDMARK_HEIGHT, WORDMARK_PATH, WORDMARK_WIDTH } from './activeWordmark'

export type Point = [number, number]
export interface Contour {
  /** Points in wordmark units, without the closing repeat of the first point. */
  points: Point[]
  /** Signed area, positive when the points run anticlockwise (y up). */
  area: number
  /** How many other contours enclose this one. Even depths are filled, odd depths are holes. */
  depth: number
  /** Index of the innermost enclosing contour, or -1. */
  parent: number
}
export const ASPECT = WORDMARK_WIDTH / WORDMARK_HEIGHT

/** Parses absolute M, L, H, V and Z commands (all the traced path uses) into point loops. */
export function parsePath(d: string): Point[][] {
  const loops: Point[][] = []
  let current: Point[] = [], x = 0, y = 0
  const tokens = d.match(/[MLHVZmlhvz]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? []
  let command = 'M'
  const close = () => { if (current.length > 2) loops.push(current); current = [] }
  for (let i = 0; i < tokens.length;) {
    const token = tokens[i]
    if (/[A-Za-z]/.test(token)) { command = token.toUpperCase(); i++; if (command === 'Z') { close(); continue } if (command === 'M') close() }
    if (command === 'M' || command === 'L') { x = Number(tokens[i]); y = Number(tokens[i + 1]); i += 2; current.push([x, y]); if (command === 'M') command = 'L' }
    else if (command === 'H') { x = Number(tokens[i++]); current.push([x, y]) }
    else if (command === 'V') { y = Number(tokens[i++]); current.push([x, y]) }
    else i++
  }
  close()
  return loops
}

export function signedArea(points: Point[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) { const p = points[i], q = points[(i + 1) % points.length]; sum += p[0] * q[1] - q[0] * p[1] }
  return sum / 2
}

export function insidePolygon(point: Point, polygon: Point[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j]
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < (xj - xi) * (point[1] - yi) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Path loops in wordmark units, sorted into the even-odd nesting tree. */
export function wordmarkContours(d = WORDMARK_PATH): Contour[] {
  const loops = parsePath(d).map(loop => {
    // y down in path units to y up in wordmark units, centred on the box.
    const points = loop.map(([x, y]): Point => [(x - WORDMARK_WIDTH / 2) / WORDMARK_HEIGHT, (WORDMARK_HEIGHT / 2 - y) / WORDMARK_HEIGHT])
    // Drop a repeated last point, which would make a zero-length edge.
    const [a, b] = [points[0], points[points.length - 1]]
    const abx = a[0] - b[0], aby = a[1] - b[1]
    if (abx * abx + aby * aby < 1e-18) points.pop()
    return points
  })
  const contours: Contour[] = loops.map(points => ({ points, area: signedArea(points), depth: 0, parent: -1 }))
  for (let i = 0; i < contours.length; i++) {
    const contour = contours[i]
    const p0 = contour.points[0]
    // A vertex of one traced loop never lies on another, so one vertex settles nesting.
    let depth = 0, parent = -1, bestArea = Infinity
    for (let j = 0; j < contours.length; j++) {
      if (j === i) continue
      if (insidePolygon(p0, contours[j].points)) {
        depth++
        const absArea = Math.abs(contours[j].area)
        if (absArea < bestArea) { bestArea = absArea; parent = j }
      }
    }
    contour.depth = depth
    // The innermost encloser is the one with the smallest area.
    contour.parent = parent
  }
  return contours
}

/** The area the path fills under the even-odd rule. */
export function evenOddArea(contours: Contour[]): number {
  return contours.reduce((sum, c) => sum + Math.abs(c.area) * (c.depth % 2 === 0 ? 1 : -1), 0)
}

/** Unit vector pointing away from the filled side of each edge i (from point i to i + 1). */
function edgeNormals(contour: Contour): Point[] {
  // Anticlockwise loops have their inside on the left. For holes the filled side is outside.
  const sign = (contour.area > 0 ? 1 : -1) * (contour.depth % 2 === 0 ? 1 : -1)
  return contour.points.map((p, i) => {
    const q = contour.points[(i + 1) % contour.points.length], dx = q[0] - p[0], dy = q[1] - p[1], invLen = 1 / (Math.sqrt(dx * dx + dy * dy) || 1)
    return [sign * dy * invLen, -sign * dx * invLen]
  })
}

export interface GlowBand {
  /**
   * Interleaved per vertex: x, y on the outline; an outward offset x, y (unit length on
   * the band's outer rim, zero on the outline); the fraction of the way round its contour
   * (0 to 1); and that contour's length, in wordmark units.
   */
  vertices: Float32Array
  triangles: number
}
export const GLOW_FLOATS_PER_VERTEX = 6

/**
 * The plasma's body: a band running outward from the whole outline, one quad per edge and
 * a small fan at each corner, so its outer rim is the outline grown by the band width with
 * rounded corners (the width is the shader's). Where bands overlap, at concave corners and
 * between close letters, the renderer takes the brighter, so nothing doubles up.
 */
export function buildGlowBand(contours = wordmarkContours()): GlowBand {
  const out: number[] = []
  for (let ci = 0; ci < contours.length; ci++) {
    const contour = contours[ci]
    const normals = edgeNormals(contour), points = contour.points, count = points.length
    const along = new Float64Array(count)
    let length = 0
    for (let i = 0; i < count; i++) {
      along[i] = length
      const q = points[(i + 1) % count], edx = q[0] - points[i][0], edy = q[1] - points[i][1]
      length += Math.sqrt(edx * edx + edy * edy)
    }
    const invLen = 1 / length
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count, p = points[i], q = points[j], n = normals[i]
      const u0 = along[i] * invLen, u1 = j === 0 ? 1 : along[j] * invLen
      const px = p[0], py = p[1], qx = q[0], qy = q[1], nx = n[0], ny = n[1]
      out.push(
        px, py, 0, 0, u0, length,
        qx, qy, 0, 0, u1, length,
        qx, qy, nx, ny, u1, length,
        px, py, 0, 0, u0, length,
        qx, qy, nx, ny, u1, length,
        px, py, nx, ny, u0, length,
      )
      // The corner at q: a fan from this edge's normal round to the next one's, the short way.
      const m = normals[j], from = Math.atan2(ny, nx)
      let turn = Math.atan2(m[1], m[0]) - from
      while (turn > Math.PI) turn -= 2 * Math.PI
      while (turn < -Math.PI) turn += 2 * Math.PI
      const steps = Math.ceil(Math.abs(turn) / (Math.PI / 6))
      if (steps > 0) {
        const u1Mod = u1 % 1
        let prevCos = Math.cos(from), prevSin = Math.sin(from)
        for (let k = 0; k < steps; k++) {
          const b = from + turn * (k + 1) / steps
          const nextCos = Math.cos(b), nextSin = Math.sin(b)
          out.push(
            qx, qy, 0, 0, u1Mod, length,
            qx, qy, prevCos, prevSin, u1Mod, length,
            qx, qy, nextCos, nextSin, u1Mod, length,
          )
          prevCos = nextCos
          prevSin = nextSin
        }
      }
    }
  }
  const vertices = new Float32Array(out)
  return { vertices, triangles: vertices.length / GLOW_FLOATS_PER_VERTEX / 3 }
}

/** A small seeded generator (mulberry32), so a seed always gives the same particles. */
export function random(seed: number): () => number {
  let a = (Math.floor(seed * 9973) ^ 0x9e3779b9) >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

export interface OutlineSamples {
  /** Per particle: outline x, y, outward normal x, y. */
  points: Float32Array
  /** Per particle: four uniform random numbers. */
  seeds: Float32Array
  count: number
}
/**
 * Points spread evenly along the whole outline by arc length (stratified, so there are no
 * gaps), each with the unit normal pointing away from the filled side and four random
 * numbers for the shader.
 */
export function sampleOutline(count: number, seed = 1, contours = wordmarkContours()): OutlineSamples {
  const edges: { p: Point; q: Point; n: Point; start: number; length: number }[] = []
  let total = 0
  for (const contour of contours) {
    const normals = edgeNormals(contour)
    for (const [i, p] of contour.points.entries()) {
      const q = contour.points[(i + 1) % contour.points.length], edx = q[0] - p[0], edy = q[1] - p[1], length = Math.sqrt(edx * edx + edy * edy)
      edges.push({ p, q, n: normals[i], start: total, length }); total += length
    }
  }
  const rand = random(seed), points = new Float32Array(count * 4), seeds = new Float32Array(count * 4)
  let edge = 0
  // Visit the strata in a shuffled order so that any prefix of the buffer still covers the
  // whole outline: a smaller budget can draw only the first n particles.
  const order = new Int32Array(count)
  for (let i = 0; i < count; i++) order[i] = i
  for (let i = count - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); const tmp = order[i]; order[i] = order[j]; order[j] = tmp }
  const along = new Float64Array(count)
  const indices = new Int32Array(count)
  const scale = total / count
  for (let i = 0; i < count; i++) { along[i] = (order[i] + rand()) * scale; indices[i] = i }
  indices.sort((a, b) => along[a] - along[b])
  for (let idx = 0; idx < count; idx++) {
    const i = indices[idx], s = along[i]
    while (edge < edges.length - 1 && edges[edge].start + edges[edge].length < s) edge++
    const e = edges[edge], t = e.length > 0 ? Math.min(1, Math.max(0, (s - e.start) / e.length)) : 0
    const off = i * 4
    points[off] = e.p[0] + (e.q[0] - e.p[0]) * t
    points[off + 1] = e.p[1] + (e.q[1] - e.p[1]) * t
    points[off + 2] = e.n[0]
    points[off + 3] = e.n[1]
    seeds[off] = rand()
    seeds[off + 1] = rand()
    seeds[off + 2] = rand()
    seeds[off + 3] = rand()
  }
  return { points, seeds, count }
}
