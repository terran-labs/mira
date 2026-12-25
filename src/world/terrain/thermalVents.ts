import * as T from 'three/webgpu'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import type { TerrainData } from './generate'
import { lavaSurfaceAt } from './lava'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import type { SceneryOccupancy } from './sceneryOccupancy'
import { springCavePoolSurfaceAt } from './springCaveLayout'
import { inlandBodyClaims, waterBodiesForData } from '../water/waterProperties'
import { nearCavern } from './caves/cavernLayout'

export interface ThermalVent { x: number; y: number; z: number; height: number }

/** Maximum hydrothermal vent mounds per world tile (#694: abundant clustered deep-sea fields). */
export const THERMAL_VENT_CAPACITY = 44
const MIN_VENT_DEPTH = 7.5
const MIN_NORMAL_Y = 0.85

/**
 * Five clustered mineral pipes per vent mound: one tall primary smoker flanked by four smaller
 * satellite spires arranged organically around the mound foot.
 */
export interface ChimneyPipeSpec {
  readonly offsetX: number
  readonly offsetZ: number
  readonly yawOffset: number
  readonly radiusScale: number
  readonly heightScale: number
}

export const CHIMNEY_PIPES: readonly ChimneyPipeSpec[] = [
  { offsetX: 0, offsetZ: 0, yawOffset: 0, radiusScale: 1.0, heightScale: 1.0 },
  { offsetX: -1.45, offsetZ: 0.45, yawOffset: -1.5, radiusScale: 0.58, heightScale: 0.62 },
  { offsetX: 1.65, offsetZ: -0.35, yawOffset: 1.8, radiusScale: 0.52, heightScale: 0.48 },
  { offsetX: 0.4, offsetZ: 1.5, yawOffset: 0.9, radiusScale: 0.44, heightScale: 0.36 },
  { offsetX: -0.65, offsetZ: -1.35, yawOffset: -2.4, radiusScale: 0.38, heightScale: 0.29 },
] as const

const PIPE_COS = CHIMNEY_PIPES.map(p => Math.cos(p.yawOffset))
const PIPE_SIN = CHIMNEY_PIPES.map(p => Math.sin(p.yawOffset))
const INV_U32 = 1 / 4294967296
const INV_9 = 1 / 9
const INV_3 = 1 / 3

export interface VentMouth {
  x: number
  y: number
  z: number
  baseY: number
  radius: number
  height: number
  primary: boolean
}

/** True when (x, z) is a valid open-ocean seabed point for a thermal vent (#689 + #694). */
function canPlaceVentAt(
  data: TerrainData,
  sampler: HeightSampler,
  sea: number,
  occupancy: SceneryOccupancy,
  x: number,
  z: number,
  height: number,
  normal: { x: number; y: number; z: number },
): number | null {
  const y = sampler.heightAt(x, z)
  const depth = sea - y
  if (!(depth > MIN_VENT_DEPTH) || !(y + height < sea - 1.5)) return null
  if (sampler.normalAt(x, z, normal).y < MIN_NORMAL_Y) return null
  if (occupancy.overlaps(x, z, 3, 4)) return null
  if (nearCavern(data, x, z, 14)) return null
  if ((data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) || (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea)) return null
  // #563: any recorded inland body above the sea also keeps vents (and their fauna) out (added exclusion only).
  if (inlandBodyClaims(waterBodiesForData(data, sea), x, z, sea)) return null
  return y
}

export function placeThermalVents(data: TerrainData, sampler: HeightSampler, sea: number, occupancy: SceneryOccupancy): ThermalVent[] {
  const result: ThermalVent[] = []
  if (!Number.isFinite(sea)) return result
  const normal = { x: 0, y: 1, z: 0 }
  const seed = data.seed + 354
  const size = data.size
  const half = size * 0.5

  const wrapLocal = (v: number): number => {
    if (v >= half) return v - size
    if (v < -half) return v + size
    return v
  }

  for (let i = 0; i < 2400 && result.length < THERMAL_VENT_CAPACITY; i++) {
    const x = ((hash2(i, 0, seed) >>> 0) * INV_U32 - 0.5) * size
    const z = ((hash2(i, 1, seed) >>> 0) * INV_U32 - 0.5) * size
    const height = 2.2 + 2.8 * ((hash2(i, 2, seed) >>> 0) * INV_U32)
    const y = canPlaceVentAt(data, sampler, sea, occupancy, x, z, height, normal)
    if (y === null) continue
    result.push({ x, y, z, height })
    occupancy.register({ x, z, radius: 3, clearance: 4, category: 'thermal vent' })

    // Form natural hydrothermal vent fields: try placing 1..2 companion vent mounds 11..20 m nearby.
    const companions = ((hash2(i, 3, seed) >>> 0) & 1) + 1
    const baseAngle = ((hash2(i, 4, seed) >>> 0) * INV_U32) * Math.PI * 2
    for (let c = 0; c < companions && result.length < THERMAL_VENT_CAPACITY; c++) {
      const ang = baseAngle + c * 2.15 + (((hash2(i, 10 + c, seed) >>> 0) * INV_U32) - 0.5) * 0.7
      const dist = 11.5 + 8.5 * ((hash2(i, 20 + c, seed) >>> 0) * INV_U32)
      const cx = wrapLocal(x + Math.cos(ang) * dist)
      const cz = wrapLocal(z + Math.sin(ang) * dist)
      const cHeight = 1.9 + 2.3 * ((hash2(i, 30 + c, seed) >>> 0) * INV_U32)
      const cy = canPlaceVentAt(data, sampler, sea, occupancy, cx, cz, cHeight, normal)
      if (cy === null) continue
      result.push({ x: cx, y: cy, z: cz, height: cHeight })
      occupancy.register({ x: cx, z: cz, radius: 3, clearance: 4, category: 'thermal vent' })
    }
  }
  return result
}

/** Compute world-space chimney rim positions (shifted to the nearest torus image of `eye`). */
export function collectVentMouths(
  site: ThermalVent,
  wx: number,
  wz: number,
  sampler: HeightSampler,
  out: VentMouth[],
): void {
  const angle = site.height * 3
  const cosA = Math.cos(angle), sinA = Math.sin(angle)
  for (let pi = 0; pi < CHIMNEY_PIPES.length; pi++) {
    const spec = CHIMNEY_PIPES[pi]
    const px = wx + cosA * spec.offsetX - sinA * spec.offsetZ
    const pz = wz + sinA * spec.offsetX + cosA * spec.offsetZ
    const primary = pi === 0
    const baseY = primary ? site.y : sampler.heightAt(px, pz)
    const sy = site.height * spec.heightScale
    out.push({
      x: px + (cosA * PIPE_COS[pi] - sinA * PIPE_SIN[pi]) * 0.22 * spec.radiusScale,
      y: baseY + sy * 0.96,
      z: pz + (sinA * PIPE_COS[pi] + cosA * PIPE_SIN[pi]) * 0.22 * spec.radiusScale,
      baseY,
      radius: 0.34 * spec.radiusScale,
      height: sy,
      primary,
    })
  }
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

const CHIMNEY_ENTER_DIST = 180
const CHIMNEY_EXIT_DIST = 196
const CHIMNEY_ENTER_DIST_SQ = CHIMNEY_ENTER_DIST * CHIMNEY_ENTER_DIST
const CHIMNEY_EXIT_DIST_SQ = CHIMNEY_EXIT_DIST * CHIMNEY_EXIT_DIST

/** A hollow mineral lip and fluted walls, continuous from the foot into the dark throat. */
export class Chimneys {
  readonly mesh: T.InstancedMesh<T.BufferGeometry, T.MeshStandardNodeMaterial>
  readonly nearMesh: T.InstancedMesh<T.LatheGeometry, T.MeshStandardNodeMaterial>
  private nearSite = -1
  private lastSites?: readonly ThermalVent[]
  private lastEnabled = false
  private lastEye = new T.Vector3(Infinity, Infinity, Infinity)
  private readonly activeSites = new Set<number>()
  private lastSignature = ''
  private uploads = 0
  private readonly endPrepassSkip: () => void
  constructor(scene: T.Scene, stone: T.MeshStandardNodeMaterial) {
    const profile = [[1.35, -0.25], [1.2, 0.02], [0.77, 0.16], [0.62, 0.34], [0.665, 0.46], [0.59, 0.58], [0.49, 0.79], [0.53, 0.95], [0.47, 1], [0.32, 0.985], [0.26, 0.87], [0.21, 0.65]]
    // Keep every coarse vertex. Add a curved midpoint on each meridian,
    // ring and diagonal for close views of the flutes and mineral lip.
    const curve = new T.SplineCurve(profile.map(([r, h]) => new T.Vector2(r, h)))
    const pts = curve.getPoints((profile.length - 1) * 2)
    const sides = 56, stride = pts.length
    const g = new T.LatheGeometry(pts, sides)
    const pos = g.attributes.position
    const colors = new Float32Array(pos.count * 3)
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
      const angle = Math.atan2(z, x)
      const rib = 1 + 0.09 * Math.cos(7 * angle + y) + 0.05 * Math.sin(3 * angle - 2 * y)
      const yPos = y > 0 ? y : 0
      const mineral = 0.12 + 0.025 * Math.sin(17 * y + 2 * angle) + 0.08 * yPos * yPos * yPos
      // Subtle iron-sulfide ochre mineral crusting near the upper chimney rim.
      const rimCrust = yPos > 0.72 ? (yPos - 0.72) / 0.28 : 0
      const ci = i * 3
      colors[ci] = mineral * (0.97 + 0.48 * rimCrust)
      colors[ci + 1] = mineral * (0.89 + 0.16 * rimCrust)
      colors[ci + 2] = mineral * (0.77 - 0.18 * rimCrust)
      pos.setXYZ(i, x * rib + 0.22 * y * y, y + 0.018 * Math.sin(3 * angle), z * rib)
    }
    // Bound the change of silhouette to 25 mm even on the tallest (5 m)
    // smoker. The lathe splits each cell from bottom right to top left.
    const coarse: number[] = []
    const centre = new T.Vector3(), offset = new T.Vector3()
    for (let i = 0; i <= sides; i++) for (let j = 0; j < stride; j++) {
      const k = i * stride + j
      const step = (i % 2) * stride - (j % 2)
      if (step) {
        centre.fromBufferAttribute(pos, k - step).lerp(offset.fromBufferAttribute(pos, k + step), .5)
        offset.fromBufferAttribute(pos, k).sub(centre)
        offset.y *= 5
        offset.clampLength(0, .025)
        offset.y /= 5
        pos.setXYZ(k, centre.x + offset.x, centre.y + offset.y, centre.z + offset.z)
      } else if (i < sides && j < stride - 1) {
        const b = k + 2 * stride
        coarse.push(k, b, k + 2, b + 2, k + 2, b)
      }
    }
    g.setAttribute('color', new T.BufferAttribute(colors, 3))
    const surf = new Float32Array(pos.count * 2)
    // Project the recessed mouth into the same frame as the fluted lip.
    // A negative weight is reflected heat on stone. Positive weights are
    // reserved for the reef's living colours and mineral cracks.
    for (let i = 0; i < pos.count; i++) {
      const dx = pos.getX(i) - .22, dy = (pos.getY(i) - .96) * 4, dz = pos.getZ(i)
      const r2 = dx*dx + dy*dy + dz*dz
      const facing = -(dx*normals.getX(i) + dy*normals.getY(i) + dz*normals.getZ(i))
      const light = Math.max(0, 1 - r2 / 4) / (1 + 4 * r2)
      surf[i * 2] = -light * Math.max(.09, .33 + facing)
      surf[i * 2 + 1] = 1
    }
    g.setAttribute('surf', new T.BufferAttribute(surf, 2))
    g.setAttribute('bio', new T.BufferAttribute(new Float32Array(pos.count * 4), 4))
    g.computeVertexNormals()
    // The lathe duplicates its first meridian for UVs. Join the lighting across that seam.
    const normals = g.attributes.normal, joined = new T.Vector3(), other = new T.Vector3()
    for (let i = 0; i < stride; i++) {
      const last = normals.count - stride + i
      joined.fromBufferAttribute(normals, i).add(other.fromBufferAttribute(normals, last)).normalize()
      normals.setXYZ(i, joined.x, joined.y, joined.z)
      normals.setXYZ(last, joined.x, joined.y, joined.z)
    }
    // Stone material is purely procedural (world-space); drop LatheGeometry's unused uv so
    // hydrothermal chimneys share seabed-cobbles' RenderObject shader build instead of compiling a twin.
    g.deleteAttribute('uv')
    // Only the indices and instance transforms differ. Both meshes live
    // for the whole world and share the same vertices and smooth normals.
    const distant = new T.BufferGeometry()
    for (const [name, attr] of Object.entries(g.attributes)) distant.setAttribute(name, attr)
    distant.setIndex(coarse)
    this.mesh = new T.InstancedMesh(distant, stone, THERMAL_VENT_CAPACITY * CHIMNEY_PIPES.length)
    this.nearMesh = new T.InstancedMesh(g, stone, CHIMNEY_PIPES.length)
    this.mesh.name = 'hydrothermal chimneys'
    this.nearMesh.name = 'hydrothermal chimneys near'
    for (const mesh of [this.mesh, this.nearMesh]) {
      mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
      mesh.frustumCulled = false
      mesh.setColorAt(0, new T.Color(1, 1, 1))
      mesh.count = 1
      mesh.visible = false
      scene.add(mesh)
    }
    const endFar = registerPrePassSkip(scene, this.mesh)
    const endNear = registerPrePassSkip(scene, this.nearMesh)
    this.endPrepassSkip = () => { endFar(); endNear() }
  }

  /** Number of GPU matrix uploads performed (diagnostic for #704 stability tests). */
  get uploadCount(): number {
    return this.uploads
  }

  update(sites: readonly ThermalVent[], eye: { x: number; y?: number; z: number }, sampler: HeightSampler, enabled: boolean) {
    if (!Number.isFinite(eye.x) || !Number.isFinite(eye.z)) return
    const sitesChanged = sites !== this.lastSites
    const size = sampler.data.size
    // The three metre visibility cache must not hide a change of nearest
    // site between neighbours. Only a 3D observer can request close rock.
    let near = -1
    if (enabled && eye.y !== undefined) {
      let best = !sitesChanged && this.nearSite >= 0 ? 16 ** 2 : 12 ** 2
      for (let i = 0; i < sites.length; i++) {
        const site = sites[i]
        const dy = eye.y - (site.y + site.height * .6)
        if (dy * dy >= best) continue
        let dx = site.x - eye.x, dz = site.z - eye.z
        dx -= size * Math.round(dx / size)
        dz -= size * Math.round(dz / size)
        const distance = dx * dx + dy * dy + dz * dz
        if (distance < best) { near = i; best = distance }
      }
    }
    if (!sitesChanged && enabled === this.lastEnabled) {
      if (!enabled) return
      const edx = eye.x - this.lastEye.x, edz = eye.z - this.lastEye.z
      const edy = (eye.y ?? 0) - this.lastEye.y
      if (near === this.nearSite && edx * edx + edy * edy + edz * edz < 9) return
    }
    if (sitesChanged) {
      this.activeSites.clear()
      this.lastSignature = ''
    }
    this.lastSites = sites
    this.lastEnabled = enabled
    this.nearSite = near
    this.lastEye.set(eye.x, eye.y ?? 0, eye.z)

    if (!enabled || sites.length === 0) {
      this.activeSites.clear()
      this.lastSignature = ''
      this.mesh.count = this.nearMesh.count = 1
      this.mesh.visible = this.nearMesh.visible = false
      return
    }

    const halfSize = size * 0.5
    const invSize = 1 / size
    const chosen: { site: ThermalVent; index: number; wx: number; wz: number; sx: number; sz: number }[] = []
    let sig = near + '|'
    for (let si = 0; si < sites.length; si++) {
      const site = sites[si]
      let dx = site.x - eye.x, dz = site.z - eye.z
      let sx = 0, sz = 0
      if (dx > halfSize || dx < -halfSize) {
        sx = -Math.round(dx * invSize)
        dx += size * sx
      }
      if (dz > halfSize || dz < -halfSize) {
        sz = -Math.round(dz * invSize)
        dz += size * sz
      }
      const wasActive = this.activeSites.has(si)
      const limit = wasActive ? CHIMNEY_EXIT_DIST : CHIMNEY_ENTER_DIST
      const limitSq = wasActive ? CHIMNEY_EXIT_DIST_SQ : CHIMNEY_ENTER_DIST_SQ
      if (dx > limit || dx < -limit || dz > limit || dz < -limit || dx * dx + dz * dz > limitSq) continue
      chosen.push({ site, index: si, wx: eye.x + dx, wz: eye.z + dz, sx, sz })
      sig += `${si}:${sx}:${sz},`
    }

    // Skip rebuilding and re-uploading matrices when the active chimney set and wrap images are unchanged (#704).
    if (!sitesChanged && sig === this.lastSignature) return
    this.activeSites.clear()
    for (let i = 0; i < chosen.length; i++) this.activeSites.add(chosen[i].index)
    this.lastSignature = sig

    this.mesh.count = this.nearMesh.count = 0
    for (let ci = 0; ci < chosen.length && ci < THERMAL_VENT_CAPACITY; ci++) {
      const { site, index, wx: x, wz: z } = chosen[ci]
      const mesh = index === near ? this.nearMesh : this.mesh
      const matArr = mesh.instanceMatrix.array as Float32Array
      const angle = site.height * 3
      const cosA = Math.cos(angle), sinA = Math.sin(angle)
      for (let pi = 0; pi < CHIMNEY_PIPES.length; pi++) {
        const spec = CHIMNEY_PIPES[pi]
        const px = x + cosA * spec.offsetX - sinA * spec.offsetZ
        const pz = z + sinA * spec.offsetX + cosA * spec.offsetZ
        const primary = pi === 0
        const radius = spec.radiusScale
        const py = primary ? site.y : sampler.heightAt(px, pz)
        const sy = site.height * spec.heightScale
        const moC = PIPE_COS[pi], moS = PIPE_SIN[pi]
        const cy = (cosA * moC - sinA * moS) * radius
        const sya = (sinA * moC + cosA * moS) * radius
        const o = mesh.count++ * 16
        matArr[o] = cy; matArr[o + 1] = 0; matArr[o + 2] = -sya; matArr[o + 3] = 0
        matArr[o + 4] = 0; matArr[o + 5] = sy; matArr[o + 6] = 0; matArr[o + 7] = 0
        matArr[o + 8] = sya; matArr[o + 9] = 0; matArr[o + 10] = cy; matArr[o + 11] = 0
        matArr[o + 12] = px; matArr[o + 13] = py; matArr[o + 14] = pz; matArr[o + 15] = 1
      }
    }
    this.upload(this.mesh)
    this.upload(this.nearMesh)
  }

  private upload(mesh: T.InstancedMesh) {
    mesh.visible = mesh.count > 0
    if (mesh.visible) {
      mesh.instanceMatrix.clearUpdateRanges()
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
      mesh.instanceMatrix.needsUpdate = true
      this.uploads++
    } else mesh.count = 1 // The entry prepass needs a drawable instance even when hidden.
  }

  dispose() {
    this.endPrepassSkip()
    for (const mesh of [this.mesh, this.nearMesh]) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.dispose()
    }
  }
}
