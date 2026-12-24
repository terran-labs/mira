/**
 * Road banks on the glaciated Alpine range (#1009, terrain.alpineGeomorph 2).
 *
 * Found on seed 894493, 24 December 2026: one gentle ramp carried the whole way from the arrival
 * pad up onto the shelves, and a road crossed it in a cut 10.5 m deep (ground 38.2 m to 27.7 m at
 * x 176, z -768). The cut's banks stood at 24 degrees, so the ramp ended at a trench and 44,523
 * cells of high ground lost their way up: reach from the pad fell from 23 percent to 0.8. Nothing
 * in the roads lays a bank back (the classic hill roads may cut 30 m), and a road in a trench
 * cuts the land in two for anyone who is not on it.
 *
 * So where a road crosses ground that was gentle before the road came, its cut and its fill lie
 * back to a grade a Buggy drives, out from the road's flat. Steep ground keeps its cuttings: a road
 * benched across a rock face is meant to have a wall above it.
 */
import type { TerrainPass } from '../generate'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { reservedLand } from '../alpineLandform'
import { glaciatedRange } from './landformPass'

const tan = (deg: number) => Math.tan(deg * Math.PI / 180)
const smooth = (a: number, b: number, x: number) => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a)
  return t * t * (3 - 2 * t)
}

/** A bank's grade. The sweep measures distance along the grid, up to 8% long, so the steepest result is near 13.5 degrees. */
const BANK_GRADE = tan(12.5)
/** Ground this gentle before the roads is laid back in full; none of it past the second number. */
const GENTLE_FROM = tan(11), GENTLE_TO = tan(17)
/** How far from a centreline a bank may run, metres (road distances are kept to 64): full to the first, none past the second. */
const REACH_FULL = 50, REACH = 62

export const alpineRoadBanksPass: TerrainPass = {
  name: 'alpineRoadBanks',
  run(data) {
    const forms = data.alpineLandforms
    const before = forms?.ground
    if (!forms || !before) return
    // The copy is this pass's alone; nothing after it should carry a megabyte of old ground.
    delete forms.ground
    if (!glaciatedRange(data.settings)) return
    const { resolution: n, cell, size, heights, roadDist } = data
    const half = size / 2
    const flat = ROAD_FLAT_HALF + 0.5 * cell
    const step = BANK_GRADE * cell, diag = step * Math.SQRT2
    // From every cell of road, the highest and lowest a bank may stand at this distance.
    const hi = new Float32Array(n * n).fill(Infinity), lo = new Float32Array(n * n).fill(-Infinity)
    let any = false
    for (let i = 0; i < hi.length; i++) if (roadDist[i] <= flat) { hi[i] = lo[i] = heights[i]; any = true }
    if (!any) return
    const relax = (i: number, a: number, b: number, c: number, d: number) => {
      const r = roadDist[i]
      if (r <= flat || r >= REACH) return
      let h = hi[a] + step, l = lo[a] - step
      if (hi[b] + step < h) h = hi[b] + step
      if (hi[c] + diag < h) h = hi[c] + diag
      if (hi[d] + diag < h) h = hi[d] + diag
      if (lo[b] - step > l) l = lo[b] - step
      if (lo[c] - diag > l) l = lo[c] - diag
      if (lo[d] - diag > l) l = lo[d] - diag
      if (h < hi[i]) hi[i] = h
      if (l > lo[i]) lo[i] = l
    }
    for (let round = 0; round < 2; round++) {
      for (let z = 1; z < n - 1; z++) for (let x = 1; x < n - 1; x++) {
        const i = z * n + x
        relax(i, i - 1, i - n, i - n - 1, i - n + 1)
      }
      for (let z = n - 2; z > 0; z--) for (let x = n - 2; x > 0; x--) {
        const i = z * n + x
        relax(i, i + 1, i + n, i + n + 1, i + n - 1)
      }
    }
    // Pads, lava, the monument, bases, caves and the lakes keep the ground they planned on.
    const { discs, channels } = reservedLand(data, { x: 0, z: 0 }, size)
    for (const lake of data.inlandLakes ?? []) discs.push({ x: lake.x, z: lake.z, radius: lake.radius + 12 })
    for (let z = 2; z < n - 2; z++) for (let x = 2; x < n - 2; x++) {
      const i = z * n + x, r = roadDist[i]
      if (r <= flat || r >= REACH) continue
      const y = heights[i]
      // Two roads at different heights with a steep slope between them: neither bank can be had.
      if (lo[i] > hi[i]) continue
      const to = y > hi[i] ? hi[i] : y < lo[i] ? lo[i] : y
      if (to === y) continue
      const slope = Math.hypot(before[i + 1] - before[i - 1], before[i + n] - before[i - n]) / (2 * cell)
      let w = (1 - smooth(GENTLE_FROM, GENTLE_TO, slope)) * (1 - smooth(REACH_FULL, REACH, r))
      if (!(w > 0)) continue
      const wx = x * cell - half, wz = z * cell - half
      // The world's edge keeps its samples, so the seam stays as it was.
      w *= smooth(2 * cell, 42 + cell, half - Math.max(Math.abs(wx), Math.abs(wz)))
      let clearance = 24
      for (const d of discs) {
        const c = Math.hypot(wx - d.x, wz - d.z) - d.radius
        if (c < clearance) clearance = c
      }
      for (const { a, b, radius } of channels) {
        const c = channelDistance(wx, wz, a, b) - radius
        if (c < clearance) clearance = c
      }
      w *= smooth(0, 24, clearance)
      if (w > 0) heights[i] = y + (to - y) * w
    }
  },
}

function channelDistance(x: number, z: number, a: { x: number; z: number }, b: { x: number; z: number }): number {
  const dx = b.x - a.x, dz = b.z - a.z, len = dx * dx + dz * dz
  const t = len > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len)) : 0
  return Math.hypot(x - a.x - dx * t, z - a.z - dz * t)
}
