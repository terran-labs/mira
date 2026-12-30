/** #816. Follow the hollow between the original source and outlet on finished ground. */
import { wrapDelta } from '../../../shared/wrap'
import { shapedGround } from '../architecture/baseFootprint'
import { planDistance, toLocal } from './caves/cavernShape'
import { ROAD_DIST_CAP, SPAWN_FLAT_RADIUS, type TerrainData, type TerrainPass } from './generate'
import { findDrops, type LavaRiverPoint, type LavaRiver } from './lava'
import { ROAD_FLAT_HALF } from './roadConstants'
import { HeightSampler } from './sampler'

const FAR = 40

type Disc = { x: number; z: number; r: number }

/** Metres to the nearest ground something stands on, 0 on it, FAR at most. A sample shapes the ground a cell away, so that far counts as footprint. */
function clearOf(data: TerrainData): (x: number, z: number, i: number) => number {
  const { size, cell } = data, near = cell * Math.SQRT2, discs: Disc[] = [], local = { s: 0, t: 0 }
  const keep = (p: { x: number; z: number }, r: number): void => { discs.push({ x: p.x, z: p.z, r: r + near }) }
  for (const p of data.layout.spawns) keep(p, SPAWN_FLAT_RADIUS + 4)
  for (const p of data.spaceBases ?? []) for (const d of shapedGround(p)) keep(d, d.r)
  if (data.monument) keep(data.monument, data.monument.radius * data.monument.scale)
  for (const p of data.architectures ?? []) keep(p, p.radius * p.scale)
  for (const p of data.arches ?? []) keep(p, p.halfSpan + 2 * p.pierRadius)
  // A spring is its pool and its mouth. The clearing the survey keeps round them, up to 45 m, is open ground.
  for (const p of data.caves ?? []) { keep(p, p.halfWidth + p.wallThick); keep({ x: p.poolX, z: p.poolZ }, p.poolRadius + 1) }
  for (const p of data.vents) keep(p, Math.max(2, p.size))
  for (const p of data.inlandLakes ?? []) keep(p, p.radius + 1)
  if (data.lava.lake) keep(data.lava.lake, data.lava.lake.radius + 1)
  for (const p of data.lava.pools) keep(p, p.radius + 1)
  for (const r of data.lava.rivers) if (r.source) keep(r.source, r.source.radius + 1)
  const ascent = data.alpineAscent
  if (ascent) for (const c of [ascent.crest, ...ascent.branches.map(b => b.turnaround)]) keep(c, c.turnRadius)
  return (x, z, i) => {
    const road = data.roadDist[i]
    let free = road >= ROAD_DIST_CAP ? FAR : Math.min(FAR, road - ROAD_FLAT_HALF - 1 - near)
    for (const d of discs) {
      if (!(free > 0)) return 0
      const dx = wrapDelta(x, d.x, size), dz = wrapDelta(z, d.z, size), far = d.r + FAR
      if (Math.abs(dx) < far && Math.abs(dz) < far) free = Math.min(free, Math.hypot(dx, dz) - d.r)
    }
    for (const c of data.caverns ?? []) {
      if (!(free > 0)) return 0
      const reach = c.clearRadius + c.length + 40
      if (Math.abs(wrapDelta(x, c.centreX, size)) > reach || Math.abs(wrapDelta(z, c.centreZ, size)) > reach) continue
      toLocal(c, c.centreX + wrapDelta(c.centreX, x, size), c.centreZ + wrapDelta(c.centreZ, z, size), local)
      free = Math.min(free, planDistance(c, local.s, local.t) - 6 - near)
    }
    return Math.max(0, free)
  }
}


type Point = LavaRiverPoint
type Room = (x: number, z: number) => number

/** The channel is already cut. Search a strip around it instead of leaving a
 * second, dry channel through the hill. State j is a signed offset in metres
 * from this station. A side slope costs the missing height on the low side. */
function trace(r: LavaRiver, g: HeightSampler, room: Room): Point[] {
  const p = r.points, n = p.length, radius = 6, states = radius * 2 + 1
  const half = r.width / 2
  const nx = new Float64Array(n), nz = new Float64Array(n)
  const cost = new Float64Array(states * n).fill(Infinity)
  const back = new Int8Array(states * n)
  cost[radius] = 0
  for (let i = 1; i < n; i++) {
    const a = p[i - 1], q = p[i], b = p[Math.min(n - 1, i + 1)]
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
    nx[i] = (a.z - b.z) / len
    nz[i] = (b.x - a.x) / len
    const stride = Math.hypot(q.x - a.x, q.z - a.z)
    const step = Math.min(3, Math.floor(stride * 0.55))
    const range = i < 2 || i >= n - 2 ? 0 : Math.min(radius, Math.max(0, Math.floor(room(q.x, q.z) - half)))
    const mid = i * states + radius
    const sample = (s: number) => g.heightAt(q.x + s * nx[i], q.z + s * nz[i])
    const bed = sample(0)
    for (let j = -range; j <= range; j++) {
      const bottom = j === 0 ? bed : sample(j)
      if (j && bottom > Math.max(q.y - 0.2, bed)) continue
      const left = sample(j - half), right = sample(j + half)
      const low = Math.min(left, right)
      const spill = Math.max(0, bottom + 0.65 - low)
      const penalty = 2 * spill + 0.5 * Math.max(0, q.y - low) + 0.12 * j * j + 0.4 * Math.abs(bed - bottom)
      for (let k = Math.max(-radius, j - step); k <= Math.min(radius, j + step); k++) {
        const prior = cost[mid - states + k]
        if (!Number.isFinite(prior)) continue
        const bend = i < 2 ? 0 : j - 2 * k + back[mid - states + k]
        const rise = bottom - g.heightAt(a.x + k * nx[i - 1], a.z + k * nz[i - 1])
        const total = prior + penalty + 2 * Math.max(0, rise) ** 2 + 0.45 * (j - k) ** 2 + 0.6 * bend * bend
        if (total < cost[mid + j]) {
          cost[mid + j] = total
          back[mid + j] = k
        }
      }
    }
  }
  const line = p.map(q => ({ ...q }))
  let offset = 0
  for (let i = n - 1; i > 0; i--) {
    line[i].x += nx[i] * offset
    line[i].z += nz[i] * offset
    offset = back[i * states + radius + offset]
  }
  return line
}

/** The lower shoulder sets a ceiling for the water. Only request a cut
 * beneath the centre, and reserve the cells supporting both shoulders. */
function trough(r: LavaRiver, g: HeightSampler, room: Room, cuts: Map<number, number>, keep: Set<number>): void {
  const { size, cell, resolution: n, heights } = g.data
  const p = r.points, half = r.width / 2
  function reserve(x: number, z: number): void {
    const i = Math.floor((x + size / 2) / cell) + n * Math.floor((z + size / 2) / cell)
    keep.add(i); keep.add(i + 1); keep.add(i + n); keep.add(i + n + 1)
  }
  for (let i = 1; i < p.length - 1; i++) {
    const a = p[i - 1], b = p[i + 1], q = p[i]
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
    const nx = (a.z - b.z) / len, nz = (b.x - a.x) / len
    const bank = (s: number) => g.heightAt(q.x + nx * s, q.z + nz * s)
    const spill = Math.min(bank(half), bank(-half))
    for (const s of [-half, half]) reserve(q.x + nx * s, q.z + nz * s)
    if (spill > q.y + 0.15 || room(q.x, q.z) < 1) continue
    const target = Math.min(spill - 0.12, g.heightAt(q.x, q.z) + 0.45)
    const x = Math.round((q.x + size / 2) / cell), z = Math.round((q.z + size / 2) / cell)
    const k = x + z * n, X = x * cell - size / 2, Z = z * cell - size / 2
    const d = Math.abs(nx * (X - q.x) + nz * (Z - q.z))
    const cut = Math.min(1, heights[k] - target + 0.38, room(X, Z) * 0.25)
    if (d < half * 0.55 && cut > (cuts.get(k) ?? 0)) cuts.set(k, cut)
  }
}

/** Sample the bed on the same spacing as drapeRiver. A bend can lift the
 * bed between stations. Solve the minimum depth there before enforcing
 * downstream flow, so the renderer need not prop the channel back up. */
function seat(r: LavaRiver, old: Point[], g: HeightSampler): void {
  const p = r.points, last = p.length - 1, half = r.width / 2
  const floor = new Float64Array(p.length)
  const desired = new Float64Array(p.length)
  const clearance = 0.17
  for (let i = 0; i <= last; i++) {
    const q = p[i], bed = g.heightAt(q.x, q.z)
    floor[i] = bed + clearance
    desired[i] = old[i].y
    if (!i || i === last) continue
    const a = p[i - 1], b = p[i + 1]
    const length = Math.hypot(b.x - a.x, b.z - a.z) || 1
    const nx = (a.z - b.z) / length, nz = (b.x - a.x) / length
    let low = Infinity
    for (const offset of [half, half + 1.25]) {
      for (const s of [-offset, offset]) low = Math.min(low, g.heightAt(q.x + s * nx, q.z + s * nz))
    }
    // Use the depth already in the rock. Leave a deeper core where the banks hold.
    const rapid = old[i - 1].y - old[i + 1].y > 0.16 * length
    if (low < old[i].y + 0.45 || rapid) {
      desired[i] = Math.min(old[i].y, Math.max(bed + 0.24, Math.min(bed + 0.55, low - 0.2)))
    }
  }
  floor[0] = old[0].y
  floor[last] = old[last].y
  for (let i = 1; i <= last; i++) {
    const a = p[i - 1], b = p[i]
    const count = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 1.25)
    let extra = 0
    for (let j = 1; j < count; j++) {
      const t = j / count
      const h = g.heightAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)
      const need = h + clearance - (floor[i - 1] * (1 - t) + floor[i] * t)
      extra = Math.max(extra, need / (i === 1 ? t : i === last ? 1 - t : 1))
    }
    if (i > 1) floor[i - 1] += extra
    if (i < last) floor[i] += extra
  }
  // The source and mouth are fixed. The backwards maximum is the lowest
  // downhill surface that clears every intermediate ridge.
  let downstream = old[last].y
  for (let i = last - 1; i > 0; i--) {
    downstream = Math.max(downstream, floor[i])
    p[i].y = Math.max(downstream, desired[i])
  }
  for (let i = 1; i < last; i++) p[i].y = Math.min(p[i].y, p[i - 1].y)
  r.drops = findDrops(p)
  const bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }
  for (const v of p) {
    bounds.minX = Math.min(bounds.minX, v.x); bounds.maxX = Math.max(bounds.maxX, v.x)
    bounds.minZ = Math.min(bounds.minZ, v.z); bounds.maxZ = Math.max(bounds.maxZ, v.z)
  }
  r.bounds = bounds
}

export const streamCutPass: TerrainPass = {
  name: 'streamCut',
  run(data) {
    const rivers = data.lava.rivers.filter(r => !r.player && r.points.length >= 3)
    if (!rivers.length) return
    const { size, cell, resolution: n, heights } = data
    const clear = clearOf(data), g = new HeightSampler(data)
    const joins = rivers.filter(r => r.tributary).map(r => r.points[r.points.length - 1])
    const room = (x: number, z: number) => {
      const i = Math.round((x + size / 2) / cell) + n * Math.round((z + size / 2) / cell)
      for (const p of joins) if (Math.abs(p.x - x) < 14 && Math.abs(p.z - z) < 14) return 0
      return Math.min(size / 2 - Math.max(Math.abs(x), Math.abs(z)) - 2 * cell, clear(x, z, i))
    }
    const cuts = new Map<number, number>(), keep = new Set<number>()
    const old = rivers.map(r => r.points)
    for (const r of rivers) {
      r.points = trace(r, g, room)
      trough(r, g, room, cuts, keep)
    }
    for (const [i, depth] of cuts) if (!keep.has(i)) heights[i] -= depth
    for (let k = 0; k < rivers.length; k++) seat(rivers[k], old[k], g)
  },
}
