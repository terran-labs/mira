import type { BufferAttribute, InterleavedBufferAttribute } from 'three/webgpu'

/**
 * How flat a rock reads (#821, #830): the largest connected patch of triangles whose normals lie
 * within 4 degrees of one of them, as a share of the surface. A faceted rock is a few such patches
 * meeting at straight edges, however smooth its vertex normals are.
 */
export interface Flatness {
  /** Largest patch over the whole surface, 0..1: the figure the #830 audit used. */
  whole: number
  /**
   * The largest patch a player can see, as a share of the stone without its underside: what the art
   * guide's limits apply to. They were set on whole stones, buried flanks included (#821).
   */
  seen: number
  /** The same patch as a share of only what stands above the bed: harsher on a mostly buried stone. */
  above: number
  /** Area of the largest seen patch, in square metres when `scale` gives the rock's real size. */
  patchArea: number
  /**
   * Share of the edge length above the bed that folds by more than 35 degrees. A rock can hold no
   * large flat patch and still read as faceted, as small planes meeting at hard creases: the Alpine
   * cliff crests do (#830). Reported only; no limit has been set.
   */
  folds: number
  triangles: number
}

type Points = BufferAttribute | InterleavedBufferAttribute
const NEAR = Math.cos(4 * Math.PI / 180)
const FOLD = Math.cos(35 * Math.PI / 180)

/**
 * `indices` lists one closed rock's triangles. Vertices are welded by position first, because
 * lofted rocks repeat vertices along a seam and round a cap. An underside is any triangle that
 * faces almost straight down in the lowest tenth of the rock. The same rule serves every builder.
 * `bed` is the height below which the ground hides the rock, where its builder has one.
 */
export function rockFlatness(
  p: Points, indices: ArrayLike<number>, scale: readonly [number, number, number] = [1, 1, 1], bed = -Infinity,
): Flatness {
  const T = indices.length / 3
  const weld = new Map<string, number>(), id = new Map<number, number>()
  const at: number[][] = []
  let low = Infinity, high = -Infinity
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i]
    if (id.has(v)) continue
    const q = [p.getX(v) * scale[0], p.getY(v) * scale[1], p.getZ(v) * scale[2]]
    const key = q.map(n => Math.round(n * 1e5)).join(',')
    let w = weld.get(key)
    if (w === undefined) { w = at.push(q) - 1; weld.set(key, w) }
    id.set(v, w)
    low = Math.min(low, q[1]); high = Math.max(high, q[1])
  }
  const normal: number[][] = [], area: number[] = [], under: boolean[] = [], hidden: boolean[] = []
  const edges = new Map<string, number[]>()
  for (let t = 0; t < T; t++) {
    const ids = [0, 1, 2].map(j => id.get(indices[t * 3 + j])!)
    const [a, b, c] = ids.map(i => at[i])
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const l = Math.hypot(n[0], n[1], n[2])
    area.push(l / 2)
    normal.push(l > 0 ? n.map(k => k / l) : [0, 0, 0])
    const y = (a[1] + b[1] + c[1]) / 3
    under.push(normal[t][1] < -0.9 && y < low + (high - low) * 0.1)
    hidden.push(under[t] || y < bed)
    for (let j = 0; j < 3; j++) {
      const x = ids[j], y = ids[(j + 1) % 3]
      const key = x < y ? `${x}:${y}` : `${y}:${x}`
      const list = edges.get(key)
      if (list) list.push(t)
      else edges.set(key, [t])
    }
  }
  const beside: number[][] = Array.from({ length: T }, () => [])
  for (const list of edges.values()) for (const x of list) for (const y of list) if (x !== y) beside[x].push(y)

  let edgeLength = 0, folded = 0
  for (const [key, list] of edges) {
    const [x, y] = list
    if (list.length !== 2 || hidden[x] || hidden[y] || !area[x] || !area[y]) continue
    const [a, b] = key.split(':').map(i => at[Number(i)])
    const length = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
    edgeLength += length
    if (normal[x][0] * normal[y][0] + normal[x][1] * normal[y][1] + normal[x][2] * normal[y][2] < FOLD) folded += length
  }

  const areaOf = (skip?: boolean[]): number => area.reduce((sum, a, t) => (skip?.[t] ? sum : sum + a), 0)
  const largest = (skip?: boolean[]): number => {
    let patch = 0
    for (let s = 0; s < T; s++) {
      if (skip?.[s]) continue
      const [nx, ny, nz] = normal[s]
      const taken = new Set([s]), stack = [s]
      let sum = 0
      while (stack.length) {
        const t = stack.pop()!
        sum += area[t]
        for (const o of beside[t]) {
          if (taken.has(o) || skip?.[o]) continue
          if (normal[o][0] * nx + normal[o][1] * ny + normal[o][2] * nz > NEAR) { taken.add(o); stack.push(o) }
        }
      }
      patch = Math.max(patch, sum)
    }
    return patch
  }
  const patchArea = largest(hidden)
  return {
    whole: largest() / areaOf(), seen: patchArea / areaOf(under), above: patchArea / areaOf(hidden), patchArea,
    folds: edgeLength ? folded / edgeLength : 0, triangles: T,
  }
}
