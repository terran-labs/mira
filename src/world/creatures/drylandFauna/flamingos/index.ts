import { Vector3 } from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../../shared/faunaParams'
import { nearestImage } from '../../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../../core/quality'
import { orTakenBack, type SliceStep } from '../../../../core/sliced'
import { isFeaturePermitted, resolveBiomeContext } from '../../../biomeCanon'
import { markStaticCurveTree } from '../../../curve'
import { lodHysteresis, lodViewFactor, wantedLevel } from '../../../lod/lodTransitions'
import { worldPeople, worldVehicles, type WorldPerson } from '../../../people'
import { dayNow } from '../../../sky/dayCycle'
import { sameValue } from '../../../terrain/groundTiles'
import { waterStep } from '../../../water/splash'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../../wildlifeMarks'
import { registerWildlifeSource } from '../../../wildlifeRegistry'
import type { CastFamily, CastMember } from '../../cast'
import { keepsake } from '../../keepsakes'
import { memberOf, type Whereabouts } from '../../meet'
import { guardBodies } from '../../volcanicFauna/guards'
import type { WorldFaunaContext } from '../../worldFauna'
import { FaunaBatch, shieldBetween, type ShieldEllipsoid } from '../../worldFauna/batch'
import { joint, materials, randomStream } from '../../worldFauna/sculpt'
import { lineDance } from './dance'
import { flamingo, plumages } from './model'
import { laidHomes } from '../../home'
import { rankedHome } from '../../returnHome'
import { FLAMINGO_HOME, place, poolGrounds, shore, station, type Pool } from './pool'
import { invitations, NOTICE } from './visits'

function sized(bounds:ShieldEllipsoid,s:number) {
  return {offsetX:bounds.offsetX*s,offsetY:bounds.offsetY*s,rx:bounds.rx*s,ry:bounds.ry*s,rz:bounds.rz*s,radius:bounds.radius*s}
}

function* flock(made:{drop:()=>void},ctx:WorldFaunaContext):Generator<SliceStep,CastMember> {
  const choices=yield* laidHomes(ctx,FLAMINGO_HOME)
  const site=rankedHome(ctx,choices??[],poolGrounds)
  const original=choices?.[0]
  if(!original) return {update(){},dispose(){},stays:()=>true,reseat(){},round:()=>undefined}
  const {game,data:{seed,size}}=ctx
  const land=(x:number,z:number)=>ctx.sampler.heightAt(x,z)
  const clear=(x:number,z:number,r:number)=>ctx.clear?.(x,z,r)??true
  const mobile=resolvedQualityProfile()==='mobile'
  const steps=(pool:Pool)=>lineDance(pool,land,randomStream(seed^0x31a4),clear)
  let pool=site.here
  let dance=steps(pool??original),invite=invitations(pool??original)
  const top=joint(game.scene,'Salt pool flamingos')
  const palette=keepsake('plumage',()=>materials(mobile,true)),batch=new FaunaBatch()
  let disposed=false
  const drop=[()=>batch.dispose(),palette.dispose]
  function dispose() {
    if(disposed) return
    disposed=true
    for(const fn of drop) fn()
    top.removeFromParent()
    top.clear()
  }
  made.drop=dispose
  yield

  // Sculpt four plumages under the arrival cover. Each wearer has its
  // own skeleton, even when it shares the first bird's weighted geometry.
  function* build(bird:typeof dance.birds[number]) {
    const root=joint(top,'Flamingo '+(bird.i+1))
    root.userData.onLegs=true
    const variant=bird.young ? 3 : ((bird.i+seed)>>>0)%3
    const paint=plumages[variant]
    const coat={mobile,palette,batch,random:randomStream(seed^(0x2441+variant*6151))}
    const rig=yield* batch.alikeSteps(`flamingo ${seed} ${variant} ${mobile}`,()=>flamingo(coat,root,paint))
    return {root,rig,bird}
  }
  const rigs=[]
  for(const b of dance.birds) {
    rigs.push(yield* build(b))
    yield
  }
  yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,land)
  const first=rigs[0]
  const closed=batch.fitEllipsoid(first.root,[()=>first.rig.pose({}),()=>first.rig.pose({stretch:1}),
    ()=>first.rig.pose({feed:1})],.02)!
  yield
  const open=batch.fitEllipsoid(first.root,[()=>first.rig.pose({salute:1,stretch:1})],.02)!
  const flock=rigs.map(a=>{
    const s=a.bird.scale
    a.root.scale.setScalar(s)
    const bounds=sized(closed,s)
    a.root.userData.shieldBounds=bounds
    return {...a,bounds,closed:sized(closed,s),open:sized(open,s)}
  })
  const guards=guardBodies(game,flock,size,mobile)
  drop.push(guards.dispose)
  markStaticCurveTree(top)
  function* warm() {
    if(disposed) return
    yield* batch.warmMeshes(game.camera)
    yield* guards.warm()
  }
  const cover={precompileMeshes:warm,precompileQualityMeshes:warm,dispose(){}}
  game.add?.(cover,'Flamingos')
  drop.push(()=>game.remove?.(cover))

  const mark:WildlifeMark={kind:'flamingos',x:0,z:0}
  const home={x:0,z:0,y:0}
  const family=()=>home
  const activity=()=>dance.birds[5].pose.stretch>.45 ? 'Dancing' : 'Wading'
  drop.push(registerWildlifeMarkSource(emit=>{ if(pool && faunaRange.value) emit(mark) }))
  drop.push(registerWildlifeSource(visit=>{
    if(!pool || !faunaRange.value) return
    for(const b of dance.birds) visit(b.x,b.y+.68*b.scale,b.z,.63*b.scale,4,'flamingos','Flamingos',true,NOTICE,family,activity)
  }))

  const passes:WorldPerson[]=[],reaches=[0,0],at=new Vector3()
  const ring=(x:number,y:number,z:number,yaw:number,side:number)=>{
    waterStep(game,at.set(x+top.position.x,y,z+top.position.z),yaw,side,true)
  }
  let last=-Infinity,held=dayNow(),wasNear=false
  function update(seconds:number) {
    if(disposed || !Number.isFinite(seconds)) return
    if(site.arrive()) move(site.here)
    guards.finishWarm()
    if(!pool) return
    const {x,z,water}=pool
    const fresh=!Number.isFinite(last)
    const dt=fresh || game.isPaused ? 0 : Math.min(.1,Math.max(0,seconds-last))
    if(fresh || (!game.isPaused && seconds!==last)) held=dayNow()
    last=seconds
    const eye=game.camera.position,range=faunaRange.value
    top.position.set(nearestImage(x,eye.x,size)-x,0,nearestImage(z,eye.z,size)-z)
    const dx=eye.x-top.position.x,dz=eye.z-top.position.z
    const distance=Math.hypot(dx-x,dz-z,eye.y-water)
    const near=range>0 && distance<((mobile?69:108)*range+12)
    const cars=worldVehicles()
    if(fresh || near || wasNear || distance<NOTICE+22) {
      const visit=game.isPaused ? undefined : invite(held,worldPeople())
      dance.update(held,cars,visit,near && wasNear && dt>0 ? ring : undefined)
    }
    if(!fresh && !near && !wasNear) return
    wasNear=near
    const zoom=lodViewFactor(game.camera.fov)
    reaches[0]=(faunaDetail.value ? 7 : 4.8)*range
    reaches[1]=(mobile?22:33)*range
    for(const a of flock) {
      const {root,rig,bird:b}=a
      root.visible=near
      root.position.set(b.x,b.y,b.z)
      root.rotation.y=-b.heading
      if(!near) continue
      const d=Math.hypot(dx-b.x,eye.y-b.y,dz-b.z)
      root.userData.level=wantedLevel(d*zoom,reaches,root.userData.level??-1,lodHysteresis.value)
      rig.pose(b.pose)
      shieldBetween(a.closed,a.open,b.pose.salute,a.bounds)
      guards.actors[b.i].radius=a.bounds.radius
    }
    passes.length=0
    for(const c of cars) if((c.vx??0)**2+(c.vz??0)**2>=1) passes.push(c)
    guards.update(dt,seconds,passes,top.position)
    batch.sync()
  }
  function visit(pool:Pool) {
    const {x,z,hx,hz,water}=pool
    mark.x=home.x=x
    mark.z=home.z=z
    home.y=water+.6
    const line=dance.birds.map(b=>{
      const u=station(b.i),p=place(pool,u,shore(pool,u))
      return {...p,y:land(p.x,p.z),hx,hz,tall:1.37*b.scale}
    })
    // Look along the falling edge of the bank, clear of the near sand.
    const view={
      entry:place(pool,6,13.2),
      aim:{...place(pool,-6.1,-.65),y:water+.6},
      eye:{...place(pool,-10.38,2.12),y:water+1.68},
      portrait:{...place(pool,-12.03,.43),y:water+1.62},
      halfWidth:.38,
    }
    const about=()=>({home:x,way:line,hour:16,view})
    return (animal:string):Whereabouts|undefined=>{
      const i=memberOf(animal,'flamingos')
      if(i===undefined || !line[i] || !faunaRange.value) return
      return {...line[i],herd:line.filter((_,k)=>i!==k),keep:8,company:11,about}
    }
  }
  let beside=pool && visit(pool)
  function move(next:Pool|undefined) {
    if(sameValue(next,pool)) return
    pool=next
    beside=next && visit(next)
    wasNear=false
    last=-Infinity
    if(!next) {
      for(const a of flock) a.root.visible=false
      guards.update(0,held,[],top.position)
      batch.sync()
      return
    }
    dance=steps(next)
    invite=invitations(next)
    for(const a of flock) a.bird=dance.birds[a.bird.i]
  }
  function settle(now:WorldFaunaContext,untouched?:Parameters<typeof site.check>[1]) {
    ctx=now
    if(site.check(now,untouched)) move(undefined)
    return true
  }
  if(pool) update(0)
  else {
    for(const a of flock) a.root.visible=false
    batch.sync()
  }
  return {update,whereabouts:animal=>beside?.(animal),dispose,
    stays(now,_spared,untouched){ return settle(now,untouched) },
    reseat(now){ settle(now) },
    grounds:site.grounds,round:()=>site.reserved && poolGrounds(site.reserved),
  }
}

export const FLAMINGOS={
  id:'desert-flamingos',
  matches:data=>isFeaturePermitted(resolveBiomeContext({settings:data.settings}),'fauna:desert-flamingos'),
  create:(ctx:WorldFaunaContext)=>orTakenBack(made=>flock(made,ctx)),
} satisfies CastFamily
