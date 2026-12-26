import * as THREE from 'three/webgpu'
import { attribute } from 'three/tsl'
import type { System } from '../../core/Game'
import { qualityBudget, resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree } from '../curve'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { LodSlots, lodWholeShape } from '../lod/lodInstances'
import { lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../lod/lodTransitions'
import { freezeMatrix } from '../staticMatrix'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { nearEnclosurePlan } from './caves/enclosurePlan'
import { lavaSurfaceAt } from './lava'
import { rng, subSeed } from './noise'
import { PlantShadowReach, PlantShadows, plantShadowMask } from './plantShadows'
import { distanceToPolyline } from './raster'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'
import { rootInGround, useAdaptiveRoughEnvironment } from './vegBlend'
import type { RAPIER } from '../../core/physics'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { SpringFlora } from './springFlora'
import { chainShape, geometryPoints, plantChain, plantChainContact, type ChainShape } from './plantChain'
import { stationaryHistory } from './chainSlots'
import { addPartingPlants, landPartingPosition, partInMeshes, refreshPartingKeys, type PartingPlant } from './landParting'

/**
 * Procedural giant fern rosette geometry with two discrete LODs (#571).
 * Uses position, normal, and botanical vertex colour attributes (plus instanced matrix/colour
 * = 5 vertex buffers, strictly within WebGPU/mobile limits).
 */
export function buildFernGeometry(near: boolean): THREE.BufferGeometry {
  const positions: number[] = []
  const colors: number[] = []
  const indices: number[] = []
  const fronds = 8, pairs = 11
  const segments = near ? pairs : 6
  for (let f = 0; f < fronds; f++) {
    const angle = (f * Math.PI * 2) / fronds
    const dx = Math.cos(angle), dz = Math.sin(angle)
    const length = 1.85 + (f % 3) * 0.22
    const point = (t: number, cross: number, along: number, lift: number, tipBoost = 0) => {
      const reach = t * length + along
      positions.push(
        dx * reach - dz * cross,
        Math.sin(t * 2.15) * 1.38 + 0.18 * t + lift,
        dz * reach + dx * cross,
      )
      // Darker mossy stem at the crown transitioning to bright sunlit chartreuse-emerald blades.
      const g = Math.min(1, t * 0.85 + tipBoost * 0.25)
      colors.push(
        0.58 + 0.44 * g,
        0.72 + 0.40 * g,
        0.50 + 0.34 * g,
      )
    }
    // A slim arched rachis with paired curved pinnae rolled above it.
    for (let i = 0; i <= segments; i++) {
      const t = i / segments, width = 0.048 * (1 - 0.85 * t)
      const j = positions.length / 3
      // Longer chords would cut below the arch between the leaves.
      const rise = near || i === segments ? 0 : 0.01 * Math.sin(t * 2.15)
      point(t, -width, 0, rise, 0)
      point(t, width, 0, rise, 0)
      if (i > 0) indices.push(j - 2, j, j - 1, j - 1, j, j + 1)
    }
    for (let i = 1; i <= pairs; i++) {
      const t = i / (pairs + 1)
      const width = 0.54 * Math.sin(Math.PI * (0.12 + t * 0.87))
      for (const side of [-1, 1]) {
        const j = positions.length / 3
        if (near) {
          // A raised midrib and rounded edges give each pinna a curved botanical blade close up.
          point(t, side * width * 0.43, 0.11, 0.088, 0.65)
          point(t, 0, 0, 0, 0.1)
          point(t, side * width * 0.33, -0.04, 0.045, 0.4)
          point(t, side * width * 0.67, 0.02, 0.042, 0.75)
          point(t, side * width * 0.92, 0.11, 0.024, 0.95)
          point(t, side * width, 0.20 * (1 - t), 0.016, 1.0)
          point(t, side * width * 0.72, 0.22, 0.026, 0.8)
          point(t, side * width * 0.38, 0.19, 0.034, 0.45)
          for (let k = 1; k <= 7; k++) indices.push(j, j + k, j + (k === 7 ? 1 : k + 1))
          continue
        }
        // Fold two triangles over the ridge. The base takes up half the
        // lost trailing edge and the tip stays on the near blade's tip.
        point(t, 0, -0.02, 0, 0.1)
        point(t, side * width * 0.43, 0.06 + 0.06 * t, 0.09, 0.65)
        point(t, side * width, 0.20 * (1 - t), 0.016, 1.0)
        point(t, side * width * 0.39, 0.21, 0.032, 0.55)
        indices.push(j, j + 1, j + 3, j + 1, j + 2, j + 3)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.name = near ? 'archipelago-fern-near' : 'archipelago-fern-far'
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export interface FernSite { x: number; y: number; z: number; scale: number; yaw: number }

/**
 * Compute deterministic giant fern grove stands flanking Archipelago cascade shelf banks.
 * Keeps every fern dry above shelf/river water, clear of roads and drivable corridors, and
 * outside the open waterfall channel so sightlines stay unobstructed.
 */
export function fernSites(ground: HeightSampler): FernSite[][] {
  const data = ground.data
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:archipelago-ferns') || !data.settings.archipelagoCascades) return []
  const river = data.lava.rivers.find(r => r.cascade)
  if (!river) return []
  const next = rng(subSeed(data.seed, 572))
  const channelClear = river.width * 0.5 + 2.2
  return data.lava.pools.filter(p => p.cascadeShelf).map(pool => {
    const near = [...river.points].sort((a, b) => Math.hypot(a.x - pool.x, a.z - pool.z) - Math.hypot(b.x - pool.x, b.z - pool.z))[0]
    const i = river.points.indexOf(near)
    const a = river.points[Math.max(0, i - 1)], b = river.points[Math.min(river.points.length - 1, i + 1)]
    const angle = Math.atan2(b.z - a.z, b.x - a.x)
    const sites: FernSite[] = []
    for (let n = 0; n < 56 && sites.length < 14; n++) {
      const side = n % 2 ? -1 : 1
      const az = angle + side * (Math.PI / 2 + (next() - 0.5) * 1.35)
      const radius = pool.radius * (0.96 + next() * 0.58)
      const x = pool.x + Math.cos(az) * radius, z = pool.z + Math.sin(az) * radius
      const y = ground.heightAt(x, z), scale = 1.35 + next() * 1.02
      const water = lavaSurfaceAt(data.lava, x, z, 0)
      if (y < Math.max(pool.surface + 0.22, water + 0.22) || y > pool.surface + 6.5) continue
      if (distanceToPolyline(river.points, false, x, z) < channelClear) continue
      if (sampleGrid(data, data.roadDist, x, z) < 18 || sites.some(q => Math.hypot(q.x - x, q.z - z) < 3.4)) continue
      // Never in a cave's mouth or lane (#705), nor under a spring hood's vault (#724).
      if (nearEnclosurePlan(data, x, z, 6, y)) continue
      sites.push({ x, y, z, scale, yaw: next() * Math.PI * 2 })
    }
    return sites
  }).filter(sites => sites.length > 0)
}

/** `first`: the place of its first fern in the field. */
interface Stand { x: number; z: number; first: number; sites: readonly FernSite[]; slots: LodSlots; meshes: [THREE.InstancedMesh, THREE.InstancedMesh] }

/**
 * The cascade ferns' two levels (issue 1015): each fern's own distance for its own size, a middling
 * one (`MIDDLING`, its scale) being 1. Before, a whole stand swapped in one frame at 95 m.
 */
const MIDDLING = 1.86
const REACH = 380
export const FERN_LOD = registerLodKind({
  id: 'tropic.cascadeFern', levels: ['near', 'far'], transition: 'dither', shadow: 'separate',
  reaches: () => [100 * qualityBudget(resolvedQualityProfile()).detail],
})

/** Whole to 95 m, whichever shape a fern is drawn at. */
const FERN_SHADOWS = new PlantShadowReach(() => 95)

/** Two discrete frond meshes, each instanced once per cascade bank stand and warmed under the entry veil. */
export class ArchipelagoFerns implements System {
  private readonly group = new THREE.Group()
  private geometry?: readonly [THREE.BufferGeometry, THREE.BufferGeometry]
  private material?: THREE.MeshStandardNodeMaterial
  private readonly stands: Stand[] = []
  private field = new LodField(FERN_LOD, 0)
  /** Whether the fronds hand over through a screen mask; set with the material (`solidMask`). */
  private masked = false
  /** Shapes that carry a mesh's own hand-overs, and the casters' that carry none. */
  private readonly shapes: THREE.BufferGeometry[] = []
  private readonly shadows = new PlantShadows(this.group, FERN_SHADOWS)
  /** Ferns on soft springs (issue 710): a drag on what drives through them, by their size. */
  private springs?: SpringFlora
  private chain?: ChainShape
  /** Each fern's root and key, for its fronds to part round a hull (landParting.ts). */
  private partList: PartingPlant[] = []
  private readonly stopParting = addPartingPlants(() => this.partList)

  constructor(private readonly scene: THREE.Scene, private readonly ground: HeightSampler, private readonly camera: THREE.Camera, private readonly world?: RAPIER.World) {
    this.group.name = 'archipelago-ferns'
    freezeMatrix(this.group)
    scene.add(this.group)
    this.rebuild()
  }

  /** One physics step of the ferns' springs, for the player's body and every other vehicle. */
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.springs?.step(body, dt, extraBodies)
  }

  /** The ferns' springs, for gear, blasts, gusts and the grapple. */
  get floraSprings(): SpringFlora | undefined {
    return this.springs
  }

  private clear(): void {
    this.springs?.dispose()
    this.springs = undefined
    this.partList = []
    this.shadows.clear()
    for (const stand of this.stands) for (const mesh of stand.meshes) {
      this.group.remove(mesh)
      retire(mesh)
    }
    this.stands.length = 0
    for (const shape of this.shapes) shape.dispose()
    this.shapes.length = 0
  }

  rebuild(): void {
    this.clear()
    const groups = fernSites(this.ground)
    if (!groups.length) return
    const mobile = resolvedQualityProfile() === 'mobile'
    const geometry = this.geometry ??= [buildFernGeometry(true), buildFernGeometry(false)]
    if (!this.material) {
      this.material = new THREE.MeshStandardNodeMaterial({
        side: THREE.DoubleSide,
        roughness: 0.74,
        metalness: 0.02,
        vertexColors: true,
      })
      this.material.name = 'archipelago-ferns'
      this.material.userData.foliage = true
      if (mobile) this.material.userData.leanFog = 'fx'
      useAdaptiveRoughEnvironment(this.material, 0.78)
      // Fronds are laid down under a hull, as grass is, instead of standing in its bodywork (issue 710).
      this.material.positionNode = landPartingPosition('press')
      rootInGround(this.material, { layers: { shore: true }, reach: 0.15 })
      Object.assign(this.material, { stationaryPositionHistory: stationaryHistory() })
      this.material.maskShadowNode = plantShadowMask(FERN_SHADOWS)
      this.masked = solidMask(mobile)
      if (this.masked) this.material.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
      applyCurve(this.material)
    } else if (mobile) {
      this.material.userData.leanFog = 'fx'
    } else {
      delete this.material.userData.leanFog
    }
    const pose = new THREE.Object3D()
    const color = new THREE.Color()
    if (this.world && scenerySpringPhysics.value > 0 && plantChainContact.value > 0) {
      this.springs = new SpringFlora(this.world, this.ground.data.size)
      if (!this.chain) {
        const { position, top } = geometryPoints(geometry[0])
        this.chain = chainShape(position, top)
      }
    }
    // A fern's reach: its longest frond, at unit size.
    let reach = 0
    { const pos = geometryPoints(geometry[0]).position
      for (let i = 0; i < pos.length; i += 3) reach = Math.max(reach, Math.hypot(pos[i], pos[i + 2])) }
    const planted = groups.reduce((n, sites) => n + sites.length, 0)
    this.field = new LodField(FERN_LOD, planted)
    // A masked material reads each mesh's own hand-overs, so no two meshes may share a shape.
    const shape = (level: THREE.BufferGeometry, count: number) => {
      if (!this.masked) return level
      const own = lodWholeShape(level, count)
      this.shapes.push(own)
      return own
    }
    // Phones never cast these.
    const casts = mobile ? -1 : this.shadows.kind('Cascade fern', shape(geometry[0], planted), this.material)
    let first = 0
    for (const sites of groups) {
      const { x, z } = sites[0]
      const meshes: Stand['meshes'] = [
        new THREE.InstancedMesh(shape(geometry[0], sites.length), this.material, sites.length),
        new THREE.InstancedMesh(shape(geometry[1], sites.length), this.material, sites.length),
      ]
      const parting = sites.map((p): PartingPlant => ({ x: p.x, y: p.y - 0.08, z: p.z, reach: reach * p.scale, keys: [] }))
      this.partList.push(...parting)
      for (const [i, p] of sites.entries()) {
        if (this.springs && this.chain) {
          const chain = plantChain(this.chain, p.scale, p.scale, p.yaw)
          this.springs.register({ x: p.x, y: p.y - 0.08, z: p.z, yaw: p.yaw, radius: reach * p.scale, chain, wake: reach * p.scale + 16,
            visible: () => true, shapes: () => [], draw: () => {} })
        }
        if (casts >= 0) this.shadows.plant(casts, p.x, p.y - 0.08, p.z, p.yaw, p.scale, p.scale)
        pose.position.set(p.x - x, p.y - 0.08, p.z - z)
        pose.rotation.y = p.yaw
        pose.scale.setScalar(p.scale)
        pose.updateMatrix()
        color.setHSL(0.27 + 0.06 * (p.yaw / (2 * Math.PI)), 0.58, 0.24 + (i % 3) * 0.04)
        for (const mesh of meshes) { mesh.setMatrixAt(i, pose.matrix); mesh.setColorAt(i, color) }
      }
      for (const [lod, mesh] of meshes.entries()) {
        mesh.name = lod === 0 ? 'cascade-fern-stand-near' : 'cascade-fern-stand-far'
        mesh.receiveShadow = !mobile
        mesh.position.set(x, 0, z)
        freezeMatrix(mesh)
        mesh.computeBoundingSphere()
        this.group.add(mesh)
      }
      this.stands.push({ x, z, first, sites, slots: new LodSlots(meshes, this.field, first, partInMeshes(meshes, parting)), meshes })
      first += sites.length
    }
    this.shadows.ready(this.ground.data.size)
    markStaticCurveTree(this.group)
    this.update()
  }

  update(dt = 0): void {
    if (!this.stands.length) return
    this.shadows.update(this.camera)
    const cam = this.camera.position, size = this.ground.data.size, { field } = this
    const zoom = lodViewFactor((this.camera as THREE.PerspectiveCamera).fov), reaches = FERN_LOD.reaches()
    field.begin()
    for (const { x, z, first, sites, slots, meshes } of this.stands) {
      // Nearest toroidal image of the stand relative to the camera.
      const wx = nearestImage(x, cam.x, size), wz = nearestImage(z, cam.z, size)
      for (const [slot, p] of sites.entries()) {
        const distance = Math.hypot(wx + p.x - x - cam.x, p.y - cam.y, wz + p.z - z - cam.z)
        // The last stretch before the end of the reach shrinks a fern into the ground.
        const left = lodEdge(distance, REACH)
        if (left > 0) field.step(first + slot, distance * zoom * MIDDLING / p.scale, dt, reaches)
        slots.draw(slot, left)
      }
      slots.finish()
      for (const mesh of meshes) {
        if (mesh.position.x === wx && mesh.position.z === wz) continue
        mesh.position.set(wx, 0, wz)
        mesh.updateMatrix()
        mesh.matrixWorld.copy(mesh.matrix)
      }
    }
    refreshPartingKeys()
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const stand of this.stands) yield* stand.meshes
    yield* this.shadows.warm(this.camera)
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  dispose(): void {
    this.clear()
    this.stopParting()
    for (const geometry of this.geometry ?? []) geometry.dispose()
    this.geometry = undefined
    this.material?.dispose()
    this.material = undefined
    this.scene.remove(this.group)
  }
}
