/** The Glacial family owns the walk and the seat plan. Only its camp is drawn here. */
import * as THREE from 'three/webgpu'
import { faunaRange, residentMid, residentNear, residentsOn } from '../../../shared/faunaParams'
import { defineParam, sunSpatialScale } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import { flashSwitches } from '../../core/flashSwitches'
import { meetAnimal } from '../meetLinks'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { drain, type SliceStep } from '../../core/sliced'
import type { GlacialResidentsHandle } from '../creatures/glacialFauna'
import type { ResidentPlans } from '../creatures/glacialFauna/residents'
import type { WorldFaunaContext, WorldFaunaHandle } from '../creatures/worldFauna'
import { planAhead, planned } from '../creatures/ahead'
import { atFire, gatheringWeight } from '../creatures/glacialFauna/yetiLife'
import { markStaticCurveTree } from '../curve'
import { dayNow } from '../sky/dayCycle'
import { hourWhere } from '../sky/hourWhere'
import { nightAmount, solarCoordinates, sunDirection, type Vec3 } from '../sky/skyMath'
import { sunAzimuth, sunTilt } from '../sky/skyParams'
import { holding } from '../creatures/keepsakes'
import { addFootprints, footprintSteps } from './footprints'
import { createCampFire, hearthSteps } from './fire'
import { campFadeFactor, hearthVisibility, localFireFade } from '../sky/glacialOrbit'
import { iceHearth } from '../sky/glacialOrbitNodes'
import { fireLight } from './fire/warmth'
import { SIDE, paintCampSteps } from './contactMap'
import { createContactShadows } from './contactShadows'
import { harpStage, type HarpPart } from '../../audio/song/harpStage'
import { createDrum, drumSteps } from './ceremonialDrum'
import { createIceHarp } from './iceHarp'
import { harpTuning } from './life/harpTune'
import { HarpAnswer } from './life/harpAnswer'
import { onWildlifeHorn } from '../creatureSounds'
import { worldVehicles } from '../people'
import { hideGathering, showGathering } from './gathering'
import { createYetiSpeechCue, createYetiSpeechEmitter, yetiGlyph } from './language'
import { campObjectSteps, createCampObjects } from './objects'
import { campCelebrationSteps, createCampCelebration } from './celebration'
import { createCampAir } from './coldAir'
import { keystoneCelebrationFor } from '../creatures/celebrations'
import { caveVillageAhead, caveVillageReach, caveVillageSteps, type YetiCaveVillageHandle } from './cave'
import type { YetiCaveSanctuary } from '../terrain/caves/cavernShape'
import { findYetiHomeCavern } from '../terrain/caves/yetiHomeCave'
import { sameValue } from '../terrain/groundTiles'
import { glacialDeclinationAt } from './sky'

const fireLook = defineParam({
  id: 'fauna.yetiFireLook', label: 'Hearth (1 coals, 2 gold, 3 spiral)', group: 'World: Animals',
  scope: 'client', default: 2, min: 1, max: 3, step: 1,
})
/** Metres from the cave's hall within which a village still missing in play is finished at once. */
const AT_ONCE = 320
/** Metres past the reach of the village's drawing within which it does not wait for the landing to settle: a driver gets there. */
const HEAD_START = 130
/** Frames the village leaves to the caves in all, before it goes on beside them. */
const LEFT_TO_CAVES = 60
export type Camp = Pick<WorldFaunaHandle, 'update' | 'dispose'>
const empty: Camp = { update() {}, dispose() {} }

/** Metres of firelight on the harp timber. Match the camp furniture to share its shader (#1477). */
export const HARP_WARMTH = 13
export function createYetiCamp(ctx: WorldFaunaContext, family?: GlacialResidentsHandle): Camp {
  return drain(yetiCampSteps(ctx, family))
}

/** The ground round a hearth in the camp's own metres: +Z points out through the opening, the basis its planner uses, so that the stones
 * and the soles agree, across a tile seam too. */
const groundAt = ({ sampler }: WorldFaunaContext, { hearth, approach }: NonNullable<ResidentPlans['gathering']>) => (x: number, z: number) => sampler.heightAt(
  hearth.x + x * approach.z + z * approach.x,
  hearth.z - x * approach.x + z * approach.z,
) - hearth.y

/** Every shape of a camp that follows the ground, with its shade and its tracks: most of the work of making one, and none of it is in the world yet. */
function* campShapeSteps(ctx: WorldFaunaContext, plans: ResidentPlans) {
  const plan = plans.gathering!, { seed } = plan, mobile = resolvedQualityProfile() === 'mobile', ground = groundAt(ctx, plan)
  const cycle = keystoneCelebrationFor('glacial-yeti')
  const drum = yield* drumSteps(ground, mobile)
  const stones = yield* hearthSteps({ seed, mobile, ground })
  const objects = yield* campObjectSteps({ seed, mobile, ground, glyph: yetiGlyph })
  const festive = yield* campCelebrationSteps({ seed, mobile, ground }, cycle)
  const { knit, frame, glow } = festive[2] ?? {}, shade = new Uint8Array(SIDE * SIDE)
  yield* paintCampSteps(shade, [stones[2], drum[0].geometry, ...objects[2], ...[knit, frame, glow].filter(g => !!g)], ground)
  const tracks = yield* footprintSteps(ctx, plan, plans.yeti?.group?.members ?? [], plans)
  return { of: [plan, mobile, cycle?.id], stones, drum, objects, cycle, festive, shade, tracks }
}

/** The shapes of the camp a family is about to have, made while the old one still stands (ahead.ts, #1504). */
export function* yetiCampAhead(ctx: WorldFaunaContext, plans: ResidentPlans): Generator<SliceStep, void> {
  if (!plans.gathering || !plans.yeti) return
  yield* planAhead(ctx, 'yeti camp', () => campShapeSteps(ctx, plans))
  if (hallNear(ctx)) yield* caveVillageAhead(ctx)
}

/** The village is built under the cover wherever it can be drawn from the landing: its smoke stands over the ridge by day
 * and its lanterns by night, 850 m off on a computer (#1477). Further off it is built in play, before a driver sees it. */
const nearHall = (sanctuary: YetiCaveSanctuary, x: number, z: number, size: number, within: number) => Math.hypot(
  nearestImage(sanctuary.hearthX, x, size) - x, nearestImage(sanctuary.hearthZ, z, size) - z,
) < within

/** Whether the village is made with the camp: whoever looks is near it, or nobody can tell where they are. */
function hallNear({ data, game }: WorldFaunaContext): boolean {
  const sanctuary = findYetiHomeCavern(data)?.yetiSanctuary, eye = game.camera?.position, pad = data.layout?.spawns?.[0]
  const placed = eye && (eye.x !== 0 || eye.z !== 0)
  const x = placed ? eye.x : (pad?.x ?? 0), z = placed ? eye.z : (pad?.z ?? 0)
  const reach = Math.max(AT_ONCE, caveVillageReach(resolvedQualityProfile() === 'mobile'))
  return !!sanctuary && (!game.add || !Number.isFinite(x + z) || nearHall(sanctuary, x, z, data.size, reach))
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
  const ground = groundAt(ctx, plan), make = () => campShapeSteps(ctx, family.plans)
  let shapes = yield* planned(ctx, 'yeti camp', make)
  // A holiday can begin, or the device settle on another quality, between the two.
  if (!sameValue(shapes.of, [plan, mobile, keystoneCelebrationFor('glacial-yeti')?.id])) shapes = yield* make()
  const homeCavern = findYetiHomeCavern(data)
  const sanctuary = homeCavern?.yetiSanctuary
  let leftToCaves = 0
  const caveLight = sanctuary ? fireLight(new THREE.Group(), size, 'cave') : undefined
  // Built in play, the village keeps its things for the next making as if it had been built with the rest.
  const later = holding()
  let caveVillageWork = sanctuary ? caveVillageSteps(ctx, caveLight) : null
  let caveVillage: YetiCaveVillageHandle | null = null
  // Link placement can move the camera only as the cover lifts.
  const meeting = !game.worldInView && meetAnimal(flashSwitches.meet) === 'yeti'
  if (caveVillageWork && (meeting || hallNear(ctx))) {
    caveVillage = yield* caveVillageWork
    caveVillageWork = null
  }
  let releaseHiddenWarm: (() => void) | null = null
  const camp = new THREE.Group()
  camp.name = 'Yeti camp'
  camp.rotation.y = Math.atan2(approach.x, approach.z)
  const objects = createCampObjects({ seed, mobile, ground, glyph: yetiGlyph, shapes: shapes.objects })
  const surface = drawnGround && { ...drawnGround, hearth, approach, cell: data.cell }
  const fire = createCampFire({ seed, mobile, ground, worldSize: size, stones: shapes.stones, surface })
  const celebration = createCampCelebration({
    seed,
    mobile,
    ground,
    initialCycle: shapes.cycle,
    shapes: shapes.festive,
    onRebuild: rebuilt => {
      fire.warm(rebuilt, 13)
      markStaticCurveTree(rebuilt)
    },
  })
  const drum = family.drum && createDrum(family.drum, mobile, shapes.drum, ground, fire.tint)
  if (drum) { camp.add(drum.root); fire.warm(drum.root, 13) }
  const shade = createContactShadows(ground, surface, family, game.scene, size)
  let holiday = celebration.stats.activeId
  const paint = (painted?: Uint8Array) => shade.rebuild([fire.stones, shapes.drum[0].geometry, ...objects.contactGeometry, ...celebration.contactGeometry], painted)
  paint(shapes.shade)
  const air = createCampAir(ground)
  camp.add(objects.root, celebration.root, fire.root, shade.mesh, air.mesh)
  // The back wall sits nearly nine metres away, beyond the ring of seats.
  fire.warm(objects.root, 13)
  fire.warm(celebration.root, 13)
  fire.warm(family.group)
  // Both lights must be in the coat, gloss and knit graphs at discovery.
  // Mounting the cave later only changes uniforms, never these materials.
  caveLight?.warm(family.group, 22)
  const prints = addFootprints(camp, ctx, plan, home.group?.members ?? [],
    game.backend === 'webgpu', fire.warmth, family.plans, shapes.tracks)
  markStaticCurveTree(camp)
  game.scene.add(camp)
  const harpSite = family.plans.harp
  const harp = harpSite && createIceHarp({
    harp: harpSite, seed, mobile, size, cell: data.cell, drawnGround, heightAt: (x, z) => sampler.heightAt(x, z),
    fire: fire.tint,
  })
  if (harp) {
    // Share the timber shader even on outlying sites where the firelight falls to zero.
    for (const mesh of harp.timber) fire.warm(mesh, HARP_WARMTH)
    game.scene.add(harp.root)
  }

  // Include hidden distance shapes in both covered draws. Swapping looks at
  // the hearth only changes uniforms on materials prepared at entry.
  const meshes: THREE.Mesh[] = []
  camp.traverse(node => { if (node instanceof THREE.Mesh) meshes.push(node) })
  if (harp) meshes.push(...harp.meshes)
  if (caveVillage) {
    caveVillage.mount()
    meshes.push(...caveVillage.meshes)
  }
  const warm = {
    // The tracks' shader finished last on Glacial: it starts with the first covered draw (#1477).
    precompileLongestMeshes: () => prints ? [prints.mesh] : [],
    precompileMeshes: () => meshes,
    precompileQualityMeshes: () => meshes,
    // The prints and the harp's frost only. The camp itself is drawn from far off, so its shaders have to be there at the landing: left for
    // later, a driver from rest first saw it at 118 m instead of 242 (#1477).
    farGroups: () => [prints?.far, harp?.far].filter(group => group !== undefined),
    dispose() {},
  }
  game.add?.(warm, 'Yeti camp warm-up')

  const quiet = createYetiSpeechCue()
  const silence: HarpPart['notes'] = []
  const tune: HarpPart | undefined = harpSite && { x: harpSite.x, y: harpSite.y, z: harpSite.z, hz: harpTuning(seed).hz, notes: silence }
  // With nobody at it, it answers the vehicles that roll past and their horns.
  const answer = harpSite && new HarpAnswer(harpSite, size), deaf = answer && onWildlifeHorn(at => answer.horn(at))
  const hideHarp = () => {
    drum?.quiet()
    if (harp) harp.root.visible = false
    if (harpStage.part === tune) harpStage.part = undefined
  }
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
      iceHearth.value.w = 0
      hideGathering(frame)
      hideHarp()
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
    // The unresolved flame lights the snow in the terrain draw, even beyond resident culling.
    const distance = Math.hypot(x - eye.x, hearth.y - eye.y, z - eye.z)
    const strength = residentsOn.value > 0 ? hearthVisibility(eye.y - hearth.y, distance) : 0
    const span = distance * Math.tan(game.camera.fov * Math.PI / 360) * 0.125
    iceHearth.value.set(x, z, 1 / Math.max(1, span), strength)
    if (caveVillageWork && residentsOn.value > 0) {
      // Handle a close arrival immediately. Otherwise build one slice per update in play, once the landing has settled and
      // in frames without cave work (#1477), then discover hidden surfaces across frames.
      const reach = Math.max(AT_ONCE, caveVillageReach(mobile))
      const close = !!sanctuary && nearHall(sanctuary, eye.x, eye.z, size, game.worldInView ? AT_ONCE : reach)
      const mayBuild = () => {
        if (game.landingSettled === false && (!sanctuary || !nearHall(sanctuary, eye.x, eye.z, size, reach + HEAD_START))) return false
        return !(leftToCaves < LEFT_TO_CAVES && ctx.cavesAtWork?.() && ++leftToCaves)
      }
      if (close || (game.worldInView && seconds > 0 && mayBuild())) {
        const work = caveVillageWork, step = () => later(() => work.next())
        let next = step()
        while (close && !next.done) next = step()
        if (next.done) {
          caveVillageWork = null
          caveVillage = next.value
          if (caveVillage) {
            caveVillage.mount()
            meshes.push(...caveVillage.meshes)
            if (game.worldInView) releaseHiddenWarm = game.warmHiddenMeshes([...caveVillage.meshes])
          }
        }
      }
    }

    const reach = faunaRange.value
    const cutoff = (mobile ? 450 : 800) * reach
    const campMargin = cutoff - distance
    const campFade = campFadeFactor(distance, cutoff)
    const fireFade = localFireFade(eye.y - hearth.y, distance, cutoff)
    // Keep the distant clock and solar night continuous even after camp hides so cave approach
    // lampposts and chimney smoke never snap to night=0 across the 800 m boundary.
    if (!Number.isFinite(room) || (!game.isPaused && seconds !== previous)) {
      room = dayNow()
      previous = seconds
    }
    const hour = hourWhere(hearth.x, size, room)
    solarCoordinates(hearth.x, hearth.z, size, sunSpatialScale.value, sunTilt.value, place)
    sunDirection(hour, place.latitude * 180 / Math.PI, sunAzimuth.value, sun, glacialDeclinationAt(room))
    const night = nightAmount(sun[1])
    // Keep obstacles visible to approaching drivers without extending the song's range.
    const visible = residentsOn.value > 0 && (distance < 120 || campMargin > 0)
    if (!visible) {
      hideGathering(frame)
      hideHarp()
      if (camp.visible) {
        camp.visible = false
        fire.update(0, 0, 0, 1, 0, 0) // Also extinguish spill on materials outside this subtree.
        emit(quiet, null, 0)
      }
      caveVillage?.update(Number.isFinite(room) ? room : 0, night, 2, 0)
      return
    }
    camp.visible = true
    fire.followSnow(x, z)

    prints?.update(distance, eye, room)
    const detail = distance < residentNear.value ? 2 : distance < residentMid.value ? 1 : 0
    const look = fireLook.value === 3 ? 3 : fireLook.value === 2 ? 2 : 1
    objects.update(room, night, detail, look, campFade)
    const cycle = keystoneCelebrationFor('glacial-yeti')
    celebration.update(room, night, detail, cycle, campFade)
    if (holiday !== (cycle?.id ?? null)) {
      holiday = cycle?.id ?? null
      paint()
    }
    air.update(room, night, distance, cycle)
    fire.update(room, night, detail, look, fireFade, campFade)
    shade.update(x, z, distance, night, fire.tint.value.x)
    caveVillage?.update(room, night, look, campFade)

    const shown = family.shownSeconds
    const state = family.gatheringState
    drum?.update(seconds, game.camera, !game.isPaused && state === 'present' && family.group.visible, campFade)
    if (harp && family.harp) {
      harp.root.visible = true
      const clock = Number.isFinite(shown) ? shown : room, { turn } = family.harp
      if (!game.isPaused) answer!.update(clock, worldVehicles(), turn.playing)
      // Visual blade lighting and frost shimmer are strictly gated on an active Yeti player (#1670).
      harp.update(clock, eye, family.harp)
      tune!.notes = game.isPaused ? silence : turn.playing ? turn.notes : answer!.notes
      harpStage.part = tune
    }
    if (game.isPaused || !Number.isFinite(shown) || !family.group.visible || state === 'hidden') {
      hideGathering(frame)
      emit(quiet, null, 0)
      return
    }
    // A quiet or hidden speaker does not make the other seats empty.
    const weight = gatheringWeight(hourWhere(home.x, size, shown))
    // While the harp is played nobody sings, and the mixer hears the same rest that the mouths keep.
    frame.active = weight > 0 && state === 'present' && !family.harp?.turn.hush(shown)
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
      deaf?.()
      if (caveVillageWork) {
        try { caveVillageWork.return(null) } catch { /* ignore */ }
        caveVillageWork = null
      }
      releaseHiddenWarm?.()
      releaseHiddenWarm = null
      hideGathering(frame)
      hideHarp()
      emit(quiet, null, 0)
      game.remove?.(warm, false)
      // Dispose interior village before outdoor fire so stacked fireLight warmth unwinds in LIFO order.
      if (caveVillage) caveVillage.dispose()
      else caveLight?.dispose()
      camp.removeFromParent()
      retire(camp)
      prints?.dispose()
      if (harp) { harp.root.removeFromParent(); retire(harp.root); harp.dispose() }
      shade.dispose()
      iceHearth.value.w = 0
      fire.dispose()
      drum?.dispose()
      air.dispose()
      celebration.dispose()
      objects.dispose()
      camp.clear()
      meshes.length = 0
    },
  }
}
