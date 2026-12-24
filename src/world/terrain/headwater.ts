/**
 * Where a hill's water comes out of the ground (#819).
 *
 * The owner, 24 December 2026: "never using a singular stamp shape for structures that water flow
 * out of". So nothing here has a shape of its own: no pool, no basin and no outline to choose from.
 * The ground round the river's planned start is read as the small catchment it is. The stream is
 * carried uphill along the hollow that gathers the most hillside, and ends where the hollow has too
 * little ground above it to keep running, or at the foot of rock too steep to hold a bed. Its water
 * thins to nothing at that end.
 *
 * Pure TypeScript with no Three.js or Rapier imports: workers, tests and the server agree.
 */
import { type TerrainData, SPAWN_BLEND_RADIUS } from './generate'
import { findDrops, RIVER_LAVA_DEPTH, type LavaRiver, type LavaRiverPoint } from './lava'
import { smoothstep } from './noise'
import { withinPolyline } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'

/** Metres of hillside round the source that are read for its catchment. */
const WINDOW = 112
/** The furthest a headwater runs, metres. Few hollows are this long. */
const REACH = 84
/** A stream needs this much hillside above it to keep running, square metres. */
const CATCHMENT = 420
/** ... and this share of everything that drains to the source: a branch this small is not the stream. */
const SHARE = 0.16
/** Rise over run at which the ground is a rock face, and water leaves at its foot. */
const FACE = 1.25
/** Water depth where the stream begins, metres. */
const HEAD_DEPTH = 0.12
/** Rise over run of the banks the stream has cut. */
const BANK = 0.5

const DX = [1, -1, 0, 0, 1, 1, -1, -1]
const DZ = [0, 0, 1, -1, 1, -1, 1, -1]

/** The hillside draining to a river's start: a lowest-first flood uphill from its bed. */
interface Catchment {
  /** Lattice index of each cell, in the order the flood reached it. */
  cells: number[]
  /** Which earlier entry of `cells` each one drains to; -1 in the river's own bed. */
  into: number[]
  /** Cells of hillside draining through each one, itself included. */
  area: Float64Array
}

function readCatchment(data: TerrainData, river: LavaRiver, open: (i: number, x: number, z: number) => boolean): Catchment {
  const { heights, resolution: n, cell, size } = data
  const half = size / 2
  const start = river.points[0]
  const reach = Math.ceil(WINDOW / cell)
  const cx = Math.round((start.x + half) / cell), cz = Math.round((start.z + half) / cell)
  const seen = new Uint8Array((2 * reach + 1) ** 2)
  const slot = (ix: number, iz: number) => (iz - cz + reach) * (2 * reach + 1) + ix - cx + reach
  const cells: number[] = [], into: number[] = []
  // A binary heap of (height, lattice index, the entry it drains to).
  const heap: [number, number, number][] = []
  const before = (a: [number, number, number], b: [number, number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])
  const push = (v: [number, number, number]) => {
    let i = heap.length
    heap.push(v)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!before(v, heap[p])) break
      heap[i] = heap[p]; i = p
    }
    heap[i] = v
  }
  const pop = () => {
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
  const offer = (ix: number, iz: number, from: number, y: number) => {
    if (Math.abs(ix - cx) > reach || Math.abs(iz - cz) > reach || ix < 1 || iz < 1 || ix >= n - 1 || iz >= n - 1) return
    const k = slot(ix, iz)
    if (seen[k]) return
    const i = iz * n + ix
    // Only ground that rises away drains here; the far side of a ridge, or the flank below, does not.
    if (from >= 0 && heights[i] < y - 0.15) return
    if (from >= 0 && !open(i, ix * cell - half, iz * cell - half)) return
    seen[k] = 1
    push([heights[i], i, from])
  }
  // Every lattice point in the wet bed of the river's first reach is its mouth.
  for (let p = 0; p < Math.min(2, river.points.length); p++) {
    const q = river.points[p]
    const wide = river.width * 0.5
    for (let iz = Math.floor((q.z - wide + half) / cell); iz <= Math.ceil((q.z + wide + half) / cell); iz++) {
      for (let ix = Math.floor((q.x - wide + half) / cell); ix <= Math.ceil((q.x + wide + half) / cell); ix++) {
        if (Math.hypot(ix * cell - half - q.x, iz * cell - half - q.z) <= wide) offer(ix, iz, -1, 0)
      }
    }
  }
  while (heap.length) {
    const [y, i, from] = pop()
    const at = cells.length
    cells.push(i); into.push(from)
    const ix = i % n, iz = (i - ix) / n
    for (let k = 0; k < 8; k++) offer(ix + DX[k], iz + DZ[k], at, y)
  }
  const area = new Float64Array(cells.length).fill(1)
  for (let k = cells.length - 1; k >= 0; k--) if (into[k] >= 0) area[into[k]] += area[k]
  return { cells, into, area }
}

/** Ease the corners the lattice puts in a course, holding both ends. */
function smoothCourse(line: { x: number; z: number }[]): { x: number; z: number }[] {
  let out = line
  for (let round = 0; round < 2 && out.length > 2; round++) {
    const next = [out[0]]
    for (let i = 0; i < out.length - 1; i++) {
      const a = out[i], b = out[i + 1]
      if (i > 0) next.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 })
      if (i < out.length - 2) next.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 })
    }
    next.push(out[out.length - 1])
    out = next
  }
  return out
}

/**
 * Carry `river` uphill to where its water leaves the ground, and cut the bed it would have cut.
 * Leaves the river as planned, starting in its own bed, where the hill offers no way up.
 */
export function traceHeadwater(data: TerrainData, river: LavaRiver): void {
  const { heights, resolution: n, cell, size } = data
  const half = size / 2
  const mouth = river.points[0]
  const roadEdge = ROAD_FLAT_HALF + ROAD_SHOULDER + cell * 2
  const lake = data.lava.lake
  const others = data.lava.rivers.filter(r => r !== river)
  const open = (i: number, x: number, z: number): boolean => {
    if (data.roadDist[i] < roadEdge) return false
    if (lake && Math.hypot(x - lake.x, z - lake.z) < lake.radius + cell * 2) return false
    for (const p of data.lava.pools) if (Math.hypot(x - p.x, z - p.z) < p.radius + cell * 2) return false
    for (const s of data.layout.spawns) if (Math.hypot(x - s.x, z - s.z) < SPAWN_BLEND_RADIUS + cell * 2) return false
    for (const c of data.caverns ?? []) if (Math.hypot(x - c.centreX, z - c.centreZ) < c.clearRadius) return false
    for (const r of others) {
      const pad = r.width * 0.5 + cell * 3, b = r.bounds
      if (x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad && withinPolyline(r.points, false, x, z, pad)) return false
    }
    return true
  }
  const { cells, into, area } = readCatchment(data, river, open)

  // The stream enters the river's bed by its largest branch, and follows the larger branch at each fork.
  const down = river.points[Math.min(2, river.points.length - 1)]
  const best = new Int32Array(cells.length).fill(-1)
  let foot = -1
  for (let k = 0; k < cells.length; k++) {
    const to = into[k]
    if (to < 0) continue
    if (into[to] < 0) {
      // Into the river's bed, but not from the banks of the reach below its start.
      const x = (cells[k] % n) * cell - half, z = Math.floor(cells[k] / n) * cell - half
      const behind = (x - mouth.x) * (mouth.x - down.x) + (z - mouth.z) * (mouth.z - down.z)
      if (behind > 0 && (foot < 0 || area[k] > area[foot])) foot = k
    } else if (best[to] < 0 || area[k] > area[best[to]]) best[to] = k
  }
  if (foot < 0) return
  const course = [{ x: mouth.x, z: mouth.z }]
  const least = Math.max(CATCHMENT / (cell * cell), area[foot] * SHARE)
  let run = 0
  for (let k = foot; k >= 0 && run < REACH; k = best[k]) {
    if (area[k] < least) break
    const x = (cells[k] % n) * cell - half, z = Math.floor(cells[k] / n) * cell - half
    const last = course[course.length - 1]
    const step = Math.hypot(x - last.x, z - last.z)
    const above = best[k] < 0 ? heights[cells[k]] : heights[cells[best[k]]]
    course.push({ x, z })
    run += step
    if ((above - heights[cells[k]]) / cell > FACE) break
  }
  if (run < cell * 1.5) return

  // Lay the water on the hill from the river's start upward. It stands in a full bed below and is a
  // film on the ground above, and it never runs uphill.
  const line = smoothCourse(course)
  const along = [0]
  for (let i = 1; i < line.length; i++) along.push(along[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z))
  const length = along[along.length - 1]
  const heightAt = (x: number, z: number): number => {
    const gx = (x + half) / cell, gz = (z + half) / cell
    const ix = Math.max(0, Math.min(n - 2, Math.floor(gx))), iz = Math.max(0, Math.min(n - 2, Math.floor(gz)))
    const fx = gx - ix, fz = gz - iz, i = iz * n + ix
    return (heights[i] * (1 - fx) + heights[i + 1] * fx) * (1 - fz) + (heights[i + n] * (1 - fx) + heights[i + n + 1] * fx) * fz
  }
  const points: (LavaRiverPoint & { depth: number })[] = []
  let y = mouth.y
  for (let i = 0; i < line.length; i++) {
    const t = along[i] / length
    const depth = HEAD_DEPTH + (RIVER_LAVA_DEPTH - HEAD_DEPTH) * (1 - t) ** 1.5
    // How far the bed is let into the hill: a metre and a bit at the foot, the turf's depth at the head.
    const cut = 0.3 + 0.9 * (1 - t)
    if (i > 0) y = Math.max(y + 0.01, heightAt(line[i].x, line[i].z) - cut + depth)
    points.push({ x: line[i].x, y, z: line[i].z, depth })
  }

  // Cut the bed. Each lattice point takes the lowest ground any stretch of the stream asks of it: a
  // floor a grid cell wide, and banks at the slope of loose ground up to wherever they meet the hill.
  const widest = cell * 0.75
  const outer = widest + 14
  const box = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }
  for (const p of points) {
    box.x0 = Math.min(box.x0, p.x); box.x1 = Math.max(box.x1, p.x)
    box.z0 = Math.min(box.z0, p.z); box.z1 = Math.max(box.z1, p.z)
  }
  const ix0 = Math.max(0, Math.floor((box.x0 - outer + half) / cell)), ix1 = Math.min(n - 1, Math.ceil((box.x1 + outer + half) / cell))
  const iz0 = Math.max(0, Math.floor((box.z0 - outer + half) / cell)), iz1 = Math.min(n - 1, Math.ceil((box.z1 + outer + half) / cell))
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const x = ix * cell - half, z = iz * cell - half, i = iz * n + ix
    let want = Infinity
    for (let s = 0; s + 1 < points.length; s++) {
      const a = points[s], b = points[s + 1]
      const ex = b.x - a.x, ez = b.z - a.z, len2 = ex * ex + ez * ez
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / len2)) : 0
      const d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z)
      if (d > outer) continue
      const bed = a.y - a.depth + (b.y - b.depth - a.y + a.depth) * t
      want = Math.min(want, bed + Math.max(0, d - widest) * BANK)
    }
    const old = heights[i]
    if (!(want < old + 0.8)) continue
    // Round the crease where bank meets hill over about a metre, without ever raising the ground.
    const near = Math.max(0, 0.8 - Math.abs(old - want)) / 0.8
    const cutTo = Math.min(old, want) - near * near * 0.2
    heights[i] = old + (cutTo - old) * smoothstep(roadEdge - cell, roadEdge, data.roadDist[i])
  }

  const upstream = points.slice(1).reverse().map(({ x, y: level, z }) => ({ x, y: Math.max(level, heightAt(x, z) + HEAD_DEPTH), z }))
  for (let i = upstream.length - 1, floor = mouth.y; i >= 0; i--) floor = upstream[i].y = Math.max(floor, upstream[i].y)
  river.points.unshift(...upstream)
  const head = river.points[0]
  river.headwater = Math.hypot(head.x - mouth.x, head.z - mouth.z)
  river.drops = findDrops(river.points)
  const b = river.bounds
  b.minX = Math.min(b.minX, box.x0); b.maxX = Math.max(b.maxX, box.x1)
  b.minZ = Math.min(b.minZ, box.z0); b.maxZ = Math.max(b.maxZ, box.z1)
}
