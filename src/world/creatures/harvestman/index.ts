import { Group, type SkinnedMesh } from 'three/webgpu'
import { faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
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
import { crossingClock, NOTICE, SPAN } from './day'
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
  const material = amberSkin(mobile), warm = new FaunaBatch()
  const top = new Group()
  top.name = 'Mire harvestmen'
  top.visible = false
  top.rotation.y = Math.atan2(-bank.dz,bank.dx)
  const family = bank.seats.map((seat,i) => {
    const {x,z,facing,scale} = seat
    const walk = walkingStudy(4,surface.forSeat(seat),undefined,i ? 'seat' : 'path')
    walk.body.name = 'Harvestman'
    const group = new Group()
    group.position.set(x,0,z)
    group.rotation.y = -facing
    group.scale.setScalar(scale)
    const at = along(bank,x,z)
    const actor = { ...at, y:surface.offset+surface.floor(x,z)+HIP*scale, radius:SPAN*scale, naturalEscape:false }
    return { walk,group,seat,actor,field:createCreatureShieldState(),skins:[] as SkinnedMesh[], posed:NaN }
  })
  const clock = crossingClock(bank,surface.offset,size,family[0].walk)
  const bounce = createShieldBounce(), cooldowns = new Map<number,number>()
  const away = (p: {x:number;z:number}) => wrapDistance(p.x,p.z,bank.x,bank.z,size)
  const range = () => (mobile ? 76 : 110)*faunaRange.value
  // Compile the same palette and the same bone array under cover even if
  // the bank is on the other side of the world. No coat exists in this copy.
  warm.standIn(top,material,material,true,1+family[0].walk.limbs.length*3)
  // The shared stand-in has a texture coordinate for mapped coats. This
  // skin samples the shell in 3D. Match its attribute layout even at warm-up.
  for (const speck of warm.warmMeshes(camera)) speck.geometry.deleteAttribute('uv')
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
  const meshes = () => warm.warmMeshes(camera)
  let meeting = false
  const system = {
    precompileMeshes:meshes, precompileQualityMeshes:meshes, dispose() {},
    async warmCpuDuringBatch(next:(label:string)=>Promise<void>) {
      if (!bodies.done && (meeting || nearArrival(game,away,range()+8)))
        await bodies.covered(next,'On the rooted bank',2)
    },
  }
  game.scene.add(top)
  const registered = typeof game.add === 'function'
  if (registered) game.add(system,'Mire harvestmen')

  let last = NaN, shown = NaN, opened = NaN, disposed = false
  let current: ReturnType<typeof clock.tick>
  const familyMark = () => disposed ? undefined : family[0].actor
  const unregister = registerWildlifeSource(emit => {
    if (disposed || faunaRange.value<=0) return
    for (const {actor} of family)
      emit(actor.x,actor.y,actor.z,actor.radius,4,'harvestman','Harvestman',true,NOTICE,familyMark)
  })

  function update(seconds:number) {
    if (disposed) return
    const vehicles = worldVehicles(), eye = camera.position
    const advance = !Number.isFinite(last) || (!game.isPaused && seconds>last)
    if (advance) {
      last = seconds
      shown = dayNow()
      current = clock.tick(shown,vehicles,worldPeople())
      const leader = family[0].actor
      leader.x = bank.x+bank.dx*current.x
      leader.z = bank.z+bank.dz*current.x
      leader.y = surface.offset+surface.floor(current.x,0)+HIP
      if (!game.isPaused && faunaShield.value && vehicles.length && faunaRange.value>0) {
        for (const {actor,field} of family) {
          if (stepCreatureShield(field,actor,vehicles,seconds,faunaShieldBounce.value,bounce,undefined,cooldowns,size))
            deflectVehicle(bounce.vehicleId,bounce.vx,bounce.vy,bounce.vz,bounce.wx,bounce.wy,bounce.wz)
        }
      }
    }
    const sight = range(), distance = away(eye)
    if (!bodies.done && game.worldInView && sight>0) {
      if (!Number.isFinite(opened)) opened = seconds
      if (game.landingSettled===undefined || distance<sight+8 || seconds-opened>=1) buildResident(bodies,game,away,eye,sight+8)
    }
    top.visible = bodies.done && sight>0 && distance<sight+5
    if (!top.visible) return
    top.position.set(nearestImage(bank.x,eye.x,size),surface.offset,nearestImage(bank.z,eye.z,size))
    const near = nearEnd(mobile ? 25 : 32), far = farStart(near,45)
    for (const [i,a] of family.entries()) {
      const {actor,walk,skins,group} = a
      const d = Math.hypot(wrapDistance(eye.x,eye.z,actor.x,actor.z,size),eye.y-actor.y)
      group.visible = d<sight
      if (!group.visible) continue
      const level = d<=near ? 0 : d<far ? 1 : 2
      walk.body.userData.level = level
      for (let j=0;j<skins.length;j++) skins[j].visible = j===level
      // Sample the same room clock at every distance. A stationary companion
      // needs a fresh solve only while answering. No frame history in the IK.
      const sample = i ? current.dips[i] : shown
      if (a.posed!==sample && (level!==2 || i || !Number.isFinite(a.posed) || Math.abs(shown-a.posed)>=.1)) {
        walk.at(current.time,i!==0,current.dips[i])
        a.posed = sample
      }
    }
  }

  function whereabouts(name:string,t:number):Whereabouts | undefined {
    if (name!=='harvestman') return
    meeting = true
    const x = game.isPaused || t===shown ? current.x : clock.predict(t)
    const at = along(bank,x,0), aim = along(bank,0,-1.1)
    const lens = along(bank,0,-6.9)
    const y = (p:{x:number;z:number}) => sampler.heightAt(p.x,p.z)
    const herd = family.slice(1).map(({actor,seat})=>({x:actor.x,z:actor.z,y:y(actor),tall:1.5*seat.scale}))
    return { ...at,y:y(at),hx:bank.dz,hz:-bank.dx,tall:1.5,long:2*SPAN,keep:8,herd,
      about:()=>({home:bank.x,hour:12,way:[along(bank,-2.88,0),bank,along(bank,2.88,0)],wayRoom:SPAN,
        view:{entry:bank.parking,eye:{...lens,y:y(lens)+1.65},aim:{...aim,y:y(aim)+.68},halfWidth:SPAN}}) }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    bodies.drop()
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
  const handle = { update,whereabouts,stays,dispose,round:()=>bank,bodies,family,clock }
  top.userData.fauna = handle
  update(0)
  return handle
}
