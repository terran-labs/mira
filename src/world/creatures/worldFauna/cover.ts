/**
 * How thick and tall the Alpine lake meadow's plant cover is at a point (#762), for the
 * animals' planner: small animals favour stops where they can be seen.
 *
 * This follows the open meadow's sward in groundcover.ts (the same forest floor sample, the
 * same shore field and the same weights), not what any one player's graphics settings draw.
 * A plan must be the same for every player, so nothing here reads a client setting: the grass
 * density and draw distance sliders change what is drawn, never what this returns.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { alpineForestFloorSampler } from '../../terrain/forest'
import { sierraMeadowGrass } from '../../terrain/groundcover'
import { smoothstep } from '../../terrain/noise'
import type { HeightSampler } from '../../terrain/sampler'
import { terrainFloraSeed } from '../../terrain/settings'
import { makeSierraShoreField } from '../../terrain/glacialShore'
import { sierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { sierraForestActive } from '../../terrain/forestLayout'

/** 0 bare or shingle to 1 a lush, tall sward; undefined where the world grows no meadow floor. */
export function worldFaunaCover(sampler: HeightSampler): ((x: number, z: number) => number) | undefined {
  const floorAt = alpineForestFloorSampler(sampler)
  if (!floorAt) return
  const data = sampler.data
  // The plant seed groundcover.ts plants with, so the shore's turf and shingle patches match.
  const seed = data.seed * 31 + 77 + Math.round(terrainFloraSeed.value) * 7919
  // The same basin frame groundcover.ts plants the shore with, so the shore follows the lake.
  const frame = sierraForestActive(data) ? sierraBasinFrame({ seed: data.seed, settings: data.settings, size: data.size }) : undefined
  const shoreAt = makeSierraShoreField(data.size, seed, (x, z) => sampler.heightAt(x, z), frame)
  const meadowGrass = sierraMeadowGrass.value
  const floor = { shelter: 0, root: 0, meadow: 0, soil: 0, dry: 0 }
  const shore = { bank: 0, gravel: 0, turf: 0, shoulder: 0, open: false }
  return (x, z) => {
    const wx = wrapCoord(x, data.size), wz = wrapCoord(z, data.size)
    // The lake's settled waterline is y = 0; the live sea level moves with weather and is
    // not the same for every player.
    shoreAt(wx, wz, sampler.heightAt(wx, wz), 0, shore)
    floorAt(wx, wz, floor)
    if (shore.open) return 0
    // How often a sward clump grows here, and how tall the lush patches run.
    const sward = meadowGrass * floor.soil * (0.55 + 0.3 * floor.meadow + 0.15 * shore.turf)
      * (1 - 0.75 * shore.gravel) * (1 - 0.55 * smoothstep(0.35, 0.8, floor.shelter))
    const lush = (0.7 + 0.3 * floor.meadow) * (1 - 0.35 * floor.dry)
    return Math.min(1, Math.max(0, Math.min(0.92, sward) * (0.45 + 0.55 * lush)))
  }
}
