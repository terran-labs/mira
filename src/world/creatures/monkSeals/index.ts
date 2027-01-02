import { GreetingReply } from '../greeting'
import { Group } from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { worldLavaAltitude } from '../../../../shared/params'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { orTakenBack, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import { worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { registerWildlifeMarkSource } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastMember } from '../cast'
import { rankedHome } from '../returnHome'
import { allOf, laidHomes, type Grounds, type HomeRecipe } from '../home'
import { keepsake } from '../keepsakes'
import { memberOf, type Whereabouts } from '../meet'
import { REEF_BONES } from '../seaFauna'
import { newShielded, SeaFields, type SeaFrame } from '../seaFauna/family'
import { seaSkin } from '../seaFauna/skin'
import { isTropicSea, turtleRoundsForBeach, type TropicSeaPlan } from '../seaFauna/world'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { randomStream } from '../worldFauna/sculpt'
import { beachSteps, clearOfTurtles, offBeach, point, type Beach } from './beach'
import { buildMonkSeal } from './model'
import { resting, sealAt } from './round'
import { sandTracks } from './sand'
import { greeter, type Visit } from './visit'

const kind = 'monk-seals'
/** Hero Monk Seal LOD 0 distances (metres): keep full near geometry past 25 m on Desktop and Phone (#1738). */
export const MONK_SEAL_NEAR_DESKTOP = 28
export const MONK_SEAL_NEAR_MOBILE = 26
export const MONK_SEAL_MID = 44
const family = ['adult','pup','elder','adult'] as const
type Neighbours = { plan(): TropicSeaPlan; palette: ReturnType<typeof seaSkin> }
export interface MonkFamily extends CastMember {
  clear(x:number,z:number,r:number):boolean
  reseat(ctx:WorldFaunaContext):void
}

export const MONK_SEALS = {
  id:kind,
  matches:isTropicSea,
  create(ctx:WorldFaunaContext, reef?:Neighbours) {
    return orTakenBack(made => build(made,ctx,reef))
  },
}

function groundsOf(b: Beach): Grounds {
  const crossing = point(b,8,-b.offshore/2)
  return [[b.x,b.z,17], [crossing.x,crossing.z,b.offshore/2+7]]
}

function monkHome(bed: WorldFaunaContext, reef?: Neighbours): HomeRecipe<Beach[]> {
  return {
    family:kind,
    *plan(ctx) {
      const sea = worldLavaAltitude.value, beaches: Beach[] = []
      const turtles = reef && ctx.sampler === bed.sampler ? reef.plan().turtles :
        yield* turtleRoundsForBeach(ctx.sampler,{sea,seaKind:worldSeaKind.value,frozen:seaFrozen()})
      yield* beachSteps(ctx,sea,turtles,beaches)
      return beaches
    },
    stands: (beaches, untouched) => beaches.every(b => allOf(groundsOf(b),untouched)),
  }
}

function* build(made:{drop():void}, ctx:WorldFaunaContext, reef?:Neighbours): Generator<SliceStep,MonkFamily> {
  const {game,data} = ctx, {camera,scene} = game
  const beaches = yield* laidHomes(ctx,monkHome(ctx,reef))
  let turtles = reef?.plan().turtles
  const home = rankedHome(ctx,beaches ?? [],groundsOf,b => !turtles || clearOfTurtles(b,turtles))
  let beach = home.here
  const ground = (x:number,z:number) => ctx.sampler.heightAt(x,z)
  const mobile = resolvedQualityProfile()==='mobile'
  // The lagoon adds detail to seaSkin before warming it. Use that very
  // pair, since an undecorated copy would compile a separate coat.
  const top = new Group(), palette = reef?.palette ?? keepsake('coat',() => seaSkin(mobile)), batch = new FaunaBatch()
  top.name = 'Tropic monk seals'
  top.visible = false
  const fields = new SeaFields(scene,data.size,mobile)
  const frame:SeaFrame = {t:0,dt:0,now:NaN,view:{x:0,y:0,z:0,size:data.size,reach:1},vehicles:[],people:[],bodies:[]}
  // A cached beach knows the original obstacles. Also check the current
  // buildings before inviting the elder to cross the sand to a visitor.
  function welcome(b: Beach) {
    return greeter({...b,clear:(x,z,r) => b.clear(x,z,r) && (ctx.clear?.(x,z,r) ?? true)},ground)
  }
  let trip:Visit | undefined, invite = beach && welcome(beach)
  const tracks = sandTracks(ground,mobile)
  let registered = false, disposed = false
  let unmark:()=>void = () => {}, unregister:()=>void = () => {}
  const seals = [] as ReturnType<typeof buildMonkSeal>[]
  const shields = family.map(() => newShielded())
  const fits = family.map((_,i) => {
    const s = i===1 ? .51 : 1
    return {radius:s*1.22,rx:s*1.51,ry:s*.74,rz:s*.79}
  })
  function* warm() {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* fields.warm(camera)
    yield tracks.mesh
  }
  const warmUp = {precompileMeshes:warm,precompileQualityMeshes:warm,dispose() {}}
  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    unmark()
    if (registered) game.remove(warmUp)
    tracks.dispose()
    fields.dispose()
    batch.dispose()
    top.removeFromParent()
    retire(top)
    if (!reef) palette.dispose()
  }
  made.drop = dispose
  const coat = {mobile,batch,palette,random:randomStream(data.seed)}
  for (const age of family) {
    yield
    const seal = batch.alike(`monk seal ${age} ${mobile?'mobile':'desktop'}`,() => buildMonkSeal(coat,age))
    seals.push(seal)
    top.add(seal.root)
  }
  yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,ground,REEF_BONES)
  for (const child of top.children) if (child.name!=='Wildlife warm-up' && !child.name.endsWith(', near coat')) child.castShadow = false
  if (beach) tracks.lay(beach)
  top.add(tracks.mesh)
  markStaticCurveTree(top)
  scene.add(top)
  if (typeof game.add==='function') {
    game.add(warmUp,top.name)
    registered = true
  }
  function live() {
    return !disposed && faunaRange.value>0 && !seaFrozen() && worldSeaKind.value===1 &&
      beach?.sea===worldLavaAltitude.value ? beach : undefined
  }

  const poses: ReturnType<typeof sealAt>[] = []
  const poseBufs = family.map(() => resting())
  const replies = family.map((_, i) => new GreetingReply('seal', i))
  let posesFresh = false
  let hadFields = false
  function update(seconds:number) {
    // The reef finishes its new rounds between frames, after the cast answered the stroke.
    const routes = reef?.plan().turtles
    if (routes !== turtles) {
      turtles = routes
      if (home.check(ctx)) leave()
    }
    if (home.arrive()) {
      beach = home.here!
      invite = welcome(beach)
      tracks.lay(beach)
      frame.now = NaN
      posesFresh = false
    }
    const b = live()
    top.visible = false
    if (!b) {
      if (hadFields) { fields.gather(); hadFields = false }
      posesFresh = false
      return
    }
    const eye = camera.position, range = faunaRange.value
    const x = nearestImage(b.x,eye.x,b.size), z = nearestImage(b.z,eye.z,b.size)
    const visible = Math.hypot(x-eye.x,z-eye.z,b.sea-eye.y)<(mobile?85:135)*range+32
    fields.settle()
    const first = !Number.isFinite(frame.now)
    frame.dt = !first && !game.isPaused && seconds>frame.now ? seconds-frame.now : 0
    if (first || frame.dt>0) {
      frame.now = seconds
      frame.t = dayNow()
      frame.vehicles = worldVehicles()
      let nearBeach = visible || Boolean(trip)
      if (!nearBeach) {
        const lim = Math.max(34, b.offshore + 18)
        const lim2 = lim * lim
        for (let i = 0; i < frame.vehicles.length; i++) {
          const v = frame.vehicles[i]
          const dx = wrapDelta(b.x, v.x, b.size), dz = wrapDelta(b.z, v.z, b.size)
          if (dx * dx + dz * dz <= lim2) { nearBeach = true; break }
        }
      }
      if (nearBeach) {
        if (!game.isPaused) trip = invite?.(frame.t,frame.vehicles)
        const solidClear = (wx: number, wz: number, r: number) =>
          b.clear(wx, wz, r) && (ctx.clear?.(wx, wz, r) ?? true)
        for (let i=0;i<seals.length;i++) {
          const p = poses[i] = sealAt(b,i,frame.t,ground,frame.vehicles,trip,poseBufs[i],solidClear)
          fields.sync(shields[i],fits[i],x+p.x-b.x,p.y,z+p.z-b.z,p.yaw,frame,!visible)
        }
        posesFresh = true
        hadFields = true
        fields.gather(seconds)
      } else {
        posesFresh = false
        if (hadFields) { fields.gather(seconds); hadFields = false }
      }
    }
    if (!visible) return
    if (!posesFresh) {
      const solidClear = (wx: number, wz: number, r: number) =>
        b.clear(wx, wz, r) && (ctx.clear?.(wx, wz, r) ?? true)
      for (let i=0;i<seals.length;i++) poses[i] = sealAt(b,i,frame.t,ground,frame.vehicles,trip,poseBufs[i],solidClear)
      posesFresh = true
    }
    top.visible = true
    top.position.set(x,0,z)
    tracks.move(x,z)
    tracks.mesh.visible = Math.hypot(x-eye.x,z-eye.z)<40*range
    const nearActual = Math.max(25, (mobile ? MONK_SEAL_NEAR_MOBILE : MONK_SEAL_NEAR_DESKTOP) * range * (faunaDetail.value ? 1 : 0.96))
    for (let i=0;i<seals.length;i++) {
      const {root,model} = seals[i], p = poses[i]
      const dx = p.x-b.x, dz = p.z-b.z
      const rawDist = Math.hypot(x+dx-eye.x,p.y-eye.y,z+dz-eye.z)
      const d = rawDist/range
      root.visible = d<(mobile?78:120)
      if (!root.visible) continue
      root.userData.level = rawDist<nearActual?0:d<MONK_SEAL_MID?1:2
      root.position.set(dx,p.y,dz)
      root.rotation.set(p.roll,p.yaw,p.pitch,'YZX')
      const pitch = p.pose.headPitch
      p.pose.headPitch -= .36 * replies[i].sample(frame.t, p, b.size, !!trip)
      model.pose(p.pose,frame.t)
      p.pose.headPitch = pitch
    }
    batch.sync()
  }

  function whereabouts(name:string,t:number):Whereabouts | undefined {
    const b = live(), index = memberOf(name,kind)
    if (!b || index===undefined || index>=family.length) return
    const group = family.map((_,i) => {
      const p = sealAt(b,i,t,ground,[],trip)
      const tall = i===1?.28:.55
      return {x:p.x,y:p.y-tall/2,z:p.z,hx:p.hx,hz:p.hz,tall}
    })
    // Look over the grass from the landward shoulder. In portrait the
    // pair lies lengthwise in the frame, with room for both turns.
    const bed = ground(b.x,b.z)
    const view = {
      entry:point(b,-2,11),
      eye:{...point(b,1.51,2.5),y:bed+2.25},
      portraitEye:{...point(b,1.1,.65),y:bed+4.95},
      aim:{...point(b,.03,.8),y:bed+.3},
    }
    return {...group[index],long:index===1?1.14:2.2,keep:8,within:14,herd:group.filter((_,i)=>i!==index),
      about:()=>({home:b.x,hour:12,way:group,view})}
  }
  unmark = registerWildlifeMarkSource(emit => {
    const b = live()
    if (b) emit({kind:'seal',x:b.x,z:b.z,groupId:data.seed})
  })
  unregister = registerWildlifeSource(emit => {
    const b = live()
    if (!b) return
    if (!posesFresh) {
      const now = Number.isFinite(frame.now) ? frame.t : dayNow()
      const cars = worldVehicles()
      for (let i=0;i<seals.length;i++) poses[i] = sealAt(b,i,now,ground,cars,trip,poseBufs[i])
      posesFresh = true
    }
    for (let i=0;i<poses.length;i++) {
      const p = poses[i]
      emit(p.x,p.y,p.z,fits[i].radius,4,kind,i===1?'Monk seal pup':'Monk seal',true,i===2?14:4)
    }
  })
  function leave() {
    beach = invite = trip = undefined
    top.visible = false
    posesFresh = false
    if (hadFields) { fields.gather(); hadFields = false }
  }
  const stays: NonNullable<CastMember['stays']> = (next, _spared, untouched) => {
    ctx = next
    if (home.check(next,untouched)) leave()
    return true
  }
  function reseat(next:WorldFaunaContext) { stays(next,()=>false,()=>false) }
  // Shore birds plan once. They need to leave both beaches free, even during an absence.
  const clear = (x:number,z:number,r:number) => !beaches || beaches.every(b => offBeach(b,x,z,r))
  top.userData.fauna = {get beach(){return beach}, seals, poses, frame, update, triangles:batch.triangles}
  update(0)
  return { update, dispose, whereabouts, clear, stays, reseat, grounds: home.grounds, round: () => home.reserved && groundsOf(home.reserved) }
}
