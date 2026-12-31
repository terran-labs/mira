import { type GuardEdge } from './routeJoins'
import type { RoadObstacle } from './roadRibbon'

type Point = GuardEdge['from']

interface Node {
  readonly position: Point
  readonly links: Link[]
}

interface Link {
  readonly a: Node
  readonly b: Node
  readonly edge: GuardEdge
}

export interface GuardChain {
  readonly points: Point[]
  readonly edges: GuardEdge[]
}

/** Flush drivable deck gusset filling the concave pocket beneath a filleted guardrail curve (#1696). */
export interface GuardGusset {
  /** Upward-wound (+Y normal) deck top triangles filling the concave fillet pocket. */
  readonly triangles: readonly (readonly [Point, Point, Point])[]
  /** Outer fillet curve points matching the smoothed guardrail chain, in chain order. */
  readonly outerEdge: readonly Point[]
  /** Outward (drop-side) unit XZ normal for each outerEdge segment (`outerEdge.length - 1`). */
  readonly outerNormals: readonly (readonly [number, number])[]
  /** Slab thickness matching the adjoining deck/road. */
  readonly thickness: number
  /** Whether to carry a glowing outer rim accent along the fillet fascia. */
  readonly glow: boolean
}

export interface GuardFilletOptions {
  /** Number of cubic Bezier segments per filleted concave corner (e.g. 8 at LOD0/1, 5 at LOD2, 3 at LOD3). */
  readonly segments?: number
  /** Solid obstacles (domes, spires, shards, rooms, arches) that fillet gussets must keep clear of. */
  readonly obstacles?: readonly RoadObstacle[]
  /** Spatial query returning true if an existing drivable surface covers `(x, y, z)`. */
  readonly coversRoad?: (x: number, y: number, z: number) => boolean
  /** Nominal deck/road slab thickness for gusset underside and beveled fascia. */
  readonly thickness?: number
}

export interface FilletedGuardChain {
  readonly chain: GuardChain
  readonly gussets: readonly GuardGusset[]
}

/** Weld shared plan intersections. Different elevations can have identical plan coordinates. */
export function guardChains(edges: readonly GuardEdge[]): GuardChain[] {
  const nodes = new Map<string, Node[]>()
  const tolerance = 0.002
  const key = (x: number, z: number) => `${x},${z}`
  function nodeAt(p: Point): Node {
    const x = Math.floor(p[0] / tolerance), z = Math.floor(p[2] / tolerance)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const node of nodes.get(key(x + dx, z + dz)) ?? []) {
          const q = node.position
          if (Math.abs(p[1] - q[1]) <= 0.04 && Math.hypot(p[0] - q[0], p[2] - q[2]) <= tolerance) return node
        }
      }
    }
    const node: Node = { position: p, links: [] }
    const bucket = nodes.get(key(x, z))
    if (bucket) bucket.push(node)
    else nodes.set(key(x, z), [node])
    return node
  }

  const links = new Set<Link>()
  for (const edge of edges) {
    const a = nodeAt(edge.from), b = nodeAt(edge.to)
    if (a === b || a.links.some(link => link.a === b || link.b === b)) continue
    const link: Link = { a, b, edge }
    links.add(link)
    a.links.push(link)
    b.links.push(link)
  }
  const chains: GuardChain[] = []
  function walk(start: Node, initial: Link): void {
    const points = [start.position]
    const edges: GuardEdge[] = []
    let node = start
    let link: Link | undefined = initial
    while (link && links.delete(link)) {
      edges.push(link.edge)
      node = link.a === node ? link.b : link.a
      points.push(node.position)
      link = node.links.length === 2 ? node.links.find(next => links.has(next)) : undefined
    }
    chains.push({ points, edges })
  }
  for (const bucket of nodes.values()) {
    for (const node of bucket) {
      if (node.links.length === 2) continue
      for (const link of node.links) if (links.has(link)) walk(node, link)
    }
  }
  for (const link of links) walk(link.a, link)
  return chains
}

const EPS = 1e-6

function lerpPoint(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function segLenXZ(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[2] - a[2])
}

/** Twice the signed upward area in XZ matching MeshCollector (+Y normal when > 0). */
function upwardArea2(a: Point, b: Point, c: Point): number {
  return (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
}

function polySignedAreaXZ(poly: readonly Point[]): number {
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]
    sum += a[0] * b[2] - b[0] * a[2]
  }
  return sum * 0.5
}

function segmentsProperlyIntersectXZ(a: Point, b: Point, c: Point, d: Point): boolean {
  const cross = (p: Point, q: Point, r: Point) => (q[0] - p[0]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[0] - p[0])
  const d1 = cross(a, b, c), d2 = cross(a, b, d)
  const d3 = cross(c, d, a), d4 = cross(c, d, b)
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
    ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))
}

function isSimplePolygonXZ(poly: readonly Point[]): boolean {
  const n = poly.length
  if (n < 3) return false
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n]
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      if (segmentsProperlyIntersectXZ(a, b, poly[j], poly[(j + 1) % n])) return false
    }
  }
  return true
}

function pointInTriXZ(p: Point, a: Point, b: Point, c: Point): boolean {
  const s1 = upwardArea2(a, b, p)
  const s2 = upwardArea2(b, c, p)
  const s3 = upwardArea2(c, a, p)
  return s1 >= -EPS && s2 >= -EPS && s3 >= -EPS
}

/** Robust 2D ear-clipping triangulation returning strictly upward-wound (+Y) triangles. */
function earClipUpward(polygon: readonly Point[]): [Point, Point, Point][] | null {
  // Deduplicate tiny adjacent points.
  const clean: Point[] = []
  for (const p of polygon) {
    const last = clean[clean.length - 1]
    if (!last || segLenXZ(last, p) > 1e-4) clean.push(p)
  }
  while (clean.length > 1 && segLenXZ(clean[0], clean[clean.length - 1]) <= 1e-4) clean.pop()
  if (clean.length < 3) return null

  // Orient polygon so positive upwardArea2(prev, curr, next) indicates a convex ear.
  // Note: upwardArea2(a, b, c) = (b.z - a.z)(c.x - a.x) - (b.x - a.x)(c.z - a.z) = -((b.x - a.x)(c.z - a.z) - (b.z - a.z)(c.x - a.x)).
  // So positive polySignedAreaXZ means CW in upwardArea2; reverse to make upwardArea2 positive on convex ears.
  const area = polySignedAreaXZ(clean)
  if (Math.abs(area) < 1e-4) return null
  const verts = area > 0 ? clean.slice().reverse() : clean.slice()
  if (!isSimplePolygonXZ(verts)) return null

  const triangles: [Point, Point, Point][] = []
  let guard = verts.length * verts.length + 16
  while (verts.length > 3 && guard-- > 0) {
    let clipped = false
    const n = verts.length
    for (let i = 0; i < n; i++) {
      const a = verts[(i + n - 1) % n], b = verts[i], c = verts[(i + 1) % n]
      const earArea = upwardArea2(a, b, c)
      if (earArea <= 1e-6) continue
      let containsOther = false
      for (let j = 0; j < n; j++) {
        if (j === (i + n - 1) % n || j === i || j === (i + 1) % n) continue
        if (pointInTriXZ(verts[j], a, b, c)) {
          containsOther = true
          break
        }
      }
      if (containsOther) continue
      triangles.push([a, b, c])
      verts.splice(i, 1)
      clipped = true
      break
    }
    if (!clipped) return null
  }
  if (verts.length === 3) {
    const [a, b, c] = verts
    const finalArea = upwardArea2(a, b, c)
    if (finalArea > 1e-6) triangles.push([a, b, c])
    else if (finalArea < -1e-6) triangles.push([a, c, b])
  }
  return triangles.length > 0 ? triangles : null
}

function segmentMidClearOfObstacles(a: Point, b: Point, obstacles: readonly RoadObstacle[]): boolean {
  for (const obs of obstacles) {
    const dx = b[0] - a[0], dz = b[2] - a[2]
    const l2 = dx * dx + dz * dz
    const t = l2 > EPS ? Math.max(0, Math.min(1, ((obs.x - a[0]) * dx + (obs.z - a[2]) * dz) / l2)) : 0
    const dist = Math.hypot(a[0] + t * dx - obs.x, a[2] + t * dz - obs.z)
    if (dist < obs.r + 0.55) return false
  }
  return true
}

interface CornerPlan {
  readonly cornerIdx: number
  readonly startS: number
  readonly endS: number
  readonly curve: Point[]
  readonly gusset: GuardGusset
  readonly edgeIn: GuardEdge
  readonly edgeOut: GuardEdge
}

/**
 * Smooth concave (re-entrant) junction corners on a welded `GuardChain` into tangent-continuous
 * cubic Bezier curves with flush drivable deck gussets (#1696).
 *
 * Only fillets concave corners where the rail turns outward toward the drop (e.g. a road meeting
 * a circular pad or another road). Convex outer deck polygons and sharp vertical grade jumps are
 * left untouched. Preserves exact 1-to-1 owner transitions across each filleted junction.
 */
export function filletGuardChain(chain: GuardChain, options: GuardFilletOptions = {}): FilletedGuardChain {
  const { points: rawPts, edges: rawEdges } = chain
  const closed = rawPts.length > 2 && rawPts[0] === rawPts[rawPts.length - 1]
  const nVerts = closed ? rawPts.length - 1 : rawPts.length
  const nSegs = rawEdges.length
  if (nSegs < 2 || nVerts < 3) return { chain, gussets: [] }

  const segments = Math.max(3, Math.round(options.segments ?? 8))
  const obstacles = options.obstacles ?? []
  const coversRoad = options.coversRoad
  const thickness = options.thickness ?? 1.05

  // Precompute cumulative arc lengths along the chain (s[0] = 0, s[nSegs] = totalLength).
  const segLen = new Array<number>(nSegs)
  const segDir: [number, number][] = new Array(nSegs)
  const cumS = new Array<number>(nSegs + 1).fill(0)
  for (let i = 0; i < nSegs; i++) {
    const a = rawPts[i], b = rawPts[i + 1]
    const dx = b[0] - a[0], dz = b[2] - a[2]
    const len = Math.hypot(dx, dz)
    segLen[i] = len
    segDir[i] = len > EPS ? [dx / len, dz / len] : [1, 0]
    cumS[i + 1] = cumS[i] + len
  }
  const totalLen = cumS[nSegs]
  if (totalLen < 2.0) return { chain, gussets: [] }

  // Sample exact position and unit XZ tangent at arc-length distance `s` in [0, totalLen].
  const wrapS = (s: number) => closed ? ((s % totalLen) + totalLen) % totalLen : Math.max(0, Math.min(totalLen, s))
  const sampleAt = (rawS: number): { point: Point; dir: [number, number]; segIdx: number } => {
    const s = wrapS(rawS)
    let lo = 0, hi = nSegs - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (cumS[mid + 1] < s) lo = mid + 1
      else hi = mid
    }
    const len = segLen[lo]
    const t = len > EPS ? Math.max(0, Math.min(1, (s - cumS[lo]) / len)) : 0
    return { point: lerpPoint(rawPts[lo], rawPts[lo + 1], t), dir: segDir[lo], segIdx: lo }
  }

  // Step 1: Identify all concave junction corner vertices along the chain.
  const concaveCorners: Array<{
    idx: number
    s: number
    angle: number
    prevSeg: number
    nextSeg: number
  }> = []

  const firstCorner = closed ? 0 : 1
  const lastCorner = closed ? nVerts - 1 : nVerts - 2
  for (let i = firstCorner; i <= lastCorner; i++) {
    const prevSeg = i === 0 ? nSegs - 1 : i - 1
    const nextSeg = i
    if (segLen[prevSeg] < 0.02 || segLen[nextSeg] < 0.02) continue
    const [dinX, dinZ] = segDir[prevSeg]
    const [doutX, doutZ] = segDir[nextSeg]
    const dot = Math.max(-1, Math.min(1, dinX * doutX + dinZ * doutZ))
    const angle = Math.acos(dot)
    // Only fillet clear junction corners (12 deg .. 155 deg).
    if (angle < (12 * Math.PI) / 180 || angle > (155 * Math.PI) / 180) continue

    // Concavity test: bisector into the bend wedge `m = (-d_in) + (+d_out)` must align with
    // the drop-side outward normal `n_out = edgeIn.outward + edgeOut.outward`.
    const mx = -dinX + doutX, mz = -dinZ + doutZ
    const mLen = Math.hypot(mx, mz)
    if (mLen < EPS) continue
    const eIn = rawEdges[prevSeg], eOut = rawEdges[nextSeg]
    const nx = eIn.outward[0] + eOut.outward[0], nz = eIn.outward[1] + eOut.outward[1]
    if (mx * nx + mz * nz <= 0.15 * mLen) continue

    // Require roughly level grade across the corner so we never bridge a vertical step.
    const a = rawPts[prevSeg], p = rawPts[i], b = rawPts[nextSeg + 1]
    const gradeIn = Math.abs(p[1] - a[1]) / Math.max(0.25, segLen[prevSeg])
    const gradeOut = Math.abs(b[1] - p[1]) / Math.max(0.25, segLen[nextSeg])
    if (gradeIn > 0.18 || gradeOut > 0.18) continue

    concaveCorners.push({ idx: i, s: cumS[i], angle, prevSeg, nextSeg })
  }

  if (!concaveCorners.length) return { chain, gussets: [] }

  // Cluster closely spaced concave vertices (within 3.8 m arc length, e.g. where a flared road
  // shoulder meets a circular deck rim across two adjacent short chords) into one unified corner
  // so adjacent micro-kinks never starve each other's fillet sweep into a scalloped double-notch.
  const clustered: typeof concaveCorners = []
  for (const c of concaveCorners) {
    const prev = clustered[clustered.length - 1]
    if (prev && c.s - prev.s < 3.8) {
      if (c.angle > prev.angle) clustered[clustered.length - 1] = c
    } else {
      clustered.push(c)
    }
  }
  if (closed && clustered.length > 1) {
    const first = clustered[0], last = clustered[clustered.length - 1]
    if (totalLen - last.s + first.s < 3.8) {
      if (last.angle > first.angle) clustered[0] = last
      clustered.pop()
    }
  }
  const activeCorners = clustered

  // Walk along the chain in direction `step` (-1 backward, +1 forward) from corner `i` to find
  // the maximum clean walk distance before hitting a steep grade, sharp kink, excessive arc sweep,
  // or chain boundary.
  const maxCleanWalk = (cornerIdx: number, step: -1 | 1, maxReach: number): number => {
    const cornerY = rawPts[cornerIdx][1]
    let walked = 0
    let accumTurn = 0
    let curSeg = step < 0 ? (cornerIdx === 0 ? nSegs - 1 : cornerIdx - 1) : cornerIdx
    let prevDir = segDir[curSeg]
    const maxSegs = Math.min(nSegs - 1, 14)

    for (let k = 0; k < maxSegs && walked < maxReach; k++) {
      const a = rawPts[curSeg], b = rawPts[curSeg + 1]
      const len = segLen[curSeg]
      if (len < EPS) break
      const dy = Math.abs(b[1] - a[1])
      if (dy / len > 0.16) break
      const farPt = step < 0 ? a : b
      if (Math.abs(farPt[1] - cornerY) > 0.45) break

      if (k > 0) {
        const curDir = segDir[curSeg]
        const dot = Math.max(-1, Math.min(1, prevDir[0] * curDir[0] + prevDir[1] * curDir[1]))
        const turn = Math.acos(dot)
        // Stop before another sharp kink or wrapping more than 44 degrees around a small circle.
        if (turn > (26 * Math.PI) / 180 || accumTurn + turn > (44 * Math.PI) / 180) break
        accumTurn += turn
        prevDir = curDir
      }

      walked = Math.min(maxReach, walked + len)
      if (!closed) {
        if (step < 0 && curSeg === 0) break
        if (step > 0 && curSeg === nSegs - 1) break
      }
      curSeg = step < 0 ? (curSeg === 0 ? nSegs - 1 : curSeg - 1) : (curSeg + 1) % nSegs
    }
    return walked
  }

  // Extract the replaced original polyline Q from arc-length `startS` to `endS` (forward along chain).
  const sliceOriginal = (startS: number, endS: number): Point[] => {
    const start = sampleAt(startS), end = sampleAt(endS)
    const span = closed ? ((endS - startS) % totalLen + totalLen) % totalLen : endS - startS
    const pts: Point[] = [start.point]
    let seg = start.segIdx
    let acc = segLen[seg] - (wrapS(startS) - cumS[seg])
    let safety = nSegs + 2
    while (acc < span - 1e-4 && safety-- > 0) {
      const nextVert = (seg + 1) % (closed ? nVerts : nVerts + 1)
      const v = rawPts[nextVert]
      if (segLenXZ(pts[pts.length - 1], v) > 1e-4) pts.push(v)
      seg = (seg + 1) % nSegs
      acc += segLen[seg]
    }
    if (segLenXZ(pts[pts.length - 1], end.point) > 1e-4) pts.push(end.point)
    return pts
  }

  // Step 2: Plan each concave corner fillet with neighbor-distance clamping and clearance retries.
  const plans: CornerPlan[] = []
  for (let cIdx = 0; cIdx < activeCorners.length; cIdx++) {
    const c = activeCorners[cIdx]
    // Bound by half the arc distance to neighboring concave corners so fillets never collide.
    let distPrev = closed ? totalLen * 0.45 : c.s - 0.25
    let distNext = closed ? totalLen * 0.45 : totalLen - c.s - 0.25
    if (activeCorners.length > 1) {
      const prevC = activeCorners[(cIdx + activeCorners.length - 1) % activeCorners.length]
      const nextC = activeCorners[(cIdx + 1) % activeCorners.length]
      const gapPrev = closed ? ((c.s - prevC.s) % totalLen + totalLen) % totalLen : c.s - prevC.s
      const gapNext = closed ? ((nextC.s - c.s) % totalLen + totalLen) % totalLen : nextC.s - c.s
      if (cIdx > 0 || closed) distPrev = Math.min(distPrev, gapPrev * 0.46)
      if (cIdx < activeCorners.length - 1 || closed) distNext = Math.min(distNext, gapNext * 0.46)
    }

    // Scale desired organic arm length smoothly by corner sharpness: 25 deg -> ~3.6 m, 75-90 deg -> ~7.5 m.
    const desiredArm = Math.min(8.2, Math.max(2.6, 2.2 + 7.2 * Math.sin(c.angle * 0.5)))
    const cleanBack = maxCleanWalk(c.idx, -1, Math.min(desiredArm, distPrev))
    const cleanFwd = maxCleanWalk(c.idx, 1, Math.min(desiredArm, distNext))
    const baseMin = Math.min(cleanBack, cleanFwd)
    if (baseMin < 0.75) continue

    const eIn = rawEdges[c.prevSeg], eOut = rawEdges[c.nextSeg]
    const cornerOutX = eIn.outward[0] + eOut.outward[0]
    const cornerOutZ = eIn.outward[1] + eOut.outward[1]

    // Try progressively tighter arm scales if full reach hits an obstacle or another road surface.
    for (const scale of [1.0, 0.72, 0.5, 0.34]) {
      const armBack = Math.min(cleanBack, baseMin * 1.35) * scale
      const armFwd = Math.min(cleanFwd, baseMin * 1.35) * scale
      if (Math.min(armBack, armFwd) < 0.65) break

      const startS = c.s - armBack
      const endS = c.s + armFwd
      const sampleA = sampleAt(startS)
      const sampleB = sampleAt(endS)
      const A = sampleA.point, B = sampleB.point
      const tA = sampleA.dir, tB = sampleB.dir

      // Cubic Bezier handles aligned strictly with incoming/outgoing tangents for C1 continuity.
      const chord = segLenXZ(A, B)
      if (chord < 0.8) continue
      const hA = Math.min(armBack * 0.56, chord * 0.45)
      const hB = Math.min(armFwd * 0.56, chord * 0.45)
      const C1: Point = [A[0] + tA[0] * hA, A[1] + (B[1] - A[1]) * 0.33, A[2] + tA[1] * hA]
      const C2: Point = [B[0] - tB[0] * hB, A[1] + (B[1] - A[1]) * 0.67, B[2] - tB[1] * hB]

      const curve: Point[] = []
      for (let k = 0; k <= segments; k++) {
        const t = k / segments, u = 1 - t
        const b0 = u * u * u, b1 = 3 * u * u * t, b2 = 3 * u * t * t, b3 = t * t * t
        curve.push([
          b0 * A[0] + b1 * C1[0] + b2 * C2[0] + b3 * B[0],
          b0 * A[1] + b1 * C1[1] + b2 * C2[1] + b3 * B[1],
          b0 * A[2] + b1 * C1[2] + b2 * C2[2] + b3 * B[2],
        ])
      }
      curve[0] = A
      curve[segments] = B

      // Verify the curve bows outward into the concave pocket (not inward into the road).
      const midPt = curve[segments >> 1]
      const cornerPt = rawPts[c.idx]
      const bowX = midPt[0] - cornerPt[0], bowZ = midPt[2] - cornerPt[2]
      if (bowX * cornerOutX + bowZ * cornerOutZ <= 0.08) continue

      // Verify clearance against solid obstacles and existing drivable road surfaces.
      let blocked = false
      for (let k = 0; k < segments && !blocked; k++) {
        if (!segmentMidClearOfObstacles(curve[k], curve[k + 1], obstacles)) blocked = true
      }
      if (!blocked && coversRoad) {
        // Test interior fillet points (skipping the immediate tangent samples which hug the road rim).
        const lo = segments >= 5 ? 2 : 1
        const hi = segments >= 5 ? segments - 2 : segments - 1
        for (let k = lo; k <= hi && !blocked; k++) {
          const fp = curve[k]
          if (coversRoad(fp[0], fp[1], fp[2])) blocked = true
        }
        if (!blocked) {
          const innerMid = lerpPoint(midPt, cornerPt, 0.35)
          if (coversRoad(innerMid[0], innerMid[1], innerMid[2])) blocked = true
        }
      }
      if (blocked) continue

      // Build closed pocket polygon [F_0 .. F_S, Q_{m-1} .. Q_1] and ear-clip cleanly.
      const original = sliceOriginal(startS, endS)
      if (original.length < 3) continue
      const pocket: Point[] = [...curve]
      for (let k = original.length - 2; k >= 1; k--) pocket.push(original[k])
      const triangles = earClipUpward(pocket)
      if (!triangles) continue

      // Compute consistent outward (drop-side) unit XZ normal for every fillet segment.
      const outerNormals: [number, number][] = []
      const refCross = (B[0] - A[0]) * cornerOutZ - (B[2] - A[2]) * cornerOutX
      const sideSign = refCross >= 0 ? 1 : -1
      for (let k = 0; k < segments; k++) {
        const dx = curve[k + 1][0] - curve[k][0], dz = curve[k + 1][2] - curve[k][2]
        const len = Math.hypot(dx, dz) || 1
        // Right normal of (dx, dz) in XZ is (-dz, dx); orient by sideSign to point toward the drop.
        const nx = (-dz / len) * sideSign, nz = (dx / len) * sideSign
        // Verify orientation matches corner outward side.
        if (nx * cornerOutX + nz * cornerOutZ >= 0) outerNormals.push([nx, nz])
        else outerNormals.push([-nx, -nz])
      }

      plans.push({
        cornerIdx: c.idx,
        startS,
        endS,
        curve,
        gusset: {
          triangles,
          outerEdge: curve,
          outerNormals,
          thickness,
          glow: eIn.glow || eOut.glow,
        },
        edgeIn: eIn,
        edgeOut: eOut,
      })
      break
    }
  }

  if (!plans.length) return { chain, gussets: [] }

  // Step 3: Splice all accepted fillet curves back into the chain cleanly.
  // For closed chains where a fillet wraps across s = 0, shift seam to a non-filleted point.
  const sorted = plans.slice().sort((a, b) => a.startS - b.startS)
  const newPoints: Point[] = []
  const newEdges: GuardEdge[] = []
  const gussets: GuardGusset[] = []

  const appendOriginalSpan = (fromS: number, toS: number) => {
    const span = closed ? ((toS - fromS) % totalLen + totalLen) % totalLen : toS - fromS
    if (span <= 1e-4) return
    const start = sampleAt(fromS), end = sampleAt(toS)
    let curPt = start.point
    let seg = start.segIdx
    let acc = segLen[seg] - (wrapS(fromS) - cumS[seg])
    if (!newPoints.length || segLenXZ(newPoints[newPoints.length - 1], curPt) > 1e-4) {
      newPoints.push(curPt)
    }
    let safety = nSegs + 2
    while (acc < span - 1e-4 && safety-- > 0) {
      const nextVert = (seg + 1) % (closed ? nVerts : nVerts + 1)
      const v = rawPts[nextVert]
      if (segLenXZ(curPt, v) > 1e-4) {
        newPoints.push(v)
        newEdges.push({ ...rawEdges[seg], from: curPt, to: v })
        curPt = v
      }
      seg = (seg + 1) % nSegs
      acc += segLen[seg]
    }
    if (segLenXZ(curPt, end.point) > 1e-4) {
      newPoints.push(end.point)
      newEdges.push({ ...rawEdges[seg], from: curPt, to: end.point })
    }
  }

  const appendFillet = (plan: CornerPlan) => {
    const { curve, gusset, edgeIn, edgeOut } = plan
    const splitAt = curve.length >> 1
    if (!newPoints.length || segLenXZ(newPoints[newPoints.length - 1], curve[0]) > 1e-4) {
      newPoints.push(curve[0])
    }
    for (let k = 0; k < curve.length - 1; k++) {
      const from = newPoints[newPoints.length - 1], to = curve[k + 1]
      if (segLenXZ(from, to) <= 1e-4) continue
      // First half inherits edgeIn.owner, second half inherits edgeOut.owner -> exact 1 owner transition.
      const template = k < splitAt ? edgeIn : edgeOut
      newPoints.push(to)
      newEdges.push({
        ...template,
        from,
        to,
        height: Math.max(edgeIn.height, edgeOut.height),
        curb: Math.max(edgeIn.curb, edgeOut.curb),
        glow: edgeIn.glow || edgeOut.glow,
        outward: gusset.outerNormals[k],
      })
    }
    gussets.push(gusset)
  }

  if (!closed) {
    let cursor = 0
    for (const plan of sorted) {
      if (plan.startS < cursor - 1e-4) continue
      appendOriginalSpan(cursor, plan.startS)
      appendFillet(plan)
      cursor = plan.endS
    }
    appendOriginalSpan(cursor, totalLen)
  } else {
    // Walk around the closed loop starting from the end of the last fillet so wrap-around is seamless.
    const last = sorted[sorted.length - 1]
    let cursor = wrapS(last.endS)
    for (const plan of sorted) {
      const start = wrapS(plan.startS)
      appendOriginalSpan(cursor, start)
      appendFillet(plan)
      cursor = wrapS(plan.endS)
    }
    // Close the loop with exact reference equality on first & last vertex (required by emitGuardChain).
    if (newPoints.length > 2) {
      const first = newPoints[0]
      if (segLenXZ(newPoints[newPoints.length - 1], first) <= 1e-3) {
        newPoints[newPoints.length - 1] = first
        if (newEdges.length) {
          const lastEdge = newEdges[newEdges.length - 1]
          newEdges[newEdges.length - 1] = { ...lastEdge, to: first }
        }
      } else {
        const prevPt = newPoints[newPoints.length - 1]
        newPoints.push(first)
        newEdges.push({ ...newEdges[newEdges.length - 1], from: prevPt, to: first })
      }
    }
  }

  if (newEdges.length !== newPoints.length - 1 || newEdges.length < 2) {
    return { chain, gussets: [] }
  }
  return { chain: { points: newPoints, edges: newEdges }, gussets }
}
