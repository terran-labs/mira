import { Frustum, Matrix4, Sphere } from 'three/webgpu'
import { nearestImage, wrapDistance } from '../../../shared/wrap'
import { worldPeople, worldVehicles } from '../people'
import { GroundTiles } from '../terrain/groundTiles'
import { allOf, REACH, untouchedIn, type Grounds } from './home'
import type { Way } from './ways'
import type { WorldFaunaContext } from './worldFauna'

const seen = new Frustum(), view = new Matrix4(), room = new Sphere()

/** A vehicle or a camera can delay a return, never choose a different home for this player. */
export function canReturn({ game, data, sampler }: WorldFaunaContext, grounds: Grounds): boolean {
  const { camera } = game
  if (game.worldInView) {
    view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    seen.setFromProjectionMatrix(view, camera.coordinateSystem, camera.reversedDepth)
  }
  for (const [x, z, r] of grounds) {
    const near = (v: { x: number; z: number; radius?: number }) =>
      wrapDistance(x, z, v.x, v.z, data.size) <= r + (v.radius ?? 2)
    if (worldVehicles().some(near) || worldPeople().some(near)) return false
    if (!game.worldInView) continue
    const eye = camera.position
    room.center.set(nearestImage(x, eye.x, data.size), sampler.heightAt(x, z), nearestImage(z, eye.z, data.size))
    room.radius = r + 4
    if (seen.intersectsSphere(room)) return false
  }
  return true
}

/** In original preference order. Remember the ground of every choice so undo can reclaim the first one. */
export function rankedHome<T>(ctx: WorldFaunaContext, choices: readonly T[], grounds: (place: T) => Grounds,
    fits?: (place: T, world: WorldFaunaContext) => boolean, returning = false) {
  const tiles = new GroundTiles(ctx.data.size)
  const ranked = choices.map(place => ({ place, discs: grounds(place) }))
  for (const { discs } of ranked) for (const [x, z, r] of discs) tiles.cover(x, z, r)
  function choose() {
    const untouched = untouchedIn(ctx)
    return ranked.find(({ place, discs }) => allOf(discs, untouched) && (!fits || fits(place, ctx)))
  }
  let wanted = ctx.data.made ? choose() : ranked[0]
  let present = returning ? undefined : wanted
  return {
    get here() { return present?.place },
    get reserved() { return wanted?.place },
    /** Where a piece decides which home it is: on the one they have, and on every one before it (CastMember.grounds). */
    *grounds(): Generator<Way> {
      for (const one of ranked) {
        for (const [x, z, r] of one.discs) yield { x, z, radius: r + REACH }
        if (one === wanted) return
      }
    },
    check(now: WorldFaunaContext, spared?: (tiles: GroundTiles) => boolean) {
      ctx = now
      if (spared?.(tiles) && !fits) return false
      wanted = choose()
      if (present === wanted) return false
      const left = !!present
      present = undefined
      return left
    },
    arrive() {
      if (present || !wanted || !canReturn(ctx, wanted.discs)) return false
      present = wanted
      return true
    },
  }
}
