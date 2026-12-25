import { Group, type Mesh } from 'three/webgpu'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, worldPeople, worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { LOOK_MIRE } from '../../terrain/SucculentGroves'
import type { TerrainData } from '../../terrain/generate'
import { worldSeaKind } from '../../terrain/settings'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState,
  createShieldBounce, stepCreatureShield,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch, shieldBetween } from '../worldFauna/batch'
import { materials, randomStream } from '../worldFauna/sculpt'
import { frogSkin } from './skin'
import { planMire, type MirePlan } from './bank'
import { capybara, chorus, frog, heron, ROUND, type Moment } from './motion'
import { MEET_SMALL, poseWhereabouts, type Whereabouts } from '../meet'

export interface MireFamily {
  plan?: MirePlan
  /** Where the first capybara, heron or tree frog is at room time `t` (`meet.ts`). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  roots: Group[]
  triangles: readonly number[]
  update(seconds: number): void
  dispose(): void
}

function create(ctx: WorldFaunaContext): MireFamily {
  const {data,game,sampler} = ctx
  const {scene,camera} = game
  const plan = planMire(ctx)
  if (!plan) return { roots:[],triangles:[],update() {},dispose() {} }

  const mobile = resolvedQualityProfile() === 'mobile'
  const batch = new FaunaBatch()
  const palette = materials(mobile)
  const coat = { mobile,batch,palette,random:randomStream(data.seed ^ 0x863) }
  const top = new Group()
  top.name = 'Mire wildlife'
  scene.add(top)
  const family = [0,1,2].map(i => capybara(coat,plan,i))
  const birds = [0,1].map(i => heron(coat,plan,i,family[1]))
  const skin = frogSkin(mobile)
  const frogBatch = new FaunaBatch()
  const frogCoat = { ...coat, batch:frogBatch, palette:skin }
  const frogs = plan.frogs.flatMap(plant => [0,1,2].map(i => frogBatch.alike(frog,() => frog(frogCoat,plant,i))))
  const animals = [...family,...birds,...frogs]
  const roots = animals.map(a => a.root)
  top.add(...roots)
  for (const { root } of family) root.userData.onLegs = true
  batch.build(top,palette.fur,palette.polished,!mobile,(x,z) => sampler.heightAt(x,z))
  frogBatch.build(top,skin.fur,palette.polished,!mobile)
  const triangles = batch.triangles.map((n,i) => n+frogBatch.triangles[i])
  markStaticCurveTree(top)

  const frame: Moment = {
    t:0, now:0, night:0, size:data.size, visitors:[],
    ground:(x,z) => sampler.heightAt(x,z),
  }
  // Fit once in local space. The host always moves before its passenger.
  const residents = animals.map((animal,i) => {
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
      root, small, bounds, actor, field:createCreatureShieldState(),
      open:wings && spread && (() => { shieldBetween(folded,spread,wings.open(),bounds); actor.radius = bounds.radius }),
      label:small ? 'Tree frogs' : i<family.length ? 'Capybaras' : 'Great blue herons',
      kind:small ? 'mire-frog' : i<family.length ? 'mire-capybara' : 'mire-heron',
      visual:undefined as CreatureShieldVisual | undefined, pulse:0, distance:0,
    }
  })
  const pool = [new CreatureShieldVisual(scene)]
  pool[0].resetForPool()
  let warming = false, disposed = false
  function* warm(): Iterable<Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* frogBatch.warmMeshes(camera)
    const field = pool[0]
    if (field) {
      field.prepareForWarm(camera)
      warming = true
      yield field.mesh
    }
  }
  const warmUp = {precompileMeshes:warm, precompileQualityMeshes:warm, dispose() {}}
  const registered = typeof game.add === 'function'
  if (registered) game.add(warmUp,'Mire wildlife warm-up')

  const bounce = createShieldBounce()
  const cooldowns = new Map<number,number>()
  let last = NaN, dt = 0
  const unhear = onDisturbance((x,y,z,radius,_source,kind) => {
    if (!top.visible || kind!==DISTURBANCE_LASER || game.isPaused || !faunaShield.value) return
    for (const a of residents) absorbCreatureShieldLaser(a.field,a.actor,x,y,z,radius,last,data.size)
  })
  function shot(x: number,y: number,z: number,vx: number,vy: number,vz: number) {
    for (const a of residents) absorbCreatureShieldShot(a.field,a.actor,x,y,z,vx,vy,vz,dt,last,data.size)
  }
  function contact() {
    const vehicles = worldVehicles()
    if (top.visible && faunaShield.value) forEachActiveShot(shot)
    for (const a of residents) {
      const {root,actor,field,bounds} = a
      if (top.visible && faunaShield.value && stepCreatureShield(field,actor,vehicles,last,
        faunaShieldBounce.value,bounce,undefined,cooldowns,data.size)) {
        deflectVehicle(bounce.vehicleId,bounce.vx,bounce.vy,bounce.vz,bounce.wx,bounce.wy,bounce.wz)
      }
      if (field.pulseSeq !== a.pulse && root.visible && faunaShield.value && !a.visual) {
        a.visual = pool.pop() ?? new CreatureShieldVisual(scene)
        a.visual.activateFromPool()
      }
      a.pulse = field.pulseSeq
      if (!a.visual) continue
      a.visual.update(dt,last,field,actor.x+top.position.x,actor.y,actor.z+top.position.z,
        bounds.rx,bounds.ry,bounds.rz,root.rotation.y,mobile)
      if (!a.visual.mesh.visible || !root.visible || !faunaShield.value) {
        a.visual.resetForPool()
        pool.push(a.visual)
        a.visual = undefined
      }
    }
  }

  const bank = plan.bank
  const drawOrder = residents.slice()
  const nearest = (a: typeof residents[number], b: typeof residents[number]) => a.distance-b.distance
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    if (warming) { pool[0]?.resetForPool(); warming=false }
    const eye = camera.position
    const initial = !Number.isFinite(last)
    const frozen = !initial && (game.isPaused || seconds<=last)
    if (!frozen) {
      dt = initial ? 0 : seconds-last
      last = seconds
      frame.now = dayNow()
      frame.t = ((frame.now+plan!.offset)%ROUND+ROUND)%ROUND
      frame.night = chorus(frame.now,plan!.bank.x,data.size)
      frame.visitors = worldPeople()
      // Leave the plan and registry in canonical coordinates. Only the
      // batch parent moves to the camera's nearest image of the bank.
      top.position.set(0,0,0)
      for (let i=0;i<animals.length;i++) {
        animals[i].pose(frame)
        const {root,actor,bounds,open} = residents[i]
        open?.()
        actor.x = root.position.x + bounds.offsetX*Math.cos(root.rotation.y)
        actor.y = root.position.y + bounds.offsetY
        actor.z = root.position.z - bounds.offsetX*Math.sin(root.rotation.y)
      }
    }
    const reach = faunaRange.value
    top.visible = reach>0 && worldSeaKind.value===1
    top.position.set(nearestImage(bank.x,eye.x,data.size)-bank.x,0,nearestImage(bank.z,eye.z,data.size)-bank.z)
    let visible = 0
    for (const a of residents) {
      const p = a.root.position
      a.distance = ((p.x+top.position.x-eye.x)**2+(p.y-eye.y)**2+(p.z+top.position.z-eye.z)**2) /
        (a.small ? .035 : 1)
      a.root.visible = top.visible && a.distance < ((mobile ? 75 : 120)*reach)**2
      if (a.root.visible) visible++
    }
    // Each close coat adds one glossy draw. Give that draw to the closest
    // animals first and leave room for every distant silhouette.
    let close = mobile ? 12-visible : residents.length
    if (visible) drawOrder.sort(nearest)
    for (const a of drawOrder) {
      if (!a.root.visible) continue
      const near = a.distance < ((faunaDetail.value ? 7 : 4)*reach)**2
      a.root.userData.level = near && close-- > 0 ? 0 : a.distance < (24*reach)**2 ? 1 : 2
    }
    if (!frozen && dt>0) contact()
    batch.sync()
    frogBatch.sync()
  }
  const unregister = registerWildlifeSource(visit => {
    if (top.visible) for (const {actor,kind,label} of residents)
      visit(actor.x,actor.y,actor.z,actor.radius,3.4,kind,label,true)
  })
  // The cast mount adds the capybara glyph to the shared kind union.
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
    if (registered) game.remove(warmUp)
    for (const a of residents) a.visual?.dispose()
    for (const field of pool) field.dispose()
    cooldowns.clear()
    frogBatch.dispose()
    batch.dispose()
    top.removeFromParent()
    retire(top)
    skin.dispose()
    palette.dispose()
  }
  update(0)
  const whereabouts = (animal: string, t: number) => {
    const one = animal === 'capybara' ? family[0] : animal === 'heron' ? birds[0] : animal === 'tree-frog' ? frogs[0] : undefined
    if (!one) return undefined
    // Posed for the asked time, every one of them and the host before its passenger, as a frame
    // poses them: before the first frame the roots hold the moment the world was built.
    frame.now = t
    frame.t = ((t+plan!.offset)%ROUND+ROUND)%ROUND
    frame.night = chorus(t,plan!.bank.x,data.size)
    frame.visitors = worldPeople()
    for (const a of animals) a.pose(frame)
    const root = one.root
    const at = poseWhereabouts({x:root.position.x,y:root.position.y,z:root.position.z,hx:Math.cos(root.rotation.y),hz:-Math.sin(root.rotation.y)})
    return at && animal !== 'capybara' ? {...at,keep:MEET_SMALL} : at
  }
  const handle = {plan,roots,triangles,update,dispose,whereabouts}
  top.userData.fauna = handle
  return handle
}

export const MIRE_CAST = {
  id:'mire-cast',
  matches:(data: Pick<TerrainData,'settings'>) => Math.round(data.settings.look)===LOOK_MIRE && !data.settings.dry,
  create,
} as const
