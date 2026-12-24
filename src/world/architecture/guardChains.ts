import { type GuardEdge } from './routeJoins'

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
