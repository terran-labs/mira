import type { System } from '../../../core/Game'
/** The caller and the singers gathered around the master ash drum. */
import { buildResident, nearArrival } from '../residentBuild'
import { Group, Vector3 } from 'three/webgpu'
import { VISIT_FAR } from '../../../../shared/creatureEvents'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { nearestImage, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { ChimePart } from '../../../audio/song/chimeStage'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { nearChime } from '../../chime/arrival'
import { chimePlates } from '../../chime/params'
import { CHIME_RADIUS, CHIME_STEP, CHIME_STRIDES, type SingerPlace } from '../../chime/singer'
import { Choir } from '../../chime/choir'
import { bindCourtView } from '../../chime/courtView'
import { chimeSites, singerPlace, type ChimeSite } from '../../chime/sites'
import type { TerrainData } from '../../terrain/generate'
import { sameValue } from '../../terrain/groundTiles'
import { markStaticCurveTree } from '../../curve'
import { worldPeople, worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastFamily } from '../cast'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { fireLightFor } from '../fireLight'
import type { Whereabouts } from '../meet'
import { guardBodies } from '../volcanicFauna/guards'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { chimeSteps, type Chime } from './chime'
import { chimeAir, chimeAtlasSteps, chimeSurface } from './chimeSurface'
import { CHIME_NOTICE, chimeEncounter, type ChimeCue, type ChimeVisitor } from './chimeEncounter'

/** Cue times are absolute seconds on the same clock as the writing. */
export interface SingerHooks {
  choir?: Choir
  seed?: number
  now?: () => number | undefined
  liquidHeightAt?: WorldFaunaContext['liquidHeightAt']
  lavaBanks?: WorldFaunaContext['lavaBanks']
  voice?: (site: number, cue: ChimeCue | undefined) => void
}

/** How far to a side of its face a visitor by a link looks from, radians. The drums lie flat, so one shows
 * beside the singer from either side. Where the ground lets nobody park on the first side, the other is taken. */
const ASIDE = [35, 28, 40, -35, -28, -40].map(degrees => degrees * Math.PI / 180)
const along = Math.cos(ASIDE[0]), towards = Math.sin(ASIDE[0])

export const CHIME_CAST: CastFamily = {
  id: 'chime',
  matches: data => isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:chime'),
  *create(ctx) {
    const place = singerPlace(ctx.data.made ?? ctx.data)
    if (!place) return { update() {}, dispose() {}, round: () => undefined }
    // Slice the atlas before the covered draw needs the two skin textures.
    if (ctx.game.backend === 'webgpu') yield* chimeAtlasSteps()
    // A brush stroke never moves its home (chime/sites.ts). The ground carries it and its choir up or down, or puts them
    // away until it is mended, and the bodies stay: made again in play, they would build their shaders in view (#542).
    const court = chimeSites(ctx.data.made ?? ctx.data)[place.site]
    const choir = court.sanctuary ? new Choir(court, ctx.data.size, ctx.data.seed, place.site) : undefined
    const mounted = mountChime(ctx.game, ctx.sampler, ctx.data.size, place, {
      seed: ctx.data.seed, now: dayNow, liquidHeightAt: ctx.liquidHeightAt, lavaBanks: ctx.lavaBanks, choir,
    })
    const home = (data: TerrainData) => ({ y: singerPlace(data)?.y, site: choir && chimeSites(data)[place.site] })
    let now = home(ctx.data)
    mounted.settle(now.y, now.site)
    return Object.assign(mounted, {
      stays: (later: WorldFaunaContext) => sameValue(home(later.data), now),
      round: () => now,
      reseat(later: WorldFaunaContext) {
        now = home(later.data)
        mounted.settle(now.y, now.site)
      },
    })
  },
}

/** Publish the visit, Search result and map mark before sculpting the singers. */
export function mountChime(game: WorldFaunaContext['game'], sampler: Pick<WorldFaunaContext['sampler'],'heightAt'>,
  size: number, place: SingerPlace, hooks: SingerHooks = {}) {
  const {x,z,yaw,site} = place
  /** The floor of its home, and whether the ground there still takes it. */
  let y = place.y, housed = true
  const { choir } = hooks
  const part = hooks.seed === undefined ? undefined : new ChimePart(hooks.seed, site, choir)
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const ground = (u: number,v: number) => sampler.heightAt(x+c*u+s*v,z-s*u+c*v)-y
  const mobile = resolvedQualityProfile() === 'mobile'
  const ensemble: { actor: Chime; field: Group; ground: typeof ground; light: ReturnType<typeof fireLightFor> }[] = []
  const field = new Group(), tile = new Vector3()
  field.rotation.y = yaw
  field.visible = false
  let singer: Chime | undefined
  let light: ReturnType<typeof fireLightFor>
  let guard: ReturnType<typeof guardBodies> | undefined
  let respond: ReturnType<typeof chimeEncounter>
  let cancelWarm: (() => void) | undefined
  function attach(actor: Chime, seat = 0) {
    if (choir) bindCourtView(game, choir.site, actor.object, choir.seats[seat])
    game.scene.add(actor.object)
    markStaticCurveTree(actor.object)
    registerAcrossWater(actor.object, 'above')
  }
  // The caller alone warms both surfaces for every age. Allow for the
  // caller walking towards a camera or a saved vehicle during arrival.
  const drawReach = (range: number) => Math.max(70, (mobile ? 70 : 120) * range)
  const tribeReach = () => drawReach(faunaRange.value) + 2*CHIME_STEP*CHIME_STRIDES
  const away = (p: { x: number; z: number }) => wrapDistance(place.x, place.z, p.x, p.z, size)
  const tribeInView = () => nearArrival(game, away, tribeReach())
  let callerCovered = false
  let standIn: { root: Group; batch: FaunaBatch; surface: Chime['surface'] } | undefined
  const caller = new LateJob((function* (): Generator<SliceStep, void> {
    singer = yield* chimeSteps(mobile, 'adult', standIn?.surface)
    const { object, bones } = singer
    object.name = 'Chime by the ash word'
    object.rotation.y = yaw
    object.position.set(x,y,z)
    light = fireLightFor(object, sampler, 1.5, game.renderer, hooks.lavaBanks, tile)
    object.visible = false
    respond = chimeEncounter(bones.f.beat,{x,z,yaw,size})
    attach(singer)
  })())
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    yield* caller.steps()
    if (!singer) return
    const residents = [{ root: field, bounds: singer.shieldBounds() }]
    for (let n = 1; choir && n < choir.seats.length; n++) {
      yield
      const actor = yield* chimeSteps(mobile, choir.seats[n].age, singer.surface)
      // Read once the body is made: the ground may have moved under the seat meanwhile.
      const seat = choir.seats[n]
      const cos = Math.cos(seat.yaw), sin = Math.sin(seat.yaw)
      const field = new Group()
      field.position.set(seat.x,seat.y,seat.z)
      field.rotation.y = actor.object.rotation.y = seat.yaw
      actor.object.name = 'Chime ' + seat.age
      actor.object.visible = false
      const light = fireLightFor(actor.object, sampler, 1.5*actor.bones.f.scale, game.renderer, hooks.lavaBanks, tile)
      ensemble.push({ actor, field, light, ground: (u,v) =>
        sampler.heightAt(seat.x+cos*u+sin*v,seat.z-sin*u+cos*v)-field.position.y })
      yield
      residents.push({ root: field, bounds: actor.shieldBounds() })
    }
    yield
    guard = guardBodies(game, residents, size, mobile)
    for (const [i, { actor }] of ensemble.entries()) attach(actor, i + 1)
    // All ages share the caller's skin and crest pipelines.
    if (!callerCovered && !cancelWarm && game.backend === 'webgpu' && game.worldInView) cancelWarm = game.warmHiddenMeshes([...singer.warmMeshes(game.camera)])
  })())
  function* warm() {
    // A distant caller is sculpted after landing. Warm its two materials now
    // with the same vertex layout and 32 bone matrices used by every age (#1939).
    if (!singer && !standIn && game.backend === 'webgpu') {
      const root = new Group(), batch = new FaunaBatch(), surface = chimeSurface(mobile)
      root.visible = false
      batch.standIn(root, surface.palette.fur, surface.palette.polished, !mobile, 32)
      const air = chimeAir()
      for (const mesh of batch.warmMeshes(game.camera)) mesh.userData.chimeAir = air
      registerAcrossWater(root, 'above')
      game.scene.add(root)
      standIn = { root, batch, surface }
    }
    if (standIn) {
      yield* standIn.batch.warmMeshes(game.camera)
      callerCovered = true
    } else if (singer && (game.backend === 'webgpu' || tribeInView())) {
      yield* singer.warmMeshes(game.camera)
      callerCovered = true
    }
    if (guard) yield* guard.warm()
  }
  const precompile: System = {
    queueLateShaders(request) {
      // A caller can be audible before any of the tribe is in sight.
      if (singer && !callerCovered && !cancelWarm) {
        cancelWarm = request([...singer.warmMeshes(game.camera)], () => { callerCovered = true },
          eye => away(eye) - tribeReach(), true)
      }
    },
    precompileMeshes: warm, precompileQualityMeshes: warm,
    prepareCoveredDraw() {
      if (!caller.done && (nearArrival(game, away, 240) || tribeInView())) caller.now()
    },
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      if (!bodies.done && tribeInView()) await bodies.covered(yieldFrame, 'Building the Chime tribe', 4)
    },
    prepareWorldCapture() {
      if (!bodies.done && tribeInView()) bodies.now()
      else if (!caller.done && nearChime(game, place, size)) caller.now()
    },
    dispose() {},
  }
  if (game.backend !== 'webgpu') bodies.now()
  game.add(precompile, 'Chime warm-up')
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
    if (present()) visit(liveX,floor+1.5,liveZ,CHIME_RADIUS,5.4,'fire-chime',choir ? 'Chime Sanctuary' : 'Chime',true,CHIME_NOTICE)
  })
  const mark: WildlifeMark = { kind: 'chime', x, z }
  const unmark = registerWildlifeMarkSource(emit => {
    if (!present()) return
    mark.x = liveX
    mark.z = liveZ
    emit(mark)
  })
  let last = NaN, room = NaN, disposed = false, audible = false
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    if (!bodies.done && game.worldInView) {
      if (!caller.done && nearChime(game, place, size, 240)) caller.now()
      buildResident(bodies, game, away, game.camera.position, tribeReach())
    }
    // At the landing the caller is audible before the other bodies are visible.
    if (!singer) return
    const { object, bones } = singer
    guard?.finishWarm()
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
        visitors.push({id:v.id, vehicle:v.vehicle, x:c*dx-s*dz, z:s*dx+c*dz, vx:c*vx-s*vz, vz:s*vx+c*vz,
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
    field.position.set(liveX,floor,liveZ)
    tile.set(object.position.x-x,0,object.position.z-z)
    // Carry the cue beyond even the longest visual range, without
    // solving bones for a singer that only the listener can hear.
    const inEarshot = range > 0 && distance < 240**2
    const cue = choir && inEarshot ? choir.perform(room, vehicles, motion.cue) : motion.cue
    if (inEarshot) part?.publish(liveX, floor + 2.6, liveZ, cue)
    else if (audible) part?.clear()
    if (inEarshot || audible) hooks.voice?.(site,inEarshot ? cue : undefined)
    audible = inEarshot
    // Keep the lit crest past 60 m even at the smallest phone preset.
    object.visible = range > 0 && distance < drawReach(range)**2
    if (!object.visible) {
      field.visible = false
      for (const member of ensemble) member.actor.object.visible = member.field.visible = false
      guard?.update(dt,seconds,vehicles,tile)
      return
    }
    const level = distance < ((mobile ? 4 : 6)*range)**2 ? 0
      : faunaDetail.value >= 1 && distance < ((mobile ? 12 : 20)*range)**2 ? 1 : 2
    light(dt,field.position)
    const active = (i: number) => !choir || !cue || cue.plate === 3 || i === choir.seatFor(cue.plate,cue.noteAt)
    singer.pose('listen',level,room,ground,choir ? { ...motion, cue: active(0) ? cue : undefined } : motion,distance)
    // Guard only bodies that survived this frame's range and horizon checks.
    field.visible = bones.root.visible
    for (const [i, member] of ensemble.entries()) {
      const actor = member.actor, at = member.field.position
      actor.object.position.copy(at).add(tile)
      actor.object.visible = true
      member.light(dt,at)
      const d = actor.object.position.distanceToSquared(eye)
      const detail = d < ((mobile ? 4 : 6)*range)**2 ? 0
        : faunaDetail.value >= 1 && d < ((mobile ? 12 : 20)*range)**2 ? 1 : 2
      actor.pose('listen', detail, room, member.ground, {
        cue: active(i+1) ? cue : undefined, strides: 0, pace: 0, sideways: false,
        listening: motion.listening, look: .2*Math.sin(room*(1+i*.17)+i),
      }, d)
      member.field.visible = actor.bones.root.visible
    }
    if (dt > 0) guard?.update(dt,seconds,vehicles,tile)
  }
  /** After somebody shaped the world: the height of its home now, or undefined where it can no longer live there, and its court. */
  function settle(home: number | undefined, court?: ChimeSite) {
    housed = home !== undefined
    if (home === undefined) return
    y = floor = home
    if (choir && court?.sanctuary) {
      choir.settle(court)
      for (const [i, { field }] of ensemble.entries()) field.position.y = choir.seats[i + 1].y
    }
    aboveLava = dry()
  }
  function dispose() {
    if (disposed) return
    disposed = true
    part?.clear()
    hooks.voice?.(site,undefined)
    unregister()
    unmark()
    bodies.drop()
    caller.drop()
    cancelWarm?.()
    guard?.dispose()
    game.remove(precompile)
    for (const {actor} of ensemble) {
      unregisterAcrossWater(actor.object)
      actor.object.removeFromParent()
      actor.dispose()
    }
    if (singer) {
      unregisterAcrossWater(singer.object)
      singer.object.removeFromParent()
      singer.dispose()
    }
    if (standIn) {
      unregisterAcrossWater(standIn.root)
      standIn.root.removeFromParent()
      standIn.batch.dispose()
      standIn.surface.dispose()
    }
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
      const solids = choir && [
        ...choir.site.plates, ...choir.site.sanctuary!.stones,
        ...choir.seats.slice(1).map(seat => ({...seat, radius: CHIME_RADIUS})),
      ]
      return { home:x, way, solids }
    // Its plates stand in a row behind it with their writing to one side: from there both are seen.
    }, aside: ASIDE, keep: 12, lensDistance: 6.5, within: VISIT_FAR - .5,
      best: { hx:c*along+s*towards, hz:c*towards-s*along } }
  }
  return { update, dispose, settle, place, get singer() { return singer }, whereabouts }
}
