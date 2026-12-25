/** One singer beside the last plate of one word (#1095). */
import { Group, Vector3 } from 'three/webgpu'
import { VISIT_FAR } from '../../../../shared/creatureEvents'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { drain, type SliceStep } from '../../../core/sliced'
import { chimePlates } from '../../chime/params'
import { CHIME_RADIUS, CHIME_STEP, CHIME_STRIDES, type SingerPlace } from '../../chime/singer'
import { singerPlace } from '../../chime/sites'
import { markStaticCurveTree } from '../../curve'
import { worldPeople, worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastFamily } from '../cast'
import type { Whereabouts } from '../meet'
import { guardBodies } from '../volcanicFauna/guards'
import type { WorldFaunaContext } from '../worldFauna'
import { chimeSteps } from './chime'
import { CHIME_NOTICE, chimeEncounter, type ChimeCue, type ChimeVisitor } from './chimeEncounter'

/** Cue times are absolute seconds on the same clock as the writing.
 * The audio owner can read wordFor(data.seed,site) at cue.plate and use
 * visitorId to find the engine when the singer answers. */
export interface SingerHooks {
  now?: () => number | undefined
  liquidHeightAt?: WorldFaunaContext['liquidHeightAt']
  voice?: (site: number, cue: ChimeCue | undefined) => void
}

/** How far to the written side of its face a visitor by a link looks from, radians. */
const ASIDE = [35, 28, 40].map(degrees => degrees * Math.PI / 180)
const along = Math.cos(ASIDE[0]), towards = Math.sin(ASIDE[0])

export const CHIME_CAST: CastFamily = {
  id: 'chime',
  matches: data => data.settings.look === 0,
  *create(ctx) {
    const place = singerPlace(ctx.data.made ?? ctx.data)
    if (!place) return { update() {}, dispose() {} }
    const singer = yield* mountChimeSteps(ctx.game, ctx.sampler, ctx.data.size, place, { now: dayNow, liquidHeightAt: ctx.liquidHeightAt })
    // A brush stroke never moves its home (chime/sites.ts). The ground carries it up or down, or puts it away until it
    // is mended, and the one body stays: made again in play, it would build its shaders in view (#542).
    let floor = singerPlace(ctx.data)?.y
    singer.settle(floor)
    return {
      ...singer,
      stays: now => singerPlace(now.data)?.y === floor,
      reseat(now) { singer.settle(floor = singerPlace(now.data)?.y) },
    }
  },
}

/** Place and remove one singer, independently of how the plates were found. */
export function mountChime(...from: Parameters<typeof mountChimeSteps>) {
  return drain(mountChimeSteps(...from))
}

/** `mountChime`, a piece at a time (#866). Nothing is in the world before the last one. */
export function* mountChimeSteps(game: WorldFaunaContext['game'], sampler: Pick<WorldFaunaContext['sampler'],'heightAt'>,
  size: number, place: SingerPlace, hooks: SingerHooks = {}) {
  const {x,z,yaw,site} = place
  /** The floor of its home, and whether the ground there still takes it. */
  let y = place.y, housed = true
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const ground = (u: number,v: number) => sampler.heightAt(x+c*u+s*v,z-s*u+c*v)-y
  const mobile = resolvedQualityProfile() === 'mobile'
  const singer = yield* chimeSteps(mobile)
  const { object, bones } = singer
  object.name = 'Chime by the ash word'
  object.rotation.y = yaw
  object.position.set(x,y,z)
  object.visible = false
  game.scene.add(object)
  markStaticCurveTree(object)
  registerAcrossWater(object,'above')
  // Keep the field in world space even with the camera elsewhere and
  // the skin asleep. Only the pulse is drawn on the camera's tile.
  const field = new Group(), tile = new Vector3()
  field.rotation.y = yaw
  field.visible = false
  const guard = guardBodies(game, [{ root: field, bounds: singer.shieldBounds() }], size, mobile)
  function* warm() {
    yield* singer.warmMeshes(game.camera)
    yield* guard.warm()
  }
  const precompile = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  game.add(precompile, 'Chime warm-up')
  const respond = chimeEncounter(bones.f.beat,{x,z,yaw,size})
  const visitors: ChimeVisitor[] = []
  // The bones move only when drawn. Bots and a stationary visitor still
  // need the live position when the camera is looking from elsewhere.
  let liveX = x, liveZ = z, floor = y
  const dry = () => !hooks.liquidHeightAt || hooks.liquidHeightAt(liveX,liveZ) < floor
  let aboveLava = dry()
  const present = () => housed && faunaRange.value > 0 && chimePlates.value && aboveLava
  // Search can find the planned place before the first draw. Once
  // walking, the same entry follows the singer even beyond sight.
  const unregister = registerWildlifeSource(visit => {
    if (present()) visit(liveX,floor+1.5,liveZ,CHIME_RADIUS,5.4,'fire-chime','Chime',true,CHIME_NOTICE)
  })
  let last = NaN, room = NaN, disposed = false, audible = false
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    guard.finishWarm()
    const dt = Number.isFinite(last) && !game.isPaused ? Math.max(0,seconds-last) : 0
    const vehicles = worldVehicles()
    if (!Number.isFinite(last) || (!game.isPaused && seconds !== last)) {
      last = seconds
      room = hooks.now?.() ?? seconds
      visitors.length = 0
      aboveLava = dry()
      if (present()) for (const v of vehicles.length ? vehicles : worldPeople()) {
        const dx = wrapDelta(x,v.x,size), dz = wrapDelta(z,v.z,size)
        if (Math.abs(y+1.5-v.y) > 5 || dx*dx+dz*dz > 55*55) continue
        const vx = v.vx ?? 0, vz = v.vz ?? 0
        visitors.push({id:v.id, x:c*dx-s*dz, z:s*dx+c*dz, vx:c*vx-s*vz, vz:s*vx+c*vz,
          radius: v.hull ?? v.radius ?? 1.5})
      }
    }
    const motion = respond(room,visitors)
    const eye = game.camera.position
    object.position.set(nearestImage(x,eye.x,size), y, nearestImage(z,eye.z,size))
    const travel = 2*CHIME_STEP*motion.strides
    liveX = x + (motion.sideways ? s : c)*travel
    liveZ = z + (motion.sideways ? c : -s)*travel
    floor = travel ? sampler.heightAt(liveX,liveZ) : y
    const distance = wrapDelta(liveX,eye.x,size)**2 + wrapDelta(liveZ,eye.z,size)**2 + (floor-eye.y)**2
    aboveLava = dry()
    const range = present() ? faunaRange.value : 0
    field.visible = range > 0
    field.position.set(liveX,floor,liveZ)
    tile.set(object.position.x-x,0,object.position.z-z)
    if (dt > 0 || !field.visible) guard.update(dt,seconds,vehicles,tile)
    // Carry the cue beyond even the longest visual range, without
    // solving bones for a singer that only the listener can hear.
    if (hooks.voice) {
      const inEarshot = range > 0 && distance < 240**2
      if (inEarshot || audible) hooks.voice(site,inEarshot ? motion.cue : undefined)
      audible = inEarshot
    }
    // Keep the lit crest past 60 m even at the smallest phone preset.
    object.visible = range > 0 && distance < Math.max(70,(mobile ? 70 : 120)*range)**2
    if (!object.visible) return
    const level = distance < ((mobile ? 4 : 6)*range)**2 ? 0
      : faunaDetail.value >= 1 && distance < ((mobile ? 12 : 20)*range)**2 ? 1 : 2
    bones.root.visible = true
    singer.pose('listen',level,room,ground,motion,distance)
  }
  /** After somebody shaped the world: the height of its home now, or undefined where it can no longer live there. */
  function settle(home: number | undefined) {
    housed = home !== undefined
    if (home === undefined) return
    y = floor = home
    aboveLava = dry()
  }
  function dispose() {
    if (disposed) return
    disposed = true
    hooks.voice?.(site,undefined)
    unregister()
    guard.dispose()
    game.remove(precompile)
    unregisterAcrossWater(object)
    object.removeFromParent()
    singer.dispose()
  }
  // The cast asks about the unvisited world when planning a first
  // encounter. Leave both walking lanes free of the visitor's vehicle,
  // and park it near enough to be answered, half a metre inside the edge.
  function whereabouts(animal: string): Whereabouts | undefined {
    if (disposed || !present() || (animal !== 'chime' && animal !== 'fire-chime')) return
    return { x,y,z,hx:c,hz:-s,tall:3.218,about: () => {
      const way = [{x,z}]
      for (let i = 1; i <= 2*CHIME_STRIDES; i++) {
        const d = i*CHIME_STEP
        way.push({x:x+d*c,z:z-d*s},{x:x+d*s,z:z+d*c})
      }
      return { home:x, way }
    // Its plates stand in a row behind it with their writing to one side: from there both are seen.
    }, aside: ASIDE, keep: 12, lensDistance: 6.5, within: VISIT_FAR - .5,
      best: { hx:c*along+s*towards, hz:c*towards-s*along } }
  }
  return { update, dispose, settle, place, singer, whereabouts }
}
