/** One singer beside the last plate of one word (#1095). The writing
 * module owns the sites. The cast passes its chimeSites function here. */
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { nearestImage, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { markStaticCurveTree } from '../../curve'
import { worldPeople, worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import type { TerrainData } from '../../terrain/generate'
import { lavaSurfaceAt } from '../../terrain/lava'
import { kalraithObsidianZone } from '../../terrain/regionalGeology'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { materializationPointOf } from '../../terrain/spawn'
import { classifySurface, sampleGrid } from '../../terrain/surface'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { creatureRoom } from '../events'
import type { WorldFaunaContext } from '../worldFauna'
import { CHIME_STEP, createChime } from './chime'
import { CHIME_NOTICE, chimeEncounter, type ChimeCue, type ChimeVisitor } from './chimeEncounter'

// The older wildlife registry ignores the notice distance. The land
// animal build uses it to keep the camera with a waiting visitor.
type SingerVisitor = (x: number, y: number, z: number, radius: number, buffer: number,
  id: string, label: string, admirable: boolean, notices: number) => void

interface WordSite {
  yaw: number
  plates: readonly { x: number; y: number; z: number }[]
}

type Sites = (data: TerrainData) => readonly WordSite[]
type PlaceContext = Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear'>

export function singerPlace({data, sampler, clear}: PlaceContext, sites: readonly WordSite[]) {
  if (!sites.length || data.settings.look !== 0) return
  const occupied = structuralOccupancy(data)
  const normal = { x: 0, y: 1, z: 0 }
  function dry(x: number, z: number, floor: number) {
    const height = sampler.heightAndNormalAt(x,z,normal)
    const roadDist = sampleGrid(data, data.roadDist, x, z)
    const obsidianZone = kalraithObsidianZone(x,z,data.size)
    if (!Number.isFinite(height) || Math.abs(height-floor) > .55 || normal.y < .975 ||
        roadDist < 5 || obsidianZone <= .55 || lavaSurfaceAt(data.lava,x,z,0) > height-1) return false
    if (occupied.overlaps(x,z,.7,1) || (clear && !clear(x,z,.7))) return false
    return classifySurface({ look: 0, slope: 1-normal.y, height, sea: 0, lavaSea: true, snowHeight: 1e6,
      volcanic: sampleGrid(data,data.volcanic,x,z), roadDist, madeRoad: false, obsidianZone }) === 'glass'
  }
  // Each word offers its first clear stance, with room to step in both
  // directions. Keep its original index for the notes and the ash.
  const arrival = materializationPointOf(sampler)
  let nearest = Infinity
  let place: { x: number; y: number; z: number; yaw: number; site: number } | undefined
  for (const [site, { yaw, plates }] of sites.entries()) {
    const end = plates.at(-1)
    if (!end) continue
    const c = Math.cos(yaw), s = Math.sin(yaw)
    for (const front of [0, 1.5, -1.5]) {
      const x = end.x + 2.65*c + front*s, z = end.z - 2.65*s + front*c
      const y = sampler.heightAt(x,z)
      let safe = true
      for (let i = -1; i <= 7 && safe; i++) for (const side of [-.6, 0, .6]) {
        const d = CHIME_STEP*i
        if (!dry(x+d*c+side*s,z-d*s+side*c,y) || !dry(x+side*c+d*s,z-side*s+d*c,y)) {
          safe = false
          break
        }
      }
      if (!safe) continue
      const d = wrapDistance(arrival.x,arrival.z,x,z,data.size)
      if (d < nearest) {
        nearest = d
        place = { x,y,z,yaw,site }
      }
      break
    }
  }
  return place
}

/** Cue times are absolute seconds on the same clock as the writing.
 * The audio owner can read wordFor(data.seed,site) at cue.plate and use
 * visitorId to find the engine when the singer answers. */
export interface SingerHooks {
  now?: () => number | undefined
  voice?: (site: number, cue: ChimeCue | undefined) => void
}

export function chimeCast(sites: Sites, hooks: SingerHooks = {}) {
  return {
    id: 'chime',
    matches: (data: Pick<TerrainData,'settings'>) => data.settings.look === 0,
    create(ctx: WorldFaunaContext) {
      const place = singerPlace(ctx,sites(ctx.data))
      if (!place) return { update() {}, dispose() {} }
      return mountChime(ctx.game,ctx.sampler,ctx.data.size,place,hooks)
    },
  }
}

/** Place and remove one singer, independently of how the plates were found. */
export function mountChime(game: WorldFaunaContext['game'], sampler: Pick<WorldFaunaContext['sampler'],'heightAt'>,
  size: number, place: NonNullable<ReturnType<typeof singerPlace>>, hooks: SingerHooks = {}) {
  const {x,y,z,yaw,site} = place
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const ground = (u: number,v: number) => sampler.heightAt(x+c*u+s*v,z-s*u+c*v)-y
  const mobile = resolvedQualityProfile() === 'mobile'
  const singer = createChime(mobile)
  const { object, bones } = singer
  object.name = 'Chime by the ash word'
  object.rotation.y = yaw
  object.position.set(x,y,z)
  object.visible = false
  game.scene.add(object)
  markStaticCurveTree(object)
  registerAcrossWater(object,'above')
  const warm = () => singer.warmMeshes(game.camera)
  const precompile = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  game.add(precompile, 'Chime warm-up')
  const respond = chimeEncounter(bones.f.beat,{x,z,yaw,size})
  const visitors: ChimeVisitor[] = []
  // The bones move only when drawn. Bots and a stationary visitor still
  // need the live position when the camera is looking from elsewhere.
  let liveX = x, liveZ = z, floor = y
  // Search can find the planned place before the first draw. Once
  // walking, the same entry follows the singer even beyond sight.
  const unregister = registerWildlifeSource((visit: SingerVisitor) => {
    if (faunaRange.value > 0) visit(liveX,floor+1.5,liveZ,1.15,5.4,'fire-chime','Chime',true,CHIME_NOTICE)
  })
  let last = NaN, room = NaN, disposed = false, audible = false
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    if (!Number.isFinite(last) || (!game.isPaused && seconds !== last)) {
      last = seconds
      room = hooks.now?.() ?? (creatureRoom() ? dayNow() : seconds)
      visitors.length = 0
      const vehicles = worldVehicles()
      for (const v of vehicles.length ? vehicles : worldPeople()) {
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
    const range = faunaRange.value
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
    singer.pose('listen',level,room,ground,motion)
  }
  function dispose() {
    if (disposed) return
    disposed = true
    hooks.voice?.(site,undefined)
    unregister()
    game.remove(precompile)
    unregisterAcrossWater(object)
    object.removeFromParent()
    singer.dispose()
  }
  // The cast asks about the unvisited world when planning a first
  // encounter. Leave both walking lanes free of the visitor's vehicle.
  function whereabouts(animal: string) {
    if (disposed || (animal !== 'chime' && animal !== 'fire-chime')) return
    return { x,y,z,hx:c,hz:-s,tall:3.218,about: () => {
      const way = [{x,z}]
      for (let i = 1; i <= 6; i++) {
        const d = i*CHIME_STEP
        way.push({x:x+d*c,z:z-d*s},{x:x+d*s,z:z+d*c})
      }
      return { home:x, way }
    } }
  }
  return { update, dispose, place, singer, whereabouts }
}
