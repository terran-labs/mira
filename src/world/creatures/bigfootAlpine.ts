/** One forest walker, with every distance and both materials built on entry. */
import * as THREE from 'three/webgpu'
import { faunaRange, residentMid, residentNear } from '../../../shared/faunaParams'
import { nearestImage } from '../../../shared/wrap'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { runSliced } from '../../core/sliced'
import { markStaticCurveTree } from '../curve'
import { worldPeople, worldVehicles } from '../people'
import { dayNow } from '../sky/dayCycle'
import { freezeMatrix } from '../staticMatrix'
import { hasAlpineFaunaHabitat } from '../terrain/worldTraits'
import { bigfoot, bigfootMaterials, bigfootSpecies } from './bigfoot'
import { guardWalker } from './bigfootShield'
import { bigfootPlacement, bigfootSeed, bigfootSliceMs, forestView, type BigfootTrail } from './bigfootTrail'
import { bigfootWalker } from './bigfootWalker'
import { planWay, planWhereabouts, type Whereabouts } from './meet'
import { creaturePose } from './pose'
import { applyCreatureLegs, applyCreaturePose } from './rig'
import type { WorldFaunaContext } from './worldFauna'
import { FaunaBatch } from './worldFauna/batch'
import { joint, randomStream } from './worldFauna/sculpt'

export function createForestWalker(ctx: WorldFaunaContext) {
  // Prepare the meshes under cover. Search only after the world opens,
  // and join the room clock wherever the walk has reached by then.
  let started = false, introduced = false
  let trail: BigfootTrail | undefined, walker: ReturnType<typeof bigfootWalker> | undefined
  const { game, data } = ctx, { scene, camera } = game
  const { size } = data
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Alpine tree line')
  freezeMatrix(top)
  const root = joint(top, 'Bigfoot')
  const batch = new FaunaBatch(), palette = bigfootMaterials(mobile)
  const adult = bigfoot({ batch, palette, mobile, detail: 1, random: randomStream(bigfootSeed(data.seed)) }, root)
  batch.build(top, palette.fur, palette.polished, !mobile, (x, z) => ctx.sampler.heightAt(x, z))
  root.visible = false
  batch.sync()
  const guards = guardWalker(game, top, root, bigfootSpecies().radius, size, mobile)
  const frustum = new THREE.Frustum(), clip = new THREE.Matrix4(), body = new THREE.Sphere()
  markStaticCurveTree(top)
  let disposed = false, last = NaN, shown = NaN
  function* warm(): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* guards.warm()
  }
  const warmUp = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  game.add(warmUp, 'Bigfoot warm-up')

  function* search() {
    const steps = bigfootPlacement(ctx)
    while (!disposed) {
      const step = steps.next()
      if (step.done) {
        trail = step.value
        if (trail) walker = bigfootWalker(trail, size)
        return
      }
      yield
    }
  }

  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    if (animal !== 'bigfoot' || disposed || ctx.sampler.data !== data) return
    // An explicit visit needs a parking place while the world is still
    // covered. Finish the same search once, before placing the vehicle.
    if (!started && !game.worldInView) {
      started = true
      const steps = search()
      while (!steps.next().done) { /* Resolve the link synchronously. */ }
      if (trail && walker) {
        introduced = true
        creaturePose(trail.plan, 0, 0, dayNow(), trail.world.ground, walker.pose)
        guards.update(walker.pose, 0, 0, [])
      }
    }
    if (!trail) return
    // A fresh room can change the hour between the link's first and
    // second questions. Open in the last daylight before the usual crossing.
    trail.sync()
    const { plan, world, line, visitHour } = trail
    const at = planWhereabouts(plan, 0, 0, t, world.ground)
    if (!at) return
    return {
      ...at, keep: 25, lensDistance: aspect => aspect < 1 ? 7.55 : 5.4, lensCost: forestView(data, at),
      about: () => ({ home: line.x, hour: visitHour, way: planWay(plan, 0, t, world.ground) }),
    }
  }

  function update(seconds: number) {
    if (disposed || ctx.sampler.data !== data || !Number.isFinite(seconds)) return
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
    if (introduced) guards.update(pose, dt, seconds, vehicles)
    batch.sync()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    guards.dispose()
    game.remove(warmUp)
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
    root, update, whereabouts, dispose, triangles: batch.triangles,
  }
  top.userData.fauna = handle
  return handle
}

export const BIGFOOT_CAST = {
  id: 'alpine-bigfoot',
  matches: hasAlpineFaunaHabitat,
  create: createForestWalker,
} as const
