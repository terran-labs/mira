import type { TerrainData } from '../../generate'
import { HeightSampler } from '../../sampler'
import type { SurfaceMesh } from '../caveSurface'
import type { CavernPlacement } from '../cavernShape'
import type { CavernRockMesh, CavernVolume } from '../cavernVolume'
import { isSeaCavern } from '../seaCaveLayout'
import { isFeaturePermitted, resolveBiomeContext } from '../../../biomeCanon'
import { WonderBuilder, indexCavernRockSurface, paletteForCavern, type BiomeWonderPalette, type WonderLod } from './types'
import { type SpeleothemSite, buildSpeleothems, planSpeleothems } from './speleothems'
import { buildGreatHall, hallVault, hasHallSpace } from './greatHall'
import { hallSand } from './hallSand'

export interface HallSettings { lod: WonderLod; density: number }

/** Exactly the attributes of one draw with the vault material, including the ordinary drips. */
export interface HallStone extends HallSettings {
  sand: Float32Array
  solid: SurfaceMesh
  feet: { x: number; z: number; radius: number }[]
  /** Local bounds of the new formations alone. The ordinary drips span the whole cave. */
  bounds: [number, number, number, number, number, number]
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  rockData: Float32Array
  fill: Float32Array
  mouth: Float32Array
  hangingRoots: WonderBuilder['hangingRoots']
  speleothems: number
}

export type HallVolume = CavernVolume & { hall?: HallStone | null }

export interface CavernWondersPlan {
  ground?: HeightSampler
  ready?: HallStone
  deferred?: HallStone
  waiting?: boolean
  rock?: CavernRockMesh
  placement: CavernPlacement
  palette: BiomeWonderPalette
  speleothems: SpeleothemSite[]
}

export function canGrowHall(c: CavernPlacement): boolean {
  return !isSeaCavern(c) && hasHallSpace(c)
}

export function planStone(
  data: TerrainData,
  c: CavernPlacement,
  volume: CavernVolume,
  density: number,
): CavernWondersPlan {
  const palette = paletteForCavern(data.settings.look, c)
  // Calcite in hot basalt/obsidian passages reads as a luminous orange spike
  // under lava bounce. Leave molten vaults as exposed host rock (#1296).
  const hotChamber = (c.volcanicGlow ?? 0) > 0 || Boolean(c.magmaPool)
  if (density <= 0 || hotChamber || !isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'geology:cave-dripstone')) {
    return { placement: c, palette, speleothems: [] }
  }
  const rock = volume.placementRock ?? volume.rock
  const buckets = indexCavernRockSurface(c, volume.placementRock ? { ...volume, rock } : volume)
  const sites = planSpeleothems(c, buckets)
  return { placement: c, palette, ground: new HeightSampler(data), rock, speleothems: sites.filter(site => site.seed / 0x100000000 < density) }
}

/** Only called by the terrain worker, after the full rock is available. */
export function growHallStone(data: TerrainData, c: CavernPlacement, volume: CavernVolume, settings: HallSettings): HallStone | undefined {
  if (!canGrowHall(c)) return
  const { lod, density } = settings
  const plan = planStone(data, c, volume, density)
  if (!plan.rock || !plan.ground) return
  const bd = new WonderBuilder()
  const speleothems = buildSpeleothems(bd, c, plan.speleothems, plan.palette, lod, plan.rock, plan.ground)
  const start = bd.pos.length
  const hall = buildGreatHall(bd, c, plan.palette, lod, plan.rock, plan.ground)
  if (!hall) return
  const { positions, normals, indices } = bd.data()
  const bounds: HallStone['bounds'] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (let i = start; i < positions.length; i += 3) for (let axis = 0; axis < 3; axis++) {
    bounds[axis] = Math.min(bounds[axis], positions[i + axis])
    bounds[axis + 3] = Math.max(bounds[axis + 3], positions[i + axis])
  }
  return {
    bounds, lod, density, positions, normals, indices, speleothems, hangingRoots: bd.hangingRoots,
    solid: hall.solid, feet: hall.feet,
    sand: hallSand(c, plan.rock, hallVault(c), hall.apronRim, hall.feet.slice(1).concat(hall.floor.debris)),
    rockData: new Float32Array(bd.rockData), fill: new Float32Array(bd.fill), mouth: new Float32Array(bd.mouth),
  }
}

export function hallBuffers(h: HallStone): ArrayBuffer[] {
  return [h.positions, h.normals, h.indices, h.rockData, h.fill, h.mouth, h.sand, h.solid.vertices, h.solid.indices].map(a => a.buffer as ArrayBuffer)
}
