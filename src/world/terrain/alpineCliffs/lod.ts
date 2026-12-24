import { smoothstep } from '../noise'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import { MAX_PIECES } from './bands'

const DESKTOP = [165, 345, 710]
const PHONE = [72, 163, 364]

/** Collect the visible set before assigning detail. Never drop an entire
 * buttress because the preceding ones spent the phone's triangle budget. */
export class CliffView {
  readonly sites: TerrainOutcropping[] = []
  readonly x = new Float64Array(MAX_PIECES)
  readonly z = new Float64Array(MAX_PIECES)
  private readonly distance = new Float64Array(MAX_PIECES)
  private readonly ranked = new Float64Array(MAX_PIECES)
  count = 0

  add(it: TerrainOutcropping, x: number, z: number, d2: number, eye: number): void {
    const i = this.count++
    this.sites[i] = it
    this.x[i] = x
    this.z[i] = z
    const dy = Math.max(0, eye - it.topY, it.y - eye)
    // Keep a smooth ordering inside overlapping footprints as well.
    const radius = it.radius * 0.76
    this.distance[i] = Math.sqrt(d2 + dy * dy + radius * radius) - radius + 1
  }

  private tier(d: number, ends: number[]): number {
    return d < ends[0] ? 0 : d < ends[1] ? 1 : d < ends[2] ? 2 : 3
  }

  // Find the largest continuous detail radius that fits. The entire planet
  // fits at level 3. Rank once and price each tier nearest first, without
  // reordering the draw slots or dropping distant silhouettes.
  scale(costs: readonly { triPerInst: number }[], budget: number): number {
    this.ranked.set(this.distance)
    this.ranked.fill(Infinity, this.count)
    this.ranked.sort()
    let low = 0, high = 1, scale = 1
    for (let step = 0; step < 15; step++) {
      let cost = this.count * costs[3].triPerInst
      for (let i = 0; i < this.count; i++) {
        const tier = this.tier(this.ranked[i] / scale, PHONE)
        if (tier === 3) break
        cost += costs[tier].triPerInst - costs[3].triPerInst
        if (cost > budget) break
      }
      if (cost <= budget) {
        if (scale === 1) return scale
        low = scale
      } else high = scale
      scale = (low + high) / 2
    }
    return low
  }

  lod(i: number, mobile: boolean, scale: number): number {
    return this.tier(this.distance[i] / scale, mobile ? PHONE : DESKTOP)
  }

  morph(i: number, lod: number, mobile: boolean, scale: number): number {
    if (lod === 3) return 0
    const end = (mobile ? PHONE : DESKTOP)[lod] * scale
    return smoothstep(end * 0.68, end, this.distance[i])
  }
}
