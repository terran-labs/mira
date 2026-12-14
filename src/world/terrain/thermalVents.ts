import * as T from 'three/webgpu'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import type { TerrainData } from './generate'
import { lavaSurfaceAt } from './lava'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import type { SceneryOccupancy } from './sceneryOccupancy'
import { springCavePoolSurfaceAt } from './springCaveLayout'

export interface ThermalVent { x: number; y: number; z: number; height: number }
const CAPACITY = 12
const MOUTH_OFFSETS = [0, -1.5, 1.8] as const
const MOUTH_COS = MOUTH_OFFSETS.map(o => Math.cos(o))
const MOUTH_SIN = MOUTH_OFFSETS.map(o => Math.sin(o))
const INV_U32 = 1 / 4294967296
const INV_9 = 1 / 9
const INV_3 = 1 / 3

export function placeThermalVents(data: TerrainData, sampler: HeightSampler, sea: number, occupancy: SceneryOccupancy): ThermalVent[] {
  const result: ThermalVent[] = []
  const normal = {x:0,y:1,z:0}
  const seed = data.seed + 354
  const size = data.size
  for (let i = 0; i < 800 && result.length < CAPACITY; i++) {
    const x = ((hash2(i, 0, seed) >>> 0) * INV_U32 - 0.5) * size
    const z = ((hash2(i, 1, seed) >>> 0) * INV_U32 - 0.5) * size
    const y = sampler.heightAt(x, z)
    if (!(sea - y > 12) || sampler.normalAt(x,z,normal).y < 0.91 || occupancy.overlaps(x, z, 3, 4)) continue
    if ((data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) || (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea)) continue
    result.push({ x, y, z, height: 2.2 + 2.6 * ((hash2(i, 2, seed) >>> 0) * INV_U32) })
    occupancy.register({ x, z, radius: 3, clearance: 4, category: 'thermal vent' })
  }
  return result
}

/** Lift fades radially and at both ends of the plume. Acceleration is independent of hull mass. */
export function ventLift(dx: number, dz: number, aboveBed: number, depth: number): number {
  const radiusSq = dx * dx + dz * dz
  if (!(radiusSq < 9 && aboveBed > 0 && aboveBed < 12 && depth > 0)) return 0
  const radial = 1 - radiusSq * INV_9
  let edge = aboveBed < 1 ? aboveBed : 1
  if (depth < edge) edge = depth
  const topFade = (12 - aboveBed) * INV_3
  if (topFade < edge) edge = topFade
  return 2.4 * radial * radial * edge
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
    const pts: T.Vector2[] = new Array(profile.length)
    for (let i = 0; i < profile.length; i++) pts[i] = new T.Vector2(profile[i][0], profile[i][1])
    const g = new T.LatheGeometry(pts, 28)
    const pos = g.attributes.position
    const colors = new Float32Array(pos.count * 3)
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
      const angle = Math.atan2(z,x)
      const rib = 1 + 0.09 * Math.cos(7*angle + y) + 0.05 * Math.sin(3*angle - 2*y)
      const yPos = y > 0 ? y : 0
      const mineral = 0.12 + 0.025 * Math.sin(17*y + 2*angle) + 0.07 * yPos * yPos * yPos
      const ci = i * 3
      colors[ci] = mineral * 0.97; colors[ci + 1] = mineral * 0.89; colors[ci + 2] = mineral * 0.77
      pos.setXYZ(i, x*rib + 0.22*y*y, y + 0.018*Math.sin(3*angle), z*rib)
    }
    g.setAttribute('color', new T.BufferAttribute(colors, 3))
    const surf = new Float32Array(pos.count * 2)
    for (let i = 0; i < pos.count; i++) surf[i * 2 + 1] = 1
    g.setAttribute('surf', new T.BufferAttribute(surf, 2))
    g.setAttribute('bio', new T.BufferAttribute(new Float32Array(pos.count * 4), 4))
    g.computeVertexNormals()
    // The lathe duplicates its first meridian for UVs. Join the lighting across that seam.
    const normals = g.attributes.normal, joined = new T.Vector3(), other = new T.Vector3()
    for (let i = 0; i < profile.length; i++) {
      const last = normals.count - profile.length + i
      joined.fromBufferAttribute(normals,i).add(other.fromBufferAttribute(normals,last)).normalize()
      normals.setXYZ(i,joined.x,joined.y,joined.z)
      normals.setXYZ(last,joined.x,joined.y,joined.z)
    }
    // Stone material is purely procedural (world-space); drop LatheGeometry's unused uv so
    // hydrothermal chimneys share seabed-cobbles' RenderObject shader build instead of compiling a twin.
    g.deleteAttribute('uv')
    this.mesh = new T.InstancedMesh(g, stone, CAPACITY*MOUTH_OFFSETS.length)
    this.mesh.name = 'hydrothermal chimneys'
    this.mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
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
    const invSize = 1 / size
    let count = 0
    const matArr = this.mesh.instanceMatrix.array as Float32Array
    if (enabled) for (let si = 0; si < sites.length; si++) {
      const site = sites[si]
      let dx = site.x - eye.x, dz = site.z - eye.z
      if (dx > halfSize || dx < -halfSize) dx -= size * Math.round(dx * invSize)
      if (dz > halfSize || dz < -halfSize) dz -= size * Math.round(dz * invSize)
      if (dx > 180 || dx < -180 || dz > 180 || dz < -180 || dx * dx + dz * dz > 32400) continue
      const x = eye.x + dx, z = eye.z + dz
      const angle = site.height * 3
      const cosA = Math.cos(angle), sinA = Math.sin(angle)
      for (let oi = 0; oi < MOUTH_OFFSETS.length; oi++) {
        const offset = MOUTH_OFFSETS[oi]
        const px = x + cosA * offset, pz = z + sinA * offset
        const side = offset !== 0
        const radius = side ? 0.5 : 1
        const py = side ? sampler.heightAt(px, pz) : site.y
        const sy = site.height * (side ? 0.38 : 1)
        const moC = MOUTH_COS[oi], moS = MOUTH_SIN[oi]
        const cy = (cosA * moC - sinA * moS) * radius
        const sya = (sinA * moC + cosA * moS) * radius
        const o = (count++) * 16
        matArr[o] = cy; matArr[o + 1] = 0; matArr[o + 2] = -sya; matArr[o + 3] = 0
        matArr[o + 4] = 0; matArr[o + 5] = sy; matArr[o + 6] = 0; matArr[o + 7] = 0
        matArr[o + 8] = sya; matArr[o + 9] = 0; matArr[o + 10] = cy; matArr[o + 11] = 0
        matArr[o + 12] = px; matArr[o + 13] = py; matArr[o + 14] = pz; matArr[o + 15] = 1
      }
    }
    this.mesh.count = count > 1 ? count : 1
    const vis = count > 0
    if (this.mesh.visible !== vis) this.mesh.visible = vis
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
