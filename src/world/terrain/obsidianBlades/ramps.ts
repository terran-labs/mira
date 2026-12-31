import type { TerrainData } from '../generate'
import { structureHold } from '../heldGround'
import { rng, smoothstep, subSeed } from '../noise'
import type { HeightSampler } from '../sampler'
import type { BladeCluster, Shelf } from './layout'

/** Flight from a Desert crest in the buggy at Fire gravity spans about
 * 27, 63 and 123 m at 15, 25 and 35 m/s. A shallower paired lip gives
 * the tyres a downhill face to meet before they run out of flight. */
export function placeShelves(data: TerrainData, sample: HeightSampler, clusters: BladeCluster[]): Shelf[] {
  const { heights, cell, size, resolution: n, roadDist, lava, layout } = data
  const half = size / 2, held = structureHold(data)
  const taken = new Uint8Array(heights.length)
  const result: Shelf[] = []
  const next = rng(subSeed(data.seed, 16991))
  const disc = (x: number, z: number, radius: number) => {
    const cx = Math.round((x + half) / cell), cz = Math.round((z + half) / cell)
    const r = Math.ceil(radius / cell)
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
      if (i * i + j * j > r * r) continue
      taken[((cz + j + n - 1) % (n - 1)) * n + (cx + i + n - 1) % (n - 1)] = 1
    }
  }
  for (const b of clusters) disc(b.x, b.z, b.radius + 10)
  for (const v of data.vents) disc(v.x, v.z, v.size + 10)
  for (const p of lava.pools) disc(p.x, p.z, p.radius + 7)
  for (const r of lava.rivers) {
    if (r.source) disc(r.source.x, r.source.z, r.source.radius + 7)
    for (const p of r.points) disc(p.x, p.z, r.width * .5 + 4)
  }

  // Test both banks together before touching either one. Leave the gap
  // and the water alone. Grade only the run and an apron on either side.
  const cells: number[] = [], weights: number[] = []
  function pair(x: number, z: number, heading: number, gap: number, river: boolean) {
    const length = gap > 50 ? 28 : 24, width = gap > 50 ? 24 : gap > 20 ? 20 : 16
    const rise = gap > 50 ? 7 : gap > 20 ? 6 : 4
    const end = gap / 2 + length
    if (Math.max(Math.abs(x), Math.abs(z)) + end + 30 >= half) return false
    const dx = Math.sin(heading), dz = Math.cos(heading)
    const back = end - 6
    const a = sample.heightAt(x - back * dx, z - back * dz)
    const b = sample.heightAt(x + back * dx, z + back * dz)
    if (Math.min(a, b) < 2 || Math.abs(a - b) > (river ? 11 : 7) || Math.max(a, b) > 60) return false
    const ground = Math.fround((a + b) * .5)
    if (!river && Math.abs(sample.heightAt(x, z) - ground) > 6) return false
    const extent = end + 22, flank = width / 2 + 18
    const rx = Math.abs(dx) * extent + Math.abs(dz) * flank
    const rz = Math.abs(dz) * extent + Math.abs(dx) * flank
    const x0 = Math.ceil((x - rx + half) / cell), x1 = Math.floor((x + rx + half) / cell)
    const z0 = Math.ceil((z - rz + half) / cell), z1 = Math.floor((z + rz + half) / cell)
    cells.length = weights.length = 0
    for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) {
      const u = i * cell - half - x, v = j * cell - half - z
      const d = Math.abs(dx * u + dz * v), side = Math.abs(dz * u - dx * v)
      if (d >= extent || side >= flank) continue
      const k = j * n + i
      if (river && d < gap / 2 - 4) {
        if (side < width / 2 && (held?.[k] || taken[k] === 2 || heights[k] > ground + rise - 1)) return false
        continue
      }
      const apron = Math.max(side - width / 2, d - end)
      if (taken[k] || roadDist[k] < 9 || held?.[k] || heights[k] < 1 || Math.abs(heights[k] - ground) > (river ? 11 : 8)) {
        if (apron < 9 || taken[k] === 2) return false
        continue
      }
      cells.push(k)
      const toe = river ? smoothstep(gap / 2 - 4, gap / 2 + 6, d) : 1
      weights.push(smoothstep(extent, end + 8, d) * smoothstep(flank, width / 2 + 6, side) * toe)
    }
    for (let i = 0; i < cells.length; i++) {
      const k = cells[i]
      heights[k] += (ground - heights[k]) * weights[i]
      taken[k] = 2
    }
    for (const sign of [-1, 1]) result.push({
      x: x + sign * gap * .5 * dx, z: z + sign * gap * .5 * dz,
      heading: sign < 0 ? heading : heading + Math.PI, length, width, rise, ground,
      thick: rise * .3, seed: subSeed(data.seed, 16992 + result.length),
    })
    return true
  }

  // Cross the straight reaches first. One rejected bank vetoes the pair.
  for (const r of lava.rivers) {
    const p = r.points
    for (let i = 4; i < p.length - 4; i += 2) {
      const a = p[i - 3], b = p[i + 3]
      if (a.y - b.y > 6) continue
      const heading = Math.atan2(b.z - a.z, a.x - b.x)
      if ([40, 48, 64, 82].some(gap => pair(p[i].x, p[i].z, heading, gap, true))) i += 10
    }
  }
  // The same fractures that open into the sea are often good jumps.
  // Sample from dry rock across the first low point to find both banks.
  const normal = Math.atan2(layout.windX, layout.windZ)
  const target = Math.round(size * size / 55000)
  for (let i = 0; i < target * 65 && result.length < target; i++) {
    const x = size * (next() - .5), z = size * (next() - .5)
    const y = sample.heightAt(x, z)
    const heading = normal + (next() < .25 ? Math.PI / 2 : 0)
    if (y < 0) {
      if (!pair(x, z, heading, 82, true)) pair(x, z, heading + Math.PI / 2, 82, true)
    } else if (y > 5 && y < 48) {
      const gap = next() < .76 ? 10 : 40
      if (!pair(x, z, heading, gap, false)) continue
      const step = gap + 96
      pair(x + step * Math.sin(heading), z + step * Math.cos(heading), heading, gap, false)
    }
  }
  return result
}
