/**
 * Where Fire's ground cover sends up its ember sprouts, so that moss is not laid over them (#1093).
 *
 * The ground cover (../groundcover.ts) plants in a rolling window round the camera and keeps no list to ask.
 * What grows in a cell depends on the cell alone, though, so this works out the same cells from the same
 * hashes and asks the same layers (../flora.ts). It leaves out the ground cover's own clearances (roads, pads,
 * lava banks), where it may name a sprout that is not there: a cushion lost, never a cushion grown through.
 */
import { FLORA, unit, type Ground, type Plant } from '../flora'
import { CLUMP, clumpAt } from '../groundcover'
import { bankAt, type BankSources } from '../lavaBanks'
import { phash2, pperlin } from '../noise'
import type { HeightSampler } from '../sampler'
import { permitsRoot } from '../surface'
import { terrainFloraSeed } from '../settings'

/** The ground cover's own numbers: how far from lava its growth is fed, and the bare margin at the shore. */
const FED = 35, SHORE = 1.8

/** Tells whether any sprout comes up within `radius` metres of a place. */
export function emberSprouts(sampler: HeightSampler, banks: BankSources) {
  const { data } = sampler, { size } = data, half = size / 2
  const seed = data.seed * 31 + 77 + Math.round(terrainFloraSeed.value) * 7919
  const layers = (FLORA[Math.round(data.settings.look)]?.layers(0) ?? [])
    .map((spec, i) => ({ spec, seed: (seed + i * 1013) | 0, cells: Math.round(size / spec.spacing) }))
    .filter(l => !l.spec.motes)
  const patches = Math.max(1, Math.round(size * 0.012)), regions = Math.max(1, Math.round(size * 0.004))
  const bank = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }, last = data.resolution - 1
  const at = (v: number) => Math.min(last, Math.max(0, Math.round((v + half) / data.cell)))
  const ground: Ground = { x: 0, z: 0, y: 0, patch: 0, region: 0, rock: 0, flow: 0, clumpD: 0, clump: 0, outX: 0, outZ: 0, treeLine: 0, pocket: 0 }
  const plant: Plant = { scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 }

  return (px: number, pz: number, radius: number): boolean => {
    for (const { spec, seed, cells } of layers) {
      const s = spec.spacing
      for (let cx = Math.floor((px - radius) / s); cx <= (px + radius) / s; cx++) for (let cz = Math.floor((pz - radius) / s); cz <= (pz + radius) / s; cz++) {
        const h = phash2(cx, cz, seed, cells)
        const x = (cx + 0.1 + 0.8 * unit(h, 0)) * s, z = (cz + 0.1 + 0.8 * unit(h, 10)) * s
        if ((x - px) ** 2 + (z - pz) ** 2 > radius * radius) continue
        const y = sampler.heightAt(x, z)
        if (!permitsRoot(sampler, x, z)) continue
        let away = Math.max(0, y - SHORE) * 2.5
        if (bankAt(banks, x, z, FED, bank)) away = Math.min(away, Math.max(0, bank.distance))
        const fed = Math.max(0, 1 - away / FED)
        ground.x = x; ground.z = z; ground.y = y; ground.flow = fed * fed
        ground.rock = data.volcanic[at(z) * data.resolution + at(x)]
        ground.patch = 0.5 + 0.5 * pperlin(x * patches / size, z * patches / size, seed + 9, patches, patches)
        ground.region = 0.5 + 0.5 * pperlin(x * regions / size, z * regions / size, 4242, regions, regions)
        clumpAt(ground, x, z, Math.round(size / CLUMP), (data.seed * 7 + 5) | 0)
        plant.scale = 0
        spec.grow(ground, h, plant)
        if (plant.scale > 0) return true
      }
    }
    return false
  }
}
