import { growTimber, timberOf } from '../timber'
import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { retire } from '../../../core/retire'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import type { RAPIER } from '../../../core/physics'
import { qualityBudget, qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { LodRing } from '../../lod/lodRing'
import { lodLevelMesh, placeLod, uploadLod, type LodLevelMesh } from '../../lod/lodInstances'
import { LOD_REFERENCE_FOV, lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../../lod/lodTransitions'
import {
  AstraFloraPhysics,
  cachedAstraChainShape,
  composeTiltedMatrix,
  type SpringPlantSite,
} from '../astraFloraPhysics'
import { forestOccupancy } from '../forest'
import type { HeightSampler, Vec3Like } from '../sampler'
import { carried, laidOnce, madeGround, roundStands, standing, type WaterIn } from '../madeGround'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { grow, species, type Kind } from './flora'
import type { Game } from '../../../core/Game'
import { drain } from '../../../core/sliced'
import { circleSteps } from './geckoSites'
import { createGeckos, type GeckoPlan } from './geckos'
import { FloatingPads, newPad, type Pad, type PadMover } from '../floatingPads'
import { padMovers } from '../padMovers'
import { paintVeins, surface } from './surface'
import type { FloraWheels } from '../springFlora'
import { MIRE_PHONE_REACH, MIRE_DESKTOP_REACH } from './reach'
import { lobeSurface } from './lobeSurface'
import { lobeBeds, lobeGrove } from './lobeGrove'
import { seaLevel } from '../../seaLevel'
import { mireBlooms, mirePlants, mireWater } from './planting'
import { poolFits, mireSites as layGiants, type Plant, type Site, type Water } from './sites'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'

export { mirePlantStack, poolFits, type Plant, type Site, type Water } from './sites'

/** The widest a pad or lotus is drawn, metres at a scale of 1. */
const LOBE = 1.636

/** A stroke changes which plants stand, never which places were drawn in the first place.
 * Changing the sea replants the floating species, keeping the trees on their original sites. */
function laidGrove(now: HeightSampler, water: WaterIn, grottos: readonly Site[]) {
  const made = madeGround(now)
  return laidOnce(now, `mire ${roundStands(grottos)}`, () => mirePlants(made, (x, z) => water(x, z, made.data), grottos))
}

/** A brush stroke at high tide must make the same tree stand or fall as a stroke at low tide. */
function footing(now: HeightSampler, water: WaterIn): WaterIn {
  if (!now.data.made || seaLevel() === 0) return water
  const original = mireWater(madeGround(now)), shaped = mireWater(now)
  return (x, z, data) => (data === now.data ? shaped : original)(x, z)
}

export function mireLaid(now: HeightSampler, water: WaterIn, grottos: readonly Site[]) {
  return laidGrove(now, water, grottos).plants.slice()
}

/**
 * The giants of a Mire world, on its ground as it now is (madeGround.ts).
 * `grottos`: where they were laid (Grottos.laid), so one a stroke has removed shifts nothing here.
 */
export function mireSites(now: HeightSampler, water: WaterIn, grottos: readonly Site[], unfiltered = false) {
  const made = madeGround(now)
  if (unfiltered) return layGiants(made, (x, z) => water(x, z, made.data), grottos, true)
  const laid = mireLaid(now, water, grottos)
  if (now === made) return laid
  const level: Water = (x, z) => water(x, z, now.data)
  const dry = footing(now, water)
  return laid.flatMap(p => {
    // What floats needs its pool, what is rooted its dry bank.
    if (p.floating) {
      const y = level(p.x, p.z)
      return poolFits(now, level, p.x, p.z, y, p.scale) ? [y === p.y ? p : { ...p, y }] : []
    }
    const radius = (p.kind === 'lantern' ? 2.5 : 4.3) * p.scale
    const rise = carried(now, dry, p.x, p.z, { radius, up: .964, dry: 1.9, road: ROAD_FLAT_HALF + radius + 2, trees: 0 })
    return rise === null ? [] : [rise === 0 ? p : { ...p, y: p.y + rise }]
  })
}

export function mireLobes(now: HeightSampler, water: WaterIn, grottos: readonly Site[]) {
  return standing(now, footing(now, water), laidGrove(now, water, grottos).lobes.slice(), p => ({ radius: p.radius, up: .985, dry: 2, road: ROAD_FLAT_HALF + p.radius + 2, trees: 2 }))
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

interface GrovePlan extends GeckoPlan {
  sites: ReturnType<typeof mireSites>
  lobes: ReturnType<typeof mireLobes>
  enabled: boolean
}

export function* prepareGrove(sampler: HeightSampler, water: WaterIn, grottos: readonly Site[], drawn?: Water,
  blooms?: readonly { x: number; z: number }[], reseating = false): Generator<void, GrovePlan | null> {
  const sites = mireSites(sampler, water, grottos), lobes = mireLobes(sampler, water, grottos)
  if (!sites.length) return null
  if (reseating || !isFeaturePermitted(resolveBiomeContext({ settings: sampler.data.settings }), 'fauna:mire-geckos')) {
    return { sites, lobes, enabled: false, circles: [], searchMs: 0 }
  }
  const made = madeGround(sampler), level: Water = (x, z) => water(x, z, made.data)
  const plan = made === sampler ? { plants: sites, lobes } : laidGrove(sampler, water, grottos)
  const flowers = made === sampler && blooms ? blooms : mireBlooms(made, level, grottos)
  const search = circleSteps(made, level, plan.plants, plan.lobes, flowers, made === sampler ? drawn : undefined)
  let searchMs = 0
  for (;;) {
    const t = performance.now()
    const part = search.next()
    searchMs += performance.now() - t
    if (part.done) return { sites, lobes, enabled: true, circles: part.value, searchMs, flowers, drawn }
    yield
  }
}

/** Both sets of meshes live as long as their materials. A stroke moves or
 * hides instances. Undo can restore every plant on the original ground. */
export interface GroveSkin {
  atlas: ReturnType<typeof paintVeins>; masked: boolean
  skin: ReturnType<typeof surface>; afloat: ReturnType<typeof surface>; cups?: ReturnType<typeof lobeSurface>
  ring: LodRing
  batches: Map<Kind, { levels: LodLevelMesh[]; bounds: T.Sphere }>
  lobes?: ReturnType<typeof lobeBeds>
  geckos?: ReturnType<typeof createGeckos>
  warmMeshes: T.InstancedMesh[]
  free(): void
}

function groveSkin(masked: boolean, plan: readonly Plant[]): GroveSkin {
  const atlas = paintVeins(802), skin = surface(atlas, false)
  // Only the floating plants need the drawn water. Both masks share the solid clock.
  const afloat = surface(atlas, false, skin), ring = new LodRing()
  const landEdge = () => surface(atlas, true, undefined, skin).material
  const waterEdge = () => surface(atlas, true, skin).material
  const batches: GroveSkin['batches'] = new Map()
  for (const kind of species) {
    const capacity = plan.filter(p => p.kind === kind).length
    if (!capacity) continue
    const floats = kind === 'lotus' || kind === 'pad'
    const mat = (floats ? afloat : skin).material
    const tiers = ([0, 1, 2] as const).map(i => lodLevelMesh(i === 0 ? growTimber(grow, kind) : grow(kind, i, 802), mat, capacity,
      'Mire flora ' + kind + ' ' + levels[i], { tinted: false, masked: false }))
    const shape = tiers[0].mesh.geometry
    shape.computeBoundingSphere()
    batches.set(kind, { levels: tiers, bounds: shape.boundingSphere! })
    for (const b of tiers) ring.add(b, floats ? waterEdge : landEdge, masked)
  }
  return {
    atlas, masked, skin, afloat, batches, ring, warmMeshes: [],
    free() {
      ring.clear()
      this.lobes?.free()
      this.geckos?.dispose()
      for (const mesh of this.warmMeshes) { mesh.removeFromParent(); retire(mesh) }
      for (const batch of batches.values()) for (const { mesh } of batch.levels) {
        mesh.removeFromParent()
        retire(mesh)
        mesh.geometry.dispose()
      }
      for (const material of [skin.material, afloat.material, this.cups]) material?.dispose()
      deferTextureDispose(atlas)
    },
  }
}

function claimSkin(kept: { skin?: GroveSkin } | undefined, masked: boolean, plan: readonly Plant[]): GroveSkin {
  if (!kept) return groveSkin(masked, plan)
  const old = kept.skin
  if (old && (old.masked !== masked || species.some(kind =>
    plan.filter(p => p.kind === kind).length > (old.batches.get(kind)?.levels[0].mesh.instanceMatrix.count ?? 0)))) {
    old.free()
    kept.skin = undefined
  }
  return kept.skin ??= groveSkin(masked, plan)
}

export function createGrove(scene: T.Scene, sampler: HeightSampler, level: WaterIn, grottos: readonly Site[],
  world?: RAPIER.World, caves?: Pick<import('../caves/Caverns').Caverns, 'watchInterior'>,
  prepared?: GrovePlan | null,
  game?: Game, defer = false, kept?: { skin?: GroveSkin }) {
  if (prepared === undefined) prepared = drain(prepareGrove(sampler, level, grottos, undefined, undefined, !!kept?.skin?.geckos))
  if (!prepared) return null
  const { sites, lobes } = prepared
  const here: Water = (x, z) => level(x, z, sampler.data)
  const size = sampler.data.size
  const masked = solidMask(resolvedQualityProfile() === 'mobile')
  const plan = sampler.data.made ? mireLaid(sampler, level, grottos) : sites
  const own = claimSkin(kept, masked, plan)
  const { atlas, skin, afloat, ring, batches, warmMeshes } = own
  const all = [...batches.values()].flatMap(b => b.levels)
  for (const { mesh } of all) scene.add(mesh)
  for (const mesh of warmMeshes) scene.add(mesh)
  const items = sites.map((p, index) => {
    const { levels: tiers, bounds } = batches.get(p.kind)!
    return {
      p, index, tiers, bounds, size: bounds.radius * p.scale / CROWN, x: p.x, z: p.z, d: 0, y: p.y,
      tilt: new T.Quaternion(), pad: p.floating ? newPad(p.x, p.z, LOBE * p.scale) : undefined as Pad | undefined,
    }
  })
  const field = new LodField(MIRE_LOD, items.length)
  const keptGeckos = own.geckos
  own.geckos ??= createGeckos(scene, sampler, prepared.enabled ? items : [], prepared, here, caves, game)
  if (keptGeckos || sampler.data.made) own.geckos.reseat(items, { sampler, level, lobes })
  const geckos = own.geckos
  if (!defer) geckos.finish()
  const physics = new AstraFloraPhysics(world, size)
  const springPlants: SpringPlantSite[] = []
  // Lily pads and lotuses slide out of a hull's way (issue 1011): no body to drive through.
  const taken = structuralOccupancy(sampler.data), forest = forestOccupancy(sampler.data)
  const pads = new FloatingPads(size, {
    level: here,
    // The depth a pad is planted with (poolFits), in the same pool.
    afloat(x, z, height) {
      const water = here(x, z)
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
  const plannedLobes = sampler.data.made ? laidGrove(sampler, level, grottos).lobes : lobes
  const feet = new SceneryOccupancy(size)
  for (const { kind, x, z, scale } of [...sites, ...lobes]) {
    if (kind in FOOT) feet.register({ x, z, radius: FOOT[kind as keyof typeof FOOT] * scale, clearance: 0, category: kind })
  }
  physics.setSites(size, lobes.map(({ kind, x, y, z, scale }) => ({
    x, y, z, radius: (kind === 'ripple' ? .74 : 1.1) * scale,
    height: (kind === 'ripple' ? 1.6 : 5.7) * scale,
  })), springPlants)
  if (plannedLobes.length && !own.lobes) {
    own.cups ??= lobeSurface(atlas, skin, false)
    own.lobes = lobeBeds(plannedLobes, own.cups, masked, () => lobeSurface(atlas, skin, true))
  }
  const cups = plannedLobes.length ? lobeGrove(scene, lobes, size, own.cups!, {
    field: new LodField(MIRE_LOD, lobes.length), masked, beds: own.lobes,
  }, physics.floraSprings) : null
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
  const warmPos = new T.Vector3(), warmQuat = new T.Quaternion(), warmScale = new T.Vector3(0.001, 0.001, 0.001)
  return {
    sites, skin, afloat, geckos, geckoMeter: geckos.meter, cups, feet,
    /** A passenger knows its stem in the bank's tile. Read the spring the plant draws with. */
    tiltAt(x: number, z: number) {
      x = wrapCoord(x,size)
      z = wrapCoord(z,size)
      const bucket = cells.get(cellKey(Math.floor((x+half)/CELL),Math.floor((z+half)/CELL)))
      if (bucket) for (const {p, tilt} of bucket)
        if (Math.abs(x-p.x)<1e-6 && Math.abs(z-p.z)<1e-6) return tilt
    },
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
      const far = small ? MIRE_PHONE_REACH : MIRE_DESKTOP_REACH, farSq = far * far
      view.small = small
      view.detail = qualityBudget(resolvedQualityProfile()).detail
      const reaches = MIRE_LOD.reaches(), zoom = lodViewFactor(fov)
      ring.start(scene)
      ring.reset()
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
          if (item.d < farSq) ordered.push(item)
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
          const water = here(p.x, p.z)
          if (water !== p.y && !poolFits(sampler, here, p.x, p.z, water, p.scale)) continue
          // At rest here: the drawn waves lift it where it is drawn (surface.ts).
          if (dt > 0) item.y = water + .035
        }
        const scale = p.scale
        composeTiltedMatrix(matrix, x, item.y - .12 * (pad?.sink ?? 0), z, p.yaw + (pad?.turn ?? 0), scale, scale, scale, item.tilt)
        if (frustum && !frustum.intersectsSphere(sphere.copy(item.bounds).applyMatrix4(matrix))) continue
        field.step(item.index, distance * zoom / item.size, dt, reaches)
        placeLod(item.tiers, field, item.index, matrix, null, lodEdge(distance, far, item.index))
      }
      for (const b of all) uploadLod(b)
      ring.upload()
      geckos.update(dt, eye, small, driver, frustum)
    },
    dispose() {
      if (kept) geckos.reseat([])
      cups?.dispose()
      physics.dispose()
      if (!kept) return own.free()
      ring.hide()
      for (const mesh of warmMeshes) mesh.removeFromParent()
      for (const { mesh } of all) {
        mesh.visible = false
        mesh.count = 0
        mesh.removeFromParent()
      }
    },
  }
}
