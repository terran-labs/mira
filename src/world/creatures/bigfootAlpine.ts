/** One forest walker, with every distance and both materials built on entry. */
import * as THREE from 'three/webgpu'
import { faunaRange, residentMid, residentNear } from '../../../shared/faunaParams'
import { nearestImage } from '../../../shared/wrap'
import { flashSwitches } from '../../core/flashSwitches'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { drain, orTakenBack, runSliced } from '../../core/sliced'
import { markStaticCurveTree } from '../curve'
import { worldPeople, worldVehicles } from '../people'
import { dayNow } from '../sky/dayCycle'
import { freezeMatrix } from '../staticMatrix'
import { sameWorld } from '../terrain/madeGround'
import { hasAlpineFaunaHabitat } from '../terrain/worldTraits'
import { bigfootMaterials, bigfootSpecies, bigfootSteps } from './bigfoot'
import { guardWalker } from './bigfootShield'
import { bigfootPlacement, bigfootSeed, bigfootSliceMs, forestView, type BigfootTrail } from './bigfootTrail'
import { bigfootWalker } from './bigfootWalker'
import type { CastMember } from './cast'
import { allOf, homeSteps, keepsHome, type Grounds, type Home, type HomeRecipe } from './home'
import { keepsake } from './keepsakes'
import { meetAnimal, planWay, planWhereabouts, type Whereabouts } from './meet'
import { creaturePose } from './pose'
import { applyCreatureLegs, applyCreaturePose } from './rig'
import type { WorldFaunaContext } from './worldFauna'
import { FaunaBatch } from './worldFauna/batch'
import { joint, randomStream } from './worldFauna/sculpt'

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
  let started = !ctx.game.worldInView && meetAnimal(flashSwitches.meet) === 'bigfoot'
  let introduced = false, disposed = false
  let trail: BigfootTrail | undefined, walker: ReturnType<typeof bigfootWalker> | undefined, home: Home<BigfootTrail> | undefined
  // The world as it is now. He takes nobody's place in the first view, so he is not asked about it.
  let now: WorldFaunaContext = { ...ctx, arrival: undefined }, { data } = ctx
  const { game } = ctx, { scene, camera } = game
  const { size } = data
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = new THREE.Group()
  top.name = 'Alpine tree line'
  freezeMatrix(top)
  const root = joint(top, 'Bigfoot')
  const batch = new FaunaBatch(), palette = keepsake('coat', () => bigfootMaterials(mobile))
  made.drop = releaseBody
  const adult = yield* batch.alikeSteps('bigfoot', () => bigfootSteps({ batch, palette, mobile, detail: 1, random: randomStream(bigfootSeed(data.seed)) }, root))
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
  }
  const warmUp = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  game.add(warmUp, 'Bigfoot warm-up')

  function* search() {
    const here = now, steps = homeSteps(here, TRAIL)
    while (!disposed && here === now) {
      const step = steps.next()
      if (step.done) {
        home = step.value
        trail = home.plan
        if (trail) walker = bigfootWalker(trail, size)
        return
      }
      yield
    }
  }

  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    if (animal !== 'bigfoot' || disposed || !sameWorld(ctx.sampler.data, data)) return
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
    const { plan, world, line, visitHour } = trail
    const at = planWhereabouts(plan, 0, 0, t, world.ground)
    if (!at) return
    if (walker && introduced && game.worldInView) {
      const { x, y, z, hx, hz } = walker.pose
      Object.assign(at, { x, y, z, hx, hz })
    }
    return {
      ...at, keep: 25, lensDistance: aspect => aspect < 1 ? 7.55 : 5.4, lensCost: forestView(data, at),
      about: () => ({ home: line.x, hour: visitHour(), way: planWay(plan, 0, t, world.ground) }),
    }
  }

  const activity = () => walker?.activity ?? ''

  function update(seconds: number) {
    if (disposed || !sameWorld(ctx.sampler.data, data) || !Number.isFinite(seconds)) return
    guards.finishWarm()
    if (!started && game.worldInView && !game.isPaused) {
      started = true
      void runSliced(search(), bigfootSliceMs).catch(error => console.warn('Bigfoot trail search failed', error))
    }
    if (!trail || !walker) return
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
    root.userData.level = distance > residentMid.value ? 2 : distance < residentNear.value ? 0 : 1
    if (root.visible || first) {
      adult.posture(pose, member, look, world.ground)
      applyCreaturePose(adult.rig, member, pose)
      adult.animate(shown % 3600, look)
      applyCreatureLegs(adult.rig, member, pose)
      root.position.x = x
      root.position.z = z
    }
    // A driver who beat the search into the meadow must never get a
    // marker for a walker still waiting to appear out of sight.
    if (introduced) guards.update(pose, dt, seconds, vehicles, activity)
    batch.sync()
  }

  /** After a brush stroke (#542). Where his own walk was shaped he looks for another, and waits for it out of sight. */
  const stays: CastMember['stays'] = (after, _spared, untouched) => {
    now = { ...after, arrival: undefined }
    data = after.data
    if (!started || (home && keepsHome(now, TRAIL, home, trail ? groundsOf(trail) : [], untouched))) return true
    home = trail = walker = undefined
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
    top.removeFromParent()
    batch.dispose()
    palette.dispose()
    top.userData.fauna = undefined
    retire(top)
    top.clear()
  }
  const handle = {
    get trail() { return trail },
    get walker() { return walker },
    // He takes nobody's place in the first view, so he need not go when the others are made again to share it out.
    root, update, whereabouts, stays, reseat() {}, dispose, triangles: batch.triangles,
  }
  top.userData.fauna = handle
  return handle
}

export const BIGFOOT_CAST = {
  id: 'alpine-bigfoot',
  matches: hasAlpineFaunaHabitat,
  create: forestWalkerSteps,
} as const
