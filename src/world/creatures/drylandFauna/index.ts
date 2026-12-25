import * as T from 'three/webgpu'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { defineParam, worldLavaAltitude } from '../../../../shared/params'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, worldPeople, worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState,
  createShieldBounce, stepCreatureShield,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, materials, randomStream, type Coat } from '../worldFauna/sculpt'
import { burrowingOwl } from './models/burrowingOwl'
import { fennecFox } from './models/fennecFox'
import { jerboa } from './models/jerboa'
import { prairieDog } from './models/prairieDog'
import type { DrylandModel } from './models/types'
import { buildMounds, moundGround } from './mounds'
import { CLEARING, matchesDrylands, planDrylands, type DrylandPlan } from './plan'
import { drylandPose, owlRest, newFrame, SAND, TOWN, type Frame, type Moment, type Role } from './pose'
import { MEET_MOMENT_MOST, poseWhereabouts, type Whereabouts } from '../meet'

const watch = defineParam({
  id: 'fauna.drylands.watch', label: 'Drylands curiosity distance (m)', group: 'World: Animals',
  scope: 'client', default: 14, min: 4, max: 30, step: .5,
})
const names = {
  sentinel: 'Prairie dog sentinel', west: 'Prairie dog west', east: 'Prairie dog east',
  owl: 'Burrowing owl', fox: 'Fennec fox', jerboa: 'Jerboa',
}
const speciesIds: Record<Role, string> = {
  sentinel: 'dryland-prairie-dog', west: 'dryland-prairie-dog', east: 'dryland-prairie-dog',
  owl: 'dryland-burrowing-owl', fox: 'dryland-fennec-fox', jerboa: 'dryland-jerboa',
}

export interface DrylandsHandle {
  site?: DrylandPlan
  /** Where one of the town or the sand's animals is at that time (`meet.ts`). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  animals: readonly { role: Role; frame: Frame; root: T.Group; nose: T.Object3D }[]
  update(seconds: number): void
  dispose(): void
}

function build(role: Role, coat: Coat, root: T.Group): DrylandModel<Frame['look']> {
  switch (role) {
    case 'fox': return fennecFox(coat,root)
    case 'jerboa': return jerboa(coat,root)
    case 'owl': return burrowingOwl(coat,root)
    default: return prairieDog(coat,root)
  }
}

function create(ctx: WorldFaunaContext): DrylandsHandle {
  const plan = planDrylands(ctx,worldLavaAltitude.value)
  if (!plan) return { animals: [], update() {}, dispose() {} }
  const site = plan

  const { game, sampler } = ctx
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene,'Drylands wildlife')
  const batch = new FaunaBatch()
  const palette = materials(mobile)
  const moment: Moment = {
    ground: (x,z) => sampler.heightAt(x,z), size: ctx.data.size, reach: 0, watch: watch.value,
    seconds: 0, hour: 0, visitors: [],
  }
  const roles: readonly Role[] = site.town ? TOWN : SAND
  const rigs = roles.map((role,i) => {
    const root = joint(top,names[role])
    const model = build(role,{ palette, mobile, batch, random: randomStream(site.seed ^ (863+i*137)) },root)
    const frame = newFrame()
    // Calibrate contact against the actual muzzle, before moving the root.
    if (role === 'west') {
      model.pose({ ...frame.look, greet: 1 })
      moment.reach = model.nose.getWorldPosition(new T.Vector3()).x
    }
    const head = role === 'owl' ? root.getObjectByName('crown') : undefined
    return { role, root, model, frame, head, nose: model.nose }
  })
  const banks = site.town ? buildMounds(top,batch,site,ctx.data,moment.ground) : undefined
  batch.build(top,palette.fur,palette.polished,!mobile,site.town ? moundGround(site,moment.ground) : moment.ground)
  markStaticCurveTree(top)

  // Fit the shared shield to each rig over its range of motion. Its pulse is
  // independent of the animal, including for a visitor passing out of view.
  const animals = rigs.map(rig => {
    const { root, role, frame, model } = rig
    const extended = role === 'owl' ? { flight: 1 } : role === 'fox' ? { curl: 1 }
      : role === 'jerboa' ? { hop: 1, phase: Math.PI } : { yip: 1 }
    const bounds = batch.fitEllipsoid(root,[
      () => model.pose(frame.look),
      () => model.pose({ ...frame.look, ...extended }),
    ],.025)!
    root.userData.shieldBounds = bounds
    const actor = { x: 0, y: 0, z: 0, radius: bounds.radius, naturalEscape: false }
    return { ...rig, bounds, actor, shield: createCreatureShieldState(), visual: new CreatureShieldVisual(scene) }
  })
  let disposed = false, warming = false
  function* warmMeshes() {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    const visual = animals[0].visual
    visual.prepareForWarm(camera)
    warming = true
    yield visual.mesh
  }
  const cover = { precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes, dispose() {} }
  game.add?.(cover,'Drylands wildlife warm-up')

  const bounce = createShieldBounce()
  const cooldowns = new Map<number,number>()
  let last = 0, shown = NaN, dt = 0, active = false
  const unhear = onDisturbance((x,y,z,radius,_,kind) => {
    if (!active || kind !== DISTURBANCE_LASER || game.isPaused || !faunaShield.value) return
    for (const a of animals) absorbCreatureShieldLaser(a.shield,a.actor,x,y,z,radius,last,moment.size)
  })
  function scan(x: number,y: number,z: number,vx: number,vy: number,vz: number) {
    for (const a of animals) absorbCreatureShieldShot(a.shield,a.actor,x,y,z,vx,vy,vz,dt,last,moment.size)
  }
  function advance(seconds: number) {
    dt = Number.isFinite(shown) ? seconds-last : 0
    last = seconds
    shown = dayNow()
    moment.seconds = shown
    moment.hour = hourWhere(site.x, moment.size, shown)
    moment.watch = watch.value
    const vehicles = worldVehicles()
    moment.visitors = vehicles.length ? vehicles : worldPeople()
    active = site.floor > worldLavaAltitude.value + .5
    for (const { frame, role, root, model, head, bounds, actor } of animals) {
      drylandPose(site,role,moment,frame)
      root.position.set(frame.x,frame.y,frame.z)
      root.rotation.y = frame.yaw
      model.pose(frame.look)
      if (head) head.rotateX(frame.tilt)
      actor.x = frame.x + bounds.offsetX*Math.cos(frame.yaw)
      actor.z = frame.z - bounds.offsetX*Math.sin(frame.yaw)
      actor.y = frame.y + bounds.offsetY
    }
    if (active && faunaShield.value && dt>0) {
      forEachActiveShot(scan)
      for (const a of animals) {
        if (stepCreatureShield(a.shield,a.actor,vehicles,last,faunaShieldBounce.value,bounce,undefined,cooldowns,moment.size)) {
          deflectVehicle(bounce.vehicleId,bounce.vx,bounce.vy,bounce.vz,bounce.wx,bounce.wy,bounce.wz)
        }
      }
      if (cooldowns.size > 16) for (const [id,at] of cooldowns) if (last-at > 10) cooldowns.delete(id)
    }
  }

  // Camera and quality enter only here, after every animal has its world pose.
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    if (warming) {
      animals[0].visual.activateFromPool()
      warming = false
    }
    const frozen = Number.isFinite(shown) && (game.isPaused || seconds<=last)
    if (!frozen) advance(seconds)
    const eye = camera.position, range = faunaRange.value
    const tx = nearestImage(site.x,eye.x,moment.size)-site.x
    const tz = nearestImage(site.z,eye.z,moment.size)-site.z
    top.position.set(tx,0,tz)
    const far = (mobile ? 60 : 105)*range
    const mid = (mobile ? 12 : 19)*range
    const near = (faunaDetail.value ? 5 : 3)*range
    function detail(root: T.Group) {
      const p = root.position
      const d2 = (p.x+tx-eye.x)**2+(p.y-eye.y)**2+(p.z+tz-eye.z)**2
      root.visible = active && d2 < far*far
      root.userData.level = d2 < near*near ? 0 : d2 < mid*mid ? 1 : 2
    }
    for (const a of animals) {
      detail(a.root)
      if (frozen) continue
      const { actor, bounds } = a
      if (!active || !faunaShield.value) a.visual.mesh.visible = false
      else a.visual.update(dt,last,a.shield,actor.x+tx,actor.y,actor.z+tz,
        bounds.rx,bounds.ry,bounds.rz,a.frame.yaw,mobile)
    }
    if (banks) detail(banks)
    batch.sync()
  }
  const unregister = registerWildlifeSource(visit => {
    if (active) for (const {actor,role} of animals) {
      visit(actor.x,actor.y,actor.z,actor.radius,3.4,speciesIds[role],names[role],true)
    }
  })
  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    unhear()
    game.remove?.(cover)
    for (const a of animals) a.visual.dispose()
    cooldowns.clear()
    batch.dispose()
    palette.dispose()
    top.removeFromParent()
    top.userData.fauna = undefined
    retire(top)
    top.clear()
    animals.length = 0
  }
  update(0)
  const meetRole: Record<string, Role> = { 'prairie-dog': 'sentinel', 'burrowing-owl': 'owl', 'fennec-fox': 'fox', jerboa: 'jerboa' }
  // Posed for the asked time, with nobody near: where the owl will be when the cover lifts is another mound than now.
  const asked = newFrame()
  const whereabouts = (animal: string, t: number) => {
    const role = meetRole[animal]
    if (!role || !animals.some(a => a.role === role)) return undefined
    drylandPose(site,role,{ ...moment, seconds: t, hour: hourWhere(site.x,moment.size,t), visitors: [] },asked)
    const at = poseWhereabouts({ x: asked.x, y: asked.y, z: asked.z, hx: Math.cos(asked.yaw), hz: -Math.sin(asked.yaw) })
    return at && { ...at, home: { x: site.x, z: site.z, r: CLEARING }, ...(role === 'owl' ? { moment: () => owlRest(site,t,MEET_MOMENT_MOST) } : {}) }
  }
  const handle = { site, animals, update, dispose, whereabouts }
  top.userData.fauna = handle
  return handle
}

export const DRYLANDS_CAST = { id: 'drylands-cast', matches: matchesDrylands, create } as const
