import { AdditiveBlending, Mesh, MeshBasicNodeMaterial, PlaneGeometry, Vector2, Vector3, type Object3D } from 'three/webgpu'
import { positionGeometry, uniform } from 'three/tsl'
import { VISIT_FAR, type CreatureEvent } from '../../../../shared/creatureEvents'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, orTakenBack, type SliceStep } from '../../../core/sliced'
import { applyCurve, markStaticCurveTree } from '../../curve'
import { worldVehicles } from '../../people'
import { seaSettled } from '../../seaLevel'
import { dayNow } from '../../sky/dayCycle'
import type { GrottoSite } from '../../terrain/Grottos'
import { materializationPointOf } from '../../terrain/spawn'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { Arrival } from '../arrival'
import { memberOf, type Whereabouts } from '../meet'
import type { WorldFaunaContext } from '../worldFauna'
import { bodySteps, type createBody } from './body'
import { plantBedSteps } from './plant'
import { CROWN_HEIGHT } from './rig'
import { COMPANION, planGardenSteps, type planGarden } from './route'

// A tilted disc can disappear into a ridge, cutting the light in a
// straight line. Follow the drawn terrain on its own cell diagonals.
// Only the centre of the falloff moves between grid crossings.
function groundLight(ctx: WorldFaunaContext, light: ReturnType<typeof createBody>['light']) {
  const { drawnGround, sampler } = ctx
  const cell = ctx.data.cell || .5, radius = 2.75
  const pitch = cell / 2 ** Math.max(0, Math.round(Math.log2(cell / .5)))
  const count = 2 * (Math.ceil(radius / pitch) + 1)
  const geometry = new PlaneGeometry(count * pitch, count * pitch, count, count)
  geometry.rotateX(-Math.PI / 2)
  const vertices = geometry.getAttribute('position')
  const patch = { spacing: 0, relief: 0, morph: 0 }
  const centre = uniform(new Vector2()), strength = uniform(0)
  const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending,
    polygonOffset: true, polygonOffsetFactor: -2 })
  const delta = positionGeometry.xz.sub(centre)
  const fade = delta.dot(delta).div(radius * radius).oneMinus().max(0)
  mat.colorNode = light
  mat.opacityNode = fade.mul(fade).mul(strength)
  applyCurve(mat)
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
  return { pool, follow }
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
  readonly route?: ReturnType<typeof planGarden>
}

/** `createGardener`, a piece at a time (#866). Closed early, it takes back what it had made. */
export const gardenerSteps = (ctx: WorldFaunaContext): Generator<SliceStep, Gardeners> => orTakenBack(made => build(made, ctx))

function* build(made: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, Gardeners> {
  const { data, game, sampler, garden } = ctx
  if (!garden) return { update() {}, dispose() {} }
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const levels = [mobile ? 'phone' : 'near', 'middle', 'far'] as const
  const first = yield* bodySteps(data.seed, levels)
  made.drop = () => { garden.tend([]); first.dispose() }
  const second = yield* bodySteps(data.seed ^ COMPANION, levels, false, first.shapes)
  made.drop = () => { garden.tend([]); first.dispose(); second.dispose() }
  second.root.name = 'Waft companion'
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const water = ctx.grove?.waterAt ?? ctx.liquidHeightAt
  let sites: ReturnType<typeof garden.layout> | undefined
  let settling: { layout: ReturnType<typeof garden.layout>; until: number } | undefined
  let active: ReturnType<typeof planGarden>
  let last = NaN, held = dayNow(), pending = true, located = false, disposed = false
  let visit: CreatureEvent | undefined

  function* survey(from: WorldFaunaContext, layout: readonly GrottoSite[]) {
    return (yield* plantBedSteps(from, layout)) ?? (yield* planGardenSteps(data.seed, data.settings.look, layout, ground, water, ctx.clear, {
      size: data.size, arrival: materializationPointOf(sampler), roads: data.roads,
    }))
  }

  // A visit or Search can ask before the first frame of a new layout.
  const currentRoute = () => {
    if (disposed) return
    const layout = garden.layout()
    if (sites !== layout) {
      let from = ctx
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
        from = { ...ctx, grove: { ...ctx.grove, grottos: layout }, arrival: new Arrival(data, sampler, ctx.clear) }
      }
      settling = undefined
      sites = layout
      active = drain(survey(from, sites))
      garden.tend(active?.plants ?? [])
      visit = undefined
      located = false
      pending = true
    }
    return active
  }
  yield
  sites = garden.layout()
  active = yield* survey(ctx, sites)
  garden.tend(active?.plants ?? [])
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

  const residents = [first, second].map(body => {
    const { pool, follow } = groundLight(ctx, body.light)
    body.inner.visible = body.mantle.visible = pool.visible = false
    registerAcrossWater(pool, 'above')
    markStaticCurveTree(body.root)
    scene.add(body.root, pool)
    return { body, pool, follow, point: new Vector3(), patch: new Vector3(), light: 0 }
  })
  const warm = () => residents.flatMap(({ body, pool }) => [body.inner, body.mantle, pool])
  const warming = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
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
    const near = route && range > 0 && Math.hypot(nearestImage(route.site.x, eye.x, data.size) - eye.x,
      nearestImage(route.site.z, eye.z, data.size) - eye.z) < 130 * range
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
        task.greeting = now.greeting
        task.wave = now.wave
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
    game.remove(warming)
    for (const [i, { body, pool }] of residents.entries()) {
      garden!.lantern(0, 0, 0, 0, i)
      unregisterAcrossWater(pool)
      pool.removeFromParent()
      retire(body.root, pool)
      pool.material.dispose()
      pool.geometry.dispose()
      body.dispose()
    }
  }
  return { update, dispose, whereabouts, root: first.root, get route() { return currentRoute() } }
}
