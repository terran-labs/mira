/** Study #1999. Follow a low saddle from a spring to a receiving lake.
 * Plan on the old reservations, then seat the bed on the collision grid. */
import type { Country } from './fireSinksStudy'
import type { TerrainData } from './generate'
import { length2D, perlin, smoothstep, subSeed } from './noise'

type Point = { x: number; z: number }
type Basin = Country['basins'][number]
type Floor = {
  country: Country
  space: Float32Array
  quiet: Float32Array
  keep: Uint8Array
  wet: Uint8Array
  free: Float32Array
  at: (x: number, z: number) => number
  bound: (p: Point, r: number, write: (k: number, x: number, z: number) => void) => void
}

export function makeStudyRiver(d: TerrainData, floor: Floor) {
  const { country, space, quiet, at, free, keep, wet, bound } = floor
  const { heights: h, roadDist: road, size } = d,
    half = size / 2
  const side = 128,
    pitch = size / side,
    N = side * side
  const wrap = (u: number) => u - size * Math.floor(u / size + 0.5)
  const point = (k: number) => ({ x: (k % side) * pitch - half, z: Math.floor(k / side) * pitch - half })
  const gap = (a: Point, b: Point) => length2D(wrap(a.x - b.x), wrap(a.z - b.z))
  const lookup = new Uint32Array(N),
    room = new Float32Array(N),
    blocked = new Uint8Array(N)
  const salt = subSeed(d.seed, 19999)
  for (let k = 0; k < N; k++) {
    const p = point(k),
      v = at(p.x, p.z)
    lookup[k] = v
    room[k] = Math.min(space[v], quiet[v])
    if (room[k] < 30) continue
    for (let i = 0; i < country.basins.length; i++) {
      const b = country.basins[i]
      if (gap(b, p) < b.radius + 33) blocked[k] = i + 1
    }
  }
  const queue = new Int32Array(N),
    next = new Int32Array(N),
    length = new Float32Array(N),
    cost = new Float32Array(N)
  const offsets = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ]
  let best = Infinity,
    path: Point[] = [],
    lake = 0
  // Search back from every usable side of each bowl, keeping the
  // shallow lane free. No river can cross another lake or a deep roof.
  function search(b: Basin, i: number) {
    let tail = 0,
      head = 0
    next.fill(-2)
    for (let k = 0; k < N; k++) {
      if (blocked[k] !== i + 1 || room[k] < 33) continue
      const p = point(k),
        r = gap(p, b)
      if (r < b.radius + 5 || r > b.radius + pitch + 6) continue
      const dx = wrap(p.x - b.x),
        dz = wrap(p.z - b.z)
      if (dx * b.shelfX + dz * b.shelfZ > (b.radius > 108 ? -0.85 : 0.35) * r) continue
      next[k] = -1
      length[k] = r - b.radius + 10
      cost[k] = 0
      queue[tail++] = k
    }
    let source = -1
    while (head < tail) {
      const k = queue[head++],
        x = k % side,
        z = Math.floor(k / side)
      const dist = length[k],
        height = h[lookup[k]]
      if (dist > 450 && height > b.surface + 10) {
        const score =
          cost[k] / dist +
          Math.abs(dist - 595) * 0.018 +
          Math.abs(height - b.surface - dist * 0.043) * 0.23 +
          Math.max(0, 55 - room[k]) * 0.16
        if (score < best) {
          best = score
          source = k
        }
      }
      if (dist >= 738) continue
      for (let j = 0; j < 8; j++) {
        const [u, v] = offsets[j]
        const a = ((x + u + side) % side) + side * ((z + v + side) % side)
        if (next[a] !== -2 || room[a] < 32 || (blocked[a] && blocked[a] !== i + 1)) continue
        if (blocked[a] === i + 1 && gap(point(a), b) < b.radius + 4) continue
        const step = pitch * (j < 4 ? 1 : Math.sqrt(2))
        length[a] = dist + step
        cost[a] =
          cost[k] + step * (Math.abs(h[lookup[a]] - b.surface - length[a] * 0.043) + Math.max(0, 44 - room[a]) * 0.6)
        next[a] = k
        queue[tail++] = a
      }
    }
    if (source < 0) return
    lake = i
    const line: Point[] = []
    let p = point(source)
    for (let k = source; k >= 0; k = next[k]) {
      const q = point(k)
      p = { x: p.x + wrap(q.x - p.x), z: p.z + wrap(q.z - p.z) }
      line.push(p)
    }
    const dx = wrap(b.x - p.x),
      dz = wrap(b.z - p.z),
      r = length2D(dx, dz)
    const t = 1 - (b.radius - 10) / r
    line.push({ x: p.x + t * dx, z: p.z + t * dz })
    path = line
  }
  country.basins.forEach(search)
  if (path.length < 2) return

  // Round the lattice turns and let the bends wander only as far
  // as the free space on either side permits.
  const blend = (p: Point, q: Point, t: number) => ({ x: p.x + t * (q.x - p.x), z: p.z + t * (q.z - p.z) })
  path = path.map((p, j) => {
    if (!j || j >= path.length - 2) return p
    const a = path[j - 1],
      b = path[j + 1],
      dx = b.x - a.x,
      dz = b.z - a.z
    const v = at(p.x, p.z),
      drift = Math.min(32, Math.min(space[v], quiet[v]) - 21)
    const amplitude = (perlin(p.x / 60, p.z / 60, salt) * drift) / (length2D(dx, dz) || 1)
    return { x: p.x - amplitude * dz, z: p.z + amplitude * dx }
  })
  for (let pass = 0; pass < 2; pass++) {
    const line = [path[0]]
    for (let i = 1; i < path.length; i++) {
      line.push(blend(path[i - 1], path[i], 0.25), blend(path[i - 1], path[i], 0.75))
    }
    line.push(path[path.length - 1])
    path = line
  }
  let run = 0
  const distances = path.map((p, i) => {
    if (i) run += gap(path[i - 1], p)
    return run
  })
  const b = country.basins[lake],
    start = path[0]
  const climb = Math.max(8, Math.min(run * 0.067, h[at(start.x, start.z)] - b.surface - 1))
  const halfWidth = 5.6 + (1.3 * (salt >>> 0)) / 4294967296
  const points = path.map((p, j) => ({ ...p, y: b.surface + climb * (1 - distances[j] / run) }))
  const crossings = [run * 0.32, run * 0.71]
  country.streams.push({
    basin: lake,
    points,
    halfWidth,
    crossings: crossings.map((t) => points[distances.findIndex((a) => a >= t)]),
  })

  // Estimate curvature over about 40 m, longer than a single cell
  // wobble. Keep the hollow of the bend and both approaches to each
  // ford clear. The outward normal points towards the eroded wall.
  const bends = []
  for (let j = 5; j < points.length - 5; j++) {
    const p = points[j],
      a = points[j - 5],
      b = points[j + 5],
      distance = distances[j]
    if (distance < 44 || run - distance < 69 || crossings.some((t) => Math.abs(distance - t) < 58)) continue
    const u = b.x - a.x,
      v = b.z - a.z,
      length = length2D(u, v)
    if (!length) continue
    const bow = ((p.z - a.z) * u - (p.x - a.x) * v) / length
    const side = bow < 0 ? -1 : 1
    const dx = (-side * v) / length,
      dz = (side * u) / length
    const k = at(p.x + 20 * dx, p.z + 20 * dz)
    if (space[k] < 12 || quiet[k] < 12) continue
    bends.push({ ...p, dx, dz, side, distance, bend: Math.abs(bow) })
  }
  bends.sort((a, b) => b.bend - a.bend)
  for (const { bend, ...bank } of bends) {
    if (country.banks.length === 4 || bend < 0.8) break
    if (country.banks.some((p) => gap(p, bank) < 76)) continue
    country.banks.push({ ...bank, rise: Math.min(6.4, 4.7 + 0.25 * bend) })
  }

  // One write per vertex, using the nearest projected stream segment.
  // The two fords rise to 36 cm below the free surface.
  const end = points[points.length - 1],
    dx = wrap(b.x - end.x),
    dz = wrap(b.z - end.z)
  const line = [...points, { x: end.x + dx * 0.75, z: end.z + dz * 0.75, y: b.surface }]
  const reach = new Float32Array(h.length).fill(60),
    water = new Float32Array(h.length),
    along = new Float32Array(h.length)
  const cells: number[] = []
  for (let j = 1; j < line.length; j++) {
    const a = line[j - 1],
      p = line[j],
      u = p.x - a.x,
      v = p.z - a.z
    const squared = u * u + v * v
    if (!squared) continue
    const len = Math.sqrt(squared)
    bound(a, 44 + len, (k, x, z) => {
      const t = Math.max(0, Math.min(1, (x * u + z * v) / squared))
      const r = length2D(x - u * t, z - v * t)
      if (r >= reach[k] || r > 44) return
      if (reach[k] === 60) cells.push(k)
      reach[k] = r
      water[k] = a.y + t * (p.y - a.y)
      along[k] = (u * z < v * x ? -1 : 1) * (distances[j - 1] + t * len)
    })
  }
  for (const k of cells) {
    const r = reach[k],
      u = Math.abs(along[k]),
      q = water[k]
    if (!free[k] || road[k] < 12 || quiet[k] === 0) continue
    const ford = 1 - smoothstep(8, 26, Math.min(Math.abs(u - crossings[0]), Math.abs(u - crossings[1])))
    const depth = 1.67 - 1.31 * ford
    const f = Math.min(1, r / halfWidth)
    let y = q - depth * (1 - f * f) + Math.max(0, r - halfWidth) * (0.28 - 0.14 * ford)
    const clear = smoothstep(0, 19, quiet[k]) * smoothstep(12, 24, road[k]) * free[k]
    const original = h[k]
    y = original + (y - original) * smoothstep(44, 11, r)
    // The same projection feeds both banks. Leave the bed, its adjacent
    // triangles and the crossing grades alone. Round the upstream end
    // into a driveable ramp, with a low gravel bar across the stream.
    if (r > halfWidth + 4 && space[k] >= 4) {
      for (const bank of country.banks) {
        const t = u - bank.distance
        if (Math.abs(t) >= 36) continue
        const edge = r - halfWidth
        const side = along[k] * bank.side > 0
        const toe = 5 + 1.6 * perlin(t / 13, 0, salt)
        const rise = side ? bank.rise * smoothstep(toe, toe + 7, edge) : 0
        const shape = q + 1.2 + 0.065 * (edge - 4) + rise
        const w = smoothstep(4, 7, edge) * smoothstep(30, 16, edge) * smoothstep(36, 12, Math.abs(t))
        if (side && w > 0.12 && clear > 0.5) country.faces.push(k)
        y += (shape - y) * w * smoothstep(4, 12, space[k])
      }
    }
    if (u > run - 13) y = Math.min(y, h[k])
    h[k] += (y - original) * clear
    keep[k] = 1
    if (r <= halfWidth + 4) wet[k] = 1
  }
}
