import { growTimber, timberOf } from '../timber'
import { PlantSpace, kindProfile, landKinds, plantStack, seatInOrder, stemSpacing } from '../plantSpace'
import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import type { RAPIER } from '../../../core/physics'
import { qualityBudget, qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { lodLevelMesh, placeLod, uploadLod, type LodLevelMesh } from '../../lod/lodInstances'
import { LOD_REFERENCE_FOV, lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../../lod/lodTransitions'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import { nearEnclosurePlan } from '../caves/enclosurePlan'
import { forestOccupancy } from '../forest'
import { rng } from '../noise'
import type { HeightSampler, Vec3Like } from '../sampler'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'
import { grow, species, type Kind } from './flora'
import type { Game } from '../../../core/Game'
import { drain } from '../../../core/sliced'
import { circleSteps } from './geckoSites'
import { createGeckos } from './geckos'
import { FloatingPads, newPad, type Pad, type PadMover } from '../floatingPads'
import { padMovers } from '../padMovers'
import { paintVeins, surface } from './surface'
import type { FloraWheels } from '../springFlora'
import { lobeSites } from './lobeSites'
import { lobeSurface } from './lobeSurface'
import { lobeGrove } from './lobeGrove'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

export type Water = (x: number, z: number) => number
export type Site = { x: number; z: number; plants?: readonly unknown[] }
export type Plant = Site & { y: number; kind: Kind; scale: number; yaw: number; floating: boolean }
const tau = 2 * Math.PI
/** The widest a pad or lotus is drawn, metres at a scale of 1. */
const LOBE = 1.636

// The widest lobe reaches 1.57 * 1.042 metres. Check both the rim and an
// inner ring so a narrow spit of land cannot hide between centre and rim.
export function poolFits(sampler: HeightSampler, level: Water, x: number, z: number, y: number, scale: number) {
  const depth = y - sampler.heightAt(x, z)
  if (!(depth >= .35 && depth <= 4)) return false
  for (const r of [.87, 1.73]) for (let j = 0; j < 12; j++) {
    const px = x + r * scale * Math.cos(j * tau / 12)
    const pz = z + r * scale * Math.sin(j * tau / 12)
    const water = level(px, pz)
    if (!(Math.abs(water - y) < .08 && water - sampler.heightAt(px, pz) >= .35)) return false
  }
  return true
}

export function mirePlantStack(p: Plant) {
  const id = 'mire:' + p.kind
  return plantStack(kindProfile(id), id, { ...p, girth: p.scale, height: p.scale })
}

export function mireSites(sampler: HeightSampler, level: Water, grottos: readonly Site[], unfiltered = false) {
  const { data } = sampler, { size } = data
  const sites: Plant[] = []
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'flora:mire-flora')) return sites
  const occupied = structuralOccupancy(data), forest = forestOccupancy(data)
  const reserve = (p: Site, radius: number) =>
    occupied.register({ x: p.x, z: p.z, radius, category: 'Mire flora', clearance: 0 })
  reserve(materializationPointOf(sampler), 42)
  for (const pad of data.layout.spawns) reserve(pad, 42)
  for (const base of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 12)
    if (base.featured) reserve(base.featured, 36)
  }
  for (const g of grottos) reserve(g, 28)
  const planted = new SceneryOccupancy(size)
  const stem = (kind: Kind, floating: boolean, scale: number) =>
    floating ? 1.73 * scale : kind === 'lantern' ? 2.5 * scale : 4.3 * scale
  const random = rng(data.seed ^ 0x802a)
  const normal = new T.Vector3()
  function dry(x: number, z: number, ground: number, water: number) {
    return ground - water >= 1.9 && ground - water <= 20 && sampler.normalAt(x, z, normal).y >= .964
  }
  function space(x: number, z: number, radius: number, ground: number, gap: number) {
    return !occupied.overlaps(x, z, radius, gap) && !forest.overlaps(x, z, radius)
      && !nearEnclosurePlan(data, x, z, radius + 4, ground)
  }
  function place(x: number, z: number, kind: Kind) {
    const floating = kind === 'lotus' || kind === 'pad'
    const ground = sampler.heightAt(x, z), water = level(x, z)
    // Leave the immediate shoreline for the star-blooms.
    if (!Number.isFinite(water) || (floating ? water - ground < .75 || water - ground > 4
      : !dry(x, z, ground, water))) return false
    const scale = kind === 'lantern' ? .72 + random() * .5 : kind === 'pad' ? .46 + random() * .53 : .72 + random() * .28
    const radius = stem(kind, floating, scale), gap = floating ? .45 : 2
    if (!space(x, z, radius, ground, gap) || planted.overlaps(x, z, radius, gap)) return false
    if (floating && !poolFits(sampler, level, x, z, water, scale)) return false
    const plant = { x, y: floating ? water : ground - .04, z, kind, scale, yaw: random() * tau, floating }
    sites.push(plant)
    planted.register({ x, z, radius, category: 'Mire flora', clearance: 0 })
    return true
  }

  // Find shallow pools first and follow their banks uphill. The second pass
  // plants independent swaths so drier clearings also carry the tall canopy.
  const target = Math.min(70, Math.max(8, Math.round(size / 39)))
  for (const pools of [true, false]) {
    for (let i = 0, groups = 0; i < 6500 && groups < target; i++) {
      const x = size * (random() - .5), z = size * (random() - .5)
      if (!place(x, z, pools ? 'lotus' : 'spire')) continue
      groups++
      for (let j = 0, n = 0; j < 60 && n < 10; j++) {
        const pad = pools && j < 12
        const r = pad ? 3 + 6 * random() : 8 + 26 * random(), a = tau * random()
        const kind = pad ? (j % 3 ? 'pad' : 'lotus') : (['lantern', 'crown', 'spire'] as const)[j % 3]
        if (place(wrapCoord(x + r * Math.cos(a), size), wrapCoord(z + r * Math.sin(a), size), kind)) n++
      }
    }
  }
  if (unfiltered) return sites
  // Preserve both the original random stream and the ground chosen for pads and lotuses.
  const radius = (p: Plant) => stem(p.kind, p.floating, p.scale)
  const stems = stemSpacing(sites, size, radius, 4.3 + 2)
  return seatInOrder(sites, landKinds.mire, p => p.kind, mirePlantStack, new PlantSpace(size), {
    accepted: stems.accepted,
    moved(p, x, z) {
      if (stems.overlaps(p, x, z, radius(p) + 2)) return null
      const ground = sampler.heightAt(x, z)
      if (!dry(x, z, ground, level(x, z)) || !space(x, z, radius(p), ground, 2)) return null
      return { ...p, x, y: ground - .04, z }
    },
  })
}

/**
 * How far each plant's wood reaches where it meets the ground, in metres at a scale of 1: the
 * widest root of its widest level. The ground cover grows outside it, so no cattail comes up
 * through a flare. The lotus and the pad float.
 */
export const FOOT = { spire: 1.95, crown: 2.5, lantern: .4, ripple: 1.35, catcher: 3.55 } as const

const levels = ['hero', 'mid', 'far'] as const
/**
 * The Mire plants' levels (issue 1015): each plant's own distance for its own size, one with a
 * crown's reach (`CROWN`, metres) being 1. Before, near shapes were dealt out nearest first from a count and a triangle
 * allowance, so a plant changed shape because of what else was in view.
 */
const CROWN = 4.2
const view = { detail: 1, small: false }
export const MIRE_LOD = registerLodKind({
  id: 'mire.flora', levels, transition: 'dither', shadow: 'none',
  reaches: () => [(view.small ? 18 : 40) * view.detail, (view.small ? 50 : 105) * view.detail],
})

export function* prepareGrove(sampler: HeightSampler, level: Water, grottos: readonly Site[], drawn?: Water) {
  const sites = mireSites(sampler, level, grottos)
  if (!sites.length) return null
  if (!isFeaturePermitted(resolveBiomeContext({ settings: sampler.data.settings }), 'fauna:mire-geckos')) {
    return { sites, enabled: false, circles: [], searchMs: 0 }
  }
  const search = circleSteps(sampler, level, sites, drawn)
  let searchMs = 0
  for (;;) {
    const t = performance.now()
    const part = search.next()
    searchMs += performance.now() - t
    if (part.done) return { sites, enabled: true, circles: part.value, searchMs }
    yield
  }
}

export function createGrove(scene: T.Scene, sampler: HeightSampler, level: Water, grottos: readonly Site[],
  world?: RAPIER.World, caves?: Pick<import('../caves/Caverns').Caverns, 'watchInterior'>,
  prepared = drain(prepareGrove(sampler, level, grottos)), game?: Game, defer = false) {
  if (!prepared) return null
  const { sites } = prepared
  const size = sampler.data.size, atlas = paintVeins(802)
  const masked = solidMask(resolvedQualityProfile() === 'mobile'), skin = surface(atlas, masked)
  // Pads and lotuses ride the drawn water, which the land plants' shader has no need to read.
  const afloat = surface(atlas, masked, skin), floats = (kind: Kind) => kind === 'lotus' || kind === 'pad'
  const batches = new Map<Kind, { levels: LodLevelMesh[]; bounds: T.Sphere }>()
  for (const kind of species) {
    const capacity = sites.filter(p => p.kind === kind).length
    if (!capacity) continue
    const mat = (floats(kind) ? afloat : skin).material
    const tiers = ([0, 1, 2] as const).map(i => lodLevelMesh(i === 0 ? growTimber(grow, kind) : grow(kind, i, 802), mat, capacity,
      'Mire flora ' + kind + ' ' + levels[i], { tinted: false, masked }))
    const shape = tiers[0].mesh.geometry
    shape.computeBoundingSphere()
    batches.set(kind, { levels: tiers, bounds: shape.boundingSphere! })
    for (const b of tiers) scene.add(b.mesh)
  }
  const all = [...batches.values()].flatMap(b => b.levels)
  const items = sites.map((p, index) => {
    const { levels: tiers, bounds } = batches.get(p.kind)!
    return {
      p, index, tiers, bounds, size: bounds.radius * p.scale / CROWN, x: p.x, z: p.z, d: 0, y: p.y,
      tilt: new T.Quaternion(), pad: p.floating ? newPad(p.x, p.z, LOBE * p.scale) : undefined as Pad | undefined,
    }
  })
  const field = new LodField(MIRE_LOD, items.length)
  const geckos = createGeckos(scene, sampler, prepared.enabled ? items : [], prepared, caves, game)
  if (!defer) geckos.finish()
  const physics = new AstraFloraPhysics(world, size)
  const springPlants: SpringPlantSite[] = []
  // Lily pads and lotuses slide out of a hull's way (issue 1011): no body to drive through.
  const taken = structuralOccupancy(sampler.data), forest = forestOccupancy(sampler.data)
  const pads = new FloatingPads(size, {
    level,
    // The depth a pad is planted with (poolFits), in the same pool.
    afloat(x, z, height) {
      const water = level(x, z)
      return Math.abs(water - height) < .08 && water - sampler.heightAt(x, z) >= .35
    },
    taken(x, z, radius) {
      let met = taken.overlaps(x, z, radius, 0) || forest.overlaps(x, z, radius)
      if (!met) physics.forEachSolidTrunkNear(x, z, radius, () => { met = true })
      return met
    },
  })
  const movers: PadMover[] = []
  pads.setPads(size, items.flatMap(item => item.pad ?? []))
  for (const item of items) {
    const p = item.p
    if (p.floating) continue
    const shapeGeo = item.tiers[1]?.mesh.geometry ?? item.tiers[0].mesh.geometry
    const shape = cachedAstraChainShape('mire:' + p.kind, shapeGeo)
    const radius = p.kind === 'lantern' ? 2.5 * p.scale : 4.1 * p.scale
    springPlants.push({
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      girth: p.scale,
      scale: p.scale,
      radius,
      shape,
      wood: timberOf(grow, p.kind),
      wake: radius + 14,
      tilt: item.tilt,
    })
  }
  const lobes = lobeSites(sampler, level, grottos, sites)
  const feet = new SceneryOccupancy(size)
  for (const { kind, x, z, scale } of [...sites, ...lobes]) {
    if (kind in FOOT) feet.register({ x, z, radius: FOOT[kind as keyof typeof FOOT] * scale, clearance: 0, category: kind })
  }
  physics.setSites(size, lobes.map(({ kind, x, y, z, scale }) => ({
    x, y, z, radius: (kind === 'ripple' ? .74 : 1.1) * scale,
    height: (kind === 'ripple' ? 1.6 : 5.7) * scale,
  })), springPlants)
  const cups = lobes.length ? lobeGrove(scene, lobes, size, lobeSurface(atlas, skin, masked), { field: new LodField(MIRE_LOD, lobes.length), masked }, physics.floraSprings) : null
  const CELL = 32
  const cellsPerSide = Math.max(1, Math.round(size / CELL))
  const half = size * 0.5
  const cellKey = (cx: number, cz: number) =>
    (((cz % cellsPerSide) + cellsPerSide) % cellsPerSide) * cellsPerSide +
    (((cx % cellsPerSide) + cellsPerSide) % cellsPerSide)
  const cells = new Map<number, typeof items>()
  for (const item of items) {
    const key = cellKey(Math.floor((item.p.x + half) / CELL), Math.floor((item.p.z + half) / CELL))
    let bucket = cells.get(key)
    if (!bucket) cells.set(key, (bucket = []))
    bucket.push(item)
  }
  const ordered: typeof items = []
  const matrix = new T.Matrix4(), sphere = new T.Sphere()
  const warmMeshes: T.InstancedMesh[] = []
  const warmPos = new T.Vector3(), warmQuat = new T.Quaternion(), warmScale = new T.Vector3(0.001, 0.001, 0.001)
  return {
    sites, skin, afloat, geckos, geckoMeter: geckos.meter, cups, feet,
    /** Each plant's level and hand-over, in the order of `sites`. */
    field,
    get floraSprings() { return physics.floraSprings },
    get springPlantCount() { return physics.springPlantCount },
    colliderCount() { return physics.activeTrunkColliderCount },
    syncColliders(px: number, pz: number) { physics.syncColliders(px, pz) },
    stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], wheels?: FloraWheels) {
      physics.floraSprings?.step(body, dt, extraBodies, cups ? wheels : undefined)
      pads.step(dt, padMovers(body, extraBodies, movers))
    },
    pads,
    *precompileMeshes(camera: T.Camera): Iterable<T.Mesh> {
      if (!all.length) return
      // One for each material that has plants here.
      if (!warmMeshes.length) for (const { material } of [skin, afloat]) {
        const drawn = all.find(b => b.mesh.material === material)
        if (!drawn) continue
        const warmMesh = new T.InstancedMesh(drawn.mesh.geometry, material, 1)
        warmMesh.name = 'Mire flora warm-up'
        warmMesh.visible = false
        warmMesh.frustumCulled = false
        warmMesh.receiveShadow = true
        warmMesh.instanceMatrix.setUsage(T.StreamDrawUsage)
        scene.add(warmMesh)
        warmMeshes.push(warmMesh)
      }
      camera.getWorldDirection(warmPos).multiplyScalar(4).add(camera.position)
      matrix.compose(warmPos, warmQuat.identity(), warmScale)
      for (const warmMesh of warmMeshes) {
        warmMesh.setMatrixAt(0, matrix)
        warmMesh.instanceMatrix.needsUpdate = true
      }
      yield* warmMeshes
      yield* geckos.warm(matrix, camera)
      if (cups) yield cups.precompile(camera)
    },
    update(dt: number, eye: Vec3Like, sun: number, fov = LOD_REFERENCE_FOV, frustum?: T.Frustum, driver?: Vec3Like) {
      if (dt > 0) {
        skin.seconds.value += dt
        skin.daylight.value = T.MathUtils.clamp(sun * 5, 0, 1)
      }
      const small = resolvedQualityProfile() === 'mobile' || qualityLevel.value <= 2
      const far = small ? 111 : 210, farSq = far * far
      view.small = small
      view.detail = qualityBudget(resolvedQualityProfile()).detail
      const reaches = MIRE_LOD.reaches(), zoom = lodViewFactor(fov)
      for (const b of all) b.mesh.count = 0
      ordered.length = 0
      const visit = (list: typeof items) => {
        for (let i = 0; i < list.length; i++) {
          const item = list[i]
          const { p } = item
          item.x = nearestImage(p.x, eye.x, size)
          item.z = nearestImage(p.z, eye.z, size)
          if (item.pad) { item.x += item.pad.ox; item.z += item.pad.oz }
          item.d = (item.x - eye.x) ** 2 + (item.z - eye.z) ** 2 + (p.y - eye.y) ** 2
          if (item.d <= farSq) ordered.push(item)
        }
      }
      const span = Math.ceil((far + 16) / CELL)
      if (span * 2 + 1 >= cellsPerSide) {
        visit(items)
      } else {
        const cx = Math.floor((eye.x + half) / CELL)
        const cz = Math.floor((eye.z + half) / CELL)
        for (let gz = -span; gz <= span; gz++) {
          for (let gx = -span; gx <= span; gx++) {
            const bucket = cells.get(cellKey(cx + gx, cz + gz))
            if (bucket) visit(bucket)
          }
        }
      }
      // Nearest first, so near leaves hide far ones before those are shaded. Order only: no level
      // depends on it.
      ordered.sort((a, b) => a.d - b.d)
      field.begin()
      cups?.update(dt, eye, far, zoom, frustum)
      for (const item of ordered) {
        const { p, x, z, pad } = item, distance = Math.sqrt(item.d)
        if (p.floating) {
          const water = level(p.x, p.z)
          if (water !== p.y && !poolFits(sampler, level, p.x, p.z, water, p.scale)) continue
          // At rest here: the drawn waves lift it where it is drawn (surface.ts).
          if (dt > 0) item.y = water + .035
        }
        // The last stretch before the end of the reach shrinks a plant into the ground or the water.
        const scale = p.scale * lodEdge(distance, far)
        composeTiltedMatrix(matrix, x, item.y - .12 * (pad?.sink ?? 0), z, p.yaw + (pad?.turn ?? 0), scale, scale, scale, item.tilt)
        if (frustum && !frustum.intersectsSphere(sphere.copy(item.bounds).applyMatrix4(matrix))) continue
        field.step(item.index, distance * zoom / item.size, dt, reaches)
        placeLod(item.tiers, field, item.index, matrix, null)
      }
      for (const b of all) uploadLod(b)
      geckos.update(dt, eye, small, driver, frustum)
    },
    dispose() {
      geckos.dispose()
      cups?.dispose()
      physics.dispose()
      for (const warmMesh of warmMeshes.splice(0)) {
        warmMesh.removeFromParent()
        warmMesh.dispose()
      }
      for (const { mesh } of all) {
        mesh.removeFromParent()
        mesh.dispose()
        mesh.geometry.dispose()
      }
      skin.material.dispose()
      afloat.material.dispose()
      deferTextureDispose(atlas)
    },
  }
}
