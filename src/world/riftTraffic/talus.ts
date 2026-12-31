import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import { MARS_ROCK_SKIRT_DEPTH, MARS_ROCK_SOLID_MIN_RADIUS, type MarsRock } from '../terrain/marsRockLayout'
import { rng, subSeed } from '../terrain/noise'
import type { HeightSampler } from '../terrain/sampler'
import type { TrafficPlan } from './plan'
import { distance, offset, type Point } from './tracks'

export type Fragment = MarsRock & { fan: number }

// Both lanes run with their outer bank on the right. Keep each stone's
// entire rotating footprint two metres beyond the packed half lane.
function clearsLanes(x: number, z: number, reach: number, points: Point[], size: number) {
  const clear = 2.5 + 2 + reach
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length]
    const dx = b.x - a.x, dz = b.z - a.z
    const u = wrapDelta(a.x, x, size)
    if (Math.abs(u) > Math.abs(dx) + clear) continue
    const v = wrapDelta(a.z, z, size)
    const t = Math.max(0, Math.min(1, (u * dx + v * dz) / (dx * dx + dz * dz || 1)))
    if ((u - t * dx) ** 2 + (v - t * dz) ** 2 < clear * clear) return false
  }
  return true
}

/** Debris falls in separate fans from exposed road cuts. The existing
 * rock batches decide which fragments can be shown without another draw. */
export function fallenRock(ground: HeightSampler, plan: TrafficPlan,
  blocked: (x: number, z: number, radius: number) => boolean): Fragment[] {
  const { size, resolution, cell, seed, riftStart } = ground.data
  const { points, town, port, deepCuts } = plan
  if (!deepCuts?.length) return []
  const cuts = new Set(deepCuts)
  // The first 80 m of a player's drive can cross the graded road at an angle.
  const departure = riftStart && [riftStart,
    offset(riftStart, -Math.sin(riftStart.heading), -Math.cos(riftStart.heading), 80, 0)]
  const random = rng(subSeed(seed, 1409))
  const near = (p: Point, q: Point, limit: number) => wrapDistance(p.x, p.z, q.x, q.z, size) < limit
  const grid = (x: number) => Math.round((wrapCoord(x, size) + size / 2) / cell)
  const sources = []
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], a = points[i - 1], b = points[i + 1]
    if (near(p, town, 200) || near(p, port, 120)) continue
    const len = distance(a, b)
    if (len < 1 || len < 0.98 * (distance(a, p) + distance(p, b))) continue
    const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len
    const floor = ground.heightAt(p.x, p.z)
    const bank = offset(p, dx, dz, 0, 15)
    const rise = ground.heightAt(bank.x, bank.z) - floor
    if (rise < 3) continue
    const foot = offset(p, dx, dz, 0, 5)
    if (!cuts.has(grid(p.x) + resolution * grid(p.z)) &&
        !cuts.has(grid(foot.x) + resolution * grid(foot.z))) continue
    // Diagonal cuts expose most of the stepped edge. Stop favouring
    // height once a bank is tall enough to shed a whole fan.
    const score = Math.min(1, rise / 6) * (0.3 + Math.abs(dx * dz)) * (0.55 + random())
    sources.push({ p, dx, dz, score, floor })
  }
  const out: Fragment[] = []
  const fans: Point[] = []
  for (const { p, dx, dz, floor } of sources.sort((a, b) => b.score - a.score)) {
    const gap = 14 + random() * 18
    if (fans.some(q => near(p, q, gap))) continue
    const start = out.length
    const span = 4 + random() * 5, attempts = 14 + Math.floor(random() * 17)
    for (let j = 0; j < attempts && out.length < 300; j++) {
      const run = random()
      const radius = 0.15 + 1.1 * run ** 3
      const along = (random() + random() - 1) * span * (0.65 + run)
      const q = offset(p, dx, dz, along, 7 + (1 - run) * 3 + (random() - 0.5) * 2)
      const x = wrapCoord(q.x, size), z = wrapCoord(q.z, size)
      const reach = Math.SQRT2 * radius
      const h = ground.heightAt(x, z)
      if (h < floor - 1 || h > floor + 6 || blocked(x, z, reach)) continue
      if (departure && !clearsLanes(x, z, reach, departure, size)) continue
      if (out.some(r => near(r, q, radius + r.radius)) || !clearsLanes(x, z, reach, points, size)) continue
      const sy = radius * (0.6 + random() * 0.4)
      const footMinY = Math.min(h, ground.heightAt(x + radius, z), ground.heightAt(x - radius, z),
        ground.heightAt(x, z + radius), ground.heightAt(x, z - radius))
      // The two forms rise 0.82 or 0.86 units above their origin.
      const variant = random() < 0.5 ? 0 : 1
      const height = MARS_ROCK_SKIRT_DEPTH + (variant ? 0.86 : 0.82)
      const y = h + sy * (MARS_ROCK_SKIRT_DEPTH - height / 3)
      out.push({ fan: fans.length, x, y, z, radius, variant, footMinY, sx: radius, sy, sz: radius * (0.56 + random() * 0.44),
        pitch: 0, yaw: random() * Math.PI * 2, roll: 0, solid: radius >= MARS_ROCK_SOLID_MIN_RADIUS })
    }
    if (out.length === 300) break
    if (out.length > start) fans.push(p)
  }
  return out
}
