/** Public terrain roads only. Heights distinguish the summit from the coastal ring. */
export interface RoadPoint { x: number; z: number; y?: number }
type Road = readonly RoadPoint[] | { points: readonly RoadPoint[]; closed?: boolean; kind?: string; width?: number }
export interface RoadTerrain { roadPaths?(): readonly Road[]; data?: { roads?: readonly Road[] } }
export function roadPaths(terrain: RoadTerrain): readonly Road[] { return terrain.roadPaths?.() ?? terrain.data?.roads ?? [] }
interface Graph {
  source: readonly Road[]
  points: RoadPoint[]
  px: Float64Array
  py: Float64Array
  pz: Float64Array
  nearBuckets: Map<number, Int32Array>
  edges: number[][]
  weights: number[][]
  routes: Map<number, number[]>
  costs: Float64Array
  previous: Int32Array
  heapNodes: Int32Array
  heapCosts: Float64Array
}
const graphs = new WeakMap<RoadTerrain, Graph>()
const MAX_ROAD_DIST = 70
const MAX_ROAD_DIST_SQ = MAX_ROAD_DIST * MAX_ROAD_DIST
const INV_NEAR_CELL = 1 / MAX_ROAD_DIST
const distanceSq = (a: RoadPoint, b: RoadPoint) => {
  const dx = a.x - b.x, dz = a.z - b.z, dy = (a.y ?? 0) - (b.y ?? 0)
  return dx * dx + dz * dz + dy * dy
}
const distance = (a: RoadPoint, b: RoadPoint) => Math.sqrt(distanceSq(a, b))
const bucketKey = (x: number, z: number) => (x + 32768) * 65536 + (z + 32768)

function graphFor(terrain: RoadTerrain): Graph {
  const source = roadPaths(terrain), cached = graphs.get(terrain)
  if (cached?.source === source) return cached
  const points: RoadPoint[] = [], edges: number[][] = [], weights: number[][] = [], owners: number[] = []
  const connect = (a: number, b: number, w = distance(points[a], points[b])) => {
    edges[a].push(b); weights[a].push(w)
    edges[b].push(a); weights[b].push(w)
  }
  for (let owner = 0; owner < source.length; owner++) {
    const road = source[owner]
    const pts = 'points' in road ? road.points : road, start = points.length
    for (let k = 0; k < pts.length; k++) { points.push(pts[k]); edges.push([]); weights.push([]); owners.push(owner) }
    for (let i = start + 1; i < points.length; i++) connect(i - 1, i)
    if ('closed' in road && road.closed && pts.length > 2) connect(start, points.length - 1)
  }
  const n = points.length
  const px = new Float64Array(n), py = new Float64Array(n), pz = new Float64Array(n)
  const nearTemp = new Map<number, number[]>()
  // Join approach roads, foot ring, spiral and summit ring without joining stacked turns.
  const buckets = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const point = points[i], y = point.y ?? 0, ownerI = owners[i]
    px[i] = point.x; py[i] = y; pz[i] = point.z
    const nk = bucketKey(Math.floor(point.x * INV_NEAR_CELL), Math.floor(point.z * INV_NEAR_CELL))
    let nList = nearTemp.get(nk)
    if (!nList) { nList = []; nearTemp.set(nk, nList) }
    nList.push(i)
    const x = Math.floor(point.x / 8), z = Math.floor(point.z / 8)
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const bucket = buckets.get(bucketKey(x + dx, z + dz))
      if (!bucket) continue
      for (let b = 0; b < bucket.length; b++) {
        const j = bucket[b]
        if (owners[j] === ownerI) continue
        if (Math.abs(y - py[j]) >= 4) continue
        const dxp = point.x - px[j], dzp = point.z - pz[j], dyp = y - py[j]
        const d2 = dxp * dxp + dzp * dzp + dyp * dyp
        if (d2 <= 64) connect(i, j, Math.sqrt(d2))
      }
    }
    const key = bucketKey(x, z)
    let list = buckets.get(key)
    if (!list) { list = []; buckets.set(key, list) }
    list.push(i)
  }
  const nearBuckets = new Map<number, Int32Array>()
  for (const [k, list] of nearTemp) nearBuckets.set(k, Int32Array.from(list))
  const graph: Graph = {
    source, points, px, py, pz, nearBuckets, edges, weights, routes: new Map(),
    costs: new Float64Array(n),
    previous: new Int32Array(n),
    heapNodes: new Int32Array(Math.max(64, n)),
    heapCosts: new Float64Array(Math.max(64, n)),
  }
  // Regeneration replaces the public array; the next lookup builds a fresh graph.
  graphs.set(terrain, graph); return graph
}

let lastNearestD2 = Infinity

function nearestRoadPoint(graph: Graph, x: number, y: number, z: number): number {
  const gx = Math.floor(x * INV_NEAR_CELL), gz = Math.floor(z * INV_NEAR_CELL)
  const { nearBuckets, px, py, pz } = graph
  let best = -1, bestD2 = MAX_ROAD_DIST_SQ + 1e-9
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const bucket = nearBuckets.get(bucketKey(gx + dx, gz + dz))
      if (!bucket) continue
      for (let k = 0; k < bucket.length; k++) {
        const i = bucket[k]
        const ddx = px[i] - x, ddz = pz[i] - z, ddy = py[i] - y
        const d2 = ddx * ddx + ddz * ddz + ddy * ddy
        if (d2 < bestD2 || (d2 === bestD2 && (best < 0 || i < best))) {
          bestD2 = d2; best = i
        }
      }
    }
  }
  if (best >= 0 && bestD2 <= MAX_ROAD_DIST_SQ) { lastNearestD2 = bestD2; return best }
  lastNearestD2 = Infinity
  return -1
}

function route(graph: Graph, start: number, goal: number): number[] {
  const key = start * graph.points.length + goal, old = graph.routes.get(key)
  if (old) return old
  const { costs, previous, edges, weights } = graph
  costs.fill(Infinity); previous.fill(-1)
  let heapNodes = graph.heapNodes, heapCosts = graph.heapCosts, heapSize = 0
  const push = (node: number, cost: number) => {
    if (heapSize === heapNodes.length) {
      const nextNodes = new Int32Array(heapSize * 2), nextCosts = new Float64Array(heapSize * 2)
      nextNodes.set(heapNodes); nextCosts.set(heapCosts)
      heapNodes = graph.heapNodes = nextNodes; heapCosts = graph.heapCosts = nextCosts
    }
    let i = heapSize++
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (heapCosts[parent] <= cost) break
      heapNodes[i] = heapNodes[parent]; heapCosts[i] = heapCosts[parent]; i = parent
    }
    heapNodes[i] = node; heapCosts[i] = cost
  }
  costs[start] = 0; push(start, 0)
  while (heapSize > 0) {
    const node = heapNodes[0], cost = heapCosts[0]
    const n = --heapSize
    if (n > 0) {
      const lastNode = heapNodes[n], lastCost = heapCosts[n]
      let i = 0
      for (;;) {
        let child = i * 2 + 1
        if (child >= n) break
        if (child + 1 < n && heapCosts[child + 1] < heapCosts[child]) child++
        if (heapCosts[child] >= lastCost) break
        heapNodes[i] = heapNodes[child]; heapCosts[i] = heapCosts[child]; i = child
      }
      heapNodes[i] = lastNode; heapCosts[i] = lastCost
    }
    if (cost > costs[node]) continue
    if (node === goal) break
    const neighbors = edges[node], edgeW = weights[node]
    for (let k = 0; k < neighbors.length; k++) {
      const next = neighbors[k], value = cost + edgeW[k]
      if (value < costs[next]) { costs[next] = value; previous[next] = node; push(next, value) }
    }
  }
  const path: number[] = []
  if (Number.isFinite(costs[goal])) for (let i = goal; i !== -1; i = previous[i]) path.push(i)
  path.reverse(); if (graph.routes.size >= 256) graph.routes.clear(); graph.routes.set(key, path); return path
}

/** Route across connected roads; a spiral must never choose a nearby turn at another height. */
export function roadWaypoint(terrain: RoadTerrain, from: RoadPoint, target: RoadPoint, lookAhead: number): RoadPoint | null {
  const graph = graphFor(terrain), points = graph.points
  const start = nearestRoadPoint(graph, from.x, from.y ?? 0, from.z)
  if (start < 0) return null
  const startD2 = lastNearestD2
  const goal = nearestRoadPoint(graph, target.x, target.y ?? 0, target.z)
  if (goal < 0) return null
  const path = route(graph, start, goal)
  if (!path.length) return null
  const { px, py, pz } = graph
  let travelled = Math.sqrt(startD2), index = 0
  while (index + 1 < path.length && travelled < lookAhead) {
    const a = path[index], b = path[index + 1]
    const dx = px[a] - px[b], dy = py[a] - py[b], dz = pz[a] - pz[b]
    travelled += Math.sqrt(dx * dx + dy * dy + dz * dz)
    index++
  }
  return points[path[index]]
}
