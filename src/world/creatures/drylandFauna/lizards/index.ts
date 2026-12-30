import * as T from 'three/webgpu'
import { attribute, uniform } from 'three/tsl'
import { faunaDetail, faunaRange } from '../../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../../shared/wrap'
import { flashSwitches } from '../../../../core/flashSwitches'
import type { System } from '../../../../core/Game'
import { resolvedQualityProfile } from '../../../../core/quality'
import { retire } from '../../../../core/retire'
import { LateJob, orTakenBack, type SliceStep } from '../../../../core/sliced'
import { CREATURE_SOUND_SLAP, emitCreatureSound, onWildlifeHorn } from '../../../creatureSounds'
import { markStaticCurveTree } from '../../../curve'
import { linkHour } from '../../../linkStart'
import { lodDitherKeep } from '../../../lod/lodFadeNode'
import { lodFadeSeconds, lodHysteresis, lodViewFactor, wantedLevel } from '../../../lod/lodTransitions'
import { worldPeople, worldVehicles } from '../../../people'
import { dayNow } from '../../../sky/dayCycle'
import { daylightWhere } from '../../../sky/hourWhere'
import { shedWater, waterStep } from '../../../water/splash'
import { registerWildlifeSource } from '../../../wildlifeRegistry'
import { guardBodies } from '../../volcanicFauna/guards'
import { MEET_LENS, meetAnimal, memberOf, type Whereabouts } from '../../meet'
import type { WorldFaunaContext } from '../../worldFauna'
import type { CastMember } from '../../cast'
import { holding, keepsake } from '../../keepsakes'
import { FaunaBatch } from '../../worldFauna/batch'
import { joint, randomStream } from '../../worldFauna/sculpt'
import { attention, clearance, footprints, inspect, makeRoom, revs, stride, visitor, warm as warmedUp } from './traffic'
import { slabPlan } from './slabPlan'
import { slabSolids } from './slab'
import { type court, courtSteps, courtMaterials, courtStandIns } from './court'
import { rack } from './bowling'
import { sunDayEpoch, sunTimeOfDay } from '../../../sky/skyParams'
import { surfGuide, type Resident } from './company'
import { backHome, bedtime, chaseSeconds, circuitStart, courtStart, extraRun, leaveEarly, period,
  play, restStart, rideEnd, runStart, schedule, surfHour, within, type Match } from './games'
import { sameSpot, settle, settled, yardSteps, type Settled } from './settled'
import { paddleBed } from './paddles'
import { surfCrew } from './surfCrew'
import { plantView, surfArrival } from './surfArrival'
import { edgeSand } from './surfSand'
import { surfTrail } from './surfTrail'
import { paddleClearings, recordPaddleContacts } from '../../../terrain/sceneryFootprints'
import type { TerrainData } from '../../../terrain/generate'
import { sameValue } from '../../../terrain/groundTiles'
import { circuit, desert, world, type Site } from './habitat'
import { basilisk, scales } from './model'
import { newPose, stand, type Move, type Strike } from './motion'

// Only the first question chooses the lens. After the last descent of
// this trip, look ahead once, without advancing a leaf or the room clock.
export function surfVisit(pack:readonly Resident[],at:ReturnType<typeof surfCrew>['at'],t:number) {
  const round=Math.floor(t/period)
  const delay=pack.map(()=>Infinity)
  function consider(cycle:number) {
    const local=t-cycle*period
    for (const {run,decision} of at(cycle)) {
      if (!surfGuide(pack[run.id])) continue
      const offset=local>=run.stop ? run.repeat : 0
      const launch=run.launch+offset
      if (local>=run.stop+offset || decision<=Math.max(local,launch)) continue
      delay[run.id]=Math.max(0,launch-local)
    }
  }
  consider(round)
  if (!delay.some(Number.isFinite)) consider(round+1)
  const order=pack.map(a=>a.id).sort((a,b)=>Number(surfGuide(pack[b]))-Number(surfGuide(pack[a]))
    || (delay[a]===delay[b] ? pack[b].coat.size-pack[a].coat.size : delay[a]-delay[b]))
  // Either face is fine when both guides are on their leaves together.
  // Otherwise the camera must not trade a rider for a friend at home.
  return {order,offers:delay[order[0]]===delay[order[1]] ? 2 : 1}
}

function bunkView(site:Site,rock:ReturnType<typeof slabPlan>,aspect=1,guide?:number) {
  const entry=site.approach
  if (!entry) return
  const bunk=rock.beds[entry.side<0 ? 0 : 2]
  // If the guides are nearest, their usual portrait framing cuts off the
  // far stack. Aim midway between the outer ropes without stepping back.
  if (guide!==undefined && aspect<1 && rock.beds[guide].v===bunk.v) {
    const u=2.3,v=3.72,back=u-bunk.u
    const edge=Math.max(...bunk.anchors.map(a=>Math.abs(a.v)))
    const near=Math.atan2(v-edge,back),far=Math.atan2(v+edge,back)
    if (Math.tan((far-near)/2)<.9*aspect*MEET_LENS) {
      const centre=v-back*Math.tan((near+far)/2)
      return {entry,fov:39,
        eye:{...world(site,u,entry.side*v),y:site.y+1.96},
        aim:{...world(site,bunk.u,entry.side*centre),y:site.y+bunk.h+.32},
        subjects:[-edge,edge].map(end=>({...world(site,bunk.u,end),long:0})),
      }
    }
    // Narrower still, frame just the near pair, closer and whole.
    return {entry,fov:39,
      eye:{...world(site,1.55,entry.side*4.06),y:site.y+2.15},
      aim:{...world(site,bunk.u,bunk.v+entry.side*.16),y:site.y+bunk.h+.32},
    }
  }
  return {entry,fov:39,
    eye:{...world(site,2.65,entry.side*3.63),y:site.y+1.96},
    aim:{...world(site,bunk.u,bunk.v),y:site.y+bunk.h+.32},
  }
}

// Compare the skyline directly behind the sleepers, once per night
// arrival. The lower one leaves more sky above the upper hammock.
function skyline(view:ReturnType<typeof bunkView>,ground:(x:number,z:number)=>number) {
  if (!view) return Infinity
  const {eye,aim}=view, dx=aim.x-eye.x, dz=aim.z-eye.z, back=Math.hypot(dx,dz)
  let high=-Infinity
  for (const d of [6,9,14,22,31,45,65,90]) {
    const y=ground(aim.x+dx*d/back,aim.z+dz*d/back)
    high=Math.max(high,(y-eye.y)/(d+back))
  }
  return high
}

// Look across the two shoulders of the ramp from the pond side of the
// approach. The inner seats are in shade at noon. A runner crossing
// the rock must not pull the lens away from the pair that stayed.
function sunView(site:Site, rock:ReturnType<typeof slabPlan>, positions:readonly {x:number;y:number;z:number;long:number}[], match:Match, later:Match, order:number[]) {
  const entry=site.approach
  if (!entry) return
  const level=site.y+rock.deck
  const atHome=positions.map((p,i)=>{
    const dx=p.x-site.x,dz=p.z-site.z
    const u=dx*site.dx+dz*site.dz,v=dz*site.dx-dx*site.dz
    const id=order[i], next=later.moves[id]
    const stays=match.beds[id]===0 && later.beds[id]===0 && Math.hypot(next.u-u,next.v-v)<.18
    return {p,u,v,stays}
  }).filter(a=>a.stays && Math.hypot(a.u,a.v)<3.2 && Math.abs(a.p.y-level)<.15)
  atHome.sort((a,b)=>b.u-a.u)
  if (atHome.length<2) return
  const [a,b]=atHome
  const shoulder=entry.side<0 ? 0 : 1
  const {u,v}=rock.spots[shoulder]
  const eye=world(site,u+1,v+entry.side*2.32)
  return {entry,fov:39,eye:{...eye,y:level+1.4},subjects:[a.p,b.p],
    aim:{...world(site,(a.u+b.u)/2,(a.v+b.v)/2),y:level+.09}}
}

// A fallen cairn no longer blocks the lens. It becomes a landmark
// again when the last pebble returns to its place.
function standingPins(match:Match) {
  let mask=0
  for (let i=1;i<match.pins.length;i++) {
    const p=match.pins[i]
    if (!p.removed && (p.fall<.5 || (match.rebuild?.target===i && match.rebuild.progress>.6))) mask|=1<<i
  }
  return mask
}

// These small court props are below the vehicle's clearance checks but
// high enough to hide a lizard. Prefer the open side of the guide, now
// and as the lens follows. Leave distance and safe parking to meet.ts.
function courtView(site:Site):NonNullable<Whereabouts['lensCost']> {
  const plan=slabPlan(site)
  const props:{x:number;z:number;radius:number;reach:number;pin?:number}[]=[]
  for (const bed of plan.beds) if (!bed.upper)
    for (const {u,v} of bed.anchors) props.push({...world(site,u,v),radius:.2,reach:2.2})
  for (let v=plan.wall.minV;v<=plan.wall.maxV;v+=.28)
    props.push({...world(site,plan.wall.u,v),radius:.43,reach:6})
  for (let i=1;i<=6;i++) {
    const {u,v}=rack(i)
    props.push({...world(site,u,v),radius:.28,reach:2.4,pin:1<<i})
  }
  return (angle,back,looks)=>{
    const dx=Math.sin(angle),dz=Math.cos(angle)
    let worst=0
    for (let i=0;i<looks.length;i++) {
      const p:typeof looks[number] & {pinsUp?:number}=looks[i]
      const weight=i<=6 ? 1 : .45
      if (worst>=weight) break
      for (const rock of props) {
        if (rock.pin && !((p.pinsUp??0)&rock.pin)) continue
        const x=rock.x-p.x,z=rock.z-p.z
        const along=x*dx+z*dz
        if (along<=0 || along>=rock.reach || along>=back) continue
        const across=Math.abs(x*dz-z*dx)
        // Anywhere across a standing cairn hides the head. Feather the
        // cost outside it, leaving room for the guide to turn.
        const solid=rock.pin ? .11 : 0
        if (across<rock.radius) worst=Math.max(worst,weight*Math.min(1,(rock.radius-across)/(rock.radius-solid)))
      }
    }
    // From the open edge the bunks frame the family. Out on the
    // sand the same lens follows the walker, with no preference.
    const p=looks[0]
    const onDeck=Math.hypot(p.x-site.x,p.z-site.z)<3.9
    return 2.6*worst+(onDeck ? 2.4*(1-dx*site.dx-dz*site.dz) : 0)
  }
}

/** A job that finds what its family has put by (keepsakes.ts), whenever its pieces are done. */
function* kept(later:ReturnType<typeof holding>,job:Generator<SliceStep,void>):Generator<SliceStep,void> {
  try {
    for (;;) {
      const step=later(()=>job.next())
      if (step.done) return
      yield step.value
    }
  } finally { job.return() }
}

function* build(made:{drop:()=>void},ctx:WorldFaunaContext):Generator<SliceStep,CastMember> {
  const {game,sampler,data:{size}}=ctx
  // The lists stay the same ones for as long as the family lives. What is in them changes when somebody shapes the ground.
  const {laid,plan}=yield* settled(ctx), {sites,slides,fans}=plan
  if (!sites.length && !fans.length) return { update(){},dispose(){},round:()=>undefined }
  yield
  /** The world as somebody last shaped it (#542). */
  let land=ctx
  const mobile=resolvedQualityProfile()==='mobile'
  const ground=(x:number,z:number)=>sampler.heightAt(x,z)
  const drawn=ctx.drawnGround?.heightAt ?? ground
  const top=joint(game.scene,'Desert Lizards')
  // What they and their courts are painted with waits for their next making after a brush stroke (#542, keepsakes.ts).
  const palette=keepsake('coat',()=>scales(mobile)), materials=keepsake('court',()=>courtMaterials(mobile,ctx.look))
  const later=holding()
  /** The family that rides, though its slope be dug away for now: its bodies are made for it. */
  const boards=laid.sites.find(site=>laid.slides.has(site))?.slot
  let standIns:ReturnType<typeof courtStandIns>
  let sand:ReturnType<typeof edgeSand> | undefined
  let tracks:ReturnType<typeof surfTrail> | undefined
  const drop:(()=>void)[]=[]
  // Only the shader inputs need to exist for the covered GPU draw.
  const stage=new LateJob((function*():Generator<SliceStep,void>{ later(prepare) })())
  const groups:ReturnType<typeof group>[]=[]
  /** Whoever is still to come after a stroke: at home again, or at another bank (#542). */
  let coming:LateJob|undefined
  let disposed=false
  let cancelWarm:(()=>void)|undefined
  function dispose() {
    if (disposed) return
    disposed=true
    cancelWarm?.()
    // Named before its parts are taken out: the next making draws before these give up their shaders (retire.ts).
    retire(top)
    coming?.drop()
    for (const g of groups) g.leave()
    for (const fn of drop) fn()
    stage.drop()
    top.removeFromParent()
    top.clear()
  }
  made.drop=dispose
  const paddles=paddleBed(top,fans,size,drawn,mobile,laid.fans.length+4*laid.sites.length)
  drop.push(paddles.dispose)
  let solids:ReturnType<typeof slabSolids>|undefined
  let on:TerrainData, forget=()=>{}, unspring=()=>{}
  /** What the terrain knows of the rock and the plants it knows by its data, and a brush makes that anew (#542). */
  function publish(data:TerrainData) {
    forget()
    on=data
    forget=recordPaddleContacts(data,fans,Array.from(slides,([home,{foot,uphill,length}])=>{
      const a=Math.atan2(home.dz,home.dx)+uphill
      return {...world(home,foot.u,foot.v),dx:Math.cos(a),dz:Math.sin(a),length}
    }))
    // Keep stones and grass out from the start, even on a slow renderer.
    const clear=paddleClearings(data)
    for (const site of sites) clear?.register({x:site.x,z:site.z,radius:4,clearance:0,category:'rock'})
    solids?.follow(data)
  }
  function spring() {
    unspring()
    if (ctx.desertSprings) unspring=ctx.desertSprings(paddles.springSites(ground))
  }
  drop.push(()=>{ forget(); unspring(); solids?.dispose() })
  publish(ctx.data)
  /** Courts nobody has seen come yet, because somebody is looking or parked there. */
  const away=new Set<Site>()
  function reveal() {
    top.visible=true
    const late=(site:Site)=>away.has(site) || (coming && !coming.done && !groups.some(g=>g.site===site))
    solids=slabSolids({game,data:on},sites.filter(s=>!late(s)))
    if (fans.length) spring()
  }
  // A visible rebuild must keep the plants in place. On WebGL without
  // parallel linking the live queue cannot request a hidden pipeline.
  const link=meetAnimal(flashSwitches.meet)
  // Warmup chooses the family before the sky has taken the hour in the link.
  const requestedHour=link==='desert-lizard'
    ? linkHour(new URLSearchParams(globalThis.location?.search).get('time')) : undefined
  let compiled=!game.warmHiddenMeshes || (game.worldInView && game.isPreEntry?.()===false) ||
    link==='desert-lizard' || link==='lizard-surf' ||
    (game.backend==='webgl' && !(game.renderer.backend as {parallel?:unknown}).parallel)
  // Kept with the paints that fade by it: made again half way, they would never have come in whole.
  const arrival=keepsake('arrival',()=>uniform(1))
  arrival.value=compiled ? 1 : 0
  materials.sand.opacity=1
  top.visible=false
  if (compiled) reveal()
  yield
  // All residents share a shape. Fit it once, before the first one is shown.
  const bounds=Array.from({length:4},()=>({offsetX:0,offsetY:0,rx:0,ry:0,rz:0,radius:0}))
  /** How far off a court is drawn, metres at the reference lens. */
  const courtReach=()=>140*Math.max(1,faunaRange.value)
  const clock=surfArrival()
  const ridden=(site:Site)=>site===plan.surf ? slides.get(site) : undefined
  function group(site:Site) {
    const batch=new FaunaBatch(), own:(()=>void)[]=[]
    let arena:ReturnType<typeof court>
    const slide=ridden(site)
    const games=schedule(site.seed,site,size,slide?.harvest,plan.shared,clock)
    const crew=slide ? surfCrew(site,slide,games,ground,size,height,paddles.harvest) : undefined
    const animals=games.pack.map((self,i)=>{
      const root=joint(top,'Desert lizard '+i)
      const rig=basilisk(root,site.slot===boards)
      const p={...newPose(),x:site.x,y:site.y,z:site.z}
      root.visible=false
      root.userData.onLegs=true
      return { root,rig,p,self,bounds:bounds[i],drawn:undefined as Move|undefined,bedtime:bedtime(games,i) }
    })
    // Each family has shapes of its own, by its number: the other may be gone.
    const shapeOf=({self}:{self:{id:number}})=>`lizard ${site.slot} ${self.id} ${site.slot===boards}`
    // Made after a stroke, they wear what the family has put by, so that no shader is built for them in view.
    const bodies=new LateJob(kept(later,(function*():Generator<SliceStep,void>{
      stage.now()
      arena=yield* courtSteps(top,site,drawn,mobile,materials,land.drawnGround,land)
      arena.group.visible=false
      own.push(arena.dispose)
      yield
      const coat={batch,palette,mobile,random:randomStream(ctx.data.seed)}
      for (const a of animals) {
        yield* batch.alikeSteps(shapeOf(a),()=>a.rig.sculpt(coat,a.self.coat))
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
    })()))
    own.push(()=>{ bodies.drop(); batch.dispose() })
    const worn=batch.expect(animals.map(shapeOf))
    function height(move:Move) {
      const {x,z}=world(site,move.u,move.v)
      const h=move.h??games.rock.topAt(move.u,move.v)
      return (h===undefined ? Math.max(ground(x,z),land.liquidHeightAt(x,z)) : site.y+h)+move.hop
    }
    function dry(u:number,v:number) {
      const {x,z}=world(site,u,v)
      return ground(x,z)>land.liquidHeightAt(x,z)+.035 && (!land.bare || land.bare(x,z,.55))
    }
    let horn=-Infinity, last=-Infinity, lastSound=0, now=0
    let wasInView=false
    const revving=revs()
    let dash=-Infinity, scout=-1
    const reaches=[0,0]
    const mark=()=>site
    const at=new T.Vector3()
    const hit:Strike=(x,y,z,side,yaw,speed)=>{
      arena.strike(x+offsetX,y,z+offsetZ,now)
      waterStep(game,at.set(x+offsetX,y,z+offsetZ),yaw,side,false,speed)
      emitCreatureSound(CREATURE_SOUND_SLAP,x,y,z)
    }
    let offsetX=0,offsetZ=0
    const hear=onWildlifeHorn(pos=>{
      if (Math.abs(pos.y-site.y)<8 && wrapDistance(site.x,site.z,pos.x,pos.z,size)<20) horn=dayNow()+clock.offset
    })
    own.push(hear,registerWildlifeSource(visit=>{
      if (away.has(site) || !groups.some(g=>g.animals===animals)) return
      for (const {p,self} of animals) visit(p.x,p.y+.11*self.coat.size,p.z,.4*self.coat.size,3.4,'desert-lizards','Desert Lizards · Lizard Games',true,attention,mark)
    }))
    function update(t:number,arriving=false) {
      now=t
      // The link can set the hour after warmup, even between the last
      // covered update and the first visible one. A stride from the old
      // position would carry a sleeping lizard across the deck at bunk height.
      const inView=game.worldInView!==false
      if (!inView || !wasInView) for (const a of animals) a.drawn=undefined
      wasInView=inView
      const eye=game.camera.position
      offsetX=nearestImage(site.x,eye.x,size)-site.x
      offsetZ=nearestImage(site.z,eye.z,size)-site.z
      const d=Math.hypot(site.x+offsetX-eye.x,site.z+offsetZ-eye.z,site.y-eye.y)
      const range=faunaRange.value
      reaches[0]=(faunaDetail.value ? 6 : 4)*range
      reaches[1]=16*range
      const zoom=lodViewFactor(game.camera.fov)
      const reach=(mobile ? 48 : 78)*range
      const shown=range>0 && (arriving || d<reach+(crew ? 70 : 24))
      arena.group.visible=arriving || d*zoom<courtReach()
      arena.group.position.set(offsetX,0,offsetZ)
      arena.view(d*zoom,arrival.value)
      if (crew) {
        sand?.begin()
        tracks?.begin(offsetX,offsetZ)
      }
      // Vehicle ownership is independent of the camera and wildlife range.
      const cycle=Math.floor(t/period), local=t-cycle*period
      const vehicles=worldVehicles(),people=worldPeople()
      const cars=vehicles.length ? vehicles : people
      const riders=crew?.clock(local,cycle,cars,game.isPaused,clock)
      const hulls=footprints(site,cars,size)
      const rev=!game.isPaused && revving(t,hulls,cars,people)
      if (!shown && !rev && t>=last && t-last<.2) {
        if (crew) sand?.finish()
        arena.foam(t)
        for (const a of animals) a.root.visible=false
        return
      }
      const guest=visitor(hulls,people)
      const continuous=t>=last && t-last<.2
      const walkers=crew && local>=period-leaveEarly ? crew.at(cycle+1) : riders
      const match=play(games,t,walkers?.map(r=>r.run.id))
      if (rev) {
        horn=t
        if (warmedUp(match) && games.fits(t,t+54) && t>=dash+54) {
          // Check the full visit including the walk home. A visitor must
          // never cancel the lift of a leaf or a stone already in play.
          const end=local+54, plan=games.round(cycle)
          const id=match.curious.find(i=>{
            if (match.moves[i].stage!=='lie') return false
            if (local<backHome && (riders?.length || games.allOut(cycle))) return false
            if (end>=period-leaveEarly && (crew?.at(cycle+1).length || games.allOut(cycle+1))) return false
            if (plan.lapTeam.includes(i) && end>=circuitStart-26 && local<circuitStart+chaseSeconds+20) return false
            if (plan.players.includes(i) && end>=courtStart-26 && local<restStart+11) return false
            return !plan.runners.includes(i) || end<runStart-26 || local>runStart+chaseSeconds+34
          })
          if (id!==undefined) { dash=t; scout=id }
        }
      }
      if (t<dash || !warmedUp(match)) scout=-1
      if (scout>=0) extraRun(games,match,scout,t,dash)
      if (match.find && match.find.u>games.rock.ramp.foot.u) {
        const {x,z}=world(site,match.find.u,match.find.v)
        match.find.h=drawn(x,z)-site.y+(match.find.kind==='stone' ? .031 : .018)
      }
      if (crew && riders?.length) {
        crew.pose(local,cycle,cars,t-last,animals)
        for (const rider of riders) {
          const {run,decision}=rider
          if (shown) tracks?.draw(site,run,local,decision,rider.traffic.until)
          if (rider.trip) match.moves[run.id]=rider.trip.move
        }
        if (riders[0].trip) {
          match.cast=match.cast.filter(i=>!riders.some(r=>r.run.id===i))
          match.runner=match.cast[0]??0
        }
      }
      const covered=hulls.some(h=>clearance(h,0,0)<1.55)
      const audible=!covered && continuous && t>last
      if (audible && match.sound && lastSound!==match.sound)
        emitCreatureSound(match.sound,site.x,site.y,site.z)
      lastSound=match.sound
      for (const [i,a] of animals.entries()) {
        const {root,rig,p}=a
        a.bedtime(t,match,continuous && root.visible && shown ? a.drawn : undefined)
        const move=match.moves[i]
        const surf=riders?.find(r=>r.run.id===i)
        const rider=surf?.trip
        const pickup=rider && surf && local<surf.run.pick ? surf.run : undefined
        const onFoot=!rider || !!pickup
        const visiting=onFoot && guest && (scout!==i || t>=dash+54) && inspect(games,match,guest,i,dry,pickup)
        if (t>=horn && t<horn+5 && !rider) {
          const k=within(t-horn,0,5,.65)
          if (move.curl) move.peek=k*.78
          else {
            move.tilt+=.31*k
            if (warmedUp(match) && (move.stage==='lie' || move.stage==='push')) {
              move.rest=(move.rest??0)*(1-k)
              move.scan=(move.scan??0)*(1-k)
              move.press=k*(.5-.5*Math.cos((t-horn)*Math.PI*1.2))
              move.nod+=move.press*.48
            } else move.nod+=.42*k
          }
        }
        if (onFoot && (!pickup || local<pickup.pick-1.5)) {
          makeRoom(move,hulls)
          if (continuous && a.drawn) stride(move,a.drawn,t-last,hulls,height)
        }
        root.userData.visiting=visiting ? guest.id : undefined
        a.drawn=move
        stand(p,site,move,t+i*.029,ground,land.liquidHeightAt,shown && t>last && t-last<.2 ? hit : undefined,games.rock)
        const x=p.x+offsetX,z=p.z+offsetZ
        const dist=Math.hypot(x-eye.x,p.y-eye.y,z-eye.z)
        root.visible=shown && (arriving || dist<reach)
        if (!root.visible) continue
        const board=rider && surf?.run.place(rider,drawn)
        root.userData.level=wantedLevel(dist*zoom,reaches,root.userData.level ?? -1,lodHysteresis.value)
        let y=p.y+(p.wet || p.onStone ? 0 : drawn(p.x,p.z)-ground(p.x,p.z))
        if (rider && board) {
          // Only the walk to and from the crest has steps.
          p.run=Math.min(1,rider.move.speed/2.3)
          p.phase=t*5*Math.PI
          const {ride,turn}=rider.handling
          if (ride) {
            // Express the blade plane in the sideways stance of the rider.
            const a=-p.yaw-board.bearing, c=Math.cos(a), s=Math.sin(a)
            const along=Math.tan(board.pitch), across=-Math.tan(board.roll)/Math.cos(board.pitch)
            p.slopeX+=(along*c+across*s-p.slopeX)*ride
            p.slopeZ+=(across*c-along*s-p.slopeZ)*ride
            y+=ride*(board.y-y+move.hop)
            sand?.draw(i,t,board,rider.handling.length,turn,move.speed,offsetX,offsetZ)
          }
        }
        root.position.set(x,y,z)
        root.rotation.y=p.yaw
        rig.pose(p,rider?.handling,inView ? t : undefined)
        if (p.flick && continuous && t>last && !p.wet && Math.floor(t*9)!==Math.floor(last*9)) {
          const side=Math.cos(p.phase*.47-6*.63)>0 ? 1 : -1
          rig.tailTip.getWorldPosition(at)
          shedWater(game,at,p.yaw+side*Math.PI/2,p.flick)
        }
      }
      if (crew) {
        sand?.finish()
        tracks?.finish()
      }
      arena.draw(match,animals,covered,hulls,t)
      arena.foam(t)
      last=t
    }
    // A visitor follows a real rider even between trips, when the slope
    // is empty. Parking must leave room on the run and by the fans.
    let visit:ReturnType<typeof surfVisit>|undefined
    let visitEpoch=NaN,visitHour=NaN
    let lensCost:Whereabouts['lensCost']
    // Keep each name on one resident for the whole visit. The home
    // link favours a guide still on the rock when a party is away.
    let family:ReturnType<typeof surfVisit>|undefined
    function locate(which:number,t:number,slope:boolean):(Whereabouts & {pinsUp:number})|undefined {
      if (slope && (!crew || !slide)) return
      const round=Math.floor(t/period), local=t-round*period
      const party=crew?.at(round)??[]
      const walkers=crew && local>=period-leaveEarly ? crew.at(round+1) : party
      const match=play(games,t,walkers.map(r=>r.run.id))
      if (slope && crew) {
        // The first question can precede setting local daylight. Settle
        // on the guide under the cover, then keep that name in play.
        if (!visit || (game.worldInView===false &&
          (visitEpoch!==sunDayEpoch.value || visitHour!==sunTimeOfDay.value))) {
          visitEpoch=sunDayEpoch.value
          visitHour=sunTimeOfDay.value
          const id=clock.guide
          visit=id===undefined ? surfVisit(games.pack,crew.at,t) : {order:[id,5-id,1,0],offers:1}
        }
      } else if (!family) {
        const away=(id:number)=>Number(((local<backHome || local>=period-leaveEarly) && walkers.some(r=>r.run.id===id))
          || match.moves[id].stage==='run' || match.moves[id].stage==='fetch')
        const order=[2,3].sort((a,b)=>away(a)-away(b))
        family={order:[...order,1,0],offers:away(order[0])===away(order[1]) ? 2 : 1}
      }
      const {order,offers}=(slope ? visit : family)!
      const ahead=local<rideEnd && Math.abs(t-last)>=.25 ? crew?.preview(local,round,party) : undefined
      const positions=order.map(id=>{
        const a=animals[id], rider=party.find(r=>r.run.id===id)
        const trip=ahead ? ahead.find(r=>r.run.id===id)?.trip : rider?.run.sample(local,round,rider.decision,true)
        const move=trip?.move??match.moves[id]
        const board=trip?.handling, size=a.self.coat.size
        const tall=(.28+.18*(board?.hold??0)+.055*(board?.ride??0))*size
        const body=.9*size
        const long=board ? body+(board.length-body)*Math.max(board.hold,board.ride) : body
        const p=a.p
        if (a.root.visible && Math.abs(t-last)<.25) {
          return {x:p.x,y:a.root.position.y,z:p.z,hx:Math.cos(p.yaw),hz:-Math.sin(p.yaw),tall,long}
        }
        const {x,z}=world(site,move.u,move.v),yaw=Math.atan2(site.dz,site.dx)+move.heading
        return {x,y:height(move),z,hx:Math.cos(yaw),hz:Math.sin(yaw),tall,long}
      })
      // Reserve space for everyone, even those not offered to the lens.
      const herd=positions.slice(0,offers).filter((_,i)=>i!==which)
      lensCost??=courtView(site)
      const asleep=match.beds[order[which]]>.1
      // The nearest wall disc cradles both sleepers. Frame the whole
      // pair from outside the rock instead of chasing a point inside it.
      const inBeds=match.beds.every(load=>load>.98)
      // From the water side the wall and its four bunks frame the
      // family. Leave the slope guide free to show the next turn.
      const side=asleep ? 0 : (site.approach?.side??0)*.42
      const norm=Math.hypot(1,side)
      const onDeck=Math.hypot(positions[which].x-site.x,positions[which].z-site.z)<3.9
      const best=!onDeck ? undefined : {
        hx:(site.dx-site.dz*side)/norm,hz:(site.dz+site.dx*side)/norm
      }
      // On foot the smaller guide nearly disappears head on. Prefer a
      // little of the flank while keeping the same clearance and height.
      const subject=positions[which], courtCost=lensCost
      const guideCost:Whereabouts['lensCost']=slope && !asleep && subject.tall<.3 ?
        (way,back,looks)=>courtCost(way,back,looks)+
          3*Math.max(0,.38-Math.abs(subject.hx*Math.cos(way)-subject.hz*Math.sin(way))) : courtCost
      return {...subject,herd,keep:7,roaming:true,lensCost:guideCost,best,
        lensUp:asleep ? .68 : onDeck ? .8 : positions[which].tall<.3 ? .46 : undefined,pinsUp:standingPins(match),about:()=>({
          home:site.x,hour:slope ? clock.guide===undefined ? surfHour(site,size,t-clock.offset) : 11 : 9,
          view:slope && clock.byPlant && slide ? plantView(site,slide,ground) :
            inBeds ? bunkView(site,games.rock,game.camera.aspect,order[0]) :
            !slope && !asleep ? sunView(site,games.rock,positions,match,
              play(games,t+6,walkers.map(r=>r.run.id)),order) : undefined,
          way:[site,...positions.slice(offers),...[...Array.from({length:24},(_,i)=>circuit(i*Math.PI/12)),
            ...games.rock.spots,games.rock.ramp.foot].map(p=>world(site,p.u,p.v)),
            ...(slide?.plants??[]),...party.flatMap(({run})=>run.sweep.filter((_,i)=>i%8===0)
              .map(p=>world(site,p.u,p.v)))],
        })}
    }
    /** It is no longer theirs: the rock and everybody on it go. */
    function leave() {
      for (const {root} of animals) { root.removeFromParent(); retire(root) }
      if (arena) retire(arena.group)
      for (const fn of own.splice(0)) fn()
    }
    return {site,slide,animals,batch,bodies,worn,games,crew,get arena(){return arena},update,locate,leave}
  }
  // The car and eye may still be at the pad when the cover asks for
  // bodies. A solo fallback may even finish placing the car after warmup.
  let arriving:typeof groups[number]|undefined
  let homeVisit:typeof arriving
  function destination(name?:string,t=dayNow()) {
    const here=groups.filter(g=>!away.has(g.site))
    if (name==='lizard-surf') return here.find(g=>g.crew)
    if (name!=='desert-lizard' || !here.length) return
    // A late visit can land in the middle of a leaf outing. Select
    // the occupied slab once and keep following that family.
    if (!homeVisit) {
      // Both families sleep at night, irrespective of the surf schedule.
      if (requestedHour!==undefined && here[1]) {
        const {sunrise,sunset}=daylightWhere(here[0].site.z,size,t)
        if (requestedHour<sunrise || requestedHour>=sunset) {
          const horizon=(g:typeof here[number])=>skyline(bunkView(g.site,g.games.rock),ground)
          homeVisit=horizon(here[1])<horizon(here[0]) ? here[1] : here[0]
        }
      }
      const round=Math.floor((t+leaveEarly)/period)
      const out=t<round*period+backHome && here[0].crew
      homeVisit??=out && here[1] ? here[1] : here[0]
    }
    return homeVisit
  }
  // The feet and boards have their own geometry but share the shade
  // program with other animals. Fade these discs' vertex alpha only.
  const shades:{colour:T.BufferAttribute|T.InterleavedBufferAttribute;alpha:number[]}[]=[]
  function prepare() {
    standIns=courtStandIns(top,mobile,materials)
    // For as long as anybody may ride here, though the slope be dug away today.
    if (laid.slides.size) {
      sand=edgeSand(top,materials.pieces,drawn,mobile)
      tracks=surfTrail(top,drawn,mobile,ctx.drawnGround)
      tracks.mesh.material.opacity=1
      drop.push(sand.dispose,tracks.dispose)
    }
    drop.push(standIns.dispose,materials.dispose,palette.dispose)
    for (const g of groups) g.batch.standIn(top,palette.fur,palette.polished,!mobile,32,drawn)
    if (!compiled) {
      const mask=lodDitherKeep(arrival)
      // Stone fades already include arrival. Other pieces carry a steady 1.
      materials.pieces.maskNode=lodDitherKeep(attribute<'float'>('lodFade','float').min(arrival))
      for (const m of [palette.fur,palette.polished,...paddles.meshes.map(m=>m.material)])
        m.maskNode=mask
      for (const mesh of [sand?.shade,...groups.map(g=>g.batch.groundMesh)]) {
        if (!mesh) continue
        const colour=mesh.geometry.getAttribute('color')
        shades.push({colour,alpha:Array.from({length:colour.count},(_,i)=>colour.getW(i))})
      }
    }
    markStaticCurveTree(top)
  }
  for (const site of sites) {
    const g=group(site)
    groups.push(g)
    if (g.crew) yield* g.crew.prepare(clock.time(dayNow()))
    yield
  }
  let guards=guardBodies(game,groups.flatMap(g=>g.animals),size,mobile)
  drop.push(()=>guards.dispose())
  function* meshes() {
    stage.now()
    yield* paddles.warm(game.camera)
    // Both packs use the same two coats, bone count and contact shader.
    if (groups.length) yield* groups[0].batch.warmMeshes(game.camera)
    yield* standIns.meshes
    if (sand && tracks) {
      yield sand.grains
      yield sand.shade
      yield tracks.mesh
    }
    yield* guards.warm()
  }
  function nearby({site}:typeof groups[number]) {
    const local=worldPeople()[0] ?? ctx.data.layout.spawns[0]
    const eye=game.camera.position
    if (wrapDistance(site.x,site.z,eye.x,eye.z,size)<200 ||
      (local && wrapDistance(site.x,site.z,local.x,local.z,size)<200)) return true
    for (const { p } of game.pendingResumes?.() ?? []) {
      if (wrapDistance(site.x,site.z,p[0],p[2],size)<200) return true
    }
    return false
  }
  // A reload can place the car after the survey. Decide at the covered
  // draw, using the same two positions as the CPU preparation below.
  function coverArrival() {
    if (compiled || cancelWarm) return compiled
    const car=worldPeople()[0] ?? ctx.data.layout.spawns[0]
    const resumeClose=[...game.pendingResumes?.() ?? []].some(({p})=>paddles.untilClose({x:p[0],z:p[2]})<=0)
    if (arriving || groups.some(nearby) || paddles.untilClose(game.camera.position)<=0 || (car && paddles.untilClose(car)<=0) || resumeClose) {
      compiled=true
      arrival.value=1
      reveal()
    }
    return compiled
  }
  function* warm() {
    if (!disposed && coverArrival()) yield* meshes()
  }
  // The courts, both sizes of lizard and their shields already have their
  // shader inputs. Only the models themselves need the work in play.
  const queueLateShaders: NonNullable<System['queueLateShaders']> = request => {
    if (disposed || compiled || cancelWarm) return
    cancelWarm=request([...meshes()],()=>{ compiled=true },eye=>{
      let left=paddles.untilClose(eye)
      const reach=courtReach()/lodViewFactor(game.camera.fov)
      for (const {site} of groups) left=Math.min(left,wrapDistance(eye.x,eye.z,site.x,site.z,size)-reach)
      return Math.max(0,left)
    })
  }
  const cover={
    precompileMeshes:warm,precompileQualityMeshes:warm,queueLateShaders,dispose(){},
    async warmCpuDuringBatch(yieldFrame:(label:string)=>Promise<void>) {
      if (disposed || !coverArrival()) return
      const asked=arriving
      const home=asked ?? (!game.worldInView ? destination(meetAnimal(flashSwitches.meet)) : undefined)
      if (home) {
        await home.bodies.covered(yieldFrame,'Building desert lizards',2)
        if (!disposed) {
          home.update(clock.time(game.isPaused ? last : dayNow()),true)
          home.batch.sync()
          console.info('[meet] Desert lizards ready under cover',asked ? 'after the start request' : 'from the link before the start request')
        }
        // A reload keeps the query but resumes at the car. Only an
        // actual request for a start supersedes the nearby court.
        if (asked || disposed) return
      }
      for (const g of groups) if (nearby(g))
        await g.bodies.covered(yieldFrame,'Building desert lizards',2)
    },
    prepareWorldCapture() {
      if (disposed) return
      for (const g of groups) if (!g.bodies.done && nearby(g)) g.bodies.now()
    },
  }
  game.add?.(cover,'Desert lizards')
  drop.push(()=>game.remove?.(cover))
  /** Take up another plan. A court that is as it was lives on untouched. One that is not goes at once, rock and all. */
  function take(next:Settled) {
    const ours=new Map<Site,Site>()
    for (const g of [...groups]) {
      const to=next.sites.find(s=>sameSpot(s,g.site) && s.slot===g.site.slot)
      if (to) {
        ours.set(to,g.site)
        g.site.approach=to.approach
      } else {
        away.delete(g.site)
        solids?.remove(g.site)
        part(g)
      }
    }
    slides.clear()
    for (const [site,slide] of next.slides) slides.set(ours.get(site)??site,slide)
    sites.splice(0,sites.length,...next.sites.map(s=>ours.get(s)??s))
    fans.splice(0,fans.length,...next.fans)
    plan.surf=next.surf && (ours.get(next.surf)??next.surf)
    homeVisit=undefined
    guard()
    if (solids) spring()
  }
  function part(g:typeof groups[number]) {
    groups.splice(groups.indexOf(g),1)
    if (arriving===g) arriving=undefined
    if (g.crew) {
      sand?.begin()
      sand?.finish()
      tracks?.begin(0,0)
      for (const plant of g.slide!.plants) paddles.harvest.delete(plant)
    }
    g.leave()
  }
  /** The shields go with whoever lives here now. */
  function guard() {
    const actors=groups.flatMap(g=>g.animals)
    if (sameValue(guarded,actors.map(a=>a.root.uuid))) return
    guarded=actors.map(a=>a.root.uuid)
    const old=guards
    guards=guardBodies(game,actors,size,mobile)
    old.dispose()
  }
  let guarded=groups.flatMap(g=>g.animals.map(a=>a.root.uuid))
  /** Bring in every family that has a court and is not on it, or lives there by a slope that is gone. */
  function* come():Generator<SliceStep,void> {
    for (const site of [...sites]) {
      const old=groups.find(g=>g.site===site)
      if (old && old.slide===ridden(site)) continue
      const g=later(()=>group(site))
      let whole=false
      try {
        yield
        if (g.crew) yield* g.crew.prepare(dayNow())
        // Where the rock stands already nobody is to see it gone, so the new take over from the old in one step.
        if (old || !game.worldInView || !game.add) yield* g.bodies.steps()
        whole=true
      } finally { if (!whole) g.leave() }
      if (old) {
        part(old)
        if (!away.has(site)) {
          g.update(last)
          g.batch.sync()
        }
      } else if (game.worldInView) away.add(site)
      else solids?.add(site)
      groups.push(g)
      groups.sort((a,b)=>(a.site.slot??0)-(b.site.slot??0))
      yield
      guard()
      yield
    }
  }
  const sees=new T.Frustum(), seen=new T.Matrix4(), rock=new T.Sphere()
  /** Whether a court may come in now: never through a vehicle, nor on new ground while somebody looks at the place. */
  function comes(site:Site) {
    const parked=(v:{x:number;z:number;radius?:number})=>wrapDistance(site.x,site.z,v.x,v.z,size)<4+(v.radius??2)
    if (worldVehicles().some(parked) || worldPeople().some(parked)) return false
    if (laid.sites.some(s=>sameSpot(s,site))) return true
    const {camera}=game, eye=camera.position
    rock.center.set(nearestImage(site.x,eye.x,size),site.y+1,nearestImage(site.z,eye.z,size))
    rock.radius=6
    if (rock.center.distanceTo(eye)*lodViewFactor(camera.fov)>=courtReach()) return true
    seen.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    return !sees.setFromProjectionMatrix(seen,camera.coordinateSystem,camera.reversedDepth).intersectsSphere(rock)
  }
  let last=-Infinity, previous=-Infinity
  function update(seconds:number) {
    if (disposed) return
    const dt=Number.isFinite(previous) && !game.isPaused ? Math.min(.1,Math.max(0,seconds-previous)) : 0
    if (last===-Infinity || (!game.isPaused && seconds!==previous)) last=dayNow()
    // The initial update can precede the shell attaching its entry state.
    const playing=game.worldInView && previous!==-Infinity && !game.isPreEntry?.()
    previous=seconds
    if (playing) {
      const canDefer = () => !disposed && game.worldInView && game.landingSettled !== false && !game.isPreEntry?.()
      if (coming && !coming.done && game.landingSettled !== false) void coming.queued(2, canDefer)
      const approach = courtReach() / lodViewFactor(game.camera.fov) + 60
      const eye = game.camera.position, driver = worldPeople()[0]
      for (const g of groups) {
        if (g.bodies.done) continue
        const close = wrapDistance(g.site.x, g.site.z, eye.x, eye.z, size) < approach ||
          (driver && wrapDistance(g.site.x, g.site.z, driver.x, driver.z, size) < approach)
        if (close) g.bodies.now()
        else if (game.landingSettled !== false) void g.bodies.queued(2, canDefer)
      }
    }
    if (!compiled) {
      if (!cancelWarm && playing) queueLateShaders(game.warmHiddenMeshes.bind(game))
      return
    }
    guards.finishWarm()
    if (arrival.value<1) {
      if (!top.visible) {
        if (!playing || dt<=0 || groups.some(g=>!g.bodies.done)) return
        // A fast driver can beat a busy queue. Never create a rock
        // through their chassis, even if the last shader just finished.
        const car=worldPeople()[0]
        if (car && sites.some(s=>wrapDistance(s.x,s.z,car.x,car.z,size)<4+(car.radius??2))) return
        reveal()
      }
      const seconds=lodFadeSeconds.value
      arrival.value=seconds>0 ? Math.min(1,arrival.value+dt/seconds) : 1
      materials.sand.opacity=arrival.value
      if (tracks) tracks.mesh.material.opacity=arrival.value
      for (const {colour,alpha} of shades) {
        for (let i=0;i<alpha.length;i++) colour.setW(i,alpha[i]*arrival.value)
        colour.needsUpdate=true
      }
    }
    const familyTime=clock.time(last,game.worldInView)
    for (const g of groups) {
      if (!g.bodies.done) continue
      if (away.has(g.site)) {
        if (!comes(g.site)) continue
        away.delete(g.site)
        homeVisit=undefined
        solids?.add(g.site)
      }
      g.update(familyTime,g===arriving)
      g.batch.sync()
    }
    // The first visible update comes after the link has moved the camera.
    if (game.worldInView) arriving=undefined
    paddles.draw(last,game.camera,ctx.desertPlantReach?.())
    guards.update(dt,seconds,[],top.position)
  }
  top.userData.fauna={groups,fans,slides}
  // Headless simulations have no cover or render loop.
  for (const g of groups) if (!game.add || g.worn) g.bodies.now()
  update(0)
  function whereabouts(name:string,t:number) {
    const slope=memberOf(name,'lizard-surf')
    const which=slope??memberOf(name,'desert-lizard')
    if (which===undefined || which>3) return
    const home=destination(slope===undefined ? 'desert-lizard' : 'lizard-surf',t+clock.offset)
    if (game.worldInView===false) arriving=home
    if (game.worldInView===false && link==='lizard-surf' && slope!==undefined && home?.crew) clock.ask(home.crew)
    return home?.locate(which,clock.time(t),slope!==undefined)
  }
  /**
   * After a stroke of a brush (#542). They are never made again: what the ground no longer takes goes at once, what is put
   * back comes back, and who has to come to another bank is made a slice at a time.
   */
  function stays(now:WorldFaunaContext,spared:()=>boolean) {
    land=now
    const strayed=laid.sites.some(home=>!sites.some(site=>sameSpot(home,site)))
    if (strayed || !spared() || (coming && !coming.done)) {
      coming?.drop()
      let next=settle(now,laid)
      take(next)
      coming=new LateJob((function*():Generator<SliceStep,void>{
        if (next.bare.length) {
          yield* yardSteps(now,laid,next)
          // Shaped again meanwhile: that stroke is answered by itself, and finds the yard planned.
          if (now.sampler.data!==now.data) return
          next=settle(now,laid)
          take(next)
          publish(on)
        }
        yield* come()
      })())
      if (!game.add) coming.now()
    }
    publish(now.data)
    return true
  }
  // Another family may be made again beside them. They have nothing to plan for that.
  return {update,dispose,whereabouts,stays,reseat(now:WorldFaunaContext) { stays(now,()=>false) },
    round:()=>{ const {sites,fans,slides}=settle(land,laid); return {sites,fans,slides:[...slides.values()]} }}
}

export const LIZARDS={
  id:'desert-lizards',matches:desert,
  create:(ctx:WorldFaunaContext)=>orTakenBack(made=>build(made,ctx)),
}
