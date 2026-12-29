/** Only the stone footprints are needed to rule out a landing. Keep drawing code out of the terrain worker. */
import type { SliceStep } from '../../core/sliced'
import type { TerrainOutcropping } from './TerrainOutcroppings'
import { MARS_WIND } from './marsRegolith'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { hash2, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'

export const MARS_SITE_LIMIT = 14
export const MARS_SKIRT = -0.26

export function* layMarsSites(data: TerrainData, sampler: HeightSampler): Generator<SliceStep, TerrainOutcropping[]> {
  // Keep the original sites the colony road was routed around.
  if (data.riftTraffic) return data.riftTraffic.rocks
  const sites: TerrainOutcropping[] = []
  // Includes space bases, monuments, architecture, arches, insets and pads.
  const occupied = structuralOccupancy(data)
  const seed = subSeed(data.seed, 895)
  const normal = { x: 0, y: 1, z: 0 }
  const wind = -Math.atan2(MARS_WIND[1], MARS_WIND[0])
  const { size } = data

  function seat(x: number, z: number, sx: number, sz: number, top: number, yaw: number, kind: 0 | 1 | 2) {
    x = wrapCoord(x, data.size)
    z = wrapCoord(z, data.size)
    const centre = sampler.heightAndNormalAt(x, z, normal)
    const sy = top - centre
    const yardang = kind === 2
    if (centre < 4 || normal.y < 0.94 || sy < (yardang ? 3 : 12) || sy > sx * 1.5) return
    const radius = 1.34 * Math.max(sx, sz)
    const near = (p: { x: number; z: number }, margin: number) =>
      Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < radius + margin
    if (occupied.overlaps(x, z, radius, 10) || data.layout.spawns.some(p => near(p, 65))
        || sites.some(p => near(p, p.radius + (yardang ? 6 : 9))) || data.caves?.some(p => near(p, p.clearRadius + 10))
        || nearCavern(data, x, z, radius + 12)) return
    // A foot on the map seam can reach a channel in the adjacent tile.
    const intersects = (points: Parameters<typeof distanceToPolylineCapped>[0], closed: boolean, limit: number) => {
      const hit = (u: number, v: number) => distanceToPolylineCapped(points, closed, u, v, limit) < limit
      if (hit(x, z)) return true
      const nearX = Math.abs(x) + limit > size / 2, nearZ = Math.abs(z) + limit > size / 2
      const u = x - Math.sign(x) * size, v = z - Math.sign(z) * size
      return (nearX && hit(u, z)) || (nearZ && hit(x, v)) || (nearX && nearZ && hit(u, v))
    }
    if ((data.lava.lake && near(data.lava.lake, data.lava.lake.radius + 6))
        || data.lava.pools.some(p => near(p, p.radius + 6))
        || data.lava.rivers.some(r => intersects(r.points, false, radius + r.width + 6))
        || data.roads.some(r => {
          const limit = radius + Math.max(ROAD_SHOULDER, r.width / 2) + 6
          return intersects(r.points, r.closed, limit)
        })) return

    // Survey the ground under both the standing wall and its apron. Reject
    // a bad seat instead of cutting a terrace or moving a road.
    const c = Math.cos(yaw), s = Math.sin(yaw)
    let footMinY = centre, footMaxY = centre
    for (let j = 0; j < 24; j++) {
      const a = j * Math.PI / 12
      for (const r of [0.65, 1.03, 1.25]) {
        const u = sx * r * Math.cos(a), v = sz * r * Math.sin(a)
        const h = sampler.heightAt(x + u * c + v * s, z + v * c - u * s)
        footMinY = Math.min(footMinY, h)
        footMaxY = Math.max(footMaxY, h)
      }
    }
    if (footMinY < 2 || footMaxY - footMinY > sy * (yardang ? 0.85 : 0.58)) return
    sites.push({ x, y: centre, z, sx, sy, sz, radius, yaw, pitch: 0, roll: 0,
      archetype: kind, solid: true, footMinY, footMaxY,
      skirtBottomY: footMinY + MARS_SKIRT * sy, topY: top + sy * (yardang ? 0.42 : 0.08) })
  }

  // Trace downhill from steep ground. A change in gradient above the
  // break gives the surviving rim. Its elevation sets the whole group's cap.
  const goal = 2 + hash2(64, 11, seed) % 2
  let groups = 0
  for (let i = 0; i < 6800 && groups < goal && sites.length <= 6; i++) {
    if ((i & 511) === 511) yield
    const unit = (j: number) => hash2(i, j, seed) / 0x100000000
    const x = (unit(1) - 0.5) * size, z = (unit(2) - 0.5) * size
    const edge = sampler.heightAndNormalAt(x, z, normal)
    if (normal.y > 0.95 || edge < 12) continue
    const d = Math.hypot(normal.x, normal.z)
    const dx = normal.x / d, dz = normal.z / d
    const along = (r: number) => sampler.heightAt(x + r * dx, z + r * dz)
    let cap = edge
    for (let r = 5; r <= 50; r += 5) {
      const up = along(-r)
      if (up < cap + 0.7) break
      cap = up
    }
    if (cap - along(20) < 10) continue
    const fall = cap - along(86)
    if (fall < 15 || fall > 54) continue
    const width = Math.min(45, Math.max(27, 0.87 * fall + 7 + 6 * unit(3)))
    const first = sites.length
    const yaw = Math.atan2(dx, dz)
    // Preserve a clear corridor between remnants. The long axis follows
    // the old cliff, with the more distant remnants losing more rock.
    for (let j = 0; j < 5 && sites.length < first + 3 && sites.length < 8; j++) {
      const side = j === 0 ? 0 : (j % 2 ? -1 : 1) * (j < 3 ? 2.7 : 1.23)
      const advance = j === 0 ? 2.15 : j < 3 ? 3.17 : 4.49
      const sx = width * (j === 0 ? 1 : j < 3 ? 0.87 : 0.74)
      const u = (advance + 0.32 * unit(j + 5)) * width, v = side * width
      seat(x + dx * u + dz * v, z + dz * u - dx * v, sx, sx * (0.75 + unit(j + 15) * 0.23),
        cap, yaw + (unit(j + 10) - 0.5) * 0.6, j === 0 ? 1 : 0)
      if (j === 0 && first === sites.length) break
    }
    if (sites.length < first + 2) sites.length = first
    else groups++
  }

  yield
  // One fleet on an open flat. Stagger the prows independently of spacing.
  // Reject the entire run when a road or rolling ground leaves too few fins.
  const start = sites.length
  const [wx, wz] = MARS_WIND
  for (let i = 0; i < 520; i++) {
    if ((i & 255) === 255) yield
    const unit = (j: number) => hash2(i, 100 + j, seed) / 0x100000000
    const x = (unit(0) - 0.5) * size, z = (unit(1) - 0.5) * size
    if (sampler.heightAndNormalAt(x, z, normal) < 4 || normal.y < 0.993) continue
    const count = Math.min(MARS_SITE_LIMIT - start, 6 + Math.floor(unit(2) * 4))
    for (let j = 0; j < 11 && sites.length < start + count; j++) {
      const across = (j - 5) * 19
      const alongWind = (j % 2 ? -1 : 1) * (16 + 11 * unit(3 + j))
      const px = x + alongWind * wx - across * wz, pz = z + alongWind * wz + across * wx
      const length = 8 + 5 * unit(20 + j)
      seat(px, pz, length, 2.4 + 1.9 * unit(40 + j), sampler.heightAt(px, pz) + 3 + 5 * unit(60 + j), wind, 2)
    }
    if (sites.length >= start + 5 && sites.length >= 8) break
    sites.length = start
  }
  return sites
}
