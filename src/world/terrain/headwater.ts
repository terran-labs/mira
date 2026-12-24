/**
 * Where a hill's water comes out of the ground (#819).
 *
 * The owner, 24 December 2026: "never using a singular stamp shape for structures that water flow
 * out of". So nothing here has a shape of its own: no pool, no basin, no outline to choose from. A
 * river's first point is carried uphill along the hollow that gathers the most hillside, as far as
 * there is hill to gather. The river then begins there as a trickle and grows as it comes down
 * (`riverGrown` in lava.ts), and its bed is cut to match by the same carve as the rest of it.
 *
 * Pure TypeScript with no Three.js or Rapier imports: workers, tests and the server agree.
 */
import { type TerrainData, SPAWN_BLEND_RADIUS } from './generate'
import { perlin, subSeed } from './noise'

interface Point2 { x: number; z: number }

/** The furthest a stream is carried uphill, metres of course. */
const REACH = 130
/** Hillside a stream needs above it to be there at all, square metres. */
const GATHERED = 90
/** How far roughness finer than the terrain grid can turn a stream aside, as metres of height. */
const ROUGHNESS = 1.4

const DX = [1, -1, 0, 0, 1, 1, -1, -1]
const DZ = [0, 0, 1, -1, 1, -1, 1, -1]

/**
 * The course uphill from `start`, nearest point first and `start` left out: a lowest-first flood up
 * the hillside, then the branch that drains the most of it at every fork. Empty where the hill
 * offers no way up. `away` points down the river, so its own valley is not taken for its source.
 */
function uphillCourse(data: TerrainData, start: Point2, away: Point2, open: (i: number, x: number, z: number) => boolean): Point2[] {
  const { heights, resolution: n, cell, size } = data
  const half = size / 2
  const rough = subSeed(data.seed, 819)
  const reach = Math.ceil(REACH / cell), wide = 2 * reach + 1
  const cx = Math.round((start.x + half) / cell), cz = Math.round((start.z + half) / cell)
  if (cx < 2 || cz < 2 || cx > n - 3 || cz > n - 3) return []
  const seen = new Uint8Array(wide * wide)
  const cells: number[] = [], into: number[] = []
  // On the lattice a plain slope drains in ruler-straight lines. Real ground turns water aside at
  // every tussock, more where it is steep enough for the water to be moving.
  const levelAt = (i: number, ix: number, iz: number): number => {
    const slope = Math.hypot(heights[i + 1] - heights[i - 1], heights[i + n] - heights[i - n]) / (2 * cell)
    const x = ix * cell - half, z = iz * cell - half
    return heights[i] + ROUGHNESS * Math.min(1, slope * 2) * (perlin(x / 19, z / 19, rough) + 0.5 * perlin(x / 8, z / 8, rough + 1))
  }
  type Entry = [level: number, index: number, from: number]
  const heap: Entry[] = []
  const before = (a: Entry, b: Entry) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])
  const push = (v: Entry) => {
    let i = heap.length
    heap.push(v)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!before(v, heap[p])) break
      heap[i] = heap[p]; i = p
    }
    heap[i] = v
  }
  const pop = (): Entry => {
    const top = heap[0], v = heap.pop()!
    if (heap.length) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= heap.length) break
        if (c + 1 < heap.length && before(heap[c + 1], heap[c])) c++
        if (!before(heap[c], v)) break
        heap[i] = heap[c]; i = c
      }
      heap[i] = v
    }
    return top
  }
  const root = cz * n + cx
  seen[reach * wide + reach] = 1
  push([heights[root], root, -1])
  while (heap.length) {
    const [level, i, from] = pop()
    const at = cells.length
    cells.push(i); into.push(from)
    const ix = i % n, iz = (i - ix) / n
    for (let k = 0; k < 8; k++) {
      const jx = ix + DX[k], jz = iz + DZ[k]
      const sx = jx - cx + reach, sz = jz - cz + reach
      if (sx < 0 || sz < 0 || sx >= wide || sz >= wide || jx < 1 || jz < 1 || jx > n - 2 || jz > n - 2 || seen[sz * wide + sx]) continue
      const j = jz * n + jx
      const y = levelAt(j, jx, jz)
      // Only ground that rises away drains here; the far side of a ridge does not.
      if (y < level || !open(j, jx * cell - half, jz * cell - half)) continue
      seen[sz * wide + sx] = 1
      push([y, j, at])
    }
  }
  const area = new Float64Array(cells.length).fill(cell * cell)
  const best = new Int32Array(cells.length).fill(-1)
  for (let k = cells.length - 1; k > 0; k--) area[into[k]] += area[k]
  const dirX = start.x - away.x, dirZ = start.z - away.z
  for (let k = 1; k < cells.length; k++) {
    const to = into[k]
    if (to === 0 && (cells[k] % n - cx) * dirX + (Math.floor(cells[k] / n) - cz) * dirZ <= 0) continue
    if (best[to] < 0 || area[k] > area[best[to]]) best[to] = k
  }
  const course: Point2[] = []
  let run = 0, last = start
  for (let k = best[0]; k > 0 && run < REACH && area[k] >= GATHERED; k = best[k]) {
    const p = { x: (cells[k] % n) * cell - half, z: Math.floor(cells[k] / n) * cell - half }
    run += Math.hypot(p.x - last.x, p.z - last.z)
    course.push(p)
    last = p
  }
  return course
}

/**
 * Carry each planned river's start uphill, in place. Runs before any bed is cut, so every stream is
 * read off the hill as it stands. `headwater` is how far from its first point it is still growing.
 */
export function leadHeadwaters(
  data: TerrainData, plans: { pts: Point2[]; overflow?: boolean; headwater?: number }[], roadClear: number, step: number, grow: number,
  /** Rivers that already have their spring. */
  sprung: ReadonlySet<unknown> = new Set(),
  /** Metres to the nearest thing already standing where the stream may not go. */
  taken: (x: number, z: number) => number = () => Infinity,
): void {
  const lake = data.lava.lake
  for (const plan of plans) {
    if (plan.overflow || plan.pts.length < 6 || sprung.has(plan)) continue
    const open = (i: number, x: number, z: number): boolean => {
      if (data.roadDist[i] < roadClear || taken(x, z) < 14) return false
      if (lake && Math.hypot(x - lake.x, z - lake.z) < lake.radius + 24) return false
      for (const s of data.layout.spawns) if (Math.hypot(x - s.x, z - s.z) < SPAWN_BLEND_RADIUS + 34) return false
      for (const other of plans) if (other !== plan) for (const p of other.pts) if (Math.hypot(x - p.x, z - p.z) < 34) return false
      return true
    }
    const up = uphillCourse(data, plan.pts[0], plan.pts[3], open)
    // Ease the corners the lattice left, across the join with the planned river too.
    const line = up.reverse().concat(plan.pts.slice(0, 5))
    for (let round = 0; round < 4; round++) {
      for (let i = 1, px = line[0].x, pz = line[0].z; i < line.length - 1; i++) {
        const { x, z } = line[i]
        line[i] = { x: x * 0.5 + (px + line[i + 1].x) * 0.25, z: z * 0.5 + (pz + line[i + 1].z) * 0.25 }
        px = x; pz = z
      }
    }
    // The planner's own spacing, so the bed and the falls are laid out as on the rest of the river.
    const pts = [line[0]]
    for (let i = 1, left = step; i < line.length; i++) {
      let a = line[i - 1]
      const b = line[i]
      for (let d = Math.hypot(b.x - a.x, b.z - a.z); d >= left; d = Math.hypot(b.x - a.x, b.z - a.z)) {
        a = { x: a.x + (b.x - a.x) * left / d, z: a.z + (b.z - a.z) * left / d }
        pts.push(a)
        left = step
      }
      left -= Math.hypot(b.x - a.x, b.z - a.z)
    }
    plan.pts = pts.concat(plan.pts.slice(5))
    let length = 0
    for (let i = 1; i < plan.pts.length; i++) length += Math.hypot(plan.pts[i].x - plan.pts[i - 1].x, plan.pts[i].z - plan.pts[i - 1].z)
    plan.headwater = Math.min(length * 0.6, grow)
  }
}
