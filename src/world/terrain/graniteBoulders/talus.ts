import type { TerrainData } from '../generate'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import type { GraniteInstance } from '../ShoreBoulders'
import type { HeightSampler } from '../sampler'
import { forestOccupancy } from '../forest'
import { nearCavern } from '../caves/cavernLayout'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { hash2, rng } from '../noise'
import { waterBodyAt } from '../../water/waterBody'

/** Build from the largest resting blocks inwards. Smaller pieces pack the
 * gaps and trail back towards the cliff. Only accepted fans reserve ground. */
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

    const fan: GraniteInstance[] = []
    function seat(px: number, pz: number, r: number): boolean {
      const radius = r * 1.17
      if (Math.max(Math.abs(px), Math.abs(pz)) > data.size / 2 - radius - data.cell) return false
      const ground = sampler.heightAndNormalAt(px, pz, n)
      if (ground < 3 || ground > high - 1 || n.y < 0.58 || n.y > 0.995) return false
      // Test cores instead of full bounding circles. Broken corners can
      // interlock, but a small chip cannot occupy the heart of a larger one.
      for (const other of fan) {
        const separation = 0.62 * (r + other.sx)
        if ((px - other.x) ** 2 + (pz - other.z) ** 2 < separation * separation) return false
      }
      if (structures.overlaps(px, pz, radius, 4) || trees.overlaps(px, pz, radius, 0.3)
        || occupied.overlaps(px, pz, radius * 0.7) || nearCavern(data, px, pz, radius + 6)
        || waterBodyAt(data, px, pz, ground - 2, 0, 1)) return false
      const block = r > 1.25, solid = r > 0.66
      const sy = r * ((block ? 0.92 : 0.66) + random() * 0.48)
      fan.push({
        x: px, y: ground - sy * 0.08, z: pz, radius, sx: r, sy, sz: r * (0.73 + random() * 0.31),
        pitch: Math.acos(n.y) * (0.46 + random() * 0.46),
        yaw: Math.atan2(n.x, n.z) + (random() - 0.5) * 2.2,
        roll: (random() - 0.5) * 0.63, form: random() < (block ? 0.31 : 0.55) ? 6 : 7,
        kind: r < 0.41 ? 1 : 0, rank: solid ? 0 : random() * 0.76, solid,
      })
      return true
    }

    const count = 3 + Math.floor(random() * 4)
    const run = toe + 6 + random() * 4
    const side = (random() - 0.5) * 4
    for (let i = 0; i < 28 && fan.length < count; i++) {
      const r = 1.48 + random() * 1.18
      const along = run + (random() - 0.5) * 6.5
      const across = side + (random() - 0.5) * 8.2
      seat(x + dx * along - dz * across, z + dz * along + dx * across, r)
    }
    if (fan.length < 3) continue
    const blocks = fan.length
    // Set the wedges against the large blocks first. Each wedge supplies
    // another resting place for scree, yielding an irregular, connected rim.
    for (let i = 0; i < blocks * 10; i++) {
      const parent = fan[i % blocks]
      const r = 0.45 + random() * 0.67
      const a = random() * Math.PI * 2
      const gap = (parent.sx + r) * (0.66 + random() * 0.33)
      seat(parent.x + Math.sin(a) * gap, parent.z + Math.cos(a) * gap, r)
    }
    const wedges = fan.length
    for (let i = 0; i < wedges * 9; i++) {
      const parent = fan[i % wedges]
      const r = 0.11 + random() * 0.29
      const a = Math.atan2(dx, dz) + (random() - 0.5) * 5.5
      const gap = parent.sx * 0.85 + r + random() ** 2 * 2.5
      seat(parent.x - Math.sin(a) * gap, parent.z - Math.cos(a) * gap, r)
    }
    for (const stone of fan) {
      occupied.register({ x: stone.x, z: stone.z, radius: stone.radius * 0.7, clearance: 0, category: 'talus' })
      out.push(stone)
    }
    fans++
  }
  return out
}
