import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import type { RAPIER } from '../../../core/physics'
import { qualityLevel, resolvedQualityProfile } from '../../../core/quality'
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
import { structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'
import { LOOK_MIRE } from '../SucculentGroves'
import { grow, mireHardShape, species, type Kind, type Tier } from './flora'
import { FloatingPads, newPad, type Pad, type PadMover } from '../floatingPads'
import { padMovers } from '../padMovers'
import { paintVeins, surface } from './surface'
import { PlantSpace, kindProfile, plantStack, seatInOrder, type PlantStack } from '../plantSpace'

export type Water = (x: number, z: number) => number
export type Site = { x: number; z: number }
type Plant = Site & { y: number; kind: Kind; scale: number; yaw: number; floating: boolean }
const tau = 2 * Math.PI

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

/** A Mire grove plant's room (plantSpace.ts), as createGrove stands it: one scale both ways. */
export function mirePlantStack(p: Site & { y: number; kind: Kind; scale: number; yaw: number }): PlantStack {
  const id = 'mire:' + p.kind
  return plantStack(kindProfile(id, () => grow(p.kind, 0, 802)), id, { x: p.x, y: p.y, z: p.z, yaw: p.yaw, girth: p.scale, height: p.scale })
}

/** The standing kinds, largest first: the order they are seated in (issue 1016). The floating pads and lotuses are not seated yet. */
const MIRE_SEATING = ['spire', 'crown', 'lantern'] as const

/** `unfiltered` returns every plant the layout planted, clashes included (the census's "before"). */
export function mireSites(sampler: HeightSampler, level: Water, grottos: readonly Site[], options: { unfiltered?: boolean; space?: PlantSpace } = {}) {
  const { data } = sampler, { size } = data
  const sites: Plant[] = []
  if (Math.round(data.settings.look) !== LOOK_MIRE) return sites
  const occupied = structuralOccupancy(data), forest = forestOccupancy(data)
  const reserve = (p: Site, radius: number) =>
    occupied.register({ x: p.x, z: p.z, radius, category: 'Mire flora', clearance: 0 })
  reserve(materializationPointOf(sampler), 42)
  for (const pad of data.layout.spawns) reserve(pad, 42)
  for (const base of data.spaceBases ?? []) {
    reserve(base, Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius) + 12)
    if (base.featured) reserve(base.featured, 36)
  }
  for (const g of grottos) reserve(g, 28)
  const random = rng(data.seed ^ 0x802a)
  const normal = new T.Vector3()
  function place(x: number, z: number, kind: Kind) {
    const floating = kind === 'lotus' || kind === 'pad'
    const ground = sampler.heightAt(x, z), water = level(x, z)
    // Leave the immediate shoreline for the star-blooms.
    if (!Number.isFinite(water) || (floating ? water - ground < .75 || water - ground > 4
      : ground - water < 1.9 || ground - water > 20 || sampler.normalAt(x, z, normal).y < .964)) return false
    const scale = kind === 'lantern' ? .72 + random() * .5 : kind === 'pad' ? .46 + random() * .53 : .72 + random() * .28
    const radius = floating ? 1.73 * scale : kind === 'lantern' ? 2.5 * scale : 4.3 * scale
    if (occupied.overlaps(x, z, radius, floating ? .45 : 2) || forest.overlaps(x, z, radius)
      || nearEnclosurePlan(data, x, z, radius + 4, ground)) return false
    if (floating && !poolFits(sampler, level, x, z, water, scale)) return false
    const plant = { x, y: floating ? water : ground - .04, z, kind, scale, yaw: random() * tau, floating }
    sites.push(plant)
    reserve(plant, radius)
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
  if (options.unfiltered) return sites
  // Issue 1016: the layout above is exactly what it always was, its one random stream untouched.
  // Only now is a spire, crown or lantern that cuts through another kind dropped.
  return seatInOrder(sites, MIRE_SEATING, p => p.kind, mirePlantStack, options.space ?? new PlantSpace(size))
}

function batch(kind: Kind, tier: Tier, capacity: number, material: T.Material) {
  const geo = grow(kind, tier, 802)
  const mesh = new T.InstancedMesh(geo, material, capacity)
  mesh.name = 'Mire flora ' + kind + ' ' + ['hero', 'mid', 'far'][tier]
  mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
  mesh.frustumCulled = false
  mesh.receiveShadow = true
  mesh.visible = false
  mesh.count = 0
  return { mesh, cost: geo.index!.count / 3, dirty: false }
}

export function createGrove(scene: T.Scene, sampler: HeightSampler, level: Water, grottos: readonly Site[],
  waves: Water = level, world?: RAPIER.World) {
  const sites = mireSites(sampler, level, grottos)
  if (!sites.length) return null
  const size = sampler.data.size, atlas = paintVeins(802), skin = surface(atlas)
  const batches = new Map<Kind, ReturnType<typeof batch>[]>()
  for (const kind of species) {
    const capacity = sites.filter(p => p.kind === kind).length
    if (!capacity) continue
    const tiers = ([0, 1, 2] as const).map(i => batch(kind, i, capacity, skin.material))
    batches.set(kind, tiers)
    for (const b of tiers) scene.add(b.mesh)
  }
  const all = [...batches.values()].flat()
  const items = sites.map(p => ({ p, tiers: batches.get(p.kind)!, x: p.x, z: p.z, d: 0, y: p.y, tilt: new T.Quaternion(), wasTilted: false, pad: undefined as Pad | undefined }))
  const physics = new AstraFloraPhysics(world, size)
  const springPlants: SpringPlantSite[] = []
  // Floating plants slide and turn out of a hull's way (issue 1011); they have no body to drive through.
  const floating = new FloatingPads(size)
  const movers: PadMover[] = []
  floating.setPads(size, items.filter(item => item.p.floating).map(item => (item.pad = newPad(item.p.x, item.p.z, 1.63 * item.p.scale))))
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
      hard: mireHardShape(p.kind),
      wake: radius + 14,
      tilt: item.tilt,
    })
  }
  physics.setSites(size, [], springPlants)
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
  const matrix = new T.Matrix4(), scale = new T.Vector3()
  let warmMesh: T.InstancedMesh | null = null
  const warmPos = new T.Vector3(), warmQuat = new T.Quaternion(), warmScale = new T.Vector3(0.001, 0.001, 0.001)
  return {
    sites, skin,
    get floraSprings() { return physics.floraSprings },
    get springPlantCount() { return physics.springPlantCount },
    colliderCount() { return physics.activeTrunkColliderCount },
    syncColliders(px: number, pz: number) { physics.syncColliders(px, pz) },
    stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]) {
      physics.stepSprings(body, dt, extraBodies)
      floating.step(dt, padMovers(body, extraBodies, movers), waves)
    },
    get movingPadCount() { return floating.activeCount },
    *precompileMeshes(camera: T.Camera): Iterable<T.Mesh> {
      if (!all.length) return
      if (!warmMesh) {
        warmMesh = new T.InstancedMesh(all[0].mesh.geometry, skin.material, 1)
        warmMesh.name = 'Mire flora warm-up'
        warmMesh.visible = false
        warmMesh.frustumCulled = false
        warmMesh.receiveShadow = true
        warmMesh.instanceMatrix.setUsage(T.StreamDrawUsage)
        scene.add(warmMesh)
      }
      camera.getWorldDirection(warmPos).multiplyScalar(4).add(camera.position)
      warmMesh.setMatrixAt(0, matrix.compose(warmPos, warmQuat.identity(), warmScale))
      warmMesh.instanceMatrix.needsUpdate = true
      yield warmMesh
    },
    update(dt: number, eye: Vec3Like, sun: number) {
      if (dt > 0) {
        skin.seconds.value += dt
        skin.daylight.value = T.MathUtils.clamp(sun * 5, 0, 1)
      }
      const small = resolvedQualityProfile() === 'mobile' || qualityLevel.value <= 2
      const hero = small ? 15 : 36, mid = small ? 43 : 88, far = small ? 111 : 210
      const farSq = far * far
      for (const b of all) { b.mesh.count = 0; b.dirty = false }
      ordered.length = 0
      const visit = (list: typeof items) => {
        for (let i = 0; i < list.length; i++) {
          const item = list[i]
          const { p } = item
          item.x = nearestImage(p.x, eye.x, size)
          item.z = nearestImage(p.z, eye.z, size)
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
      // Near plants get first claim. Reserve part of the budget for distant
      // silhouettes instead of letting a handful of detailed crowns empty the horizon.
      ordered.sort((a, b) => a.d - b.d)
      let remaining = small ? 69000 : 550000, heroes = small ? 3 : 20
      for (const item of ordered) {
        const { p, d, x, z, tiers } = item
        if (p.floating) {
          const water = level(p.x, p.z)
          if (water !== p.y && !poolFits(sampler, level, p.x, p.z, water, p.scale)) continue
          if (dt > 0) item.y = waves(p.x, p.z) + .035
        }
        let tier = d < hero * hero && heroes > 0 ? 0 : d < mid * mid ? 1 : 2
        if (tier === 0 && remaining - tiers[0].cost < (small ? 32000 : 185000)) tier++
        if (tier === 1 && remaining - tiers[1].cost < (small ? 18000 : 85000)) tier++
        const b = tiers[tier], { mesh } = b
        if (remaining < b.cost) break
        remaining -= b.cost
        if (!tier) heroes--
        const i = mesh.count++, m = mesh.instanceMatrix.array, k = i * 16
        // A pad away from its root is drawn where it has slid to, turned, and a little under if a hull holds it down.
        const pad = item.pad
        const moved = !!pad && (pad.ox !== 0 || pad.oz !== 0 || pad.turn !== 0 || pad.sink !== 0)
        const tilted = moved || item.tilt.w < 0.9999995 || item.tilt.x !== 0 || item.tilt.z !== 0
        if (!tilted && !item.wasTilted && m[k + 12] === Math.fround(x) && m[k + 13] === Math.fround(item.y) && m[k + 14] === Math.fround(z)) continue
        item.wasTilted = tilted
        if (moved) mesh.setMatrixAt(i, composeTiltedMatrix(matrix, x + pad.ox, item.y - 0.12 * pad.sink, z + pad.oz, p.yaw + pad.turn, p.scale, p.scale, p.scale))
        else mesh.setMatrixAt(i, composeTiltedMatrix(matrix, x, item.y, z, p.yaw, p.scale, p.scale, p.scale, item.tilt))
        b.dirty = true
      }
      for (const b of all) {
        b.mesh.visible = b.mesh.count > 0
        if (b.dirty) b.mesh.instanceMatrix.needsUpdate = true
      }
    },
    dispose() {
      physics.dispose()
      if (warmMesh) {
        warmMesh.removeFromParent()
        warmMesh.dispose()
        warmMesh = null
      }
      for (const { mesh } of all) {
        mesh.removeFromParent()
        mesh.dispose()
        mesh.geometry.dispose()
      }
      skin.material.dispose()
      deferTextureDispose(atlas)
    },
  }
}
