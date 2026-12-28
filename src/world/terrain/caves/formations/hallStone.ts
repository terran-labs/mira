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
import { growSelenite, type ExitGrowth } from './selenite'
import { hallSand } from './hallSand'

export interface HallSettings { lod: WonderLod; density: number; blades?: boolean }

/** Exactly the attributes of one draw with the vault material, including the ordinary drips. */
export interface HallStone extends HallSettings {
  exit?: ExitGrowth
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
  const buckets = indexCavernRockSurface(c, volume)
  const sites = planSpeleothems(c, buckets)
  return { placement: c, palette, ground: new HeightSampler(data), rock: volume.rock, speleothems: sites.filter(site => site.seed / 0x100000000 < density) }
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
  const sand = hallSand(c, plan.rock, hallVault(c), hall.apronRim, hall.feet.slice(1).concat(hall.floor.debris))
  const exit = settings.blades ? growSelenite(c, plan.rock) : undefined
  let solid = hall.solid
  if (exit) {
    const parts = [solid, ...exit.hulls]
    const vertices = new Float32Array(parts.reduce((n, p) => n + p.vertices.length, 0))
    const triangles = new Uint32Array(parts.reduce((n, p) => n + p.indices.length, 0))
    let start = 0, index = 0
    for (const part of parts) {
      vertices.set(part.vertices, start)
      for (const i of part.indices) triangles[index++] = i + start / 3
      start += part.vertices.length
    }
    solid = { vertices, indices: triangles }
    for (const { vertices: v } of exit.hulls) {
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
      for (let i = 0; i < v.length; i++) {
        const j = i % 3
        box[j] = Math.min(box[j], v[i])
        box[j + 3] = Math.max(box[j + 3], v[i])
      }
      for (let j = 0; j < 3; j++) {
        bounds[j] = Math.min(bounds[j], box[j])
        bounds[j + 3] = Math.max(bounds[j + 3], box[j + 3])
      }
      hall.feet.push({ x: (box[0] + box[3]) / 2, z: (box[2] + box[5]) / 2,
        radius: Math.hypot(box[3] - box[0], box[5] - box[2]) / 2 })
    }
  }
  return {
    bounds, lod, density, positions, normals, indices, speleothems, hangingRoots: bd.hangingRoots,
    solid, feet: hall.feet, blades: settings.blades, exit: exit?.growth, sand,
    rockData: new Float32Array(bd.rockData), fill: new Float32Array(bd.fill), mouth: new Float32Array(bd.mouth),
  }
}

export function hallBuffers(h: HallStone): ArrayBuffer[] {
  const arrays = [h.positions, h.normals, h.indices, h.rockData, h.fill, h.mouth, h.sand, h.solid.vertices, h.solid.indices]
  const e = h.exit
  if (e) arrays.push(e.positions, e.normals, e.indices, e.colors, e.attrs, e.split)
  return arrays.map(a => a.buffer as ArrayBuffer)
}
