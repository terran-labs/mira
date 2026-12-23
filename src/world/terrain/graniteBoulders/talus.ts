import type { TerrainData } from '../generate'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import type { GraniteInstance } from '../ShoreBoulders'
import type { HeightSampler } from '../sampler'
import { forestOccupancy } from '../forest'
import { nearCavern } from '../caves/cavernLayout'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { hash2, rng } from '../noise'
import { waterBodyAt } from '../../water/waterBody'

/** A discontinuous fan below a steep source. Larger fragments run farther
 * downslope. A dense scatter of small flakes stays against the headwall. */
export function plantTalus(data: TerrainData, sampler: HeightSampler, sources: TerrainOutcropping[]): GraniteInstance[] {
  const out: GraniteInstance[] = []
  const structures = structuralOccupancy(data), trees = forestOccupancy(data)
  const occupied = new SceneryOccupancy(data.size)
  const n = { x: 0, y: 1, z: 0 }
  let fans = 0
  for (const source of sources) {
    if (fans >= 24) break
    const { x, z, sz, sx } = source
    const high = sampler.heightAndNormalAt(x, z, n)
    if (high < 21 || n.y > 0.9) continue
    const random = rng(hash2(Math.floor(x), Math.floor(z), data.seed))
    const length = Math.hypot(n.x, n.z)
    const dx = n.x / length, dz = n.z / length
    const toe = Math.min(sx, sz) * 1.12
    const bottom = sampler.heightAt(x + dx * (toe + 12), z + dz * (toe + 12))
    if (bottom > high - 4 || bottom < 5) continue
    const start = out.length
    const chips = rng(hash2(Math.floor(z), Math.floor(x), data.seed))
    for (let i = 0; i < 86; i++) {
      const t = random() ** 1.45
      const run = toe + 19 * t
      const spread = (random() + random() - 1) * (6 + 11 * t)
      const px = x + dx * run - dz * spread, pz = z + dz * run + dx * spread
      if (Math.max(Math.abs(px), Math.abs(pz)) > data.size / 2 - 4) continue
      const ground = sampler.heightAndNormalAt(px, pz, n)
      if (ground < 3 || ground > high - 1 || n.y < 0.58 || n.y > 0.995) continue
      const r = (0.19 + t * t * 1.63) * (0.58 + random() * 0.74)
      const radius = r * 1.17
      if (structures.overlaps(px, pz, radius, 4) || trees.overlaps(px, pz, radius, 0.3)
        || occupied.overlaps(px, pz, radius * 0.74) || nearCavern(data, px, pz, radius + 6)
        || waterBodyAt(data, px, pz, ground - 2, 0, 1)) continue
      const sy = r * (0.55 + random() * 0.38)
      const solid = r > 0.66
      out.push({
        x: px, y: ground - sy * 0.11, z: pz, radius, sx: r, sy, sz: r * (0.62 + random() * 0.36),
        pitch: Math.acos(n.y) * 0.84, yaw: Math.atan2(n.x, n.z) + (random() - 0.5) * 0.86,
        roll: (random() - 0.5) * 0.36, form: random() < 0.46 ? 6 : 7, kind: r < 0.41 ? 1 : 0,
        rank: solid ? 0 : random() * 0.82, solid,
      })
      // Chipped pieces bank against the uphill side of a stopped block.
      // Keep this stream independent so the large rocks retain their seats.
      if (solid) {
        const count = 5 + Math.floor(chips() * 9)
        for (let j = 0; j < count; j++) {
          const a = Math.atan2(dx, dz) + (chips() - 0.5) * 3.8
          const size = Math.min(r * 0.34, 0.39) * (0.35 + chips() * 0.7)
          const gap = r * (0.75 + chips() * 0.94)
          const cx = px - Math.sin(a) * gap, cz = pz - Math.cos(a) * gap
          const h = sampler.heightAndNormalAt(cx, cz, n)
          if (n.y < 0.58 || Math.abs(h - ground) > gap || structures.overlaps(cx, cz, size, 2)
            || occupied.overlaps(cx, cz, size * 0.35) || waterBodyAt(data, cx, cz, h - 1, 0, 1)) continue
          out.push({
            x: cx, y: h - size * 0.06, z: cz, radius: size * 1.17,
            sx: size, sy: size * (0.57 + chips() * 0.44), sz: size * 0.74,
            yaw: a, pitch: Math.acos(n.y) * 0.48, roll: chips() - 0.5,
            kind: 1, form: 6, rank: chips(), solid: false,
          })
        }
      }
      occupied.register({ x: px, z: pz, radius: radius * 0.75, clearance: 0, category: 'talus' })
    }
    if (out.length > start) fans++
  }
  return out
}
