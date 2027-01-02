/** Oceanless Fire, study #1999. Plan against the original world, then
 * replace the seabed. No new random draws in the existing pass sequence. */
import type { TerrainData, TerrainPass } from './generate'
import { worldGravity } from '../../../shared/params'
import { findDrops } from './lava'
import { outcrop } from './obsidianBlades/layout'
import { rootClear } from './obsidianBlades/ramps'
import { HeightSampler } from './sampler'
import { carveHighGround, rollingSoil, type SoilRise } from './fireHighGround'
import { makeStudyRiver } from './fireStudyStream'
import { launchCorridor, touchesLaunch, type LaunchCorridor } from './launchCorridor'
import { KIND_VOLCANIC, massifArchetype, type TerrainSettings } from './settings'
import { length2D, perlin, pperlin, rng, smoothstep as ease, subSeed } from './noise'
import { makeCountry, reserves, runUp, type Mix, type Site } from './fireCountryStudy'

type XZ = { x: number; z: number }
type Axis = { dx: number; dz: number }
type Point = XZ & { y: number }
type Mouth = Point & Axis
type Sink = XZ & { radius: number; floor: number; rim: number; mouth: Mouth; exit: Point[] }
type Deep = {
  from: number
  to: number
  a: Mouth
  b: Mouth
  roof: XZ & Axis & { width: number; length: number; low: number; high: number }
  shaft: XZ & { radius: number }
  root: XZ & { radius: number }
}
type Basin = XZ & { radius: number; surface: number; floor: number; shelfX: number; shelfZ: number; entry: number }
type Stream = { basin: number; halfWidth: number; points: Point[]; crossings: Point[] }
export interface Country {
  sinks: Sink[]
  deeps: Deep[]
  basins: Basin[]
  streams: Stream[]
  corridors: LaunchCorridor[]
  banks: (Mouth & { distance: number; side: number; rise: number })[]
  rises: SoilRise[]
  caps: (XZ & { radius: number; top: number })[]
  faces: number[]
}
const sq = (v: number) => v * v
const dist = (v: number, size: number) => v - size * Math.floor(v / size + 0.5)
const cardinal = [
  { dx: 1, dz: 0 },
  { dx: 0, dz: 1 },
  { dx: -1, dz: 0 },
  { dx: 0, dz: -1 },
]
const SPAN = 450,
  WIDTH = 220

/** Metres to the nearest blocked sample. A conservative chessboard
 * metric includes the four corners of a square apron and wraps both axes. */
function clearance(mask: Uint8Array, n: number, step: number) {
  const m = n - 1
  // Compute in whole cells. The second sweep carries short paths
  // through the tile edges in both directions, including the corners.
  const field = new Uint16Array(n * n)
  for (let k = 0; k < field.length; k++) if (!mask[k]) field[k] = m
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < m; j++) {
      const row = j * n,
        prev = j ? row - n : (m - 1) * n
      for (let i = 0; i < m; i++) {
        const k = row + i
        if (!field[k]) continue
        const l = i ? i - 1 : m - 1,
          r = i + 1 < m ? i + 1 : 0
        const v = 1 + Math.min(field[row + l], field[prev + l], field[prev + i], field[prev + r])
        if (v < field[k]) field[k] = v
      }
    }
    for (let j = m - 1; j >= 0; j--) {
      const row = j * n,
        prev = j < m - 1 ? row + n : 0
      for (let i = m - 1; i >= 0; i--) {
        const k = row + i
        if (!field[k]) continue
        const l = i ? i - 1 : m - 1,
          r = i + 1 < m ? i + 1 : 0
        const v = 1 + Math.min(field[row + r], field[prev + l], field[prev + i], field[prev + r])
        if (v < field[k]) field[k] = v
      }
    }
  }
  const f = new Float32Array(n * n)
  for (let k = 0; k < f.length; k++) f[k] = field[k] * step
  return f
}

// Only the broad noise fields use this interpolation. The cuts, lips,
// wet outlines and soil thresholds are all evaluated on the actual grid.
function expandField(front: Float32Array, side: number, coarse: number) {
  const m = side * coarse,
    n = m + 1,
    edge = new Float32Array(n * n)
  for (let j = 0; j < m; j++) {
    const y = Math.floor(j / coarse),
      row = y * side,
      down = y + 1 === side ? 0 : row + side
    const t = j / coarse - y
    for (let i = 0; i < side; i++) {
      const right = i + 1 === side ? 0 : i + 1
      const a = front[row + i] + t * (front[down + i] - front[row + i])
      const b = front[row + right] + t * (front[down + right] - front[row + right])
      const first = j * n + i * coarse
      for (let v = 0; v < coarse; v++) edge[first + v] = a + ((b - a) * v) / coarse
    }
  }
  return edge
}

function regionalNoise(d: TerrainData, seed: number, octaves: number) {
  const m = d.resolution - 1,
    stride = Math.max(1, Math.floor(16 / d.cell))
  const coarse = m % stride ? 1 : stride,
    side = m / coarse
  const values = new Float32Array(side * side)
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      values[j * side + i] = pperlin((i * octaves) / side, (j * octaves) / side, seed, octaves, octaves)
    }
  return expandField(values, side, coarse)
}

const direction = (x: number, z: number) => {
  const length = length2D(x, z) || 1
  return { dx: x / length, dz: z / length }
}

function pressureRidges(
  d: TerrainData,
  apron: Float32Array,
  free: Float32Array,
  space: Float32Array,
  inland: Float32Array,
  bending: Float32Array,
) {
  const { size, cell, resolution: n, seed } = d
  const m = n - 1,
    N = apron.length,
    half = size / 2
  const ix = (v: number) => Math.floor((dist(v + cell * 0.5, size) + half) / cell)
  const pressure = new Float32Array(N)
  // Bin eligible columns by row and duplicate the indices at the seam.
  const cols = new Uint16Array(2 * m * m),
    limits = new Uint32Array(m + 1)
  let total = 0, minBend = 0, maxBend = 0
  for (let j = 0; j < m; j++) {
    limits[j] = total
    for (let i = 0; i < m; i++) {
      const k = j * n + i
      const ramp = ease(0, 23, apron[k])
      free[k] *= ramp
      // Lift exposed shoulders. Compressing the lower slopes would bring
      // back the smooth ring of the old shore at the feet of these ridges.
      if (d.heights[k] > 27 && inland[k] < 90 && free[k]) {
        const relief = ease(90, 18, inland[k]) * free[k] * ease(12, 22, d.roadDist[k])
        d.heights[k] += relief * 7 * ease(27, 54, d.heights[k])
      }
      if (inland[k] >= 90 || !ramp || space[k] < 6) continue
      cols[total++] = i
      bending[k] += 18 * (1 - ease(8, 72, apron[k]))
      minBend = Math.min(minBend, bending[k])
      maxBend = Math.max(maxBend, bending[k])
    }
    const end = total
    for (let i = limits[j]; i < end; i++) cols[total++] = cols[i] + m
  }
  limits[m] = total
  // Each bit marks a fold that can reach an eight metre patch. Expand
  // across by the greatest slope of the quadratic and evaluate only
  // those candidates on the full height grid, including the lee.
  const candidates = new Uint8Array(72 * 144)
  const extent = Math.floor(366 / cell)
  const leftEdge = new Int32Array(2 * extent + 1)
  const rightEdge = new Int32Array(leftEdge.length)
  // Visit each cooling tongue once. Within it, a traveller crosses
  // several unevenly spaced crests, then a break before the next field.
  const ridges = rng(subSeed(seed, 19929))
  const pitch = size / 9
  for (let j = 0; j < 9; j++)
    for (let i = 0; i < 9; i++) {
      const x = (i + 0.14 + 0.72 * ridges()) * pitch - half,
        z = (j + 0.14 + 0.72 * ridges()) * pitch - half
      const { dx, dz } = direction(ridges() - 0.5, ridges() - 0.5)
      const count = 4 + Math.floor(3 * ridges())
      const arc = (ridges() - 0.5) * 0.0029,
        slope = (ridges() - 0.5) * 0.24
      let shift = -106 + 32 * ridges()
      const folds = []
      for (let r = 0; r < count; r++) {
        if (r) shift += 25 + 18 * ridges() + (ridges() < 0.18 ? 77 * ridges() : 0)
        const length = 156 + 102 * ridges(),
          tall = 7.2 + 2.5 * ridges()
        const bow = arc + 0.0004 * (ridges() - 0.5),
          tip = 48 * (ridges() - 0.5)
        const tilt = slope * (r - count * 0.5) * 0.4 + 0.002 * tip
        const fork = ridges() < 0.26 ? 1 : 0
        folds.push({ length, tall, bow, tip, tilt, fork, shift })
      }
      candidates.fill(0)
      const cz = ix(z), first = ix(x) - extent
      const left = first < 0 ? first + m : first
      const origin = x + half + (first < 0 ? size : 0)
      const z0 = dist(cz * cell - half - z, size)
      leftEdge.fill(2 * m)
      rightEdge.fill(-1)
      for (let r = 0; r < count; r++) {
        const f = folds[r]
        for (let i = 0; i < 72; i++) {
          const v = i * 8 - 284 - f.tip
          if (Math.abs(v) > f.length + 4) continue
          const crest = f.shift + f.bow * v * v + f.tilt * v
          // |2*bow*v + tilt| stays below 1.06 for a live fold.
          const lo = Math.floor((crest - 23 - 5 + 320) / 8)
          const hi = Math.floor((crest + (f.fork ? 48 : 14) + 5 + 320) / 8)
          for (let u = Math.max(lo, 0); u <= hi && u < 144; u++) candidates[i * 144 + u] |= 1 << r
          // Project this band back into height rows, including every
          // bend. Skip the empty corners of the 732 m search square.
          const low = lo * 8 - 320 - maxBend, high = (hi + 1) * 8 - 320 - minBend
          const centre = (high + low) / 2, span = (high - low) / 2
          const ax = (origin + centre * dx - (i * 8 - 284) * dz) / cell
          const az = extent + (centre * dz + (i * 8 - 284) * dx - z0) / cell
          const rx = (span * Math.abs(dx) + 4 * Math.abs(dz)) / cell
          const rz = (span * Math.abs(dz) + 4 * Math.abs(dx)) / cell
          const start = Math.max(left, Math.floor(ax - rx)), end = Math.min(left + extent * 2, Math.ceil(ax + rx))
          for (let row = Math.max(0, Math.floor(az - rz)); row <= Math.min(extent * 2, Math.ceil(az + rz)); row++) {
            leftEdge[row] = Math.min(leftEdge[row], start)
            rightEdge[row] = Math.max(rightEdge[row], end)
          }
        }
      }
      for (let y = cz - extent; y <= cz + extent; y++) {
        const start = leftEdge[y - cz + extent], end = rightEdge[y - cz + extent]
        if (start > end) continue
        const row = y - m * Math.floor(y / m),
          b = dist(y * cell - half - z, size)
        let a0 = limits[row],
          a1 = limits[row + 1]
        while (a0 < a1) {
          const mid = (a0 + a1) >>> 1
          if (cols[mid] < start) a0 = mid + 1
          else a1 = mid
        }
        for (let slot = a0; slot < limits[row + 1]; slot++) {
          const col = cols[slot]
          if (col > end) break
          const k = row * n + (col < m ? col : col - m)
          const a = col * cell - origin
          const along = a * dx + b * dz + bending[k],
            across = b * dx - a * dz
          if (Math.abs(across) >= 282 || along < -320 || along >= 832) continue
          let bits = candidates[Math.floor((across + 288) / 8) * 144 + Math.floor((along + 320) / 8)]
          if (!bits) continue
          let peak = 0
          for (; bits; bits &= bits - 1) {
            const f = folds[31 - Math.clz32(bits & -bits)]
            const v = across - f.tip
            if (Math.abs(v) >= f.length) continue
            const turn = along - f.shift - f.bow * v * v - f.tilt * v
            if (turn < -23 || turn > (f.fork ? 48 : 14)) continue
            const branch = f.fork ? ease(-30, 130, v) * 34 : 0
            const distance = turn > branch * 0.5 ? turn - branch : turn
            const amount = 1 - Math.abs(distance) / (distance > 0 ? 14 : 23)
            if (amount <= 0) continue
            const height = ease(f.length, f.length * 0.62, Math.abs(v)) * f.tall * amount * (0.43 + 0.57 * amount)
            if (height > peak) peak = height
          }
          if (peak > pressure[k]) {
            peak *= ease(360, 286, Math.max(Math.abs(a), Math.abs(b)))
            if (peak > pressure[k]) pressure[k] = peak
          }
        }
      }
    }
  for (let k = 0; k < N; k++)
    if (pressure[k]) pressure[k] *= ease(0, 23, apron[k]) * ease(5, 21, space[k]) * ease(90, 22, inland[k])
  return pressure
}

export function newLand(d: TerrainData, mix: Mix) {
  const { size, resolution: n, cell, heights: h, roadDist: road, seed } = d
  const half = size / 2,
    m = n - 1,
    old = h.slice(),
    N = h.length
  const ix = (v: number) => Math.floor((dist(v + cell * 0.5, size) + half) / cell)
  const at = (x: number, z: number) => ix(z) * n + ix(x)
  const off = (p: XZ & Axis, u: number, v: number) => ({
    x: dist(p.x + u * p.dx - v * p.dz, size),
    z: dist(p.z + u * p.dz + v * p.dx, size),
  })
  const start = d.spaceBases?.[0]?.featured ?? d.layout.spawns[0]
  const gap = (a: XZ, b: XZ) => length2D(dist(a.x - b.x, size), dist(a.z - b.z, size))
  const { free, ground, terminal } = reserves(d, true)
  fireSinksStudy.onStage?.('reservations')
  const stop = new Uint8Array(N),
    shore = new Uint8Array(N)
  for (let k = 0; k < N; k++) {
    if (free[k] < 0.7 || road[k] < 16 || old[k] > 68) stop[k] = 1
    if (old[k] >= 0) shore[k] = 1
  }
  const space = clearance(stop, n, cell)
  const sea = clearance(shore, n, cell)
  for (let k = 0; k < N; k++) shore[k] = 1 - shore[k]
  const inland = clearance(shore, n, cell)
  fireSinksStudy.onStage?.('clearance')
  const country: Country = { sinks: [], deeps: [], basins: [], streams: [], corridors: [], banks: [], rises: [], caps: [], faces: [] }
  const protectedLand = new Uint8Array(N)
  const noise = subSeed(seed, 1999)
  const draws = rng(subSeed(seed, 19991))
  const nearRadius = 46 + Math.floor(10 * draws())
  const hotCount = draws() < 0.35 ? 2 : 3
  const lakeCount = 3 + Math.floor(3 * draws())
  const sinkCount = 4 + Math.floor(3 * draws())
  const bound = (p: XZ, r: number, write: (k: number, x: number, z: number) => void) => {
    const ex = Math.floor(r / cell) + 2,
      cx = ix(p.x),
      cz = ix(p.z)
    for (let j = cz - ex; j <= cz + ex; j++) {
      const row = (j - m * Math.floor(j / m)) * n,
        z = dist(j * cell - half - p.z, size)
      if (z * z > r * r) continue
      const reach = Math.floor(Math.sqrt(r * r - z * z) / cell) + 1
      const origin = dist(cx * cell - half - p.x, size)
      let index = cx - reach
      if (index < 0) index += m
      for (let i = -reach; i <= reach; i++) {
        const x = origin + i * cell
        if (x * x + z * z <= r * r) write(row + index, x, z)
        if (++index === m) index = 0
      }
    }
  }
  const bearing = rng(subSeed(seed, 20203))

  function pair() {
    const tilt = (bearing() > 0.5 ? -1 : 1) * (0.19 + 0.51 * bearing())
    const bearings = [direction(1, tilt), direction(-tilt, 1)]
    let best = -Infinity,
      site: (XZ & Axis) | undefined
    for (let j = 0; j < m; j += 8)
      for (let i = 0; i < m; i += 8) {
        if (space[j * n + i] < 110) continue
        const x = i * cell - half,
          z = j * cell - half
        for (const axis of bearings) {
          const edge = Math.max(Math.abs(x) + Math.abs(axis.dx) * 345, Math.abs(z) + Math.abs(axis.dz) * 345)
          const penalty = Math.max(0, edge - half + 156) * 0.45
          // Both halves together contribute at most 56 dry samples of
          // 100 m. No other sample can improve the tightest roof fit.
          if (space[j * n + i] - 112 + 28 - penalty <= best) continue
          let fit = Infinity,
            dry = 0
          // Each sample guards half the width of the roof and both
          // openings. Beyond the rim leave a narrower descending route.
          for (const sign of [-1, 1])
            for (let s = 0; s <= 540; s += 20) {
              const k = at(x + sign * s * axis.dx, z + sign * s * axis.dz)
              const width = s < 250 ? 112 : s < 410 ? 94 : s < 440 ? 70 : 24
              fit = Math.min(fit, space[k] - width)
              dry += Math.min(100, sea[k])
            }
          // Keep the first study's long tunnel inside the central tile.
          const score = fit + dry * 0.005 - penalty
          if (score > best) {
            best = score
            site = { x, z, ...axis }
          }
        }
      }
    if (!site) return
    const a = { ...off(site, -SPAN / 2, 0), dx: site.dx, dz: site.dz, y: 12 }
    const b = { ...off(site, SPAN / 2, 0), dx: -site.dx, dz: -site.dz, y: 6 }
    const roof = { ...site, width: WIDTH, length: SPAN, low: 52, high: 52 }
    const shaft = { ...off(a, 213, -38), radius: 8 }
    const root = { ...off(a, 318, -58), radius: 17 }
    country.deeps.push({ from: 0, to: 1, a, b, roof, shaft, root })
    return { best, a, b }
  }
  const plan = pair()
  if (!plan) throw new Error('No sheltered roof on this study world')
  const deep = country.deeps[0]
  const bending = new Float32Array(N)
  fireSinksStudy.onStage?.('cavePlan')
  const shelves = regionalNoise(d, noise, 6),
    lobes = regionalNoise(d, noise + 1, 15)
  const tongues = regionalNoise(d, seed, 43)
  // The clearance metric protects square reservations, but stamping
  // those distances into the height field would carve square shelves.
  // Sample four diagonal neighbours and fade the correction at the toe.
  function soften(i: number, j: number, field: Float32Array, k: number) {
    const left = i < 5 ? i + m - 5 : i - 5,
      right = i + 5 >= m ? i + 5 - m : i + 5
    const top = (j < 5 ? j + m - 5 : j - 5) * n,
      bottom = (j + 5 >= m ? j + 5 - m : j + 5) * n
    const avg = (field[top + left] + field[top + right] + field[bottom + left] + field[bottom + right]) * 0.25
    return field[k] + (avg - field[k]) * 0.67 * ease(0, 28, field[k])
  }
  // The lower old lava channel and its hottest banks keep their bed.
  // Periodic pressure benches rise well beyond the original shoreline.
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const k = j * n + i
      if (inland[k] >= 90 || !free[k] || road[k] < 11) continue
      const a = shelves[k],
        b = lobes[k]
      bending[k] = 17 * a + 9 * b
      const f = a + 0.26 * b
      const shelf = ease(-0.47, -0.17, f) + ease(0.07, 0.42, f)
      const y = 24 + 22 * shelf + 16 * f + 5 * b
      // Send pressure tongues across the old waterline and up onto
      // the island. A low swale or shoulder can cross in either direction.
      const cross = ease(94, 19, inland[k])
      const lobe = 7 + 14 * ease(-0.47, 0.57, 0.76 * b + 0.38 * a)
      const distance = sea[k] ? soften(i, j, sea, k) : -inland[k]
      const fill = Math.min(y, Math.max(lobe * 0.52, lobe + distance * (0.43 + 0.09 * b)))
      const rise = Math.max(Math.min(5 + 3 * b, fill), Math.min(fill, soften(i, j, space, k) * (0.55 + 0.07 * a)))
      const weight = free[k] * ease(11, 21, road[k])
      const offset =
        old[k] < 0 ? rise - old[k] : cross * (Math.max(rise - old[k], 0) + (lobe * 0.22 - 1.3) * ease(0, 27, inland[k]))
      const hummock = ease(65, 9, Math.max(inland[k], sea[k])) * (3.6 + 6.4 * tongues[k])
      h[k] += (offset + hummock) * weight
    }
  fireSinksStudy.onStage?.('seabed')
  function protect(p: XZ, r: number) {
    bound(p, r, (k) => {
      protectedLand[k] = 1
    })
  }
  // Only the last few metres of an estuary can open into a receiver.
  // Preserve the old river bed and exclude every other reservation.
  const receivers = new Set<XZ>()
  // The terminal cell is already seated at the river's free surface.
  // Grow its receiver on the downstream side, never move the channel.
  for (const r of d.lava.rivers)
    if (r.seaMouth) {
      const tip = r.points[r.points.length - 1],
        prev = r.points[Math.max(0, r.points.length - 4)]
      const du = dist(tip.x - prev.x, size),
        dv = dist(tip.z - prev.z, size),
        len = length2D(du, dv) || 1
      const axis = { x: tip.x, z: tip.z, dx: du / len, dz: dv / len }
      const radius = 36 + Math.floor(18 * draws())
      const body = { ...off(axis, 30, 0), surface: tip.y, radius }
      receivers.add(body)
      r.pool = body
      delete r.seaMouth
      d.lava.pools.push(body)
      if (d.lava.pools.length < hotCount) {
        // In a one-outlet world the feeder crosses a field of vents.
        // Give it a second, separate hot pool on the low side.
        let best = -Infinity,
          place = off(axis, 110, 0)
        for (const u of [60, 90, 120])
          for (const v of [-90, 0, 90]) {
            const p = off(axis, u, v),
              k = at(p.x, p.z)
            if (gap(body, p) < radius + 50 || space[k] < 36) continue
            const score = Math.min(48, space[k]) - old[k] * 0.5 - gap(p, body) * 0.15
            if (score > best) {
              place = p
              best = score
            }
          }
        const other = {
          ...place,
          surface: Math.max(2, h[at(place.x, place.z)] - 3),
          radius: 24 + Math.floor(12 * draws()),
        }
        receivers.add(other)
        d.lava.pools.push(other)
      }
    }
  for (const p of d.lava.pools) {
    protect(p, p.radius + 34)
    const salt = subSeed(noise, 110 + d.lava.pools.indexOf(p))
    const mouth = d.lava.rivers.find((r) => r.pool === p)?.points.at(-1)
    // Drain a single tongue along the lowest bank, keeping its toe
    // within the hot pool's indexed extent.
    let outlet = cardinal[0],
      low = Infinity
    for (const q of cardinal) {
      const v = off({ ...p, ...q }, p.radius + 8, 0)
      const y = h[at(v.x, v.z)] + (mouth && gap(mouth, v) < 30 ? 32 : 0)
      if (y < low) {
        low = y
        outlet = q
      }
    }
    bound(p, p.radius + 62, (k, x, z) => {
      const u = x * outlet.dx + z * outlet.dz,
        v = z * outlet.dx - x * outlet.dz
      const run = Math.max(0, u)
      const toe = length2D(u - 0.54 * run, v + 0.23 * run)
      ground[k] *= ease(p.radius - 2, p.radius + 19, toe + 9 * perlin(u / 23, v / 18, salt))
    })
    // Preserve existing feeder levels and their open throats. Broken
    // inward ledges cool in shallow lava, leaving a crooked wet edge.
    const lip = (x: number, z: number) => {
      const r = length2D(x, z)
      const open = mouth ? ease(12, 23, length2D(p.x + x - mouth.x, p.z + z - mouth.z)) : 1
      const fold = perlin(x / 21, z / 32, salt)
      const lobe = perlin(x / 49, z / 41, salt + 1)
      const split = ease(0.54, 0.14, length2D(x / p.radius - 0.59, z / p.radius - 0.28))
      const spill =
        ease(0.05, 0.6, (x * outlet.dx + z * outlet.dz) / p.radius) *
        ease(15, 4, Math.abs(z * outlet.dx - x * outlet.dz + 6 * fold))
      const shore = 0.89 + open * Math.min(0, 0.39 * fold + 0.52 * lobe - 0.21 - 0.31 * split)
      const y = p.surface + (r - p.radius * shore) * 0.3
      return y + spill * (p.surface + 0.22 * (r - 0.94 * p.radius) - y)
    }
    if (!receivers.has(p)) {
      bound(p, p.radius, (k, x, z) => {
        const edge = length2D(x, z) / p.radius
        if (road[k] < 12 || edge < 0.3) return
        const change = lip(x, z) - h[k]
        h[k] +=
          (mouth && gap(mouth, { x: p.x + x, z: p.z + z }) < 13 ? Math.max(0, change) : change) *
          ease(0.3, 0.59, edge) *
          ease(1, 0.84, edge)
      })
      continue
    }
    bound(p, p.radius + 32, (k, x, z) => {
      if (road[k] < 12 || !terminal[k]) return
      const r = length2D(x, z)
      const y = Math.max(p.surface - 5 + sq(r / p.radius), lip(x, z))
      const blend = terminal[k] * ease(p.radius + 32, p.radius + 2, r) * ease(12, 19, road[k])
      h[k] += (y - h[k]) * blend
      if (free[k] === 0) h[k] = Math.min(h[k], old[k])
    })
  }
  fireSinksStudy.onStage?.('lavaPools')
  function patch(p: XZ & Axis, lo: number, hi: number, side: number, write: (k: number, u: number, v: number) => void) {
    const mid = off(p, (lo + hi) / 2, 0)
    bound(mid, length2D((hi - lo) / 2, side), (k, x, z) => {
      const u = x * p.dx + z * p.dz + (lo + hi) / 2,
        v = z * p.dx - x * p.dz
      if (u >= lo && u <= hi && Math.abs(v) <= side) write(k, u, v)
    })
  }
  // Leave enough rock above the whole circuit even at the lowest
  // point. The shaft and the hanging roots both have their own bench.
  const roof = deep.roof
  patch(deep.a, -58, SPAN + 58, 205, (k, u, v) => {
    const apron = Math.min(ease(-58, 0, u), ease(SPAN + 58, SPAN, u), ease(205, 110, Math.abs(v)))
    if (!apron || !free[k] || road[k] < 11) return
    const vent = length2D(u - 213, v + 38),
      root = length2D(u - 318, v + 58)
    const ridge = perlin(u / 118, v / 98, noise + 2)
    const quiet = ease(22, 65, vent) * ease(17, 54, root) * ease(53, 100, Math.min(u, SPAN - u))
    const top = 52 + quiet * (10 + 9 * ridge + 5 * ease(-0.1, 0.17, ridge))
    h[k] += (top - h[k]) * apron * free[k] * ease(11, 21, road[k])
    if (Math.abs(v) < 115) protectedLand[k] = 1
  })
  const pathSamples = [-171, -131, -97, -47, 47, 78, 115, 0]
  function addSink(toe: Mouth, radius: number, rim: number, main = false) {
    const centre = off(toe, -radius, 0),
      floor = toe.y
    const depth = rim - floor
    const count = country.sinks.length
    const trench = count === 3
    const run = trench ? 266 : main ? 272 : 204
    function grade(t: number) {
      const q = t < 0.06 ? sq(t) / 0.1128 : t > 0.94 ? 1 - sq(1 - t) / 0.1128 : (t - 0.03) / 0.94
      return floor + depth * q
    }
    const curve = (near: number) => {
      const t = near * (1 - near)
      return bend * 16 * t * t * (1.4 - near)
    }
    const bend = perlin(radius * 0.05, 1.58, noise + country.sinks.length) * (trench ? 29 : 51)
    const exit: Point[] = []
    for (let i = 0; i <= 16; i++) {
      const u = -32 - (run * i) / 16,
        p = off(toe, u, curve(i / 16))
      exit.push({ ...p, y: grade(i / 16) })
    }
    const s = { ...centre, radius, floor, rim, mouth: toe, exit }
    country.sinks.push(s)
    const salt = subSeed(noise, 190 + country.sinks.length)
    const stretch = 1.04 + 0.28 * draws()
    const slump = draws() > 0.5 ? 1 : -1
    patch(toe, -run - 100, main ? 54 : 135, radius + 96, (k, u, v) => {
      if (!main && (free[k] <= 0 || road[k] < 12 || protectedLand[k])) return
      const span = Math.abs(v)
      // Keep a straight portal and its roof. Away from it the blocks
      // drop along a pair of offset faults, with a remnant on the floor.
      const broken = ease(21, 58, span) * ease(0, -32, u)
      // On the rock behind an ordinary entrance both fault weights
      // vanish. The trench alone keeps its rough banks here.
      const fractured = trench || u < 0
      const shear = fractured ? perlin(u / 72, v / 58, salt) : 0,
        chip = fractured ? perlin(u / 29, v / 24, salt + 1) : 0
      const tail = ease(-25, -radius, u)
      const aim = -u / radius

      const shift = v + slump * tail * (9 + 13 * shear)
      const skew = Math.max(0, Math.abs(shift) - 21 + 5 * tail)
      let side =
        length2D(u + radius + broken * (v * 0.22 * slump + 16 * shear), skew * stretch) -
        radius +
        broken * (26 * shear + 7 * chip)
      // The two chambers of a collapse join at a waist. A tube leaves
      // two nearly parallel scarps. The near sink opens down its slope.
      if (trench) {
        const centre = curve(Math.max(0, Math.min(1, (-u - 32) / run)))
        const cross = Math.abs(v - centre - 12 * shear * tail)
        const bank = cross - (27 + 7 * chip + 4 * shear)
        side = Math.max(u, -u - 292, bank)
      } else if (main || count === 4) {
        const right = Math.abs(v + slump * (34 + 11 * slump))
        const far = length2D((u + 1.43 * radius) * 0.87, right * 0.96) - 0.72 * radius
        const neck = Math.min(1, Math.max(0, aim - 0.35))
        side += (Math.min(side, far + 10 * chip) - side) * neck
        side += broken * (17 * ease(45, 0, Math.abs(u + radius)) * slump)
      }
      const behind = main && u >= 0
      const back = main ? 0 : ease(0, 20, u) * ease(135, 86, u) * ease(66, 23, span)
      const wall = behind ? ease(49, 23, side) : Math.max(back, ease(73, 24, side))
      const t = Math.max(0, Math.min(1, (-u - 32) / run))
      const lane = Math.abs(v - curve(t))
      const path =
        ease(trench ? 30 : 33 + 31 * ease(-radius, -radius * 2, u) + 12 * shear, 10, lane) *
        ease(-run - 100, -run - 32, u) *
        ease(-10, -32, u)
      if (!wall && !path) return
      let y = h[k]
      if (wall) {
        const upper = ease(4, 20, side)
        const block =
          ease(26, 9, length2D(u + 0.86 * radius, v - slump * 0.63 * radius) + 11 * chip) +
          ease(22, 9, length2D(u + 1.45 * radius, v + slump * 0.33 * radius) + 8 * shear)
        const terrace = 0.32 * ease(-8, 4, side) + 0.42 * ease(5, 16, side) + 0.26 * ease(22, 29, side)
        const fall = 8 * ease(-0.32, 0.08, shear) + 5 * ease(-0.18, 0.26, chip)
        const rock = (depth + 3 - fall) * terrace + block * 8 + 1.9 * chip
        const open = count === 2 || count === 5 ? 0.82 * ease(-18, -radius, u) * ease(10, 49, slump * v) : 0
        const face = floor + depth * upper + broken * (rock - depth * upper) - open * depth * upper
        const levee = 4.3 * runUp(Math.abs(side - 24)) * ease(26, 54, span)
        y += (face + levee - y) * wall
      }
      if (path) {
        // A constant grade between eased ends, merging into the saddle.
        const bank = 0.004 * sq(Math.min(lane, 13)) * ease(0.02, 0.14, t) * ease(1, 0.88, t)
        y += (grade(t) + bank - y) * path
      }
      h[k] += (y - h[k]) * free[k] * ease(11, 21, road[k])
      protectedLand[k] = 1
    })
    return s
  }
  addSink(deep.a, 73 + Math.floor(18 * draws()), 52, true)
  addSink(deep.b, 79 + Math.floor(15 * draws()), 52, true)
  // One near arrival and the rest in open country. Survey the whole run,
  // including the hillside on the other side of each proposed portal.
  for (let a = 0; a < sinkCount - 2; a++) {
    let chosen: Mouth | undefined,
      best = -Infinity
    const near = a === 0,
      r = near ? nearRadius : 58 + Math.floor(25 * draws()),
      stride = near ? 4 : 6
    pathSamples[7] = r + 84
    for (let j = 0; j < m; j += stride)
      for (let i = 0; i < m; i += stride) {
        const k = j * n + i
        if (space[k] < r + 4 || protectedLand[k]) continue
        const centre = { x: i * cell - half, z: j * cell - half },
          from = gap(start, centre)
        if (near && from > 300) continue
        const roofX = dist(centre.x - roof.x, size),
          roofZ = dist(centre.z - roof.z, size)
        if (
          Math.abs(roofX * roof.dx + roofZ * roof.dz) < SPAN / 2 + 192 &&
          Math.abs(roofZ * roof.dx - roofX * roof.dz) < 315
        )
          continue
        let spacing = size
        for (const s of country.sinks) spacing = Math.min(spacing, gap(s, centre))
        if (spacing < 326) continue
        const quality =
          Math.min(space[k], 180) * 0.25 +
          (near ? -from * 0.76 : Math.min(spacing, 570) * 0.16 + Math.min(145, sea[k]) * 0.48)
        if (Math.min(space[k] - r, 80) + quality <= best) continue
        for (const axis of cardinal) {
          let margin = space[k] - r
          for (const s of pathSamples) {
            const cell = at(centre.x + axis.dx * s, centre.z + axis.dz * s)
            if (protectedLand[cell]) {
              margin = -100
              break
            }
            margin = Math.min(margin, space[cell] - (s > 0 ? 49 : 34))
          }
          if (margin < -12) continue
          const score = Math.min(margin, 80) + quality
          if (score > best) {
            best = score
            chosen = { ...off({ ...centre, ...axis }, r, 0), ...axis, y: near ? 4 : Math.max(6, h[k] - 30) }
          }
        }
      }
    if (chosen) addSink(chosen, a === 1 ? 146 : r, chosen.y + 30 + Math.floor(5 * draws()))
  }
  // Measure the rock from crest to crest, above both mouth faces.
  patch(deep.a, 21, SPAN - 21, WIDTH / 2, (k) => {
    roof.high = Math.max(roof.high, h[k])
    roof.low = Math.min(roof.low, h[k])
    protectedLand[k] = 1
  })
  fireSinksStudy.onStage?.('sinksAndRoof')
  // The circle only bounds the surface for the liquid query. The bed
  // crosses that plane inside the disc on its own scalloped shoreline.
  const wet = new Uint8Array(N)
  for (const p of d.lava.pools)
    bound(p, p.radius + 3, (k) => {
      wet[k] = 1
    })
  for (const r of d.lava.rivers)
    for (const p of r.points)
      bound(p, r.width * 0.5 + 3, (k) => {
        wet[k] = 1
      })
  if (d.lava.lake)
    bound(d.lava.lake, d.lava.lake.radius, (k) => {
      wet[k] = 1
    })
  const roomForWater = clearance(protectedLand, n, cell)
  function bowl(p: XZ & Axis, radius: number, surface: number) {
    const salt = subSeed(seed, 21000 + country.basins.length)
    const width = (radius > 108 ? 0.9 : 0.84) + 0.05 * draws()
    const deep = 0.25 + draws() * 0.14
    const entry = radius * (width - deep * (1 - width))
    const depth = Math.min(20, radius * (1 + deep) * width * (0.14 + 0.027 * draws()))
    const basin = { x: p.x, z: p.z, shelfX: p.dx, shelfZ: p.dz, radius, surface, floor: surface - depth, entry }
    const side = draws() < 0.5 ? -1 : 1
    const horn = draws() * 0.58 - 0.28,
      cross = 0.38 + 0.19 * draws()
    const island = radius > 80 && draws() < 0.5
    const bias = draws() * 0.7 - 0.35
    const halfLane = 11 + draws() * 6
    country.basins.push(basin)
    bound(p, radius + 47, (k, x, z) => {
      if (protectedLand[k] || !free[k] || road[k] < 12) return
      const u = x * p.dx + z * p.dz,
        v = z * p.dx - x * p.dz
      const a = u + deep * radius,
        b = v * side
      const ray = (length2D(a, b * Math.sqrt(1 - deep * deep)) - deep * a) / (1 - deep * deep)
      const r = length2D(x, z)
      const folding = perlin(x / 55, z / 49, salt)
      const fine = perlin(x / 18, z / 26, salt + 1)
      const irregular = ease(halfLane, halfLane + 18, Math.abs(v) + Math.max(0, -a) * 0.65)
      // A flanking headland and the opposing narrow bay interrupt
      // the older caldera. The gentle side keeps its measured slope.
      const spit = ease(0.57, 0.14, length2D(u / radius - horn, b / radius - cross))
      const bay = ease(0.47, 0.09, length2D(u / radius + horn, b / radius + 0.7))
      const bend = Math.min(
        0.945,
        Math.max(
          0.39,
          (radius > 108 ? 0.87 : 0.84) +
            0.32 * folding +
            0.11 * fine -
            0.39 * spit +
            0.37 * bay +
            (bias * u * b) / (radius * radius),
        ),
      )
      const extent = width + irregular * (bend - width)
      let shore = ray - radius * extent
      const rim = Math.min(shore * (0.15 + 0.24 * irregular), Math.max(1.8 + 1.6 * folding, h[k] - surface))
      let y = surface + (shore > 0 ? rim : (depth * shore) / (radius * extent))
      if (radius > 108) {
        // A long fault lake. The main basin shoals along its axis.
        // A narrower side chamber shares the plane through a saddle.
        // Preserve the exit lane while the far bank breaks into glass.
        const u0 = u / radius,
          t = b / radius
        const wake = ease(0.26, -0.56, u0)
        const warp = ease(14, 32, Math.abs(v) + Math.max(0, -u) * 0.5)
        const turn = wake * (0.09 + 0.35 * bias)
        const first = length2D((u0 - 0.27) / 0.62, (t + 0.035) / (0.338 + 0.09 * horn))
        const arm = length2D((u0 + 0.65) / 0.278, (t - turn) / (0.177 + 0.09 * horn))
        const neck = length2D((u0 + 0.34) / 0.35, (t - turn * 0.74) / (0.086 + 0.06 * cross))
        // Break the banks without cutting through the saddle or the central driving lane.
        const point = ease(29, 10, Math.abs(u - radius * (0.29 + horn * 0.42))) * ease(-14, -30, b)
        const inlet = ease(36, 6, Math.abs(u - radius * (0.54 + bias * 0.3))) * ease(8, 27, b)
        const broken = warp * (20 * folding + 9 * fine - 12 * inlet) * ease(0.09, 0.28, Math.abs(u0 + 0.34))
        const shape = radius * Math.min(0.44 * (first - 1), 0.25 * (arm - 1), 0.17 * (neck - 1)) + broken + 16 * point
        const beach = ease(-0.22, 0.08, u0) * ease(0.24, 0.1, Math.abs(t))
        const sideDist = shape + beach * (u - entry - shape)
        shore = Math.max(sideDist, r - radius * 0.951)
        const glass = ease(0.04, 0.26, t) * ease(0.79, 0.24, u0)
        const cut = Math.max(-depth, (u - entry) * 0.152)
        const bed = Math.max(shore * (0.5 + 0.21 * glass), cut)
        const bank = Math.min(
          shore * (0.29 + 0.94 * glass - 0.138 * beach),
          Math.max(3 + 17 * glass + 2 * folding, h[k] - surface),
        )
        y = surface + (shore > 0 ? bank : bed)
        // A low, broad nose of rock with room to pull up above the waterline.
        if (shore > 0 && point > 0) y += (surface + Math.min(1.45, shore * 0.18) - y) * point * ease(24, 11, shore)
        ground[k] *= 1 - glass * ease(39 + 18 * folding, 14, shore)
      } else if (island) {
        const rock = length2D((u + radius * 0.22) * 0.77, (b + radius * 0.32) * 1.24) + 4 * fine
        y = Math.max(y, surface + 4 - 0.39 * rock)
      }
      // Blend against the cut itself. A constant apron around the
      // bounding disc would leave an artificial ridge outside the bay.
      const edge = Math.max(0, r - radius)
      const dry = ease(44 + 8 * folding, 7, shore)
      const dam = ease(38 + 14 * folding + 6 * fine, 1, edge) * ease(3, 0, h[k] - surface)
      const tie = Math.max(dry, dam) * ease(47, 38, edge)
      h[k] += (y - h[k]) * tie * free[k] * ease(12, 21, road[k])
      if (r < radius + 5 || tie > 0) protectedLand[k] = 1
      if (r <= radius && h[k] <= surface + 0.35) wet[k] = 1
    })
    return basin
  }
  // Reserve the water bodies before searching for a spring.
  for (let lake = 0; lake < lakeCount; lake++) {
    const near = lake === 0,
      radius = near
        ? 63 + Math.floor(draws() * 8)
        : lake === 1
          ? 116 + Math.floor(draws() * 15)
          : 66 + Math.floor(draws() * 35)
    let best = -Infinity,
      pick: (XZ & Axis) | undefined
    const stride = near ? 3 : 6
    for (let j = 0; j < m; j += stride)
      for (let i = 0; i < m; i += stride) {
        const k = j * n + i,
          clear = Math.min(space[k], roomForWater[k])
        if (clear < radius + 9) continue
        const p = { x: i * cell - half, z: j * cell - half },
          from = gap(start, p)
        if (near && from > 300) continue
        let spacing = size
        for (const b of country.basins) spacing = Math.min(spacing, gap(b, p))
        if (spacing < 370) continue

        const room = Math.min(115, clear - radius)
        const proximity = near ? -from * 0.45 : Math.min(720, spacing) * 0.15
        const penalty = Math.max(0, Math.max(Math.abs(p.x), Math.abs(p.z)) + radius + 45 - half)
        if (room + 35 + proximity - penalty <= best) continue
        for (const axis of cardinal) {
          const bank = h[at(p.x + axis.dx * radius, p.z + axis.dz * radius)]
          const s = room + Math.min(35, bank - h[k]) + proximity - penalty
          if (s > best) {
            pick = { ...p, ...axis }
            best = s
          }
        }
      }
    if (!pick) continue

    let low = Infinity,
      sum = 0
    for (const axis of cardinal) {
      const p = off({ ...pick, ...axis }, radius, 0),
        y = h[at(p.x, p.z)]
      low = Math.min(low, y)
      sum += y
    }
    const surface = Math.max(9, Math.min(48, low * 0.38 + sum * 0.155 - 4))
    if (radius > 108) {
      // Follow the trough between high flanks. Sample both directions
      // so the gentler end takes the beach. Preserve the original centre.
      const turn = rng(subSeed(seed, 21009))
      let score = -Infinity
      for (let i = 0; i < 32; i++) {
        const axis: XZ & Axis = { ...pick, ...direction(turn() - 0.5, turn() - 0.5) }
        const height = (u: number, v: number) => {
          const q = off(axis, u * radius, v * radius)
          return h[at(q.x, q.z)]
        }
        let value = -Math.abs(height(1, 0) - surface - 3)
        for (const u of [-0.75, -0.4, 0.35, 0.75]) {
          value += (height(u, -0.48) + height(u, 0.48)) / 2 - height(u, 0)
        }
        if (value > score) {
          pick = axis
          score = value
        }
      }
    }
    bowl(pick, radius, surface)
  }
  fireSinksStudy.onStage?.('lakes')
  makeStudyRiver(d, { country, space, quiet: roomForWater, at, free, keep: protectedLand, wet, bound })
  fireSinksStudy.onStage?.('rivers')
  // The driver needs a clear approach, yet forest soil continues
  // underneath. Reserve the route for plants in structuralOccupancy.
  bound(deep.shaft, 25, (k, x, z) => {
    ground[k] *= ease(16, 23, length2D(x, z) + 5 * perlin(x / 15, z / 19, noise))
  })
  const apron = clearance(protectedLand, n, cell)
  fireSinksStudy.onStage?.('apron')
  const pressure = pressureRidges(d, apron, free, space, inland, bending)
  fireSinksStudy.onStage?.('ridges')
  const primary = country.sinks[2]
  d.fireCountry = country
  return {
    country,
    space,
    sea,
    free,
    ground,
    plan,
    protectedLand,
    old,
    at,
    off,
    bound,
    primary,
    wet,
    pressure,
    apron,
    tongues,
    swells: regionalNoise(d, noise + 22, 25),
  }
}

/** Calculate coverage over the available dry surface. A lake, a root
 * chamber and an approach from the landing are centres of old ground.
 * The three histories have different breadth and orientation, while all
 * share the same cave, drainage and road survey. */
export function districts(d: TerrainData, mix: Mix, land: ReturnType<typeof newLand>) {
  const { country, ground, free, protectedLand, wet, bound } = land
  const { heights: h, roadDist: road, cell, resolution: n } = d
  const m = n - 1,
    N = h.length
  const root = country.deeps[0].root
  const start = d.spaceBases?.[0]?.featured ?? d.layout.spawns[0]
  const nuclei = [root, ...country.basins, start]
  // The short octave is 47 m across. Sample the flow fronts every
  // 12 to 16 m and interpolate only the signed distance, never the edge fade.
  const stride = Math.max(1, Math.floor(16 / cell))
  const coarse = m % stride === 0 ? stride : 1
  const pitch = cell * coarse
  const side = m / coarse,
    half = d.size / 2
  const front = new Float32Array(side * side).fill(600)
  const tongues = land.tongues
  const stretch = mix === 'garden' ? 1.26 : mix === 'swell' ? 1.52 : 1.09
  const tilt = mix === 'swell' ? -0.39 : 0.29
  const radiusCells = Math.floor(670 / pitch) + 1
  for (let i = 0; i < nuclei.length; i++) {
    const p = nuclei[i],
      salt = subSeed(d.seed, 19921 + i)
    const cx = Math.floor((p.x + half) / pitch),
      cz = Math.floor((p.z + half) / pitch)
    for (let j = cz - radiusCells; j <= cz + radiusCells; j++) {
      const row = (j - side * Math.floor(j / side)) * side,
        z = j * pitch - half - p.z
      for (let l = cx - radiusCells; l <= cx + radiusCells; l++) {
        const x = l * pitch - half - p.x
        const k = row + (l - side * Math.floor(l / side))
        const u = i % 2 ? z : x,
          v = i % 2 ? -x : z
        const gap = length2D(u / stretch, v + tilt * u)
        if (gap > 430 || gap > front[k] + 65) continue
        const margin = gap + 52 * perlin(x / 150, z / 137, salt) + 14 * perlin(x / 47, z / 53, salt + 1)
        if (margin < front[k]) front[k] = margin
      }
    }
  }
  // Carry the deposit up both banks, including where the stream wraps.
  // Merge into the distance field before budgeting the area of the districts.
  function flow(p: XZ, width: number, salt: number) {
    const reach = Math.ceil((width + 64) / pitch)
    const cx = Math.round((p.x + half) / pitch), cz = Math.round((p.z + half) / pitch)
    for (let j = cz - reach; j <= cz + reach; j++) {
      const row = (j - side * Math.floor(j / side)) * side
      for (let i = cx - reach; i <= cx + reach; i++) {
        const k = row + i - side * Math.floor(i / side)
        const x = i * pitch - half, z = j * pitch - half
        const distance = length2D(x - p.x, z - p.z) - width
        if (distance > 64 || 160 + distance > front[k]) continue
        front[k] = Math.min(front[k], 192 + 1.5 * distance + 26 * perlin(x / 83, z / 78, salt))
      }
    }
  }
  for (const stream of country.streams)
    for (let i = 0; i < stream.points.length; i += 4) flow(stream.points[i], 48, d.seed)

  // Continue two other districts through low passes. Prefer an open
  // valley over the shortest way into another patch of existing soil.
  const drift = rng(subSeed(d.seed, 19927))
  for (const p of country.basins.filter((_, i) => !country.streams.some(s => s.basin === i)).slice(0, 2)) {
    let best = -Infinity, axis = { ...p, ...cardinal[0] }
    for (let i = 0; i < 24; i++) {
      const q = { ...p, ...direction(drift() - 0.5, drift() - 0.5) }
      let score = 0
      for (let u = 160; u <= 360; u += 40) {
        const a = land.off(q, u, 0)
        const k = land.at(a.x, a.z)
        const ix = Math.floor((a.x + half) / pitch), iz = Math.floor((a.z + half) / pitch)
        score += Math.min(320, front[iz * side + ix]) * 0.25 - h[k] - (wet[k] || ground[k] < 0.5 ? 90 : 0)
      }
      if (score > best) {
        best = score
        axis = q
      }
    }
    const run = 310 + 58 * drift(), bend = 82 * drift() - 41
    for (let u = 120; u <= run; u += 16) {
      flow(land.off(axis, u, bend * ease(160, run, u)), 69 - 38 * ease(150, run, u), d.seed)
    }
  }
  const edge = expandField(front, side, coarse)
  const bins = new Uint32Array(500)
  let dry = 0
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const k = j * n + i
      if (!wet[k]) dry++
      if (wet[k] || road[k] < 8 || h[k] < 1 || h[k] > 110) ground[k] = 0
      // Break long soil margins along the nearest cooling front.
      if (edge[k] < 480 && edge[k] > 100) edge[k] += 2.1 * land.pressure[k] - 6 + 12 * tongues[k]
      if (ground[k] > 0.5 && edge[k] < 500) bins[Math.max(0, Math.floor(edge[k]))]++
    }
  let radius = 0,
    total = 0
  while (radius < 400 && total < dry * 0.316) total += bins[radius++]
  // The exposed slopes lose some sediment. Carry it past the original
  // front without changing the launch survey or its driving grades.
  let outer = radius
  while (outer < 400 && total < dry * .333) total += bins[outer++]
  const deposit = new Uint8Array(N)
  const blend = new Float32Array(N)
  for (let k = 0; k < N; k++) {
    const margin = radius - edge[k]
    deposit[k] = Math.floor(255 * ground[k] * ease(-2, 2, outer - edge[k]) + 0.5)
    if (land.pressure[k]) h[k] += land.pressure[k] * (1 - 0.32 * ease(-32, 23, margin))
    if (!protectedLand[k] && !wet[k] && road[k] > 12 && free[k]) {
      blend[k] = ease(-36, -2, outer - edge[k]) * ease(0, .34, free[k]) * ease(12, 23, road[k])
    }
    ground[k] *= ease(-32, 2, margin)
    free[k] *= protectedLand[k] || wet[k] || road[k] < 12 ? 0 : ease(-20, 16, margin)
  }
  fireSinksStudy.onStage?.('countryMasks')
  const sites = makeCountry(d, mix, { ground, free })
  // Survey the launches before sculpting the remaining ground. Run
  // connectivity on the finished slopes, including isolated cap tops.
  openings(d, land, sites)
  fireSinksStudy.onStage?.('launchShapes')
  rollingSoil(d, land, blend)
  fireSinksStudy.onStage?.('rollingSoil')
  carveHighGround(d, land, deposit)
  fireSinksStudy.onStage?.('banksAndBluffs')
  const face = new Uint8Array(N)
  for(const k of country.faces) {
    face[k] = 1
    deposit[k] = 255
  }
  // Resolve fragmented old ground against the same 43 to 57 degree
  // visibility test as the material. The retained field is always raw.
  const seen = new Int32Array(N),
    queue = new Uint32Array(N)
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const k = j * n + i
      if (deposit[k] < 141) continue
      const dx = h[k + 1] - h[i ? k - 1 : k + m - 1],
        dz = h[k + n] - h[j ? k - n : k + (m - 1) * n]
      const up = (2 * cell) / Math.sqrt(dx * dx + dz * dz + 4 * cell * cell)
      // Wind scours the banks of fixed rock. Keep the river sediments
      // on their cut faces. The clear hills retain the full deposit.
      if (up < .96 && protectedLand[k] && !face[k] && !country.banks.some(p => {
        const dx = dist(p.x - (i*cell-half),d.size), dz=dist(p.z-(j*cell-half),d.size)
        return dx*dx+dz*dz < 42*42
      })) {
        const exposed = ease(.937,.804,up)
        deposit[k]=Math.round(deposit[k]*(1-exposed))
      }
      // Match quantization to the sampler's cache byte before
      // identifying any free-standing flecks.
      if (Math.floor(254 * (deposit[k] / 255) * ease(0.544639, 0.731354, up) + 0.5) >= 140) seen[k] = -1
    }
  const parts: { id: number; count: number }[] = []
  let tail = 0,
    id = 0
  function add(k: number) {
    if (seen[k] !== -1) return
    seen[k] = id
    queue[tail++] = k
  }
  for (let k = 0; k < N; k++)
    if (seen[k] === -1) {
      ++id
      tail = 0
      add(k)
      for (let a = 0; a < tail; a++) {
        const p = queue[a],
          i = p % n
        add(i ? p - 1 : p + m - 1)
        add(i === m - 1 ? p - m + 1 : p + 1)
        add(p < n ? p + (m - 1) * n : p - n)
        add(p >= (m - 1) * n ? p - (m - 1) * n : p + n)
      }
      if (tail * cell * cell >= 3000) parts.push({ id, count: tail })
    }
  const keep = new Uint8Array(id + 1)
  parts.sort((a, b) => b.count - a.count)
  for (const p of parts.slice(0, 6)) keep[p.id] = 1
  for (let k = 0; k < N; k++) if (seen[k] && !keep[seen[k]]) deposit[k] = 0
  for (let j = 0; j < n; j++) {
    deposit[j * n + m] = deposit[j * n]
    deposit[m * n + j] = deposit[j]
  }
  d.fireSoil = deposit
  return { parts, radius, sites }
}

/** Survey the actual crest after all height changes. Reject approaches
 * with objects, water or a second drop in the run. Keep trees out of
 * both the uphill run and the rollout using the shared shelf profile. */
function openings(d: TerrainData, land: ReturnType<typeof newLand>, sites: Site[]) {
  const { country, at, off, wet } = land
  const height = new HeightSampler(d)
  const gravity = worldGravity.def.default
  function fit(p: XZ & Axis, distance: number, gap: number, delta: number) {
    const guide = (r: number) => height.heightAt(p.x + p.dx * r, p.z + p.dz * r)
    let best = 0,
      crest = 0
    for (let r = distance - delta; r <= distance + delta; r += 2) {
      const top = guide(r),
        grade = (top - guide(r - 8)) / 8
      if (grade < 0.22 || grade > 0.72 || top < guide(r + 3) || top < guide(r + gap) + 1) continue
      const score = grade - Math.abs(grade - 0.42) * 0.8 - Math.abs(r - distance) * 0.006
      if (score > best) {
        best = score
        crest = r
      }
    }
    if (!best) return
    const lip = { ...off(p, crest, 0), dirX: p.dx, dirZ: p.dz, width: 8 }
    const c = launchCorridor(lip, gap, (guide(crest) - guide(crest - 8)) / 8, gravity, (t) => guide(crest + t))
    if (!c) return
    const { size } = d
    if (
      d.bladeClusters?.some((a) => touchesLaunch(c, a.x, a.z, a.radius, size)) ||
      d.fireShelves?.some((a) => touchesLaunch(c, a.x, a.z, a.width / 2, size)) ||
      d.vents.some((a) => touchesLaunch(c, a.x, a.z, a.size, size)) ||
      d.spaceBases?.some((a) => touchesLaunch(c, a.x, a.z, a.plinthRadius, size)) ||
      d.caverns?.some((a) => touchesLaunch(c, a.centreX, a.centreZ, a.clearRadius, size)) ||
      country.deeps.some((a) => touchesLaunch(c, a.shaft.x, a.shaft.z, 25, size))
    )
      return
    for (let r = -c.run; r < c.end; r += 4) {
      for (let w = -10; w <= 10; w += 4) {
        const q = off(p, crest + r, w)
        if (wet[at(q.x, q.z)]) return
      }
    }
    country.corridors.push(c)
  }
  for (const s of country.sinks) {
    const { dx, dz } = s.mouth
    for (const sign of [-1, 1]) {
      const axis = { dx: dz * sign, dz: -dx * sign }
      fit({ ...s, ...axis }, -22 - (s.radius + 24) / 1.15, 35, 12)
    }
  }
  for (const s of sites)
    for (const sign of [-1, 1]) {
      const axis = { x: s.x, z: s.z, dx: s.dx * sign, dz: s.dz * sign }
      if (s.form === 'fan') fit(axis, 24, 19, 10)
      if (s.form === 'bench' || s.form === 'ring') fit(axis, s.a, 20, 22)
    }
}

/** The first blade survey protects today's outcrops and shelves. Add
 * the same instanced rows at the feet of exposed pressure ridges only
 * after every collision and launch reservation has been made. */
function glassEdges(d: TerrainData, land: ReturnType<typeof newLand>) {
  const { size, cell, resolution: n, bladeClusters: blades, heights, fireSoil: soil } = d
  if (!soil || !blades?.length) return
  const { sea, space, pressure, apron, country } = land
  const target = blades.length + Math.floor(blades.length / 2)
  const next = rng(subSeed(d.seed, 19992)),
    m = n - 1
  for (let i = 0; i < 7200 && blades.length < target; i++) {
    const col = Math.floor(next() * m),
      row = Math.floor(next() * m),
      k = row * n + col
    if (soil[k] || sea[k] < 20 || heights[k] < 6 || pressure[k] > 2.5) continue
    const x = col * cell - size / 2,
      z = row * cell - size / 2
    const height = Math.min(85, d.settings.spireHeight * (0.28 + 0.38 * next()))
    const reach = 1.04 * (16 + height * 0.295) + cell
    if (space[k] < reach || apron[k] < reach + 12 || Math.max(Math.abs(x), Math.abs(z)) + reach >= size * 0.5) continue
    // The pedestal sits below a crest or beside a wedge of old soil.
    const step = Math.floor((reach + 8) / cell)
    let edge = false
    for (const v of [step, -step, step * n, -step * n]) {
      if (pressure[k + v] > 4 || soil[k + v] > 140) edge = true
    }
    if (!edge || blades.some((p) => length2D(dist(x - p.x, size), dist(z - p.z, size)) < reach + p.radius + 40)) continue
    if (country.corridors.some((c) => touchesLaunch(c, x, z, reach, size))) continue
    if (!rootClear(d, x, z, reach + 12)) continue
    let glass = true
    const r = Math.floor(reach / cell)
    for (let b = -r; b <= r && glass; b++)
      for (let a = -r; a <= r; a++) {
        if ((a * a + b * b) * cell * cell > reach * reach) continue
        const q = k + b * n + a
        if (soil[q] > 30 || heights[q] < heights[k] - 13) {
          glass = false
          break
        }
      }
    if (glass) blades.push(outcrop(d, x, z, height, subSeed(d.seed, 23000 + i)))
  }
}

export function oceanlessStudy(s: TerrainSettings) {
  const name = (s as { study1999?: Mix }).study1999
  return s.kind === KIND_VOLCANIC &&
    s.look === 0 &&
    massifArchetype(s) === 1 &&
    !s.dry &&
    (name === 'forest' || name === 'garden' || name === 'swell')
    ? name
    : undefined
}

// Study adapter only. The liquid pass owns the final indexing order.
function fillStudyWater(d: TerrainData, country: Country) {
  const liquid = 'water' as const
  const pools = country.basins.map(({ x, z, radius, surface }) => ({ x, z, radius, surface, liquid }))
  d.lava.pools.push(...pools)
  for (const { basin, points, halfWidth } of country.streams) {
    const xs = points.map((p) => p.x),
      zs = points.map((p) => p.z)
    const bounds = { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) }
    d.lava.rivers.push({ points, bounds, pool: pools[basin], width: 2 * halfWidth, drops: findDrops(points), liquid })
  }
}

// The Node comparison listens here. No clocks or timing data in the world.
export const fireSinksStudy: TerrainPass & { onStage?: (stage: string) => void } = {
  name: 'fireSinksStudy',
  run(d) {
    const mix = oceanlessStudy(d.settings)
    if (!mix) return
    fireSinksStudy.onStage?.('start')
    const land = newLand(d, mix)
    districts(d, mix, land)
    fireSinksStudy.onStage?.('soilSections')
    glassEdges(d, land)
    fireSinksStudy.onStage?.('blades')
    fillStudyWater(d, land.country)
    d.settings.landlocked = 1
    fireSinksStudy.onStage?.('waterIndex')
  },
}
