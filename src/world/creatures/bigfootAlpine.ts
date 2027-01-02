/** The forest walker is ready on entry. His hollow can follow the search in play. */
import * as THREE from 'three/webgpu'
import { faunaRange, residentMid, residentNear } from '../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../shared/wrap'
import { flashSwitches } from '../../core/flashSwitches'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { drain, LateJob, orTakenBack } from '../../core/sliced'
import { markStaticCurveTree } from '../curve'
import { worldPeople, worldVehicles } from '../people'
import { dayNow } from '../sky/dayCycle'
import { freezeMatrix } from '../staticMatrix'
import { GroundTiles } from '../terrain/groundTiles'
import { sameWorld } from '../terrain/madeGround'
import { keepGroveFloor, type GroveFloor } from '../terrain/groveFernSites'
import { hasAlpineFaunaHabitat } from '../terrain/worldTraits'
import { bigfootMaterials, bigfootSpecies, bigfootSteps } from './bigfoot'
import { redwoodSurvey, type RedwoodSurvey } from './bigfootGrove'
import { HOLLOW_RANGE, HomeJob, redwoodHome } from './bigfootHome'
import { bigfootHomeSite, type BigfootHomeSite } from './bigfootHomeSite'
import { guardWalker } from './bigfootShield'
import { bigfootGround, bigfootPlacement, bigfootSeed, bigfootSliceMs, forestView, type BigfootTrail } from './bigfootTrail'
import { bigfootWalker } from './bigfootWalker'
import type { CastMember } from './cast'
import { allOf, homeSteps, keepsHome, type Grounds, type Home, type HomeRecipe } from './home'
import { keepsake } from './keepsakes'
import { meetAnimal, planWay, planWhereabouts, type Whereabouts } from './meet'
import { farStart, HERO_NEAR } from './nearFloor'
import { prepareHomeDay } from './bigfootDay'
import { homeHands } from './bigfootHands'
import { onWildlifeHorn } from '../creatureSounds'
import { creaturePose } from './pose'
import { applyCreatureLegs, applyCreaturePose } from './rig'
import type { WorldFaunaContext } from './worldFauna'
import { FaunaBatch } from './worldFauna/batch'
import { joint, randomStream } from './worldFauna/sculpt'

export function bigfootLevel(distance: number, full: number, middle: number): 0 | 1 | 2 {
  // Fine tufts shimmer in motion at a distance. Keep the steady coat through the gate.
  if (distance < full) return 0
  return distance <= Math.max(HERO_NEAR, farStart(full, middle)) ? 1 : 2
}

export function createForestWalker(ctx: WorldFaunaContext) {
  return drain(forestWalkerSteps(ctx))
}

function forestWalkerSteps(ctx: WorldFaunaContext) {
  return orTakenBack(made => buildWalker(ctx, made))
}

/** All the ground he walks on, his way round a vehicle and back included. */
function groundsOf({ group: { grid }, line, member }: BigfootTrail): Grounds {
  if (grid) return [[grid.corner[0] + grid.n * grid.cell / 2, grid.corner[1] + grid.n * grid.cell / 2, grid.n * grid.cell / 2]]
  return [[line.x, line.z, 24], ...member.legs.flatMap(({ path: { x, z } }) => Array.from(x, (_, i): Grounds[number] => [x[i], z[i], 6]))]
}
/** His walk, found in the world as it was made (home.ts): a hill raised elsewhere leaves him on it. */
const TRAIL: HomeRecipe<BigfootTrail> = {
  family: 'bigfoot', plan: bigfootPlacement,
  stands: (trail, untouched) => allOf(groundsOf(trail), untouched),
}

function* buildWalker(ctx: WorldFaunaContext, made: { drop: () => void }) {
  // A link needs a parking place before the cover lifts. Other visitors
  // can start driving while the same search runs in the background.
  const meet = meetAnimal(flashSwitches.meet)
  let started = !ctx.game.worldInView && (meet === 'bigfoot' || meet === 'bigfoot-home')
  let introduced = false, disposed = false
  let trail: BigfootTrail | undefined, walker: ReturnType<typeof bigfootWalker> | undefined, selected: Home<BigfootTrail> | undefined
  // The world as it is now. He takes nobody's place in the first view, so he is not asked about it.
  let now: WorldFaunaContext = { ...ctx, arrival: undefined }, { data } = ctx
  const { game } = ctx, { scene, camera } = game
  let home: BigfootHomeSite | undefined
  let lensSolids: BigfootHomeSite['solids'] | undefined
  let restorePath: (() => void) | undefined
  let releaseFloor: (() => void) | undefined
  let floor: GroveFloor | undefined
  const { size } = data
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = new THREE.Group()
  top.name = 'Alpine tree line'
  freezeMatrix(top)
  const root = joint(top, 'Bigfoot')
  const batch = new FaunaBatch(), palette = keepsake('coat', () => {
    const coat = bigfootMaterials(mobile)
    return { ...coat, closeGloss: coat.polished.roughness }
  })
  // Rank the same sites once. No walking grid or path search for a distant
  // arrival. An edited world may need both the original and the new survey.
  let survey: RedwoodSurvey
  let entry: LateJob | undefined, planning: LateJob | undefined
  // A log can stand by the patrol stop (25 m), beside a route (32 m)
  // or beyond a doorway (22 m to the tree, its flare, 22 m and the log).
  const possible = (eye: { x: number; z: number }) => !survey?.tried.length ||
    survey.tried.some(p => wrapDistance(p.x,p.z,eye.x,eye.z,size) < HOLLOW_RANGE*faunaRange.value + 55)
  let pending: BigfootHomeSite | undefined
  const house = redwoodHome(ctx, eye => {
    const log = (pending ?? home)?.log
    // Infinity leaves the warm request asleep until the camera approaches.
    // A nearby save must prepare the whole view even before the walk is known.
    if (!log) return !game.worldInView && !trail && !selected && possible(eye) ? 0 : Infinity
    const distance = wrapDistance(log.x,log.z,eye.x,eye.z,size)
    return distance > 600 ? Infinity : game.worldInView ? distance : 0
  })
  const stopHearing = onWildlifeHorn(at=>{
    if(!game.isPaused && game.worldInView) walker?.day?.hear(at)
  })
  made.drop = releaseBody
  if (!started && !game.worldInView && !data.made) survey = yield* redwoodSurvey(data, bigfootGround(now))
  const adult = yield* batch.alikeSteps('bigfoot', () => bigfootSteps({ batch, palette, mobile, detail: 1, random: randomStream(bigfootSeed(data.seed)) }, root))
  const hands = homeHands(adult.bones)
  yield* batch.buildSteps(top, palette.fur, palette.polished, !mobile, (x, z) => ctx.sampler.heightAt(x, z))
  root.visible = false
  batch.sync()
  if (started) yield* search()
  scene.add(top)
  const guards = guardWalker(game, top, root, bigfootSpecies().radius, size, mobile)
  const frustum = new THREE.Frustum(), clip = new THREE.Matrix4(), body = new THREE.Sphere()
  markStaticCurveTree(top)
  let last = NaN, shown = NaN
  function* warm(): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* guards.warm()
    yield* house.warm()
  }
  // A link knows the tree. A saved position might require finding it here.
  function* arrive() {
    if (!started) {
      started = true
      yield* search()
    }
    if (!pending || !trail || !house.inRange(pending)) return
    yield* house.stage(pending,walker?.day).steps()
    if (!disposed && pending && house.publish(true)) {
      placeHome(trail)
      house.update(0,walker?.day)
    }
  }
  function arrival() {
    if (disposed || game.worldInView || home) return
    if (pending ? !house.inRange(pending) : !possible(camera.position)) return
    if (!entry || entry.done) entry = new LateJob(arrive())
    return entry
  }
  const warmUp = {
    precompileMeshes: warm, precompileQualityMeshes: warm,
    farGroups: () => home || meet === 'bigfoot-home' ? [] : house.groups,
    async warmCpuDuringBatch(next: (label: string) => Promise<void>) {
      await arrival()?.covered(next, 'Bigfoot’s home', 3)
    },
    dispose() {},
  }
  // An in-play rebuild can miss the entry batch entirely.
  if (game.worldInView && game.backend === 'webgpu') {
    for (const group of house.groups) group.leave((meshes,ready) => game.warmHiddenMeshes(meshes,ready), true)
  }
  game.add(warmUp, 'Bigfoot warm-up')

  function* search() {
    const here = now
    const valid = () => !disposed && here === now && sameWorld(here.sampler.data, data)
    const ranked = survey
    if (!selected) {
      const recipe = ranked ? { ...TRAIL, plan: (ctx: WorldFaunaContext) => bigfootPlacement(ctx,ranked) } : TRAIL
      const result = yield* homeSteps(here,recipe)
      if (!valid()) return
      selected = result
    }
    survey = undefined
    if (!selected?.plan) { removeHome(); return }
    // A fallback log and its pollen can lie outside the saved walk.
    // The walk is kept for his next making, and his day at the hollow is written into its timetable: each making has its own copy.
    const walk = selected.plan, found: BigfootTrail = walk.redwoods ? { ...walk, ...walk.again() } : walk, { grove } = here
    const plan = data.made && !found.redwoods ? { ...found, world: bigfootGround(here) } : found
    const site = bigfootHomeSite(plan, data, grove && ((x, z) => grove.waterAt(x, z, data)))
    const grid = found.group.grid, before = grid?.clearPath
    while (valid()) {
      const next = site.next()
      if (next.done) {
        pending = next.value
        break
      }
      yield
    }
    if (!valid()) return
    if (grid && grid.clearPath !== before) {
      // The cached grid must forget a doorway that a stroke removed.
      const fitted = grid.clearPath
      restorePath = () => { if (grid.clearPath === fitted) grid.clearPath = before }
    }
    const day = pending ? prepareHomeDay(found, pending, size) : undefined
    trail = found
    walker = bigfootWalker(found, size, day)
    if (day) day.waitingForKnocks = true
    if (!pending) removeHome()
    else {
      // The covered lens needs to see through the sill before the visible
      // home, its obstacles and the cleared floor are committed.
      const sill = pending.hollow?.cheeks.slice(1,-1)
      lensSolids = pending.solids.map(p => sill?.includes(p) ? { ...p, low:true } : p)
    }
  }

  function removeHome() {
    releaseFloor?.()
    releaseFloor = floor = home = undefined
    house.clearSite()
  }

  function placeHome(found: BigfootTrail) {
    releaseFloor?.()
    home = pending
    pending = undefined
    if (home) {
      // Keep the first few paces in front of his resting place
      // clear of tall fronds, without changing the walking grid.
      const clear = [...home.solids]
      if (home.hollow) {
        const { x,z,approach } = home.hollow, rest = found.group.stops[0]
        const dx = x+(approach.x-x)*.39-rest.x, dz = z+(approach.z-z)*.39-rest.z
        const length = Math.hypot(dx,dz)
        for (let i=0;i<Math.min(4,length);i++)
          clear.push({ x:rest.x+dx*i/length, z:rest.z+dz*i/length, radius:.65 })
      }
      floor = clear
      releaseFloor = keepGroveFloor(data, floor)
    }
  }

  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    if ((animal !== 'bigfoot' && animal !== 'bigfoot-home') || disposed || !sameWorld(ctx.sampler.data, data)) return
    if (!introduced && !game.worldInView) {
      // An offline study can ask for a visit without opening a link.
      if (!started) {
        started = true
        drain(search())
      }
      if (trail && walker) {
        introduced = true
        creaturePose(trail.plan, 0, 0, dayNow(), trail.world.ground, walker.pose)
        guards.update(walker.pose, 0, 0, [])
      }
    }
    if (!trail) return
    // The link can set the room's hour between the two questions.
    trail.sync()
    walker?.day?.sync()
    const { plan, world, line, visitHour } = trail
    if (animal === 'bigfoot-home') {
      const site = home ?? (!game.worldInView ? pending : undefined)
      if (!site) return
      const { hollow, log, solids } = site
      const { x, y, z, dx, dz } = hollow ?? log
      const bank = hollow?.approach
      // The sightline can end in the river. Park part way back from
      // the water and let the normal arrival search check the footing.
      const entry = bank && {x:x+(bank.x-x)*.72,z:z+(bank.z-z)*.72}
      return {
        x, y, z, hx: dx, hz: dz, tall: hollow ? 3.4 : 1, keep: 14, fixedLens: true,
        lensDistance: aspect => aspect < 1 ? 12 : 8,
        about: () => {
          const choice = { home: x, hour: 9.5, way: planWay(plan,0,t,world.ground), solids }
          if (!entry || !bank) return choice
          // The camera starts downhill on the bank. Test a line to each
          // foot, not just the upper half of the arch above the crest.
          const rest = plan.groups[0].stops[0]
          const at = Math.min(.46,1.95/Math.hypot(rest.x-x,rest.z-z))
          const aim = { x:x+at*(rest.x-x), y:y+1.8, z:z+at*(rest.z-z) }
          const lens = (back: number) => {
            const eye = { x:x+(bank.x-x)*back, y:y+3.2, z:z+(bank.z-z)*back }
            for (const p of [rest,{x,z}]) {
              const floor = world.ground(p.x,p.z)
              for(let i=1;i<=32;i++) {
                const f=i/32
                const ridge=world.ground(p.x+(eye.x-p.x)*f,p.z+(eye.z-p.z)*f)
                eye.y=Math.max(eye.y,floor+(ridge-floor)/f+.58)
              }
            }
            return eye
          }
          // Back up along the same clear line to fit both ends of the log
          // in portrait. Keep the wide view and the parking place unchanged.
          const eye = lens(.39), portrait = lens(.48)
          return { ...choice, view:{entry,eye,portrait,aim} }
        },
      }
    }
    const at = planWhereabouts(plan, 0, 0, t, world.ground)
    if (!at) return
    if (walker && introduced && game.worldInView) {
      const { x, y, z, hx, hz } = walker.pose
      Object.assign(at, { x, y, z, hx, hz })
    }
    return {
      ...at, keep: 25, lensDistance: aspect => aspect < 1 ? 7.55 : 5.4, lensCost: forestView(data, at),
      about: () => ({ home: line.x, hour: visitHour(), way: planWay(plan, 0, t, world.ground), solids: lensSolids }),
    }
  }

  const activity = () => walker?.activity ?? ''

  function update(seconds: number) {
    if (disposed || !sameWorld(ctx.sampler.data, data) || !Number.isFinite(seconds)) return
    guards.finishWarm()
    const settled = game.worldInView && game.landingSettled !== false
    if (!started && settled && !game.isPaused) {
      started = true
      planning = new HomeJob(game,search())
      void planning.sliced(bigfootSliceMs)
    }
    if (!trail || !walker) {
      if (home) house.update(0)
      return
    }
    const { world, member } = trail, { pose, look } = walker
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const first = !Number.isFinite(last)
    const frozen = !first && (game.isPaused || seconds <= last)
    const dt = frozen || first ? 0 : seconds - last
    const vehicles = worldVehicles()
    if (!frozen) {
      last = seconds
      shown = dayNow()
      walker.advance(shown, worldPeople(), vehicles)
    }
    // The log, the clearing and the colliders wait with the visible house.
    if (!game.isPaused && settled && (pending || home)) house.approach()
    if (!game.isPaused && pending && settled) {
      const job = house.stage(pending,walker.day)
      if (!job.done) void job.sliced(1)
      else if (house.publish(false)) placeHome(trail)
    }
    if (home) house.update(dt, pending ? undefined : walker.day)
    const x = nearestImage(pose.x, eye.x, size), z = nearestImage(pose.z, eye.z, size)
    const distance = Math.hypot(x - eye.x, pose.y - eye.y, z - eye.z)
    const range = (mobile ? 84 : 148) * faunaRange.value
    // The same room time gives the same stride whenever the search ends.
    // A late joiner looking right at the walker must not see him appear.
    if (!introduced) {
      body.center.set(x, pose.y + 1.6, z)
      body.radius = 2.4
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      frustum.setFromProjectionMatrix(clip, camera.coordinateSystem)
      introduced = distance >= range || !frustum.intersectsSphere(body)
    }
    root.visible = introduced && distance < range
    root.userData.level = bigfootLevel(distance, residentNear.value, residentMid.value)
    const day=walker.day
    if (root.visible || first) {
      if(day) hands.begin(day,shown)
      adult.posture(pose, member, look, world.ground)
      applyCreaturePose(adult.rig, member, pose)
      adult.animate(shown % 3600, look)
      // In a few pixels the near lids and sky reflection crowd out the pupil.
      // Keep his close expression and each blink. The middle eyes already use the coat.
      if (root.userData.level === 0) {
        const fade = THREE.MathUtils.smoothstep(distance, 4, 10)
        adult.bones.lids.rotation.z *= 1 + .14 * fade
        palette.polished.roughness = THREE.MathUtils.lerp(palette.closeGloss, palette.fur.roughness, fade)
        palette.polished.color.setScalar(1 - .55 * fade)
      }
      if(day) {
        hands.reach(day,pose)
      }
      applyCreatureLegs(adult.rig, member, pose)
      root.position.x = x
      root.position.z = z
    }
    if (day && !pending) house.showFinds(hands.targets,day,root.visible)
    // A driver who beat the search into the meadow must never get a
    // marker for a walker still waiting to appear out of sight.
    if (introduced) guards.update(pose, dt, seconds, vehicles, activity)
    batch.sync()
  }

  /** After a brush stroke (#542). Where his own walk was shaped he looks for another, and waits for it out of sight. */
  const stays: CastMember['stays'] = (after, _spared, untouched) => {
    now = { ...after, arrival: undefined }
    data = after.data
    survey = undefined
    planning?.drop()
    entry?.drop()
    entry = undefined
    releaseFloor?.()
    releaseFloor = floor && keepGroveFloor(data, floor)
    if (!started && !selected && !home) return true
    const keepTrail = selected && keepsHome(now, TRAIL, selected, selected.plan ? groundsOf(selected.plan) : [], untouched)
    const site = new GroundTiles(size)
    const place = home ?? pending
    for (const p of place?.solids ?? []) site.cover(p.x, p.z, p.radius)
    if (place?.shore) site.cover(place.shore.x, place.shore.z, 8)
    if (keepTrail && started && (trail || !selected?.plan) && untouched(site)) {
      house.clearBank()
      return true
    }
    restorePath?.()
    restorePath = undefined
    // A brush can invalidate a whole tile without touching the tree.
    // Keep drawing the previous clearing wherever its footing still holds.
    if (home && [home.log, ...home.plants, ...(home.hollow ? [home.hollow] : [])].every(
      p => after.sampler.heightAt(p.x,p.z) === p.y)) house.clearSite(true)
    else removeHome()
    lensSolids = undefined
    if (!keepTrail) selected = undefined
    pending = trail = walker = undefined
    started = introduced = false
    guards.leave()
    if (root.visible) {
      root.visible = false
      batch.sync()
    }
    return true
  }

  function dispose() {
    if (disposed) return
    disposed = true
    guards.dispose()
    game.remove(warmUp)
    releaseBody()
  }
  function releaseBody() {
    planning?.drop()
    entry?.drop()
    stopHearing()
    restorePath?.()
    house.dispose()
    releaseFloor?.()
    top.removeFromParent()
    batch.dispose()
    palette.dispose()
    top.userData.fauna = undefined
    retire(top)
    top.clear()
  }
  const handle = {
    house,
    finishEntry() { arrival()?.now() },
    get home() { return home },
    get trail() { return trail },
    get walker() { return walker },
    // He takes nobody's place in the first view, so he need not go when the others are made again to share it out.
    root, update, whereabouts, stays, dispose, triangles: batch.triangles,
    // Asked when the deer or the elk beside him have moved. His walk was chosen clear of where they were, so he looks for one again in play,
    // a slice at a time: asked whether it still holds, he would look for it here and now, all of it in one frame.
    reseat(after: WorldFaunaContext) {
      selected = undefined
      stays(after, () => false, () => false)
    },
    /** Undefined until he has looked for his walk. */
    round: () => selected && { walk: selected.plan && groundsOf(selected.plan), log: (pending ?? home)?.solids },
  }
  top.userData.fauna = handle
  return handle
}

export const BIGFOOT_CAST = {
  id: 'alpine-bigfoot',
  matches: hasAlpineFaunaHabitat,
  create: forestWalkerSteps,
} as const
