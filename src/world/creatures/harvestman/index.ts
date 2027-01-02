import { Group, type SkinnedMesh } from 'three/webgpu'
import { faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { FarGroup } from '../../../core/farGroup'
import { flashSwitches } from '../../../core/flashSwitches'
import type { System } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import { lodFadeSeconds } from '../../lod/lodTransitions'
import { meetAnimal } from '../../meetLinks'
import { deflectVehicle, worldPeople, worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastMember } from '../cast'
import type { Whereabouts } from '../meet'
import { nearEnd, farStart } from '../nearFloor'
import { buildResident, nearArrival } from '../residentBuild'
import { createCreatureShieldState, createShieldBounce, stepCreatureShield } from '../shield'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { coatSteps } from './coat'
import { crossingClock, NOTICE, openingPlaces, SPAN } from './day'
import { crossingFloor } from './floor'
import { along, crossingSteps, type OtherHomes } from './site'
import { amberSkin } from './skin'
import { HIP, walkingStudy } from './walk'

/** The garden and water circuits have first choice. Nothing about the eye,
 * current visitors or the room clock decides which bank a family lives on. */
export function* harvestmanSteps(ctx: WorldFaunaContext, others: OtherHomes = {}) {
  const home = yield* crossingSteps(ctx,others)
  if (!home) return { update() {}, dispose() {}, round: () => undefined }
  const { game, sampler, data: { size } } = ctx
  const bank = home, { camera } = game
  const surface = crossingFloor(bank,sampler)
  const mobile = resolvedQualityProfile() === 'mobile'
  const { skin: material, arrival } = amberSkin(mobile), warm = new FaunaBatch()
  const top = new Group()
  top.name = 'Mire harvestmen'
  top.visible = false
  top.rotation.y = Math.atan2(-bank.dz,bank.dx)
  const places = openingPlaces(bank,surface.offset,size,worldVehicles())
  let waitingOffPath = !places[0].walk
  const family = places.map(({seat,walk:cross,absent},i) => {
    const {x,z,facing,scale} = seat
    let ground = surface.forSeat(seat)
    const walk = walkingStudy(4,(u,v)=>ground(u,v),undefined,i ? 'seat' : 'path')
    walk.body.name = 'Harvestman'
    const group = new Group()
    group.position.set(x,0,z)
    group.rotation.y = -facing
    group.scale.setScalar(scale)
    const at = along(bank,x,z)
    const actor = { ...at, y:surface.offset+surface.floor(x,z)+HIP*scale, radius:SPAN*scale, naturalEscape:false }
    return {
      walk,cross,absent,group,seat,actor,field:createCreatureShieldState(),skins:[] as SkinnedMesh[], posed:NaN,
      returnHome() {
        const own=bank.seats[i]
        this.absent=false
        this.cross=i===0
        this.posed=NaN
        ground=surface.forSeat(own)
        group.position.set(own.x,0,own.z)
        group.rotation.y=-own.facing
        Object.assign(actor,along(bank,own.x,own.z),{y:surface.offset+surface.floor(own.x,own.z)+HIP*own.scale})
      },
    }
  })
  const clock = crossingClock(bank,surface.offset,size,family[0].walk)
  const bounce = createShieldBounce(), cooldowns = new Map<number,number>()
  const away = (p: {x:number;z:number}) => wrapDistance(p.x,p.z,bank.x,bank.z,size)
  const range = () => (mobile ? 76 : 110)*faunaRange.value
  // Compile the same palette and the same bone array under cover even if
  // the bank is on the other side of the world. No coat exists in this copy.
  warm.standIn(top,material,material,true,1+family[0].walk.limbs.length*3)
  const bodies = new LateJob((function* ():Generator<SliceStep,void> {
    for (const {walk,skins,group} of family) {
      // Bind in the walker's frame, before applying the seat's scale and yaw.
      for (const level of [0,1,2] as const) {
        const part = yield* coatSteps(walk,level,material,mobile)
        // The lab follows the first bone beside the coat. Preserve the bind
        // transform when placing the coat alongside it.
        walk.root.attach(part)
        part.name = 'Harvestman '+level
        part.visible = false
        part.receiveShadow = true
        skins.push(part)
        yield
      }
      group.add(walk.root)
      top.add(group)
    }
    markStaticCurveTree(top)
  })())
  // Nobody else wears their skin, and it takes a phone longer to build than
  // any other here. The entry leaves it for after the landing unless the
  // bank can be seen from there (#1578).
  let meeting = meetAnimal(flashSwitches.meet) === 'harvestman', asked = false
  const seenAtStart = () => meeting || nearArrival(game,away,range()+8)
  function meshes() {
    asked = true
    return [...warm.warmMeshes(camera)]
  }
  const late = new FarGroup('Mire harvestmen',meshes,away,eye => away(eye)<range()+8,'hidden',undefined,
    { inSight:seenAtStart,sight:range })
  let cancelWarm: (() => void) | undefined
  function covered() {
    // A second landing can be beside them while the first one's request
    // still waits. This cover builds the skin, so nothing is left to wait for.
    if (!late.ready && !game.worldInView && seenAtStart()) {
      cancelWarm?.()
      cancelWarm = undefined
      late.dispose()
    }
    return meshes()
  }
  const system: System = {
    precompileMeshes:covered, precompileQualityMeshes:covered, dispose() {},
    farGroups:() => [late],
    // Put the same skin in line by the metres left until they are in sight.
    queueLateShaders(request) {
      if (late.ready || cancelWarm) return
      cancelWarm = request(meshes(),() => { cancelWarm = undefined },eye => Math.max(0,away(eye)-range()),true)
    },
    async warmCpuDuringBatch(next:(label:string)=>Promise<void>) {
      if (!bodies.done && seenAtStart()) await bodies.covered(next,'On the rooted bank',2)
    },
  }
  game.scene.add(top)
  const registered = typeof game.add === 'function'
  if (registered) game.add(system,'Mire harvestmen')

  let last = NaN, shown = NaN, opened = NaN, drawn = NaN, disposed = false
  let current: ReturnType<typeof clock.tick>
  const familyMark = () => disposed ? undefined : family.find(a=>!a.absent)?.actor
  const unregister = registerWildlifeSource(emit => {
    if (disposed || faunaRange.value<=0) return
    for (const {actor,absent} of family) if (!absent)
      emit(actor.x,actor.y,actor.z,actor.radius,4,'harvestman','Harvestman',true,NOTICE,familyMark)
  })

  function update(seconds:number) {
    if (disposed) return
    const vehicles = worldVehicles(), eye = camera.position
    const advance = !Number.isFinite(last) || (!game.isPaused && seconds>last)
    if (advance) {
      // A spare seat lasts through this visit. Rejoin the regular crossing
      // when the obstruction and the witnesses have gone, never on camera.
      if (waitingOffPath && !top.visible && away(eye)>range()+10 && vehicles.every(v=>away(v)>NOTICE)) {
        for (const a of family) a.returnHome()
        waitingOffPath=false
      }
      last = seconds
      shown = dayNow()
      current = clock.tick(shown,vehicles,worldPeople())
      if (family[0].cross) {
        const leader = family[0].actor
        leader.x = bank.x+bank.dx*current.x
        leader.z = bank.z+bank.dz*current.x
        leader.y = surface.offset+surface.floor(current.x,0)+HIP
      }
      // Nobody is turned aside by an animal that is not there to be seen yet.
      if (late.ready && bodies.done && !game.isPaused && faunaShield.value && vehicles.length && faunaRange.value>0) {
        for (const {actor,field,absent} of family) if (!absent) {
          if (stepCreatureShield(field,actor,vehicles,seconds,faunaShieldBounce.value,bounce,undefined,cooldowns,size))
            deflectVehicle(bounce.vehicleId,bounce.vx,bounce.vy,bounce.vz,bounce.wx,bounce.wy,bounce.wz)
        }
      }
    }
    const sight = range(), distance = away(eye)
    // Planned afresh in play, after a change of the ground: no entry asks for them.
    if (!asked && game.worldInView && game.backend==='webgpu') late.leave(game.warmHiddenMeshes.bind(game))
    const open = late.mayDraw(eye), close = sight>0 && distance<sight+5
    if (!bodies.done && game.worldInView && sight>0) {
      if (!Number.isFinite(opened)) opened = seconds
      // Whoever is here before them sees them fade in, so no frame has to make a whole body.
      if (game.landingSettled===undefined || distance<sight+8 || seconds-opened>=1)
        buildResident(bodies,game,away,eye,sight+8,{canDraw:false})
    }
    const dt = seconds-drawn
    drawn = seconds
    top.visible = open && bodies.done && close
    if (!top.visible) {
      arrival.value = close && game.worldInView ? 0 : 1
      return
    }
    if (arrival.value<1) arrival.value = lodFadeSeconds.value>0 ? Math.min(1,arrival.value+Math.max(0,dt)/lodFadeSeconds.value) : 1
    top.position.set(nearestImage(bank.x,eye.x,size),surface.offset,nearestImage(bank.z,eye.z,size))
    const near = nearEnd(mobile ? 25 : 32), far = farStart(near,45)
    for (const [i,a] of family.entries()) {
      const {actor,walk,skins,group} = a
      const d = Math.hypot(wrapDistance(eye.x,eye.z,actor.x,actor.z,size),eye.y-actor.y)
      group.visible = !a.absent && d<sight
      if (!group.visible) continue
      const level = d<=near ? 0 : d<far ? 1 : 2
      walk.body.userData.level = level
      for (let j=0;j<skins.length;j++) skins[j].visible = j===level
      // Sample the same room clock at every distance. A stationary companion
      // needs a fresh solve only while answering. No frame history in the IK.
      const sample = a.cross ? shown : current.dips[i]
      if (a.posed!==sample && (level!==2 || i || !Number.isFinite(a.posed) || Math.abs(shown-a.posed)>=.1)) {
        walk.at(current.time,!a.cross,current.dips[i],!a.cross)
        a.posed = sample
      }
    }
  }

  function whereabouts(name:string,t:number):Whereabouts | undefined {
    if (name!=='harvestman') return
    meeting = true
    const x = game.isPaused || t===shown ? current.x : clock.predict(t)
    const at = family[0].cross ? along(bank,x,0) : familyMark()
    if (!at) return
    // A narrow lens across the path can look straight between the three.
    // Look down its length from the little one's end, keeping both turns
    // and the two resting seats in view even when the walker is moving.
    const aim = along(bank,0,-1.68)
    const lens = along(bank,0,-Math.min(6.85,away(bank.parking)-3.2))
    const portrait = along(bank,4.12,-1.68)
    const y = (p:{x:number;z:number}) => sampler.heightAt(p.x,p.z)
    const herd = family.slice(1).filter(a=>!a.absent).map(({actor,seat})=>({x:actor.x,z:actor.z,y:y(actor),tall:1.5*seat.scale}))
    return { ...at,y:y(at),hx:bank.dz,hz:-bank.dx,tall:1.5,long:2*SPAN,keep:8,within:NOTICE,herd,
      about:()=>({home:bank.x,hour:12,way:[along(bank,-2.88,0),bank,along(bank,2.88,0)],wayRoom:SPAN,
        view:{entry:bank.parking,eye:{...lens,y:y(lens)+2.35},portraitEye:{...portrait,y:y(portrait)+6.9},
          aim:{...aim,y:y(aim)+.68},halfWidth:SPAN}}) }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    bodies.drop()
    cancelWarm?.()
    late.dispose()
    if (registered) game.remove(system)
    warm.dispose()
    for (const {skins} of family) for (const part of skins) part.skeleton.dispose()
    top.removeFromParent()
    retire(top)
    material.dispose()
  }
  const stays: CastMember['stays'] = (after,spared) =>
    after.data===ctx.data && spared() && bank.seats.every(s=>{
      const at = along(bank,s.x,s.z)
      return after.clear?.(at.x,at.z,s.scale*SPAN)!==false
    })
  const handle = { update,whereabouts,stays,dispose,round:()=>bank,bodies,family,clock,arrival }
  top.userData.fauna = handle
  update(0)
  return handle
}
