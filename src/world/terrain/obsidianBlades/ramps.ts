import { fireRegionAt } from '../fireRegions'
import type { TerrainData } from '../generate'
import { fractures } from '../fireCrust'
import { structureHold } from '../heldGround'
import { length2D, smoothstep, subSeed } from '../noise'
import { wrapDelta } from '../landforms'
import { withinPolyline } from '../raster'
import { PAD_SURFACE_RADIUS, ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import type { BladeCluster, Shelf } from './layout'

/** roadDist stops at the shoulder, so a large root can reach a road even
 * when its centre reports open ground. Check the actual route and the full
 * site discs before either kind of glass writes a single height. */
export function rootClear(data: TerrainData, x: number, z: number, radius: number) {
  const reach = radius + 3
  const touches = (p: { x: number; z: number }, r: number) => {
    const u = wrapDelta(x, p.x, data.size), v = wrapDelta(z, p.z, data.size)
    return u * u + v * v < (reach + r) * (reach + r)
  }
  return !data.layout.spawns.some(p => touches(p, PAD_SURFACE_RADIUS))
    && !data.architectures?.some(p => touches(p, p.radius * p.scale))
    && !data.spaceBases?.some(p => touches(p, p.footprintRadius) || (p.featured && touches(p.featured, 36)))
    && !data.roads.some(r => withinPolyline(r.points, r.closed, x, z, reach + Math.max(ROAD_FLAT_HALF, r.width / 2)))
}

/** Cap the long, straight runs of exposed glass. Both shoulders must
 * survive the roads, settlements, cave portals and river carving. */
export function placeShelves(data: TerrainData, sample: HeightSampler, clusters: BladeCluster[]): Shelf[] {
  const { heights, cell, size, resolution: n, roadDist, lava, layout } = data
  const half = size / 2, held = structureHold(data)
  const taken = new Uint8Array(heights.length)
  const result: Shelf[] = []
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

  const cells: number[] = [], levels: number[] = []
  function cap(x: number, z: number, dx: number, dz: number, gap: number, width: number, river: boolean) {
    const extent = gap + 39, flank = width / 2 + 10
    if (Math.max(Math.abs(x), Math.abs(z)) + extent + flank >= half) return false
    const at = (d: number) => sample.heightAt(x + d * dx, z + d * dz)
    const base = (at(gap + 17) + at(-gap - 17)) * .5 - .68
    if (base < 2 || base > 65 || Math.abs(at(gap) - at(-gap)) > (river ? 9 : 4)) return false
    if (!river && Math.min(at(gap), at(-gap)) < base + 4) return false
    const rise = river ? 9 : 8
    const rx = Math.abs(dx) * extent + Math.abs(dz) * flank
    const rz = Math.abs(dz) * extent + Math.abs(dx) * flank
    cells.length = levels.length = 0
    for (let j = Math.ceil((z - rz + half) / cell); j * cell <= z + rz + half; j++) {
      for (let i = Math.ceil((x - rx + half) / cell); i * cell <= x + rx + half; i++) {
        const u = i * cell - half - x, v = j * cell - half - z
        const d = Math.abs(dx * u + dz * v) - gap, side = Math.abs(dz * u - dx * v)
        if (d >= 39 || side >= flank) continue
        const k = j * n + i
        const apron = d > 24 || side > width / 2 + 2
        if (held?.[k] || roadDist[k] < ROAD_FLAT_HALF || taken[k] === 2) {
          if (apron) continue
          return false
        }
        if (d < -4 && river) continue
        if (taken[k] || heights[k] < 1) {
          if (apron) continue
          return false
        }
        const skin = Math.max(0, Math.min(1, 1 - d / 12))
        // Leave room for the broken face. At the back of the glass the
        // recess and its derivative both vanish into the run up.
        const recess = skin * skin * (1.9 + 1.55 * skin * skin)
        const climb = rise * Math.max(0, 1 - Math.max(0, d) / 24) ** 2
        const y = base + climb - Math.min(rise, Math.max(0, -d) * 1.55 + recess)
        if (!apron && Math.abs(y - heights[k]) > (river ? 15 : 9)) return false
        const weight = smoothstep(flank, flank - 9, side) * smoothstep(39, 25, d)
        cells.push(k)
        levels.push(heights[k] + (y - heights[k]) * weight * (river ? smoothstep(-4, 0, d) : 1))
      }
    }
    // The outer plates spread up to 7 m sideways and 4 m past the lip.
    // Centre each bounding disc between that edge and the 12 m toe.
    // Three overlapping discs cover the corners without reserving a
    // whole slab width ahead of a lip on the opposite side of a road.
    const band = (width / 2 + 7) / 3, root = length2D(band, 8)
    for (const sign of [-1, 1]) {
      const offset = sign * (gap + 4)
      for (const across of [-2 * band, 0, 2 * band]) {
        if (!rootClear(data, x + dx * offset + dz * across, z + dz * offset - dx * across, root)) return false
      }
    }
    for (let i = 0; i < cells.length; i++) {
      const k = cells[i]
      heights[k] = levels[i]
      taken[k] = 2
    }
    for (const sign of [-1, 1]) result.push({
      x: x + sign * gap * dx, z: z + sign * gap * dz, ground: base,
      dirX: -sign * dx, dirZ: -sign * dz, length: 12, width, rise,
      thick: 1.4, seed: subSeed(data.seed, 16992 + result.length),
    })
    return true
  }
  for (const r of lava.rivers) {
    const p = r.points
    for (let i = 4; i < p.length - 4; i += 2) {
      const a = p[i - 3], b = p[i + 3], u = b.z - a.z, v = a.x - b.x
      const length = Math.sqrt(u * u + v * v)
      if (a.y - b.y > 6 || length < 1 || fireRegionAt(data, p[i].x, p[i].z).canyon < .15) continue
      if ([22, 27, 32, 37].some(gap => cap(p[i].x, p[i].z, u / length, v / length, gap, 22, true))) i += 9
    }
  }
  const p = fractures(layout, data.settings)
  // Walk each fracture once, starting at a different leg on each seed.
  const limit = size * size / 110000
  for (let k = 0; k < p.legs.length && result.length < limit; k++) {
    const index = (k + (data.seed >>> 0)) % p.legs.length
    const leg = p.legs[index]
    if (leg.length < 44 || (!leg.broad && fireRegionAt(data, leg.x, leg.z).plains > .15)) continue
    // Keep two cells of floor between the toes of opposing walls.
    // A narrower slot can close at both ends in the blend to the flank.
    cap(leg.x, leg.z, leg.dx, leg.dz, Math.max(8, leg.gap), Math.min(54, leg.length * .42), false)
  }
  return result
}
