import { placeShelves } from './ramps'
import { fissurePick, fractures } from '../fireCrust'
import type { TerrainData, TerrainPass } from '../generate'
import { rng, subSeed } from '../noise'
import { HeightSampler } from '../sampler'
import { wrapDelta } from '../landforms'


export interface Blade { dx: number; dz: number; height: number; width: number; depth: number; turn: number; tilt: number; seed: number }
export interface BladeCluster { x: number; z: number; ground: number; radius: number; lean: number; blades: Blade[] }

/** The middle of the lip. Ground is the datum of the whole rise.
 * The cap covers the last part. Heading is +Z towards +X, in radians. */
export interface Shelf {
  x: number; z: number; ground: number; heading: number
  length: number; width: number; rise: number; thick: number; seed: number
}

/** Flat test bed for the slab builder, with two opposing ramps per gap. */
export const exampleShelves: Shelf[] = [
  { x: -60, z: -5, ground: 0, heading: 0, length: 24, width: 16, rise: 4, thick: 1.2, seed: 1 },
  { x: 0, z: -20, ground: 0, heading: 0, length: 24, width: 20, rise: 6, thick: 1.8, seed: 2 },
  { x: 60, z: -41, ground: 0, heading: 0, length: 28, width: 24, rise: 7, thick: 2, seed: 3 },
].flatMap(s => [s, { ...s, z: -s.z, heading: Math.PI, seed: s.seed + 3 }])

export function bladeClusters(data: TerrainData): readonly BladeCluster[] {
  return data.bladeClusters ?? []
}

export function shelves(data: TerrainData): readonly Shelf[] {
  return data.fireShelves ?? []
}

/** Reject the entire apron if it crosses a reserved site. */
function clear(data: TerrainData, x: number, z: number, radius: number) {
  const { size, layout } = data
  const near = (p: { x: number; z: number }, r: number) =>
    wrapDelta(x, p.x, size) ** 2 + wrapDelta(z, p.z, size) ** 2 < (radius + r) ** 2
  return !near(layout.volcano, layout.volcano.radius * .8)
    && !layout.spawns.some(p => near(p, 88))
    && !data.spaceBases?.some(p => near(p, p.footprintRadius + 45))
    && !data.architectures?.some(p => near(p, 60))
    && !data.arches?.some(p => near(p, 50))
    && !data.caves?.some(p => near(p, 70))
    && !data.caverns?.some(p => near(p, p.length + Math.abs(p.bend) + 65))
    && !(data.monument && near(data.monument, data.monument.radius + 14))
    && !data.lava.pools.some(p => near(p, p.radius + 8))
    && !data.lava.rivers.some(r => r.points.some(p => near(p, r.width * .5 + 10)))
}

/** Reserve the long side of a joint for a row of splinters, stepped
 * down away from the lead blade. Angles run from +Z towards +X. */
function outcrop(data: TerrainData, x: number, z: number, height: number, seed: number): BladeCluster {
  const next = rng(seed)
  let u = next() * 2 - 1, v = next() * 2 - 1
  const length = Math.sqrt(u * u + v * v)
  if (length < .01) { u = 1; v = 0 }
  else { u /= length; v /= length }
  const lean = Math.atan2(u, v), tilt = .16 + next() * .22
  const radius = 16 + height * .295
  const blades: Blade[] = []
  const count = 4 + Math.floor(next() * 4)
  for (let i = 0; i < count; i++) {
    const side = i === 0 ? 0 : Math.ceil(i / 2) * (i % 2 ? 1 : -1) * radius * .19
    const along = i === 0 ? 0 : (next() - .5) * radius * .85
    const h = height * (i === 0 ? 1 : (.55 + .35 * next()) / (1 + .34 * i))
    const width = Math.max(3, h * (.116 + .062 * next()))
    blades.push({ dx: v * side + u * along, dz: -u * side + v * along,
      height: h, width, depth: width * (2.3 + .62 * next()), turn: lean + (next() - .5) * .66,
      tilt: tilt + (next() - .5) * .09, seed: subSeed(seed, i) })
  }
  const { cell, resolution: n, heights, volcanic, size } = data
  const cx = Math.round((x + size / 2) / cell), cz = Math.round((z + size / 2) / cell)
  const ground = heights[cz * n + cx]
  const reach = Math.ceil(radius / cell)
  for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
    const a = Math.abs(u * i + v * j), b = Math.abs(v * i - u * j)
    const foot = 1 - Math.max(a, b * 1.18, (a + b) * .78) * cell / radius
    if (foot <= 0) continue
    const k = (cz + j) * n + cx + i
    const rise = foot * Math.min(16, height * .17)
    heights[k] += rise
    volcanic[k] = Math.max(volcanic[k], Math.min(1, foot * 3))
  }
  return { x, z, ground: ground + Math.min(16, height * .17), radius, lean, blades }
}

export const bladePass: TerrainPass = {
  name: 'blades',
  run(data) {
    const { size, cell, resolution: n, settings: s } = data
    const clusters: BladeCluster[] = []
    const sample = new HeightSampler(data)
    // A line on the fracture plan may lie under another fold. Reserve
    // the surviving troughs before the spires lift their own pedestals.
    const trough = new Uint8Array(n * n)
    const index = (x: number, z: number) => ((Math.round((z + size / 2) / cell) + n - 1) % (n - 1)) * n
      + (Math.round((x + size / 2) / cell) + n - 1) % (n - 1)
    const { legs } = fractures(data.layout, s)
    for (let family = 0; family < legs.length; family++) {
      const leg = legs[family]
      const hot = fissurePick(data.seed, leg, family) !== undefined
      const u = leg.dx * leg.gap, v = leg.dz * leg.gap
      const reach = Math.floor(leg.length / (2 * cell)) * cell
      let run = 0
      for (let d = -reach; d <= reach; d += cell) {
        const x = leg.x + d * leg.dz, z = leg.z - d * leg.dx
        const k = index(x, z)
        if (Math.min(data.heights[index(x + u, z + v)], data.heights[index(x - u, z - v)]) - data.heights[k] >= 1.4) {
          if (hot) trough[k] = 1
          // A short dip between folds ends by itself. Keep a clear
          // throat through longer gullies, including the cold ones.
          else if (++run * cell >= 20) trough[index(x - 2 * cell * leg.dz, z + 2 * cell * leg.dx)] = 1
        } else run = 0
      }
    }
    function crossesTrough(x: number, z: number, radius: number) {
      const k = index(x, z), r = radius / cell
      for (let j = -Math.floor(r); j <= r; j++) for (let i = -Math.floor(r); i <= r; i++) {
        const t = k + j * n + i
        if ((data.heights[t] <= 0 || trough[t]) && i * i + j * j <= r * r) return true
      }
      return false
    }
    const target = s.spireHeight ? Math.round(size * size / (2048 * 2048) * (20 + 72 * s.cragDensity) * s.cragDensity) : 0
    const scale = Math.min(1, size / 2048)
    const next = rng(subSeed(data.seed, 1699))
    const attempts = Math.max(4000 * scale * scale, 100 * target)
    for (let k = 0; k < attempts && clusters.length < target; k++) {
      const x = Math.round((next() - .5) * size / cell) * cell
      const z = Math.round((next() - .5) * size / cell) * cell
      const height = Math.min(140, s.spireHeight * (.16 + .55 * next() + .4 * Math.max(0, .42 - s.cragDensity))) * scale
      const radius = 16 + height * .295
      if (Math.max(Math.abs(x), Math.abs(z)) + radius + 6 >= size / 2) continue
      const y = sample.heightAt(x, z)
      if (y < 6 || y > 112 || sample.heightAt(x + 10, z) < y - 5) continue
      if (data.roadDist[Math.round((z + size / 2) / cell) * n + Math.round((x + size / 2) / cell)] < radius + 6) continue
      if (clusters.some(p => wrapDelta(x, p.x, size) ** 2 + wrapDelta(z, p.z, size) ** 2 < (p.radius + radius + (152 - 145 * s.cragDensity) * scale) ** 2)) continue
      if (crossesTrough(x, z, radius)) continue
      if (!clear(data, x, z, radius)) continue
      const r = .67 * radius
      if (Math.min(sample.heightAt(x + r, z), sample.heightAt(x - r, z),
        sample.heightAt(x, z + r), sample.heightAt(x, z - r)) < Math.max(3, y - 11)) continue
      clusters.push(outcrop(data, x, z, height, subSeed(data.seed, 16990 + k)))
    }
    data.bladeClusters = clusters
    data.fireShelves = placeShelves(data, sample, clusters)
  },
}
