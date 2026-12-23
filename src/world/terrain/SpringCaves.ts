/** Open headwaters have loose bank stones, never a constructed roof.
 * All underground geometry, including covered springs, belongs to Caverns. */
import * as THREE from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import type { TerrainStaticObstacle } from '../Terrain'
import { markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { shelfNear } from './caves/alpineOutletPilot'
import { graniteMaterial } from './graniteBoulders/surface'
import { blendedVertex, buildPebbleGeometry } from './marsPebbleShapes'
import { lavaSurfaceAt, type LavaRiver } from './lava'
import { rng, subSeed } from './noise'
import type { HeightSampler } from './sampler'
import { isOpenSpring, springCavePoolSurfaceAt, worldSpringCaves } from './springCaveLayout'

interface Bank {
  x: number
  z: number
  mesh: THREE.Mesh
  collider: RAPIER.Collider
}

/** One welded, indexed batch per pool. Sample the footprint before committing
 * a stone so neither a wet channel nor a steep drop can leave it suspended. */
function springTalus(sampler: HeightSampler, river: LavaRiver, seed: number, obstacles: TerrainStaticObstacle[]): THREE.BufferGeometry | null {
  const pool = river.source
  if (!pool || !isOpenSpring(sampler.data, river)) return null
  const data = sampler.data
  const next = rng(seed)
  const legacy = data.caves?.find(c => Math.hypot(c.poolX - pool.x, c.poolZ - pool.z) < 1)
  const flow = river.points.find(p => Math.hypot(p.x - pool.x, p.z - pool.z) > pool.radius)
  if (!flow) return null
  const angle = Math.atan2(flow.z - pool.z, flow.x - pool.x)
  const prototype = buildPebbleGeometry(1)
  const indices: number[] = [], positions: number[] = [], joint: number[] = [], ao: number[] = []
  const v: [number, number, number] = [0, 0, 0]
  const shoreline = (x: number, z: number) =>
    springCavePoolSurfaceAt(data.caves, x, z, lavaSurfaceAt(data.lava, x, z, -Infinity))
  for (let cluster = 0; cluster < 6; cluster++) {
    const side = cluster % 2 ? 1 : -1
    const a = angle + side * (1.1 + next() * 1.96)
    const mouth = legacy && cluster < 2
    const anchorX = mouth ? legacy.x + side * legacy.dirZ * (legacy.halfWidth + 0.7) : pool.x + Math.cos(a) * (pool.radius + 1.9)
    const anchorZ = mouth ? legacy.z - side * legacy.dirX * (legacy.halfWidth + 0.7) : pool.z + Math.sin(a) * (pool.radius + 1.9)
    for (let i = 0; i < 5; i++) {
      const r = i === 0 ? 1.15 + next() * 1.1 : 0.3 + next() * 0.72
      const spread = i === 0 ? 0.55 : 2.5
      const x = anchorX + (next() * 2 - 1) * spread, z = anchorZ + (next() * 2 - 1) * spread
      if (shelfNear(data, x, z, r + 1)) continue
      const y = sampler.heightAt(x, z)
      if (y <= shoreline(x, z) + 0.08) continue
      const yaw = next() * Math.PI * 2, cos = Math.cos(yaw), sin = Math.sin(yaw)
      const width = r * (0.58 + next() * 0.45), height = r * (0.62 + next() * 0.48)
      const block = next() * 0.28, wedge = next() * 0.19, plate = next() * 0.22
      const base = positions.length / 3
      let dry = true, topY = -Infinity, radius = 0
      for (let j = 0; j < prototype.attributes.position.count; j++) {
        blendedVertex(prototype, j, block, wedge, plate, v)
        const wx = x + v[0] * r * cos - v[2] * width * sin
        const wz = z + v[0] * r * sin + v[2] * width * cos
        const ground = sampler.heightAt(wx, wz)
        if (ground < y - r * 0.9 || ground <= shoreline(wx, wz) + 0.04) { dry = false; break }
        const h = y + (v[1] - 0.22) * height
        const wy = v[1] <= 0 ? Math.min(h, ground - 0.13 * r) : h
        topY = Math.max(topY, wy)
        radius = Math.max(radius, Math.hypot(wx - x, wz - z))
        positions.push(wx - pool.x, wy, wz - pool.z)
        ao.push(Math.max(0, Math.min(1, (wy - ground) / r + 0.22)))
        joint.push(v[0], v[2], 0, 1)
      }
      if (!dry) {
        positions.length = base * 3
        joint.length = base * 4
        ao.length = base
        continue
      }
      // Bots avoid exposed bank stones, leaving the open water navigable.
      if (topY > y + 0.35) obstacles.push({ x, z, radius, topY })
      for (const j of prototype.index!.array) indices.push(base + j)
    }
  }
  prototype.dispose()
  if (!indices.length) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('aStoneJoint', new THREE.Float32BufferAttribute(joint, 4))
  geometry.setAttribute('aStoneAo', new THREE.Float32BufferAttribute(ao, 1))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export class SpringCaves implements System {
  readonly group = new THREE.Group()
  private readonly banks: Bank[] = []
  private readonly stones: TerrainStaticObstacle[] = []

  obstacles(): readonly TerrainStaticObstacle[] { return this.stones }
  private readonly material = graniteMaterial(false, () => {
    const data = this.sampler.data
    return data.settings.snowLine >= 2 ? 1e6 : data.layout.summitHeight * data.settings.snowLine
  })
  private reach = 1600

  constructor(
    private readonly scene: THREE.Scene, private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler, private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'spring-banks'
    freezeMatrix(this.group)
    this.scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void { this.reach = metres }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    for (const [index, river] of data.lava.rivers.entries()) {
      if (!river.source) continue
      const geometry = springTalus(this.sampler, river, subSeed(data.seed, 819 + index), this.stones)
      if (!geometry) continue
      const { x, z } = river.source
      const mesh = new THREE.Mesh(geometry, this.material)
      mesh.name = 'spring-talus'
      mesh.position.set(x, 0, z)
      mesh.receiveShadow = true
      freezeMatrix(mesh)
      this.group.add(mesh)
      const desc = RAPIER.ColliderDesc.trimesh(geometry.attributes.position.array as Float32Array,
        new Uint32Array(geometry.index!.array), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setTranslation(x, 0, z).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.8)
      this.banks.push({ x, z, mesh, collider: this.world.createCollider(desc) })
    }
    markStaticCurveTree(this.group)
    this.syncColliders(this.camera?.position.x ?? 0, this.camera?.position.z ?? 0)
    this.update()
  }

  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return
    const size = this.sampler.data.size
    const enabled = Boolean(worldSpringCaves.value)
    for (const bank of this.banks) {
      let refX = px, refZ = pz
      for (const body of movers ?? []) {
        if (!body.isValid()) continue
        const p = body.translation()
        const distance = (x: number, z: number) => Math.hypot(nearestImage(bank.x, x, size) - x, nearestImage(bank.z, z, size) - z)
        if (distance(p.x, p.z) < distance(refX, refZ)) { refX = p.x; refZ = p.z }
      }
      const x = nearestImage(bank.x, refX, size), z = nearestImage(bank.z, refZ, size)
      const at = bank.collider.translation()
      if (at.x !== Math.fround(x) || at.z !== Math.fround(z)) bank.collider.setTranslation({ x, y: 0, z })
      if (bank.collider.isEnabled() !== enabled) bank.collider.setEnabled(enabled)
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.banks.length) yield this.banks[0].mesh
  }

  update(): void {
    this.group.visible = Boolean(worldSpringCaves.value)
    const camera = this.camera?.position
    if (!camera || !Number.isFinite(camera.x) || !Number.isFinite(camera.z)) return
    const size = this.sampler.data.size
    for (const { mesh, x, z } of this.banks) {
      const wx = nearestImage(x, camera.x, size), wz = nearestImage(z, camera.z, size)
      mesh.visible = Math.hypot(wx - camera.x, wz - camera.z) < this.reach + 40
      if (mesh.position.x === wx && mesh.position.z === wz) continue
      mesh.position.set(wx, 0, wz)
      mesh.updateMatrix()
      mesh.updateMatrixWorld(true)
    }
  }

  private clear(): void {
    for (const { mesh, collider } of this.banks) {
      this.group.remove(mesh)
      retire(mesh)
      mesh.geometry.dispose()
      if (collider.isValid()) this.world.removeCollider(collider, true)
    }
    this.stones.length = 0
    this.banks.length = 0
  }

  dispose(): void {
    this.clear()
    this.material.dispose()
    this.scene.remove(this.group)
  }
}
