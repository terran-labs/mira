import { GreetingReply } from '../greeting'
import { AdditiveBlending, Mesh, MeshBasicNodeMaterial, PlaneGeometry, Vector2, Vector3, type Object3D } from 'three/webgpu'
import { positionGeometry, uniform } from 'three/tsl'
import { VISIT_FAR, type CreatureEvent } from '../../../../shared/creatureEvents'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { FarGroup } from '../../../core/farGroup'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, orTakenBack, type SliceStep } from '../../../core/sliced'
import { applyCurve, markStaticCurveTree } from '../../curve'
import { worldVehicles } from '../../people'
import { seaSettled } from '../../seaLevel'
import { dayNow } from '../../sky/dayCycle'
import type { GrottoSite } from '../../terrain/Grottos'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { Arrival } from '../arrival'
import { homeOf, homeSteps, staysHome } from '../home'
import { keepsake } from '../keepsakes'
import { memberOf, type Whereabouts } from '../meet'
import { nearArrival } from '../residentBuild'
import type { WorldFaunaContext } from '../worldFauna'
import { bodySteps, type createBody } from './body'
import { WAFT_HOME } from './plant'
import { CROWN_HEIGHT } from './rig'
import { COMPANION, gardenRouteSteps, type gardenRoute } from './route'

// A tilted disc can disappear into a ridge, cutting the light in a
// straight line. Follow the drawn terrain on its own cell diagonals.
// Only the centre of the falloff moves between grid crossings.
function groundLight(ctx: WorldFaunaContext, light: ReturnType<typeof createBody>['light'], which: number) {
  const { drawnGround, sampler } = ctx
  const cell = ctx.data.cell || .5, radius = 2.75
  const pitch = cell / 2 ** Math.max(0, Math.round(Math.log2(cell / .5)))
  const count = 2 * (Math.ceil(radius / pitch) + 1)
  const geometry = new PlaneGeometry(count * pitch, count * pitch, count, count)
  geometry.rotateX(-Math.PI / 2)
  const vertices = geometry.getAttribute('position')
  const patch = { spacing: 0, relief: 0, morph: 0 }
  const lit = keepsake('ground light ' + which, () => {
    const centre = uniform(new Vector2()), strength = uniform(0)
    const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending,
      polygonOffset: true, polygonOffsetFactor: -2 })
    const delta = positionGeometry.xz.sub(centre)
    const fade = delta.dot(delta).div(radius * radius).oneMinus().max(0)
    mat.colorNode = light
    mat.opacityNode = fade.mul(fade).mul(strength)
    applyCurve(mat)
    return { mat, centre, strength, dispose() { mat.dispose() } }
  }, light), { mat, centre, strength } = lit
  const pool = new Mesh(geometry, mat)
  pool.name = 'Waft ground light'
  pool.frustumCulled = false
  let lastX = NaN, lastZ = NaN
  function follow(point: Vector3, height: number) {
    const x = Math.round(point.x / pitch) * pitch, z = Math.round(point.z / pitch) * pitch
    centre.value.set(point.x - x, point.z - z)
    strength.value = Math.min(.21, 1.6 / Math.max(1, (point.y - height) ** 2))
    const changed = drawnGround?.patchAt(x, z, count * pitch / 2, patch)
    if (!changed && x === lastX && z === lastZ) return
    lastX = x
    lastZ = z
    pool.position.set(x, 0, z)
    const surface = drawnGround ?? sampler
    const lift = .006 + .033 * patch.morph
    for (let i = 0; i < vertices.count; i++) {
      vertices.setY(i, surface.heightAt(x + vertices.getX(i), z + vertices.getZ(i)) + lift)
    }
    vertices.needsUpdate = true
    geometry.computeBoundingSphere()
  }
  return { pool, follow, dispose() { geometry.dispose(); lit.dispose() } }
}

/** The two gardeners share the same geometry and a path. The botanical
 * layout and the mushrooms' physics belong to Grottos. */
export function createGardener(ctx: WorldFaunaContext): Gardeners {
  return drain(gardenerSteps(ctx))
}

export interface Gardeners {
  update(seconds: number): void
  dispose(): void
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  root?: Object3D
  readonly route?: ReturnType<typeof gardenRoute>
  /** Whether a brush stroke leaves them at their work (cast.ts). */
  stays?(ctx: WorldFaunaContext): boolean | undefined
  round(): unknown
}

/** `createGardener`, a piece at a time (#866). Closed early, it takes back what it had made. */
export const gardenerSteps = (ctx: WorldFaunaContext): Generator<SliceStep, Gardeners> => orTakenBack(made => build(made, ctx))

function* build(made: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, Gardeners> {
  const { data, game, sampler, garden } = ctx
  if (!garden) return { update() {}, dispose() {}, stays: () => true as const, round: () => undefined }
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const levels = [mobile ? 'phone' : 'near', 'middle', 'far'] as const
  const first = yield* bodySteps(data.seed, levels)
  made.drop = () => { garden.tend([]); first.dispose() }
  const second = yield* bodySteps(data.seed ^ COMPANION, levels, false, first.shapes)
  made.drop = () => { garden.tend([]); first.dispose(); second.dispose() }
  second.root.name = 'Waft companion'
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  // The world as it was at the last stroke. The groves may be laid anew long after they were mounted, and then they choose on this one.
  let now = ctx, moved = false
  const water = (x: number, z: number) => now.grove ? now.grove.waterAt(x, z, now.data) : now.liquidHeightAt(x, z)
  // The groves as they were laid. A brush stroke changes which of them stand, and is no change of layout (`stays` answers for it).
  const laid = () => garden.laid?.() ?? garden.layout()
  let living = yield* homeSteps(ctx, WAFT_HOME)
  yield
  let sites: ReturnType<typeof garden.layout> | undefined
  let settling: { layout: ReturnType<typeof garden.layout>; until: number } | undefined
  let active: ReturnType<typeof gardenRoute> | undefined
  let last = NaN, held = dayNow(), pending = true, located = false, disposed = false
  let visit: CreatureEvent | undefined

  // Take the groves as they are laid now, and go to work at the home chosen among them.
  function* settle(layout: readonly GrottoSite[]) {
    sites = layout
    const { plan } = living
    active = plan && (!plan.planted || garden!.plantGarden?.(plan.site)) ? yield* gardenRouteSteps(data.seed, data.settings.look, plan, ground, water) : undefined
    // Ground dug away under their bed: they work in a wild grove now, and nobody keeps the old one.
    if (!plan?.planted) garden!.plantGarden?.()
    garden!.tend(active?.plants ?? [])
  }

  // A visit or Search can ask before the first frame of a new layout.
  const currentRoute = () => {
    if (disposed) return
    const layout = laid()
    if (sites !== layout) {
      if (sites && garden.plantGarden && ctx.grove && layout.length) {
        // Grottos have already removed the old caps. Don't send Search
        // there or survey every intermediate position of a dragged slider.
        if (settling?.layout !== layout) {
          settling = { layout, until: performance.now() + 250 }
          garden.tend([])
          active = undefined
          visit = undefined
        }
        if (!seaSettled() || performance.now() < settling.until) return
        // A late joiner starts with these grottos, today's water and an
        // unclaimed arrival. Keep the mounted capybaras on their own plan.
      }
      if (sites) {
        const grove = now.grove && { waterAt: now.grove.waterAt, grottos: layout }
        living = homeOf({ ...now, grove, asMade: now.asMade && { ...now.asMade, grove }, arrival: new Arrival(now.data, now.sampler, now.clear) }, WAFT_HOME)
        moved = true
      }
      settling = undefined
      drain(settle(layout))
      visit = undefined
      located = false
      pending = true
    }
    return active
  }
  yield* settle(laid())
  yield

  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    // The first gardener answers to `waft`, the other to `waft:1`.
    const which = memberOf(animal, 'waft')
    if (which !== 0 && which !== 1) return
    const route = currentRoute()
    if (!route) return
    // The link opens on the undisturbed round. Copy both positions
    // before another query reuses the two poses.
    const pair = route.pairAt(t, [], data.size), one = pair[which], two = pair[1 - which]
    const { x, z } = one.position, y = ground(x, z)
    return {
      x, y, z, hx: Math.sin(one.yaw), hz: Math.cos(one.yaw), tall: one.position.y + CROWN_HEIGHT - y,
      herd: [{ x: two.position.x, z: two.position.z }],
      about() {
        const { eye, entry, caps } = route
        const aim = caps[0].clone().lerp(caps[1], .5)
        aim.y += .91
        return { home: route.site.x, hour: 13, way: [], view: {
          entry: { ...entry }, eye: { x: eye.x, y: ground(eye.x, eye.z) + 1.63, z: eye.z }, aim,
        } }
      },
    }
  }

  const residents = [first, second].map((body, i) => {
    const { pool, follow, dispose } = groundLight(ctx, body.light, i)
    body.inner.visible = body.mantle.visible = pool.visible = false
    registerAcrossWater(pool, 'above')
    markStaticCurveTree(body.root)
    scene.add(body.root, pool)
    return { body, pool, follow, dispose, point: new Vector3(), patch: new Vector3(), light: 0, reply: new GreetingReply('waft', i) }
  })
  const gardenRange = 130
  const away = (eye: { x: number; z: number }) => {
    const site = active?.site
    return site ? wrapDistance(eye.x, eye.z, site.x, site.z, data.size) : Infinity
  }
  const sight = () => gardenRange * faunaRange.value
  // Allow a full second of travel at the entry speed limit, plus 10 m
  // for the chase camera. Check the whole flight in, including seam copies.
  const approach = () => sight() + 60
  const warm = () => residents.flatMap(({ body, pool }) => [body.inner, body.mantle, pool])
  // The gardeners share two body shaders. Request both on one hidden Waft
  // before fleet staging, otherwise its eyes and hands hold up entry (#1647).
  const warming = {
    precompileLongestMeshes: () => [first.mantle, first.inner],
    precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {},
    farGroups: () => [far],
  }
  // A distant landing can leave both gardeners and their lights together.
  // A visit, a fast arrival or a nearby saved position still waits for them.
  const far = new FarGroup('Waft gardeners', warm, away, eye => away(eye) <= approach(), 'hidden', gardenRange,
    { inSight: () => nearArrival(game, away, approach()), sight })
  game.add(warming, 'Waft warm-up')

  function update(seconds: number) {
    const route = currentRoute()
    // Track the room even out of view. A free camera can arrive while
    // paused, when the last pose we drew here may be minutes out of date.
    if (!Number.isFinite(last) || (!game.isPaused && last !== seconds)) {
      last = seconds
      held = dayNow()
      located = false
      pending = true
    }
    const eye = camera.position
    const range = faunaRange.value
    const near = route && far.mayDraw(eye) && away(eye) < sight()
    const visitors = near && pending && route ? worldVehicles() : undefined
    if (visitors && route) visit = route.welcome(held, visitors, data.size)
    const poses = visitors && route ? route.follow(held, visitors, data.size, visit) : undefined
    if (poses) { pending = false; located = true }
    for (const [i, resident] of residents.entries()) {
      const { body, point, pool, follow, patch } = resident
      const { root, task, inner, mantle } = body
      inner.visible = mantle.visible = pool.visible = !!near
      if (!near) {
        garden!.lantern(0, 0, 0, 0, i)
        continue
      }
      if (poses) {
        const now = poses[i]
        point.copy(now.position)
        patch.copy(now.patch)
        task.cap.copy(now.cap)
        task.dome = now.dome
        task.yaw = now.yaw
        task.look = now.look
        task.turn = now.turn
        task.tending = now.tending
        task.descent = now.descent
        task.dripAge = now.dripAge
        task.dripSide = now.dripSide
        task.approach = now.approach
        task.turnLag = now.turnLag
        const hello = resident.reply.sample(held, point, data.size, !!visit || !!now.greeting || !!now.waiting)
        task.greeting = Math.max(now.greeting ?? 0, hello)
        // Bow while tending. The working hand stays on its mushroom.
        task.wave = Math.max(now.wave ?? 0, hello * (1 - now.tending))
        task.waiting = now.waiting
        root.rotation.y = now.yaw
      }
      root.position.set(nearestImage(point.x, eye.x, data.size), point.y, nearestImage(point.z, eye.z, data.size))
      const distance = root.position.distanceTo(eye)
      const level = distance < (faunaDetail.value ? 22 : 10) * range ? 0 : distance < 55 * range ? 1 : 2
      if (poses) {
        const pulse = body.pose(held, level)
        resident.light = Math.min(.86, poses[i].warmth + .36 * pulse * task.tending)
      } else if (root.userData.level !== level) body.setLevel(level)
      follow(root.position, ground(point.x, point.z))
      garden!.lantern(nearestImage(patch.x, eye.x, data.size), patch.y, nearestImage(patch.z, eye.z, data.size),
        resident.light, i)
    }
  }
  // A bot can reach the garden while the camera is across the world.
  // Sample the round once for nearby queries without posing either skin
  // or letting a query propose a visit on a driver's behalf.
  function locate(x?: number, z?: number, range?: number, wrap?: number) {
    // A distant garden can be visited. With animals switched off the
    // visitor would find nobody there.
    if (!(faunaRange.value > 0)) return
    const route = currentRoute()
    if (!route) return
    // Allow for the stand, the drift beyond its caps and the wildlife buffer.
    if (x != null && z != null && range != null &&
      wrapDistance(x, z, route.site.x, route.site.z, wrap ?? 0) > range + 24) return
    if (!located) {
      const poses = route.pairAt(held, worldVehicles(), data.size, visit)
      for (let i = 0; i < residents.length; i++) residents[i].point.copy(poses[i].position)
      located = true
    }
    return route
  }
  const unregister = registerWildlifeSource((emit, x, z, range, wrap) => {
    const route = locate(x, z, range, wrap)
    if (!route) return
    for (const { point } of residents) emit(point.x, point.y, point.z, route.radius, undefined, 'waft', 'Waft gardeners', true, VISIT_FAR)
  })
  // Follow the same gardener through every exchange of caps.
  const mark: WildlifeMark = { kind: 'waft', x: 0, z: 0 }
  const unmark = registerWildlifeMarkSource(emit => {
    if (!locate()) return
    const { point } = residents[0]
    mark.x = point.x
    mark.z = point.z
    emit(mark)
  })
  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    unmark()
    garden!.tend([])
    far.dispose()
    game.remove(warming)
    for (const [i, { body, pool, dispose }] of residents.entries()) {
      garden!.lantern(0, 0, 0, 0, i)
      unregisterAcrossWater(pool)
      pool.removeFromParent()
      retire(body.root, pool)
      dispose()
      body.dispose()
    }
  }
  // Whoever noted what the first plan read knows nothing of a home chosen since: a stroke on that ground has them made afresh.
  const stays = (next: WorldFaunaContext) => {
    now = next
    return staysHome(next, WAFT_HOME, living) ?? (moved ? false : undefined)
  }
  return { update, dispose, whereabouts, stays, round: () => living.plan, root: first.root, get route() { return currentRoute() } }
}
