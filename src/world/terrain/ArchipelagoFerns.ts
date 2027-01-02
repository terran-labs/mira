import * as THREE from 'three/webgpu'
import { attribute } from 'three/tsl'
import type { System } from '../../core/Game'
import { qualityBudget, resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree } from '../curve'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { LodRing } from '../lod/lodRing'
import { LodSlots } from '../lod/lodInstances'
import { lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../lod/lodTransitions'
import { freezeMatrix } from '../staticMatrix'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { buildFernGeometry, FERN_LEVELS } from './cascadeFronds'
import { nearEnclosurePlan } from './caves/enclosurePlan'
import { lavaSurfaceAt } from './lava'
import { laidOnce, madeGround, standing } from './madeGround'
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

export { buildFernGeometry }

const FERNS_PER_STAND = 14

export interface FernSite { x: number; y: number; z: number; scale: number; yaw: number }

/**
 * Compute deterministic giant fern grove stands flanking Archipelago cascade shelf banks.
 * Keeps every fern dry above shelf/river water, clear of roads and drivable corridors, and
 * outside the open waterfall channel so sightlines stay unobstructed.
 */
export function fernSites(now: HeightSampler, plan = laidOnce(now, 'ferns', () => layFerns(madeGround(now)))): FernSite[][] {
  return plan.map((sites, i) => standing(now, `ferns ${i}`, (x, z, world) => lavaSurfaceAt(world.lava, x, z, 0), sites, () => ({ radius: 1.5, up: 0, dry: 0.22, road: 18 })))
    .filter(sites => sites.length > 0)
}

function layFerns(ground: HeightSampler): FernSite[][] {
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
    for (let n = 0; n < 56 && sites.length < FERNS_PER_STAND; n++) {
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
interface Stand { x: number; z: number; first: number; sites: readonly FernSite[]; slots: LodSlots; meshes: THREE.InstancedMesh[] }

/** A fern of typical size gets the full reach. Smaller plants change closer to the camera. */
const MIDDLING = 1.86
const REACH = 380
export const FERN_LOD = registerLodKind({
  id: 'tropic.cascadeFern', levels: FERN_LEVELS, transition: 'dither', shadow: 'separate',
  reaches: () => {
    const far = 100 * qualityBudget(resolvedQualityProfile()).detail
    return [.4 * far, far]
  },
})

/** Whole to 95 m, whichever shape a fern is drawn at. */
const FERN_SHADOWS = new PlantShadowReach(() => 95)

/** Three frond meshes, each instanced once per cascade bank stand and warmed under the entry veil. */
export class ArchipelagoFerns implements System {
  private readonly group = new THREE.Group()
  private geometry?: THREE.BufferGeometry[]
  private material?: THREE.MeshStandardNodeMaterial
  private edgeMaterial?: THREE.MeshStandardNodeMaterial
  private readonly stands: Stand[] = []
  private readonly beds: THREE.InstancedMesh[][] = []
  private caster = -1
  private field = new LodField(FERN_LOD, 0)
  /** Whether the fronds hand over through a screen mask; set with the material (`solidMask`). */
  private masked = false
  private readonly ring = new LodRing()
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

  private clear(keep = false): void {
    this.springs?.dispose()
    this.springs = undefined
    this.partList = []
    this.stands.length = 0
    if (keep) {
      this.shadows.replant()
      this.ring.hide()
      for (const meshes of this.beds) for (const mesh of meshes) mesh.visible = false
      return
    }
    this.shadows.clear()
    this.caster = -1
    this.ring.clear()
    for (const meshes of this.beds) for (const mesh of meshes) {
      if (mesh.parent === this.group) {
        this.group.remove(mesh)
        retire(mesh)
      }
    }
    this.beds.length = 0
  }

  private fernMaterial(mobile: boolean, masked: boolean) {
    const material = new THREE.MeshStandardNodeMaterial({
      side: THREE.DoubleSide,
      roughness: 0.74,
      metalness: 0.02,
      vertexColors: true,
    })
    material.name = 'archipelago-ferns'
    material.userData.foliage = true
    if (mobile) material.userData.leanFog = 'fx'
    useAdaptiveRoughEnvironment(material, 0.78)
    // Fronds are laid down under a hull, as grass is, instead of standing in its bodywork (issue 710).
    material.positionNode = landPartingPosition('press')
    rootInGround(material, { layers: { shore: true }, reach: 0.15 })
    Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
    material.maskShadowNode = plantShadowMask(FERN_SHADOWS)
    if (masked) material.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
    applyCurve(material)
    return material
  }

  rebuild(reshaping = false): void {
    const mobile = resolvedQualityProfile() === 'mobile'
    const plan = laidOnce(this.ground, 'ferns', () => layFerns(madeGround(this.ground)))
    const groups = fernSites(this.ground, plan)
    this.clear(reshaping && this.beds.length === plan.length && mobile === (this.caster < 0))
    // Every bank may be buried when somebody arrives. The beds are made all the same, so an undo builds nothing in view (#542).
    if (!plan.length) return
    const geometry = this.geometry ??= FERN_LEVELS.map(buildFernGeometry)
    this.masked = solidMask(mobile)
    if (!this.material) {
      this.material = this.fernMaterial(mobile, false)
    } else if (mobile) {
      this.material.userData.leanFog = 'fx'
    } else {
      delete this.material.userData.leanFog
    }
    if (!this.edgeMaterial) {
      this.edgeMaterial = this.fernMaterial(mobile, true)
    } else if (mobile) {
      this.edgeMaterial.userData.leanFog = 'fx'
    } else {
      delete this.edgeMaterial.userData.leanFog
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
    // Phones never cast these.
    if (!mobile && this.caster < 0) this.caster = this.shadows.kind('Cascade fern', geometry[0], this.material)
    const casts = this.caster
    // A stroke can empty a bank completely. Leave room for every stand on undo.
    // Own the masked edge material so covered entry and post sheds warm it alongside the solid fronds (#1972).
    const edgeMaterial = this.edgeMaterial
    while (this.beds.length < plan.length) {
      const meshes: THREE.InstancedMesh[] = geometry.map(level => new THREE.InstancedMesh(level, this.material!, FERNS_PER_STAND))
      for (const mesh of meshes) {
        mesh.visible = false
        mesh.receiveShadow = !mobile
        mesh.setColorAt(0, color)
        this.group.add(mesh)
      }
      meshes.push(...meshes.map(mesh => this.ring.copy(mesh, edgeMaterial)))
      this.beds.push(meshes)
    }
    let first = 0
    for (const [index, sites] of groups.entries()) {
      const { x, z } = sites[0]
      const meshes = this.beds[index]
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
        const outer = lod >= geometry.length
        mesh.name = `cascade-fern-stand-${FERN_LEVELS[lod % geometry.length]}${outer ? ' edge' : ''}`
        mesh.receiveShadow = !mobile
        mesh.position.set(x, 0, z)
        freezeMatrix(mesh)
        mesh.count = sites.length
        mesh.computeBoundingSphere()
      }
      this.stands.push({ x, z, first, sites, slots: new LodSlots(meshes, this.field, first, partInMeshes(meshes, parting)), meshes })
      first += sites.length
    }
    this.shadows.ready(this.ground.data.size, plan.length * FERNS_PER_STAND)
    markStaticCurveTree(this.group)
    this.update()
  }

  update(dt = 0): void {
    if (!this.stands.length) return
    this.ring.start(this.group)
    this.shadows.update(this.camera)
    const cam = this.camera.position, size = this.ground.data.size, { field } = this
    const zoom = lodViewFactor((this.camera as THREE.PerspectiveCamera).fov), reaches = FERN_LOD.reaches()
    field.begin()
    for (const { x, z, first, sites, slots, meshes } of this.stands) {
      // Nearest toroidal image of the stand relative to the camera.
      const wx = nearestImage(x, cam.x, size), wz = nearestImage(z, cam.z, size)
      for (const [slot, p] of sites.entries()) {
        const distance = Math.hypot(wx + p.x - x - cam.x, p.y - cam.y, wz + p.z - z - cam.z)
        const left = lodEdge(distance, REACH, first + slot)
        if (left > 0) field.step(first + slot, distance * zoom * MIDDLING / p.scale, dt, reaches)
        slots.draw(slot, left, this.ring.ready, this.masked)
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
    for (const meshes of this.beds) yield* meshes.slice(0, FERN_LEVELS.length)
    // All edge copies share one masked material and identical instance capacity. Warm one under cover
    // and across shed post targets so Auto never builds cascade-fern-stand-near edge in view (#1972).
    const edge = this.beds[0]?.[FERN_LEVELS.length]
    if (edge) {
      if (!edge.parent) this.group.add(edge)
      yield edge
    }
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
    this.edgeMaterial?.dispose()
    this.edgeMaterial = undefined
    this.scene.remove(this.group)
  }
}
