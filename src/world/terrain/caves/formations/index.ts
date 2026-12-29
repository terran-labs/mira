import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../../core/physics'
import { defineParam } from '../../../../../shared/params'
import { qualityLevel, resolvedQualityProfile } from '../../../../core/quality'
import { freezeMatrix } from '../../../staticMatrix'
import type { TerrainData } from '../../generate'
import type { CavernPlacement } from '../cavernShape'
import type { WorkerCaves } from '../caveWorkerClient'
import { isSubmergedCavern } from '../seaCaveLayout'
import { buildFindGeometry, type CaveFind, type FindGeometryData } from '../caveFinds'
import { mineralSpring } from '../mineralSpring'
import { WonderBuilder, paletteForCavern, type WonderLod } from './types'
import { buildSpeleothems } from './speleothems'
import { HallArrival } from './hallArrival'
import { openSplit } from './selenite'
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

export function buildCavernWondersGeometry(
  plan: CavernWondersPlan,
  lod: WonderLod,
  builder = new WonderBuilder(),
): BuiltCavernWondersGeometry {
  const bd = builder
  const c = plan.placement
  const pal = plan.palette

  const speleothems = buildSpeleothems(bd, c, plan.speleothems, pal, lod, plan.rock, plan.ground)
  return { ...bd.data(), counts: { speleothems } }
}

/** Share the existing draw. A late hall can replace that draw without
 * generating the other finds again. */
function withExit(g: FindGeometryData | null, e?: FindGeometryData): FindGeometryData | null {
  if (!e) return g
  if (!g) return e
  const append = (a: Float32Array, b: Float32Array) => {
    const out = new Float32Array(a.length + b.length)
    out.set(a)
    out.set(b, a.length)
    return out
  }
  const indices = new Uint32Array(g.indices.length + e.indices.length)
  indices.set(g.indices)
  for (let i = 0; i < e.indices.length; i++) indices[g.indices.length + i] = e.indices[i] + g.positions.length / 3
  return { positions: append(g.positions, e.positions), normals: append(g.normals, e.normals),
    colors: append(g.colors, e.colors), attrs: append(g.attrs, e.attrs),
    indices, triangles: g.triangles + e.triangles }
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
  private restoreSplit?: () => void
  get hasBlades() { return !!this.restoreSplit }
  private restoreSand?: () => void
  triangles: number
  get drawCalls() { return this.levelMeshes.length + Number(!!this.spring) }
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
  ) {
    super()
    this.name = 'cavern-wonders'
    this.level = lod
    const ready = host && plan.ready
    this.solid = ready?.solid
    if (ready && host) this.restoreSand = shadeSand(host.geometry, ready.sand)
    const builder = new WonderBuilder()
    const local = ready ? undefined : buildCavernWondersGeometry(plan, lod, builder)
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
    const ordinary = finds.length ? buildFindGeometry(finds, lod === 0 ? 0 : 1, host ? undefined : local) : host ? null : local ?? null
    if (ready?.exit && host) this.restoreSplit = openSplit(host.geometry, ready.exit.split)
    let g = withExit(ordinary, ready?.exit)
    let findMesh: THREE.Mesh | undefined
    if (volume && plan.placement.mineralPool) {
      this.spring = mineralSpring(plan.placement, volume)
      this.add(this.spring)
    }
    this.triangles = (g?.triangles ?? 0) + (host ? stoneTris : 0)
    if (g && g.triangles > 0) {
      const mesh = meshOf(g, material, `cavern-wonders-lod${lod}`)
      findMesh = mesh
      this.add(mesh)
      this.levelMeshes.push(mesh)
    }
    if (host && worker?.whenHall && (wait || ready)) {
      const mesh = this.levelMeshes[0]
      this.hall = new HallArrival(worker, plan.placement, stone => {
        const old = mesh.geometry
        this.solid = stone.solid
        this.restoreSplit?.()
        this.restoreSand?.()
        this.restoreSand = shadeSand(host.geometry, stone.sand)
        if (stone.exit || this.restoreSplit) {
          this.restoreSplit = stone.exit && openSplit(host.geometry, stone.exit.split)
          const next = withExit(ordinary, stone.exit)
          this.triangles += (next?.triangles ?? 0) - (g?.triangles ?? 0)
          g = next
          if (findMesh) {
            findMesh.geometry.dispose()
            if (next) findMesh.geometry = geometryOf(next, findMesh.name)
            else {
              this.remove(findMesh)
              this.levelMeshes.pop()
              findMesh = undefined
            }
          } else if (next) {
            findMesh = meshOf(next, material, `cavern-wonders-lod${stone.lod}`)
            this.add(findMesh)
            this.levelMeshes.push(findMesh)
          }
        }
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
    this.restoreSplit?.()
    this.restoreSplit = undefined
    this.restoreSand?.()
    this.restoreSand = undefined
    this.spring?.geometry.dispose()
    for (const m of this.levelMeshes) m.geometry.dispose()
  }
}
