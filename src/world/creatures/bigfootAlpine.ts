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
import { bigfoot } from './bigfoot'
import { planBigfoot } from './bigfootTrail'
import { bigfootWalker } from './bigfootWalker'
import { applyCreatureLegs, applyCreaturePose } from './rig'
import type { WorldFaunaContext } from './worldFauna'
import { FaunaBatch } from './worldFauna/batch'
import { joint, materials, randomStream } from './worldFauna/sculpt'

export function createForestWalker(ctx: WorldFaunaContext) {
  const trail = planBigfoot(ctx)
  if (!trail) return { update() {}, dispose() {} }

  const { game, data } = ctx, { scene, camera } = game
  const { world, member } = trail, { size } = data
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Alpine tree line')
  freezeMatrix(top)
  const root = joint(top, 'Bigfoot')
  const batch = new FaunaBatch(), palette = materials(mobile)
  const adult = bigfoot({ batch, palette, mobile, detail: 1, random: randomStream(member.seed) }, root)
  const walker = bigfootWalker(trail, size), { pose, look } = walker
  batch.build(top, palette.fur, palette.polished, !mobile, world.ground)
  const field = movingShield(top, root)
  const guards = guardResidents(game, [{
    ...field, root, bear: false, frame: { body: pose },
    species: { id: 'bigfoot', label: 'Bigfoot', height: 1.32, radius: member.spec.species.radius, buffer: 5.4 },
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
    guards.dispose()
    game.remove(warmUp)
    top.removeFromParent()
    batch.dispose()
    palette.dispose()
    top.userData.fauna = undefined
    retire(top)
    top.clear()
  }
  update(0)
  const handle = { trail, walker, root, update, dispose, triangles: batch.triangles }
  top.userData.fauna = handle
  return handle
}

export const BIGFOOT_CAST = {
  id: 'alpine-bigfoot',
  matches: hasAlpineFaunaHabitat,
  create: createForestWalker,
} as const
