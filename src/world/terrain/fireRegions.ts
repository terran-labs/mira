import type { TerrainData } from './generate'
import { fractures } from './fireCrust'
import { length2D, smoothstep } from './noise'
import { wrapDelta } from './landforms'

interface Point { x: number; z: number }
export interface FireRegions {
  side: number
  valley: Float32Array
  coast: Float32Array
}
interface Weights { ridge: number; canyon: number; plains: number }

// Rivers choose their course on the common joint grid. Keep the two
// possible displacements only until we know which joints flank a river.
const relief = new WeakMap<TerrainData, Float32Array>()
export function beginFireRelief(data: TerrainData) {
  const deltas = new Float32Array(2 * data.heights.length)
  relief.set(data, deltas)
  return deltas
}

function sample(a: Float32Array, k: number, n: number, u: number, v: number) {
  const left = a[k] + v * (a[k + n] - a[k])
  return left + u * (a[k + 1] + v * (a[k + n + 1] - a[k + 1]) - left)
}

/** Signed distances in metres. Blend after interpolation so the toe
 * and top of each transition both finish with zero gradient. */
export function fireRegionAt(data: TerrainData, x: number, z: number,
  out: Weights = { ridge: 1, canyon: 0, plains: 0 }): Weights {
  const map = data.fireRegions
  if (!map) return out
  const n = map.side, span = (n - 1) / data.size
  const u = (wrapDelta(x, 0, data.size) + data.size / 2) * span
  const v = (wrapDelta(z, 0, data.size) + data.size / 2) * span
  const i = Math.min(n - 2, Math.floor(u)), j = Math.min(n - 2, Math.floor(v))
  const k = j * n + i
  out.canyon = smoothstep(-68, 68, sample(map.valley, k, n, u - i, v - j))
  out.plains = (1 - out.canyon) * smoothstep(-68, 68, sample(map.coast, k, n, u - i, v - j))
  out.ridge = 1 - out.canyon - out.plains
  return out
}

function deepestSplit(data: TerrainData) {
  const { layout, settings, size, cell, heights, resolution } = data
  let depth = -Infinity, line: Point[] = []
  const index = (x: number) => (Math.round((x + size / 2) / cell) + resolution - 1) % (resolution - 1)
  const at = (x: number, z: number) => heights[index(z) * resolution + index(x)]
  for (const { x, z, dx, dz, gap, length } of fractures(layout, settings).legs) {
    if (at(x, z) < 0) continue
    const relief = Math.min(at(x + gap * dx, z + gap * dz), at(x - gap * dx, z - gap * dz)) - at(x, z)
    if (relief <= depth) continue
    depth = relief
    line = [-.5, 0, .5].map(t => ({ x: x + dz * length * t, z: z - dx * length * t }))
  }
  return line
}

// Road paint stores 64 m immediately beyond the 21.5 m shoulder. Using
// that sentinel as a distance raised a whole terrace in one collider cell.
// Continue the distance out to the end of the grade on a private field.
function terraceClearance(data: TerrainData) {
  const d = data.roadDist.slice(), n = data.resolution, step = data.cell
  const diagonal = step * Math.SQRT2
  for (let z = 1; z < n - 1; z++) for (let i = z * n + 1; i < (z + 1) * n - 1; i++) {
    d[i] = Math.min(d[i], Math.min(d[i - 1], d[i - n]) + step,
      Math.min(d[i - n - 1], d[i - n + 1]) + diagonal)
  }
  for (let z = n - 2; z > 0; z--) for (let i = (z + 1) * n - 2; i > z * n; i--) {
    d[i] = Math.min(d[i], Math.min(d[i + 1], d[i + n]) + step,
      Math.min(d[i + n + 1], d[i + n - 1]) + diagonal)
  }
  return d
}

export function raiseFireTerraces(data: TerrainData, plans: { pts: Point[]; tributary?: boolean }[]) {
  const deltas = relief.get(data)
  if (!deltas) return
  relief.delete(data)
  const { size, cell, resolution: n, layout, heights, roadDist } = data
  const main = plans.filter(p => p.pts.length >= (p.tributary ? 24 : 8))
  const points = main.length ? main.flatMap(p => p.pts.filter((_, i) => i % 2 === 0)) : deepestSplit(data)
  const stride = 8, side = Math.ceil((n - 1) / stride) + 1
  const valley = new Float32Array(side * side), coast = new Float32Array(side * side)
  const dry: number[] = []
  const pad = layout.spawns[0], volcano = layout.volcano
  // Rank the dry samples, so even a short drainage basin or an irregular
  // island gets a canyon belt and an outer apron of open glass.
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
    const k = j * side + i
    const x = (i % (side - 1)) * stride * cell - size / 2
    const z = (j % (side - 1)) * stride * cell - size / 2
    const radius = length2D(x, wrapDelta(z, volcano.z, size))
    const start = pad ? length2D(wrapDelta(x, pad.x, size), wrapDelta(z, pad.z, size)) : size
    let sq = size * size
    for (const p of points) {
      const dx = size / 2 - Math.abs(size / 2 - Math.abs(p.x - x))
      const dz = size / 2 - Math.abs(size / 2 - Math.abs(p.z - z))
      sq = Math.min(sq, dx * dx + dz * dz)
    }
    // The crater and its switchbacks belong to the ridge field. Keep
    // the first steps beyond the flanks, clear of the summit road.
    valley[k] = Math.max(Math.sqrt(sq), volcano.radius * 1.68 - radius, 372 - start)
    coast[k] = Math.min(radius, start + .22 * size)
    if (i < side - 1 && j < side - 1 && heights[stride * (j * n + i)] > 1) dry.push(k)
  }
  dry.sort((a, b) => valley[a] - valley[b])
  const width = valley[dry[Math.floor(dry.length * .27)]] ?? 190
  const outer = dry.filter(k => valley[k] > width).sort((a, b) => coast[b] - coast[a])
  const edge = coast[outer[Math.floor(outer.length * .39)]] ?? size * .4
  for (let i = 0; i < valley.length; i++) {
    valley[i] = width - valley[i]
    coast[i] -= edge
  }
  data.fireRegions = { side, valley, coast }
  // Leave room for the district on a low plate at the inland edge
  // of the canyon. Suppress folds here, never fill a joint or move
  // a coastline. The final site must still pass the ordinary search.
  let seat = -1, best = Infinity
  if (data.settings.spaceBases === 2) for (const k of dry) {
    const i = k % side, j = Math.floor(k / side)
    if (valley[k] > -52 || coast[k] > -50 || Math.min(i, j, side - i - 1, side - j - 1) < 5) continue
    let score = Math.abs(valley[k] + 66) * .2
    for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) {
      const p = stride * ((j + v) * n + i + u)
      if (heights[p] < 6 || heights[p] > 21 || roadDist[p] < 20) score += 32
      score += Math.abs(heights[p] - 12)
    }
    if (score < best) { seat = k; best = score }
  }
  const sx = (seat % side) * stride, sz = Math.floor(seat / side) * stride
  const clearance = terraceClearance(data)
  // A folded lip crossing the shoulder obliquely can throw one wheel
  // before the other leaves the lane. Ease only breaks steeper than
  // the approach grade, leaving ordinary slopes and the coast fixed.
  const bank = heights.slice()
  const weights = { ridge: 1, canyon: 0, plains: 0 }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i
    if (heights[k] <= 0 || roadDist[k] < 10) continue
    if (clearance[k] < 32 && i > 0 && j > 0 && i < n - 1 && j < n - 1) {
      const weight = smoothstep(10, 17, clearance[k]) * smoothstep(32, 22, clearance[k])
      const low = Math.min(bank[k - 1], bank[k + 1], bank[k - n], bank[k + n], bank[k])
      const high = Math.max(bank[k - 1], bank[k + 1], bank[k - n], bank[k + n], bank[k])
      const grade = Math.max(high - bank[k], bank[k] - low) / cell
      if (grade > .25) {
        const mean = (bank[k - 1] + bank[k + 1] + bank[k - n] + bank[k + n]
          + bank[k - n - 1] + bank[k - n + 1] + bank[k + n - 1] + bank[k + n + 1]) / 8
        heights[k] += (mean - heights[k]) * weight * smoothstep(3, 8, low) * smoothstep(.25, .5, grade)
      }
    }
    const { canyon, plains } = fireRegionAt(data, i * cell - size / 2, j * cell - size / 2, weights)
    const flatten = plains * Math.min(deltas[k * 2 + 1], Math.max(0, heights[k] - 4))
    if (seat >= 0 && Math.abs(i - sx) * cell < 136 && Math.abs(j - sz) * cell < 136) {
      const rest = smoothstep(136, 82, cell * length2D(i - sx, j - sz))
        * smoothstep(5, 10, heights[k]) * smoothstep(24, 17, heights[k])
      heights[k] -= Math.max(0, heights[k] - 10) * rest * smoothstep(10, 40, clearance[k])
    }
    const free = smoothstep(20, 58, clearance[k])
    heights[k] += (canyon * deltas[k * 2] - flatten) * free
    // Cinders can settle on the beds where a fold dies out.
    data.volcanic[k] *= 1 - free * smoothstep(0, 5, flatten)
  }
}
