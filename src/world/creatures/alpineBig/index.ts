import type * as THREE from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { defineParam } from '../../../../shared/params'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import { worldVehicles, type WorldPerson } from '../../people'
import { dayNow, effectiveDayLength } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { freezeMatrix } from '../../staticMatrix'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { TREE_STRIDE } from '../../terrain/forest'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { crownRadius } from '../bigfootTrail'
import { applyCreaturePose } from '../rig'
import { type WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, materials, randomStream } from '../worldFauna/sculpt'
import { guardResidents, movingShield } from './guards'
import { bearSteps } from './models/bear'
import { elkSteps } from './models/elk'
import { grovePassage } from './grovePassage'
import { makeRoom } from './passing'
import { bearKinds, elkKinds, planValley } from './plan'
import { bearPose, elkPose, herdClock, newFrame, prepareBear, type Frame, type Gaze } from './pose'
import { MEET_BIG, memberOf, planWay, planWhereabouts, type Whereabouts } from '../meet'

export { ALPINE_BIG_SOUNDS } from './pose'

const options = { scope: 'client' as const, group: 'World: Animals' }
const curiosity = defineParam({ ...options, id: 'fauna.valleyCuriosity', label: 'Elk and black bear attention range (m)',
  min: 0, max: 40, default: 18, step: 1 })
const detail = defineParam({ ...options, id: 'fauna.valleyDetail', label: 'Elk and black bear detail distance (scale)',
  min: .5, max: 2, default: 1, step: .1 })

/** How far a link's lens stands from an elk, and how wide the boughs of a fir are at its height, metres. */
const LENS_AWAY = 12, BOUGHS = 2.2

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
  const valley = planValley(ctx, isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:alpine-black-bears'))
  const { plan, elk: index, bears } = valley
  const frames = plan.groups.map(group => group.members.map(() => newFrame()))
  const group = plan.groups[index]
  if (!plan.groups.length) return { valley, frames, update() {}, dispose() {}, whereabouts: () => undefined }

  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const clockAt = (t: number) => herdClock(t, hourWhere(valley.sites.elk!.x, data.size, t), effectiveDayLength())
  const passing = group && makeRoom(group, clockAt, ground, data.size)
  const grove = bears >= 0 ? grovePassage(plan.groups[bears], ground, data.size) : undefined
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Sierra elk')
  freezeMatrix(top)
  const palette = materials(mobile), batch = new FaunaBatch()
  const actors = plan.groups.flatMap((band, g) => band.members.map((member, i) => {
    const frame = frames[g][i], gaze = { side: 0, weight: 0 }, bear = g === bears
    const name = bear ? 'Black bear ' + bearKinds[i] : 'Elk ' + elkKinds[i]
    const root = joint(top, name + ' ' + (i + 1))
    root.userData.stance = frame.body
    root.visible = false
    const mark: WildlifeMark = { x: 0, z: 0, kind: bear ? 'bear' : 'elk', groupId: band.id }
    return { i, root, frame, member, gaze, mark, bear }
  }))
  type Body = typeof actors[number] & { show: () => void } & ReturnType<typeof movingShield>
  const residents: Body[] = []
  let disposed = false, last = NaN
  // Keep Search and the map on the same clock as a visitor, even while the coats are being made.
  const unregister = registerWildlifeSource(visit => {
    if (!faunaRange.value) return
    for (const { frame: { body }, member: { spec }, bear } of actors) {
      visit(body.x, body.y + spec.scale * spec.species.legs[0].hipY, body.z,
        spec.scale * spec.species.radius, 4, bear ? 'black-bear' : 'elk', bear ? 'Black bear' : 'Elk', true, curiosity.value)
    }
  })
  const unmark = registerWildlifeMarkSource(emit => {
    if (faunaRange.value) for (const a of actors) emit(a.mark)
  })

  const guards = guardResidents(game, residents, data.size, mobile)
  batch.standIn(top, palette.fur, palette.polished, !mobile, 32, ground)
  markStaticCurveTree(top)
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    const poses: (() => void)[] = []
    for (const { i, root, member, bear, frame } of actors) {
      yield
      const coat = { mobile, palette, batch, random: randomStream(member.seed ^ 0x863a) }
      if (bear) {
        const model = yield* bearSteps(coat, root, bearKinds[i])
        const show = prepareBear(valley, i, ground, model)
        poses.push(() => show(frame))
      } else {
        const model = yield* elkSteps(coat, root, elkKinds[i])
        model.rig.tread = ground
        poses.push(() => {
          applyCreaturePose(model.rig, member, frame.body)
          model.pose(frame.elk, frame.body.feet)
        })
      }
    }
    yield* batch.buildSteps(top, palette.fur, palette.polished, !mobile, ground)
    for (const [slot, actor] of actors.entries()) {
      yield
      residents.push({ ...actor, show: poses[slot], ...movingShield(top, actor.root) })
    }
    guards.ready()
    markStaticCurveTree(top)
  })())
  function* warm(): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* guards.warm()
  }
  const warmUp = {
    precompileMeshes: warm, precompileQualityMeshes: warm,
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      await bodies.covered(yieldFrame, 'Building the elk and black bears')
      update(last)
    },
    dispose() {},
  }
  const warming = typeof game.add === 'function'
  if (warming) game.add(warmUp, 'Elk warm-up')

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    guards.finishWarm()
    const eye = camera.position, first = !Number.isFinite(last)
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const advancing = first || !(game.isPaused || seconds <= last)
    const dt = advancing && !first ? seconds - last : 0
    if (advancing) {
      last = seconds
      const t = dayNow(), vehicles = worldVehicles()
      const clock = group ? clockAt(t) : 0, route = passing?.advance(t, clock, vehicles)
      const family = grove?.advance(t, vehicles) ?? t
      for (const { i, frame, gaze, mark, bear } of actors) {
        const p = frame.body
        watch(p, gaze, vehicles, data.size, dt)
        if (bear) bearPose(valley, i, family, ground, frame, gaze, t)
        else {
          elkPose(valley, i, t, clock, ground, frame, gaze, route)
          passing.apply(i, t, frame, vehicles, route)
        }
        mark.x = p.x
        mark.z = p.z
        mark.heading = p.yaw
      }
    }
    if (!bodies.done) {
      if (game.worldInView) void bodies.sliced()
      return
    }
    const range = faunaRange.value, near = (mobile ? 6 : 9) * detail.value * range
    const middle = near * (faunaDetail.value ? 3.4 : 2)
    top.visible = range > 0
    for (const a of residents) {
      const { frame, root } = a
      const p = frame.body
      const x = nearestImage(p.x, eye.x, data.size), z = nearestImage(p.z, eye.z, data.size)
      const d = (eye.x - x) ** 2 + (eye.y - p.y) ** 2 + (eye.z - z) ** 2
      const hidden = !root.visible
      root.visible = d < ((mobile ? 84 : 148) * range) ** 2
      root.userData.level = d < near * near ? 0 : d < middle * middle ? 1 : 2
      if (root.visible && (advancing || hidden)) {
        a.show()
        root.position.set(x, p.y, z)
        a.fit()
      } else root.position.set(x, p.y, z)
    }
    guards.update(dt, seconds, top.position)
    batch.sync()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    bodies.drop()
    unregister()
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
  /** What the firs cost a lens: the part of its lines to the animal and to its herd, over the time a visitor may be looking, that passes under boughs. */
  function boughs(way: number, back: number, looks: NonNullable<Whereabouts['looks']>): number {
    if (!ctx.clear) return 0
    let own = 0, theirs = 0, all = 0, others = 0
    const sx = Math.sin(way) * back, sz = Math.cos(way) * back
    for (let i = 0; i < looks.length; i += 4) {
      const at = looks[i], ex = at.x + sx, ez = at.z + sz
      const crossed = (one: { x: number; z: number }) => {
        const dx = wrapDelta(ex, one.x, data.size), dz = wrapDelta(ez, one.z, data.size), steps = Math.max(2, Math.ceil(Math.hypot(dx, dz) / 1.5))
        for (let k = 0; k < steps - 1; k++) if (ctx.clear!(ex + dx * k / steps, ez + dz * k / steps, BOUGHS) === false) return true
        return false
      }
      all++
      if (crossed(at)) own++
      for (const one of at.herd ?? []) { others++; if (crossed(one)) theirs++ }
    }
    return 14 * own / all + (others ? 4 * theirs / others : 0)
  }
  /** The trees about the bears: where each stands, how far its boughs reach and how thick it is. */
  const canopy = (() => {
    const home = valley.sites.bears, near: { x: number; z: number; crown: number; stem: number }[] = []
    for (let i = 0; home && i < data.trees.length; i += TREE_STRIDE) {
      const x = data.trees[i], z = data.trees[i + 2], scale = data.trees[i + 3]
      if (Math.hypot(wrapDelta(home.x, x, data.size), wrapDelta(home.z, z, data.size)) < 50) near.push({ x, z, crown: crownRadius(data.trees[i + 4], scale), stem: scale + .3 })
    }
    return near
  })()
  /**
   * What the firs cost the bears' lens. They walk to and from the tree they rub on, and a lens that was clear of everything ten seconds on
   * opened behind its trunk (Pixel 11 Pro, 27 December 2026). So it is asked at every moment, and those just after the cover lifts count
   * most: no lens under a crown, whose boughs hang almost to the grass, and neither a trunk nor another crown before the bear.
   */
  function firs(way: number, back: number, looks: NonNullable<Whereabouts['looks']>): number {
    const ox = Math.sin(way) * back, oz = Math.cos(way) * back
    let sum = 0, all = 0
    for (let i = 0; i < looks.length; i += 2) {
      const at = looks[i], weight = i < 8 ? 3 : 1
      let worst = 0
      for (const tree of canopy) {
        // From the bear: how far along the line to the lens the tree stands, and how far off that line.
        const dx = wrapDelta(at.x, tree.x, data.size), dz = wrapDelta(at.z, tree.z, data.size)
        const along = Math.max(0, Math.min(1, (dx * ox + dz * oz) / (back * back))), off = Math.hypot(dx - ox * along, dz - oz * along)
        if (off >= tree.crown) continue
        const under = Math.hypot(dx, dz) < tree.crown
        if (Math.hypot(dx - ox, dz - oz) < tree.crown || along > 0 && off < tree.stem) { worst = 1; break }
        if (!under) worst = .7
      }
      sum += weight * worst
      all += weight
    }
    return 14 * sum / all
  }
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    if (disposed) return
    const bear = memberOf(animal, 'black-bear')
    if (bear !== undefined && grove) {
      const time = grove.at(t)
      const family = plan.groups[bears].members.map((_, i) => {
        const frame = newFrame()
        bearPose(valley, i, time, ground, frame, undefined, t)
        const { x, y, z, hx, hz } = frame.body
        return { x, y, z, hx, hz, tall: (i ? .56 : 1.14) * (1 + .64 * frame.bear.stand) }
      })
      if (!family[bear]) return
      // The family walks and a cub can be the one in front. Leave visitor
      // numbers on the ground grid. A ring of hearing places would turn
      // with the chosen animal and give two arrivals the same parking spot.
      return {
        ...family[bear], herd: family.filter((_, i) => i !== bear),
        keep: MEET_BIG, long: bear ? .95 : 1.95, company: 2, lensCost: firs, openly: true,
        about: () => ({ home: valley.sites.bears!.x, way: planWay(plan, bears, time, ground) }),
      }
    }
    const which = memberOf(animal, 'elk')
    if (!group || which === undefined) return
    const clock = clockAt(t), route = passing.at(t, clock)
    const at = planWhereabouts(route ?? plan, route ? 0 : index, which, clock, ground)
    if (!at) return
    const calf = which > 1
    return {
      ...at, keep: MEET_BIG, company: 1, within: curiosity.value > MEET_BIG ? curiosity.value : undefined,
      tall: calf ? 1.18 : which ? 2.1 : 2.85, long: calf ? 1.9 : 3.1,
      // Near enough to fill the picture, and with no fir's boughs across it: a trunk's own room is not theirs (27 December 2026).
      lensDistance: LENS_AWAY, lensCost: (way: number, back: number, looks: NonNullable<Whereabouts['looks']>) => boughs(way, back, looks),
      // At noon, when the shade of the firs is shortest.
      about: () => ({ home: valley.sites.elk!.x, hour: 12, way: planWay(route ?? plan, route ? 0 : index, clock, ground) }),
    }
  }
  const handle = { valley, frames, update, dispose, whereabouts }
  top.userData.fauna = handle
  try {
    if (!warming || game.worldInView === undefined) bodies.now()
    update(0)
    return handle
  } catch (error) {
    dispose()
    throw error
  }
}

export const ALPINE_BIG_CAST = {
  id: 'alpine-elk',
  matches: ({ settings }: Pick<WorldFaunaContext['data'], 'settings'>) =>
    isFeaturePermitted(resolveBiomeContext({ settings }), 'fauna:alpine-elk'),
  create: createAlpineBig,
} as const
