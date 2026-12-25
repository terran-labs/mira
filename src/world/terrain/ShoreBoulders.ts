/** Camera-relative batches shared by shoreline granite, erratics and cliff debris. */
import * as THREE from 'three/webgpu'
import { terrainSierraShoreNear, terrainSierraShoreStones } from '../../../shared/previewParams'
import { nearestImage } from '../../../shared/wrap'
import { retire } from '../../core/retire'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { weatheredGranite, type GraniteForm } from './graniteBoulders/weathered'
import { graniteMaterial } from './graniteBoulders/surface'
import { terrainSnowHeight } from './alpineIce'
import { zoneTop } from './elevationZones'
import { zoneSnowLine, zoneSnowOn } from './elevationZonesShader'
import { drain, type SliceStep } from '../../core/sliced'
import { alpineRevision } from './settings'
import type { HeightSampler } from './sampler'
import type { ShoreBoulder, ShoreForm } from './shoreBoulderLayout'

export const SHORE_BOULDER_NEAR = 60
export const SHORE_COBBLE_NEAR = 28
export const SHORE_COBBLE_FAR = 90
export const SHORE_DETAIL = { boulderFine: 3, boulderCoarse: 1, boulderFar: 0, cobbleFine: 1, cobbleCoarse: 0 } as const
export const shoreBoulderMid = (near: number) => 50 + 1.5 * near
/** A stone this wide in radius (m) or wider keeps the full reaches; smaller ones scale down to SHORE_SMALL_REACH of them (#821). */
export const SHORE_FULL_RADIUS = 2.5, SHORE_COBBLE_FULL_RADIUS = 0.45, SHORE_SMALL_REACH = 0.35

export function shoreShareNow(): number {
  const value = Number(terrainSierraShoreStones.value)
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1))
}

/** Metres within which a boulder uses its fine form, for the current level. */
export function shoreNearNow(): number {
  const value = Number(terrainSierraShoreNear.value)
  return Math.max(0, Math.min(200, Number.isFinite(value) ? value : SHORE_BOULDER_NEAR))
}

/** `chips` turns the small stones into broken talus chips; shore and river cobbles stay rounded. */
export function buildShoreStoneGeometry(detail: number, kind: 0 | 1, form: GraniteForm = 0, chips = false): THREE.BufferGeometry {
  return weatheredGranite(kind === 1 ? 6 : form, detail, kind === 1 ? (chips ? 'chip' : true) : false)
}

export const createShoreBoulderMaterial = () => graniteMaterial()

export type GraniteInstance = Omit<ShoreBoulder, 'form'> & { form: GraniteForm; erratic?: boolean }
interface Level {
  mesh: THREE.InstancedMesh
  water: THREE.InstancedBufferAttribute
  ground: THREE.InstancedBufferAttribute
}

interface Batch {
  list: GraniteInstance[]
  lod: number[]
  poses: THREE.Matrix4[]
  planes: THREE.Vector4[]
  levels: Level[]
}

export class ShoreBoulders {
  readonly group = new THREE.Group()
  private snowHeight = 1e6
  private summit = 0
  private readonly material: ReturnType<typeof graniteMaterial>
  private readonly batches = new Map<number, Batch>()
  private size = 0
  private lastCamX = NaN
  private lastCamZ = NaN
  private far = 260
  private lastShare = NaN
  private lastNear = NaN
  stats = { boulders: 0, cobbles: 0, solid: 0 }

  /** `chips`: draw the small stones as broken talus chips rather than rounded cobbles (#821). */
  constructor(parent: THREE.Object3D, private readonly chips = false,
    weathering?: { amount: () => number; tint: readonly [number, number, number] }) {
    this.material = graniteMaterial(true, () =>
      this.summit > 0 && zoneSnowOn.value > 0.5 ? this.summit * zoneSnowLine.value : this.snowHeight, weathering)
    this.group.name = 'shore-boulders'
    freezeMatrix(this.group)
    parent.add(this.group)
  }

  /** Use the same contact mesh as the near draw, including bevels and both sides of a cleft. */
  colliderShape(form: GraniteForm = 0): THREE.BufferGeometry {
    return this.batches.get(form)!.levels[0].mesh.geometry
  }

  setDrawDistance(far: number): void {
    this.far = far
    this.lastCamX = NaN
  }

  rebuild(stones: readonly GraniteInstance[], size: number, sampler?: HeightSampler): void {
    drain(this.rebuildSteps(stones, size, sampler))
  }

  *rebuildSteps(stones: readonly GraniteInstance[], size: number, sampler?: HeightSampler): Generator<SliceStep, void> {
    this.clear()
    this.size = size
    // Same switch as the ground shader. Keep the no-snow sentinel even on
    // a world with elevation zones, and preserve legacy shelf snow.
    const data = sampler?.data
    this.snowHeight = data ? terrainSnowHeight(data) : 1e6
    this.summit = data && this.snowHeight < 1e4 && alpineRevision(data.settings) >= 1 ? zoneTop(data) : 0
    const e = new THREE.Euler(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3()
    for (const s of stones) {
      const key = s.kind === 1 ? 8 : s.form
      let batch = this.batches.get(key)
      if (!batch) {
        batch = { list: [], lod: [], poses: [], planes: [], levels: [] }
        this.batches.set(key, batch)
      }
      batch.list.push(s)
      batch.lod.push(3)
      q.setFromEuler(e.set(s.pitch, s.yaw, s.roll, 'YXZ'))
      batch.poses.push(new THREE.Matrix4().compose(v.set(s.x, s.y, s.z), q, sc.set(s.sx, s.sy, s.sz)))
      const y = sampler ? sampler.heightAndNormalAt(s.x, s.z, v) : s.y
      if (!sampler) v.set(0, 1, 0)
      batch.planes.push(new THREE.Vector4(v.x, v.y, v.z, -v.y * y))
      if (s.kind === 0) this.stats.boulders++
      else this.stats.cobbles++
      if (s.solid) this.stats.solid++
    }

    for (const { list, levels } of this.batches.values()) {
      const count = list.length, { form, kind } = list[0]
      for (const detail of kind === 1 ? [1, 0] : [3, 1, 0]) {
        const geo = buildShoreStoneGeometry(detail, kind, form, this.chips)
        const water = new THREE.InstancedBufferAttribute(new Float32Array(count), 1)
        const ground = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4)
        geo.setAttribute('aStoneWaterY', water)
        geo.setAttribute('aStoneGround', ground)
        const mesh = new THREE.InstancedMesh(geo, this.material, count)
        mesh.name = 'granite-' + (kind ? 'cobble' : form) + '-' + detail
        // A sphere computed at build time is stale after wrapping and compaction.
        // The CPU clips each instance to its actual reach below.
        mesh.frustumCulled = false
        mesh.castShadow = kind === 0 && detail === 3
        mesh.receiveShadow = true
        mesh.visible = false
        freezeMatrix(mesh)
        this.group.add(mesh)
        levels.push({ mesh, water, ground })
        yield
      }
    }
    markStaticCurveTree(this.group)
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const batch of this.batches.values()) for (const level of batch.levels) yield level.mesh
  }

  /**
   * Before a covered draw: give every level with no stone in reach one stone to draw (#1045). A
   * mesh with no instances is not drawn, so the cover builds only what the levels in reach need.
   * The levels share one shader graph for each pass (six attributes and the instance matrix stay
   * within three's eight vertex buffers), but only the finest boulder levels cast a shadow, and
   * they are empty unless a boulder is close: their sun cascade depth shaders would first be
   * built in view. The next update() puts back what is really in reach.
   */
  prepareCovered(): void {
    for (const { list, levels, poses, planes } of this.batches.values()) {
      if (!list.length) continue
      for (const { mesh, water, ground } of levels) {
        if (mesh.count > 0) continue
        const p = planes[0], s = list[0]
        mesh.setMatrixAt(0, poses[0].setPosition(s.x, s.y, s.z))
        ground.setXYZW(0, p.x, p.y, p.z, p.w - p.x * s.x - p.z * s.z)
        water.setX(0, s.waterY ?? 0)
        mesh.count = 1
        mesh.instanceMatrix.clearUpdateRanges()
        water.clearUpdateRanges()
        ground.clearUpdateRanges()
        mesh.instanceMatrix.needsUpdate = true
        water.needsUpdate = true
        ground.needsUpdate = true
      }
    }
    this.lastCamX = NaN
  }

  update(camX: number, camZ: number): void {
    const share = shoreShareNow(), near = shoreNearNow()
    if (share === this.lastShare && near === this.lastNear &&
      (camX - this.lastCamX) ** 2 + (camZ - this.lastCamZ) ** 2 < 1) return
    const reset = share !== this.lastShare || near !== this.lastNear
    this.lastCamX = camX
    this.lastCamZ = camZ
    this.lastShare = share
    this.lastNear = near
    const mid = shoreBoulderMid(near)
    for (const { list, levels, poses, planes, lod: previous } of this.batches.values()) {
      for (const l of levels) l.mesh.count = 0
      for (let i = 0; i < list.length; i++) {
        const s = list[i]
        if (s.rank > share) continue
        const x = nearestImage(s.x, camX, this.size), z = nearestImage(s.z, camZ, this.size)
        const d2 = (x - camX) ** 2 + (z - camZ) ** 2
        // Keep the previous tier through small chase-camera reversals.
        const last = reset ? 3 : previous[i]
        const far = (s.kind ? SHORE_COBBLE_FAR : this.far) + s.radius + (last < 3 ? 3 : 0)
        if (d2 > far * far) {
          previous[i] = 3
          continue
        }
        // A small block is a few pixels sooner than a big one: its reaches shrink with its size
        // (#821), so a talus fan of metre-wide wedges does not draw every one at its finest.
        // A solid stone keeps its finest level, its collider, within 12 m whatever its size.
        const size = Math.min(1, Math.max(SHORE_SMALL_REACH, s.radius / (s.kind ? SHORE_COBBLE_FULL_RADIUS : SHORE_FULL_RADIUS)))
        const first = s.kind ? SHORE_COBBLE_NEAR * size : s.erratic ? SHORE_BOULDER_NEAR : s.solid ? Math.max(12, near * size) : near * size
        const hold = last === 0 ? (s.kind ? 2 : s.erratic ? 4 : 3) : 0
        const lod = d2 < (first + s.radius + hold) ** 2 ? 0
          : s.kind || d2 < (mid * size + s.radius + (last === 1 ? 4 : 0)) ** 2 ? 1 : 2
        previous[i] = lod
        const { mesh, ground, water } = levels[lod]
        const at = mesh.count++
        const p = planes[i]
        mesh.setMatrixAt(at, poses[i].setPosition(x, s.y, z))
        ground.setXYZW(at, p.x, p.y, p.z, p.w - p.x * x - p.z * z)
        water.setX(at, s.waterY ?? 0)
      }
      for (const { mesh, water, ground } of levels) {
        mesh.visible = mesh.count > 0
        if (!mesh.visible) continue
        // A fan may have thousands of fragments globally, but only a short
        // prefix of each buffer was filled within reach of the camera.
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
        water.clearUpdateRanges()
        water.addUpdateRange(0, mesh.count)
        ground.clearUpdateRanges()
        ground.addUpdateRange(0, mesh.count * 4)
        mesh.instanceMatrix.needsUpdate = true
        water.needsUpdate = true
        ground.needsUpdate = true
      }
    }
  }

  clear(): void {
    for (const batch of this.batches.values()) for (const { mesh } of batch.levels) {
      this.group.remove(mesh)
      retire(mesh)
      deferTextureDispose(mesh.geometry)
    }
    this.batches.clear()
    this.stats = { boulders: 0, cobbles: 0, solid: 0 }
    this.lastCamX = NaN
  }

  dispose(): void {
    this.clear()
    deferTextureDispose(this.material)
    this.group.parent?.remove(this.group)
  }
}
