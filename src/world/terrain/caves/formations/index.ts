import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../../core/physics'
import { defineParam } from '../../../../../shared/params'
import { drain } from '../../../../core/sliced'
import { qualityLevel, resolvedQualityProfile } from '../../../../core/quality'
import { freezeMatrix } from '../../../staticMatrix'
import type { TerrainData } from '../../generate'
import type { CavernPlacement } from '../cavernShape'
import type { WorkerCaves } from '../caveWorkerClient'
import { isSubmergedCavern } from '../seaCaveLayout'
import { buildFindGeometry, type CaveFind, type FindGeometryData } from '../caveFinds'
import { mineralSpring, wetSpring } from '../mineralSpring'
import { registerAcrossWater, unregisterAcrossWater } from '../../../water/acrossSurface'
import { WonderBuilder, paletteForCavern, type WonderLod } from './types'
import { speleothemSteps } from './speleothems'
import { HallArrival } from './hallArrival'
import { shadeSand } from './hallSand'
import { canGrowHall, planStone, type CavernWondersPlan, type HallStone, type HallVolume } from './hallStone'

export type { CavernWondersPlan } from './hallStone'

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
  volume: HallVolume,
): CavernWondersPlan {
  const ready = volume.hall
  if (ready && ready.lod === wonderLodForCurrentQuality() && ready.density === caveDripstoneDensity.value) {
    return { placement: c, palette: paletteForCavern(data.settings.look, c), speleothems: [], ready }
  }
  const plan = planStone(data, c, volume, caveDripstoneDensity.value)
  plan.waiting = volume.hall !== null && !!plan.rock && canGrowHall(c)
  return plan
}

export function buildCavernWondersGeometry(...args: Parameters<typeof wondersGeometrySteps>): BuiltCavernWondersGeometry {
  return drain(wondersGeometrySteps(...args))
}

function* wondersGeometrySteps(
  plan: CavernWondersPlan,
  lod: WonderLod,
  builder = new WonderBuilder(),
): Generator<void, BuiltCavernWondersGeometry> {
  const bd = builder
  const c = plan.placement
  const pal = plan.palette

  const speleothems = yield* speleothemSteps(bd, c, plan.speleothems, pal, lod, plan.rock, plan.ground)
  yield
  return { ...bd.data(), counts: { speleothems } }
}

/** A cave's own stone, made before its object. */
interface MadeStone { builder: WonderBuilder; local: BuiltCavernWondersGeometry }

/** `new CavernWondersObject` in pieces (#1477). Until the last one nothing is made that has to be put away. */
export function* cavernWondersSteps(
  plan: CavernWondersPlan, material: THREE.Material, wx: number, wz: number, visible: boolean,
  finds: CaveFind[], volume: HallVolume, host: THREE.Mesh, worker?: WorkerCaves | null,
): Generator<void, CavernWondersObject> {
  const lod = wonderLodForCurrentQuality()
  let made: MadeStone | undefined
  if (!plan.ready) {
    const builder = new WonderBuilder()
    made = { builder, local: yield* wondersGeometrySteps(plan, lod, builder) }
    yield
  }
  return new CavernWondersObject(plan, material, wx, wz, visible, lod, finds, volume, host, worker, made)
}

function geometryOf(g: FindGeometryData | HallStone, name: string): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.name = name
  geo.setAttribute('position', new THREE.BufferAttribute(g.positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3))
  if ('rockData' in g) {
    // Float32BufferAttribute copies even when passed a Float32Array. Keep the worker's storage.
    geo.setAttribute('cavernData', new THREE.BufferAttribute(g.rockData, 4))
    geo.setAttribute('caveFill', new THREE.BufferAttribute(g.fill, 1))
    geo.setAttribute('caveMouth', new THREE.BufferAttribute(g.mouth, 1))
  } else {
    geo.setAttribute('color', new THREE.BufferAttribute(g.colors, 3))
    geo.setAttribute('findAttr', new THREE.BufferAttribute(g.attrs, 4))
  }
  geo.setIndex(new THREE.BufferAttribute(g.indices, 1))
  geo.computeBoundingSphere()
  geo.computeBoundingBox()
  return geo
}

function meshOf(g: FindGeometryData | HallStone, material: THREE.Material, name: string): THREE.Mesh {
  const mesh = new THREE.Mesh(geometryOf(g, name), material)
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
  private solid?: HallStone['solid']
  private collider?: RAPIER.Collider
  private world?: RAPIER.World
  private tileX = 0
  private tileZ = 0
  hangingRoots: Readonly<WonderBuilder['hangingRoots']>
  readonly hall?: HallArrival
  private restoreSand?: () => void
  triangles: number
  readonly drawCalls: number
  level: WonderLod
  readonly counts: CavernWondersCounts

  constructor(
    plan: CavernWondersPlan,
    material: THREE.Material,
    wx: number,
    wz: number,
    visible: boolean,
    lod: WonderLod = wonderLodForCurrentQuality(),
    finds: CaveFind[] = [],
    volume?: HallVolume,
    host?: THREE.Mesh,
    worker?: WorkerCaves | null,
    made?: MadeStone,
  ) {
    super()
    this.name = 'cavern-wonders'
    this.level = lod
    const ready = host && plan.ready
    this.solid = ready?.solid
    const dry = host && volume?.rock.springWet
      ? wetSpring(host.geometry, volume.rock.springWet) : (sand: Float32Array) => sand
    if (ready && host) this.restoreSand = shadeSand(host.geometry, dry(ready.sand))
    const builder = made?.builder ?? new WonderBuilder()
    const local = ready ? undefined : made?.local ?? buildCavernWondersGeometry(plan, lod, builder)
    this.hangingRoots = ready?.hangingRoots ?? builder.hangingRoots
    this.counts = { speleothems: ready?.speleothems ?? local!.counts.speleothems }
    const stoneTris = ready ? ready.indices.length / 3 : local!.triangles
    // A reload inside a hall can need solid rock before the worker answers.
    // Keep the usual dripstones until the complete draw can replace them.
    const wait = worker && plan.waiting
    if (host && (stoneTris || wait)) {
      const mesh = meshOf(ready ?? local!, host.material as THREE.Material, `cavern-dripstone-lod${lod}`)
      if (!ready) {
        const g = mesh.geometry
        g.deleteAttribute('color')
        g.deleteAttribute('findAttr')
        const submerged = isSubmergedCavern(plan.placement)
        g.setAttribute('cavernData', new THREE.Float32BufferAttribute(builder.rockData, 4))
        g.setAttribute('caveFill', new THREE.Float32BufferAttribute(submerged ? builder.fill.length : builder.fill, 1))
        g.setAttribute('caveMouth', new THREE.Float32BufferAttribute(submerged ? builder.mouth.length : builder.mouth, 1))
      }
      mesh.userData = host.userData
      this.add(mesh)
      this.levelMeshes.push(mesh)
    }
    const g = finds.length ? buildFindGeometry(finds, lod === 0 ? 0 : 1, host ? undefined : local) : host ? null : local
    if (volume && plan.placement.mineralPool) {
      this.spring = mineralSpring(plan.placement, volume)
      registerAcrossWater(this.spring, 'above')
      this.add(this.spring)
    }
    this.triangles = (g?.triangles ?? 0) + (host ? stoneTris : 0)
    if (g && g.triangles > 0) {
      const mesh = meshOf(g, material, `cavern-wonders-lod${lod}`)
      this.add(mesh)
      this.levelMeshes.push(mesh)
    }
    if (host && worker?.whenHall && (wait || ready)) {
      const mesh = this.levelMeshes[0]
      this.hall = new HallArrival(worker, plan.placement, stone => {
        const old = mesh.geometry
        this.solid = stone.solid
        this.restoreSand?.()
        this.restoreSand = shadeSand(host.geometry, dry(stone.sand))
        if (this.world) this.attachStone(this.world, this.tileX, this.tileZ)
        mesh.name = `cavern-dripstone-lod${stone.lod}`
        mesh.geometry = geometryOf(stone, mesh.name)
        this.triangles += (stone.indices.length - old.index!.count) / 3
        old.dispose()
        this.level = stone.lod
        this.hangingRoots = stone.hangingRoots
        this.counts.speleothems = stone.speleothems
      }, ready, plan.deferred)
    }
    this.drawCalls = this.levelMeshes.length + Number(!!this.spring)
    this.visible = visible
    this.position.set(wx, 0, wz)
    this.updateMatrix()
    this.updateMatrixWorld(true)
  }

  get hasColumns(): boolean { return !!this.solid }

  /** Prepared meshes have no collision until the near cave is actually installed. */
  attachStone(world: RAPIER.World, x: number, z: number): void {
    this.world = world
    this.tileX = x
    this.tileZ = z
    if (!this.solid) return
    const { vertices, indices } = this.solid
    const next = world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(1).setTranslation(x, 0, z))
    if (this.collider?.isValid()) world.removeCollider(this.collider, true)
    this.collider = next
  }

  placeStone(x: number, z: number): void {
    this.tileX = x
    this.tileZ = z
    this.collider?.setTranslation({ x, y: 0, z })
  }

  dispose(): void {
    if (this.collider?.isValid()) this.world?.removeCollider(this.collider, true)
    this.collider = undefined
    this.world = undefined
    this.hall?.dispose()
    this.restoreSand?.()
    this.restoreSand = undefined
    if (this.spring) unregisterAcrossWater(this.spring)
    this.spring?.geometry.dispose()
    for (const m of this.levelMeshes) m.geometry.dispose()
  }
}
