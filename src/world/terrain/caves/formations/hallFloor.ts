import { rng } from '../../noise'
import { CLEAR_LANE_HALF, clearLaneDistance, floorAt, toLocal, toWorld, type CavernPlacement } from '../cavernShape'
import type { RockHit, RockSampler } from './surface'
import { WONDER_MODE_STONE, type BiomeWonderPalette, type WonderBuilder, type WonderLod } from './types'

interface Site { s: number; t: number }

/** Fallen slabs on the bank and under the vault. */
export function buildHallFloor(
  bd: WonderBuilder, c: CavernPlacement, pal: BiomeWonderPalette, lod: WonderLod, sample: RockSampler,
  hall: Site & { radiusLong: number; radiusWide: number }, focus: Site, joint: Site, sign: number,
) {
  const start = bd.idx.length
  const debris: { x: number; z: number; radius: number }[] = []
  const random = rng(c.seed ^ 0x67134ca)
  const pool = c.mineralPool
  const poolSite = pool && toLocal(c, pool.x, pool.z, { s: 0, t: 0 })
  const point = { x: 0, z: 0 }
  function ground(s: number, t: number) {
    if (clearLaneDistance(c, s, t) < CLEAR_LANE_HALF + 0.65) return
    toWorld(c, s, t, point)
    return sample(point.x - c.centreX, point.z - c.centreZ, floorAt(c, s, t), true, 1.25)
  }
  function vertex(hit: RockHit, lift: number) {
    if (lift < 0) bd.roots.push(bd.pos.length, hit.nx, hit.ny, hit.nz, 1)
    bd.rockData.push(hit.skin, hit.light, 0, 0)
    bd.fill.push(hit.fill)
    bd.mouth.push(hit.mouth)
    return bd.vertex(point.x - c.centreX, hit.y + lift, point.z - c.centreZ, pal.stone, WONDER_MODE_STONE, 0, 0, 0)
  }

  function shelf(s: number, t: number, radius: number, rise: number, tilt: number) {
    if (poolSite && pool && Math.hypot(s - poolSite.s, t - poolSite.t) < pool.radius + radius) return false
    const centre = ground(s, t)
    if (!centre) return false
    const cp = bd.checkpoint()
    const n = [8, 6, 5][lod]
    const rows = lod === 0 ? 4 : 3
    const u = Math.cos(tilt), v = Math.sin(tilt)
    let prev = -1
    for (let j = 0; j < rows; j++) {
      const at = bd.pos.length / 3
      const f = j / (rows - 1)
      for (let i = 0; i < n; i++) {
        const a = 2 * Math.PI * i / n
        const r = radius * (1 + 0.12 * Math.sin(3 * a + tilt) + 0.09 * Math.cos(5 * a))
          * (1 - 0.49 * f ** 3)
        const l = r * Math.cos(a), w = r * Math.sin(a) * 0.71
        const hit = ground(s + l * u - w * v, t + l * v + w * u)
        if (!hit || Math.abs(hit.y - centre.y) > 0.32 * radius) {
          bd.rollback(cp)
          return false
        }
        const h = f * (0.86 + 0.22 * Math.cos(a + tilt))
        vertex(hit, j ? rise * h : -hit.embed)
        if (prev < 0) continue
        const next = (i + 1) % n
        bd.idx.push(prev + i, at + i, prev + next, prev + next, at + i, at + next)
      }
      prev = at
    }
    toWorld(c, s, t, point)
    debris.push({ x: point.x - c.centreX, z: point.z - c.centreZ, radius: radius * 0.85 })
    const tip = vertex(centre, rise)
    for (let i = 0; i < n; i++) bd.idx.push(prev + i, tip, prev + (i + 1) % n)
    return true
  }

  let stones = 0
  const { radiusLong: a, radiusWide: b } = hall
  // Keep the seeded rockfall positions after removing twelve low fans.
  for (let i = 0; i < 12 * 5; i++) random()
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
      if (i < [8, 6, 4][lod] && shelf(s + ds, t - dt, r, height, tilt + j * 0.8)) stones++
    }
  }
  return { debris, stones, triangles: (bd.idx.length - start) / 3 }
}
