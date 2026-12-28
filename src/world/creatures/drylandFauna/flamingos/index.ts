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
import { waterStep } from '../../../water/splash'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../../wildlifeMarks'
import { registerWildlifeSource } from '../../../wildlifeRegistry'
import type { CastFamily, CastMember } from '../../cast'
import { memberOf, type Whereabouts } from '../../meet'
import { guardBodies } from '../../volcanicFauna/guards'
import type { WorldFaunaContext } from '../../worldFauna'
import { FaunaBatch, shieldBetween, type ShieldEllipsoid } from '../../worldFauna/batch'
import { joint, materials, randomStream } from '../../worldFauna/sculpt'
import { lineDance } from './dance'
import { flamingo, plumages } from './model'
import { place, saltPool, shore, station } from './pool'
import { invitations, NOTICE } from './visits'

function sized(bounds:ShieldEllipsoid,s:number) {
  return {offsetX:bounds.offsetX*s,offsetY:bounds.offsetY*s,rx:bounds.rx*s,ry:bounds.ry*s,rz:bounds.rz*s,radius:bounds.radius*s}
}

function* flock(made:{drop:()=>void},ctx:WorldFaunaContext):Generator<SliceStep,CastMember> {
  const pool=yield* saltPool(ctx)
  if(!pool) return {update(){},dispose(){}}
  const {game,sampler,data:{seed,size}}=ctx
  const land=(x:number,z:number)=>sampler.heightAt(x,z)
  const {x,z,hx,hz,water}=pool
  const mobile=resolvedQualityProfile()==='mobile'
  const dance=lineDance(pool,land,randomStream(seed^0x31a4),ctx.clear)
  const invite=invitations(pool)
  const top=joint(game.scene,'Salt pool flamingos')
  const palette=materials(mobile,true),batch=new FaunaBatch()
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
    const rig=yield* batch.alikeSteps(paint,()=>flamingo(coat,root,paint))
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

  const mark:WildlifeMark={kind:'flamingos',x,z}
  const home={x,z,y:water+.6}
  const family=()=>home
  const activity=()=>dance.birds[5].pose.stretch>.45 ? 'Dancing' : 'Wading'
  drop.push(registerWildlifeMarkSource(emit=>{ if(faunaRange.value) emit(mark) }))
  drop.push(registerWildlifeSource(visit=>{
    if(!faunaRange.value) return
    for(const b of dance.birds) visit(b.x,b.y+.68*b.scale,b.z,.63*b.scale,4,'flamingos','Flamingos',true,NOTICE,family,activity)
  }))

  const passes:WorldPerson[]=[],reaches=[0,0],at=new Vector3()
  const ring=(x:number,y:number,z:number,yaw:number,side:number)=>{
    waterStep(game,at.set(x+top.position.x,y,z+top.position.z),yaw,side,true)
  }
  let last=-Infinity,held=dayNow(),wasNear=false
  function update(seconds:number) {
    if(disposed || !Number.isFinite(seconds)) return
    guards.finishWarm()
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
  const line=dance.birds.map(b=>{
    const u=station(b.i),p=place(pool,u,shore(pool,u))
    return {...p,y:land(p.x,p.z),hx,hz,tall:1.37*b.scale}
  })
  // Look along the falling edge of the bank. Straight across it,
  // the sand masks the feet even from above a driver's eye height.
  const view={
    entry:place(pool,6,13.2),
    aim:{...place(pool,-6.1,-.65),y:water+.6},
    eye:{...place(pool,-10.38,2.12),y:water+1.68},
    portrait:{...place(pool,-12.03,.43),y:water+1.62},
    halfWidth:.38,
  }
  const about=()=>({home:x,way:line,hour:16,view})
  function whereabouts(animal:string):Whereabouts|undefined {
    const i=memberOf(animal,'flamingos')
    if(i===undefined || !line[i] || !faunaRange.value) return
    return {...line[i],herd:line.filter((_,k)=>i!==k),keep:8,company:11,about}
  }
  update(0)
  return {update,whereabouts,dispose}
}

export const FLAMINGOS={
  id:'desert-flamingos',
  matches:data=>isFeaturePermitted(resolveBiomeContext({settings:data.settings}),'fauna:desert-flamingos'),
  create:(ctx:WorldFaunaContext)=>orTakenBack(made=>flock(made,ctx)),
} satisfies CastFamily
