import type * as THREE from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { defineParam } from '../../../../shared/params'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { drain, LateJob, type SliceStep } from '../../../core/sliced'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import { worldVehicles, type WorldPerson } from '../../people'
import { dayNow, effectiveDayLength } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { freezeMatrix } from '../../staticMatrix'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { applyCreaturePose } from '../rig'
import { type WorldFaunaContext } from '../worldFauna'
import { keepsake } from '../keepsakes'
import { rankedHome } from '../returnHome'
import { planAhead, planned } from '../ahead'
import { allOf, homeSteps, type HomeRecipe, type Grounds } from '../home'
import type { CastMember } from '../cast'
import { at } from './habitat'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, materials, randomStream } from '../worldFauna/sculpt'
import { guardResidents, movingShield } from './guards'
import { bearSteps } from './models/bear'
import { elkSteps } from './models/elk'
import { grovePassage } from './grovePassage'
import { makeRoom } from './passing'
import { bearKinds, elkKinds, planValleySteps, type ValleyPlan } from './plan'
import { bearPose, elkPose, herdClock, newFrame, prepareBear, type Frame, type Gaze } from './pose'
import { MEET_BIG, memberOf, planWay, planWhereabouts, type Whereabouts } from '../meet'
import { roundsOf } from '../ways'
import { sameValue } from '../../terrain/groundTiles'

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

// The elk can use the whole detour grid. The bears walk from their
// rubbing tree to the den and the cubs circle behind their mother.
function grounds({ sites: { elk, bears } }: ValleyPlan): Grounds {
  const discs: [number, number, number][] = []
  if (elk) {
    const { x, z } = at(elk, 12)
    discs.push([x, z, 22])
  }
  if (bears) {
    const { x, z } = at(bears, 6)
    discs.push([x, z, 9])
  }
  return discs
}

export const VALLEY_HOME: HomeRecipe<ValleyPlan> = {
  family: 'alpine-elk',
  plan: ctx => planValleySteps(ctx, isFeaturePermitted(resolveBiomeContext({ settings: ctx.data.settings }), 'fauna:alpine-black-bears')),
  stands: (valley, untouched) => allOf(grounds(valley), untouched),
}

/** Where they live as the world was made, beside the deer: a piece or a stroke there sends them away, and nowhere else. */
const valleyHome = (ctx: WorldFaunaContext) => homeSteps({ ...ctx, arrival: undefined }, { ...VALLEY_HOME, stands: () => true })
/** That home, or the one that was looked for ahead with the same context. */
const valleyOf = (ctx: WorldFaunaContext) => drain(planned(ctx, 'alpine valley', () => valleyHome(ctx))).plan!

export function createAlpineBig(ctx: WorldFaunaContext) {
  const { game, data } = ctx
  const { scene, camera } = game
  const valley = valleyOf(ctx)
  const { plan, elk: index, bears } = valley
  const discs = grounds(valley)
  // The two groups share a batch, but losing the den must not take the elk or their marks with it.
  const elkHome = rankedHome(ctx, index < 0 ? [] : [true], () => [discs[0]])
  const bearHome = rankedHome(ctx, bears < 0 ? [] : [true], () => [discs[discs.length - 1]])
  const present = (bear: boolean) => (bear ? bearHome : elkHome).here
  const stays: NonNullable<CastMember['stays']> = (after, _spared, untouched) => {
    ctx = { ...after, arrival: undefined }
    const elkLeft = elkHome.check(ctx, untouched), bearsLeft = bearHome.check(ctx, untouched)
    if (elkLeft || bearsLeft) {
      for (const a of actors) if (!present(a.bear)) a.root.visible = false
      if (bodies.done) {
        guards.update(0, last, top.position)
        batch.sync()
      }
    }
    return true
  }
  /** The deer may have moved onto their valley, or off a better one: then they are made again there. */
  function reseat(now: WorldFaunaContext) {
    if (!sameValue(valleyOf(now).sites, valley.sites)) return false
    stays(now, () => false, () => false)
  }
  const round = () => ({ sites: valley.sites, plan: roundsOf(plan), elk: elkHome.reserved, bears: bearHome.reserved })
  function* homes() { yield* elkHome.grounds(); yield* bearHome.grounds() }
  const frames = plan.groups.map(group => group.members.map(() => newFrame()))
  const group = plan.groups[index]
  if (!plan.groups.length) return { valley, frames, stays: () => true, reseat, update() {}, dispose() {}, whereabouts: () => undefined, grounds: homes, round }

  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const clockAt = (t: number) => herdClock(t, hourWhere(valley.sites.elk!.x, data.size, t), effectiveDayLength())
  const passing = group && makeRoom(group, clockAt, ground, data.size)
  const grove = bears >= 0 ? grovePassage(plan.groups[bears], ground, data.size) : undefined
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Sierra elk')
  freezeMatrix(top)
  const palette = keepsake('coat', () => materials(mobile)), batch = new FaunaBatch()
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
      if (!present(bear)) continue
      visit(body.x, body.y + spec.scale * spec.species.legs[0].hipY, body.z,
        spec.scale * spec.species.radius, 4, bear ? 'black-bear' : 'elk', bear ? 'Black bear' : 'Elk', true, curiosity.value)
    }
  })
  const unmark = registerWildlifeMarkSource(emit => {
    if (faunaRange.value) for (const a of actors) if (present(a.bear)) emit(a.mark)
  })

  const guards = guardResidents(game, residents, data.size, mobile)
  batch.standIn(top, palette.fur, palette.polished, !mobile, 32, ground)
  markStaticCurveTree(top)
  const shapes = actors.map(({ i, bear }) => `${bear ? 'bear' : 'elk'} ${i}`)
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    const poses: (() => void)[] = []
    for (const [slot, { i, root, member, bear, frame }] of actors.entries()) {
      yield
      const coat = { mobile, palette, batch, random: randomStream(member.seed ^ 0x863a) }
      if (bear) {
        const model = yield* batch.alikeSteps(shapes[slot], () => bearSteps(coat, root, bearKinds[i]))
        const show = prepareBear(valley, i, ground, model)
        poses.push(() => show(frame))
      } else {
        const model = yield* batch.alikeSteps(shapes[slot], () => elkSteps(coat, root, elkKinds[i]))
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
  // Made again after a brush stroke (#542), they wear the shapes they had, and nobody sees the herd go and come.
  const worn = batch.expect(shapes)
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
    if (elkHome.arrive()) last = NaN
    if (bearHome.arrive()) last = NaN
    guards.finishWarm()
    const eye = ctx.game.camera.position, first = !Number.isFinite(last)
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const advancing = first || !(game.isPaused || seconds <= last)
    const dt = advancing && !first ? seconds - last : 0
    if (advancing) {
      last = seconds
      const t = dayNow(), vehicles = worldVehicles()
      const clock = group ? clockAt(t) : 0, route = passing?.advance(t, clock, vehicles)
      const family = grove?.advance(t, vehicles) ?? t
      for (const { i, frame, gaze, mark, bear } of actors) {
        if (!present(bear)) continue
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
      root.visible = !!present(a.bear) && d < ((mobile ? 84 : 148) * range) ** 2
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
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    if (disposed) return
    const bear = memberOf(animal, 'black-bear')
    if (bear !== undefined && grove && bearHome.here) {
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
        keep: MEET_BIG, long: bear ? .95 : 1.95, company: 2, uprightAlone: true, openly: true, close: { wide: 47, upright: 62 },
        // Their round is the room's clock and not the sun's, so the hour is free. At one o'clock the bear that is met stands in the
        // sun at 95 in 100 moments, in three worlds; at ten she was in the firs' shade in public Alpine (28 December 2026).
        about: () => ({ home: valley.sites.bears!.x, hour: 13, way: planWay(plan, bears, time, ground) }),
      }
    }
    const which = memberOf(animal, 'elk')
    if (!elkHome.here || !group || which === undefined) return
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
  const handle = { valley, frames, stays, reseat, update, dispose, whereabouts, grounds: homes, round }
  top.userData.fauna = handle
  try {
    if (!warming || worn || game.worldInView === undefined) bodies.now()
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
  ahead: (ctx: WorldFaunaContext) => planAhead(ctx, 'alpine valley', () => valleyHome(ctx)),
} as const
