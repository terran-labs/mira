/**
 * Whale sharks (issue #717): the world as the planner sees it.
 *
 * Destinations are the world's real features: thermal vents, sunken structures, reef
 * clusters, kelp groves and sea cave mouths. Depth is liquid water ocean only: no lava seas,
 * frozen seas, dry worlds, or inland lakes, rivers and spring pools (#689). Anything standing
 * up from the bed (a wreck, a reef, a vent chimney, a sea cave's rock) counts as bed, so no
 * route runs through one and a family circles above it.
 *
 * Every input is a pure function of the generated world and the settled sea level, so every
 * client builds the same plan.
 */
import { wrapCoord } from '../../../../shared/wrap'
import {
  whaleSharkAdultLength, whaleSharkBreaches, whaleSharkCruise, whaleSharkCycle, whaleSharkFamilies,
  whaleSharkMinDepth, whaleSharksOn,
} from '../../../../shared/whaleSharkParams'
import { BENTHIC_STRIDE, worldReefLayout } from '../../terrain/benthic'
import type { TerrainData } from '../../terrain/generate'
import { HeightSampler } from '../../terrain/sampler'
import { buildSeabedLifeLayout } from '../../terrain/SeabedLife'
import { buildSeaCaveLayout, isInlandWaterAt } from '../../terrain/SeaCaves'
import { buildSunkenLayout, SUNKEN_KIND_HEIGHT } from '../../terrain/sunkenStructures'
import { DEFAULT_PLAN_OPTIONS, emptyPlan, planWhaleSharks, type WhaleSharkPlan, type WhaleSharkPlanOptions, type WhaleSite, type WhaleSharkWorld } from './plan'
import { vetPlan } from './pose'

/** Rough standing height of a reef formation per unit of its vertical scale, metres. Generous: it only keeps routes above. */
const REEF_TOP = 7
/** Side of the obstacle raster, metres. */
const OBSTACLE_CELL = 16

/** The sea a family can live in. */
export interface WhaleSharkSea {
  /** Settled sea level. */
  sea: number
  /** 1 water, 0 lava (world.seaKind). */
  seaKind: number
  frozen: boolean
}

/** Highest top of anything standing on the bed, in a coarse raster. */
class Obstacles {
  private readonly top = new Map<number, number>()
  constructor(private readonly size: number) {}
  private key(i: number, j: number): number {
    const n = Math.ceil(this.size / OBSTACLE_CELL)
    return (((j % n) + n) % n) * n + (((i % n) + n) % n)
  }
  /** Raise every raster cell within `radius` of (x, z) to at least `top`. */
  add(x: number, z: number, radius: number, top: number): void {
    const half = this.size / 2
    const i0 = Math.floor((wrapCoord(x, this.size) + half - radius) / OBSTACLE_CELL)
    const i1 = Math.floor((wrapCoord(x, this.size) + half + radius) / OBSTACLE_CELL)
    const j0 = Math.floor((wrapCoord(z, this.size) + half - radius) / OBSTACLE_CELL)
    const j1 = Math.floor((wrapCoord(z, this.size) + half + radius) / OBSTACLE_CELL)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = this.key(i, j)
      const was = this.top.get(k)
      if (was === undefined || top > was) this.top.set(k, top)
    }
  }
  at(x: number, z: number): number {
    const half = this.size / 2
    const i = Math.floor((wrapCoord(x, this.size) + half) / OBSTACLE_CELL)
    const j = Math.floor((wrapCoord(z, this.size) + half) / OBSTACLE_CELL)
    return this.top.get(this.key(i, j)) ?? -Infinity
  }
}

/** The planner's view of a generated world. Empty sites and zero depth everywhere when the sea is not liquid water. */
export function whaleSharkWorldOf(data: TerrainData, s: WhaleSharkSea): WhaleSharkWorld {
  const size = data.size
  const sea = s.sea
  const liquid = data.settings.dry <= 0 && s.seaKind === 1 && !s.frozen && Number.isFinite(sea)
  if (!liquid) return { seed: data.seed, size, sea, oceanDepthAt: () => 0, sites: [] }
  const sampler = new HeightSampler(data)
  const obstacles = new Obstacles(size)
  const sites: WhaleSite[] = []

  const layout = buildSeabedLifeLayout(data, sea, 1, false, true)
  for (const v of layout.vents) {
    obstacles.add(v.x, v.z, 6, v.y + v.height)
    sites.push({ x: v.x, z: v.z, y: v.y + v.height, kind: 'vent' })
  }
  for (const w of buildSunkenLayout(data, sea)) {
    const top = w.y + (SUNKEN_KIND_HEIGHT[w.kind] ?? 20) * w.scale
    obstacles.add(w.x, w.z, w.radius, top)
    sites.push({ x: w.x, z: w.z, y: top, kind: 'sunken' })
  }
  // Reefs: raster every formation; a site at each dense cluster (128 m bins of eight or more).
  const reef = worldReefLayout(data, sea).instances
  const bins = new Map<number, { x: number; z: number; top: number; n: number }>()
  const BIN = 128
  const nb = Math.ceil(size / BIN)
  for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
    const x = reef[i], y = reef[i + 1], z = reef[i + 2], sc = reef[i + 3], girth = reef[i + 6]
    const top = y + REEF_TOP * sc
    obstacles.add(x, z, 4 * Math.max(1, girth * sc), top)
    const bi = Math.floor((wrapCoord(x, size) + size / 2) / BIN), bj = Math.floor((wrapCoord(z, size) + size / 2) / BIN)
    const k = bj * nb + bi
    const b = bins.get(k) ?? { x: 0, z: 0, top: -Infinity, n: 0 }
    b.x += x; b.z += z; b.top = Math.max(b.top, top); b.n++
    bins.set(k, b)
  }
  for (const k of [...bins.keys()].sort((a, b) => a - b)) {
    const b = bins.get(k)!
    if (b.n >= 8) sites.push({ x: b.x / b.n, z: b.z / b.n, y: b.top, kind: 'reef' })
  }
  // Kelp groves: 128 m bins of twelve or more plants; a family circles above the canopy.
  const kbins = new Map<number, { x: number; z: number; top: number; n: number }>()
  for (const p of layout.kelp) {
    const bi = Math.floor((wrapCoord(p.x, size) + size / 2) / BIN), bj = Math.floor((wrapCoord(p.z, size) + size / 2) / BIN)
    const k = bj * nb + bi
    const b = kbins.get(k) ?? { x: 0, z: 0, top: -Infinity, n: 0 }
    b.x += p.x; b.z += p.z; b.top = Math.max(b.top, p.y + p.height); b.n++
    kbins.set(k, b)
  }
  for (const k of [...kbins.keys()].sort((a, b) => a - b)) {
    const b = kbins.get(k)!
    if (b.n >= 12) sites.push({ x: b.x / b.n, z: b.z / b.n, y: b.top, kind: 'kelp' })
  }
  // Sea caves: the rock is an obstacle out to its whole radius; the destination is open water
  // off it (the planner snaps it to the nearest safe cell, outside the rock).
  for (const c of buildSeaCaveLayout(data, sea, 1)) {
    obstacles.add(c.x, c.z, c.radius + 8, Math.max(c.topY, sea))
    sites.push({ x: c.x, z: c.z, y: c.topY, kind: 'cave' })
  }
  // Submerged caverns appended by later terrain passes (#705 phase 2) also count as rock.
  for (const cav of data.caverns ?? []) {
    const r = (cav as { clearRadius?: number }).clearRadius
    if (typeof r === 'number' && Number.isFinite(r)) obstacles.add(cav.x, cav.z, r, sea)
  }

  const oceanDepthAt = (x: number, z: number): number => {
    if (isInlandWaterAt(data, x, z, sea)) return 0
    const bed = Math.max(sampler.heightAt(x, z), obstacles.at(x, z))
    const d = sea - bed
    return d > 0 && Number.isFinite(d) ? d : 0
  }
  return { seed: data.seed, size, sea, oceanDepthAt, sites }
}

/** The planner's options from the registry. */
export function whaleSharkOptions(): WhaleSharkPlanOptions {
  return {
    families: whaleSharksOn.value ? whaleSharkFamilies.value : 0,
    cycle: whaleSharkCycle.value * 60,
    cruise: whaleSharkCruise.value,
    minDepth: whaleSharkMinDepth.value,
    adultLength: whaleSharkAdultLength.value,
    breaches: whaleSharkBreaches.value,
  }
}

/** Every family of a world, planned and checked against its water. */
export function planWorldWhaleSharks(data: TerrainData, s: WhaleSharkSea, o: WhaleSharkPlanOptions = DEFAULT_PLAN_OPTIONS): WhaleSharkPlan {
  if (!(o.families > 0)) return emptyPlan({ seed: data.seed, size: data.size, sea: s.sea }, o)
  return vetPlan(planWhaleSharks(whaleSharkWorldOf(data, s), o))
}
