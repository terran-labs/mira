import * as THREE from 'three/webgpu'
import { defineParam } from '../../../../../shared/params'
import { qualityLevel, resolvedQualityProfile } from '../../../../core/quality'
import { freezeMatrix } from '../../../staticMatrix'
import type { TerrainData } from '../../generate'
import type { CavernPlacement } from '../cavernShape'
import type { CavernRockMesh, CavernVolume } from '../cavernVolume'
import { isSeaCavern, isSubmergedCavern } from '../seaCaveLayout'
import { buildFindGeometry, type CaveFind, type FindGeometryData } from '../caveFinds'
import { mineralSpring } from '../mineralSpring'
import {
  type BiomeWonderPalette,
  WonderBuilder,
  type WonderLod,
  indexCavernRockSurface,
  paletteForCavern,
} from './types'
import { type SpeleothemSite, buildSpeleothems, planSpeleothems } from './speleothems'
import { buildGreatHall } from './greatHall'
import { isFeaturePermitted, resolveBiomeContext } from '../../../biomeCanon'

export {
  WONDER_MODE_STONE,
  paletteForCavern,
  verticesReachClearLane,
  type BiomeWonderPalette,
  type WonderLod,
} from './types'

/** Fraction of eligible sites populated when the near mesh is built. */
export const caveDripstoneDensity = defineParam({
  id: 'terrain.caveDripstoneDensity', label: 'Cave dripstone density', group: 'Terrain', scope: 'client',
  default: 0.66, min: 0, max: 1, step: 0.05,
})

export interface CavernWondersCounts {
  speleothems: number
}

export interface CavernWondersPlan {
  rock?: CavernRockMesh
  placement: CavernPlacement
  palette: BiomeWonderPalette
  speleothems: SpeleothemSite[]
}

export interface BuiltCavernWondersGeometry extends FindGeometryData {
  counts: CavernWondersCounts
}

/**
 * Discrete detail tier selected from quality profile and level:
 *  - LOD0: Desktop High / Cinematic / Ultra (`L3..L5`)
 *  - LOD1: Desktop Medium (`L2`) and Mobile Medium..Ultra (`L2..L5`)
 *  - LOD2: Minimal / Low (`L0..L1`) on any profile
 */
export function wonderLodForCurrentQuality(): WonderLod {
  const q = Math.round(Number(qualityLevel.value))
  if (q <= 1) return 2
  if (resolvedQualityProfile() === 'mobile' || q <= 2) return 1
  return 0
}

export function planCavernWonders(
  data: TerrainData,
  c: CavernPlacement,
  volume: CavernVolume,
): CavernWondersPlan {
  const palette = paletteForCavern(data.settings.look, c)
  // Calcite in hot basalt/obsidian passages reads as a luminous orange spike
  // under lava bounce. Leave molten vaults as exposed host rock (#1296).
  const density = caveDripstoneDensity.value
  const hotChamber = (c.volcanicGlow ?? 0) > 0 || Boolean(c.magmaPool)
  if (density <= 0 || hotChamber || !isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'geology:cave-dripstone')) {
    return { placement: c, palette, speleothems: [] }
  }
  const buckets = indexCavernRockSurface(c, volume)
  const sites = planSpeleothems(c, buckets)
  return { placement: c, palette, rock: volume.rock, speleothems: sites.filter(site => site.seed / 0x100000000 < density) }
}

export function buildCavernWondersGeometry(
  plan: CavernWondersPlan,
  lod: WonderLod,
  builder = new WonderBuilder(),
): BuiltCavernWondersGeometry {
  const bd = builder
  const c = plan.placement
  const pal = plan.palette

  const speleothems = buildSpeleothems(bd, c, plan.speleothems, pal, lod, plan.rock)
  if (plan.rock && !isSeaCavern(c)) buildGreatHall(bd, c, pal, lod, plan.rock)
  return { ...bd.data(), counts: { speleothems } }
}

function meshOf(g: FindGeometryData, material: THREE.Material, name: string): THREE.Mesh {
  const geo = new THREE.BufferGeometry()
  geo.name = name
  geo.setAttribute('position', new THREE.BufferAttribute(g.positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(g.colors, 3))
  geo.setAttribute('findAttr', new THREE.BufferAttribute(g.attrs, 4))
  geo.setIndex(new THREE.BufferAttribute(g.indices, 1))
  geo.computeBoundingSphere()
  geo.computeBoundingBox()
  const mesh = new THREE.Mesh(geo, material)
  mesh.name = name
  mesh.castShadow = false
  mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
  mesh.updateMatrix()
  freezeMatrix(mesh)
  return mesh
}

export class CavernWondersObject extends THREE.Group {
  readonly spring?: ReturnType<typeof mineralSpring>
  readonly levelMeshes: THREE.Mesh[] = []
  readonly hangingRoots: Readonly<WonderBuilder['hangingRoots']>
  readonly triangles: number
  readonly drawCalls: number
  readonly level: WonderLod
  readonly counts: CavernWondersCounts

  constructor(
    plan: CavernWondersPlan,
    material: THREE.Material,
    wx: number,
    wz: number,
    visible: boolean,
    lod: WonderLod = wonderLodForCurrentQuality(),
    finds: CaveFind[] = [],
    volume?: CavernVolume,
    host?: THREE.Mesh,
  ) {
    super()
    this.name = 'cavern-wonders'
    this.level = lod
    const builder = new WonderBuilder()
    const stone = buildCavernWondersGeometry(plan, lod, builder)
    this.hangingRoots = builder.hangingRoots
    // The crystals still use the finds pipeline. Dripstone shares the vault's
    // compiled pipeline and per-draw sun, mouth sky and spring bounce.
    if (host && stone.triangles) {
      const mesh = meshOf(stone, host.material as THREE.Material, `cavern-dripstone-lod${lod}`)
      const g = mesh.geometry
      g.deleteAttribute('color')
      g.deleteAttribute('findAttr')
      const submerged = isSubmergedCavern(plan.placement)
      g.setAttribute('cavernData', new THREE.Float32BufferAttribute(builder.rockData, 4))
      g.setAttribute('caveFill', new THREE.Float32BufferAttribute(submerged ? builder.fill.length : builder.fill, 1))
      g.setAttribute('caveMouth', new THREE.Float32BufferAttribute(submerged ? builder.mouth.length : builder.mouth, 1))
      mesh.userData = host.userData
      this.add(mesh)
      this.levelMeshes.push(mesh)
    }
    const g = finds.length ? buildFindGeometry(finds, lod === 0 ? 0 : 1, host ? undefined : stone) : host ? null : stone
    this.counts = stone.counts
    if (volume && plan.placement.mineralPool) {
      this.spring = mineralSpring(plan.placement, volume)
      this.add(this.spring)
    }
    this.triangles = (g?.triangles ?? 0) + (host ? stone.triangles : 0)
    if (g && g.triangles > 0) {
      const mesh = meshOf(g, material, `cavern-wonders-lod${lod}`)
      this.add(mesh)
      this.levelMeshes.push(mesh)
    }
    this.drawCalls = this.levelMeshes.length + Number(!!this.spring)
    this.visible = visible
    this.position.set(wx, 0, wz)
    this.updateMatrix()
    this.updateMatrixWorld(true)
  }

  dispose(): void {
    this.spring?.geometry.dispose()
    this.spring?.material.dispose()
    for (const m of this.levelMeshes) m.geometry.dispose()
  }
}
