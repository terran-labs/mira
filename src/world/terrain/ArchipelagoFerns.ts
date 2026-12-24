import * as THREE from 'three/webgpu'
import { attribute, diffuseColor, float, Fn, If, mix, modelPosition, positionGeometry, positionLocal, positionPrevious, sin, smoothstep, vec3, vec4 } from 'three/tsl'
import type { System } from '../../core/Game'
import { qualityBudget, resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree } from '../curve'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { LodSlots, lodWholeShape } from '../lod/lodInstances'
import { lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../lod/lodTransitions'
import { freezeMatrix } from '../staticMatrix'
import { ARCHIPELAGO_LOOK } from './archipelagoCascades'
import { composeTiltedMatrix } from './astraFloraPhysics'
import { bankProbes, buildFernGeometry, CROWN_RADIUS, FERN_LEVELS } from './cascadeFronds'
import { nearEnclosurePlan } from './caves/enclosurePlan'
import { forestOccupancy } from './forest'
import { lavaSurfaceAt } from './lava'
import { gustPhase, windAmp, windDir } from './grassWind'
import type { GroundNode, TerrainMaterial } from './material'
import { rng, subSeed } from './noise'
import { PlantShadowReach, PlantShadows, plantShadowMask } from './plantShadows'
import { distanceToPolyline } from './raster'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'
import { nearCanopyTrunk } from './tropicFlora/tropicLayout'
import { blendU, rootMixNode, useAdaptiveRoughEnvironment, usePlantLighting } from './vegBlend'
import type { RAPIER } from '../../core/physics'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { SpringFlora } from './springFlora'
import { chainShape, geometryPoints, plantChain, plantChainContact, type ChainShape } from './plantChain'
import { stationaryHistory } from './chainSlots'
import { addPartingPlants, landPartingPosition, partInMeshes, refreshPartingKeys, type PartingPlant } from './landParting'

export { buildFernGeometry }

export interface FernSite {
  x: number; y: number; z: number
  scale: number; yaw: number; height: number; tilt: THREE.Quaternion
}

export function fernPose(p: FernSite, x = 0, z = 0) {
  return composeTiltedMatrix(new THREE.Matrix4(), p.x - x, p.y - .08, p.z - z, p.yaw, p.scale, p.height, p.scale, p.tilt)
}

export function fernColor(p: FernSite) {
  const warmth = .5 + .5 * Math.sin(p.yaw + p.scale)
  return new THREE.Color(.078 + .036 * warmth, .226 + .05 * warmth, .081 - .024 * warmth)
}

/** Use the bare frond's reach so the curl barely moves and the arch leads the
 * hanging tip, at every level. A vehicle holding a blade down takes precedence. */
function fernPosition() {
  const pressed = landPartingPosition('press')
  return Fn((_: unknown[], builder: GroundNode) => {
    const p = pressed.toVar()
    const tip = smoothstep(.34, 2.12, positionGeometry.xz.length()).toVar()
    const flex = tip.mul(.96).add(smoothstep(.12, .96, positionGeometry.y).mul(.04))
    const free = float(1).sub(smoothstep(0, .05, positionLocal.y.sub(p.y)))
    const along = p.add(modelPosition).xz.dot(windDir)
    const gust = sin(along.mul(.08).sub(gustPhase).add(tip.mul(.72))).mul(.65).add(.35)
    const sway = windDir.mul(gust.mul(windAmp).mul(.14).mul(flex).mul(free)).toVar()
    const delta = vec3(sway.x, 0, sway.y)
    if (builder.needsPreviousData()) positionPrevious.addAssign(delta)
    return p.add(delta)
  })()
}

/** Read the bank only at the foot. Three applies the vertex and plant colours first,
 * then the same soil and roughness as the grass take over at the root. */
function fernSurface(material: THREE.MeshStandardNodeMaterial, look?: TerrainMaterial) {
  const length = positionGeometry.length()
  usePlantLighting(material, smoothstep(.2, 1.1, length).toVarying())
  if (!look) return
  const soil = Fn(() => {
    const sample = vec4(0, 0, 0, .9).toVar()
    If(length.lessThan(.42), () => {
      const surface = look.groundSurface(positionLocal.add(modelPosition), float(1), float(0),
        { alpine: false, snow: false, lava: false })
      sample.assign(vec4(surface.col, surface.roughness))
    })
    return sample
  })().toVarying()
  const own = rootMixNode(smoothstep(.055, .29, length.toVarying()))
  const blade = mix(float(1), own, blendU.x)
  const tint = material.setupDiffuseColor
  material.setupDiffuseColor = function (builder) {
    tint.call(this, builder)
    diffuseColor.rgb.assign(mix(soil.rgb, diffuseColor.rgb, blade))
  }
  material.roughnessNode = mix(soil.w, float(material.roughness), blade)
}

/**
 * Compute deterministic giant fern grove stands flanking Archipelago cascade shelf banks.
 * Keeps every fern dry above shelf/river water, clear of roads and drivable corridors, and
 * outside the open waterfall channel so sightlines stay unobstructed.
 */
export function fernSites(ground: HeightSampler): FernSite[][] {
  const data = ground.data
  if (data.settings.look !== ARCHIPELAGO_LOOK || !data.settings.archipelagoCascades) return []
  const river = data.lava.rivers.find(r => r.cascade)
  if (!river) return []
  const next = rng(subSeed(data.seed, 572))
  const trees = forestOccupancy(data)
  const planted: FernSite[] = []
  const up = new THREE.Vector3(0, 1, 0), normal = new THREE.Vector3(), probe = new THREE.Vector3()
  const channelClear = river.width * 0.5 + 2.2
  return data.lava.pools.filter(p => p.cascadeShelf).map(pool => {
    const near = [...river.points].sort((a, b) => Math.hypot(a.x - pool.x, a.z - pool.z) - Math.hypot(b.x - pool.x, b.z - pool.z))[0]
    const i = river.points.indexOf(near)
    const a = river.points[Math.max(0, i - 1)], b = river.points[Math.min(river.points.length - 1, i + 1)]
    const angle = Math.atan2(b.z - a.z, b.x - a.x)
    const sites: FernSite[] = []
    for (let n = 0; n < 168 && sites.length < 14; n++) {
      const side = n % 2 ? -1 : 1
      // Seat the tall ferns by the water first. Smaller crowns can then fill the
      // gaps and trail up the sloping bank without growing through the older ones.
      const fringe = n >= 48
      const az = angle + side * (Math.PI / 2 + (next() - .5) * (fringe ? 2.2 : 1.35))
      const radius = pool.radius * .96 + next() * (pool.radius * .58 + (fringe ? 6 : 0))
      const x = pool.x + Math.cos(az) * radius, z = pool.z + Math.sin(az) * radius
      const y = ground.heightAt(x, z)
      const scale = fringe ? .89 + next() * .58 : 1.35 + next() * 1.02
      const water = lavaSurfaceAt(data.lava, x, z, 0)
      if (y < Math.max(pool.surface + 0.22, water + 0.22) || y > pool.surface + 6.5) continue
      if (distanceToPolyline(river.points, false, x, z) < channelClear) continue
      if (sampleGrid(data, data.roadDist, x, z) < 18 || trees.overlaps(x, z, CROWN_RADIUS * scale)) continue
      // A pool can share a bank with the next one. Reserve the whole arch across both pools.
      if (planted.some(q => Math.hypot(wrapDelta(q.x, x, data.size), wrapDelta(q.z, z, data.size)) <
        CROWN_RADIUS * (scale + q.scale))) continue
      // Never in a cave's mouth or lane (#705), nor under a spring hood's vault (#724).
      if (nearEnclosurePlan(data, x, z, 6, y)) continue
      if (nearCanopyTrunk(data, pool, x, z, CROWN_RADIUS * scale)) continue
      const yaw = next() * Math.PI * 2
      const height = scale * (.93 + .07 * Math.cos(yaw * 3 + scale))
      // Lean away from the stone rim. The ground normal points out of the bank.
      // Even on level soil each plant has its own tilt, height and bearing.
      ground.normalAt(x, z, normal)
      normal.set(normal.x * .63 + .065 * Math.sin(yaw), 0, normal.z * .63 + .065 * Math.cos(yaw))
      normal.clampLength(0, .16).add(up).normalize()
      const tilt = new THREE.Quaternion().setFromUnitVectors(up, normal)
      const site = { x, y, z, scale, yaw, height, tilt }
      const pose = fernPose(site)
      if (bankProbes.some(tip => {
        probe.copy(tip).applyMatrix4(pose)
        return probe.y < ground.heightAt(probe.x, probe.z) + .08
      })) continue
      sites.push(site)
      planted.push(site)
    }
    return sites
  }).filter(sites => sites.length > 0)
}

/** `first`: the place of its first fern in the field. */
interface Stand { x: number; z: number; first: number; sites: readonly FernSite[]; slots: LodSlots; meshes: THREE.InstancedMesh[] }

/**
 * The cascade ferns' three levels (issue 1015): each fern's own distance for its own size, a middling
 * one (`MIDDLING`, its scale) being 1. Before, a whole stand swapped in one frame at 95 m.
 */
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

/** Three discrete frond meshes, each instanced once per cascade bank stand and warmed under the entry veil. */
export class ArchipelagoFerns implements System {
  private readonly group = new THREE.Group()
  private geometry?: THREE.BufferGeometry[]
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

  constructor(private readonly scene: THREE.Scene, private readonly ground: HeightSampler, private readonly camera: THREE.Camera, private readonly world?: RAPIER.World, private readonly look?: TerrainMaterial) {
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
    const geometry = this.geometry ??= FERN_LEVELS.map(buildFernGeometry)
    if (!this.material) {
      this.material = new THREE.MeshStandardNodeMaterial({
        side: THREE.DoubleSide,
        roughness: 0.74,
        metalness: 0.02,
        vertexColors: true,
      })
      this.material.name = 'archipelago-ferns'
      if (mobile) this.material.userData.leanFog = 'fx'
      useAdaptiveRoughEnvironment(this.material, 0.78)
      fernSurface(this.material, this.look)
      // Fronds are laid down under a hull, as grass is, instead of standing in its bodywork (issue 710).
      this.material.positionNode = fernPosition()
      Object.assign(this.material, { stationaryPositionHistory: stationaryHistory() })
      this.material.maskShadowNode = plantShadowMask(FERN_SHADOWS)
      this.masked = solidMask(mobile)
      if (this.masked) {
        this.material.opacityNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
        this.material.alphaTest = 0.5
      }
      applyCurve(this.material)
    } else if (mobile) {
      this.material.userData.leanFog = 'fx'
    } else {
      delete this.material.userData.leanFog
    }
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
      const meshes = geometry.map(level => new THREE.InstancedMesh(shape(level, sites.length), this.material!, sites.length))
      const parting = sites.map((p): PartingPlant => ({ x: p.x, y: p.y - 0.08, z: p.z, reach: reach * p.scale, keys: [] }))
      this.partList.push(...parting)
      for (const [i, p] of sites.entries()) {
        if (this.springs && this.chain) {
          const chain = plantChain(this.chain, p.scale, p.height, p.yaw)
          this.springs.register({ x: p.x, y: p.y - 0.08, z: p.z, yaw: p.yaw, radius: reach * p.scale, chain, wake: reach * p.scale + 16,
            visible: () => true, shapes: () => [], draw: () => {} })
        }
        if (casts >= 0) this.shadows.plant(casts, p.x, p.y - .08, p.z, p.yaw, p.scale, p.height, p.tilt)
        const pose = fernPose(p, x, z), color = fernColor(p)
        for (const mesh of meshes) { mesh.setMatrixAt(i, pose); mesh.setColorAt(i, color) }
      }
      for (const [lod, mesh] of meshes.entries()) {
        mesh.name = 'cascade-fern-stand-' + FERN_LEVELS[lod]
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
