import * as T from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../../shared/wrap'
import { flashSwitches } from '../../../../core/flashSwitches'
import { resolvedQualityProfile } from '../../../../core/quality'
import { LateJob, orTakenBack, type SliceStep } from '../../../../core/sliced'
import { CREATURE_SOUND_SLAP, emitCreatureSound, onWildlifeHorn } from '../../../creatureSounds'
import { markStaticCurveTree } from '../../../curve'
import { lodHysteresis, lodViewFactor, wantedLevel } from '../../../lod/lodTransitions'
import { worldPeople, worldVehicles } from '../../../people'
import { dayNow } from '../../../sky/dayCycle'
import { waterStep } from '../../../water/splash'
import { registerWildlifeSource } from '../../../wildlifeRegistry'
import { sameValue } from '../../../terrain/groundTiles'
import type { CastMember } from '../../cast'
import { guardBodies } from '../../volcanicFauna/guards'
import { meetAnimal, memberOf, type Whereabouts } from '../../meet'
import type { WorldFaunaContext } from '../../worldFauna'
import { holding, keepsake } from '../../keepsakes'
import { FaunaBatch } from '../../worldFauna/batch'
import { joint, randomStream } from '../../worldFauna/sculpt'
import { attention, clearance, footprints, inspect, makeRoom, stride, visitor } from './traffic'
import { court, courtMaterials, courtStandIns } from './court'
import { rack } from './bowling'
import { surfGuide, type Resident } from './company'
import { period, play, schedule, type Match } from './games'
import { desertHome, followHome, originalHome } from '../homes'
import { courtGrounds, LIZARD_HOME, slopeProfile, type Courts } from './home'
import { paddleBed } from './paddles'
import { surfCrew } from './surfCrew'
import { edgeSand } from './surfSand'
import { surfTrail } from './surfTrail'
import { recordPaddleContacts } from '../../../terrain/sceneryFootprints'
import { baskHeight, circuit, desert, shoulders, world, type Site } from './habitat'
import { basilisk, scales } from './model'
import { newPose, stand, type Move, type Strike } from './motion'

const metIn=[2,3,1,0]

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

// The pins stand between games. During a throw leave a clear view
// through the gaps where pins have fallen or been taken away.
function standingPins(match:Match) {
  let mask=0
  for (let i=1;i<match.pins.length;i++) {
    const p=match.pins[i]
    if (!p.removed && (p.fall<.5 || match.bowl>=3.64+.5/1.84)) mask|=1<<i
  }
  return mask
}

// These small court props are below the vehicle's clearance checks but
// high enough to hide a lizard. Prefer the open side of the guide, now
// and as the lens follows. Leave distance and safe parking to meet.ts.
function courtView(site:Site):NonNullable<Whereabouts['lensCost']> {
  const props:{x:number;z:number;radius:number;reach:number;pin?:number}[]=[-1,1].flatMap(s=>[
    {...world(site,s*1.48,2),radius:.54,reach:1.55}, // throwing boards
    {...world(site,s*2.42,0),radius:.36,reach:3.6},  // stacked stones
  ])
  for (const {u,v} of site.shelves??shoulders)
    props.push({...world(site,u,v),radius:.77,reach:.9})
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
        // Anywhere across a standing pin hides the head. Feather the
        // cost outside it, leaving room for the guide to turn.
        const solid=rock.pin ? .11 : 0
        if (across<rock.radius) worst=Math.max(worst,weight*Math.min(1,(rock.radius-across)/(rock.radius-solid)))
      }
    }
    return 2.6*worst
  }
}

function* build(made:{drop:()=>void},ctx:WorldFaunaContext):Generator<SliceStep,CastMember> {
  const {game,data:{size}}=ctx
  const living=yield* desertHome(ctx,LIZARD_HOME)
  const original=living.asMade ? living.plan : yield* originalHome(ctx,LIZARD_HOME)
  if (!original || (!original.sites.length && !original.fans.length))
    return {update(){},dispose(){},stays:()=>true,reseat(){}}
  const first=living.plan!
  const fans=first.fans.slice()
  let slides=first.slides
  yield
  const mobile=resolvedQualityProfile()==='mobile'
  const ground=(x:number,z:number)=>ctx.sampler.heightAt(x,z)
  const drawn=(x:number,z:number)=>(ctx.drawnGround?.heightAt??ground)(x,z)
  const patch:NonNullable<WorldFaunaContext['drawnGround']>={
    heightAt:drawn,
    patchAt:(x,z,r,out)=>ctx.drawnGround?.patchAt(x,z,r,out)??false,
  }
  const top=joint(game.scene,'Desert Lizards')
  // What they and their courts are painted with waits for their next making after a brush stroke (#542, keepsakes.ts).
  const keep=holding()
  const palette=keepsake('coat',()=>scales(mobile)), materials=keepsake('court',()=>courtMaterials(mobile))
  let standIns:ReturnType<typeof courtStandIns>
  let sand:ReturnType<typeof edgeSand> | undefined
  let tracks:ReturnType<typeof surfTrail> | undefined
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
  const paddles=paddleBed(top,fans,size,drawn,mobile)
  drop.push(paddles.dispose)
  let clearContacts:(()=>void)|undefined,releaseSprings:(()=>void)|undefined
  function register() {
    clearContacts?.()
    if (!fans.length) return
    const runs=Array.from(slides,([home,{foot,uphill,length}])=>{
      const a=Math.atan2(home.dz,home.dx)+uphill
      return {...world(home,foot.u,foot.v),dx:Math.cos(a),dz:Math.sin(a),length}
    })
    clearContacts=recordPaddleContacts(ctx.data,fans,runs)
  }
  let roots:number[]=[]
  function springs() {
    roots=fans.map(f=>ground(f.x,f.z))
    releaseSprings?.()
    releaseSprings=fans.length ? ctx.desertSprings?.(paddles.springSites(ground)) : undefined
  }
  register()
  springs()
  drop.push(()=>clearContacts?.(),()=>releaseSprings?.(),materials.dispose,palette.dispose)
  yield
  // All residents share a shape. Fit it once, before the first one is shown.
  const bounds=Array.from({length:4},()=>({offsetX:0,offsetY:0,rx:0,ry:0,rz:0,radius:0}))
  function group(slot:Site,riders:boolean) {
    const batch=new FaunaBatch()
    let arena:ReturnType<typeof court>
    let home=first.sites.find(s=>s.shore===slot.shore)
    let site=home??slot
    let games=schedule(site.seed,site)
    let slide=riders && home ? slides.get(home) : undefined
    let profile=slide && slopeProfile(site,slide,ctx)
    let crew=slide && surfCrew(site,slide,games,ground,size,height,paddles.harvest)
    const animals=games.pack.map((self,i)=>{
      const root=joint(top,'Desert lizard '+i)
      const rig=basilisk(root,riders)
      const p={...newPose(),x:site.x,y:site.y,z:site.z}
      root.visible=false
      root.userData.onLegs=true
      return { root,rig,p,self,bounds:bounds[i],drawn:undefined as Move|undefined }
    })
    // Two groups may be sculpted side by side, so each has shapes of its own.
    const nth=groups.length, shapeOf=({self}:{self:{id:number}})=>`lizard ${nth} ${self.id} ${site.shore} ${ctx.data.seed} ${mobile}`
    const bodies=new LateJob((function*():Generator<SliceStep,void>{
      stage.now()
      arena=court(top,site,drawn,mobile,materials,patch)
      arena.group.visible=false
      drop.push(arena.dispose)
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
    })())
    drop.push(()=>{ bodies.drop(); batch.dispose() })
    const worn=batch.expect(animals.map(shapeOf))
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
      arena.strike(x+offsetX,y,z+offsetZ,now)
      waterStep(game,at.set(x+offsetX,y,z+offsetZ),yaw,side)
      emitCreatureSound(CREATURE_SOUND_SLAP,x,y,z)
    }
    let offsetX=0,offsetZ=0
    const hear=onWildlifeHorn(pos=>{
      if (home && Math.abs(pos.y-site.y)<8 && wrapDistance(site.x,site.z,pos.x,pos.z,size)<20) horn=dayNow()
    })
    drop.push(hear,registerWildlifeSource(visit=>{
      if (!home) return
      for (const {p,self} of animals) visit(p.x,p.y+.11*self.coat.size,p.z,.4*self.coat.size,3.4,'desert-lizards','Desert Lizards · Lizard Games',true,attention,mark)
    }))
    function update(t:number,arriving=false) {
      if (!home) return
      now=t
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
      arena.group.visible=range>0 && (arriving || d<42*range)
      if (crew) {
        sand?.begin()
        tracks?.begin(offsetX,offsetZ)
      }
      // Vehicle ownership is independent of the camera and wildlife range.
      const cycle=Math.floor(t/period), local=t-cycle*period
      const vehicles=worldVehicles(),people=worldPeople()
      const cars=vehicles.length ? vehicles : people
      const riders=crew?.clock(local,cycle,cars,game.isPaused)
      if (!shown && t>=last && t-last<.2) {
        if (crew) sand?.finish()
        arena.foam(t)
        for (const a of animals) a.root.visible=false
        return
      }
      const hulls=footprints(site,cars,size)
      const guest=visitor(hulls,people)
      const continuous=t>=last && t-last<.2
      const match=play(games,t)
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
        const move=match.moves[i]
        const surf=riders?.find(r=>r.run.id===i)
        const rider=surf?.trip
        const pickup=rider && surf && local<surf.run.pick ? surf.run : undefined
        const onFoot=!rider || !!pickup
        const visiting=onFoot && guest && inspect(games,match,guest,i,dry,pickup)
        if (t>=horn && t<horn+1.4) {
          move.tilt+=.31*Math.sin((t-horn)*Math.PI/1.4)
          move.nod+=.36*Math.sin((t-horn)*Math.PI*4/1.4)
        }
        if (onFoot) {
          makeRoom(move,hulls)
          if (continuous && a.drawn) stride(move,a.drawn,t-last,hulls,height)
        }
        root.userData.visiting=visiting ? guest.id : undefined
        a.drawn=move
        stand(p,site,move,t+i*.029,ground,ctx.liquidHeightAt,shown && t>last && t-last<.2 ? hit : undefined)
        const x=p.x+offsetX,z=p.z+offsetZ
        const dist=Math.hypot(x-eye.x,p.y-eye.y,z-eye.z)
        root.visible=shown && (arriving || dist<reach)
        if (!root.visible) continue
        const board=rider && surf?.run.place(rider,drawn)
        root.userData.level=wantedLevel(dist*zoom,reaches,root.userData.level ?? -1,lodHysteresis.value)
        let y=p.y+(p.wet ? 0 : drawn(p.x,p.z)-ground(p.x,p.z))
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
        rig.pose(p,rider?.handling,t)
      }
      if (crew) {
        sand?.finish()
        tracks?.finish()
      }
      arena.group.position.set(offsetX,0,offsetZ)
      arena.draw(match,animals,covered,hulls,t)
      arena.foam(t)
      last=t
    }
    /** Where each of them is at room time t: as it is drawn, which knows of the cars it steps round, or else by the timetable. */
    function where(t:number) {
      const live=animals.every(a=>a.root.visible) && Math.abs(t-last)<.1
      const moves=live ? [] : play(games,t).moves
      return metIn.map(i=>{
        const {p,self:{coat:{size:big}}}=animals[i]
        if (live) return {x:p.x,y:p.y,z:p.z,hx:Math.cos(p.yaw),hz:-Math.sin(p.yaw),tall:.28*big}
        const move=moves[i], {x,z}=world(site,move.u,move.v), heading=Math.atan2(site.dz,site.dx)+move.heading
        return {x,y:height(move),z,hx:Math.cos(heading),hz:Math.sin(heading),tall:.28*big}
      })
    }
    // A visitor follows a real rider even between trips, when the slope
    // is empty. Parking must leave room on the run and by the fans.
    let visit:ReturnType<typeof surfVisit>|undefined
    let lensCost:Whereabouts['lensCost']
    function surfing(which:number,t:number):(Whereabouts & {pinsUp:number})|undefined {
      if (!crew || !slide) return
      const round=Math.floor(t/period), local=t-round*period
      const party=crew.at(round)
      visit??=surfVisit(games.pack,crew.at,t)
      const {order,offers}=visit
      const match=play(games,t)
      const positions=order.map(id=>{
        const a=animals[id], rider=party.find(r=>r.run.id===id)
        const trip=rider?.run.sample(local,round,rider.decision,true)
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
      // The link can ask for its route after a stroke has moved the court.
      const court=site, {plants}=slide
      return {...positions[which],herd,keep:7,roaming:true,lensCost,pinsUp:standingPins(match),about:()=>({
        home:court.x,hour:16.5,
        way:[court,...positions.slice(offers),...[...Array.from({length:24},(_,i)=>circuit(i*Math.PI/12)),...(court.shelves??[])]
          .map(p=>world(court,p.u,p.v)),...plants,...party.flatMap(({run})=>run.sweep.filter((_,i)=>i%8===0)
          .map(p=>world(court,p.u,p.v)))],
      })}
    }
    function* move(plan:Courts) {
      const next=plan.sites.find(s=>s.shore===slot.shore)
      const slope=riders && next ? plan.slides.get(next) : undefined
      const heights=next && slope ? slopeProfile(next,slope,ctx) : undefined
      if (home===next && slide===slope && sameValue(profile,heights)) {
        if (arena && home) arena.reseat(home)
        return
      }
      const timetable=next ? schedule(next.seed,next) : games
      const party=next && slope ? surfCrew(next,slope,timetable,ground,size,height,paddles.harvest) : undefined
      if (party) yield* party.prepare(dayNow())
      if (slide) for (const f of slide.plants) if (!slope?.plants.includes(f)) paddles.harvest.delete(f)
      home=next
      site=next??slot
      games=timetable
      slide=slope
      profile=heights
      crew=party
      visit=lensCost=undefined
      horn=last=-Infinity
      lastSound=0
      if (riders) {
        sand?.begin()
        sand?.finish()
        tracks?.begin(0,0)
      }
      if (arena) {
        arena.group.visible=false
        arena.reseat(site)
      }
      for (const a of animals) {
        a.drawn=undefined
        a.root.visible=false
        a.root.userData.visiting=undefined
        a.p.x=site.x; a.p.y=site.y; a.p.z=site.z
      }
      if (bodies.done) batch.sync()
    }
    return {get site(){return site},get active(){return !!home},animals,batch,bodies,worn,
      get games(){return games},get crew(){return crew},where,get arena(){return arena},update,surfing,move}
  }
  const groups:ReturnType<typeof group>[]=[]
  // The car and eye may still be at the pad when the cover asks for
  // bodies. A solo fallback may even finish placing the car after warmup.
  let arriving:typeof groups[number]|undefined
  function destination(name?:string) {
    if (name==='lizard-surf') return groups.find(g=>g.crew)
    if (name==='desert-lizard') return groups.find(g=>g.active)
  }
  // Only the shader inputs need to exist for the covered GPU draw.
  const stage=new LateJob((function*():Generator<SliceStep,void>{
    standIns=courtStandIns(top,mobile,materials)
    if (first.riders!==undefined) {
      sand=keep(()=>edgeSand(top,materials.stone,drawn,mobile))
      tracks=keep(()=>surfTrail(top,drawn,mobile,patch))
      drop.push(sand.dispose,tracks.dispose)
    }
    drop.push(standIns.dispose)
    for (const g of groups) keep(()=>g.batch.standIn(top,palette.fur,palette.polished,!mobile,32,drawn))
    markStaticCurveTree(top)
  })())
  for (const site of original.sites) {
    const g=group(site,site.shore===first.riders)
    groups.push(g)
    if (g.crew) yield* g.crew.prepare(dayNow())
    yield
  }
  const guards=guardBodies(game,groups.flatMap(g=>g.animals),size,mobile)
  drop.push(guards.dispose)
  function* warm() {
    if (disposed) return
    stage.now()
    yield* paddles.warm(game.camera)
    for (const g of groups) yield* g.batch.warmMeshes(game.camera)
    yield* standIns.meshes
    if (sand && tracks) {
      yield sand.grains
      yield sand.shade
      yield tracks.mesh
    }
    yield* guards.warm()
  }
  const cover={
    precompileMeshes:warm,precompileQualityMeshes:warm,dispose(){},
    async warmCpuDuringBatch(yieldFrame:(label:string)=>Promise<void>) {
      if (disposed) return
      const asked=arriving
      const home=asked ?? (!game.worldInView ? destination(meetAnimal(flashSwitches.meet)) : undefined)
      if (home) {
        await home.bodies.covered(yieldFrame,'Building desert lizards',2)
        if (!disposed) {
          home.update(game.isPaused ? last : dayNow(),true)
          home.batch.sync()
          console.info('[meet] Desert lizards ready under cover',asked ? 'after the start request' : 'from the link before the start request')
        }
        // A reload keeps the query but resumes at the car. Only an
        // actual request for a start supersedes the nearby court.
        if (asked || disposed) return
      }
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
      g.update(last,g===arriving)
      g.batch.sync()
    }
    // The first visible update comes after the link has moved the camera.
    if (game.worldInView) arriving=undefined
    paddles.draw(last,game.camera,ctx.desertPlantReach?.())
    guards.update(dt,seconds,[],top.position)
  }
  top.userData.fauna={groups,fans,get slides(){return slides}}
  function* move(next:Courts|undefined) {
    if (!next) return
    // A second stroke can return an equal plan with fresh objects. Keep
    // both keys together: the site owns the slide, the fan owns the board.
    const sites=next.sites.map(s=>groups.find(g=>g.active && sameValue(g.site,s))?.site??s)
    const leaves=next.fans.map(f=>fans.find(old=>sameValue(old,f))??f)
    const runs:Courts['slides']=new Map()
    for (const [s,run] of next.slides) {
      const site=sites[next.sites.indexOf(s)],old=slides.get(site)
      if (old && sameValue(old,run)) runs.set(site,old)
      else runs.set(site,{...run,plants:run.plants.map(f=>leaves[next.fans.indexOf(f)])})
    }
    const plan={...next,sites,slides:runs,fans:leaves}
    // Only the surfing court yields while it prepares the new routes.
    // Finish those first so a second stroke cannot leave half a plan live.
    const riding=groups.find(g=>g.site.shore===plan.riders)
    if (riding) yield* riding.move(plan)
    for (const g of groups) if (g!==riding) yield* g.move(plan)
    const changed=fans.length!==leaves.length || leaves.some((f,i)=>fans[i]!==f || roots[i]!==ground(f.x,f.z))
    slides=runs
    fans.splice(0,fans.length,...leaves)
    register()
    if (changed) springs()
    update(previous)
  }
  const homes=followHome(ctx,LIZARD_HOME,living,original,courtGrounds,move)
  drop.push(homes.dispose)
  // Headless simulations have no cover or render loop.
  for (const g of groups) if (!game.add || g.worn) g.bodies.now()
  update(0)
  /** `desert-lizard`, and `desert-lizard:1` to `:3`, of the family at the water where there is one (#1065). */
  function courtVisit(animal:string,t:number):Whereabouts|undefined {
    const which=memberOf(animal,'desert-lizard'), home=destination('desert-lizard')
    if (which===undefined || which>3 || !home) return undefined
    const herd=home.where(t), [one]=herd.splice(which,1), {site}=home
    return {
      ...one, herd, keep:7, long:.9, roaming:true,
      // Nobody is put on their court, their shelves or their running track.
      about:()=>({home:site.x, way:[...Array.from({length:24},(_,i)=>circuit(i*Math.PI/12)),...(site.shelves ?? []),{u:0,v:0}].map(({u,v})=>world(site,u,v))}),
    }
  }
  function whereabouts(name:string,t:number) {
    if (name.startsWith('desert-lizard')) return courtVisit(name,t)
    const which=memberOf(name,'lizard-surf')
    if (which===undefined || which>3) return
    const home=destination('lizard-surf')
    if (game.worldInView===false) arriving=home
    return home?.surfing(which,t)
  }
  return {update,dispose,whereabouts,
    stays(now,spared,untouched) {
      const changed=ctx.data!==now.data
      ctx=now
      if (changed) register()
      return homes.stays(now,spared,untouched)
    },
    reseat(now){ctx=now; homes.reseat(now)},
  }
}

export const LIZARDS={
  id:'desert-lizards',matches:desert,
  create:(ctx:WorldFaunaContext)=>orTakenBack(made=>build(made,ctx)),
}
