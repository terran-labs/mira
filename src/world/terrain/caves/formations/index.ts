/**
 * Procedural cavern interior wonders orchestrator (#805 Track B).
 *
 * Combines all five procedural interior wonder families into a single merged indexed mesh
 * sharing the precompiled `cave-finds` material (`<= 1` draw call per cavern, `0` extra shader
 * pipelines, `0` extra sampled textures):
 *  1. Sculpted dripstone speleothems (ribbed stalactites, stalagmites, flowstone columns)
 *  2. Giant cathedral crystal spires & luminous wall geode alcoves
 *  3. Bioluminescent cave flora (glowing mushroom rings, moss glow, hanging ceiling vines)
 *  4. Luminous mineral rimstone pools (stepped travertine basins + glowing caustic water)
 *  5. Resonant ancient monolith rings & crystal chime arches (proximity harmonic shimmer)
 *
 * Placement adapts dynamically to `CavernPlacement` (`c.branches`, `c.length`, `hasChamber`,
 * `isBurrow`, `isSeaCavern`) so multi-branch and cathedral layouts populate seamlessly.
 */
import * as THREE from 'three/webgpu'
import { qualityLevel, resolvedQualityProfile } from '../../../../core/quality'
import { freezeMatrix } from '../../../staticMatrix'
import type { TerrainData } from '../../generate'
import type { CavernPlacement } from '../cavernShape'
import type { CavernVolume } from '../cavernVolume'
import type { FindGeometryData } from '../caveFinds'
import {
  type BiomeWonderPalette,
  WonderBuilder,
  type WonderLod,
  findChamberAlcoves,
  indexCavernRockSurface,
  paletteForCavern,
} from './types'
import { type SpeleothemSite, buildSpeleothems, planSpeleothems } from './speleothems'
import { type CathedralCrystalSite, buildCathedralCrystals, planCathedralCrystals } from './cathedralCrystals'
import { type BiolumSite, buildBiolumFlora, planBiolumFlora } from './biolumFlora'
import { type MineralPoolSite, buildMineralPools, planMineralPools } from './mineralPools'
import { type ResonantRingSite, buildResonantRings, planResonantRings } from './resonantRings'

export {
  WONDER_MODE_BIOLUM,
  WONDER_MODE_CRYSTAL,
  WONDER_MODE_POOL,
  WONDER_MODE_RESONANT,
  WONDER_MODE_STONE,
  paletteForCavern,
  verticesReachClearLane,
  type BiomeWonderPalette,
  type WonderLod,
} from './types'

export interface CavernWondersCounts {
  speleothems: number
  cathedralCrystals: number
  biolumFlora: number
  mineralPools: number
  resonantRings: number
}

export interface CavernWondersPlan {
  placement: CavernPlacement
  palette: BiomeWonderPalette
  speleothems: SpeleothemSite[]
  cathedralCrystals: CathedralCrystalSite[]
  biolumFlora: BiolumSite[]
  mineralPools: MineralPoolSite[]
  resonantRings: ResonantRingSite[]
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

/** Deterministically plan all five wonder families for a single cavern from its carved rock volume. */
export function planCavernWonders(
  data: TerrainData,
  c: CavernPlacement,
  volume: CavernVolume,
): CavernWondersPlan {
  const palette = paletteForCavern(data.settings.look, c)
  const buckets = indexCavernRockSurface(c, volume)
  const alcoves = findChamberAlcoves(c, 0x805a1c)
  // Exclusive spatial reservation across alcove centerpieces so monoliths, mineral pools,
  // and cathedral crystal spires never stack onto the same alcove spot.
  const occupiedAlcoves: { x: number; z: number; r: number }[] = []

  const speleothems = planSpeleothems(c, buckets)
  const resonantRings = planResonantRings(c, alcoves, occupiedAlcoves)
  const mineralPools = planMineralPools(c, alcoves, palette, occupiedAlcoves)
  const cathedralCrystals = planCathedralCrystals(c, buckets, alcoves, occupiedAlcoves)
  const biolumFlora = planBiolumFlora(c, buckets, palette)

  return {
    placement: c,
    palette,
    speleothems,
    cathedralCrystals,
    biolumFlora,
    mineralPools,
    resonantRings,
  }
}

/** Build the single merged indexed BufferGeometry payload for all planned wonders at `lod`. */
export function buildCavernWondersGeometry(
  plan: CavernWondersPlan,
  lod: WonderLod,
): BuiltCavernWondersGeometry {
  const bd = new WonderBuilder()
  const c = plan.placement
  const pal = plan.palette

  const speleothems = buildSpeleothems(bd, c, plan.speleothems, pal, lod)
  const cathedralCrystals = buildCathedralCrystals(bd, c, plan.cathedralCrystals, pal, lod)
  const biolumFlora = buildBiolumFlora(bd, c, plan.biolumFlora, pal, lod)
  const mineralPools = buildMineralPools(bd, c, plan.mineralPools, pal, lod)
  const resonantRings = buildResonantRings(bd, c, plan.resonantRings, pal, lod)

  return {
    ...bd.data(),
    counts: {
      speleothems,
      cathedralCrystals,
      biolumFlora,
      mineralPools,
      resonantRings,
    },
  }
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

/**
 * A cavern's merged interior wonders group, rendering all five procedural wonder families in
 * one indexed draw call using the shared `cave-finds` material.
 */
export class CavernWondersObject extends THREE.Group {
  readonly levelMeshes: THREE.Mesh[] = []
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
  ) {
    super()
    this.name = 'cavern-wonders'
    this.level = lod
    const g = buildCavernWondersGeometry(plan, lod)
    this.counts = g.counts
    this.triangles = g.triangles
    if (g.triangles > 0) {
      const mesh = meshOf(g, material, `cavern-wonders-lod${lod}`)
      this.add(mesh)
      this.levelMeshes.push(mesh)
    }
    this.drawCalls = this.levelMeshes.length
    this.visible = visible
    this.position.set(wx, 0, wz)
    this.updateMatrix()
    this.updateMatrixWorld(true)
  }

  dispose(): void {
    for (const m of this.levelMeshes) m.geometry.dispose()
  }
}
