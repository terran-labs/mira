/** The Glacial family owns the walk and the seat plan. Only its camp is drawn here. */
import * as THREE from 'three/webgpu'
import { faunaRange, residentMid, residentNear, residentsOn } from '../../../shared/faunaParams'
import { defineParam, sunSpatialScale } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { drain, type SliceStep } from '../../core/sliced'
import type { GlacialResidentsHandle } from '../creatures/glacialFauna'
import type { WorldFaunaContext, WorldFaunaHandle } from '../creatures/worldFauna'
import { atFire, gatheringWeight } from '../creatures/glacialFauna/yetiLife'
import { markStaticCurveTree } from '../curve'
import { dayNow } from '../sky/dayCycle'
import { hourWhere } from '../sky/hourWhere'
import { nightAmount, solarCoordinates, sunDirection, type Vec3 } from '../sky/skyMath'
import { sunAzimuth, sunTilt } from '../sky/skyParams'
import { addFootprints } from './footprints'
import { createCampFire, hearthSteps } from './fire'
import { createContactShadows } from './contactShadows'
import { hideGathering, showGathering } from './gathering'
import { createYetiSpeechCue, createYetiSpeechEmitter, yetiGlyph } from './language'
import { createCampObjects } from './objects'
import { createCampCelebration } from './celebration'
import { createCampAir } from './coldAir'
import { keystoneCelebrationFor } from '../creatures/celebrations'
import { caveVillageSteps, type YetiCaveVillageHandle } from './cave'
import { findYetiHomeCavern } from '../terrain/caves/yetiHomeCave'
import { glacialDeclinationAt } from './sky'

const fireLook = defineParam({
  id: 'fauna.yetiFireLook', label: 'Hearth (1 coals, 2 gold, 3 spiral)', group: 'World: Animals',
  scope: 'client', default: 2, min: 1, max: 3, step: 1,
})
export type Camp = Pick<WorldFaunaHandle, 'update' | 'dispose'>
const empty: Camp = { update() {}, dispose() {} }

export function createYetiCamp(ctx: WorldFaunaContext, family?: GlacialResidentsHandle): Camp {
  return drain(yetiCampSteps(ctx, family))
}

/** `createYetiCamp` in pieces. Until its last one there is nothing to take down (#866). */
export function* yetiCampSteps(ctx: WorldFaunaContext, family?: GlacialResidentsHandle): Generator<SliceStep, Camp> {
  const { data, sampler, game, drawnGround } = ctx
  const home = family?.plans.yeti
  const plan = family?.plans.gathering
  if (!family || !home || !plan) return empty

  const { hearth, approach, seed } = plan
  const { size } = data
  const mobile = resolvedQualityProfile() === 'mobile'
  // Local +Z points out through the opening. Sample in the same basis used by
  // the planner so the stones and the soles agree, including across a tile seam.
  const ground = (x: number, z: number) => sampler.heightAt(
    hearth.x + x * approach.z + z * approach.x,
    hearth.z - x * approach.x + z * approach.z,
  ) - hearth.y
  const stones = yield* hearthSteps({ seed, mobile, ground })
  const homeCavern = findYetiHomeCavern(data)
  const sanctuary = homeCavern?.yetiSanctuary
  // Build the occluded interior Yeti cave village immediately for tests / close arrivals,
  // and defer distant caves (e.g. 807 m away on Glacial 526290) into warmCpuDuringBatch
  // (overlapping async GPU shader compilation) with a synchronous proximity fallback (#1424).
  const initialEye = game.camera?.position
  const pad = data.layout?.spawns?.[0]
  const refX = initialEye && (initialEye.x !== 0 || initialEye.z !== 0) ? initialEye.x : (pad?.x ?? 0)
  const refZ = initialEye && (initialEye.x !== 0 || initialEye.z !== 0) ? initialEye.z : (pad?.z ?? 0)
  const nearInitial = !sanctuary || typeof game.add !== 'function' || !Number.isFinite(refX + refZ)
    || Math.hypot(nearestImage(sanctuary.hearthX, refX, size) - refX, nearestImage(sanctuary.hearthZ, refZ, size) - refZ) < 320 * faunaRange.value
  let caveVillage: YetiCaveVillageHandle | null = nearInitial ? yield* caveVillageSteps(ctx, family) : null
  let caveVillageWork: Generator<SliceStep, YetiCaveVillageHandle | null> | null = nearInitial || !sanctuary ? null : caveVillageSteps(ctx, family)
  let releaseHiddenWarm: (() => void) | null = null
  const camp = new THREE.Group()
  camp.name = 'Yeti camp'
  camp.rotation.y = Math.atan2(approach.x, approach.z)
  const objects = createCampObjects({ seed, mobile, ground, glyph: yetiGlyph })
  const surface = drawnGround && { ...drawnGround, hearth, approach, cell: data.cell }
  const fire = createCampFire({ seed, mobile, ground, worldSize: size, stones, surface })
  const celebration = createCampCelebration({
    seed,
    mobile,
    ground,
    initialCycle: keystoneCelebrationFor('glacial-yeti'),
    onRebuild: rebuilt => {
      fire.warm(rebuilt, 13)
      markStaticCurveTree(rebuilt)
    },
  })
  const shade = createContactShadows(ground, surface, family, game.scene, size)
  let holiday = celebration.stats.activeId
  const paint = () => shade.rebuild([fire.stones, ...objects.contactGeometry, ...celebration.contactGeometry])
  paint()
  const air = createCampAir(ground)
  camp.add(objects.root, celebration.root, fire.root, shade.mesh, air.mesh)
  // The back wall sits nearly nine metres away, beyond the ring of seats.
  fire.warm(objects.root, 13)
  fire.warm(celebration.root, 13)
  fire.warm(family.group)
  const prints = addFootprints(camp, ctx, plan, home.group?.members ?? [],
    game.backend === 'webgpu', fire.warmth, family.plans)
  markStaticCurveTree(camp)
  game.scene.add(camp)

  // Include hidden distance shapes in both covered draws. Swapping looks at
  // the hearth only changes uniforms on materials prepared at entry.
  const meshes: THREE.Mesh[] = []
  camp.traverse(node => { if (node instanceof THREE.Mesh) meshes.push(node) })
  const mountCaveVillage = (built: YetiCaveVillageHandle | null, late: boolean) => {
    if (!built) return
    if (disposed) { built.dispose(); return }
    caveVillage = built
    caveVillage.mount()
    meshes.push(...caveVillage.meshes)
    if (late) {
      releaseHiddenWarm?.()
      releaseHiddenWarm = game.warmHiddenMeshes?.([...caveVillage.meshes]) ?? null
    }
  }
  const ensureCaveVillage = (late: boolean) => {
    if (!caveVillageWork) return
    const work = caveVillageWork
    caveVillageWork = null
    mountCaveVillage(drain(work), late)
  }
  if (caveVillage) {
    caveVillage.mount()
    meshes.push(...caveVillage.meshes)
  }
  const warm = {
    precompileMeshes: () => meshes,
    precompileQualityMeshes: () => meshes,
    warmCpuDuringBatch: async (yieldFrame: (label: string) => Promise<void>) => {
      if (!caveVillageWork || disposed) return
      const work = caveVillageWork
      while (!disposed && caveVillageWork === work) {
        const next = work.next()
        if (next.done) {
          caveVillageWork = null
          mountCaveVillage(next.value, true)
          return
        }
        await yieldFrame('Building Yeti village')
      }
    },
    dispose() {},
  }
  game.add?.(warm, 'Yeti camp warm-up')

  const quiet = createYetiSpeechCue()
  const frame = { plan, walkers: family.residents.yeti, active: false, level: 0 }
  const emit = createYetiSpeechEmitter()
  const mouth = new THREE.Vector3()
  const sun: Vec3 = [0, 0, 0]
  const place = { longitude: 0, latitude: 0 }
  let previous = -Infinity, room = NaN, placed = false, disposed = false

  const update = (seconds: number) => {
    if (disposed) return
    const eye = game.camera.position
    if (!Number.isFinite(seconds) || !Number.isFinite(eye.x + eye.y + eye.z)) {
      hideGathering(frame)
      emit(quiet, null, 0)
      return
    }
    const x = nearestImage(hearth.x, eye.x, size), z = nearestImage(hearth.z, eye.z, size)
    // The light reads the hearth's world matrix before the renderer does.
    // A fixed camp only needs this traversal on entry and across a map seam.
    if (!placed || camp.position.x !== x || camp.position.z !== z) {
      camp.position.set(x, hearth.y, z)
      camp.updateMatrixWorld(true)
      placed = true
    }
    const distance = Math.hypot(x - eye.x, hearth.y - eye.y, z - eye.z)
    const reach = faunaRange.value
    const campMargin = (mobile ? 450 : 800) * reach - distance
    // Keep obstacles visible to approaching drivers without extending the song's range.
    const visible = residentsOn.value > 0 && (distance < 120 || campMargin > 0)
    if (!visible) {
      hideGathering(frame)
      if (camp.visible) {
        camp.visible = false
        fire.update(0, 0, 0, 1) // Also extinguish spill on materials outside this subtree.
        emit(quiet, null, 0)
      }
      if (caveVillageWork && sanctuary && seconds > 0) {
        const cx = nearestImage(sanctuary.hearthX, eye.x, size), cz = nearestImage(sanctuary.hearthZ, eye.z, size)
        const cDist = Math.hypot(cx - eye.x, sanctuary.hearthY - eye.y, cz - eye.z)
        if (residentsOn.value > 0 && (cDist < 150 || cDist < (mobile ? 480 : 850) * reach)) ensureCaveVillage(true)
      }
      caveVillage?.update(Number.isFinite(room) ? room : 0, 0, 2)
      return
    }
    if (caveVillageWork && seconds > 0) ensureCaveVillage(true)
    camp.visible = true
    fire.followSnow(x, z)
    prints?.update(distance, eye)

    // The distant ember remains visible beyond the family's animation range.
    // Its clock must keep running even when the resident poses are culled.
    if (!Number.isFinite(room) || (!game.isPaused && seconds !== previous)) {
      room = dayNow()
      previous = seconds
    }
    const hour = hourWhere(hearth.x, size, room)
    solarCoordinates(hearth.x, hearth.z, size, sunSpatialScale.value, sunTilt.value, place)
    sunDirection(hour, place.latitude * 180 / Math.PI, sunAzimuth.value, sun, glacialDeclinationAt(room))
    const night = nightAmount(sun[1])
    const detail = distance < residentNear.value ? 2 : distance < residentMid.value ? 1 : 0
    const look = fireLook.value === 3 ? 3 : fireLook.value === 2 ? 2 : 1
    objects.update(room, night, detail, look)
    const cycle = keystoneCelebrationFor('glacial-yeti')
    celebration.update(room, night, detail, cycle)
    if (holiday !== (cycle?.id ?? null)) {
      holiday = cycle?.id ?? null
      paint()
    }
    air.update(room, night, distance, cycle)
    fire.update(room, night, detail, look)
    shade.update(x, z, distance, night, fire.tint.value.x)
    caveVillage?.update(room, night, look)

    const shown = family.shownSeconds
    const state = family.gatheringState
    if (game.isPaused || !Number.isFinite(shown) || !family.group.visible || state === 'hidden') {
      hideGathering(frame)
      emit(quiet, null, 0)
      return
    }
    // A quiet or hidden speaker does not make the other seats empty.
    const weight = gatheringWeight(hourWhere(home.x, size, shown))
    frame.active = weight > 0 && state === 'present'
    // The family can disappear before the fire, or the reverse when flying overhead.
    frame.level = THREE.MathUtils.smoothstep(Math.min(family.gatheringMargin, campMargin), 0, 40)
    showGathering(frame)
    // The rig has already sampled this exchange for the hands and jaw.
    const cue = family.speech
    if (!cue || !frame.active) {
      emit(quiet, null, 0)
      return
    }
    const one = family.residents.yeti[cue.speaker]
    const talking = one && !one.trip && !one.pose.moving &&
      atFire(plan, cue.speaker, one.pose.x, one.pose.z, one.spareSeat) && family.mouth(cue.speaker, mouth)
    emit(cue, talking ? mouth : null, weight)
  }

  update(0)
  return {
    update,
    dispose() {
      if (disposed) return
      disposed = true
      if (caveVillageWork) {
        try { caveVillageWork.return(null) } catch { /* ignore */ }
        caveVillageWork = null
      }
      releaseHiddenWarm?.()
      releaseHiddenWarm = null
      hideGathering(frame)
      emit(quiet, null, 0)
      game.remove?.(warm, false)
      // Dispose interior village before outdoor fire so stacked fireLight warmth unwinds in LIFO order.
      caveVillage?.dispose()
      camp.removeFromParent()
      retire(camp)
      prints?.dispose()
      shade.dispose()
      fire.dispose()
      air.dispose()
      celebration.dispose()
      objects.dispose()
      camp.clear()
      meshes.length = 0
    },
  }
}
