/** Camera-relative batches shared by shoreline granite, erratics and cliff debris. */
import * as THREE from 'three/webgpu'
import { attribute } from 'three/tsl'
import { terrainSierraShoreNear, terrainSierraShoreStones } from '../../../shared/previewParams'
import { nearestImage } from '../../../shared/wrap'
import { retire } from '../../core/retire'
import { qualityBudget, resolvedQualityProfile } from '../../core/quality'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { applyCurve, markStaticCurveTree } from '../curve'
import { LOD_FADE_SHOWN, lodDitherKeep, lodFadeValue } from '../lod/lodFadeNode'
import { LodRing } from '../lod/lodRing'
import { lodLevelMesh, type LodLevelMesh, lodWholeShape, putLod, uploadLod } from '../lod/lodInstances'
import { lodEdge, LodField, LOD_REFERENCE_FOV, lodViewFactor, registerLodKind, solidMask } from '../lod/lodTransitions'
import { shadowLight } from '../lowSunShadow'
import { freezeMatrix } from '../staticMatrix'
import { ditherThreshold } from '../lod/ditherThreshold'
import { weatheredGranite, type GraniteForm } from './graniteBoulders/weathered'
import { graniteMaterial } from './graniteBoulders/surface'
import { WEATHERED_TINT } from './alpineCliffs/meadow'
import { terrainSnowHeight } from './alpineIce'
import { zoneTop } from './elevationZones'
import { zoneSnowLine, zoneSnowOn } from './elevationZonesShader'
import { drain, type SliceStep } from '../../core/sliced'
import { PLANT_SHADOW_LAYER } from './plantShadows'
import { alpineRevision } from './settings'
import { shadowSlide, slidSphereInView } from './shadowInView'
import type { HeightSampler } from './sampler'
import type { ShoreBoulder, ShoreForm } from './shoreBoulderLayout'

export const SHORE_BOULDER_NEAR = 60
export const SHORE_COBBLE_NEAR = 28
export const SHORE_COBBLE_FAR = 90
export const SHORE_DETAIL = { boulderFine: 3, boulderCoarse: 1, boulderFar: 0, cobbleFine: 1, cobbleCoarse: 0 } as const
export const shoreBoulderMid = (near: number) => 50 + 1.5 * near
/** The radius (m) of the stone every reach is stated for; a smaller one changes nearer and a bigger one further (#821, #1015). */
export const SHORE_FULL_RADIUS = 2.5, SHORE_COBBLE_FULL_RADIUS = 0.45
/** A small stone's shadow reaches at least this share of the full reach. */
const SHORE_SMALL_REACH = 0.35
/** A solid stone keeps its fine form, which is its collider, within this many metres of its edge at every level. */
const SOLID_NEAR = 12
/** Stones without the meadow's weathering carry it at nothing: then all of them wear one shader, not two of 66,000 characters (#1477). */
const unweathered = () => ({ amount: () => 0, tint: WEATHERED_TINT })

export function shoreShareNow(): number {
  const value = Number(terrainSierraShoreStones.value)
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1))
}

/** Metres within which a boulder uses its fine form, for the current level. */
export function shoreNearNow(): number {
  const value = Number(terrainSierraShoreNear.value)
  return Math.max(0, Math.min(200, Number.isFinite(value) ? value : SHORE_BOULDER_NEAR))
}

/** The boulders' levels (issue 1015), in metres for a radius of `SHORE_FULL_RADIUS`. */
export const BOULDER_LOD = registerLodKind({
  id: 'shore.boulder', levels: ['fine', 'coarse', 'far'], transition: 'dither', shadow: 'separate',
  reaches: () => {
    const near = Math.max(1, shoreNearNow())
    return [near, shoreBoulderMid(near)]
  },
})
/** The cobbles' and talus chips' levels, for a radius of `SHORE_COBBLE_FULL_RADIUS`. */
export const COBBLE_LOD = registerLodKind({
  id: 'shore.cobble', levels: ['fine', 'coarse'], transition: 'dither', shadow: 'none',
  reaches: () => [SHORE_COBBLE_NEAR * qualityBudget(resolvedQualityProfile()).detail],
})

/** `chips` turns the small stones into broken talus chips; shore and river cobbles stay rounded. */
export function buildShoreStoneGeometry(detail: number, kind: 0 | 1, form: GraniteForm = 0, chips = false): THREE.BufferGeometry {
  return weatheredGranite(kind === 1 ? 6 : form, detail, kind === 1 ? (chips ? 'chip' : true) : false)
}

export const createShoreBoulderMaterial = () => graniteMaterial()

/** `floor`: the height of level ground under a stone where the terrain grid does not have it, in a cave's mouth. */
export type GraniteInstance = Omit<ShoreBoulder, 'form'> & { form: GraniteForm; erratic?: boolean; floor?: number }
interface Level extends LodLevelMesh {
  /**
   * What a stone carries besides its pose (`aStoneSite`): x and z of the ground's normal under it, the ground plane's
   * distance, and its lake's level. One attribute for all of it: with `lodFade` and, at Cinematic and Ultra, the pose a
   * frame ago, two came to nine vertex buffers, and WebGPU draws nothing from more than eight: Alpine's small stones were
   * gone there. three also lets meshes share a shader only up to eight, counting attributes, so interleaving is no way
   * round.
   */
  site: THREE.InstancedBufferAttribute
}

interface Batch {
  list: GraniteInstance[]
  poses: THREE.Matrix4[]
  planes: THREE.Vector4[]
  levels: Level[]
  outer: Level[]
  field: LodField
  /** Throws the boulders' shadows, whatever level is drawn. Cobbles throw none. */
  caster: LodLevelMesh | null
  /** How far the fine form reaches from a stone's own origin, for a scale of one. */
  bound: number
}

/** Drawn by the sun's shadow cameras only. A shadow dissolves at the end of its own reach, stone by stone. */
function casterMaterial(): THREE.MeshBasicNodeMaterial {
  const material = new THREE.MeshBasicNodeMaterial()
  material.name = 'Granite shadow'
  material.maskShadowNode = ditherThreshold().lessThan(attribute<'float'>('lodFade', 'float'))
  applyCurve(material)
  return material
}

/** Whether the level being drawn is the one a stone is leaving: at rest, and while it changes. */
const ONE = [false] as const, BOTH = [false, true] as const

export class ShoreBoulders {
  readonly group = new THREE.Group()
  private snowHeight = 1e6
  private summit = 0
  private readonly material: ReturnType<typeof graniteMaterial>
  private readonly batches = new Map<number, Batch>()
  private readonly shadowMaterial = casterMaterial()
  /** Whether stones hand over through a screen mask; the material is built once, so this is settled with it. */
  private readonly masked = solidMask(resolvedQualityProfile() === 'mobile')
  private size = 0
  private far = 260
  /** Seconds since the stones last chose their levels, and what they were chosen for. */
  private elapsed = 0
  private dirty = true
  private fading = 0
  private lastShare = NaN
  private lastNear = NaN
  private readonly lastView = new THREE.Matrix4()
  private readonly lastLight = new THREE.Vector3()
  private readonly view = new THREE.Matrix4()
  private readonly frustum = new THREE.Frustum()
  private readonly sphere = new THREE.Sphere()
  private readonly slide = new THREE.Vector3()
  private readonly matrix = new THREE.Matrix4()
  private readonly ring = new LodRing()
  private readonly edgeMaterial: () => THREE.Material
  stats = { boulders: 0, cobbles: 0, solid: 0 }

  /** `chips`: draw the small stones as broken talus chips rather than rounded cobbles (#821). */
  constructor(parent: THREE.Object3D, private readonly chips = false,
    weathering: { amount: () => number; tint: readonly [number, number, number] } = unweathered()) {
    const create = () => graniteMaterial(true, () =>
      this.summit > 0 && zoneSnowOn.value > 0.5 ? this.summit * zoneSnowLine.value : this.snowHeight, weathering)
    this.material = create()
    this.edgeMaterial = () => {
      const material = create()
      material.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
      return material
    }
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
    this.dirty = true
  }

  rebuild(stones: readonly GraniteInstance[], size: number, sampler?: HeightSampler): void {
    drain(this.rebuildSteps(stones, size, sampler))
  }

  *rebuildSteps(stones: readonly GraniteInstance[], size: number, sampler?: HeightSampler): Generator<SliceStep, void> {
    // The shore, scree and talus can each lose and regain whole groups on
    // undo. Keep their shape, shadow and fade buffers together.
    const counts = new Map<number, number>()
    for (const s of stones) {
      const key = s.kind === 1 ? 8 : s.form
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const fits = [...counts].every(([key, n]) => (this.batches.get(key)?.levels[0]?.mesh.instanceMatrix.count ?? 0) >= n)
    this.clear(fits && size === this.size)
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
        batch = { list: [], poses: [], planes: [], levels: [], outer: [], field: new LodField(BOULDER_LOD, 0), caster: null, bound: 0 }
        this.batches.set(key, batch)
      }
      batch.list.push(s)
      q.setFromEuler(e.set(s.pitch, s.yaw, s.roll, 'YXZ'))
      batch.poses.push(new THREE.Matrix4().compose(v.set(s.x, s.y, s.z), q, sc.set(s.sx, s.sy, s.sz)))
      const y = s.floor ?? (sampler ? sampler.heightAndNormalAt(s.x, s.z, v) : s.y)
      if (!sampler || s.floor !== undefined) v.set(0, 1, 0)
      batch.planes.push(new THREE.Vector4(v.x, v.y, v.z, -v.y * y))
      if (s.kind === 0) this.stats.boulders++
      else this.stats.cobbles++
      if (s.solid) this.stats.solid++
    }

    for (const batch of this.batches.values()) {
      const { list, levels } = batch
      if (!list.length) continue
      const { form, kind } = list[0]
      batch.field = new LodField(kind === 1 ? COBBLE_LOD : BOULDER_LOD, list.length)
      if (levels.length) continue
      const count = Math.ceil(list.length * 1.1) + 8
      for (const detail of kind === 1 ? [1, 0] : [3, 1, 0]) {
        const geo = buildShoreStoneGeometry(detail, kind, form, this.chips)
        const site = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4)
        geo.setAttribute('aStoneSite', site)
        const level = lodLevelMesh(geo, this.material, count, 'granite-' + (kind ? 'cobble' : form) + '-' + detail, { tinted: false, masked: false })
        freezeMatrix(level.mesh)
        this.group.add(level.mesh)
        levels.push({ ...level, site })
        const mesh = this.ring.copy(level.mesh, this.edgeMaterial)
        freezeMatrix(mesh)
        const own = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4)
        mesh.geometry.setAttribute('aStoneSite', own)
        const fade = mesh.geometry.getAttribute('lodFade') as THREE.InstancedBufferAttribute
        batch.outer.push({ mesh, cost: level.cost, site: own, fade })
        yield
      }
      const { position } = levels[0].mesh.geometry.attributes
      for (let i = 0; i < position.count; i++) batch.bound = Math.max(batch.bound, Math.hypot(position.getX(i), position.getY(i), position.getZ(i)))
      if (kind === 1) continue
      // The coarse form casts: it lies just inside the fine one, and costs a third of it.
      const shape = lodWholeShape(levels[1].mesh.geometry, count)
      const mesh = new THREE.InstancedMesh(shape, this.shadowMaterial, count)
      mesh.name = 'granite-' + form + '-shadow'
      mesh.layers.set(PLANT_SHADOW_LAYER)
      mesh.castShadow = true
      mesh.frustumCulled = mesh.visible = false
      mesh.count = 0
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      freezeMatrix(mesh)
      this.group.add(mesh)
      batch.caster = { mesh, cost: shape.index!.count / 3, fade: shape.getAttribute('lodFade') as THREE.InstancedBufferAttribute }
    }
    markStaticCurveTree(this.group)
  }

  *precompileMeshes(): Iterable<THREE.InstancedMesh> {
    for (const { levels, caster } of this.batches.values()) {
      for (const level of levels) yield level.mesh
      if (caster) yield caster.mesh
    }
  }

  /**
   * Before a covered draw: give every level and every shadow caster with no stone in reach one stone
   * to draw (#1045). A mesh with no instances is not drawn, so the cover builds only what the stones
   * in reach need, and the rest would first be built in view. The next update() puts back what is
   * really in reach.
   */
  prepareCovered(): void {
    for (const { list, levels, poses, planes, caster } of this.batches.values()) {
      if (!list.length) continue
      const p = planes[0], s = list[0]
      const pose = this.matrix.copy(poses[0]).setPosition(s.x, s.y, s.z)
      for (const level of levels) {
        if (level.mesh.count > 0) continue
        level.site.setXYZW(0, p.x, p.z, p.w - p.x * s.x - p.z * s.z, s.waterY ?? 0)
        putLod(level, pose, null, LOD_FADE_SHOWN)
        this.upload(level)
      }
      if (caster && !caster.mesh.count) {
        putLod(caster, pose, null, LOD_FADE_SHOWN)
        uploadLod(caster)
      }
    }
    this.dirty = true
  }

  /** Send the slots in use: a fan may have thousands of stones, but only a short prefix of each buffer is in reach. */
  private upload(level: Level): void {
    if (!uploadLod(level)) return
    level.site.clearUpdateRanges()
    level.site.addUpdateRange(0, level.mesh.count * 4)
    level.site.needsUpdate = true
  }

  /** Each frame: choose again when the camera, the light or a setting moved, or while a stone changes level. */
  follow(dt: number, camera: THREE.Camera): void {
    this.elapsed += Math.max(0, dt)
    camera.updateMatrixWorld()
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    if (!this.ring.start(this.group) && !this.dirty && !this.fading && shoreShareNow() === this.lastShare && shoreNearNow() === this.lastNear
      && this.view.equals(this.lastView) && this.lastLight.distanceToSquared(shadowLight) < 1e-5) {
      this.elapsed = 0
      return
    }
    this.lastView.copy(this.view)
    this.frustum.setFromProjectionMatrix(this.view, camera.coordinateSystem, camera.reversedDepth)
    this.update(camera.position, this.elapsed, (camera as THREE.PerspectiveCamera).fov, this.frustum)
    this.elapsed = 0
  }

  /** Choose every stone's level and shadow for an eye. Without a view every stone in reach is drawn. */
  update(eye: { x: number; y: number; z: number }, dt = 0, fov = LOD_REFERENCE_FOV, frustum?: THREE.Frustum): void {
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    this.ring.start(this.group)
    const share = this.lastShare = shoreShareNow(), near = this.lastNear = shoreNearNow()
    const { matrix, sphere, slide } = this, zoom = lodViewFactor(fov), own = [0, 0]
    this.lastLight.copy(shadowLight)
    this.dirty = false
    this.fading = 0
    for (const { list, levels, outer, poses, planes, field, caster, bound } of this.batches.values()) {
      if (!list.length) continue
      const cobbles = list[0].kind === 1, reaches = field.kind.reaches()
      for (const l of levels) l.mesh.count = 0
      if (this.ring.ready) for (const l of outer) l.mesh.count = 0
      if (caster) caster.mesh.count = 0
      field.begin()
      for (let i = 0; i < list.length; i++) {
        const s = list[i]
        if (s.rank > share) continue
        const x = nearestImage(s.x, eye.x, this.size), z = nearestImage(s.z, eye.z, this.size)
        const distance = Math.hypot(x - eye.x, s.y - eye.y, z - eye.z), edge = Math.max(0, distance - s.radius)
        const left = lodEdge(edge, cobbles ? SHORE_COBBLE_FAR : this.far, i)
        if (left <= 0) continue
        sphere.center.set(x, s.y, z)
        sphere.radius = bound * Math.max(s.sx, s.sy, s.sz)
        matrix.copy(poses[i]).setPosition(x, s.y, z)
        const size = s.radius / (cobbles ? SHORE_COBBLE_FULL_RADIUS : SHORE_FULL_RADIUS)
        if (caster) {
          const reach = s.erratic ? SHORE_BOULDER_NEAR : Math.max(s.solid ? SOLID_NEAR : 0, near * Math.min(1, Math.max(SHORE_SMALL_REACH, size)))
          const dark = Math.min(1, (reach - edge) / (reach * 0.25))
          if (dark > 0 && (!frustum || slidSphereInView(frustum, sphere, shadowSlide(shadowLight, sphere.radius, reach, slide)))) putLod(caster, matrix, null, dark)
        }
        if (frustum && !frustum.intersectsSphere(sphere)) continue
        own[0] = s.solid ? Math.max(reaches[0], SOLID_NEAR * zoom / size) : reaches[0]
        own[1] = Math.max(own[0] * 1.2, reaches[1])
        const level = field.step(i, edge * zoom / size, dt, cobbles ? reaches : own), mix = field.mix[i], p = planes[i]
        const changing = this.ring.ready && this.masked && mix < 1
        const batch = changing || (this.ring.ready && left < 1) ? outer : levels
        for (const leaving of changing ? BOTH : ONE) {
          const to = batch[leaving ? field.from[i] : level], at = to.mesh.count
          to.site.setXYZW(at, p.x, p.z, p.w - p.x * x - p.z * z, s.waterY ?? 0)
          putLod(to, matrix, null, changing ? lodFadeValue(mix, leaving, left) : left)
        }
      }
      this.fading += field.fading
      for (const level of levels) this.upload(level)
      if (this.ring.ready) for (const level of outer) this.upload(level)
      if (caster) uploadLod(caster)
    }
  }

  clear(keepMeshes = false): void {
    this.stats = { boulders: 0, cobbles: 0, solid: 0 }
    this.dirty = true
    if (keepMeshes) {
      this.ring.hide()
      for (const batch of this.batches.values()) {
        batch.list.length = batch.poses.length = batch.planes.length = 0
      }
      for (const mesh of this.precompileMeshes()) {
        mesh.visible = false
        mesh.count = 0
      }
      return
    }
    this.ring.clear()
    for (const mesh of this.precompileMeshes()) {
      this.group.remove(mesh)
      retire(mesh)
      deferTextureDispose(mesh.geometry)
    }
    this.batches.clear()
  }

  dispose(): void {
    this.clear()
    deferTextureDispose(this.material)
    deferTextureDispose(this.shadowMaterial)
    this.group.parent?.remove(this.group)
  }
}
