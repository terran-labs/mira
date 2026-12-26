import * as T from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../../core/quality'
import { LateJob, orTakenBack, type SliceStep } from '../../../../core/sliced'
import { CREATURE_SOUND_SLAP, emitCreatureSound, onWildlifeHorn } from '../../../creatureSounds'
import { markStaticCurveTree } from '../../../curve'
import { lodHysteresis, lodViewFactor, wantedLevel } from '../../../lod/lodTransitions'
import { worldPeople, worldVehicles } from '../../../people'
import { dayNow } from '../../../sky/dayCycle'
import { waterStep } from '../../../water/splash'
import { registerWildlifeSource } from '../../../wildlifeRegistry'
import { creatureRoom } from '../../events'
import { guardBodies } from '../../volcanicFauna/guards'
import type { WorldFaunaContext } from '../../worldFauna'
import { FaunaBatch } from '../../worldFauna/batch'
import { joint, randomStream } from '../../worldFauna/sculpt'
import { clearance, footprints, gather, makeRoom, stride } from './traffic'
import { court, courtMaterials, courtStandIns } from './court'
import { blend, chaseSeconds, courtStart, period, play, schedule, tagRound } from './games'
import { desert, territories, world, type Site } from './habitat'
import { basilisk, morphs, scales } from './model'
import { attention, newPose, stand, visit, watch, type Move, type Strike } from './motion'

function* build(made:{drop:()=>void},ctx:WorldFaunaContext):Generator<SliceStep,{update:(seconds:number)=>void;dispose:()=>void}> {
  const {game,sampler,data:{size}}=ctx
  const sites=yield* territories(ctx)
  if (!sites.length) return { update(){},dispose(){} }
  yield
  const mobile=resolvedQualityProfile()==='mobile'
  const ground=(x:number,z:number)=>sampler.heightAt(x,z)
  const drawn=ctx.drawnGround?.heightAt ?? ground
  const top=joint(game.scene,'Desert Lizards')
  let palette:ReturnType<typeof scales>
  let materials:ReturnType<typeof courtMaterials>
  let standIns:ReturnType<typeof courtStandIns>
  const drop:(()=>void)[]=[]
  let disposed=false
  function dispose() {
    if (disposed) return
    disposed=true
    for (const fn of drop) fn()
    stage.drop()
    top.removeFromParent()
    top.clear()
  }
  made.drop=dispose
  function group(site:Site) {
    const batch=new FaunaBatch()
    let arena:ReturnType<typeof court>
    const animals=Array.from({length:4},(_,i)=>{
      const root=joint(top,'Desert lizard '+i)
      const rig=basilisk(root)
      const p={...newPose(),x:site.x,y:site.y,z:site.z}
      root.visible=false
      root.userData.onLegs=true
      return { root,rig,p, drawn:undefined as Move|undefined, from:undefined as Move|undefined }
    })
    const bodies=new LateJob((function*():Generator<SliceStep,void>{
      stage.now()
      arena=court(top,site,drawn,mobile,materials,ctx.drawnGround)
      arena.group.visible=false
      drop.push(arena.dispose)
      yield
      const coat={batch,palette,mobile,random:randomStream(ctx.data.seed)}
      for (const [i,a] of animals.entries()) {
        const morph=morphs[i%3]
        yield* batch.alikeSteps(morph,()=>a.rig.sculpt(coat,morph))
        a.rig.pose(a.p)
        yield
      }
      yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,drawn)
      if (!bounds.radius) {
        const first=animals[0]
        Object.assign(bounds,batch.fitEllipsoid(first.root,[0,1,2,3].flatMap(q=>[true,false].map(wet=>()=>{
          first.rig.pose({...newPose(),wet,run:1,pitch:wet ? 1.04 : .09,phase:q*Math.PI*.5})
        })),.02))
        for (const actor of guards.actors) actor.radius=bounds.radius
      }
      markStaticCurveTree(top)
    })())
    drop.push(()=>{ bodies.drop(); batch.dispose() })
    const games=schedule(site.seed)
    function height(move:Move) {
      const {x,z}=world(site,move.u,move.v)
      return Math.max(drawn(x,z),ctx.liquidHeightAt(x,z))+move.hop
    }
    let start=-Infinity, horn=-Infinity, invited=-Infinity, frozen=-Infinity, near=false, last=-Infinity
    let mode='game', changed=-Infinity
    let lastSound=0, now=0, rushing=false
    const reaches=[0,0]
    const mark=()=>site
    const at=new T.Vector3()
    const hit:Strike=(x,y,z,side,yaw)=>{
      arena.strike(x+offsetX,y,z+offsetZ,now)
      waterStep(game,at.set(x+offsetX,y,z+offsetZ),yaw,side)
      emitCreatureSound(CREATURE_SOUND_SLAP,x,y,z)
    }
    let offsetX=0,offsetZ=0
    const hear=onWildlifeHorn(pos=>{
      if (Math.abs(pos.y-site.y)<8 && wrapDistance(site.x,site.z,pos.x,pos.z,size)<20) horn=dayNow()
    })
    drop.push(hear,registerWildlifeSource(visit=>{
      for (const {p} of animals) visit(p.x,p.y+.11,p.z,.4,3.4,'desert-lizards','Desert Lizards · Lizard Games',true,attention,mark)
    }))
    function update(t:number) {
      now=t
      const eye=game.camera.position
      offsetX=nearestImage(site.x,eye.x,size)-site.x
      offsetZ=nearestImage(site.z,eye.z,size)-site.z
      const d=Math.hypot(site.x+offsetX-eye.x,site.z+offsetZ-eye.z,site.y-eye.y)
      const range=faunaRange.value
      reaches[0]=(faunaDetail.value ? 6 : 4)*range
      reaches[1]=16*range
      const zoom=lodViewFactor(game.camera.fov)
      const shown=range>0 && d<(mobile ? 48 : 78)*range+24
      arena.group.visible=range>0 && d<42*range
      if (!shown && t>=last && t-last<.2) {
        arena.foam(t)
        for (const a of animals) a.root.visible=false
        return
      }
      const vehicles=worldVehicles()
      const people=vehicles.length ? vehicles : worldPeople()
      const visitor=visit(site,people,size)
      const hulls=footprints(site,people,size)
      const guest=hulls.find(h=>h.parked && clearance(h,0,0)<2.35)
      if (visitor.near && !near) start=t
      near=visitor.near
      // A parked visitor can briefly pause a local game. Keep the pack
      // running over water and never shift a shared room's timetable.
      const age=t-start
      const offset=creatureRoom() || !Number.isFinite(age) || start%period<courtStart ? 0 : Math.max(0,Math.min(age,1.1,(3.3-age)*.5))
      // A toot or a fast arrival invites the pack into tag. Keep the
      // pebble in play through the run, then laugh and catch breath.
      if (horn>invited || (visitor.rush && !rushing && t-invited>tagRound)) {
        invited=horn>invited ? horn : t
      }
      rushing=visitor.rush
      const elapsed=t-invited
      const extra=elapsed>=0 && elapsed<chaseSeconds+2.6
      const watching=extra ? undefined : guest
      if (!watching) frozen=-Infinity
      else if (!Number.isFinite(frozen)) frozen=t-offset
      const clock=extra ? Math.floor(invited/period)*period+1+elapsed : watching ? frozen : t-offset
      const next=watching ? 'guest' : extra ? 'invited' : 'game'
      const continuous=t>=last && t-last<.2
      if (mode!==next || (extra && invited>changed)) {
        mode=next
        changed=t
        for (const a of animals) a.from=continuous ? a.drawn : undefined
      }
      const match=play(games,clock)
      const audible=!watching && t>last && t-last<.2
      if (audible && match.sound && lastSound!==match.sound)
        emitCreatureSound(match.sound,site.x,site.y,site.z)
      lastSound=match.sound
      for (const [i,a] of animals.entries()) {
        const {root,rig,p}=a
        const move=match.moves[i]
        if (watching) gather(move,watching,i,t)
        else if (match.game!=='chase' && move.speed<4) watch(move,visitor,age,t+i)
        makeRoom(move,hulls)
        if (continuous && a.drawn) {
          if (a.from && t>=changed && t-changed<.5) blend(move,a.from,(t-changed)*2)
          stride(move,a.drawn,t-last,hulls,height)
        }
        a.drawn=move
        stand(p,site,move,t+i*.029,ground,ctx.liquidHeightAt,shown && t>last && t-last<.2 ? hit : undefined)
        const x=p.x+offsetX,z=p.z+offsetZ
        const dist=Math.hypot(x-eye.x,p.y-eye.y,z-eye.z)
        root.visible=shown && dist<(mobile ? 48 : 78)*range
        if (!root.visible) continue
        root.userData.level=wantedLevel(dist*zoom,reaches,root.userData.level ?? -1,lodHysteresis.value)
        root.position.set(x,p.y+(p.wet ? 0 : drawn(p.x,p.z)-ground(p.x,p.z)),z)
        root.rotation.y=p.yaw
        rig.pose(p)
      }
      arena.group.position.set(offsetX,0,offsetZ)
      arena.draw(match,animals,!!watching,hulls,t)
      arena.foam(t)
      last=t
    }
    return {site,animals,batch,bodies,get arena(){return arena},update}
  }
  const groups:ReturnType<typeof group>[]=[]
  // Only the shader inputs need to exist for the covered GPU draw.
  const stage=new LateJob((function*():Generator<SliceStep,void>{
    palette=scales(mobile)
    materials=courtMaterials(mobile)
    standIns=courtStandIns(top,mobile,materials)
    drop.push(standIns.dispose,materials.dispose,palette.dispose)
    for (const g of groups) g.batch.standIn(top,palette.fur,palette.polished,!mobile,32,drawn)
    markStaticCurveTree(top)
  })())
  for (const site of sites) { groups.push(group(site)); yield }
  // All residents share a shape. Fit it once, before the first one is shown.
  const bounds={offsetX:0,offsetY:0,rx:0,ry:0,rz:0,radius:0}
  const guards=guardBodies(game,groups.flatMap(g=>g.animals.map(a=>({root:a.root,bounds}))),size,mobile)
  drop.push(guards.dispose)
  function* warm() {
    if (disposed) return
    stage.now()
    for (const g of groups) yield* g.batch.warmMeshes(game.camera)
    yield* standIns.meshes
    yield* guards.warm()
  }
  const cover={
    precompileMeshes:warm,precompileQualityMeshes:warm,dispose(){},
    async warmCpuDuringBatch(yieldFrame:(label:string)=>Promise<void>) {
      if (disposed) return
      const local=worldPeople()[0] ?? ctx.data.layout.spawns[0]
      const eye=game.camera.position
      for (const {site,bodies} of groups) {
        if (wrapDistance(site.x,site.z,eye.x,eye.z,size)<200 ||
            (local && wrapDistance(site.x,site.z,local.x,local.z,size)<200))
          await bodies.covered(yieldFrame,'Building desert lizards',2)
      }
    },
  }
  game.add?.(cover,'Desert lizards')
  drop.push(()=>game.remove?.(cover))
  let last=-Infinity, previous=-Infinity
  function update(seconds:number) {
    if (disposed) return
    guards.finishWarm()
    const dt=Number.isFinite(previous) && !game.isPaused ? Math.min(.1,Math.max(0,seconds-previous)) : 0
    if (last===-Infinity || (!game.isPaused && seconds!==previous)) last=dayNow()
    previous=seconds
    for (const g of groups) {
      if (!g.bodies.done && game.worldInView) void g.bodies.sliced(2)
      if (!g.bodies.done) continue
      g.update(last)
      g.batch.sync()
    }
    guards.update(dt,seconds,[],top.position)
  }
  top.userData.fauna={groups}
  // Headless simulations have no cover or render loop.
  if (!game.add) for (const g of groups) g.bodies.now()
  update(0)
  return {update,dispose}
}

export const LIZARDS={
  id:'desert-lizards',matches:desert,
  create:(ctx:WorldFaunaContext)=>orTakenBack(made=>build(made,ctx)),
}
