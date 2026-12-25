/** One forest walker, with every distance and both materials built on entry. */
import type * as THREE from 'three/webgpu'
import { faunaRange, residentMid, residentNear } from '../../../shared/faunaParams'
import { nearestImage } from '../../../shared/wrap'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { markStaticCurveTree } from '../curve'
import { worldPeople, worldVehicles } from '../people'
import { dayNow } from '../sky/dayCycle'
import { freezeMatrix } from '../staticMatrix'
import { hasAlpineFaunaHabitat } from '../terrain/worldTraits'
import { guardResidents, movingShield } from './alpineBig/guards'
import { bigfoot, bigfootSpecies } from './bigfoot'
import { advancePlacement, bigfootPlacement, bigfootSeed, type BigfootTrail } from './bigfootTrail'
import { bigfootWalker } from './bigfootWalker'
import type { CreaturePose } from './pose'
import { applyCreatureLegs, applyCreaturePose } from './rig'
import type { WorldFaunaContext } from './worldFauna'
import { FaunaBatch } from './worldFauna/batch'
import { joint, materials, randomStream } from './worldFauna/sculpt'

export function createForestWalker(ctx: WorldFaunaContext) {
  // Prepare the meshes under cover. Search only after the world opens,
  // and join the room clock wherever the walk has reached by then.
  let search: ReturnType<typeof bigfootPlacement> | undefined = bigfootPlacement(ctx)
  let trail: BigfootTrail | undefined, walker: ReturnType<typeof bigfootWalker> | undefined
  const { game, data } = ctx, { scene, camera } = game
  const { size } = data
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Alpine tree line')
  freezeMatrix(top)
  const root = joint(top, 'Bigfoot')
  const batch = new FaunaBatch(), palette = materials(mobile)
  const adult = bigfoot({ batch, palette, mobile, detail: 1, random: randomStream(bigfootSeed(data.seed)) }, root)
  const frame: { body?: CreaturePose } = {}
  batch.build(top, palette.fur, palette.polished, !mobile, (x, z) => ctx.sampler.heightAt(x, z))
  root.visible = false
  batch.sync()
  const field = movingShield(top, root)
  const guards = guardResidents(game, [{
    ...field, root, bear: false, frame,
    species: { id: 'bigfoot', label: 'Bigfoot', height: 1.32, radius: bigfootSpecies().radius, buffer: 5.4 },
  }], size, mobile)
  markStaticCurveTree(top)
  let disposed = false, last = NaN, shown = NaN
  function* warm(): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* guards.warm()
  }
  const warmUp = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  game.add(warmUp, 'Bigfoot warm-up')

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    guards.finishWarm()
    if (search) {
      if (!game.worldInView || game.isPaused) return
      const step = advancePlacement(search)
      if (!step.done) return
      search = undefined
      trail = step.value
      if (trail) {
        walker = bigfootWalker(trail, size)
        frame.body = walker.pose
      }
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
    root.visible = distance < (mobile ? 84 : 148) * faunaRange.value
    root.userData.level = distance > residentMid.value ? 2 : distance < residentNear.value ? 0 : 1
    if (root.visible || first) {
      adult.posture(pose, member, look, world.ground)
      applyCreaturePose(adult.rig, member, pose)
      adult.animate(shown % 3600, look)
      applyCreatureLegs(adult.rig, member, pose)
      root.position.x = x
      root.position.z = z
      field.fit()
    }
    guards.update(dt, seconds, vehicles, top.position)
    batch.sync()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    search = undefined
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
    root, update, dispose, triangles: batch.triangles,
  }
  top.userData.fauna = handle
  return handle
}

export const BIGFOOT_CAST = {
  id: 'alpine-bigfoot',
  matches: hasAlpineFaunaHabitat,
  create: createForestWalker,
} as const
