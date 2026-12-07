/** Public terrain roads only. Heights distinguish the summit from the coastal ring. */
export interface RoadPoint { x: number; z: number; y?: number }
type Road = readonly RoadPoint[] | { points: readonly RoadPoint[]; closed?: boolean; kind?: string; width?: number }
export interface RoadTerrain { roadPaths?(): readonly Road[]; data?: { roads?: readonly Road[] } }
export function roadPaths(terrain: RoadTerrain): readonly Road[] { return terrain.roadPaths?.() ?? terrain.data?.roads ?? [] }
interface Graph {
  source: readonly Road[]
  points: RoadPoint[]
  edges: number[][]
  weights: number[][]
  routes: Map<number, number[]>
  costs: Float64Array
  previous: Int32Array
  heapNodes: Int32Array
  heapCosts: Float64Array
}
const graphs = new WeakMap<RoadTerrain, Graph>()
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
  // Join approach roads, foot ring, spiral and summit ring without joining stacked turns.
  const buckets = new Map<number, number[]>()
  for (let i = 0; i < points.length; i++) {
    const point = points[i], py = point.y ?? 0, ownerI = owners[i]
    const x = Math.floor(point.x / 8), z = Math.floor(point.z / 8)
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const bucket = buckets.get(bucketKey(x + dx, z + dz))
      if (!bucket) continue
      for (let b = 0; b < bucket.length; b++) {
        const j = bucket[b]
        if (owners[j] === ownerI) continue
        const other = points[j]
        if (Math.abs(py - (other.y ?? 0)) >= 4) continue
        const d2 = distanceSq(point, other)
        if (d2 <= 64) connect(i, j, Math.sqrt(d2))
      }
    }
    const key = bucketKey(x, z)
    let list = buckets.get(key)
    if (!list) { list = []; buckets.set(key, list) }
    list.push(i)
  }
  const n = points.length
  const graph: Graph = {
    source, points, edges, weights, routes: new Map(),
    costs: new Float64Array(n),
    previous: new Int32Array(n),
    heapNodes: new Int32Array(Math.max(64, n)),
    heapCosts: new Float64Array(Math.max(64, n)),
  }
  // Regeneration replaces the public array; the next lookup builds a fresh graph.
  graphs.set(terrain, graph); return graph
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
  path.reverse(); if (graph.routes.size >= 64) graph.routes.clear(); graph.routes.set(key, path); return path
}

/** Route across connected roads; a spiral must never choose a nearby turn at another height. */
export function roadWaypoint(terrain: RoadTerrain, from: RoadPoint, target: RoadPoint, lookAhead: number): RoadPoint | null {
  const graph = graphFor(terrain), points = graph.points
  let start = -1, goal = -1, da2 = Infinity, db2 = Infinity
  const fx = from.x, fz = from.z, fy = from.y ?? 0
  const tx = target.x, tz = target.z, ty = target.y ?? 0
  for (let i = 0; i < points.length; i++) {
    const p = points[i], py = p.y ?? 0
    const dfx = p.x - fx, dfz = p.z - fz, dfy = py - fy
    const a2 = dfx * dfx + dfz * dfz + dfy * dfy
    if (a2 < da2) { da2 = a2; start = i }
    const dtx = p.x - tx, dtz = p.z - tz, dty = py - ty
    const b2 = dtx * dtx + dtz * dtz + dty * dty
    if (b2 < db2) { db2 = b2; goal = i }
  }
  if (start < 0 || da2 > 4900 || db2 > 4900) return null
  const path = route(graph, start, goal)
  if (!path.length) return null
  let travelled = Math.sqrt(da2), index = 0
  while (index + 1 < path.length && travelled < lookAhead) {
    travelled += distance(points[path[index]], points[path[index + 1]]); index++
  }
  return points[path[index]]
}
