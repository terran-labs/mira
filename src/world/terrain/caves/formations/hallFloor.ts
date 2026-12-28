import { rng } from '../../noise'
import { CLEAR_LANE_HALF, clearLaneDistance, floorAt, toLocal, toWorld, type CavernPlacement } from '../cavernShape'
import type { RockHit, RockSampler } from './surface'
import { WONDER_MODE_STONE, type BiomeWonderPalette, type WonderBuilder, type WonderLod } from './types'

interface Site { s: number; t: number }

/** Shallow calcite terraces, fallen slabs and a wet channel on the spring's low bank. */
export function buildHallFloor(
  bd: WonderBuilder, c: CavernPlacement, pal: BiomeWonderPalette, lod: WonderLod, sample: RockSampler,
  hall: Site & { radiusLong: number; radiusWide: number }, focus: Site, joint: Site, sign: number,
) {
  const start = bd.idx.length
  const random = rng(c.seed ^ 0x67134ca)
  const pool = c.mineralPool
  const poolSite = pool && toLocal(c, pool.x, pool.z, { s: 0, t: 0 })
  const point = { x: 0, z: 0 }
  function ground(s: number, t: number) {
    if (clearLaneDistance(c, s, t) < CLEAR_LANE_HALF + 0.65) return
    toWorld(c, s, t, point)
    return sample(point.x - c.centreX, point.z - c.centreZ, floorAt(c, s), true, 1.25)
  }
  function vertex(hit: RockHit, lift: number, wet: number) {
    if (lift < 0) bd.roots.push(bd.pos.length, hit.nx, hit.ny, hit.nz, 1)
    bd.rockData.push(wet ? -wet : hit.skin, hit.light, 0, 0)
    bd.fill.push(hit.fill)
    bd.mouth.push(hit.mouth)
    return bd.vertex(point.x - c.centreX, hit.y + lift, point.z - c.centreZ, pal.stone, WONDER_MODE_STONE, 0, wet, 0)
  }

  // Look from the spring towards the shafts. Pick the lowest clear outlet on this side.
  // The centre is wet rock between two raised lips, using the dripstone's own wetness.
  function channel() {
    if (!pool || !poolSite) return false
    const toward = Math.atan2(focus.t - poolSite.t, focus.s - poolSite.s)
    const length = Math.min(8, pool.radius * 0.95)
    const outlets: { angle: number; height: number }[] = []
    for (let k = -5; k <= 5; k++) {
      const angle = toward + k * 0.21
      const r = pool.radius + length
      const tip = ground(poolSite.s + r * Math.cos(angle), poolSite.t + r * Math.sin(angle))
      if (tip) outlets.push({ angle, height: tip.y })
    }
    const rows = [24, 12, 8][lod]
    const cp = bd.checkpoint()
    for (const { angle } of outlets.sort((a, b) => a.height - b.height)) {
      const u = Math.cos(angle), v = Math.sin(angle)
      let prev = -1
      for (let j = 0; j <= rows; j++) {
        const d = j / rows, r = pool.radius - 0.8 + (length + 0.8) * d
        const bend = 0.45 * Math.sin(7 * d) - 0.16 * Math.sin(12 * d)
        const w = (0.94 + 0.17 * Math.sin(15 * d)) * (1 - 0.58 * d)
        const at = bd.pos.length / 3
        for (let i = -3; i <= 3; i++) {
          const side = bend + w * i / 3
          const hit = ground(poolSite.s + r * u - side * v, poolSite.t + r * v + side * u)
          if (!hit) break
          const a = Math.abs(i)
          const lift = a === 3 || !j || j === rows ? -hit.embed : a === 2 ? 0.095 + 0.025 * Math.sin(11 * d + i) : 0.018
          vertex(hit, lift, a < 2 ? 0.98 : a === 2 ? 0.28 : 0)
        }
        if (bd.pos.length / 3 !== at + 7) break
        if (prev >= 0) for (let i = 0; i < 6; i++) {
          bd.idx.push(prev + i, prev + i + 1, at + i, at + i, prev + i + 1, at + i + 1)
        }
        if (j === rows) return true
        prev = at
      }
      bd.rollback(cp)
    }
    return false
  }

  function shelf(s: number, t: number, radius: number, rise: number, tilt: number, slab: boolean) {
    if (poolSite && pool && Math.hypot(s - poolSite.s, t - poolSite.t) < pool.radius + radius) return false
    const centre = ground(s, t)
    if (!centre) return false
    const cp = bd.checkpoint()
    const n = (slab ? [8, 6, 5] : [10, 7, 5])[lod]
    const rows = lod === 0 ? 4 : 3
    const u = Math.cos(tilt), v = Math.sin(tilt)
    let prev = -1
    for (let j = 0; j < rows; j++) {
      const at = bd.pos.length / 3
      const f = j / (rows - 1)
      for (let i = 0; i < n; i++) {
        const a = 2 * Math.PI * i / n
        const r = radius * (1 + 0.12 * Math.sin(3 * a + tilt) + 0.09 * Math.cos(5 * a))
          * (slab ? 1 - 0.49 * f ** 3 : 1 - 0.72 * f)
        const l = r * Math.cos(a), w = r * Math.sin(a) * (slab ? 0.71 : 0.42)
        const hit = ground(s + l * u - w * v, t + l * v + w * u)
        if (!hit || Math.abs(hit.y - centre.y) > 0.32 * radius) {
          bd.rollback(cp)
          return false
        }
        const h = slab ? f * (0.86 + 0.22 * Math.cos(a + tilt)) : Math.sin(f * 1.4)
        vertex(hit, j ? rise * h : -hit.embed, slab ? 0 : f * 0.42)
        if (prev < 0) continue
        const next = (i + 1) % n
        bd.idx.push(prev + i, at + i, prev + next, prev + next, at + i, at + next)
      }
      prev = at
    }
    toWorld(c, s, t, point)
    const tip = vertex(centre, rise, slab ? 0 : 0.5)
    for (let i = 0; i < n; i++) bd.idx.push(prev + i, tip, prev + (i + 1) % n)
    return true
  }

  const run = channel()
  let swells = 0, stones = 0
  const { radiusLong: a, radiusWide: b } = hall
  // Low overlapping fans at the edges of the turning room, elongated along the wall.
  for (let i = 0; i < 12; i++) {
    const u = (i % 6 - 2.5) * 0.25 + random() * 0.09
    const d = sign * (i < 6 ? 1 : -1) * Math.sqrt(1 - u * u)
    if (shelf(hall.s + a * u, hall.t + b * d * (0.48 + random() * 0.2),
      2.4 + random() * 2, 0.05 + random() * 0.1, -u * d + random() * 0.3, false)) swells++
  }
  // Each fall has a broken slab at its centre and two smaller pieces ravelled out below it.
  for (let i = 0; i < 8; i++) {
    const u = (i % 3 - 1) * 0.47 + random() * 0.12
    const side = sign * (i % 2 ? 1 : -1)
    const s = i < 2 ? joint.s + (i ? 3 : -3) : hall.s + a * u
    const t = i < 2 ? joint.t : hall.t + b * side * Math.sqrt(0.79 - u * u)
    const tilt = random() * Math.PI
    for (let j = 0; j < 3; j++) {
      const r = (0.76 + random() * 0.68) / (1 + 0.84 * j)
      const ds = j ? (j === 1 ? 1 : -1) * (0.55 + random()) : 0
      const dt = side * j * (0.4 + random() * 0.65)
      const height = r * (0.38 + random() * 0.56)
      if (i < [8, 6, 4][lod] && shelf(s + ds, t - dt, r, height, tilt + j * 0.8, true)) stones++
    }
  }
  return { run, swells, stones, triangles: (bd.idx.length - start) / 3 }
}
