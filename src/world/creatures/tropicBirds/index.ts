import { Group, Vector3, type Mesh } from 'three/webgpu'
import { faunaRange } from '../../../../shared/faunaParams'
import { worldLavaAltitude } from '../../../../shared/params'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import { worldPeople, worldVehicles } from '../../people'
import { seaLevel } from '../../seaLevel'
import { dayNow } from '../../sky/dayCycle'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { newShielded, SeaFields, type SeaFrame } from '../seaFauna/family'
import { isTropicSea } from '../seaFauna/world'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { materials, randomStream } from '../worldFauna/sculpt'
import { beside, dancer, notices, tern } from './motion'
import { findShore, type Shore } from './shore'

function create(ctx: WorldFaunaContext) {
  const { data, game, sampler } = ctx
  const { scene, camera } = game, { size } = data
  const mobile = resolvedQualityProfile() === 'mobile'
  let disposed = false
  // Build the first plant map and beach under the loading cover. Keep them
  // through a glide, but never show a bird on a beach still under water.
  let sea = worldLavaAltitude.value
  let shore = findShore(ctx, sea)
  function plan() {
    if (disposed || worldSeaKind.value !== 1 || seaFrozen()) return
    const target = worldLavaAltitude.value
    if (seaLevel() !== target) return
    if (sea !== target) {
      sea = target
      shore = findShore(ctx, sea)
    }
    return shore
  }

  const group = new Group(), batch = new FaunaBatch(), palette = materials(mobile, true)
  group.name = 'Tropic shore birds'
  const coat = { mobile, batch, palette, random: randomStream(data.seed ^ 1171) }
  const birds = [dancer(coat, false), dancer(coat, true), tern(coat, false), tern(coat, true)]
  const roots = birds.map(b => b.root)
  group.add(...roots)
  batch.build(group, palette.fur, palette.polished, !mobile, (x, z) => sampler.heightAt(x, z))
  group.visible = false
  scene.add(group)
  markStaticCurveTree(group)
  const fields = new SeaFields(scene, size, mobile)
  const residents = birds.map(b => {
    const bounds = batch.fitEllipsoid(b.root, b.fit, .025)!
    b.root.userData.shieldBounds = bounds
    return { ...b, bounds, centre: new Vector3(), field: newShielded() }
  })
  function* warm(): Iterable<Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* fields.warm(camera)
  }
  const warmUp = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  const registered = typeof game.add === 'function'
  if (registered) game.add(warmUp, 'Tropic shore birds warm-up')

  const view = { x: 0, y: 0, z: 0, size, reach: 1 }
  const frame: SeaFrame = { t: dayNow(), dt: 0, now: NaN, view, people: [], vehicles: [], bodies: [] }
  let placed: Shore | undefined
  function move(p: Shore | undefined) {
    placed = p
    if (!p) return
    for (const b of residents) {
      b.move(p, frame.t, size, frame.people)
      const { offsetX, offsetY } = b.bounds
      b.centre.set(offsetX, offsetY, 0).applyQuaternion(b.root.quaternion).add(b.root.position)
    }
  }
  // A search can arrive before the first frame, or while the coast is out of view.
  move(plan())
  const unregister = registerWildlifeSource(visit => {
    if (!(faunaRange.value > 0)) return
    const p = plan()
    if (p !== placed) move(p)
    if (!p) return
    for (const { centre, bounds, kind, label } of residents) {
      visit(centre.x, centre.y, centre.z, bounds.radius, 3.4, kind, label, true, notices)
    }
  })

  const eye = new Vector3()
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    fields.settle()
    const p = plan()
    const first = !Number.isFinite(frame.now)
    frame.dt = !first && !game.isPaused && seconds > frame.now ? seconds - frame.now : 0
    if (first || frame.dt > 0) {
      frame.now = seconds
      frame.t = dayNow()
      frame.people = worldPeople()
      frame.vehicles = worldVehicles()
      move(p)
    } else if (p !== placed) move(p)
    view.reach = faunaRange.value
    group.visible = !!p && view.reach > 0
    if (!group.visible) {
      // A shield hangs in the scene, outside the hidden group.
      for (const b of residents) {
        b.root.visible = false
        fields.release(b.field)
      }
      batch.sync()
      return
    }
    camera.getWorldPosition(eye)
    view.x = eye.x
    view.y = eye.y
    view.z = eye.z
    // Scale the measured 70 degree switches by projected pixels per metre.
    // Draw range can shorten the view, but must not bring a coarse mesh closer.
    const height = mobile ? 844 : 1080
    const pixels = game.renderer?.domElement?.height || height
    const scale = pixels / height * camera.projectionMatrix.elements[5] * Math.tan(35 * Math.PI / 180)
    for (const b of residents) {
      const { root, model, centre } = b
      const at = root.position
      at.x = nearestImage(at.x, eye.x, size)
      at.z = nearestImage(at.z, eye.z, size)
      const d = at.distanceTo(eye)
      root.visible = d < (mobile ? 80 : 120) * view.reach
      root.userData.level = d < model.near * scale ? 0 : d < model.mid * scale ? 1 : 2
      fields.sync(b.field, b.bounds, nearestImage(centre.x, eye.x, size), centre.y,
        nearestImage(centre.z, eye.z, size), root.rotation.y, frame, !root.visible)
    }
    batch.sync()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    if (registered) game.remove(warmUp)
    for (const b of residents) fields.release(b.field)
    fields.dispose()
    batch.dispose()
    scene.remove(group)
    retire(group)
    palette.dispose()
  }
  // Each name follows the same seated bird. Its partner can fly without
  // pulling a waiting visitor's camera away from the beach.
  function whereabouts(animal: string, _t: number) {
    const p = plan()
    return p && beside(p, animal)
  }
  return { roots, triangles: batch.triangles, plan, update, dispose, whereabouts }
}

export const TROPIC_SHORE_BIRDS = { id: 'tropic-shore-birds', matches: isTropicSea, create } as const
