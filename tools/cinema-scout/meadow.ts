/**
 * Where flowers grow, by the game's own ground cover rule (groundcover.ts Layer.tryPlantCell):
 * the same cell grid, hashes, noise fields and the flora's own `grow`, for the layers that gather
 * into flower pockets. Omitted, because they only thin a few metres at their edges: arch piers,
 * cave mouths, lava bank margins and the spawn pad feather. Flowers there are slightly overstated.
 */
import { FLORA, type Ground, type LayerSpec, type Plant, unit } from '../../src/world/terrain/flora'
import { CLUMP, POCKET, clumpAt, flowAt, groundCover } from '../../src/world/terrain/groundcover'
import { phash2, pperlin } from '../../src/world/terrain/noise'
import { terrainFlowers, terrainFloraSeed } from '../../src/world/terrain/settings'
import { seaLevel } from '../../src/world/seaLevel'
import { activate, type World } from './world'

const SHORE_MARGIN = 1.8, ROAD_CLEAR = 7.5, PAD_CLEAR = 16.8

export interface Flower { x: number; z: number; scale: number; r: number; g: number; b: number; shape: number }

export interface MeadowDensity {
  /** Share (0..1) of flower cells within `r` metres of (x, z) that grow a flower. */
  at(x: number, z: number, r?: number): number
  /** Every flower the game plants in the box, with its size and tint (the flora's own grow). */
  flowers(x0: number, z0: number, x1: number, z1: number): Flower[]
  layers: number
}

export function meadowDensity(w: World): MeadowDensity {
  activate(w)
  const d = w.data, flora = FLORA[d.settings.look]
  const treeLine = d.layout.summitHeight * 0.3
  const all = flora ? flora.layers(treeLine) : []
  const plants = all.filter(s => !s.shade && !s.motes)
  const specs: { spec: LayerSpec; seed: number }[] = []
  const base = d.seed * 31 + 77 + Math.round(terrainFloraSeed.value) * 7919
  all.forEach((spec, i) => { if (plants.includes(spec) && spec.pockets) specs.push({ spec, seed: (base + i * 1013) | 0 }) })
  // The flower amount at the top cover level (flowers 1): groundCover x budget x terrain.flowers.
  const amount = Number(groundCover.value) * 1 * Number(terrainFlowers.value)
  const sea = seaLevel(), size = d.size
  const g: Ground = { x: 0, z: 0, y: 0, patch: 0, region: 0, rock: 0, flow: 0, clumpD: 0, clump: 0, outX: 0, outZ: 0, treeLine, pocket: 0 }
  const p: Plant = { scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 }
  const pc = Math.max(1, Math.round(size * 0.012)), rc = Math.max(1, Math.round(size * 0.004)), kc = Math.max(1, Math.round(size / POCKET))
  const clumpPeriod = Math.round(size / CLUMP), clumpSeed = (d.seed * 7 + 5) | 0
  const half = size / 2, n = { x: 0, y: 1, z: 0 }
  const grows = (spec: LayerSpec, seed: number, cx: number, cz: number): boolean => {
    const cells = Math.round(size / spec.spacing)
    if (!(amount > 0) || unit(phash2(cx, cz, seed + 3, cells), 3) > amount) return false
    const h = phash2(cx, cz, seed, cells)
    const roll = spec.maxRoll22 ?? 1
    if (roll < 1 && unit(h, 22) > roll) return false
    const x = (cx + 0.1 + 0.8 * unit(h, 0)) * spec.spacing, z = (cz + 0.1 + 0.8 * unit(h, 10)) * spec.spacing
    const y = w.ground(x, z)
    w.sampler.normalAt(x, z, n)
    if (y < sea + SHORE_MARGIN || y > (spec.maxHeight ?? Infinity) || n.y < 0.84) return false
    const wx = w.wrap(x), wz = w.wrap(z)
    for (const s of d.layout.spawns) if (Math.hypot(w.delta(wx, s.x), w.delta(wz, s.z)) < PAD_CLEAR) return false
    if (w.depth(wx, wz) > 0) return false
    const ix = Math.min(d.resolution - 1, ((wx + half) / d.cell + 0.5) | 0), iz = Math.min(d.resolution - 1, ((wz + half) / d.cell + 0.5) | 0)
    if (d.roadDist[iz * d.resolution + ix] < ROAD_CLEAR) return false
    g.x = x; g.z = z; g.y = y; g.treeLine = treeLine
    g.rock = d.volcanic[iz * d.resolution + ix]
    g.patch = (spec.patch ?? true) ? 0.5 + 0.5 * pperlin(x * pc / size, z * pc / size, seed + 9, pc, pc) : 0
    g.region = (spec.region ?? true) ? 0.5 + 0.5 * pperlin(x * rc / size, z * rc / size, 4242, rc, rc) : 0
    g.flow = (spec.flow ?? true) ? flowAt(w.sampler, wx, wz, y - sea) : 0
    if (spec.clumps ?? true) clumpAt(g, x, z, clumpPeriod, clumpSeed)
    g.pocket = 0.5 + 0.5 * pperlin(x * kc / size, z * kc / size, seed + 21, kc, kc)
    p.scale = 0; p.lx = 0; p.lz = 0; p.shape = 0
    spec.grow(g, h, p)
    return p.scale > 0
  }
  return {
    layers: specs.length,
    flowers(x0, z0, x1, z1) {
      const out: Flower[] = []
      for (const { spec, seed } of specs) {
        const sp = spec.spacing
        for (let cx = Math.floor(x0 / sp); cx <= Math.floor(x1 / sp); cx++)
          for (let cz = Math.floor(z0 / sp); cz <= Math.floor(z1 / sp); cz++) {
            if (!grows(spec, seed, cx, cz)) continue
            const cells = Math.round(size / spec.spacing), h = phash2(cx, cz, seed, cells)
            out.push({ x: (cx + 0.1 + 0.8 * unit(h, 0)) * sp, z: (cz + 0.1 + 0.8 * unit(h, 10)) * sp, scale: p.scale, r: p.r, g: p.g, b: p.b, shape: p.shape })
          }
      }
      return out
    },
    at(x, z, r = 20) {
      let tried = 0, grown = 0
      for (const { spec, seed } of specs) {
        const sp = spec.spacing, stride = Math.max(1, Math.round(2 / sp))
        for (let cx = Math.floor((x - r) / sp); cx <= Math.floor((x + r) / sp); cx += stride)
          for (let cz = Math.floor((z - r) / sp); cz <= Math.floor((z + r) / sp); cz += stride) {
            const px = (cx + 0.5) * sp - x, pz = (cz + 0.5) * sp - z
            if (px * px + pz * pz > r * r) continue
            tried++
            if (grows(spec, seed, cx, cz)) grown++
          }
      }
      return tried ? grown / tried : 0
    },
  }
}
