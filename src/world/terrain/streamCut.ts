/** #816. Lower the water and its trough together on the finished hill.
 * The surveyed centre line, its mouths and every receiving pool stay fixed. */
import { wrapDelta } from '../../../shared/wrap'
import { shapedGround } from '../architecture/baseFootprint'
import { planDistance, toLocal } from './caves/cavernShape'
import { ROAD_DIST_CAP, SPAWN_FLAT_RADIUS, type TerrainData, type TerrainPass } from './generate'
import { findDrops, type LavaRiverPoint, type LavaRiver } from './lava'
import { smoothstep } from './noise'
import { visitNearPolyline } from './raster'
import { ROAD_FLAT_HALF } from './roadConstants'
import { HeightSampler } from './sampler'

const TALUS = 0.6, FAR = 40
const MAX_CUT = 6

type Disc = { x: number; z: number; r: number }

/** How much the ground may change `d` metres from a footprint, metres: nothing at its edge, then a cut easing into the hill. */
const toe = (d: number): number => d > 0 ? TALUS * d * d / (d + 2) : 0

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


/** Sample across each station. The lower shoulder sets the spill level.
 * Carry a low point downstream, but never past a fixed point that would
 * force the water back uphill. Ease into the cut from upstream. */
function profile(r: LavaRiver, g: HeightSampler, room: (x: number, z: number) => number): LavaRiverPoint[] {
  const p = r.points, last = p.length - 1
  const levels = p.map(v => ({ ...v }))
  const floor = new Float64Array(p.length)
  floor[0] = p[0].y
  floor[last] = p[last].y
  const half = r.width / 2
  for (let i = 1; i < last; i++) {
    const a = p[i - 1], b = p[i + 1], { x, z, y } = p[i]
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
    const nx = (a.z - b.z) / len, nz = (b.x - a.x) / len
    let spill = Infinity
    for (const sign of [-1, 1]) {
      let high = -Infinity
      for (let d = 2; d <= half + 1.5; d += 1) {
        high = Math.max(high, g.heightAt(x + sign * d * nx, z + sign * d * nz))
      }
      spill = Math.min(spill, high)
    }
    floor[i] = y - Math.min(MAX_CUT, room(x, z))
    if (spill < y + 0.25) {
      levels[i].y = Math.max(floor[i], Math.min(spill - 0.25, g.heightAt(x, z) + 0.6))
    }
  }
  for (let i = last - 1; i >= 0; i--) {
    const a = p[i], b = p[i + 1]
    floor[i] = Math.max(floor[i], floor[i + 1])
    const run = Math.hypot(b.x - a.x, b.z - a.z)
    const approach = levels[i + 1].y + Math.max(a.y - b.y, 0.38 * run)
    levels[i].y = Math.max(floor[i], Math.min(levels[i].y, approach))
  }
  for (let i = 1; i <= last; i++) levels[i].y = Math.min(levels[i].y, levels[i - 1].y)
  return levels
}

export const streamCutPass: TerrainPass = {
  name: 'streamCut',
  run(data) {
    if (!data.lava.rivers.length) return
    const { size, cell, resolution: n, heights } = data
    const clear = clearOf(data), g = new HeightSampler(data)
    const room = (x: number, z: number) => {
      const i = Math.round((x + size / 2) / cell) + n * Math.round((z + size / 2) / cell)
      return toe(Math.min(size / 2 - Math.max(Math.abs(x), Math.abs(z)), clear(x, z, i)))
    }
    const cuts = new Map<number, number>()
    for (const r of data.lava.rivers) {
      if (r.points.length < 3 || r.player) continue
      const line = profile(r, g, room)
      const half = r.width / 2
      const nearest = new Map<number, { d: number; y: number; drop: number }>()
      visitNearPolyline(data, line, false, half + 12, (i, d, k, t) => {
        if (d >= (nearest.get(i)?.d ?? Infinity)) return
        const a = line[k].y, b = line[k + 1].y
        const y = a + t * (b - a)
        const old = r.points[k].y * (1 - t) + r.points[k + 1].y * t
        nearest.set(i, { d, y, drop: old - y })
      })
      // Below the wet edge, a rounded trough. Above it a walkable talus
      // tangent to the trough, feathered into the hillside over three cells.
      for (const [i, { d, y, drop }] of nearest) {
        if (drop < 0.01) continue
        const u = Math.min(1, d / half)
        const target = y - 1.12 + 1.25 * u * u + 0.55 * Math.max(0, d - half)
        const depth = Math.min(heights[i] - target, drop + 0.6) * smoothstep(half + 12, half, d) * smoothstep(0, 0.55, drop)
        if (depth > (cuts.get(i) ?? 0)) cuts.set(i, depth)
      }
      r.points = line
      r.drops = findDrops(line)
    }
    // Only cut. Limit the difference in cut depth across neighbouring cells,
    // including those excluded for road decks, buildings and cave rock.
    for (const [i, amount] of cuts) {
      const x = (i % n) * cell - size / 2, z = Math.floor(i / n) * cell - size / 2
      cuts.set(i, Math.min(amount, room(x, z)))
    }
    const step = 0.5 * cell
    for (let k = 0; k < Math.ceil((MAX_CUT + 0.6) / step); k++) {
      let changed = false
      for (const [i, amount] of cuts) {
        const limit = Math.min(cuts.get(i - 1) ?? 0, cuts.get(i + 1) ?? 0, cuts.get(i - n) ?? 0, cuts.get(i + n) ?? 0) + step
        if (amount > limit) { cuts.set(i, limit); changed = true }
      }
      if (!changed) break
    }
    for (const [i, depth] of cuts) heights[i] -= depth
    // Keep restored hill patches flush outside the protected cave footprint.
    for (const { ground: patch } of data.caverns ?? []) for (let z = 0; z < patch.nz; z++) for (let x = 0; x < patch.nx; x++) {
      const i = (patch.iz0 + z) * n + patch.ix0 + x, k = z * patch.nx + x
      const cut = cuts.get(i)
      if (cut && Math.abs(patch.heights[k] - heights[i] - cut) < 0.001) patch.heights[k] = heights[i]
    }
  },
}
