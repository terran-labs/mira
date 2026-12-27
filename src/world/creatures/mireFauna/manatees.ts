import { DoubleSide, Group } from 'three/webgpu'
import { mix, uniform, uv, vec3 } from 'three/tsl'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { worldLavaAltitude } from '../../../../shared/params'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { LateJob, orTakenBack, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import { worldVehicles, type WorldPerson } from '../../people'
import { seaSettled } from '../../seaLevel'
import { dayNow } from '../../sky/dayCycle'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { Gardeners } from '../waft/garden'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { FAMILY_BONES, lengths, manateeBody, manateeSkeleton } from './manateeBody'
import { animateManatee, NOTICE, poolTraffic, swim, swimmer } from './manateeRound'
import { poolSteps } from './manateeSite'
import { manateeVisitor } from './manateeVisitor'
import { chorus } from './motion'
import { frogSkin } from './skin'

export function manateeSteps(ctx: WorldFaunaContext, waft?: Gardeners) {
  return orTakenBack(made => build(made, ctx, waft))
}

function* build(made: { drop(): void }, ctx: WorldFaunaContext, waft?: Gardeners) {
  const { game, sampler, data } = ctx
  const { camera, scene } = game
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  let garden = waft?.route, water = worldLavaAltitude.value
  let home = yield* poolSteps(ctx, garden)
  const top = new Group(), far = new Group()
  top.name = 'Mire manatees'
  far.name = 'Manatee family'
  far.userData.level = 2
  const mobile = resolvedQualityProfile() === 'mobile'
  const palette = frogSkin(mobile), batch = new FaunaBatch()
  const night = uniform(0)
  const skin = palette.fur
  skin.name = 'Manatee skin'
  skin.side = DoubleSide
  skin.roughnessNode = mix(.56, .14, uv().x)
  skin.emissiveNode = vec3(.002, .008, .004).mul(uv().y).mul(night)
  const animals = lengths.map((_, age) => manateeSkeleton(age))
  const roots = animals.map(m => m.root)
  const poses = lengths.map(swimmer)
  const traffic: WorldPerson[] = []
  const visit = manateeVisitor()
  top.add(far, ...roots)
  scene.add(top)
  batch.standIn(top, skin, skin, false, FAMILY_BONES)
  const bodies = new LateJob(sculpt())
  function* sculpt(): Generator<SliceStep, void> {
    for (const m of animals) yield* manateeBody(batch, far, m, mobile)
    yield* batch.buildSteps(top, skin, skin, false)
    markStaticCurveTree(top)
  }

  let disposed = false, shown = NaN, last = -Infinity, afloat = false
  const liquid = (x: number, z: number) => Number.isFinite(ctx.liquidHeightAt(x, z))
  const warm = () => batch.warmMeshes(camera)
  const warmUp = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  const registered = typeof game.add === 'function'
  if (registered) game.add(warmUp, 'Mire manatees')
  const unregister = registerWildlifeSource(emit => {
    if (!home || !afloat) return
    for (const m of animals) {
      const p = m.root.position
      emit(home.x + p.x, p.y, home.z + p.z, lengths[m.age] * .6, 4, 'manatee', 'Mire manatee', true, NOTICE)
    }
  })

  // Tended mushrooms can move after a settings change. Wait through the
  // garden's settling interval, then use the new bank survey as a late joiner would.
  let pending: LateJob | undefined, absent = NaN
  function refresh() {
    const next = waft?.route
    if (!seaSettled() || (next === garden && water === worldLavaAltitude.value)) return
    if (garden && !next) {
      if (!Number.isFinite(absent)) absent = performance.now()
      if (performance.now() - absent < 300) return
    }
    absent = NaN
    garden = next
    water = worldLavaAltitude.value
    pending?.drop()
    home = undefined
    const grove = ctx.grove && ctx.garden ? { ...ctx.grove, grottos: ctx.garden.layout() } : ctx.grove
    pending = new LateJob((function* () {
      home = yield* poolSteps({ ...ctx, grove }, next)
      last = -Infinity
      for (const pose of poses) pose.last = -Infinity
    })())
    void pending.sliced()
  }

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    refresh()
    top.visible = afloat = false
    if (!home || worldSeaKind.value !== 1 || seaFrozen() || !seaSettled() ||
        home.water !== worldLavaAltitude.value || !liquid(home.x, home.z) || faunaRange.value <= 0) return
    // A survey can finish on a paused frame. Leave it covered until the
    // room clock can be sampled again, without booking a visit on a redraw.
    if (game.isPaused && Number.isFinite(shown) && !Number.isFinite(last)) return
    if (!bodies.done && game.worldInView) void bodies.sliced(1.5)
    const eye = camera.position
    top.position.set(nearestImage(home.x, eye.x, data.size), 0, nearestImage(home.z, eye.z, data.size))
    if (!Number.isFinite(last) || (!game.isPaused && seconds > last)) {
      const guest = roots[1].position
      if (!liquid(home.x + guest.x, home.z + guest.z)) return
      last = seconds
      shown = dayNow()
      night.value = chorus(shown, home.x, home.size)
      poolTraffic(home, worldVehicles(), traffic)
      const trip = game.isPaused ? undefined : visit(home, home.x + guest.x, home.z + guest.z, shown, traffic, liquid)
      for (const m of animals) {
        const p = swim(poses[m.age], home, m.age, shown, traffic, trip)
        if (!p.clear || !animateManatee(m, p, home, ground, ctx.liquidHeightAt)) {
          last = -Infinity
          return
        }
      }
    }
    afloat = true
    if (!bodies.done) return
    const range = faunaRange.value
    const distance = Math.hypot(top.position.x - eye.x, top.position.z - eye.z, home.water - eye.y)
    top.visible = distance < (mobile ? 75 : 120) * range
    far.visible = distance > 32 * range
    const near = (faunaDetail.value ? 12 : 7) * range
    for (const root of roots) {
      const p = root.position
      root.visible = true
      const close = Math.hypot(p.x + top.position.x - eye.x, p.z + top.position.z - eye.z, p.y - eye.y) < near
      root.userData.level = far.visible ? 2 : close ? 0 : 1
    }
    batch.sync()
    // The distant draw borrows all four skeletons. Batch.sync culls
    // individual roots behind the horizon, skipping their world matrices.
    // Keep those bones live whenever the family mesh itself is visible.
    if (far.visible) for (const root of roots) root.visible = true
  }

  function dispose() {
    if (disposed) return
    disposed = true
    bodies.drop()
    pending?.drop()
    unregister()
    if (registered) game.remove(warmUp)
    batch.dispose()
    top.removeFromParent()
    retire(top)
    palette.dispose()
  }
  made.drop = dispose
  const handle = { update, dispose, roots, bodies, triangles: batch.triangles, get home() { return home } }
  top.userData.fauna = handle
  update(0)
  return handle
}
