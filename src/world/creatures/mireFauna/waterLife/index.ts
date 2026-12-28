import { Color, Group, Vector3 } from 'three/webgpu'
import { faunaRange } from '../../../../../shared/faunaParams'
import { worldLavaAltitude } from '../../../../../shared/params'
import { nearestImage } from '../../../../../shared/wrap'
import { LateJob, type SliceStep } from '../../../../core/sliced'
import { markStaticCurveTree } from '../../../curve'
import { registerLodKind } from '../../../lod/lodTransitions'
import { worldVehicles } from '../../../people'
import { seaSettled } from '../../../seaLevel'
import { dayNow } from '../../../sky/dayCycle'
import { GroundTiles } from '../../../terrain/groundTiles'
import { seaFrozen } from '../../../terrain/seaIce'
import { worldSeaKind } from '../../../terrain/settings'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../../wildlifeMarks'
import { registerWildlifeSource } from '../../../wildlifeRegistry'
import { Arrival } from '../../arrival'
import type { CastMember } from '../../cast'
import { homeSteps, livesAtSteps } from '../../home'
import { SwimDraw } from '../../iceFauna/smallLife/draw'
import type { Whereabouts } from '../../meet'
import type { WorldFaunaContext } from '../../worldFauna'
import { chorus } from '../motion'
import { archerfish } from './archerfish'
import { glowShrimp } from './glowShrimp'
import { lilySwim, SHRIMP } from './motion'
import { LILY_HOME, padStands, RANGE, SCHOOL, type Pool } from './pool'
import { ramp } from './skin'
import { waterPlay } from './spray'

function scales(id: string, near: number, middle: number) {
  return registerLodKind({id,levels:['near','middle','far'],transition:'dither',shadow:'none',
    reaches: () => [near, Math.max(near+.45,middle*faunaRange.value)]})
}
const shrimpLevels = scales('mire.glowShrimp',1.05,3.6)
// The amber of Mire's lantern hearts, in linear light.
const amber = new Color(0xff9026)
const scalesSkin = {form:archerfish,name:'Archerfish',centimetres:30,glass:false,levels:scales('mire.archerfish',1.95,6.8)}

function resident(p: Pool, i: number, surface: WorldFaunaContext['liquidHeightAt']) {
  const cloud: WildlifeMark = {kind:'glow-shrimp',x:p.x,z:p.z,groupId:2*i}
  const school: WildlifeMark = {kind:'archerfish',x:p.x+p.dx*SCHOOL,z:p.z+p.dz*SCHOOL,groupId:2*i+1}
  const group = {...cloud,y:p.water-.46}, trio = {...school,y:p.water-.083}
  return {p, cloud,school,swim:lilySwim(i,surface),group:()=>group,trio:()=>trio}
}

/** The map, Search and the room know every pool before its first skin
 * is made. Only one pool can be in range, so they share five meshes. */
export function* lilySteps(ctx: WorldFaunaContext) {
  const {game,data} = ctx
  const surface = (x: number, z: number) => ctx.liquidHeightAt(x,z)
  const populate = (p: Pool & { slot: number }) => resident(p,p.slot,surface)
  let grounds = new GroundTiles(data.size)
  function* survey(next: WorldFaunaContext) {
    const {plan,asMade} = yield* homeSteps(next,LILY_HOME)
    // Listen for undo at the lost pads too.
    const original = asMade ? [] : yield* livesAtSteps(next,{...LILY_HOME, stands: () => true})
    grounds = new GroundTiles(data.size)
    for (const p of [...plan ?? [],...original ?? []]) grounds.cover(p.x,p.z,5)
    return plan ?? []
  }
  let pools = (yield* survey(ctx)).map(populate)
  const top = new Group(), base = new Vector3()
  top.name = 'Among the lilies'
  const shrimp = new SwimDraw({
    form: level => glowShrimp(level,game.camera.position),
    name:'Glow shrimp',centimetres:15,glass:true,levels:shrimpLevels,
  },SHRIMP,top)
  const fish = new SwimDraw(scalesSkin,3,top)
  const play = waterPlay(top,(x,z) => ctx.sampler.heightAt(x,z))
  const meshes = [...shrimp.meshes,...fish.meshes,...play.meshes]
  const bodies = new LateJob((function* (): Generator<SliceStep,void> {
    yield* shrimp.build()
    yield* fish.build()
    markStaticCurveTree(top)
  })())
  const warm = {
    precompileLongestMeshes: () => [shrimp.meshes[1]],
    precompileMeshes: () => meshes,
    precompileQualityMeshes: () => meshes,
    warmCpuDuringBatch: (next: (label: string) => Promise<void>) => bodies.covered(next,'Among the lilies'),
    dispose() {},
  }
  game.scene.add(top)
  if (typeof game.add === 'function') game.add(warm,'Mire lily pools')
  else bodies.now()

  let last = -Infinity, now = NaN, water = worldLavaAltitude.value
  let disposed = false, live = false, pending: LateJob | undefined
  const unmark = registerWildlifeMarkSource(emit => {
    if (live) for (const {cloud,school} of pools) { emit(cloud); emit(school) }
  })
  const unregister = registerWildlifeSource(emit => {
    if (live) for (const {swim,group,trio} of pools) {
      for (const a of swim.shrimp) if (a.visible) emit(a.x,a.y,a.z,.10,2,'glow-shrimp','Glow shrimp',true,6,group)
      for (const a of swim.fish) if (a.visible) emit(a.x,a.y,a.z,.18,2,'archerfish','Archerfish',true,10,trio)
    }
  })

  // Every pool shares the same draws, even after losing the last pad.
  // Keep an untouched pool swimming while the lost one is being replaced.
  const stays: CastMember['stays'] = (after, _spared, untouched) => {
    ctx = after
    return (!pending || pending.done) && untouched(grounds) && pools.every(({p}) => padStands(p,after))
  }
  function reseat(after: WorldFaunaContext) {
    ctx = after
    pending?.drop()
    water = worldLavaAltitude.value
    pools = pools.filter(({p}) => p.water === water && padStands(p,after))
    const arrival = after.arrival && new Arrival(after.data,after.sampler,after.clear,after.plants)
    pending = new LateJob((function* () {
      const next = {...after,arrival}
      const plan = yield* survey(next)
      pools = plan.map(p => {
        const kept = pools.find(row => row.cloud.groupId === 2*p.slot && row.p.x === p.x && row.p.z === p.z &&
          row.p.dx === p.dx && row.p.dz === p.dz)
        if (!kept) return populate(p)
        kept.p = p
        return kept
      })
      last = -Infinity
    })())
    if (game.worldInView) void pending.sliced()
    else pending.now()
  }

  function update(seconds: number) {
    if (disposed) return
    live = top.visible = false
    if (worldSeaKind.value !== 1 || seaFrozen() || !seaSettled() || faunaRange.value <= 0) return
    if (water !== worldLavaAltitude.value) {
      const grove = ctx.grove && ctx.garden ? {...ctx.grove,grottos:ctx.garden.layout()} : ctx.grove
      reseat({...ctx,grove})
    }
    if (!pools.length || (game.isPaused && !Number.isFinite(last) && Number.isFinite(now))) return
    const advance = !Number.isFinite(last) || (!game.isPaused && seconds > last)
    const dt = advance && Number.isFinite(last) ? seconds-last : 0
    if (advance) {
      last = seconds
      now = dayNow()
      const people = worldVehicles()
      for (const {p,swim} of pools) swim.sample(p,now,people,!game.isPaused)
    }
    live = true
    if (!bodies.done && game.worldInView) void bodies.sliced()
    if (!bodies.done) return
    const eye = game.camera.position
    const reach = Math.min(1,faunaRange.value)
    for (const {p,swim} of pools) {
      base.set(nearestImage(p.x,eye.x,data.size),water,nearestImage(p.z,eye.z,data.size))
      if (base.distanceTo(eye) > RANGE*reach) continue
      top.visible = true
      const night = chorus(now,p.x,p.size)
      // From a low seat the reflected sky swamps a lamp just two pixels
      // wide. Compensate only across the surface at night, smoothly with
      // distance. A diver beside the same cloud sees its ordinary light.
      const across = ramp(eye.y-water,0,.65)*ramp(base.distanceTo(eye),5,12)
      const pulse = Math.sin((now+p.phase)*Math.PI/3)
      shrimp.lamp.value.copy(amber).multiplyScalar(1 + night*(.37+.33*pulse+across*(11+3*pulse)))
      shrimp.sync(swim.shrimp,eye,data.size,dt,reach)
      fish.sync(swim.fish,eye,data.size,dt,reach)
      play.update(p,swim.fish,fish,base,night)
      break
    }
  }

  function whereabouts(name: string): Whereabouts | undefined {
    const small = name === 'glow-shrimp'
    if (!live || !pools.length || (!small && name !== 'archerfish')) return
    const row = pools[0], p = row.p, centre = small ? row.group() : row.trio()
    const tall = small ? .37 : .22
    // Hold the middle of the cloud. Following one drifting member would
    // move the visitor's camera every time a shrimp feeds.
    return {x:centre.x,y:centre.y-tall/2,z:centre.z,tall,hx:-p.dx,hz:-p.dz,
      about:()=>({home:p.x,hour:12,way:[],pool:{x:centre.x,z:centre.z,water:p.water}})}
  }
  function dispose() {
    if (disposed) return
    disposed = true
    live = false
    pending?.drop()
    bodies.drop()
    unregister()
    unmark()
    if (typeof game.remove === 'function') game.remove(warm,false)
    shrimp.dispose()
    fish.dispose()
    play.dispose()
    top.removeFromParent()
  }
  const handle = { update,dispose,whereabouts,bodies,stays,reseat,get pools() { return pools },
    triangles: (level: number) => shrimp.triangles(level)+fish.triangles(level) }
  top.userData.fauna = handle
  update(0)
  return handle
}
