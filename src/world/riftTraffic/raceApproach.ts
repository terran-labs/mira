import { wrapCoord } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'
import { length2D } from '../terrain/noise'
import { MAX_GRADE, ROAD_FLAT_HALF } from '../terrain/roadConstants'
import { HeightSampler } from '../terrain/sampler'
import type { RaceCrater } from './raceCrater'

type Point = { x: number; z: number }
type Reserve = Point & { radius: number }
export type Spur = Point & { dx: number; dz: number; length: number }
const LINE = 102
const SPUR_EDGE = 20

// Keep the town pad's ten metres around every seat. The sampler can
// reach one cell diagonal farther, including across the tile seam.
export function parkingRadius({ riftStart, size, cell }: TerrainData) {
  if (!riftStart) return 0
  let farthest = 0
  for (const p of riftStart.beside) {
    const x = wrapCoord(p.x - riftStart.x, size),
      z = wrapCoord(p.z - riftStart.z, size)
    farthest = Math.max(farthest, length2D(x, z))
  }
  return farthest + 10 + cell * Math.sqrt(2)
}

const ease = (a: number, b: number, t: number) => {
  t = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
export function nearSpur(p: Spur, x: number, z: number, size: number, r: number) {
  const a = wrapCoord(x - p.x, size),
    b = wrapCoord(z - p.z, size),
    s = Math.max(0, Math.min(p.length, a * p.dx + b * p.dz))
  return length2D(a - s * p.dx, b - s * p.dz) < r
}
function seal({ heights, resolution: n }: TerrainData) {
  for (let i = 0; i < n; i++) heights[i * n + n - 1] = heights[i * n]
  heights.set(heights.subarray(0, n), n * (n - 1))
}
// Same three wheel traces and two metre spacing as Spoketown's roads.
function drivable(g: HeightSampler, p: Spur) {
  const n = Math.floor(p.length / 2) + 1,
    step = p.length / n
  for (const side of [0, -1, 1]) {
    let x = p.x - side * p.dz,
      z = p.z + side * p.dx,
      y = g.heightAt(x, z)
    for (let i = 0; i < n; i++) {
      x += step * p.dx
      z += step * p.dz
      const next = g.heightAt(x, z)
      if (Math.abs(next - y) > step * (MAX_GRADE + 0.001)) return false
      y = next
    }
  }
  return true
}
export function approach(
  data: TerrainData,
  c: RaceCrater,
  keep: Reserve[],
  original: Float32Array,
  sea: number,
  cut: number,
): Spur | undefined {
  const { size, cell, resolution: n, heights, roadDist } = data
  const ground = new HeightSampler(data)
  const choices: { x: number; z: number; length: number }[] = []
  for (const road of data.roads) {
    let lastX = Infinity,
      lastZ = Infinity
    for (const p of road.points) {
      const x = wrapCoord(p.x - c.x, size),
        z = wrapCoord(p.z - c.z, size),
        r2 = x * x + z * z
      if (r2 < 125 * 125 || r2 > 692 * 692 || Math.abs(lastX - x) + Math.abs(lastZ - z) < 12) continue
      lastX = x
      lastZ = z
      const length = Math.sqrt(r2 - LINE * LINE)
      if (Math.abs(ground.heightAt(p.x, p.z) - c.floor - 6.48) < (length - 18) * 0.19) choices.push({ x, z, length })
    }
  }
  choices.sort((a, b) => a.length - b.length)
  let tries = 0
  const restore: number[] = []
  const plan = data.riftTraffic!
  const reserves: Reserve[] = [
    ...keep,
    { ...plan.town, radius: 112 },
    { ...plan.port, radius: 75 },
    { ...plan.solar, radius: 24 },
    { ...plan.townPad, radius: 32 },
    ...plan.rocks,
  ]
  if (plan.launch) reserves.push({ ...plan.launch.origin, radius: 55 }, { ...plan.launch.end, radius: 55 })
  const parking = parkingRadius(data)
  for (const p of data.caves ?? []) reserves.push({ x: p.x, z: p.z, radius: p.depthBack + p.chamberRadius })
  for (const p of data.caverns ?? []) reserves.push({ x: p.centreX, z: p.centreZ, radius: p.clearRadius })
  for (const { x, z, length } of choices) {
    const r2 = x * x + z * z
    side: for (const sign of [1, -1]) {
      const dx = (x * length - sign * LINE * z) / r2,
        dz = (z * length + sign * LINE * x) / r2
      const a = x - dx * length,
        b = z - dz * length
      const p = { x: c.x + a, z: c.z + b, dx, dz, length }
      const pad = data.riftStart
      if (pad && nearSpur(p, pad.x, pad.z, size, parking + SPUR_EDGE)) continue
      // Keep the launch and landing path unbroken.
      for (let s = 24; s < length; s += 16) {
        const u = (a + dx * s) * c.dx + (b + dz * s) * c.dz,
          v = ((b + dz * s) * c.dx - (a + dx * s) * c.dz) * c.hand
        const along = 0.5 * u + 0.8660254037844386 * v
        if (along > 29 && along < 536 && Math.abs(0.8660254037844386 * u - 0.5 * v - 82) < 68) continue side
      }
      for (const q of reserves) if (nearSpur(p, q.x, q.z, size, q.radius + 14)) continue side
      let to = length
      for (let s = 32; s < length; s += 4) {
        const i = Math.floor((wrapCoord(p.x + dx * s, size) + size / 2) / cell + 0.5) % (n - 1),
          j = Math.floor((wrapCoord(p.z + dz * s, size) + size / 2) / cell + 0.5) % (n - 1)
        if (roadDist[j * n + i] < ROAD_FLAT_HALF) {
          to = s
          break
        }
      }
      if (to < length - 49 || to < 72) continue
      const y0 = c.floor + 6.48,
        rate = (ground.heightAt(p.x + to * dx, p.z + to * dz) - y0) / (to - 18)
      if (Math.abs(rate) > 0.183) continue
      for (let s = 65; s < length; s += 12) {
        const y = ground.heightAt(p.x + dx * s, p.z + dz * s)
        if (y < sea + 1 || Math.abs(y - y0 - rate * (s - 18)) > cut) continue side
      }
      if (++tries > 10) return
      const x0 = (p.x + size / 2) / cell,
        z0 = (p.z + size / 2) / cell,
        m = n - 1
      let failed = false
      rows: for (
        let j = Math.floor(z0 + (Math.min(0, dz * length) - 20) / cell);
        j <= z0 + (Math.max(0, dz * length) + 20) / cell;
        j++
      ) {
        const v = (j - z0) * cell,
          row = ((j + m) % m) * n
        const start = x0 + (Math.min(0, dx * length) - 20) / cell,
          end = x0 + (Math.max(0, dx * length) + 20) / cell
        const center = dz === 0 ? x0 : x0 + (v * dx) / dz / cell,
          half = dz === 0 ? Infinity : 20 / Math.abs(dz) / cell
        for (let i = Math.floor(Math.max(start, center - half)); i <= Math.min(end, center + half); i++) {
          const u = (i - x0) * cell,
            s = u * dx + v * dz,
            t = Math.abs(u * dz - v * dx)
          if (s < 0 || s > length || t >= SPUR_EDGE) continue
          const k = row + ((i + m) % m),
            d = roadDist[k],
            old = heights[k]
          if (d <= ROAD_FLAT_HALF) continue
          const weight =
            ease(-3, 14, s) * ease(98, 102, length2D(a + u, b + v)) * (1 - ease(8, SPUR_EDGE, t)) * ease(ROAD_FLAT_HALF, 13, d)
          const cross = (a * u + b * v) / LINE
          const goal = y0 + rate * (s < 36 ? (s * s) / 72 : s - 18) + 0.65 * cross * (1 - ease(0, 30, s))
          const y = old + (goal - old) * weight
          if (original[k] <= sea || y < sea + 1 || Math.abs(y - original[k]) > cut) {
            failed = true
            break rows
          }
          restore.push(k, old)
          heights[k] = y
        }
      }
      seal(data)
      if (!failed && drivable(ground, p)) return p
      for (let i = 0; i < restore.length; i += 2) heights[restore[i]] = restore[i + 1]
      restore.length = 0
      seal(data)
    }
  }
}
