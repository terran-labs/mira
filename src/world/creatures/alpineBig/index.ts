import type * as THREE from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { defineParam } from '../../../../shared/params'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import { worldVehicles, type WorldPerson } from '../../people'
import { dayNow, effectiveDayLength } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { freezeMatrix } from '../../staticMatrix'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { applyCreaturePose } from '../rig'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, materials, randomStream } from '../worldFauna/sculpt'
import { guardResidents, movingShield } from './guards'
import { blackBear, elk } from './models'
import { bearKinds, elkKinds, planValley } from './plan'
import { bearPose, cubGround, elkPose, herdClock, newFrame, type Frame, type Gaze } from './pose'
import { MEET_BIG, planWhereabouts } from '../meet'

export { ALPINE_BIG_SOUNDS } from './pose'

const options = { scope: 'client' as const, group: 'World: Animals' }
const curiosity = defineParam({ ...options, id: 'fauna.valleyCuriosity', label: 'Bear and elk attention range (m)',
  min: 0, max: 40, default: 18, step: 1 })
const detail = defineParam({ ...options, id: 'fauna.valleyDetail', label: 'Bear and elk detail distance (scale)',
  min: .5, max: 2, default: 1, step: .1 })

function watch(p: Frame['body'], gaze: Gaze, vehicles: readonly WorldPerson[], size: number, dt: number) {
  const range = curiosity.value
  let best = range * range, side = 0
  for (const v of vehicles) {
    const dx = wrapDelta(p.x, v.x, size), dz = wrapDelta(p.z, v.z, size)
    const d = dx * dx + dz * dz + (v.y - p.y) ** 2
    if (!(d < best)) continue
    best = d
    side = (dz * p.hx - dx * p.hz) / Math.sqrt(1 + d)
  }
  const weight = range ? Math.min(1, 2 * (1 - best / (range * range))) : 0
  const f = 1 - Math.exp(-2.8 * dt)
  gaze.weight += (weight - gaze.weight) * f
  gaze.side += (side - gaze.side) * f
}

export function createAlpineBig(ctx: WorldFaunaContext) {
  const { game, sampler, data } = ctx
  const { scene, camera } = game
  const valley = planValley(ctx)
  const { plan } = valley
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const climb = cubGround(valley, ground)
  const frames = plan.groups.map(group => group.members.map(() => newFrame()))
  if (!plan.groups.length) return { valley, frames, update() {}, dispose() {} }

  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Alpine bears and elk')
  freezeMatrix(top)
  const palette = materials(mobile), batch = new FaunaBatch()
  const actors = plan.groups.flatMap((group, g) => group.members.map((member, i) => {
    const bear = g === valley.bears
    const name = bear ? 'Black bear ' + bearKinds[i] : 'Elk ' + elkKinds[i]
    const root = joint(top, name + ' ' + (i + 1))
    // A shorter phone coat must not change the next calf’s markings.
    const coat = { mobile, palette, batch, random: randomStream(member.seed ^ 0x863a) }
    const model = bear ? blackBear(coat, root, bearKinds[i]) : elk(coat, root, elkKinds[i])
    const frame = frames[g][i], gaze = { side: 0, weight: 0 }
    root.userData.stance = frame.body
    const mark: WildlifeMark = { x: 0, z: 0, kind: bear ? 'bear' : 'elk', groupId: group.id }
    return { i, root, bear, model, frame, member, gaze, mark, distance: 0 }
  }))
  batch.build(top, palette.fur, palette.polished, !mobile, ground)
  const residents = actors.map(a => ({ ...a, ...movingShield(top, a.root) }))
  const guards = guardResidents(game, residents, data.size, mobile)
  const unmark = registerWildlifeMarkSource(emit => {
    if (faunaRange.value) for (const animal of residents) emit(animal.mark)
  })
  markStaticCurveTree(top)
  let disposed = false, last = NaN
  function* warm(): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* guards.warm()
  }
  const warmUp = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  const warming = typeof game.add === 'function'
  if (warming) game.add(warmUp, 'Alpine wildlife warm-up')

  function chooseDetail(range: number) {
    residents.sort((a, b) => a.distance - b.distance)
    const near = (mobile ? 6 : 9) * detail.value * range, middle = near * (faunaDetail.value ? 3.4 : 2)
    for (let i = 0; i < residents.length; i++) {
      const { root, distance } = residents[i]
      root.userData.level = distance < near * near && (!mobile || i < 5) ? 0 : distance < middle * middle ? 1 : 2
    }
  }

  /** Its joints as its frame has them. */
  function stand(a: typeof residents[number]) {
    // A cub climbs on its mother, and its feet are on her back.
    a.model.rig.tread = a.bear && a.i ? climb : ground
    applyCreaturePose(a.model.rig, a.member, a.frame.body)
    if ('jaw' in a.model) a.model.pose(a.frame.elk)
    else a.model.pose(a.frame.bear)
  }

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    guards.finishWarm()
    const first = !Number.isFinite(last)
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const range = faunaRange.value
    top.visible = range > 0
    // A paused camera can still fly up to a resting animal. Only draw
    // distance changes here. Keep every joint and the last footprint.
    if (!first && (game.isPaused || seconds <= last)) {
      for (const a of residents) {
        const hidden = !a.root.visible
        a.distance = eye.distanceToSquared(a.root.position)
        a.root.visible = a.distance < ((mobile ? 84 : 148) * range) ** 2
        // Out of sight only its frame was kept up, so it takes that pose once as it comes into view.
        if (hidden && a.root.visible) {
          const { x, y, z } = a.root.position
          stand(a)
          a.root.position.set(x, y, z)
          a.fit()
        }
      }
      chooseDetail(range)
      batch.sync()
      return
    }
    const dt = first ? 0 : seconds - last
    last = seconds
    const t = dayNow(), clock = herdClock(t, hourWhere(valley.sites.elk?.x ?? 0, data.size, t), effectiveDayLength())
    const vehicles = worldVehicles()
    for (const a of residents) {
      const { root, frame, gaze, i, mark } = a
      const p = frame.body
      watch(p, gaze, vehicles, data.size, dt)
      if (a.bear) bearPose(valley, i, t, i ? climb : ground, frame, gaze)
      else elkPose(valley, i, t, clock, ground, frame, gaze)
      mark.x = p.x
      mark.z = p.z
      mark.heading = p.yaw
      const x = nearestImage(p.x, eye.x, data.size), z = nearestImage(p.z, eye.z, data.size)
      a.distance = (eye.x - x) ** 2 + (eye.y - p.y) ** 2 + (eye.z - z) ** 2
      root.visible = a.distance < ((mobile ? 84 : 148) * range) ** 2
      if (root.visible || first) stand(a)
      root.position.set(x, p.y, z)
      if (root.visible || first) a.fit()
    }
    chooseDetail(range)
    guards.update(dt, seconds, vehicles, top.position)
    batch.sync()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    unmark()
    guards.dispose()
    if (warming) game.remove(warmUp)
    top.removeFromParent()
    batch.dispose()
    palette.dispose()
    top.userData.fauna = undefined
    retire(top)
    top.clear()
    residents.length = actors.length = 0
  }
  update(0)
  // The first bear and the first elk on the plan at the asked time, the bear on the room's clock and the
  // elk on its herd's, as a frame poses them (`meet.ts`): before the first frame the drawn pose is the
  // moment the world was built. The plan gives each its height, and a big animal keeps a vehicle off.
  const whereabouts = (animal: string, t: number) => {
    const herd = plan.groups.findIndex((_, i) => i !== valley.bears)
    const at = animal === 'black-bear' ? planWhereabouts(plan, valley.bears, 0, t, ground)
      : animal === 'elk' && herd >= 0 ? planWhereabouts(plan, herd, 0, herdClock(t, hourWhere(valley.sites.elk?.x ?? 0, data.size, t), effectiveDayLength()), ground)
        : undefined
    return at && { ...at, keep: MEET_BIG }
  }
  const handle = { valley, frames, update, dispose, whereabouts }
  top.userData.fauna = handle
  return handle
}

export const ALPINE_BIG_CAST = {
  id: 'alpine-big',
  matches: ALPINE_FAUNA_RECIPE.matches,
  create: createAlpineBig,
} as const
