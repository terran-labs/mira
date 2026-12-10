import * as THREE from 'three/webgpu'
import type { System } from '../../core/Game'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { ARCHIPELAGO_LOOK } from './archipelagoCascades'
import { lavaSurfaceAt } from './lava'
import { rng, subSeed } from './noise'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'

export function buildFernGeometry(near: boolean): THREE.BufferGeometry {
  const positions: number[] = []
  const indices: number[] = []
  const fronds = near ? 8 : 5
  const pairs = near ? 11 : 5
  for (let f = 0; f < fronds; f++) {
    const angle = f * Math.PI * 2 / fronds
    const dx = Math.cos(angle), dz = Math.sin(angle)
    const length = 1.8 + (f % 3) * 0.21
    const point = (t: number, cross: number, along: number, lift: number) => {
      const reach = t * length + along
      positions.push(dx * reach - dz * cross, Math.sin(t * 2.15) * 1.34 + 0.16 * t + lift, dz * reach + dx * cross)
    }
    // A slim continuous stem with a ridge, then paired pinnae rolled above it.
    for (let i = 0; i <= pairs; i++) {
      const t = i / pairs, width = 0.045 * (1 - 0.85 * t)
      const j = positions.length / 3
      point(t, -width, 0, 0); point(t, width, 0, 0)
      if (i > 0) indices.push(j - 2, j, j - 1, j - 1, j, j + 1)
    }
    for (let i = 1; i <= pairs; i++) {
      const t = i / (pairs + 1)
      const width = 0.52 * Math.sin(Math.PI * (0.12 + t * 0.87))
      for (const side of [-1, 1]) {
        const j = positions.length / 3
        if (near) {
          // A raised midrib and two rounded edges give the pinna a curved blade in close views.
          point(t, side * width * 0.43, 0.11, 0.085)
          point(t, 0, 0, 0)
          point(t, side * width * 0.33, -0.04, 0.045)
          point(t, side * width * 0.67, 0.02, 0.04)
          point(t, side * width * 0.92, 0.11, 0.024)
          point(t, side * width, 0.20 * (1 - t), 0.016)
          point(t, side * width * 0.72, 0.22, 0.026)
          point(t, side * width * 0.38, 0.19, 0.033)
          for (let k = 1; k <= 7; k++) indices.push(j, j + k, j + (k === 7 ? 1 : k + 1))
          continue
        }
        point(t, 0, -0.05, 0)
        point(t, side * width * 0.45, 0.025, 0.07)
        point(t, side * width, 0.24 * (1 - t), 0.025)
        point(t, side * width * 0.46, 0.17, 0.015)
        indices.push(j, j + 1, j + 3, j + 1, j + 2, j + 3)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export interface FernSite { x: number; y: number; z: number; scale: number; yaw: number }

export function fernSites(ground: HeightSampler): FernSite[][] {
  const data = ground.data
  if (data.settings.look !== ARCHIPELAGO_LOOK || !data.settings.archipelagoCascades) return []
  const river = data.lava.rivers.find(r => r.cascade)
  if (!river) return []
  const next = rng(subSeed(data.seed, 572))
  return data.lava.pools.filter(p => p.cascadeShelf).map(pool => {
    const near = [...river.points].sort((a, b) => Math.hypot(a.x - pool.x, a.z - pool.z) - Math.hypot(b.x - pool.x, b.z - pool.z))[0]
    const i = river.points.indexOf(near)
    const a = river.points[Math.max(0, i - 1)], b = river.points[Math.min(river.points.length - 1, i + 1)]
    const angle = Math.atan2(b.z - a.z, b.x - a.x)
    const sites: FernSite[] = []
    for (let n = 0; n < 36 && sites.length < 12; n++) {
      const side = n % 2 ? -1 : 1
      const az = angle + side * (Math.PI / 2 + (next() - 0.5) * 1.45)
      const radius = pool.radius * (0.9 + next() * 0.36)
      const x = pool.x + Math.cos(az) * radius, z = pool.z + Math.sin(az) * radius
      const y = ground.heightAt(x, z), scale = 1.22 + next() * 0.85
      const water = lavaSurfaceAt(data.lava, x, z, 0)
      if (y < Math.max(pool.surface + 0.12, water + 0.12) || y > pool.surface + 4.5) continue
      if (sampleGrid(data, data.roadDist, x, z) < 18 || sites.some(q => Math.hypot(q.x - x, q.z - z) < 3.2)) continue
      sites.push({ x, y, z, scale, yaw: next() * Math.PI * 2 })
    }
    return sites
  }).filter(sites => sites.length > 0)
}

interface Stand { x: number; z: number; meshes: [THREE.InstancedMesh, THREE.InstancedMesh] }

/** Two discrete frond meshes, each instanced once per stand and warmed under the entry veil. */
export class ArchipelagoFerns implements System {
  private readonly group = new THREE.Group()
  private geometry?: readonly [THREE.BufferGeometry, THREE.BufferGeometry]
  private material?: THREE.MeshStandardNodeMaterial
  private readonly stands: Stand[] = []

  constructor(private readonly scene: THREE.Scene, private readonly ground: HeightSampler, private readonly camera: THREE.Camera) {
    this.group.name = 'archipelago-ferns'
    freezeMatrix(this.group)
    scene.add(this.group)
    this.rebuild()
  }

  private clear(): void {
    for (const stand of this.stands) for (const mesh of stand.meshes) {
      this.group.remove(mesh)
      retire(mesh)
    }
    this.stands.length = 0
  }

  rebuild(): void {
    this.clear()
    const groups = fernSites(this.ground)
    if (!groups.length) return
    const geometry = this.geometry ??= [buildFernGeometry(true), buildFernGeometry(false)]
    if (!this.material) {
      this.material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.77 })
      applyCurve(this.material)
    }
    const pose = new THREE.Object3D()
    const color = new THREE.Color()
    for (const sites of groups) {
      const { x, z } = sites[0]
      const meshes: Stand['meshes'] = [new THREE.InstancedMesh(geometry[0], this.material, sites.length), new THREE.InstancedMesh(geometry[1], this.material, sites.length)]
      for (const [i, p] of sites.entries()) {
        pose.position.set(p.x - x, p.y, p.z - z)
        pose.rotation.y = p.yaw
        pose.scale.setScalar(p.scale)
        pose.updateMatrix()
        color.setHSL(0.25 + 0.07 * (p.yaw / (2 * Math.PI)), 0.61, 0.20 + (i % 3) * 0.035)
        for (const mesh of meshes) { mesh.setMatrixAt(i, pose.matrix); mesh.setColorAt(i, color) }
      }
      for (const mesh of meshes) {
        mesh.name = 'cascade-fern-stand'
        mesh.position.set(x, 0, z)
        freezeMatrix(mesh)
        mesh.computeBoundingSphere()
        this.group.add(mesh)
      }
      this.stands.push({ x, z, meshes })
    }
    markStaticCurveTree(this.group)
    this.update()
  }

  update(): void {
    const cam = this.camera.position, size = this.ground.data.size
    for (const { x, z, meshes } of this.stands) {
      const wx = nearestImage(cam.x, x, size), wz = nearestImage(cam.z, z, size)
      const d2 = (wx - cam.x) ** 2 + (wz - cam.z) ** 2
      for (const [i, mesh] of meshes.entries()) {
        mesh.visible = d2 < 380 ** 2 && (i === 0 ? d2 < 95 ** 2 : d2 >= 95 ** 2)
        if (mesh.position.x === wx && mesh.position.z === wz) continue
        mesh.position.set(wx, 0, wz)
        mesh.updateMatrix()
      }
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const stand of this.stands) yield* stand.meshes
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  dispose(): void {
    this.clear()
    for (const geometry of this.geometry ?? []) geometry.dispose()
    this.material?.dispose()
    this.scene.remove(this.group)
  }
}
