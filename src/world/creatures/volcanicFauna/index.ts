import type * as THREE from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { defineParam } from '../../../../shared/params'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { orTakenBack, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import { worldVehicles, type WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainData } from '../../terrain/generate'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { creatureRoom } from '../events'
import { fireLightFor } from '../fireLight'
import { memberOf, planWay, planWhereabouts, type Whereabouts } from '../meet'
import type { CreatureMember, CreaturePlan } from '../plan'
import { applyCreaturePose } from '../rig'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, randomStream } from '../worldFauna/sculpt'
import { guardResidents, type Resident } from './guards'
import { createTinyEvadeState, stepTinyFlyerEvade } from '../tinyYield'
import { basaltTortoiseSteps, cinderMothSteps, volcanicMaterials } from './models'
import { homeAhead, homeSteps, staysHome } from '../home'
import { roundsOf } from '../ways'
import { keepsake } from '../keepsakes'
import { TORTOISES, TORTOISE_SIZE } from './plan'
import { newFamilyPose, volcanicPose, type FamilyPose, type Visitor } from './pose'

const cosmetic = { scope: 'client' as const, group: 'World: Animals', default: 1, step: .05 }
const glow = defineParam({ ...cosmetic, id: 'fauna.volcanicGlow', label: 'Volcanic animal glow', min: 0, max: 2 })
const beat = defineParam({ ...cosmetic, id: 'fauna.cinderBeat', label: 'Cinder moth wing speed', min: .5, max: 1.5 })
const interest = defineParam({ ...cosmetic, id: 'fauna.tortoiseLook', label: 'Tortoise curiosity range', min: 0, max: 2 })

/** How near a visitor has to be for a tortoise to look at them, metres. */
const looks = () => 13 * interest.value

/** How tall a tortoise of size 1 stands with its head up, metres: measured on the drawn animal, 25 December 2026. */
const TORTOISE_TALL = 1.11

interface FamilyHandle {
  plan?: CreaturePlan
  frames?: FamilyPose[]
  update(seconds: number): void
  dispose(): void
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  stays(ctx: WorldFaunaContext): true | undefined
  round(): unknown
}

function notice(frame: FamilyPose, visitor: Visitor, vehicles: readonly WorldPerson[], size: number,
  t: number, dt: number, room: boolean) {
  const p = frame.body
  const range = looks()
  let best = range * range, side = 0
  for (const v of vehicles) {
    const dx = wrapDelta(p.x, v.x, size), dz = wrapDelta(p.z, v.z, size)
    const d = dx * dx + dz * dz + (p.y - v.y) ** 2
    if (!(d < best)) continue
    best = d
    side = (dz * p.hx - dx * p.hz) / Math.sqrt(1 + d)
  }
  const weight = range > 0 ? Math.min(1, 2 * (1 - best / (range * range))) : 0
  // In a room a glance can follow a vehicle, but the herd's timetable belongs
  // to everyone, including late arrivals. Only offline can a pass delay it.
  if (room) visitor.stoppedAt = undefined
  else if (weight > .5 && visitor.attention <= .5 && p.moving &&
    (visitor.stoppedAt === undefined || t - visitor.stoppedAt > 15)) visitor.stoppedAt = t
  const ease = 1 - Math.exp(-3 * dt)
  visitor.attention += (weight - visitor.attention) * ease
  visitor.side += (side - visitor.side) * ease
}

function* build(made: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, FamilyHandle> {
  const { game, sampler, data } = ctx
  const { scene, camera } = game
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const living = yield* homeSteps(ctx, TORTOISES), { plan } = living, stays = (now: WorldFaunaContext) => staysHome(now, TORTOISES, living)
  const round = () => plan && roundsOf(plan)
  if (!plan) return { update() {}, dispose() {}, stays, round }
  yield
  const group = plan.groups[0], home = group.stops[0], firstSight = ctx.arrival?.firstSight('basalt tortoises') ?? 0
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Volcanic wildlife')
  freezeMatrix(top)
  const palette = keepsake('coat', () => volcanicMaterials(mobile)), batch = new FaunaBatch()
  const coat = { mobile, batch, palette, random: randomStream(data.seed ^ 0x863) }
  // Until `dispose` can take it all back.
  made.drop = () => {
    top.removeFromParent()
    batch.dispose()
    palette.dispose()
    retire(top)
    top.clear()
  }
  yield
  const tortoise = function* (member: CreatureMember, i: number) {
    const root = joint(top, 'Basalt tortoise ' + (i + 1))
    root.scale.setScalar(member.spec.scale)
    const model = yield* batch.alikeSteps(`tortoise ${i}`, () => basaltTortoiseSteps(coat, root, i))
    model.rig.tread = land
    const frame = newFamilyPose(), visitor: Visitor = { attention: 0, side: 0 }
    root.userData.stance = frame.body
    const light = fireLightFor(root, sampler, .65*member.spec.scale, game.renderer, ctx.lavaBanks, top.position)
    return { root, model, member, frame, visitor, light }
  }
  const moth = function* (pose: FamilyPose['moths'][number], n: number) {
    const wing = joint(top, 'Cinder moth ' + (n + 1)), variant = n % 4
    wing.scale.setScalar(pose.scale)
    const model = yield* batch.alikeSteps(`moth ${variant}`, () => cinderMothSteps(coat, wing, variant))
    return { root: wing, model, pose, evade: createTinyEvadeState(n), light: fireLightFor(wing, sampler, 0, game.renderer, ctx.lavaBanks, top.position) }
  }
  type Family = ReturnType<typeof tortoise> extends Generator<unknown, infer T> ? T : never
  type Moth = ReturnType<typeof moth> extends Generator<unknown, infer T> ? T : never
  const families: (Family & { moths: Moth[] })[] = []
  for (const [i, member] of group.members.entries()) {
    const one = yield* tortoise(member, i), moths: Moth[] = []
    yield
    for (const [j, pose] of one.frame.moths.entries()) { moths.push(yield* moth(pose, 2 * i + j)); yield }
    families.push({ ...one, moths })
  }
  yield* batch.buildSteps(top, palette.fur, palette.polished, !mobile, land)
  const residents: Resident[] = []
  for (const [i, { root, model, member, frame, moths }] of families.entries()) {
    volcanicPose(plan, i, 0, 12, () => 0, frame)
    applyCreaturePose(model.rig, member, frame.body)
    const bounds = batch.fitEllipsoid(root, [0, -.75, .75].map(yaw => () =>
      model.pose({ ...frame.look, reach: 1, pitch: -.45, yaw, tuck: 0 })))!
    residents.push({ root, bounds, moth: false })
    for (const wing of moths) {
      const fit = batch.fitEllipsoid(wing.root, [-1, 0, 1].map(stroke => () =>
        wing.model.pose({ ...wing.pose.wings, beat: stroke, spread: 1 })), .025)!
      residents.push({ root: wing.root, bounds: fit, moth: true, yields: true })
    }
    yield
  }
  const guards = guardResidents(game, residents, data.size, mobile, looks)
  markStaticCurveTree(top)
  let disposed = false, last = 0, shown = NaN
  function* warm(): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* guards.warm()
  }
  const warmUp = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  game.add(warmUp, 'Volcanic wildlife warm-up')

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    guards.finishWarm()
    const initialized = Number.isFinite(shown)
    // Paused, nobody moves, but the camera may: which animals show, and how finely, still follows it.
    const frozen = initialized && (game.isPaused || seconds <= last)
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const dt = initialized && !frozen ? seconds - last : 0
    if (!frozen) {
      last = seconds
      const roomTime = dayNow()
      if (!initialized || dt > .6 || Math.abs(roomTime - shown) >= 20) shown = roomTime
      else shown += dt * (1 + Math.max(-.5, Math.min(.5, (roomTime - shown - dt) * .5)))
    }
    const hour = hourWhere(home.x, data.size, shown), vehicles = worldVehicles(), room = !!creatureRoom()
    const tileX = nearestImage(home.x, eye.x, data.size) - home.x
    const tileZ = nearestImage(home.z, eye.z, data.size) - home.z
    if (tileX !== top.position.x || tileZ !== top.position.z) {
      top.position.set(tileX, 0, tileZ)
      top.updateMatrix()
      top.updateMatrixWorld(true)
    }
    const range = faunaRange.value
    top.visible = range > 0
    if (!frozen) for (let i = 0; i < families.length; i++) {
      const { member, model, frame, moths, visitor } = families[i]
      notice(frame, visitor, vehicles, data.size, shown, dt, room)
      volcanicPose(plan!, i, shown, hour, land, frame, visitor, glow.value, beat.value)
      applyCreaturePose(model.rig, member, frame.body)
      model.pose(frame.look, frame.body)
      for (let j = 0; j < moths.length; j++) {
        const wing = moths[j], p = wing.pose, evade = wing.evade
        stepTinyFlyerEvade(evade, p.x, p.y, p.z, vehicles, dt, data.size)
        p.x += evade.ox
        p.y += evade.oy
        p.z += evade.oz
        let yaw = p.yaw
        if (evade.flare > 0.01) {
          const flare = evade.flare
          p.wings.spread = Math.max(p.wings.spread, Math.min(1, flare * 1.6))
          const burst = Math.sin(shown * (32 + j * 4 + i) * beat.value)
          p.wings.beat = p.wings.beat * (1 - flare) + burst * flare
          p.wings.sweep = Math.cos(shown * (32 + j * 4 + i) * beat.value) * flare + (p.wings.sweep ?? 0) * (1 - flare)
          if (evade.ox * evade.ox + evade.oz * evade.oz > 0.0025) {
            const dartYaw = Math.atan2(-evade.oz, evade.ox)
            const diff = Math.atan2(Math.sin(dartYaw - yaw), Math.cos(dartYaw - yaw))
            yaw += diff * flare
            p.yaw = yaw
          }
        }
        wing.root.position.set(p.x, p.y, p.z)
        wing.root.rotation.set(p.bank, yaw, 0, 'YXZ')
        wing.model.pose(p.wings)
      }
    }
    // Each near animal needs a second draw for gloss. Reserve three extra
    // draws on phones and give them to the closest animals.
    for (const resident of residents) {
      const { root } = resident, p = root.position
      root.userData.distance = (eye.x - p.x - tileX) ** 2 + (eye.y - p.y) ** 2 + (eye.z - p.z - tileZ) ** 2
    }
    residents.sort((a, b) => a.root.userData.distance - b.root.userData.distance)
    let extra = mobile ? 3 : residents.length
    for (const { root, moth } of residents) {
      const d = root.userData.distance
      root.visible = range > 0 && d < Math.max((mobile ? 85 : 145) * range * (moth ? .36 : 1), moth ? 0 : firstSight) ** 2
      const near = (mobile ? 4 : 6) * range * (moth ? .5 : 1)
      // Down to about 60 pixels tall on a phone held upright, at every level: the far shape is for less than that.
      const middle = near * (faunaDetail.value ? 4 : mobile ? 3 : 2)
      if (d < near * near && extra > 0) {
        root.userData.level = 0
        extra--
      } else root.userData.level = d < middle * middle ? 1 : 2
    }
    if (top.visible) for (const family of families) {
      if (family.root.visible) family.light(dt)
      for (const wing of family.moths) if (wing.root.visible) wing.light(dt)
    }
    if (!frozen) guards.update(dt, seconds, vehicles, top.position)
    batch.sync()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    game.remove(warmUp)
    guards.dispose()
    top.removeFromParent()
    batch.dispose()
    palette.dispose()
    top.userData.fauna = undefined
    retire(top)
    top.clear()
    families.length = residents.length = 0
  }
  update(0)
  /** For `?meet=tortoise`: the largest, at the head of the file. A link asks before anybody has passed, so its timetable is the plan's own. */
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    const which = disposed ? undefined : memberOf(animal, 'tortoise'), at = which === undefined ? undefined : planWhereabouts(plan, 0, which, t, land)
    return at && { ...at, tall: TORTOISE_TALL * group.members[which!].spec.scale, about: () => ({ home: at.x, way: planWay(plan!, 0, t, land) }) }
  }
  const handle = { update, dispose, plan, frames: families.map(f => f.frame), whereabouts, stays, round }
  top.userData.fauna = handle
  return handle
}

/** A piece at a time (#866). */
const volcanicFaunaSteps = (ctx: WorldFaunaContext) => orTakenBack(made => build(made, ctx))

export const VOLCANIC_CAST = {
  id: 'volcanic-cast',
  matches: ({ settings }: Pick<TerrainData, 'settings'>) =>
    isFeaturePermitted(resolveBiomeContext({ settings }), 'fauna:volcanic-cast'),
  create: volcanicFaunaSteps,
  ahead: homeAhead(TORTOISES),
  arrival: TORTOISE_SIZE,
} as const
