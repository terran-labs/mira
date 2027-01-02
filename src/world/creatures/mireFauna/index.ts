import { geckoVisit } from '../../terrain/mireFlora/geckoMeet'
import { Group, SkinnedMesh, Vector3, type Mesh } from 'three/webgpu'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { nearestImage, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { FarGroup } from '../../../core/farGroup'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { orTakenBack, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree, setCurveOwner } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, worldPeople, worldVehicles } from '../../people'
import { waterStep } from '../../water/splash'
import { dayNow } from '../../sky/dayCycle'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import type { TerrainData } from '../../terrain/generate'
import { worldSeaKind } from '../../terrain/settings'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState,
  createShieldBounce, stepCreatureShield,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { memberOf, type MeetAbout, type Whereabouts } from '../meet'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch, shieldBetween } from '../worldFauna/batch'
import { materials, randomStream } from '../worldFauna/sculpt'
import { treeFrogSkin } from './skin'
import { homeAhead, homeSteps, livesAtSteps, staysHome } from '../home'
import { keepsake } from '../keepsakes'
import { CAPYBARA_SIZE, FROG_SCALE, frogPads, MIRE_HOME, type MirePlan } from './bank'
import { frogLight } from './frogLight'
import { capybara, CAPYBARA_SCALE, capybaraPlace, chorus, frog, heron, interest, ROUND, type Moment } from './motion'

/** How tall the grown capybara without a passenger stands, metres: measured on the drawn animal, 25 December 2026. */
const CAPYBARA_TALL = .76

const mod = (v: number, d: number) => ((v%d)+d)%d

export interface MireFamily {
  plan?: MirePlan
  roots: Group[]
  triangles: readonly number[]
  update(seconds: number): void
  dispose(): void
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  stays(ctx: WorldFaunaContext): true | undefined
  round(): unknown
}

function* build(made: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, MireFamily> {
  const {data,game} = ctx
  const {scene,camera} = game
  const visit = geckoVisit(ctx)
  const living = yield* homeSteps(ctx,MIRE_HOME), {plan} = living
  const stays = (now: WorldFaunaContext) => {
    ctx = now
    return staysHome(now,MIRE_HOME,living)
  }
  const round = () => plan
  if (!plan) return { roots:[],triangles:[],update() {},dispose() {},stays,round,whereabouts: name=>name==='mire-gecko' ? visit() : undefined }
  yield

  const mobile = resolvedQualityProfile() === 'mobile'
  const batch = new FaunaBatch()
  const palette = keepsake('coat',() => materials(mobile, true))
  // A stream each: what the first draws for its fur is not drawn when that is kept, and the others are who they were.
  const coat = (i: number) => ({ mobile,batch,palette,random:randomStream(data.seed ^ (0x863+i*137)) })
  const top = new Group()
  top.name = 'Mire wildlife'
  scene.add(top)
  const skin = keepsake('frog skin',() => treeFrogSkin(mobile))
  const light = keepsake('frog light',() => frogLight(mobile))
  top.add(light.mesh)
  const frogBatch = new FaunaBatch()
  // Until `dispose` can take it all back.
  made.drop = () => {
    light.dispose()
    frogBatch.dispose()
    batch.dispose()
    top.removeFromParent()
    retire(top)
    skin.dispose()
    palette.dispose()
  }
  const family: ReturnType<typeof capybara>[] = [], birds: ReturnType<typeof heron>[] = [], frogs: ReturnType<typeof frog>[] = []
  for (const i of [0,1,2]) { family.push(batch.alike(`capybara ${i}`,() => capybara(coat(i),plan,i))); yield }
  for (const i of [0,1]) { birds.push(batch.alike(`heron ${i}`,() => heron(coat(3+i),plan,i,family[1]))); yield }
  const frogCoat = { ...coat(5), batch:frogBatch, palette:skin }
  for (const plant of plan.frogs) for (const i of [0,1,2]) { frogs.push(frogBatch.alike('frog',() => frog(frogCoat,plant,i))); yield }
  // The pads can be hundreds of metres from the two plants by the bank.
  // Keep their residents and share the same skin with three more frogs.
  const padStart = family.length+birds.length+frogs.length
  if (ctx.grove?.cups) for (const i of [0,1,2]) {
    frogs.push(frogBatch.alike('frog',() => frog(frogCoat,undefined,i)))
    yield
  }
  const animals = [...family,...birds,...frogs]
  // The bank itself may have moved. A late visitor still gets the same
  // frogs on the surviving pads as somebody who watched the stroke.
  const original = living.asMade ? plan : yield* livesAtSteps(ctx,{...MIRE_HOME, stands: () => true})
  let choosePads = frogPads(ctx,plan.bank,original?.padOrder)
  let chosenIn = ctx
  const padsHere = () => {
    if (ctx !== chosenIn) {
      chosenIn = ctx
      choosePads = frogPads(ctx,plan.bank,original?.padOrder)
    }
    return ctx.grove?.cups?.()
  }
  const roots = animals.map(a => a.root)
  top.add(...roots)
  for (const { root } of family) root.userData.onLegs = true
  yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,(x,z) => ctx.sampler.heightAt(x,z))
  yield* frogBatch.buildSteps(top,skin.fur,skin.polished,!mobile)
  // The detached coats at each distance use the same frog's call and daylight.
  for (const mesh of top.children) if (mesh instanceof SkinnedMesh && mesh.material===skin.fur) {
    mesh.userData.frog = mesh.skeleton.bones.find(bone=>bone.name==='throat')?.userData
  }
  for (const {root,pivot} of frogs) if (pivot) {
    top.add(pivot)
    frogBatch.setCurveOwner(root,pivot)
  }
  const triangles = batch.triangles.map((n,i) => n+frogBatch.triangles[i])
  markStaticCurveTree(top)

  const frame: Moment = {
    t:0, now:0, night:0, size:data.size, visitors:[],
    ground:(x,z) => ctx.sampler.heightAt(x,z),
  }
  // Fit once in local space. The host always moves before its passenger.
  const fitted = (animal: typeof animals[number], i: number) => {
    const {root} = animal
    const small = i >= family.length+birds.length
    const at = (t: number) => () => {
      frame.t = t
      animal.pose(frame)
    }
    const poses = (small ? [2,3.3] : i<family.length ? [0,27,65] : [22,51]).map(at)
    const folded = (small ? frogBatch : batch).fitEllipsoid(root,poses,small ? .01 : .075)!
    // A standing bird keeps a narrow shield. It widens as the wings open, and not before.
    const wings = birds[i-family.length]?.wings
    const spread = wings && batch.fitEllipsoid(root,wings.beats.map(at),.075)!
    const bounds = {...folded}
    root.userData.shieldBounds = bounds
    const actor = { x:0,y:0,z:0,radius:bounds.radius,naturalEscape:false }
    return {
      root, small, bounds, actor, field:createCreatureShieldState(), active:true,
      pivot:'pivot' in animal ? animal.pivot : undefined,
      firstSight:small ? 0 : ctx.arrival?.firstSight(i<family.length ? 'capybaras' : 'great blue heron') ?? 0,
      open:wings && spread && (() => { shieldBetween(folded,spread,wings.open(),bounds); actor.radius = bounds.radius }),
      label:small ? 'Tree frogs' : i<family.length ? 'Capybaras' : 'Great blue herons',
      kind:small ? 'mire-frog' : i<family.length ? 'mire-capybara' : 'mire-heron',
      visual:undefined as CreatureShieldVisual | undefined, pulse:0, distance:0,
    }
  }
  const residents: ReturnType<typeof fitted>[] = []
  for (const [i,animal] of animals.entries()) { residents.push(fitted(animal,i)); yield }
  const pool = [new CreatureShieldVisual(scene)]
  pool[0].resetForPool()
  let warming = false, disposed = false
  function* frogMeshes() {
    yield* frogBatch.warmMeshes(camera)
    yield light.mesh
  }
  // Use the whole plant, including both ends of a hop. The last pose
  // may be on another image of the bank, or on a pad that is gone.
  const away = (eye: {x: number; z: number}) => {
    const cups = padsHere()
    if (ctx.grove?.cups && !cups) return 0
    let nearest = Infinity
    for (const p of plan.frogs)
      nearest = Math.min(nearest,wrapDistance(p.x,p.z,eye.x,eye.z,data.size)-3*p.scale)
    if (cups) for (const index of choosePads(cups)) {
      const p = cups[index]?.p
      if (p) nearest = Math.min(nearest,wrapDistance(p.x,p.z,eye.x,eye.z,data.size)-p.radius)
    }
    return Math.max(0,nearest)
  }
  const frogScale = Math.sqrt(.035)*FROG_SCALE
  const frogRange = Math.max((mobile ? 75 : 120)*frogScale,34)
  const farFrogs = new FarGroup('Mire tree frogs',frogMeshes,away,eye => away(eye) < frogRange*faunaRange.value,'hidden',frogRange)
  function* warm(): Iterable<Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* frogMeshes()
    const field = pool[0]
    if (field) {
      field.prepareForWarm(camera)
      warming = true
      yield field.mesh
    }
  }
  const warmUp = {precompileMeshes:warm, precompileQualityMeshes:warm, farGroups:() => frogs.length ? [farFrogs] : [], dispose() {}}
  const registered = typeof game.add === 'function'
  if (registered) game.add(warmUp,'Mire wildlife warm-up')

  const bounce = createShieldBounce()
  const cooldowns = new Map<number,number>()
  let last = NaN, dt = 0
  const present = (a: typeof residents[number]) => a.active && (!a.small || farFrogs.ready)
  const unhear = onDisturbance((x,y,z,radius,_source,kind) => {
    if (!top.visible || kind!==DISTURBANCE_LASER || game.isPaused || !faunaShield.value) return
    for (const a of residents) if (present(a)) absorbCreatureShieldLaser(a.field,a.actor,x,y,z,radius,last,data.size)
  })
  function shot(x: number,y: number,z: number,vx: number,vy: number,vz: number) {
    for (const a of residents) if (present(a)) absorbCreatureShieldShot(a.field,a.actor,x,y,z,vx,vy,vz,dt,last,data.size)
  }
  function contact() {
    const vehicles = frame.vehicles ?? []
    if (top.visible && faunaShield.value) forEachActiveShot(shot)
    for (const a of residents) {
      const {root,actor,field,bounds} = a
      if (!a.small && present(a) && top.visible && faunaShield.value && stepCreatureShield(field,actor,vehicles,last,
        faunaShieldBounce.value,bounce,undefined,cooldowns,data.size)) {
        deflectVehicle(bounce.vehicleId,bounce.vx,bounce.vy,bounce.vz,bounce.wx,bounce.wy,bounce.wz)
      }
      if (field.pulseSeq !== a.pulse && root.visible && faunaShield.value && !a.visual) {
        a.visual = pool.pop() ?? new CreatureShieldVisual(scene)
        // A pooled flash may have belonged to a different leaf last time.
        setCurveOwner(a.visual.mesh,a.pivot ?? top)
        a.visual.activateFromPool()
      }
      a.pulse = field.pulseSeq
      if (!a.visual) continue
      // The pulse also emits its sound here. Use the same image as the frog.
      const x = a.pivot ? nearestImage(actor.x,camera.position.x,data.size) : actor.x+top.position.x
      const z = a.pivot ? nearestImage(actor.z,camera.position.z,data.size) : actor.z+top.position.z
      a.visual.update(dt,last,field,x,actor.y,z,
        bounds.rx,bounds.ry,bounds.rz,root.rotation.y,mobile)
      if (!a.visual.mesh.visible || !root.visible || !faunaShield.value) {
        a.visual.resetForPool()
        pool.push(a.visual)
        a.visual = undefined
      }
    }
  }

  const {bank} = plan, first = plan.lawn ?? plan.rise
  // The family is moved to the viewer as one piece, by whichever of its two grounds is the nearer: the other is then either near
  // it as well or out of sight.
  const off = (p: {x: number; z: number}, eye: {x: number; z: number}) => wrapDelta(p.x,eye.x,data.size)**2+wrapDelta(p.z,eye.z,data.size)**2
  // One splash per leading hind paw landing in the shallows. Read the
  // planted foot, not the centre of the animal or the bottom of the pool.
  const lifted = new Float32Array(family.length), paw = new Vector3()
  function footfall(i: number) {
    const {root,stance} = family[i], print = stance.prints![2]
    const lastLift = lifted[i]
    lifted[i] = print.lift
    if (!stance.gallop || lastLift<=.001 || print.lift>.001 || dt<=0 || dt>.1 || stance.float>.5) return
    paw.copy(print.at).multiplyScalar(root.scale.x).applyQuaternion(root.quaternion).add(root.position)
    const y = frame.surface?.(paw.x,paw.z) ?? plan!.water
    if (!(paw.y<=y && paw.y>y-.19)) return
    paw.set(nearestImage(paw.x,camera.position.x,data.size),y,nearestImage(paw.z,camera.position.z,data.size))
    waterStep(game,paw,root.rotation.y,-1,false,2.4)
  }
  const drawOrder = residents.slice()
  const nearest = (a: typeof residents[number], b: typeof residents[number]) => a.distance-b.distance
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    if (warming) { pool[0]?.resetForPool(); warming=false }
    const eye = camera.position
    const initial = !Number.isFinite(last)
    const frozen = !initial && (game.isPaused || seconds<=last)
    if (frozen) for (const f of frogs) f.forgetLift()
    if (!frozen) {
      dt = initial ? 0 : seconds-last
      last = seconds
      frame.now = dayNow()
      frame.t = mod(frame.now+plan!.offset,2*ROUND)
      frame.night = chorus(frame.now,plan!.bank.x,data.size)
      frame.surface = ctx.liquidHeightAt
      frame.visitors = worldPeople()
      frame.vehicles = worldVehicles()
      frame.tiltAt = ctx.grove?.tiltAt
      // Leave the plan and registry in canonical coordinates. Only the
      // batch parent moves to the camera's nearest image of the bank.
      top.position.set(0,0,0)
      const cups = padsHere()
      const pads = cups && choosePads(cups)
      for (let i=0;i<animals.length;i++) {
        // The grove can arrive late or be replaced. An empty slot has
        // neither a visible frog nor a shield or wildlife entry.
        const slot = i>=padStart ? pads?.[i-padStart] : undefined
        const pad = slot===undefined ? undefined : cups?.[slot]
        residents[i].active = i<padStart || !!pad
        if (!residents[i].active) {
          frogs[i-family.length-birds.length].forgetLift()
          continue
        }
        animals[i].pose(frame,pad)
        if (i<family.length) footfall(i)
        const {root,actor,bounds,open} = residents[i]
        open?.()
        actor.x = root.position.x + bounds.offsetX*Math.cos(root.rotation.y)
        actor.y = root.position.y + bounds.offsetY
        actor.z = root.position.z - bounds.offsetX*Math.sin(root.rotation.y)
      }
    }
    const reach = faunaRange.value, far = (mobile ? 75 : 120)*reach
    const drawFrogs = farFrogs.mayDraw(eye)
    top.visible = reach>0 && worldSeaKind.value===1
    const by = first && off(first,eye) < off(bank,eye) ? first : bank
    top.position.set(nearestImage(by.x,eye.x,data.size)-by.x,0,nearestImage(by.z,eye.z,data.size)-by.z)
    let visible = 0
    for (const a of residents) {
      if (!a.active) { a.root.visible = false; continue }
      const p = a.root.position
      // A pad can be on a different bank across the seam. Keep the
      // registry in world coordinates and only wrap the drawn frog.
      if (a.pivot) {
        const origin = a.pivot.position
        origin.x = nearestImage(origin.x,eye.x,data.size)-top.position.x
        origin.z = nearestImage(origin.z,eye.z,data.size)-top.position.z
        p.x = nearestImage(p.x,eye.x,data.size)-top.position.x
        p.z = nearestImage(p.z,eye.z,data.size)-top.position.z
      }
      a.distance = ((p.x+top.position.x-eye.x)**2+(p.y-eye.y)**2+(p.z+top.position.z-eye.z)**2) /
        (a.small ? .035*FROG_SCALE**2 : 1)
      // Keep the calling pouch visible across a dark pond on phones too.
      const range = a.small ? frogRange*reach/frogScale : Math.max(far,a.firstSight)
      a.root.visible = top.visible && (!a.small || drawFrogs) && a.distance < range**2
      if (a.root.visible) visible++
    }
    // The frog paints its glossy eye in the coat. Reserve a single draw
    // across the whole pond for the contact shade and lanterns.
    if (visible) drawOrder.sort(nearest)
    // Even if the two banks meet, draw at most the original two trios.
    let frogsInView = 0
    for (const a of drawOrder) if (a.small && a.root.visible && ++frogsInView>6) {
      a.root.visible = false
      visible--
    }
    let close = mobile ? 12-visible-Number(frogsInView>0) : residents.length
    for (const a of drawOrder) {
      if (!a.root.visible) continue
      const near = a.distance < ((a.small || faunaDetail.value ? 7 : 4)*reach)**2
      a.root.userData.level = near && (a.small || close-- > 0) ? 0 : a.distance < (24*reach)**2 ? 1 : 2
    }
    if (!frozen && dt>0) contact()
    batch.sync()
    frogBatch.sync()
    light.update(frogs,camera)
  }
  const unregister = registerWildlifeSource(visit => {
    if (top.visible) for (const {actor,kind,label,active} of residents)
      if (active) visit(actor.x,actor.y,actor.z,actor.radius,3.4,kind,label,true,interest.value)
  })
  const mark: WildlifeMark = {kind:'capybara',groupId:data.seed,x:0,z:0}
  const unmark = registerWildlifeMarkSource(emit => {
    if (!top.visible) return
    for (const {root} of family) {
      mark.x=root.position.x; mark.z=root.position.z; mark.heading=root.rotation.y
      emit(mark)
    }
  })
  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    unmark()
    unhear()
    farFrogs.dispose()
    if (registered) game.remove(warmUp)
    for (const a of residents) a.visual?.dispose()
    for (const field of pool) field.dispose()
    cooldowns.clear()
    light.dispose()
    frogBatch.dispose()
    batch.dispose()
    top.removeFromParent()
    retire(top)
    skin.dispose()
    palette.dispose()
  }
  update(0)

  const places = family.map((_,i) => capybaraPlace(plan,i)), {model} = family[0]
  /** For `?meet=capybara`: the grown one without a passenger, who grazes on the lawn in the first view where there is one. */
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    if (!disposed && animal==='mire-gecko') return visit()
    const which = memberOf(animal,'capybara')
    if (disposed || which===undefined || !places[which] || worldSeaKind.value!==1) return undefined
    const second = (at: number) => mod(at+plan!.offset,2*ROUND), herd = [0,1,2].filter(i => i!==which).map(i => {
      const p = {x:0,z:0}
      places[i](second(t),p)
      return p
    })
    const at = {x:0,z:0}, yaw = places[which](second(t),at), scale = CAPYBARA_SCALE[which]
    // In the pool she floats, with her feet off the bed.
    const y = Math.max(ctx.sampler.heightAt(at.x,at.z),plan!.water-(model.waterline+model.stand)*scale)
    const about = (): MeetAbout => {
      const way: {x: number; z: number}[] = []
      for (const place of places) for (let s=0; s<=60; s+=2) {
        const p = {x:0,z:0}
        place(second(t+s),p)
        const before = way[way.length-1]
        if (!before || Math.hypot(p.x-before.x,p.z-before.z)>=.5) way.push(p)
      }
      return {home:at.x,way}
    }
    return {...at,y,hx:Math.cos(yaw),hz:-Math.sin(yaw),tall:CAPYBARA_TALL*scale,herd,about}
  }
  const handle = {plan,roots,triangles,update,dispose,whereabouts,stays,round}
  top.userData.fauna = handle
  return handle
}

/** A piece at a time (#866). */
const create = (ctx: WorldFaunaContext) => orTakenBack(made => build(made,ctx))

export const MIRE_CAST = {
  id:'mire-cast',
  matches:(data: Pick<TerrainData,'settings'>) =>
    isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:mire-cast'),
  create,
  ahead:homeAhead(MIRE_HOME),
  // Two of the capybaras graze in sight of the start, or a heron stands there (#863).
  arrival:CAPYBARA_SIZE,
} as const
