import * as T from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../../core/quality'
import { mountDuneSound } from '../../../../audio/DuneHum'
import { findFace, type Face } from '../../../dunes/face'
import { setDunePath } from '../../../dunes/clearing'
import { humEnvelope, type Song } from '../../../dunes/mode'
import { duneTrack } from '../../../dunes/track'
import { showSand } from '../../../terrain/duneRelief'
import { LateJob, orTakenBack, type SliceStep } from '../../../../core/sliced'
import { CREATURE_SOUND_SLAP, emitCreatureSound, onWildlifeHorn } from '../../../creatureSounds'
import { markStaticCurveTree } from '../../../curve'
import { lodHysteresis, lodViewFactor, wantedLevel } from '../../../lod/lodTransitions'
import { worldPeople, worldVehicles } from '../../../people'
import { dayNow } from '../../../sky/dayCycle'
import { waterStep } from '../../../water/splash'
import { registerWildlifeSource } from '../../../wildlifeRegistry'
import { guardBodies } from '../../volcanicFauna/guards'
import type { WorldFaunaContext } from '../../worldFauna'
import { FaunaBatch } from '../../worldFauna/batch'
import { joint, randomStream } from '../../worldFauna/sculpt'
import { attention, clearance, footprints, inspect, keepClear, makeRoom, stride, visitor } from './traffic'
import { balance, skimmingStones, surf } from './surf'
import { court, courtMaterials, courtStandIns } from './court'
import { play, schedule } from './games'
import { baskHeight, desert, territories, world, type Site } from './habitat'
import { basilisk, scales } from './model'
import { newPose, stand, type Move, type Strike } from './motion'

function* build(made:{drop:()=>void},ctx:WorldFaunaContext):Generator<SliceStep,{update:(seconds:number)=>void;dispose:()=>void}> {
  const {game,sampler,data:{size}}=ctx
  const sites=yield* territories(ctx)
  const face=desert(ctx.data) ? yield* findFace(ctx,sites) : undefined
  if (!sites.length && !face) return { update(){},dispose(){} }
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
  const track=face && duneTrack(face,size,ground)
  const sound={x:0,y:0,z:0,hz:0,strength:0}
  let song:Song|undefined
  let stones:ReturnType<typeof skimmingStones>|undefined
  if (face) drop.push(setDunePath(ctx.data,face),mountDuneSound(sound),()=>showSand(face,undefined,0,game.camera.position,size))
  // All residents share a shape. Fit it once, before the first one is shown.
  const bounds=Array.from({length:4},()=>({offsetX:0,offsetY:0,rx:0,ry:0,rz:0,radius:0}))
  function group(site:Site,dune?:Face) {
    const batch=new FaunaBatch()
    let arena:ReturnType<typeof court>|undefined
    const games=schedule(site.seed,site)
    const animals=(dune ? games.pack.slice(0,3) : games.pack).map((self,i)=>{
      const root=joint(top,'Desert lizard '+i)
      const rig=basilisk(root)
      const p={...newPose(),x:site.x,y:site.y,z:site.z}
      root.visible=false
      root.userData.onLegs=true
      return { root,rig,p,self,bounds:bounds[i],drawn:undefined as Move|undefined }
    })
    const bodies=new LateJob((function*():Generator<SliceStep,void>{
      stage.now()
      if (!dune) {
        arena=court(top,site,drawn,mobile,materials,ctx.drawnGround)
        arena.group.visible=false
        drop.push(arena.dispose)
      }
      yield
      const coat={batch,palette,mobile,random:randomStream(ctx.data.seed)}
      for (const a of animals) {
        const morph=a.self.coat
        yield* batch.alikeSteps(morph,()=>a.rig.sculpt(coat,morph))
        a.rig.pose(a.p)
        yield
      }
      yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,drawn)
      if (!bounds[0].radius) {
        const first=animals[0]
        const fit=batch.fitEllipsoid(first.root,[0,1,2,3].flatMap(q=>[true,false].map(wet=>()=>{
          first.rig.pose({...newPose(),wet,rise:wet ? 1 : 0,run:1,pitch:wet ? 1.04 : .09,phase:q*Math.PI*.5})
        })),.02)!
        // Same proportions and poses, different lengths. Scale the
        // contact ellipsoid and its centre with the root, at every LOD.
        for (const {id,coat} of games.pack) {
          for (const key of ['offsetX','offsetY','rx','ry','rz','radius'] as const)
            bounds[id][key]=fit[key]*coat.size
        }
        guards.actors.forEach((actor,i)=>{ actor.radius=bounds[i%4].radius })
      }
      for (const a of animals) a.root.scale.setScalar(a.self.coat.size)
      markStaticCurveTree(top)
    })())
    drop.push(()=>{ bodies.drop(); batch.dispose() })
    function height(move:Move) {
      const {x,z}=world(site,move.u,move.v)
      return Math.max(ground(x,z)+baskHeight(site,move.u,move.v),ctx.liquidHeightAt(x,z))+move.hop
    }
    function dry(u:number,v:number) {
      const {x,z}=world(site,u,v)
      return ground(x,z)>ctx.liquidHeightAt(x,z)+.035 && (!ctx.bare || ctx.bare(x,z,.55))
    }
    let horn=-Infinity, last=-Infinity, lastSound=0, now=0
    const reaches=[0,0]
    const mark=()=>site
    const at=new T.Vector3()
    const hit:Strike=(x,y,z,side,yaw)=>{
      arena?.strike(x+offsetX,y,z+offsetZ,now)
      waterStep(game,at.set(x+offsetX,y,z+offsetZ),yaw,side)
      emitCreatureSound(CREATURE_SOUND_SLAP,x,y,z)
    }
    let offsetX=0,offsetZ=0
    const hear=onWildlifeHorn(pos=>{
      if (Math.abs(pos.y-site.y)<8 && wrapDistance(site.x,site.z,pos.x,pos.z,size)<20) horn=dayNow()
    })
    drop.push(hear,registerWildlifeSource(visit=>{
      for (const {p,self} of animals) visit(p.x,p.y+.11*self.coat.size,p.z,.4*self.coat.size,3.4,'desert-lizards','Desert Lizards · Lizard Games',true,attention,mark)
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
      if (arena) arena.group.visible=range>0 && d<42*range
      if (dune) stones?.begin()
      if (!shown && t>=last && t-last<.2) {
        arena?.foam(t)
        for (const a of animals) a.root.visible=false
        return
      }
      const vehicles=worldVehicles(),people=worldPeople()
      const hulls=footprints(site,vehicles.length ? vehicles : people,size)
      const guest=visitor(hulls,people)
      const continuous=t>=last && t-last<.2
      const match=dune ? undefined : play(games,t)
      const covered=hulls.some(h=>clearance(h,0,0)<1.55)
      const audible=!covered && continuous && t>last
      if (audible && match?.sound && lastSound!==match.sound)
        emitCreatureSound(match.sound,site.x,site.y,site.z)
      lastSound=match?.sound ?? 0
      for (const [i,a] of animals.entries()) {
        const {root,rig,p}=a
        const ride=dune && surf(dune,i,t,song)
        const move=ride?.move ?? match!.moves[i]
        const visiting=guest && match && inspect(games,match,guest,i,dry)
        if (t>=horn && t<horn+1.4) {
          move.tilt+=.31*Math.sin((t-horn)*Math.PI/1.4)
          move.nod+=.36*Math.sin((t-horn)*Math.PI*4/1.4)
        }
        makeRoom(move,hulls)
        if (continuous && a.drawn) stride(move,a.drawn,t-last,hulls,height)
        if (ride && t!==last) keepClear(move,hulls)
        root.userData.visiting=visiting ? guest.id : undefined
        a.drawn=move
        stand(p,site,move,t+i*.029,ground,ctx.liquidHeightAt,arena && shown && t>last && t-last<.2 ? hit : undefined)
        if (ride?.board) balance(p,ride)
        const x=p.x+offsetX,z=p.z+offsetZ
        const dist=Math.hypot(x-eye.x,p.y-eye.y,z-eye.z)
        root.visible=shown && dist<(mobile ? 48 : 78)*range
        if (!root.visible) continue
        root.userData.level=wantedLevel(dist*zoom,reaches,root.userData.level ?? -1,lodHysteresis.value)
        root.position.set(x,p.y+(p.wet ? 0 : drawn(p.x,p.z)-ground(p.x,p.z)),z)
        root.rotation.y=p.yaw
        rig.pose(p,ride?.board)
        if (ride) stones?.draw(i,root,rig.frame,ride)
      }
      if (arena && match) {
        arena.group.position.set(offsetX,0,offsetZ)
        arena.draw(match,animals,covered,hulls,t)
        arena.foam(t)
      }
      last=t
    }
    return {site,animals,batch,bodies,games,get arena(){return arena},update}
  }
  const groups:ReturnType<typeof group>[]=[]
  // Only the shader inputs need to exist for the covered GPU draw.
  const stage=new LateJob((function*():Generator<SliceStep,void>{
    palette=scales(mobile)
    materials=courtMaterials(mobile)
    standIns=courtStandIns(top,mobile,materials)
    if (face) {
      stones=skimmingStones(top,materials.stone,mobile)
      drop.push(stones.dispose)
    }
    drop.push(standIns.dispose,materials.dispose,palette.dispose)
    for (const g of groups) g.batch.standIn(top,palette.fur,palette.polished,!mobile,32,drawn)
    markStaticCurveTree(top)
  })())
  for (const site of sites) { groups.push(group(site)); yield }
  const riders=face && group(face,face)
  if (riders) groups.push(riders)
  const guards=guardBodies(game,groups.flatMap(g=>g.animals),size,mobile)
  drop.push(guards.dispose)
  function* warm() {
    if (disposed) return
    stage.now()
    for (const g of groups) yield* g.batch.warmMeshes(game.camera)
    yield* standIns.meshes
    if (stones) yield stones.mesh
    yield* guards.warm()
  }
  const cover={
    precompileMeshes:warm,precompileQualityMeshes:warm,dispose(){},
    async warmCpuDuringBatch(yieldFrame:(label:string)=>Promise<void>) {
      if (disposed) return
      const local=worldPeople()[0] ?? ctx.data.layout.spawns[0]
      const eye=game.camera.position
      for (const {site,bodies} of groups) {
        if (site===face || wrapDistance(site.x,site.z,eye.x,eye.z,size)<200 ||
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
    if (last===-Infinity || (!game.isPaused && seconds!==previous)) {
      last=dayNow()
      if (track) {
        song=track(last,worldVehicles())
        sound.strength=song ? song.strength*humEnvelope(last-song.start,song.strength) : 0
        if (song && (sound.hz!==song.mode.frequency || sound.x!==song.x || sound.z!==song.z)) {
          sound.x=song.x; sound.z=song.z; sound.y=ground(song.x,song.z)
          sound.hz=song.mode.frequency
        }
      }
    }
    if (face) showSand(face,song,last,game.camera.position,size)
    previous=seconds
    for (const g of groups) {
      if (!g.bodies.done && game.worldInView) void g.bodies.sliced(2)
      if (!g.bodies.done) continue
      g.update(last)
      g.batch.sync()
    }
    guards.update(dt,seconds,[],top.position)
  }
  top.userData.fauna={groups:groups.slice(0,sites.length),riders}
  // Headless simulations have no cover or render loop.
  if (!game.add) for (const g of groups) g.bodies.now()
  update(0)
  return {update,dispose}
}

export const LIZARDS={
  id:'desert-lizards',matches:desert,
  create:(ctx:WorldFaunaContext)=>orTakenBack(made=>build(made,ctx)),
}
