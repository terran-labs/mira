import { timberSite, timberOf, growTimber } from '../timber'
import * as T from 'three/webgpu'
import { attribute, positionGeometry, smoothstep } from 'three/tsl'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { retire } from '../../../core/retire'
import { nearestImage } from '../../../../shared/wrap'
import type { RAPIER } from '../../../core/physics'
import { qualityBudget, qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { applyCurve, curveDrop } from '../../curve'
import { LOD_FADE_SHOWN, lodDitherKeep, lodFadeValue } from '../../lod/lodFadeNode'
import { lodLevelMesh, lodWholeShape, putLod, uploadLod, type LodLevelMesh } from '../../lod/lodInstances'
import { fireFarDots, lodEdge, LodField, lodHysteresis, lodViewFactor, registerLodKind } from '../../lod/lodTransitions'
import { seaLevel } from '../../seaLevel'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SolidTrunkSite,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import { clearLandChainPatch, landChainPatch, landChainPosition, showStemBend, stationaryHistory } from '../chainSlots'
import { impostorGeometry } from '../conifers/coniferImpostor'
import { bakeFireImpostors, FIRE_FERN_LEAF_OPEN, fireImpostorMaterial } from './fireImpostor'
import type { BankSources } from '../lavaBanks'
import type { HeightSampler } from '../sampler'
import { rootInGround, usePlantIrradiance } from '../vegBlend'
import { firePlantAboveSea, fireSites } from './layout'
import { grow, growFernCrown, growFernSpirals, seatFireTree, species, type Level } from './plants'
import { atlas, bakedLights, FIRE_FLORA_NIGHT_BOUNCE, fireSurface } from './surface'

const levels = ['hero', 'mid', 'far'] as const
/**
 * The Fire plants' levels (issue 1015): each plant's own distance for its own size, one with an
 * araucaria's reach (`TREE`, metres) being 1. The last level is an impostor for the three tall kinds
 * and a light mesh for the rosette, which ends at a reach of its own. Before, near and middle shapes
 * were dealt out nearest first from a count, so a tree changed because of what else was in view.
 */
const TREE = 6.3
const view = { detail: 1, small: false }

export function fireFloraReachesFor(small: boolean, detail: number): readonly [number, number] {
  return [(small ? 1.5 : 45) * detail, (small ? 17 : 105) * detail]
}

/**
 * Screen-scaled metric reach of the tree fern's 3D far fiddlehead spiral topper (#2103).
 * Always well beyond the mid-to-far impostor switch so spirals stay sharp and bright through
 * the hand-off on both phone and desktop, then dither out smoothly once sub-pixel.
 */
export function fireFernSpiralReach(small: boolean, detail: number): number {
  return (small ? 90 : 210) * detail
}

/**
 * Combine the far LOD cross-fade share (`lodFadeValue`) with the spiral topper's outer reach fade.
 * Returns `0` when the topper has completely faded out past `reach`.
 */
export function fireFernSpiralShare(metric: number, reach: number, index: number, farShare: number): number {
  const edge = lodEdge(metric, reach, index)
  if (edge <= 0) return 0
  if (farShare < 0) {
    const leaving = Math.max(0, 2 + farShare)
    return leaving <= 0 ? 0 : -1 - (1 - leaving * edge)
  }
  return farShare * edge
}

export function fireFloraCutoffs(small: boolean, far: number) {
  return {
    far,
    rosettes: small ? 40 : 155,
    cycadMax: small ? 50 : far,
    cycadThin: small ? 26 : far,
  }
}

export function fireFloraMaxDistance(
  kind: ReturnType<typeof fireSites>[number]['kind'],
  index: number,
  small: boolean,
  cutoffs: ReturnType<typeof fireFloraCutoffs>,
): number {
  if (kind === 'rosette') return cutoffs.rosettes
  if (small && kind === 'cycad') return (index & 1) === 1 ? cutoffs.cycadThin : cutoffs.cycadMax
  return cutoffs.far
}

export function fireFloraEdgeShare(
  kind: ReturnType<typeof fireSites>[number]['kind'],
  index: number,
  distance: number,
  small: boolean,
  cutoffs: ReturnType<typeof fireFloraCutoffs>,
): number {
  if (kind === 'rosette') return lodEdge(distance, cutoffs.rosettes)
  if (small && kind === 'cycad') return lodEdge(distance, (index & 1) === 1 ? cutoffs.cycadThin : cutoffs.cycadMax)
  return LOD_FADE_SHOWN
}

export const FIRE_LOD = registerLodKind({
  id: 'fire.flora', levels, transition: 'dither', shadow: 'none',
  reaches: () => fireFloraReachesFor(view.small, view.detail),
})

export interface FireFloraRecord {
  p: ReturnType<typeof fireSites>[number]
  tilt: T.Quaternion
  motion?: { vx: number; vz: number }
}

interface FireFloraEntry extends FireFloraRecord {
  index: number
  variant: number
  size: number
  x: number
  z: number
  d: number
}

/** Build shared solid-trunk and spring-plant physics registrations for Fire flora (#710, #802, #1247). */
export function buildFireFloraPhysics(
  records: readonly FireFloraRecord[],
  midGeometries: readonly [T.BufferGeometry, T.BufferGeometry, T.BufferGeometry, T.BufferGeometry],
  world: RAPIER.World | undefined,
  size: number,
  onTiltDirty?: () => void,
  getSea: () => number = seaLevel,
): AstraFloraPhysics {
  const physics = new AstraFloraPhysics(world, size, onTiltDirty)
  const trunks: SolidTrunkSite[] = []
  const springs: SpringPlantSite[] = []
  const fernShape = cachedAstraChainShape('fire:fern', midGeometries[1])
  const cycadShape = cachedAstraChainShape('fire:cycad', midGeometries[2])
  const rosetteShape = cachedAstraChainShape('fire:rosette', midGeometries[3])
  for (const entry of records) {
    const p = entry.p
    const baseY = p.y - 0.08 * p.scale
    const visible = () => firePlantAboveSea(p.y, getSea())
    if (p.kind === 'araucaria') {
      trunks.push({ ...timberSite({ ...p, y: baseY }, timberOf(grow, p.kind), p.scale), visible })
    } else if (p.kind === 'fern' || p.kind === 'cycad') {
      springs.push({
        wood: timberOf(grow, p.kind),
        bow: true,
        motion: lean => { entry.motion = lean },
        x: p.x,
        y: baseY,
        z: p.z,
        yaw: p.yaw,
        girth: p.scale,
        scale: p.scale,
        radius: (p.kind === 'fern' ? 3.4 : 2.2) * p.scale,
        shape: p.kind === 'fern' ? fernShape : cycadShape,
        visible,
        tilt: entry.tilt,
      })
    } else {
      springs.push({
        x: p.x,
        y: baseY,
        z: p.z,
        yaw: p.yaw,
        girth: p.scale,
        scale: p.scale,
        radius: 1.5 * p.scale,
        shape: rosetteShape,
        soft: true,
        softBend: 0.75,
        visible,
        tilt: entry.tilt,
      })
    }
  }
  physics.setSites(size, trunks, springs, getSea)
  return physics
}

/**
 * What Fire flora draws with, apart from where the plants stand: the leaf atlas, the surface and
 * impostor materials, the plant shapes and the baked impostor views. None of it depends on the
 * ground, so it outlives a rebuild of the plants. Reshaping the land in build mode rebuilds them
 * on every stroke, and a new material each time was a pipeline built in view (#542, #408).
 *
 * One kit is kept per renderer, device class and terrain (the terrain owns the sun vector). When
 * its last user is disposed it waits a short while for the rebuild that usually follows, then
 * frees its GPU memory.
 */
interface FireKit {
  readonly renderer: T.WebGPURenderer
  readonly mobile: boolean
  readonly sun: T.Vector3
  readonly map: T.Texture
  readonly surface: ReturnType<typeof fireSurface>
  /** Plant shapes by species, then level of detail. */
  readonly geometries: T.BufferGeometry[][]
  /** Standalone 3D fiddlehead spirals for distant tree ferns (#2103). */
  readonly fernSpiralGeometry: T.BufferGeometry
  /** How far each kind's nearest shape reaches, measured before its roots went into the soil. */
  readonly crowns: readonly T.Sphere[]
  /** Each kind's meshes while no plants stand in them. A stroke's plants take the last ones' (`takeLevels`). */
  readonly spare: (LodLevelMesh[] | undefined)[]
  /** Reusable far fern spiral mesh between rebuilds. */
  spareFernSpirals: LodLevelMesh | undefined
  readonly baked: ReturnType<typeof bakeFireImpostors>
  /** The size its views were baked at (`fireFarDots`). */
  readonly dots: number
  readonly uniforms: { near: { value: number }; band: { value: number }; worldSize: { value: number }; far: { value: number } }
  readonly farMaterial: T.MeshStandardNodeMaterial
  users: number
  release: ReturnType<typeof setTimeout> | null
}

/** How long an unused kit waits for the plants to be rebuilt before it is freed, ms. */
const KIT_GRACE_MS = 20_000
let currentKit: FireKit | null = null

function disposeKit(kit: FireKit): void {
  if (kit.release !== null) clearTimeout(kit.release)
  kit.release = null
  if (currentKit === kit) currentKit = null
  kit.farMaterial.dispose()
  kit.baked.dispose()
  kit.surface.material.dispose()
  for (const levels of kit.spare) freeLevels(levels)
  if (kit.spareFernSpirals) freeLevels([kit.spareFernSpirals])
  for (const levels of kit.geometries) for (const geometry of levels) geometry.dispose()
  kit.fernSpiralGeometry.dispose()
  deferTextureDispose(kit.map)
}

function claimKit(renderer: T.WebGPURenderer, mobile: boolean, sun: T.Vector3, size: number): FireKit {
  let kit = currentKit
  const dots = fireFarDots.value
  if (kit && (kit.renderer !== renderer || kit.mobile !== mobile || kit.sun !== sun || kit.dots !== dots)) {
    // A different world or device class: the old kit goes once nothing draws with it.
    if (kit.users === 0) disposeKit(kit)
    currentKit = kit = null
  }
  if (!kit) {
    const prepare = (material: T.MeshStandardNodeMaterial, batch?: 'instance') => {
      if (mobile) material.userData.leanFog = 'fx'
      usePlantIrradiance(material)
      Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
      applyCurve(material, batch)
    }
    const map = atlas(802, mobile)
    const surface = fireSurface(map, mobile, sun)
    // Fronds droop below the crown. Use reach so each leaflet trails with its stalk.
    surface.material.positionNode = landChainPosition(smoothstep(2, 4.5, positionGeometry.xz.length()))
    rootInGround(surface.material, { layers: { fire: true }, wood: surface.wood })
    prepare(surface.material, 'instance')
    const crowns: T.Sphere[] = []
    const geometries = species.map((kind) => {
      const levels: Level[] = kind === 'rosette' ? [0, 1, 2] : [0, 1]
      return levels.map((lod) => {
        const geometry = lod === 0 ? growTimber(grow, kind) : grow(kind, lod, 802)
        // Buried tips must not promote a tree to a closer level or pull it into view.
        if (lod === 0) crowns.push(geometry.boundingSphere!.clone())
        if (kind === 'araucaria' || kind === 'fern') seatFireTree(geometry)
        return geometry
      })
    })
    const fernSpiralGeometry = growFernSpirals(1)
    const fernBake = growFernCrown(802)
    seatFireTree(fernBake)
    const baked = bakeFireImpostors(renderer, [geometries[0][0], fernBake, geometries[2][0]], map, dots, bakedLights(map))
    fernBake.dispose()
    baked.variants[1].open = FIRE_FERN_LEAF_OPEN
    // Classify each root once on the CPU: a tree is a mesh, an impostor, or both while one hands
    // over to the other, and then each pixel belongs to one of the two. Keep a single night floor
    // fill inside `holdPlantAtNight` matching near meshes (0.55 warm ground bounce, 0.8 leaf fill,
    // #1015 + #1317) rather than stacking an unconditional emissive floor on top.
    const uniforms = { near: { value: 0 }, band: { value: 1 }, worldSize: { value: size }, far: { value: 0 } }
    const farMaterial = fireImpostorMaterial(
      baked,
      uniforms,
      mobile ? 2 : 3,
      lodDitherKeep(attribute<'float'>('lodFade', 'float')),
      surface.flatLight,
      { bounce: FIRE_FLORA_NIGHT_BOUNCE, leafFill: 0.8 },
    )
    prepare(farMaterial)
    currentKit = kit = {
      renderer, mobile, sun, map, surface, geometries, fernSpiralGeometry, crowns, spare: [],
      spareFernSpirals: undefined, baked, dots, uniforms, farMaterial, users: 0, release: null,
    }
  }
  if (kit.release !== null) { clearTimeout(kit.release); kit.release = null }
  kit.uniforms.worldSize.value = size
  kit.uniforms.far.value = 0
  kit.users++
  return kit
}

function releaseKit(kit: FireKit): void {
  kit.users = Math.max(0, kit.users - 1)
  if (kit.users > 0) return
  if (currentKit !== kit) { disposeKit(kit); return }
  kit.release = setTimeout(() => { kit.release = null; if (kit.users === 0) disposeKit(kit) }, KIT_GRACE_MS)
  ;(kit.release as { unref?: () => void }).unref?.()
}

function freeLevels(levels: readonly LodLevelMesh[] | undefined): void {
  for (const { mesh } of levels ?? []) {
    mesh.removeFromParent()
    // Freed only once its replacement has drawn: disposed here, the shader would go with it and be built again in play.
    retire(mesh)
    mesh.geometry.dispose()
  }
}

/**
 * One kind's meshes with room for `count` plants: reuse the last planting's meshes when they fit.
 * Leave spare slots so a brush stroke rarely needs to replace a batch in view (#542).
 */
function takeLevels(kit: FireKit, i: number, count: number): LodLevelMesh[] {
  const had = kit.spare[i]
  kit.spare[i] = undefined
  if (had && had[0].mesh.instanceMatrix.count >= count) return had
  freeLevels(had)
  const kind = species[i]
  return kit.geometries[i].map((shape, lod) => {
    // The kit's own shape carries no hand-overs: two sets of plants can draw it at once.
    const level = lodLevelMesh(lodWholeShape(shape, 1), kit.surface.material, Math.ceil(count * 1.2), 'Fire ' + kind + ' ' + levels[lod], { tinted: false })
    if (kind === 'fern' || kind === 'cycad') level.mesh.userData.chainPatch = landChainPatch()
    return level
  })
}

/** Plants are gone: their meshes wait for the next ones. */
function leaveLevels(kit: FireKit, i: number, left: LodLevelMesh[]): void {
  for (const { mesh } of left) {
    mesh.removeFromParent()
    mesh.visible = false
    mesh.count = 0
  }
  freeLevels(kit.spare[i])
  kit.spare[i] = left
}

function takeFernSpirals(kit: FireKit, count: number): LodLevelMesh {
  const had = kit.spareFernSpirals
  kit.spareFernSpirals = undefined
  if (had && had.mesh.instanceMatrix.count >= count) return had
  if (had) freeLevels([had])
  return lodLevelMesh(lodWholeShape(kit.fernSpiralGeometry, 1), kit.surface.material, Math.ceil(count * 1.2), 'Fire fern spirals', { tinted: false })
}

function leaveFernSpirals(kit: FireKit, left: LodLevelMesh): void {
  left.mesh.removeFromParent()
  left.mesh.visible = false
  left.mesh.count = 0
  if (kit.spareFernSpirals) freeLevels([kit.spareFernSpirals])
  kit.spareFernSpirals = left
}

export function createFireFlora(
  scene: T.Scene,
  renderer: T.WebGPURenderer,
  sampler: HeightSampler,
  liquid: (x: number, z: number) => number,
  banks: BankSources,
  sun: T.Vector3,
  world?: RAPIER.World,
  grottos?: readonly import('../Grottos').GrottoSite[],
) {
  const sites = fireSites(sampler, liquid, banks, undefined, { grottos })
  if (!sites.length) return null
  const size = sampler.data.size
  const mobile = resolvedQualityProfile() === 'mobile'
  // Materials, shapes and impostor views are kept across rebuilds of the plants (FireKit above).
  const kit = claimKit(renderer, mobile, sun, size)
  const surface = kit.surface
  const tiers = species.map((kind, i) => {
    const level = takeLevels(kit, i, Math.max(1, sites.filter((p) => p.kind === kind).length))
    for (const { mesh } of level) scene.add(mesh)
    return level
  })
  const fernSpirals = takeFernSpirals(kit, Math.max(1, sites.filter((p) => p.kind === 'fern').length))
  scene.add(fernSpirals.mesh)
  const farGeometry = impostorGeometry(sites.length)
  const trees = farGeometry.getAttribute('tree') as T.InstancedBufferAttribute
  const forms = farGeometry.getAttribute('form') as T.InstancedBufferAttribute
  const shares = new T.InstancedBufferAttribute(new Float32Array(sites.length).fill(LOD_FADE_SHOWN), 1)
  farGeometry.setAttribute('lodFade', shares)
  trees.setUsage(T.StreamDrawUsage)
  forms.setUsage(T.StreamDrawUsage)
  shares.setUsage(T.StreamDrawUsage)
  const far = kit.uniforms.far
  const farMaterial = kit.farMaterial
  const impostors = new T.Mesh(farGeometry, farMaterial)
  impostors.name = 'Fire canopy impostors'
  impostors.frustumCulled = false
  impostors.receiveShadow = true
  scene.add(impostors)
  const matrix = new T.Matrix4()
  const root = new T.Vector3()
  const neck = {
    fern: cachedAstraChainShape('fire:fern', tiers[1][1].mesh.geometry).neck,
    cycad: cachedAstraChainShape('fire:cycad', tiers[2][1].mesh.geometry).neck,
  }
  function clearStemBends() {
    for (const tier of tiers) for (const { mesh } of tier) {
      if (mesh.userData.chainPatch !== undefined) clearLandChainPatch(mesh.userData.chainPatch)
    }
  }
  const records: FireFloraEntry[] = sites.map((p, index) => ({
    p,
    index,
    variant: species.indexOf(p.kind),
    size: (kit.crowns[species.indexOf(p.kind)].radius * p.scale) / TREE,
    x: p.x,
    z: p.z,
    d: 0,
    tilt: new T.Quaternion(),
  }))
  const field = new LodField(FIRE_LOD, records.length)
  const largest = records.reduce((most, entry) => (entry.p.kind === 'rosette' ? most : Math.max(most, entry.size)), 0)
  let tiltDirty = false
  let currentSea = seaLevel()
  const physics = buildFireFloraPhysics(
    records,
    [tiers[0][1].mesh.geometry, tiers[1][1].mesh.geometry, tiers[2][1].mesh.geometry, tiers[3][1].mesh.geometry],
    world,
    size,
    () => {
      tiltDirty = true
    },
    () => currentSea,
  )
  const CELL = 32
  const cellsPerSide = Math.max(1, Math.round(size / CELL))
  const half = size * 0.5
  const cellKey = (cx: number, cz: number) =>
    (((cz % cellsPerSide) + cellsPerSide) % cellsPerSide) * cellsPerSide +
    (((cx % cellsPerSide) + cellsPerSide) % cellsPerSide)
  const cells = new Map<number, typeof records>()
  for (const entry of records) {
    const key = cellKey(Math.floor((entry.p.x + half) / CELL), Math.floor((entry.p.z + half) / CELL))
    let bucket = cells.get(key)
    if (!bucket) cells.set(key, (bucket = []))
    bucket.push(entry)
  }
  const nearby: typeof records = []
  const distant: typeof records = []
  const batches = [...tiers.flat(), fernSpirals]
  const previous = new Int32Array(sites.length).fill(-1)
  const frustum = new T.Frustum(),
    bounds = new T.Sphere()
  const lastRotation = new T.Quaternion(),
    lastProjection = new T.Matrix4()
  const stats = { hero: 0, mid: 0, far: 0, draws: 0, triangles: 0 }
  let warmMesh: T.InstancedMesh | null = null
  let warmImpostor: T.Mesh | null = null
  let warmImpostorGeo: T.InstancedBufferGeometry | null = null
  const warmPos = new T.Vector3(),
    warmQuat = new T.Quaternion(),
    warmScale = new T.Vector3(0.001, 0.001, 0.001)
  let lastX = Infinity,
    lastY = Infinity,
    lastZ = Infinity,
    lastSmall = false,
    lastSea = NaN,
    elapsed = 0
  return {
    sites,
    stats,
    surface,
    /** Each plant's level and hand-over, in the order of `sites`. */
    field,
    get floraSprings() {
      return physics.floraSprings
    },
    get solidTrunkCount() {
      return physics.solidTrunkCount
    },
    get springPlantCount() {
      return physics.springPlantCount
    },
    colliderCount() {
      return physics.activeTrunkColliderCount
    },
    syncColliders(px: number, pz: number, sea = currentSea) {
      currentSea = sea
      physics.syncColliders(px, pz)
    },
    stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], sea = currentSea) {
      currentSea = sea
      physics.stepSprings(body, dt, extraBodies)
    },
    *precompileMeshes(camera: T.Camera): Iterable<T.Mesh> {
      if (!warmMesh) {
        warmMesh = new T.InstancedMesh(tiers[0][1].mesh.geometry, surface.material, 1)
        warmMesh.name = 'Fire flora warm-up'
        warmMesh.visible = false
        warmMesh.frustumCulled = false
        warmMesh.receiveShadow = true
        warmMesh.instanceMatrix.setUsage(T.StreamDrawUsage)
        scene.add(warmMesh)
      }
      if (!warmImpostor) {
        warmImpostorGeo = impostorGeometry(1)
        warmImpostorGeo.instanceCount = 1
        const wTrees = warmImpostorGeo.getAttribute('tree') as T.InstancedBufferAttribute
        const wForms = warmImpostorGeo.getAttribute('form') as T.InstancedBufferAttribute
        wTrees.setUsage(T.StreamDrawUsage)
        wForms.setUsage(T.StreamDrawUsage)
        wForms.setXYZW(0, 0.001, 0.001, 0, 1)
        wForms.needsUpdate = true
        warmImpostorGeo.setAttribute('lodFade', new T.InstancedBufferAttribute(new Float32Array([LOD_FADE_SHOWN]), 1))
        warmImpostor = new T.Mesh(warmImpostorGeo, farMaterial)
        warmImpostor.name = 'Fire impostors warm-up'
        warmImpostor.visible = false
        warmImpostor.frustumCulled = false
        warmImpostor.receiveShadow = true
        scene.add(warmImpostor)
      }
      camera.getWorldDirection(warmPos).multiplyScalar(4).add(camera.position)
      warmMesh.setMatrixAt(0, matrix.compose(warmPos, warmQuat.identity(), warmScale))
      warmMesh.instanceMatrix.needsUpdate = true
      const wTrees = warmImpostorGeo!.getAttribute('tree') as T.InstancedBufferAttribute
      wTrees.setXYZW(0, warmPos.x, warmPos.y, warmPos.z, 0)
      wTrees.needsUpdate = true
      yield warmMesh
      yield warmImpostor
    },
    update(dt: number, camera: T.PerspectiveCamera, sea: number) {
      currentSea = sea
      const eye = camera.position
      if (dt > 0) {
        surface.clock.value += dt
        surface.dusk.value = 1 - T.MathUtils.smoothstep(sun.y, -0.06, 0.24)
      }
      const small = mobile || qualityLevel.value <= 2
      elapsed += Math.max(0, Math.min(0.1, dt))
      if (
        !tiltDirty &&
        // A change of level runs on the clock, so it is drawn to its end with a still camera too.
        !field.fading &&
        small === lastSmall &&
        lastSea === sea &&
        Math.abs(lastRotation.dot(camera.quaternion)) > 0.99999 &&
        lastProjection.equals(camera.projectionMatrix) &&
        (eye.x - lastX) ** 2 + (eye.y - lastY) ** 2 + (eye.z - lastZ) ** 2 < 0.25
      ) {
        elapsed = 0
        return
      }
      tiltDirty = false
      clearStemBends()
      lastX = eye.x
      lastY = eye.y
      lastZ = eye.z
      lastSmall = small
      lastSea = sea
      lastRotation.copy(camera.quaternion)
      lastProjection.copy(camera.projectionMatrix)
      camera.updateMatrixWorld()
      frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
      far.value = small ? 420 : 900
      nearby.length = 0
      distant.length = 0
      view.small = small
      view.detail = qualityBudget(resolvedQualityProfile()).detail
      const reaches = FIRE_LOD.reaches(),
        zoom = lodViewFactor(camera.fov),
        spiralReach = fireFernSpiralReach(small, view.detail)
      // Every tree past this is an impostor. Add 10 m past 1.2x hysteresis so a tree receding at
      // 15 to 25 m/s always completes its 0.4 s LodField crossfade inside `nearby` (#1700).
      const cutoffs = fireFloraCutoffs(small, far.value)
      const meshes = (1.2 * (1 + lodHysteresis.value) * reaches[1] * largest + 10) / zoom
      const nearLimitSq = Math.max(cutoffs.rosettes, meshes) ** 2
      const visit = (list: typeof records) => {
        for (let i = 0; i < list.length; i++) {
          const entry = list[i]
          const p = entry.p
          if (!firePlantAboveSea(p.y, sea)) continue
          entry.x = nearestImage(p.x, eye.x, size)
          entry.z = nearestImage(p.z, eye.z, size)
          const d2 = (entry.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (entry.z - eye.z) ** 2
          const maxD = fireFloraMaxDistance(p.kind, entry.index, small, cutoffs)
          if (d2 > maxD * maxD) continue
          entry.d = d2
          // Only sort candidates for a mesh. Keep the distant forest in stable
          // planting order so tiny camera movements do not reshuffle the batch.
          if (d2 > nearLimitSq) {
            distant.push(entry)
            continue
          }
          // Draw no trunk behind the driver.
          // Enclose both the upright and curved positions, including the crown.
          const crown = kit.crowns[entry.variant]
          const drop = Math.abs(curveDrop(entry.x, entry.z))
          bounds.center.set(entry.x, p.y + crown.center.y * p.scale - drop * 0.5, entry.z)
          bounds.radius = (crown.radius + Math.hypot(crown.center.x, crown.center.z)) * p.scale + drop * 0.5 + 1
          if (frustum.intersectsSphere(bounds)) nearby.push(entry)
        }
      }
      const span = Math.ceil((far.value + 16) / CELL)
      if (span * 2 + 1 >= cellsPerSide) {
        visit(records)
      } else {
        const cx = Math.floor((eye.x + half) / CELL)
        const cz = Math.floor((eye.z + half) / CELL)
        for (let gz = -span; gz <= span; gz++) {
          for (let gx = -span; gx <= span; gx++) {
            const bucket = cells.get(cellKey(cx + gx, cz + gz))
            if (bucket) visit(bucket)
          }
        }
        distant.sort((a, b) => a.index - b.index)
      }
      nearby.sort((a, b) => a.d - b.d)
      for (const b of batches) b.mesh.count = 0
      stats.hero = stats.mid = stats.far = stats.draws = stats.triangles = 0
      let count = 0,
        moved = false,
        faded = false
      const draw = (entry: (typeof records)[number], level: number, share: number, metric?: number, composeMatrix = false) => {
        const { p, index, variant } = entry
        const batch = tiers[variant][level]
        stats[levels[level]]++
        if (batch) {
          const patch = batch.mesh.userData.chainPatch
          if (patch !== undefined && (p.kind === 'fern' || p.kind === 'cycad')) {
            showStemBend(patch, batch.mesh.count, entry.tilt, neck[p.kind], p.scale, root.set(entry.x, p.y - 0.08 * p.scale, entry.z), entry.motion)
          }
          stats.triangles += putLod(batch, matrix, null, share)
          return
        }
        if (previous[count] !== index) {
          trees.setXYZW(count, p.x, p.y - 0.08, p.z, p.yaw)
          forms.setXYZW(count, p.scale, p.scale, variant, 1)
          previous[count] = index
          moved = true
        }
        if (shares.array[count] !== Math.fround(share)) {
          shares.array[count] = share
          faded = true
        }
        count++
        stats.triangles += 2
        if (p.kind === 'fern' && metric !== undefined && metric < spiralReach) {
          const spiralShare = fireFernSpiralShare(metric, spiralReach, index, share)
          if (spiralShare !== 0) {
            let visible = true
            if (composeMatrix) {
              const crown = kit.crowns[variant]
              const drop = Math.abs(curveDrop(entry.x, entry.z))
              bounds.center.set(entry.x, p.y + crown.center.y * p.scale - drop * 0.5, entry.z)
              bounds.radius = (crown.radius + Math.hypot(crown.center.x, crown.center.z)) * p.scale + drop * 0.5 + 1
              visible = frustum.intersectsSphere(bounds)
              if (visible) composeTiltedMatrix(matrix, entry.x, p.y - 0.08 * p.scale, entry.z, p.yaw, p.scale, p.scale, p.scale)
            }
            if (visible) stats.triangles += putLod(fernSpirals, matrix, null, spiralShare)
          }
        }
      }
      field.begin()
      for (const entry of nearby) {
        const { p, index } = entry,
          distance = Math.sqrt(entry.d),
          metric = (distance * zoom) / entry.size
        const level = field.step(index, metric, elapsed, reaches),
          mix = field.mix[index]
        const edge = fireFloraEdgeShare(p.kind, index, distance, small, cutoffs)
        composeTiltedMatrix(
          matrix,
          entry.x,
          p.y - 0.08 * p.scale,
          entry.z,
          p.yaw,
          p.scale,
          p.scale,
          p.scale,
          p.kind === 'fern' || p.kind === 'cycad' ? undefined : entry.tilt,
        )
        if (mix < 1) {
          draw(entry, level, lodFadeValue(mix, false, edge), metric)
          draw(entry, field.from[index], lodFadeValue(mix, true, edge), metric)
        } else {
          draw(entry, level, edge, metric)
        }
      }
      elapsed = 0
      for (const entry of distant) {
        const distance = Math.sqrt(entry.d)
        const edge = fireFloraEdgeShare(entry.p.kind, entry.index, distance, small, cutoffs)
        const metric = entry.p.kind === 'fern' ? (distance * zoom) / entry.size : undefined
        draw(entry, 2, edge, metric, true)
      }
      farGeometry.instanceCount = count
      impostors.visible = count > 0
      if (count) stats.draws++
      if (moved) trees.needsUpdate = forms.needsUpdate = true
      if (faded) shares.needsUpdate = true
      for (const b of batches) if (uploadLod(b)) stats.draws++
    },
    dispose() {
      clearStemBends()
      physics.dispose()
      if (warmMesh) {
        warmMesh.removeFromParent()
        retire(warmMesh)
        warmMesh = null
      }
      if (warmImpostor) {
        warmImpostor.removeFromParent()
        retire(warmImpostor)
        warmImpostor = null
      }
      if (warmImpostorGeo) {
        warmImpostorGeo.dispose()
        warmImpostorGeo = null
      }
      tiers.forEach((left, i) => leaveLevels(kit, i, left))
      leaveFernSpirals(kit, fernSpirals)
      impostors.removeFromParent()
      retire(impostors)
      farGeometry.dispose()
      // The materials, meshes, shapes, impostor views and atlas belong to the kit, which outlives this.
      releaseKit(kit)
    },
  }
}
