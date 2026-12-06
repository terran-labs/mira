import * as T from 'three/webgpu'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { nearestImage } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import type { SceneryOccupancy } from './sceneryOccupancy'

export interface ThermalVent { x: number; y: number; z: number; height: number }
const CAPACITY = 12
const MOUTH_OFFSETS = [0, -1.5, 1.8] as const

export function placeThermalVents(data: TerrainData, sampler: HeightSampler, sea: number, occupancy: SceneryOccupancy): ThermalVent[] {
  const result: ThermalVent[] = []
  const normal = {x:0,y:1,z:0}
  const sample = (i: number, axis: number) => (hash2(i, axis, data.seed + 354) >>> 0) / 4294967296
  for (let i = 0; i < 800 && result.length < CAPACITY; i++) {
    const x = (sample(i, 0) - 0.5) * data.size, z = (sample(i, 1) - 0.5) * data.size
    const y = sampler.heightAt(x, z)
    if (!(sea - y > 12) || sampler.normalAt(x,z,normal).y < 0.91 || occupancy.overlaps(x, z, 3, 4)) continue
    result.push({ x, y, z, height: 2.2 + 2.6 * sample(i, 2) })
    occupancy.register({ x, z, radius: 3, clearance: 4, category: 'thermal vent' })
  }
  return result
}

/** Lift fades radially and at both ends of the plume. Acceleration is independent of hull mass. */
export function ventLift(dx: number, dz: number, aboveBed: number, depth: number): number {
  const radiusSq = dx * dx + dz * dz
  if (!(radiusSq < 9 && aboveBed > 0 && aboveBed < 12 && depth > 0)) return 0
  return 2.4 * (1 - radiusSq / 9) ** 2 * Math.min(1, aboveBed, depth, (12 - aboveBed) / 3)
}

/** A hollow mineral lip and fluted walls, continuous from the foot into the dark throat. */
export class Chimneys {
  readonly mesh: T.InstancedMesh<T.LatheGeometry, T.MeshStandardNodeMaterial>
  private lastSites?: readonly ThermalVent[]
  private lastEnabled = false
  private lastEye = new T.Vector2(Infinity,Infinity)
  private readonly endPrepassSkip: () => void
  constructor(scene: T.Scene, stone: T.MeshStandardNodeMaterial) {
    const profile = [[1.35,-0.25],[1.2,0.02],[0.77,0.16],[0.62,0.36],[0.7,0.48],[0.57,0.56],[0.49,0.79],[0.53,0.95],[0.47,1],[0.32,0.985],[0.26,0.87],[0.21,0.65]]
    const g = new T.LatheGeometry(profile.map(([r,y]) => new T.Vector2(r,y)), 28)
    const pos = g.attributes.position
    const colors = new Float32Array(pos.count * 3)
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
      const angle = Math.atan2(z,x)
      const rib = 1 + 0.09 * Math.cos(7*angle + y) + 0.05 * Math.sin(3*angle - 2*y)
      const mineral = 0.12 + 0.025 * Math.sin(17*y + 2*angle) + 0.07 * Math.max(0,y)**3
      const ci = i * 3
      colors[ci] = mineral * 0.97; colors[ci + 1] = mineral * 0.89; colors[ci + 2] = mineral * 0.77
      pos.setXYZ(i, x*rib + 0.22*y*y, y + 0.018*Math.sin(3*angle), z*rib)
    }
    g.setAttribute('color', new T.BufferAttribute(colors, 3))
    g.computeVertexNormals()
    // The lathe duplicates its first meridian for UVs. Join the lighting across that seam.
    const normals = g.attributes.normal, joined = new T.Vector3(), other = new T.Vector3()
    for (let i = 0; i < profile.length; i++) {
      const last = normals.count - profile.length + i
      joined.fromBufferAttribute(normals,i).add(other.fromBufferAttribute(normals,last)).normalize()
      normals.setXYZ(i,joined.x,joined.y,joined.z)
      normals.setXYZ(last,joined.x,joined.y,joined.z)
    }
    this.mesh = new T.InstancedMesh(g, stone, CAPACITY*MOUTH_OFFSETS.length)
    this.mesh.name = 'hydrothermal chimneys'
    this.mesh.frustumCulled = false
    this.mesh.setColorAt(0, new T.Color(1,1,1))
    this.mesh.count = 1
    this.mesh.visible = false
    this.endPrepassSkip = registerPrePassSkip(scene, this.mesh)
    scene.add(this.mesh)
  }
  update(sites: readonly ThermalVent[], eye: {x:number;z:number}, sampler: HeightSampler, enabled: boolean) {
    if (sites === this.lastSites && enabled === this.lastEnabled) {
      if (!enabled) return
      const edx = eye.x - this.lastEye.x, edz = eye.z - this.lastEye.y
      if (edx * edx + edz * edz < 9) return
    }
    this.lastSites = sites
    this.lastEnabled = enabled
    this.lastEye.set(eye.x, eye.z)
    const size = sampler.data.size
    const halfSize = size * 0.5
    let count = 0
    const matArr = this.mesh.instanceMatrix.array as Float32Array
    if (enabled) for (let si = 0; si < sites.length; si++) {
      const site = sites[si]
      const dsx = site.x - eye.x, dsz = site.z - eye.z
      const x = dsx <= halfSize && dsx >= -halfSize ? site.x : nearestImage(site.x, eye.x, size)
      const z = dsz <= halfSize && dsz >= -halfSize ? site.z : nearestImage(site.z, eye.z, size)
      const dx = x - eye.x, dz = z - eye.z
      if (dx * dx + dz * dz > 32400) continue
      const angle = site.height * 3
      const cosA = Math.cos(angle), sinA = Math.sin(angle)
      for (let oi = 0; oi < MOUTH_OFFSETS.length; oi++) {
        const offset = MOUTH_OFFSETS[oi]
        const px = x + cosA * offset, pz = z + sinA * offset
        const side = offset !== 0
        const radius = side ? 0.5 : 1
        const py = side ? sampler.heightAt(px, pz) : site.y
        const sy = site.height * (side ? 0.38 : 1)
        const yaw = angle + offset
        const cy = Math.cos(yaw) * radius, sya = Math.sin(yaw) * radius
        const o = (count++) * 16
        matArr[o] = cy; matArr[o + 1] = 0; matArr[o + 2] = -sya; matArr[o + 3] = 0
        matArr[o + 4] = 0; matArr[o + 5] = sy; matArr[o + 6] = 0; matArr[o + 7] = 0
        matArr[o + 8] = sya; matArr[o + 9] = 0; matArr[o + 10] = cy; matArr[o + 11] = 0
        matArr[o + 12] = px; matArr[o + 13] = py; matArr[o + 14] = pz; matArr[o + 15] = 1
      }
    }
    this.mesh.count = Math.max(1,count)
    this.mesh.visible = count > 0
    if (count) {
      this.mesh.instanceMatrix.clearUpdateRanges()
      this.mesh.instanceMatrix.addUpdateRange(0, count * 16)
      this.mesh.instanceMatrix.needsUpdate = true
    }
  }
  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.endPrepassSkip()
    this.mesh.dispose()
  }
}
