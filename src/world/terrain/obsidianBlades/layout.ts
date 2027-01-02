import type { LaunchCorridor } from '../launchCorridor'
import { fireRegionAt } from '../fireRegions'
import { spread, type Direction } from './direction'
import { placeShelves, rootClear } from './ramps'
import { fissurePick, fractures } from '../fireCrust'
import type { TerrainData, TerrainPass } from '../generate'
import { rng, subSeed } from '../noise'
import { HeightSampler } from '../sampler'
import { wrapDelta } from '../landforms'


export interface Blade extends Direction { dx: number; dz: number; height: number; width: number; depth: number; tilt: number; seed: number }
export interface BladeCluster extends Direction { x: number; z: number; ground: number; radius: number; blades: Blade[] }

/** The middle of the lip. Ground is the datum of the whole rise.
 * The cap covers the last part. The direction points out over the gap. */
export interface Shelf extends Direction {
  x: number; z: number; ground: number
  length: number; width: number; rise: number; thick: number; seed: number
  /** Present on a driveable lip. The receiving bank of a one-way jump has no lip. */
  corridor?: LaunchCorridor
  overRiver?: boolean
}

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
    && !layout.spawns.some(p => {
      if (near(p, 88)) return true
      // Keep the mountain framed from an unoccupied landing pad. Allow
      // for a whole cluster and the outer ray of the arrival view cone.
      if (p !== layout.spawns[0] || !near(p, 220)) return false
      const dx = wrapDelta(x, p.x, size), dz = wrapDelta(z, p.z, size)
      const { gentleX, gentleZ } = layout.volcano
      const ahead = -dx * gentleX - dz * gentleZ
      return ahead > 0 && Math.abs(dx * gentleZ - dz * gentleX) < .6 * ahead + 1.2 * radius
    })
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
 * down away from the lead blade. */
function outcrop(data: TerrainData, x: number, z: number, height: number, seed: number): BladeCluster {
  const next = rng(seed)
  let u = next() * 2 - 1, v = next() * 2 - 1
  const length = Math.sqrt(u * u + v * v)
  if (length < .01) { u = 1; v = 0 }
  else { u /= length; v /= length }
  const lean = { dirX: u, dirZ: v }, tilt = .16 + next() * .22
  const radius = 16 + height * .295
  const blades: Blade[] = []
  const count = 4 + Math.floor(next() * 4)
  for (let i = 0; i < count; i++) {
    const side = i === 0 ? 0 : Math.ceil(i / 2) * (i % 2 ? 1 : -1) * radius * .19
    const along = i === 0 ? 0 : (next() - .5) * radius * .85
    const h = height * (i === 0 ? 1 : (.55 + .35 * next()) / (1 + .34 * i))
    const width = Math.max(3, h * (.116 + .062 * next()))
    blades.push({ dx: v * side + u * along, dz: -u * side + v * along,
      height: h, width, depth: width * (2.3 + .62 * next()), ...spread(lean, (next() - .5) * .66),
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
  return { x, z, ground: ground + Math.min(16, height * .17), radius, ...lean, blades }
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
      for (let d = -reach; d <= reach; d += cell) {
        const x = leg.x + d * leg.dz, z = leg.z - d * leg.dx
        const k = index(x, z)
        if (Math.min(data.heights[index(x + u, z + v)], data.heights[index(x - u, z - v)]) - data.heights[k] >= 1.4) {
          trough[k] = hot ? 3 : Math.max(2, trough[k])
        } else if (leg.gap >= 2 * cell && !trough[k]) {
          // A broad seam can be filled level before the pedestal goes in.
          // Keep its centre line out from between the leaning blades.
          trough[k] = 1
        }
      }
    }
    function crossesTrough(x: number, z: number, radius: number, ceiling: number) {
      const k = index(x, z), r = radius / cell
      for (let j = -Math.floor(r); j <= r; j++) for (let i = -Math.floor(r); i <= r; i++) {
        const t = k + j * n + i
        // Leave the full apron clear of lava. The dense centre of a
        // cluster can close a dry gully between neighbouring blades.
        const d = i * i + j * j
        // A road detour can put the leaning blades against a cliff and
        // close the dry lane between them. Check the uphill side too.
        if (d <= .67 * .67 * r * r && data.heights[t] > ceiling) return true
        if (d <= r * r && (data.heights[t] <= 0 || trough[t] === 3)) return true
        if (trough[t] === 2 && d < .25 * r * r) return true
        if (trough[t] === 1 && d <= 1) return true
      }
      return false
    }
    function fits(x: number, z: number, radius: number, giant: boolean, ridge: number, moved = false) {
      if (Math.max(Math.abs(x), Math.abs(z)) + radius + 6 >= size / 2) return false
      const y = sample.heightAt(x, z)
      if (y < 6 || y > 112 || sample.heightAt(x + 10, z) < y - 5) return false
      if (data.roadDist[Math.round((z + size / 2) / cell) * n + Math.round((x + size / 2) / cell)] < radius + 6) return false
      if (clusters.some(p => wrapDelta(x, p.x, size) ** 2 + wrapDelta(z, p.z, size) ** 2 < (p.radius + radius + (giant ? 70 : 128 - 85 * ridge) * scale) ** 2)) return false
      if (crossesTrough(x, z, radius, moved ? y + 11 : Infinity)) return false
      if (!clear(data, x, z, radius)) return false
      const r = .67 * radius
      if (Math.min(sample.heightAt(x + r, z), sample.heightAt(x - r, z),
        sample.heightAt(x, z + r), sample.heightAt(x, z - r)) < Math.max(3, y - 11)) return false
      return true
    }
    const target = s.spireHeight ? Math.round(size * size / (2048 * 2048) * 34) : 0
    const scale = Math.min(1, size / 2048)
    const next = rng(subSeed(data.seed, 1699))
    const attempts = Math.max(10000 * scale * scale, 100 * target)
    let giants = 0
    // Give tall coastal groups first pick of clear ground before
    // smaller foothill outcrops occupy their wider reservations.
    for (let k = 0; k < attempts * 2 && clusters.length < target; k++) {
      if (k < attempts && giants === 2) k = attempts
      let x = Math.round((next() - .5) * size / cell) * cell
      let z = Math.round((next() - .5) * size / cell) * cell
      const { plains, ridge } = fireRegionAt(data, x, z)
      const roll = next()
      const giant = plains > .51 && giants < 2
      if (!giant && (k < attempts || next() > .11 + .89 * ridge)) continue
      const height = Math.min(140, (giant ? .71 + .12 * roll : .18 + .66 * roll + .19 * plains) * s.spireHeight) * scale
      const radius = 16 + height * .295
      if (!fits(x, z, radius, giant, ridge)) continue
      // The clipped pedestal's farthest corner is (1, 1/.78 - 1)
      // in units of its radius. Try nearby sites without drawing another seed.
      const root = radius * 1.04
      if (!rootClear(data, x, z, root)) {
        let found = false
        search: for (let step = 1; step * cell <= radius; step *= 2) {
          for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
            if (!i && !j) continue
            const u = x + i * cell * step, v = z + j * cell * step
            if (!rootClear(data, u, v, root)) continue
            const region = fireRegionAt(data, u, v)
            if (giant && region.plains <= .51 || !fits(u, v, radius, giant, region.ridge, true)) continue
            x = u
            z = v
            found = true
            break search
          }
        }
        if (!found) continue
      }
      if (giant) giants++
      clusters.push(outcrop(data, x, z, height, subSeed(data.seed, 16990 + k)))
    }
    data.bladeClusters = clusters
    data.fireShelves = placeShelves(data, sample, clusters)
  },
}
